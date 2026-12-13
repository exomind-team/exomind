use super::{transport::test_transport::DialTable, *};
use exomind_core::{CaptureCommand, CommandId, EventId, EventQuery, OriginSnapshot, TimelineItem};
use rusqlite::{Connection, OpenFlags, backup::Backup};
use serde_json::json;
use std::{collections::HashSet, env, path::PathBuf};
use uuid::Uuid;

const SAMPLES: usize = 100;
const OFFLINE_BATCH: usize = 101;
const OBSERVE: Duration = Duration::from_millis(25);
const DIRECT_P95_BUDGET_MS: u64 = 1000;

struct Node {
    host: Arc<BetaHost>,
    owner: Session,
    address: SocketAddr,
    net: Arc<PeerNetwork>,
    link: Arc<DialTable>,
}

impl Node {
    fn open(root: &std::path::Path, address: SocketAddr) -> Self {
        let host = Arc::new(BetaHost::open(root).unwrap());
        let link = DialTable::install(&host, address);
        let owner = host.owner_session().unwrap();
        let net = PeerNetwork::new(host.clone(), owner.clone()).unwrap();
        let policy = host.original_auto_policy(&owner).unwrap();
        if policy.enabled {
            host.configure_original_auto_policy(
                &owner,
                &OriginalAutoPolicyCommand {
                    command_id: Uuid::new_v4(),
                    expected_revision: policy.revision,
                    enabled: false,
                    max_bytes: policy.max_bytes,
                },
            )
            .unwrap();
        }
        Self {
            host,
            owner,
            address,
            net,
            link,
        }
    }

    fn connect(&self, remote: &Self) {
        self.link.serve(remote.address, &remote.host, &remote.owner);
    }

    async fn join(&self, remote: &Self, profile: ProfileId, expected: PeerJoinAction) {
        self.connect(remote);
        let invite = remote
            .host
            .create_peer_invitation(
                &remote.owner,
                &CreatePeerInvitation {
                    invitation_id: Uuid::new_v4(),
                    profile_id: profile,
                    candidates: vec![remote.address],
                    capabilities: PeerCapabilities::FULL,
                    ttl_seconds: 120,
                },
            )
            .unwrap()
            .invitation
            .unwrap();
        let claim = Uuid::new_v4();
        let preview = self
            .host
            .preview_peer_join(&self.owner, &invite, claim)
            .unwrap();
        assert_eq!(preview.action, expected);
        self.net
            .join_with_route(&invite, claim, Some(remote.address))
            .await
            .unwrap();
        assert!(
            remote
                .host
                .peer_join_status(&remote.owner, claim)
                .unwrap()
                .remote_ready_observed
        );
    }

    fn human(&self, profile: ProfileId) -> Session {
        self.host
            .native_human_session(&self.owner, profile)
            .unwrap()
    }

    fn inventory(&self, profile: ProfileId) -> Vec<OriginSnapshot> {
        let state = self.host.active_state().unwrap();
        let core = &crate::resources(&state).unwrap().core;
        core.origin_inventory(&core.local_human(profile).unwrap(), profile, 256)
            .unwrap()
    }

    fn ready(&self, profile: ProfileId, count: usize) {
        let peers = self.net.status(profile).unwrap().peers;
        assert_eq!(peers.len(), count);
        assert!(peers.iter().all(|peer| {
            peer.member_issue.is_none()
                && peer.last_manual_attempt.is_none()
                && !peer.endpoints.is_empty()
        }));
    }

    async fn close(self) {
        self.net.stop().await.unwrap();
        self.link.drain().await;
        tokio::task::spawn_blocking(move || self.host.stop())
            .await
            .unwrap()
            .unwrap();
    }
}

fn seed(root: &std::path::Path, source: PathBuf) -> (ProfileId, u64) {
    drop(crate::storage::Persistence::open(root).unwrap());
    let core = root.join("core");
    std::fs::create_dir(&core).unwrap();
    let input = Connection::open_with_flags(source, OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
    input.pragma_update(None, "query_only", true).unwrap();
    let mut copy = Connection::open(core.join("beta-core.sqlite3")).unwrap();
    let snapshot = Backup::new(&input, &mut copy).unwrap();
    let started = Instant::now();
    loop {
        assert!(
            started.elapsed() < Duration::from_secs(120),
            "snapshot stalled"
        );
        match snapshot.step(1024).unwrap() {
            rusqlite::backup::StepResult::Done => break,
            rusqlite::backup::StepResult::More => {}
            _ => std::thread::sleep(OBSERVE),
        }
    }
    drop(snapshot);
    let mut statement = copy.prepare("SELECT id FROM profiles LIMIT 2").unwrap();
    let profiles = statement
        .query_map([], |row| row.get::<_, String>(0))
        .unwrap()
        .collect::<Result<Vec<_>, _>>()
        .unwrap();
    let selected = env::var("EXOMIND_PERF_PROFILE").unwrap_or_else(|_| {
        assert_eq!(profiles.len(), 1, "select one authorized profile");
        profiles[0].clone()
    });
    let (events, tasks, origins): (u64, u64, u64) = copy.query_row(
        "SELECT (SELECT count(*) FROM events WHERE profile_id=?1),
                (SELECT count(DISTINCT task_id) FROM summary_nodes WHERE profile_id=?1),
                (SELECT count(DISTINCT origin_device) FROM origin_heads WHERE profile_id=?1 AND head_seq>0)",
        [&selected], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
    ).unwrap();
    assert!(
        events >= 1000 && tasks >= 100 && origins >= 3,
        "heavy profile required"
    );
    println!("frozen input events={events} tasks={tasks} origins={origins}");
    (selected.parse().unwrap(), events)
}

async fn converge(nodes: &[&Node], profile: ProfileId, expected: u64) -> u128 {
    let start = Instant::now();
    loop {
        let inventory = nodes[0].inventory(profile);
        if inventory.iter().map(|source| source.head.seq).sum::<u64>() == expected
            && inventory
                .iter()
                .all(|entry| entry.verified_head.as_ref() == Some(&entry.head))
            && nodes[1..]
                .iter()
                .all(|node| node.inventory(profile) == inventory)
        {
            return start.elapsed().as_millis();
        }
        if start.elapsed() > Duration::from_secs(150) {
            for node in nodes {
                let heads = node.inventory(profile);
                let count = heads.iter().map(|entry| entry.head.seq).sum::<u64>();
                let status = node.net.status(profile).unwrap();
                let errors = status
                    .peers
                    .iter()
                    .map(|peer| peer.last_error_code)
                    .collect::<Vec<_>>();
                eprintln!(
                    "convergence failed: events={count} sources={} errors={errors:?}",
                    heads.len()
                );
            }
            panic!("verified origin heads did not converge");
        }
        tokio::time::sleep(Duration::from_millis(150)).await;
    }
}

fn record(node: &Node, human: &Session, profile: ProfileId) -> EventId {
    let event_id = EventId::new();
    let command = CaptureCommand {
        command_id: CommandId::new(),
        event_id,
        profile_id: profile,
        occurred_at_ms: 1794680000000,
        text: format!("isolated transfer {event_id}"),
        tags: vec![],
        originals: vec![],
    };
    let receipt = node.host.capture(human, &command).unwrap();
    assert!(!receipt.replayed && receipt.event_id == event_id);
    event_id
}

async fn measure(
    nodes: [&Node; 2],
    profile: ProfileId,
    events: &mut HashSet<EventId>,
) -> [Vec<u128>; 2] {
    let humans = nodes.map(|node| node.human(profile));
    let mut durations = [Vec::new(), Vec::new()];
    for round in 0..SAMPLES {
        for sender in 0..2 {
            let receiver = 1 - sender;
            let event = record(nodes[sender], &humans[sender], profile);
            let submitted = Instant::now();
            assert!(events.insert(event));
            loop {
                if let Some(item) = nodes[receiver]
                    .host
                    .timeline_event(&humans[receiver], profile, event)
                    .unwrap()
                {
                    assert!(matches!(item, TimelineItem::Capture(row)
                        if row.event_id == event && row.device_id == nodes[sender].host.device_id
                            && row.text == format!("isolated transfer {event}")));
                    durations[sender].push(submitted.elapsed().as_millis());
                    break;
                }
                assert!(
                    submitted.elapsed() < Duration::from_secs(30),
                    "direction {sender} stalled"
                );
                tokio::time::sleep(OBSERVE).await;
            }
        }
        if (round + 1) % 10 == 0 {
            println!("bidirectional pairs read back: {}", round + 1);
        }
    }
    durations
}

fn read_back(node: &Node, profile: ProfileId, expected: &HashSet<EventId>) {
    let human = node.human(profile);
    let mut seen = HashSet::new();
    let mut query = EventQuery::default();
    loop {
        let page = node.host.events_page(&human, profile, &query).unwrap();
        query.through.get_or_insert(page.highwater);
        for event in page.items {
            if expected.contains(&event.event_id) {
                assert!(event.text == format!("isolated transfer {}", event.event_id));
                assert!(seen.insert(event.event_id), "duplicate test record");
            }
        }
        let Some(next) = page.next_before else {
            break;
        };
        assert!(query.before.is_none_or(|previous| previous > next));
        query.before = Some(next);
    }
    assert!(seen == *expected, "some test records missing after reopen");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "requires an authorized private Core snapshot and isolated temporary directory"]
async fn heavy_profile_direct_sync_after_hub_shutdown_and_restart() {
    let source = PathBuf::from(env::var_os("EXOMIND_PERF_CORE").expect("Core source required"));
    let parent =
        PathBuf::from(env::var_os("EXOMIND_PERF_PRIVATE_TMP").expect("private scratch required"));
    assert!(source.is_absolute() && parent.is_absolute() && source.is_file() && parent.is_dir());
    let source = source.canonicalize().unwrap();
    let parent = parent.canonicalize().unwrap();
    assert!(!parent.starts_with(source.parent().unwrap()));
    let scratch = tempfile::Builder::new()
        .prefix("heavy-sync-")
        .tempdir_in(parent)
        .unwrap();
    let roots = ["hub", "left", "right"].map(|name| scratch.path().join(name));
    let addresses = [91, 92, 93].map(|last| SocketAddr::from(([192, 0, 2, last], 43344)));
    let (profile, initial) = seed(&roots[0], source);
    let hub = Node::open(&roots[0], addresses[0]);
    let left = Node::open(&roots[1], addresses[1]);
    let right = Node::open(&roots[2], addresses[2]);
    let baseline = hub.inventory(profile);
    assert!(
        baseline
            .iter()
            .all(|entry| entry.verified_head.as_ref() == Some(&entry.head)),
        "the input needs a complete authenticated prefix for every source"
    );
    let mut events = HashSet::new();
    let start = Instant::now();
    for node in [&left, &right] {
        node.join(&hub, profile, PeerJoinAction::JoinProfile).await;
        assert!(events.insert(record(node, &node.human(profile), profile)));
    }
    converge(&[&hub, &left, &right], profile, initial + 2).await;
    let backfill_ms = start.elapsed().as_millis();
    println!("initial signed histories converged in {backfill_ms} ms");
    let identities = [
        hub.host.device_id,
        left.host.device_id,
        right.host.device_id,
    ];
    left.join(&right, profile, PeerJoinAction::ConnectDevice)
        .await;
    left.ready(profile, 2);
    right.ready(profile, 2);
    hub.ready(profile, 2);
    for node in [&left, &right] {
        node.net.stop().await.unwrap();
        node.link.offline();
    }
    hub.close().await;
    for node in [&left, &right] {
        let human = node.human(profile);
        for _ in 0..OFFLINE_BATCH {
            assert!(events.insert(record(node, &human, profile)));
        }
    }
    left.close().await;
    right.close().await;
    let left = Node::open(&roots[1], addresses[1]);
    let right = Node::open(&roots[2], addresses[2]);
    assert!(left.host.device_id == identities[1] && right.host.device_id == identities[2]);
    left.connect(&right);
    right.connect(&left);
    let restart = Instant::now();
    left.net.restore().await.unwrap();
    right.net.restore().await.unwrap();
    converge(&[&left, &right], profile, initial + events.len() as u64).await;
    let restart_ms = restart.elapsed().as_millis();
    println!("offline batches recovered without hub in {restart_ms} ms");
    let durations = measure([&left, &right], profile, &mut events).await;
    let expected = initial + events.len() as u64;
    converge(&[&left, &right], profile, expected).await;
    left.ready(profile, 2);
    right.ready(profile, 2);
    left.close().await;
    right.close().await;
    let [hub, left, right] =
        std::array::from_fn(|index| Node::open(&roots[index], addresses[index]));
    for (node, id) in [&hub, &left, &right].into_iter().zip(identities) {
        assert!(node.host.device_id == id);
    }
    left.connect(&hub);
    right.connect(&hub);
    left.net.restore().await.unwrap();
    right.net.restore().await.unwrap();
    let rejoin_ms = converge(&[&hub, &left, &right], profile, expected).await;
    for node in [&left, &right, &hub] {
        node.ready(profile, 2);
        read_back(&node, profile, &events);
    }
    for node in [left, right, hub] {
        node.close().await;
    }
    scratch.close().unwrap();
    let summary = durations.each_ref().map(|samples| {
        let mut values = samples.clone();
        assert_eq!(values.len(), SAMPLES);
        values.sort_unstable();
        json!({"count": values.len(), "p50": values[SAMPLES.div_ceil(2) - 1],
            "p95": values[(SAMPLES * 95).div_ceil(100) - 1], "max": values.last()})
    });
    println!(
        "{}",
        json!({
            "schema": 2, "transport": "in-process TLS", "backfill_ms": backfill_ms,
            "samples_ms": durations, "direct_p95_budget_ms": DIRECT_P95_BUDGET_MS,
            "without_hub_restore_ms": restart_ms, "rejoin_ms": rejoin_ms, "direct_ms": summary,
            "poll_ms": OBSERVE.as_millis(), "initial_events": initial, "new_events": events.len(),
            "verified_reopened_hosts": 3, "temporary_copy_removed": true,
        })
    );
    assert!(
        summary
            .iter()
            .all(|direction| direction["p95"].as_u64().unwrap() < DIRECT_P95_BUDGET_MS)
    );
}
