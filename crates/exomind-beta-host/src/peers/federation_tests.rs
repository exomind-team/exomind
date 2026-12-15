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

#[path = "handoff_tests.rs"]
mod handoff_tests;
#[path = "member_tests.rs"]
mod member_tests;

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
        self.capture(profile, text, vec![])
    }

    fn capture(
        &self,
        profile: ProfileId,
        text: &str,
        originals: Vec<exomind_core::OriginalRef>,
    ) -> EventId {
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
                    originals,
                },
            )
            .unwrap();
        event_id
    }

    fn stage_original(
        &self,
        profile: ProfileId,
        bytes: &[u8],
        file_name: &str,
        media_type: &str,
    ) -> exomind_core::OriginalRef {
        let stage_id = StageId::new();
        let human = self
            .host
            .native_human_session(&self.owner, profile)
            .unwrap();
        self.host
            .begin_stage(
                &human,
                &BeginStageCommand {
                    profile_id: profile,
                    stage_id,
                    original_id: OriginalId::new(),
                    expected_sha256: format!("{:x}", Sha256::digest(bytes)),
                    byte_length: bytes.len() as u64,
                    file_name: file_name.into(),
                    media_type: media_type.into(),
                },
            )
            .unwrap();
        self.host
            .write_stage_chunk(&human, profile, stage_id, 0, bytes)
            .unwrap();
        self.host
            .verify_stage(&human, profile, stage_id)
            .unwrap()
            .original
    }

    fn original_bytes(&self, profile: ProfileId, id: OriginalId, length: usize) -> Option<Vec<u8>> {
        let human = self
            .host
            .native_human_session(&self.owner, profile)
            .unwrap();
        match self
            .host
            .read_original_range(&human, profile, id, 0, length)
        {
            Ok(chunk) => Some(chunk.bytes),
            Err(HostError::Core(exomind_core::CoreError::OriginalNotReady)) => None,
            Err(error) => panic!("could not read the referenced original: {error:?}"),
        }
    }

    fn facts(&self, profile: ProfileId) -> HashSet<EventId> {
        let human = self
            .host
            .native_human_session(&self.owner, profile)
            .unwrap();
        let mut query = EventQuery::default();
        let mut events = HashSet::new();
        loop {
            let page = self.host.events_page(&human, profile, &query).unwrap();
            query.through.get_or_insert(page.highwater);
            for event in page.items {
                assert!(events.insert(event.event_id), "duplicate replicated event");
            }
            let Some(before) = page.next_before else {
                return events;
            };
            assert!(query.before.is_none_or(|previous| before < previous));
            query.before = Some(before);
        }
    }

    fn inventory(&self, profile: ProfileId) -> Vec<exomind_core::OriginSnapshot> {
        let state = self.host.active_state().unwrap();
        let core = &crate::resources(&state).unwrap().core;
        let reader = core.local_human(profile).unwrap();
        core.origin_inventory(&reader, profile, 3).unwrap()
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

    fn lose_route(&self, profile: ProfileId, peer: &Self) {
        let mut state = self.host.active_state().unwrap();
        let auth = &mut state.resources.as_mut().unwrap().persistence.auth;
        let tx = auth.transaction().unwrap();
        super::connection_store::forget_device_topology_in_tx(
            &tx,
            self.host.device_id,
            profile,
            peer.host.device_id,
        )
        .unwrap();
        tx.commit().unwrap();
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
    let advertised = issuer.host.environment_alias(&issuer.owner).unwrap();
    assert_eq!(
        inbox.received_invitations()[0].sender_alias,
        Some(advertised.effective_alias)
    );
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
    sync_at(sender, receiver, profile, receiver.address).await
}

async fn sync_at(
    sender: &Replica,
    receiver: &Replica,
    profile: ProfileId,
    address: SocketAddr,
) -> PeerSyncResult {
    let (result, remote) = exchange_at(sender, receiver, profile, address).await;
    assert!(remote.events_complete);
    assert!(result.events_complete);
    result
}

async fn exchange_at(
    sender: &Replica,
    receiver: &Replica,
    profile: ProfileId,
    address: SocketAddr,
) -> (PeerSyncResult, PeerSyncResult) {
    let (client, server, link) = sender
        .dial(address, receiver, Some(receiver.pin()))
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
    let PeerServiceOutcome::Synchronized { result: received, .. } = remote.unwrap() else {
        panic!("expected a sync result");
    };
    link.disconnect().await;
    (result, received)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn controller_recovers_a_lost_finished_then_moves_the_same_pairing_to_another_address() {
    let desktop = Replica::new("192.0.2.60:43344");
    let phone = Replica::new("192.0.2.61:43344");
    let other = Replica::new("192.0.2.62:43344");
    let profile = ProfileId::new();
    desktop
        .host
        .provision_profile(&desktop.owner, profile, "One-way overlay")
        .unwrap();
    let first = desktop.record(profile, "Existing fact");
    let invite = desktop.invite(profile);
    let claim = Uuid::new_v4();
    let peer = desktop.host.device_id;
    let link = test_transport::DialTable::install(&phone.host, phone.address);
    link.reserve_manual_dials();
    let network = PeerNetwork::new(phone.host.clone(), phone.owner.clone()).unwrap();
    let endpoint = desktop.address;
    link.serve(endpoint, &desktop.host, &desktop.owner);
    let preflight = network
        .inspect_invitation_endpoint_reports(&invite)
        .await
        .unwrap();
    assert_eq!(preflight[0]["disposition"], "reachable");
    assert!(phone.host.profiles(&phone.owner).unwrap().is_empty());
    assert!(phone.host.peer_routes(&phone.owner).unwrap().is_empty());

    link.interrupt_after_ready(claim);
    let (_, reports) = network
        .join_with_route_diagnosed(&invite, claim, Some(endpoint))
        .await
        .expect_err("the issuer never received Finished");
    assert_eq!(reports[0]["error_code"], "join_confirmation_lost");
    phone.assert_ready(profile, &desktop);
    desktop.assert_ready(profile, &phone);
    assert!(
        !desktop
            .host
            .peer_join_status(&desktop.owner, claim)
            .unwrap()
            .remote_ready_observed
    );
    let before = phone.host.peer_members(&phone.owner, profile).unwrap();
    let second = phone.record(profile, "While disconnected");
    link.offline();
    assert!(matches!(
        network.sync_now(profile, peer).await,
        Err(HostError::PeerTransportUnavailable)
    ));
    link.serve(other.address, &other.host, &other.owner);
    assert!(matches!(
        network
            .sync_now_at(profile, peer, Some(other.address))
            .await,
        Err(HostError::PeerPinMismatch)
    ));
    assert_eq!(
        network.status(profile).unwrap().peers[0].endpoints,
        [endpoint.to_string()]
    );
    assert!(other.host.profiles(&other.owner).unwrap().is_empty());
    let moved = "198.51.100.60:48123".parse().unwrap();
    link.serve(moved, &desktop.host, &desktop.owner);
    // The ACK and facts commit independently of saving a preferred route.
    // Abort only this fixture's next route update, with the real SQLite writer.
    let route_trigger = |sql| {
        let state = phone.host.active_state().unwrap();
        crate::resources(&state)
            .unwrap()
            .persistence
            .auth
            .execute_batch(sql)
            .unwrap();
    };
    route_trigger(
        "CREATE TEMP TRIGGER refuse_promotion BEFORE UPDATE ON peer_network_routes
        BEGIN SELECT RAISE(ABORT, 'promotion unavailable'); END",
    );
    let failed = network.sync_now_at(profile, peer, Some(moved)).await;
    assert!(
        matches!(failed, Err(HostError::PeerSyncUnavailable)),
        "{failed:?}"
    );
    assert_eq!(phone.facts(profile), HashSet::from([first, second]));
    assert_eq!(desktop.facts(profile), phone.facts(profile));
    let view = serde_json::to_value(&network.status(profile).unwrap().peers[0]).unwrap();
    assert_eq!(view["endpoints"][0], endpoint.to_string());
    assert_eq!(
        view["last_manual_attempt"]["endpoints"][0]["stage"],
        "save_route"
    );
    assert_eq!(
        view["last_manual_attempt"]["endpoints"][0]["outcome"],
        "failed"
    );
    assert_eq!(view["last_exchange"]["sent_facts"], 1);
    assert_eq!(view["last_exchange"]["received_facts"], 1);
    // The frozen catalogs exchanged completely, but receiving a new origin
    // changed our current catalog. Do not claim it was already sent back.
    assert_eq!(view["last_exchange"]["events_complete"], true);
    assert_eq!(view["event_sync"], "pending");
    route_trigger("DROP TRIGGER refuse_promotion");
    let result = network
        .sync_now_at(profile, peer, Some(moved))
        .await
        .unwrap();
    assert!(result.events_complete);
    assert_eq!((result.sent_facts, result.received_facts), (0, 0));
    let reconciled = network.status(profile).unwrap();
    assert_eq!(reconciled.peers[0].event_sync, "complete");
    assert_eq!(reconciled.peers[0].endpoints[0], moved.to_string());
    let third = desktop.record(profile, "Incremental");
    let next = network.sync_now(profile, peer).await.unwrap();
    assert_eq!((next.received_facts, next.sent_facts), (1, 0));
    let expected = HashSet::from([first, second, third]);
    assert_eq!(phone.facts(profile), expected);
    assert_eq!(desktop.facts(profile), expected);
    assert_eq!(
        phone.host.peer_members(&phone.owner, profile).unwrap(),
        before
    );
    let view = serde_json::to_value(&network.status(profile).unwrap().peers[0]).unwrap();
    assert_eq!(
        view["last_manual_attempt"]["endpoints"][0]["address"],
        moved.to_string()
    );
    assert_eq!(view["last_exchange"]["received_facts"], 1);
    network.stop().await.unwrap();
    link.drain().await;
    for replica in [&phone, &desktop, &other] {
        replica.stop().await;
    }
}

async fn wait_for_replication(
    desktop: &Replica,
    phone: &Replica,
    profile: ProfileId,
    expected: HashSet<EventId>,
) {
    tokio::time::timeout(std::time::Duration::from_secs(30), async {
        loop {
            if desktop.facts(profile) == expected && phone.facts(profile) == expected {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        }
    })
    .await
    .expect("the worker must replicate both ways without a manual request");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn foreground_rechecks_a_sleeping_peer_without_manual_sync_or_reenabling_pause() {
    let desktop = Replica::new("192.0.2.31:43363");
    let tablet = Replica::new("192.0.2.32:43344");
    let profile = ProfileId::new();
    desktop.host.provision_profile(&desktop.owner, profile, "Resume").unwrap();
    join(&tablet, &desktop, &desktop.invite(profile)).await;
    let link = test_transport::DialTable::install(&tablet.host, tablet.address);
    let network = PeerNetwork::new(tablet.host.clone(), tablet.owner.clone()).unwrap();
    network.set_activity(true, true);
    network.set_enabled(true).await.unwrap();
    tokio::time::timeout(std::time::Duration::from_secs(10), async {
        while network.status(profile).unwrap().peers[0].failure_count == 0 {
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        }
    }).await.expect("background dial failed before making the path available");
    let record = desktop.record(profile, "Offline arrival");
    link.serve(desktop.address, &desktop.host, &desktop.owner);
    assert!(!tablet.facts(profile).contains(&record));
    network.resume_activity();
    network.set_activity(false, true);
    tokio::time::timeout(std::time::Duration::from_secs(12),
        wait_for_replication(&desktop, &tablet, profile, HashSet::from([record]))
    ).await.expect("resume must not wait for the next low power tick");
    assert!(network.status(profile).unwrap().peers[0].last_manual_attempt.is_none());
    network.set_enabled(false).await.unwrap();
    network.set_activity(true, true);
    network.resume_activity();
    assert!(!network.network_enabled().unwrap());
    assert!(network.local_addresses().unwrap().is_empty());
    network.stop().await.unwrap();
    link.drain().await;
    desktop.stop().await;
    tablet.stop().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_new_pairing_syncs_without_discovery_or_a_manual_request() {
    let desktop = Replica::new("192.0.2.71:43344");
    let phone = Replica::new("192.0.2.72:43344");
    let profile = ProfileId::new();
    desktop
        .host
        .provision_profile(&desktop.owner, profile, "One-way link")
        .unwrap();
    let invitation = desktop.invite(profile);
    let claim = Uuid::new_v4();
    let first = desktop.record(profile, "Before pairing");
    let link = test_transport::DialTable::install(&phone.host, phone.address);
    link.serve(desktop.address, &desktop.host, &desktop.owner);
    let network = PeerNetwork::new(phone.host.clone(), phone.owner.clone()).unwrap();
    network
        .join_with_route_diagnosed(&invitation, claim, Some(desktop.address))
        .await
        .unwrap();
    let second = phone.record(profile, "After pairing");
    wait_for_replication(&desktop, &phone, profile, HashSet::from([first, second])).await;
    assert!(
        desktop
            .host
            .peer_join_status(&desktop.owner, claim)
            .unwrap()
            .remote_ready_observed
    );
    assert_eq!(
        desktop.host.peer_routes(&desktop.owner).unwrap()[0].endpoints,
        [phone.address]
    );
    assert_eq!(
        phone.host.peer_routes(&phone.owner).unwrap()[0].endpoints,
        [desktop.address]
    );
    assert!(
        network.status(profile).unwrap().peers[0]
            .last_manual_attempt
            .is_none()
    );
    network.stop().await.unwrap();
    link.drain().await;
    for replica in [&desktop, &phone] {
        replica.stop().await;
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn device_names_travel_with_an_invitation_and_pairing_without_udp() {
    let mut desktop = Replica::new("192.0.2.91:43344");
    let mut phone = Replica::new("192.0.2.92:43344");
    let profile = ProfileId::new();
    desktop
        .host
        .provision_profile(&desktop.owner, profile, "Name propagation")
        .unwrap();
    desktop
        .host
        .set_environment_alias(&desktop.owner, Some("Study PC".into()))
        .unwrap();
    phone
        .host
        .set_environment_alias(&phone.owner, Some("Travel phone".into()))
        .unwrap();
    let invitation = direct_invitation(&desktop, &phone, profile).await;
    let network = PeerNetwork::new(phone.host.clone(), phone.owner.clone()).unwrap();
    let link = test_transport::DialTable::install(&phone.host, phone.address);
    link.serve(desktop.address, &desktop.host, &desktop.owner);
    let (reports, preview) = network.inspect_invitation(&invitation).await.unwrap();
    assert_eq!(reports[0]["disposition"], "reachable");
    assert_eq!(preview.as_deref(), Some("Study PC"));
    let claims = phone.host.peer_alias_claims(&phone.owner).unwrap();
    assert!(claims.is_empty());
    assert!(phone.host.peer_routes(&phone.owner).unwrap().is_empty());
    assert!(phone.host.profiles(&phone.owner).unwrap().is_empty());
    let revoked = desktop.invite(profile);
    let revoked_id = revoked.offer.invitation_id;
    desktop
        .host
        .revoke_peer_invitation(&desktop.owner, revoked_id)
        .unwrap();
    let (reports, preview) = network.inspect_invitation(&revoked).await.unwrap();
    assert_eq!(reports[0]["disposition"], "reachable");
    assert_eq!(preview.as_deref(), Some("Study PC"));
    let revoked_status = desktop
        .host
        .peer_invitation_status(&desktop.owner, revoked_id)
        .unwrap();
    assert_eq!(revoked_status.state, PeerInvitationState::Revoked);
    link.drain().await;
    join(&phone, &desktop, &invitation).await;
    let desktop_network = PeerNetwork::new(desktop.host.clone(), desktop.owner.clone()).unwrap();
    let after_join = network.status(profile).unwrap();
    assert_eq!(after_join.peers[0].effective_alias, "Study PC");
    assert_eq!(after_join.peers[0].alias_verification, "confirmed");
    assert!(after_join.peers[0].last_exchange.is_none());
    let record = desktop.record(profile, "Name check");
    sync(&phone, &desktop, profile).await;
    assert_eq!(phone.facts(profile), HashSet::from([record]));
    let after_sync = network.status(profile).unwrap();
    let remote = desktop_network.status(profile).unwrap();
    assert_eq!(after_sync.peers[0].effective_alias, "Study PC");
    assert_eq!(remote.peers[0].effective_alias, "Travel phone");
    drop(network);
    drop(desktop_network);
    phone.restart_at("192.0.2.92:43344").await;
    desktop.restart_at("192.0.2.91:43344").await;
    let network = PeerNetwork::new(phone.host.clone(), phone.owner.clone()).unwrap();
    let desktop_network = PeerNetwork::new(desktop.host.clone(), desktop.owner.clone()).unwrap();
    let persisted = network.status(profile).unwrap();
    let remote = desktop_network.status(profile).unwrap();
    assert_eq!(persisted.peers[0].effective_alias, "Study PC");
    assert_eq!(persisted.peers[0].alias_verification, "confirmed");
    assert_eq!(remote.peers[0].alias_verification, "confirmed");
    desktop
        .host
        .set_environment_alias(&desktop.owner, Some("New PC".into()))
        .unwrap();
    phone
        .host
        .set_environment_alias(&phone.owner, Some("New phone".into()))
        .unwrap();
    let (client, server, link) = phone
        .dial(desktop.address, &desktop, Some(desktop.pin()))
        .await
        .unwrap();
    let mut forged = server.signed_alias().unwrap();
    let wrong_device = client.invitation_alias(phone.host.device_id, Some(&forged));
    let wrong_pin = server.invitation_alias(desktop.host.device_id, Some(&forged));
    assert!(wrong_device.is_none());
    assert!(wrong_pin.is_none());
    forged["effective_alias"] = "Forged".into();
    let tampered = client.invitation_alias(desktop.host.device_id, Some(&forged));
    assert!(tampered.is_none());
    let (probe, served) = tokio::join!(
        phone.host.probe_peer_over_transport(
            &phone.owner,
            profile,
            desktop.host.device_id,
            client,
            phone.address.port()
        ),
        desktop.host.accept_peer_service(&desktop.owner, server)
    );
    probe.unwrap();
    served.unwrap();
    link.disconnect().await;
    let renamed = network.status(profile).unwrap();
    let remote = desktop_network.status(profile).unwrap();
    assert_eq!(renamed.peers[0].effective_alias, "New PC");
    assert_eq!(remote.peers[0].effective_alias, "New phone");
    assert_eq!(renamed.peers[0].alias_verification, "confirmed");
    assert_eq!(phone.facts(profile), HashSet::from([record]));
    for device in [&desktop, &phone] {
        device.stop().await;
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_lost_finished_is_acknowledged_by_automatic_sync_without_replaying_join() {
    let desktop = Replica::new("192.0.2.73:43344");
    let phone = Replica::new("192.0.2.74:43344");
    let profile = ProfileId::new();
    desktop
        .host
        .provision_profile(&desktop.owner, profile, "Interrupted admission")
        .unwrap();
    let invitation = desktop.invite(profile);
    let claim = Uuid::new_v4();
    let first = desktop.record(profile, "Before interruption");
    let link = test_transport::DialTable::install(&phone.host, phone.address);
    link.serve(desktop.address, &desktop.host, &desktop.owner);
    link.interrupt_after_ready(claim);
    let network = PeerNetwork::new(phone.host.clone(), phone.owner.clone()).unwrap();
    let (_, reports) = network
        .join_with_route_diagnosed(&invitation, claim, Some(desktop.address))
        .await
        .expect_err("the last join frame must be dropped");
    assert_eq!(reports[0]["error_code"], "join_confirmation_lost");
    let second = phone.record(profile, "After interruption");
    wait_for_replication(&desktop, &phone, profile, HashSet::from([first, second])).await;
    assert!(
        desktop
            .host
            .peer_join_status(&desktop.owner, claim)
            .unwrap()
            .remote_ready_observed,
        "successful recovery must carry the actual Ready acknowledgement"
    );
    assert!(
        network.status(profile).unwrap().peers[0]
            .last_manual_attempt
            .is_none()
    );
    network.stop().await.unwrap();
    link.drain().await;
    for replica in [&desktop, &phone] {
        replica.stop().await;
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_running_network_recovers_a_lost_route_only_for_the_current_pairing() {
    let desktop = Replica::new("192.0.2.75:43344");
    let phone = Replica::new("192.0.2.76:43344");
    let profile = ProfileId::new();
    desktop
        .host
        .provision_profile(&desktop.owner, profile, "Live route loss")
        .unwrap();
    let invitation = desktop.invite(profile);
    let link = test_transport::DialTable::install(&phone.host, phone.address);
    let network = PeerNetwork::new(phone.host.clone(), phone.owner.clone()).unwrap();
    network.set_enabled(true).await.unwrap();
    join(&phone, &desktop, &invitation).await;
    phone.lose_route(profile, &desktop);
    assert!(
        network.status(profile).unwrap().peers[0]
            .endpoints
            .is_empty()
    );
    let first = desktop.record(profile, "While missing the address");
    let second = phone.record(profile, "Still paired");
    link.serve(desktop.address, &desktop.host, &desktop.owner);
    wait_for_replication(&desktop, &phone, profile, HashSet::from([first, second])).await;
    network.stop().await.unwrap();
    link.drain().await;
    phone.remove(profile, &desktop);
    network.set_enabled(true).await.unwrap();
    assert!(phone.host.peer_routes(&phone.owner).unwrap().is_empty());
    assert!(network.status(profile).unwrap().peers.is_empty());
    network.stop().await.unwrap();
    link.drain().await;
    for replica in [&desktop, &phone] {
        replica.stop().await;
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_ready_pairing_with_a_missing_route_recovers_bidirectional_sync() {
    let mut desktop = Replica::new("192.0.2.60:43344");
    let mut phone = Replica::new("192.0.2.61:43344");
    let profile = ProfileId::new();
    desktop
        .host
        .provision_profile(&desktop.owner, profile, "Interrupted pairing")
        .unwrap();
    let invitation = desktop.invite(profile);
    let claim = Uuid::new_v4();
    let link = test_transport::DialTable::install(&phone.host, phone.address);
    link.reserve_manual_dials();
    link.serve(desktop.address, &desktop.host, &desktop.owner);
    link.interrupt_after_ready(claim);
    let network = PeerNetwork::new(phone.host.clone(), phone.owner.clone()).unwrap();
    let (_, reports) = network
        .join_with_route_diagnosed(&invitation, claim, Some(desktop.address))
        .await
        .unwrap_err();
    assert_eq!(reports[0]["error_code"], "join_confirmation_lost");
    network.set_enabled(false).await.unwrap();
    link.drain().await;
    drop(network);
    let from_desktop = desktop.record(profile, "Written on the issuer before recovery");
    let from_phone = phone.record(profile, "Written on the joiner before recovery");

    // Reproduce the previous version's durable state after losing Finished:
    // the signed receipt and matching Ready members survive, but the route does not.
    phone.lose_route(profile, &desktop);
    desktop.lose_route(profile, &phone);
    phone.restart_at("192.0.2.61:43344").await;
    desktop.restart_at("192.0.2.60:43344").await;
    assert!(desktop.host.peer_routes(&desktop.owner).unwrap().is_empty());
    assert!(
        !desktop
            .host
            .peer_join_status(&desktop.owner, claim)
            .unwrap()
            .remote_ready_observed
    );
    let before = phone.host.peer_members(&phone.owner, profile).unwrap();
    assert!(phone.host.peer_routes(&phone.owner).unwrap().is_empty());
    let link = test_transport::DialTable::install(&phone.host, phone.address);
    link.serve(desktop.address, &desktop.host, &desktop.owner);
    let network = PeerNetwork::new(phone.host.clone(), phone.owner.clone()).unwrap();
    network.restore().await.unwrap();
    assert!(
        phone.host.peer_routes(&phone.owner).unwrap().is_empty(),
        "pause must survive restart"
    );
    phone
        .host
        .save_peer_network_settings(
            &phone.owner,
            PeerNetworkSettings {
                enabled: true,
                preferred_port: phone.address.port(),
            },
        )
        .unwrap();
    network.restore().await.unwrap();
    assert_eq!(network.local_addresses().unwrap(), [phone.address]);
    let routes = phone.host.peer_routes(&phone.owner).unwrap();
    assert_eq!(
        routes.len(),
        1,
        "existing Ready membership needs a dial route after restart"
    );
    assert_eq!(routes[0].profile, profile);
    assert_eq!(routes[0].device, desktop.host.device_id);
    assert_eq!(routes[0].endpoints, vec![desktop.address]);
    assert_eq!(
        phone.host.peer_members(&phone.owner, profile).unwrap(),
        before
    );
    // Startup itself must schedule the exchange. A manual retry would race the
    // first worker tick and could conceal a missing automatic route.
    tokio::time::timeout(std::time::Duration::from_secs(30), async {
        loop {
            let peer = serde_json::to_value(&network.status(profile).unwrap().peers[0]).unwrap();
            if peer["last_outbound_attempt"]["outcome"] == "confirmed" {
                assert_eq!(peer["last_outbound_attempt"]["manual"], false);
                assert_eq!(peer["last_exchange"]["sent_facts"], 1);
                assert_eq!(peer["last_exchange"]["received_facts"], 1);
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        }
    })
    .await
    .expect("autonomous recovery after restart");
    network.stop().await.unwrap();
    link.drain().await;
    assert!(
        desktop
            .host
            .peer_join_status(&desktop.owner, claim)
            .unwrap()
            .remote_ready_observed
    );
    assert_eq!(
        desktop.host.peer_routes(&desktop.owner).unwrap()[0].endpoints,
        [phone.address]
    );
    for device in [&desktop, &phone] {
        assert_eq!(
            device.facts(profile),
            HashSet::from([from_desktop, from_phone])
        );
        device.stop().await;
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn three_hosts_catch_up_concurrent_offline_batches_after_restart_without_manual_sync() {
    let mut desktop = Replica::new("192.0.2.81:43344");
    let mut phone = Replica::new("192.0.2.82:43344");
    let mut tablet = Replica::new("192.0.2.83:43344");
    let profile = ProfileId::new();
    desktop
        .host
        .provision_profile(&desktop.owner, profile, "Offline batches")
        .unwrap();
    join(&phone, &desktop, &desktop.invite(profile)).await;
    join(&tablet, &desktop, &desktop.invite(profile)).await;

    let mut expected = HashSet::new();
    for round in 1..=2 {
        let [first, later] = if round == 1 {
            [&phone, &tablet]
        } else {
            [&tablet, &phone]
        };
        let devices = [&desktop, first, later];
        let links = [first, later].map(|device| {
            let link = test_transport::DialTable::install(&device.host, device.address);
            let network = PeerNetwork::new(device.host.clone(), device.owner.clone()).unwrap();
            (link, network)
        });
        for (_, network) in &links {
            if round == 1 {
                network.set_enabled(true).await.unwrap();
            } else {
                network.restore().await.unwrap();
            }
        }
        let batches = std::thread::scope(|scope| {
            let batches = devices.map(|device| {
                scope.spawn(move || {
                    (0..64)
                        .map(|index| device.record(profile, &format!("Batch {round} / {index}")))
                        .collect::<Vec<_>>()
                })
            });
            batches.map(|batch| batch.join().unwrap())
        });
        for (device, batch) in devices.into_iter().zip(&batches) {
            let mut offline = expected.clone();
            offline.extend(batch);
            assert_eq!(device.facts(profile), offline);
        }
        let [desktop_batch, first_batch, later_batch] = batches;
        let mut isolated = expected.clone();
        isolated.extend(&later_batch);
        expected.extend(desktop_batch);
        expected.extend(first_batch);
        let [(first_link, _), (later_link, _)] = &links;
        first_link.serve(desktop.address, &desktop.host, &desktop.owner);
        wait_for_replication(&desktop, first, profile, expected.clone()).await;
        assert_eq!(later.facts(profile), isolated);

        expected.extend(later_batch);
        assert_eq!(expected.len(), round * 192);
        later_link.serve(desktop.address, &desktop.host, &desktop.owner);
        tokio::time::timeout(std::time::Duration::from_secs(60), async {
            loop {
                let inventory = desktop.inventory(profile);
                if inventory.len() == 3
                    && inventory.iter().all(|source| {
                        source.head.seq == (round * 64) as u64
                            && source.verified_head.as_ref() == Some(&source.head)
                    })
                    && phone.inventory(profile) == inventory
                    && tablet.inventory(profile) == inventory
                {
                    break;
                }
                tokio::time::sleep(std::time::Duration::from_millis(200)).await;
            }
        })
        .await
        .expect("all three source chains must converge through the desktop");
        for (link, network) in links {
            assert!(
                network.status(profile).unwrap().peers[0]
                    .last_manual_attempt
                    .is_none()
            );
            network.stop().await.unwrap();
            link.drain().await;
        }
        for device in [&mut desktop, &mut phone, &mut tablet] {
            device.restart_at(&device.address.to_string()).await;
            assert_eq!(device.facts(profile), expected);
        }
        assert_eq!(desktop.inventory(profile), phone.inventory(profile));
        assert_eq!(desktop.inventory(profile), tablet.inventory(profile));
    }
    for device in [&desktop, &phone, &tablet] {
        device.stop().await;
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn cancelling_an_old_pending_link_cannot_remove_a_new_or_completed_pairing() {
    let issuer = Replica::new("192.0.2.10:43344");
    let joiner = Replica::new("192.0.2.11:43344");
    let profile = ProfileId::new();
    issuer.host.provision_profile(&issuer.owner, profile, "Shared").unwrap();
    let network = PeerNetwork::new(issuer.host.clone(), issuer.owner.clone()).unwrap();
    let (client, server, link) = joiner.dial(issuer.address, &issuer, Some(issuer.pin())).await.unwrap();
    let reserve = || {
        let invite = issuer.invite(profile);
        let id = Uuid::new_v4();
        let preview = joiner.host.preview_peer_join(&joiner.owner, &invite, id).unwrap();
        let claim = joiner.host.prepare_peer_join(&joiner.owner, &invite, id).unwrap();
        let receipt = issuer.host.claim_peer_invitation_verified(&server, &claim).unwrap();
        let member = network.status(profile).unwrap().peers.remove(0);
        (preview.action, receipt, member.pending_revision.unwrap())
    };
    let (action, _, old_revision) = reserve();
    assert_eq!(action, PeerJoinAction::JoinProfile);
    let cancel = |revision: &str| issuer.host.cancel_pending_peer(
        &issuer.owner, profile, joiner.host.device_id, 1, revision,
    );
    cancel(&old_revision).unwrap();
    let (_, receipt, current_revision) = reserve();
    assert_ne!(old_revision, current_revision);
    assert!(matches!(cancel(&old_revision), Err(HostError::PeerMemberGenerationStale)));
    let confirmation = joiner.host.accept_peer_claim_verified(&client, &receipt).unwrap();
    issuer.host.confirm_peer_join_verified(&server, &confirmation).unwrap();
    assert!(matches!(cancel(&current_revision), Err(HostError::PeerMemberGenerationStale)));
    issuer.assert_ready(profile, &joiner);
    drop((client, server));
    link.disconnect().await;
    issuer.stop().await;
    joiner.stop().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn same_profile_adds_a_direct_link_without_rebinding_the_first_issuer() {
    let desktop = Replica::new("192.0.2.10:43344");
    let mut phone = Replica::new("192.0.2.11:43363");
    let mut tablet = Replica::new("192.0.2.12:43344");
    let profile = ProfileId::new();
    desktop.host.provision_profile(&desktop.owner, profile, "Shared").unwrap();
    join(&phone, &desktop, &desktop.invite(profile)).await;
    join(&tablet, &desktop, &desktop.invite(profile)).await;
    let first = phone.record(profile, "Before direct pairing");
    sync(&phone, &desktop, profile).await;
    sync(&tablet, &desktop, profile).await;
    assert_eq!(tablet.facts(profile), HashSet::from([first]));
    let existing = phone.host.peer_members_with_claims(&phone.owner, profile).unwrap();
    let invitation = tablet.invite(profile);
    assert!(phone.host.peer_rejoin_expectation(&phone.owner, profile, tablet.host.device_id).unwrap().is_none());
    let claim = Uuid::new_v4();
    let preview = phone.host.preview_peer_join(&phone.owner, &invitation, claim).unwrap();
    assert!(preview.profile_exists);
    assert_eq!(preview.action, PeerJoinAction::ConnectDevice);
    assert!(matches!(phone.host.peer_join_status(&phone.owner, claim), Err(HostError::NotFound)));
    join_with_claim(&phone, &tablet, &invitation, claim).await;
    let applied = phone.host.preview_peer_join(&phone.owner, &invitation, claim).unwrap();
    assert_eq!(applied.action, PeerJoinAction::AlreadyConnected);
    assert_ne!(preview.revision, applied.revision);
    let members = phone.host.peer_members_with_claims(&phone.owner, profile).unwrap();
    assert_eq!(members.len(), 3);
    assert!(existing.iter().all(|row| members.contains(row)));
    phone.restart_at("192.0.2.11:43363").await;
    tablet.restart_at("192.0.2.12:43344").await;
    assert_eq!(phone.host.peer_join_status(&phone.owner, claim).unwrap().state, PeerJoinState::Ready);
    phone.lose_route(profile, &tablet);
    assert!(phone.host.restore_missing_join_routes(&phone.owner, None).unwrap());
    let second = tablet.record(profile, "Tablet to phone without desktop");
    let third = phone.record(profile, "Phone to tablet without desktop");
    sync(&phone, &tablet, profile).await;
    for replica in [&tablet, &phone] {
        replica.assert_ready(profile, &desktop);
        assert_eq!(replica.facts(profile), HashSet::from([first, second, third]));
    }
    let renewal = tablet.invite(profile);
    let next = Uuid::new_v4();
    assert_eq!(phone.host.preview_peer_join(&phone.owner, &renewal, next).unwrap().action, PeerJoinAction::Replace);
    let request = tablet.host.peer_replacement_request(
        &tablet.owner, profile, phone.host.device_id, renewal.offer.invitation_id, next,
    ).unwrap();
    let previous = phone.host.peer_rejoin_expectation(
        &phone.owner, profile, tablet.host.device_id,
    ).unwrap().unwrap();
    tablet.host.approve_peer_invitation_replacement(&tablet.owner, &request).unwrap();
    phone.host.prepare_peer_rejoin(&phone.owner, &renewal, next, &previous).unwrap();
    phone.assert_ready(profile, &desktop);
    join_with_claim(&phone, &tablet, &renewal, next).await;
    let reordered = phone.host.peer_members_with_claims(&phone.owner, profile).unwrap();
    assert!(existing.iter().all(|row| reordered.contains(row)));
    assert_ne!(phone.host.peer_join_status(&phone.owner, claim).unwrap().state, PeerJoinState::Ready);
    phone.remove(profile, &tablet);
    tablet.remove(profile, &phone);
    assert!(phone.host.peer_routes(&phone.owner).unwrap().iter().all(|route| route.device != tablet.host.device_id));
    sync(&tablet, &desktop, profile).await;
    sync(&desktop, &phone, profile).await;
    assert_eq!(desktop.facts(profile), HashSet::from([first, second, third]));
    for replica in [&desktop, &phone, &tablet] {
        replica.stop().await;
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn pending_direct_link_keeps_verified_history_moving_in_both_dial_directions() {
    let desktop = Replica::new("192.0.2.10:43344");
    let phone = Replica::new("192.0.2.11:43363");
    let mut tablet = Replica::new("192.0.2.12:43344");
    let profile = ProfileId::new();
    desktop.host.provision_profile(&desktop.owner, profile, "Shared").unwrap();
    join(&phone, &desktop, &desktop.invite(profile)).await;
    join(&tablet, &desktop, &desktop.invite(profile)).await;
    let first = phone.record(profile, "Previously verified via desktop");
    sync(&phone, &desktop, profile).await;
    sync(&tablet, &desktop, profile).await;
    let network = PeerNetwork::new(desktop.host.clone(), desktop.owner.clone()).unwrap();
    let tablet_id = tablet.host.device_id;
    let position = || {
        let status = network.status(profile).unwrap();
        let peer = status.peers.iter().find(|entry| entry.device_id == tablet_id).unwrap();
        let source = peer.source_confirmations.iter().find(|entry| entry.origin_device_id == phone.host.device_id).unwrap();
        (source.held_seq, source.confirmed_seq)
    };
    assert_eq!(position(), (1, Some(1)));
    let invitation = tablet.invite(profile);
    let claim = phone.host.prepare_peer_join(&phone.owner, &invitation, Uuid::new_v4()).unwrap();
    assert_eq!(phone.host.preview_peer_join(&phone.owner, &invitation, claim.claim_id).unwrap().action, PeerJoinAction::Resume);
    let (wrong_client, wrong_server, wrong_link) = desktop.dial(tablet.address, &tablet, Some(tablet.pin())).await.unwrap();
    let mut conflicting = claim.clone();
    conflicting.joiner_pin = desktop.pin().as_sha256();
    assert!(matches!(
        tablet.host.claim_peer_invitation_verified(&wrong_server, &conflicting),
        Err(HostError::PeerMemberPinMismatch)
    ), "the issuer must preserve the origin key already verified through the desktop");
    assert_eq!(
        tablet.host.peer_invitation_status(&tablet.owner, invitation.offer.invitation_id).unwrap().state,
        PeerInvitationState::Open
    );
    drop((wrong_client, wrong_server));
    wrong_link.disconnect().await;
    let (client, server, link) = phone.dial(tablet.address, &tablet, Some(tablet.pin())).await.unwrap();
    tablet.host.claim_peer_invitation_verified(&server, &claim).unwrap();
    assert!(matches!(
        tablet.host.peer_profile_scope(&server, profile, phone.host.device_id),
        Err(HostError::PeerMemberNotReady)
    ));
    drop((client, server));
    link.disconnect().await;
    tablet.restart_at("192.0.2.12:43344").await;
    let second = phone.record(profile, "While pairing is pending");
    let third = desktop.record(profile, "Desktop after the interrupted claim");
    let fourth = tablet.record(profile, "Tablet after the interrupted claim");
    let block_id = TimeblockId::new();
    phone.timer_action(profile, TimeblockAction::Start {
        block_id, name: "Forwarded block".into(), note: String::new(), timer: TimerSpec::CountUp,
    });
    sync(&desktop, &phone, profile).await;
    assert_eq!(position(), (3, Some(1)));
    sync(&desktop, &tablet, profile).await;
    assert_eq!(position(), (3, Some(3)));
    let fifth = desktop.record(profile, "Reverse dial");
    sync(&tablet, &desktop, profile).await;
    let expected = HashSet::from([first, second, third, fourth, fifth]);
    assert_eq!(tablet.facts(profile), expected);
    assert_eq!(desktop.facts(profile), expected);
    let human = tablet.host.native_human_session(&tablet.owner, profile).unwrap();
    assert_eq!(tablet.host.timeblock_snapshot(&human, profile).unwrap().active.unwrap().block_id, block_id);
    assert_eq!(tablet.host.peer_join_status(&tablet.owner, claim.claim_id).unwrap().state, PeerJoinState::Claimed);
    let receiving = PeerNetwork::new(tablet.host.clone(), tablet.owner.clone()).unwrap();
    let view = receiving.status(profile).unwrap();
    let pending = view.peers.iter().find(|peer| peer.device_id == phone.host.device_id).unwrap();
    assert_eq!(pending.join_evidence, Some("initial_pending"));
    drop(receiving);
    tablet.host.revoke_peer_invitation(&tablet.owner, invitation.offer.invitation_id).unwrap();
    let (client, server, link) = desktop.dial(tablet.address, &tablet, Some(tablet.pin())).await.unwrap();
    let sending = desktop.host.peer_profile_scope(&client, profile, tablet.host.device_id).unwrap();
    let receiving = tablet.host.peer_profile_scope(&server, profile, desktop.host.device_id).unwrap();
    let catalog = desktop.host.peer_source_catalog(&client, &sending).unwrap();
    let source = catalog.sources.iter().find(|source| source.origin.device_id == phone.host.device_id).unwrap();
    assert!(tablet.host.peer_source_cursor(&server, &receiving, source).unwrap().is_none());
    let page = desktop.host.peer_export_source_page(&client, &sending, source, &exomind_core::OriginPageQuery {
        through: Some(source.available_head.clone()), ..Default::default()
    }).unwrap();
    assert!(matches!(
        tablet.host.peer_import_source_page(&server, &receiving, source, &page),
        Err(HostError::PeerMembershipDenied)
    ));
    drop((client, server));
    link.disconnect().await;
    let denied = phone.record(profile, "No relay after revocation");
    sync(&phone, &desktop, profile).await;
    assert_eq!(position(), (4, Some(3)));
    for (caller, receiver) in [(&desktop, &tablet), (&tablet, &desktop)] {
        let allowed = desktop.record(profile, "An unrelated direct record");
        let response = tablet.record(profile, "Reply despite blocked third source");
        let (local, remote) = exchange_at(caller, receiver, profile, receiver.address).await;
        assert!(!local.events_complete && !remote.events_complete);
        let (sending, receiving) = if caller.host.device_id == desktop.host.device_id {
            (local, remote)
        } else {
            (remote, local)
        };
        assert_eq!(receiving.declined_incoming, [phone.host.device_id]);
        assert_eq!(sending.declined_outgoing, [phone.host.device_id]);
        assert!(tablet.facts(profile).contains(&allowed));
        assert!(desktop.facts(profile).contains(&response));
        assert!(!tablet.facts(profile).contains(&denied));
        assert_eq!(position(), (4, Some(3)));
    }
    tablet.remove(profile, &phone);
    sync(&desktop, &tablet, profile).await;
    for replica in [&desktop, &phone, &tablet] {
        replica.stop().await;
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn interrupted_replacement_is_distinct_from_initial_pending_and_keeps_other_sources_moving() {
    let desktop = Replica::new("192.0.2.10:43344");
    let mut phone = Replica::new("192.0.2.11:43363");
    let tablet = Replica::new("192.0.2.12:43344");
    let profile = ProfileId::new();
    desktop.host.provision_profile(&desktop.owner, profile, "Shared").unwrap();
    join(&phone, &desktop, &desktop.invite(profile)).await;
    join(&tablet, &desktop, &desktop.invite(profile)).await;
    let previous = Uuid::new_v4();
    join_with_claim(&tablet, &phone, &phone.invite(profile), previous).await;
    let first = tablet.record(profile, "Previously received through desktop");
    sync(&tablet, &desktop, profile).await;
    sync(&phone, &desktop, profile).await;
    assert!(phone.facts(profile).contains(&first));
    let invite = phone.invite(profile);
    let replacement_id = Uuid::new_v4();
    phone.host.approve_peer_invitation_replacement(&phone.owner, &ApprovePeerInvitationReplacement {
        invitation_id: invite.offer.invitation_id,
        claim_id: replacement_id,
        device_id: tablet.host.device_id,
        previous_claim_id: previous,
        expected_generation: 1,
    }).unwrap();
    phone.restart_at("192.0.2.11:43363").await;
    let blocked = tablet.record(profile, "Not authorized by the replacement");
    sync(&tablet, &desktop, profile).await;
    let later = desktop.record(profile, "Allowed after the tablet record");
    let phone_fact = phone.record(profile, "Still reaches the desktop");
    for (caller, receiver) in [(&desktop, &phone), (&phone, &desktop)] {
        let (outcome, remote) = exchange_at(caller, receiver, profile, receiver.address).await;
        assert!(!outcome.events_complete && !remote.events_complete);
        let (sender, recipient) = if caller.host.device_id == desktop.host.device_id {
            (outcome, remote)
        } else {
            (remote, outcome)
        };
        assert_eq!(recipient.declined_incoming, [tablet.host.device_id]);
        assert_eq!(sender.declined_outgoing, [tablet.host.device_id]);
        assert!(desktop.facts(profile).contains(&phone_fact));
        assert_eq!(phone.facts(profile), HashSet::from([first, later, phone_fact]));
        assert!(!phone.facts(profile).contains(&blocked));
    }
    let inspect = |replica: &Replica, other: &Replica| {
        PeerNetwork::new(replica.host.clone(), replica.owner.clone()).unwrap()
            .status(profile).unwrap().peers.into_iter()
            .find(|peer| peer.device_id == other.host.device_id).unwrap()
    };
    let desktop_view = inspect(&desktop, &phone);
    let source = desktop_view.source_confirmations.iter()
        .find(|position| position.origin_device_id == tablet.host.device_id).unwrap();
    assert_eq!((source.held_seq, source.confirmed_seq), (2, Some(1)));
    let missing = EventId::new();
    let report = desktop.host.event_delivery(&desktop.owner, profile, &[first, blocked, later, missing]).unwrap();
    assert_eq!(report.confirmed[&first], [phone.host.device_id]);
    assert!(report.confirmed[&blocked].is_empty());
    assert_eq!(report.confirmed[&later], [phone.host.device_id]);
    assert!(!report.confirmed.contains_key(&missing));
    assert!(matches!(desktop.host.event_delivery(&desktop.owner, profile, &[first; 101]), Err(HostError::InvalidRequest)));
    assert!(matches!(desktop.host.event_delivery(&desktop.owner, profile, &[]), Err(HostError::InvalidRequest)));
    assert_eq!(inspect(&tablet, &phone).join_evidence, Some("ready_receipt"));
    let pending = inspect(&phone, &tablet);
    assert_eq!(pending.member_state, "pending");
    assert_eq!(pending.join_evidence, Some("restricted_pending"));
    let revision = pending.pending_revision.unwrap();
    let link = test_transport::DialTable::install(&phone.host, phone.address);
    link.reserve_manual_dials();
    link.serve(tablet.address, &tablet.host, &tablet.owner);
    let network = PeerNetwork::new(phone.host.clone(), phone.owner.clone()).unwrap();
    let inbox = PeerNetwork::new(tablet.host.clone(), tablet.owner.clone()).unwrap();
    let recipient = tablet.host.device_id;
    network.set_enabled(false).await.unwrap();
    assert!(matches!(network.request_confirmation(&invite, recipient, &revision, tablet.address).await,
        Err(HostError::PeerNetworkDisabled)));
    network.set_enabled(true).await.unwrap();
    assert!(network.request_confirmation(&invite, recipient, "stale", tablet.address).await.is_err());
    assert!(network.request_confirmation(&invite, desktop.host.device_id, &revision, tablet.address).await.is_err());
    assert!(inbox.received_invitations().is_empty());
    for _ in 0..2 {
        network.request_confirmation(&invite, recipient, &revision, tablet.address).await.unwrap();
    }
    assert_eq!(inbox.received_invitations().len(), 1);
    assert_eq!(inspect(&phone, &tablet).member_state, "pending");
    let text = inbox.take_received_invitation(invite.offer.invitation_id).unwrap();
    let received: PeerInvitation = serde_json::from_str(&text).unwrap();
    let plan = tablet.host.preview_peer_join(&tablet.owner, &received, replacement_id).unwrap();
    assert_eq!(plan.action, PeerJoinAction::Replace);
    tablet.host.prepare_peer_rejoin(&tablet.owner, &received, replacement_id, &plan.replacement.unwrap()).unwrap();
    join_with_claim(&tablet, &phone, &received, replacement_id).await;
    assert!(network.request_confirmation(&invite, recipient, &revision, tablet.address).await.is_err());
    network.stop().await.unwrap();
    link.drain().await;
    drop((network, inbox));
    sync(&desktop, &phone, profile).await;
    assert!(phone.facts(profile).contains(&blocked));
    assert_eq!(desktop.host.event_receivers(&desktop.owner, profile, blocked).unwrap(), [phone.host.device_id]);
    for device in [&desktop, &phone, &tablet] {
        device.stop().await;
    }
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

async fn wait_for_automatic_original(
    receiver: &Replica,
    source: &Replica,
    profile: ProfileId,
    original_id: OriginalId,
    expected: &[u8],
) {
    let link = test_transport::DialTable::install(&receiver.host, receiver.address);
    link.serve(source.address, &source.host, &source.owner);
    let network = PeerNetwork::new(receiver.host.clone(), receiver.owner.clone()).unwrap();
    network.set_enabled(true).await.unwrap();
    let result = tokio::time::timeout(std::time::Duration::from_secs(30), async {
        loop {
            if let Some(bytes) = receiver.original_bytes(profile, original_id, expected.len()) {
                break bytes;
            }
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        }
    })
    .await;
    network.stop().await.unwrap();
    link.drain().await;
    assert_eq!(result.expect("automatic original delivery"), expected);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_restarted_replica_supplies_the_photo_after_its_author_goes_offline() {
    use base64::{Engine as _, engine::general_purpose::STANDARD};

    let phone = Replica::new("192.0.2.101:43344");
    let mut desktop = Replica::new("192.0.2.102:43344");
    let mut tablet = Replica::new("192.0.2.103:43344");
    let profile = ProfileId::new();
    desktop
        .host
        .provision_profile(&desktop.owner, profile, "Offline photo")
        .unwrap();
    join(&phone, &desktop, &desktop.invite(profile)).await;
    join(&tablet, &desktop, &desktop.invite(profile)).await;
    let bytes = STANDARD
        .decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jq5sAAAAASUVORK5CYII=")
        .unwrap();
    let original = phone.stage_original(profile, &bytes, "photo.png", "image/png");
    let original_id = original.original_id;
    let event = phone.capture(profile, "Photo from the phone", vec![original]);
    assert!(
        phone
            .host
            .event_receivers(&phone.owner, profile, event)
            .unwrap()
            .is_empty()
    );
    assert!(
        sync(&desktop, &phone, profile)
            .await
            .local_missing_originals
    );
    assert!(
        sync(&tablet, &desktop, profile)
            .await
            .local_missing_originals
    );
    assert_eq!(tablet.facts(profile), HashSet::from([event]));
    assert_eq!(
        desktop
            .host
            .event_receivers(&desktop.owner, profile, event)
            .unwrap(),
        vec![tablet.host.device_id]
    );
    assert!(
        tablet
            .original_bytes(profile, original_id, bytes.len())
            .is_none()
    );
    tablet.restart_at("192.0.2.103:43344").await;

    wait_for_automatic_original(&desktop, &phone, profile, original_id, &bytes).await;
    phone.stop().await;
    desktop.restart_at("192.0.2.102:43344").await;
    desktop.assert_ready(profile, &tablet);
    assert_eq!(
        desktop.original_bytes(profile, original_id, bytes.len()),
        Some(bytes.clone())
    );
    wait_for_automatic_original(&tablet, &desktop, profile, original_id, &bytes).await;
    let unseen = desktop.record(profile, "Not yet delivered");
    assert!(
        desktop
            .host
            .event_receivers(&desktop.owner, profile, unseen)
            .unwrap()
            .is_empty()
    );
    desktop.stop().await;
    tablet.restart_at("192.0.2.103:43344").await;
    assert_eq!(tablet.facts(profile), HashSet::from([event]));
    assert_eq!(
        tablet.original_bytes(profile, original_id, bytes.len()),
        Some(bytes)
    );
    tablet.stop().await;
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
    let original = desktop.stage_original(profile, bytes, "retained.txt", "text/plain");
    let original_id = original.original_id;
    let old = desktop.capture(profile, "Retained across pairing reset", vec![original]);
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
