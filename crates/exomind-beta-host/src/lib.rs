//! The authenticated Beta host. HTTP and trusted native IPC share this facade;
//! the legacy Runtime and its stores are never instantiated here.
mod agent_access;
mod agent_access_http;
pub use agent_access::{AgentAccess, AgentAccessCheck, AgentCapability};
mod agent_export;
mod agent_export_http;
mod agent_wait;
mod agent_wait_http;
mod grant_management;
pub use grant_management::{GrantCredential, GrantMetadata, ManagedGrantIssue};
mod external_summaries;
mod external_summaries_http;
mod http;
mod local_intents;
mod local_sources;
pub mod members;
mod model_config;
mod model_config_http;
mod model_provider;
pub mod native_workspace;
mod profile_archive;
mod summary_jobs;
mod summary_jobs_http;
mod summary_material;
mod summary_material_consent;
pub use summary_material_consent::SummaryMaterialConsent;
pub use profile_archive::{
    ArchiveBudget, ArchiveCancelHandle, ArchiveLimits, ArchivePreviewId, ProfileArchiveConflict,
    ProfileArchiveError, ProfileArchiveExportReceipt, ProfileArchiveImportReceipt,
    ProfileArchiveOriginPreview, ProfileArchivePhase, ProfileArchivePreview,
    ProfileArchiveProgress, ProfileArchiveUnverifiedOrigin,
};
pub use local_sources::{
    LocalSourceBegin, LocalSourceInfo, LocalSourceState, MAX_LOCAL_SOURCE_BYTES,
    MAX_LOCAL_SOURCE_CHUNK_BYTES,
};
pub use model_config::{
    SummaryModelConfiguration, SummaryModelConfigurationCommand, SummaryModelSecretUpdate,
};
pub use originals::HostOriginalReadPermit;
pub use summary_jobs::SummaryServiceStatus;
pub(crate) mod original_lifecycle;
#[cfg(test)]
mod original_read_permit_tests;
#[cfg(test)]
mod original_tests;
mod originals;
mod originals_http;
mod peers;
mod record_organization;
pub use record_organization::ProfileWriter;
pub use peers::{
    EventDelivery,
    ApprovePeerInvitationReplacement, CreatePeerInvitation, DEFAULT_ORIGINAL_AUTO_BYTES,
    DeviceIdentityInfo, EnvironmentAliasSource, EnvironmentAliasView, IssuedPeerInvitation,
    MAX_ENVIRONMENT_ALIAS_CHARS, MAX_ORIGINAL_AUTO_BYTES, MIN_ORIGINAL_AUTO_BYTES,
    NearbyPeerCandidate, OriginalAutoBackoff, OriginalAutoPolicy, OriginalAutoPolicyCommand,
    NetworkScanResult, OriginalAutoQueueStatus,
    OriginalAutoSuppression, OriginalAutoSuppressionCommand, OriginalLocalIntent,
    OriginalTransferOptions, OriginalTransferResult, PEER_CORE_SCHEMA, PEER_PROTOCOL,
    PeerCancellation, PeerCapabilities, PeerChannel, PeerClaimReceipt, PeerConnectionView,
    PeerConnectionKind, PeerConnectionTestState, PeerEnvironmentRecord,
    PeerInvitation, PeerInvitationOffer, PeerInvitationState, PeerInvitationStatus, PeerJoinClaim,
    PeerJoinAction, PeerJoinConfirmation, PeerJoinPlan, PeerJoinState, PeerJoinStatus, PeerMember, PeerMembershipEvidence,
    PeerNetwork, PeerNetworkConnection, PeerNetworkSettings, PeerNetworkStatus,
    PeerPairingProgress, PeerPairingStage, PeerRouteAction,
    PeerOriginalStatus, PeerPairingRepair, PeerPin, PeerProbe,
    PeerReadyAcknowledgement, PeerReadyReceipt, PeerRejoinExpectation, PeerServiceKind,
    PeerServiceOutcome, PeerSyncOptions, PeerSyncResult, PeerTransportListener,
    PeerTransportOptions, ReceivedInvitation, ScanScope,
};
pub mod diagnostics;
#[cfg(test)]
mod stop_tests;
mod storage;
mod timeblocks;
mod timeblocks_http;
mod timeline_period;
pub mod user_export;
pub mod user_export_source;
pub use original_lifecycle::{
    DEFAULT_ORIGINAL_RECLAIM_WINDOW, OriginalLifecycleHostStatus, OriginalLifecycleRemoteSource,
    RemoteOriginalProbeState,
};
pub use timeblocks::{DeadlineEnvelope, HostClock, HostClockSample, ServiceStatus};

use exomind_core::{
    AgentId, CaptureCommand, CommandId, Core, CoreError, DeviceId, EventPage, EventQuery,
    ProfileId, ProfileInfo, Receipt, WriterContext,
};
pub use http::{RunningServer, serve, serve_with_frontend_origins};
use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};
use std::{
    path::Path,
    sync::{
        Mutex, MutexGuard,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};
use storage::{Persistence, token, token_hash};
use uuid::Uuid;

pub const PROTOCOL: &str = "exomind-beta/1";
/// Native UI preferences are optional; unreadable preferences never redefine
/// ownership of the already initialized Host or its record store.
pub const DESKTOP_PREFERENCES_FILE: &str = "desktop-preferences.beta.json";

pub fn desktop_preferences_temporary_file(id: Uuid) -> String {
    format!("desktop-preferences.beta.{id}.tmp")
}

#[derive(Debug, thiserror::Error)]
pub enum HostError {
    #[error("host clock sample is unavailable or invalid")]
    ClockUnavailable,

    #[error("an absolute independent root is required")]
    InvalidRoot,
    #[error("the root belongs to another application")]
    ForeignRoot,
    #[error("the root is already in use")]
    RootInUse,
    #[error("private filesystem permissions could not be applied")]
    PrivatePermissions,
    #[error("existing owner credentials are unavailable or inconsistent")]
    CredentialsUnavailable,
    #[error("authentication required")]
    Unauthorized,
    #[error("capability or profile scope does not permit this action")]
    Forbidden,
    #[error("host has stopped")]
    Stopped,
    #[error("invalid request")]
    InvalidRequest,
    #[error("the bounded Agent wait concurrency limit is reached")]
    AgentWaitBusy,
    #[error("the Agent bundle response could not be serialized within its budget")]
    AgentBundleSerialization,
    #[error("resource was not found")]
    NotFound,
    #[error("host state lock was poisoned")]
    StatePoisoned,
    #[error("only a loopback listener is permitted")]
    UntrustedBind,
    #[error("request host or origin was rejected")]
    UntrustedOrigin,
    #[error("listener shutdown was interrupted")]
    Shutdown,
    #[error("request body exceeds the permitted size")]
    PayloadTooLarge,
    #[error("summary model configuration requires recovery")]
    ModelConfigurationRecoveryRequired,
    #[error("summary model configuration persistence is unavailable")]
    ModelConfigurationUnavailable,
    #[error("summary model configuration changed; reload before saving")]
    ModelConfigurationConflict,
    #[error("summary model configuration is invalid")]
    ModelConfigurationInvalid,
    #[error("all original verification slots are in use")]
    VerificationBusy,
    #[error("local UI intent requires recovery or completion of initialization")]
    IntentCacheCorrupt,
    #[error("local UI intent persistence could not be confirmed")]
    IntentCacheUnavailable,
    #[error("local intent changed in another application client")]
    IntentCacheConflict,
    #[error("local source cache requires recovery")]
    LocalSourceCorrupt,
    #[error("local source cache persistence could not be confirmed")]
    LocalSourceUnavailable,
    #[error("local source identity or generation conflicts")]
    LocalSourceConflict,
    #[error("local source copy is not complete")]
    LocalSourceIncomplete,
    #[error("local source does not match its expected digest")]
    LocalSourceHashMismatch,
    #[error("local source verification slots are busy")]
    LocalSourceBusy,
    #[error("device key requires recovery or completion of initialization")]
    PeerIdentityRecoveryRequired,
    #[error("device key persistence could not be confirmed")]
    PeerIdentityUnavailable,
    #[error("peer transport is unavailable")]
    PeerTransportUnavailable,
    #[error("Ready was committed but the last join confirmation was interrupted")]
    PeerJoinConfirmationLost,
    #[error("an established peer channel was interrupted")]
    PeerConnectionLost,
    #[error("the paired device has no dialable address")]
    PeerRouteMissing,
    #[error("the remote peer reported its service unavailable")]
    PeerRemoteUnavailable,
    #[error("device synchronization is disabled")]
    PeerNetworkDisabled,
    #[error("peer TLS authentication failed")]
    PeerTls,
    #[error("peer public key does not match the expected pin")]
    PeerPinMismatch,
    #[error("peer operation timed out")]
    PeerTimeout,
    #[error("peer operation was cancelled")]
    PeerCancelled,
    #[error("network scan scope is not permitted")]
    InvalidScanScope,
    #[error("peer transport resource limit reached")]
    PeerBusy,
    #[error("peer membership storage requires recovery")]
    PeerMembershipRecoveryRequired,
    #[error("peer membership persistence could not be confirmed")]
    PeerMembershipUnavailable,
    #[error("peer membership or join request conflicts with its durable identity")]
    PeerMembershipConflict,
    #[error("peer profile membership does not permit this operation")]
    PeerMembershipDenied,
    /// The four membership refusals used to share `PeerMembershipDenied`, which
    /// left the user unable to tell "deleted here" from "revoked there" from "a
    /// different device answered". They stay a denial on the wire — every
    /// `Rejection` mapping groups them — and differ only in what this Host
    /// records about its own state.
    #[error("peer has no membership row for this profile")]
    PeerMemberMissing,
    #[error("peer membership was revoked")]
    PeerMemberRevoked,
    #[error("peer membership is held by a different device key")]
    PeerMemberPinMismatch,
    #[error("peer membership is not in the ready state")]
    PeerMemberNotReady,
    #[error("peer membership changed since this session qualified")]
    PeerMemberGenerationStale,
    #[error("peer invitation has expired")]
    PeerInvitationExpired,
    #[error("peer invitation was revoked")]
    PeerInvitationRevoked,
    #[error("peer invitation was already claimed")]
    PeerInvitationConsumed,
    #[error("peer protocol or core schema requires an explicit upgrade")]
    PeerProtocolMismatch,
    #[error("peer sync acknowledgement storage requires recovery")]
    PeerSyncRecoveryRequired,
    #[error("peer sync acknowledgement persistence could not be confirmed")]
    PeerSyncUnavailable,
    #[error("peer replica checkpoint requires explicit reconstruction")]
    PeerSyncResetRequired,
    #[error("core operation failed")]
    Core(#[from] CoreError),
    #[error("host database operation failed")]
    Database(#[from] rusqlite::Error),
    #[error("host filesystem operation failed")]
    Filesystem(#[from] std::io::Error),
    #[error("host persisted data is invalid")]
    Serialization(#[from] serde_json::Error),
}

/// Shared transport classification for network status and Native failures.
/// A failed handshake alone does not establish that the device identity changed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PeerTransportFailureKind {
    PinMismatch,
    TlsHandshakeFailed,
}

impl PeerTransportFailureKind {
    pub fn code(self) -> &'static str {
        match self {
            Self::PinMismatch => "pin_mismatch",
            Self::TlsHandshakeFailed => "tls_handshake_failed",
        }
    }
}

impl HostError {
    pub fn peer_transport_failure(&self) -> Option<PeerTransportFailureKind> {
        match self {
            Self::PeerPinMismatch => Some(PeerTransportFailureKind::PinMismatch),
            Self::PeerTls => Some(PeerTransportFailureKind::TlsHandshakeFailed),
            _ => None,
        }
    }

    /// True for every refusal that means "this membership does not authorize the
    /// operation". The specific variants describe *why* so a page can name the
    /// next step, but they are one family: callers that only care that access was
    /// refused should ask this rather than enumerate the variants.
    pub fn is_membership_denial(&self) -> bool {
        matches!(
            self,
            Self::PeerMembershipDenied
                | Self::Forbidden
                | Self::Unauthorized
                | Self::PeerMemberMissing
                | Self::PeerMemberRevoked
                | Self::PeerMemberPinMismatch
                | Self::PeerMemberNotReady
                | Self::PeerMemberGenerationStale
        )
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum GrantKind {
    Observer,
    Human,
    AgentNote,
    SummaryProducer,
}

impl GrantKind {
    fn label(self) -> &'static str {
        match self {
            Self::Observer => "observer",
            Self::Human => "human",
            Self::AgentNote => "agent_note",
            Self::SummaryProducer => "summary_producer",
        }
    }
    fn parse(value: &str) -> Result<Self, HostError> {
        match value {
            "observer" => Ok(Self::Observer),
            "human" => Ok(Self::Human),
            "agent_note" => Ok(Self::AgentNote),
            "summary_producer" => Ok(Self::SummaryProducer),
            _ => Err(HostError::CredentialsUnavailable),
        }
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct GrantRequest {
    pub profile_id: ProfileId,
    pub kind: GrantKind,
    pub agent_id: Option<AgentId>,
}

#[derive(Serialize)]
pub struct IssuedGrant {
    pub grant_id: Uuid,
    pub profile_id: ProfileId,
    pub kind: GrantKind,
    pub token: String,
}

#[derive(Clone, Copy)]
enum Authority {
    Owner,
    Grant(Uuid),
}

/// An in-process capability, not a serializable request DTO. Each final
/// operation checks its lifecycle and current revocation state under the gate.
#[derive(Clone)]
pub struct Session {
    runtime_id: Uuid,
    authority: Authority,
    // Only native window admission may pin an enrolled writer. HTTP grants never inherit it.
    window_subject: Option<Uuid>,
}

#[derive(Debug, Clone, Serialize)]
pub struct HostStatus {
    pub protocol: &'static str,
    pub instance_id: Uuid,
    pub runtime_id: Uuid,
    pub device_id: DeviceId,
    pub running: bool,
    pub capabilities: HostCapabilities,
}

#[derive(Debug, Clone, Serialize)]
pub struct HostCapabilities {
    pub originals: bool,
    pub max_original_chunk_bytes: usize,
    pub timeblocks: bool,
    pub typed_timeline: bool,
    pub timeline_period: bool,
    pub summary_jobs: bool,
    pub summary_originals: bool,
    pub correction_source: bool,
}

struct Resources {
    // Declaration order also governs Drop: close private cache connections
    // before persistence releases this Host's exclusive root lock.
    local_intents: Option<local_intents::Store>,
    local_sources: Option<local_sources::Store>,
    peer_identity: Option<std::sync::Arc<peers::Identity>>,
    core: Core,
    persistence: Persistence,
}
struct State {
    resources: Option<Resources>,
    listener_shutdown: Option<tokio::sync::oneshot::Sender<()>>,
}

pub struct BetaHost {
    runtime_id: Uuid,
    instance_id: Uuid,
    login_request: Mutex<Option<members::LoginRequest>>,
    device_id: DeviceId,
    accepting: AtomicBool,
    gate: Mutex<State>,
    verifications: originals::VerificationRegistry,
    source_jobs: local_sources::Jobs,
    peers: std::sync::Arc<peers::Runtime>,
    clock: std::sync::Arc<dyn HostClock>,
    original_reclaim_window_ms: u64,
    services: std::sync::Arc<timeblocks::Services>,
    summary_jobs: std::sync::Arc<summary_jobs::Services>,
    agent_wait: agent_wait::AgentWaitService,
    #[cfg(test)]
    capture_admitted: Mutex<Option<std::sync::mpsc::Sender<()>>>,
}

struct ProfileAuthority {
    human_id: Option<Uuid>,
    profile_id: ProfileId,
    kind: GrantKind,
    agent_id: Option<AgentId>,
}

impl BetaHost {
    pub fn open(root: &Path) -> Result<Self, HostError> {
        Self::open_with_clock(
            root,
            std::sync::Arc::new(timeblocks::SystemHostClock::new()?),
        )
    }
    pub fn open_with_clock(
        root: &Path,
        clock: std::sync::Arc<dyn HostClock>,
    ) -> Result<Self, HostError> {
        Self::open_with_clock_and_recovery_window(root, clock, DEFAULT_ORIGINAL_RECLAIM_WINDOW)
    }

    /// Opens a Host with an adjustable engineering default. Each reclaim stores
    /// its chosen deadline, so later configuration changes do not rewrite it.
    pub fn open_with_clock_and_recovery_window(
        root: &Path,
        clock: std::sync::Arc<dyn HostClock>,
        recovery_window: Duration,
    ) -> Result<Self, HostError> {
        let original_reclaim_window_ms = u64::try_from(recovery_window.as_millis())
            .ok()
            .filter(|value| *value <= i64::MAX as u64)
            .ok_or(HostError::InvalidRequest)?;
        let mut persistence = Persistence::open(root)?;
        let core_root = persistence.root.join("core");
        let main_database = core_root.join("beta-core.sqlite3");
        if persistence.owner_existed
            && (!main_database.exists() || std::fs::metadata(&main_database)?.len() == 0)
        {
            return Err(HostError::Core(CoreError::RecoveryRequired));
        }
        std::fs::create_dir_all(&core_root)?;
        storage::check_private_tree(&core_root)?;
        storage::private_path(&core_root, true)?;
        let core = match persistence.bound_device()? {
            Some(device) => Core::open_bound(&core_root, device)?,
            None => Core::open(&core_root)?,
        };
        persistence.bind_core(core.device_id())?;
        peers::membership_store::migrate_for_device(
            &mut persistence.auth,
            core.device_id(),
            clock.sample()?.wall_ms,
        )?;
        // Secure recognized core files only after Core has validated its schema
        // and ownership. Never modify a foreign directory to make it acceptable.
        storage::secure_private_tree(&core_root)?;
        // An existing key/binding is validated before any writable facade is
        // returned. Older B1 roots initialize only on explicit owner request.
        let peer_identity = peers::load_identity(&mut persistence, core.device_id(), false)?;
        let instance_id = members::initialize(&mut persistence, core.device_id())?;
        Ok(Self {
            instance_id,
            login_request: Mutex::new(None),
            runtime_id: Uuid::new_v4(),
            device_id: core.device_id(),
            accepting: AtomicBool::new(true),
            verifications: originals::VerificationRegistry::default(),
            source_jobs: local_sources::Jobs::default(),
            peers: std::sync::Arc::new(peers::Runtime::default()),
            clock,
            original_reclaim_window_ms,
            services: std::sync::Arc::new(timeblocks::Services::default()),
            summary_jobs: std::sync::Arc::new(summary_jobs::Services::default()),
            agent_wait: agent_wait::AgentWaitService::default(),
            #[cfg(test)]
            capture_admitted: Mutex::new(None),
            gate: Mutex::new(State {
                resources: Some(Resources {
                    local_intents: None,
                    local_sources: None,
                    peer_identity,
                    core,
                    persistence,
                }),
                listener_shutdown: None,
            }),
        })
    }

    fn state(&self) -> Result<MutexGuard<'_, State>, HostError> {
        self.gate.lock().map_err(|_| HostError::StatePoisoned)
    }

    fn active_state(&self) -> Result<MutexGuard<'_, State>, HostError> {
        let state = self.state()?;
        if !self.accepting.load(Ordering::Acquire) {
            return Err(HostError::Stopped);
        }
        Ok(state)
    }

    /// Non-blocking admission fence, safe to call immediately from a native
    /// close callback. Resource release still happens through stop/the gate.
    pub fn request_stop(&self) {
        self.accepting.store(false, Ordering::Release);
        self.services.request_stop();
        self.summary_jobs.request_stop();
        self.peers.request_stop();
        self.agent_wait.stop();
    }

    pub fn status(&self) -> Result<HostStatus, HostError> {
        let running = if !self.accepting.load(Ordering::Acquire) {
            false
        } else {
            let state = self.state()?;
            self.accepting.load(Ordering::Acquire) && state.resources.is_some()
        };
        Ok(HostStatus {
            protocol: PROTOCOL,
            instance_id: self.instance_id,
            runtime_id: self.runtime_id,
            device_id: self.device_id,
            running,
            capabilities: HostCapabilities {
                originals: true,
                max_original_chunk_bytes: exomind_core::MAX_ORIGINAL_CHUNK_BYTES,
                timeblocks: true,
                typed_timeline: true,
                timeline_period: true,
                summary_jobs: true,
                summary_originals: true,
                correction_source: true,
            },
        })
    }

    /// Trusted native embedding only. There is intentionally no HTTP endpoint
    /// that calls this method or accepts a caller-selected local author.
    pub fn owner_session(&self) -> Result<Session, HostError> {
        let state = self.active_state()?;
        resources(&state)?;
        Ok(Session {
            runtime_id: self.runtime_id,
            authority: Authority::Owner,
            window_subject: None,
        })
    }

    pub fn authenticate(&self, raw_token: &str) -> Result<Session, HostError> {
        if raw_token.len() != 64 || !raw_token.bytes().all(|byte| byte.is_ascii_hexdigit()) {
            return Err(HostError::Unauthorized);
        }
        let state = self.active_state()?;
        let resources = resources(&state)?;
        let hash = token_hash(raw_token);
        let owner: String = resources.persistence.auth.query_row(
            "SELECT token_hash FROM owner WHERE singleton=1",
            [],
            |row| row.get(0),
        )?;
        let authority = if hash == owner {
            Authority::Owner
        } else {
            let grant: Option<String> = resources
                .persistence
                .auth
                .query_row(
                    "SELECT id FROM grants WHERE token_hash=?1 AND revoked=0",
                    [&hash],
                    |row| row.get(0),
                )
                .optional()?;
            let id = grant.ok_or(HostError::Unauthorized)?;
            Authority::Grant(Uuid::parse_str(&id).map_err(|_| HostError::CredentialsUnavailable)?)
        };
        Ok(Session {
            runtime_id: self.runtime_id,
            authority,
            window_subject: None,
        })
    }

    fn owner(&self, session: &Session) -> Result<(), HostError> {
        if session.runtime_id != self.runtime_id {
            return Err(HostError::Unauthorized);
        }
        match session.authority {
            Authority::Owner => Ok(()),
            Authority::Grant(_) => Err(HostError::Forbidden),
        }
    }

    fn profile_authority(
        &self,
        resources: &Resources,
        session: &Session,
        profile: ProfileId,
        write: bool,
    ) -> Result<ProfileAuthority, HostError> {
        if session.runtime_id != self.runtime_id {
            return Err(HostError::Unauthorized);
        }
        let Authority::Grant(id) = session.authority else {
            return Err(HostError::Forbidden);
        };
        let row: Option<(String, String, Option<String>)> = resources
            .persistence
            .auth
            .query_row(
                "SELECT profile_id,kind,agent_id FROM grants WHERE id=?1 AND revoked=0",
                [id.to_string()],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .optional()?;
        let (stored, kind, agent) = row.ok_or(HostError::Unauthorized)?;
        let authority = ProfileAuthority {
            human_id: if kind == "human" {
                members::native_subject(&resources.persistence.auth, profile, id)?
            } else {
                None
            },
            profile_id: stored
                .parse()
                .map_err(|_| HostError::CredentialsUnavailable)?,
            kind: GrantKind::parse(&kind)?,
            agent_id: agent
                .map(|id| id.parse())
                .transpose()
                .map_err(|_| HostError::CredentialsUnavailable)?,
        };
        if authority.profile_id != profile
            || (write && !matches!(authority.kind, GrantKind::Human | GrantKind::AgentNote))
        {
            return Err(HostError::Forbidden);
        }
        if let Some(subject) = session.window_subject {
            if authority.kind != GrantKind::Human {
                return Err(HostError::Forbidden);
            }
            members::check_window_subject(resources, profile, self.instance_id, subject)?;
            return Ok(ProfileAuthority { human_id: Some(subject), ..authority });
        }
        Ok(authority)
    }

    pub fn profiles(&self, session: &Session) -> Result<Vec<ProfileInfo>, HostError> {
        let state = self.active_state()?;
        let resources = resources(&state)?;
        self.owner(session)?;
        Ok(resources.core.profiles()?)
    }

    pub fn provision_profile(
        &self,
        session: &Session,
        profile: ProfileId,
        name: &str,
    ) -> Result<ProfileInfo, HostError> {
        let state = self.active_state()?;
        let resources = resources(&state)?;
        self.owner(session)?;
        Ok(resources.core.provision_profile(profile, name)?)
    }

    pub fn grant(
        &self,
        session: &Session,
        request: GrantRequest,
    ) -> Result<IssuedGrant, HostError> {
        let state = self.active_state()?;
        let resources = resources(&state)?;
        self.owner(session)?;
        resources.core.local_human(request.profile_id)?;
        if matches!(
            request.kind,
            GrantKind::AgentNote | GrantKind::SummaryProducer
        ) != request.agent_id.is_some()
        {
            return Err(HostError::InvalidRequest);
        }
        let raw_token = token();
        let grant_id = Uuid::new_v4();
        resources.persistence.auth.execute(
            "INSERT INTO grants(id,profile_id,kind,agent_id,token_hash) VALUES(?1,?2,?3,?4,?5)",
            params![
                grant_id.to_string(),
                request.profile_id.to_string(),
                request.kind.label(),
                request.agent_id.map(|id| id.to_string()),
                token_hash(&raw_token)
            ],
        )?;
        Ok(IssuedGrant {
            grant_id,
            profile_id: request.profile_id,
            kind: request.kind,
            token: raw_token,
        })
    }

    pub fn revoke_grant(&self, session: &Session, id: Uuid) -> Result<(), HostError> {
        let state = self.active_state()?;
        let resources = resources(&state)?;
        self.owner(session)?;
        let changed = resources
            .persistence
            .auth
            .execute("UPDATE grants SET revoked=1 WHERE id=?1", [id.to_string()])?;
        if changed == 0 {
            return Err(HostError::NotFound);
        }
        self.verifications.cancel_grant(id)?;
        self.agent_wait.wake();
        Ok(())
    }

    pub fn native_human_session(
        &self,
        owner: &Session,
        profile: ProfileId,
    ) -> Result<Session, HostError> {
        // The raw one-time grant token never leaves this trusted adapter call.
        let grant = self.grant(
            owner,
            GrantRequest {
                profile_id: profile,
                kind: GrantKind::Human,
                agent_id: None,
            },
        )?;
        let session = self.authenticate(&grant.token)?;
        let state = self.active_state()?;
        resources(&state)?.persistence.auth.execute(
            "INSERT INTO member_native(grant_id) VALUES(?1)",
            [grant.grant_id.to_string()],
        )?;
        Ok(session)
    }

    pub fn capture(
        &self,
        session: &Session,
        command: &CaptureCommand,
    ) -> Result<Receipt, HostError> {
        let state = self.active_state()?;
        let resources = resources(&state)?;
        let authority = self.profile_authority(resources, session, command.profile_id, true)?;
        let context = context(&resources.core, &authority)?;
        #[cfg(test)]
        if let Some(admitted) = self.capture_admitted.lock().unwrap().take() {
            // Tests observe final qualification without timing the gate/SQLite gap.
            let _ = admitted.send(());
        }
        let receipt = self.submit_attributed(resources, &context, command)?;
        self.peers.committed(&receipt);
        Ok(receipt)
    }

    pub fn events_page(
        &self,
        session: &Session,
        profile: ProfileId,
        query: &EventQuery,
    ) -> Result<EventPage, HostError> {
        let state = self.active_state()?;
        let resources = resources(&state)?;
        let authority = self.profile_authority(resources, session, profile, false)?;
        Ok(resources
            .core
            .events_page(&context(&resources.core, &authority)?, profile, query)?)
    }

    pub fn receipt(
        &self,
        session: &Session,
        profile: ProfileId,
        command: CommandId,
    ) -> Result<Option<Receipt>, HostError> {
        let state = self.active_state()?;
        let resources = resources(&state)?;
        let authority = self.profile_authority(resources, session, profile, false)?;
        Ok(resources
            .core
            .receipt(&context(&resources.core, &authority)?, command)?)
    }

    pub fn stop(&self) -> Result<(), HostError> {
        self.stop_with_timeout(std::time::Duration::from_secs(5))
    }

    fn stop_with_timeout(&self, timeout: std::time::Duration) -> Result<(), HostError> {
        let deadline = std::time::Instant::now() + timeout;
        self.request_stop();
        {
            // Stop listener admission before waiting, but never retain the gate
            // while an owned verification drains its independent read handle.
            let mut state = self.state()?;
            if let Some(shutdown) = state.listener_shutdown.take() {
                let _ = shutdown.send(());
            }
        }
        self.verifications.cancel_all()?;
        self.source_jobs.cancel_all()?;
        self.summary_jobs
            .wait_stopped(deadline.saturating_duration_since(std::time::Instant::now()))?;
        self.services
            .wait_stopped(deadline.saturating_duration_since(std::time::Instant::now()))?;
        self.verifications
            .wait_empty(deadline.saturating_duration_since(std::time::Instant::now()))?;
        self.source_jobs
            .wait_empty(deadline.saturating_duration_since(std::time::Instant::now()))?;
        self.peers
            .wait_empty(deadline.saturating_duration_since(std::time::Instant::now()))?;
        // Delivered invitations carry a one-time secret; undecided ones must
        // not survive a stop that is already tearing the Host down.
        self.peers.clear_inbox();
        // A timeout deliberately retains resources/the root lock: an old read
        // connection must not coexist with a newly opened host for this root.
        self.state()?.resources.take();
        Ok(())
    }

    pub(crate) fn publish_endpoint(
        &self,
        address: std::net::SocketAddr,
        shutdown: tokio::sync::oneshot::Sender<()>,
    ) -> Result<(), HostError> {
        let mut state = self.active_state()?;
        if state.listener_shutdown.is_some() {
            return Err(HostError::RootInUse);
        }
        let resources = state.resources.as_mut().ok_or(HostError::Stopped)?;
        resources.persistence.descriptor.url = Some(format!("http://{address}"));
        resources.persistence.write_descriptor()?;
        state.listener_shutdown = Some(shutdown);
        Ok(())
    }
}

fn resources(state: &State) -> Result<&Resources, HostError> {
    state.resources.as_ref().ok_or(HostError::Stopped)
}
fn context(core: &Core, authority: &ProfileAuthority) -> Result<WriterContext, HostError> {
    match authority.kind {
        GrantKind::AgentNote | GrantKind::SummaryProducer => Ok(core.local_agent(
            authority.profile_id,
            authority
                .agent_id
                .ok_or(HostError::CredentialsUnavailable)?,
        )?),
        GrantKind::Human if authority.human_id.is_some() => Ok(core.bound_human(
            authority.profile_id,
            authority.human_id.ok_or(HostError::Unauthorized)?,
        )?),
        GrantKind::Human | GrantKind::Observer => Ok(core.local_human(authority.profile_id)?),
    }
}
