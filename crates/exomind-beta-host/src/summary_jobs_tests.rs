use exomind_core::{
    BeginStageCommand, OriginalId, StageId, SummaryArtifactKind, SummaryPurpose, SummaryRequestCommand,
};
use super::*;
use crate::{SummaryMaterialConsent, SummaryModelConfigurationCommand, SummaryModelSecretUpdate};
use axum::{Json, Router, http::StatusCode, response::IntoResponse, routing::post};
use exomind_core::{
    CaptureCommand, CommandId, EventQuery, SummaryControlAction, TimeblockAction, TimeblockCommand,
    TimeblockId,
};
use serde_json::{Value, json};
use sha2::Digest;
use std::sync::atomic::AtomicUsize;
use tokio::{net::TcpListener, sync::Notify, task::JoinHandle as AsyncJoin};

struct Mock {
    base: String,
    requests: Arc<Mutex<Vec<Value>>>,
    reached: Arc<Notify>,
    release: Arc<Notify>,
    task: AsyncJoin<()>,
}
impl Drop for Mock {
    fn drop(&mut self) {
        self.release.notify_waiters();
        self.task.abort();
    }
}
async fn mock(mode: usize) -> Mock {
    let requests = Arc::new(Mutex::new(vec![]));
    let reached = Arc::new(Notify::new());
    let release = Arc::new(Notify::new());
    let counter = Arc::new(AtomicUsize::new(0));
    let (saved, ready, allow, count) = (
        requests.clone(),
        reached.clone(),
        release.clone(),
        counter.clone(),
    );
    let router=Router::new().route("/v1/chat/completions",post(move|Json(body):Json<Value>|{let(saved,ready,allow,count)=(saved.clone(),ready.clone(),allow.clone(),count.clone());async move{
        let number=count.fetch_add(1,Ordering::SeqCst)+1;saved.lock().unwrap().push(body.clone());ready.notify_one();
        if mode==2{return(StatusCode::TOO_MANY_REQUESTS,"Synthetic rate limit").into_response();}
        if mode==1&&number==1{allow.notified().await;}
        let user_content = &body["messages"][1]["content"];
        let material_text = user_content.as_str().map(str::to_owned).unwrap_or_else(|| {
            user_content
                .as_array()
                .and_then(|parts| parts.iter().find(|part| part["type"] == "text"))
                .and_then(|part| part["text"].as_str())
                .expect("multimodal request must retain a text material block")
                .to_owned()
        });
        let material: Value = serde_json::from_str(&material_text).unwrap();
        let evidence=if mode==3{Uuid::new_v4().to_string()}else{material["records"][0]["record"]["event_id"].as_str().unwrap().to_owned()};
        let answer=json!({"narrative":"Synthetic evidence-based review","evidence":[evidence]}).to_string();
        Json(json!({"id":format!("synthetic-request-{number}"),"model":"synthetic-reported-model","choices":[{"message":{"content":answer},"finish_reason":"stop"}],"usage":{"prompt_tokens":29,"completion_tokens":13}})).into_response()
    }}));
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}/v1", listener.local_addr().unwrap());
    let task = tokio::spawn(async move {
        axum::serve(listener, router).await.unwrap();
    });
    Mock {
        base,
        requests,
        reached,
        release,
        task,
    }
}
fn setup() -> (
    tempfile::TempDir,
    Arc<BetaHost>,
    Session,
    Session,
    ProfileId,
    ProfileId,
) {
    let directory = tempfile::tempdir().unwrap();
    let host = Arc::new(BetaHost::open(&directory.path().join("host")).unwrap());
    let owner = host.owner_session().unwrap();
    let p = ProfileId::new();
    let q = ProfileId::new();
    host.provision_profile(&owner, p, "Synthetic P").unwrap();
    host.provision_profile(&owner, q, "Synthetic Q").unwrap();
    let human = host.native_human_session(&owner, p).unwrap();
    (directory, host, owner, human, p, q)
}
fn configure(
    host: &BetaHost,
    owner: &Session,
    p: ProfileId,
    base: &str,
    expected: Option<Uuid>,
) -> crate::SummaryModelConfiguration {
    configure_with_enabled(host, owner, p, base, expected, true)
}
fn configure_with_enabled(
    host: &BetaHost,
    owner: &Session,
    p: ProfileId,
    base: &str,
    expected: Option<Uuid>,
    enabled: bool,
) -> crate::SummaryModelConfiguration {
    host.configure_summary_model(
        owner,
        p,
        &SummaryModelConfigurationCommand {
            command_id: Uuid::new_v4(),
            expected_revision: expected,
            enabled,
            base_url: base.into(),
            model: "synthetic-requested-model".into(),
            api_key: SummaryModelSecretUpdate::Set {
                value: "synthetic-key".into(),
            },
            max_output_tokens: 2048,
            timeout_ms: 10000,
            include_suggestions: false,
        },
    )
    .unwrap()
}
fn action(host: &BetaHost, human: &Session, p: ProfileId, value: Value) {
    let state = host.timeblock_snapshot(human, p).unwrap();
    host.apply_timeblock(
        human,
        &TimeblockCommand {
            command_id: CommandId::new(),
            event_id: EventId::new(),
            profile_id: p,
            expected_revision: state.revision,
            action: serde_json::from_value::<TimeblockAction>(value).unwrap(),
        },
    )
    .unwrap();
}
fn completed(host: &BetaHost, human: &Session, p: ProfileId) -> TimeblockId {
    let block = TimeblockId::new();
    action(
        host,
        human,
        p,
        json!({"kind":"start","block_id":block,"name":"Synthetic focus","note":"","timer":{"mode":"count_up"}}),
    );
    let at = host
        .timeblock_snapshot(human, p)
        .unwrap()
        .clock
        .server_now_ms;
    host.capture(
        human,
        &CaptureCommand {
            command_id: CommandId::new(),
            event_id: EventId::new(),
            profile_id: p,
            occurred_at_ms: at,
            text: "Synthetic P evidence".into(),
            tags: vec![],
            originals: vec![],
        },
    )
    .unwrap();
    action(
        host,
        human,
        p,
        json!({"kind":"end_action","block_id":block}),
    );
    action(
        host,
        human,
        p,
        json!({"kind":"submit_feedback","block_id":block,"feedback":{"kind":"text","text":"Synthetic feedback"}}),
    );
    block
}
#[test]
fn scan_waits_for_earliest_retry_and_finishes_a_full_pass_after_invalidation() {
    let (_directory, host, _, _, profile, _) = setup();
    let executor = host.summary_executor().unwrap();
    let revision = {
        let state = host.active_state().unwrap();
        resources(&state).unwrap().core.summary_work_revision(&executor).unwrap()
    };
    let mut scan = Scan::default();
    scan.observe(revision, false, 100);
    scan.complete_page(profile, Some(Uuid::new_v4()), 1);
    scan.observe(revision, true, 200);
    scan.triggers_done = true;
    scan.complete_page(profile, None, 1);
    assert!(!scan.idle);
    scan.schedule_retry(950);
    scan.schedule_retry(600);
    scan.schedule_retry(730);
    scan.complete_page(profile, None, 1);
    assert!(scan.idle);
    assert_eq!(scan.delay(), Duration::from_millis(400));
    scan.observe(revision, false, 599);
    assert!(scan.idle);
    scan.observe(revision, false, 600);
    assert!(!scan.idle);
    assert_eq!(scan.retry_at, None);
    host.stop().unwrap();
}

#[test]
fn idle_scan_revisits_newly_completed_work_before_a_saved_cursor_and_blocked_tail() {
    let (directory, host, owner, _, first, second) = setup();
    let mut profiles = [first, second];
    profiles.sort_by_key(ToString::to_string);
    let [earlier, later] = profiles;
    let human = host.native_human_session(&owner, earlier).unwrap();
    let other = host.native_human_session(&owner, later).unwrap();
    let block = completed(&host, &human, earlier);
    action(
        &host,
        &other,
        later,
        json!({"kind":"start","block_id":TimeblockId::new(),"name":"In progress","note":"","timer":{"mode":"count_up"}}),
    );
    let db = rusqlite::Connection::open_with_flags(
        directory.path().join("host/core/beta-core.sqlite3"),
        rusqlite::OpenFlags::SQLITE_OPEN_READ_WRITE,
    )
    .unwrap();
    assert_eq!(
        db.execute(
            "UPDATE summary_auto_scan SET after_profile=?1,after_block=?2 WHERE singleton=1",
            [earlier.to_string(), block.to_string()]
        )
        .unwrap(),
        1
    );
    drop(db);
    let mut scan = Scan::default();
    let executor = host.summary_executor().unwrap();
    for _ in 0..12 {
        assert!(host.claim_summary(&executor, &mut scan, &host.summary_jobs).unwrap().is_none());
    }
    assert!(scan.idle, "a blocked tail must not keep the worker awake");
    let page = host.summary_tasks_page(&human, earlier, None, 25).unwrap();
    assert_eq!(page.items.len(), 1, "the previous scan stopped before the completed block");
    assert_eq!(page.items[0].state, SummaryState::WaitingConfiguration);
    host.stop().unwrap();
}

#[test]
fn idle_summary_scan_skips_unchanged_history_and_resumes_after_local_changes() {
    let (_directory, host, owner, human, profile, _) = setup();
    completed(&host, &human, profile);
    let executor = host.summary_executor().unwrap();
    let mut scan = Scan::default();
    let poll = |scan: &mut Scan| {
        for _ in 0..8 {
            assert!(host.claim_summary(&executor, scan, &host.summary_jobs).unwrap().is_none());
        }
    };
    poll(&mut scan);
    let settled = scan.pages_read;
    assert!(settled >= 2);
    poll(&mut scan);
    assert_eq!(scan.pages_read, settled, "idle worker reloaded the full task ledger");
    configure_with_enabled(&host, &owner, profile, "http://127.0.0.1:1", None, false);
    poll(&mut scan);
    assert!(scan.pages_read > settled);
    let configured = scan.pages_read;
    poll(&mut scan);
    assert_eq!(scan.pages_read, configured);
    completed(&host, &human, profile);
    poll(&mut scan);
    let page = host.summary_tasks_page(&human, profile, None, 25).unwrap();
    assert_eq!(page.items.len(), 2);
    assert!(page.items.iter().all(|task| task.state == SummaryState::WaitingConfiguration));
    assert!(scan.pages_read > configured);
    host.stop().unwrap();
}

async fn wait_task(
    host: &BetaHost,
    human: &Session,
    p: ProfileId,
    state: SummaryState,
    timeout: Duration,
) -> SummaryTaskView {
    let end = Instant::now() + timeout;
    loop {
        let tasks = host.summary_tasks_page(human, p, None, 25).unwrap();
        if let Some(task) = tasks.items.into_iter().find(|task| task.state == state) {
            return task;
        }
        assert!(
            Instant::now() < end,
            "Summary task did not reach expected state {state:?}"
        );
        tokio::time::sleep(Duration::from_millis(40)).await;
    }
}
async fn wait_manual_task(
    host: &BetaHost,
    human: &Session,
    p: ProfileId,
    state: SummaryState,
    timeout: Duration,
) -> SummaryTaskView {
    let end = Instant::now() + timeout;
    loop {
        let tasks = host.summary_tasks_page(human, p, None, 25).unwrap();
        if let Some(task) = tasks.items.into_iter().find(|task| {
            task.purpose == SummaryPurpose::ManualCompressV1 && task.state == state
        }) {
            return task;
        }
        assert!(
            Instant::now() < end,
            "Manual summary task did not reach expected state {state:?}"
        );
        tokio::time::sleep(Duration::from_millis(40)).await;
    }
}
async fn assert_no_provider_requests(server: &Mock, observation_window: Duration) {
    assert!(
        tokio::time::timeout(observation_window, server.reached.notified())
            .await
            .is_err(),
        "Synthetic provider received an outbound request"
    );
    assert!(
        server.requests.lock().unwrap().is_empty(),
        "Synthetic provider recorded an outbound request"
    );
}
fn control(task: &SummaryTaskView, action: SummaryControlAction) -> SummaryControlCommand {
    SummaryControlCommand {
        command_id: CommandId::new(),
        event_id: EventId::new(),
        profile_id: task.profile_id,
        task_id: task.task_id,
        expected_owner_generation: task.owner_generation,
        expected_owner_control_event_id: task.owner_control_event_id,
        expected_control_heads: task.control_heads.clone(),
        action,
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn no_configuration_waits_then_real_worker_publishes_once_with_exact_input_and_scope() {
    let server = mock(0).await;
    let (_directory, host, owner, human, p, q) = setup();
    let q_human = host.native_human_session(&owner, q).unwrap();
    host.capture(
        &q_human,
        &CaptureCommand {
            command_id: CommandId::new(),
            event_id: EventId::new(),
            profile_id: q,
            occurred_at_ms: 1794560000000,
            text: "Q-only private synthetic marker".into(),
            tags: vec![],
            originals: vec![],
        },
    )
    .unwrap();
    completed(&host, &human, p);
    host.start_services().unwrap();
    let waiting = wait_task(
        &host,
        &human,
        p,
        SummaryState::WaitingConfiguration,
        Duration::from_secs(8),
    )
    .await;
    assert_no_provider_requests(&server, Duration::from_millis(1100)).await;
    assert!(waiting.latest_artifact_id.is_none());
    configure(&host, &owner, p, &server.base, None);
    let done = wait_task(
        &host,
        &human,
        p,
        SummaryState::Succeeded,
        Duration::from_secs(8),
    )
    .await;
    let artifacts = host
        .summary_artifacts_page(&human, p, done.task_id, None, 25)
        .unwrap();
    assert_eq!(artifacts.items.len(), 1);
    let artifact = &artifacts.items[0];
    assert!(artifact.current);
    assert_eq!(
        artifact.output.model.requested_model,
        "synthetic-requested-model"
    );
    assert_eq!(artifact.output.model.model, "synthetic-reported-model");
    assert_eq!(artifact.output.usage.input_tokens, Some(29));
    assert!(artifact.output.read_original_ids.is_empty());
    {
        let requests = server.requests.lock().unwrap();
        assert_eq!(requests.len(), 1);
        let raw = serde_json::to_string(&requests[0]).unwrap();
        assert!(!raw.contains("Q-only private synthetic marker"));
        assert!(!raw.contains("synthetic-key"));
        let hash = format!(
            "{:x}",
            sha2::Sha256::digest(serde_json::to_vec(&requests[0]).unwrap())
        );
        assert_eq!(artifact.output.model.request_input_digest, hash);
    }
    assert_eq!(
        host.events_page(&q_human, q, &EventQuery::default())
            .unwrap()
            .items
            .len(),
        1
    );
    tokio::time::sleep(Duration::from_millis(1100)).await;
    assert_eq!(server.requests.lock().unwrap().len(), 1);
    host.stop().unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn disabled_profile_configuration_waits_without_provider_egress() {
    let server = mock(0).await;
    let (_directory, host, owner, human, p, _) = setup();
    let disabled = configure_with_enabled(&host, &owner, p, &server.base, None, false);
    assert!(!disabled.enabled);
    assert!(disabled.has_api_key);
    completed(&host, &human, p);

    host.start_services().unwrap();
    let waiting = wait_task(
        &host,
        &human,
        p,
        SummaryState::WaitingConfiguration,
        Duration::from_secs(8),
    )
    .await;
    assert_eq!(waiting.profile_id, p);
    assert!(waiting.latest_artifact_id.is_none());
    assert_no_provider_requests(&server, Duration::from_millis(1100)).await;
    host.stop().unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn configured_q_provider_is_never_borrowed_by_unconfigured_p() {
    let q_provider = mock(0).await;
    let (_directory, host, owner, human, p, q) = setup();
    let q_configuration = configure(&host, &owner, q, &q_provider.base, None);
    assert!(q_configuration.enabled);
    completed(&host, &human, p);

    host.start_services().unwrap();
    let waiting = wait_task(
        &host,
        &human,
        p,
        SummaryState::WaitingConfiguration,
        Duration::from_secs(8),
    )
    .await;
    assert_eq!(waiting.profile_id, p);
    assert!(waiting.latest_artifact_id.is_none());
    assert_no_provider_requests(&q_provider, Duration::from_millis(1100)).await;
    host.stop().unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn running_worker_observes_timeblock_completion_without_configuration_and_sends_nothing() {
    let server = mock(0).await;
    let (_directory, host, _owner, human, p, _) = setup();
    host.start_services().unwrap();

    // An idle worker has no reason to call a provider before any eligible
    // summary task exists.
    assert_no_provider_requests(&server, Duration::from_millis(1100)).await;
    completed(&host, &human, p);
    let waiting = wait_task(
        &host,
        &human,
        p,
        SummaryState::WaitingConfiguration,
        Duration::from_secs(8),
    )
    .await;
    assert_eq!(waiting.profile_id, p);
    assert!(waiting.latest_artifact_id.is_none());
    assert_no_provider_requests(&server, Duration::from_millis(1100)).await;
    host.stop().unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn missing_initialized_model_store_is_a_non_egress_recovery_state() {
    let server = mock(0).await;
    let (directory, host, owner, human, p, _) = setup();
    configure(&host, &owner, p, &server.base, None);
    completed(&host, &human, p);

    // The initialized marker distinguishes a genuinely empty config store
    // from a store whose database disappeared and needs recovery.
    let root = directory.path().join("host");
    std::fs::rename(
        root.join(crate::model_config::DATABASE),
        root.join("summary-models.removed-synthetic.sqlite3"),
    )
    .unwrap();
    assert!(matches!(
        host.summary_model_configuration(&owner, p),
        Err(HostError::ModelConfigurationRecoveryRequired)
    ));

    host.start_services().unwrap();
    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        let status = host.summary_service_status(&owner).unwrap();
        if status.last_error_code.as_deref() == Some("model_configuration_recovery_required") {
            break;
        }
        assert!(
            Instant::now() < deadline,
            "Missing config store did not report its recovery state"
        );
        tokio::time::sleep(Duration::from_millis(40)).await;
    }
    let task = host
        .summary_tasks_page(&human, p, None, 25)
        .unwrap()
        .items
        .into_iter()
        .find(|task| task.profile_id == p)
        .expect("the generated summary task remains inspectable");
    assert_eq!(task.state, SummaryState::Queued);
    assert!(task.latest_artifact_id.is_none());
    assert_no_provider_requests(&server, Duration::from_millis(1100)).await;
    host.stop().unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn cancel_after_real_dispatch_rejects_late_result_without_an_artifact() {
    let server = mock(1).await;
    let (_directory, host, owner, human, p, _) = setup();
    configure(&host, &owner, p, &server.base, None);
    completed(&host, &human, p);
    host.start_services().unwrap();
    tokio::time::timeout(Duration::from_secs(8), server.reached.notified())
        .await
        .unwrap();
    let running = wait_task(
        &host,
        &human,
        p,
        SummaryState::Running,
        Duration::from_secs(2),
    )
    .await;
    host.control_summary(&human, &control(&running, SummaryControlAction::Cancel))
        .unwrap();
    server.release.notify_one();
    tokio::time::sleep(Duration::from_millis(1000)).await;
    let cancelled = host.summary_task(&human, p, running.task_id).unwrap();
    assert_eq!(cancelled.state, SummaryState::Cancelled);
    assert!(
        host.summary_artifacts_page(&human, p, running.task_id, None, 25)
            .unwrap()
            .items
            .is_empty()
    );
    assert_eq!(server.requests.lock().unwrap().len(), 1);
    host.stop().unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn changed_configuration_fences_dispatched_old_result_and_preserves_new_settings() {
    let server = mock(1).await;
    let (_directory, host, owner, human, p, _) = setup();
    let old = configure(&host, &owner, p, &server.base, None);
    completed(&host, &human, p);
    host.start_services().unwrap();
    tokio::time::timeout(Duration::from_secs(8), server.reached.notified())
        .await
        .unwrap();
    let running = wait_task(
        &host,
        &human,
        p,
        SummaryState::Running,
        Duration::from_secs(2),
    )
    .await;
    let new = configure(&host, &owner, p, &server.base, old.revision);
    server.release.notify_one();
    let failed = wait_task(
        &host,
        &human,
        p,
        SummaryState::Failed,
        Duration::from_secs(4),
    )
    .await;
    assert_eq!(
        failed
            .current_run
            .unwrap()
            .attempt
            .unwrap()
            .reason
            .as_deref(),
        Some("configuration_changed")
    );
    assert!(
        host.summary_artifacts_page(&human, p, running.task_id, None, 25)
            .unwrap()
            .items
            .is_empty()
    );
    assert_eq!(
        host.summary_model_configuration(&owner, p)
            .unwrap()
            .revision,
        new.revision
    );
    host.stop().unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn stopped_host_reopens_as_unknown_and_needs_an_explicit_new_run() {
    let server = mock(1).await;
    let (directory, host, owner, human, p, _) = setup();
    configure(&host, &owner, p, &server.base, None);
    completed(&host, &human, p);
    host.start_services().unwrap();
    tokio::time::timeout(Duration::from_secs(8), server.reached.notified())
        .await
        .unwrap();
    let running = wait_task(
        &host,
        &human,
        p,
        SummaryState::Running,
        Duration::from_secs(2),
    )
    .await;
    let identity = host.device_id;
    host.stop().unwrap();
    server.release.notify_one();
    drop(host);
    let host = Arc::new(BetaHost::open(&directory.path().join("host")).unwrap());
    assert_eq!(host.device_id, identity);
    let owner = host.owner_session().unwrap();
    let human = host.native_human_session(&owner, p).unwrap();
    host.start_services().unwrap();
    // The read facade immediately fences an old lifecycle as failed. Wait for
    // the worker's separate durable recovery fact as well, rather than racing
    // that first (already safe) read against service startup.
    let recovery_end = Instant::now() + Duration::from_secs(5);
    let failed = loop {
        let candidate = host.summary_task(&human, p, running.task_id).unwrap();
        if candidate.state == SummaryState::Failed
            && candidate
                .current_run
                .as_ref()
                .and_then(|run| run.attempt.as_ref())
                .and_then(|attempt| attempt.reason.as_deref())
                == Some("external_outcome_unknown")
        {
            break candidate;
        }
        assert!(
            Instant::now() < recovery_end,
            "Durable recovery fact was not observed"
        );
        tokio::time::sleep(Duration::from_millis(40)).await;
    };
    assert_eq!(
        failed
            .current_run
            .as_ref()
            .unwrap()
            .attempt
            .as_ref()
            .unwrap()
            .reason
            .as_deref(),
        Some("external_outcome_unknown")
    );
    assert_eq!(server.requests.lock().unwrap().len(), 1);
    let run = Uuid::new_v4();
    host.control_summary(
        &human,
        &control(
            &failed,
            SummaryControlAction::QueueUpdate {
                run_id: run,
                selection: failed.selection.clone(),
                supersedes_artifact_id: None,
            },
        ),
    )
    .unwrap();
    let done = wait_task(
        &host,
        &human,
        p,
        SummaryState::Succeeded,
        Duration::from_secs(8),
    )
    .await;
    assert_eq!(done.task_id, running.task_id);
    let artifacts = host
        .summary_artifacts_page(&human, p, done.task_id, None, 25)
        .unwrap();
    assert_eq!(artifacts.items.len(), 1);
    assert_eq!(artifacts.items[0].run_id, run);
    assert_eq!(server.requests.lock().unwrap().len(), 2);
    host.stop().unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn rate_limit_retries_are_finite_and_unknown_evidence_never_publishes() {
    let server = mock(2).await;
    let (_directory, host, owner, human, p, _) = setup();
    configure(&host, &owner, p, &server.base, None);
    completed(&host, &human, p);
    host.start_services().unwrap();
    let failed = wait_task(
        &host,
        &human,
        p,
        SummaryState::Failed,
        Duration::from_secs(18),
    )
    .await;
    assert_eq!(failed.current_run.unwrap().attempt.unwrap().number, 3);
    assert_eq!(server.requests.lock().unwrap().len(), 3);
    host.stop().unwrap();
    let invalid = mock(3).await;
    let (_other_directory, host, owner, human, p, _) = setup();
    configure(&host, &owner, p, &invalid.base, None);
    completed(&host, &human, p);
    host.start_services().unwrap();
    let failed = wait_task(
        &host,
        &human,
        p,
        SummaryState::Failed,
        Duration::from_secs(8),
    )
    .await;
    assert_eq!(
        failed
            .current_run
            .unwrap()
            .attempt
            .unwrap()
            .reason
            .as_deref(),
        Some("invalid_output")
    );
    assert!(
        host.summary_artifacts_page(&human, p, failed.task_id, None, 25)
            .unwrap()
            .items
            .is_empty()
    );
    host.stop().unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn real_http_summary_and_exact_source_routes_keep_profile_and_authority_boundaries() {
    use crate::{GrantKind, GrantRequest};
    let (directory, host, owner, human, p, q) = setup();
    let block = completed(&host, &human, p);
    let human_token = host
        .grant(
            &owner,
            GrantRequest {
                profile_id: p,
                kind: GrantKind::Human,
                agent_id: None,
            },
        )
        .unwrap()
        .token;
    let observer_token = host
        .grant(
            &owner,
            GrantRequest {
                profile_id: p,
                kind: GrantKind::Observer,
                agent_id: None,
            },
        )
        .unwrap()
        .token;
    let owner_token = serde_json::from_slice::<Value>(
        &std::fs::read(directory.path().join("host/connection.beta.json")).unwrap(),
    )
    .unwrap()["owner_token"]
        .as_str()
        .unwrap()
        .to_owned();
    let server = crate::serve(host.clone(), "127.0.0.1:0".parse().unwrap())
        .await
        .unwrap();
    let base = format!("http://{}/beta/v1", server.addr());
    let client = reqwest::Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(5))
        .build()
        .unwrap();
    let source = host
        .events_page(&human, p, &EventQuery::default())
        .unwrap()
        .items[0]
        .event_id;
    let url = format!("{base}/profiles/{p}/timeline/events/{source}");
    assert_eq!(client.get(&url).send().await.unwrap().status(), 401);
    let read: Value = client
        .get(&url)
        .bearer_auth(&observer_token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(read["record"]["event_id"], source.to_string());
    assert_eq!(read["record"]["profile_id"], p.to_string());
    assert_eq!(
        client
            .get(format!("{base}/profiles/{q}/timeline/events/{source}"))
            .bearer_auth(&observer_token)
            .send()
            .await
            .unwrap()
            .status(),
        403
    );
    let absent: Value = client
        .get(format!(
            "{base}/profiles/{p}/timeline/events/{}",
            EventId::new()
        ))
        .bearer_auth(&observer_token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert!(absent.is_null());
    let selection = host.summary_block_selection(&human, p, block).unwrap();
    let request = SummaryRequestCommand {
        command_id: CommandId::new(),
        event_id: EventId::new(),
        profile_id: p,
        purpose: exomind_core::SummaryPurpose::ManualCompressV1,
        artifact_kind: exomind_core::SummaryArtifactKind::CompressedMessage,
        selection,
    };
    let requests = format!("{base}/profiles/{p}/summaries/requests");
    assert_eq!(
        client
            .post(&requests)
            .bearer_auth(&observer_token)
            .json(&request)
            .send()
            .await
            .unwrap()
            .status(),
        403
    );
    assert_eq!(
        client
            .post(format!("{base}/profiles/{q}/summaries/requests"))
            .bearer_auth(&human_token)
            .json(&request)
            .send()
            .await
            .unwrap()
            .status(),
        403
    );
    let response = client
        .post(&requests)
        .bearer_auth(&human_token)
        .json(&request)
        .send()
        .await
        .unwrap();
    assert_eq!(response.status(), 200);
    let receipt: Value = response.json().await.unwrap();
    assert_eq!(receipt["command_id"], request.command_id.to_string());
    assert_eq!(receipt["event_id"], request.event_id.to_string());
    let page: Value = client
        .get(format!("{base}/profiles/{p}/summaries/tasks?limit=25"))
        .bearer_auth(&observer_token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let task = page["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|task| task["purpose"] == "manual_compress_v1")
        .unwrap();
    let task_id = task["task_id"].as_str().unwrap();
    assert_eq!(
        client
            .get(format!("{base}/profiles/{q}/summaries/tasks/{task_id}"))
            .bearer_auth(&observer_token)
            .send()
            .await
            .unwrap()
            .status(),
        403
    );
    assert_eq!(
        client
            .get(format!("{base}/summary-service"))
            .bearer_auth(&observer_token)
            .send()
            .await
            .unwrap()
            .status(),
        403
    );
    assert_eq!(
        client
            .get(format!("{base}/summary-service"))
            .bearer_auth(&owner_token)
            .send()
            .await
            .unwrap()
            .status(),
        200
    );
    server.stop().await.unwrap();
}

/// Explicit opt-in only: no normal test run calls a real model or reads a
/// developer's provider settings. All supplied material is generated below.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "requires explicit synthetic QA directory and model URL/ID"]
async fn explicit_live_model_review_uses_only_synthetic_frozen_sources() {
    let artifact = std::path::PathBuf::from(
        std::env::var("EXOMIND_LIVE_MODEL_ARTIFACT_DIR")
            .expect("explicit synthetic artifact directory required"),
    );
    assert!(
        artifact.is_absolute() && !artifact.exists(),
        "Live QA directory must be absolute and new"
    );
    std::fs::create_dir(&artifact).unwrap();
    crate::storage::private_path(&artifact, true).unwrap();
    std::fs::write(
        artifact.join("synthetic-live-model.marker"),
        b"Only generated synthetic material; no product response logging",
    )
    .unwrap();
    let base = std::env::var("EXOMIND_LIVE_MODEL_URL").expect("explicit model base URL required");
    let model = std::env::var("EXOMIND_LIVE_MODEL_ID").expect("explicit model ID required");
    let key = std::env::var("EXOMIND_LIVE_MODEL_KEY")
        .ok()
        .filter(|key| !key.is_empty());
    let host = Arc::new(BetaHost::open(&artifact.join("host")).unwrap());
    let owner = host.owner_session().unwrap();
    let p = ProfileId::new();
    let q = ProfileId::new();
    host.provision_profile(&owner, p, "Synthetic live-model P")
        .unwrap();
    host.provision_profile(&owner, q, "Synthetic excluded Q")
        .unwrap();
    let human = host.native_human_session(&owner, p).unwrap();
    let other = host.native_human_session(&owner, q).unwrap();
    host.capture(
        &other,
        &CaptureCommand {
            command_id: CommandId::new(),
            event_id: EventId::new(),
            profile_id: q,
            occurred_at_ms: 1794560000000,
            text: "EXCLUDED_Q_MARKER_71c8".into(),
            tags: vec![],
            originals: vec![],
        },
    )
    .unwrap();
    let block = completed(&host, &human, p);
    let selection = host.summary_block_selection(&human, p, block).unwrap();
    let source_text = "合成验收事实：单元甲完成了三项校验，核对总数为42。合成反馈：记录保持完整；没有读取任何图像或音视频正文。";
    host.capture(
        &human,
        &CaptureCommand {
            command_id: CommandId::new(),
            event_id: EventId::new(),
            profile_id: p,
            occurred_at_ms: selection.from_ms,
            text: source_text.into(),
            tags: vec!["synthetic-live-model".into()],
            originals: vec![],
        },
    )
    .unwrap();
    host.configure_summary_model(
        &owner,
        p,
        &SummaryModelConfigurationCommand {
            command_id: Uuid::new_v4(),
            expected_revision: None,
            enabled: true,
            base_url: base,
            model,
            api_key: match key {
                Some(value) => SummaryModelSecretUpdate::Set { value },
                None => SummaryModelSecretUpdate::Clear,
            },
            max_output_tokens: 8192,
            timeout_ms: 60000,
            include_suggestions: false,
        },
    )
    .unwrap();
    host.start_services().unwrap();
    println!("Explicit synthetic live-model QA started; credentials and endpoint are not logged");
    let end = Instant::now() + Duration::from_secs(150);
    let mut last = Instant::now();
    let final_task = loop {
        let page = host.summary_tasks_page(&human, p, None, 25).unwrap();
        if let Some(task) = page.items.into_iter().next() {
            if matches!(
                task.state,
                SummaryState::Succeeded | SummaryState::Failed | SummaryState::Cancelled
            ) {
                break task;
            }
            if last.elapsed() > Duration::from_secs(5) {
                println!("Synthetic live-model task state: {:?}", task.state);
                last = Instant::now();
            }
        }
        assert!(
            Instant::now() < end,
            "Finite live model QA deadline exceeded"
        );
        tokio::time::sleep(Duration::from_millis(200)).await;
    };
    let artifacts = host
        .summary_artifacts_page(&human, p, final_task.task_id, None, 25)
        .unwrap();
    let report = json!({"scope":"explicit synthetic BetaHost/Core/model worker; not Windows GUI or Android UI","core_schema":exomind_core::CORE_SCHEMA_VERSION,"profile_id":p,"task":final_task,"artifacts":artifacts,"expected_synthetic_text":source_text,"excluded_marker":"EXCLUDED_Q_MARKER_71c8","source_head":std::env::var("EXOMIND_VALIDATION_SOURCE").ok()});
    std::fs::write(
        artifact.join("result.json"),
        serde_json::to_vec_pretty(&report).unwrap(),
    )
    .unwrap();
    host.stop().unwrap();
    println!(
        "Synthetic live-model proof saved; task state: {:?}",
        final_task.state
    );
    assert_eq!(
        final_task.state,
        SummaryState::Succeeded,
        "Live model task did not complete; inspect the private proof's static failure code"
    );
    assert_eq!(artifacts.items.len(), 1);
    let output = &artifacts.items[0].output;
    assert!(!output.narrative.contains("EXCLUDED_Q_MARKER_71c8"));
    assert!(!output.evidence.is_empty());
    assert!(output.read_original_ids.is_empty());
    assert!(!output.model.include_suggestions);
}
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn review_v4_model_material_contains_original_and_each_prefreeze_correction() {
    let server = mock(0).await;
    let (_directory, host, owner, human, profile, _) = setup();
    let block = TimeblockId::new();
    action(
        &host,
        &human,
        profile,
        json!({
            "kind":"start",
            "block_id":block,
            "name":"Synthetic correction review",
            "note":"",
            "timer":{"mode":"count_up"}
        }),
    );

    let occurred_at_ms = host.timeblock_snapshot(&human, profile).unwrap().clock.server_now_ms;
    let capture = CaptureCommand {
        command_id: CommandId::new(),
        event_id: exomind_core::EventId::new(),
        profile_id: profile,
        occurred_at_ms,
        text: "Original provider-visible capture.".into(),
        tags: vec![],
        originals: vec![],
    };
    let capture_receipt = host.capture(&human, &capture).unwrap();
    let correction = exomind_core::RecordCorrectionCommand {
        command_id: CommandId::new(),
        event_id: exomind_core::EventId::new(),
        profile_id: profile,
        occurred_at_ms: occurred_at_ms + 1,
        target_event_id: capture.event_id,
        target_digest: capture_receipt.event_digest.clone(),
        corrected_text: "Separate provider-visible correction.".into(),
    };
    let correction_receipt = host.record_correction(&human, &correction).unwrap();

    action(&host, &human, profile, json!({"kind":"end_action","block_id":block}));
    action(
        &host,
        &human,
        profile,
        json!({
            "kind":"submit_feedback",
            "block_id":block,
            "feedback":{"kind":"text","text":"Synthetic feedback"}
        }),
    );
    host.start_services().unwrap();
    let waiting = wait_task(&host, &human, profile, SummaryState::WaitingConfiguration, Duration::from_secs(8)).await;
    configure(&host, &owner, profile, &server.base, None);
    let done = wait_task(&host, &human, profile, SummaryState::Succeeded, Duration::from_secs(8)).await;
    assert_eq!(done.task_id, waiting.task_id);

    let artifacts = host.summary_artifacts_page(&human, profile, done.task_id, None, 25).unwrap();
    assert_eq!(artifacts.items.len(), 1);
    assert_eq!(artifacts.items[0].output.model.prompt_template, "exomind-summary/v4");
    assert!(artifacts.items[0].snapshot.sources.iter().any(|source| {
        source.event_id == capture.event_id && source.digest == capture_receipt.event_digest
    }));
    assert!(artifacts.items[0].snapshot.sources.iter().any(|source| {
        source.event_id == correction_receipt.event_id && source.kind == "correction/1"
    }));

    let request = server.requests.lock().unwrap()[0].clone();
    let system = request["messages"][0]["content"].as_str().unwrap();
    assert!(system.contains("不根据数组顺序或本地序号宣布唯一真值"));
    let material: Value = serde_json::from_str(request["messages"][1]["content"].as_str().unwrap()).unwrap();
    let records = material["records"].as_array().unwrap();
    let capture_id = capture.event_id.to_string();
    let correction_id = correction.event_id.to_string();
    let capture_record = records.iter().find(|item| {
        item["kind"].as_str() == Some("capture")
            && item["record"]["event_id"].as_str() == Some(capture_id.as_str())
    }).unwrap();
    assert_eq!(capture_record["record"]["text"].as_str(), Some("Original provider-visible capture."));
    let correction_record = records.iter().find(|item| {
        item["kind"].as_str() == Some("correction/1")
            && item["record"]["fact"]["event_id"].as_str() == Some(correction_id.as_str())
    }).unwrap();
    assert_eq!(
        correction_record["record"]["fact"]["target_event_id"].as_str(),
        Some(capture_id.as_str())
    );
    assert_eq!(
        correction_record["record"]["fact"]["target_digest"].as_str(),
        Some(capture_receipt.event_digest.as_str())
    );
    assert_eq!(
        correction_record["record"]["fact"]["corrected_text"].as_str(),
        Some("Separate provider-visible correction.")
    );
    assert_eq!(
        correction_record["record"]["origin"]["device_id"].as_str(),
        Some(correction_record["record"]["fact"]["device_id"].as_str().unwrap())
    );
    let allowed = material["allowed_evidence_event_ids"].as_array().unwrap();
    assert!(allowed.iter().any(|id| id.as_str() == Some(capture_id.as_str())));
    assert!(allowed.iter().any(|id| id.as_str() == Some(correction_id.as_str())));
    assert_eq!(records.iter().filter(|item| {
        item["record"]["event_id"].as_str() == Some(capture_id.as_str())
    }).count(), 1);
    host.stop().unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn explicitly_selected_image_bytes_reach_the_provider_and_are_recorded() {
    let server = mock(0).await;
    let (_directory, host, owner, human, p, _) = setup();
    let image: [u8; 68] = [
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44,
        0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x04, 0x00, 0x00, 0x00, 0xb5,
        0x1c, 0x0c, 0x02, 0x00, 0x00, 0x00, 0x0b, 0x49, 0x44, 0x41, 0x54, 0x78, 0xda, 0x63, 0xfc,
        0xff, 0x1f, 0x00, 0x03, 0x03, 0x02, 0x00, 0xef, 0xa7, 0x98, 0xbf, 0x00, 0x00, 0x00, 0x00,
        0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
    ];
    let original_id = OriginalId::new();
    let stage_id = StageId::new();
    host.begin_stage(
        &human,
        &BeginStageCommand {
            stage_id,
            original_id,
            profile_id: p,
            expected_sha256: format!("{:x}", sha2::Sha256::digest(image)),
            byte_length: image.len() as u64,
            file_name: "synthetic-pixel.png".into(),
            media_type: "image/png".into(),
        },
    )
    .unwrap();
    host.write_stage_chunk(&human, p, stage_id, 0, &image)
        .unwrap();
    let original = host.verify_stage(&human, p, stage_id).unwrap().original;

    let block = TimeblockId::new();
    action(
        &host,
        &human,
        p,
        json!({"kind":"start","block_id":block,"name":"Selected image","note":"","timer":{"mode":"count_up"}}),
    );
    let at = host
        .timeblock_snapshot(&human, p)
        .unwrap()
        .clock
        .server_now_ms;
    host.capture(
        &human,
        &CaptureCommand {
            command_id: CommandId::new(),
            event_id: EventId::new(),
            profile_id: p,
            occurred_at_ms: at,
            text: "Synthetic image source".into(),
            tags: vec![],
            originals: vec![original.clone()],
        },
    )
    .unwrap();
    action(
        &host,
        &human,
        p,
        json!({"kind":"end_action","block_id":block}),
    );
    action(
        &host,
        &human,
        p,
        json!({"kind":"submit_feedback","block_id":block,"feedback":{"kind":"skipped"}}),
    );

    let mut selection = host.summary_block_selection(&human, p, block).unwrap();
    selection.selected_original_ids = vec![original_id];
    let configured = configure(&host, &owner, p, &server.base, None);
    let provider_revision = configured.revision.expect("provider config revision");
    let request = SummaryRequestCommand {
        command_id: CommandId::new(),
        event_id: EventId::new(),
        profile_id: p,
        purpose: SummaryPurpose::ManualCompressV1,
        artifact_kind: SummaryArtifactKind::CompressedMessage,
        selection,
    };
    let consent = SummaryMaterialConsent {
        provider_config_revision: provider_revision,
        max_original_bytes: image.len() as u64,
    };
    let next_revision_value = provider_revision.as_u128().wrapping_add(1);
    let stale_revision = SummaryMaterialConsent {
        provider_config_revision: Uuid::from_u128(if next_revision_value == 0 {
            1
        } else {
            next_revision_value
        }),
        max_original_bytes: image.len() as u64,
    };
    assert!(matches!(
        host.request_summary_with_material_consent(&human, &request, &stale_revision),
        Err(HostError::ModelConfigurationConflict)
    ));
    assert!(matches!(
        host.request_summary(&human, &request),
        Err(HostError::Forbidden)
    ));
    let app = crate::serve(host.clone(), "127.0.0.1:0".parse().unwrap())
        .await.unwrap();
    let token = host.grant(&owner, crate::GrantRequest {
        profile_id: p, kind: crate::GrantKind::Human, agent_id: None,
    }).unwrap().token;
    let http = reqwest::Client::builder().no_proxy()
        .timeout(Duration::from_secs(3)).build().unwrap();
    let hello: Value = http.get(format!("http://{}/beta/v1/hello", app.addr()))
        .send().await.unwrap().json().await.unwrap();
    assert_eq!(hello["capabilities"]["summary_originals"], true);
    let response = http.post(format!(
        "http://{}/beta/v1/profiles/{p}/summaries/material-requests", app.addr(),
    )).bearer_auth(&token).json(&json!({"command":&request,"consent":&consent}))
        .send().await.unwrap();
    assert_eq!(response.status(), 200);
    let accepted: exomind_core::Receipt = response.json().await.unwrap();
    assert_eq!(accepted.command_id, request.command_id);
    let updated = configure(&host, &owner, p, &server.base, Some(provider_revision));
    let updated_revision = updated.revision.expect("updated provider revision");
    host.start_services().unwrap();

    let stale_deadline = Instant::now() + Duration::from_secs(8);
    loop {
        let status = host.summary_service_status(&owner).unwrap();
        if status.last_error_code.as_deref() == Some("summary_material_consent_stale") {
            break;
        }
        assert!(
            Instant::now() < stale_deadline,
            "stale provider consent was not reported locally"
        );
        tokio::time::sleep(Duration::from_millis(40)).await;
    }
    let queued = host
        .summary_tasks_page(&human, p, None, 25)
        .unwrap()
        .items
        .into_iter()
        .find(|task| task.purpose == SummaryPurpose::ManualCompressV1)
        .expect("manual selected-material task remains queued");
    assert_eq!(queued.state, SummaryState::Queued);
    assert!(server
        .requests
        .lock()
        .unwrap()
        .iter()
        .all(|request| request["messages"][1]["content"].as_array().is_none()));

    let too_small = SummaryMaterialConsent {
        provider_config_revision: updated_revision,
        max_original_bytes: image.len() as u64 - 1,
    };
    let cap_control = control(
        &queued,
        SummaryControlAction::QueueUpdate {
            run_id: Uuid::new_v4(),
            selection: queued.selection.clone(),
            supersedes_artifact_id: None,
        },
    );
    host.control_summary_with_material_consent(&human, &cap_control, &too_small)
        .unwrap();
    let failed = wait_manual_task(
        &host,
        &human,
        p,
        SummaryState::Failed,
        Duration::from_secs(8),
    )
    .await;
    assert_eq!(failed.owner_control_event_id, cap_control.event_id);
    assert!(server
        .requests
        .lock()
        .unwrap()
        .iter()
        .all(|request| request["messages"][1]["content"].as_array().is_none()));

    let stale_control = control(
        &failed,
        SummaryControlAction::QueueUpdate {
            run_id: Uuid::new_v4(),
            selection: failed.selection.clone(),
            supersedes_artifact_id: None,
        },
    );
    assert!(matches!(
        host.control_summary_with_material_consent(&human, &stale_control, &consent),
        Err(HostError::ModelConfigurationConflict)
    ));
    let fresh_control = control(
        &failed,
        SummaryControlAction::QueueUpdate {
            run_id: Uuid::new_v4(),
            selection: failed.selection.clone(),
            supersedes_artifact_id: None,
        },
    );
    let fresh_consent = SummaryMaterialConsent {
        provider_config_revision: updated_revision,
        max_original_bytes: image.len() as u64,
    };
    let response = http.post(format!(
        "http://{}/beta/v1/profiles/{p}/summaries/material-controls", app.addr(),
    )).bearer_auth(&token).json(&json!({"command":&fresh_control,"consent":&fresh_consent}))
        .send().await.unwrap();
    assert_eq!(response.status(), 200);
    let accepted: exomind_core::Receipt = response.json().await.unwrap();
    assert_eq!(accepted.command_id, fresh_control.command_id);

    let done = wait_manual_task(
        &host,
        &human,
        p,
        SummaryState::Succeeded,
        Duration::from_secs(8),
    )
    .await;
    assert_eq!(done.owner_control_event_id, fresh_control.event_id);
    assert_eq!(done.state, SummaryState::Succeeded, "{:?}", done.reason);
    let artifacts = host
        .summary_artifacts_page(&human, p, done.task_id, None, 25)
        .unwrap();
    assert_eq!(artifacts.items.len(), 1);
    let artifact = &artifacts.items[0];
    assert_eq!(
        artifact.snapshot.selection.selected_original_ids,
        vec![original_id]
    );
    assert!(artifact
        .snapshot
        .materials
        .iter()
        .any(|material| { material.original == original && material.selected }));
    assert_eq!(artifact.output.read_original_ids, vec![original_id]);

    let request = server
        .requests
        .lock()
        .unwrap()
        .iter()
        .find(|request| {
            request["messages"][1]["content"]
                .as_array()
                .is_some_and(|parts| parts.iter().any(|part| part["type"] == "image_url"))
        })
        .cloned()
        .expect("the authorized retry sends the selected image");
    let content = request["messages"][1]["content"].as_array().unwrap();
    let image_block = content
        .iter()
        .find(|part| part["type"] == "image_url")
        .expect("selected image bytes must use the provider image input field");
    assert_eq!(
        image_block["image_url"]["url"].as_str(),
        Some("data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+nmL8AAAAASUVORK5CYII=")
    );
    let request_digest = format!(
        "{:x}",
        sha2::Sha256::digest(serde_json::to_vec(&request).unwrap())
    );
    assert_eq!(artifact.output.model.request_input_digest, request_digest);
    assert!(!serde_json::to_string(&request)
        .unwrap()
        .contains("synthetic-key"));
    app.stop().await.unwrap();
}
