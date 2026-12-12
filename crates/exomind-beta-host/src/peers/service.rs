//! Bounded service selection on the same pinned TLS endpoint. Selection is not
//! authentication: joins still require the signed one-use invitation, and all
//! other services seal their profile scope before reading further input.
use super::authorization::PairingVersion;
use super::transport::PeerServiceVersion;
use super::{
    OriginalTransferOptions, OriginalTransferResult, PeerCancellation, PeerChannel, PeerJoinState,
    PeerJoinStatus, PeerPin, PeerSyncOptions, PeerSyncResult, membership_store, network_store,
};
use crate::{BetaHost, HostError, Session};
use exomind_core::{DeviceId, ProfileId};
use serde::{Deserialize, Serialize};
use std::{
    net::{IpAddr, SocketAddr},
    sync::Arc,
    time::Duration,
};
use uuid::Uuid;
const PROTOCOL_V1: &str = "exomind-peer-service/1";
const PROTOCOL_V2: &str = "exomind-peer-service/2";
const MAX_SERVICE_FRAME_BYTES: usize = 1024;
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PeerServiceKind {
    Join,
    Sync,
    Probe,
    Originals,
    /// Hand one signed invitation to the exact device it names. Delivery only:
    /// no membership, route, grant or profile fact is written on either side.
    Invite,
    /// Answer who is listening at this address, for a user who typed it in.
    ///
    /// Broadcast discovery only reaches one link, so a device behind a VPN or an
    /// overlay never hears it; dialing the address works, but an invitation
    /// needs a device id that an unpaired caller cannot otherwise learn. This
    /// is the smallest answer that makes a typed address usable: identity only,
    /// no profile, no membership, and nothing written on either side.
    Greet,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct HeaderV1 {
    protocol: String,
    service: PeerServiceKind,
    profile_id: Option<ProfileId>,
    device_id: DeviceId,
    target_device: Option<DeviceId>,
    listen_port: u16,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    alias: Option<serde_json::Value>,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct HeaderV2 {
    protocol: String,
    service: PeerServiceKind,
    profile_id: Option<ProfileId>,
    device_id: DeviceId,
    target_device: Option<DeviceId>,
    listen_port: u16,
    candidates: Vec<SocketAddr>,
}
struct DecodedHeader {
    service: PeerServiceKind,
    profile_id: Option<ProfileId>,
    device_id: DeviceId,
    target_device: Option<DeviceId>,
    listen_port: u16,
    version: PeerServiceVersion,
    candidates: Vec<SocketAddr>,
    alias: Option<serde_json::Value>,
}
pub(super) struct JoinRoutes {
    pub device: DeviceId,
    pub candidates: Vec<SocketAddr>,
    pub cancel: Option<PeerCancellation>,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct JoinAckV2 {
    protocol: String,
    service: PeerServiceKind,
    device_id: DeviceId,
    candidates: Vec<SocketAddr>,
}
pub(super) struct PeerServiceNegotiation {
    pub(super) peer_device_id: DeviceId,
    pub(super) candidates: Vec<SocketAddr>,
}
fn merge_route_endpoints(
    old: &[SocketAddr],
    candidates: &[SocketAddr],
    successful_endpoint: Option<SocketAddr>,
) -> Result<Vec<SocketAddr>, HostError> {
    let local_ips = if_addrs::get_if_addrs()
        .unwrap_or_default()
        .into_iter()
        .map(|interface| interface.ip())
        .collect::<Vec<_>>();
    merge_route_endpoints_with_local_ips(old, candidates, successful_endpoint, &local_ips)
}
fn merge_route_endpoints_with_local_ips(
    old: &[SocketAddr],
    candidates: &[SocketAddr],
    successful_endpoint: Option<SocketAddr>,
    local_ips: &[IpAddr],
) -> Result<Vec<SocketAddr>, HostError> {
    let canonical = |address: SocketAddr| {
        super::transport::validate_service_candidates(&[address])
            .ok()
            .and_then(|values| values.first().copied())
    };
    let allowed = |address: SocketAddr| {
        super::network::is_shareable_endpoint(address) && !local_ips.contains(&address.ip())
    };
    // Previously authenticated routes stay available as fallbacks, but only
    // when the cached address itself is still valid to persist. Loopback,
    // link-local, unspecified, multicast/broadcast, zero-port and local-self
    // routes must never survive a merge, even when they arrived via the legacy
    // cache rather than a fresh candidate list.
    let mut seen_old = std::collections::HashSet::new();
    let old = old
        .iter()
        .filter_map(|address| canonical(*address))
        .filter(|address| allowed(*address))
        .filter(|address| seen_old.insert(*address))
        .collect::<Vec<_>>();
    let candidates = candidates
        .iter()
        .filter_map(|address| canonical(*address))
        .filter(|address| allowed(*address))
        .collect::<Vec<_>>();
    let mut endpoints = Vec::with_capacity(network_store::MAX_ROUTE_ENDPOINTS);
    // A successful endpoint earns placement only when it is itself shareable
    // and not local-self; an observed inbound source can otherwise smuggle a
    // loopback/link-local/broadcast address past the candidate hygiene.
    let successful_endpoint = successful_endpoint
        .and_then(canonical)
        .filter(|endpoint| allowed(*endpoint));
    if let Some(endpoint) = successful_endpoint {
        network_store::validate_endpoints(&[endpoint])?;
        endpoints.push(endpoint);
    } else if let Some(preferred) = old.first() {
        // Retain the previous preferred route, while leaving space for newly
        // authenticated addresses when the old cache is already full.
        endpoints.push(*preferred);
    }
    for candidate in &candidates {
        if endpoints.len() == network_store::MAX_ROUTE_ENDPOINTS {
            break;
        }
        if !old.contains(candidate) && !endpoints.contains(candidate) {
            endpoints.push(*candidate);
        }
    }
    for previous in old {
        if endpoints.len() == network_store::MAX_ROUTE_ENDPOINTS {
            break;
        }
        if !endpoints.contains(&previous) {
            endpoints.push(previous);
        }
    }
    Ok(endpoints)
}

/// Merge addresses inside the caller's transaction after it qualifies the
/// current membership. The caller also reconciles the topology before commit.
pub(super) fn merge_peer_route_in_tx(
    tx: &rusqlite::Transaction<'_>,
    profile: ProfileId,
    device: DeviceId,
    candidates: &[SocketAddr],
    successful_endpoint: Option<SocketAddr>,
) -> Result<bool, HostError> {
    let old = network_store::routes(tx)?
        .into_iter()
        .find(|route| route.profile == profile && route.device == device)
        .map(|route| route.endpoints)
        .unwrap_or_default();
    let endpoints = merge_route_endpoints(&old, candidates, successful_endpoint)?;
    if endpoints.is_empty() {
        return Ok(false);
    }
    if endpoints != old {
        let route = network_store::Route {
            profile,
            device,
            endpoints,
        };
        network_store::save_route(tx, &route)?;
    }
    Ok(true)
}

fn decode_header(bytes: &[u8], negotiated: PeerServiceVersion) -> Result<DecodedHeader, HostError> {
    let value: serde_json::Value =
        serde_json::from_slice(bytes).map_err(|_| HostError::InvalidRequest)?;
    match value.get("protocol").and_then(serde_json::Value::as_str) {
        Some(PROTOCOL_V1) => {
            let header: HeaderV1 =
                serde_json::from_slice(bytes).map_err(|_| HostError::InvalidRequest)?;
            Ok(DecodedHeader {
                service: header.service,
                profile_id: header.profile_id,
                device_id: header.device_id,
                target_device: header.target_device,
                listen_port: header.listen_port,
                version: PeerServiceVersion::V1,
                candidates: vec![],
                alias: header.alias,
            })
        }
        Some(PROTOCOL_V2) if negotiated == PeerServiceVersion::V2 => {
            let header: HeaderV2 =
                serde_json::from_slice(bytes).map_err(|_| HostError::InvalidRequest)?;
            // V2 exists to carry candidate addresses for a pre-membership
            // service. Only Join and Invite run before membership exists.
            if !matches!(
                header.service,
                PeerServiceKind::Join | PeerServiceKind::Invite
            ) {
                return Err(HostError::PeerProtocolMismatch);
            }
            let candidates = super::transport::validate_service_candidates(&header.candidates)?;
            Ok(DecodedHeader {
                service: header.service,
                profile_id: header.profile_id,
                device_id: header.device_id,
                target_device: header.target_device,
                listen_port: header.listen_port,
                version: PeerServiceVersion::V2,
                candidates,
                alias: None,
            })
        }
        Some(PROTOCOL_V2) => Err(HostError::PeerProtocolMismatch),
        _ => Err(HostError::PeerProtocolMismatch),
    }
}
pub(super) async fn send_join_service_ack(
    channel: &PeerChannel,
    device_id: DeviceId,
) -> Result<(), HostError> {
    if !channel.service_v2_join() {
        return Ok(());
    }
    let candidates = super::transport::local_service_candidates(&channel.listener_candidates());
    let bytes = serde_json::to_vec(&JoinAckV2 {
        protocol: PROTOCOL_V2.into(),
        service: PeerServiceKind::Join,
        device_id,
        candidates,
    })
    .map_err(|_| HostError::InvalidRequest)?;
    if bytes.len() > MAX_SERVICE_FRAME_BYTES {
        return Err(HostError::PayloadTooLarge);
    }
    channel
        .send_frame_with_timeout(bytes, super::pairing::JOIN_ROUTE_TIMEOUT)
        .await
}
pub(super) async fn read_join_service_ack(
    channel: &PeerChannel,
    expected_peer: DeviceId,
) -> Result<Option<PeerServiceNegotiation>, HostError> {
    if !channel.service_v2_join() {
        return Ok(None);
    }
    let bytes = channel
        .read_frame_with_timeout(super::pairing::JOIN_ROUTE_TIMEOUT)
        .await?;
    if bytes.len() > MAX_SERVICE_FRAME_BYTES {
        return Err(HostError::PayloadTooLarge);
    }
    let ack: JoinAckV2 = serde_json::from_slice(&bytes).map_err(|_| HostError::InvalidRequest)?;
    if ack.protocol != PROTOCOL_V2
        || ack.service != PeerServiceKind::Join
        || ack.device_id != expected_peer
    {
        return Err(HostError::PeerMembershipDenied);
    }
    let candidates = super::transport::validate_service_candidates(&ack.candidates)?;
    Ok(Some(PeerServiceNegotiation {
        peer_device_id: ack.device_id,
        candidates,
    }))
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PeerProbe {
    pub schema: i64,
    pub runtime_id: Uuid,
    pub profile_id: ProfileId,
    pub device_id: DeviceId,
    pub origin: Option<exomind_core::OriginIdentity>,
    pub head: Option<exomind_core::OriginCursor>,
    #[serde(default)]
    pub history_fingerprint: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    alias: Option<serde_json::Value>,
}
pub enum PeerServiceOutcome {
    Joined(PeerJoinStatus),
    Synchronized {
        profile_id: ProfileId,
        device_id: DeviceId,
        member_generation: u64,
        result: PeerSyncResult,
    },
    Probed {
        profile_id: ProfileId,
        device_id: DeviceId,
    },
    OriginalTransferred {
        profile_id: ProfileId,
        device_id: DeviceId,
        result: OriginalTransferResult,
    },
    /// The answering side of a greeting: this device named itself and wrote
    /// nothing else.
    Greeted {
        device_id: DeviceId,
    },
    /// One signed invitation arrived for this device. Nothing was authorized.
    InvitationReceived,
}
/// The answer to a typed address: identity only, so the caller can address an
/// invitation. It carries no profile, because the caller may not share one yet.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PeerGreeting {
    pub schema: i64,
    pub runtime_id: Uuid,
    pub device_id: DeviceId,
    pub fingerprint_sha256: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub effective_alias: Option<String>,
    pub service_version: String,
    /// The answering listener's own port, so a caller that reached it through a
    /// forwarded or proxied address learns the port its invitation must target.
    pub listen_port: u16,
}
pub(super) fn ephemeral_greeting() -> Result<Vec<u8>, HostError> {
    serde_json::to_vec(&HeaderV1 {
        protocol: PROTOCOL_V1.into(),
        service: PeerServiceKind::Greet,
        profile_id: None,
        device_id: DeviceId::new(),
        target_device: None,
        listen_port: 0,
        alias: None,
    })
    .map_err(|_| HostError::InvalidRequest)
}

pub(super) fn decode_greeting(
    bytes: &[u8],
    pin: PeerPin,
    names_supported: bool,
) -> Result<PeerGreeting, HostError> {
    if bytes.len() > MAX_SERVICE_FRAME_BYTES {
        return Err(HostError::PayloadTooLarge);
    }
    let mut greeting: PeerGreeting =
        serde_json::from_slice(bytes).map_err(|_| HostError::PeerProtocolMismatch)?;
    if greeting.fingerprint_sha256 != pin.as_sha256() {
        return Err(HostError::PeerPinMismatch);
    }
    greeting.effective_alias = greeting
        .effective_alias
        .filter(|_| names_supported)
        .and_then(|name| super::network_management::normalize_environment_alias(&name).ok());
    Ok(greeting)
}

fn canonical_ip(ip: IpAddr) -> IpAddr {
    match ip {
        IpAddr::V6(ip) => ip
            .to_ipv4_mapped()
            .map(IpAddr::V4)
            .unwrap_or(IpAddr::V6(ip)),
        other => other,
    }
}
impl BetaHost {
    pub(super) fn save_authenticated_peer_routes(
        &self,
        owner: &Session,
        profile: ProfileId,
        device: DeviceId,
        pin: PeerPin,
        pairing: PairingVersion,
        candidates: &[SocketAddr],
        successful_endpoint: Option<SocketAddr>,
        network_cancel: Option<&PeerCancellation>,
    ) -> Result<bool, HostError> {
        if device == self.device_id {
            return Err(HostError::PeerMembershipDenied);
        }
        let candidates = super::transport::validate_service_candidates(candidates)?;
        let mut state = self.active_state()?;
        self.owner(owner)?;
        if network_cancel.is_some_and(PeerCancellation::is_cancelled) {
            return Err(HostError::PeerCancelled);
        }
        let db = &mut state
            .resources
            .as_mut()
            .ok_or(HostError::Stopped)?
            .persistence
            .auth;
        let tx = membership_store::transaction(db)?;
        let ready = |device| {
            membership_store::member(&tx, profile, device)?
                .filter(|member| {
                    !member.record.revoked && member.record.state == PeerJoinState::Ready
                })
                .ok_or(HostError::PeerMemberGenerationStale)
        };
        let local = ready(self.device_id)?;
        let remote = ready(device)?;
        if remote.record.pin != pin.as_sha256() {
            return Err(HostError::PeerMemberPinMismatch);
        }
        if PairingVersion::from_members(&local, &remote) != pairing {
            return Err(HostError::PeerMemberGenerationStale);
        }
        if !merge_peer_route_in_tx(&tx, profile, device, &candidates, successful_endpoint)? {
            return Ok(false);
        }
        super::connection_store::reconcile_current_topology_in_tx(
            &tx,
            self.device_id,
            self.clock.sample()?.wall_ms,
        )?;
        tx.commit().map_err(|_| HostError::PeerSyncUnavailable)?;
        Ok(true)
    }

    pub(super) fn save_peer_route_for_pairing(
        &self,
        owner: &Session,
        profile: ProfileId,
        device: DeviceId,
        pin: PeerPin,
        pairing: PairingVersion,
        address: SocketAddr,
        cancel: &PeerCancellation,
    ) -> Result<(), HostError> {
        let saved = self.save_authenticated_peer_routes(
            owner,
            profile,
            device,
            pin,
            pairing,
            &[],
            Some(address),
            Some(cancel),
        )?;
        if !saved && super::network::is_shareable_endpoint(address) {
            return Err(HostError::PeerRouteMissing);
        }
        Ok(())
    }
    fn save_observed_peer_route(
        &self,
        owner: &Session,
        profile: ProfileId,
        device: DeviceId,
        ip: IpAddr,
        port: u16,
        pairing: PairingVersion,
        pin: PeerPin,
        network_cancel: Option<&PeerCancellation>,
    ) -> Result<(), HostError> {
        if !super::network::is_shareable_endpoint(SocketAddr::new(ip, port)) {
            return Ok(());
        }
        self.save_authenticated_peer_routes(
            owner,
            profile,
            device,
            pin,
            pairing,
            // A proxy's observed source may not accept connections in reverse.
            // Retain it as a fallback, never as a successful outbound dial.
            &[SocketAddr::new(ip, port)],
            None,
            network_cancel,
        )?;
        Ok(())
    }
    pub async fn select_peer_service(
        &self,
        owner: &Session,
        channel: &PeerChannel,
        service: PeerServiceKind,
        profile: Option<ProfileId>,
        target: Option<DeviceId>,
        listen_port: u16,
    ) -> Result<(), HostError> {
        self.select_peer_service_with_candidates(
            owner,
            channel,
            service,
            profile,
            target,
            listen_port,
            &[],
        )
        .await
    }
    /// Ask the device at a typed address who it is.
    ///
    /// The user supplies the address, so there is no key to pin to yet; the
    /// answer's fingerprint is what lets the next step address an invitation to
    /// the device that actually answered. No profile, membership or route is
    /// written on either side — a greeting is a question, not a pairing.
    pub async fn greet_peer_at(
        self: &Arc<Self>,
        owner: &Session,
        address: SocketAddr,
        cancel: PeerCancellation,
    ) -> Result<PeerGreeting, HostError> {
        self.qualify_transport(owner)?;
        let options = super::PeerTransportOptions {
            handshake_timeout: Duration::from_secs(8),
            channel_lifetime: Duration::from_secs(20),
        };
        let channel = self
            .connect_peer_transport_unpinned(owner, address, options, cancel)
            .await?;
        self.greet_over_transport(owner, &channel).await
    }

    pub(super) async fn greet_over_transport(
        &self,
        owner: &Session,
        channel: &PeerChannel,
    ) -> Result<PeerGreeting, HostError> {
        self.select_peer_service(owner, channel, PeerServiceKind::Greet, None, None, 0)
            .await?;
        let bytes = channel.read_frame().await?;
        decode_greeting(
            &bytes,
            channel.binding_pin(self)?,
            channel.supports_signed_alias(),
        )
    }

    pub(super) async fn select_peer_service_with_candidates(
        &self,
        owner: &Session,
        channel: &PeerChannel,
        service: PeerServiceKind,
        profile: Option<ProfileId>,
        target: Option<DeviceId>,
        listen_port: u16,
        candidates: &[SocketAddr],
    ) -> Result<(), HostError> {
        self.qualify_transport(owner)?;
        channel.binding_pin(self)?;
        match service {
            PeerServiceKind::Join => {
                if profile.is_some() || target.is_some() {
                    return Err(HostError::InvalidRequest);
                }
            }
            // A delivery is addressed to a device, not authorized by a profile:
            // the recipient has no membership yet, which is the whole point.
            PeerServiceKind::Invite => {
                if profile.is_some() || target.is_none() {
                    return Err(HostError::InvalidRequest);
                }
            }
            // A greeting is exactly the case where no profile or membership
            // exists yet, so neither may be required of the caller.
            PeerServiceKind::Greet => {
                if profile.is_some() || target.is_some() {
                    return Err(HostError::InvalidRequest);
                }
            }
            _ => {
                self.peer_profile_scope(
                    channel,
                    profile.ok_or(HostError::InvalidRequest)?,
                    target.ok_or(HostError::InvalidRequest)?,
                )?;
            }
        }
        let use_v2_join =
            service == PeerServiceKind::Join && channel.service_version() == PeerServiceVersion::V2;
        let bytes = if use_v2_join {
            let candidates = if candidates.is_empty() {
                self.active_peer_listener_candidates()
            } else {
                super::transport::local_service_candidates(candidates)
            };
            let candidates = super::transport::validate_service_candidates(&candidates)?;
            serde_json::to_vec(&HeaderV2 {
                protocol: PROTOCOL_V2.into(),
                service,
                profile_id: profile,
                device_id: self.device_id,
                target_device: target,
                listen_port,
                candidates,
            })
            .map_err(|_| HostError::InvalidRequest)?
        } else {
            let mut header = HeaderV1 {
                protocol: PROTOCOL_V1.into(),
                service,
                profile_id: profile,
                device_id: self.device_id,
                target_device: target,
                listen_port,
                alias: if service == PeerServiceKind::Probe {
                    channel.signed_alias()
                } else {
                    None
                },
            };
            let bytes = serde_json::to_vec(&header).map_err(|_| HostError::InvalidRequest)?;
            if bytes.len() > MAX_SERVICE_FRAME_BYTES && header.alias.is_some() {
                header.alias = None;
                serde_json::to_vec(&header).map_err(|_| HostError::InvalidRequest)?
            } else {
                bytes
            }
        };
        if bytes.len() > MAX_SERVICE_FRAME_BYTES {
            return Err(HostError::PayloadTooLarge);
        }
        channel.send_frame(bytes).await?;
        if use_v2_join {
            channel.mark_service_v2_join();
        }
        Ok(())
    }
    pub async fn accept_peer_service(
        self: &Arc<Self>,
        owner: &Session,
        channel: PeerChannel,
    ) -> Result<PeerServiceOutcome, HostError> {
        self.accept_peer_service_owned(owner, channel, None).await
    }
    /// The network controller supplies only its own generation's completion
    /// scope. Public/manual serving retains the original untracked behavior.
    pub(super) async fn accept_peer_service_owned(
        self: &Arc<Self>,
        owner: &Session,
        channel: PeerChannel,
        completion: Option<Arc<super::original_transfer::TransferCompletion>>,
    ) -> Result<PeerServiceOutcome, HostError> {
        self.accept_peer_service_owned_scoped(owner, channel, completion, None)
            .await
    }
    pub(super) async fn accept_peer_service_owned_scoped(
        self: &Arc<Self>,
        owner: &Session,
        channel: PeerChannel,
        completion: Option<Arc<super::original_transfer::TransferCompletion>>,
        network_cancel: Option<PeerCancellation>,
    ) -> Result<PeerServiceOutcome, HostError> {
        self.qualify_transport(owner)?;
        let authenticated_pin = channel.binding_pin(self)?;
        let observed = canonical_ip(channel.remote_address().ip());
        let bytes = channel.read_frame().await?;
        if bytes.len() > MAX_SERVICE_FRAME_BYTES {
            return Err(HostError::PayloadTooLarge);
        }
        let header = decode_header(&bytes, channel.service_version())?;
        if header.alias.is_some()
            && (!channel.supports_signed_alias() || header.service != PeerServiceKind::Probe)
        {
            return Err(HostError::PeerProtocolMismatch);
        }
        if header.version == PeerServiceVersion::V2 {
            channel.mark_service_v2_join();
        }
        match header.service {
            PeerServiceKind::Join => {
                if header.profile_id.is_some() || header.target_device.is_some() {
                    return Err(HostError::InvalidRequest);
                }
                let mut candidates = header.candidates;
                let source = SocketAddr::new(observed, header.listen_port);
                if super::network::is_shareable_endpoint(source) && !candidates.contains(&source) {
                    candidates.insert(0, source);
                }
                let routes = JoinRoutes {
                    device: header.device_id,
                    candidates,
                    cancel: network_cancel,
                };
                let status = self
                    .accept_peer_join_with_routes(channel, Some(routes))
                    .await?;
                Ok(PeerServiceOutcome::Joined(status))
            }
            PeerServiceKind::Invite => {
                // `target_device` is a delivery address, not a profile scope:
                // the recipient has no membership yet, so there is nothing to
                // qualify beyond the pinned channel itself.
                if header.target_device != Some(self.device_id) || header.profile_id.is_some() {
                    return Err(HostError::PeerMembershipDenied);
                }
                self.accept_invitation_delivery_over_transport(owner, &channel, authenticated_pin)
                    .await?;
                Ok(PeerServiceOutcome::InvitationReceived)
            }
            PeerServiceKind::Greet => {
                // A greeting answers before any membership exists, so there is
                // no profile to scope and no `target_device` to match: the
                // caller is asking who is here, not addressing an owner. It
                // still proves the answer comes from the key the TLS channel
                // just presented, because that is the only identity claim the
                // caller can check.
                if header.profile_id.is_some() || header.target_device.is_some() {
                    return Err(HostError::InvalidRequest);
                }
                let identity = self.transport_identity(owner)?;
                let greeting = PeerGreeting {
                    schema: exomind_core::CORE_SCHEMA_VERSION,
                    runtime_id: self.runtime_id,
                    device_id: self.device_id,
                    fingerprint_sha256: identity.info.fingerprint_sha256.clone(),
                    effective_alias: if channel.supports_signed_alias() {
                        self.environment_alias(owner)
                            .ok()
                            .map(|view| view.effective_alias)
                    } else {
                        None
                    },
                    service_version: match channel.service_version() {
                        PeerServiceVersion::V1 => "v1".to_string(),
                        PeerServiceVersion::V2 => "v2".to_string(),
                    },
                    listen_port: channel.listener_port().unwrap_or_default(),
                };
                channel
                    .send_frame(
                        serde_json::to_vec(&greeting).map_err(|_| HostError::InvalidRequest)?,
                    )
                    .await?;
                Ok(PeerServiceOutcome::Greeted {
                    device_id: self.device_id,
                })
            }
            PeerServiceKind::Sync | PeerServiceKind::Probe | PeerServiceKind::Originals => {
                if header.target_device != Some(self.device_id) {
                    return Err(HostError::PeerMembershipDenied);
                }
                let profile = header.profile_id.ok_or(HostError::InvalidRequest)?;
                let scope = self.peer_profile_scope(&channel, profile, header.device_id)?;
                let pairing = scope.pairing_version();
                if matches!(header.service, PeerServiceKind::Originals) {
                    let result = match completion {
                        Some(completion) => {
                            self.serve_peer_original_owned(
                                channel,
                                scope,
                                OriginalTransferOptions::default(),
                                Some(completion),
                            )
                            .await?
                        }
                        None => {
                            self.serve_peer_original_over_transport(
                                channel,
                                scope,
                                OriginalTransferOptions::default(),
                            )
                            .await?
                        }
                    };
                    self.save_observed_peer_route(
                        owner,
                        profile,
                        header.device_id,
                        observed,
                        header.listen_port,
                        pairing,
                        authenticated_pin,
                        network_cancel.as_ref(),
                    )?;
                    return Ok(PeerServiceOutcome::OriginalTransferred {
                        profile_id: profile,
                        device_id: header.device_id,
                        result,
                    });
                }
                let permissions = self.peer_sync_permissions(&channel, &scope)?;
                if matches!(header.service, PeerServiceKind::Probe) {
                    let source = if permissions.send {
                        Some(self.peer_history_probe(&channel, &scope)?)
                    } else {
                        None
                    };
                    let response = PeerProbe {
                        schema: exomind_core::CORE_SCHEMA_VERSION,
                        runtime_id: self.runtime_id,
                        profile_id: profile,
                        device_id: self.device_id,
                        origin: source.as_ref().map(|s| s.0.clone()),
                        head: source.as_ref().map(|s| s.1.clone()),
                        history_fingerprint: source.map(|s| s.2),
                        alias: channel.signed_alias(),
                    };
                    channel
                        .send_frame(
                            serde_json::to_vec(&response).map_err(|_| HostError::InvalidRequest)?,
                        )
                        .await?;
                    self.peer_sync_permissions(&channel, &scope)?;
                    self.confirm_channel_alias(&channel, &scope, header.alias.as_ref());
                    self.save_observed_peer_route(
                        owner,
                        profile,
                        header.device_id,
                        observed,
                        header.listen_port,
                        pairing,
                        authenticated_pin,
                        network_cancel.as_ref(),
                    )?;
                    Ok(PeerServiceOutcome::Probed {
                        profile_id: profile,
                        device_id: header.device_id,
                    })
                } else {
                    let result = self
                        .accept_peer_profile_sync_scoped(
                            channel,
                            PeerSyncOptions::default(),
                            Some(scope),
                        )
                        .await?;
                    if header.listen_port != 0 {
                        self.save_observed_peer_route(
                            owner,
                            profile,
                            header.device_id,
                            observed,
                            header.listen_port,
                            pairing,
                            authenticated_pin,
                            network_cancel.as_ref(),
                        )?;
                    }
                    Ok(PeerServiceOutcome::Synchronized {
                        profile_id: profile,
                        device_id: header.device_id,
                        member_generation: result.peer_member_generation,
                        result,
                    })
                }
            }
        }
    }
    pub async fn probe_peer_over_transport(
        &self,
        owner: &Session,
        profile: ProfileId,
        peer: DeviceId,
        channel: PeerChannel,
        listen_port: u16,
    ) -> Result<PeerProbe, HostError> {
        let scope = self.peer_profile_scope(&channel, profile, peer)?;
        self.select_peer_service(
            owner,
            &channel,
            PeerServiceKind::Probe,
            Some(profile),
            Some(peer),
            listen_port,
        )
        .await?;
        let bytes = channel.read_frame().await?;
        if bytes.len() > 4096 {
            return Err(HostError::PayloadTooLarge);
        }
        self.peer_sync_permissions(&channel, &scope)?;
        let response: PeerProbe =
            serde_json::from_slice(&bytes).map_err(|_| HostError::InvalidRequest)?;
        if response.schema != exomind_core::CORE_SCHEMA_VERSION {
            return Err(HostError::PeerProtocolMismatch);
        }
        if response.profile_id != profile
            || response.device_id != peer
            || response.origin.is_some() != response.head.is_some()
        {
            return Err(HostError::PeerMembershipDenied);
        }
        if response.history_fingerprint.as_ref().is_some_and(|v| {
            v.len() != 64
                || !v
                    .bytes()
                    .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        }) {
            return Err(HostError::InvalidRequest);
        }
        if let Some(origin) = &response.origin {
            if origin.profile_id != profile
                || origin.device_id != peer
                || origin.restoration_epoch.is_nil()
            {
                return Err(HostError::PeerMembershipDenied);
            }
        }
        self.confirm_channel_alias(&channel, &scope, response.alias.as_ref());
        Ok(response)
    }
}
#[cfg(test)]
#[path = "service_route_tests.rs"]
mod route_tests;

#[cfg(test)]
#[path = "greeting_tests.rs"]
mod greeting_tests;
