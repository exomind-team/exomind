//! Main-window owner management. Invitation secrets stay out of logs and URLs.
use super::{Failure, NativeState, trusted_window, work};
use exomind_beta_host::{
    EnvironmentAliasView, HostError, NearbyPeerCandidate, NetworkScanResult,
    OriginalTransferResult, PEER_CORE_SCHEMA, PEER_PROTOCOL, PeerInvitation, PeerMember,
    PeerJoinAction, PeerNetworkStatus, PeerOriginalStatus, PeerPairingProgress, PeerPairingRepair, PeerRouteAction,
    PeerSyncResult, ScanScope,
};
use exomind_core::{DeviceId, OriginalId, ProfileId};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::sync::Arc;
use tauri::{State, WebviewWindow};
use uuid::Uuid;

#[derive(Serialize)]
pub(super) struct OriginalAutoDiagnostics {
    network_enabled: bool,
    policy_enabled: bool,
    max_bytes: u64,
    active_outbound: usize,
    deferred: bool,
    last_error_code: Option<&'static str>,
}

fn invitation(raw: &str) -> Result<PeerInvitation, HostError> {
    if raw.len() > 16384 {
        return Err(HostError::PayloadTooLarge);
    }
    let invite: PeerInvitation =
        serde_json::from_str(raw.trim()).map_err(|_| HostError::InvalidRequest)?;
    invite.verified_offer()?;
    Ok(invite)
}
fn claim(invite: &PeerInvitation, device: DeviceId) -> Uuid {
    let digest = Sha256::digest(
        format!(
            "exomind-native-join/1:{}:{}:{}",
            invite.offer.profile_id, invite.offer.invitation_id, device
        )
        .as_bytes(),
    );
    let mut bytes = [0u8; 16];
    bytes.copy_from_slice(&digest[..16]);
    bytes[6] = (bytes[6] & 15) | 0x80;
    bytes[8] = (bytes[8] & 63) | 0x80;
    Uuid::from_bytes(bytes)
}
fn compatible_offer(schema: u32, protocol: &str) -> bool {
    schema == PEER_CORE_SCHEMA && protocol == PEER_PROTOCOL
}
#[derive(Serialize)]
pub(super) struct InvitationView {
    invitation_text: String,
    invitation_id: Uuid,
    expires_at_ms: i64,
    local_addresses: Vec<String>,
}
#[derive(Serialize)]
pub(super) struct Inspection {
    profile_exists: bool,
    pairing_action: PeerJoinAction,
    preview_revision: String,
    profile_id: ProfileId,
    profile_name: String,
    issuer_device_id: DeviceId,
    #[serde(skip_serializing_if = "Option::is_none")]
    issuer_alias: Option<String>,
    fingerprint_sha256: String,
    expires_at_ms: i64,
    compatible: bool,
    requires_replacement: bool,
    endpoints: Vec<serde_json::Value>,
}
#[derive(Serialize)]
pub(super) struct JoinView {
    profile_id: ProfileId,
    peer_device_id: DeviceId,
    state: &'static str,
}
#[derive(Serialize)]
pub(super) struct JoinCommandFailure {
    code: String,
    message: String,
    endpoints: Vec<serde_json::Value>,
}
fn failure_parts(failure: &Failure) -> (String, String) {
    let value = serde_json::to_value(failure).unwrap_or(serde_json::Value::Null);
    let code = value
        .get("code")
        .and_then(|value| value.as_str())
        .unwrap_or("host_error")
        .to_string();
    let message = value
        .get("message")
        .and_then(|value| value.as_str())
        .unwrap_or("连接失败")
        .to_string();
    (code, message)
}
impl JoinCommandFailure {
    fn from_failure(failure: Failure) -> Self {
        let (code, message) = failure_parts(&failure);
        Self {
            code,
            message,
            endpoints: Vec::new(),
        }
    }
    fn from_host(error: HostError, endpoints: Vec<serde_json::Value>) -> Self {
        let failure = Failure::from(error);
        let (code, message) = failure_parts(&failure);
        Self {
            code,
            message,
            endpoints,
        }
    }
}

fn canonical_ip(ip: std::net::IpAddr) -> std::net::IpAddr {
    match ip {
        std::net::IpAddr::V6(ip) => ip
            .to_ipv4_mapped()
            .map(std::net::IpAddr::V4)
            .unwrap_or(std::net::IpAddr::V6(ip)),
        v4 => v4,
    }
}

fn dial_address_rejection(address: std::net::SocketAddr) -> Option<JoinCommandFailure> {
    let code = match canonical_ip(address.ip()) {
        std::net::IpAddr::V4(ip) => {
            if address.port() == 0 {
                Some("invalid_port")
            } else if ip.is_unspecified() {
                Some("unspecified_address")
            } else if ip.is_multicast() {
                Some("multicast_address")
            } else if ip.is_broadcast() {
                Some("broadcast_address")
            } else if ip.is_loopback() {
                Some("loopback_not_shareable")
            } else if ip.is_link_local() {
                Some("link_local_address")
            } else {
                None
            }
        }
        std::net::IpAddr::V6(ip) => {
            if address.port() == 0 {
                Some("invalid_port")
            } else if ip.is_unspecified() {
                Some("unspecified_address")
            } else if ip.is_multicast() {
                Some("multicast_address")
            } else if ip.is_loopback() {
                Some("loopback_not_shareable")
            } else if ip.is_unicast_link_local() {
                Some("link_local_address")
            } else {
                None
            }
        }
    };
    let code = code?;
    let message = match code {
        "invalid_port" => "连接地址端口不能为 0",
        "unspecified_address" => "连接地址不能为空地址",
        "multicast_address" => "不能使用组播地址",
        "broadcast_address" => "不能使用广播地址",
        "loopback_not_shareable" => "回环地址仅限本机自测，不能作为其他设备的连接地址",
        "link_local_address" => "链路本地地址不能跨网络使用，请填写局域网地址",
        _ => "该地址不能作为安全的连接地址",
    };
    Some(JoinCommandFailure {
        code: code.to_string(),
        message: message.to_string(),
        endpoints: vec![serde_json::json!({
            "endpoint": address.to_string(),
            "disposition": "skipped",
            "elapsed_ms": 0,
            "error_code": code,
        })],
    })
}

#[tauri::command]
pub(super) fn beta_peer_activity(
    window: WebviewWindow,
    state: State<'_, Arc<NativeState>>,
    background: bool,
    low_power: bool,
) -> Result<(), Failure> {
    trusted_window(&window, state.inner())?;
    state.peers.set_activity(background, low_power);
    Ok(())
}

#[tauri::command]
pub(super) async fn beta_peer_request_confirmation(
    window: WebviewWindow,
    state: State<'_, Arc<NativeState>>,
    profile_id: ProfileId,
    peer_device_id: DeviceId,
    pending_revision: String,
    invitation_text: String,
    address: String,
) -> Result<(), Failure> {
    trusted_window(&window, state.inner())?;
    let invite = invitation(&invitation_text)?;
    if invite.offer.profile_id != profile_id || state.closing.load(std::sync::atomic::Ordering::Acquire) {
        return Err(HostError::PeerMembershipConflict.into());
    }
    let address = address.trim().parse().map_err(|_| Failure::from(HostError::InvalidRequest))?;
    state.peers.request_confirmation(&invite, peer_device_id, &pending_revision, address)
        .await.map_err(Failure::from)
}

#[tauri::command]
pub(super) async fn beta_peer_status(
    window: WebviewWindow,
    state: State<'_, Arc<NativeState>>,
    profile_id: ProfileId,
) -> Result<PeerNetworkStatus, Failure> {
    trusted_window(&window, state.inner())?;
    work(state.inner(), move |state| state.peers.status(profile_id)).await
}
#[tauri::command]
pub(super) async fn beta_peer_nearby_candidates(
    window: WebviewWindow,
    state: State<'_, Arc<NativeState>>,
) -> Result<Vec<NearbyPeerCandidate>, Failure> {
    trusted_window(&window, state.inner())?;
    work(state.inner(), |state| state.peers.nearby_candidates()).await
}

#[tauri::command]
pub(super) async fn beta_peer_network_enabled(
    window: WebviewWindow,
    state: State<'_, Arc<NativeState>>,
) -> Result<bool, Failure> {
    trusted_window(&window, state.inner())?;
    work(state.inner(), |state| state.peers.network_enabled()).await
}

#[tauri::command]
pub(super) async fn beta_peer_get_environment_alias(
    window: WebviewWindow,
    state: State<'_, Arc<NativeState>>,
) -> Result<EnvironmentAliasView, Failure> {
    trusted_window(&window, state.inner())?;
    work(state.inner(), |state| {
        state.host.environment_alias(&state.owner)
    })
    .await
}

#[tauri::command]
pub(super) async fn beta_peer_set_environment_alias(
    window: WebviewWindow,
    state: State<'_, Arc<NativeState>>,
    alias: Option<String>,
) -> Result<EnvironmentAliasView, Failure> {
    trusted_window(&window, state.inner())?;
    if state
        .closing
        .load(std::sync::atomic::Ordering::Acquire)
    {
        return Err(HostError::Stopped.into());
    }
    if alias.as_ref().is_some_and(|value| value.len() > 1024) {
        return Err(HostError::PayloadTooLarge.into());
    }
    work(state.inner(), move |state| {
        state.host.set_environment_alias(&state.owner, alias)
    })
    .await
}

#[tauri::command]
pub(super) async fn beta_peer_scan_scopes(
    window: WebviewWindow,
    state: State<'_, Arc<NativeState>>,
) -> Result<Vec<ScanScope>, Failure> {
    trusted_window(&window, state.inner())?;
    work(state.inner(), |state| state.peers.scan_scopes()).await
}

#[tauri::command]
pub(super) async fn beta_peer_scan_start(
    window: WebviewWindow,
    state: State<'_, Arc<NativeState>>,
    scope_ids: Vec<String>,
    manual_cidrs: Vec<String>,
) -> Result<NetworkScanResult, Failure> {
    trusted_window(&window, state.inner())?;
    if state.closing.load(std::sync::atomic::Ordering::Acquire) {
        return Err(HostError::Stopped.into());
    }
    state
        .peers
        .scan_start(scope_ids, manual_cidrs)
        .await
        .map_err(Failure::from)
}

#[tauri::command]
pub(super) async fn beta_peer_scan_status(
    window: WebviewWindow,
    state: State<'_, Arc<NativeState>>,
    scan_id: Uuid,
) -> Result<NetworkScanResult, Failure> {
    trusted_window(&window, state.inner())?;
    work(state.inner(), move |state| state.peers.scan_status(scan_id)).await
}

#[tauri::command]
pub(super) async fn beta_peer_scan_cancel(
    window: WebviewWindow,
    state: State<'_, Arc<NativeState>>,
    scan_id: Uuid,
) -> Result<NetworkScanResult, Failure> {
    trusted_window(&window, state.inner())?;
    work(state.inner(), move |state| state.peers.scan_cancel(scan_id)).await
}

#[tauri::command]
pub(super) async fn beta_peer_set_enabled(
    window: WebviewWindow,
    state: State<'_, Arc<NativeState>>,
    enabled: bool,
) -> Result<(), Failure> {
    trusted_window(&window, state.inner())?;
    if state.closing.load(std::sync::atomic::Ordering::Acquire) {
        return Err(HostError::Stopped.into());
    }
    state
        .peers
        .set_enabled(enabled)
        .await
        .map_err(Failure::from)
}
#[tauri::command]
pub(super) async fn beta_peer_create_invitation(
    window: WebviewWindow,
    state: State<'_, Arc<NativeState>>,
    profile_id: ProfileId,
    peer_device_id: Option<DeviceId>,
) -> Result<InvitationView, Failure> {
    trusted_window(&window, state.inner())?;
    if state.closing.load(std::sync::atomic::Ordering::Acquire) {
        return Err(HostError::Stopped.into());
    }
    let issued = state
        .peers
        .create_invitation(profile_id)
        .await
        .map_err(Failure::from)?;
    let invite = issued
        .invitation
        .ok_or_else(|| Failure::from(HostError::PeerMembershipConflict))?;
    if let Some(device) = peer_device_id {
        let cloned = invite.clone();
        work(state.inner(), move |state| {
            let request = state.host.peer_replacement_request(
                &state.owner,
                profile_id,
                device,
                cloned.offer.invitation_id,
                claim(&cloned, device),
            )?;
            state
                .host
                .approve_peer_invitation_replacement(&state.owner, &request)?;
            Ok(())
        })
        .await?;
    }
    Ok(InvitationView {
        invitation_text: serde_json::to_string(&invite)
            .map_err(|_| Failure::from(HostError::InvalidRequest))?,
        invitation_id: invite.offer.invitation_id,
        expires_at_ms: invite.offer.expires_at_unix_ms,
        local_addresses: state
            .peers
            .shareable_addresses()
            .map_err(Failure::from)?
            .iter()
            .map(ToString::to_string)
            .collect(),
    })
}
#[tauri::command]
pub(super) async fn beta_peer_inspect_invitation(
    window: WebviewWindow,
    state: State<'_, Arc<NativeState>>,
    invitation_text: String,
    on_progress: Option<tauri::ipc::JavaScriptChannelId>,
) -> Result<Inspection, Failure> {
    trusted_window(&window, state.inner())?;
    let on_progress = on_progress.map(|id| id.channel_on::<_, PeerPairingProgress>(window.as_ref().clone()));
    let (invite, plan) = work(state.inner(), move |state| {
        let invite = invitation(&invitation_text)?;
        let expected_claim = claim(&invite, state.host.status()?.device_id);
        let plan = state.host.preview_peer_join(&state.owner, &invite, expected_claim)?;
        Ok((invite, plan))
    })
    .await?;
    let (endpoints, issuer_alias) = state
        .peers
        .inspect_invitation_with_progress(&invite, |progress| {
            if let Some(channel) = &on_progress {
                let _ = channel.send(progress);
            }
        })
        .await
        .map_err(Failure::from)?;
    Ok(Inspection {
        profile_id: invite.offer.profile_id,
        profile_name: invite.offer.profile_name.clone(),
        issuer_device_id: invite.offer.issuer.device_id,
        issuer_alias,
        fingerprint_sha256: invite.offer.issuer.fingerprint_sha256.clone(),
        expires_at_ms: invite.offer.expires_at_unix_ms,
        compatible: compatible_offer(invite.offer.schema, &invite.offer.protocol),
        requires_replacement: plan.replacement.is_some(),
        pairing_action: plan.action,
        profile_exists: plan.profile_exists,
        preview_revision: plan.revision,
        endpoints,
    })
}
#[tauri::command]
pub(super) async fn beta_peer_join_invitation(
    window: WebviewWindow,
    state: State<'_, Arc<NativeState>>,
    invitation_text: String,
    dial_address: Option<String>,
    preview_revision: String,
    on_progress: Option<tauri::ipc::JavaScriptChannelId>,
) -> Result<JoinView, JoinCommandFailure> {
    trusted_window(&window, state.inner()).map_err(JoinCommandFailure::from_failure)?;
    let on_progress = on_progress.map(|id| id.channel_on::<_, PeerPairingProgress>(window.as_ref().clone()));
    let dial_address = dial_address
        .filter(|value| !value.trim().is_empty())
        .map(|value| value.trim().parse::<std::net::SocketAddr>())
        .transpose()
        .map_err(|_| {
            JoinCommandFailure::from_failure(Failure::from(HostError::InvalidRequest))
        })?;
    if let Some(address) = dial_address {
        if let Some(rejection) = dial_address_rejection(address) {
            return Err(rejection);
        }
    }
    let (invite, id) = work(state.inner(), move |state| {
        let invite = invitation(&invitation_text)?;
        let id = claim(&invite, state.host.status()?.device_id);
        if !compatible_offer(invite.offer.schema, &invite.offer.protocol) {
            return Err(HostError::PeerProtocolMismatch);
        }
        let plan = state.host.preview_peer_join(&state.owner, &invite, id)?;
        if plan.revision != preview_revision {
            return Err(HostError::PeerMemberGenerationStale);
        }
        if let Some(expectation) = plan.replacement {
            state
                .host
                .prepare_peer_rejoin(&state.owner, &invite, id, &expectation)?;
        }
        Ok((invite, id))
    })
    .await
    .map_err(JoinCommandFailure::from_failure)?;
    let status = state
        .peers
        .join_with_progress(&invite, id, dial_address, |progress| {
            if let Some(channel) = &on_progress {
                let _ = channel.send(progress);
            }
        })
        .await
        .map_err(|(error, endpoints)| JoinCommandFailure::from_host(error, endpoints))?;
    Ok(JoinView {
        profile_id: status.profile_id,
        peer_device_id: status.issuer_device_id,
        state: if status.state == exomind_beta_host::PeerJoinState::Ready
            && status.remote_ready_observed
        {
            "ready"
        } else {
            "pending"
        },
    })
}
#[tauri::command]
pub(super) async fn beta_peer_sync(
    window: WebviewWindow,
    state: State<'_, Arc<NativeState>>,
    profile_id: ProfileId,
    peer_device_id: DeviceId,
    address: Option<String>,
) -> Result<PeerSyncResult, Failure> {
    trusted_window(&window, state.inner())?;
    if state.closing.load(std::sync::atomic::Ordering::Acquire) {
        return Err(HostError::Stopped.into());
    }
    let address = address
        .map(|value| value.trim().parse::<std::net::SocketAddr>())
        .transpose()
        .map_err(|_| HostError::InvalidRequest)?;
    state
        .peers
        .sync_now_at(profile_id, peer_device_id, address)
        .await
        .map_err(Failure::from)
}
#[tauri::command]
pub(super) async fn beta_peer_sync_cancel(
    window: WebviewWindow,
    state: State<'_, Arc<NativeState>>,
    profile_id: ProfileId,
    peer_device_id: DeviceId,
    attempt_id: Uuid,
) -> Result<bool, Failure> {
    trusted_window(&window, state.inner())?;
    state.peers.cancel_sync(profile_id, peer_device_id, attempt_id).map_err(Failure::from)
}

#[tauri::command]
pub(super) async fn beta_peer_set_route_preference(
    window: WebviewWindow,
    state: State<'_, Arc<NativeState>>,
    profile_id: ProfileId,
    peer_device_id: DeviceId,
    member_generation: u64,
    address: String,
    action: PeerRouteAction,
    route_revision: String,
) -> Result<(), Failure> {
    trusted_window(&window, state.inner())?;
    let endpoint = address.parse().map_err(|_| HostError::InvalidRequest)?;
    work(state.inner(), move |state| {
        state.peers.set_route_preference(
            profile_id, peer_device_id, member_generation, endpoint, action, &route_revision,
        )
    }).await
}

#[tauri::command]
pub(super) async fn beta_peer_revoke(
    window: WebviewWindow,
    state: State<'_, Arc<NativeState>>,
    profile_id: ProfileId,
    peer_device_id: DeviceId,
    expected_generation: u64,
) -> Result<(), Failure> {
    trusted_window(&window, state.inner())?;
    work(state.inner(), move |state| {
        state.host.revoke_peer_member(
            &state.owner,
            profile_id,
            peer_device_id,
            expected_generation,
        )?;
        Ok(())
    })
    .await
}

#[tauri::command]
pub(super) async fn beta_peer_cancel_pending(
    window: WebviewWindow,
    state: State<'_, Arc<NativeState>>,
    profile_id: ProfileId,
    peer_device_id: DeviceId,
    expected_generation: u64,
    pending_revision: String,
) -> Result<(), Failure> {
    trusted_window(&window, state.inner())?;
    work(state.inner(), move |state| {
        state.host.cancel_pending_peer(
            &state.owner, profile_id, peer_device_id, expected_generation, &pending_revision,
        )
    }).await
}

#[tauri::command]
pub(super) async fn beta_peer_remove_member(
    window: WebviewWindow,
    state: State<'_, Arc<NativeState>>,
    profile_id: ProfileId,
    peer_device_id: DeviceId,
    expected_generation: u64,
) -> Result<(), Failure> {
    trusted_window(&window, state.inner())?;
    work(state.inner(), move |state| {
        state.host.remove_peer_member(
            &state.owner,
            profile_id,
            peer_device_id,
            expected_generation,
        )?;
        Ok(())
    })
    .await
}

/// Ask the device at a typed address who it is.
///
/// Broadcast discovery only reaches one link, so a device behind an overlay
/// network never hears it. The user can type an address instead, but an
/// invitation has to name a device, which an unpaired caller cannot know. This
/// returns identity only: it reads nothing and writes nothing on either side.
#[tauri::command]
pub(super) async fn beta_peer_greet_address(
    window: WebviewWindow,
    state: State<'_, Arc<NativeState>>,
    address: String,
) -> Result<GreetingView, Failure> {
    trusted_window(&window, state.inner())?;
    let address: std::net::SocketAddr = address
        .trim()
        .parse()
        .map_err(|_| HostError::InvalidRequest)?;
    if address.ip().is_unspecified() || address.ip().is_multicast() {
        return Err(HostError::InvalidRequest.into());
    }
    let host = state.inner().host.clone();
    let owner = state.inner().owner.clone();
    let greeting = host
        .greet_peer_at(&owner, address, exomind_beta_host::PeerCancellation::new())
        .await
        .map_err(Failure::from)?;
    Ok(GreetingView {
        address: address.to_string(),
        device_id: greeting.device_id,
        effective_alias: greeting.effective_alias,
        fingerprint_sha256: greeting.fingerprint_sha256,
        service_version: greeting.service_version,
        schema: greeting.schema,
    })
}

#[derive(Serialize)]
pub(super) struct GreetingView {
    address: String,
    device_id: DeviceId,
    #[serde(skip_serializing_if = "Option::is_none")]
    effective_alias: Option<String>,
    fingerprint_sha256: String,
    service_version: String,
    schema: i64,
}

/// Clear the leftover join history of a pairing the user already deleted.
///
/// `beta_peer_remove_member` needs a member row; once the row is gone the page
/// shows nothing to remove, while the Host still refuses a fresh join because
/// `member_has_history` finds the old claim. That left no way out except
/// editing the database by hand, so this command exposes the same cleanup.
#[tauri::command]
pub(super) async fn beta_peer_forget_pairing(
    window: WebviewWindow,
    state: State<'_, Arc<NativeState>>,
    profile_id: ProfileId,
    peer_device_id: DeviceId,
) -> Result<(), Failure> {
    trusted_window(&window, state.inner())?;
    work(state.inner(), move |state| {
        state
            .host
            .forget_peer_pairing(&state.owner, profile_id, peer_device_id)?;
        Ok(())
    })
    .await
}

#[tauri::command]
pub(super) async fn beta_peer_clear_profile_pairings(
    window: WebviewWindow,
    state: State<'_, Arc<NativeState>>,
    profile_id: ProfileId,
) -> Result<(), Failure> {
    trusted_window(&window, state.inner())?;
    work(state.inner(), move |state| {
        state.host.clear_profile_pairings(&state.owner, profile_id)
    }).await
}

/// List pairings whose signed evidence survives but whose member row does not.
///
/// Read-only. A page can therefore show "this pairing needs repair" with both
/// outcomes before anything is changed.
#[tauri::command]
pub(super) async fn beta_peer_pairing_check(
    window: WebviewWindow,
    state: State<'_, Arc<NativeState>>,
    profile_id: ProfileId,
) -> Result<Vec<PeerPairingRepair>, Failure> {
    trusted_window(&window, state.inner())?;
    work(state.inner(), move |state| {
        state.host.peer_pairing_check(&state.owner, profile_id)
    })
    .await
}

/// Rebuild a member row from the signed receipt already on disk.
///
/// The receipt was accepted once and the peer signed it; rebuilding only
/// restores the row that recorded it. The next handshake still re-checks the
/// peer's key against the pin.
#[tauri::command]
pub(super) async fn beta_peer_repair_pairing(
    window: WebviewWindow,
    state: State<'_, Arc<NativeState>>,
    profile_id: ProfileId,
    claim_id: Uuid,
) -> Result<PeerMember, Failure> {
    trusted_window(&window, state.inner())?;
    work(state.inner(), move |state| {
        state
            .host
            .repair_peer_pairing(&state.owner, profile_id, claim_id)
    })
    .await
}

/// Hand one signed invitation to one already-discovered device.
///
/// The user's click is the authorization for the send. The address is dialed
/// with the candidate's own fingerprint as the pin, so the secret only reaches
/// the device the user picked. Delivery is not acceptance: the recipient still
/// decides on its own side.
#[tauri::command]
pub(super) async fn beta_peer_send_invitation(
    window: WebviewWindow,
    state: State<'_, Arc<NativeState>>,
    profile_id: ProfileId,
    peer_device_id: DeviceId,
    fingerprint_sha256: String,
    address: String,
) -> Result<InvitationView, JoinCommandFailure> {
    trusted_window(&window, state.inner()).map_err(JoinCommandFailure::from_failure)?;
    let address = address
        .trim()
        .parse::<std::net::SocketAddr>()
        .map_err(|_| {
            JoinCommandFailure::from_failure(Failure::from(HostError::InvalidRequest))
        })?;
    if let Some(rejection) = dial_address_rejection(address) {
        return Err(rejection);
    }
    if fingerprint_sha256.len() != 64
        || !fingerprint_sha256
            .bytes()
            .all(|byte| byte.is_ascii_hexdigit() && !byte.is_ascii_uppercase())
    {
        return Err(JoinCommandFailure::from_failure(Failure::from(
            HostError::InvalidRequest,
        )));
    }
    let issued = state
        .peers
        .create_invitation(profile_id)
        .await
        .map_err(|error| JoinCommandFailure::from_host(error, Vec::new()))?;
    let invite = issued
        .invitation
        .ok_or_else(|| JoinCommandFailure::from_failure(Failure::from(HostError::PeerMembershipConflict)))?;
    state
        .peers
        .deliver_invitation(
            &invite,
            peer_device_id,
            &fingerprint_sha256,
            address,
        )
        .await
        .map_err(|error| JoinCommandFailure::from_host(error, Vec::new()))?;
    Ok(InvitationView {
        invitation_text: serde_json::to_string(&invite)
            .map_err(|_| JoinCommandFailure::from_failure(Failure::from(HostError::InvalidRequest)))?,
        invitation_id: invite.offer.invitation_id,
        expires_at_ms: invite.offer.expires_at_unix_ms,
        local_addresses: state
            .peers
            .shareable_addresses()
            .map_err(|error| JoinCommandFailure::from_host(error, Vec::new()))?
            .iter()
            .map(ToString::to_string)
            .collect(),
    })
}

/// Invitations other devices handed to this one and nobody decided yet.
/// The text never crosses the boundary here: accepting fetches it by id.
#[tauri::command]
pub(super) async fn beta_peer_received_invitations(
    window: WebviewWindow,
    state: State<'_, Arc<NativeState>>,
) -> Result<Vec<exomind_beta_host::ReceivedInvitation>, Failure> {
    trusted_window(&window, state.inner())?;
    if state.closing.load(std::sync::atomic::Ordering::Acquire) {
        return Err(HostError::Stopped.into());
    }
    Ok(state.peers.received_invitations())
}

/// Take one delivered invitation out of the inbox and hand back its text, so
/// the ordinary inspect/join path is still the only way to actually join.
#[tauri::command]
pub(super) async fn beta_peer_accept_received_invitation(
    window: WebviewWindow,
    state: State<'_, Arc<NativeState>>,
    invitation_id: Uuid,
) -> Result<InvitationView, Failure> {
    trusted_window(&window, state.inner())?;
    if state.closing.load(std::sync::atomic::Ordering::Acquire) {
        return Err(HostError::Stopped.into());
    }
    let text = state
        .peers
        .take_received_invitation(invitation_id)
        .map_err(Failure::from)?;
    let invite = invitation(&text)?;
    Ok(InvitationView {
        invitation_text: text,
        invitation_id: invite.offer.invitation_id,
        expires_at_ms: invite.offer.expires_at_unix_ms,
        local_addresses: state
            .peers
            .shareable_addresses()
            .map_err(Failure::from)?
            .iter()
            .map(ToString::to_string)
            .collect(),
    })
}

#[tauri::command]
pub(super) async fn beta_peer_decline_received_invitation(
    window: WebviewWindow,
    state: State<'_, Arc<NativeState>>,
    invitation_id: Uuid,
) -> Result<(), Failure> {
    trusted_window(&window, state.inner())?;
    if state.closing.load(std::sync::atomic::Ordering::Acquire) {
        return Err(HostError::Stopped.into());
    }
    if !state.peers.decline_received_invitation(invitation_id) {
        return Err(HostError::NotFound.into());
    }
    Ok(())
}

#[tauri::command]
pub(super) async fn beta_peer_original_status(
    window: WebviewWindow,
    state: State<'_, Arc<NativeState>>,
    profile_id: ProfileId,
    original_id: OriginalId,
) -> Result<PeerOriginalStatus, Failure> {
    trusted_window(&window, state.inner())?;
    work(state.inner(), move |state| {
        state.peers.original_status(profile_id, original_id)
    })
    .await
}
#[tauri::command]
pub(super) async fn beta_peer_original_auto_status(
    window: WebviewWindow,
    state: State<'_, Arc<NativeState>>,
) -> Result<OriginalAutoDiagnostics, Failure> {
    trusted_window(&window, state.inner())?;
    work(state.inner(), |state| {
        let queue = state.peers.original_auto_queue_status()?;
        let policy = state.host.original_auto_policy(&state.owner)?;
        Ok(OriginalAutoDiagnostics {
            network_enabled: queue.network_enabled,
            policy_enabled: policy.enabled,
            max_bytes: policy.max_bytes,
            active_outbound: queue.active_outbound,
            deferred: queue.deferred,
            last_error_code: queue.last_error_code,
        })
    })
    .await
}
#[tauri::command]
pub(super) async fn beta_peer_original_fetch(
    window: WebviewWindow,
    state: State<'_, Arc<NativeState>>,
    profile_id: ProfileId,
    original_id: OriginalId,
    peer_device_id: DeviceId,
    request_id: Uuid,
) -> Result<OriginalTransferResult, Failure> {
    trusted_window(&window, state.inner())?;
    if state.closing.load(std::sync::atomic::Ordering::Acquire) {
        return Err(HostError::Stopped.into());
    }
    state
        .peers
        .fetch_original(profile_id, peer_device_id, original_id, request_id)
        .await
        .map_err(Failure::from)
}
#[tauri::command]
pub(super) async fn beta_peer_original_fetch_any(
    window: WebviewWindow,
    state: State<'_, Arc<NativeState>>,
    profile_id: ProfileId,
    original_id: OriginalId,
    request_id: Uuid,
    on_attempt: tauri::ipc::Channel<SourceAttempt>,
) -> Result<OriginalTransferResult, Failure> {
    trusted_window(&window, state.inner())?;
    let lease = state
        .attachment_jobs
        .begin(request_id, &format!("fetch:{profile_id}:{original_id}"))?;
    let status = state.peers.status(profile_id)?;
    if !status.network_enabled {
        return Err(HostError::PeerNetworkDisabled.into());
    }
    if !state
        .host
        .peer_members(&state.owner, profile_id)?
        .iter()
        .any(|member| {
            member.device_id == status.device_id
                && !member.revoked
                && member.state == exomind_beta_host::PeerJoinState::Ready
                && member.capabilities.read_originals
        })
    {
        return Err(HostError::PeerMembershipDenied.into());
    }
    let mut candidates = status
        .peers
        .into_iter()
        .filter(|peer| peer.member_state == "ready")
        .collect::<Vec<_>>();
    candidates.sort_by_key(|peer| {
        (
            peer.last_error_code.is_some(),
            std::cmp::Reverse(peer.last_sync_at_ms),
            peer.device_id.to_string(),
        )
    });
    if candidates.is_empty() {
        return Err(Failure {
            code: "no_original_source",
            message: "尚无已授权的来源设备，请先连接持有原件的设备",
        });
    }
    let total = candidates.len();
    let mut last = None;
    for (index, peer) in candidates.into_iter().enumerate() {
        lease.check(state.inner())?;
        let _ = on_attempt.send(SourceAttempt {
            index: index + 1,
            total,
            device_id: peer.device_id,
        });
        let result = tokio::select! {biased;
            _=lease.cancelled()=>return Err(HostError::PeerCancelled.into()),
            result=state.peers.fetch_original(profile_id,peer.device_id,original_id,request_id)=>result,
        };
        match result {
            Ok(value) if value.verified => return Ok(value),
            Ok(_) => last = Some(HostError::PeerSyncUnavailable),
            Err(
                error @ (HostError::PeerTransportUnavailable
                | HostError::PeerRemoteUnavailable
                | HostError::PeerTimeout
                | HostError::PeerSyncUnavailable
                | HostError::PeerPinMismatch
                | HostError::PeerTls
                | HostError::PeerProtocolMismatch
                | HostError::PeerMembershipDenied
                | HostError::Forbidden
                | HostError::Unauthorized
                | HostError::NotFound
                | HostError::Core(exomind_core::CoreError::OriginalNotReady)),
            ) => last = Some(error),
            Err(error) => return Err(error.into()),
        }
    }
    Err(last.unwrap_or(HostError::NotFound).into())
}
#[derive(Clone, Serialize)]
pub(super) struct SourceAttempt {
    index: usize,
    total: usize,
    device_id: DeviceId,
}

#[tauri::command]
pub(super) async fn beta_peer_original_cancel(
    window: WebviewWindow,
    state: State<'_, Arc<NativeState>>,
    profile_id: ProfileId,
    original_id: OriginalId,
    request_id: Uuid,
) -> Result<bool, Failure> {
    trusted_window(&window, state.inner())?;
    let selection_cancelled = state.attachment_jobs.cancel(request_id)?;
    if state.closing.load(std::sync::atomic::Ordering::Acquire) {
        return Err(HostError::Stopped.into());
    }
    state
        .peers
        .cancel_original_and_wait(profile_id, original_id, request_id)
        .await
        .map(|cancelled| cancelled || selection_cancelled)
        .map_err(Failure::from)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn greeting_exposes_the_name_but_no_profile_and_accepts_legacy_peers() {
        let mut greeting = GreetingView {
            address: "192.0.2.1:43344".into(),
            device_id: DeviceId::new(),
            effective_alias: Some("Study PC".into()),
            fingerprint_sha256: "a".repeat(64),
            service_version: "v2".into(),
            schema: 11,
        };
        let view = serde_json::to_value(&greeting).unwrap();
        assert_eq!(view["effective_alias"], "Study PC");
        assert!(view.get("profile_id").is_none());
        greeting.effective_alias = None;
        let legacy = serde_json::to_value(&greeting).unwrap();
        assert!(legacy.get("effective_alias").is_none());
        assert_eq!(legacy["device_id"], view["device_id"]);
        assert_eq!(legacy["fingerprint_sha256"], view["fingerprint_sha256"]);
    }

    #[test]
    fn retry_claim_is_stable_but_a_new_invitation_is_distinct() {
        let device = DeviceId::new();
        let mut invite = PeerInvitation {
            offer: exomind_beta_host::PeerInvitationOffer {
                invitation_id: Uuid::new_v4(),
                issuer: exomind_beta_host::DeviceIdentityInfo {
                    device_id: DeviceId::new(),
                    spki_der: vec![],
                    fingerprint_sha256: "0".repeat(64),
                },
                profile_id: ProfileId::new(),
                profile_name: "synthetic".into(),
                protocol: PEER_PROTOCOL.into(),
                schema: PEER_CORE_SCHEMA,
                capabilities: exomind_beta_host::PeerCapabilities::FULL,
                candidates: vec!["127.0.0.1:43344".parse().unwrap()],
                expires_at_unix_ms: 1000,
            },
            secret: "0".repeat(64),
            signature: vec![],
        };
        let first = claim(&invite, device);
        assert!(!first.is_nil());
        assert_eq!(first, claim(&invite, device));
        assert_ne!(first, claim(&invite, DeviceId::new()));
        invite.offer.invitation_id = Uuid::new_v4();
        assert_ne!(first, claim(&invite, device));
    }

    #[test]
    fn compatible_stays_structural_not_reachability() {
        assert!(compatible_offer(PEER_CORE_SCHEMA, PEER_PROTOCOL));
        assert!(!compatible_offer(PEER_CORE_SCHEMA, "exomind-peer/0"));
        assert!(!compatible_offer(PEER_CORE_SCHEMA.saturating_sub(1), PEER_PROTOCOL));
    }

    #[test]
    fn dial_address_rejection_mirrors_shareable_endpoint_codes() {
        for (address, code) in [
            ("0.0.0.0:43344", "unspecified_address"),
            ("0.0.0.0:0", "invalid_port"),
            ("239.255.77.68:43344", "multicast_address"),
            ("255.255.255.255:43344", "broadcast_address"),
            ("127.0.0.1:43344", "loopback_not_shareable"),
            ("169.254.10.1:43344", "link_local_address"),
            ("[::]:43344", "unspecified_address"),
            ("[ff02::1]:43344", "multicast_address"),
            ("[::1]:43344", "loopback_not_shareable"),
            ("[fe80::1]:43344", "link_local_address"),
            ("[::ffff:127.0.0.1]:43344", "loopback_not_shareable"),
            ("[::ffff:169.254.1.1]:43344", "link_local_address"),
            ("[::ffff:255.255.255.255]:43344", "broadcast_address"),
        ] {
            let address: std::net::SocketAddr = address.parse().unwrap();
            let rejection = dial_address_rejection(address)
                .unwrap_or_else(|| panic!("{address} must be rejected"));
            assert_eq!(rejection.code, code, "{address}");
            assert!(!rejection.message.is_empty(), "{address}");
            assert_eq!(rejection.endpoints.len(), 1, "{address}");
            assert_eq!(rejection.endpoints[0]["disposition"].as_str(), Some("skipped"));
            assert_eq!(rejection.endpoints[0]["error_code"].as_str(), Some(code));
            assert_eq!(rejection.endpoints[0]["elapsed_ms"].as_u64(), Some(0));
        }
    }

    #[test]
    fn dial_address_rejection_accepts_shareable_manual_addresses() {
        assert!(dial_address_rejection("192.168.1.20:43344".parse().unwrap()).is_none());
        assert!(dial_address_rejection("10.0.0.8:43344".parse().unwrap()).is_none());
        assert!(dial_address_rejection("[2001:db8::1]:43344".parse().unwrap()).is_none());
        assert!(dial_address_rejection("[::ffff:192.168.1.20]:43344".parse().unwrap()).is_none());
    }
}
