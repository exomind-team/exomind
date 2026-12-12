//! Final profile authority for peer business operations. A scope is neither a
//! local Owner/Grant Session nor a transferable token from a previous channel.
use super::{
    PeerCapabilities, PeerChannel, PeerJoinState, PeerMember, PeerPin, membership_store as store,
};
use crate::{BetaHost, HostError, Resources};
use exomind_core::{Core, DeviceId, OriginalChunk, OriginalId, ProfileId};
use uuid::Uuid;

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct PeerOriginState {
    pub protocol: String,
    pub schema: i64,
    pub origin: exomind_core::OriginIdentity,
    pub head: exomind_core::OriginCursor,
}
const SYNC_PROTOCOL: &str = "exomind-peer-sync/2";

pub(super) enum PeerOperation {
    ReadTimeline,
    AppendFacts,
    ReadOriginals,
    MaterializeOriginals,
    SendHistory,
    ReceiveHistory,
    SyncHealth,
}
#[derive(Debug, Clone, Copy, serde::Serialize, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct PeerSyncPermissions {
    pub send: bool,
    pub receive: bool,
}
impl PeerOperation {
    fn permitted(&self, capabilities: PeerCapabilities) -> bool {
        match self {
            Self::ReadTimeline | Self::SendHistory => capabilities.read_timeline,
            Self::AppendFacts | Self::ReceiveHistory => capabilities.append_facts,
            Self::ReadOriginals => capabilities.read_originals,
            Self::MaterializeOriginals => true,
            Self::SyncHealth => capabilities.read_timeline || capabilities.append_facts,
        }
    }
}
// No Deserialize, Serialize or public constructor. The scope is sealed to the
// qualified membership generation and the actual live TLS channel instance.
#[derive(Clone)]
pub(super) struct PeerProfileScope {
    runtime_id: Uuid,
    channel_id: Uuid,
    pin: PeerPin,
    profile_id: ProfileId,
    origin_device: DeviceId,
    member_generation: u64,
    local_generation: u64,
    member_claim: Option<Uuid>,
    local_claim: Option<Uuid>,
}
/// The two local ledger bindings that authorized an exchange. Generation alone
/// can be reused after deletion. This value stays in the Host.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct PairingVersion {
    pub local_generation: u64,
    pub local_claim: Option<Uuid>,
    pub remote_generation: u64,
    pub remote_claim: Option<Uuid>,
}
impl PairingVersion {
    pub(super) fn from_members(
        local: &super::membership::StoredMember,
        remote: &super::membership::StoredMember,
    ) -> Self {
        Self {
            local_generation: local.record.generation,
            local_claim: local.claim_id,
            remote_generation: remote.record.generation,
            remote_claim: remote.claim_id,
        }
    }
}

impl PeerProfileScope {
    pub(super) fn pairing_version(&self) -> PairingVersion {
        PairingVersion {
            local_generation: self.local_generation,
            local_claim: self.local_claim,
            remote_generation: self.member_generation,
            remote_claim: self.member_claim,
        }
    }
    pub(super) fn member_generation(&self) -> u64 {
        self.member_generation
    }
    pub(super) fn local_generation(&self) -> u64 {
        self.local_generation
    }
    pub(super) fn identifies(&self, profile: ProfileId, device: DeviceId) -> bool {
        self.profile_id == profile && self.origin_device == device
    }
}
struct Qualified {
    remote: PeerMember,
    member_claim: Option<Uuid>,
    local_claim: Option<Uuid>,
    local_generation: u64,
    local_capabilities: PeerCapabilities,
}
fn ready_member(
    resources: &Resources,
    profile: ProfileId,
    device: DeviceId,
    pin: PeerPin,
) -> Result<super::membership::StoredMember, HostError> {
    // Each refusal gets its own error so a failed sync can say which one it hit.
    // They all still *mean* denied — the wire mappings group them — but the
    // local status has to distinguish "someone deleted this pairing here" from
    // "the peer was revoked" or "a different key answered at that address",
    // because each needs a different next step from the user.
    let member = store::member(&resources.persistence.auth, profile, device)?
        .ok_or(HostError::PeerMemberMissing)?;
    if member.record.revoked {
        return Err(HostError::PeerMemberRevoked);
    }
    if member.record.state != PeerJoinState::Ready {
        return Err(HostError::PeerMemberNotReady);
    }
    if member.record.pin != pin.as_sha256() {
        return Err(HostError::PeerMemberPinMismatch);
    }
    Ok(member)
}
fn qualify(
    host: &BetaHost,
    resources: &Resources,
    channel: &PeerChannel,
    profile: ProfileId,
    origin_device: DeviceId,
) -> Result<Qualified, HostError> {
    let pin = channel.binding_pin(host)?;
    if origin_device == host.device_id {
        return Err(HostError::PeerMembershipDenied);
    }
    store::validate(&resources.persistence.auth)?;
    let local_identity = resources
        .peer_identity
        .as_ref()
        .ok_or(HostError::PeerIdentityUnavailable)?;
    let local = ready_member(
        resources,
        profile,
        host.device_id,
        PeerPin::from_sha256(&local_identity.info.fingerprint_sha256)?,
    )?;
    // A metadata UUID or content hash never substitutes for profile authority.
    // A missing Core profile is a damaged binding, not a provision request.
    resources.core.local_human(profile)?;
    let remote = ready_member(resources, profile, origin_device, pin)?;
    Ok(Qualified {
        member_claim: remote.claim_id,
        local_claim: local.claim_id,
        remote: remote.record,
        local_generation: local.record.generation,
        local_capabilities: local.record.capabilities,
    })
}
impl BetaHost {
    pub(super) fn peer_sync_permissions(
        &self,
        channel: &PeerChannel,
        scope: &PeerProfileScope,
    ) -> Result<PeerSyncPermissions, HostError> {
        let state = self.active_state()?;
        let resources = crate::resources(&state)?;
        let qualified = self.qualify_peer_scope(resources, channel, scope)?;
        Ok(PeerSyncPermissions {
            send: qualified.local_capabilities.append_facts
                && qualified.remote.capabilities.read_timeline,
            receive: qualified.local_capabilities.read_timeline
                && qualified.remote.capabilities.append_facts,
        })
    }

    pub(super) fn peer_export_signed_origin_page(
        &self,
        channel: &PeerChannel,
        scope: &PeerProfileScope,
        query: &exomind_core::OriginPageQuery,
    ) -> Result<super::origin_proof::SignedOriginPage, HostError> {
        self.with_peer_resources(
            channel,
            scope,
            PeerOperation::SendHistory,
            |resources, member| {
                let identity = resources
                    .peer_identity
                    .as_deref()
                    .ok_or(HostError::PeerIdentityRecoveryRequired)?;
                super::origin_proof::export_local_page(
                    identity,
                    &resources.core,
                    member.profile_id,
                    query,
                )
            },
        )
    }

    /// Direct source admission is the first signed seam. A foreign source
    /// still needs explicit qualification before relay support can use it;
    /// a valid signature under a supplied key alone is never that authority.
    pub(super) fn peer_import_signed_origin_page(
        &self,
        channel: &PeerChannel,
        scope: &PeerProfileScope,
        signed: &super::origin_proof::SignedOriginPage,
    ) -> Result<exomind_core::ImportAck, HostError> {
        self.with_peer_resources(
            channel,
            scope,
            PeerOperation::ReceiveHistory,
            |resources, member| {
                let origin = &signed.page.origin;
                if origin.profile_id != member.profile_id
                    || origin.device_id != member.device_id
                    || signed.signer.device_id != member.device_id
                    || signed.signer.fingerprint_sha256 != member.pin
                {
                    return Err(HostError::PeerMembershipDenied);
                }
                signed.verify_positions(origin, &signed.signer)?;
                let key = exomind_core::OriginProvenanceKey {
                    public_key_spki: signed.signer.spki_der.clone(),
                    fingerprint_sha256: signed.signer.fingerprint_sha256.clone(),
                };
                let context = resources.core.trusted_verified_origin_context(
                    member.profile_id,
                    member.device_id,
                    origin,
                    member.generation,
                    key,
                )?;
                Ok(resources.core.import_verified_origin_page(
                    &context,
                    &signed.page,
                    &exomind_core::OriginPageProof {
                        entry_signatures: signed.entry_signatures.clone(),
                        through_signature: signed.through_signature.clone(),
                    },
                )?)
            },
        )
    }

    fn qualify_peer_scope(
        &self,
        resources: &Resources,
        channel: &PeerChannel,
        scope: &PeerProfileScope,
    ) -> Result<Qualified, HostError> {
        if scope.runtime_id != self.runtime_id
            || scope.channel_id != channel.binding_id()
            || scope.pin != channel.binding_pin(self)?
        {
            return Err(HostError::PeerMembershipDenied);
        }
        let qualified = qualify(
            self,
            resources,
            channel,
            scope.profile_id,
            scope.origin_device,
        )?;
        // A fresh pairing can start its generation counter at one again.
        // Its signed claim distinguishes it from a session opened before deletion.
        if qualified.remote.generation != scope.member_generation
            || qualified.local_generation != scope.local_generation
            || qualified.member_claim != scope.member_claim
            || qualified.local_claim != scope.local_claim
        {
            return Err(HostError::PeerMemberGenerationStale);
        }
        Ok(qualified)
    }
    pub(super) fn peer_origin_state(
        &self,
        channel: &PeerChannel,
        scope: &PeerProfileScope,
    ) -> Result<PeerOriginState, HostError> {
        self.with_peer_scope(
            channel,
            scope,
            PeerOperation::ReadTimeline,
            |core, member| {
                let reader = core.local_human(member.profile_id)?;
                Ok(PeerOriginState {
                    protocol: SYNC_PROTOCOL.into(),
                    schema: exomind_core::CORE_SCHEMA_VERSION,
                    origin: core.replication_identity(&reader, member.profile_id)?,
                    head: core.origin_checkpoint(&reader, member.profile_id)?,
                })
            },
        )
    }
    pub(super) fn peer_profile_scope(
        &self,
        channel: &PeerChannel,
        profile: ProfileId,
        origin_device: DeviceId,
    ) -> Result<PeerProfileScope, HostError> {
        let state = self.active_state()?;
        let resources = crate::resources(&state)?;
        let qualified = qualify(self, resources, channel, profile, origin_device)?;
        Ok(PeerProfileScope {
            runtime_id: self.runtime_id,
            channel_id: channel.binding_id(),
            pin: channel.binding_pin(self)?,
            profile_id: profile,
            origin_device,
            member_generation: qualified.remote.generation,
            local_generation: qualified.local_generation,
            member_claim: qualified.member_claim,
            local_claim: qualified.local_claim,
        })
    }
    /// No async work or network I/O while this final qualification gate is held.
    /// The Core operation and current membership check share that same gate,
    /// so a revoked/superseded member cannot commit from an older queued scope.
    pub(super) fn with_peer_scope<T>(
        &self,
        channel: &PeerChannel,
        scope: &PeerProfileScope,
        operation: PeerOperation,
        action: impl FnOnce(&Core, &PeerMember) -> Result<T, HostError>,
    ) -> Result<T, HostError> {
        self.with_peer_resources(channel, scope, operation, |resources, member| {
            action(&resources.core, member)
        })
    }

    pub(super) fn with_peer_resources<T>(
        &self,
        channel: &PeerChannel,
        scope: &PeerProfileScope,
        operation: PeerOperation,
        action: impl FnOnce(&mut Resources, &PeerMember) -> Result<T, HostError>,
    ) -> Result<T, HostError> {
        let mut state = self.active_state()?;
        let resources = state.resources.as_mut().ok_or(HostError::Stopped)?;
        let qualified = self.qualify_peer_scope(resources, channel, scope)?;
        if matches!(operation, PeerOperation::MaterializeOriginals)
            && !qualified.local_capabilities.read_originals
        {
            return Err(HostError::PeerMembershipDenied);
        }
        if matches!(operation, PeerOperation::SendHistory)
            && !qualified.local_capabilities.append_facts
            || matches!(operation, PeerOperation::ReceiveHistory)
                && !qualified.local_capabilities.read_timeline
        {
            return Err(HostError::PeerMembershipDenied);
        }
        let member = qualified.remote;
        if matches!(operation, PeerOperation::SyncHealth)
            && !(qualified.local_capabilities.append_facts && member.capabilities.read_timeline
                || qualified.local_capabilities.read_timeline && member.capabilities.append_facts)
        {
            return Err(HostError::PeerMembershipDenied);
        }
        if !operation.permitted(member.capabilities) {
            return Err(HostError::PeerMembershipDenied);
        }
        action(resources, &member)
    }
    /// Referenced, verified bytes only. Peer requests cannot read an author's
    /// private upload stage, source cache or UI intent, even with an original ID.
    pub(super) fn peer_original_range(
        &self,
        channel: &PeerChannel,
        scope: &PeerProfileScope,
        original: OriginalId,
        offset: u64,
        length: usize,
    ) -> Result<OriginalChunk, HostError> {
        self.with_peer_scope(
            channel,
            scope,
            PeerOperation::ReadOriginals,
            |core, member| {
                let reader = core.local_human(member.profile_id)?;
                Ok(core.read_original_range(
                    &reader,
                    member.profile_id,
                    original,
                    offset,
                    length,
                )?)
            },
        )
    }
}

#[cfg(test)]
pub(super) fn ready_member_for_test(
    resources: &Resources,
    profile: ProfileId,
    device: DeviceId,
    pin: PeerPin,
) -> Result<PeerMember, HostError> {
    ready_member(resources, profile, device, pin).map(|member| member.record)
}

#[cfg(test)]
#[path = "authorization_tests.rs"]
mod tests;
