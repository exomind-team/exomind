//! Isolated Beta embedding. No legacy runtime/config/store is opened here.

#[path = "beta_native_profile_archive.rs"]
mod profile_archive;
#[path = "beta_profile_archive_paths.rs"]
mod profile_archive_paths;
#[path = "beta_native_attachments.rs"]
mod attachments;
#[path = "beta_native_deadlines.rs"]
mod deadlines;
#[path = "beta_native_settings.rs"]
mod desktop_settings;
#[path = "beta_native_diagnostics.rs"]
mod diagnostics;
#[path = "beta_native_export.rs"]
mod export;
#[path = "beta_native_user_export.rs"]
mod user_export;
#[path = "beta_native_grants.rs"]
mod grants;
#[path = "beta_native_sources.rs"]
mod local_sources;
#[path = "beta_native_open_cache.rs"]
mod open_cache;
#[path = "beta_native_share_handoff.rs"]
mod share_handoff;
#[path = "beta_native_original_lifecycle.rs"]
mod original_lifecycle;
#[path = "beta_overlay.rs"]
mod overlay;
#[path = "beta_native_peers.rs"]
mod peer_commands;
#[path = "beta_native_records.rs"]
mod records;
#[path = "beta_native_summaries.rs"]
mod summary_commands;
#[path = "beta_window_icon.rs"]
mod window_icon;
#[path = "beta_native_voice.rs"]
mod voice;
#[cfg(desktop)]
#[path = "beta_single_instance.rs"]
mod single_instance;
#[path = "beta_window_sessions/mod.rs"]
mod windows_book;

#[cfg(test)]
#[path = "beta_native_original_lifecycle_tests.rs"]
mod original_lifecycle_tests;

use crate::commands::shortcut_commands::{
    self as shortcut_commands, MainWindowShortcutState, QuickExitShortcutState, VoiceShortcutState,
};
use exomind_android_share_handoff::AndroidShareHandoffExt;
use exomind_beta_host::{
    BetaHost, DeadlineEnvelope, HostError, HostStatus, RunningServer, Session,
    SummaryModelConfiguration, SummaryModelConfigurationCommand,
};
use exomind_core::{
    BeginStageCommand, CaptureCommand, CommandId, CoreError, EventPage, EventQuery, IntervalPage,
    IntervalQuery, OriginalChunk, OriginalId, ProfileId, ProfileInfo, Receipt, StageId,
    StageStatus, TimeblockCommand, TimeblockNodePage, TimeblockSnapshot, TimelinePage,
    TimelinePeriodQuery,
};
use serde::{Deserialize, Serialize};
use std::{
    net::{Ipv4Addr, SocketAddr},
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, AtomicU8, Ordering},
        Arc, Mutex,
    },
};
use tauri::{AppHandle, Emitter, Manager, State, WebviewWindow};

#[derive(Debug, Clone, Serialize)]
struct Failure {
    code: &'static str,
    message: &'static str,
}

/// Exposure of the local **HTTP API** only.
///
/// This is deliberately not a global switch. Device-to-device sync has its own
/// lifecycle (`peer_network_settings.enabled`) and always binds the LAN
/// interfaces peers can dial; tying sync to this value would either disable
/// pairing by default (`Local`) or make the control redundant. What this value
/// really governs is whether local automation, an Agent or the patrol script
/// may reach the HTTP API from another machine.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
enum RuntimeAccessScope {
    Local,
    Lan,
}

impl RuntimeAccessScope {
    fn parse(value: &str) -> Option<Self> {
        match value {
            "local" => Some(Self::Local),
            "lan" => Some(Self::Lan),
            _ => None,
        }
    }

    fn as_str(self) -> &'static str {
        match self {
            Self::Local => "local",
            Self::Lan => "lan",
        }
    }

    fn bind_address(self, port: u16) -> SocketAddr {
        match self {
            Self::Local => SocketAddr::from((Ipv4Addr::LOCALHOST, port)),
            Self::Lan => SocketAddr::from((Ipv4Addr::UNSPECIFIED, port)),
        }
    }

    fn from_u8(value: u8) -> Self {
        if value == 1 {
            Self::Lan
        } else {
            Self::Local
        }
    }

    fn as_u8(self) -> u8 {
        match self {
            Self::Local => 0,
            Self::Lan => 1,
        }
    }
}

impl From<HostError> for Failure {
    fn from(error: HostError) -> Self {
        if let Some(kind) = error.peer_transport_failure() {
            return Self {
                code: kind.code(),
                message: match kind {
                    exomind_beta_host::PeerTransportFailureKind::PinMismatch => {
                        "连接地址的证书与预期设备不符，请核对地址；本机记录已保留"
                    }
                    exomind_beta_host::PeerTransportFailureKind::TlsHandshakeFailed => {
                        "安全连接未建立，请检查连接后重试；本机记录已保留"
                    }
                },
            };
        }
        let (code, message) = match error {
            HostError::PeerNetworkDisabled => (
                "peer_network_disabled",
                "设备同步已暂停，请先启用同步后再继续",
            ),
            HostError::Core(CoreError::InvalidSummary(_)) => {
                ("invalid_summary_request", "回顾范围或操作内容无效")
            }
            HostError::Core(CoreError::UnknownSummaryTask) => {
                ("summary_not_found", "回顾任务或结果不存在")
            }
            HostError::Core(CoreError::SummaryConflict) => {
                ("summary_conflict", "回顾归属或状态已变化，请刷新后操作")
            }
            HostError::Core(CoreError::SummaryControlDenied | CoreError::SummaryNotOwner) => {
                ("summary_forbidden", "当前会话无权控制或执行此回顾")
            }
            HostError::Core(CoreError::SummaryBlocked(_)) => {
                ("summary_blocked", "回顾来源或归属需要处理，现有资料已保留")
            }
            HostError::Core(CoreError::SummaryExecutorStopped | CoreError::StaleSummaryTicket) => {
                ("summary_stale", "此回顾执行已失效，旧结果不会发布")
            }
            HostError::ModelConfigurationInvalid => (
                "model_configuration_invalid",
                "请检查回顾模型的地址、模型名和密钥字段",
            ),
            HostError::ModelConfigurationConflict => (
                "model_configuration_conflict",
                "回顾模型设置已变化，请重新读取后保存",
            ),
            HostError::ModelConfigurationRecoveryRequired => (
                "model_configuration_recovery_required",
                "回顾模型设置需要恢复，本机记录仍可使用",
            ),
            HostError::ModelConfigurationUnavailable => (
                "model_configuration_unavailable",
                "回顾模型设置暂不能读取或保存，请稍后重试",
            ),
            HostError::ClockUnavailable => (
                "clock_unavailable",
                "本机计时时钟暂不可用，未按未知时钟执行操作",
            ),
            HostError::Unauthorized
            | HostError::Forbidden
            | HostError::Core(CoreError::CorrectionRequiresHuman) => {
                ("forbidden", "当前会话无权执行此操作")
            }
            HostError::Stopped => ("stopped", "本机服务已停止"),
            HostError::PeerProtocolMismatch => {
                ("protocol_mismatch", "两端版本不兼容，请使用同版安装包")
            }
            HostError::PeerMembershipDenied => {
                ("membership_denied", "当前档案的设备授权已变化或被撤销")
            }
            // Each of these says what actually happened, because the next step
            // differs: a missing row can be repaired from its receipt, a revoked
            // one cannot, and a pin mismatch means a different device answered.
            HostError::PeerMemberMissing => (
                "member_missing",
                "这份配对在本机没有成员记录；可在设备页用已有收据重建，或清除后重新配对",
            ),
            HostError::PeerMemberRevoked => ("member_revoked", "此设备的授权已撤销，恢复需重新配对"),
            HostError::PeerMemberPinMismatch => (
                "member_pin_mismatch",
                "对方出示的身份与记录的指纹不一致；请核对地址，对方重装过则需重新配对",
            ),
            HostError::PeerMemberNotReady => (
                "member_not_ready",
                "这次配对还没有双方确认完成，暂不能同步",
            ),
            HostError::PeerMemberGenerationStale => (
                "member_generation_stale",
                "授权在连接期间发生了变化；请刷新后重试",
            ),
            HostError::PeerMembershipConflict => {
                ("membership_conflict", "已有连接需要双方明确确认后重新授权")
            }
            HostError::PeerInvitationExpired => {
                ("invitation_expired", "邀请已过期，请从原设备生成新邀请")
            }
            HostError::PeerInvitationRevoked => ("invitation_revoked", "邀请已撤销，未重新授权"),
            HostError::PeerInvitationConsumed => {
                ("invitation_consumed", "邀请已被领取，请查证原加入结果")
            }
            HostError::PeerIdentityRecoveryRequired => (
                "identity_recovery_required",
                "设备身份需要恢复，原资料已保留",
            ),
            HostError::PeerSyncRecoveryRequired | HostError::PeerMembershipRecoveryRequired => (
                "network_recovery_required",
                "连接记录需要恢复，未清空原资料或授权",
            ),
            HostError::PeerSyncResetRequired | HostError::Core(CoreError::OriginEpochChanged) => (
                "peer_reset_required",
                "对端资料副本发生变化，请确认恢复后再补齐",
            ),
            HostError::PeerBusy => ("peer_busy", "连接正在处理，请稍后重试"),
            HostError::PeerTimeout => ("peer_timeout", "连接超时，本机记录已保留"),
            HostError::PeerCancelled => ("cancelled", "连接已停止，本机记录已保留"),
            HostError::InvalidScanScope => (
                "invalid_scan_scope",
                "该扫描范围不安全或不可用；请选择物理局域网或 EasyTier 网段，并检查手动 CIDR",
            ),
            HostError::PeerTransportUnavailable => {
                ("unreachable", "无法继续这次连接，请查看连接详情后重试")
            }
            HostError::PeerJoinConfirmationLost => (
                "join_confirmation_lost",
                "本机已保存配对，但最后一次确认中断。可保留配对，打开目标档案继续同步。",
            ),
            HostError::PeerConnectionLost => (
                "connection_lost", "身份核验已通过，同步期间连接中断",
            ),
            HostError::PeerRouteMissing => (
                "peer_route_missing", "这台设备没有可拨号地址，可在设备卡填写地址后同步",
            ),
            HostError::PeerRemoteUnavailable => (
                "peer_remote_unavailable",
                "对方外心已应答，但暂时无法提供服务。请在对方设备核对同步状态。",
            ),
            HostError::PeerSyncUnavailable => (
                "sync_storage_unavailable",
                "本机同步状态暂时无法读取或保存，请先复制诊断再重试",
            ),
            HostError::PeerMembershipUnavailable => (
                "membership_storage_unavailable",
                "配对状态暂不能持久读取或写入；没有确认同步，请保留现状并复制诊断",
            ),
            HostError::Core(CoreError::ReplicationConflict { .. }) => {
                ("data_conflict", "资料存在冲突，原记录已保留，请核对后继续")
            }
            HostError::IntentCacheCorrupt => (
                "intent_cache_corrupt",
                "本机草稿存储需要恢复，原数据已保留；未改用旧缓存",
            ),
            HostError::IntentCacheUnavailable => (
                "intent_cache_unavailable",
                "本机草稿暂存未确认，请保留窗口并重试",
            ),
            HostError::IntentCacheConflict => (
                "intent_cache_conflict",
                "另一界面已更新共享草稿，本窗口输入已保留；请核对新旧输入后重新载入，未覆盖新稿",
            ),
            HostError::LocalSourceCorrupt => (
                "local_source_corrupt",
                "本机文件暂存校验失败，现有数据已保留，请重新选择原文件",
            ),
            HostError::LocalSourceUnavailable => (
                "local_source_unavailable",
                "本机文件暂存未确认，请保留原文件并重试",
            ),
            HostError::LocalSourceConflict => (
                "local_source_conflict",
                "文件暂存身份或代次已变化，请查证后重试",
            ),
            HostError::LocalSourceIncomplete => (
                "local_source_incomplete",
                "本机文件副本尚未完整保存，请保留原文件",
            ),
            HostError::LocalSourceHashMismatch => (
                "local_source_hash_mismatch",
                "本机文件副本与原文件校验不一致，暂存字节已保留",
            ),
            HostError::LocalSourceBusy => {
                ("local_source_busy", "本机文件校验正在处理中，请稍后重试")
            }
            HostError::Core(CoreError::TimelinePeriodBudgetExceeded) => (
                "timeline_period_budget_exceeded",
                "窗口记录较多，请缩小时间范围",
            ),
            HostError::Core(CoreError::FactTooLarge { .. }) => {
                ("invalid_request", "本次记录过大，请分条保存")
            }
            HostError::InvalidRequest
            | HostError::Core(
                CoreError::InvalidCapture(_)
                | CoreError::InvalidCorrection(_)
                | CoreError::InvalidQuery(_)
                | CoreError::InvalidTimeblock(_)
                | CoreError::InvalidOriginal(_)
                | CoreError::InvalidOriginalOffset
                | CoreError::InvalidReplication(_),
            ) => ("invalid_request", "请求内容无效"),
            HostError::NotFound
            | HostError::Core(
                CoreError::UnknownProfile | CoreError::UnknownStage | CoreError::UnknownOriginal,
            ) => ("not_found", "档案或记录不存在"),
            HostError::Core(
                CoreError::CommandConflict
                | CoreError::EventConflict
                | CoreError::ProfileConflict
                | CoreError::StageConflict
                | CoreError::OriginalConflict
                | CoreError::ChunkConflict,
            ) => ("conflict", "此标识已用于其他内容，请保留待确认稿件"),
            HostError::Core(CoreError::TimeblockConflict) => {
                ("timeblock_conflict", "时间块状态已变化，请查证后再操作")
            }
            HostError::Core(
                CoreError::ScopeMismatch
                | CoreError::ForeignContext
                | CoreError::TimeblockControlDenied
                | CoreError::OriginalAccessDenied,
            ) => ("forbidden", "会话所属档案不匹配"),
            HostError::RootInUse => ("root_in_use", "此数据目录已由另一个实例使用"),
            HostError::PayloadTooLarge => ("payload_too_large", "数据分块超过允许大小"),
            HostError::VerificationBusy => ("verification_busy", "文件校验正在处理中，请稍后重试"),
            HostError::Core(CoreError::OriginalHashMismatch) => {
                ("original_hash_mismatch", "文件校验不一致，暂存字节已保留")
            }
            HostError::Core(CoreError::VerificationCancelled) => {
                ("cancelled", "文件校验已停止，暂存字节已保留")
            }
            HostError::Core(CoreError::StageIncomplete | CoreError::OriginalNotReady) => (
                "original_not_ready",
                "原件尚未完成保存与校验，已保留现有字节",
            ),
            HostError::Core(CoreError::StageNotUploading | CoreError::StaleVerification) => {
                ("stage_conflict", "文件暂存状态已变化，请查证后重试")
            }
            HostError::Core(CoreError::OriginalIntegrityMismatch) => (
                "original_integrity_mismatch",
                "已保存的文件字节校验失败，现有数据已保留",
            ),
            HostError::Core(CoreError::RecoveryRequired) => (
                "recovery_required",
                "现有资料需要恢复，已保留目录并停止创建空档案",
            ),
            HostError::Core(CoreError::InvalidTimeblockHistory) => (
                "timeblock_history_incomplete",
                "时间块历史暂不能完整解释，现有记录已保留",
            ),
            _ => ("storage_error", "本机存储操作失败，请保留稿件后重试"),
        };
        Self { code, message }
    }
}

struct NativeState {
    host: Arc<BetaHost>,
    workspace: exomind_beta_host::native_workspace::NativeWorkspace,
    data_directory: PathBuf,
    owner: Session,
    peers: Arc<exomind_beta_host::PeerNetwork>,
    exports: Arc<export::ExportManager>,
    profile_archives: Arc<profile_archive::ProfileArchiveManager>,
    user_range_exports: Arc<user_export::UserRangeExportManager>,
    attachment_jobs: Arc<attachments::AttachmentJobs>,
    grant_credentials: grants::GrantCredentialVault,
    original_observer: Mutex<Option<tauri::async_runtime::JoinHandle<()>>>,
    deadlines: deadlines::Bridge,
    diagnostics: diagnostics::DiagnosticsState,
    dev_origin: Option<url::Origin>,
    server: tokio::sync::Mutex<Option<RunningServer>>,
    active_access_scope: AtomicU8,
    listener_failed: AtomicBool,
    closing: AtomicBool,
    exit_ready: AtomicBool,
    desktop_preferences: desktop_settings::DesktopPreferences,
    overlay: Mutex<overlay::Broker>,
    overlay_window_creation: Mutex<()>,
    window_sessions: Mutex<windows_book::Book>,
}

impl NativeState {
    fn open(root: &std::path::Path, archive_root: &std::path::Path, dev_origin: Option<url::Origin>) -> Result<Self, HostError> {
        let host = Arc::new(BetaHost::open(root)?);
        let owner = host.owner_session()?;
        host.start_services()?;
        let peers = exomind_beta_host::PeerNetwork::new(host.clone(), owner.clone())?;
        let workspace =
            exomind_beta_host::native_workspace::NativeWorkspace::new(host.clone(), owner.clone());
        Ok(Self {
            host,
            workspace,
            data_directory: root.to_path_buf(),
            owner,
            peers,
            exports: Arc::new(export::ExportManager::default()),
            profile_archives: Arc::new(profile_archive::ProfileArchiveManager::new(archive_root.to_path_buf(), root.to_path_buf())),
            user_range_exports: Arc::new(user_export::UserRangeExportManager::open(root)),
            attachment_jobs: Arc::new(attachments::AttachmentJobs::default()),
            grant_credentials: grants::GrantCredentialVault::default(),
            original_observer: Mutex::new(None),
            deadlines: deadlines::Bridge::default(),
            diagnostics: diagnostics::DiagnosticsState::new(),
            dev_origin,
            server: tokio::sync::Mutex::new(None),
            active_access_scope: AtomicU8::new(RuntimeAccessScope::Local.as_u8()),
            listener_failed: AtomicBool::new(false),
            closing: AtomicBool::new(false),
            exit_ready: AtomicBool::new(false),
            desktop_preferences: desktop_settings::DesktopPreferences::open(root),
            overlay: Mutex::new(overlay::Broker::default()),
            overlay_window_creation: Mutex::new(()),
            window_sessions: Mutex::new(windows_book::Book::default()),
        })
    }

    fn human(&self, profile: ProfileId) -> Result<Session, HostError> {
        self.workspace.human_session(profile)
    }

    async fn start_listener(
        &self,
        port: u16,
        access_scope: RuntimeAccessScope,
    ) -> Result<(), HostError> {
        let server = match exomind_beta_host::serve(
            self.host.clone(),
            access_scope.bind_address(port),
        )
        .await
        {
            Ok(server) => server,
            Err(error) => {
                self.listener_failed.store(true, Ordering::Release);
                return Err(error);
            }
        };
        let mut owned = self.server.lock().await;
        if self.closing.load(Ordering::Acquire) {
            drop(owned);
            return server.stop().await;
        }
        *owned = Some(server);
        self.active_access_scope
            .store(access_scope.as_u8(), Ordering::Release);
        Ok(())
    }

    async fn stop(&self) -> Result<(), HostError> {
        // Fence grant operations before clearing process-local copy material.
        // This never changes the durable Host grant or revokes its authority.
        self.grant_credentials.clear();
        self.diagnostics.request_stop();
        let observer = self
            .original_observer
            .lock()
            .map_err(|_| HostError::StatePoisoned)?
            .take();
        if let Some(observer) = observer {
            observer.abort();
            let _ = observer.await;
        }
        self.deadlines.stop().await?;
        self.exports.request_stop();
        self.profile_archives.request_stop();
        self.user_range_exports.request_stop();
        self.attachment_jobs.request_stop();
        self.peers.stop().await?;
        let exports = self.exports.clone();
        let profile_archives = self.profile_archives.clone();
        let attachments = self.attachment_jobs.clone();
        let user_range_exports = self.user_range_exports.clone();
        tauri::async_runtime::spawn_blocking(move || {
            exports.wait_empty(std::time::Duration::from_secs(10))?;
            profile_archives.wait_empty(std::time::Duration::from_secs(10))?;
            attachments.wait_empty(std::time::Duration::from_secs(10))?;
            user_range_exports.wait_empty(std::time::Duration::from_secs(10))
        })
        .await
        .map_err(|_| HostError::Shutdown)??;
        // Host's transaction gate synchronously fences queued work before we
        // await the owned HTTP task; native capture never depends on that task.
        let host = self.host.clone();
        tauri::async_runtime::spawn_blocking(move || host.stop())
            .await
            .map_err(|_| HostError::StatePoisoned)??;
        let server = self.server.lock().await.take();
        if let Some(server) = server {
            server.stop().await?;
        }
        Ok(())
    }
}

fn trusted_window(window: &WebviewWindow, state: &NativeState) -> Result<(), Failure> {
    windows_book::registered(window, state)?;
    if state.window_sessions.lock().is_ok_and(|book| book.is_primary(window.label())) {
        return Ok(());
    }
    Err(Failure { code: "forbidden", message: "仅当前主窗口可执行此操作" })
}

pub(crate) fn primary_label(app: &AppHandle) -> String {
    app.try_state::<Arc<NativeState>>()
        .and_then(|s| s.window_sessions.lock().ok()?.primary())
        .unwrap_or_else(|| "main".into())
}

fn trusted_url(url: &url::Url, dev_origin: Option<&url::Origin>) -> bool {
    if url.path() != "/beta.html"
        || url.query().is_some()
        || url.fragment().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return false;
    }
    if url.port().is_none()
        && matches!(
            (url.scheme(), url.host_str()),
            ("tauri", Some("localhost")) | ("http" | "https", Some("tauri.localhost"))
        )
    {
        return true;
    }
    #[cfg(debug_assertions)]
    {
        dev_origin.is_some_and(|origin| *origin == url.origin())
    }
    #[cfg(not(debug_assertions))]
    {
        let _ = dev_origin;
        false
    }
}

async fn work<T: Send + 'static>(
    state: &Arc<NativeState>,
    action: impl FnOnce(&NativeState) -> Result<T, HostError> + Send + 'static,
) -> Result<T, Failure> {
    let state = state.clone();
    tauri::async_runtime::spawn_blocking(move || {
        if state.closing.load(Ordering::Acquire) {
            return Err(HostError::Stopped);
        }
        action(&state)
    })
    .await
    .map_err(|_| Failure {
        code: "host_error",
        message: "本机操作意外中断，请保留稿件",
    })?
    .map_err(Failure::from)
}

struct StartupFailure(Failure);

fn failed_startup(window: &WebviewWindow) -> Result<Failure, Failure> {
    if window.label() == "main" && window.url().is_ok_and(|url| trusted_url(&url, None)) {
        if let Some(error) = window.try_state::<StartupFailure>() { return Ok(error.0.clone()); }
    }
    Err(Failure { code: "forbidden", message: "仅启动受阻窗口可重试" })
}

#[tauri::command]
async fn beta_retry_startup(window: WebviewWindow) -> Result<(), Failure> {
    failed_startup(&window)?;
    window.app_handle().request_restart();
    Ok(())
}

#[tauri::command]
async fn beta_close_startup(window: WebviewWindow) -> Result<(), Failure> {
    failed_startup(&window)?;
    window.app_handle().exit(0);
    Ok(())
}

#[tauri::command]
async fn beta_native_ready(window: WebviewWindow) -> Result<bool, Failure> {
    let Some(state) = window.try_state::<Arc<NativeState>>() else {
        if window.try_state::<StartupFailure>().is_some() { return Err(failed_startup(&window)?); }
        return Ok(false);
    };
    windows_book::registered(&window, state.inner())?;
    Ok(!state.closing.load(Ordering::Acquire))
}

#[tauri::command]
async fn beta_status(
    window: WebviewWindow,
    state: State<'_, Arc<NativeState>>,
) -> Result<HostStatus, Failure> {
    windows_book::workspace(&window, state.inner())?;
    work(state.inner(), |state| state.host.status()).await
}

/// Safe native-only location disclosure. Never serialize the connection
/// descriptor: it also contains the owner credential.
#[derive(Serialize)]
struct RuntimeLocation {
    http_address: Option<String>,
    listener_state: &'static str,
    data_directory: String,
    device_id: String,
    runtime_id: String,
    active_access_scope: &'static str,
    configured_access_scope: &'static str,
}

async fn read_runtime_location(
    app: &AppHandle,
    state: &Arc<NativeState>,
) -> Result<RuntimeLocation, Failure> {
    let status = work(state, |state| state.host.status()).await?;
    let app_data = instance_app_data_dir(app).map_err(|_| Failure {
        code: "runtime_location_unavailable",
        message: "应用配置目录无法读取，访问范围尚未确认",
    })?;
    let configured_access_scope = load_runtime_access_scope(&app_data).map_err(|_| Failure {
        code: "runtime_location_unavailable",
        message: "已保存的访问范围无法读取；当前监听范围保持不变",
    })?;
    let configured_access_scope = configured_access_scope.as_str();
    let active_access_scope =
        RuntimeAccessScope::from_u8(state.active_access_scope.load(Ordering::Acquire)).as_str();
    let server = state.server.lock().await;
    let stopped = !status.running || state.closing.load(Ordering::Acquire);
    let http_address = if stopped {
        None
    } else {
        server
            .as_ref()
            // A wildcard listener binds 0.0.0.0, which is a bind target rather
            // than a destination for the local window. Keep the copyable local
            // origin loopback-only in either scope.
            .map(|server| format!("http://127.0.0.1:{}", server.addr().port()))
    };
    let listener_state = if stopped {
        "stopped"
    } else if http_address.is_some() {
        "listening"
    } else if state.listener_failed.load(Ordering::Acquire) {
        "unavailable"
    } else {
        "starting"
    };
    Ok(RuntimeLocation {
        http_address,
        listener_state,
        data_directory: state.data_directory.to_string_lossy().into_owned(),
        device_id: status.device_id.to_string(),
        runtime_id: status.runtime_id.to_string(),
        active_access_scope,
        configured_access_scope,
    })
}

#[tauri::command]
async fn beta_runtime_location(
    app: AppHandle,
    window: WebviewWindow,
    state: State<'_, Arc<NativeState>>,
) -> Result<RuntimeLocation, Failure> {
    trusted_window(&window, state.inner())?;
    read_runtime_location(&app, state.inner()).await
}

#[tauri::command]
async fn beta_runtime_set_access_scope(
    app: AppHandle,
    window: WebviewWindow,
    state: State<'_, Arc<NativeState>>,
    access_scope: String,
) -> Result<RuntimeLocation, Failure> {
    trusted_window(&window, state.inner())?;
    let access_scope = RuntimeAccessScope::parse(&access_scope).ok_or(Failure {
        code: "invalid_runtime_access_scope",
        message: "访问范围只能是仅本机或局域网",
    })?;
    let app_data = instance_app_data_dir(&app).map_err(|_| Failure {
        code: "runtime_location_unavailable",
        message: "应用配置目录无法读取，访问范围未保存",
    })?;
    save_runtime_access_scope(&app_data, access_scope).map_err(|_| Failure {
        code: "runtime_location_unavailable",
        message: "访问范围未保存，当前监听范围保持不变",
    })?;
    read_runtime_location(&app, state.inner()).await
}

#[tauri::command]
async fn beta_profiles(
    window: WebviewWindow,
    state: State<'_, Arc<NativeState>>,
) -> Result<Vec<ProfileInfo>, Failure> {
    trusted_window(&window, state.inner())?;
    work(state.inner(), |state| state.host.profiles(&state.owner)).await
}

#[tauri::command]
async fn beta_summary_model_configuration(
    window: WebviewWindow,
    state: State<'_, Arc<NativeState>>,
    profile_id: ProfileId,
) -> Result<SummaryModelConfiguration, Failure> {
    trusted_window(&window, state.inner())?;
    work(state.inner(), move |state| {
        state
            .host
            .summary_model_configuration(&state.owner, profile_id)
    })
    .await
}

#[tauri::command]
async fn beta_configure_summary_model(
    window: WebviewWindow,
    state: State<'_, Arc<NativeState>>,
    profile_id: ProfileId,
    command: SummaryModelConfigurationCommand,
) -> Result<SummaryModelConfiguration, Failure> {
    trusted_window(&window, state.inner())?;
    work(state.inner(), move |state| {
        state
            .host
            .configure_summary_model(&state.owner, profile_id, &command)
    })
    .await
}

// Private local UI storage: deliberately absent from the HTTP router and the
// replicated event stream. Only this trusted Beta window's owner is supplied.
#[tauri::command]
async fn beta_read_local_intent(
    window: WebviewWindow,
    state: State<'_, Arc<NativeState>>,
    key: String,
    window_binding: Option<uuid::Uuid>,
) -> Result<Option<String>, Failure> {
    let access = windows_book::workspace(&window, state.inner())?;
    access.check_binding(window_binding)?;
    work(state.inner(), move |state| {
        if let Some((profile, session)) = state.intent_session(&access)? {
            return state.host.read_window_intent(&session, profile, &key);
        }
        state.host.read_local_intent(&state.owner, &key)
    })
    .await
}

#[tauri::command]
async fn beta_write_local_intent(
    window: WebviewWindow,
    state: State<'_, Arc<NativeState>>,
    key: String,
    raw: String,
    window_binding: Option<uuid::Uuid>,
) -> Result<(), Failure> {
    trusted_window(&window, state.inner())?;
    let access = windows_book::workspace(&window, &state)?;
    access.check_binding(window_binding)?;
    work(state.inner(), move |state| {
        if state.intent_session(&access)?.is_some() { return Err(HostError::Forbidden); }
        state.host.write_local_intent(&state.owner, &key, &raw)
    })
    .await
}

#[tauri::command]
async fn beta_compare_local_intent(
    window: WebviewWindow,
    state: State<'_, Arc<NativeState>>,
    key: String,
    expected_raw: Option<String>,
    raw: String,
    window_binding: Option<uuid::Uuid>,
) -> Result<(), Failure> {
    let access = windows_book::workspace(&window, state.inner())?;
    access.check_binding(window_binding)?;
    work(state.inner(), move |state| {
        if let Some((profile, session)) = state.intent_session(&access)? {
            return state.host.compare_window_intent(&session, profile, &key, expected_raw.as_deref(), &raw);
        }
        state.host.compare_local_intent(&state.owner, &key, expected_raw.as_deref(), &raw)
    })
    .await
}

#[tauri::command]
async fn beta_provision_profile(
    window: WebviewWindow,
    state: State<'_, Arc<NativeState>>,
    profile_id: ProfileId,
    name: String,
) -> Result<ProfileInfo, Failure> {
    trusted_window(&window, state.inner())?;
    work(state.inner(), move |state| {
        state
            .host
            .provision_profile(&state.owner, profile_id, &name)
    })
    .await
}

#[tauri::command]
async fn beta_event_delivery(
    window: WebviewWindow,
    state: State<'_, Arc<NativeState>>,
    profile_id: ProfileId,
    event_ids: Vec<exomind_core::EventId>,
) -> Result<exomind_beta_host::EventDelivery, Failure> {
    trusted_window(&window, state.inner())?;
    work(state.inner(), move |state| {
        state.host.event_delivery(&state.owner, profile_id, &event_ids)
    }).await
}

#[tauri::command]
async fn beta_event_receivers(
    window: WebviewWindow,
    state: State<'_, Arc<NativeState>>,
    profile_id: ProfileId,
    event_id: exomind_core::EventId,
) -> Result<Vec<exomind_core::DeviceId>, Failure> {
    trusted_window(&window, state.inner())?;
    work(state.inner(), move |state| {
        state
            .host
            .event_receivers(&state.owner, profile_id, event_id)
    })
    .await
}

#[tauri::command]
async fn beta_profile_writer(
    window: WebviewWindow,
    state: State<'_, Arc<NativeState>>,
    profile_id: ProfileId,
) -> Result<exomind_beta_host::ProfileWriter, Failure> {
    let access = windows_book::workspace(&window, state.inner())?;
    work(state.inner(), move |state| {
        state
            .host
            .profile_writer(&state.human_for(&access, profile_id)?, profile_id)
    })
    .await
}

#[tauri::command]
async fn beta_capture(
    window: WebviewWindow,
    state: State<'_, Arc<NativeState>>,
    command: CaptureCommand,
    window_binding: Option<uuid::Uuid>,
) -> Result<Receipt, Failure> {
    let access = windows_book::workspace(&window, state.inner())?;
    access.check_binding(window_binding)?;
    let receipt = work(state.inner(), move |state| {
        state.host.capture(&state.human_for(&access, command.profile_id)?, &command)
    }).await?;
    windows_book::committed(&window, &state, receipt.profile_id);
    Ok(receipt)
}

#[tauri::command]
async fn beta_events_page(
    window: WebviewWindow,
    state: State<'_, Arc<NativeState>>,
    profile_id: ProfileId,
    query: EventQuery,
) -> Result<EventPage, Failure> {
    let access = windows_book::workspace(&window, state.inner())?;
    work(state.inner(), move |state| {
        state
            .host
            .events_page(&state.human_for(&access, profile_id)?, profile_id, &query)
    })
    .await
}

#[tauri::command]
async fn beta_timeblock_command(
    window: WebviewWindow,
    state: State<'_, Arc<NativeState>>,
    command: TimeblockCommand,
    window_binding: Option<uuid::Uuid>,
) -> Result<Receipt, Failure> {
    let access = windows_book::workspace(&window, state.inner())?;
    access.check_binding(window_binding)?;
    let receipt = work(state.inner(), move |state| {
        state.host.apply_timeblock(&state.human_for(&access, command.profile_id)?, &command)
    }).await?;
    windows_book::committed(&window, &state, receipt.profile_id);
    Ok(receipt)
}

#[tauri::command]
async fn beta_timeblock_snapshot(
    window: WebviewWindow,
    state: State<'_, Arc<NativeState>>,
    profile_id: ProfileId,
) -> Result<TimeblockSnapshot, Failure> {
    let access = windows_book::workspace(&window, state.inner())?;
    work(state.inner(), move |state| {
        state
            .host
            .timeblock_snapshot(&state.human_for(&access, profile_id)?, profile_id)
    })
    .await
}

#[tauri::command]
async fn beta_timeblock_nodes(
    window: WebviewWindow,
    state: State<'_, Arc<NativeState>>,
    profile_id: ProfileId,
    query: EventQuery,
) -> Result<TimeblockNodePage, Failure> {
    let access = windows_book::workspace(&window, state.inner())?;
    work(state.inner(), move |state| {
        state
            .host
            .timeblock_nodes(&state.human_for(&access, profile_id)?, profile_id, &query)
    })
    .await
}

#[tauri::command]
async fn beta_timeblock_intervals(
    window: WebviewWindow,
    state: State<'_, Arc<NativeState>>,
    profile_id: ProfileId,
    query: IntervalQuery,
) -> Result<IntervalPage, Failure> {
    let access = windows_book::workspace(&window, state.inner())?;
    work(state.inner(), move |state| {
        state
            .host
            .timeblock_intervals(&state.human_for(&access, profile_id)?, profile_id, &query)
    })
    .await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct NativeTimelinePeriodQuery {
    from_ms: i64,
    to_ms: i64,
    before: Option<u64>,
    through: Option<u64>,
    limit: Option<usize>,
    search: Option<String>,
    tag: Option<String>,
}

impl NativeTimelinePeriodQuery {
    fn into_core(self) -> TimelinePeriodQuery {
        TimelinePeriodQuery {
            from_ms: self.from_ms,
            to_ms: self.to_ms,
            before: self.before,
            through: self.through,
            limit: self.limit.unwrap_or(100),
            search: self.search,
            tag: self.tag,
        }
    }
}

#[tauri::command]
async fn beta_timeline_page(
    window: WebviewWindow,
    state: State<'_, Arc<NativeState>>,
    profile_id: ProfileId,
    query: EventQuery,
) -> Result<TimelinePage, Failure> {
    let access = windows_book::workspace(&window, state.inner())?;
    work(state.inner(), move |state| {
        state
            .host
            .timeline_page(&state.human_for(&access, profile_id)?, profile_id, &query)
    })
    .await
}

#[tauri::command]
async fn beta_timeline_period_page(
    window: WebviewWindow,
    state: State<'_, Arc<NativeState>>,
    profile_id: ProfileId,
    query: NativeTimelinePeriodQuery,
) -> Result<TimelinePage, Failure> {
    let access = windows_book::workspace(&window, state.inner())?;
    let query = query.into_core();
    work(state.inner(), move |state| {
        state
            .host
            .timeline_period_page(&state.human_for(&access, profile_id)?, profile_id, &query)
    })
    .await
}

#[tauri::command]
async fn beta_deadline_envelope(
    window: WebviewWindow,
    state: State<'_, Arc<NativeState>>,
    profile_id: ProfileId,
) -> Result<DeadlineEnvelope, Failure> {
    let access = windows_book::workspace(&window, state.inner())?;
    work(state.inner(), move |state| {
        state
            .host
            .deadline_envelope(&state.human_for(&access, profile_id)?, profile_id)
    })
    .await
}

#[tauri::command]
async fn beta_receipt(
    window: WebviewWindow,
    state: State<'_, Arc<NativeState>>,
    profile_id: ProfileId,
    command_id: CommandId,
) -> Result<Option<Receipt>, Failure> {
    let access = windows_book::workspace(&window, state.inner())?;
    work(state.inner(), move |state| {
        state
            .host
            .receipt(&state.human_for(&access, profile_id)?, profile_id, command_id)
    })
    .await
}

#[tauri::command]
async fn beta_begin_stage(
    window: WebviewWindow,
    state: State<'_, Arc<NativeState>>,
    command: BeginStageCommand,
) -> Result<StageStatus, Failure> {
    trusted_window(&window, state.inner())?;
    work(state.inner(), move |state| {
        state
            .host
            .begin_stage(&state.human(command.profile_id)?, &command)
    })
    .await
}

#[tauri::command]
async fn beta_stage_status(
    window: WebviewWindow,
    state: State<'_, Arc<NativeState>>,
    profile_id: ProfileId,
    stage_id: StageId,
) -> Result<StageStatus, Failure> {
    trusted_window(&window, state.inner())?;
    work(state.inner(), move |state| {
        state
            .host
            .stage_status(&state.human(profile_id)?, profile_id, stage_id)
    })
    .await
}

#[tauri::command]
async fn beta_write_stage_chunk(
    window: WebviewWindow,
    state: State<'_, Arc<NativeState>>,
    profile_id: ProfileId,
    stage_id: StageId,
    offset: u64,
    bytes: Vec<u8>,
) -> Result<StageStatus, Failure> {
    trusted_window(&window, state.inner())?;
    work(state.inner(), move |state| {
        state.host.write_stage_chunk(
            &state.human(profile_id)?,
            profile_id,
            stage_id,
            offset,
            &bytes,
        )
    })
    .await
}

#[tauri::command]
async fn beta_verify_stage(
    window: WebviewWindow,
    state: State<'_, Arc<NativeState>>,
    profile_id: ProfileId,
    stage_id: StageId,
) -> Result<StageStatus, Failure> {
    trusted_window(&window, state.inner())?;
    work(state.inner(), move |state| {
        state
            .host
            .verify_stage(&state.human(profile_id)?, profile_id, stage_id)
    })
    .await
}

#[tauri::command]
async fn beta_read_stage_range(
    window: WebviewWindow,
    state: State<'_, Arc<NativeState>>,
    profile_id: ProfileId,
    stage_id: StageId,
    offset: u64,
    length: usize,
) -> Result<OriginalChunk, Failure> {
    trusted_window(&window, state.inner())?;
    work(state.inner(), move |state| {
        state.host.read_stage_range(
            &state.human(profile_id)?,
            profile_id,
            stage_id,
            offset,
            length,
        )
    })
    .await
}

#[tauri::command]
async fn beta_read_original_range(
    window: WebviewWindow,
    state: State<'_, Arc<NativeState>>,
    profile_id: ProfileId,
    original_id: OriginalId,
    offset: u64,
    length: usize,
) -> Result<OriginalChunk, Failure> {
    trusted_window(&window, state.inner())?;
    work(state.inner(), move |state| {
        let human = state.human(profile_id)?;
        let permit = state
            .host
            .begin_original_read(&human, profile_id, original_id)?;
        let chunk = state
            .host
            .read_original_range_with_permit(&human, &permit, offset, length)?;
        state.host.finish_original_read(&human, &permit)?;
        Ok(chunk)
    })
    .await
}

fn request_exit(app: &AppHandle, code: i32) {
    let Some(state) = app.try_state::<Arc<NativeState>>() else { return };
    let state = state.inner().clone();
    if state.closing.swap(true, Ordering::AcqRel) {
        return;
    }
    // Fence HTTP as well as IPC immediately, before scheduling resource close.
    state.exports.request_stop();
    state.profile_archives.request_stop();
    state.user_range_exports.request_stop();
    state.attachment_jobs.request_stop();
    state.host.request_stop();
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        match state.stop().await {
            Ok(()) => {
                state.exit_ready.store(true, Ordering::Release);
                app.exit(code);
            }
            Err(error) => {
                state.closing.store(false, Ordering::Release);
                log::error!("Beta owned shutdown failed: {error}");
                let _ = app.emit("app-shutdown-error", Failure::from(error));
            }
        }
    });
}

#[tauri::command]
async fn quick_exit_shortcut_get(
    window: WebviewWindow,
    native: State<'_, Arc<NativeState>>,
    state: State<'_, QuickExitShortcutState>,
) -> Result<shortcut_commands::QuickExitShortcutBinding, String> {
    trusted_window(&window, &native)
        .or_else(|_| overlay::trusted_overlay(&window, &native))
        .map_err(|e| e.message.to_owned())?;
    shortcut_commands::quick_exit_shortcut_get(state).await
}

#[tauri::command]
async fn quick_exit_shortcut_set(
    window: WebviewWindow,
    native: State<'_, Arc<NativeState>>,
    state: State<'_, QuickExitShortcutState>,
    voice_state: State<'_, VoiceShortcutState>,
    main_window_state: State<'_, MainWindowShortcutState>,
    shortcut: Option<String>,
    scope: Option<shortcut_commands::QuickExitShortcutScope>,
) -> Result<shortcut_commands::QuickExitShortcutBinding, String> {
    trusted_window(&window, &native).map_err(|e| e.message.to_owned())?;
    shortcut_commands::quick_exit_shortcut_set(
        window.app_handle().clone(), state, voice_state, main_window_state, shortcut, scope,
    ).await
}

#[tauri::command]
fn beta_request_exit(
    window: WebviewWindow,
    app: AppHandle,
    state: State<'_, Arc<NativeState>>,
) -> Result<(), Failure> {
    trusted_window(&window, state.inner())?;
    request_exit(&app, 0);
    Ok(())
}

#[derive(Serialize)]
struct DesktopInfo {
    close_to_tray: bool,
    shortcut: Option<String>,
}
#[tauri::command]
async fn beta_desktop_status(
    window: WebviewWindow,
    state: State<'_, Arc<NativeState>>,
) -> Result<DesktopInfo, Failure> {
    trusted_window(&window, state.inner())?;
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        Ok(DesktopInfo {
            close_to_tray: state.desktop_preferences.tray_ready.load(Ordering::Acquire),
            shortcut: state.desktop_preferences.snapshot()?.registered_shortcut,
        })
    })
    .await
    .map_err(|_| Failure {
        code: "desktop_preferences_unavailable",
        message: "桌面设置暂未确认，请重试",
    })?
}

fn instance_app_data_dir(app: &AppHandle) -> Result<PathBuf, Box<dyn std::error::Error>> {
    let fallback = app.path().app_data_dir()?;
    let directory =
        crate::dev_instance_paths::resolve_instance_app_data_dir_with_fallback(&fallback);
    std::fs::create_dir_all(&directory)?;
    Ok(directory)
}

fn beta_host_root(app_data_dir: &std::path::Path) -> PathBuf {
    app_data_dir.join("beta-host")
}

fn beta_handoff_root(app_data_dir: &std::path::Path) -> PathBuf {
    app_data_dir.join(share_handoff::DIRECTORY_NAME)
}

const RUNTIME_ACCESS_SCOPE_FILE: &str = "beta-runtime-access-scope.json";

#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct PersistedRuntimeAccessScope {
    access_scope: RuntimeAccessScope,
}

fn runtime_access_scope_path(app_data_dir: &std::path::Path) -> PathBuf {
    app_data_dir.join(RUNTIME_ACCESS_SCOPE_FILE)
}

fn load_runtime_access_scope(app_data_dir: &std::path::Path) -> Result<RuntimeAccessScope, String> {
    let path = runtime_access_scope_path(app_data_dir);
    let value = match std::fs::read_to_string(&path) {
        Ok(value) => value,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return Ok(RuntimeAccessScope::Local);
        }
        Err(error) => return Err(format!("failed to read Beta access scope: {error}")),
    };
    let persisted: PersistedRuntimeAccessScope = serde_json::from_str(&value)
        .map_err(|error| format!("failed to parse Beta access scope: {error}"))?;
    Ok(persisted.access_scope)
}

fn save_runtime_access_scope(
    app_data_dir: &std::path::Path,
    access_scope: RuntimeAccessScope,
) -> Result<(), String> {
    std::fs::create_dir_all(app_data_dir)
        .map_err(|error| format!("failed to create Beta settings directory: {error}"))?;
    let path = runtime_access_scope_path(app_data_dir);
    let temporary = app_data_dir.join(format!("{RUNTIME_ACCESS_SCOPE_FILE}.tmp"));
    let value = serde_json::to_vec_pretty(&PersistedRuntimeAccessScope { access_scope })
        .map_err(|error| format!("failed to serialize Beta access scope: {error}"))?;
    std::fs::write(&temporary, value)
        .map_err(|error| format!("failed to write Beta access scope: {error}"))?;
    if path.exists() {
        std::fs::remove_file(&path)
            .map_err(|error| format!("failed to replace Beta access scope: {error}"))?;
    }
    std::fs::rename(&temporary, &path)
        .map_err(|error| format!("failed to publish Beta access scope: {error}"))
}

fn data_root(app: &AppHandle) -> Result<PathBuf, Box<dyn std::error::Error>> {
    if let Some(root) = std::env::var_os("EXOMIND_BETA_DATA_DIR") {
        let root = PathBuf::from(root);
        if !root.is_absolute() {
            return Err("EXOMIND_BETA_DATA_DIR must be absolute".into());
        }
        return Ok(root);
    }
    // Resolve the platform-owned app directory before the independent host's
    // strict path checks. Android may expose this directory through OS aliases;
    // explicit user overrides above still retain their strict validation.
    let base = instance_app_data_dir(app)?.canonicalize()?;
    let root = beta_host_root(&base);
    #[cfg(debug_assertions)]
    log::info!(
        "Beta platform storage: absolute={}, root={}",
        root.is_absolute(),
        root.display()
    );
    Ok(root)
}

#[cfg(desktop)]
fn build_main(app: &tauri::App, config: &tauri::utils::config::WindowConfig) -> tauri::Result<()> {
    let mut builder = tauri::WebviewWindowBuilder::from_config(app, config)?;
    if let Some(directory) = crate::dev_instance_paths::resolve_main_webview_data_dir() {
        builder = builder.data_directory(directory);
    }
    builder.build()?;
    Ok(())
}

pub fn run(mut context: tauri::Context<tauri::Wry>) {
    let voice_shortcut_state = VoiceShortcutState::new();
    let main_window_shortcut_state = MainWindowShortcutState::new();
    let quick_exit_shortcut_state = QuickExitShortcutState::with_exit_handler(request_exit);
    let dev_origin = context
        .config()
        .build
        .dev_url
        .as_ref()
        .map(url::Url::origin);
    let log_target = match crate::dev_instance_paths::resolve_instance_log_dir_from_env() {
        Some(path) => tauri_plugin_log::TargetKind::Folder {
            path,
            file_name: Some("beta.log".into()),
        },
        None => tauri_plugin_log::TargetKind::LogDir {
            file_name: Some("beta.log".into()),
        },
    };
    // Defer desktop window creation until NativeState is ready. A failed second
    // startup must never expose a half-initialized workspace shell.
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    let deferred_main_window = context
        .config_mut()
        .app
        .windows
        .iter_mut()
        .find(|window| window.label == "main")
        .map(|window| {
            let config = window.clone();
            window.create = false;
            config
        });
    let mut builder = tauri::Builder::default()
        .on_page_load(|window, payload| {
            if matches!(payload.event(), tauri::webview::PageLoadEvent::Started) {
                if let Some(voice) = window.try_state::<Arc<voice::VoiceState>>() {
                    voice.document_closed(window.label());
                }
                if let Some(state) = window.try_state::<Arc<NativeState>>() {
                    if let Ok(mut broker) = state.overlay.lock() {
                        broker.document_started(window.label());
                    };
                }
            }
        })
        .plugin(
            tauri_plugin_log::Builder::new()
                .targets([
                    tauri_plugin_log::Target::new(tauri_plugin_log::TargetKind::Stdout),
                    tauri_plugin_log::Target::new(log_target),
                ])
                .level(log::LevelFilter::Info)
                .build(),
        )
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(exomind_android_clipboard::init())
        .plugin(exomind_android_dictation::init())
        .plugin(exomind_android_timeblock_end_alert::init())
        .plugin(exomind_android_share_handoff::init())
        .plugin(exomind_android_keepalive::init())
        .manage(voice_shortcut_state)
        .manage(main_window_shortcut_state)
        .manage(quick_exit_shortcut_state)
        .manage(Arc::new(voice::VoiceState::default()))
        .setup(move |app| {
            let port = match std::env::var("EXOMIND_BETA_PORT") {
                Ok(value) => value
                    .parse::<u16>()
                    .map_err(|_| "EXOMIND_BETA_PORT must be a port number")?,
                Err(std::env::VarError::NotPresent) => 0,
                Err(_) => return Err("EXOMIND_BETA_PORT must be valid Unicode".into()),
            };
            let native_root = data_root(app.handle())?;
            let app_data_dir = instance_app_data_dir(app.handle())?;
            let access_scope = match load_runtime_access_scope(&app_data_dir) {
                Ok(scope) => scope,
                Err(error) => {
                    log::warn!(
                        "Beta runtime access scope was unreadable; falling back to local-only: {error}"
                    );
                    RuntimeAccessScope::Local
                }
            };
            let archive_root = profile_archive_paths::recovery_root(&native_root)?;
            let state = match NativeState::open(&native_root, &archive_root, dev_origin.clone()) {
                Ok(state) => Arc::new(state),
                Err(error) => {
                    #[cfg(desktop)]
                    if matches!(error, HostError::RootInUse) && single_instance::forward(&native_root) {
                        app.handle().exit(0);
                        return Ok(());
                    }
                    let code = if matches!(error, HostError::RootInUse) { "root_in_use" } else { "startup_failed" };
                    log::error!("Beta storage startup failed: {error}");
                    app.manage(StartupFailure(Failure { code, message: "资料未打开，现有档案已保留" }));
                    #[cfg(desktop)]
                    if let Some(config) = &deferred_main_window { build_main(app, config)?; }
                    return Ok(());
                }
            };
            let handoff_root = beta_handoff_root(&app_data_dir);
            let handoffs = share_handoff::Store::new(handoff_root);
            if let Err(error) =
                handoffs.recover(|id| app.android_share_handoff().is_receiving(id).unwrap_or(true))
            {
                log::warn!("Beta share handoff recovery unavailable: {}", error.code);
            }
            app.manage(handoffs.clone());
            if let Err(error) = export::initialize_journal(app.handle(), &state.data_directory) {
                log::warn!("Beta export task recovery unavailable: {}", error.code);
            }
            if let Err(error) = state.profile_archives.initialize() {
                log::warn!("Beta profile archive recovery unavailable: {}", error.code);
            }
            app.manage(state.clone());
            let mut changes = state.peers.subscribe_original_changes();
            let originals_app = app.handle().clone();
            *state
                .original_observer
                .lock()
                .map_err(|_| "Original observer lock unavailable")? =
                Some(tauri::async_runtime::spawn(async move {
                    loop {
                        match changes.recv().await {
                            Ok(change) => {
                                if originals_app
                                    .emit("beta-original-availability-changed", change)
                                    .is_err()
                                {
                                    break;
                                }
                            }
                            Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => {
                                let _ = originals_app.emit(
                                    "beta-original-availability-changed",
                                    serde_json::json!({"profile_id":null,"original_id":null}),
                                );
                            }
                            Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
                        }
                    }
                }));
            #[cfg(target_os = "android")]
            state
                .deadlines
                .start(app.handle().clone(), Arc::downgrade(&state));
            #[cfg(not(any(target_os = "android", target_os = "ios")))]
            {
                if crate::system_tray::install_with_exit_handler(app.handle(), request_exit).is_ok()
                {
                    state.desktop_preferences.tray_ready.store(true, Ordering::Release);
                } else {
                    log::warn!("Beta system tray unavailable; main shortcut will minimize instead of hiding");
                }
                state.desktop_preferences.start(app.handle(), &state);
                let quick_exit_shortcut_state = app.state::<QuickExitShortcutState>();
                shortcut_commands::register_quick_exit_shortcut(
                    app.handle(),
                    &quick_exit_shortcut_state,
                );
            }
            #[cfg(not(any(target_os = "android", target_os = "ios")))]
            if let Some(config) = deferred_main_window.as_ref() {
                // A desktop WebView can later inherit the primary role. Do not
                // grant mobile plugins, the dev bridge or event emission here.
                app.add_capability(tauri::ipc::CapabilityBuilder::new("beta-desktop-sessions")
                    .window("beta-session-*")
                    .permission("core:event:allow-listen")
                    .permission("core:event:allow-unlisten")
                    .permission("core:window:allow-is-fullscreen")
                    .permission("core:window:allow-set-fullscreen")
                    .permission("clipboard-manager:allow-read-text")
                    .permission("clipboard-manager:allow-read-image")
                    .permission("clipboard-manager:allow-write-text")
                    .permission("core:image:allow-size")
                    .permission("core:image:allow-rgba")
                    .permission("core:resources:allow-close")
                    .permission("opener:default"))?;
                build_main(app, config)?;
                single_instance::start(app.handle(), &native_root);
            }
            #[cfg(desktop)]
            if let Some(window) = app.get_webview_window("main") {
                if let Err(error) = window_icon::install(&window) {
                    log::warn!("Beta taskbar logo was not applied: {error}");
                }
            }
            let handle = app.handle().clone();
            let peer_state = state.clone();
            tauri::async_runtime::spawn(async move {
                if let Err(error) = peer_state.peers.restore().await {
                    if !peer_state.closing.load(Ordering::Acquire) {
                        log::warn!(
                            "Beta peer network did not start: {}",
                            match error {
                                HostError::PeerSyncRecoveryRequired => "recovery_required",
                                _ => "unavailable",
                            }
                        );
                    }
                }
            });
            tauri::async_runtime::spawn(async move {
                if let Err(error) = state.start_listener(port, access_scope).await {
                    if state.closing.load(Ordering::Acquire) {
                        return;
                    }
                    // Local IPC remains available even when a requested port
                    // cannot bind. Report the distinct transport fault.
                    log::error!("Beta HTTP listener unavailable: {error}");
                    let _ = handle.emit(
                        "beta-http-error",
                        Failure {
                            code: "listener_error",
                            message: "本机记录可用，外部连接端口未能启动",
                        },
                    );
                }
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            beta_native_ready,
            voice::beta_volcano_config,
            voice::beta_volcano_stream,
            voice::beta_voice_shortcut,
            voice::beta_voice_overlay,
            original_lifecycle::beta_original_lifecycle_status,
            original_lifecycle::beta_original_lifecycle_capabilities,
            original_lifecycle::beta_apply_original_lifecycle,
            original_lifecycle::beta_original_lifecycle_followups,
            original_lifecycle::beta_retry_original_restore,
            original_lifecycle::beta_retry_original_cache_cleanup,
            original_lifecycle::beta_reveal_original_cache,
            export::beta_export_original,
            export::beta_original_export_history,
            export::beta_open_original,
            export::beta_share_original,
            export::beta_cancel_original_share,
            export::beta_cancel_original_export,
            profile_archive::beta_profile_archive_capabilities,
            profile_archive::beta_profile_archive_history,
            profile_archive::beta_profile_archive_import_preview,
            profile_archive::beta_profile_archive_import_confirm,
            profile_archive::beta_profile_archive_export,
            profile_archive::beta_profile_archive_cancel,
            user_export::command::beta_user_range_export_capabilities,
            user_export::command::beta_export_user_range,
            user_export::command::beta_cancel_user_range_export,
            user_export::command::beta_user_range_export_status,
            peer_commands::beta_peer_status,
            peer_commands::beta_peer_activity,
            peer_commands::beta_peer_nearby_candidates,
            peer_commands::beta_peer_network_enabled,
            peer_commands::beta_peer_get_environment_alias,
            peer_commands::beta_peer_set_environment_alias,
            peer_commands::beta_peer_scan_scopes,
            peer_commands::beta_peer_scan_start,
            peer_commands::beta_peer_scan_status,
            peer_commands::beta_peer_scan_cancel,
            peer_commands::beta_peer_set_enabled,
            peer_commands::beta_peer_create_invitation,
            peer_commands::beta_peer_inspect_invitation,
            peer_commands::beta_peer_join_invitation,
            peer_commands::beta_peer_sync,
            peer_commands::beta_peer_sync_cancel,
            peer_commands::beta_peer_set_route_preference,
            peer_commands::beta_peer_revoke,
            peer_commands::beta_peer_remove_member,
            peer_commands::beta_peer_cancel_pending,
            peer_commands::beta_peer_forget_pairing,
            peer_commands::beta_peer_clear_profile_pairings,
            peer_commands::beta_peer_pairing_check,
            peer_commands::beta_peer_repair_pairing,
            peer_commands::beta_peer_greet_address,
            peer_commands::beta_peer_send_invitation,
            peer_commands::beta_peer_request_confirmation,
            peer_commands::beta_peer_received_invitations,
            peer_commands::beta_peer_accept_received_invitation,
            peer_commands::beta_peer_decline_received_invitation,
            peer_commands::beta_peer_original_status,
            peer_commands::beta_peer_original_auto_status,
            peer_commands::beta_peer_original_fetch,
            peer_commands::beta_peer_original_fetch_any,
            peer_commands::beta_peer_original_cancel,
            overlay::beta_overlay_attach,
            overlay::beta_overlay_read,
            overlay::beta_overlay_request,
            overlay::beta_overlay_window,
            overlay::beta_workspace_bind,
            overlay::beta_workspace_preferences,
            overlay::beta_workspace_profiles,
            beta_status,
            beta_runtime_location,
            beta_runtime_set_access_scope,
            diagnostics::beta_diagnostics_sample,
            diagnostics::beta_diagnostics_storage,
            diagnostics::beta_diagnostics_storage_cancel,
            beta_profiles,
            windows_book::commands::beta_window_state,
            windows_book::commands::beta_window_action,
            windows_book::commands::beta_window_profiles,
            windows_book::commands::beta_window_identities,
            beta_retry_startup,
            beta_close_startup,
            grants::beta_grant_metadata_list,
            grants::beta_grant_issue,
            grants::beta_grant_recover,
            grants::beta_grant_revoke,
            grants::beta_grant_copy_access_info,
            grants::beta_grant_release_credential,
            beta_summary_model_configuration,
            beta_configure_summary_model,
            summary_commands::beta_summary_tasks,
            summary_commands::beta_timeline_event,
            summary_commands::beta_summary_task,
            summary_commands::beta_summary_artifacts,
            summary_commands::beta_request_summary,
            summary_commands::beta_control_summary,
            summary_commands::beta_request_summary_with_material_consent,
            summary_commands::beta_control_summary_with_material_consent,
            summary_commands::beta_summary_block_selection,
            summary_commands::beta_summary_service_status,
            beta_read_local_intent,
            beta_write_local_intent,
            beta_compare_local_intent,
            local_sources::beta_begin_local_source,
            local_sources::beta_local_source_status,
            local_sources::beta_write_local_source_chunk,
            local_sources::beta_write_local_source_binary,
            local_sources::beta_write_local_source_base64,
            local_sources::beta_finish_local_source,
            local_sources::beta_read_local_source_range,
            local_sources::beta_remove_local_source,
            attachments::beta_describe_attachment_paths,
            attachments::beta_pick_attachment_files,
            attachments::beta_pick_attachment_images,
            attachments::beta_clipboard_files,
            attachments::beta_import_attachment_path,
            attachments::beta_stage_local_attachment,
            attachments::beta_cancel_attachment_work,
            beta_provision_profile,
            beta_capture,
            beta_profile_writer,
            records::beta_members,
            records::beta_member_action,
            records::beta_mentions,
            records::beta_verified_authors,
            beta_event_receivers,
            beta_event_delivery,
            beta_events_page,
            records::beta_events_page_with_tag,
            records::beta_record_correction,
            records::beta_correction_event,
            records::beta_corrections_page,
            beta_timeblock_command,
            beta_timeblock_snapshot,
            beta_timeblock_nodes,
            beta_timeblock_intervals,
            beta_timeline_page,
            beta_timeline_period_page,
            beta_deadline_envelope,
            deadlines::beta_deadline_alert_status,
            deadlines::beta_deadline_alert_channel_state,
            deadlines::beta_deadline_alert_open_channel_settings,
            deadlines::beta_deadline_alert_request_permission,
            deadlines::beta_deadline_handoff_pending,
            deadlines::beta_deadline_handoff_ack,
            share_handoff::beta_share_handoff_list,
            share_handoff::beta_share_handoff_get,
            share_handoff::beta_share_handoff_bind_profile,
            share_handoff::beta_share_handoff_read_chunk,
            share_handoff::beta_import_share_handoff_item,
            share_handoff::beta_share_handoff_cancel,
            share_handoff::beta_share_handoff_ack_text,
            share_handoff::beta_share_handoff_ack_item,
            share_handoff::beta_share_handoff_discard,
            beta_receipt,
            beta_request_exit,
            quick_exit_shortcut_set,
            quick_exit_shortcut_get,
            beta_desktop_status,
            desktop_settings::beta_desktop_preferences,
            desktop_settings::beta_set_desktop_shortcut,
            desktop_settings::beta_set_desktop_quick_focus,
            desktop_settings::beta_set_desktop_shortcut_hide_to_tray,
            desktop_settings::beta_take_desktop_activation,
            beta_begin_stage,
            beta_stage_status,
            beta_write_stage_chunk,
            beta_verify_stage,
            beta_read_stage_range,
            beta_read_original_range,
            crate::commands::mobile_display_commands::mobile_fullscreen_set
        ]);
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        builder = builder.plugin(tauri_plugin_global_shortcut::Builder::new().build());
    }
    #[cfg(debug_assertions)]
    if matches!(
        std::env::var("EXOMIND_BETA_ENABLE_DEV_BRIDGE").as_deref(),
        Ok("1")
    ) {
        let mut bridge = tauri_plugin_mcp_bridge::Builder::new().bind_address("127.0.0.1");
        if let Some(port) = crate::dev_instance_paths::resolve_mcp_bridge_base_port() {
            bridge = bridge.base_port(port);
        }
        builder = builder.plugin(bridge.build());
    }
    let app = builder
        .on_window_event(|window, event| {
            if matches!(event, tauri::WindowEvent::Destroyed) {
                if let Some(voice) = window.try_state::<Arc<voice::VoiceState>>() {
                    voice.document_closed(window.label());
                }
            }
            let Some(state) = window.try_state::<Arc<NativeState>>() else { return };
            if matches!(event, tauri::WindowEvent::Destroyed) {
                windows_book::destroyed(window.app_handle(), &state, window.label());
            }
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                if state.exit_ready.load(Ordering::Acquire) ||
                    !windows_book::close_requested(window.app_handle(), &state, window.label(), api) { return; }
                if !state.exit_ready.load(Ordering::Acquire) {
                    api.prevent_close();
                    #[cfg(not(any(target_os = "android", target_os = "ios")))]
                    if state.desktop_preferences.tray_ready.load(Ordering::Acquire)
                        && !state.closing.load(Ordering::Acquire)
                    {
                        let _ = window.hide();
                        return;
                    }
                    request_exit(window.app_handle(), 0);
                }
            }
        })
        .build(context)
        .expect("failed to build isolated Beta application");
    app.run(|app, event| match event {
        tauri::RunEvent::Resumed => {
            if let Some(state) = app.try_state::<Arc<NativeState>>() {
                state.peers.resume_activity();
            }
            if let Some(store) = app.try_state::<share_handoff::Store>() {
                match store.announce_pending(app) {
                    Ok(()) => {}
                    Err(error) => {
                        log::warn!("Beta share handoff recovery unavailable: {}", error.code)
                    }
                }
            }
        }
        tauri::RunEvent::ExitRequested { api, code, .. } => {
            let Some(state) = app.try_state::<Arc<NativeState>>() else { return };
            if !state.exit_ready.load(Ordering::Acquire) {
                api.prevent_exit();
                request_exit(app, code.unwrap_or(0));
            }
        }
        _ => {}
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn runtime_access_scope_defaults_local_persists_lan_and_maps_only_lan_to_all_interfaces() {
        let root = tempfile::tempdir().unwrap();
        assert_eq!(
            load_runtime_access_scope(root.path()).unwrap(),
            RuntimeAccessScope::Local
        );
        save_runtime_access_scope(root.path(), RuntimeAccessScope::Lan).unwrap();
        assert_eq!(
            load_runtime_access_scope(root.path()).unwrap(),
            RuntimeAccessScope::Lan
        );
        assert_eq!(
            RuntimeAccessScope::Local.bind_address(43344),
            SocketAddr::from((Ipv4Addr::LOCALHOST, 43344))
        );
        assert_eq!(
            RuntimeAccessScope::Lan.bind_address(43344),
            SocketAddr::from((Ipv4Addr::UNSPECIFIED, 43344))
        );
    }

    /// The reported fault: with `access_scope = "lan"` the HTTP listener bound
    /// `0.0.0.0` and the Host rejected it outright, so the API never came up and
    /// even a local Agent could not connect. Binding the wildcard must work.
    #[tokio::test]
    async fn lan_scope_starts_the_http_listener_and_stays_locally_reachable() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().join("host");
        let state = Arc::new(
            NativeState::open(&root, &root.with_file_name("beta-native-profile-archive"), None)
                .unwrap(),
        );
        state
            .start_listener(0, RuntimeAccessScope::Lan)
            .await
            .unwrap();
        let port = {
            let server = state.server.lock().await;
            server.as_ref().unwrap().addr().port()
        };
        assert_ne!(port, 0);
        assert!(!state.listener_failed.load(Ordering::Acquire));

        // A local Agent must reach it: this is the dependency that was blocked.
        let response = reqwest::Client::builder()
            .no_proxy()
            .build()
            .unwrap()
            .get(format!("http://127.0.0.1:{port}/beta/v1/hello"))
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), 200);
        state.stop().await.unwrap();
    }

    /// Local scope keeps its previous behaviour unchanged.
    #[tokio::test]
    async fn local_scope_starts_the_http_listener_too() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().join("host");
        let state = Arc::new(
            NativeState::open(&root, &root.with_file_name("beta-native-profile-archive"), None)
                .unwrap(),
        );
        state
            .start_listener(0, RuntimeAccessScope::Local)
            .await
            .unwrap();
        let port = {
            let server = state.server.lock().await;
            server.as_ref().unwrap().addr().port()
        };
        let response = reqwest::Client::builder()
            .no_proxy()
            .build()
            .unwrap()
            .get(format!("http://127.0.0.1:{port}/beta/v1/hello"))
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), 200);
        state.stop().await.unwrap();
    }

    #[test]
    fn beta_native_and_handoff_roots_follow_the_instance_app_data_directory() {
        let root = tempfile::tempdir().unwrap();
        let instance_app_data = root.path().join("beta26-qa-app-data");

        assert_eq!(
            beta_host_root(&instance_app_data),
            instance_app_data.join("beta-host")
        );
        assert_eq!(
            beta_handoff_root(&instance_app_data),
            instance_app_data.join(share_handoff::DIRECTORY_NAME)
        );
    }

    #[test]
    fn native_window_authority_rejects_remote_and_legacy_pages() {
        for value in [
            "https://example.com/beta.html",
            "tauri://localhost/index.html",
            "tauri://localhost/beta.html?token=secret",
            "tauri://localhost/beta.html#foreign",
            "tauri://localhost:1420/beta.html",
            "http://tauri.localhost:1420/beta.html",
            "tauri://other@localhost/beta.html",
        ] {
            assert!(
                !trusted_url(&url::Url::parse(value).unwrap(), None),
                "{value}"
            );
        }
        assert!(trusted_url(
            &url::Url::parse("tauri://localhost/beta.html").unwrap(),
            None
        ));
        assert!(trusted_url(
            &url::Url::parse("http://tauri.localhost/beta.html").unwrap(),
            None
        ));
    }

    #[cfg(debug_assertions)]
    #[test]
    fn native_development_authority_matches_the_actual_configured_origin() {
        let origin = url::Url::parse("http://localhost:1480").unwrap().origin();
        assert!(trusted_url(
            &url::Url::parse("http://localhost:1480/beta.html").unwrap(),
            Some(&origin)
        ));
        for value in [
            "http://localhost:1481/beta.html",
            "http://127.0.0.1:1480/beta.html",
            "http://localhost:1480/index.html",
            "http://localhost:1480/beta.html?foreign",
        ] {
            assert!(
                !trusted_url(&url::Url::parse(value).unwrap(), Some(&origin)),
                "{value}"
            );
        }
    }

    #[test]
    fn native_error_preserves_failure_category_without_source_data() {
        let storage = Failure::from(HostError::Filesystem(std::io::Error::other(
            "private/path/token",
        )));
        assert_eq!(storage.code, "storage_error");
        assert!(!serde_json::to_string(&storage).unwrap().contains("private"));
        assert_eq!(
            Failure::from(HostError::Core(CoreError::CommandConflict)).code,
            "conflict"
        );
        assert_eq!(Failure::from(HostError::Stopped).code, "stopped");
        assert_eq!(
            Failure::from(HostError::PeerTransportUnavailable).code,
            "unreachable"
        );
        assert_eq!(
            Failure::from(HostError::PeerSyncUnavailable).code,
            "sync_storage_unavailable"
        );
        for (error, code) in [
            (HostError::PeerPinMismatch, "pin_mismatch"),
            (HostError::PeerTls, "tls_handshake_failed"),
            (HostError::PeerRemoteUnavailable, "peer_remote_unavailable"),
            (HostError::PeerJoinConfirmationLost, "join_confirmation_lost"),
            (HostError::PeerRouteMissing, "peer_route_missing"),
            (HostError::PeerConnectionLost, "connection_lost"),
            (
                HostError::Core(CoreError::CorrectionRequiresHuman),
                "forbidden",
            ),
            (
                HostError::Core(CoreError::InvalidCorrection("private input")),
                "invalid_request",
            ),
        ] {
            let failure = Failure::from(error);
            assert_eq!(failure.code, code);
            assert!(!serde_json::to_string(&failure).unwrap().contains("private"));
        }
        assert_eq!(
            Failure::from(HostError::IntentCacheCorrupt).code,
            "intent_cache_corrupt"
        );
        assert_eq!(
            Failure::from(HostError::IntentCacheUnavailable).code,
            "intent_cache_unavailable"
        );
        for (error, code) in [
            (CoreError::TimeblockConflict, "timeblock_conflict"),
            (CoreError::TimeblockControlDenied, "forbidden"),
            (
                CoreError::InvalidTimeblock("private input"),
                "invalid_request",
            ),
            (
                CoreError::InvalidReplication("private input"),
                "invalid_request",
            ),
            (
                CoreError::FactTooLarge {
                    max_bytes: exomind_core::MAX_FACT_BYTES,
                },
                "invalid_request",
            ),
            (
                CoreError::InvalidTimeblockHistory,
                "timeblock_history_incomplete",
            ),
        ] {
            let failure = Failure::from(HostError::Core(error));
            assert_eq!(failure.code, code);
            assert!(!serde_json::to_string(&failure).unwrap().contains("private"));
        }
    }

    #[tokio::test]
    async fn queued_native_command_cannot_commit_after_close_or_resurrect_listener() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().join("host");
        let state = Arc::new(NativeState::open(&root, &root.with_file_name("beta-native-profile-archive"), None).unwrap());
        assert!(state.host.service_status().unwrap().unwrap().running);
        let profile = ProfileId::new();
        state
            .host
            .provision_profile(&state.owner, profile, "synthetic native")
            .unwrap();
        let intent_key = format!(
            "exomind:beta:drafts:{}",
            state.host.status().unwrap().device_id
        );
        state
            .host
            .write_local_intent(
                &state.owner,
                &intent_key,
                "{\"draft\":\"retained local text\"}",
            )
            .unwrap();
        let command = CaptureCommand {
            command_id: CommandId::new(),
            event_id: exomind_core::EventId::new(),
            profile_id: profile,
            occurred_at_ms: 1,
            text: "synthetic queued".into(),
            tags: vec![],
            originals: vec![],
        };
        let before_close_session = state.human(profile).unwrap();
        state.closing.store(true, Ordering::Release);
        let queued = command.clone();
        let result = work(&state, move |state| {
            state.host.capture(&state.human(profile)?, &queued)
        })
        .await;
        assert_eq!(result.unwrap_err().code, "stopped");
        let late_key = intent_key.clone();
        let late = work(&state, move |state| {
            state.host.write_local_intent(
                &state.owner,
                &late_key,
                "{\"draft\":\"late replacement\"}",
            )
        })
        .await;
        assert_eq!(late.unwrap_err().code, "stopped");
        state.stop().await.unwrap();
        assert!(!state.host.service_status().unwrap().unwrap().running);
        assert!(matches!(
            state.host.capture(&before_close_session, &command),
            Err(HostError::Stopped)
        ));
        assert!(matches!(
            state.start_listener(0, RuntimeAccessScope::Local).await,
            Err(HostError::Stopped)
        ));
        assert!(state.server.lock().await.is_none());
        // The old Arc still exists. Stopping must release the root explicitly.
        let reopened = BetaHost::open(&root).unwrap();
        let owner = reopened.owner_session().unwrap();
        assert_eq!(
            reopened
                .read_local_intent(&owner, &intent_key)
                .unwrap()
                .as_deref(),
            Some("{\"draft\":\"retained local text\"}")
        );
        let human = reopened.native_human_session(&owner, profile).unwrap();
        assert!(reopened
            .events_page(&human, profile, &EventQuery::default())
            .unwrap()
            .items
            .is_empty());
    }
}
