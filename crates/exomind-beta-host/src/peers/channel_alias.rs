use super::{Announcement, AnnouncementAlias, now, parse_announcement};
use crate::peers::{
    PeerChannel, PeerJoinStatus,
    authorization::{PeerOperation, PeerProfileScope},
    membership_store, network_store,
};
use crate::{BetaHost, HostError, Session};
use exomind_core::DeviceId;
use serde_json::Value;

pub(in crate::peers) fn sign(host: &BetaHost, owner: &Session) -> Option<Value> {
    let identity = host.transport_identity(owner).ok()?;
    let (effective_alias, source, revision) = host.environment_alias_announcement(owner).ok()?;
    let bytes = Announcement {
        device_id: identity.info.device_id,
        fingerprint_sha256: identity.info.fingerprint_sha256.clone(),
        listen_port: 0,
        alias: Some(AnnouncementAlias {
            effective_alias,
            source,
            revision,
        }),
    }
    .enriched_bytes(&identity)?;
    serde_json::from_slice(&bytes).ok()
}

fn verified(channel: &PeerChannel, device: DeviceId, value: &Value) -> Option<AnnouncementAlias> {
    if !channel.supports_signed_alias() {
        return None;
    }
    let bytes = serde_json::to_vec(value).ok()?;
    if bytes.len() > 1024 {
        return None;
    }
    let frame = parse_announcement(&bytes)?;
    if frame.listen_port != 0
        || frame.device_id != device
        || frame.fingerprint_sha256 != channel.peer_fingerprint().as_sha256()
    {
        return None;
    }
    frame
        .alias
        .filter(|alias| alias.revision <= i64::MAX as u64)
}

impl PeerChannel {
    pub(in crate::peers) fn invitation_alias(
        &self,
        device: DeviceId,
        value: Option<&Value>,
    ) -> Option<String> {
        verified(self, device, value?).map(|alias| alias.effective_alias)
    }
}

impl BetaHost {
    pub(in crate::peers) fn observe_join_alias(
        &self,
        channel: &PeerChannel,
        status: &PeerJoinStatus,
        value: Option<&Value>,
    ) {
        let remote = if self.device_id == status.issuer_device_id {
            status.joiner_device_id
        } else {
            status.issuer_device_id
        };
        if value.is_some()
            && let Ok(scope) = self.peer_profile_scope(channel, status.profile_id, remote)
            && scope.pairing_version().remote_claim == Some(status.claim_id)
        {
            self.confirm_channel_alias(channel, &scope, value);
        }
    }

    pub(in crate::peers) fn confirm_channel_alias(
        &self,
        channel: &PeerChannel,
        scope: &PeerProfileScope,
        value: Option<&Value>,
    ) {
        let Some(value) = value else { return };
        let _ = self.with_peer_resources(
            channel,
            scope,
            PeerOperation::SyncHealth,
            |resources, member| {
                let Some(alias) = verified(channel, member.device_id, value) else {
                    return Ok(());
                };
                let instant = now();
                let tx = membership_store::transaction(&mut resources.persistence.auth)?;
                let accepted = network_store::save_observed_alias(
                    &tx,
                    member.device_id,
                    &member.pin,
                    &alias.effective_alias,
                    alias.source,
                    alias.revision,
                    instant,
                )?;
                if accepted {
                    network_store::confirm_alias_claim(
                        &tx,
                        member.device_id,
                        &member.pin,
                        &alias.effective_alias,
                        alias.source,
                        alias.revision,
                        instant,
                    )?;
                }
                tx.commit().map_err(|_| HostError::PeerSyncUnavailable)
            },
        );
    }
}
