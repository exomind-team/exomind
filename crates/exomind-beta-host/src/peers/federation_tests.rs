//! These scenarios use independent on-disk Host roots and the complete peer
//! service handshake. Only the byte path between device addresses is simulated.
use super::transport::test_transport::{self, MemoryLink};
use super::*;
use exomind_core::{
    BeginStageCommand, CaptureCommand, CommandId, EventId, EventQuery, OriginalId, StageId,
    TimeblockAction, TimeblockCommand, TimeblockId, TimeblockPhase, TimerSpec,
};
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use tempfile::TempDir;
use uuid::Uuid;

struct Replica {
    root: TempDir,
    host: Arc<BetaHost>,
    owner: Session,
    address: SocketAddr,
}

impl Replica {
    fn new(address: &str) -> Self {
        // The macOS temp path can traverse /var, which is a symlink.
        // Host roots must have real ancestors even when created by a test.
        let parent = std::env::temp_dir().canonicalize().unwrap();
        let root = tempfile::tempdir_in(parent).unwrap();
        let host = Arc::new(BetaHost::open(root.path()).unwrap());
        let owner = host.owner_session().unwrap();
        Self {
            root,
            host,
            owner,
            address: address.parse().unwrap(),
        }
    }

    async fn restart_at(&mut self, address: &str) {
        let device = self.host.device_id;
        self.stop().await;
        self.host = Arc::new(BetaHost::open(self.root.path()).unwrap());
        self.owner = self.host.owner_session().unwrap();
        self.address = address.parse().unwrap();
        assert_eq!(device, self.host.device_id);
    }

    async fn stop(&self) {
        let host = self.host.clone();
        tokio::task::spawn_blocking(move || host.stop())
            .await
            .unwrap()
            .unwrap();
    }

    fn pin(&self) -> PeerPin {
        PeerPin::from_sha256(
            &self
                .host
                .device_identity(&self.owner)
                .unwrap()
                .fingerprint_sha256,
        )
        .unwrap()
    }

    fn invite(&self, profile: ProfileId) -> PeerInvitation {
        self.host
            .create_peer_invitation(
                &self.owner,
                &CreatePeerInvitation {
                    invitation_id: Uuid::new_v4(),
                    profile_id: profile,
                    capabilities: PeerCapabilities::FULL,
                    candidates: vec![self.address],
                    ttl_seconds: 60,
                },
            )
            .unwrap()
            .invitation
            .unwrap()
    }

    fn record(&self, profile: ProfileId, text: &str) -> EventId {
        let event_id = EventId::new();
        let human = self
            .host
            .native_human_session(&self.owner, profile)
            .unwrap();
        self.host
            .capture(
                &human,
                &CaptureCommand {
                    command_id: CommandId::new(),
                    event_id,
                    profile_id: profile,
                    occurred_at_ms: 1794680000000,
                    text: text.into(),
                    tags: vec![],
                    originals: vec![],
                },
            )
            .unwrap();
        event_id
    }

    fn facts(&self, profile: ProfileId) -> HashSet<EventId> {
        let human = self
            .host
            .native_human_session(&self.owner, profile)
            .unwrap();
        let page = self
            .host
            .events_page(
                &human,
                profile,
                &EventQuery {
                    limit: 100,
                    ..Default::default()
                },
            )
            .unwrap();
        let count = page.items.len();
        let events = page
            .items
            .into_iter()
            .map(|event| event.event_id)
            .collect::<HashSet<_>>();
        assert_eq!(
            events.len(),
            count,
            "a replica must not store a record twice"
        );
        events
    }

    fn timer_action(&self, profile: ProfileId, action: TimeblockAction) {
        let human = self
            .host
            .native_human_session(&self.owner, profile)
            .unwrap();
        let expected_revision = self
            .host
            .timeblock_snapshot(&human, profile)
            .unwrap()
            .revision;
        self.host
            .apply_timeblock(
                &human,
                &TimeblockCommand {
                    command_id: CommandId::new(),
                    event_id: EventId::new(),
                    profile_id: profile,
                    expected_revision,
                    action,
                },
            )
            .unwrap();
    }

    fn assert_ready(&self, profile: ProfileId, peer: &Self) {
        let members = self.host.peer_members(&self.owner, profile).unwrap();
        assert!(
            members
                .iter()
                .any(|member| member.device_id == peer.host.device_id
                    && member.state == PeerJoinState::Ready
                    && !member.revoked)
        );
    }

    fn remove(&self, profile: ProfileId, peer: &Self) {
        let members = self.host.peer_members(&self.owner, profile).unwrap();
        let member = members
            .iter()
            .find(|member| member.device_id == peer.host.device_id)
            .unwrap();
        self.host
            .remove_peer_member(&self.owner, profile, peer.host.device_id, member.generation)
            .unwrap();
    }

    async fn dial(
        &self,
        address: SocketAddr,
        target: &Self,
        pin: Option<PeerPin>,
    ) -> Result<(PeerChannel, PeerChannel, MemoryLink), HostError> {
        if address != target.address {
            return Err(HostError::PeerTransportUnavailable);
        }
        test_transport::connect(
            (&self.host, &self.owner, self.address),
            (&target.host, &target.owner, target.address),
            pin,
        )
        .await
    }
}

async fn join(joiner: &Replica, issuer: &Replica, invite: &PeerInvitation) {
    join_with_claim(joiner, issuer, invite, Uuid::new_v4()).await;
}

async fn join_with_claim(joiner: &Replica, issuer: &Replica, invite: &PeerInvitation, claim: Uuid) {
    let address = invite.offer.candidates[0];
    let pin = PeerPin::from_sha256(&invite.offer.issuer.fingerprint_sha256).unwrap();
    let (client, server, link) = joiner.dial(address, issuer, Some(pin)).await.unwrap();
    let applying = async {
        joiner
            .host
            .select_peer_service(
                &joiner.owner,
                &client,
                PeerServiceKind::Join,
                None,
                None,
                joiner.address.port(),
            )
            .await
            .unwrap();
        joiner
            .host
            .join_peer_profile_over_transport(&joiner.owner, invite, claim, client)
            .await
            .unwrap()
    };
    let (received, offered) = tokio::join!(
        applying,
        issuer.host.accept_peer_service(&issuer.owner, server)
    );
    assert_eq!(received.state, PeerJoinState::Ready);
    assert!(
        matches!(offered.unwrap(), PeerServiceOutcome::Joined(status)
        if status.state == PeerJoinState::Ready && status.remote_ready_observed)
    );
    assert!(received.remote_ready_observed);
    joiner.assert_ready(invite.offer.profile_id, issuer);
    issuer.assert_ready(invite.offer.profile_id, joiner);
    link.disconnect().await;
}

async fn direct_invitation(
    issuer: &Replica,
    joiner: &Replica,
    profile: ProfileId,
) -> PeerInvitation {
    let (client, server, link) = issuer.dial(joiner.address, joiner, None).await.unwrap();
    let (greeting, answered) = tokio::join!(
        issuer.host.greet_over_transport(&issuer.owner, &client),
        joiner.host.accept_peer_service(&joiner.owner, server),
    );
    let greeting = greeting.unwrap();
    assert_eq!(greeting.device_id, joiner.host.device_id);
    assert!(matches!(
        answered.unwrap(),
        PeerServiceOutcome::Greeted { .. }
    ));
    drop(client);
    link.disconnect().await;

    let invite = issuer.invite(profile);
    let pin = PeerPin::from_sha256(&greeting.fingerprint_sha256).unwrap();
    let (client, server, link) = issuer
        .dial(joiner.address, joiner, Some(pin))
        .await
        .unwrap();
    let delivering = async {
        issuer
            .host
            .select_peer_service(
                &issuer.owner,
                &client,
                PeerServiceKind::Invite,
                None,
                Some(greeting.device_id),
                0,
            )
            .await
            .unwrap();
        issuer
            .host
            .deliver_invitation_over_transport(client, greeting.device_id, &invite)
            .await
            .unwrap();
    };
    let ((), delivered) = tokio::join!(
        delivering,
        joiner.host.accept_peer_service(&joiner.owner, server)
    );
    assert!(matches!(
        delivered.unwrap(),
        PeerServiceOutcome::InvitationReceived
    ));
    assert!(
        joiner.host.profiles(&joiner.owner).unwrap().is_empty(),
        "delivery must not create a profile"
    );
    let inbox = PeerNetwork::new(joiner.host.clone(), joiner.owner.clone()).unwrap();
    assert_eq!(inbox.received_invitations().len(), 1);
    let invitation = serde_json::from_str(
        &inbox
            .take_received_invitation(invite.offer.invitation_id)
            .unwrap(),
    )
    .unwrap();
    link.disconnect().await;
    invitation
}

async fn sync(sender: &Replica, receiver: &Replica, profile: ProfileId) -> PeerSyncResult {
    let (client, server, link) = sender
        .dial(receiver.address, receiver, Some(receiver.pin()))
        .await
        .unwrap();
    let exchange = async {
        sender
            .host
            .select_peer_service(
                &sender.owner,
                &client,
                PeerServiceKind::Sync,
                Some(profile),
                Some(receiver.host.device_id),
                sender.address.port(),
            )
            .await
            .unwrap();
        sender
            .host
            .synchronize_peer_profile_over_transport(
                &sender.owner,
                profile,
                receiver.host.device_id,
                client,
                Default::default(),
            )
            .await
            .unwrap()
    };
    let (result, remote) = tokio::join!(
        exchange,
        receiver.host.accept_peer_service(&receiver.owner, server)
    );
    assert!(
        matches!(remote.unwrap(), PeerServiceOutcome::Synchronized { result, .. } if result.events_complete)
    );
    assert!(result.events_complete);
    link.disconnect().await;
    result
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn three_hosts_share_incremental_facts_and_timeblock_history_after_restart() {
    let desktop = Replica::new("192.0.2.10:43344");
    let tablet = Replica::new("192.0.2.11:43344");
    let mut phone = Replica::new("192.0.2.12:43344");
    let profile = ProfileId::new();
    desktop
        .host
        .provision_profile(&desktop.owner, profile, "Three replicas")
        .unwrap();
    let first = desktop.record(profile, "Existing record");
    join(&tablet, &desktop, &desktop.invite(profile)).await;
    join(
        &phone,
        &desktop,
        &direct_invitation(&desktop, &phone, profile).await,
    )
    .await;
    sync(&tablet, &desktop, profile).await;
    sync(&phone, &desktop, profile).await;
    assert_eq!(phone.facts(profile), HashSet::from([first]));

    let block_id = TimeblockId::new();
    desktop.timer_action(
        profile,
        TimeblockAction::Start {
            block_id,
            name: "Joint time block".into(),
            note: String::new(),
            timer: TimerSpec::CountUp,
        },
    );
    sync(&tablet, &desktop, profile).await;
    tablet.timer_action(profile, TimeblockAction::Pause { block_id });
    let tablet_record = tablet.record(profile, "While the phone is offline");
    sync(&tablet, &desktop, profile).await;

    let phone_record = phone.record(profile, "Written independently on the phone");
    let (client, server, link) = phone
        .dial(desktop.address, &desktop, Some(desktop.pin()))
        .await
        .unwrap();
    let continuing = phone.host.clone();
    let owner = phone.owner.clone();
    let peer = desktop.host.device_id;
    let attempt = tokio::spawn(async move {
        continuing
            .synchronize_peer_profile_over_transport(
                &owner,
                profile,
                peer,
                client,
                Default::default(),
            )
            .await
    });
    // Let the production sender begin a session, then cut the byte stream
    // before the receiver can acknowledge the hello.
    assert!(!server.read_frame().await.unwrap().is_empty());
    link.disconnect().await;
    assert!(attempt.await.unwrap().is_err());
    drop(server);
    assert_eq!(
        desktop.facts(profile),
        HashSet::from([first, tablet_record])
    );
    assert_eq!(phone.facts(profile), HashSet::from([first, phone_record]));

    phone.restart_at("192.0.2.12:43344").await;
    let recovered = sync(&phone, &desktop, profile).await;
    assert_eq!(recovered.local_projection_complete, Some(true));
    assert!(recovered.sent_facts > 0 && recovered.received_facts > 0);
    let human = phone
        .host
        .native_human_session(&phone.owner, profile)
        .unwrap();
    let active = phone
        .host
        .timeblock_snapshot(&human, profile)
        .unwrap()
        .active
        .unwrap();
    assert_eq!(active.block_id, block_id);
    assert_eq!(active.phase, TimeblockPhase::Paused);
    sync(&tablet, &desktop, profile).await;
    let expected = HashSet::from([first, tablet_record, phone_record]);
    for device in [&desktop, &tablet, &phone] {
        assert_eq!(device.facts(profile), expected);
        device.stop().await;
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn deleting_the_original_issuer_does_not_require_unpairing_other_replicas() {
    let desktop = Replica::new("192.0.2.50:43344");
    let tablet = Replica::new("192.0.2.51:43344");
    let phone = Replica::new("192.0.2.52:43344");
    let profile = ProfileId::new();
    tablet
        .host
        .provision_profile(&tablet.owner, profile, "Existing three-device profile")
        .unwrap();
    join(&desktop, &tablet, &tablet.invite(profile)).await;
    join(&phone, &desktop, &desktop.invite(profile)).await;
    let retained = phone.record(profile, "Phone keeps its existing pairing");
    sync(&phone, &desktop, profile).await;

    desktop.remove(profile, &tablet);
    tablet.remove(profile, &desktop);
    desktop.assert_ready(profile, &phone);
    join(&desktop, &tablet, &tablet.invite(profile)).await;
    sync(&desktop, &tablet, profile).await;
    desktop.assert_ready(profile, &phone);
    let new = tablet.record(profile, "Tablet returns without disturbing the phone");
    sync(&desktop, &tablet, profile).await;
    sync(&phone, &desktop, profile).await;
    let reauthorization = tablet.invite(profile);
    let claim = Uuid::new_v4();
    let request = tablet
        .host
        .peer_replacement_request(
            &tablet.owner,
            profile,
            desktop.host.device_id,
            reauthorization.offer.invitation_id,
            claim,
        )
        .unwrap();
    tablet
        .host
        .approve_peer_invitation_replacement(&tablet.owner, &request)
        .unwrap();
    let expectation = desktop
        .host
        .peer_rejoin_expectation(&desktop.owner, profile, tablet.host.device_id)
        .unwrap()
        .unwrap();
    desktop
        .host
        .prepare_peer_rejoin(&desktop.owner, &reauthorization, claim, &expectation)
        .expect("an independent local profile membership may explicitly reauthorize this peer");
    join_with_claim(&desktop, &tablet, &reauthorization, claim).await;
    sync(&phone, &desktop, profile).await;
    {
        let mut state = desktop.host.active_state().unwrap();
        state
            .resources
            .as_mut()
            .unwrap()
            .persistence
            .auth
            .execute(
                "DELETE FROM peer_members WHERE profile_id=?1 AND device_id=?2",
                [profile.to_string(), tablet.host.device_id.to_string()],
            )
            .unwrap();
    }
    let repairs = desktop
        .host
        .peer_pairing_check(&desktop.owner, profile)
        .unwrap();
    assert_eq!(repairs.len(), 1);
    assert!(
        !repairs[0].can_rebuild,
        "a shared independent local row cannot choose between superseded peer receipts"
    );
    sync(&phone, &desktop, profile).await;
    for device in [&desktop, &tablet, &phone] {
        assert_eq!(device.facts(profile), HashSet::from([retained, new]));
        device.stop().await;
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn clearing_a_profile_removes_orphaned_pairings_and_preserves_facts() {
    let desktop = Replica::new("192.0.2.30:43344");
    let tablet = Replica::new("192.0.2.31:43344");
    let profile = ProfileId::new();
    let unrelated = ProfileId::new();
    desktop
        .host
        .provision_profile(&desktop.owner, profile, "Reset only this profile")
        .unwrap();
    desktop
        .host
        .provision_profile(&desktop.owner, unrelated, "Keep this profile")
        .unwrap();
    join(&tablet, &desktop, &desktop.invite(profile)).await;
    let bytes = b"Original data retained across pairing reset";
    let original_id = OriginalId::new();
    let stage_id = StageId::new();
    let human = desktop
        .host
        .native_human_session(&desktop.owner, profile)
        .unwrap();
    desktop
        .host
        .begin_stage(
            &human,
            &BeginStageCommand {
                profile_id: profile,
                stage_id,
                original_id,
                expected_sha256: format!("{:x}", Sha256::digest(bytes)),
                byte_length: bytes.len() as u64,
                file_name: "retained.txt".into(),
                media_type: "text/plain".into(),
            },
        )
        .unwrap();
    desktop
        .host
        .write_stage_chunk(&human, profile, stage_id, 0, bytes)
        .unwrap();
    let original = desktop
        .host
        .verify_stage(&human, profile, stage_id)
        .unwrap()
        .original;
    let old = EventId::new();
    desktop
        .host
        .capture(
            &human,
            &CaptureCommand {
                command_id: CommandId::new(),
                event_id: old,
                profile_id: profile,
                occurred_at_ms: 1794680000000,
                text: "Retained across pairing reset".into(),
                tags: vec![],
                originals: vec![original],
            },
        )
        .unwrap();
    assert!(
        sync(&tablet, &desktop, profile)
            .await
            .local_missing_originals
    );
    let (client, server, link) = tablet
        .dial(desktop.address, &desktop, Some(desktop.pin()))
        .await
        .unwrap();
    let download = async {
        tablet
            .host
            .select_peer_service(
                &tablet.owner,
                &client,
                PeerServiceKind::Originals,
                Some(profile),
                Some(desktop.host.device_id),
                tablet.address.port(),
            )
            .await
            .unwrap();
        tablet
            .host
            .download_peer_original_over_transport(
                &tablet.owner,
                profile,
                desktop.host.device_id,
                original_id,
                client,
                Default::default(),
            )
            .await
            .unwrap();
    };
    let ((), source) = tokio::join!(
        download,
        desktop.host.accept_peer_service(&desktop.owner, server)
    );
    assert!(matches!(
        source.unwrap(),
        PeerServiceOutcome::OriginalTransferred { .. }
    ));
    link.disconnect().await;
    let retired = desktop.invite(profile);
    let other_invite = desktop.invite(unrelated);
    // Simulate legacy data: pairing receipts survive a missing member row.
    {
        let mut state = desktop.host.active_state().unwrap();
        state
            .resources
            .as_mut()
            .unwrap()
            .persistence
            .auth
            .execute(
                "DELETE FROM peer_members WHERE profile_id=?1 AND device_id=?2",
                [profile.to_string(), tablet.host.device_id.to_string()],
            )
            .unwrap();
    }
    desktop
        .host
        .clear_profile_pairings(&desktop.owner, profile)
        .unwrap();
    tablet
        .host
        .clear_profile_pairings(&tablet.owner, profile)
        .unwrap();
    assert!(
        desktop
            .host
            .peer_pairing_check(&desktop.owner, profile)
            .unwrap()
            .is_empty()
    );
    assert!(matches!(
        desktop
            .host
            .peer_invitation_status(&desktop.owner, retired.offer.invitation_id),
        Err(HostError::NotFound)
    ));
    assert!(
        desktop
            .host
            .peer_invitation_status(&desktop.owner, other_invite.offer.invitation_id)
            .is_ok()
    );
    for device in [&desktop, &tablet] {
        assert_eq!(device.facts(profile), HashSet::from([old]));
        let reader = device
            .host
            .native_human_session(&device.owner, profile)
            .unwrap();
        let original = device
            .host
            .read_original_range(&reader, profile, original_id, 0, bytes.len())
            .unwrap();
        assert_eq!(original.bytes, bytes);
    }
    join(&tablet, &desktop, &desktop.invite(profile)).await;
    let new = tablet.record(profile, "New after pairing reset");
    sync(&tablet, &desktop, profile).await;
    assert_eq!(desktop.facts(profile), HashSet::from([old, new]));
    desktop.stop().await;
    tablet.stop().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn changed_address_and_reverse_pairing_preserve_the_same_profile() {
    let mut desktop = Replica::new("192.0.2.20:43344");
    let tablet = Replica::new("192.0.2.21:43344");
    let profile = ProfileId::new();
    desktop
        .host
        .provision_profile(&desktop.owner, profile, "Retained profile")
        .unwrap();
    join(&tablet, &desktop, &desktop.invite(profile)).await;
    let first = desktop.record(profile, "Expected on both sides before the move");
    sync(&tablet, &desktop, profile).await;

    let (old_client, old_server, old_link) = tablet
        .dial(desktop.address, &desktop, Some(desktop.pin()))
        .await
        .unwrap();
    let old_scope = desktop
        .host
        .peer_profile_scope(&old_server, profile, tablet.host.device_id)
        .unwrap();
    desktop.remove(profile, &tablet);
    tablet.remove(profile, &desktop);
    // Establish a new authorization with the same device keys in the same
    // process. An in-flight operation from the removed pairing must stay dead.
    join(&tablet, &desktop, &desktop.invite(profile)).await;
    assert!(
        matches!(
            desktop.host.peer_sync_permissions(&old_server, &old_scope),
            Err(HostError::PeerMemberGenerationStale)
        ),
        "a removed pairing's live channel cannot acquire the new pairing's permissions"
    );
    drop((old_client, old_server));
    old_link.disconnect().await;

    let old_address = desktop.address;
    let old_pin = desktop.pin();
    desktop.restart_at("198.51.100.20:43345").await;
    assert_eq!(desktop.pin(), old_pin);
    assert!(matches!(
        tablet.dial(old_address, &desktop, Some(old_pin)).await,
        Err(HostError::PeerTransportUnavailable)
    ));
    let offline = tablet.record(profile, "New after the old address disappeared");
    desktop.remove(profile, &tablet);
    tablet.remove(profile, &desktop);

    let invite = tablet.invite(profile);
    join(&desktop, &tablet, &invite).await;
    let result = sync(&desktop, &tablet, profile).await;
    assert_eq!(
        result.sent_facts, 0,
        "the peer already confirmed the older fact"
    );
    assert_eq!(
        result.received_facts, 1,
        "the new connection should catch up incrementally"
    );
    let all = HashSet::from([first, offline]);
    assert_eq!(desktop.facts(profile), all);
    assert_eq!(tablet.facts(profile), all);
    assert!(
        tablet
            .host
            .peer_routes(&tablet.owner)
            .unwrap()
            .iter()
            .any(|route| route.profile == profile
                && route.device == desktop.host.device_id
                && route.endpoints.contains(&desktop.address))
    );
    desktop.stop().await;
    tablet.stop().await;
}
