/** In-memory sync federation for the Web demo and its tests.
 *
 * Nothing here touches a real Host, a real profile, or a real socket. It is a
 * faithful model of the contracts that matter for interaction:
 *
 *  - devices discover and pair with explicit stages (scan → discovered →
 *    reachable → authorized → member → route → sync → ready)
 *  - a pairing is a two-sided membership record, and `ready` needs both sides
 *  - revocation and deletion are DIFFERENT operations, mirroring
 *    `revoke_peer_member` (marks `revoked`, keeps the row) versus a real
 *    `DELETE`. The current Rust host only has the former, and `local_member`
 *    refuses any member whose `revoked` flag is set or whose state is not
 *    `Ready`, which is why "delete the pairing" is impossible today.
 *
 * The model keeps the defect visible on purpose: `revokeMember` leaves the
 * record behind so a later `pair` collides with it. `deleteMember` removes
 * the record and is the path the demo exposes.
 *
 * All state is in memory. Reloading the page resets everything.
 */

export type DeviceId = string;

/** `prospective` is a discovered-but-not-paired candidate, not a membership. */
export type MemberState = 'prospective' | 'pending' | 'ready' | 'revoked';

/** Every stage the UI must be able to show independently. */
export type SyncPhase =
  | 'scan'
  | 'discovered'
  | 'reachable'
  | 'authorized'
  | 'member'
  | 'route'
  | 'sync'
  | 'ready';

export const SYNC_PHASES: readonly SyncPhase[] = [
  'scan', 'discovered', 'reachable', 'authorized', 'member', 'route', 'sync', 'ready',
];

export const PHASE_LABEL: Record<SyncPhase, string> = {
  scan: '扫描',
  discovered: '发现',
  reachable: '可达',
  authorized: '授权',
  member: '成员',
  route: '路由',
  sync: '同步',
  ready: '就绪',
};

/** Failure categories, matching the codes the address layer is meant to emit. */
export type FailureCode =
  | 'unreachable'
  | 'no_listener'
  | 'identity_mismatch'
  | 'timeout'
  | 'invalid_address'
  | 'disconnected';

export const FAILURE_LABEL: Record<FailureCode, string> = {
  unreachable: '无法连接（TCP 不可达）',
  no_listener: '连上了但无人应答',
  identity_mismatch: '身份指纹不匹配',
  timeout: '连接超时',
  invalid_address: '地址格式不接受',
  disconnected: '连接中途断开',
};

/** Which stage a failure belongs to. The UI hangs the failure there. */
export const FAILURE_PHASE: Record<FailureCode, SyncPhase> = {
  unreachable: 'reachable',
  no_listener: 'reachable',
  identity_mismatch: 'authorized',
  timeout: 'reachable',
  invalid_address: 'scan',
  disconnected: 'sync',
};

export type PhaseStatus = 'not_started' | 'running' | 'ok' | 'failed' | 'skipped';

export interface PhaseEntry {
  phase: SyncPhase;
  status: PhaseStatus;
  at: number | null;
  detail: string;
  failure: FailureCode | null;
}

export type AddressSource = 'announce' | 'scan' | 'manual' | 'introduced';

export const ADDRESS_SOURCE_LABEL: Record<AddressSource, string> = {
  announce: '公告',
  scan: '扫描',
  manual: '手填',
  introduced: '对方介绍',
};

export interface CandidateAddress {
  address: string;
  source: AddressSource;
  lastProbe: { ok: boolean; failure: FailureCode | null; at: number } | null;
}

/** One side's view of the other device. */
export interface MemberRecord {
  deviceId: DeviceId;
  alias: string;
  fingerprint: string;
  state: MemberState;
  generation: number;
  /** True once the local side has explicitly deleted the record. */
  deleted: boolean;
  phases: PhaseEntry[];
  addresses: CandidateAddress[];
  lastSyncAt: number | null;
  events: number;
}

export interface Device {
  id: DeviceId;
  alias: string;
  fingerprint: string;
  /** Addresses this device believes it can be reached at. */
  addresses: string[];
  members: Map<DeviceId, MemberRecord>;
}

export interface PeerView {
  device_id: string;
  fingerprint_sha256: string;
  effective_alias: string;
  member_state: MemberState;
  generation: number;
  phases: PhaseEntry[];
  addresses: CandidateAddress[];
  last_sync_at_ms: number | null;
  has_record: boolean;
}

export interface DeviceView {
  device_id: string;
  alias: string;
  fingerprint: string;
  addresses: string[];
  members: PeerView[];
}

export interface SyncResult {
  ok: boolean;
  failure: FailureCode | null;
  events: number;
}

export class FederationError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = 'FederationError';
  }
}

export interface InjectionRule {
  /** Applied to the next operation of this kind, then cleared. */
  appliesTo: 'discover' | 'pair' | 'accept' | 'sync';
  failure: FailureCode;
}

export class MockPeersFederation {
  readonly devices = new Map<DeviceId, Device>();
  private injections: InjectionRule[] = [];
  private clock = 1_700_000_000_000;

  /** Deterministic clock: every state change advances it a little. */
  private tick(): number {
    this.clock += 1_000;
    return this.clock;
  }

  now(): number {
    return this.clock;
  }

  addDevice(id: DeviceId, alias: string, addresses: string[]): Device {
    const device: Device = {
      id, alias, fingerprint: fingerprintOf(id), addresses, members: new Map(),
    };
    this.devices.set(id, device);
    return device;
  }

  inject(rule: InjectionRule): void {
    this.injections.push(rule);
  }

  clearInjections(): void {
    this.injections = [];
  }

  private consume(op: InjectionRule['appliesTo']): FailureCode | null {
    const index = this.injections.findIndex(rule => rule.appliesTo === op);
    if (index < 0) return null;
    const [rule] = this.injections.splice(index, 1);
    return rule.failure;
  }

  private device(id: DeviceId): Device {
    const device = this.devices.get(id);
    if (!device) throw new FederationError('unknown_device', `未知设备 ${id}`);
    return device;
  }

  /** Discovery is symmetric: each side learns the other's addresses. */
  discover(a: DeviceId, b: DeviceId): void {
    const failure = this.consume('discover');
    const left = this.device(a), right = this.device(b);
    if (failure) {
      this.failPhase(left, b, 'discovered', failure);
      this.failPhase(right, a, 'discovered', failure);
      return;
    }
    this.observe(left, right);
    this.observe(right, left);
  }

  private observe(observer: Device, seen: Device): void {
    let record = observer.members.get(seen.id);
    if (!record) {
      record = newMember(seen);
      // Discovery only establishes a candidate. The membership record is
      // still created by a pairing; `prospective` means "known, not paired".
      record.state = 'prospective';
      observer.members.set(seen.id, record);
    }
    const at = this.tick();
    setPhase(record, 'scan', 'ok', at, '扫描到候选');
    setPhase(record, 'discovered', 'ok', at, `来自 ${seen.alias} 的公告`);
    mergeAddresses(record, seen.addresses, 'announce');
    setPhase(record, 'reachable', 'not_started', null, '待探测');
  }

  /** Probe one candidate address; affects only that row. */
  probe(profile: DeviceId, peer: DeviceId, address: string): { ok: boolean; failure: FailureCode | null } {
    const record = this.requireRecord(profile, peer);
    const target = record.addresses.find(item => item.address === address);
    if (!target) throw new FederationError('unknown_address', '地址不在候选集');
    const at = this.tick();
    const failure = this.addressFailure(peer, address);
    target.lastProbe = { ok: failure === null, failure, at };
    if (failure === null) {
      setPhase(record, 'reachable', 'ok', at, `${address} 可达`);
    } else {
      setPhase(record, 'reachable', 'failed', at, `${address} ${FAILURE_LABEL[failure]}`, failure);
    }
    return { ok: failure === null, failure };
  }

  private addressFailure(peer: DeviceId, address: string): FailureCode | null {
    const device = this.devices.get(peer);
    if (!device) return 'unreachable';
    return device.addresses.includes(address) ? null : 'unreachable';
  }

  /** A initiates a pairing; B receives a pending claim. */
  pair(a: DeviceId, b: DeviceId): void {
    const failure = this.consume('pair');
    const left = this.device(a);
    const right = this.device(b);
    if (failure) {
      this.failPhase(left, b, FAILURE_PHASE[failure], failure);
      return;
    }
    if (!left.members.has(b)) this.observe(left, right);
    const leftRecord = this.requireRecord(a, b);
    const reachable = leftRecord.addresses.find(item => item.lastProbe?.ok);
    const now = this.tick();
    if (!reachable) {
      // No verified address yet: treat the announcement address as reachable
      // unless a probe already failed for every candidate.
      const probe = leftRecord.addresses[0];
      if (probe && probe.lastProbe && !probe.lastProbe.ok && probe.lastProbe.failure) {
        setPhase(leftRecord, 'reachable', 'failed', now, FAILURE_LABEL[probe.lastProbe.failure], probe.lastProbe.failure);
        return;
      }
      if (probe) setPhase(leftRecord, 'reachable', 'ok', now, `${probe.address} 可达`);
    }
    setPhase(leftRecord, 'authorized', 'ok', now, '指纹匹配');
    // The defect: an existing revoked or half-finished record blocks a new pair.
    const blocking = requirePairable(this, a, b);
    if (blocking) throw blocking;
    leftRecord.state = 'pending';
    leftRecord.generation += 1;
    setPhase(leftRecord, 'member', 'running', now, '等待对方接受');
    const rightRecord = this.ensureRecord(right, left, now);
    // The claim is pending on BOTH sides: A waits for acceptance, B waits for
    // its own accept action. Only making A `pending` left B with no accept
    // button, which the browser test caught even though the unit test passed.
    rightRecord.state = 'pending';
    rightRecord.generation += 1;
    // The receiving side also observed a reachable channel: the claim arrived
    // over it. Without this the acceptor's timeline would stop at "discovered".
    setPhase(rightRecord, 'reachable', 'ok', now, `${left.addresses[0] ?? '入站连接'} 可达（对方连入）`);
    setPhase(rightRecord, 'member', 'running', now, '待确认加入');
    setPhase(rightRecord, 'authorized', 'ok', now, '指纹匹配');
  }

  /** B accepts the pending claim; both sides become ready. */
  accept(a: DeviceId, b: DeviceId): void {
    const failure = this.consume('accept');
    if (failure) {
      this.failPhase(this.device(b), a, FAILURE_PHASE[failure], failure);
      return;
    }
    const left = this.requireRecord(a, b);
    const right = this.requireRecord(b, a);
    const now = this.tick();
    for (const record of [left, right]) {
      record.state = 'ready';
      setPhase(record, 'member', 'ok', now, '成员资格已接受');
      setPhase(record, 'route', 'ok', now, '路由已建立');
      setPhase(record, 'sync', 'ok', now, '完成一次完整同步');
      setPhase(record, 'ready', 'ok', now, '已就绪');
      record.lastSyncAt = now;
    }
  }

  /** A writes an event locally; sync pushes it to B. */
  publish(from: DeviceId, peer: DeviceId, text: string): SyncResult {
    const failure = this.consume('sync') ?? this.routeFailure(from, peer);
    const record = this.requireRecord(from, peer);
    const now = this.tick();
    if (failure) {
      setPhase(record, 'sync', 'failed', now, FAILURE_LABEL[failure], failure);
      setPhase(record, 'ready', 'failed', now, '同步中断', failure);
      return { ok: false, failure, events: 0 };
    }
    record.events += 1;
    record.lastSyncAt = now;
    setPhase(record, 'sync', 'ok', now, `已推送「${clip(text)}」`);
    setPhase(record, 'ready', 'ok', now, '已就绪');
    const mirror = this.requireRecord(peer, from);
    mirror.events += 1;
    mirror.lastSyncAt = now;
    setPhase(mirror, 'sync', 'ok', now, `已收到「${clip(text)}」`);
    setPhase(mirror, 'ready', 'ok', now, '已就绪');
    return { ok: true, failure: null, events: 1 };
  }

  /** Stop syncing but keep the record. Mirrors `revoke_peer_member`. */
  revoke(device: DeviceId, peer: DeviceId): void {
    const record = this.requireRecord(device, peer);
    const now = this.tick();
    record.state = 'revoked';
    record.generation += 1;
    setPhase(record, 'sync', 'skipped', now, '同步已停止（记录保留）');
    setPhase(record, 'ready', 'failed', now, '已撤销，记录仍在', null);
    const mirror = this.mirrorOf(peer, device);
    if (mirror) {
      mirror.state = 'revoked';
      mirror.generation += 1;
      setPhase(mirror, 'ready', 'failed', now, '对端已撤销', null);
    }
  }

  /** Really remove the membership record; the pair can be made again. */
  deleteMember(device: DeviceId, peer: DeviceId): void {
    const record = this.requireRecord(device, peer);
    record.deleted = true;
    const now = this.tick();
    setPhase(record, 'member', 'skipped', now, '成员记录已删除');
    this.device(device).members.delete(peer);
    const mirror = this.mirrorOf(peer, device);
    if (mirror) {
      mirror.deleted = true;
      this.device(peer).members.delete(device);
    }
  }

  /** Cancel a half-finished pairing; must not block a later attempt. */
  cancelPending(device: DeviceId, peer: DeviceId): void {
    const record = this.requireRecord(device, peer);
    if (record.state !== 'pending') {
      throw new FederationError('not_pending', '当前不是待确认状态，无法取消');
    }
    const now = this.tick();
    record.state = 'revoked';
    record.generation += 1;
    setPhase(record, 'member', 'skipped', now, '配对已取消');
    // Cancelling also releases the mirror claim so the next attempt is clean.
    this.device(device).members.delete(peer);
    const mirror = this.mirrorOf(peer, device);
    if (mirror && mirror.state === 'pending') {
      this.device(peer).members.delete(device);
    }
  }

  view(device: DeviceId): DeviceView {
    const self = this.device(device);
    return {
      device_id: self.id,
      alias: self.alias,
      fingerprint: self.fingerprint,
      addresses: [...self.addresses],
      members: [...self.members.values()].map(record => ({
        device_id: record.deviceId,
        fingerprint_sha256: record.fingerprint,
        effective_alias: record.alias,
        member_state: record.state,
        generation: record.generation,
        phases: record.phases.map(entry => ({ ...entry })),
        addresses: record.addresses.map(address => ({ ...address })),
        last_sync_at_ms: record.lastSyncAt,
        has_record: true,
      })),
    };
  }

  /** Peers the *other* side still remembers; used to show asymmetry. */
  rememberedBy(peer: DeviceId, device: DeviceId): boolean {
    return this.devices.get(peer)?.members.has(device) ?? false;
  }

  private routeFailure(from: DeviceId, peer: DeviceId): FailureCode | null {
    const record = this.devices.get(from)?.members.get(peer);
    if (!record) return 'unreachable';
    if (record.state !== 'ready') return 'unreachable';
    return null;
  }

  private requireRecord(device: DeviceId, peer: DeviceId): MemberRecord {
    const record = this.device(device).members.get(peer);
    if (!record) throw new FederationError('not_discovered', '尚未发现该设备');
    return record;
  }

  private mirrorOf(peer: DeviceId, device: DeviceId): MemberRecord | null {
    return this.devices.get(peer)?.members.get(device) ?? null;
  }

  private ensureRecord(device: Device, seen: Device, at: number): MemberRecord {
    let record = device.members.get(seen.id);
    if (!record) {
      record = newMember(seen);
      device.members.set(seen.id, record);
    }
    mergeAddresses(record, seen.addresses, 'announce');
    setPhase(record, 'discovered', 'ok', at, `来自 ${seen.alias} 的公告`);
    return record;
  }

  private failPhase(device: Device, peer: DeviceId, phase: SyncPhase, failure: FailureCode): void {
    const record = this.ensureRecord(device, this.device(peer), this.tick());
    setPhase(record, phase, 'failed', this.tick(), FAILURE_LABEL[failure], failure);
  }
}

/** The guard that makes a revoked or half-finished record a permanent block. */
function requirePairable(federation: MockPeersFederation, a: DeviceId, b: DeviceId): FederationError | null {
  const record = federation.devices.get(a)?.members.get(b);
  if (!record || record.state === 'prospective') return null;
  if (record.state === 'revoked') {
    return new FederationError(
      'membership_denied',
      '对方仍有已撤销的成员记录：撤销只停止同步、不删除记录，需先删除配对再重新配对',
    );
  }
  if (record.state === 'pending') {
    return new FederationError('already_pending', '已有待确认的配对，请先取消或等待对方处理');
  }
  if (record.state === 'ready') {
    return new FederationError('already_paired', '已经配对成功，无需重复配对');
  }
  return null;
}

function newMember(seen: Device): MemberRecord {
  return {
    deviceId: seen.id,
    alias: seen.alias,
    fingerprint: seen.fingerprint,
    state: 'pending',
    generation: 1,
    deleted: false,
    phases: SYNC_PHASES.map(phase => ({
      phase, status: 'not_started' as PhaseStatus, at: null, detail: '未开始', failure: null,
    })),
    addresses: [],
    lastSyncAt: null,
    events: 0,
  };
}

function setPhase(
  record: MemberRecord,
  phase: SyncPhase,
  status: PhaseStatus,
  at: number | null,
  detail: string,
  failure: FailureCode | null = null,
): void {
  const entry = record.phases.find(item => item.phase === phase);
  if (!entry) return;
  entry.status = status;
  entry.at = at;
  entry.detail = detail;
  entry.failure = failure;
}

function mergeAddresses(record: MemberRecord, addresses: string[], source: AddressSource): void {
  for (const address of addresses) {
    if (record.addresses.some(item => item.address === address)) continue;
    record.addresses.push({ address, source, lastProbe: null });
  }
}

function fingerprintOf(id: string): string {
  // Stable, obviously synthetic; not a real hash.
  let h = 0;
  for (let i = 0; i < id.length; i += 1) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return h.toString(16).padStart(8, '0').repeat(8).slice(0, 64);
}

function clip(text: string): string {
  return text.length <= 18 ? text : `${text.slice(0, 18)}…`;
}
