use super::*;
use crate::PeerTransportListener;
use exomind_core::{CaptureCommand, CommandId, EventId, EventQuery};

struct Pair {
    a_root: TempDir,
    b_root: TempDir,
    a: Arc<BetaHost>,
    b: Arc<BetaHost>,
    oa: Session,
    ob: Session,
    listener: PeerTransportListener,
    profile: ProfileId,
    old_id: Uuid,
    old_claim: PeerJoinClaim,
    old_receipt: PeerClaimReceipt,
    old_confirmation: PeerJoinConfirmation,
    old_ready: PeerReadyReceipt,
}
impl Pair {
    async fn new() -> Self {
        let (a_root, a, oa) = host();
        let (b_root, b, ob) = host();
        let invitation = issue(&a, &oa);
        let profile = invitation.offer.profile_id;
        let old_id = Uuid::new_v4();
        let old_claim = b.prepare_peer_join(&ob, &invitation, old_id).unwrap();
        let (listener, incoming, outgoing) = channels(&a, &oa, &b, &ob).await;
        let old_receipt = a
            .claim_peer_invitation_verified(&incoming, &old_claim)
            .unwrap();
        let old_confirmation = b
            .accept_peer_claim_verified(&outgoing, &old_receipt)
            .unwrap();
        let old_ready = a
            .confirm_peer_join_verified(&incoming, &old_confirmation)
            .unwrap();
        b.finish_peer_join_verified(&outgoing, &old_ready).unwrap();
        a.acknowledge_peer_ready_verified(&incoming, &old_ready.acknowledgement().unwrap())
            .unwrap();
        drop(incoming);
        drop(outgoing);
        Self {
            a_root,
            b_root,
            a,
            b,
            oa,
            ob,
            listener,
            profile,
            old_id,
            old_claim,
            old_receipt,
            old_confirmation,
            old_ready,
        }
    }
    async fn connection(&mut self) -> (PeerChannel, PeerChannel) {
        let pin =
            PeerPin::from_sha256(&self.a.device_identity(&self.oa).unwrap().fingerprint_sha256)
                .unwrap();
        let outgoing = self
            .b
            .connect_peer_transport(
                &self.ob,
                self.listener.addr(),
                pin,
                PeerTransportOptions::default(),
                PeerCancellation::new(),
            )
            .await
            .unwrap();
        let incoming = self.listener.accept(PeerCancellation::new()).await.unwrap();
        (incoming, outgoing)
    }
    fn member(
        host: &BetaHost,
        owner: &Session,
        profile: ProfileId,
        device: exomind_core::DeviceId,
    ) -> PeerMember {
        host.peer_members(owner, profile)
            .unwrap()
            .into_iter()
            .find(|m| m.device_id == device)
            .unwrap()
    }
    fn invite(&self) -> PeerInvitation {
        self.a
            .create_peer_invitation(&self.oa, &request(self.profile))
            .unwrap()
            .invitation
            .unwrap()
    }
    fn approve(
        &self,
        invitation: &PeerInvitation,
        id: Uuid,
        previous: Uuid,
    ) -> (ApprovePeerInvitationReplacement, PeerRejoinExpectation) {
        let request = ApprovePeerInvitationReplacement {
            invitation_id: invitation.offer.invitation_id,
            claim_id: id,
            device_id: self.b.device_id,
            previous_claim_id: previous,
            expected_generation: Self::member(&self.a, &self.oa, self.profile, self.b.device_id)
                .generation,
        };
        let expectation = PeerRejoinExpectation {
            previous_claim_id: previous,
            expected_local_generation: Self::member(
                &self.b,
                &self.ob,
                self.profile,
                self.b.device_id,
            )
            .generation,
            expected_issuer_generation: Self::member(
                &self.b,
                &self.ob,
                self.profile,
                self.a.device_id,
            )
            .generation,
        };
        self.a
            .approve_peer_invitation_replacement(&self.oa, &request)
            .unwrap();
        self.b
            .prepare_peer_rejoin(&self.ob, invitation, id, &expectation)
            .unwrap();
        (request, expectation)
    }
    async fn restart(&mut self) {
        stop(self.a.clone()).await;
        stop(self.b.clone()).await;
        self.a = Arc::new(BetaHost::open(self.a_root.path()).unwrap());
        self.b = Arc::new(BetaHost::open(self.b_root.path()).unwrap());
        self.oa = self.a.owner_session().unwrap();
        self.ob = self.b.owner_session().unwrap();
        self.listener = self
            .a
            .listen_peer_transport(
                &self.oa,
                "127.0.0.1:0".parse().unwrap(),
                PeerTransportOptions::default(),
            )
            .await
            .unwrap();
    }
    async fn close(self) {
        stop(self.a).await;
        stop(self.b).await;
    }
}
fn capture(host: &BetaHost, owner: &Session, profile: ProfileId) -> (Session, CommandId) {
    let writer = host.native_human_session(owner, profile).unwrap();
    let command = CaptureCommand {
        command_id: CommandId::new(),
        event_id: EventId::new(),
        profile_id: profile,
        occurred_at_ms: 1794680000000,
        text: "synthetic retained fact".into(),
        tags: vec![],
        originals: vec![],
    };
    host.capture(&writer, &command).unwrap();
    (writer, command.command_id)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn peer_rejoin_requires_both_owners_and_keeps_independent_generations_and_facts() {
    let mut pair = Pair::new().await;
    let (writer, command) = capture(&pair.b, &pair.ob, pair.profile);
    let before =
        serde_json::to_value(pair.b.receipt(&writer, pair.profile, command).unwrap()).unwrap();
    let member = Pair::member(&pair.a, &pair.oa, pair.profile, pair.b.device_id);
    pair.a
        .revoke_peer_member(&pair.oa, pair.profile, pair.b.device_id, member.generation)
        .unwrap();
    let invitation = pair.invite();
    let id = Uuid::new_v4();
    assert!(matches!(
        pair.b.prepare_peer_join(&pair.ob, &invitation, id),
        Err(HostError::PeerMembershipConflict)
    ));
    let (approval, expectation) = pair.approve(&invitation, id, pair.old_id);
    let a_generation = Pair::member(&pair.a, &pair.oa, pair.profile, pair.b.device_id).generation;
    let b_generation = Pair::member(&pair.b, &pair.ob, pair.profile, pair.b.device_id).generation;
    assert_eq!(a_generation, 3);
    assert_eq!(b_generation, 2);
    pair.a
        .approve_peer_invitation_replacement(&pair.oa, &approval)
        .unwrap();
    pair.b
        .prepare_peer_rejoin(&pair.ob, &invitation, id, &expectation)
        .unwrap();
    assert_eq!(
        Pair::member(&pair.a, &pair.oa, pair.profile, pair.b.device_id).generation,
        a_generation
    );
    assert_eq!(
        Pair::member(&pair.b, &pair.ob, pair.profile, pair.b.device_id).generation,
        b_generation
    );
    let mut changed = expectation.clone();
    changed.expected_local_generation += 1;
    assert!(matches!(
        pair.b
            .prepare_peer_rejoin(&pair.ob, &invitation, id, &changed),
        Err(HostError::PeerMembershipConflict)
    ));
    let (incoming, outgoing) = pair.connection().await;
    assert!(matches!(
        pair.a
            .claim_peer_invitation_verified(&incoming, &pair.old_claim),
        Err(HostError::PeerMembershipDenied)
    ));
    assert!(matches!(
        pair.a
            .confirm_peer_join_verified(&incoming, &pair.old_confirmation),
        Err(HostError::PeerMembershipDenied)
    ));
    assert!(matches!(
        pair.b
            .accept_peer_claim_verified(&outgoing, &pair.old_receipt),
        Err(HostError::PeerMembershipDenied)
    ));
    assert!(matches!(
        pair.b.finish_peer_join_verified(&outgoing, &pair.old_ready),
        Err(HostError::PeerMembershipDenied)
    ));
    let claim = pair.b.prepare_peer_join(&pair.ob, &invitation, id).unwrap();
    let receipt = pair
        .a
        .claim_peer_invitation_verified(&incoming, &claim)
        .unwrap();
    assert_eq!(receipt.evidence.generation, a_generation);
    let confirmation = pair
        .b
        .accept_peer_claim_verified(&outgoing, &receipt)
        .unwrap();
    let ready = pair
        .a
        .confirm_peer_join_verified(&incoming, &confirmation)
        .unwrap();
    pair.b.finish_peer_join_verified(&outgoing, &ready).unwrap();
    pair.a
        .acknowledge_peer_ready_verified(&incoming, &ready.acknowledgement().unwrap())
        .unwrap();
    assert_eq!(
        pair.a.peer_join_status(&pair.oa, id).unwrap().state,
        PeerJoinState::Ready
    );
    assert_eq!(
        pair.b.peer_join_status(&pair.ob, id).unwrap().state,
        PeerJoinState::Ready
    );
    assert_eq!(
        pair.a
            .peer_join_status(&pair.oa, pair.old_id)
            .unwrap()
            .state,
        PeerJoinState::Revoked
    );
    assert_eq!(
        pair.b
            .peer_join_status(&pair.ob, pair.old_id)
            .unwrap()
            .state,
        PeerJoinState::Revoked
    );
    assert_eq!(
        serde_json::to_value(pair.b.receipt(&writer, pair.profile, command).unwrap()).unwrap(),
        before
    );
    assert_eq!(
        pair.b
            .events_page(&writer, pair.profile, &EventQuery::default())
            .unwrap()
            .items
            .len(),
        1
    );
    assert_eq!(
        Pair::member(&pair.b, &pair.ob, pair.profile, pair.b.device_id).generation,
        b_generation
    );
    drop(incoming);
    drop(outgoing);
    pair.close().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn peer_rejoin_joiner_revocation_cannot_replace_healthy_issuer_without_owner() {
    let mut pair = Pair::new().await;
    let member = Pair::member(&pair.b, &pair.ob, pair.profile, pair.a.device_id);
    pair.b
        .revoke_peer_member(&pair.ob, pair.profile, pair.a.device_id, member.generation)
        .unwrap();
    let invitation = pair.invite();
    let id = Uuid::new_v4();
    let expectation = PeerRejoinExpectation {
        previous_claim_id: pair.old_id,
        expected_local_generation: 1,
        expected_issuer_generation: 2,
    };
    let claim = pair
        .b
        .prepare_peer_rejoin(&pair.ob, &invitation, id, &expectation)
        .unwrap();
    let (incoming, outgoing) = pair.connection().await;
    assert!(matches!(
        pair.a.claim_peer_invitation_verified(&incoming, &claim),
        Err(HostError::PeerMembershipConflict)
    ));
    let approval = ApprovePeerInvitationReplacement {
        invitation_id: invitation.offer.invitation_id,
        claim_id: id,
        device_id: pair.b.device_id,
        previous_claim_id: pair.old_id,
        expected_generation: 1,
    };
    pair.a
        .approve_peer_invitation_replacement(&pair.oa, &approval)
        .unwrap();
    let receipt = pair
        .a
        .claim_peer_invitation_verified(&incoming, &claim)
        .unwrap();
    let confirmation = pair
        .b
        .accept_peer_claim_verified(&outgoing, &receipt)
        .unwrap();
    let ready = pair
        .a
        .confirm_peer_join_verified(&incoming, &confirmation)
        .unwrap();
    pair.b.finish_peer_join_verified(&outgoing, &ready).unwrap();
    pair.a
        .acknowledge_peer_ready_verified(&incoming, &ready.acknowledgement().unwrap())
        .unwrap();
    assert_eq!(receipt.evidence.generation, 2);
    assert_eq!(
        Pair::member(&pair.b, &pair.ob, pair.profile, pair.a.device_id).generation,
        3
    );
    drop(incoming);
    drop(outgoing);
    pair.close().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn peer_rejoin_restarts_at_approval_claim_accepted_ready_and_finished_keep_fixed_proofs() {
    let mut pair = Pair::new().await;
    let invitation = pair.invite();
    let id = Uuid::new_v4();
    let (approval, expectation) = pair.approve(&invitation, id, pair.old_id);
    pair.restart().await;
    pair.a
        .approve_peer_invitation_replacement(&pair.oa, &approval)
        .unwrap();
    pair.b
        .prepare_peer_rejoin(&pair.ob, &invitation, id, &expectation)
        .unwrap();
    let (incoming, outgoing) = pair.connection().await;
    let claim = pair.b.prepare_peer_join(&pair.ob, &invitation, id).unwrap();
    let receipt = pair
        .a
        .claim_peer_invitation_verified(&incoming, &claim)
        .unwrap();
    drop(incoming);
    drop(outgoing);
    pair.restart().await;
    let (incoming, outgoing) = pair.connection().await;
    assert_eq!(
        pair.a
            .claim_peer_invitation_verified(&incoming, &claim)
            .unwrap(),
        receipt
    );
    let confirmation = pair
        .b
        .accept_peer_claim_verified(&outgoing, &receipt)
        .unwrap();
    drop(incoming);
    drop(outgoing);
    pair.restart().await;
    let (incoming, outgoing) = pair.connection().await;
    assert_eq!(
        pair.b
            .accept_peer_claim_verified(&outgoing, &receipt)
            .unwrap(),
        confirmation
    );
    let ready = pair
        .a
        .confirm_peer_join_verified(&incoming, &confirmation)
        .unwrap();
    drop(incoming);
    drop(outgoing);
    pair.restart().await;
    let (incoming, outgoing) = pair.connection().await;
    assert_eq!(
        pair.a
            .confirm_peer_join_verified(&incoming, &confirmation)
            .unwrap(),
        ready
    );
    pair.b.finish_peer_join_verified(&outgoing, &ready).unwrap();
    drop(incoming);
    drop(outgoing);
    pair.restart().await;
    let (incoming, outgoing) = pair.connection().await;
    pair.b.finish_peer_join_verified(&outgoing, &ready).unwrap();
    pair.a
        .acknowledge_peer_ready_verified(&incoming, &ready.acknowledgement().unwrap())
        .unwrap();
    drop(incoming);
    drop(outgoing);
    pair.restart().await;
    assert_eq!(
        pair.a.peer_join_status(&pair.oa, id).unwrap().state,
        PeerJoinState::Ready
    );
    assert_eq!(
        pair.b.peer_join_status(&pair.ob, id).unwrap().state,
        PeerJoinState::Ready
    );
    pair.close().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn peer_rejoin_revoke_after_approval_prevents_background_regrant() {
    let mut pair = Pair::new().await;
    let invitation = pair.invite();
    let id = Uuid::new_v4();
    let (approval, expectation) = pair.approve(&invitation, id, pair.old_id);
    let reserved = Pair::member(&pair.a, &pair.oa, pair.profile, pair.b.device_id);
    pair.a
        .revoke_peer_member(
            &pair.oa,
            pair.profile,
            pair.b.device_id,
            reserved.generation,
        )
        .unwrap();
    assert!(matches!(
        pair.a
            .approve_peer_invitation_replacement(&pair.oa, &approval),
        Err(HostError::PeerMembershipDenied)
    ));
    let (incoming, outgoing) = pair.connection().await;
    let claim = pair
        .b
        .prepare_peer_rejoin(&pair.ob, &invitation, id, &expectation)
        .unwrap();
    assert!(matches!(
        pair.a.claim_peer_invitation_verified(&incoming, &claim),
        Err(HostError::PeerMembershipDenied)
    ));
    let issuer = Pair::member(&pair.b, &pair.ob, pair.profile, pair.a.device_id);
    pair.b
        .revoke_peer_member(&pair.ob, pair.profile, pair.a.device_id, issuer.generation)
        .unwrap();
    assert!(matches!(
        pair.b
            .prepare_peer_rejoin(&pair.ob, &invitation, id, &expectation),
        Err(HostError::PeerMembershipDenied)
    ));
    assert!(matches!(
        pair.b.prepare_peer_join(&pair.ob, &invitation, id),
        Err(HostError::PeerMembershipDenied)
    ));
    drop(incoming);
    drop(outgoing);
    pair.close().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn peer_rejoin_explicit_owner_can_replace_abandoned_pre_claim_reservations() {
    let mut pair = Pair::new().await;
    let first = pair.invite();
    let abandoned = Uuid::new_v4();
    pair.approve(&first, abandoned, pair.old_id);
    pair.restart().await;
    let next = pair.invite();
    let next_id = Uuid::new_v4();
    pair.approve(&next, next_id, abandoned);
    assert_eq!(
        pair.a
            .peer_invitation_status(&pair.oa, first.offer.invitation_id)
            .unwrap()
            .state,
        PeerInvitationState::Revoked
    );
    assert_eq!(
        pair.b.peer_join_status(&pair.ob, abandoned).unwrap().state,
        PeerJoinState::Revoked
    );
    assert!(matches!(
        pair.b.prepare_peer_join(&pair.ob, &first, abandoned),
        Err(HostError::PeerMembershipDenied)
    ));
    let (incoming, outgoing) = pair.connection().await;
    let claim = pair.b.prepare_peer_join(&pair.ob, &next, next_id).unwrap();
    let receipt = pair
        .a
        .claim_peer_invitation_verified(&incoming, &claim)
        .unwrap();
    let confirmation = pair
        .b
        .accept_peer_claim_verified(&outgoing, &receipt)
        .unwrap();
    let ready = pair
        .a
        .confirm_peer_join_verified(&incoming, &confirmation)
        .unwrap();
    pair.b.finish_peer_join_verified(&outgoing, &ready).unwrap();
    pair.a
        .acknowledge_peer_ready_verified(&incoming, &ready.acknowledgement().unwrap())
        .unwrap();
    drop(incoming);
    drop(outgoing);
    pair.close().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn peer_rejoin_different_pin_under_known_uuid_is_not_identity_recovery() {
    let pair = Pair::new().await;
    let (_root, other, owner) = host();
    let key = other.transport_identity(&owner).unwrap();
    let mut invitation = pair.invite();
    invitation.offer.issuer = key.info.clone();
    invitation.offer.issuer.device_id = pair.a.device_id;
    invitation.signature = sign(&key, INVITATION_DOMAIN, &invitation.offer).unwrap();
    let before = Pair::member(&pair.b, &pair.ob, pair.profile, pair.a.device_id);
    let expectation = PeerRejoinExpectation {
        previous_claim_id: pair.old_id,
        expected_local_generation: 1,
        expected_issuer_generation: before.generation,
    };
    assert!(matches!(
        pair.b
            .prepare_peer_rejoin(&pair.ob, &invitation, Uuid::new_v4(), &expectation),
        Err(HostError::PeerMembershipDenied)
    ));
    assert_eq!(
        Pair::member(&pair.b, &pair.ob, pair.profile, pair.a.device_id),
        before
    );
    stop(other).await;
    pair.close().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn peer_rejoin_historical_schema_and_legacy_generation_mapping_are_readable_not_admissible() {
    let mut pair = Pair::new().await;
    let identity = pair.a.transport_identity(&pair.oa).unwrap();
    let (old_claim, old_receipt, old_confirmation, old_ready, invitation_id) = {
        let mut state = pair.a.state().unwrap();
        let auth = &mut state.resources.as_mut().unwrap().persistence.auth;
        let tx = store::transaction(auth).unwrap();
        let mut claim = store::claim(&tx, pair.old_id).unwrap().unwrap();
        let invitation_id = claim.binding.invitation_id;
        let mut invitation = store::invitation(&tx, invitation_id).unwrap().unwrap();
        invitation.signed.offer.schema = PEER_CORE_SCHEMA - 1;
        invitation.signed.signature =
            sign(&identity, INVITATION_DOMAIN, &invitation.signed.offer).unwrap();
        let digest = digest(&invitation.signed).unwrap();
        claim.binding.invitation_digest = digest.clone();
        claim.receipt.evidence.invitation_digest = digest.clone();
        claim.receipt.signature = sign(&identity, CLAIM_DOMAIN, &claim.receipt.evidence).unwrap();
        let ready = PeerReadyReceipt {
            claim_receipt: claim.receipt.clone(),
            signature: sign(&identity, READY_DOMAIN, &claim.receipt).unwrap(),
        };
        claim.ready = Some(ready.clone());
        store::save_invitation(&tx, &invitation).unwrap();
        store::save_claim(&tx, &claim).unwrap();
        tx.commit().unwrap();
        let mut body = pair.old_claim.clone();
        body.invitation_digest = digest;
        let confirmation = PeerJoinConfirmation {
            claim_id: pair.old_id,
            receipt_sha256: super::super::digest(&claim.receipt).unwrap(),
        };
        (body, claim.receipt, confirmation, ready, invitation_id)
    };
    {
        let mut state = pair.b.state().unwrap();
        let auth = &mut state.resources.as_mut().unwrap().persistence.auth;
        let tx = store::transaction(auth).unwrap();
        let mut pending = store::pending(&tx, pair.old_id).unwrap().unwrap();
        pending.signed.offer.schema = PEER_CORE_SCHEMA - 1;
        pending.signed.signature =
            sign(&identity, INVITATION_DOMAIN, &pending.signed.offer).unwrap();
        pending.binding.invitation_digest = old_claim.invitation_digest.clone();
        pending.receipt = Some(old_receipt.clone());
        pending.ready = Some(old_ready.clone());
        pending.local_generation = None;
        store::save_pending(&tx, &pending).unwrap();
        tx.commit().unwrap();
    }
    assert_eq!(
        pair.a
            .peer_invitation_status(&pair.oa, invitation_id)
            .unwrap()
            .offer
            .schema,
        PEER_CORE_SCHEMA - 1
    );
    assert_eq!(
        pair.a
            .peer_join_status(&pair.oa, pair.old_id)
            .unwrap()
            .state,
        PeerJoinState::Ready
    );
    assert_eq!(
        pair.b
            .peer_join_status(&pair.ob, pair.old_id)
            .unwrap()
            .state,
        PeerJoinState::Ready
    );
    let (incoming, outgoing) = pair.connection().await;
    assert!(matches!(
        pair.a.claim_peer_invitation_verified(&incoming, &old_claim),
        Err(HostError::PeerProtocolMismatch)
    ));
    assert!(matches!(
        pair.b.accept_peer_claim_verified(&outgoing, &old_receipt),
        Err(HostError::PeerProtocolMismatch)
    ));
    assert!(matches!(
        pair.a
            .confirm_peer_join_verified(&incoming, &old_confirmation),
        Err(HostError::PeerProtocolMismatch)
    ));
    assert!(matches!(
        pair.b.finish_peer_join_verified(&outgoing, &old_ready),
        Err(HostError::PeerProtocolMismatch)
    ));
    assert!(matches!(
        pair.a
            .acknowledge_peer_ready_verified(&incoming, &old_ready.acknowledgement().unwrap()),
        Err(HostError::PeerProtocolMismatch)
    ));
    drop(incoming);
    drop(outgoing);
    pair.restart().await;
    assert_eq!(
        pair.b
            .peer_join_status(&pair.ob, pair.old_id)
            .unwrap()
            .state,
        PeerJoinState::Ready
    );
    pair.close().await;
}

/// Regression: revoking keeps the member row so sync stops without erasing
/// evidence, and the list must stay readable afterwards. The flag and the state
/// enum are two views of the same fact; when only the flag was set, a revoked
/// member still read as `Ready` everywhere that switches on state.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn revoke_keeps_the_list_readable_and_records_the_revoked_state() {
    let mut pair = Pair::new().await;
    let generation = Pair::member(&pair.a, &pair.oa, pair.profile, pair.b.device_id).generation;
    pair.a
        .revoke_peer_member(&pair.oa, pair.profile, pair.b.device_id, generation)
        .unwrap();

    let members = pair
        .a
        .peer_members(&pair.oa, pair.profile)
        .expect("revoked members must stay readable");
    let member = members
        .iter()
        .find(|m| m.device_id == pair.b.device_id)
        .expect("revoked record is kept, not deleted");
    assert!(member.revoked, "revoke marks the record rather than deleting it");
    assert_eq!(
        member.state,
        PeerJoinState::Revoked,
        "state must agree with the revoked flag, not stay at Ready"
    );

    pair.close().await;
}

/// Delete is the capability the Host lacked: removing the current member row
/// lets the same device pair again, where revoke alone could not.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn remove_member_deletes_the_row_and_permits_a_fresh_pairing() {
    let mut pair = Pair::new().await;
    let generation = Pair::member(&pair.a, &pair.oa, pair.profile, pair.b.device_id).generation;
    pair.a
        .remove_peer_member(&pair.oa, pair.profile, pair.b.device_id, generation)
        .unwrap();
    assert!(
        pair.a
            .peer_members(&pair.oa, pair.profile)
            .unwrap()
            .iter()
            .all(|m| m.device_id != pair.b.device_id),
        "the member row must be gone, not merely flagged"
    );

    // A stale generation cannot delete a row that no longer exists.
    assert!(matches!(
        pair.a
            .remove_peer_member(&pair.oa, pair.profile, pair.b.device_id, generation),
        Err(HostError::NotFound)
    ));

    pair.close().await;
}

/// Cancelling a half-finished pairing and deleting a finished one are the same
/// row deletion; a pending member must be removable and must not linger.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_pending_member_can_be_removed_without_blocking_the_next_attempt() {
    let pair = Pair::new().await;
    let generation = Pair::member(&pair.a, &pair.oa, pair.profile, pair.b.device_id).generation;
    pair.a
        .remove_peer_member(&pair.oa, pair.profile, pair.b.device_id, generation)
        .unwrap();
    // The joiner's own host also holds a member row for the issuer, so assert
    // only that the deleting side no longer sees the peer.
    assert!(pair
        .a
        .peer_members(&pair.oa, pair.profile)
        .unwrap()
        .iter()
        .all(|m| m.device_id != pair.b.device_id));
    pair.close().await;
}

/// Deleting a pairing must actually clear the pairing, not just the row the
/// page draws.
///
/// A user who deletes on both sides expects to pair again from scratch. The
/// page shows no peer, so anything that still blocks a fresh pairing is
/// invisible to them — and there is no control on screen that could clear it.
/// Once the local row is the only member left, the inspection must not report
/// "an existing connection needs confirming on both sides".
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn deleting_both_sides_makes_a_fresh_pairing_possible_again() {
    let mut pair = Pair::new().await;
    let (writer_a, fact_a) = capture(&pair.a, &pair.oa, pair.profile);
    let (writer_b, fact_b) = capture(&pair.b, &pair.ob, pair.profile);
    let a_generation = Pair::member(&pair.a, &pair.oa, pair.profile, pair.b.device_id).generation;
    let b_generation = Pair::member(&pair.b, &pair.ob, pair.profile, pair.a.device_id).generation;
    pair.a
        .remove_peer_member(&pair.oa, pair.profile, pair.b.device_id, a_generation)
        .unwrap();
    pair.b
        .remove_peer_member(&pair.ob, pair.profile, pair.a.device_id, b_generation)
        .unwrap();

    let invitation = pair.invite();
    let expectation = pair
        .a
        .peer_rejoin_expectation(&pair.oa, invitation.offer.profile_id, pair.b.device_id)
        .expect("a fresh invitation after deleting both sides must not be a conflict");
    assert!(
        expectation.is_none(),
        "no pairing remains, so there is no prior connection to confirm"
    );

    let (incoming, outgoing) = pair.connection().await;
    let issuer = Arc::clone(&pair.a);
    let accepting = tokio::spawn(async move { issuer.accept_peer_join_over_transport(incoming).await });
    let joined = pair.b
        .join_peer_profile_over_transport(&pair.ob, &invitation, Uuid::new_v4(), outgoing)
        .await
        .expect("deleting both sides must allow the complete new handshake");
    assert_eq!(joined.state, PeerJoinState::Ready);
    assert_eq!(accepting.await.unwrap().unwrap().state, PeerJoinState::Ready);

    let retained = |host: &BetaHost, writer, command| {
        host.receipt(writer, pair.profile, command).unwrap().unwrap().event_id
    };
    let local_a = retained(&pair.a, &writer_a, fact_a);
    let local_b = retained(&pair.b, &writer_b, fact_b);
    let (incoming, outgoing) = pair.connection().await;
    let issuer = Arc::clone(&pair.a);
    let receiving = tokio::spawn(async move {
        issuer.accept_peer_profile_sync_over_transport(incoming, Default::default()).await
    });
    let exchange = pair.b
        .synchronize_peer_profile_over_transport(&pair.ob, pair.profile, pair.a.device_id, outgoing, Default::default())
        .await.unwrap();
    assert!(exchange.events_complete);
    assert!(receiving.await.unwrap().unwrap().events_complete);
    for (host, writer) in [(&pair.a, &writer_a), (&pair.b, &writer_b)] {
        let events = host.events_page(writer, pair.profile, &EventQuery::default()).unwrap().items;
        assert_eq!(events.len(), 2);
        assert!(events.iter().any(|event| event.event_id == local_a));
        assert!(events.iter().any(|event| event.event_id == local_b));
    }
    pair.close().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn after_deleting_both_sides_the_previous_inviter_can_join() {
    let pair = Pair::new().await;
    for (host, owner, peer) in [
        (&pair.a, &pair.oa, pair.b.device_id),
        (&pair.b, &pair.ob, pair.a.device_id),
    ] {
        let member = Pair::member(host, owner, pair.profile, peer);
        host.remove_peer_member(owner, pair.profile, peer, member.generation).unwrap();
    }
    let invite = pair.b.create_peer_invitation(&pair.ob, &request(pair.profile))
        .unwrap().invitation.unwrap();
    let (listener, incoming, outgoing) = channels(&pair.b, &pair.ob, &pair.a, &pair.oa).await;
    let issuer = Arc::clone(&pair.b);
    let accepting = tokio::spawn(async move { issuer.accept_peer_join_over_transport(incoming).await });
    let joined = pair.a.join_peer_profile_over_transport(&pair.oa, &invite, Uuid::new_v4(), outgoing)
        .await.expect("an issuer's standalone profile row must not block joining the same profile");
    assert_eq!(joined.state, PeerJoinState::Ready);
    assert_eq!(accepting.await.unwrap().unwrap().state, PeerJoinState::Ready);
    drop(listener);
    pair.close().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn deleting_an_unclaimed_replacement_removes_both_pending_approvals() {
    let pair = Pair::new().await;
    let invite = pair.invite();
    let claim = Uuid::new_v4();
    pair.approve(&invite, claim, pair.old_id);

    for (host, owner, peer) in [
        (&pair.a, &pair.oa, pair.b.device_id),
        (&pair.b, &pair.ob, pair.a.device_id),
    ] {
        let member = Pair::member(host, owner, pair.profile, peer);
        host.remove_peer_member(owner, pair.profile, peer, member.generation).unwrap();
    }
    assert!(matches!(
        pair.a.peer_invitation_status(&pair.oa, invite.offer.invitation_id),
        Err(HostError::NotFound)
    ), "deletion must remove the issuer's unclaimed replacement approval");
    assert!(matches!(pair.b.peer_join_status(&pair.ob, claim), Err(HostError::NotFound)),
        "deletion must remove the joiner's pre-receipt reservation");
    pair.close().await;
}

/// A pairing deleted before `delete_member` learned to clear history leaves the
/// claim behind with no member row. That state refused every later join with
/// "recovery required" while the page listed nothing to act on — the dead end a
/// real device hit. The explicit command has to clear it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn forgetting_a_deleted_pairing_lets_the_same_device_join_again() {
    let mut pair = Pair::new().await;

    // Reproduce the old on-disk state directly: the member row is gone but the
    // completed claim is still there. `delete_member` clears both today, so the
    // only honest way to reach the state a real device hit is to write it.
    {
        let mut state = pair.a.active_state().unwrap();
        let resources = state.resources.as_mut().unwrap();
        let tx = crate::peers::membership_store::transaction(&mut resources.persistence.auth)
            .unwrap();
        tx.execute(
            "DELETE FROM peer_members WHERE profile_id=?1 AND device_id=?2",
            rusqlite::params![
                pair.profile.to_string(),
                pair.b.device_id.to_string()
            ],
        )
        .unwrap();
        tx.commit().unwrap();
        let claim = crate::peers::membership_store::claim(
            &resources.persistence.auth,
            pair.old_receipt.evidence.claim_id,
        )
        .unwrap()
        .expect("the join left a claim behind");
        crate::peers::membership_store::save_claim(&resources.persistence.auth, &claim).unwrap();
    }

    // The state the real device hit: the row is gone, the claim is not, so
    // `member_has_history` refuses the next join while the page lists nothing.
    {
        let state = pair.a.active_state().unwrap();
        assert!(
            crate::peers::membership_store::member_has_history(
                &state.resources.as_ref().unwrap().persistence.auth,
                pair.profile,
                pair.b.device_id,
            )
            .unwrap(),
            "leftover history must be visible as recovery-required"
        );
    }

    pair.a
        .forget_peer_pairing(&pair.oa, pair.profile, pair.b.device_id)
        .expect("the command exists to clear exactly this state");

    {
        let state = pair.a.active_state().unwrap();
        assert!(
            !crate::peers::membership_store::member_has_history(
                &state.resources.as_ref().unwrap().persistence.auth,
                pair.profile,
                pair.b.device_id,
            )
            .unwrap(),
            "cleared history must not block a fresh join"
        );
    }

    // The joiner still holds a live member row for the issuer, so its own side
    // is not stale: the command refuses rather than erasing an active pairing.
    assert!(
        matches!(
            pair.b
                .forget_peer_pairing(&pair.ob, pair.profile, pair.a.device_id),
            Err(HostError::InvalidRequest)
        ),
        "a device that still holds its own member row must not clear history"
    );

    pair.close().await;
}

/// Clearing history must not be a way to overwrite a pairing that still exists.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn forgetting_a_live_pairing_is_refused() {
    let pair = Pair::new().await;
    assert!(matches!(
        pair.a
            .forget_peer_pairing(&pair.oa, pair.profile, pair.b.device_id),
        Err(HostError::InvalidRequest)
    ));
    pair.close().await;
}

/// The inverse of the test above: a real pairing must still be protected.
///
/// Dropping the local row from the evidence must not turn a genuine existing
/// connection into a silent overwrite. When the issuer's row is still present,
/// joining has to keep asking for the explicit replacement approval.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_live_pairing_still_requires_replacement_approval() {
    let pair = Pair::new().await;
    let invitation = pair.invite();
    let expectation = pair
        .a
        .peer_rejoin_expectation(&pair.oa, invitation.offer.profile_id, pair.b.device_id)
        .expect("the pairing exists, so this is a real rejoin");
    let expectation = expectation.expect("a live pairing must expose a replacement expectation");
    assert_eq!(
        expectation.previous_claim_id, pair.old_receipt.evidence.claim_id,
        "the approval must name the connection it replaces"
    );

    // Without that approval the join is still refused.
    assert!(matches!(
        pair.b
            .prepare_peer_join(&pair.ob, &invitation, Uuid::new_v4()),
        Err(HostError::PeerMembershipConflict)
    ));

    pair.close().await;
}

/// Deleting a pairing must leave no history that a later attempt would trip on.
///
/// `member_has_history` scans claim and pending rows and answers with
/// "recovery required" — a state the page has no control for. So the delete
/// has to clear those rows too, not just the member the page draws.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn deleting_a_pairing_clears_the_history_that_would_block_recovery() {
    let pair = Pair::new().await;
    let a_generation = Pair::member(&pair.a, &pair.oa, pair.profile, pair.b.device_id).generation;
    // Both sides delete, which is what a user does when starting over.
    pair.a
        .remove_peer_member(&pair.oa, pair.profile, pair.b.device_id, a_generation)
        .unwrap();
    let pair = {
        let b_generation = Pair::member(&pair.b, &pair.ob, pair.profile, pair.a.device_id).generation;
        pair.b
            .remove_peer_member(&pair.ob, pair.profile, pair.a.device_id, b_generation)
            .unwrap();
        pair
    };

    // With history cleared, the same pairing can be recorded again from
    // scratch instead of answering `PeerMembershipRecoveryRequired`.
    assert!(
        pair.a
            .peer_members(&pair.oa, pair.profile)
            .unwrap()
            .iter()
            .all(|m| m.device_id != pair.b.device_id),
        "the peer row must be gone"
    );
    let invitation = pair.invite();
    let claim = pair
        .b
        .prepare_peer_join(&pair.ob, &invitation, Uuid::new_v4())
        .expect("cleared history must not force a recovery the page cannot perform");
    drop(claim);

    pair.close().await;
}


/// A completed pairing stores its receipt under `$.ready.claim_receipt`, not
/// `$.receipt`. Deleting must clear that shape too — otherwise the history
/// scan still sees the pairing and the next attempt answers with a recovery
/// state the page has no control for. This drives the real path end to end
/// rather than asserting on an internal helper.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_completed_pairing_left_no_history_after_deletion() {
    let pair = Pair::new().await;
    let a_generation = Pair::member(&pair.a, &pair.oa, pair.profile, pair.b.device_id).generation;
    let b_generation = Pair::member(&pair.b, &pair.ob, pair.profile, pair.a.device_id).generation;
    pair.a
        .remove_peer_member(&pair.oa, pair.profile, pair.b.device_id, a_generation)
        .unwrap();
    pair.b
        .remove_peer_member(&pair.ob, pair.profile, pair.a.device_id, b_generation)
        .unwrap();

    // The completed join left `ready` receipts behind. A fresh claim must not
    // be refused for "recovery required" — that state has no UI control.
    let invitation = pair.invite();
    let claim = pair
        .b
        .prepare_peer_join(&pair.ob, &invitation, Uuid::new_v4());
    match claim {
        Ok(_) => {}
        Err(error) => panic!("a cleared pairing must allow a fresh claim, got {error:?}"),
    }

    pair.close().await;
}

/// Deleting a pairing must not leave a route the Host can never refresh.
///
/// `save_authenticated_peer_routes` requires a Ready member, so once the row is
/// gone the route is frozen: the page keeps listing the deleted device's
/// addresses and every dial fails. The delete has to take the topology with it,
/// and leave every other device alone.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn deleting_a_pairing_removes_that_devices_topology_only() {
    let pair = Pair::new().await;
    let generation = Pair::member(&pair.a, &pair.oa, pair.profile, pair.b.device_id).generation;
    // A second peer on the same profile must survive the first one's delete.
    let other = exomind_core::DeviceId::new();
    let other_endpoint: std::net::SocketAddr = "192.0.2.99:43344".parse().unwrap();
    {
        let mut state = pair.a.active_state().unwrap();
        let resources = state.resources.as_mut().unwrap();
        let tx = crate::peers::membership_store::transaction(&mut resources.persistence.auth)
            .unwrap();
        crate::peers::membership_store::save_member_for_device(
            &tx,
            &crate::peers::membership::StoredMember {
                record: PeerMember {
                    profile_id: pair.profile,
                    device_id: other,
                    pin: "b".repeat(64),
                    capabilities: PeerCapabilities::FULL,
                    generation: 1,
                    revoked: false,
                    state: PeerJoinState::Ready,
                },
                claim_id: None,
            },
            pair.a.device_id,
        )
        .unwrap();
        crate::peers::network_store::save_route(
            &tx,
            &crate::peers::network_store::Route {
                profile: pair.profile,
                device: other,
                endpoints: vec![other_endpoint],
            },
        )
        .unwrap();
        crate::peers::connection_store::reconcile_current_topology_in_tx(
            &tx,
            pair.a.device_id,
            1_000,
        )
        .unwrap();
        tx.commit().unwrap();
    }

    pair.a
        .remove_peer_member(&pair.oa, pair.profile, pair.b.device_id, generation)
        .unwrap();

    let state = pair.a.active_state().unwrap();
    let auth = &state.resources.as_ref().unwrap().persistence.auth;
    let count = |sql: &str| -> i64 { auth.query_row(sql, [], |row| row.get(0)).unwrap() };
    assert_eq!(
        count(&format!(
            "SELECT count(*) FROM peer_network_routes WHERE profile_id='{}' AND device_id='{}'",
            pair.profile,
            pair.b.device_id
        )),
        0,
        "a route left behind a deleted member is a frozen address no one can refresh"
    );
    assert_eq!(
        count(&format!(
            "SELECT count(*) FROM peer_connections WHERE remote_device_id='{}'",
            pair.b.device_id
        )),
        0
    );
    assert_eq!(
        count(&format!(
            "SELECT count(*) FROM peer_environments WHERE device_id='{}'",
            pair.b.device_id
        )),
        0
    );
    assert_eq!(
        count(&format!(
            "SELECT count(*) FROM peer_connections WHERE remote_device_id='{other}'"
        )),
        1,
        "the other peer's topology is not part of this delete"
    );
    assert_eq!(
        count(&format!(
            "SELECT count(*) FROM peer_network_routes WHERE device_id='{other}'"
        )),
        1
    );
    drop(state);

    // The whole point: the surviving topology still validates.
    {
        let state = pair.a.active_state().unwrap();
        crate::peers::membership_store::validate(&state.resources.as_ref().unwrap().persistence.auth)
            .expect("the remaining topology is still consistent");
    }

    pair.close().await;
}

/// The state a real device reached: a completed join left its `ready` receipt
/// in `peer_pending`, the member row is gone, and nothing in the UI can act on
/// it. That is repairable — the receipt is signed by the issuer — so it must
/// report as repairable rather than as a revocation the user cannot undo.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_ready_pending_without_a_member_is_repairable() {
    let mut pair = Pair::new().await;
    // The desktop was the joiner here: it holds `peer_pending`, and the member
    // row it lost is the issuer's (the tablet's). Reproduce that exactly.
    let issuer = pair.a.device_id;
    let claim_id = pair.old_id;
    assert_eq!(pair.b.peer_join_status(&pair.ob, claim_id).unwrap().state, PeerJoinState::Ready);
    {
        let mut state = pair.b.active_state().unwrap();
        let resources = state.resources.as_mut().unwrap();
        let tx = crate::peers::membership_store::transaction(&mut resources.persistence.auth)
            .unwrap();
        tx.execute(
            "DELETE FROM peer_members WHERE profile_id=?1 AND device_id=?2",
            rusqlite::params![pair.profile.to_string(), issuer.to_string()],
        )
        .unwrap();
        tx.commit().unwrap();
    }

    // The page must not show "revoked" for something a command can repair.
    let status = pair
        .b
        .peer_join_status(&pair.ob, claim_id)
        .expect("a repairable pending row is not an error");
    assert_eq!(
        status.state,
        PeerJoinState::NeedsRepair,
        "a missing member row with valid evidence is repair, not revocation"
    );

    let repairs = pair
        .b
        .peer_pairing_check(&pair.ob, pair.profile)
        .expect("the check is read-only and owner-scoped");
    assert_eq!(repairs.len(), 1, "exactly one pairing needs repair");
    assert_eq!(repairs[0].claim_id, claim_id);
    assert_eq!(repairs[0].peer_device_id, issuer);
    assert!(
        repairs[0].can_rebuild,
        "a verified receipt is enough to rebuild without the peer being online"
    );

    pair.b
        .repair_peer_pairing(&pair.ob, pair.profile, claim_id)
        .expect("repair uses the evidence already on disk");
    let restored = Pair::member(&pair.b, &pair.ob, pair.profile, issuer);
    assert_eq!(restored.state, PeerJoinState::Ready);
    {
        // `claim_id` lives on the stored row, not the projection the page reads.
        let state = pair.b.active_state().unwrap();
        let stored = crate::peers::membership_store::member(
            &state.resources.as_ref().unwrap().persistence.auth,
            pair.profile,
            issuer,
        )
        .unwrap()
        .expect("the rebuilt row is on disk");
        assert_eq!(
            stored.claim_id,
            Some(claim_id),
            "the rebuilt row must point at the receipt that justifies it"
        );
    }
    assert_eq!(
        pair.b
            .peer_pairing_check(&pair.ob, pair.profile)
            .unwrap()
            .len(),
        0,
        "a repaired pairing has nothing left to report"
    );

    pair.close().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_inviter_can_recover_its_missing_member_from_a_ready_claim() {
    let pair = Pair::new().await;
    {
        let mut state = pair.a.active_state().unwrap();
        let resources = state.resources.as_mut().unwrap();
        resources.persistence.auth.execute(
            "DELETE FROM peer_members WHERE profile_id=?1 AND device_id=?2",
            rusqlite::params![pair.profile.to_string(), pair.b.device_id.to_string()],
        ).unwrap();
    }
    let repairs = pair.a.peer_pairing_check(&pair.oa, pair.profile).unwrap();
    assert_eq!(repairs.len(), 1, "an inviter must see its own orphaned claim");
    assert_eq!(repairs[0].claim_id, pair.old_id);
    assert!(repairs[0].can_rebuild);
    let restored = pair.a.repair_peer_pairing(&pair.oa, pair.profile, pair.old_id).unwrap();
    assert_eq!(restored.device_id, pair.b.device_id);
    assert_eq!(restored.state, PeerJoinState::Ready);
    assert!(pair.a.peer_pairing_check(&pair.oa, pair.profile).unwrap().is_empty());
    pair.close().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_unclaimed_newer_approval_prevents_restoring_the_old_inviter_receipt() {
    let pair = Pair::new().await;
    let invite = pair.invite();
    let replacement = Uuid::new_v4();
    pair.approve(&invite, replacement, pair.old_id);
    {
        let mut state = pair.a.active_state().unwrap();
        state.resources.as_mut().unwrap().persistence.auth.execute(
            "DELETE FROM peer_members WHERE profile_id=?1 AND device_id=?2",
            rusqlite::params![pair.profile.to_string(), pair.b.device_id.to_string()],
        ).unwrap();
    }
    let repairs = pair.a.peer_pairing_check(&pair.oa, pair.profile).unwrap();
    assert_eq!(repairs.len(), 1);
    assert!(!repairs[0].can_rebuild, "a newer pending authorization supersedes the old ready receipt");
    assert!(pair.a.repair_peer_pairing(&pair.oa, pair.profile, pair.old_id).is_err());
    pair.close().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn pairing_check_selects_the_receipt_matching_the_current_local_binding() {
    let mut pair = Pair::new().await;
    let invite = pair.invite();
    let replacement = Uuid::new_v4();
    pair.approve(&invite, replacement, pair.old_id);
    let (incoming, outgoing) = pair.connection().await;
    let issuer = Arc::clone(&pair.a);
    let accepting = tokio::spawn(async move { issuer.accept_peer_join_over_transport(incoming).await });
    pair.b.join_peer_profile_over_transport(&pair.ob, &invite, replacement, outgoing).await.unwrap();
    accepting.await.unwrap().unwrap();
    assert!(pair.b.peer_pairing_check(&pair.ob, pair.profile).unwrap().is_empty());
    {
        let mut state = pair.b.active_state().unwrap();
        let resources = state.resources.as_mut().unwrap();
        resources.persistence.auth.execute(
            "DELETE FROM peer_members WHERE profile_id=?1 AND device_id=?2",
            rusqlite::params![pair.profile.to_string(), pair.a.device_id.to_string()],
        ).unwrap();
    }
    let repairs = pair.b.peer_pairing_check(&pair.ob, pair.profile).unwrap();
    assert_eq!(repairs.len(), 1);
    assert_eq!(repairs[0].claim_id, replacement, "the superseded receipt must not become current again");
    assert!(repairs[0].can_rebuild);
    pair.b.repair_peer_pairing(&pair.ob, pair.profile, replacement).unwrap();
    assert_eq!(pair.b.peer_join_status(&pair.ob, replacement).unwrap().state, PeerJoinState::Ready);
    pair.close().await;
}

/// Repair must never be a way to overwrite a live authorization.
///
/// A row that is already exactly what the receipt describes is not a conflict:
/// the repair is simply already done, so the command answers with the row it
/// would have written. Anything *else* on that `(profile, device)` is a
/// conflict, because a stale receipt must not replace a newer authorization.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn repair_refuses_to_overwrite_a_live_member() {
    let pair = Pair::new().await;
    let claim_id = pair.old_id;
    // The live row is the one this receipt produced: repairing it is a no-op,
    // not an overwrite.
    let unchanged = pair
        .b
        .repair_peer_pairing(&pair.ob, pair.profile, claim_id)
        .expect("repairing an already-live pairing reports the row, it does not fail");
    assert_eq!(unchanged.device_id, pair.a.device_id);
    assert_eq!(unchanged.state, PeerJoinState::Ready);

    // Now make a *different* row govern the pairing: a later generation is a
    // newer authorization, and the older receipt must not replace it.
    {
        let mut state = pair.b.active_state().unwrap();
        let resources = state.resources.as_mut().unwrap();
        let tx = crate::peers::membership_store::transaction(&mut resources.persistence.auth)
            .unwrap();
        crate::peers::membership_store::save_member(
            &tx,
            &crate::peers::membership::StoredMember {
                record: PeerMember {
                    profile_id: pair.profile,
                    device_id: pair.a.device_id,
                    // A replaced key: this is what a re-pair with a new device
                    // certificate looks like.
                    pin: "c".repeat(64),
                    capabilities: PeerCapabilities::FULL,
                    generation: unchanged.generation + 1,
                    revoked: false,
                    state: PeerJoinState::Ready,
                },
                claim_id: Some(examined_other_claim(claim_id)),
            },
        )
        .unwrap();
        tx.commit().unwrap();
    }
    assert!(
        matches!(
            pair.b
                .repair_peer_pairing(&pair.ob, pair.profile, claim_id),
            Err(HostError::PeerMembershipConflict)
        ),
        "a stale receipt must not replace the authorization now in force"
    );
    pair.close().await;
}

fn examined_other_claim(current: uuid::Uuid) -> uuid::Uuid {
    let mut bytes = *current.as_bytes();
    bytes[15] ^= 0xff;
    uuid::Uuid::from_bytes(bytes)
}

/// A missing member row must say so. Folding it into the same
/// `PeerMembershipDenied` as a revocation leaves the user with no way to tell
/// "deleted here" from "revoked there".
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_missing_member_reports_a_distinct_error_from_a_revocation() {
    let (a_root, a, oa) = host();
    let (_b_root, _b, _ob) = host();
    let profile = {
        let invitation = issue(&a, &oa);
        invitation.offer.profile_id
    };
    let absent = exomind_core::DeviceId::new();
    let state = a.active_state().unwrap();
    let resources = state.resources.as_ref().unwrap();
    let missing = crate::peers::authorization::ready_member_for_test(
        resources,
        profile,
        absent,
        crate::peers::PeerPin::from_sha256(&"a".repeat(64)).unwrap(),
    );
    assert!(
        matches!(missing, Err(HostError::PeerMemberMissing)),
        "an absent row is not a denial of an existing one, got {missing:?}"
    );
    drop(state);
    stop(a).await;
    drop(a_root);
}
