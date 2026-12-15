use super::super::{connection_store, membership_store, network_store};
use super::*;
use sha2::{Digest, Sha256};

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PeerRouteAction {
    Prefer,
    Remove,
}

pub(super) fn revision(
    runtime: Uuid,
    pairing: PairingVersion,
    route: &Route,
) -> Result<String, HostError> {
    let binding = serde_json::to_vec(&(
        runtime,
        route.profile,
        route.device,
        pairing.local_generation,
        pairing.local_claim,
        pairing.remote_generation,
        pairing.remote_claim,
        &route.endpoints,
    ))?;
    Ok(format!("{:x}", Sha256::digest(binding)))
}

impl PeerNetwork {
    pub fn cancel_sync(
        &self,
        profile: ProfileId,
        device: DeviceId,
        attempt_id: Uuid,
    ) -> Result<bool, HostError> {
        let shared = self.shared.lock().map_err(|_| HostError::StatePoisoned)?;
        let Some(cancel) = shared
            .progress
            .get(&(profile, device))
            .filter(|progress| progress.busy_id == Some(attempt_id))
            .and_then(|progress| progress.attempt_cancel.as_ref())
        else {
            return Ok(false);
        };
        if cancel.is_cancelled() {
            return Ok(false);
        }
        cancel.cancel();
        Ok(true)
    }

    pub fn set_route_preference(
        &self,
        profile: ProfileId,
        device: DeviceId,
        member_generation: u64,
        address: SocketAddr,
        action: PeerRouteAction,
        expected_revision: &str,
    ) -> Result<(), HostError> {
        if device == self.host.device_id {
            return Err(HostError::InvalidRequest);
        }
        let mut state = self.host.active_state()?;
        self.host.owner(&self.owner)?;
        let resources = state.resources.as_mut().ok_or(HostError::Stopped)?;
        let tx = membership_store::transaction(&mut resources.persistence.auth)?;
        let ready = |peer| {
            membership_store::member(&tx, profile, peer)?
                .filter(|member| !member.record.revoked && member.record.state == PeerJoinState::Ready)
                .ok_or(HostError::PeerMemberGenerationStale)
        };
        let local = ready(self.host.device_id)?;
        let peer = ready(device)?;
        let pairing = PairingVersion::from_members(&local, &peer);
        let mut route = network_store::routes(&tx)?
            .into_iter()
            .find(|route| route.profile == profile && route.device == device)
            .ok_or(HostError::PeerRouteMissing)?;
        if pairing.remote_generation != member_generation
            || revision(self.host.runtime_id, pairing, &route)? != expected_revision
        {
            return Err(HostError::PeerMemberGenerationStale);
        }
        let index = route.endpoints.iter().position(|saved| *saved == address)
            .ok_or(HostError::PeerRouteMissing)?;
        match action {
            PeerRouteAction::Prefer => route.endpoints[..=index].rotate_right(1),
            PeerRouteAction::Remove if route.endpoints.len() > 1 => {
                route.endpoints.remove(index);
            }
            PeerRouteAction::Remove => return Err(HostError::InvalidRequest),
        }
        let mut shared = self.shared.lock().map_err(|_| HostError::StatePoisoned)?;
        let key = (profile, device);
        if shared.progress.get(&key).is_some_and(|progress| progress.busy) {
            return Err(HostError::PeerBusy);
        }
        network_store::save_route(&tx, &route)?;
        connection_store::reconcile_current_topology_in_tx(
            &tx,
            self.host.device_id,
            self.host.clock.sample()?.wall_ms,
        )?;
        tx.commit().map_err(|_| HostError::PeerSyncUnavailable)?;
        if let Some(progress) = shared.progress.get_mut(&key) {
            progress.retry = None;
            progress.retry_hint = None;
        }
        Ok(())
    }
}
