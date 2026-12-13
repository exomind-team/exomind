//! A single invitation exchange over an already pinned, mutually authenticated
//! channel. Durable membership transitions live in membership, never in this
//! network state machine. Retrying uses the same claim, not a new member ID.
use super::{PeerChannel, PeerPin, membership::*};
use crate::{BetaHost, HostError, Session};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use std::sync::Arc;
use uuid::Uuid;

const MAX_PAIRING_FRAME_BYTES: usize = 32 * 1024;
// After service selection, each side may need to verify and commit a signed
// receipt before it can respond. The TLS dial budget ends at the handshake.
pub(super) const JOIN_ROUTE_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(10);

// Secret-bearing requests deliberately do not implement Debug. Errors sent to
// the remote endpoint contain a closed code set, never database/error text.
#[derive(Serialize, Deserialize)]
#[serde(tag = "operation", rename_all = "snake_case", deny_unknown_fields)]
enum Request {
    Claim {
        claim: PeerJoinClaim,
    },
    Confirm {
        confirmation: PeerJoinConfirmation,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        alias: Option<serde_json::Value>,
    },
    Finished {
        acknowledgement: PeerReadyAcknowledgement,
    },
}
#[derive(Serialize, Deserialize)]
#[serde(tag = "operation", rename_all = "snake_case", deny_unknown_fields)]
enum Response {
    Claimed {
        receipt: PeerClaimReceipt,
    },
    Ready {
        receipt: PeerReadyReceipt,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        alias: Option<serde_json::Value>,
    },
    Rejected {
        code: Rejection,
    },
}
#[derive(Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
enum Rejection {
    Denied,
    Conflict,
    Expired,
    Revoked,
    Consumed,
    Incompatible,
    Invalid,
    Unavailable,
}
impl Rejection {
    fn of(error: &HostError) -> Self {
        match error {
            HostError::PeerMembershipDenied
            | HostError::Unauthorized
            | HostError::Forbidden
            | HostError::PeerMemberMissing
            | HostError::PeerMemberRevoked
            | HostError::PeerMemberPinMismatch
            | HostError::PeerMemberNotReady
            | HostError::PeerMemberGenerationStale => Self::Denied,
            HostError::PeerMembershipConflict => Self::Conflict,
            HostError::PeerInvitationExpired => Self::Expired,
            HostError::PeerInvitationRevoked => Self::Revoked,
            HostError::PeerInvitationConsumed => Self::Consumed,
            HostError::PeerProtocolMismatch => Self::Incompatible,
            HostError::InvalidRequest | HostError::PayloadTooLarge => Self::Invalid,
            _ => Self::Unavailable,
        }
    }
    fn error(self) -> HostError {
        match self {
            Self::Denied => HostError::PeerMembershipDenied,
            Self::Conflict => HostError::PeerMembershipConflict,
            Self::Expired => HostError::PeerInvitationExpired,
            Self::Revoked => HostError::PeerInvitationRevoked,
            Self::Consumed => HostError::PeerInvitationConsumed,
            Self::Incompatible => HostError::PeerProtocolMismatch,
            Self::Invalid => HostError::InvalidRequest,
            Self::Unavailable => HostError::PeerRemoteUnavailable,
        }
    }
}
async fn send(channel: &PeerChannel, value: &impl Serialize) -> Result<(), HostError> {
    let bytes = serde_json::to_vec(value).map_err(|_| HostError::InvalidRequest)?;
    if bytes.len() > MAX_PAIRING_FRAME_BYTES {
        return Err(HostError::PayloadTooLarge);
    }
    channel
        .send_frame_with_timeout(bytes, JOIN_ROUTE_TIMEOUT)
        .await
}
async fn read<T: DeserializeOwned>(channel: &PeerChannel) -> Result<T, HostError> {
    let bytes = channel.read_frame_with_timeout(JOIN_ROUTE_TIMEOUT).await?;
    if bytes.len() > MAX_PAIRING_FRAME_BYTES {
        return Err(HostError::PayloadTooLarge);
    }
    serde_json::from_slice(&bytes).map_err(|_| HostError::InvalidRequest)
}
async fn step<T: Send + 'static>(
    host: &Arc<BetaHost>,
    channel: &Arc<PeerChannel>,
    action: impl FnOnce(&BetaHost, &PeerChannel) -> Result<T, HostError> + Send + 'static,
) -> Result<T, HostError> {
    let host = host.clone();
    let channel = channel.clone();
    tokio::task::spawn_blocking(move || action(&host, &channel))
        .await
        .map_err(|_| HostError::StatePoisoned)?
}
async fn reject(channel: &PeerChannel, error: HostError) -> HostError {
    // Preserve the local cause even if the already-failing connection cannot
    // deliver the safe rejection. The channel has its own finite I/O deadline.
    let _ = send(
        channel,
        &Response::Rejected {
            code: Rejection::of(&error),
        },
    )
    .await;
    error
}
impl BetaHost {
    /// The caller owns listener setup and the initial dial. Applying the signed
    /// Ready receipt saves the dialed address together with the profile membership.
    /// Joining requires the local owner's approval.
    pub async fn join_peer_profile_over_transport(
        self: &Arc<Self>,
        owner: &Session,
        invitation: &PeerInvitation,
        claim_id: Uuid,
        channel: PeerChannel,
    ) -> Result<PeerJoinStatus, HostError> {
        self.join_peer_profile_over_transport_with_candidates(owner, invitation, claim_id, channel, |_| {})
            .await
            .map(|(status, _)| status)
    }

    pub(super) async fn join_peer_profile_over_transport_with_candidates(
        self: &Arc<Self>,
        owner: &Session,
        invitation: &PeerInvitation,
        claim_id: Uuid,
        channel: PeerChannel,
        report: impl Fn(super::PeerPairingStage) + Send + Sync,
    ) -> Result<
        (
            PeerJoinStatus,
            Option<super::service::PeerServiceNegotiation>,
        ),
        HostError,
    > {
        if channel.binding_pin(self)?
            != PeerPin::from_sha256(&invitation.offer.issuer.fingerprint_sha256)?
        {
            // Even a valid TLS channel may belong to a different invitation.
            // Do this before serializing or sending the one-use secret.
            return Err(HostError::PeerPinMismatch);
        }
        let expected_peer = invitation.offer.issuer.device_id;
        let channel = Arc::new(channel);
        let owner = owner.clone();
        let invitation = invitation.clone();
        // One deadline for both network phases. Do not abandon the blocking
        // Ready transaction on timeout: only its result can decide whether a
        // retry may send another Claim or must resume an existing membership.
        let deadline = tokio::time::Instant::now() + JOIN_ROUTE_TIMEOUT;
        let (ready, alias) = tokio::time::timeout_at(deadline, async {
            let claim = step(self, &channel, move |host, channel| {
                channel.binding_pin(host)?;
                host.prepare_peer_join(&owner, &invitation, claim_id)
            })
            .await?;
            report(super::PeerPairingStage::Claim);
            send(&channel, &Request::Claim { claim }).await?;
            let receipt = match read(&channel).await? {
                Response::Claimed { receipt } => receipt,
                Response::Rejected { code } => return Err(code.error()),
                Response::Ready { .. } => return Err(HostError::InvalidRequest),
            };
            let confirmation = step(self, &channel, move |host, channel| {
                host.accept_peer_claim_verified(channel, &receipt)
            })
            .await?;
            report(super::PeerPairingStage::Confirm);
            send(
                &channel,
                &Request::Confirm {
                    confirmation,
                    alias: channel.signed_alias(),
                },
            )
            .await?;
            match read(&channel).await? {
                Response::Ready { receipt, alias } => Ok((receipt, alias)),
                Response::Rejected { code } => Err(code.error()),
                Response::Claimed { .. } => Err(HostError::InvalidRequest),
            }
        })
        .await
        .map_err(|_| HostError::PeerTimeout)??;
        let acknowledgement = ready.acknowledgement()?;
        report(super::PeerPairingStage::Saving);
        let status = step(self, &channel, move |host, channel| {
            let status = host.finish_peer_join_verified(channel, &ready)?;
            host.observe_join_alias(channel, &status, alias.as_ref());
            Ok(status)
        })
        .await?;
        // After the commit, a lost acknowledgement is not a failed dial. Do
        // not run the whole join again against another candidate in this case.
        report(super::PeerPairingStage::Saved);
        let confirmation_error = |error| match error {
            HostError::PeerTransportUnavailable | HostError::PeerTimeout => {
                HostError::PeerJoinConfirmationLost
            }
            other => other,
        };
        let negotiation = tokio::time::timeout_at(deadline, async {
            send(&channel, &Request::Finished { acknowledgement }).await?;
            super::service::read_join_service_ack(&channel, expected_peer).await
        })
        .await
        .map_err(|_| HostError::PeerJoinConfirmationLost)?
        .map_err(confirmation_error)?;
        Ok((status, negotiation))
    }

    /// Handle one join exchange. Only the invitation claim endpoint is exposed
    /// here; an unknown TLS key cannot query profiles or invoke business IPC.
    pub async fn accept_peer_join_over_transport(
        self: &Arc<Self>,
        channel: PeerChannel,
    ) -> Result<PeerJoinStatus, HostError> {
        self.accept_peer_join_with_routes(channel, None).await
    }

    pub(super) async fn accept_peer_join_with_routes(
        self: &Arc<Self>,
        channel: PeerChannel,
        routes: Option<super::service::JoinRoutes>,
    ) -> Result<PeerJoinStatus, HostError> {
        channel.binding_pin(self)?;
        let channel = Arc::new(channel);
        let claim = match read(&channel).await? {
            Request::Claim { claim } => claim,
            Request::Confirm { .. } | Request::Finished { .. } => {
                return Err(reject(&channel, HostError::InvalidRequest).await);
            }
        };
        if routes
            .as_ref()
            .is_some_and(|hints| hints.device != claim.joiner_device_id)
        {
            return Err(reject(&channel, HostError::PeerMembershipDenied).await);
        }
        let receipt = match step(self, &channel, move |host, channel| {
            host.claim_peer_invitation_verified(channel, &claim)
        })
        .await
        {
            Ok(receipt) => receipt,
            Err(error) => return Err(reject(&channel, error).await),
        };
        let claim_id = receipt.evidence.claim_id;
        send(&channel, &Response::Claimed { receipt }).await?;
        let (confirmation, alias) = match read(&channel).await? {
            Request::Confirm {
                confirmation,
                alias,
            } => (confirmation, alias),
            Request::Claim { .. } | Request::Finished { .. } => {
                return Err(reject(&channel, HostError::InvalidRequest).await);
            }
        };
        if confirmation.claim_id != claim_id {
            return Err(reject(&channel, HostError::PeerMembershipConflict).await);
        }
        let ready = match step(self, &channel, move |host, channel| {
            host.confirm_peer_join_with_routes(channel, &confirmation, routes.as_ref())
        })
        .await
        {
            Ok(ready) => ready,
            Err(error) => return Err(reject(&channel, error).await),
        };
        send(
            &channel,
            &Response::Ready {
                receipt: ready,
                alias: channel.signed_alias(),
            },
        )
        .await?;
        let acknowledgement = match read(&channel).await? {
            Request::Finished { acknowledgement } => acknowledgement,
            Request::Claim { .. } | Request::Confirm { .. } => {
                return Err(reject(&channel, HostError::InvalidRequest).await);
            }
        };
        if acknowledgement.claim_id != claim_id {
            return Err(reject(&channel, HostError::PeerMembershipConflict).await);
        }
        let status = match step(self, &channel, move |host, channel| {
            let status = host.acknowledge_peer_ready_verified(channel, &acknowledgement)?;
            host.observe_join_alias(channel, &status, alias.as_ref());
            Ok(status)
        })
        .await
        {
            Ok(status) => status,
            Err(error) => return Err(reject(&channel, error).await),
        };
        super::service::send_join_service_ack(&channel, status.issuer_device_id).await?;
        Ok(status)
    }
}

#[cfg(test)]
#[path = "pairing_tests.rs"]
mod tests;
