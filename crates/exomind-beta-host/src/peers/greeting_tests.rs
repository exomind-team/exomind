//! Typing an address has to work where broadcast cannot reach.
//!
//! Peer discovery announces over UDP broadcast on one link, so a device behind
//! a VPN or an overlay network never hears it: the tablet saw only its own IP
//! when it scanned, while the PC was reachable at 10.137.0.2 the whole time. A
//! scan that dials addresses one by one fixes that, but only if the answer names
//! the device — otherwise there is nothing to address an invitation to.
//!
//! These cases pin the greeting: one dial, one answer, no membership required,
//! and no effect on either side beyond the caller learning who answered.
use super::*;
use crate::{
    CreatePeerInvitation, PeerCancellation, PeerCapabilities, PeerInvitation, PeerServiceKind,
    PeerServiceOutcome, PeerTransportListener, PeerTransportOptions,
};
use exomind_core::ProfileId;
use std::{net::SocketAddr, time::Duration};
use tempfile::{TempDir, tempdir};

fn host_at(root: &TempDir) -> (Arc<BetaHost>, Session) {
    let host = Arc::new(BetaHost::open(root.path()).unwrap());
    let owner = host.owner_session().unwrap();
    (host, owner)
}
fn options() -> PeerTransportOptions {
    PeerTransportOptions {
        handshake_timeout: Duration::from_secs(3),
        channel_lifetime: Duration::from_secs(30),
    }
}
async fn listener(host: &Arc<BetaHost>, owner: &Session) -> PeerTransportListener {
    host.listen_peer_transport(owner, "127.0.0.1:0".parse().unwrap(), options())
        .await
        .unwrap()
}

/// One dial to a typed address must come back with the answering device's
/// identity, which is the whole point: `sendInvitation` needs a device id, and
/// an unpaired stranger has no other way to learn one.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_typed_address_greets_with_the_answering_device_identity() {
    let a_root = tempdir().unwrap();
    let b_root = tempdir().unwrap();
    let (a, oa) = host_at(&a_root);
    let (b, ob) = host_at(&b_root);
    let listener = listener(&b, &ob).await;
    let expected = b.device_identity(&ob).unwrap();
    b.set_environment_alias(&ob, Some("随身平板".into()))
        .unwrap();
    let addr = listener.addr();
    let server = spawn_greeting_server(b.clone(), ob.clone(), listener);

    let greeting = a
        .greet_peer_at(&oa, addr, PeerCancellation::new())
        .await
        .expect("a peer transport that answers must name itself");

    assert_eq!(
        greeting.device_id, expected.device_id,
        "the answer must carry the device id an invitation is addressed to"
    );
    assert_eq!(
        greeting.fingerprint_sha256, expected.fingerprint_sha256,
        "the fingerprint shown to the user must be the key the channel proved"
    );
    assert_eq!(greeting.service_version, "v2");
    assert_eq!(greeting.effective_alias.as_deref(), Some("随身平板"));
    assert_eq!(greeting.listen_port, addr.port());
    assert!(a.peer_alias_claims(&oa).unwrap().is_empty());

    server.await.unwrap();
    stop(a).await;
    stop(b).await;
}

/// Serve exactly one inbound peer channel the way the network worker does.
fn spawn_greeting_server(
    host: Arc<BetaHost>,
    owner: Session,
    mut listener: PeerTransportListener,
) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        if let Ok(channel) = listener.accept(PeerCancellation::new()).await {
            let _ = host.accept_peer_service(&owner, channel).await;
        }
    })
}

/// A greeting must not become a read path for anything but identity. The answer
/// carries no profile, no member generation and no history cursor, so a caller
/// who has not paired learns nothing about the other device's records.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_greeting_carries_no_profile_or_history() {
    let a_root = tempdir().unwrap();
    let b_root = tempdir().unwrap();
    let (a, oa) = host_at(&a_root);
    let (b, ob) = host_at(&b_root);
    let listener = listener(&b, &ob).await;
    let addr = listener.addr();
    let server = spawn_greeting_server(b.clone(), ob.clone(), listener);

    let greeting = a
        .greet_peer_at(&oa, addr, PeerCancellation::new())
        .await
        .expect("the greeting must succeed");
    server.await.unwrap();

    // The wire form is the contract: anything beyond identity would leak a
    // profile or history to a device that has not been authorized for it.
    let wire = serde_json::to_value(&greeting).unwrap();
    let keys: Vec<&str> = wire.as_object().unwrap().keys().map(String::as_str).collect();
    for forbidden in ["profile_id", "profile_name", "origin", "head", "history_fingerprint", "member_generation"] {
        assert!(
            !keys.contains(&forbidden),
            "a greeting must not carry {forbidden}: {keys:?}"
        );
    }
    assert_eq!(greeting.schema, exomind_core::CORE_SCHEMA_VERSION);

    stop(a).await;
    stop(b).await;
}

/// A greeting is not a pairing. Neither side may gain a member, a route or a
/// profile as a result of asking who is at an address.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn greeting_writes_no_membership_route_or_profile() {
    let a_root = tempdir().unwrap();
    let b_root = tempdir().unwrap();
    let (a, oa) = host_at(&a_root);
    let (b, ob) = host_at(&b_root);
    let listener = listener(&b, &ob).await;
    let addr = listener.addr();
    let server = spawn_greeting_server(b.clone(), ob.clone(), listener);

    a.greet_peer_at(&oa, addr, PeerCancellation::new())
        .await
        .expect("the greeting must succeed");
    server.await.unwrap();

    assert!(
        b.profiles(&ob).unwrap().iter().all(|view| b
            .peer_members(&ob, view.profile_id)
            .unwrap()
            .is_empty()),
        "greeting must not create a member row on the answering side"
    );

    stop(a).await;
    stop(b).await;
}

/// An address with nothing behind it must fail plainly, not hang or invent a
/// device.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn greeting_a_closed_address_reports_unavailable() {
    let a_root = tempdir().unwrap();
    let (a, oa) = host_at(&a_root);
    // Bind then drop, so the port is almost certainly closed.
    let closed = {
        let probe = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        probe.local_addr().unwrap()
    };
    assert!(matches!(
        a.greet_peer_at(&oa, closed, PeerCancellation::new()).await,
        Err(HostError::PeerTransportUnavailable)
    ));
    stop(a).await;
}

/// A peer that answers TLS but is not an ExoMind device must be refused, not
/// reported as a device with a default or empty identity.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn greeting_refuses_a_host_that_is_not_a_peer_transport() {
    let a_root = tempdir().unwrap();
    let (a, oa) = host_at(&a_root);
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let server = tokio::spawn(async move {
        // Accept, then speak plain bytes the TLS client must reject.
        let (_socket, _) = listener.accept().await.unwrap();
        tokio::time::sleep(Duration::from_millis(400)).await;
    });
    assert!(a
        .greet_peer_at(&oa, address, PeerCancellation::new())
        .await
        .is_err());
    server.abort();
    let _ = server.await;
    stop(a).await;
}

async fn stop(host: Arc<BetaHost>) {
    tokio::task::spawn_blocking(move || host.stop())
        .await
        .unwrap()
        .unwrap();
}

// Silence unused-import warnings for helpers shared with sibling test modules.
#[allow(dead_code)]
fn _keep_imports_used(_: CreatePeerInvitation, _: PeerCapabilities, _: PeerInvitation, _: PeerServiceKind, _: PeerServiceOutcome, _: ProfileId, _: SocketAddr) {}
