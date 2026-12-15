//! Profile membership is a Host authority, separate from TLS possession and
//! local Owner/Grant sessions. All writes requalify under the shared gate.
#[path = "membership_rejoin.rs"]
pub(super) mod rejoin;
#[path = "membership_types.rs"]
mod types;
use super::{
    Identity, PeerChannel, PeerPin,
    authorization::{PeerOperation, PeerProfileScope},
    identity, membership_store as store,
};
use crate::{BetaHost, HostError, Session};
use exomind_core::{DeviceId, ProfileId};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
pub use types::*;
use uuid::Uuid;

const INVITATION_DOMAIN: &[u8] = b"exomind-peer-invitation/1\0";
const CLAIM_DOMAIN: &[u8] = b"exomind-peer-membership-claim/1\0";
const READY_DOMAIN: &[u8] = b"exomind-peer-membership-ready/1\0";
const MAX_CANDIDATES: usize = 8;
const MAX_TTL_SECONDS: u32 = 86400;

pub(super) fn verified_invitation_offer(
    invitation: &PeerInvitation,
) -> Result<PeerInvitationOffer, HostError> {
    let signed = SignedOffer {
        offer: invitation.offer.clone(),
        signature: invitation.signature.clone(),
    };
    validate_stored_offer(&signed)?;
    hash_secret(&invitation.secret)?;
    Ok(signed.offer)
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct SignedOffer {
    pub offer: PeerInvitationOffer,
    pub signature: Vec<u8>,
}
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct ClaimBinding {
    pub claim_id: Uuid,
    pub invitation_id: Uuid,
    pub invitation_digest: String,
    pub joiner_device_id: DeviceId,
    pub joiner_pin: String,
    pub secret_hash: String,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct StoredInvitation {
    pub request_hash: String,
    pub signed: SignedOffer,
    pub secret_hash: String,
    pub revoked: bool,
    pub claim_id: Option<Uuid>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub replacement: Option<rejoin::IssuerReplacement>,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct StoredClaim {
    pub binding: ClaimBinding,
    pub receipt: PeerClaimReceipt,
    pub ready: Option<PeerReadyReceipt>,
    pub remote_ready_observed: bool,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct StoredPending {
    pub signed: SignedOffer,
    pub binding: ClaimBinding,
    pub receipt: Option<PeerClaimReceipt>,
    pub ready: Option<PeerReadyReceipt>,
    pub issuer_generation: Option<u64>,
    // Absent in original protocol-1 ledgers, where this equalled the receipt
    // generation. New admissions persist their independent local counter.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub local_generation: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub replacement: Option<rejoin::JoinerReplacement>,
}
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct StoredMember {
    pub record: PeerMember,
    pub claim_id: Option<Uuid>,
}

fn digest<T: Serialize>(value: &T) -> Result<String, HostError> {
    Ok(format!(
        "{:x}",
        Sha256::digest(store::encode(value)?.as_bytes())
    ))
}
fn hash_secret(raw: &str) -> Result<String, HostError> {
    PeerPin::from_sha256(raw)?;
    Ok(format!("{:x}", Sha256::digest(raw.as_bytes())))
}
fn message<T: Serialize>(domain: &[u8], value: &T) -> Result<Vec<u8>, HostError> {
    let mut bytes = domain.to_vec();
    bytes.extend_from_slice(store::encode(value)?.as_bytes());
    Ok(bytes)
}
fn sign<T: Serialize>(identity: &Identity, domain: &[u8], value: &T) -> Result<Vec<u8>, HostError> {
    identity.sign_message(&message(domain, value)?)
}
fn verify<T: Serialize>(
    issuer: &super::DeviceIdentityInfo,
    domain: &[u8],
    value: &T,
    signature: &[u8],
) -> Result<(), HostError> {
    identity::verify_message(issuer, &message(domain, value)?, signature)
}
fn validate_offer(signed: &SignedOffer) -> Result<(), HostError> {
    validate_stored_offer(signed)?;
    require_compatible_offer(&signed.offer)
}
fn require_compatible_offer(offer: &PeerInvitationOffer) -> Result<(), HostError> {
    if offer.protocol != PEER_PROTOCOL || offer.schema != PEER_CORE_SCHEMA {
        return Err(HostError::PeerProtocolMismatch);
    }
    Ok(())
}
// A valid historical signature does not become corruption when the running
// Core wire schema advances. Reading evidence and admitting a join differ.
fn validate_stored_offer(signed: &SignedOffer) -> Result<(), HostError> {
    let offer = &signed.offer;
    if offer.invitation_id.is_nil()
        || offer.protocol.is_empty()
        || offer.protocol.len() > 64
        || offer.schema == 0
        || offer.profile_name.trim().is_empty()
        || offer.profile_name.len() > 256
        || offer.expires_at_unix_ms <= 0
    {
        return Err(HostError::InvalidRequest);
    }
    validate_candidates(&offer.candidates)?;
    PeerPin::from_sha256(&offer.issuer.fingerprint_sha256)?;
    verify(&offer.issuer, INVITATION_DOMAIN, offer, &signed.signature)
}
fn validate_candidates(candidates: &[std::net::SocketAddr]) -> Result<(), HostError> {
    if candidates.len() > MAX_CANDIDATES {
        return Err(HostError::InvalidRequest);
    }
    for (index, address) in candidates.iter().enumerate() {
        if address.port() == 0
            || address.ip().is_unspecified()
            || address.ip().is_multicast()
            || candidates[..index].contains(address)
        {
            return Err(HostError::InvalidRequest);
        }
    }
    Ok(())
}
fn binding(claim: &PeerJoinClaim) -> Result<ClaimBinding, HostError> {
    if claim.claim_id.is_nil() || claim.invitation_id.is_nil() {
        return Err(HostError::InvalidRequest);
    }
    PeerPin::from_sha256(&claim.invitation_digest)?;
    PeerPin::from_sha256(&claim.joiner_pin)?;
    Ok(ClaimBinding {
        claim_id: claim.claim_id,
        invitation_id: claim.invitation_id,
        invitation_digest: claim.invitation_digest.clone(),
        joiner_device_id: claim.joiner_device_id,
        joiner_pin: claim.joiner_pin.clone(),
        secret_hash: hash_secret(&claim.secret)?,
    })
}
fn validate_invitation(invitation: &StoredInvitation, id: Uuid) -> Result<(), HostError> {
    rejoin::validate_issuer(invitation)?;
    if invitation.signed.offer.invitation_id != id
        || PeerPin::from_sha256(&invitation.secret_hash).is_err()
        || PeerPin::from_sha256(&invitation.request_hash).is_err()
    {
        return Err(HostError::PeerMembershipRecoveryRequired);
    }
    validate_stored_offer(&invitation.signed).map_err(|_| HostError::PeerMembershipRecoveryRequired)
}
fn validate_claim(claim: &StoredClaim, id: Uuid) -> Result<(), HostError> {
    if claim.remote_ready_observed && claim.ready.is_none() {
        return Err(HostError::PeerMembershipRecoveryRequired);
    }
    if claim.binding.claim_id != id
        || claim.receipt.evidence.claim_id != id
        || claim.binding.invitation_id != claim.receipt.evidence.invitation_id
        || claim.binding.invitation_digest != claim.receipt.evidence.invitation_digest
        || claim.binding.joiner_device_id != claim.receipt.evidence.joiner_device_id
        || claim.binding.joiner_pin != claim.receipt.evidence.joiner_pin
    {
        return Err(HostError::PeerMembershipRecoveryRequired);
    }
    verify(
        &claim.receipt.evidence.issuer,
        CLAIM_DOMAIN,
        &claim.receipt.evidence,
        &claim.receipt.signature,
    )
    .map_err(|_| HostError::PeerMembershipRecoveryRequired)?;
    if let Some(ready) = &claim.ready {
        if ready.claim_receipt != claim.receipt {
            return Err(HostError::PeerMembershipRecoveryRequired);
        }
        verify(
            &ready.claim_receipt.evidence.issuer,
            READY_DOMAIN,
            &ready.claim_receipt,
            &ready.signature,
        )
        .map_err(|_| HostError::PeerMembershipRecoveryRequired)?;
    }
    Ok(())
}
fn validate_pending(pending: &StoredPending, id: Uuid) -> Result<(), HostError> {
    rejoin::validate_joiner(pending)?;
    validate_stored_offer(&pending.signed)
        .map_err(|_| HostError::PeerMembershipRecoveryRequired)?;
    if pending.binding.claim_id != id
        || pending.binding.invitation_id != pending.signed.offer.invitation_id
        || pending.binding.invitation_digest != digest(&pending.signed)?
        || PeerPin::from_sha256(&pending.binding.secret_hash).is_err()
    {
        return Err(HostError::PeerMembershipRecoveryRequired);
    }
    if pending.receipt.is_some() != pending.issuer_generation.is_some()
        || (pending.receipt.is_none() && pending.local_generation.is_some())
        || pending
            .local_generation
            .is_some_and(|g| g == 0 || g > i64::MAX as u64)
        || pending
            .issuer_generation
            .is_some_and(|g| g == 0 || g > i64::MAX as u64)
    {
        return Err(HostError::PeerMembershipRecoveryRequired);
    }
    if let Some(receipt) = &pending.receipt {
        check_receipt(pending, receipt).map_err(|_| HostError::PeerMembershipRecoveryRequired)?;
    }
    if let Some(ready) = &pending.ready {
        if pending.receipt.as_ref() != Some(&ready.claim_receipt) {
            return Err(HostError::PeerMembershipRecoveryRequired);
        }
        verify(
            &pending.signed.offer.issuer,
            READY_DOMAIN,
            &ready.claim_receipt,
            &ready.signature,
        )
        .map_err(|_| HostError::PeerMembershipRecoveryRequired)?;
    }
    Ok(())
}
fn check_receipt(pending: &StoredPending, receipt: &PeerClaimReceipt) -> Result<(), HostError> {
    let offer = &pending.signed.offer;
    let evidence = &receipt.evidence;
    if evidence.claim_id != pending.binding.claim_id
        || evidence.invitation_id != offer.invitation_id
        || evidence.invitation_digest != pending.binding.invitation_digest
        || evidence.profile_id != offer.profile_id
        || evidence.profile_name != offer.profile_name
        || evidence.issuer != offer.issuer
        || evidence.joiner_device_id != pending.binding.joiner_device_id
        || evidence.joiner_pin != pending.binding.joiner_pin
        || evidence.capabilities != offer.capabilities
        || evidence.generation == 0
        || evidence.generation > i64::MAX as u64
    {
        return Err(HostError::PeerMembershipConflict);
    }
    verify(&offer.issuer, CLAIM_DOMAIN, evidence, &receipt.signature)
}
fn invitation_status(
    invitation: &StoredInvitation,
    claim: Option<&StoredClaim>,
    now: i64,
) -> PeerInvitationStatus {
    PeerInvitationStatus {
        offer: invitation.signed.offer.clone(),
        claim_id: invitation.claim_id,
        remote_ready_observed: claim.is_some_and(|c| c.remote_ready_observed),
        state: if invitation.revoked {
            PeerInvitationState::Revoked
        } else if claim.is_some_and(|c| c.remote_ready_observed) {
            PeerInvitationState::Ready
        } else if invitation.claim_id.is_some() {
            PeerInvitationState::Claimed
        } else if now >= invitation.signed.offer.expires_at_unix_ms {
            PeerInvitationState::Expired
        } else {
            PeerInvitationState::Open
        },
    }
}
fn status(evidence: &PeerMembershipEvidence, state: PeerJoinState) -> PeerJoinStatus {
    PeerJoinStatus {
        claim_id: evidence.claim_id,
        profile_id: evidence.profile_id,
        issuer_device_id: evidence.issuer.device_id,
        joiner_device_id: evidence.joiner_device_id,
        state,
        remote_ready_observed: state == PeerJoinState::Ready,
    }
}
fn live_invitation_status(
    connection: &rusqlite::Connection,
    invitation: &StoredInvitation,
    now: i64,
) -> Result<PeerInvitationStatus, HostError> {
    let claim = invitation
        .claim_id
        .map(|id| store::claim(connection, id))
        .transpose()?
        .flatten();
    if invitation.claim_id.is_some() && claim.is_none() {
        return Err(HostError::PeerMembershipRecoveryRequired);
    }
    let mut result = invitation_status(invitation, claim.as_ref(), now);
    if let Some(claim) = claim {
        validate_claim(&claim, claim.binding.claim_id)?;
        if claim.binding.invitation_id != invitation.signed.offer.invitation_id {
            return Err(HostError::PeerMembershipRecoveryRequired);
        }
        match current_member(connection, &claim.receipt.evidence) {
            Ok(_) => {}
            Err(HostError::PeerMembershipRecoveryRequired) if claim.ready.is_some() => {
                // Same distinction the join status makes: the evidence is still
                // signed and complete, only the row is gone. Reporting the
                // invitation as revoked would tell the user it can never be used
                // again, when one command restores it.
                result.state = PeerInvitationState::NeedsRepair;
                result.remote_ready_observed = false;
            }
            // `current_member` reports a missing row as recovery-required, but a
            // denial for every other mismatch; both keep the old meaning here.
            Err(HostError::PeerMembershipDenied) => {
                result.state = PeerInvitationState::Revoked;
                result.remote_ready_observed = false;
            }
            Err(error) => return Err(error),
        }
    } else if let Some(replacement) = &invitation.replacement {
        match rejoin::require_reserved(connection, &replacement.reserved) {
            Ok(_) => {}
            Err(HostError::PeerMembershipDenied) => {
                result.state = PeerInvitationState::Revoked;
                result.remote_ready_observed = false;
            }
            Err(error) => return Err(error),
        }
    }
    Ok(result)
}
fn pending_status(pending: &StoredPending, state: PeerJoinState) -> PeerJoinStatus {
    PeerJoinStatus {
        claim_id: pending.binding.claim_id,
        profile_id: pending.signed.offer.profile_id,
        issuer_device_id: pending.signed.offer.issuer.device_id,
        joiner_device_id: pending.binding.joiner_device_id,
        state,
        remote_ready_observed: state == PeerJoinState::Ready,
    }
}
impl PeerReadyReceipt {
    pub fn acknowledgement(&self) -> Result<PeerReadyAcknowledgement, HostError> {
        Ok(PeerReadyAcknowledgement {
            claim_id: self.claim_receipt.evidence.claim_id,
            ready_sha256: digest(self)?,
        })
    }
}
fn current_member(
    connection: &rusqlite::Connection,
    evidence: &PeerMembershipEvidence,
) -> Result<StoredMember, HostError> {
    let member = store::member(connection, evidence.profile_id, evidence.joiner_device_id)?
        .ok_or(HostError::PeerMembershipRecoveryRequired)?;
    if member.record.revoked
        || member.record.generation != evidence.generation
        || member.record.pin != evidence.joiner_pin
        || member.record.capabilities != evidence.capabilities
        || member.claim_id != Some(evidence.claim_id)
    {
        return Err(HostError::PeerMembershipDenied);
    }
    Ok(member)
}
fn require_origin_pin(
    core: &exomind_core::Core,
    profile: ProfileId,
    device: DeviceId,
    pin: &str,
) -> Result<(), HostError> {
    let reader = core.local_human(profile)?;
    if core.origin_provenance_key(&reader, profile, device)?
        .is_some_and(|key| key.fingerprint_sha256 != pin)
    {
        return Err(HostError::PeerMemberPinMismatch);
    }
    Ok(())
}

fn has_ready_local_authority(
    connection: &rusqlite::Connection,
    local: &StoredMember,
) -> Result<bool, HostError> {
    if local.record.revoked || local.record.state != PeerJoinState::Ready {
        return Ok(false);
    }
    let Some(id) = local.claim_id else {
        return Ok(true);
    };
    let Some(anchor) = store::pending(connection, id)? else {
        return Ok(false);
    };
    validate_pending(&anchor, id)?;
    let Some(ready) = anchor.ready else {
        return Ok(false);
    };
    let evidence = &ready.claim_receipt.evidence;
    Ok(local.record == ready_member_from_receipt(
        evidence, anchor.local_generation.unwrap_or(evidence.generation),
    ).record)
}

pub(super) fn initial_link_pending(
    connection: &rusqlite::Connection,
    local: DeviceId,
    member: &StoredMember,
) -> Result<bool, HostError> {
    let Some(id) = member.claim_id else {
        return Ok(false);
    };
    if member.record.state != PeerJoinState::Pending
        || member.record.generation != 1
        || member.record.revoked
        || member.record.device_id == local
    {
        return Ok(false);
    }
    if let Some(claim) = store::claim(connection, id)? {
        validate_claim(&claim, id)?;
        let evidence = &claim.receipt.evidence;
        let Some(invitation) = store::invitation(connection, evidence.invitation_id)? else {
            return Ok(false);
        };
        validate_invitation(&invitation, evidence.invitation_id)?;
        return Ok(claim.ready.is_none()
            && evidence.issuer.device_id == local
            && invitation.claim_id == Some(id)
            && !invitation.revoked
            && invitation.replacement.is_none()
            && current_member(connection, evidence)? == *member);
    }
    let Some(pending) = store::pending(connection, id)? else {
        return Ok(false);
    };
    validate_pending(&pending, id)?;
    Ok(pending.replacement.is_none()
        && pending.binding.joiner_device_id == local
        && pending.ready.is_none()
        && pending.receipt.is_some()
        && pending_members(connection, &pending)?.1 == *member)
}

fn pending_members(
    connection: &rusqlite::Connection,
    pending: &StoredPending,
) -> Result<(StoredMember, StoredMember), HostError> {
    let receipt = pending
        .receipt
        .as_ref()
        .ok_or(HostError::PeerMembershipRecoveryRequired)?;
    let local = store::member(
        connection,
        receipt.evidence.profile_id,
        receipt.evidence.joiner_device_id,
    )?
    .ok_or(HostError::PeerMembershipRecoveryRequired)?;
    let local_generation = pending
        .local_generation
        .unwrap_or(receipt.evidence.generation);
    if local.record.revoked
        || local.record.generation != local_generation
        || local.record.pin != pending.binding.joiner_pin
        || local.record.capabilities != receipt.evidence.capabilities
    {
        return Err(HostError::PeerMembershipDenied);
    }
    let issuer = store::member(
        connection,
        pending.signed.offer.profile_id,
        pending.signed.offer.issuer.device_id,
    )?
    .ok_or(HostError::PeerMembershipRecoveryRequired)?;
    if issuer.record.revoked
        || issuer.record.pin != pending.signed.offer.issuer.fingerprint_sha256
        || issuer.record.capabilities != PeerCapabilities::FULL
        || Some(issuer.record.generation) != pending.issuer_generation
        || issuer.claim_id != Some(pending.binding.claim_id)
    {
        return Err(HostError::PeerMembershipDenied);
    }
    let expected = if pending.ready.is_some() {
        PeerJoinState::Ready
    } else {
        PeerJoinState::Pending
    };
    let local_matches = if local.claim_id == Some(pending.binding.claim_id) {
        local.record.state == expected
    } else {
        has_ready_local_authority(connection, &local)?
    };
    if !local_matches || issuer.record.state != expected {
        return Err(HostError::PeerMembershipRecoveryRequired);
    }
    Ok((local, issuer))
}
fn local_member(
    connection: &rusqlite::Connection,
    profile: ProfileId,
    identity: &Identity,
) -> Result<(), HostError> {
    if let Some(member) = store::member(connection, profile, identity.info.device_id)? {
        if member.record.revoked
            || member.record.state != PeerJoinState::Ready
            || member.record.pin != identity.info.fingerprint_sha256
        {
            return Err(HostError::PeerMembershipDenied);
        }
        return Ok(());
    }
    if store::member_has_history(connection, profile, identity.info.device_id)? {
        return Err(HostError::PeerMembershipRecoveryRequired);
    }
    store::save_member_for_device(
        connection,
        &StoredMember {
            record: PeerMember {
                profile_id: profile,
                device_id: identity.info.device_id,
                pin: identity.info.fingerprint_sha256.clone(),
                capabilities: PeerCapabilities::FULL,
                generation: 1,
                revoked: false,
                state: PeerJoinState::Ready,
            },
            claim_id: None,
        },
        identity.info.device_id,
    )
}
fn require_local_member(
    connection: &rusqlite::Connection,
    profile: ProfileId,
    identity: &Identity,
) -> Result<StoredMember, HostError> {
    let member = store::member(connection, profile, identity.info.device_id)?
        .ok_or(HostError::PeerMembershipRecoveryRequired)?;
    if member.record.revoked
        || member.record.state != PeerJoinState::Ready
        || member.record.pin != identity.info.fingerprint_sha256
    {
        return Err(HostError::PeerMembershipDenied);
    }
    Ok(member)
}
fn new_member(
    connection: &rusqlite::Connection,
    profile: ProfileId,
    device: DeviceId,
    pin: &str,
    caps: PeerCapabilities,
    claim_id: Uuid,
    generation: Option<u64>,
) -> Result<StoredMember, HostError> {
    let next = match store::member(connection, profile, device)? {
        Some(member) if member.claim_id == Some(claim_id) && !member.record.revoked => {
            if member.record.pin != pin
                || member.record.capabilities != caps
                || generation.is_some_and(|g| g != member.record.generation)
            {
                return Err(HostError::PeerMembershipConflict);
            }
            return Ok(member);
        }
        Some(_) => return Err(HostError::PeerMembershipConflict),
        None => {
            if store::member_has_history(connection, profile, device)? {
                return Err(HostError::PeerMembershipRecoveryRequired);
            }
            1
        }
    };
    let generation = generation.unwrap_or(next);
    if generation < next || generation > i64::MAX as u64 {
        return Err(HostError::PeerMembershipConflict);
    }
    Ok(StoredMember {
        record: PeerMember {
            profile_id: profile,
            device_id: device,
            pin: pin.into(),
            capabilities: caps,
            generation,
            revoked: false,
            state: PeerJoinState::Pending,
        },
        claim_id: Some(claim_id),
    })
}

fn reserve_local_join_member(
    connection: &rusqlite::Connection,
    evidence: &PeerMembershipEvidence,
) -> Result<StoredMember, HostError> {
    let profile = evidence.profile_id;
    let device = evidence.joiner_device_id;
    let Some(mut local) = store::member(connection, profile, device)? else {
        return new_member(
            connection, profile, device, &evidence.joiner_pin,
            evidence.capabilities, evidence.claim_id, None,
        );
    };
    if local.record.pin != evidence.joiner_pin || !has_ready_local_authority(connection, &local)? {
        return Err(HostError::PeerMembershipConflict);
    }
    if store::members(connection, profile)?.iter().any(|member| member.device_id != device) {
        // Local profile rights are shared by all existing pairings. A new
        // receipt can add a remote member, but cannot silently change those
        // rights or rebind them to this one peer.
        if local.record.capabilities != evidence.capabilities {
            return Err(HostError::PeerMembershipConflict);
        }
        return Ok(local);
    }
    if local.claim_id.is_some() {
        return Err(HostError::PeerMembershipRecoveryRequired);
    }
    local.record.generation = local.record.generation.checked_add(1)
        .filter(|generation| *generation <= i64::MAX as u64)
        .ok_or(HostError::PeerMembershipConflict)?;
    local.record.capabilities = evidence.capabilities;
    local.record.state = PeerJoinState::Pending;
    local.claim_id = Some(evidence.claim_id);
    Ok(local)
}

fn ready_member_from_receipt(evidence: &PeerMembershipEvidence, generation: u64) -> StoredMember {
    StoredMember {
        record: PeerMember {
            profile_id: evidence.profile_id,
            device_id: evidence.joiner_device_id,
            pin: evidence.joiner_pin.clone(),
            capabilities: evidence.capabilities,
            generation,
            revoked: false,
            state: PeerJoinState::Ready,
        },
        claim_id: Some(evidence.claim_id),
    }
}

fn pairing_repair_members(
    db: &rusqlite::Connection,
    profile: ProfileId,
    identity: &Identity,
    id: Uuid,
) -> Result<(Option<StoredMember>, StoredMember), HostError> {
    let local_device = identity.info.device_id;
    if let Some(pending) = store::pending(db, id)? {
        validate_pending(&pending, id)?;
        let ready = pending.ready.ok_or(HostError::PeerMembershipRecoveryRequired)?;
        let evidence = &ready.claim_receipt.evidence;
        if evidence.profile_id != profile || evidence.joiner_device_id != local_device
            || evidence.joiner_pin != identity.info.fingerprint_sha256
        {
            return Err(HostError::PeerMembershipDenied);
        }
        let mut local = ready_member_from_receipt(evidence, pending.local_generation.unwrap_or(evidence.generation));
        if let Some(current) = store::member(db, profile, local_device)? {
            if current.record == local.record && has_ready_local_authority(db, &current)? {
                local = current;
            }
        }
        let peer = StoredMember {
            record: PeerMember {
                profile_id: profile,
                device_id: evidence.issuer.device_id,
                pin: evidence.issuer.fingerprint_sha256.clone(),
                capabilities: PeerCapabilities::FULL,
                generation: pending.issuer_generation.ok_or(HostError::PeerMembershipRecoveryRequired)?,
                revoked: false,
                state: PeerJoinState::Ready,
            },
            claim_id: Some(id),
        };
        // The surviving row selects the current receipt. Historical receipts
        // from a replaced pairing cannot regrant either side.
        let has_local = matching_repair_member(db, &local)?;
        let has_peer = matching_repair_member(db, &peer)?;
        if !has_local && !has_peer {
            return Err(HostError::PeerMembershipRecoveryRequired);
        }
        if !has_peer && local.claim_id != Some(id)
            && store::pending_pairing_targets(db, profile, local_device)?.iter()
                .any(|(other, device)| *device == peer.record.device_id && *other != id)
        {
            // An independent self row supports several peers. Its unchanged
            // generation cannot select which of this peer's old receipts is
            // current; only the owner's explicit reset is safe here.
            return Err(HostError::PeerMembershipRecoveryRequired);
        }
        return Ok(((!has_local).then_some(local), peer));
    }

    let claim = store::claim(db, id)?.ok_or(HostError::NotFound)?;
    validate_claim(&claim, id)?;
    let evidence = &claim.receipt.evidence;
    if evidence.profile_id != profile || evidence.issuer != identity.info {
        return Err(HostError::PeerMembershipDenied);
    }
    require_local_member(db, profile, identity)?;
    let invitation = store::invitation(db, evidence.invitation_id)?
        .ok_or(HostError::PeerMembershipRecoveryRequired)?;
    validate_invitation(&invitation, evidence.invitation_id)?;
    if !claim.remote_ready_observed || invitation.revoked || invitation.claim_id != Some(id)
        || evidence.invitation_digest != digest(&invitation.signed)?
    {
        return Err(HostError::PeerMembershipRecoveryRequired);
    }
    let peer = ready_member_from_receipt(evidence, evidence.generation);
    if !matching_repair_member(db, &peer)? {
        let device = peer.record.device_id;
        let competing_claim = store::issued_pairing_targets(db, profile, local_device)?.iter()
            .any(|(other, target)| *target == device && *other != id);
        if competing_claim || store::has_other_replacement_approval(db, profile, device, id)? {
            // Without its current row, the inviter cannot prove which of several
            // prior approvals is still in force. The owner can clear them instead.
            return Err(HostError::PeerMembershipRecoveryRequired);
        }
    }
    Ok((None, peer))
}

fn matching_repair_member(db: &rusqlite::Connection, expected: &StoredMember) -> Result<bool, HostError> {
    match store::member(db, expected.record.profile_id, expected.record.device_id)? {
        None => Ok(false),
        Some(current) if current == *expected => Ok(true),
        Some(_) => Err(HostError::PeerMembershipConflict),
    }
}

impl BetaHost {
    pub fn create_peer_invitation(
        &self,
        owner: &Session,
        request: &CreatePeerInvitation,
    ) -> Result<IssuedPeerInvitation, HostError> {
        if request.invitation_id.is_nil()
            || request.ttl_seconds == 0
            || request.ttl_seconds > MAX_TTL_SECONDS
        {
            return Err(HostError::InvalidRequest);
        }
        validate_candidates(&request.candidates)?;
        let request_hash = digest(request)?;
        let identity = self.transport_identity(owner)?;
        let mut state = self.active_state()?;
        self.owner(owner)?;
        let resources = state.resources.as_mut().ok_or(HostError::Stopped)?;
        let profile = resources
            .core
            .profiles()?
            .into_iter()
            .find(|p| p.profile_id == request.profile_id)
            .ok_or(HostError::NotFound)?;
        let tx = store::transaction(&mut resources.persistence.auth)?;
        let now = store::now(&tx, self.clock.sample()?.wall_ms)?;
        if let Some(existing) = store::invitation(&tx, request.invitation_id)? {
            validate_invitation(&existing, request.invitation_id)?;
            if existing.request_hash != request_hash {
                return Err(HostError::PeerMembershipConflict);
            }
            let status = live_invitation_status(&tx, &existing, now)?;
            tx.commit().map_err(store::unavailable)?;
            return Ok(IssuedPeerInvitation {
                invitation: None,
                status,
            });
        }
        store::reserve(&tx, "peer_invitations", store::MAX_INVITATIONS)?;
        local_member(&tx, request.profile_id, &identity)?;
        let offer = PeerInvitationOffer {
            invitation_id: request.invitation_id,
            issuer: identity.info.clone(),
            profile_id: request.profile_id,
            profile_name: profile.display_name,
            protocol: PEER_PROTOCOL.into(),
            schema: PEER_CORE_SCHEMA,
            capabilities: request.capabilities,
            candidates: request.candidates.clone(),
            expires_at_unix_ms: now
                .checked_add(i64::from(request.ttl_seconds) * 1000)
                .ok_or(HostError::InvalidRequest)?,
        };
        let signed = SignedOffer {
            signature: sign(&identity, INVITATION_DOMAIN, &offer)?,
            offer,
        };
        validate_offer(&signed)?;
        let secret = crate::storage::token();
        let invitation = StoredInvitation {
            request_hash,
            signed: signed.clone(),
            secret_hash: hash_secret(&secret)?,
            revoked: false,
            claim_id: None,
            replacement: None,
        };
        store::save_invitation(&tx, &invitation)?;
        tx.commit().map_err(store::unavailable)?;
        Ok(IssuedPeerInvitation {
            status: invitation_status(&invitation, None, now),
            invitation: Some(PeerInvitation {
                offer: signed.offer,
                signature: signed.signature,
                secret,
            }),
        })
    }
    pub fn peer_invitation_status(
        &self,
        owner: &Session,
        id: Uuid,
    ) -> Result<PeerInvitationStatus, HostError> {
        let mut state = self.active_state()?;
        self.owner(owner)?;
        let r = state.resources.as_mut().ok_or(HostError::Stopped)?;
        let tx = store::transaction(&mut r.persistence.auth)?;
        let now = store::now(&tx, self.clock.sample()?.wall_ms)?;
        let invitation = store::invitation(&tx, id)?.ok_or(HostError::NotFound)?;
        validate_invitation(&invitation, id)?;
        let result = live_invitation_status(&tx, &invitation, now)?;
        tx.commit().map_err(store::unavailable)?;
        Ok(result)
    }
    pub(super) fn replacement_destination(
        &self,
        owner: &Session,
        invitation: &PeerInvitation,
        device: DeviceId,
        revision: &str,
    ) -> Result<PeerPin, HostError> {
        let mut state = self.active_state()?;
        self.owner(owner)?;
        let resources = state.resources.as_mut().ok_or(HostError::Stopped)?;
        let tx = store::transaction(&mut resources.persistence.auth)?;
        let id = invitation.offer.invitation_id;
        let stored = store::invitation(&tx, id)?.ok_or(HostError::NotFound)?;
        validate_invitation(&stored, id)?;
        let replacement = stored.replacement.as_ref().ok_or(HostError::PeerMembershipConflict)?;
        let member = &replacement.reserved;
        if member.record.device_id != device
            || stored.signed.offer != invitation.offer
            || stored.signed.signature != invitation.signature
            || stored.secret_hash != hash_secret(&invitation.secret)?
            || self.pending_revision(member)?.as_deref() != Some(revision)
        {
            return Err(HostError::PeerMemberGenerationStale);
        }
        let now = store::now(&tx, self.clock.sample()?.wall_ms)?;
        let status = live_invitation_status(&tx, &stored, now)?;
        tx.commit().map_err(store::unavailable)?;
        match status.state {
            PeerInvitationState::Open => PeerPin::from_sha256(&member.record.pin),
            PeerInvitationState::Expired => Err(HostError::PeerInvitationExpired),
            PeerInvitationState::Revoked => Err(HostError::PeerInvitationRevoked),
            _ => Err(HostError::PeerInvitationConsumed),
        }
    }

    pub fn preview_peer_join(
        &self,
        owner: &Session,
        invitation: &PeerInvitation,
        claim_id: Uuid,
    ) -> Result<PeerJoinPlan, HostError> {
        let offer = verified_invitation_offer(invitation)?;
        let issuer = offer.issuer.device_id;
        if issuer == self.device_id || claim_id.is_nil() {
            return Err(HostError::PeerMembershipConflict);
        }
        let state = self.active_state()?;
        self.owner(owner)?;
        let resources = crate::resources(&state)?;
        let db = &resources.persistence.auth;
        let profile = offer.profile_id;
        let existing = resources.core.profiles()?.into_iter().find(|entry| entry.profile_id == profile);
        if let Some(entry) = &existing {
            if entry.display_name != offer.profile_name {
                return Err(HostError::Core(exomind_core::CoreError::ProfileConflict));
            }
            require_origin_pin(&resources.core, profile, issuer, &offer.issuer.fingerprint_sha256)?;
        }
        let local = store::member(db, profile, self.device_id)?;
        let remote = store::member(db, profile, issuer)?;
        let pending = store::pending(db, claim_id)?;
        if let Some(attempt) = &pending {
            validate_pending(attempt, claim_id)?;
            if attempt.signed.offer != offer || attempt.binding.joiner_device_id != self.device_id {
                return Err(HostError::PeerMembershipConflict);
            }
        }
        let mut replacement = None;
        let action = if let Some(member) = &remote {
            if member.record.pin != offer.issuer.fingerprint_sha256 {
                return Err(HostError::PeerMemberPinMismatch);
            }
            let previous = member.claim_id.ok_or(HostError::PeerMembershipRecoveryRequired)?;
            if previous == claim_id {
                let attempt = pending.as_ref().ok_or(HostError::PeerMembershipRecoveryRequired)?;
                if attempt.ready.is_some() {
                    pending_members(db, attempt)?;
                    PeerJoinAction::AlreadyConnected
                } else {
                    PeerJoinAction::Resume
                }
            } else {
                let current = local.as_ref().ok_or(HostError::PeerMembershipRecoveryRequired)?;
                replacement = Some(PeerRejoinExpectation {
                    previous_claim_id: previous,
                    expected_local_generation: current.record.generation,
                    expected_issuer_generation: member.record.generation,
                });
                PeerJoinAction::Replace
            }
        } else if store::member_has_history(db, profile, issuer)? {
            return Err(HostError::PeerMembershipRecoveryRequired);
        } else if pending.is_some() {
            PeerJoinAction::Resume
        } else if existing.is_some() {
            PeerJoinAction::ConnectDevice
        } else {
            PeerJoinAction::JoinProfile
        };
        if action == PeerJoinAction::ConnectDevice {
            if let Some(current) = &local {
                if !has_ready_local_authority(db, current)? {
                    return Err(HostError::PeerMembershipRecoveryRequired);
                }
                if current.record.capabilities != offer.capabilities
                    && store::members(db, profile)?.iter().any(|row| row.device_id != self.device_id)
                {
                    return Err(HostError::PeerMembershipConflict);
                }
            }
        }
        let profile_exists = existing.is_some();
        let revision = digest(&(self.runtime_id, claim_id, &offer, &local, &remote, profile_exists, action))?;
        Ok(PeerJoinPlan { action, profile_exists, revision, replacement })
    }

    pub fn prepare_peer_join(
        &self,
        owner: &Session,
        invitation: &PeerInvitation,
        claim_id: Uuid,
    ) -> Result<PeerJoinClaim, HostError> {
        let signed = SignedOffer {
            offer: invitation.offer.clone(),
            signature: invitation.signature.clone(),
        };
        validate_offer(&signed)?;
        let secret_hash = hash_secret(&invitation.secret)?;
        let identity = self.transport_identity(owner)?;
        if signed.offer.issuer.device_id == self.device_id
            || signed.offer.issuer.fingerprint_sha256 == identity.info.fingerprint_sha256
        {
            return Err(HostError::PeerMembershipConflict);
        }
        let claim = PeerJoinClaim {
            claim_id,
            invitation_id: signed.offer.invitation_id,
            invitation_digest: digest(&signed)?,
            joiner_device_id: self.device_id,
            joiner_pin: identity.info.fingerprint_sha256.clone(),
            secret: invitation.secret.clone(),
        };
        let binding = binding(&claim)?;
        if binding.secret_hash != secret_hash {
            return Err(HostError::PeerMembershipDenied);
        }
        let mut state = self.active_state()?;
        self.owner(owner)?;
        let r = state.resources.as_mut().ok_or(HostError::Stopped)?;
        let tx = store::transaction(&mut r.persistence.auth)?;
        let now = store::now(&tx, self.clock.sample()?.wall_ms)?;
        if let Some(pending) = store::pending(&tx, claim_id)? {
            validate_pending(&pending, claim_id)?;
            if pending.signed != signed || pending.binding != binding {
                return Err(HostError::PeerMembershipConflict);
            }
            if pending.receipt.is_some() {
                pending_members(&tx, &pending)?;
            } else if pending.replacement.is_some() {
                rejoin::joiner_reservations(&tx, &pending)?;
            }
        } else {
            // Only the issuer's row means this pairing already exists. The
            // local row is written when an invitation is issued and survives
            // deleting the pairing, so treating it as evidence would refuse a
            // fresh join after the user has deleted everything — with no
            // control on screen that could clear it.
            if store::member(&tx, signed.offer.profile_id, signed.offer.issuer.device_id)?.is_some()
            {
                return Err(HostError::PeerMembershipConflict);
            }
            if now >= signed.offer.expires_at_unix_ms {
                tx.commit().map_err(store::unavailable)?;
                return Err(HostError::PeerInvitationExpired);
            }
            store::reserve(&tx, "peer_pending", store::MAX_JOINS)?;
            store::save_pending(
                &tx,
                &StoredPending {
                    signed: signed.clone(),
                    binding,
                    receipt: None,
                    ready: None,
                    issuer_generation: None,
                    local_generation: None,
                    replacement: None,
                },
            )?;
        }
        tx.commit().map_err(store::unavailable)?;
        // Core and auth are distinct databases. A durable pending join is not
        // ready; provisioning is idempotent and retried before returning a claim.
        r.core
            .provision_profile(signed.offer.profile_id, &signed.offer.profile_name)?;
        Ok(claim)
    }
    pub(crate) fn claim_peer_invitation_verified(
        &self,
        channel: &PeerChannel,
        claim: &PeerJoinClaim,
    ) -> Result<PeerClaimReceipt, HostError> {
        let binding = binding(claim)?;
        let mut state = self.active_state()?;
        let r = state.resources.as_mut().ok_or(HostError::Stopped)?;
        let pin = channel.binding_pin(self)?.as_sha256();
        if pin != binding.joiner_pin || binding.joiner_device_id == self.device_id {
            return Err(HostError::PeerMembershipDenied);
        }
        let identity = r
            .peer_identity
            .as_ref()
            .cloned()
            .ok_or(HostError::PeerIdentityUnavailable)?;
        let tx = store::transaction(&mut r.persistence.auth)?;
        let now = store::now(&tx, self.clock.sample()?.wall_ms)?;
        if let Some(existing) = store::claim(&tx, binding.claim_id)? {
            validate_claim(&existing, binding.claim_id)?;
            if existing.binding != binding {
                return Err(HostError::PeerMembershipConflict);
            }
            let invitation = store::invitation(&tx, binding.invitation_id)?
                .ok_or(HostError::PeerMembershipRecoveryRequired)?;
            validate_invitation(&invitation, binding.invitation_id)?;
            require_compatible_offer(&invitation.signed.offer)?;
            if invitation.revoked && existing.ready.is_none() {
                return Err(HostError::PeerInvitationRevoked);
            }
            require_origin_pin(&r.core, existing.receipt.evidence.profile_id, binding.joiner_device_id, &pin)?;
            current_member(&tx, &existing.receipt.evidence)?;
            require_local_member(&tx, existing.receipt.evidence.profile_id, &identity)?;
            channel.binding_pin(self)?;
            tx.commit().map_err(store::unavailable)?;
            return Ok(existing.receipt);
        }
        let mut invitation =
            store::invitation(&tx, binding.invitation_id)?.ok_or(HostError::NotFound)?;
        validate_invitation(&invitation, binding.invitation_id)?;
        require_compatible_offer(&invitation.signed.offer)?;
        if invitation.revoked {
            return Err(HostError::PeerInvitationRevoked);
        }
        if invitation.claim_id.is_some() {
            return Err(HostError::PeerInvitationConsumed);
        }
        if now >= invitation.signed.offer.expires_at_unix_ms {
            tx.commit().map_err(store::unavailable)?;
            return Err(HostError::PeerInvitationExpired);
        }
        if invitation.secret_hash != binding.secret_hash
            || digest(&invitation.signed)? != binding.invitation_digest
            || invitation.signed.offer.issuer != identity.info
        {
            return Err(HostError::PeerMembershipDenied);
        }
        let offer = &invitation.signed.offer;
        require_local_member(&tx, offer.profile_id, &identity)?;
        require_origin_pin(&r.core, offer.profile_id, binding.joiner_device_id, &pin)?;
        store::reserve(&tx, "peer_claims", store::MAX_JOINS)?;
        let member = if invitation.replacement.is_some() {
            rejoin::issuer_reservation(&tx, &invitation, &binding)?
        } else {
            new_member(
                &tx,
                offer.profile_id,
                binding.joiner_device_id,
                &binding.joiner_pin,
                offer.capabilities,
                binding.claim_id,
                None,
            )?
        };
        let evidence = PeerMembershipEvidence {
            claim_id: binding.claim_id,
            invitation_id: binding.invitation_id,
            invitation_digest: binding.invitation_digest.clone(),
            profile_id: offer.profile_id,
            profile_name: offer.profile_name.clone(),
            issuer: identity.info.clone(),
            joiner_device_id: binding.joiner_device_id,
            joiner_pin: binding.joiner_pin.clone(),
            capabilities: offer.capabilities,
            generation: member.record.generation,
        };
        let receipt = PeerClaimReceipt {
            signature: sign(&identity, CLAIM_DOMAIN, &evidence)?,
            evidence,
        };
        store::save_member_for_device(&tx, &member, self.device_id)?;
        store::save_claim(
            &tx,
            &StoredClaim {
                binding: binding.clone(),
                receipt: receipt.clone(),
                ready: None,
                remote_ready_observed: false,
            },
        )?;
        invitation.claim_id = Some(binding.claim_id);
        store::save_invitation(&tx, &invitation)?;
        channel.binding_pin(self)?;
        tx.commit().map_err(store::unavailable)?;
        Ok(receipt)
    }
    pub(crate) fn accept_peer_claim_verified(
        &self,
        channel: &PeerChannel,
        receipt: &PeerClaimReceipt,
    ) -> Result<PeerJoinConfirmation, HostError> {
        let mut state = self.active_state()?;
        let r = state.resources.as_mut().ok_or(HostError::Stopped)?;
        let pin = channel.binding_pin(self)?.as_sha256();
        let tx = store::transaction(&mut r.persistence.auth)?;
        let mut pending =
            store::pending(&tx, receipt.evidence.claim_id)?.ok_or(HostError::NotFound)?;
        validate_pending(&pending, receipt.evidence.claim_id)?;
        require_compatible_offer(&pending.signed.offer)?;
        if pending.signed.offer.issuer.fingerprint_sha256 != pin
            || pending.binding.joiner_device_id != self.device_id
        {
            return Err(HostError::PeerMembershipDenied);
        }
        check_receipt(&pending, receipt)?;
        require_origin_pin(&r.core, receipt.evidence.profile_id, pending.signed.offer.issuer.device_id, &pin)?;
        if let Some(previous) = &pending.receipt {
            if previous != receipt {
                return Err(HostError::PeerMembershipConflict);
            }
            pending_members(&tx, &pending)?;
        } else {
            let (local, issuer) = if pending.replacement.is_some() {
                rejoin::joiner_reservations(&tx, &pending)?
            } else {
                (
                    reserve_local_join_member(&tx, &receipt.evidence)?,
                    new_member(
                        &tx,
                        receipt.evidence.profile_id,
                        pending.signed.offer.issuer.device_id,
                        &pin,
                        PeerCapabilities::FULL,
                        pending.binding.claim_id,
                        None,
                    )?,
                )
            };
            store::save_member_for_device(&tx, &local, self.device_id)?;
            store::save_member_for_device(&tx, &issuer, self.device_id)?;
            pending.issuer_generation = Some(issuer.record.generation);
            pending.local_generation = Some(local.record.generation);
            pending.receipt = Some(receipt.clone());
            store::save_pending(&tx, &pending)?;
        }
        channel.binding_pin(self)?;
        tx.commit().map_err(store::unavailable)?;
        Ok(PeerJoinConfirmation {
            claim_id: receipt.evidence.claim_id,
            receipt_sha256: digest(receipt)?,
        })
    }
    #[cfg(test)]
    pub(crate) fn confirm_peer_join_verified(
        &self,
        channel: &PeerChannel,
        confirmation: &PeerJoinConfirmation,
    ) -> Result<PeerReadyReceipt, HostError> {
        self.confirm_peer_join_with_routes(channel, confirmation, None)
    }

    pub(super) fn confirm_peer_join_with_routes(
        &self,
        channel: &PeerChannel,
        confirmation: &PeerJoinConfirmation,
        routes: Option<&super::service::JoinRoutes>,
    ) -> Result<PeerReadyReceipt, HostError> {
        PeerPin::from_sha256(&confirmation.receipt_sha256)?;
        let mut state = self.active_state()?;
        let r = state.resources.as_mut().ok_or(HostError::Stopped)?;
        let pin = channel.binding_pin(self)?.as_sha256();
        let identity = r
            .peer_identity
            .as_ref()
            .cloned()
            .ok_or(HostError::PeerIdentityUnavailable)?;
        let tx = store::transaction(&mut r.persistence.auth)?;
        let mut claim = store::claim(&tx, confirmation.claim_id)?.ok_or(HostError::NotFound)?;
        validate_claim(&claim, confirmation.claim_id)?;
        let invitation = store::invitation(&tx, claim.binding.invitation_id)?
            .ok_or(HostError::PeerMembershipRecoveryRequired)?;
        validate_invitation(&invitation, claim.binding.invitation_id)?;
        require_compatible_offer(&invitation.signed.offer)?;
        if claim.binding.joiner_pin != pin {
            return Err(HostError::PeerMembershipDenied);
        }
        if digest(&claim.receipt)? != confirmation.receipt_sha256 {
            return Err(HostError::PeerMembershipConflict);
        }
        let mut member = current_member(&tx, &claim.receipt.evidence)?;
        require_local_member(&tx, member.record.profile_id, &identity)?;
        require_origin_pin(&r.core, member.record.profile_id, member.record.device_id, &pin)?;
        let ready = if let Some(ready) = &claim.ready {
            if member.record.state != PeerJoinState::Ready {
                return Err(HostError::PeerMembershipRecoveryRequired);
            }
            ready.clone()
        } else {
            if invitation.revoked {
                return Err(HostError::PeerInvitationRevoked);
            }
            let ready = PeerReadyReceipt {
                signature: sign(&identity, READY_DOMAIN, &claim.receipt)?,
                claim_receipt: claim.receipt.clone(),
            };
            member.record.state = PeerJoinState::Ready;
            claim.ready = Some(ready.clone());
            store::save_claim(&tx, &claim)?;
            ready
        };
        if let Some(routes) = routes {
            if routes.device != member.record.device_id {
                return Err(HostError::PeerMembershipDenied);
            }
            if routes
                .cancel
                .as_ref()
                .is_some_and(super::PeerCancellation::is_cancelled)
            {
                return Err(HostError::PeerCancelled);
            }
            super::service::merge_peer_route_in_tx(
                &tx,
                member.record.profile_id,
                member.record.device_id,
                &routes.candidates,
                None,
            )?;
        }
        store::save_member_for_device(&tx, &member, self.device_id)?;
        channel.binding_pin(self)?;
        tx.commit().map_err(store::unavailable)?;
        Ok(ready)
    }
    pub(crate) fn finish_peer_join_verified(
        &self,
        channel: &PeerChannel,
        ready: &PeerReadyReceipt,
    ) -> Result<PeerJoinStatus, HostError> {
        let mut state = self.active_state()?;
        let r = state.resources.as_mut().ok_or(HostError::Stopped)?;
        let pin = channel.binding_pin(self)?.as_sha256();
        let tx = store::transaction(&mut r.persistence.auth)?;
        let id = ready.claim_receipt.evidence.claim_id;
        let mut pending = store::pending(&tx, id)?.ok_or(HostError::NotFound)?;
        validate_pending(&pending, id)?;
        require_compatible_offer(&pending.signed.offer)?;
        if pending.signed.offer.issuer.fingerprint_sha256 != pin
            || pending.binding.joiner_device_id != self.device_id
        {
            return Err(HostError::PeerMembershipDenied);
        }
        check_receipt(&pending, &ready.claim_receipt)?;
        if pending.receipt.as_ref() != Some(&ready.claim_receipt) {
            return Err(HostError::PeerMembershipConflict);
        }
        verify(
            &pending.signed.offer.issuer,
            READY_DOMAIN,
            &ready.claim_receipt,
            &ready.signature,
        )?;
        let (mut local, mut issuer) = pending_members(&tx, &pending)?;
        require_origin_pin(&r.core, issuer.record.profile_id, issuer.record.device_id, &pin)?;
        if issuer.record.revoked || issuer.record.pin != pin || issuer.claim_id != Some(id) {
            return Err(HostError::PeerMembershipDenied);
        }
        if let Some(previous) = &pending.ready {
            if previous != ready {
                return Err(HostError::PeerMembershipConflict);
            }
        }
        // Provisioning failure is visible and cannot be marked ready by a
        // receipt alone. The pending row survives for explicit recovery.
        r.core.provision_profile(
            pending.signed.offer.profile_id,
            &pending.signed.offer.profile_name,
        )?;
        // The final wire acknowledgement can be lost after we apply Ready.
        // Commit the pinned dial endpoint in the same transaction so a later
        // sync can still reach the issuer, with the signed addresses as fallbacks.
        super::service::merge_peer_route_in_tx(
            &tx,
            issuer.record.profile_id,
            issuer.record.device_id,
            &pending.signed.offer.candidates,
            Some(channel.remote_address()),
        )?;
        local.record.state = PeerJoinState::Ready;
        issuer.record.state = PeerJoinState::Ready;
        store::save_member_for_device(&tx, &local, self.device_id)?;
        store::save_member_for_device(&tx, &issuer, self.device_id)?;
        pending.ready = Some(ready.clone());
        store::save_pending(&tx, &pending)?;
        channel.binding_pin(self)?;
        tx.commit().map_err(store::unavailable)?;
        Ok(pending_status(&pending, PeerJoinState::Ready))
    }
    /// Older joiners could persist Ready before saving any route to the issuer.
    /// Recover only from the receipt selected by the current member's claim.
    pub(super) fn restore_missing_join_routes(
        &self,
        owner: &Session,
        cancel: Option<&super::PeerCancellation>,
    ) -> Result<bool, HostError> {
        let mut state = self.active_state()?;
        self.owner(owner)?;
        if cancel.is_some_and(super::PeerCancellation::is_cancelled) {
            return Err(HostError::PeerCancelled);
        }
        let resources = state.resources.as_mut().ok_or(HostError::Stopped)?;
        let tx = store::transaction(&mut resources.persistence.auth)?;
        let routed: std::collections::HashSet<_> = super::network_store::routes(&tx)?
            .into_iter()
            .map(|route| (route.profile, route.device))
            .collect();
        let mut restored = false;
        for member in store::all_members(&tx)? {
            let profile = member.profile_id;
            let issuer = member.device_id;
            if issuer == self.device_id
                || member.revoked
                || member.state != PeerJoinState::Ready
                || routed.contains(&(profile, issuer))
            {
                continue;
            }
            let Some(claim) = store::member(&tx, profile, issuer)?.and_then(|row| row.claim_id)
            else {
                continue;
            };
            let pending = match store::pending(&tx, claim) {
                Ok(Some(pending)) => pending,
                Ok(None) | Err(HostError::PeerMembershipRecoveryRequired) => continue,
                Err(error) => return Err(error),
            };
            let offer = &pending.signed.offer;
            if pending.ready.is_none()
                || pending.binding.joiner_device_id != self.device_id
                || offer.profile_id != profile
                || offer.issuer.device_id != issuer
                || validate_pending(&pending, claim).is_err()
            {
                continue;
            }
            match pending_members(&tx, &pending) {
                Ok(_) => {}
                Err(
                    HostError::PeerMembershipDenied | HostError::PeerMembershipRecoveryRequired,
                ) => {
                    continue;
                }
                Err(error) => return Err(error),
            }
            // The invitation's expiration limits new claims. The addresses in
            // an already applied receipt can still be tried under the live pin.
            restored |= super::service::merge_peer_route_in_tx(
                &tx,
                profile,
                issuer,
                &offer.candidates,
                None,
            )?;
        }
        if restored {
            super::connection_store::reconcile_current_topology_in_tx(
                &tx,
                self.device_id,
                self.clock.sample()?.wall_ms,
            )?;
            tx.commit().map_err(store::unavailable)?;
        }
        Ok(restored)
    }

    pub(crate) fn acknowledge_peer_ready_verified(
        &self,
        channel: &PeerChannel,
        ack: &PeerReadyAcknowledgement,
    ) -> Result<PeerJoinStatus, HostError> {
        let mut state = self.active_state()?;
        let resources = state.resources.as_mut().ok_or(HostError::Stopped)?;
        self.record_ready_ack(channel, ack, &mut resources.persistence.auth)
    }

    pub(super) fn missing_ready_ack(
        &self,
        channel: &PeerChannel,
        scope: &PeerProfileScope,
    ) -> Result<Option<Uuid>, HostError> {
        let Some(id) = scope.pairing_version().remote_claim else {
            return Ok(None);
        };
        if !channel.supports_sync_ready_ack() {
            return Ok(None);
        }
        self.with_peer_resources(
            channel,
            scope,
            PeerOperation::SyncHealth,
            |resources, member| {
                let Some(claim) = store::claim(&resources.persistence.auth, id)? else {
                    return Ok(None);
                };
                let evidence = &claim.receipt.evidence;
                if !claim.remote_ready_observed
                    && claim.ready.is_some()
                    && evidence.issuer.device_id == self.device_id
                    && evidence.profile_id == member.profile_id
                    && evidence.joiner_device_id == member.device_id
                {
                    validate_claim(&claim, id)?;
                    current_member(&resources.persistence.auth, evidence)?;
                    Ok(Some(id))
                } else {
                    Ok(None)
                }
            },
        )
    }

    pub(super) fn ready_ack_for_sync(
        &self,
        channel: &PeerChannel,
        scope: &PeerProfileScope,
        id: Uuid,
    ) -> Result<PeerReadyAcknowledgement, HostError> {
        if !channel.supports_sync_ready_ack() || scope.pairing_version().remote_claim != Some(id) {
            return Err(HostError::PeerMembershipDenied);
        }
        self.with_peer_resources(
            channel,
            scope,
            PeerOperation::SyncHealth,
            |resources, member| {
                let db = &resources.persistence.auth;
                let pending =
                    store::pending(db, id)?.ok_or(HostError::PeerMembershipRecoveryRequired)?;
                validate_pending(&pending, id)?;
                let (local, issuer) = pending_members(db, &pending)?;
                if local.record.device_id != self.device_id || issuer.record != *member {
                    return Err(HostError::PeerMembershipDenied);
                }
                pending
                    .ready
                    .ok_or(HostError::PeerMembershipRecoveryRequired)?
                    .acknowledgement()
            },
        )
    }

    pub(super) fn accept_sync_ready_ack(
        &self,
        channel: &PeerChannel,
        scope: &PeerProfileScope,
        ack: &PeerReadyAcknowledgement,
    ) -> Result<(), HostError> {
        if !channel.supports_sync_ready_ack()
            || scope.pairing_version().remote_claim != Some(ack.claim_id)
        {
            return Err(HostError::PeerMembershipDenied);
        }
        self.with_peer_resources(channel, scope, PeerOperation::SyncHealth, |resources, _| {
            self.record_ready_ack(channel, ack, &mut resources.persistence.auth)?;
            Ok(())
        })
    }

    fn record_ready_ack(
        &self,
        channel: &PeerChannel,
        ack: &PeerReadyAcknowledgement,
        auth: &mut rusqlite::Connection,
    ) -> Result<PeerJoinStatus, HostError> {
        PeerPin::from_sha256(&ack.ready_sha256)?;
        let pin = channel.binding_pin(self)?.as_sha256();
        let tx = store::transaction(auth)?;
        let mut claim = store::claim(&tx, ack.claim_id)?.ok_or(HostError::NotFound)?;
        validate_claim(&claim, ack.claim_id)?;
        let invitation = store::invitation(&tx, claim.binding.invitation_id)?
            .ok_or(HostError::PeerMembershipRecoveryRequired)?;
        validate_invitation(&invitation, claim.binding.invitation_id)?;
        require_compatible_offer(&invitation.signed.offer)?;
        if claim.binding.joiner_pin != pin {
            return Err(HostError::PeerMembershipDenied);
        }
        let ready = claim
            .ready
            .as_ref()
            .ok_or(HostError::PeerMembershipConflict)?;
        if digest(ready)? != ack.ready_sha256 {
            return Err(HostError::PeerMembershipConflict);
        }
        let member = current_member(&tx, &claim.receipt.evidence)?;
        if member.record.state != PeerJoinState::Ready {
            return Err(HostError::PeerMembershipRecoveryRequired);
        }
        if !claim.remote_ready_observed {
            claim.remote_ready_observed = true;
            store::save_claim(&tx, &claim)?;
        }
        channel.binding_pin(self)?;
        tx.commit().map_err(store::unavailable)?;
        Ok(status(&claim.receipt.evidence, PeerJoinState::Ready))
    }
    pub fn peer_join_status(&self, owner: &Session, id: Uuid) -> Result<PeerJoinStatus, HostError> {
        let state = self.active_state()?;
        self.owner(owner)?;
        let r = crate::resources(&state)?;
        store::validate(&r.persistence.auth)?;
        if let Some(pending) = store::pending(&r.persistence.auth, id)? {
            validate_pending(&pending, id)?;
            let state = if pending.receipt.is_some() {
                match pending_members(&r.persistence.auth, &pending) {
                    Ok(_) => {
                        if pending.ready.is_some() {
                            PeerJoinState::Ready
                        } else {
                            PeerJoinState::Accepted
                        }
                    }
                    // A missing row whose evidence is still signed by the issuer
                    // is repairable, not revoked: nothing was taken away, the row
                    // simply is not there. Saying `Revoked` told the user a
                    // pairing they could rebuild was permanently dead.
                    Err(HostError::PeerMembershipRecoveryRequired)
                        if pending.ready.is_some() =>
                    {
                        PeerJoinState::NeedsRepair
                    }
                    Err(HostError::PeerMembershipDenied) => PeerJoinState::Revoked,
                    Err(error) => return Err(error),
                }
            } else if pending.replacement.is_some() {
                match rejoin::joiner_reservations(&r.persistence.auth, &pending) {
                    Ok(_) => PeerJoinState::Pending,
                    Err(HostError::PeerMembershipDenied) => PeerJoinState::Revoked,
                    Err(error) => return Err(error),
                }
            } else {
                PeerJoinState::Pending
            };
            return Ok(pending_status(&pending, state));
        }
        let claim = store::claim(&r.persistence.auth, id)?.ok_or(HostError::NotFound)?;
        validate_claim(&claim, id)?;
        let state = match current_member(&r.persistence.auth, &claim.receipt.evidence) {
            Ok(_) => {
                if claim.remote_ready_observed {
                    PeerJoinState::Ready
                } else {
                    PeerJoinState::Claimed
                }
            }
            Err(HostError::PeerMembershipRecoveryRequired) if claim.ready.is_some() => {
                PeerJoinState::NeedsRepair
            }
            Err(HostError::PeerMembershipDenied) => PeerJoinState::Revoked,
            Err(error) => return Err(error),
        };
        Ok(status(&claim.receipt.evidence, state))
    }
    /// Only the issuer can say it received Finished. A joiner's Ready receipt
    /// proves a different step. Neither observation grants access or confirms sync.
    pub(super) fn peer_join_evidence(
        &self,
        owner: &Session,
        member: &StoredMember,
    ) -> Result<Option<&'static str>, HostError> {
        if member.record.revoked {
            return Ok(None);
        }
        let state = self.active_state()?;
        self.owner(owner)?;
        let db = &crate::resources(&state)?.persistence.auth;
        if member.record.state == PeerJoinState::Pending {
            let eligible = member.record.capabilities.append_facts
                && initial_link_pending(db, self.device_id, member)?;
            return Ok(Some(if eligible {
                "initial_pending"
            } else {
                "restricted_pending"
            }));
        }
        let Some(id) = member.claim_id else {
            return Ok(None);
        };
        if member.record.state != PeerJoinState::Ready {
            return Ok(None);
        }
        if let Some(claim) = store::claim(db, id)? {
            let evidence = &claim.receipt.evidence;
            if claim.ready.is_some()
                && validate_claim(&claim, id).is_ok()
                && evidence.profile_id == member.record.profile_id
                && evidence.issuer.device_id == self.device_id
                && evidence.joiner_device_id == member.record.device_id
                && evidence.joiner_pin == member.record.pin
                && evidence.generation == member.record.generation
            {
                return Ok(Some(if claim.remote_ready_observed {
                    "finished"
                } else {
                    "awaiting_finished"
                }));
            }
        } else if let Some(pending) = store::pending(db, id)? {
            let offer = &pending.signed.offer;
            if pending.ready.is_some()
                && validate_pending(&pending, id).is_ok()
                && offer.profile_id == member.record.profile_id
                && pending.binding.joiner_device_id == self.device_id
                && offer.issuer.device_id == member.record.device_id
                && offer.issuer.fingerprint_sha256 == member.record.pin
                && pending.issuer_generation == Some(member.record.generation)
            {
                return Ok(Some("ready_receipt"));
            }
        }
        Ok(None)
    }

    /// Lists incomplete bindings for the chosen profile without writing any
    /// authorization or route. The same verification runs again on repair.
    pub fn peer_pairing_check(
        &self,
        owner: &Session,
        profile: ProfileId,
    ) -> Result<Vec<PeerPairingRepair>, HostError> {
        let state = self.active_state()?;
        self.owner(owner)?;
        let r = crate::resources(&state)?;
        r.core.local_human(profile)?;
        store::validate(&r.persistence.auth)?;
        let db = &r.persistence.auth;
        let local_exists = store::member(db, profile, self.device_id)?.is_some();
        let mut candidates = std::collections::BTreeMap::<String, PeerPairingRepair>::new();
        let targets = store::pending_pairing_targets(db, profile, self.device_id)?
            .into_iter().chain(store::issued_pairing_targets(db, profile, self.device_id)?);
        for (id, device) in targets {
            if device == self.device_id || (local_exists && store::member(db, profile, device)?.is_some()) {
                continue;
            }
            let can_rebuild = r.peer_identity.as_deref().is_some_and(|identity|
                pairing_repair_members(db, profile, identity, id).is_ok());
            let entry = candidates.entry(device.to_string()).or_insert(PeerPairingRepair {
                claim_id: id, profile_id: profile, peer_device_id: device, can_rebuild,
            });
            if can_rebuild && !entry.can_rebuild {
                entry.claim_id = id;
                entry.can_rebuild = true;
            }
        }
        Ok(candidates.into_values().collect())
    }
    /// Rebuilds a member row from the signed receipt already on disk.
    ///
    /// This is not a new authorization: the evidence is the issuer's signature
    /// over the joiner's pin, capabilities and generation, and it was accepted
    /// once already. Rebuilding only restores the row that recorded it. The next
    /// real handshake still re-checks the peer's key against the pin, so a
    /// mistyped or replaced device cannot ride on a stale row.
    pub fn repair_peer_pairing(
        &self,
        owner: &Session,
        profile: ProfileId,
        claim_id: Uuid,
    ) -> Result<PeerMember, HostError> {
        let mut state = self.active_state()?;
        self.owner(owner)?;
        let r = state.resources.as_mut().ok_or(HostError::Stopped)?;
        r.core.local_human(profile)?;
        let identity = r.peer_identity.clone().ok_or(HostError::PeerIdentityRecoveryRequired)?;
        let tx = store::transaction(&mut r.persistence.auth)?;
        let (missing_local, peer) = pairing_repair_members(&tx, profile, &identity, claim_id)?;
        let peer_exists = matching_repair_member(&tx, &peer)?;
        if let Some(local) = missing_local.as_ref() {
            store::save_member(&tx, local)?;
        }
        if !peer_exists {
            store::save_member(&tx, &peer)?;
        }
        if missing_local.is_some() || !peer_exists {
            super::connection_store::reconcile_current_topology_in_tx(
                &tx, self.device_id, self.clock.sample()?.wall_ms,
            )?;
        }
        tx.commit().map_err(store::unavailable)?;
        Ok(peer.record)
    }
    pub fn peer_members(
        &self,
        owner: &Session,
        profile: ProfileId,
    ) -> Result<Vec<PeerMember>, HostError> {
        Ok(self
            .peer_members_with_claims(owner, profile)?
            .into_iter()
            .map(|member| member.record)
            .collect())
    }

    pub(super) fn peer_members_with_claims(
        &self,
        owner: &Session,
        profile: ProfileId,
    ) -> Result<Vec<StoredMember>, HostError> {
        let state = self.active_state()?;
        self.owner(owner)?;
        let r = crate::resources(&state)?;
        r.core.local_human(profile)?;
        store::validate(&r.persistence.auth)?;
        store::profile_members(&r.persistence.auth, profile)
    }
    pub fn revoke_peer_member(
        &self,
        owner: &Session,
        profile: ProfileId,
        device: DeviceId,
        expected_generation: u64,
    ) -> Result<PeerMember, HostError> {
        let mut state = self.active_state()?;
        self.owner(owner)?;
        // Leaving the local profile also affects accepted scheduler ownership
        // and pending joins. That needs its own explicit lifecycle operation;
        // remote-member revocation must not leave a half-active local owner.
        if device == self.device_id {
            return Err(HostError::InvalidRequest);
        }
        let r = state.resources.as_mut().ok_or(HostError::Stopped)?;
        let tx = store::transaction(&mut r.persistence.auth)?;
        let mut member = store::member(&tx, profile, device)?.ok_or(HostError::NotFound)?;
        if member.record.generation != expected_generation {
            return Err(HostError::PeerMembershipConflict);
        }
        if !member.record.revoked {
            member.record.revoked = true;
            // `revoked` and `state` are two views of the same fact and must not
            // disagree. Leaving state at `Ready` made a revoked member read as
            // still-joined everywhere that switches on state instead of the
            // flag, which is how a revoked record looked healthy in the list.
            member.record.state = PeerJoinState::Revoked;
            member.record.generation = member
                .record
                .generation
                .checked_add(1)
                .filter(|g| *g <= i64::MAX as u64)
                .ok_or(HostError::PeerMembershipConflict)?;
            store::save_member_for_device(&tx, &member, self.device_id)?;
        }
        tx.commit().map_err(store::unavailable)?;
        Ok(member.record)
    }
    /// Remove a member record outright so the device can pair again.
    ///
    /// This is deliberately different from `revoke_peer_member`: revoke keeps
    /// the row (and its history) so sync stops without erasing evidence, while
    /// delete drops the current record, its join evidence and its topology. That
    /// last part matters: routes are only written while a Ready member exists, so
    /// anything left behind is a frozen address the page keeps offering and every
    /// dial fails against — a pairing that looks present and cannot be removed.
    pub fn remove_peer_member(
        &self,
        owner: &Session,
        profile: ProfileId,
        device: DeviceId,
        expected_generation: u64,
    ) -> Result<(), HostError> {
        self.remove_member_if_current(owner, profile, device, expected_generation, None)
    }

    pub(super) fn pending_revision(&self, member: &StoredMember) -> Result<Option<String>, HostError> {
        if member.record.state == PeerJoinState::Pending && !member.record.revoked && member.claim_id.is_some() {
            return digest(&(self.runtime_id, member)).map(Some);
        }
        Ok(None)
    }

    pub fn cancel_pending_peer(
        &self,
        owner: &Session,
        profile: ProfileId,
        device: DeviceId,
        expected_generation: u64,
        revision: &str,
    ) -> Result<(), HostError> {
        self.remove_member_if_current(owner, profile, device, expected_generation, Some(revision))
    }

    fn remove_member_if_current(
        &self,
        owner: &Session,
        profile: ProfileId,
        device: DeviceId,
        expected_generation: u64,
        pending_revision: Option<&str>,
    ) -> Result<(), HostError> {
        let mut state = self.active_state()?;
        self.owner(owner)?;
        if device == self.device_id {
            return Err(HostError::InvalidRequest);
        }
        let r = state.resources.as_mut().ok_or(HostError::Stopped)?;
        let tx = store::transaction(&mut r.persistence.auth)?;
        let member = store::member(&tx, profile, device)?.ok_or(HostError::NotFound)?;
        if member.record.generation != expected_generation {
            return Err(HostError::PeerMembershipConflict);
        }
        if let Some(revision) = pending_revision {
            if self.pending_revision(&member)?.as_deref() != Some(revision) {
                return Err(HostError::PeerMemberGenerationStale);
            }
        }
        store::delete_member(&tx, self.device_id, profile, device)?;
        tx.commit().map_err(store::unavailable)?;
        self.peers.inbox.forget_profile(profile, Some(device));
        Ok(())
    }
    /// Clears what a deleted pairing left behind, so the device can pair from
    /// scratch. `remove_peer_member` needs a member row to delete; once that row
    /// is gone the page has nothing to act on, while `member_has_history` still
    /// refuses a fresh join. Without this the only way out is editing the
    /// database by hand.
    ///
    /// This drops evidence for a pairing the user has already deleted, plus its
    /// unshared topology and any orphaned local binding. Remote membership
    /// rows, sync watermarks and fact data are untouched.
    pub fn forget_peer_pairing(
        &self,
        owner: &Session,
        profile: ProfileId,
        device: DeviceId,
    ) -> Result<(), HostError> {
        let mut state = self.active_state()?;
        self.owner(owner)?;
        if device == self.device_id {
            return Err(HostError::InvalidRequest);
        }
        let r = state.resources.as_mut().ok_or(HostError::Stopped)?;
        let tx = store::transaction(&mut r.persistence.auth)?;
        if store::member(&tx, profile, device)?.is_some() {
            // A live member still governs a pairing: deleting history under it
            // would leave the row pointing at rows that no longer exist.
            return Err(HostError::InvalidRequest);
        }
        store::forget_join_history(&tx, self.device_id, profile, device)?;
        tx.commit().map_err(store::unavailable)?;
        self.peers.inbox.forget_profile(profile, Some(device));
        Ok(())
    }

    /// Explicit local reset of all pairings and invitations for one profile.
    pub fn clear_profile_pairings(&self, owner: &Session, profile: ProfileId) -> Result<(), HostError> {
        let mut state = self.active_state()?;
        self.owner(owner)?;
        let resources = state.resources.as_mut().ok_or(HostError::Stopped)?;
        resources.core.local_human(profile)?;
        let tx = store::transaction(&mut resources.persistence.auth)?;
        store::clear_profile_pairings(&tx, profile, self.device_id)?;
        tx.commit().map_err(store::unavailable)?;
        self.peers.inbox.forget_profile(profile, None);
        Ok(())
    }

    pub fn revoke_peer_invitation(&self, owner: &Session, id: Uuid) -> Result<(), HostError> {
        let mut state = self.active_state()?;
        self.owner(owner)?;
        let r = state.resources.as_mut().ok_or(HostError::Stopped)?;
        let tx = store::transaction(&mut r.persistence.auth)?;
        let mut invitation = store::invitation(&tx, id)?.ok_or(HostError::NotFound)?;
        validate_invitation(&invitation, id)?;
        if invitation.revoked {
            tx.commit().map_err(store::unavailable)?;
            return Ok(());
        }
        invitation.revoked = true;
        if let Some(id) = invitation.claim_id {
            let claim = store::claim(&tx, id)?.ok_or(HostError::PeerMembershipRecoveryRequired)?;
            validate_claim(&claim, id)?;
            if claim.ready.is_none() {
                let mut member = current_member(&tx, &claim.receipt.evidence)?;
                member.record.revoked = true;
                member.record.generation = member
                    .record
                    .generation
                    .checked_add(1)
                    .ok_or(HostError::PeerMembershipConflict)?;
                store::save_member_for_device(&tx, &member, self.device_id)?;
            }
        }
        store::save_invitation(&tx, &invitation)?;
        tx.commit().map_err(store::unavailable)?;
        Ok(())
    }
}

#[cfg(test)]
#[path = "membership_tests.rs"]
mod tests;
