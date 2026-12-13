use exomind_core::{DeviceId, ProfileId, Receipt};
use std::time::Duration;
use tokio::sync::broadcast::{self, error::RecvError, error::TryRecvError};
use tokio::time::{Instant, sleep_until};

const CAPACITY: usize = 64;
const COALESCE: Duration = Duration::from_millis(100);

#[derive(Clone, Copy)]
struct Change {
    profile: ProfileId,
    recipients: Recipients,
}

#[derive(Clone, Copy)]
enum Recipients {
    All,
    Except(DeviceId),
    Only(DeviceId),
}

pub(super) struct HistoryWake(broadcast::Sender<Change>);

impl Default for HistoryWake {
    fn default() -> Self {
        Self(broadcast::channel(CAPACITY).0)
    }
}

impl HistoryWake {
    pub(super) fn subscribe(&self) -> Subscription {
        Subscription {
            changes: self.0.subscribe(),
            first: None,
        }
    }

    pub(super) fn imported(&self, profile: ProfileId, carrier: DeviceId) {
        let _ = self.0.send(Change {
            profile,
            recipients: Recipients::Except(carrier),
        });
    }

    pub(super) fn recheck(&self, profile: ProfileId, peer: DeviceId) {
        let _ = self.0.send(Change {
            profile,
            recipients: Recipients::Only(peer),
        });
    }
}

impl super::Runtime {
    pub(crate) fn committed(&self, receipt: &Receipt) {
        if !receipt.replayed {
            let _ = self.history.0.send(Change {
                profile: receipt.profile_id,
                recipients: Recipients::All,
            });
        }
    }
}

pub(super) struct Batch(Vec<Change>);

impl Batch {
    pub(super) fn needs_check(&self, profile: ProfileId, peer: DeviceId) -> bool {
        self.0.iter().any(|change| {
            change.profile == profile
                && match change.recipients {
                    Recipients::All => true,
                    Recipients::Except(carrier) => carrier != peer,
                    Recipients::Only(target) => target == peer,
                }
        })
    }
}

pub(super) struct Subscription {
    changes: broadcast::Receiver<Change>,
    first: Option<(Change, Instant)>,
}

impl Subscription {
    pub(super) async fn next(&mut self) -> Option<Batch> {
        while self.first.is_none() {
            match self.changes.recv().await {
                Ok(change) => self.first = Some((change, Instant::now() + COALESCE)),
                Err(RecvError::Lagged(_)) => continue,
                Err(RecvError::Closed) => return None,
            }
        }
        let (first, due) = self.first?;
        sleep_until(due).await;
        self.first = None;
        let mut batch = Batch(vec![first]);
        for _ in 1..CAPACITY {
            match self.changes.try_recv() {
                Ok(change) => batch.0.push(change),
                Err(TryRecvError::Lagged(_)) => continue,
                Err(TryRecvError::Closed | TryRecvError::Empty) => break,
            }
        }
        Some(batch)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::peers::Runtime;
    use exomind_core::{CommandId, Durability, EventId};

    #[tokio::test]
    async fn coalesces_commits_and_does_not_lose_the_first_wake_when_select_is_cancelled() {
        let runtime = Runtime::default();
        let mut subscription = runtime.history.subscribe();
        let mut receipt = Receipt {
            command_id: CommandId::new(),
            event_id: EventId::new(),
            profile_id: ProfileId::new(),
            event_digest: "0".repeat(64),
            local_seq: 1,
            replayed: true,
            durability: Durability::LocalCommitted,
        };
        runtime.committed(&receipt);
        assert!(subscription.changes.is_empty());
        receipt.replayed = false;
        runtime.committed(&receipt);
        tokio::select! {
            biased;
            _ = subscription.next() => panic!("expected coalescing window"),
            _ = std::future::ready(()) => {}
        }
        let first = receipt.profile_id;
        receipt.profile_id = ProfileId::new();
        runtime.committed(&receipt);
        runtime.committed(&receipt);
        let batch = tokio::time::timeout(Duration::from_secs(2), subscription.next())
            .await
            .unwrap()
            .unwrap();
        let peer = DeviceId::new();
        assert!(batch.needs_check(first, peer));
        assert!(batch.needs_check(receipt.profile_id, peer));
        assert!(!batch.needs_check(ProfileId::new(), peer));
        assert!(subscription.changes.is_empty());
    }

    #[test]
    fn relay_skips_only_a_single_known_carrier() {
        let profile = ProfileId::new();
        let source = DeviceId::new();
        let other = DeviceId::new();
        let change = Change {
            profile,
            recipients: Recipients::Except(source),
        };
        let mut batch = Batch(vec![change, change]);
        assert!(!batch.needs_check(profile, source));
        assert!(batch.needs_check(profile, other));
        batch.0.push(Change {
            profile,
            recipients: Recipients::Except(other),
        });
        assert!(batch.needs_check(profile, source));
        assert!(batch.needs_check(profile, other));
    }

    #[tokio::test]
    async fn lagged_consumer_keeps_the_latest_hint_and_a_new_worker_has_no_old_queue() {
        let wake = HistoryWake::default();
        let source = DeviceId::new();
        let other = DeviceId::new();
        let profile = ProfileId::new();
        let mut consumer = wake.subscribe();
        for _ in 0..CAPACITY * 3 {
            wake.imported(profile, source);
        }
        wake.recheck(profile, source);
        let batch = tokio::time::timeout(Duration::from_secs(2), consumer.next())
            .await
            .unwrap()
            .unwrap();
        assert!(batch.0.len() <= CAPACITY);
        assert!(batch.needs_check(profile, source));
        assert!(batch.needs_check(profile, other));
        drop(consumer);
        wake.imported(profile, other);
        assert!(wake.subscribe().changes.is_empty());
    }
}
