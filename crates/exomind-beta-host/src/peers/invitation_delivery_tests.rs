//! Delivery is not authorization. Every case here checks that a delivered
//! invitation lands in the inbox with nothing else changed: no member row, no
//! route, no profile fact on either side.
use super::*;
use crate::{
    CreatePeerInvitation, PeerCancellation, PeerCapabilities, PeerInvitation, PeerServiceKind,
    PeerServiceOutcome, PeerTransportListener, PeerTransportOptions,
};
use exomind_core::{DeviceId, ProfileId};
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
async fn channels(
    a: &Arc<BetaHost>,
    owner_a: &Session,
    b: &Arc<BetaHost>,
    owner_b: &Session,
    listener: &mut PeerTransportListener,
) -> (PeerChannel, PeerChannel) {
    let pin =
        PeerPin::from_sha256(&b.device_identity(owner_b).unwrap().fingerprint_sha256).unwrap();
    let client = a
        .connect_peer_transport(
            owner_a,
            listener.addr(),
            pin,
            options(),
            PeerCancellation::new(),
        )
        .await
        .unwrap();
    let server = listener.accept(PeerCancellation::new()).await.unwrap();
    (client, server)
}
fn invitation(a: &BetaHost, owner: &Session, p: ProfileId, address: SocketAddr) -> PeerInvitation {
    a.create_peer_invitation(
        owner,
        &CreatePeerInvitation {
            invitation_id: Uuid::new_v4(),
            profile_id: p,
            capabilities: PeerCapabilities::FULL,
            candidates: vec![address],
            ttl_seconds: 120,
        },
    )
    .unwrap()
    .invitation
    .unwrap()
}
async fn stop(host: Arc<BetaHost>) {
    tokio::task::spawn_blocking(move || host.stop())
        .await
        .unwrap()
        .unwrap();
}
fn local_profile(host: &BetaHost, owner: &Session) -> ProfileId {
    let profile = ProfileId::new();
    host.provision_profile(owner, profile, "收件测试").unwrap();
    profile
}

/// Drive one delivery end to end over the real service dispatch: A sends the
/// service header and the body, B reads the header and enqueues.
async fn deliver(
    a: &Arc<BetaHost>,
    owner_a: &Session,
    b: &Arc<BetaHost>,
    owner_b: &Session,
    listen: &mut PeerTransportListener,
    invitation: &PeerInvitation,
) -> Result<(), HostError> {
    let recipient = b.device_id;
    let (client, server) = channels(a, owner_a, b, owner_b, listen).await;
    let owner_a = owner_a.clone();
    let owner_b = owner_b.clone();
    let sender = tokio::spawn({
        let a = a.clone();
        let invitation = invitation.clone();
        async move {
            a.select_peer_service(
                &owner_a,
                &client,
                PeerServiceKind::Invite,
                None,
                Some(recipient),
                0,
            )
            .await?;
            a.deliver_invitation_over_transport(client, recipient, &invitation)
                .await
        }
    });
    let receiver = async { b.accept_peer_service(&owner_b, server).await };
    let (sent, received) = tokio::join!(sender, receiver);
    let sent = sent.map_err(|_| HostError::StatePoisoned)??;
    let _ = sent;
    match received? {
        PeerServiceOutcome::InvitationReceived => Ok(()),
        _ => Err(HostError::InvalidRequest),
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_delivered_invitation_lands_in_the_inbox_and_authorizes_nothing() {
    let (root_a, root_b) = (tempdir().unwrap(), tempdir().unwrap());
    let (a, owner_a) = host_at(&root_a);
    let (b, owner_b) = host_at(&root_b);
    let profile = local_profile(&a, &owner_a);
    let mut listen = listener(&b, &owner_b).await;
    let invite = invitation(&a, &owner_a, profile, listen.addr());

    deliver(&a, &owner_a, &b, &owner_b, &mut listen, &invite)
        .await
        .unwrap();

    let inbox = b.peers.inbox.list();
    assert_eq!(inbox.len(), 1, "exactly one undecided delivery");
    let entry = &inbox[0];
    assert_eq!(entry.invitation_id, invite.offer.invitation_id);
    assert_eq!(entry.profile_id, profile);
    assert_eq!(entry.sender_device_id, a.device_id);
    let local_name = a.environment_alias(&owner_a).unwrap();
    assert_eq!(
        entry.sender_alias.as_ref(),
        Some(&local_name.effective_alias)
    );
    assert!(b.peer_alias_claims(&owner_b).unwrap().is_empty());
    assert_eq!(
        entry.sender_fingerprint_sha256,
        a.device_identity(&owner_a).unwrap().fingerprint_sha256
    );

    // Delivery authorized nothing: B still has no such profile at all (so it
    // cannot even list members), and A has no member for B.
    assert!(
        matches!(
            b.peer_members(&owner_b, profile),
            Err(HostError::Core(exomind_core::CoreError::UnknownProfile))
        ),
        "a delivery must not provision a profile on the recipient"
    );
    // Issuing an invitation records the issuer's own local member row; what
    // must not exist is a member row for the *recipient*.
    assert!(
        a.peer_members(&owner_a, profile)
            .unwrap()
            .iter()
            .all(|member| member.device_id != b.device_id),
        "delivery must not create a membership row for the recipient"
    );

    // The text is the same one a manual paste would carry, so the existing
    // inspect/join path is still the only way in.
    let text = b
        .peers
        .inbox
        .take(invite.offer.invitation_id)
        .expect("decided entry")
        .invitation_text;
    let pasted: PeerInvitation = serde_json::from_str(&text).unwrap();
    assert_eq!(pasted.offer.invitation_id, invite.offer.invitation_id);
    assert_eq!(
        pasted.verified_offer().unwrap().issuer.device_id,
        a.device_id
    );
    assert!(b.peers.inbox.list().is_empty(), "taking removes the row");

    stop(a).await;
    stop(b).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_delivery_naming_another_device_is_rejected() {
    let (root_a, root_b) = (tempdir().unwrap(), tempdir().unwrap());
    let (a, owner_a) = host_at(&root_a);
    let (b, owner_b) = host_at(&root_b);
    let profile = local_profile(&a, &owner_a);
    let mut listen = listener(&b, &owner_b).await;
    let invite = invitation(&a, &owner_a, profile, listen.addr());

    let (client, server) = channels(&a, &owner_a, &b, &owner_b, &mut listen).await;
    // Address it to some third device: B must not treat it as its own.
    let other = DeviceId::new();
    let local = b.device_id;
    let owner_a_task = owner_a.clone();
    let sender = tokio::spawn({
        let a = a.clone();
        let invite = invite.clone();
        async move {
            a.select_peer_service(
                &owner_a_task,
                &client,
                PeerServiceKind::Invite,
                None,
                Some(local),
                0,
            )
            .await?;
            a.deliver_invitation_over_transport(client, other, &invite).await
        }
    });
    let owner_b_task = owner_b.clone();
    let receiver = async { b.accept_peer_service(&owner_b_task, server).await };
    let (sent, received) = tokio::join!(sender, receiver);
    assert!(
        received.is_err(),
        "recipient must refuse a foreign delivery"
    );
    assert!(
        sent.expect("sender task joined").is_err(),
        "sender learns the delivery failed"
    );
    assert!(b.peers.inbox.list().is_empty());

    stop(a).await;
    stop(b).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn an_expired_invitation_is_not_enqueued() {
    let (root_a, root_b) = (tempdir().unwrap(), tempdir().unwrap());
    let (a, owner_a) = host_at(&root_a);
    let (b, owner_b) = host_at(&root_b);
    let profile = local_profile(&a, &owner_a);
    let mut listen = listener(&b, &owner_b).await;
    let invite = a
        .create_peer_invitation(
            &owner_a,
            &CreatePeerInvitation {
                invitation_id: Uuid::new_v4(),
                profile_id: profile,
                capabilities: PeerCapabilities::FULL,
                candidates: vec![listen.addr()],
                // Shortest legal TTL; the delivery is attempted after it lapses.
                ttl_seconds: 1,
            },
        )
        .unwrap()
        .invitation
        .unwrap();
    tokio::time::sleep(Duration::from_millis(1200)).await;
    let result = deliver(&a, &owner_a, &b, &owner_b, &mut listen, &invite).await;
    assert!(result.is_err(), "an expired offer must be refused");
    assert!(b.peers.inbox.list().is_empty());

    stop(a).await;
    stop(b).await;
}

#[test]
fn the_inbox_is_bounded_and_drops_expired_rows() {
    let inbox = InvitationInbox::default();
    let entry = |index: usize, expires_at_unix_ms: i64| InboxEntry {
        view: ReceivedInvitation {
            invitation_id: Uuid::new_v4(),
            profile_id: ProfileId::new(),
            profile_name: format!("档案 {index}"),
            sender_device_id: DeviceId::new(),
            sender_fingerprint_sha256: "0".repeat(64),
            sender_alias: None,
            expires_at_unix_ms,
            received_at_ms: 1,
        },
        invitation_text: String::from("{}"),
    };
    assert!(inbox.push(entry(0, 1_000), 100).is_ok());
    // The same invitation id delivered twice is one decision, not two rows.
    let repeated = InboxEntry {
        view: ReceivedInvitation {
            invitation_id: inbox.list()[0].invitation_id,
            ..inbox.list()[0].clone()
        },
        invitation_text: String::from("{}"),
    };
    assert!(inbox.push(repeated, 100).is_ok());
    assert_eq!(inbox.list().len(), 1);
    // A full inbox refuses rather than evicting an undecided row.
    for index in 1..MAX_RECEIVED_INVITATIONS {
        assert!(inbox.push(entry(index, 1_000), 100).is_ok());
    }
    assert_eq!(inbox.list().len(), MAX_RECEIVED_INVITATIONS);
    assert!(matches!(
        inbox.push(entry(99, 1_000), 100),
        Err(Rejection::Full)
    ));
    // Expiry is a real boundary: a later delivery prunes the stale rows.
    assert!(
        inbox
            .push(entry(100, 10_000), MAX_RECEIVED_INVITATIONS.max(1) as i64 * 0 + 2_000)
            .is_ok()
    );
    let remaining = inbox.list();
    assert_eq!(remaining.len(), 1, "every expired row was dropped");
    assert_eq!(remaining[0].expires_at_unix_ms, 10_000);
}

#[test]
fn taking_an_expired_delivery_refuses_instead_of_handing_it_out() {
    let inbox = InvitationInbox::default();
    let live = InboxEntry {
        view: ReceivedInvitation {
            invitation_id: Uuid::new_v4(),
            profile_id: ProfileId::new(),
            profile_name: "有效".into(),
            sender_device_id: DeviceId::new(),
            sender_fingerprint_sha256: "0".repeat(64),
            sender_alias: None,
            expires_at_unix_ms: 1_000,
            received_at_ms: 1,
        },
        invitation_text: String::from("{}"),
    };
    let stale = InboxEntry {
        view: ReceivedInvitation {
            invitation_id: Uuid::new_v4(),
            expires_at_unix_ms: 500,
            ..live.view.clone()
        },
        invitation_text: String::from("{}"),
    };
    let live_id = live.view.invitation_id;
    let stale_id = stale.view.invitation_id;
    inbox.push(live, 100).unwrap();
    inbox.push(stale, 100).unwrap();
    assert!(inbox.take_live(live_id, 900).is_some(), "still valid");
    // The stale one is removed AND refused: it must not reappear on a retry.
    assert!(inbox.take_live(stale_id, 900).is_none());
    assert!(inbox.take_live(stale_id, 900).is_none());
    assert!(inbox.list().is_empty());
}

#[test]
fn declining_removes_only_the_named_delivery() {
    let inbox = InvitationInbox::default();
    let first = InboxEntry {
        view: ReceivedInvitation {
            invitation_id: Uuid::new_v4(),
            profile_id: ProfileId::new(),
            profile_name: "甲".into(),
            sender_device_id: DeviceId::new(),
            sender_fingerprint_sha256: "0".repeat(64),
            sender_alias: None,
            expires_at_unix_ms: 10_000,
            received_at_ms: 1,
        },
        invitation_text: String::from("{}"),
    };
    let second = InboxEntry {
        view: ReceivedInvitation {
            invitation_id: Uuid::new_v4(),
            ..first.view.clone()
        },
        invitation_text: String::from("{}"),
    };
    let first_id = first.view.invitation_id;
    let second_id = second.view.invitation_id;
    inbox.push(first, 100).unwrap();
    inbox.push(second, 100).unwrap();
    assert!(inbox.remove(first_id));
    assert!(!inbox.remove(first_id), "removing twice is not a success");
    let left = inbox.list();
    assert_eq!(left.len(), 1);
    assert_eq!(left[0].invitation_id, second_id);
}
