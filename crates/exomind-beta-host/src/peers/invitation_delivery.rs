//! One-way invitation delivery over a pinned channel.
//!
//! The user's click on "发出邀请" *is* the sender's authorization: the full
//! signed one-use invitation is handed to the exact device the user selected,
//! over a channel pinned to that device's key. Nothing here creates a member,
//! a route, a grant or a profile fact — delivery is a delivery, not an
//! authorization, and the recipient still confirms on its own side.
//!
//! The recipient keeps the delivered invitation in a bounded in-memory
//! reception list. It is never written to disk: the invitation carries a
//! one-time secret, and an undecided delivery must not outlive the Host. A
//! restart therefore drops undecided invitations, which is the safe default.
use super::{PeerChannel, PeerPin};
use crate::{BetaHost, HostError, Session};
use exomind_core::{DeviceId, ProfileId};
use serde::{Deserialize, Serialize};
use std::sync::{Arc, Mutex};
use uuid::Uuid;

const MAX_FRAME_BYTES: usize = 64 * 1024;
const MAX_RECEIVED_INVITATIONS: usize = 8;
const MAX_INVITATION_TEXT_BYTES: usize = 16_384;

#[derive(Serialize, Deserialize)]
#[serde(tag = "operation", rename_all = "snake_case", deny_unknown_fields)]
enum Request {
    Deliver { delivery: InvitationDelivery },
}
#[derive(Serialize, Deserialize)]
#[serde(tag = "operation", rename_all = "snake_case", deny_unknown_fields)]
enum Response {
    Delivered { receipt: DeliveryReceipt },
    Rejected { code: Rejection },
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct InvitationDelivery {
    invitation_text: String,
    /// The device this delivery is for. A recipient that is not this device
    /// must not treat the invitation as its own.
    recipient_device_id: DeviceId,
    profile_id: ProfileId,
    invitation_id: Uuid,
    expires_at_unix_ms: i64,
    sender_device_id: DeviceId,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    alias: Option<serde_json::Value>,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct DeliveryReceipt {
    accepted: bool,
}
#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
enum Rejection {
    NotForThisDevice,
    Expired,
    Incompatible,
    Invalid,
    Full,
}
impl Rejection {
    fn error(self) -> HostError {
        match self {
            Self::NotForThisDevice => HostError::PeerMembershipDenied,
            Self::Expired => HostError::PeerInvitationExpired,
            Self::Incompatible => HostError::PeerProtocolMismatch,
            Self::Invalid => HostError::InvalidRequest,
            Self::Full => HostError::PeerBusy,
        }
    }
}

/// One invitation that arrived over a pinned channel and is waiting for the
/// local user's decision. The invitation text stays inside the Host; the UI
/// gets a descriptor and uses the accept path to hand it to the existing
/// inspect/join flow.
#[derive(Clone, Serialize)]
pub struct ReceivedInvitation {
    pub invitation_id: Uuid,
    pub profile_id: ProfileId,
    pub profile_name: String,
    pub sender_device_id: DeviceId,
    pub sender_fingerprint_sha256: String,
    pub sender_alias: Option<String>,
    pub expires_at_unix_ms: i64,
    pub received_at_ms: i64,
}
/// Inbox entry: the descriptor plus the text it describes.
pub(crate) struct InboxEntry {
    pub view: ReceivedInvitation,
    pub invitation_text: String,
}

/// Bounded reception list. Ordering is oldest first so a full inbox rejects
/// new deliveries rather than silently evicting a decision the user has not
/// made yet.
#[derive(Default)]
pub(crate) struct InvitationInbox {
    entries: Mutex<Vec<InboxEntry>>,
}
impl InvitationInbox {
    pub(super) fn list(&self) -> Vec<ReceivedInvitation> {
        self.entries
            .lock()
            .map(|entries| entries.iter().map(|entry| entry.view.clone()).collect())
            .unwrap_or_default()
    }
    pub(super) fn take(&self, invitation_id: Uuid) -> Option<InboxEntry> {
        let mut entries = self.entries.lock().ok()?;
        let index = entries
            .iter()
            .position(|entry| entry.view.invitation_id == invitation_id)?;
        Some(entries.remove(index))
    }
    /// Take only if the invitation is still valid at `now`. An expired row is
    /// removed rather than handed back: the ordinary paste path would refuse
    /// it anyway, and handing it out would make a dead invitation look
    /// acceptable for one more step.
    pub(super) fn take_live(&self, invitation_id: Uuid, now: i64) -> Option<InboxEntry> {
        let mut entries = self.entries.lock().ok()?;
        let index = entries
            .iter()
            .position(|entry| entry.view.invitation_id == invitation_id)?;
        let entry = entries.remove(index);
        (entry.view.expires_at_unix_ms > now).then_some(entry)
    }
    pub(super) fn remove(&self, invitation_id: Uuid) -> bool {
        self.entries
            .lock()
            .map(|mut entries| {
                let before = entries.len();
                entries.retain(|entry| entry.view.invitation_id != invitation_id);
                before != entries.len()
            })
            .unwrap_or(false)
    }
    fn push(&self, entry: InboxEntry, now: i64) -> Result<(), Rejection> {
        let mut entries = self.entries.lock().map_err(|_| Rejection::Invalid)?;
        entries.retain(|item| item.view.expires_at_unix_ms > now);
        if entries
            .iter()
            .any(|item| item.view.invitation_id == entry.view.invitation_id)
        {
            // A retried delivery is the same invitation; report success without
            // duplicating a row the user has not decided on yet.
            return Ok(());
        }
        if entries.len() >= MAX_RECEIVED_INVITATIONS {
            return Err(Rejection::Full);
        }
        entries.push(entry);
        Ok(())
    }
    pub(super) fn forget_profile(&self, profile: ProfileId, sender: Option<DeviceId>) {
        if let Ok(mut entries) = self.entries.lock() {
            entries.retain(|entry| entry.view.profile_id != profile
                || sender.is_some_and(|device| entry.view.sender_device_id != device));
        }
    }

    pub(crate) fn clear(&self) {
        if let Ok(mut entries) = self.entries.lock() {
            entries.clear();
        }
    }
}

async fn send(channel: &PeerChannel, value: &impl Serialize) -> Result<(), HostError> {
    let bytes = serde_json::to_vec(value).map_err(|_| HostError::InvalidRequest)?;
    if bytes.len() > MAX_FRAME_BYTES {
        return Err(HostError::PayloadTooLarge);
    }
    channel.send_frame(bytes).await
}
async fn read<T: serde::de::DeserializeOwned>(channel: &PeerChannel) -> Result<T, HostError> {
    let bytes = channel.read_frame().await?;
    if bytes.len() > MAX_FRAME_BYTES {
        return Err(HostError::PayloadTooLarge);
    }
    serde_json::from_slice(&bytes).map_err(|_| HostError::InvalidRequest)
}

impl BetaHost {
    /// Deliver one signed invitation to the device the user picked. The
    /// channel's pin was already checked by the caller against the address the
    /// user selected, so a mis-addressed device never receives the secret.
    pub async fn deliver_invitation_over_transport(
        self: &Arc<Self>,
        channel: PeerChannel,
        recipient_device_id: DeviceId,
        invitation: &super::PeerInvitation,
    ) -> Result<(), HostError> {
        let offer = invitation.verified_offer()?;
        let sender = self.device_id;
        if offer.issuer.device_id != sender {
            // Only the issuer can hand out what it signed.
            return Err(HostError::Forbidden);
        }
        let delivery = InvitationDelivery {
            invitation_text: serde_json::to_string(invitation)
                .map_err(|_| HostError::InvalidRequest)?,
            recipient_device_id,
            profile_id: offer.profile_id,
            invitation_id: offer.invitation_id,
            expires_at_unix_ms: offer.expires_at_unix_ms,
            sender_device_id: sender,
            alias: channel.signed_alias(),
        };
        if delivery.invitation_text.len() > MAX_INVITATION_TEXT_BYTES {
            return Err(HostError::PayloadTooLarge);
        }
        send(&channel, &Request::Deliver { delivery }).await?;
        match read::<Response>(&channel).await? {
            Response::Delivered { receipt } if receipt.accepted => Ok(()),
            Response::Delivered { .. } => Err(HostError::PeerMembershipDenied),
            Response::Rejected { code } => Err(code.error()),
        }
    }

    /// Accept one delivered invitation. The channel is already pinned by
    /// `accept_peer_service`; this still re-verifies the signed offer, the
    /// recipient, the expiry and the schema before the text reaches the user.
    /// No membership is written here.
    pub async fn accept_invitation_delivery_over_transport(
        self: &Arc<Self>,
        owner: &Session,
        channel: &PeerChannel,
        authenticated_pin: PeerPin,
    ) -> Result<(), HostError> {
        let delivery = match read::<Request>(channel).await {
            Ok(Request::Deliver { delivery }) => delivery,
            Err(_) => {
                let _ = send(
                    channel,
                    &Response::Rejected {
                        code: Rejection::Invalid,
                    },
                )
                .await;
                return Err(HostError::InvalidRequest);
            }
        };
        macro_rules! reject {
            ($code:expr) => {{
                let code = $code;
                let _ = send(channel, &Response::Rejected { code }).await;
                return Err(code.error());
            }};
        }
        let local = self.device_id;
        if delivery.recipient_device_id != local {
            reject!(Rejection::NotForThisDevice);
        }
        if delivery.invitation_text.len() > MAX_INVITATION_TEXT_BYTES {
            reject!(Rejection::Invalid);
        }
        let Ok(invitation) = serde_json::from_str::<super::PeerInvitation>(&delivery.invitation_text)
        else {
            reject!(Rejection::Invalid);
        };
        let Ok(offer) = invitation.verified_offer() else {
            reject!(Rejection::Invalid);
        };
        // The signed offer is the authority, not the envelope that carried it.
        if offer.issuer.fingerprint_sha256 != authenticated_pin.as_sha256()
            || offer.issuer.device_id != delivery.sender_device_id
            || offer.profile_id != delivery.profile_id
            || offer.invitation_id != delivery.invitation_id
            || offer.expires_at_unix_ms != delivery.expires_at_unix_ms
        {
            // A delivery whose envelope disagrees with its signature is a
            // mismatched channel, not a valid invitation from someone else.
            reject!(Rejection::Invalid);
        }
        let now = self.clock.sample()?.wall_ms;
        if now >= offer.expires_at_unix_ms {
            reject!(Rejection::Expired);
        }
        if offer.schema != super::PEER_CORE_SCHEMA || offer.protocol != super::PEER_PROTOCOL {
            reject!(Rejection::Incompatible);
        }
        // Match on the (device, pin) pair, never the device id alone: the id is
        // self-reported in the offer, and only the pin was authenticated by the
        // channel. Keying on the id would let a device with a fresh key claim a
        // known id and have this row show that device's old alias.
        let alias = channel
            .invitation_alias(offer.issuer.device_id, delivery.alias.as_ref())
            .or_else(|| {
                self.peer_alias_claim(
                    owner,
                    offer.issuer.device_id,
                    &offer.issuer.fingerprint_sha256,
                )
                .ok()
                .flatten()
                .map(|claim| claim.effective_alias)
            });
        let entry = InboxEntry {
            view: ReceivedInvitation {
                invitation_id: offer.invitation_id,
                profile_id: offer.profile_id,
                profile_name: offer.profile_name,
                sender_device_id: offer.issuer.device_id,
                sender_fingerprint_sha256: offer.issuer.fingerprint_sha256,
                sender_alias: alias,
                expires_at_unix_ms: offer.expires_at_unix_ms,
                received_at_ms: now,
            },
            invitation_text: delivery.invitation_text,
        };
        match self.peers.inbox.push(entry, now) {
            Ok(()) => {}
            Err(code) => reject!(code),
        }
        send(
            channel,
            &Response::Delivered {
                receipt: DeliveryReceipt { accepted: true },
            },
        )
        .await
    }
}

#[cfg(test)]
#[path = "invitation_delivery_tests.rs"]
mod tests;
