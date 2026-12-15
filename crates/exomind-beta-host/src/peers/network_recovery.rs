use super::*;

#[derive(Clone, Copy, Default)]
pub(super) struct Activity {
    background: bool,
    low_power: bool,
    pub(super) resume: u64,
}

impl Activity {
    pub(super) fn period(self) -> Duration {
        Duration::from_secs(if self.background && self.low_power { 20 } else { 2 })
    }
}

impl PeerNetwork {
    pub fn set_activity(&self, background: bool, low_power: bool) {
        self.activity.send_if_modified(|activity| {
            if activity.background == background && activity.low_power == low_power {
                return false;
            }
            if activity.background && !background {
                activity.resume = activity.resume.wrapping_add(1);
            }
            activity.background = background;
            activity.low_power = low_power;
            true
        });
    }

    pub fn resume_activity(&self) {
        self.activity.send_if_modified(|activity| {
            if !activity.background {
                return false;
            }
            activity.background = false;
            activity.resume = activity.resume.wrapping_add(1);
            true
        });
    }
}

impl Progress {
    pub(super) fn observe_route_result(&mut self, result: &Result<Option<PeerSyncResult>, HostError>) {
        let Some(attempt) = &self.last_outbound_attempt else { return };
        if !matches!(result, Err(HostError::PeerConnectionLost | HostError::PeerTimeout | HostError::PeerTransportUnavailable)) {
            self.retry_hint = None;
        }
        if !attempt.manual || attempt.endpoint_count != 1 {
            return;
        }
        self.retry_hint = None;
        if let [endpoint] = attempt.endpoints.as_slice()
            && endpoint.authenticated
            && matches!(endpoint.stage, SyncStage::Sync)
            && matches!(result, Err(HostError::PeerConnectionLost | HostError::PeerTimeout))
            && is_shareable_endpoint(endpoint.address)
        {
            self.retry_hint = Some((endpoint.address, Instant::now() + Duration::from_secs(300)));
        }
    }
}

impl Worker {
    pub(super) fn prepare_foreground(&self, generation: u64) {
        if let Ok(mut state) = self.shared.lock()
            && state.generation == generation
        {
            for progress in state.progress.values_mut() {
                if progress.busy {
                    progress.history_pending = true;
                } else if progress.error.is_some() {
                    progress.retry = None;
                }
                progress.reset_probe();
            }
        }
    }

    pub(super) fn retry_hints(&self) -> Result<HashMap<(ProfileId, DeviceId), SocketAddr>, HostError> {
        let hints = {
            let state = self.shared.lock().map_err(|_| HostError::StatePoisoned)?;
            let now = Instant::now();
            state.progress.iter().filter_map(|(key, progress)| {
                let (address, expires) = progress.retry_hint?;
                (now < expires).then_some((*key, progress.pairing?, address))
            }).collect::<Vec<_>>()
        };
        let mut current = HashMap::new();
        for (key, pairing, address) in hints {
            if self.sync_members(key).is_ok_and(|(_, active)| active == pairing) {
                current.insert(key, address);
            }
        }
        Ok(current)
    }

    pub(super) fn prioritize_known_endpoints(
        &self,
        regular: Vec<SocketAddr>,
        skipped: usize,
    ) -> Result<(Vec<SocketAddr>, usize), HostError> {
        let hosts: HashSet<_> = regular.iter().map(SocketAddr::ip).collect();
        let mut known = self.retry_hints()?.into_values().collect::<Vec<_>>();
        let ready: HashSet<_> = self.memberships()?.into_iter()
            .filter(|member| !member.revoked && member.state == PeerJoinState::Ready)
            .map(|member| (member.profile_id, member.device_id)).collect();
        for route in self.host.peer_routes(&self.owner)? {
            if ready.contains(&(route.profile, route.device)) {
                known.extend(route.endpoints);
            }
        }
        known.retain(|address| hosts.contains(&address.ip()) && is_shareable_endpoint(*address));
        known.sort_unstable();
        known.dedup();
        let preferred: HashSet<_> = known.iter().copied().collect();
        known.extend(regular.into_iter().filter(|address| !preferred.contains(address)));
        let overflow = known.len().saturating_sub(MAX_SCAN_HOSTS);
        known.truncate(MAX_SCAN_HOSTS);
        Ok((known, skipped.saturating_add(overflow)))
    }
}
