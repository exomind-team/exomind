use exomind_core::{
    CaptureCommand, CommandId, Core, CoreError, EventId, EventQuery, ProfileId, Receipt,
};
use rusqlite::{Connection, OpenFlags, backup::Backup, params};
use serde_json::json;
use std::{
    collections::HashSet,
    env,
    error::Error,
    path::PathBuf,
    sync::Barrier,
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

const ROUNDS: i64 = 20;
const BATCH_SIZE: i64 = 16;

fn p95(samples: &[f64]) -> f64 {
    let mut sorted = samples.to_owned();
    sorted.sort_by(f64::total_cmp);
    sorted[(sorted.len() * 95).div_ceil(100) - 1]
}

fn contend(
    core: &Core,
    profile: ProfileId,
) -> Result<(Vec<Receipt>, Vec<f64>, Vec<f64>), Box<dyn Error>> {
    let start_ms = SystemTime::now().duration_since(UNIX_EPOCH)?.as_millis() as i64;
    let human = core.local_human(profile)?;
    let mut receipts = Vec::new();
    let mut writes = Vec::new();
    let mut reads = Vec::new();
    for batch in 0..ROUNDS {
        let start = Barrier::new(2);
        let started = Instant::now();
        thread::scope(|scope| -> Result<(), Box<dyn Error>> {
            let reader = scope.spawn(|| -> Result<_, CoreError> {
                start.wait();
                let tick = Instant::now();
                let tasks = core.summary_tasks_page(&human, profile, None, 100)?;
                Ok((tick.elapsed().as_secs_f64() * 1000., tasks.items.len()))
            });
            start.wait();
            for index in 0..BATCH_SIZE {
                let command = CaptureCommand {
                    command_id: CommandId::new(),
                    event_id: EventId::new(),
                    profile_id: profile,
                    occurred_at_ms: start_ms + batch * BATCH_SIZE + index,
                    text: format!("Local benchmark recording {batch}/{index}"),
                    tags: vec![],
                    originals: vec![],
                };
                let tick = Instant::now();
                let receipt = core.submit(&human, &command)?;
                writes.push(tick.elapsed().as_secs_f64() * 1000.);
                if receipt.replayed || receipt.event_id != command.event_id {
                    return Err("unexpected first receipt".into());
                }
                if index == 0 {
                    let retry = core.submit(&human, &command)?;
                    if !retry.replayed
                        || retry.event_id != receipt.event_id
                        || retry.event_digest != receipt.event_digest
                        || retry.local_seq != receipt.local_seq
                    {
                        return Err("retry did not return the existing event".into());
                    }
                }
                receipts.push(receipt);
            }
            let (read_ms, count) = reader.join().map_err(|_| "reader failed")??;
            if count != 100 || started.elapsed() > Duration::from_secs(60) {
                return Err("incomplete concurrent read or deadline exceeded".into());
            }
            reads.push(read_ms);
            Ok(())
        })?;
    }
    Ok((receipts, writes, reads))
}

fn verify_reopen(
    core: &Core,
    profile: ProfileId,
    receipts: &[Receipt],
) -> Result<(), Box<dyn Error>> {
    let reader = core.local_human(profile)?;
    let mut expected = HashSet::new();
    for receipt in receipts {
        let saved = core
            .receipt(&reader, receipt.command_id)?
            .ok_or("missing persisted receipt")?;
        if saved.event_id != receipt.event_id
            || saved.event_digest != receipt.event_digest
            || saved.local_seq != receipt.local_seq
            || !expected.insert(receipt.event_id)
        {
            return Err("receipt mismatch after reopen".into());
        }
    }
    let mut query = EventQuery::default();
    while !expected.is_empty() {
        let page = core.events_page(&reader, profile, &query)?;
        query.through.get_or_insert(page.highwater);
        for row in page.items {
            if !expected.remove(&row.event_id) {
                return Err("unexpected row before all new recordings were read back".into());
            }
            if expected.is_empty() {
                break;
            }
        }
        if !expected.is_empty() {
            query.before = Some(page.next_before.ok_or("incomplete readback")?);
        }
    }
    Ok(())
}

fn main() -> Result<(), Box<dyn Error>> {
    let source =
        PathBuf::from(env::var_os("EXOMIND_PERF_CORE").ok_or("missing read-only Core path")?);
    let parent = PathBuf::from(
        env::var_os("EXOMIND_PERF_PRIVATE_TMP").ok_or("missing private test directory")?,
    );
    if !source.is_absolute() || !parent.is_absolute() || !source.is_file() || !parent.is_dir() {
        return Err("use absolute paths to a Core database and a private directory".into());
    }
    let source = source.canonicalize()?;
    let parent = parent.canonicalize()?;
    if parent.starts_with(source.parent().ok_or("invalid source")?) {
        return Err("test directory must be outside the source Core".into());
    }
    let fixture = tempfile::Builder::new()
        .prefix("summary-bench-")
        .tempdir_in(parent)?;
    let copy = fixture.path().join("beta-core.sqlite3");
    {
        let input = Connection::open_with_flags(&source, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        let mut output = Connection::open(&copy)?;
        input.pragma_update(None, "query_only", true)?;
        let backup = Backup::new(&input, &mut output)?;
        let started = Instant::now();
        loop {
            if started.elapsed() > Duration::from_secs(120) {
                return Err("read-only snapshot deadline exceeded".into());
            }
            match backup.step(1024)? {
                rusqlite::backup::StepResult::Done => break,
                rusqlite::backup::StepResult::More => {}
                _ => std::thread::sleep(Duration::from_millis(20)),
            }
        }
    }
    let bytes = copy.metadata()?.len();
    let core = Core::open(fixture.path())?;
    let profiles = core.profiles()?;
    let profile = match env::var("EXOMIND_PERF_PROFILE") {
        Ok(value) => value.parse::<ProfileId>()?,
        Err(_) if profiles.len() == 1 => profiles[0].profile_id,
        _ => return Err("specify the authorized EXOMIND_PERF_PROFILE".into()),
    };
    let reader = core.local_human(profile)?;
    let db = Connection::open_with_flags(&copy, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    let (events, tasks, nodes, origins): (u64, u64, u64, u64) = db.query_row(
        "SELECT (SELECT count(*) FROM events WHERE profile_id=?1),count(DISTINCT task_id),count(*),
         (SELECT count(DISTINCT origin_device) FROM origin_heads WHERE profile_id=?1 AND head_seq>0)
         FROM summary_nodes WHERE profile_id=?1",
        params![profile.to_string()],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
    )?;
    if events < 1000 || tasks < 100 || origins < 3 {
        return Err("heavy profile required: >=1000 events, >=100 tasks, >=3 origins".into());
    }
    let mut samples = Vec::new();
    let mut list_times = Vec::new();
    let mut reference = None;
    let inventory = core.origin_inventory(&reader, profile, 4096)?;
    let local = core.replication_identity(&reader, profile)?;
    let checkpoint = core.origin_checkpoint(&reader, profile)?;
    for round in 0..ROUNDS {
        let started = Instant::now();
        let mut after = None;
        let mut observed = Vec::new();
        let mut page_ms = Vec::new();
        loop {
            let tick = Instant::now();
            let page = core.summary_tasks_page(&reader, profile, after, 100)?;
            page_ms.push(tick.elapsed().as_micros() as f64 / 1000.);
            observed.extend(
                page.items
                    .into_iter()
                    .map(|task| (task.task_id, task.state, task.coverage_changed)),
            );
            if observed.len() as u64 > tasks || started.elapsed() > Duration::from_secs(90) {
                return Err("page count or measurement deadline exceeded".into());
            }
            let Some(next) = page.next_after else { break };
            if after.is_some_and(|previous| next <= previous) {
                return Err("non-advancing task cursor".into());
            }
            after = Some(next);
        }
        let total_ms = started.elapsed().as_micros() as f64 / 1000.;
        list_times.push(total_ms);
        if observed.len() as u64 != tasks
            || observed.windows(2).any(|pair| pair[0].0 >= pair[1].0)
            || reference
                .as_ref()
                .is_some_and(|previous| previous != &observed)
        {
            return Err("incomplete or inconsistent task results".into());
        }
        reference = Some(observed);
        samples.push(json!({"round": round, "page_ms": page_ms, "total_ms": total_ms}));
    }
    for (task_id, state, coverage_changed) in reference.ok_or("no reference")? {
        let task = core.read_summary_task(&reader, profile, task_id)?;
        if task.state != state || task.coverage_changed != coverage_changed {
            return Err("paged and single read differ".into());
        }
    }
    let (receipts, writes, reads) = contend(&core, profile)?;
    drop(db);
    drop(core);
    let reopened = Core::open(fixture.path())?;
    verify_reopen(&reopened, profile, &receipts)?;
    let reader = reopened.local_human(profile)?;
    let current = reopened.origin_inventory(&reader, profile, 4096)?;
    if reopened.replication_identity(&reader, profile)? != local
        || reopened.origin_checkpoint(&reader, profile)?.seq
            != checkpoint.seq + receipts.len() as u64
        || inventory.len() != current.len()
        || inventory
            .iter()
            .filter(|entry| entry.origin != local)
            .any(|entry| !current.contains(entry))
    {
        return Err("origin inventory mismatch after reopen".into());
    }
    drop(reopened);
    fixture.close()?;
    let within_budget = p95(&list_times) < 500. && p95(&writes) < 250. && p95(&reads) < 500.;
    println!(
        "{}",
        json!({
            "schema": 3, "workload": "summary-and-capture", "debug": cfg!(debug_assertions),
            "bytes": bytes, "events": events, "tasks": tasks, "nodes": nodes, "origins": origins,
            "page_size": 100, "samples": samples, "temporary_copy_removed": true,
            "recordings_verified_after_reopen": receipts.len(), "retries_verified": ROUNDS,
            "origin_inventory_verified": true, "concurrent_read_ms": reads, "capture_ms": writes,
            "p95_ms": { "list": p95(&list_times), "capture": p95(&writes), "concurrent_read": p95(&reads) },
            "budget_ms": { "list": 500, "capture": 250, "concurrent_read": 500 },
            "within_budget": within_budget,
        })
    );
    if !within_budget {
        return Err("heavy profile performance budget exceeded".into());
    }
    Ok(())
}
