//! Native-owned discovery, routing and finite sync attempts. No UI polling,
//! browser timer or development HTTP server owns this lifecycle.
use super::authorization::PairingVersion;
use super::{PeerPairingProgress, PeerPairingStage};
use super::transport::{PeerTransportScanProbe, probe_peer_transport};
use super::{
    EnvironmentAliasSource, PeerCancellation, PeerInvitation, PeerJoinState, PeerPin,
    PeerServiceKind, PeerServiceOutcome, PeerSnapshot, PeerSyncOptions, PeerSyncResult,
    PeerTransportOptions,
    network_store::{MAX_ROUTE_ENDPOINTS, PeerAliasClaim, PeerNetworkSettings, Route},
};
use crate::{BetaHost, HostError, Session};
use base64::{Engine as _, engine::general_purpose::STANDARD as BASE64};
use exomind_core::{DeviceId, ProfileId};
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet},
    net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr},
    sync::{Arc, Mutex},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tokio::{
    net::UdpSocket,
    task::{JoinHandle, JoinSet},
};
#[cfg(test)]
use tokio::net::TcpStream;
use uuid::Uuid;
#[path = "channel_alias.rs"]
pub(super) mod channel_alias;
#[path = "sync_control.rs"]
mod sync_control;
#[path = "network_recovery.rs"]
mod recovery;
pub use sync_control::PeerRouteAction;
#[path = "original_network.rs"]
mod original_network;
use original_network::auto_queue::{AutoCompletion, AutoQueue};
pub use original_network::{OriginalAutoQueueStatus, PeerOriginalStatus};

fn discovery_port() -> u16 {
    #[cfg(not(test))]
    {
        43343
    }
    #[cfg(test)]
    {
        // Tests must not share discovery traffic with the user's running app.
        static PORT: std::sync::OnceLock<u16> = std::sync::OnceLock::new();
        *PORT.get_or_init(|| {
            std::net::UdpSocket::bind((Ipv4Addr::LOCALHOST, 0))
                .expect("reserve an isolated test discovery port")
                .local_addr()
                .expect("read test discovery port")
                .port()
        })
    }
}
const DISCOVERY_GROUP: Ipv4Addr = Ipv4Addr::new(239, 255, 77, 68);
#[derive(Debug, Clone, Serialize)]
pub struct PeerSourceConfirmation {
    pub origin_device_id: DeviceId,
    pub held_seq: u64,
    pub confirmed_seq: Option<u64>,
}

#[derive(Debug, Clone, Serialize)]
pub struct PeerConnectionView {
    pub temporary_endpoint: Option<String>,
    pub source_confirmations: Vec<PeerSourceConfirmation>,
    pub route_revision: Option<String>,
    pub pending_revision: Option<String>,
    pub failure_count: u32,
    pub retry_after_ms: Option<u64>,
    pub device_id: DeviceId,
    pub fingerprint_sha256: String,
    pub effective_alias: String,
    pub alias_source: EnvironmentAliasSource,
    pub alias_verification: &'static str,
    pub alias_confirmed_at_ms: Option<i64>,
    pub member_generation: u64,
    pub member_state: &'static str,
    /// Why this pairing's membership is not usable, when it is not. The page's
    /// stage timeline names this instead of waiting for a sync to fail; `None`
    /// means the row is Ready and nothing is wrong with it.
    pub member_issue: Option<&'static str>,
    pub join_evidence: Option<&'static str>,
    pub connection_state: &'static str,
    pub endpoints: Vec<String>,
    pub last_sync_at_ms: Option<i64>,
    pub last_error_code: Option<&'static str>,
    pub event_sync: &'static str,
    pub originals_sync: &'static str,
    pub history_gaps: Vec<PeerHistoryGap>,
    pub last_outbound_attempt: Option<PeerSyncAttempt>,
    /// Retain the last user-initiated result even after the next automatic tick.
    pub last_manual_attempt: Option<PeerSyncAttempt>,
    pub last_exchange: Option<PeerExchangeView>,
}

#[derive(Clone, Copy)]
enum SyncTrigger {
    Automatic { force: bool },
    Manual,
}

impl SyncTrigger {
    fn skips_probe(self) -> bool {
        !matches!(self, Self::Automatic { force: false })
    }
}

#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "snake_case")]
enum SyncStage {
    Dial,
    Tls,
    Probe,
    Sync,
    SaveRoute,
}

#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "snake_case")]
enum SyncOutcome {
    Running,
    Confirmed,
    Partial,
    Unchanged,
    Failed,
    Interrupted,
}

#[derive(Debug, Clone, Serialize)]
struct SyncEndpointAttempt {
    address: SocketAddr,
    stage: SyncStage,
    authenticated: bool,
    outcome: SyncOutcome,
    elapsed_ms: u64,
    error_code: Option<&'static str>,
}

/// Memory of one bounded outbound attempt. The address is visible to the
/// trusted local UI; diagnostic exports select only non-address fields.
#[derive(Debug, Clone, Serialize)]
pub struct PeerSyncAttempt {
    attempt_id: Uuid,
    endpoint_index: Option<usize>,
    endpoint_count: usize,
    started_at_ms: i64,
    finished_at_ms: Option<i64>,
    manual: bool,
    outcome: SyncOutcome,
    error_code: Option<&'static str>,
    current_address: Option<SocketAddr>,
    current_stage: Option<SyncStage>,
    endpoints: Vec<SyncEndpointAttempt>,
}

impl PeerSyncAttempt {
    fn new(attempt_id: Uuid, manual: bool, endpoint_count: usize) -> Self {
        Self {
            attempt_id,
            endpoint_index: None,
            endpoint_count,
            started_at_ms: now(),
            finished_at_ms: None,
            manual,
            outcome: SyncOutcome::Running,
            error_code: None,
            current_address: None,
            current_stage: None,
            endpoints: Vec::new(),
        }
    }

    fn finish(&mut self, outcome: SyncOutcome, error_code: Option<&'static str>) {
        if self.finished_at_ms.is_none() {
            self.finished_at_ms = Some(now());
            self.outcome = outcome;
            self.error_code = error_code;
            self.current_address = None;
            self.current_stage = None;
            self.endpoint_index = None;
        }
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct PeerExchangeView {
    observed_at_ms: i64,
    sent_facts: u64,
    received_facts: u64,
    declined_incoming: Vec<DeviceId>,
    declined_outgoing: Vec<DeviceId>,
    events_complete: bool,
    local_projection_complete: Option<bool>,
    peer_projection_complete: Option<bool>,
    local_missing_originals: bool,
    peer_missing_originals: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct PeerHistoryGap {
    pub direction: &'static str,
    pub origin_device_id: DeviceId,
    pub materialized_seq: u64,
    pub available_seq: Option<u64>,
}
#[derive(Debug, Clone, Serialize)]
pub struct PeerNetworkStatus {
    pub runtime_id: Uuid,
    pub device_id: DeviceId,
    pub profile_id: ProfileId,
    pub network_enabled: bool,
    pub supports_address_sync: bool,
    pub local_addresses: Vec<String>,
    pub peers: Vec<PeerConnectionView>,
}

/// An expiring presence/address hint; it is not verified identity or profile access.
#[derive(Debug, Clone, Serialize)]
pub struct NearbyPeerCandidate {
    pub device_id: DeviceId,
    pub fingerprint_sha256: String,
    pub effective_alias: String,
    pub alias_source: EnvironmentAliasSource,
    pub alias_verification: &'static str,
    pub alias_confirmed_at_ms: Option<i64>,
    pub addresses: Vec<String>,
    pub expires_at_ms: i64,
    pub verification_state: &'static str,
}
#[derive(Clone, Default)]
struct Progress {
    retry_hint: Option<(SocketAddr, Instant)>,
    busy: bool,
    history_pending: bool,
    connection: &'static str,
    last_sync: Option<i64>,
    error: Option<&'static str>,
    memo: Option<PeerSyncResult>,
    pairing: Option<PairingVersion>,
    last_outbound_attempt: Option<PeerSyncAttempt>,
    last_manual_attempt: Option<PeerSyncAttempt>,
    failures: u32,
    retry: Option<Instant>,
    quiet_probes: u8,
    probe_after: Option<Instant>,
    busy_id: Option<Uuid>,
    attempt_cancel: Option<PeerCancellation>,
    last_seen: Option<i64>,
    observed_runtime: Option<Uuid>,
    observed_snapshot: Option<PeerSnapshot>,
    observed_history_fingerprint: Option<String>,
}
impl Progress {
    fn schedule_probe(&mut self, at: Instant) {
        self.quiet_probes = self.quiet_probes.saturating_add(1).min(3);
        self.probe_after = Some(at + Duration::from_secs(2 << self.quiet_probes));
    }

    fn reset_probe(&mut self) {
        self.quiet_probes = 0;
        self.probe_after = None;
    }

    fn record_exchange(&mut self, value: &PeerSyncResult) {
        self.reset_probe();
        self.memo = Some(value.clone());
        self.observed_runtime = value.peer_runtime_id;
        self.observed_snapshot = value.received_snapshot.clone();
        self.observed_history_fingerprint = value.received_history_fingerprint.clone();
        self.last_sync = Some(now());
        self.last_seen = self.last_sync;
    }
}
struct Candidate {
    endpoint: SocketAddr,
    pin: String,
    expires: Instant,
}
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
struct NearbyKey {
    device_id: DeviceId,
    pin: String,
}
/// Kept separate from trusted route candidates and never consumed by sync work.
struct NearbyCandidate {
    addresses: Vec<SocketAddr>,
    expires: Instant,
}
#[derive(Clone)]
struct ObservedAlias {
    alias: String,
    source: EnvironmentAliasSource,
    revision: u64,
    expires: Instant,
}
fn alias_projection(
    device: DeviceId,
    observed: Option<&ObservedAlias>,
    claim: Option<&PeerAliasClaim>,
) -> (String, EnvironmentAliasSource, &'static str, Option<i64>) {
    if let (Some(observed), Some(claim)) = (observed, claim)
        && observed.revision == claim.revision
        && observed.alias == claim.effective_alias
        && observed.source == claim.source
        && claim.confirmed_at_ms.is_some()
    {
        return (
            observed.alias.clone(),
            observed.source,
            "confirmed",
            claim.confirmed_at_ms,
        );
    }
    if let Some(observed) = observed
        && claim.is_none_or(|claim| observed.revision >= claim.revision)
    {
        return (observed.alias.clone(), observed.source, "signed", None);
    }
    if let Some(claim) = claim {
        if let Some(confirmed_at_ms) = claim.confirmed_at_ms {
            return (
                claim.effective_alias.clone(),
                claim.source,
                "confirmed",
                Some(confirmed_at_ms),
            );
        }
        let age_ms = now().saturating_sub(claim.observed_at_ms);
        if age_ms <= CANDIDATE_TTL.as_millis() as i64 {
            return (
                claim.effective_alias.clone(),
                claim.source,
                "signed",
                None,
            );
        }
    }
    (
        super::network_management::stable_environment_alias(device),
        EnvironmentAliasSource::StableId,
        "none",
        None,
    )
}
fn alias_confirmation_eligible(result: &PeerSyncResult) -> bool {
    result.events_complete
        && !result.local_missing_originals
        && !result.peer_missing_originals
        && result.local_projection_complete != Some(false)
        && result.peer_projection_complete != Some(false)
}
struct Shared {
    generation: u64,
    addresses: Vec<SocketAddr>,
    progress: HashMap<(ProfileId, DeviceId), Progress>,
    forced: HashSet<(ProfileId, DeviceId)>,
    candidates: HashMap<DeviceId, Vec<Candidate>>,
    // Unverified advertisements stay outside route selection and auto-sync.
    nearby: HashMap<NearbyKey, NearbyCandidate>,
    observed_aliases: HashMap<(DeviceId, String), ObservedAlias>,
    route_cursor: usize,
    history_cursor: usize,
    auto_deferred: bool,
    auto_error: Option<&'static str>,
    #[cfg(test)]
    auto_yields: usize,
    #[cfg(test)]
    auto_tick_paused: bool,
}
struct Running {
    cancel: PeerCancellation,
    task: JoinHandle<()>,
    incoming: Arc<super::original_transfer::TransferCompletion>,
    joined: bool,
}
impl Drop for Running {
    fn drop(&mut self) {
        self.cancel.cancel();
        self.incoming.close();
    }
}
impl Running {
    async fn drain(&mut self) -> Result<(), HostError> {
        let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
        self.cancel.cancel();
        let mut failed = false;
        if !self.joined {
            match tokio::time::timeout_at(deadline, &mut self.task).await {
                Ok(result) => failed = result.is_err(),
                Err(_) => {
                    self.task.abort();
                    let _ = (&mut self.task).await;
                    failed = true;
                }
            }
            self.joined = true;
        }
        self.incoming.close();
        self.incoming
            .wait_closed(deadline.saturating_duration_since(tokio::time::Instant::now()))
            .await?;
        if failed {
            Err(HostError::Shutdown)
        } else {
            Ok(())
        }
    }
}
pub struct PeerNetwork {
    activity: tokio::sync::watch::Sender<recovery::Activity>,
    host: Arc<BetaHost>,
    owner: Session,
    lifecycle: tokio::sync::Mutex<Option<Running>>,
    control: tokio::sync::Mutex<()>,
    shared: Arc<Mutex<Shared>>,
    scan: Arc<Mutex<ScanState>>,
    originals: Arc<original_network::OriginalJobs>,
    restore_wake: Arc<tokio::sync::Notify>,
}
impl Drop for PeerNetwork {
    fn drop(&mut self) {
        self.originals.cancel_all();
        if let Ok(mut scan) = self.scan.lock() {
            scan.generation = scan.generation.wrapping_add(1);
            if let Some(cancel) = scan.cancel.take() {
                cancel.cancel();
            }
            if let Some(mut result) = scan.result.take() {
                if result.finished_at_ms == 0 {
                    result.cancelled = true;
                    result.stage = "cancelled";
                    result.finished_at_ms = now();
                }
                scan.result = Some(result);
            }
            scan.active_id = None;
        }
        drop(self.lifecycle.get_mut().take());
    }
}
#[derive(Clone)]
struct Worker {
    activity: tokio::sync::watch::Sender<recovery::Activity>,
    host: Arc<BetaHost>,
    owner: Session,
    shared: Arc<Mutex<Shared>>,
    originals: Arc<original_network::OriginalJobs>,
    restore_wake: Arc<tokio::sync::Notify>,
}
struct RouteSnapshot {
    available: Vec<Route>,
    missing: Vec<(ProfileId, DeviceId)>,
}
struct Busy {
    shared: Arc<Mutex<Shared>>,
    key: (ProfileId, DeviceId),
    generation: u64,
    id: Uuid,
}
impl Busy {
    fn update(&self, update: impl FnOnce(&mut Progress)) -> Result<(), HostError> {
        let mut state = self.shared.lock().map_err(|_| HostError::StatePoisoned)?;
        if state.generation != self.generation {
            return Err(HostError::PeerCancelled);
        }
        let progress = state
            .progress
            .get_mut(&self.key)
            .filter(|progress| progress.busy_id == Some(self.id))
            .ok_or(HostError::PeerCancelled)?;
        update(progress);
        Ok(())
    }

    fn endpoint(&self, address: SocketAddr, stage: SyncStage, ordinal: usize) -> Result<(), HostError> {
        self.update(|progress| {
            progress.connection = match stage {
                SyncStage::Dial | SyncStage::Tls | SyncStage::Probe => "connecting",
                SyncStage::Sync | SyncStage::SaveRoute => "syncing",
            };
            if let Some(attempt) = progress.last_outbound_attempt.as_mut() {
                attempt.current_address = Some(address);
                attempt.current_stage = Some(stage);
                attempt.endpoint_index = Some(ordinal);
            }
        })
    }

    fn record(&self, endpoint: SyncEndpointAttempt) -> Result<(), HostError> {
        self.update(|progress| {
            if let Some(attempt) = progress.last_outbound_attempt.as_mut()
                && attempt.endpoints.len() < MAX_ROUTE_ENDPOINTS
            {
                attempt.endpoints.push(endpoint);
            }
        })
    }
}

impl Drop for Busy {
    fn drop(&mut self) {
        if let Ok(mut state) = self.shared.lock() {
            if state.generation != self.generation {
                return;
            }
            if let Some(p) = state.progress.get_mut(&self.key) {
                if p.busy_id == Some(self.id) {
                    if let Some(cancel) = p.attempt_cancel.take() {
                        cancel.cancel();
                    }
                    p.busy = false;
                    p.history_pending = false;
                    p.busy_id = None;
                    if matches!(p.connection, "connecting" | "syncing") {
                        p.connection = "waiting";
                    }
                    if let Some(attempt) = p.last_outbound_attempt.as_mut() {
                        attempt.finish(SyncOutcome::Interrupted, Some("cancelled"));
                    }
                }
            }
        }
    }
}
const CANDIDATE_TTL: Duration = Duration::from_secs(30);
const MAX_CANDIDATE_DEVICES: usize = 64;
const MAX_DEVICE_CANDIDATES: usize = 4;

// Bounded, user-triggered nearby scanning. Passive discovery stays cheap and
// automatic; only an explicit user scan is allowed to probe the selected scopes.
const MAX_SCAN_INTERFACES: usize = 8;
const MAX_SCAN_HOSTS: usize = 1024;
const MAX_SCAN_IN_FLIGHT: usize = 32;
// The scan already bounds how many hosts it can reach, so the address list does
// not need a second, smaller cap. A tighter cap here discarded findings the
// count still reported, and the page could only say "N more not shown" while
// holding no way to show them: a promise the UI could not keep.
const MAX_SCAN_DISCOVERED_ADDRESSES: usize = MAX_SCAN_HOSTS;
const MAX_SCAN_PEER_TRANSPORT_CANDIDATES: usize = 64;
// A mesh route can cost ~200 ms per round trip, so a probe needs room for a TCP
// handshake plus a TLS handshake over that link. 800 ms covered only the first
// steps: a reachable peer over EasyTier came back as an unverified open port.
const SCAN_REQUEST_TIMEOUT: Duration = Duration::from_millis(3000);
const SCAN_TOTAL_BUDGET: Duration = Duration::from_secs(15);
const MIN_MANUAL_SCAN_PREFIX: u8 = 8;
const MIN_INTERFACE_SCAN_PREFIX: u8 = 8;
const SCAN_SERVICE_PORT: u16 = 43344;

/// A discovered local interface scope. Only eligible IPv4 scopes are scanned;
/// excluded scopes keep their reason so the UI can explain why.
#[derive(Debug, Clone, Serialize)]
pub struct ScanScope {
    pub scope_id: String,
    pub interface_name: String,
    pub kind: &'static str,
    pub prefix: u8,
    pub eligible: bool,
    pub network: String,
    pub reason: Option<&'static str>,
}

/// One finite scan. `finished_at_ms` is `0` while the scan is still running.
#[derive(Debug, Clone, Serialize)]
pub struct NetworkScanResult {
    pub scan_id: Uuid,
    pub started_at_ms: i64,
    pub finished_at_ms: i64,
    pub stage: &'static str,
    pub scopes: Vec<ScanScope>,
    pub attempted: usize,
    pub discovered: usize,
    pub skipped: usize,
    pub cancelled: bool,
    pub discovered_addresses: Vec<String>,
    /// Endpoints that completed the Beta Peer Transport TLS/ALPN identity
    /// handshake. This proves current key possession, not profile membership
    /// or trust against an invitation.
    pub peer_transport_count: usize,
    /// Bounded, displayable sample of protocol-identified endpoints.
    pub peer_transport_candidates: Vec<ScanPeerTransportCandidate>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ScanPeerTransportCandidate {
    pub address: String,
    pub fingerprint_sha256: String,
    pub service_version: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub device_id: Option<DeviceId>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub effective_alias: Option<String>,
}

#[derive(Debug, Clone)]
struct ScanRequest {
    scope_id: String,
    interface_name: String,
    kind: &'static str,
    network: Ipv4Addr,
    prefix: u8,
}

#[derive(Clone, Default)]
struct ScanState {
    generation: u64,
    active_id: Option<Uuid>,
    cancel: Option<PeerCancellation>,
    result: Option<NetworkScanResult>,
}

impl ScanState {
    fn snapshot(&self, scan_id: Uuid) -> Option<NetworkScanResult> {
        let result = self.result.as_ref()?;
        if result.scan_id != scan_id {
            return None;
        }
        Some(result.clone())
    }

    fn active_result(&mut self, generation: u64, scan_id: Uuid) -> Option<&mut NetworkScanResult> {
        if self.generation != generation || self.active_id != Some(scan_id) {
            return None;
        }
        self.result.as_mut().filter(|result| result.scan_id == scan_id && result.finished_at_ms == 0)
    }
}

impl NetworkScanResult {
    fn record_probe(&mut self, address: SocketAddr, probe: PeerTransportScanProbe) {
        let address = address.to_string();
        match probe {
            PeerTransportScanProbe::Closed | PeerTransportScanProbe::Cancelled => return,
            PeerTransportScanProbe::OpenUnverified => self.discovered_addresses.push(address),
            PeerTransportScanProbe::PeerTransport(identity) => {
                self.discovered_addresses.insert(self.peer_transport_count, address.clone());
                self.peer_transport_count += 1;
                if self.peer_transport_candidates.len() < MAX_SCAN_PEER_TRANSPORT_CANDIDATES {
                    self.peer_transport_candidates.push(ScanPeerTransportCandidate {
                        address,
                        fingerprint_sha256: identity.fingerprint_sha256,
                        service_version: identity.service_version,
                        device_id: identity.greeting.as_ref().map(|greeting| greeting.device_id),
                        effective_alias: identity.greeting.and_then(|greeting| greeting.effective_alias),
                    });
                }
            }
        }
        self.discovered += 1;
        debug_assert!(self.discovered_addresses.len() <= MAX_SCAN_DISCOVERED_ADDRESSES);
    }
}

fn mask_ipv4(ip: Ipv4Addr, prefix: u8) -> Ipv4Addr {
    let mask = if prefix == 0 {
        0u32
    } else {
        u32::MAX << (32 - prefix)
    };
    Ipv4Addr::from(u32::from(ip) & mask)
}

fn scan_cidr_string(network: Ipv4Addr, prefix: u8) -> String {
    let network = mask_ipv4(network, prefix);
    format!("{network}/{prefix}")
}

fn scan_kind_priority(kind: &str) -> u8 {
    match kind {
        "easytier" | "manual" => 0,
        "overlay" => 1,
        "physical_lan" => 2,
        _ => 3,
    }
}

fn scan_scope_host_count(prefix: u8) -> u64 {
    let total = if prefix == 0 {
        1u64 << 32
    } else if prefix <= 32 {
        1u64 << (32 - prefix)
    } else {
        u64::MAX
    };
    total.saturating_sub(if prefix < 31 { 2 } else { 0 })
}

fn scan_request_priority(request: &ScanRequest) -> (u8, u64, u32, String) {
    (
        scan_kind_priority(request.kind),
        scan_scope_host_count(request.prefix),
        u32::from(request.network),
        request.interface_name.clone(),
    )
}

fn sanitize_scope_name(name: &str) -> String {
    let mut out = String::new();
    for ch in name.chars() {
        if out.len() >= 24 {
            break;
        }
        if ch.is_ascii_alphanumeric() || ch == '-' || ch == '_' || ch == '.' {
            out.push(ch);
        } else {
            out.push('_');
        }
    }
    if out.is_empty() {
        out.push_str("iface");
    }
    out
}

fn stable_scope_hash(value: &str) -> String {
    let mut hash = 0xcbf2_9ce4_8422_2325u64;
    for byte in value.as_bytes() {
        hash ^= *byte as u64;
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    format!("{hash:016x}")
}

/// Stable, bounded, collision-resistant key: canonical network/IP first, then
/// a short display name and a 64-bit FNV hash of the full raw identity.
fn derive_scope_id(interface_name: &str, key: &str) -> String {
    let hash = stable_scope_hash(&format!("{key}\u{0}{interface_name}"));
    format!("{key}:{}:{hash}", sanitize_scope_name(interface_name))
}

fn is_easytier_interface(name: &str) -> bool {
    name.to_ascii_lowercase().contains("easytier")
}

fn is_overlay_interface(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    lower.starts_with("et_")
        || lower.contains("tailscale")
        || lower.contains("zerotier")
        || lower.contains("wireguard")
        || lower.contains("nordlynx")
        || lower.contains("mullvad")
        || lower.starts_with("tun")
        || lower.starts_with("tap")
        || lower.starts_with("utun")
        || lower.starts_with("wg")
        || lower.starts_with("zt")
}

fn is_virtual_or_wsl_interface(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    lower.contains("wsl")
        || lower.contains("vethernet")
        || lower.contains("docker")
        || lower.contains("vmnet")
        || lower.contains("vbox")
        || lower.contains("vmware")
        || lower.contains("hyper-v")
        || lower.contains("hyperv")
        || lower.contains("virtual")
}

fn classify_scan_interface(
    name: &str,
    ip: IpAddr,
) -> (&'static str, bool, Option<&'static str>) {
    if ip.is_loopback() {
        return ("other", false, Some("loopback"));
    }
    if ip.is_unspecified() {
        return ("other", false, Some("unspecified_address"));
    }
    if ip.is_multicast() {
        return ("other", false, Some("multicast_address"));
    }
    match ip {
        IpAddr::V4(v4) if v4.is_broadcast() => return ("other", false, Some("broadcast_address")),
        IpAddr::V4(v4) if v4.is_link_local() => return ("other", false, Some("link_local_address")),
        IpAddr::V6(v6) if v6.is_unicast_link_local() => {
            return ("other", false, Some("link_local_address"))
        }
        IpAddr::V6(_) => return ("other", false, Some("ipv6_not_scanned")),
        IpAddr::V4(_) => {}
    }
    if is_virtual_or_wsl_interface(name) {
        return ("other", false, Some("virtual_interface"));
    }
    if is_easytier_interface(name) {
        return ("easytier", true, None);
    }
    if is_overlay_interface(name) {
        return ("overlay", true, None);
    }
    ("physical_lan", true, None)
}

fn build_scan_scopes_from(
    interfaces: impl Iterator<Item = (String, IpAddr, Option<u8>)>,
) -> Vec<ScanScope> {
    let mut output = Vec::new();
    let mut seen_scope_ids = HashSet::new();
    for (name, ip, interface_prefix) in interfaces {
        let (kind, mut eligible, mut reason) = classify_scan_interface(&name, ip);
        let (scope_id, prefix, network, valid_ipv4_prefix) = match ip {
            IpAddr::V4(v4) => {
                match interface_prefix.filter(|prefix| *prefix <= 32) {
                    Some(prefix) => {
                        let network = scan_cidr_string(v4, prefix);
                        (derive_scope_id(&name, &network), prefix, network, true)
                    }
                    None => (
                        derive_scope_id(&name, &v4.to_string()),
                        0u8,
                        String::new(),
                        false,
                    ),
                }
            }
            IpAddr::V6(_) => (
                derive_scope_id(&name, &ip.to_string()),
                0u8,
                String::new(),
                false,
            ),
        };
        if eligible && matches!(ip, IpAddr::V4(_)) && !valid_ipv4_prefix {
            eligible = false;
            reason = Some("invalid_netmask");
        } else if eligible && prefix < MIN_INTERFACE_SCAN_PREFIX {
            eligible = false;
            reason = Some("scope_too_broad");
        } else if eligible && prefix == 32 {
            eligible = false;
            reason = Some("no_remote_hosts");
        }
        if !seen_scope_ids.insert(scope_id.clone()) {
            continue;
        }
        output.push(ScanScope {
            scope_id,
            interface_name: name,
            kind,
            prefix,
            eligible,
            network,
            reason,
        });
    }
    // Keep the highest-value ranges inside the hard selectable-scope cap.
    output.sort_by_key(|scope| (
        !scope.eligible,
        scan_kind_priority(scope.kind),
        scan_scope_host_count(scope.prefix),
        scope.interface_name.clone(),
    ));
    // Extra eligible interfaces stay visible as explanatory ineligible rows.
    let mut eligible_seen = 0usize;
    for scope in &mut output {
        if scope.eligible {
            if eligible_seen >= MAX_SCAN_INTERFACES {
                scope.eligible = false;
                scope.reason = Some("scope_limit");
            } else {
                eligible_seen += 1;
            }
        }
    }
    output.sort_by_key(|scope| (
        !scope.eligible,
        scan_kind_priority(scope.kind),
        scan_scope_host_count(scope.prefix),
        scope.interface_name.clone(),
    ));
    output
}

fn discover_scan_scopes() -> Vec<ScanScope> {
    build_scan_scopes_from(
        if_addrs::get_if_addrs()
            .unwrap_or_default()
            .into_iter()
            .map(|interface| {
                let name = interface.name;
                match interface.addr {
                    if_addrs::IfAddr::V4(address) => (name, IpAddr::V4(address.ip), Some(address.prefixlen)),
                    if_addrs::IfAddr::V6(address) => (name, IpAddr::V6(address.ip), None),
                }
            }),
    )
}

fn parse_ipv4_cidr(value: &str) -> Result<(Ipv4Addr, u8), HostError> {
    let value = value.trim();
    let Some((ip, prefix)) = value.split_once('/') else {
        return Err(HostError::InvalidRequest);
    };
    let ip = ip.parse::<Ipv4Addr>().map_err(|_| HostError::InvalidRequest)?;
    let prefix = prefix.parse::<u8>().map_err(|_| HostError::InvalidRequest)?;
    if prefix > 32 {
        return Err(HostError::InvalidRequest);
    }
    Ok((mask_ipv4(ip, prefix), prefix))
}

fn reject_unsafe_scan_network(network: Ipv4Addr) -> Result<(), HostError> {
    if network.is_unspecified()
        || network.is_loopback()
        || network.is_link_local()
        || network.is_broadcast()
        || network.is_multicast()
    {
        return Err(HostError::InvalidScanScope);
    }
    Ok(())
}

fn build_scan_requests(
    scope_ids: Vec<String>,
    manual_cidrs: Vec<String>,
    discovered: &[ScanScope],
) -> Result<Vec<ScanRequest>, HostError> {
    let mut requests: Vec<ScanRequest> = Vec::new();
    let mut seen_scope_ids = HashSet::new();
    for id in scope_ids {
        let id = id.trim();
        if id.is_empty() {
            return Err(HostError::InvalidRequest);
        }
        if !seen_scope_ids.insert(id.to_string()) {
            continue;
        }
        let scope = discovered
            .iter()
            .find(|scope| scope.scope_id == id)
            .ok_or(HostError::InvalidRequest)?;
        if !scope.eligible {
            return Err(HostError::InvalidRequest);
        }
        let (network, prefix) = parse_ipv4_cidr(&scope.network)?;
        requests.push(ScanRequest {
            scope_id: scope.scope_id.clone(),
            interface_name: scope.interface_name.clone(),
            kind: scope.kind,
            network,
            prefix,
        });
    }
    let mut manual_requests = Vec::new();
    let mut seen_manual = HashSet::new();
    for cidr in manual_cidrs {
        let cidr = cidr.trim();
        if cidr.is_empty() {
            continue;
        }
        let (network, prefix) = parse_ipv4_cidr(cidr)?;
        if prefix < MIN_MANUAL_SCAN_PREFIX {
            return Err(HostError::InvalidRequest);
        }
        reject_unsafe_scan_network(network)?;
        if !seen_manual.insert((network, prefix)) {
            continue;
        }
        manual_requests.push(ScanRequest {
            scope_id: format!("manual:{}", scan_cidr_string(network, prefix)),
            interface_name: cidr.to_string(),
            kind: "manual",
            network,
            prefix,
        });
    }
    manual_requests.sort_by_key(|request| (
        scan_scope_host_count(request.prefix),
        u32::from(request.network),
    ));
    requests.sort_by_key(scan_request_priority);
    let requests = manual_requests.into_iter().chain(requests).collect::<Vec<_>>();
    if requests.is_empty() {
        return Err(HostError::InvalidRequest);
    }
    if requests.len() > MAX_SCAN_INTERFACES {
        return Err(HostError::InvalidRequest);
    }
    Ok(requests)
}

/// Per-host safety gate. Broad manual CIDRs (for example `169.0.0.0/8`) can
/// still contain loopback/link-local/special ranges after masking, so the scan
/// loop must reject those hosts one by one instead of trusting the base only.
fn unsafe_scan_host(addr: Ipv4Addr) -> bool {
    addr.is_unspecified()
        || addr.is_loopback()
        || addr.is_link_local()
        || addr.is_broadcast()
        || addr.is_multicast()
}

struct EnumeratedHosts {
    hosts: Vec<Ipv4Addr>,
    skipped: usize,
}

fn enumerate_scan_hosts(
    network: Ipv4Addr,
    prefix: u8,
    self_ips: &HashSet<Ipv4Addr>,
    scheduled: &mut HashSet<Ipv4Addr>,
    remaining_budget: usize,
) -> EnumeratedHosts {
    let base = u32::from(network) as u64;
    let total = if prefix == 0 {
        1u64 << 32
    } else {
        1u64 << (32 - prefix)
    };
    let first = if prefix >= 31 { 0u64 } else { 1u64 };
    let last = if prefix >= 31 {
        total.saturating_sub(1)
    } else {
        total.saturating_sub(2)
    };
    let mut hosts = Vec::new();
    let mut skipped = 0usize;
    if prefix < 31 {
        skipped += 1; // network address
    }
    if prefix < 31 && total >= 2 {
        skipped += 1; // broadcast address
    }
    let mut offset = first;
    while offset <= last {
        if hosts.len() >= remaining_budget {
            skipped = skipped.saturating_add(
                (last - offset + 1).min(usize::MAX as u64) as usize,
            );
            break;
        }
        let addr = Ipv4Addr::from((base + offset) as u32);
        if unsafe_scan_host(addr) {
            skipped += 1;
        } else if self_ips.contains(&addr) {
            skipped += 1;
        } else if !scheduled.insert(addr) {
            skipped += 1;
        } else {
            hosts.push(addr);
        }
        offset += 1;
    }
    EnumeratedHosts { hosts, skipped }
}

fn scan_scope_from_request(request: &ScanRequest) -> ScanScope {
    ScanScope {
        scope_id: request.scope_id.clone(),
        interface_name: request.interface_name.clone(),
        kind: request.kind,
        prefix: request.prefix,
        eligible: true,
        network: scan_cidr_string(request.network, request.prefix),
        reason: None,
    }
}

fn local_scan_self_ips() -> HashSet<Ipv4Addr> {
    if_addrs::get_if_addrs()
        .unwrap_or_default()
        .into_iter()
        .filter_map(|interface| match interface.ip() {
            IpAddr::V4(ip)
                if !ip.is_loopback()
                    && !ip.is_unspecified()
                    && !ip.is_multicast()
                    && !ip.is_broadcast()
                    && !ip.is_link_local() =>
            {
                Some(ip)
            }
            _ => None,
        })
        .collect()
}

#[cfg(test)]
async fn tcp_probe_open(
    address: SocketAddr,
    timeout: Duration,
    cancel: &PeerCancellation,
) -> bool {
    tokio::select! {
        _ = cancel.cancelled() => false,
        result = tokio::time::timeout(timeout, TcpStream::connect(address)) => {
            matches!(result, Ok(Ok(_stream)))
        }
    }
}

/// One finite peer-transport probe pass. It never writes routes, memberships,
/// grants or facts; non-peer open ports remain unverified candidates.
/// This pass opens no additional UDP socket.
fn scan_targets(
    service_port: u16,
    scopes: &[ScanRequest],
    self_ips: &HashSet<Ipv4Addr>,
) -> (Vec<SocketAddr>, usize) {
    let mut scheduled: HashSet<Ipv4Addr> = HashSet::new();
    let mut hosts: Vec<Ipv4Addr> = Vec::new();
    let mut skipped = 0usize;
    for (scope_index, scope) in scopes.iter().enumerate() {
        let remaining_total = MAX_SCAN_HOSTS.saturating_sub(hosts.len());
        let remaining_scopes = scopes.len().saturating_sub(scope_index).max(1);
        let remaining = remaining_total.div_ceil(remaining_scopes);
        let enumerated =
            enumerate_scan_hosts(scope.network, scope.prefix, self_ips, &mut scheduled, remaining);
        skipped = skipped.saturating_add(enumerated.skipped);
        hosts.extend(enumerated.hosts);
        if hosts.len() >= MAX_SCAN_HOSTS {
            break;
        }
    }

    let targets = hosts.into_iter().map(|host| SocketAddr::new(IpAddr::V4(host), service_port)).collect();
    (targets, skipped)
}

async fn run_scan_probe(
    scan_id: Uuid,
    generation: u64,
    hosts: Vec<SocketAddr>,
    cancel: &PeerCancellation,
    progress: &Mutex<ScanState>,
) {
    let deadline = tokio::time::Instant::now() + SCAN_TOTAL_BUDGET;
    let mut join_set = JoinSet::new();
    let mut host_index = 0usize;

    loop {
        {
            let Ok(mut state) = progress.lock() else { return };
            let Some(snapshot) = state.active_result(generation, scan_id) else { return };
            while host_index < hosts.len() && join_set.len() < MAX_SCAN_IN_FLIGHT
                && !cancel.is_cancelled() && tokio::time::Instant::now() < deadline
            {
                let address = hosts[host_index];
                host_index += 1;
                let probe_cancel = cancel.clone();
                join_set.spawn(async move {
                    let probe = probe_peer_transport(address, SCAN_REQUEST_TIMEOUT, &probe_cancel).await;
                    (address, probe)
                });
            }
            snapshot.attempted = host_index;
        }
        let completed = tokio::select! {
            biased;
            _ = cancel.cancelled() => break,
            _ = tokio::time::sleep_until(deadline) => break,
            result = join_set.join_next() => result,
        };
        let Some(result) = completed else { break };
        if let Ok((address, probe)) = result {
            let Ok(mut state) = progress.lock() else { return };
            let Some(snapshot) = state.active_result(generation, scan_id) else { return };
            if cancel.is_cancelled() {
                break;
            }
            snapshot.record_probe(address, probe);
        }
    }
    join_set.shutdown().await;
    let Ok(mut state) = progress.lock() else { return };
    let Some(snapshot) = state.active_result(generation, scan_id) else { return };
    snapshot.skipped = snapshot.skipped.saturating_add(hosts.len() - host_index);
    snapshot.cancelled = cancel.is_cancelled();
    snapshot.stage = if snapshot.cancelled { "cancelled" } else { "complete" };
    snapshot.finished_at_ms = now();
    state.active_id = None;
    state.cancel = None;
}

const DISCOVERY_PROTOCOL_V1: &str = "exomind-discovery/1";
const DISCOVERY_PROTOCOL_V2: &str = "exomind-discovery/2";
const DISCOVERY_ALIAS_DOMAIN: &[u8] = b"exomind-discovery-alias/2\0";

#[derive(Debug, Clone, PartialEq, Eq)]
struct AnnouncementAlias {
    effective_alias: String,
    source: EnvironmentAliasSource,
    revision: u64,
}

#[derive(Debug, Clone)]
struct Announcement {
    device_id: DeviceId,
    fingerprint_sha256: String,
    listen_port: u16,
    alias: Option<AnnouncementAlias>,
}

#[derive(Serialize)]
struct LegacyAnnouncement<'a> {
    protocol: &'static str,
    device_id: DeviceId,
    fingerprint_sha256: &'a str,
    listen_port: u16,
}

#[derive(Serialize)]
struct EnrichedAnnouncement<'a> {
    protocol: &'static str,
    device_id: DeviceId,
    fingerprint_sha256: &'a str,
    listen_port: u16,
    effective_alias: &'a str,
    alias_source: EnvironmentAliasSource,
    alias_revision: u64,
    signer_spki_der_base64: &'a str,
    signature_base64: &'a str,
}

#[derive(Serialize)]
struct EnrichedAnnouncementPayload<'a> {
    protocol: &'static str,
    device_id: DeviceId,
    fingerprint_sha256: &'a str,
    listen_port: u16,
    effective_alias: &'a str,
    alias_source: EnvironmentAliasSource,
    alias_revision: u64,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct LegacyAnnouncementWire {
    protocol: String,
    device_id: DeviceId,
    fingerprint_sha256: String,
    listen_port: u16,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct EnrichedAnnouncementWire {
    protocol: String,
    device_id: DeviceId,
    fingerprint_sha256: String,
    listen_port: u16,
    effective_alias: String,
    alias_source: EnvironmentAliasSource,
    alias_revision: u64,
    signer_spki_der_base64: String,
    signature_base64: String,
}

impl Announcement {
    fn legacy_bytes(&self) -> Option<Vec<u8>> {
        serde_json::to_vec(&LegacyAnnouncement {
            protocol: DISCOVERY_PROTOCOL_V1,
            device_id: self.device_id,
            fingerprint_sha256: &self.fingerprint_sha256,
            listen_port: self.listen_port,
        })
        .ok()
    }

    fn enriched_bytes(&self, identity: &super::Identity) -> Option<Vec<u8>> {
        let alias = self.alias.as_ref()?;
        let payload = EnrichedAnnouncementPayload {
            protocol: DISCOVERY_PROTOCOL_V2,
            device_id: self.device_id,
            fingerprint_sha256: &self.fingerprint_sha256,
            listen_port: self.listen_port,
            effective_alias: &alias.effective_alias,
            alias_source: alias.source,
            alias_revision: alias.revision,
        };
        let mut message = DISCOVERY_ALIAS_DOMAIN.to_vec();
        message.extend(serde_json::to_vec(&payload).ok()?);
        let signature = identity.sign_message(&message).ok()?;
        serde_json::to_vec(&EnrichedAnnouncement {
            protocol: DISCOVERY_PROTOCOL_V2,
            device_id: self.device_id,
            fingerprint_sha256: &self.fingerprint_sha256,
            listen_port: self.listen_port,
            effective_alias: &alias.effective_alias,
            alias_source: alias.source,
            alias_revision: alias.revision,
            signer_spki_der_base64: &BASE64.encode(&identity.info.spki_der),
            signature_base64: &BASE64.encode(signature),
        })
        .ok()
    }
}

fn parse_announcement(bytes: &[u8]) -> Option<Announcement> {
    if let Ok(value) = serde_json::from_slice::<EnrichedAnnouncementWire>(bytes) {
        if value.protocol == DISCOVERY_PROTOCOL_V2 {
            let spki = BASE64.decode(value.signer_spki_der_base64).ok()?;
            let signature = BASE64.decode(value.signature_base64).ok()?;
            if spki.len() > 64 || signature.len() != 64 {
                return None;
            }
            let signer = super::DeviceIdentityInfo {
                device_id: value.device_id,
                spki_der: spki,
                fingerprint_sha256: value.fingerprint_sha256.clone(),
            };
            let normalized =
                super::network_management::normalize_environment_alias(&value.effective_alias)
                    .ok()?;
            if normalized != value.effective_alias {
                return None;
            }
            let payload = EnrichedAnnouncementPayload {
                protocol: DISCOVERY_PROTOCOL_V2,
                device_id: value.device_id,
                fingerprint_sha256: &value.fingerprint_sha256,
                listen_port: value.listen_port,
                effective_alias: &value.effective_alias,
                alias_source: value.alias_source,
                alias_revision: value.alias_revision,
            };
            let mut message = DISCOVERY_ALIAS_DOMAIN.to_vec();
            message.extend(serde_json::to_vec(&payload).ok()?);
            super::identity::verify_message(&signer, &message, &signature).ok()?;
            return Some(Announcement {
                device_id: value.device_id,
                fingerprint_sha256: value.fingerprint_sha256,
                listen_port: value.listen_port,
                alias: Some(AnnouncementAlias {
                    effective_alias: normalized,
                    source: value.alias_source,
                    revision: value.alias_revision,
                }),
            });
        }
    }
    let value = serde_json::from_slice::<LegacyAnnouncementWire>(bytes).ok()?;
    if value.protocol != DISCOVERY_PROTOCOL_V1 {
        return None;
    }
    Some(Announcement {
        device_id: value.device_id,
        fingerprint_sha256: value.fingerprint_sha256,
        listen_port: value.listen_port,
        alias: None,
    })
}

fn discovery_frames(
    identity: &super::Identity,
    listen_port: u16,
    alias: Option<AnnouncementAlias>,
) -> (Option<Vec<u8>>, Option<Vec<u8>>) {
    let identity_info = &identity.info;
    let base = Announcement {
        device_id: identity_info.device_id,
        fingerprint_sha256: identity_info.fingerprint_sha256.clone(),
        listen_port,
        alias: None,
    };
    // Legacy discovery is independent of alias/wire-signing availability.
    let legacy = base.legacy_bytes();
    let enriched = alias.and_then(|alias| {
        Announcement {
            device_id: identity_info.device_id,
            fingerprint_sha256: identity_info.fingerprint_sha256.clone(),
            listen_port,
            alias: Some(alias),
        }
        .enriched_bytes(identity)
    });
    (legacy, enriched)
}

fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis()
        .min(i64::MAX as u128) as i64
}
fn error_code(error: &HostError) -> &'static str {
    if let Some(kind) = error.peer_transport_failure() {
        return kind.code();
    }
    match error {
        HostError::PeerProtocolMismatch => "protocol_mismatch",
        HostError::PeerTimeout => "peer_timeout",
        HostError::PeerMembershipConflict => "membership_conflict",
        HostError::PeerBusy => "peer_busy",
        HostError::PeerNetworkDisabled => "peer_network_disabled",
        HostError::PeerMembershipDenied
        | HostError::Forbidden
        | HostError::Unauthorized => "membership_denied",
        // The split membership refusals are still denials on the wire; they only
        // exist so this Host can tell its own state apart when it reports why a
        // sync failed. Collapsing them here keeps every peer-facing code stable.
        HostError::PeerMemberMissing => "member_missing",
        HostError::PeerMemberRevoked => "member_revoked",
        HostError::PeerMemberPinMismatch => "member_pin_mismatch",
        HostError::PeerMemberNotReady => "member_not_ready",
        HostError::PeerMemberGenerationStale => "member_generation_stale",
        HostError::PeerSyncResetRequired => "peer_reset_required",
        HostError::Core(exomind_core::CoreError::OriginEpochChanged) => "origin_epoch_changed",
        HostError::PeerSyncRecoveryRequired | HostError::PeerMembershipRecoveryRequired => {
            "network_recovery_required"
        }
        HostError::PeerTransportUnavailable => "unreachable",
        HostError::PeerConnectionLost => "connection_lost",
        HostError::PeerJoinConfirmationLost => "join_confirmation_lost",
        HostError::PeerRouteMissing => "peer_route_missing",
        HostError::PeerRemoteUnavailable => "peer_remote_unavailable",
        HostError::PeerMembershipUnavailable => "membership_storage_unavailable",
        HostError::PeerSyncUnavailable => "sync_storage_unavailable",
        HostError::Database(_) | HostError::Filesystem(_) | HostError::Serialization(_) => {
            "storage_error"
        }
        HostError::Core(
            exomind_core::CoreError::EventConflict
            | exomind_core::CoreError::ReplicationConflict { .. },
        ) => "data_conflict",
        HostError::Stopped | HostError::PeerCancelled => "stopped",
        _ => "sync_failed",
    }
}
fn join_route_error_priority(error: &HostError) -> u8 {
    match error {
        HostError::Stopped | HostError::PeerCancelled => 3,
        HostError::PeerPinMismatch => 2,
        HostError::PeerTls => 1,
        _ => 0,
    }
}
const MAX_SHAREABLE_ENDPOINTS: usize = 7;
const MAX_INVITATION_ENDPOINT_REPORTS: usize = 8;
fn listener_endpoints(_host: &BetaHost, listener: SocketAddr) -> Vec<SocketAddr> {
    #[cfg(test)]
    if _host.peers.dial_table.get().is_some() {
        return vec![listener];
    }
    endpoints(listener)
}

fn interface_ips(listener: SocketAddr) -> Vec<IpAddr> {
    let mut ips: Vec<IpAddr> = if_addrs::get_if_addrs()
        .unwrap_or_default()
        .into_iter()
        .map(|i| i.ip())
        .filter(|ip| {
            ip.is_ipv4() == listener.is_ipv4()
                && !ip.is_unspecified()
                && !ip.is_multicast()
                && !ip.is_loopback()
                && !matches!(ip, IpAddr::V6(v) if v.is_unicast_link_local())
        })
        .collect();
    ips.sort_by_key(|ip| match ip {
        IpAddr::V4(v) if v.octets()[0] == 192 => (0, ip.to_string()),
        IpAddr::V4(_) => (1, ip.to_string()),
        IpAddr::V6(_) => (2, ip.to_string()),
    });
    ips.dedup();
    ips
}

fn canonical_ip(ip: IpAddr) -> IpAddr {
    match ip {
        IpAddr::V6(ip) => ip
            .to_ipv4_mapped()
            .map(IpAddr::V4)
            .unwrap_or(IpAddr::V6(ip)),
        v4 => v4,
    }
}

pub(super) fn is_shareable_endpoint(address: SocketAddr) -> bool {
    match canonical_ip(address.ip()) {
        IpAddr::V4(ip) => {
            address.port() != 0
                && !ip.is_unspecified()
                && !ip.is_multicast()
                && !ip.is_broadcast()
                && !ip.is_loopback()
                && !ip.is_link_local()
        }
        IpAddr::V6(ip) => {
            address.port() != 0
                && !ip.is_unspecified()
                && !ip.is_multicast()
                && !ip.is_loopback()
                && !ip.is_unicast_link_local()
        }
    }
}

fn non_shareable_code(address: SocketAddr) -> &'static str {
    let ip = canonical_ip(address.ip());
    if address.port() == 0 {
        "invalid_port"
    } else if ip.is_unspecified() {
        "unspecified_address"
    } else if ip.is_multicast() {
        "multicast_address"
    } else if matches!(ip, IpAddr::V4(ip) if ip.is_broadcast()) {
        "broadcast_address"
    } else if ip.is_loopback() {
        "loopback_not_shareable"
    } else if matches!(ip, IpAddr::V4(ip) if ip.is_link_local())
        || matches!(ip, IpAddr::V6(ip) if ip.is_unicast_link_local())
    {
        "link_local_address"
    } else {
        "not_shareable"
    }
}

/// Local diagnostic endpoints retain loopback for same-host verification.
fn endpoints(listener: SocketAddr) -> Vec<SocketAddr> {
    let port = listener.port();
    let mut output: Vec<_> = interface_ips(listener)
        .into_iter()
        .take(MAX_SHAREABLE_ENDPOINTS)
        .map(|ip| SocketAddr::new(ip, port))
        .collect();
    output.push(SocketAddr::new(
        if listener.is_ipv4() {
            IpAddr::V4(Ipv4Addr::LOCALHOST)
        } else {
            IpAddr::V6(Ipv6Addr::LOCALHOST)
        },
        port,
    ));
    output
}

fn shareable_endpoints(listener: SocketAddr, ips: Vec<IpAddr>) -> Vec<SocketAddr> {
    let port = listener.port();
    let mut seen = HashSet::new();
    ips
        .into_iter()
        .map(|ip| SocketAddr::new(ip, port))
        .filter(|address| is_shareable_endpoint(*address) && seen.insert(*address))
        .take(MAX_SHAREABLE_ENDPOINTS)
        .collect()
}

#[cfg(test)]
fn shareable_endpoints_for_test(listener: SocketAddr, ips: Vec<IpAddr>) -> Vec<SocketAddr> {
    shareable_endpoints(listener, ips)
}

#[cfg(test)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct JoinCandidateClassification {
    pub skipped_loopback: usize,
    pub attempted: usize,
}

#[cfg(test)]
fn classify_join_candidates(candidates: Vec<SocketAddr>) -> JoinCandidateClassification {
    let skipped_loopback = candidates
        .iter()
        .filter(|address| address.ip().is_loopback())
        .count();
    JoinCandidateClassification {
        skipped_loopback,
        attempted: candidates.len() - skipped_loopback,
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum InvitationEndpointDisposition {
    Attempted,
    Skipped,
    Reachable,
    IdentityMismatch,
    Unreachable,
    ProtocolMismatch,
}

#[derive(Debug, Clone, Serialize)]
pub struct InvitationEndpointReport {
    pub endpoint: String,
    pub disposition: InvitationEndpointDisposition,
    pub elapsed_ms: u64,
    pub error_code: Option<&'static str>,
}

fn classify_probe_error(error: &HostError) -> (InvitationEndpointDisposition, Option<&'static str>) {
    match error {
        HostError::PeerPinMismatch => (
            InvitationEndpointDisposition::IdentityMismatch,
            Some("pin_mismatch"),
        ),
        HostError::PeerProtocolMismatch => (
            InvitationEndpointDisposition::ProtocolMismatch,
            Some("protocol_mismatch"),
        ),
        HostError::PeerTls => (
            InvitationEndpointDisposition::ProtocolMismatch,
            Some("tls_handshake_failed"),
        ),
        HostError::PeerTimeout => (
            InvitationEndpointDisposition::Unreachable,
            Some("timeout"),
        ),
        HostError::PeerTransportUnavailable => (
            InvitationEndpointDisposition::Unreachable,
            Some("unreachable"),
        ),
        HostError::PeerBusy | HostError::PeerNetworkDisabled => {
            (InvitationEndpointDisposition::Skipped, Some(error_code(error)))
        }
        HostError::Stopped | HostError::PeerCancelled => {
            (InvitationEndpointDisposition::Skipped, Some("cancelled"))
        }
        _ => (InvitationEndpointDisposition::Attempted, Some(error_code(error))),
    }
}

fn classify_service_error(
    error: &HostError,
) -> (InvitationEndpointDisposition, Option<&'static str>) {
    match error {
        HostError::PeerProtocolMismatch | HostError::PayloadTooLarge => (
            InvitationEndpointDisposition::ProtocolMismatch,
            Some(error_code(error)),
        ),
        HostError::PeerPinMismatch => (
            InvitationEndpointDisposition::IdentityMismatch,
            Some("pin_mismatch"),
        ),
        HostError::PeerTls => classify_probe_error(error),
        HostError::PeerTransportUnavailable => (
            InvitationEndpointDisposition::Attempted,
            Some("connection_lost"),
        ),
        HostError::Stopped | HostError::PeerCancelled | HostError::PeerBusy => {
            classify_probe_error(error)
        }
        _ => (InvitationEndpointDisposition::Attempted, Some(error_code(error))),
    }
}

fn push_endpoint_report(reports: &mut Vec<InvitationEndpointReport>, report: InvitationEndpointReport) {
    if reports.len() >= MAX_INVITATION_ENDPOINT_REPORTS
        || reports.iter().any(|existing| existing.endpoint == report.endpoint)
    {
        return;
    }
    reports.push(report);
}

fn serialize_endpoint_reports(reports: Vec<InvitationEndpointReport>) -> Vec<serde_json::Value> {
    reports
        .into_iter()
        .map(|report| serde_json::to_value(report).unwrap_or(serde_json::Value::Null))
        .collect()
}
fn discovery_socket() -> Result<UdpSocket, HostError> {
    let socket = socket2::Socket::new(
        socket2::Domain::IPV4,
        socket2::Type::DGRAM,
        Some(socket2::Protocol::UDP),
    )
    .map_err(|_| HostError::PeerTransportUnavailable)?;
    socket
        .set_reuse_address(true)
        .map_err(|_| HostError::PeerTransportUnavailable)?;
    socket
        .set_broadcast(true)
        .map_err(|_| HostError::PeerTransportUnavailable)?;
    socket
        .set_nonblocking(true)
        .map_err(|_| HostError::PeerTransportUnavailable)?;
    socket
        .bind(&SocketAddr::from((Ipv4Addr::UNSPECIFIED, discovery_port())).into())
        .map_err(|_| HostError::PeerTransportUnavailable)?;
    let std: std::net::UdpSocket = socket.into();
    let _ = std.join_multicast_v4(&DISCOVERY_GROUP, &Ipv4Addr::UNSPECIFIED);
    UdpSocket::from_std(std).map_err(|_| HostError::PeerTransportUnavailable)
}
impl PeerNetwork {
    pub fn new(host: Arc<BetaHost>, owner: Session) -> Result<Arc<Self>, HostError> {
        host.qualify_transport(&owner)?;
        Ok(Arc::new(Self {
            activity: tokio::sync::watch::channel(recovery::Activity::default()).0,
            host,
            owner,
            lifecycle: tokio::sync::Mutex::new(None),
            control: tokio::sync::Mutex::new(()),
            shared: Arc::new(Mutex::new(Shared {
                generation: 0,
                addresses: vec![],
                progress: HashMap::new(),
                forced: HashSet::new(),
                candidates: HashMap::new(),
                nearby: HashMap::new(),
                observed_aliases: HashMap::new(),
                route_cursor: 0,
                history_cursor: 0,
                auto_deferred: false,
                auto_error: None,
                #[cfg(test)]
                auto_yields: 0,
                #[cfg(test)]
                auto_tick_paused: false,
            })),
            scan: Arc::new(Mutex::new(ScanState::default())),
            originals: Arc::new(original_network::OriginalJobs::default()),
            restore_wake: Arc::new(tokio::sync::Notify::new()),
        }))
    }
    pub fn wake_original_restore_scan(&self) {
        self.restore_wake.notify_one();
    }
    #[cfg(test)]
    fn pause_auto_ticks_for_test(&self) -> Result<(), HostError> {
        self.shared
            .lock()
            .map_err(|_| HostError::StatePoisoned)?
            .auto_tick_paused = true;
        Ok(())
    }
    fn worker(&self) -> Worker {
        Worker {
            activity: self.activity.clone(),
            host: self.host.clone(),
            owner: self.owner.clone(),
            shared: self.shared.clone(),
            originals: self.originals.clone(),
            restore_wake: self.restore_wake.clone(),
        }
    }
    pub async fn restore(self: &Arc<Self>) -> Result<(), HostError> {
        let _control = self.control.lock().await;
        if self.host.peer_network_settings(&self.owner)?.enabled {
            self.start().await?;
            self.wake_original_restore_scan();
        }
        Ok(())
    }
    pub async fn set_enabled(self: &Arc<Self>, enabled: bool) -> Result<(), HostError> {
        let _control = self.control.lock().await;
        let mut settings = self.host.peer_network_settings(&self.owner)?;
        settings.enabled = enabled;
        self.host
            .save_peer_network_settings(&self.owner, settings)?;
        if enabled {
            self.start().await?;
            self.wake_original_restore_scan();
        } else {
            self.stop_work().await?;
        }
        Ok(())
    }
    pub async fn ensure_started(self: &Arc<Self>) -> Result<(), HostError> {
        let _control = self.control.lock().await;
        self.start().await
    }
    async fn start(self: &Arc<Self>) -> Result<(), HostError> {
        let mut running = self.lifecycle.lock().await;
        if running
            .as_ref()
            .is_some_and(|r| !r.joined && !r.task.is_finished() && !r.cancel.is_cancelled())
        {
            return Ok(());
        }
        if let Some(old) = running.as_mut() {
            old.drain().await?;
        }
        *running = None;
        let settings = self.host.peer_network_settings(&self.owner)?;
        self.host.restore_missing_join_routes(&self.owner, None)?;
        let options = PeerTransportOptions {
            handshake_timeout: Duration::from_secs(3),
            channel_lifetime: Duration::from_secs(120),
        };
        let mut listener = None;
        // Bind/advertise one actual address family. A successful IPv6-only bind
        // must not produce unusable IPv4 invitations on Android or Windows.
        for address in [
            SocketAddr::new(IpAddr::V4(Ipv4Addr::UNSPECIFIED), settings.preferred_port),
            SocketAddr::new(IpAddr::V4(Ipv4Addr::UNSPECIFIED), 0),
            SocketAddr::new(IpAddr::V6(Ipv6Addr::UNSPECIFIED), settings.preferred_port),
            SocketAddr::new(IpAddr::V6(Ipv6Addr::UNSPECIFIED), 0),
        ] {
            if let Ok(bound) = self
                .host
                .listen_peer_transport(&self.owner, address, options)
                .await
            {
                listener = Some(bound);
                break;
            }
        }
        let listener = listener.ok_or(HostError::PeerTransportUnavailable)?;
        let port = listener.addr().port();
        self.host.save_peer_network_settings(
            &self.owner,
            PeerNetworkSettings {
                enabled: true,
                preferred_port: port,
            },
        )?;
        let generation = {
            let mut state = self.shared.lock().map_err(|_| HostError::StatePoisoned)?;
            state.generation = state.generation.checked_add(1).ok_or(HostError::PeerBusy)?;
            state.addresses = listener_endpoints(&self.host, listener.addr());
            state.progress.clear();
            state.candidates.clear();
            state.nearby.clear();
            state.observed_aliases.clear();
            state.auto_deferred = false;
            state.auto_error = None;
            #[cfg(test)]
            {
                state.auto_yields = 0;
            }
            state.generation
        };
        let cancel = PeerCancellation::new();
        let worker_cancel = cancel.clone();
        let network = self.worker();
        let incoming = super::original_transfer::TransferCompletion::new(|| {});
        let worker_incoming = incoming.clone();
        let lease = self.host.peers.register(false)?;
        let task = tokio::spawn(async move {
            let _lease = lease;
            network
                .run(listener, worker_cancel, generation, worker_incoming)
                .await;
        });
        *running = Some(Running {
            cancel,
            task,
            incoming,
            joined: false,
        });
        self.restore_wake.notify_one();
        Ok(())
    }
    pub async fn stop(&self) -> Result<(), HostError> {
        let _control = self.control.lock().await;
        self.stop_work().await
    }
    async fn stop_work(&self) -> Result<(), HostError> {
        let mut running = self.lifecycle.lock().await;
        {
            // Local generation invalidation serializes with the final
            // materialization gate, just like durable intent cancellation.
            let _gate = self.host.state()?;
            self.originals.cancel_all();
            {
                // An active scan is a finite probe pass, not durable sync work:
                // fence it out and publish one terminal cancelled snapshot so
                // scan_status always terminates instead of hanging in progress.
                let mut scan = self.scan.lock().map_err(|_| HostError::StatePoisoned)?;
                scan.generation = scan.generation.wrapping_add(1);
                let active_id = scan.active_id.take();
                if let Some(cancel) = scan.cancel.take() {
                    cancel.cancel();
                }
                if let Some(active_id) = active_id {
                    if let Some(mut result) = scan.result.clone() {
                        if result.scan_id == active_id {
                            result.cancelled = true;
                            result.stage = "cancelled";
                            result.finished_at_ms = now();
                            scan.result = Some(result);
                        }
                    }
                }
            }
            let mut state = self.shared.lock().map_err(|_| HostError::StatePoisoned)?;
            state.generation = state.generation.saturating_add(1);
            state.addresses.clear();
            state.candidates.clear();
            state.nearby.clear();
            state.observed_aliases.clear();
            for value in state.progress.values_mut() {
                if let Some(cancel) = value.attempt_cancel.take() {
                    cancel.cancel();
                }
                value.busy = false;
                value.busy_id = None;
                value.connection = "idle";
                if let Some(attempt) = value.last_outbound_attempt.as_mut() {
                    attempt.finish(SyncOutcome::Interrupted, Some("cancelled"));
                }
            }
            if let Some(run) = running.as_ref() {
                run.cancel.cancel();
            }
        }
        // Retain the old scope in lifecycle while awaiting it: cancellation of
        // this caller or a timeout must not forget live blocking source work.
        if let Some(run) = running.as_mut() {
            run.drain().await?;
        }
        *running = None;
        self.originals.wait_empty().await
    }
    pub fn status(&self, profile: ProfileId) -> Result<PeerNetworkStatus, HostError> {
        let settings = self.host.peer_network_settings(&self.owner)?;
        let members = self.host.peer_members_with_claims(&self.owner, profile)?;
        let routes = self.host.peer_routes(&self.owner)?;
        let (inventory, confirmations) = {
            let state = self.host.active_state()?;
            self.host.owner(&self.owner)?;
            let resources = crate::resources(&state)?;
            let reader = resources.core.local_human(profile)?;
            (
                resources.core.origin_inventory(&reader, profile, super::source_history::MAX_SOURCES)?,
                super::sync_store::profile_confirmations(&resources.persistence.auth, profile)?,
            )
        };
        let own = super::source_history::inventory_fingerprint(profile, &inventory)?;
        let local_member = members
            .iter()
            .find(|member| member.record.device_id == self.host.device_id);
        let peers_with_evidence = members
            .iter()
            .filter(|member| member.record.device_id != self.host.device_id)
            .map(|member| {
                let evidence = self.host.peer_join_evidence(&self.owner, member)?;
                Ok((member, evidence))
            })
            .collect::<Result<Vec<_>, HostError>>()?;
        let alias_claims = self.host.peer_alias_claims(&self.owner)?;
        let mut state = self.shared.lock().map_err(|_| HostError::StatePoisoned)?;
        let at = Instant::now();
        state
            .observed_aliases
            .retain(|_, alias| alias.expires > at);
        let mut peers = Vec::new();
        for (stored, join_evidence) in peers_with_evidence {
            let member = &stored.record;
            let pairing = local_member
                .filter(|local| !local.record.revoked && local.record.state == PeerJoinState::Ready)
                .map(|local| PairingVersion::from_members(local, stored));
            let progress = state
                .progress
                .get(&(profile, member.device_id))
                .filter(|progress| {
                    !member.revoked
                        && member.state == PeerJoinState::Ready
                        && pairing.is_some()
                        && progress.pairing == pairing
                });
            let memo = progress.and_then(|p| p.memo.as_ref());
            let complete = progress.zip(memo).is_some_and(|(p, m)| {
                m.events_complete
                    && (!m.can_send
                        || m.sent_history_fingerprint
                            .as_ref()
                            .is_some_and(|s| s == &own))
                    && (!m.can_receive
                        || (m.peer_runtime_id == p.observed_runtime
                            && m.received_history_fingerprint.as_ref().is_some_and(|s| {
                                Some(s) == p.observed_history_fingerprint.as_ref()
                            })))
            });
            let revoked = member.revoked;
            let key = (member.device_id, member.pin.clone());
            let observed = state.observed_aliases.get(&key);
            let (effective_alias, alias_source, alias_verification, alias_confirmed_at_ms) =
                alias_projection(member.device_id, observed, alias_claims.get(&key));
            let route = routes.iter().find(|route| route.profile == profile && route.device == member.device_id);
            let route_revision = pairing.zip(route)
                .filter(|_| !revoked && member.state == PeerJoinState::Ready)
                .map(|(version, route)| sync_control::revision(self.host.runtime_id, version, route))
                .transpose()?;
            peers.push(PeerConnectionView {
                temporary_endpoint: progress.and_then(|progress| progress.retry_hint)
                    .filter(|(address, expires)| settings.enabled && *expires > at
                        && !state.addresses.contains(address)
                        && !route.is_some_and(|route| route.endpoints.contains(address)))
                    .map(|(address, _)| address.to_string()),
                pending_revision: self.host.pending_revision(stored)?,
                source_confirmations: inventory.iter()
                    .filter(|snapshot| snapshot.origin.device_id != member.device_id && snapshot.head.seq > 0)
                    .map(|snapshot| {
                        let origin = &snapshot.origin;
                        let cursor = confirmations.get(&(member.device_id, origin.device_id, origin.restoration_epoch));
                        PeerSourceConfirmation {
                            origin_device_id: origin.device_id,
                            held_seq: snapshot.head.seq,
                            confirmed_seq: cursor.filter(|cursor| {
                                cursor.seq < snapshot.head.seq || **cursor == snapshot.head
                            }).map(|cursor| cursor.seq),
                        }
                    }).collect(),
                route_revision,
                failure_count: progress.map_or(0, |value| value.failures),
                retry_after_ms: progress.filter(|value| settings.enabled && !value.busy)
                    .and_then(|value| value.retry)
                    .and_then(|deadline| deadline.checked_duration_since(at))
                    .map(|remaining| remaining.as_millis() as u64),
                device_id: member.device_id,
                fingerprint_sha256: member.pin.clone(),
                effective_alias,
                alias_source,
                alias_verification,
                alias_confirmed_at_ms,
                member_generation: member.generation,
                member_state: if revoked {
                    "revoked"
                } else if member.state == PeerJoinState::Ready {
                    "ready"
                } else {
                    "pending"
                },
                join_evidence,
                member_issue: if revoked || local_member.is_some_and(|local| local.record.revoked) {
                    Some("member_revoked")
                } else if local_member.is_none() {
                    Some("member_missing")
                } else if member.state != PeerJoinState::Ready || pairing.is_none() {
                    Some("member_not_ready")
                } else {
                    None
                },
                connection_state: if revoked || !settings.enabled {
                    "idle"
                } else {
                    progress
                        .map(|p| p.connection)
                        .filter(|s| !s.is_empty())
                        .unwrap_or("waiting")
                },
                endpoints: route
                    .map(|r| r.endpoints.iter().map(ToString::to_string).collect())
                    .unwrap_or_default(),
                last_sync_at_ms: progress.and_then(|p| p.last_sync),
                last_error_code: progress.and_then(|p| p.error),
                event_sync: if complete && !revoked {
                    "complete"
                } else {
                    "pending"
                },
                originals_sync: if progress
                    .and_then(|p| p.memo.as_ref())
                    .is_some_and(|m| m.local_missing_originals || m.peer_missing_originals)
                {
                    "pending"
                } else {
                    "unknown"
                },
                last_outbound_attempt: progress.and_then(|p| p.last_outbound_attempt.clone()),
                last_manual_attempt: progress.and_then(|p| {
                    p.last_outbound_attempt
                        .as_ref()
                        .filter(|attempt| attempt.manual)
                        .or(p.last_manual_attempt.as_ref())
                        .cloned()
                }),
                last_exchange: memo.zip(progress.and_then(|p| p.last_sync)).map(
                    |(memo, observed_at_ms)| PeerExchangeView {
                        observed_at_ms,
                        sent_facts: memo.sent_facts,
                        received_facts: memo.received_facts,
                        declined_incoming: memo.declined_incoming.clone(),
                        declined_outgoing: memo.declined_outgoing.clone(),
                        events_complete: memo.events_complete,
                        local_projection_complete: memo.local_projection_complete,
                        peer_projection_complete: memo.peer_projection_complete,
                        local_missing_originals: memo.local_missing_originals,
                        peer_missing_originals: memo.peer_missing_originals,
                    },
                ),
                history_gaps: memo
                    .map(|memo| {
                        memo.received_sources
                            .iter()
                            .map(|source| ("from_peer", source))
                            .chain(memo.sent_sources.iter().map(|source| ("to_peer", source)))
                            .filter(|(_, source)| {
                                source.available_head.as_ref().is_none_or(|available| {
                                    available.seq < source.materialized_head.seq
                                })
                            })
                            .map(|(direction, source)| PeerHistoryGap {
                                direction,
                                origin_device_id: source.origin.device_id,
                                materialized_seq: source.materialized_head.seq,
                                available_seq: source.available_head.as_ref().map(|head| head.seq),
                            })
                            .collect()
                    })
                    .unwrap_or_default(),
            });
        }
        Ok(PeerNetworkStatus {
            runtime_id: self.host.runtime_id,
            device_id: self.host.device_id,
            profile_id: profile,
            network_enabled: settings.enabled,
            supports_address_sync: true,
            local_addresses: state.addresses.iter().map(ToString::to_string).collect(),
            peers,
        })
    }
    /// Returns only bounded, unverified discovery hints; no profile is inspected.
    pub fn nearby_candidates(&self) -> Result<Vec<NearbyPeerCandidate>, HostError> {
        self.host.qualify_transport(&self.owner)?;
        let alias_claims = self.host.peer_alias_claims(&self.owner)?;
        let mut state = self.shared.lock().map_err(|_| HostError::StatePoisoned)?;
        let at = Instant::now();
        state.nearby.retain(|_, candidate| candidate.expires > at);
        state
            .observed_aliases
            .retain(|_, alias| alias.expires > at);

        let wall_now = now();
        let mut output = state
            .nearby
            .iter()
            .map(|(key, candidate)| {
                let remaining_ms = candidate
                    .expires
                    .saturating_duration_since(at)
                    .as_millis()
                    .min(i64::MAX as u128) as i64;
                let mut addresses = candidate
                    .addresses
                    .iter()
                    .map(ToString::to_string)
                    .collect::<Vec<_>>();
                addresses.sort();
                let observed = state
                    .observed_aliases
                    .get(&(key.device_id, key.pin.clone()));
                let (
                    effective_alias,
                    alias_source,
                    alias_verification,
                    alias_confirmed_at_ms,
                ) = alias_projection(
                    key.device_id,
                    observed,
                    alias_claims.get(&(key.device_id, key.pin.clone())),
                );
                NearbyPeerCandidate {
                    device_id: key.device_id,
                    fingerprint_sha256: key.pin.clone(),
                    effective_alias,
                    alias_source,
                    alias_verification,
                    alias_confirmed_at_ms,
                    addresses,
                    expires_at_ms: wall_now.saturating_add(remaining_ms),
                    verification_state: "unverified",
                }
            })
            .collect::<Vec<_>>();
        output.sort_by_key(|candidate| {
            (
                candidate.device_id.to_string(),
                candidate.fingerprint_sha256.clone(),
            )
        });
        Ok(output)
    }

    pub fn local_addresses(&self) -> Result<Vec<SocketAddr>, HostError> {
        Ok(self
            .shared
            .lock()
            .map_err(|_| HostError::StatePoisoned)?
            .addresses
            .clone())
    }
    /// Shareable invitation candidates only: no loopback, link-local,
    /// unspecified, multicast, zero-port or duplicate addresses.
    pub fn shareable_addresses(&self) -> Result<Vec<SocketAddr>, HostError> {
        // Re-read the interfaces and filter before truncating: local_addresses
        // also carries loopback and may already have spent its budget on
        // link-local diagnostics that can never be shared.
        let Some(listener) = self.local_addresses()?.first().copied() else {
            return Ok(Vec::new());
        };
        #[cfg(test)]
        if self.host.peers.dial_table.get().is_some() {
            return Ok(shareable_endpoints(listener, vec![listener.ip()]));
        }
        Ok(shareable_endpoints(listener, interface_ips(listener)))
    }

    /// Discovers candidate scan scopes from real local interfaces. IPv6 stays
    /// visible as an explanatory, non-scanned row instead of becoming an
    /// unbounded enumeration.
    pub fn scan_scopes(&self) -> Result<Vec<ScanScope>, HostError> {
        self.host.qualify_transport(&self.owner)?;
        Ok(discover_scan_scopes())
    }

    /// The durable network switch state, readable without a profile so the
    /// no-profile flow can truthfully gate scanning instead of silently
    /// enabling the global peer network.
    pub fn network_enabled(&self) -> Result<bool, HostError> {
        self.host.qualify_transport(&self.owner)?;
        Ok(self.host.peer_network_settings(&self.owner)?.enabled)
    }

    /// Starts one bounded scan. Scanning never enables the peer network; the
    /// caller must have already enabled it explicitly.
    pub async fn scan_start(
        self: &Arc<Self>,
        scope_ids: Vec<String>,
        manual_cidrs: Vec<String>,
    ) -> Result<NetworkScanResult, HostError> {
        self.host.qualify_transport(&self.owner)?;
        if !self.host.peer_network_settings(&self.owner)?.enabled {
            return Err(HostError::PeerNetworkDisabled);
        }
        let discovered = discover_scan_scopes();
        let requests = build_scan_requests(scope_ids, manual_cidrs, &discovered)?;
        let (regular, skipped) = scan_targets(SCAN_SERVICE_PORT, &requests, &local_scan_self_ips());
        let (targets, skipped) = self.worker().prioritize_known_endpoints(regular, skipped)?;
        self.launch_scan(&requests, targets, skipped)
    }

    fn launch_scan(
        &self,
        requests: &[ScanRequest],
        targets: Vec<SocketAddr>,
        skipped: usize,
    ) -> Result<NetworkScanResult, HostError> {
        let scan_id = Uuid::new_v4();
        let started_at_ms = now();
        let initial = NetworkScanResult {
            scan_id,
            started_at_ms,
            finished_at_ms: 0,
            stage: "tcp_probe",
            scopes: requests.iter().map(scan_scope_from_request).collect(),
            attempted: 0,
            discovered: 0,
            skipped,
            cancelled: false,
            discovered_addresses: Vec::new(),
            peer_transport_count: 0,
            peer_transport_candidates: Vec::new(),
        };
        let mut state = self.scan.lock().map_err(|_| HostError::StatePoisoned)?;
        state.generation = state.generation.wrapping_add(1);
        let generation = state.generation;
        if let Some(previous) = state.cancel.take() {
            previous.cancel();
        }
        let cancel = PeerCancellation::new();
        state.cancel = Some(cancel.clone());
        state.active_id = Some(scan_id);
        state.result = Some(initial.clone());
        let host = self.host.clone();
        let scan_state = self.scan.clone();
        tokio::spawn(async move {
            let _lease = host.peers.register(false);
            run_scan_probe(scan_id, generation, targets, &cancel, &scan_state).await;
        });
        Ok(initial)
    }

    /// Returns the latest snapshot for a scan. `finished_at_ms == 0` means the
    /// scan is still running.
    pub fn scan_status(&self, scan_id: Uuid) -> Result<NetworkScanResult, HostError> {
        self.host.qualify_transport(&self.owner)?;
        self.scan
            .lock()
            .map_err(|_| HostError::StatePoisoned)?
            .snapshot(scan_id)
            .ok_or(HostError::NotFound)
    }

    /// Cancels an active scan. The final `cancelled` result is published by the
    /// probe task as soon as it notices the cancellation.
    pub fn scan_cancel(&self, scan_id: Uuid) -> Result<NetworkScanResult, HostError> {
        self.host.qualify_transport(&self.owner)?;
        let mut state = self.scan.lock().map_err(|_| HostError::StatePoisoned)?;
        if state.active_id != Some(scan_id) {
            return state.snapshot(scan_id).ok_or(HostError::NotFound);
        }
        if let Some(cancel) = &state.cancel {
            cancel.cancel();
        }
        if let Some(mut result) = state.result.clone() {
            if result.scan_id == scan_id && result.finished_at_ms == 0 {
                result.stage = "cancelling";
                state.result = Some(result);
            }
        }
        state.snapshot(scan_id).ok_or(HostError::NotFound)
    }

    pub async fn create_invitation(
        self: &Arc<Self>,
        profile: ProfileId,
    ) -> Result<super::IssuedPeerInvitation, HostError> {
        self.set_enabled(true).await?;
        self.host.create_peer_invitation(
            &self.owner,
            &super::CreatePeerInvitation {
                invitation_id: Uuid::new_v4(),
                profile_id: profile,
                capabilities: super::PeerCapabilities::FULL,
                candidates: self.shareable_addresses()?,
                ttl_seconds: 600,
            },
        )
    }
    /// Hand one invitation to one already-discovered device.
    ///
    /// This is the "直接邀请" path: the user picked a candidate in the UI, so
    /// that click authorizes the send. The dial is pinned to the candidate's
    /// fingerprint *before* the invitation is written, so a wrong address can
    /// never learn the secret. Delivery is not authorization: the recipient
    /// still decides, and nothing here writes membership or routes.
    pub async fn deliver_invitation(
        self: &Arc<Self>,
        invitation: &PeerInvitation,
        recipient: DeviceId,
        recipient_fingerprint_sha256: &str,
        address: SocketAddr,
    ) -> Result<(), HostError> {
        let pin = super::PeerPin::from_sha256(recipient_fingerprint_sha256)?;
        self.set_enabled(true).await?;
        self.deliver_pinned(invitation, recipient, pin, address, None).await
    }

    pub async fn request_confirmation(
        self: &Arc<Self>,
        invitation: &PeerInvitation,
        recipient: DeviceId,
        revision: &str,
        address: SocketAddr,
    ) -> Result<(), HostError> {
        if !self.network_enabled()? {
            return Err(HostError::PeerNetworkDisabled);
        }
        if !is_shareable_endpoint(address) {
            return Err(HostError::InvalidRequest);
        }
        let pin = self.host.replacement_destination(&self.owner, invitation, recipient, revision)?;
        tokio::time::timeout(Duration::from_secs(12),
            self.deliver_pinned(invitation, recipient, pin, address, Some(revision))
        ).await.map_err(|_| HostError::PeerTimeout)?
    }

    async fn deliver_pinned(
        self: &Arc<Self>,
        invitation: &PeerInvitation,
        recipient: DeviceId,
        pin: PeerPin,
        address: SocketAddr,
        revision: Option<&str>,
    ) -> Result<(), HostError> {
        let (cancel, generation) = {
            let running = self.lifecycle.lock().await;
            let cancel = running
                .as_ref()
                .ok_or(HostError::PeerTransportUnavailable)?
                .cancel
                .clone();
            let generation = self
                .shared
                .lock()
                .map_err(|_| HostError::StatePoisoned)?
                .generation;
            (cancel, generation)
        };
        let channel = self
            .host
            .connect_peer_transport(
                &self.owner,
                address,
                pin,
                PeerTransportOptions {
                    handshake_timeout: Duration::from_secs(3),
                    channel_lifetime: Duration::from_secs(30),
                },
                cancel,
            )
            .await?;
        // A migrated network generation must not deliver into a stale world.
        if self
            .shared
            .lock()
            .map_err(|_| HostError::StatePoisoned)?
            .generation
            != generation
        {
            let _ = channel.close().await;
            return Err(HostError::PeerCancelled);
        }
        self.host
            .select_peer_service(
                &self.owner,
                &channel,
                PeerServiceKind::Invite,
                None,
                Some(recipient),
                0,
            )
            .await?;
        if let Some(revision) = revision
            && self.host.replacement_destination(&self.owner, invitation, recipient, revision)?
                != channel.binding_pin(&self.host)?
        {
            return Err(HostError::PeerPinMismatch);
        }
        // The delivery body follows the service header on the same frame
        // stream; both halves stay bounded by the channel's own deadline.
        self.host
            .deliver_invitation_over_transport(channel, recipient, invitation)
            .await
    }

    /// Invitations other devices handed to this one and nobody decided yet.
    pub fn received_invitations(&self) -> Vec<super::ReceivedInvitation> {
        self.host.peers.inbox.list()
    }
    /// Take a delivered invitation's text, but only while it is still valid.
    /// An already-expired delivery is dropped instead of handed out, so the UI
    /// cannot walk a dead invitation one step further.
    pub fn take_received_invitation(&self, id: Uuid) -> Result<String, HostError> {
        let now = self.host.clock.sample()?.wall_ms;
        self.host
            .peers
            .inbox
            .take_live(id, now)
            .map(|entry| entry.invitation_text)
            .ok_or(HostError::NotFound)
    }
    pub fn decline_received_invitation(&self, id: Uuid) -> bool {
        self.host.peers.inbox.remove(id)
    }

    pub async fn join(
        self: &Arc<Self>,
        invitation: &PeerInvitation,
        claim: Uuid,
    ) -> Result<super::PeerJoinStatus, HostError> {
        self.join_with_route(invitation, claim, None).await
    }

    /// A route hint changes where we dial, never the signed issuer or its pin.
    /// User-space overlays need not expose their addresses through OS interfaces.
    pub async fn join_with_route(
        self: &Arc<Self>,
        invitation: &PeerInvitation,
        claim: Uuid,
        dial_address: Option<SocketAddr>,
    ) -> Result<super::PeerJoinStatus, HostError> {
        self.join_inner(invitation, claim, dial_address, false, &|_| {})
            .await
            .map_err(|(error, _)| error)
    }

    /// Same production dial semantics, but the returned failure carries the
    /// bounded per-endpoint outcome reports for the Native join command.
    pub async fn join_with_route_diagnosed(
        self: &Arc<Self>,
        invitation: &PeerInvitation,
        claim: Uuid,
        dial_address: Option<SocketAddr>,
    ) -> Result<super::PeerJoinStatus, (HostError, Vec<serde_json::Value>)> {
        self.join_with_progress(invitation, claim, dial_address, |_| {}).await
    }

    pub async fn join_with_progress(
        self: &Arc<Self>,
        invitation: &PeerInvitation,
        claim: Uuid,
        dial_address: Option<SocketAddr>,
        report: impl Fn(PeerPairingProgress) + Sync + Send,
    ) -> Result<super::PeerJoinStatus, (HostError, Vec<serde_json::Value>)> {
        match self.join_inner(invitation, claim, dial_address, false, &report).await {
            Ok(status) => Ok(status),
            Err((error, reports)) => Err((error, serialize_endpoint_reports(reports))),
        }
    }

    #[cfg(test)]
    pub async fn join_for_test(
        self: &Arc<Self>,
        invitation: &PeerInvitation,
        claim: Uuid,
    ) -> Result<super::PeerJoinStatus, HostError> {
        self.join_inner(invitation, claim, None, true, &|_| {})
            .await
            .map_err(|(error, _)| error)
    }

    #[cfg(test)]
    pub async fn join_with_route_for_test(
        self: &Arc<Self>,
        invitation: &PeerInvitation,
        claim: Uuid,
        dial_address: Option<SocketAddr>,
    ) -> Result<super::PeerJoinStatus, HostError> {
        self.join_inner(invitation, claim, dial_address, true, &|_| {})
            .await
            .map_err(|(error, _)| error)
    }

    async fn join_inner(
        self: &Arc<Self>,
        invitation: &PeerInvitation,
        claim: Uuid,
        dial_address: Option<SocketAddr>,
        allow_loopback: bool,
        report: &(dyn Fn(PeerPairingProgress) + Sync),
    ) -> Result<super::PeerJoinStatus, (HostError, Vec<InvitationEndpointReport>)> {
        let offer = invitation
            .verified_offer()
            .map_err(|error| (error, Vec::new()))?;
        if offer.schema != super::PEER_CORE_SCHEMA || offer.protocol != super::PEER_PROTOCOL {
            return Err((HostError::PeerProtocolMismatch, Vec::new()));
        }
        if let Some(address) = dial_address {
            super::network_store::validate_endpoints(&[address])
                .map_err(|error| (error, Vec::new()))?;
        }
        let mut candidates = Vec::with_capacity(offer.candidates.len() + 1);
        let mut reports: Vec<InvitationEndpointReport> =
            Vec::with_capacity(offer.candidates.len() + 1);
        {
            let mut push = |address: SocketAddr| {
                let loopback_allowed = allow_loopback && address.ip().is_loopback();
                let skipped = if address.ip().is_loopback() && !allow_loopback {
                    Some(non_shareable_code(address))
                } else if !is_shareable_endpoint(address) && !loopback_allowed {
                    Some(non_shareable_code(address))
                } else {
                    None
                };
                if let Some(error_code) = skipped {
                    push_endpoint_report(
                        &mut reports,
                        InvitationEndpointReport {
                            endpoint: address.to_string(),
                            disposition: InvitationEndpointDisposition::Skipped,
                            elapsed_ms: 0,
                            error_code: Some(error_code),
                        },
                    );
                } else if !candidates.contains(&address) {
                    candidates.push(address);
                }
            };
            if let Some(address) = dial_address {
                push(address);
            }
            for address in &offer.candidates {
                push(*address);
            }
        }
        self.set_enabled(true)
            .await
            .map_err(|error| (error, reports.clone()))?;
        let local_addresses = self
            .local_addresses()
            .map_err(|error| (error, reports.clone()))?;
        let port = local_addresses
            .first()
            .ok_or(HostError::PeerTransportUnavailable)
            .map_err(|error| (error, reports.clone()))?
            .port();
        let service_candidates = super::transport::local_service_candidates(&local_addresses);
        let pin = PeerPin::from_sha256(&offer.issuer.fingerprint_sha256)
            .map_err(|error| (error, reports.clone()))?;
        let (cancel, generation) = {
            let running = self.lifecycle.lock().await;
            let cancel = running
                .as_ref()
                .ok_or(HostError::PeerTransportUnavailable)
                .map_err(|error| (error, reports.clone()))?
                .cancel
                .clone();
            let generation = self
                .shared
                .lock()
                .map_err(|_| HostError::StatePoisoned)
                .map_err(|error| (error, reports.clone()))?
                .generation;
            (cancel, generation)
        };
        let mut last = HostError::PeerTransportUnavailable;
        for (index, endpoint) in candidates.iter().enumerate() {
            let progress = |stage| report(PeerPairingProgress {
                endpoint: *endpoint, index: index + 1, total: candidates.len(), stage,
            });
            progress(PeerPairingStage::Dial);
            let started = Instant::now();
            let channel = match self
                .host
                .connect_peer_transport_pinned(
                    &self.owner,
                    *endpoint,
                    Some(pin),
                    PeerTransportOptions {
                        handshake_timeout: Duration::from_secs(2),
                        channel_lifetime: Duration::from_secs(120),
                    },
                    cancel.clone(),
                    || {
                        progress(PeerPairingStage::Tls);
                        Ok(())
                    },
                )
                .await
            {
                Ok(channel) => channel,
                Err(error) => {
                    let elapsed_ms = started.elapsed().as_millis().min(u64::MAX as u128) as u64;
                    let (disposition, code) = classify_probe_error(&error);
                    push_endpoint_report(
                        &mut reports,
                        InvitationEndpointReport {
                            endpoint: endpoint.to_string(),
                            disposition,
                            elapsed_ms,
                            error_code: code,
                        },
                    );
                    // A later unreachable candidate must not erase earlier TLS evidence.
                    if join_route_error_priority(&error) >= join_route_error_priority(&last) {
                        last = error;
                    }
                    continue;
                }
            };
            progress(PeerPairingStage::Service);
            match self
                .host
                .select_peer_service_with_candidates(
                    &self.owner,
                    &channel,
                    PeerServiceKind::Join,
                    None,
                    None,
                    port,
                    &service_candidates,
                )
                .await
            {
                Ok(()) => {}
                Err(error) => {
                    let elapsed_ms = started.elapsed().as_millis().min(u64::MAX as u128) as u64;
                    let (disposition, code) = classify_service_error(&error);
                    push_endpoint_report(
                        &mut reports,
                        InvitationEndpointReport {
                            endpoint: endpoint.to_string(),
                            disposition,
                            elapsed_ms,
                            error_code: code,
                        },
                    );
                    if join_route_error_priority(&error) >= join_route_error_priority(&last) {
                        last = error;
                    }
                    continue;
                }
            }
            let joined = self
                .host
                .join_peer_profile_over_transport_with_candidates(
                    &self.owner,
                    invitation,
                    claim,
                    channel,
                    progress,
                )
                .await;
            match joined {
                Ok((status, negotiation)) => {
                    if self
                        .shared
                        .lock()
                        .map_err(|_| HostError::StatePoisoned)
                        .map_err(|error| (error, reports.clone()))?
                        .generation
                        != generation
                    {
                        return Err((HostError::PeerCancelled, reports));
                    }
                    if status.profile_id != offer.profile_id
                        || status.issuer_device_id != offer.issuer.device_id
                    {
                        return Err((HostError::PeerMembershipDenied, reports));
                    }
                    let key = (status.profile_id, status.issuer_device_id);
                    let (current_pin, pairing) = self
                        .worker()
                        .sync_members(key)
                        .map_err(|error| (error, reports.clone()))?;
                    if current_pin != pin || pairing.remote_claim != Some(status.claim_id) {
                        return Err((HostError::PeerMemberGenerationStale, reports));
                    }
                    let route_candidate_allowed = |candidate: SocketAddr| {
                        is_shareable_endpoint(candidate)
                            && !local_addresses
                                .iter()
                                .any(|local| local.ip() == candidate.ip())
                    };
                    let mut route_candidates = match negotiation {
                        Some(negotiation) => {
                            if negotiation.peer_device_id != offer.issuer.device_id {
                                return Err((HostError::PeerMembershipDenied, reports));
                            }
                            negotiation.candidates
                        }
                        None => vec![],
                    };
                    route_candidates.retain(|candidate| route_candidate_allowed(*candidate));
                    for candidate in &offer.candidates {
                        if route_candidates.len() >= super::network_store::MAX_ROUTE_ENDPOINTS {
                            break;
                        }
                        if route_candidate_allowed(*candidate) && !route_candidates.contains(candidate) {
                            route_candidates.push(*candidate);
                        }
                    }
                    let saved = self
                        .host
                        .save_authenticated_peer_routes(
                            &self.owner,
                            status.profile_id,
                            offer.issuer.device_id,
                            pin,
                            pairing,
                            &route_candidates,
                            Some(*endpoint),
                            Some(&cancel),
                        )
                        .map_err(|error| (error, reports.clone()))?;
                    let mut shared = self
                        .shared
                        .lock()
                        .map_err(|_| HostError::StatePoisoned)
                        .map_err(|error| (error, reports.clone()))?;
                    if shared.generation != generation {
                        return Err((HostError::PeerCancelled, reports));
                    }
                    shared
                        .nearby
                        .retain(|key, _| key.device_id != offer.issuer.device_id);
                    if saved {
                        shared.forced.insert(key);
                    } else {
                        let progress = shared.progress.entry(key).or_default();
                        if !progress.busy
                            && progress.pairing.is_none_or(|previous| previous == pairing)
                        {
                            progress.pairing = Some(pairing);
                            progress.connection = "error";
                            progress.error = Some(error_code(&HostError::PeerRouteMissing));
                        }
                    }
                    push_endpoint_report(
                        &mut reports,
                        InvitationEndpointReport {
                            endpoint: endpoint.to_string(),
                            disposition: InvitationEndpointDisposition::Reachable,
                            elapsed_ms: started.elapsed().as_millis().min(u64::MAX as u128) as u64,
                            error_code: None,
                        },
                    );
                    return Ok(status);
                }
                Err(error) => {
                    let elapsed_ms = started.elapsed().as_millis().min(u64::MAX as u128) as u64;
                    let (disposition, code) = classify_service_error(&error);
                    push_endpoint_report(
                        &mut reports,
                        InvitationEndpointReport {
                            endpoint: endpoint.to_string(),
                            disposition,
                            elapsed_ms,
                            error_code: code,
                        },
                    );
                    let keep_trying = matches!(
                        &error,
                        HostError::PeerTransportUnavailable
                            | HostError::PeerTimeout
                            | HostError::PeerTls
                            | HostError::PeerPinMismatch
                            | HostError::PeerProtocolMismatch
                    );
                    if keep_trying {
                        if join_route_error_priority(&error) >= join_route_error_priority(&last) {
                            last = error;
                        }
                        continue;
                    }
                    return Err((error, reports));
                }
            }
        }
        Err((last, reports))
    }
    /// Bounded, read-only connectivity report for the invitation's candidates.
    /// This dials only after the user calls inspect; it never starts a listener
    /// or writes membership, routes, grants or profile facts.
    pub async fn inspect_invitation_endpoint_reports(
        self: &Arc<Self>,
        invitation: &PeerInvitation,
    ) -> Result<Vec<serde_json::Value>, HostError> {
        Ok(self.inspect_invitation(invitation).await?.0)
    }

    pub async fn inspect_invitation(
        self: &Arc<Self>,
        invitation: &PeerInvitation,
    ) -> Result<(Vec<serde_json::Value>, Option<String>), HostError> {
        self.inspect_invitation_with_progress(invitation, |_| {}).await
    }

    pub async fn inspect_invitation_with_progress(
        self: &Arc<Self>,
        invitation: &PeerInvitation,
        report: impl Fn(PeerPairingProgress) + Sync + Send,
    ) -> Result<(Vec<serde_json::Value>, Option<String>), HostError> {
        let offer = invitation.verified_offer()?;
        let pin = PeerPin::from_sha256(&offer.issuer.fingerprint_sha256)?;
        let (reports, alias) = self
            .probe_invitation_endpoints(invitation, pin, false, &report)
            .await?;
        Ok((serialize_endpoint_reports(reports), alias))
    }

    #[cfg(test)]
    async fn inspect_invitation_endpoint_reports_for_test(
        self: &Arc<Self>,
        invitation: &PeerInvitation,
    ) -> Result<Vec<serde_json::Value>, HostError> {
        let offer = invitation.verified_offer()?;
        let pin = PeerPin::from_sha256(&offer.issuer.fingerprint_sha256)?;
        let (reports, _) = self
            .probe_invitation_endpoints(invitation, pin, true, &|_| {})
            .await?;
        Ok(serialize_endpoint_reports(reports))
    }

    async fn probe_invitation_endpoints(
        self: &Arc<Self>,
        invitation: &PeerInvitation,
        pin: PeerPin,
        allow_loopback: bool,
        report: &(dyn Fn(PeerPairingProgress) + Sync),
    ) -> Result<(Vec<InvitationEndpointReport>, Option<String>), HostError> {
        let candidates = &invitation.offer.candidates;
        let mut alias = None;
        let budget = Duration::from_secs(5);
        let budget_start = Instant::now();
        let mut reports = Vec::with_capacity(candidates.len().min(MAX_INVITATION_ENDPOINT_REPORTS));
        let total = candidates.len().min(MAX_INVITATION_ENDPOINT_REPORTS);
        let probe = |index: usize| async move {
            let endpoint = candidates.get(index)?;
            let outcome = |disposition, error_code, elapsed_ms| InvitationEndpointReport {
                endpoint: endpoint.to_string(),
                disposition,
                elapsed_ms,
                error_code,
            };
            if !is_shareable_endpoint(*endpoint)
                && !(allow_loopback && endpoint.ip().is_loopback())
            {
                return Some((outcome(InvitationEndpointDisposition::Skipped,
                    Some(non_shareable_code(*endpoint)), 0), None));
            }
            let remaining = budget.saturating_sub(budget_start.elapsed());
            if remaining < Duration::from_millis(50) {
                return Some((outcome(InvitationEndpointDisposition::Skipped,
                    Some("probe_budget_exhausted"), 0), None));
            }
            let options = PeerTransportOptions {
                handshake_timeout: remaining.min(Duration::from_secs(2)),
                channel_lifetime: Duration::from_secs(30),
            };
            let started = Instant::now();
            let progress = |stage| report(PeerPairingProgress {
                endpoint: *endpoint, index: index + 1, total, stage,
            });
            progress(PeerPairingStage::Dial);
            let result = self
                .host
                .connect_peer_transport_pinned(
                    &self.owner,
                    *endpoint,
                    Some(pin),
                    options,
                    PeerCancellation::new(),
                    || {
                        progress(PeerPairingStage::Tls);
                        Ok(())
                    },
                )
                .await;
            let elapsed_ms = started.elapsed().as_millis().min(u64::MAX as u128) as u64;
            match result {
                Ok(channel) => {
                    let mut observed_alias = None;
                    if channel.supports_signed_alias() {
                        progress(PeerPairingStage::Service);
                        let time_left = budget.saturating_sub(budget_start.elapsed());
                        let fetch = self.host.greet_over_transport(&self.owner, &channel);
                        if let Ok(Ok(greeting)) =
                            tokio::time::timeout(time_left.min(Duration::from_millis(700)), fetch).await
                            && greeting.device_id == invitation.offer.issuer.device_id
                        {
                            observed_alias = greeting.effective_alias;
                        }
                    }
                    let _ = tokio::time::timeout(budget.saturating_sub(budget_start.elapsed()), channel.close()).await;
                    Some((outcome(InvitationEndpointDisposition::Reachable, None, elapsed_ms), observed_alias))
                }
                Err(error) => {
                    let (disposition, code) = classify_probe_error(&error);
                    Some((outcome(disposition, code, elapsed_ms), None))
                }
            }
        };
        for start in (0..total).step_by(3) {
            let (first, second, third) = tokio::join!(probe(start), probe(start + 1), probe(start + 2));
            for (outcome, observed_alias) in [first, second, third].into_iter().flatten() {
                push_endpoint_report(&mut reports, outcome);
                alias = alias.or(observed_alias);
            }
        }
        Ok((reports, alias))
    }
    pub async fn sync_now(
        self: &Arc<Self>,
        profile: ProfileId,
        peer: DeviceId,
    ) -> Result<PeerSyncResult, HostError> {
        self.sync_now_at(profile, peer, None).await
    }

    /// An explicit address is tried for this attempt. A completed, qualified
    /// exchange may promote it to the saved route for the existing member.
    pub async fn sync_now_at(
        self: &Arc<Self>,
        profile: ProfileId,
        peer: DeviceId,
        address: Option<SocketAddr>,
    ) -> Result<PeerSyncResult, HostError> {
        if address.is_some_and(|address| !is_shareable_endpoint(address)) {
            return Err(HostError::InvalidRequest);
        }
        let (generation, cancel) = {
            let _control = self.control.lock().await;
            if !self.network_enabled()? {
                return Err(HostError::PeerNetworkDisabled);
            }
            self.start().await?;
            let run = self.lifecycle.lock().await;
            let cancel = run
                .as_ref()
                .ok_or(HostError::PeerTransportUnavailable)?
                .cancel
                .clone();
            (
                self.shared
                    .lock()
                    .map_err(|_| HostError::StatePoisoned)?
                    .generation,
                cancel,
            )
        };
        let worker = self.worker();
        let route = if let Some(address) = address {
            Route {
                profile,
                device: peer,
                endpoints: vec![address],
            }
        } else {
            worker
                .routes()?
                .into_iter()
                .find(|route| route.profile == profile && route.device == peer)
                .unwrap_or_else(|| Route {
                    profile,
                    device: peer,
                    endpoints: vec![],
                })
        };
        worker
            .attempt(route, cancel, generation, SyncTrigger::Manual)
            .await?
            .ok_or(HostError::PeerBusy)
    }
}
impl Worker {
    fn memberships(&self) -> Result<Vec<super::PeerMember>, HostError> {
        let state = self.host.active_state()?;
        self.host.owner(&self.owner)?;
        let resources = crate::resources(&state)?;
        super::membership_store::all_members(&resources.persistence.auth)
    }
    fn local_membership_profiles_after(
        &self,
        after: Option<ProfileId>,
    ) -> Result<Vec<super::PeerMember>, HostError> {
        let state = self.host.active_state()?;
        self.host.owner(&self.owner)?;
        let resources = crate::resources(&state)?;
        super::membership_store::member_profiles_page(
            &resources.persistence.auth,
            self.host.device_id,
            after,
        )
    }
    #[cfg(test)]
    fn auto_ticks_paused_for_test(&self) -> bool {
        self.shared
            .lock()
            .map(|state| state.auto_tick_paused)
            .unwrap_or(false)
    }
    fn routes(&self) -> Result<Vec<Route>, HostError> {
        Ok(self.route_snapshot()?.available)
    }

    fn route_snapshot(&self) -> Result<RouteSnapshot, HostError> {
        let saved = self.host.peer_routes(&self.owner)?;
        let hints = self.retry_hints()?;
        let ready = self
            .memberships()?
            .into_iter()
            .filter(|member| {
                member.device_id != self.host.device_id
                    && !member.revoked
                    && member.state == PeerJoinState::Ready
            })
            .collect::<Vec<_>>();
        let ready_by_pair = ready
            .iter()
            .map(|member| ((member.profile_id, member.device_id), member))
            .collect::<HashMap<_, _>>();
        let mut state = self.shared.lock().map_err(|_| HostError::StatePoisoned)?;
        let at = Instant::now();
        state.candidates.retain(|_, values| {
            values.retain(|c| c.expires > at);
            !values.is_empty()
        });
        let mut output = Vec::with_capacity(saved.len());
        let mut routed = HashSet::new();
        for route in &saved {
            let key = (route.profile, route.device);
            let Some(member) = ready_by_pair.get(&key) else {
                continue;
            };
            routed.insert(key);
            let mut saved_endpoints = route
                .endpoints
                .iter()
                .copied()
                .filter(|address| !state.addresses.contains(address));
            // Keep the saved preference first and reserve room for fresh hints
            // so a full route cache cannot strand a peer after it moves.
            let mut endpoints = Vec::with_capacity(MAX_ROUTE_ENDPOINTS);
            endpoints.extend(saved_endpoints.next());
            if let Some(address) = hints.get(&key)
                && !state.addresses.contains(address) && !endpoints.contains(address)
            {
                endpoints.push(*address);
            }
            if let Some(values) = state.candidates.get(&route.device) {
                for candidate in values
                    .iter()
                    .filter(|candidate| candidate.pin == member.pin)
                {
                    if !state.addresses.contains(&candidate.endpoint)
                        && !endpoints.contains(&candidate.endpoint)
                    {
                        endpoints.push(candidate.endpoint);
                    }
                }
            }
            for address in saved_endpoints {
                if !endpoints.contains(&address) {
                    endpoints.push(address);
                }
            }
            endpoints.truncate(MAX_ROUTE_ENDPOINTS);
            if !endpoints.is_empty() {
                output.push(Route {
                    profile: route.profile,
                    device: route.device,
                    endpoints,
                });
            }
        }
        let mut missing = Vec::new();
        for member in &ready {
            let key = (member.profile_id, member.device_id);
            if routed.contains(&key) {
                continue;
            }
            missing.push(key);
            let mut endpoints = state.candidates.get(&member.device_id)
                .into_iter().flatten()
                .filter(|candidate| candidate.pin == member.pin)
                .map(|candidate| candidate.endpoint)
                .collect::<Vec<_>>();
            if let Some(address) = hints.get(&key) {
                endpoints.retain(|other| other != address);
                endpoints.insert(0, *address);
            }
            endpoints.retain(|address| !state.addresses.contains(address));
            endpoints.truncate(MAX_ROUTE_ENDPOINTS);
            if !endpoints.is_empty() {
                output.push(Route {
                    profile: member.profile_id,
                    device: member.device_id,
                    endpoints,
                });
            }
        }
        output.sort_by_key(|route| (route.profile.to_string(), route.device.to_string()));
        Ok(RouteSnapshot {
            available: output,
            missing,
        })
    }

    fn automatic_routes(
        &self,
        cancel: &PeerCancellation,
        generation: u64,
        next_recovery: &mut Instant,
    ) -> Result<Vec<Route>, HostError> {
        let snapshot = self.route_snapshot()?;
        let now = Instant::now();
        if snapshot.missing.is_empty() {
            *next_recovery = now;
        } else if now >= *next_recovery {
            *next_recovery = now + Duration::from_secs(30);
            match self
                .host
                .restore_missing_join_routes(&self.owner, Some(cancel))
            {
                Ok(true) => return self.routes(),
                Ok(false) => {}
                Err(HostError::PeerCancelled) => return Err(HostError::PeerCancelled),
                Err(error) => {
                    for key in snapshot.missing {
                        let Ok((_, pairing)) = self.sync_members(key) else {
                            continue;
                        };
                        let mut state = self.shared.lock().map_err(|_| HostError::StatePoisoned)?;
                        if state.generation != generation {
                            return Err(HostError::PeerCancelled);
                        }
                        let progress = state.progress.entry(key).or_default();
                        if !progress.busy && progress.pairing.is_none_or(|value| value == pairing) {
                            progress.pairing = Some(pairing);
                            progress.error = Some(error_code(&error));
                        }
                    }
                }
            }
        }
        Ok(snapshot.available)
    }
    fn remember_announcement(
        &self,
        value: Announcement,
        source: SocketAddr,
        generation: u64,
    ) -> Result<(), HostError> {
        if value.listen_port == 0
            || value.device_id == self.host.device_id
            || source.ip().is_unspecified()
            || source.ip().is_multicast()
            || PeerPin::from_sha256(&value.fingerprint_sha256).is_err()
        {
            return Ok(());
        }
        let matching = self
            .memberships()?
            .into_iter()
            .filter(|member| {
                member.device_id == value.device_id
                    && !member.revoked
                    && member.state == PeerJoinState::Ready
                    && member.pin == value.fingerprint_sha256
            })
            .map(|member| (member.profile_id, member.device_id))
            .collect::<Vec<_>>();
        let address = SocketAddr::new(source.ip(), value.listen_port);
        let key = NearbyKey {
            device_id: value.device_id,
            pin: value.fingerprint_sha256.clone(),
        };
        let alias_claim = if value.alias.is_some() {
            self.host.peer_alias_claim(
                &self.owner,
                value.device_id,
                &value.fingerprint_sha256,
            )?
        } else {
            None
        };
        let stale_alias = {
            let state = self.shared.lock().map_err(|_| HostError::StatePoisoned)?;
            if state.generation != generation {
                return Ok(());
            } else {
                value.alias.as_ref().is_some_and(|alias| {
                    let previous = state
                        .observed_aliases
                        .get(&(value.device_id, value.fingerprint_sha256.clone()));
                    let previous_stale = previous.is_some_and(|previous| {
                        previous.revision > alias.revision
                            || (previous.revision == alias.revision
                                && (previous.alias != alias.effective_alias
                                    || previous.source != alias.source))
                    });
                    let claim_stale = alias_claim.as_ref().is_some_and(|claim| {
                        claim.revision > alias.revision
                            || (claim.revision == alias.revision
                                && (claim.effective_alias != alias.effective_alias
                                    || claim.source != alias.source))
                    });
                    previous_stale || claim_stale
                })
            }
        };
        if stale_alias {
            return Ok(());
        }
        if !matching.is_empty()
            && let Some(alias) = value.alias.as_ref()
            && !self.host.record_observed_peer_alias(
                &self.owner,
                value.device_id,
                &value.fingerprint_sha256,
                &alias.effective_alias,
                alias.source,
                alias.revision,
                now(),
            )?
        {
            return Ok(());
        }
        let mut state = self.shared.lock().map_err(|_| HostError::StatePoisoned)?;
        if state.generation != generation || state.addresses.contains(&address) {
            return Ok(());
        }
        let at = Instant::now();
        state.nearby.retain(|_, candidate| candidate.expires > at);
        state
            .observed_aliases
            .retain(|_, alias| alias.expires > at);
        if let Some(alias) = value.alias {
            if !state.observed_aliases.contains_key(&(
                value.device_id,
                value.fingerprint_sha256.clone(),
            )) && state.observed_aliases.len() >= MAX_CANDIDATE_DEVICES
            {
                return Ok(());
            }
            state.observed_aliases.insert(
                (value.device_id, value.fingerprint_sha256.clone()),
                ObservedAlias {
                    alias: alias.effective_alias,
                    source: alias.source,
                    revision: alias.revision,
                    expires: at + CANDIDATE_TTL,
                },
            );
        }
        if matching.is_empty() {
            // Presence never becomes a route, forced sync, membership, or grant.
            if let Some(candidate) = state.nearby.get_mut(&key) {
                if !candidate.addresses.contains(&address) {
                    if candidate.addresses.len() >= MAX_DEVICE_CANDIDATES {
                        return Ok(());
                    }
                    candidate.addresses.push(address);
                    candidate.addresses.sort();
                }
                candidate.expires = at + CANDIDATE_TTL;
                return Ok(());
            }
            if state.nearby.len() >= MAX_CANDIDATE_DEVICES {
                return Ok(());
            }
            state.nearby.insert(
                key,
                NearbyCandidate {
                    addresses: vec![address],
                    expires: at + CANDIDATE_TTL,
                },
            );
            return Ok(());
        }
        state.nearby.remove(&key);
        state.candidates.retain(|_, values| {
            values.retain(|c| c.expires > at);
            !values.is_empty()
        });
        if !state.candidates.contains_key(&value.device_id)
            && state.candidates.len() >= MAX_CANDIDATE_DEVICES
        {
            return Ok(());
        }
        let candidates = state.candidates.entry(value.device_id).or_default();
        if let Some(c) = candidates
            .iter_mut()
            .find(|c| c.endpoint == address && c.pin == value.fingerprint_sha256)
        {
            c.expires = at + CANDIDATE_TTL;
            return Ok(());
        }
        if candidates.len() >= MAX_DEVICE_CANDIDATES {
            return Ok(());
        }
        // This remains an unauthenticated hint. Only promote after a pinned
        // service exchange succeeds; the original durable route is untouched.
        candidates.push(Candidate {
            endpoint: address,
            pin: value.fingerprint_sha256,
            expires: at + CANDIDATE_TTL,
        });
        for key in matching {
            state.forced.insert(key);
        }
        Ok(())
    }
    fn incoming(&self, generation: u64, outcome: PeerServiceOutcome) {
        match outcome {
            PeerServiceOutcome::Synchronized {
                profile_id,
                device_id,
                member_generation,
                result,
            } => {
                let key = (profile_id, device_id);
                if let Some(pairing) = result.pairing_version
                    && pairing.remote_generation == member_generation
                    && self
                        .sync_members(key)
                        .is_ok_and(|(_, current)| current == pairing)
                {
                    if alias_confirmation_eligible(&result) {
                        self.confirm_aliases(device_id, generation);
                    }
                    self.publish(key, generation, pairing, None, &Ok(Some(result)));
                }
            }
            PeerServiceOutcome::OriginalTransferred {
                profile_id,
                device_id,
                ..
            } => {
                self.touch((profile_id, device_id), generation);
            }
            PeerServiceOutcome::Probed {
                profile_id,
                device_id,
            } => {
                self.touch((profile_id, device_id), generation);
            }
            PeerServiceOutcome::InvitationReceived => {}
            // A greeting answers a question the caller asked directly; it has no
            // profile to attribute progress to and changes no controller state.
            PeerServiceOutcome::Greeted { .. } => {}
            PeerServiceOutcome::Joined(status) => {
                let peer = if status.issuer_device_id == self.host.device_id {
                    status.joiner_device_id
                } else {
                    status.issuer_device_id
                };
                self.touch((status.profile_id, peer), generation);
                if let Ok(mut state) = self.shared.lock() {
                    if state.generation == generation {
                        state.nearby.retain(|key, _| key.device_id != peer);
                        state.forced.insert((status.profile_id, peer));
                    }
                }
            }
        }
    }
    fn local_addresses(&self) -> Result<Vec<SocketAddr>, HostError> {
        Ok(self
            .shared
            .lock()
            .map_err(|_| HostError::StatePoisoned)?
            .addresses
            .clone())
    }
    fn publish(
        &self,
        key: (ProfileId, DeviceId),
        generation: u64,
        pairing: PairingVersion,
        attempt: Option<Uuid>,
        result: &Result<Option<PeerSyncResult>, HostError>,
    ) {
        if let Ok(mut shared) = self.shared.lock() {
            if shared.generation != generation {
                return;
            }
            let p = shared.progress.entry(key).or_default();
            if let Some(id) = attempt {
                if p.busy_id != Some(id) {
                    return;
                }
                if std::mem::take(&mut p.history_pending)
                    && result.is_ok()
                    && p.pairing == Some(pairing)
                {
                    self.host.peers.history.recheck(key.0, key.1);
                }
                p.busy = false;
                p.busy_id = None;
                p.attempt_cancel = None;
                p.observe_route_result(result);
                if let Some(evidence) = p.last_outbound_attempt.as_mut() {
                    let (outcome, code) = match result {
                        Ok(Some(value)) if value.events_complete => (SyncOutcome::Confirmed, None),
                        Ok(Some(_)) => (SyncOutcome::Partial, None),
                        Ok(None) => (SyncOutcome::Unchanged, None),
                        Err(HostError::PeerCancelled | HostError::Stopped) => {
                            (SyncOutcome::Interrupted, Some("cancelled"))
                        }
                        Err(error) => (SyncOutcome::Failed, Some(error_code(error))),
                    };
                    evidence.finish(outcome, code);
                }
            } else if p.pairing != Some(pairing) {
                *p = Progress::default();
            }
            p.pairing = Some(pairing);
            match result {
                Ok(Some(value)) => {
                    p.record_exchange(value);
                    p.error = None;
                    p.failures = 0;
                    p.retry = None;
                    if !p.busy {
                        p.connection = if value.events_complete {
                            "idle"
                        } else {
                            "waiting"
                        };
                    }
                }
                Ok(None) => {
                    p.schedule_probe(Instant::now());
                    p.last_seen = Some(now());
                    p.error = None;
                    p.failures = 0;
                    p.retry = None;
                    if !p.busy {
                        p.connection = "idle";
                    }
                }
                Err(HostError::PeerCancelled) => {
                    p.reset_probe();
                    p.error = None;
                    p.connection = "waiting";
                    p.retry = Some(Instant::now() + Duration::from_secs(30));
                }
                Err(error) => {
                    p.reset_probe();
                    p.error = Some(error_code(error));
                    p.connection = "error";
                    p.failures = p.failures.saturating_add(1);
                    p.retry = Some(
                        Instant::now() + Duration::from_secs((1u64 << p.failures.min(5)).min(30)),
                    );
                }
            }
        }
    }
    fn sync_members(
        &self,
        (profile, device): (ProfileId, DeviceId),
    ) -> Result<(PeerPin, PairingVersion), HostError> {
        if device == self.host.device_id {
            return Err(HostError::InvalidRequest);
        }
        let members = self.host.peer_members_with_claims(&self.owner, profile)?;
        let ready = |device| {
            let member = members
                .iter()
                .find(|m| m.record.device_id == device)
                .ok_or(HostError::PeerMemberMissing)?;
            if member.record.revoked {
                Err(HostError::PeerMemberRevoked)
            } else if member.record.state != PeerJoinState::Ready {
                Err(HostError::PeerMemberNotReady)
            } else {
                Ok(member)
            }
        };
        let local = ready(self.host.device_id)?;
        let remote = ready(device)?;
        Ok((
            PeerPin::from_sha256(&remote.record.pin)?,
            PairingVersion::from_members(local, remote),
        ))
    }
    fn touch(&self, key: (ProfileId, DeviceId), generation: u64) {
        if let Ok(mut shared) = self.shared.lock() {
            if shared.generation == generation {
                let p = shared.progress.entry(key).or_default();
                p.last_seen = Some(now());
                if !p.busy {
                    p.connection = "idle";
                }
            }
        }
    }
    fn confirm_aliases(&self, device: DeviceId, generation: u64) {
        let Ok(members) = self.memberships() else {
            return;
        };
        let pins = members
            .into_iter()
            .filter(|member| {
                member.device_id == device
                    && !member.revoked
                    && member.state == PeerJoinState::Ready
            })
            .map(|member| member.pin)
            .collect::<Vec<_>>();
        let observations = {
            let Ok(shared) = self.shared.lock() else {
                return;
            };
            if shared.generation != generation {
                return;
            }
            pins.into_iter()
                .filter_map(|pin| {
                    shared
                        .observed_aliases
                        .get(&(device, pin.clone()))
                        .map(|alias| {
                            (
                                pin,
                                alias.alias.clone(),
                                alias.source,
                                alias.revision,
                            )
                        })
                })
                .collect::<Vec<_>>()
        };
        let confirmed_at_ms = now();
        for (pin, effective_alias, source, revision) in observations {
            let _ = self.host.record_confirmed_peer_alias(
                &self.owner,
                device,
                &pin,
                &effective_alias,
                source,
                revision,
                confirmed_at_ms,
            );
        }
    }
    async fn attempt(
        &self,
        route: Route,
        cancel: PeerCancellation,
        generation: u64,
        trigger: SyncTrigger,
    ) -> Result<Option<PeerSyncResult>, HostError> {
        let key = (route.profile, route.device);
        let (pin, pairing) = self.sync_members(key)?;
        if !trigger.skips_probe() {
            let quiet = {
                let state = self.shared.lock().map_err(|_| HostError::StatePoisoned)?;
                if state.generation != generation {
                    return Err(HostError::PeerCancelled);
                }
                state.progress.get(&key).and_then(|progress| {
                    if progress.busy
                        || progress.pairing != Some(pairing)
                        || !progress.probe_after.is_some_and(|until| until > Instant::now())
                    {
                        return None;
                    }
                    progress
                        .memo
                        .as_ref()
                        .filter(|memo| memo.events_complete)
                        .and_then(|memo| memo.sent_history_fingerprint.clone())
                })
            };
            if let Some(previous) = quiet
                && self.host.local_history_fingerprint(&self.owner, route.profile)? == previous
            {
                return Ok(None);
            }
        }
        let id = Uuid::new_v4();
        let attempt_cancel = PeerCancellation::new();
        let memo = {
            let mut shared = self.shared.lock().map_err(|_| HostError::StatePoisoned)?;
            if shared.generation != generation {
                return Err(HostError::PeerCancelled);
            }
            let p = shared.progress.entry(key).or_default();
            if p.busy {
                return Err(HostError::PeerBusy);
            }
            if p.pairing != Some(pairing) {
                *p = Progress::default();
                p.pairing = Some(pairing);
            }
            p.busy = true;
            p.busy_id = Some(id);
            p.attempt_cancel = Some(attempt_cancel.clone());
            p.connection = "connecting";
            if p.last_outbound_attempt
                .as_ref()
                .is_some_and(|attempt| attempt.manual)
            {
                p.last_manual_attempt = p.last_outbound_attempt.take();
            }
            p.last_outbound_attempt =
                Some(PeerSyncAttempt::new(id, matches!(trigger, SyncTrigger::Manual), route.endpoints.len()));
            p.memo.clone()
        };
        let busy = Busy {
            shared: self.shared.clone(),
            key,
            generation,
            id,
        };
        let transfer = self.transfer_attempt(
            &route, pin, pairing, attempt_cancel.clone(), memo, trigger.skips_probe(), Some(&busy),
        );
        tokio::pin!(transfer);
        let result = tokio::select! {
            result = &mut transfer => result,
            _ = cancel.cancelled() => {
                attempt_cancel.cancel();
                transfer.await
            }
        };
        let result = match result {
            Err(_) if attempt_cancel.is_cancelled() => Err(HostError::PeerCancelled),
            other => other,
        };
        if matches!(&result, Ok(Some(value)) if alias_confirmation_eligible(value)) {
            self.confirm_aliases(route.device, generation);
        }
        self.publish(key, generation, pairing, Some(id), &result);
        result
    }
    async fn transfer_attempt(
        &self,
        route: &Route,
        pin: PeerPin,
        pairing: PairingVersion,
        cancel: PeerCancellation,
        memo: Option<PeerSyncResult>,
        force: bool,
        busy: Option<&Busy>,
    ) -> Result<Option<PeerSyncResult>, HostError> {
        let key = (route.profile, route.device);
        let mut failure = None;
        let port = self
            .local_addresses()?
            .first()
            .ok_or(HostError::PeerTransportUnavailable)?
            .port();
        let own = self
            .host
            .local_history_fingerprint(&self.owner, route.profile)?;
        let probe = memo.as_ref().filter(|saved| {
            !force
                && saved.events_complete
                && (!saved.can_send || saved.sent_history_fingerprint.as_ref() == Some(&own))
        });
        let options = PeerTransportOptions {
            handshake_timeout: Duration::from_secs(2),
            channel_lifetime: Duration::from_secs(120),
        };
        for (index, &address) in route.endpoints.iter().enumerate() {
            if cancel.is_cancelled() {
                return Err(HostError::PeerCancelled);
            }
            let started = Instant::now();
            let mut stage = SyncStage::Dial;
            let mut at = |next| {
                stage = next;
                if let Some(busy) = busy {
                    busy.endpoint(address, stage, index + 1)?;
                }
                Ok::<_, HostError>(())
            };
            let result = async {
                at(SyncStage::Dial)?;
                let mut channel = self
                    .host
                    .connect_peer_transport_pinned(
                        &self.owner,
                        address,
                        Some(pin),
                        options,
                        cancel.clone(),
                        || at(SyncStage::Tls),
                    )
                    .await?;
                if let Some(saved) = probe {
                    at(SyncStage::Probe)?;
                    let observed = self
                        .host
                        .probe_peer_over_transport(
                            &self.owner,
                            route.profile,
                            route.device,
                            channel,
                            port,
                        )
                        .await?;
                    if let Some(busy) = busy {
                        busy.update(|p| {
                            p.observed_runtime = Some(observed.runtime_id);
                            p.observed_history_fingerprint = observed.history_fingerprint.clone();
                            p.observed_snapshot =
                                observed.origin.as_ref().zip(observed.head.as_ref()).map(
                                    |(origin, head)| PeerSnapshot {
                                        origin: origin.clone(),
                                        head: head.clone(),
                                    },
                                );
                            p.last_seen = Some(now());
                        })?;
                    }
                    if saved.peer_runtime_id == Some(observed.runtime_id)
                        && (!saved.can_receive
                            || (saved.received_history_fingerprint.is_some()
                                && saved.received_history_fingerprint
                                    == observed.history_fingerprint))
                    {
                        return Ok(None);
                    }
                    // The legacy probe consumes its frame stream. A changed
                    // inventory needs a fresh Sync service on this same address.
                    at(SyncStage::Dial)?;
                    channel = self
                        .host
                        .connect_peer_transport_pinned(
                            &self.owner,
                            address,
                            Some(pin),
                            options,
                            cancel.clone(),
                            || at(SyncStage::Tls),
                        )
                        .await?;
                }
                at(SyncStage::Sync)?;
                self.host
                    .select_peer_service(
                        &self.owner,
                        &channel,
                        PeerServiceKind::Sync,
                        Some(route.profile),
                        Some(route.device),
                        port,
                    )
                    .await?;
                self.host
                    .synchronize_peer_profile_over_transport(
                        &self.owner,
                        route.profile,
                        route.device,
                        channel,
                        PeerSyncOptions::default(),
                    )
                    .await
                    .map(Some)
            }
            .await;
            // A successful probe authenticates its own channel, not the next dial.
            let authenticated = matches!(stage, SyncStage::Probe | SyncStage::Sync);
            let result = match result {
                Err(HostError::PeerTransportUnavailable) if authenticated => {
                    Err(HostError::PeerConnectionLost)
                }
                result => result,
            };
            let outcome = match &result {
                Ok(Some(value)) if value.events_complete => SyncOutcome::Confirmed,
                Ok(Some(_)) => SyncOutcome::Partial,
                Ok(None) => SyncOutcome::Unchanged,
                Err(_) => SyncOutcome::Failed,
            };
            let mut report = SyncEndpointAttempt {
                address,
                stage,
                authenticated,
                outcome,
                error_code: result.as_ref().err().map(error_code),
                elapsed_ms: started.elapsed().as_millis().try_into().unwrap_or(u64::MAX),
            };
            match result {
                Ok(value) => {
                    if value
                        .as_ref()
                        .is_some_and(|value| value.pairing_version != Some(pairing))
                        || self.sync_members(key)?.1 != pairing
                    {
                        return Err(HostError::PeerMemberGenerationStale);
                    }
                    if let Some(busy) = busy {
                        busy.endpoint(address, SyncStage::SaveRoute, index + 1)?;
                    }
                    if let Err(error) = self.host.save_peer_route_for_pairing(
                        &self.owner,
                        route.profile,
                        route.device,
                        pin,
                        pairing,
                        address,
                        &cancel,
                    ) {
                        report.stage = SyncStage::SaveRoute;
                        report.outcome = SyncOutcome::Failed;
                        report.error_code = Some(error_code(&error));
                        report.elapsed_ms =
                            started.elapsed().as_millis().try_into().unwrap_or(u64::MAX);
                        if let Some(busy) = busy {
                            // A route write cannot roll back an acknowledged exchange.
                            if let Some(exchange) = value.as_ref() {
                                busy.update(|p| p.record_exchange(exchange))?;
                            }
                            busy.record(report)?;
                        }
                        return Err(error);
                    }
                    if let Some(busy) = busy {
                        busy.record(report)?;
                    }
                    return Ok(value);
                }
                Err(error) => {
                    if let Some(busy) = busy {
                        busy.record(report)?;
                    }
                    if !matches!(
                        error,
                        HostError::PeerTransportUnavailable
                            | HostError::PeerConnectionLost
                            | HostError::PeerTimeout
                            | HostError::PeerTls
                            | HostError::PeerPinMismatch
                    ) {
                        return Err(error);
                    }
                    let priority = match stage {
                        SyncStage::Dial => 0,
                        SyncStage::Tls if matches!(error, HostError::PeerPinMismatch) => 2,
                        SyncStage::Tls => 1,
                        _ => 3,
                    };
                    if failure.as_ref().is_none_or(|(best, _)| priority >= *best) {
                        failure = Some((priority, error));
                    }
                }
            }
        }
        Err(failure.map_or(HostError::PeerRouteMissing, |(_, error)| error))
    }
    fn dispatch_routes(
        &self,
        mut routes: Vec<Route>,
        jobs: &mut JoinSet<()>,
        cancel: &PeerCancellation,
        generation: u64,
        changes: Option<&super::history_wake::Batch>,
    ) {
        if let Some(batch) = changes {
            routes.retain(|route| batch.needs_check(route.profile, route.device));
        }
        if routes.is_empty() || jobs.len() >= 2 {
            return;
        }
        let Ok(mut state) = self.shared.lock() else {
            return;
        };
        if state.generation != generation || cancel.is_cancelled() {
            return;
        }
        let count = routes.len();
        if changes.is_some() {
            routes.rotate_left(state.history_cursor % count);
            state.history_cursor = state.history_cursor.wrapping_add(1);
        } else {
            routes.rotate_left(state.route_cursor % count);
            state.route_cursor = state.route_cursor.wrapping_add(1);
            routes.sort_by_key(|route| !state.forced.contains(&(route.profile, route.device)));
        }
        for route in routes {
            let key = (route.profile, route.device);
            let force = changes.is_none() && state.forced.contains(&key);
            if let Some(progress) = state.progress.get_mut(&key) {
                if progress.busy {
                    progress.history_pending |= changes.is_some();
                    continue;
                }
                if !force && progress.retry.is_some_and(|at| at > Instant::now()) {
                    continue;
                }
            }
            if jobs.len() >= 2 {
                continue;
            }
            if force {
                state.forced.remove(&key);
            }
            let network = self.clone();
            let cancel = cancel.clone();
            jobs.spawn(async move {
                let _ = network
                    .attempt(route, cancel, generation, SyncTrigger::Automatic { force })
                    .await;
            });
        }
    }

    async fn run(
        self,
        mut listener: super::PeerTransportListener,
        cancel: PeerCancellation,
        generation: u64,
        incoming: Arc<super::original_transfer::TransferCompletion>,
    ) {
        let mut activity = self.activity.subscribe();
        let mut mode = *activity.borrow_and_update();
        let mut interval = tokio::time::interval(mode.period());
        interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        #[cfg(test)]
        let udp = self
            .host
            .peers
            .dial_table
            .get()
            .is_none()
            .then(discovery_socket)
            .and_then(Result::ok);
        #[cfg(not(test))]
        let udp = discovery_socket().ok();
        let mut packet = [0u8; 1025];
        let mut jobs = JoinSet::new();
        let mut incoming_jobs = JoinSet::new();
        let mut auto_jobs = JoinSet::<AutoCompletion>::new();
        let mut auto = AutoQueue::new();
        let mut next_recovery = Instant::now();
        let mut changes = self.host.peers.history.subscribe();
        loop {
            if cancel.is_cancelled() || self.host.peers.cancel.is_cancelled() {
                break;
            }
            // Fair selection keeps a stream of new handshakes from starving
            // discovery/local-head checks; the explicit check fences cancel.
            tokio::select! {
                _=cancel.cancelled()=>break,
                _=self.host.peers.cancel.cancelled()=>break,
                changed = activity.changed() => {
                    if changed.is_err() { break; }
                    let next = *activity.borrow_and_update();
                    let resume = mode.resume != next.resume;
                    mode = next;
                    if resume {
                        self.prepare_foreground(generation);
                        next_recovery = Instant::now();
                    }
                    let delay = if resume { Duration::ZERO } else { mode.period() };
                    interval = tokio::time::interval_at(tokio::time::Instant::now() + delay, mode.period());
                    interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
                },
                batch = changes.next(), if jobs.len() < 2 => {
                    let Some(batch) = batch else { break };
                    #[cfg(test)]
                    if self.host.peers.dial_table.get().is_some_and(|table| table.manual_only()) {
                        continue;
                    }
                    if let Ok(routes) = self.routes() {
                        self.dispatch_routes(routes, &mut jobs, &cancel, generation, Some(&batch));
                    }
                },
                _=self.restore_wake.notified()=>{
                    #[cfg(test)]
                    if !self.auto_ticks_paused_for_test() {
                        if let Err(error)=auto.tick(&self,&cancel,generation,&mut auto_jobs,true){if let Ok(mut state)=self.shared.lock(){state.auto_deferred=true;state.auto_error=Some(error_code(&error));}}
                    }
                    #[cfg(not(test))]
                    if let Err(error)=auto.tick(&self,&cancel,generation,&mut auto_jobs,true){if let Ok(mut state)=self.shared.lock(){state.auto_deferred=true;state.auto_error=Some(error_code(&error));}}
                },
                result=listener.accept(cancel.clone())=>{match result {Ok(channel)=>{if incoming.track_channel(&channel).is_err(){drop(channel);break;}if incoming_jobs.len()>=8{drop(channel);continue;}let network=self.clone();let completion=incoming.clone();let route_cancel=cancel.clone();let lease=match self.host.peers.register(false){Ok(l)=>l,Err(_)=>break};incoming_jobs.spawn(async move{let _lease=lease;if let Ok(outcome)=network.host.accept_peer_service_owned_scoped(&network.owner,channel,Some(completion),Some(route_cancel)).await{network.incoming(generation,outcome);}});},Err(HostError::PeerTimeout|HostError::PeerTls)=>{},Err(_)=>break}},
                received=async{match &udp {Some(socket)=>socket.recv_from(&mut packet).await,None=>std::future::pending().await}}=>{
                    if let Ok((n,source))=received{if n<=1024{if let Some(value)=parse_announcement(&packet[..n]){let _=self.remember_announcement(value,source,generation);}}}
                },
                _=interval.tick()=>{
                    #[cfg(test)]
                    if self.host.peers.dial_table.get().is_some_and(|table| table.manual_only()) { continue; }
                    if let Ok(mut state)=self.shared.lock(){if state.generation!=generation{break;}state.addresses=listener_endpoints(&self.host, listener.addr());}
                    if let Some(socket)=&udp {if let Ok(identity)=self.host.transport_identity(&self.owner){let alias=self.host.environment_alias_announcement(&self.owner).ok().map(|(effective_alias,source,revision)|AnnouncementAlias{effective_alias,source,revision});let (legacy,enriched)=discovery_frames(&identity,listener.addr().port(),alias);for bytes in [legacy,enriched].into_iter().flatten(){let _=socket.try_send_to(&bytes,SocketAddr::from((DISCOVERY_GROUP,discovery_port())));let _=socket.try_send_to(&bytes,SocketAddr::from((Ipv4Addr::BROADCAST,discovery_port())));}}}
                    if jobs.len() >= 2 { continue; }
                    if let Ok(routes) = self.automatic_routes(&cancel, generation, &mut next_recovery) {
                        self.dispatch_routes(routes, &mut jobs, &cancel, generation, None);
                    }
                    #[cfg(test)]
                    if !self.auto_ticks_paused_for_test() {
                        if let Err(error)=auto.tick(&self,&cancel,generation,&mut auto_jobs,false){if let Ok(mut state)=self.shared.lock(){state.auto_deferred=true;state.auto_error=Some(error_code(&error));}}
                    }
                    #[cfg(not(test))]
                    if let Err(error)=auto.tick(&self,&cancel,generation,&mut auto_jobs,false){if let Ok(mut state)=self.shared.lock(){state.auto_deferred=true;state.auto_error=Some(error_code(&error));}}
                },
                result=auto_jobs.join_next(),if !auto_jobs.is_empty()=>{if let Some(result)=result{auto.completed(result,&self);}},
                _=incoming_jobs.join_next(),if !incoming_jobs.is_empty()=>{},
                _=jobs.join_next(),if !jobs.is_empty()=>{},
            }
        }
        cancel.cancel();
        drop(listener);
        #[cfg(test)]
        incoming.before_worker_exit().await;
        let drain = async {
            while !jobs.is_empty() || !auto_jobs.is_empty() || !incoming_jobs.is_empty() {
                tokio::select! {_=incoming_jobs.join_next(),if !incoming_jobs.is_empty()=>{},_=jobs.join_next(),if !jobs.is_empty()=>{},result=auto_jobs.join_next(),if !auto_jobs.is_empty()=>{if let Some(result)=result{auto.completed(result,&self);}}}
            }
        };
        if tokio::time::timeout(Duration::from_secs(6), drain)
            .await
            .is_err()
        {
            jobs.abort_all();
            auto_jobs.abort_all();
            incoming_jobs.abort_all();
            while jobs.join_next().await.is_some() {}
            while auto_jobs.join_next().await.is_some() {}
            while incoming_jobs.join_next().await.is_some() {}
        }
        if let Ok(mut shared) = self.shared.lock() {
            if shared.generation == generation {
                shared.generation = shared.generation.saturating_add(1);
                shared.addresses.clear();
                shared.candidates.clear();
                for progress in shared.progress.values_mut() {
                    progress.busy = false;
                    progress.history_pending = false;
                    progress.busy_id = None;
                    if let Some(cancel) = progress.attempt_cancel.take() {
                        cancel.cancel();
                    }
                    progress.connection = "idle";
                    if let Some(attempt) = progress.last_outbound_attempt.as_mut() {
                        attempt.finish(SyncOutcome::Interrupted, Some("cancelled"));
                    }
                }
            }
        }
    }
}

#[cfg(test)]
#[path = "network_tests.rs"]
mod tests;
