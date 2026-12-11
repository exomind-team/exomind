//! In-process byte transport. The hosts still negotiate real TLS 1.3, use
//! their persisted keys, and run the production framing and services.
use super::*;
use tokio::io::DuplexStream;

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
    (client, client_owner, client_addr): (&Arc<BetaHost>, &Session, SocketAddr),
    (server, server_owner, server_addr): (&Arc<BetaHost>, &Session, SocketAddr),
    expected_pin: Option<PeerPin>,
) -> Result<(PeerChannel, PeerChannel, MemoryLink), HostError> {
    let (client_wire, mut client_peer) = tokio::io::duplex(64 * 1024);
    let (server_wire, mut server_peer) = tokio::io::duplex(64 * 1024);
    let stop = PeerCancellation::new();
    let stop_driver = stop.clone();
    let driver = tokio::spawn(async move {
        tokio::select! {
            _ = stop_driver.cancelled() => {},
            _ = tokio::io::copy_bidirectional(&mut client_peer, &mut server_peer) => {},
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
    let options = PeerTransportOptions::default();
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
            PeerCancellation::new(),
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
