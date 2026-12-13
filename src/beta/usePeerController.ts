import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { resolveBuildHash } from '@/config/version-build-info';
import { betaAppVersion } from './app-identity';
import { errorMessage } from './drafts';
import { diagnosticErrorCode, redactedExchange, redactedSyncAttempt } from './peer-diagnostics';
import { BetaPeerJoinError } from './peers-client';
import type { BetaNearbyCandidate, BetaPairingRepair, BetaPeer, BetaPeersClient, BetaPeerStatus, BetaReceivedInvitation } from './peers-client';

export type PeerContext = {
  peers: BetaPeersClient;
  profileId: string;
  profileName: string;
  runtimeId: string;
  deviceId: string;
  observing: boolean;
  onEventsChanged?: (profileId: string) => void;
  copyText: (value: string) => Promise<void>;
};

export type ManualSyncRequest = {
  relation: string;
  startedAt: number;
  elapsedMs?: number;
  outcome?: 'returned' | 'failed';
  error?: string;
  code?: string | null;
};

export function peerKey(peer: BetaPeer) {
  return `${peer.device_id}:${peer.member_generation}:${peer.fingerprint_sha256}`;
}

export type PeerLife = {
  active: boolean;
  requests: Record<string, ManualSyncRequest>;
  members: Map<string, BetaPeer>;
  mutations: Set<string>;
  checkedMembers?: string;
};

const POLL_MS = 2_000;
const STALE_MS = POLL_MS * 3;

function orderedPeers(previous: Map<string, BetaPeer>, incoming: BetaPeer[]) {
  const current = new Map(incoming.map(peer => [peer.device_id, peer]));
  const ordered = new Map<string, BetaPeer>();
  for (const id of previous.keys()) {
    const member = current.get(id);
    if (member) ordered.set(id, member);
  }
  for (const [id, member] of current) ordered.set(id, member);
  return ordered;
}

export function usePeerController(context: PeerContext) {
  const { peers, profileId, deviceId, runtimeId, observing, onEventsChanged } = context;
  const scope = useMemo(() => ({ peers, profileId, runtimeId, deviceId }), [peers, profileId, runtimeId, deviceId]);
  const lifecycle = useRef<PeerLife | null>(null);
  const observedSync = useRef('');
  const eventsChanged = useRef(onEventsChanged);
  eventsChanged.current = onEventsChanged;
  const [status, setStatus] = useState<BetaPeerStatus | null>(null);
  const [statusReadAt, setStatusReadAt] = useState<number | null>(null);
  const [statusError, setStatusError] = useState('');
  const [stale, setStale] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [networkBusy, setNetworkBusy] = useState(false);
  const [networkError, setNetworkError] = useState('');
  const [networkNotice, setNetworkNotice] = useState('');
  const [networkEnabled, setNetworkEnabled] = useState<boolean | null>(null);
  const [networkEnabledError, setNetworkEnabledError] = useState('');
  const [nearby, setNearby] = useState<BetaNearbyCandidate[]>([]);
  const [nearbyError, setNearbyError] = useState('');
  const [received, setReceived] = useState<BetaReceivedInvitation[]>([]);
  const [receivedError, setReceivedError] = useState('');
  const [repairs, setRepairs] = useState<BetaPairingRepair[]>([]);
  const [repairsError, setRepairsError] = useState('');
  const [syncRequests, setSyncRequests] = useState<Record<string, ManualSyncRequest>>({});
  const [controls, setControls] = useState<Record<string, { busy: boolean; message: string; failed: boolean }>>({});
  const reads = useRef({ status: 0, nearby: 0, received: 0, network: 0, repairs: 0 });
  const isCurrent = (owner: PeerLife) => owner.active && lifecycle.current === owner;

  useLayoutEffect(() => {
    const owner: PeerLife = { active: true, requests: {}, members: new Map(), mutations: new Set() };
    lifecycle.current = owner;
    observedSync.current = '';
    setStatus(null);
    setStatusReadAt(null);
    setStatusError('');
    setSyncRequests({});
    setControls({});
    setNetworkBusy(false);
    setNetworkError('');
    setNetworkNotice('');
    setNetworkEnabled(null);
    setNetworkEnabledError('');
    setNearby([]);
    setNearbyError('');
    setReceived([]);
    setReceivedError('');
    setRepairs([]);
    setRepairsError('');
    setRefreshing(false);
    return () => { owner.active = false; };
  }, [scope]);

  async function read<Key extends keyof typeof reads.current, Value>(
    owner: PeerLife, key: Key, load: () => Promise<Value>,
    accept: (value: Value) => void, fail: (failure: unknown) => void,
  ) {
    if (!isCurrent(owner)) return;
    const sequence = ++reads.current[key];
    const current = () => isCurrent(owner) && reads.current[key] === sequence;
    try {
      const result = await load();
      if (current()) accept(result);
    } catch (failure) {
      if (current()) fail(failure);
    }
  }

  function refreshNearby(owner: PeerLife) {
    return read(owner, 'nearby', () => peers.nearbyCandidates(), result => {
      setNearby(result);
      setNearbyError('');
    }, failure => setNearbyError(errorMessage(failure)));
  }

  async function refreshReceived(owner: PeerLife) {
    if (!peers.receivedInvitations) return;
    await read(owner, 'received', () => peers.receivedInvitations!(), result => {
      setReceived(result);
      setReceivedError('');
    }, failure => {
      setReceived([]);
      setReceivedError(failure instanceof BetaPeerJoinError ? '' : errorMessage(failure));
    });
  }

  function refreshNetworkEnabled(owner: PeerLife) {
    return read(owner, 'network', () => peers.networkEnabled(), enabled => {
      setNetworkEnabled(enabled);
      setNetworkEnabledError('');
    }, failure => setNetworkEnabledError(errorMessage(failure)));
  }

  async function refreshRepairs(owner: PeerLife) {
    if (!profileId || !peers.pairingCheck) return;
    await read(owner, 'repairs', () => peers.pairingCheck!(profileId), found => {
      setRepairs(found);
      setRepairsError('');
    }, failure => {
      setRepairs([]);
      setRepairsError(errorMessage(failure));
    });
  }

  async function refresh(owner: PeerLife, forceCheck = true) {
    if (!profileId) return;
    await read(owner, 'status', () => peers.status(profileId), result => {
      if (result.device_id !== deviceId || result.runtime_id !== runtimeId || result.profile_id !== profileId) {
        throw new Error('本机服务或档案已切换，请重新连接后查看同步状态');
      }
      const members = orderedPeers(owner.members, result.peers);
      for (const [id, request] of Object.entries(owner.requests)) {
        const peer = members.get(id);
        if (!result.network_enabled || peer?.member_state !== 'ready' || peerKey(peer) !== request.relation) {
          delete owner.requests[id];
        }
      }
      owner.members = members;
      setSyncRequests({ ...owner.requests });
      setStatus({ ...result, peers: [...members.values()] });
      setStatusReadAt(Date.now());
      setStatusError('');
      setStale(false);
      const confirmed = result.peers.filter(peer => peer.last_sync_at_ms !== null
        && (peer.event_sync === 'complete' || (peer.last_exchange?.received_facts ?? 0) > 0))
        .map(peer => `${peer.device_id}:${peer.last_sync_at_ms}`).sort().join('|');
      if (confirmed && confirmed !== observedSync.current) eventsChanged.current?.(profileId);
      observedSync.current = confirmed;
      const membership = [...members.values()].map(peer =>
        [peerKey(peer), peer.member_state, peer.member_issue, peer.pending_revision].join(':')).join('|');
      if (forceCheck || membership !== owner.checkedMembers) {
        owner.checkedMembers = membership;
        void refreshRepairs(owner);
      }
    }, failure => setStatusError(errorMessage(failure)));
  }

  useEffect(() => {
    if (!observing || statusReadAt === null) return;
    const expiry = setTimeout(() => setStale(true), Math.max(0, statusReadAt + STALE_MS - Date.now()));
    return () => clearTimeout(expiry);
  }, [statusReadAt, observing]);

  useEffect(() => {
    const owner = lifecycle.current;
    if (!observing || !owner) return;
    owner.checkedMembers = undefined;
    const pending = new Set<keyof typeof reads.current>();
    function poll() {
      if (!owner || !isCurrent(owner)) return;
      const queries = { status: (life: PeerLife) => refresh(life, false), nearby: refreshNearby, received: refreshReceived, network: refreshNetworkEnabled };
      for (const key of Object.keys(queries) as Array<keyof typeof queries>) {
        if (pending.has(key)) continue;
        pending.add(key);
        void queries[key](owner).finally(() => pending.delete(key));
      }
    }
    poll();
    const timer = setInterval(poll, POLL_MS);
    return () => {
      clearInterval(timer);
      setStale(true);
      for (const key of Object.keys(reads.current) as Array<keyof typeof reads.current>) reads.current[key]++;
    };
  }, [scope, observing]);

  async function refreshStatus() {
    const owner = lifecycle.current;
    if (!owner || refreshing) return;
    setRefreshing(true);
    try { await refresh(owner); }
    finally { if (isCurrent(owner)) setRefreshing(false); }
  }

  async function setNetwork(enabled: boolean) {
    const owner = lifecycle.current;
    if (!owner || networkBusy) return;
    setNetworkBusy(true);
    setNetworkError('');
    setNetworkNotice('');
    try {
      await peers.setEnabled(enabled);
      if (!isCurrent(owner)) return;
      if (!enabled) {
        reads.current.nearby++;
        setNearby([]);
        owner.requests = {};
        setSyncRequests({});
      }
      await Promise.all([refresh(owner), refreshNetworkEnabled(owner)]);
      if (!profileId && isCurrent(owner)) {
        setNetworkNotice(enabled ? '设备同步与附近发现已开启；这不会授权其他设备。' : '设备同步与附近发现已关闭。');
      }
      if (enabled && isCurrent(owner)) void refreshNearby(owner);
    } catch (failure) {
      if (isCurrent(owner)) setNetworkError(errorMessage(failure));
    } finally {
      if (isCurrent(owner)) setNetworkBusy(false);
    }
  }

  const historical = !observing || stale || !!statusError;
  function syncRequestFor(peer: BetaPeer) {
    const request = syncRequests[peer.device_id];
    return request?.relation === peerKey(peer) ? request : null;
  }

  function syncBlocked(peer: BetaPeer) {
    if (historical) return '需要先重读设备状态';
    if (!status?.network_enabled) return '设备同步已暂停';
    if (networkBusy) return '正在切换本机同步';
    if (peer.member_state !== 'ready' || peer.member_issue) return '请先核对配对状态';
    if (controls[peerKey(peer)]?.busy) return '正在处理这台设备';
    if (peer.connection_state === 'connecting' || peer.connection_state === 'syncing'
      || peer.last_outbound_attempt?.outcome === 'running') return '这台设备正在同步';
    const request = syncRequestFor(peer);
    return request && !request.outcome ? '同步请求处理中' : '';
  }

  async function requestSync(peer: BetaPeer, address?: string) {
    const owner = lifecycle.current;
    const id = peer.device_id;
    if (!owner || !isCurrent(owner) || syncBlocked(peer) || owner.members.get(id) !== peer) return;
    if (address !== undefined && !status?.supports_address_sync) return;
    if (owner.requests[id] && !owner.requests[id].outcome) return;
    const request: ManualSyncRequest = { relation: peerKey(peer), startedAt: Date.now() };
    owner.requests[id] = request;
    setSyncRequests({ ...owner.requests });
    const startTick = performance.now();
    let result: ManualSyncRequest;
    try {
      if (address !== undefined) await peers.sync(profileId, id, address);
      else await peers.sync(profileId, id);
      result = { ...request, outcome: 'returned' };
    } catch (failure) {
      result = { ...request, outcome: 'failed', error: errorMessage(failure), code: diagnosticErrorCode(failure) };
    }
    if (!isCurrent(owner) || owner.requests[id] !== request) return;
    owner.requests[id] = { ...result, elapsedMs: Math.round(performance.now() - startTick) };
    setSyncRequests({ ...owner.requests });
    await refresh(owner);
  }

  async function changePeer(peer: BetaPeer, pending: string, action: () => Promise<string>) {
    const owner = lifecycle.current;
    const key = peerKey(peer);
    if (!owner || !isCurrent(owner) || owner.mutations.has(key) || historical) return;
    const member = owner.members.get(peer.device_id);
    if (!member || peerKey(member) !== key) return;
    owner.mutations.add(key);
    const update = (message: string, busy = false, failed = false) => {
      if (isCurrent(owner)) setControls(current => ({ ...current, [key]: { message, busy, failed } }));
    };
    update(pending, true);
    try {
      const message = await action();
      if (isCurrent(owner)) await refresh(owner);
      update(message);
    } catch (failure) {
      update(errorMessage(failure), false, true);
      if (isCurrent(owner)) await refresh(owner);
    } finally {
      owner.mutations.delete(key);
    }
  }

  function cancelSync(peer: BetaPeer) {
    const attempt = peer.last_outbound_attempt;
    const cancel = peers.cancelSync;
    const id = attempt?.attempt_id;
    if (!cancel || !id || attempt.outcome !== 'running') return;
    void changePeer(peer, '正在请求停止本次同步…', async () => {
      const accepted = await cancel.call(peers, profileId, peer.device_id, id);
      return accepted ? '已请求停止这次同步，已提交的记录保留。' : '这次尝试已结束或已更换，请核对最新状态。';
    });
  }

  function updateRoute(peer: BetaPeer, address: string, action: 'prefer' | 'remove') {
    const revision = peer.route_revision;
    if (!peers.setRoutePreference || !revision || !peer.endpoints.includes(address) || syncBlocked(peer)) return;
    void changePeer(peer, '正在保存地址选择…', async () => {
      await peers.setRoutePreference!(profileId, peer.device_id, peer.member_generation, address, action, revision);
      return action === 'prefer' ? '已提交首选地址，请核对候选顺序。' : '已提交移除地址，请核对候选列表。';
    });
  }

  function syncDiagnostic(peer: BetaPeer) {
    const request = syncRequestFor(peer);
    const build = resolveBuildHash(import.meta.env.VITE_BUILD_HASH);
    return JSON.stringify({
      version: 2,
      exporter: { app_version: betaAppVersion, build: build === 'dev' ? null : build },
      observed_at_ms: statusReadAt, status_stale: historical,
      network_enabled: status?.network_enabled ?? null,
      membership: peer.member_state, member_issue: diagnosticErrorCode(peer.member_issue),
      phase: peer.connection_state, last_error_code: diagnosticErrorCode(peer.last_error_code),
      saved_address_count: peer.endpoints.length,
      records: peer.event_sync, originals: peer.originals_sync, history_gap_count: peer.history_gaps?.length ?? null,
      source_confirmations: peer.source_confirmations?.map(({ held_seq, confirmed_seq }) => ({ held_seq, confirmed_seq })) ?? null,
      last_confirmed_at_ms: peer.last_sync_at_ms,
      last_exchange: redactedExchange(peer.last_exchange),
      join_evidence: peer.join_evidence ?? null,
      last_outbound_attempt: redactedSyncAttempt(peer.last_outbound_attempt),
      last_manual_attempt: redactedSyncAttempt(peer.last_manual_attempt),
      manual_request: request && { started_at_ms: request.startedAt, elapsed_ms: request.elapsedMs ?? null,
        result: request.outcome ?? 'pending', error_code: request.code ?? null },
    }, null, 2);
  }

  return {
    ...context, lifecycle, scope, isCurrent, status, statusReadAt, statusError, historical, refreshing,
    networkEnabled, networkEnabledError, networkBusy, networkError, networkNotice, setNetwork, refreshNetworkEnabled,
    nearby, nearbyError, refreshNearby, received, receivedError, refreshReceived, repairs, repairsError,
    refresh, refreshStatus, syncRequestFor, syncBlocked, requestSync, cancelSync, updateRoute, controls, syncDiagnostic,
  };
}

export type PeerController = ReturnType<typeof usePeerController>;
