//! In-process byte transport. The hosts still negotiate real TLS 1.3, use
//! their persisted keys, and run the production framing and services.
use super::*;
use std::sync::{Mutex, Weak};
use tokio::io::DuplexStream;

type Destination = (SocketAddr, Weak<BetaHost>, Session);

/// One-way, per-Host byte network. An address not in the table never falls
/// through to the OS. No reverse dial or discovery is needed to exchange facts.
pub(in crate::peers) struct DialTable {
    local: SocketAddr,
    destination: Mutex<Option<Destination>>,
    cut: Mutex<Option<(uuid::Uuid, bool)>>,
    manual_only: AtomicBool,
    tasks: Mutex<Vec<tokio::task::JoinHandle<()>>>,
}

impl DialTable {
    pub(in crate::peers) fn install(host: &Arc<BetaHost>, local: SocketAddr) -> Arc<Self> {
        let table = Arc::new(Self {
            local,
            destination: Mutex::new(None),
            cut: Mutex::new(None),
            manual_only: AtomicBool::new(false),
            tasks: Mutex::new(Vec::new()),
        });
        assert!(host.peers.dial_table.set(table.clone()).is_ok());
        table
    }

    // A scripted disconnect must be consumed by the intended dial, not by a
    // periodic worker tick. Recovery-on-start tests keep normal scheduling.
    pub(in crate::peers) fn reserve_manual_dials(&self) {
        self.manual_only.store(true, Ordering::Release);
    }

    pub(in crate::peers) fn manual_only(&self) -> bool {
        self.manual_only.load(Ordering::Acquire)
    }

    pub(in crate::peers) fn serve(
        &self,
        address: SocketAddr,
        host: &Arc<BetaHost>,
        owner: &Session,
    ) {
        *self.destination.lock().unwrap() = Some((address, Arc::downgrade(host), owner.clone()));
    }

    pub(in crate::peers) fn offline(&self) {
        *self.destination.lock().unwrap() = None;
    }

    pub(in crate::peers) fn interrupt_after_ready(&self, claim: uuid::Uuid) {
        *self.cut.lock().unwrap() = Some((claim, false));
    }

    pub(in crate::peers) fn stall_after_ready(&self, claim: uuid::Uuid) {
        *self.cut.lock().unwrap() = Some((claim, true));
    }

    pub(super) fn listen(
        &self,
        host: &Arc<BetaHost>,
        owner: &Session,
        options: PeerTransportOptions,
        lease: Lease,
    ) -> Result<PeerTransportListener, HostError> {
        host.peers.set_listener_address(self.local)?;
        let (sender, accepted) = mpsc::channel(1);
        let cancel = PeerCancellation::new();
        let stop = cancel.clone();
        let global = host.peers.cancel.clone();
        self.tasks.lock().unwrap().push(tokio::spawn(async move {
            let _lease = lease;
            tokio::select! {
                _ = sender.closed() => {},
                _ = stop.cancelled() => {},
                _ = global.cancelled() => {},
            }
        }));
        Ok(PeerTransportListener {
            host: host.clone(),
            owner: owner.clone(),
            address: self.local,
            accepted,
            cancel,
            options,
        })
    }

    pub(super) async fn dial(
        &self,
        host: &Arc<BetaHost>,
        owner: &Session,
        address: SocketAddr,
        pin: Option<PeerPin>,
        options: PeerTransportOptions,
        cancel: PeerCancellation,
        tcp_connected: impl FnOnce() -> Result<(), HostError>,
    ) -> Result<PeerChannel, HostError> {
        let (_, target, target_owner) = self
            .destination
            .lock()
            .unwrap()
            .clone()
            .filter(|(endpoint, _, _)| *endpoint == address)
            .ok_or(HostError::PeerTransportUnavailable)?;
        let target = target
            .upgrade()
            .ok_or(HostError::PeerTransportUnavailable)?;
        tcp_connected()?;
        let cut = self.cut.lock().unwrap().take();
        let joining = Arc::downgrade(host);
        let joining_owner = owner.clone();
        let (client, server, link) = connect_scoped(
            (host, owner, self.local),
            (&target, &target_owner, address),
            pin,
            options,
            cancel,
            cut.is_some_and(|(_, stall)| stall),
            move || {
                cut.is_some_and(|(claim, _)| {
                    joining.upgrade().is_some_and(|host| {
                        host.peer_join_status(&joining_owner, claim)
                            .is_ok_and(|status| status.state == crate::PeerJoinState::Ready)
                    })
                })
            },
        )
        .await?;
        let closed = client.closed_notification();
        self.tasks.lock().unwrap().push(tokio::spawn(async move {
            let _ = target.accept_peer_service(&target_owner, server).await;
            closed.await;
            link.disconnect().await;
        }));
        Ok(client)
    }

    pub(in crate::peers) async fn drain(&self) {
        let tasks = std::mem::take(&mut *self.tasks.lock().unwrap());
        for task in tasks {
            tokio::time::timeout(Duration::from_secs(5), task)
                .await
                .unwrap()
                .unwrap();
        }
    }
}

pub(in crate::peers) struct MemoryLink {
    stop: PeerCancellation,
    driver: tokio::task::JoinHandle<()>,
}

impl MemoryLink {
    pub(in crate::peers) async fn disconnect(mut self) {
        self.stop.cancel();
        (&mut self.driver)
            .await
            .expect("the in-memory byte link must stop cleanly");
    }
}

impl Drop for MemoryLink {
    fn drop(&mut self) {
        self.stop.cancel();
    }
}

pub(in crate::peers) async fn connect(
    client: (&Arc<BetaHost>, &Session, SocketAddr),
    server: (&Arc<BetaHost>, &Session, SocketAddr),
    expected_pin: Option<PeerPin>,
) -> Result<(PeerChannel, PeerChannel, MemoryLink), HostError> {
    connect_until(client, server, expected_pin, || false).await
}

/// Break the link before forwarding the next client bytes that match the fault
/// condition. The driver sees encrypted bytes and leaves both services intact.
pub(in crate::peers) async fn connect_until(
    (client, client_owner, client_addr): (&Arc<BetaHost>, &Session, SocketAddr),
    (server, server_owner, server_addr): (&Arc<BetaHost>, &Session, SocketAddr),
    expected_pin: Option<PeerPin>,
    disconnect_before_send: impl FnMut() -> bool + Send + 'static,
) -> Result<(PeerChannel, PeerChannel, MemoryLink), HostError> {
    connect_scoped(
        (client, client_owner, client_addr),
        (server, server_owner, server_addr),
        expected_pin,
        PeerTransportOptions::default(),
        PeerCancellation::new(),
        false,
        disconnect_before_send,
    )
    .await
}

async fn connect_scoped(
    (client, client_owner, client_addr): (&Arc<BetaHost>, &Session, SocketAddr),
    (server, server_owner, server_addr): (&Arc<BetaHost>, &Session, SocketAddr),
    expected_pin: Option<PeerPin>,
    options: PeerTransportOptions,
    cancel: PeerCancellation,
    stall: bool,
    mut disconnect_before_send: impl FnMut() -> bool + Send + 'static,
) -> Result<(PeerChannel, PeerChannel, MemoryLink), HostError> {
    let (client_wire, client_peer) = tokio::io::duplex(64 * 1024);
    let (server_wire, server_peer) = tokio::io::duplex(64 * 1024);
    let stop = PeerCancellation::new();
    let stop_driver = stop.clone();
    let driver = tokio::spawn(async move {
        let (mut from_client, mut to_client) = tokio::io::split(client_peer);
        let (mut from_server, mut to_server) = tokio::io::split(server_peer);
        let forward_client = async {
            let mut bytes = [0; 16 * 1024];
            while let Ok(count) = from_client.read(&mut bytes).await {
                if count == 0 {
                    break;
                }
                if disconnect_before_send() {
                    if stall {
                        std::future::pending::<()>().await;
                    }
                    break;
                }
                if to_server.write_all(&bytes[..count]).await.is_err() {
                    break;
                }
            }
        };
        tokio::select! {
            _ = stop_driver.cancelled() => {},
            _ = forward_client => {},
            _ = tokio::io::copy(&mut from_server, &mut to_client) => {},
        }
    });
    let link = MemoryLink { stop, driver };
    let pin_mismatch = Arc::new(AtomicBool::new(false));
    let client_identity = client.transport_identity(client_owner)?;
    let server_identity = server.transport_identity(server_owner)?;
    let configs = (
        client_config_for_key(
            client_identity.certified.clone(),
            expected_pin,
            pin_mismatch.clone(),
        )?,
        server_config(&server_identity)?,
    );
    let server_name = ServerName::try_from("exomind-peer.invalid")
        .unwrap()
        .to_owned();
    let (outgoing, incoming) = tokio::time::timeout(options.handshake_timeout, async move {
        tokio::join!(
            tokio_rustls::TlsConnector::from(configs.0).connect(server_name, client_wire),
            tokio_rustls::TlsAcceptor::from(configs.1).accept(server_wire),
        )
    })
    .await
    .map_err(|_| HostError::PeerTimeout)?;
    let outgoing = outgoing
        .map_err(|error| client_handshake_error(&error, pin_mismatch.load(Ordering::Acquire)))?;
    let incoming = incoming.map_err(|_| HostError::PeerTls)?;
    let bind = |host: &Arc<BetaHost>,
                owner: &Session,
                stream: tokio_rustls::TlsStream<DuplexStream>,
                addresses| {
        let ownership = ConnectionOwnership {
            _permit: host
                .peers
                .connections
                .clone()
                .try_acquire_owned()
                .map_err(|_| HostError::PeerBusy)?,
            _lease: host.peers.register(false)?,
        };
        bind_channel(
            host.clone(),
            owner.clone(),
            stream,
            cancel.clone(),
            options,
            ownership,
            addresses,
        )
        .map_err(|failure| failure.error)
    };
    Ok((
        bind(client, client_owner, outgoing.into(), (server_addr, None))?,
        bind(
            server,
            server_owner,
            incoming.into(),
            (client_addr, Some(server_addr)),
        )?,
        link,
    ))
}
