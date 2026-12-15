/** Mock `BetaPeersClient` for the production sync page.
 *
 * This implements the real interface the app talks to, so the page under test
 * is the shipping `BetaPeersPage`, not a re-implementation. This is a UI
 * fixture, not the Host protocol. Revocation, removal, joining, and a simulated
 * record exchange are separate actions. Real receipts and persistence are
 * exercised by the Rust multi-Host tests.
 *
 * Nothing here touches IPC, a profile, or a socket.
 */

import type {
  BetaInvitation,
  BetaInvitationEndpointReport,
  BetaInvitationPreview,
  BetaJoinResult,
  BetaNearbyCandidate,
  BetaNetworkScan,
  BetaPeer,
  BetaPeerStatus,
  BetaScanScope,
  BetaPeersClient,
  BetaEnvironmentAlias,
  BetaReceivedInvitation,
} from '../peers-client';
import { BetaApiError } from '../api-error';

type DeviceId = string;

export type InjectionKind = 'unreachable' | 'timeout' | 'identity_mismatch' | 'disconnected';
export type InjectionTarget = 'scan' | 'join' | 'sync';

interface MockDevice {
  id: DeviceId;
  alias: string;
  fingerprint: string;
  addresses: string[];
}

interface MockMember {
  peer: DeviceId;
  alias: string;
  fingerprint: string;
  state: 'pending' | 'ready' | 'revoked';
  generation: number;
  lastSyncAt: number | null;
  events: number;
  lastError: string | null;
  attempt?: BetaPeer['last_outbound_attempt'];
  replacement?: { invitation: BetaInvitation; revision: string };
}

export interface MockFederationOptions {
  self: MockDevice;
  peer: MockDevice;
  now?: () => number;
  /** The ids the mock profile generated; `status()` must echo them or the page
   * rejects the read as "本机服务已切换". Bound after profile creation. */
  identity?: { deviceId: string; runtimeId: string; profileId: string };
}

const FP = (id: string): string => {
  let h = 0;
  for (let i = 0; i < id.length; i += 1) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return h.toString(16).padStart(8, '0').repeat(8).slice(0, 64);
};

let sequence = 0;
/** A stable v4-shaped id. The mock used to hard-code one invitation id, which
 * made two issued invitations indistinguishable in the inbox. */
function uuid(): string {
  sequence += 1;
  const tail = sequence.toString(16).padStart(12, '0');
  return `00000000-0000-4000-8000-${tail}`;
}

/** One device's view. Two of these form the federation the demo page drives. */
export class MockPeerDevice {
  readonly self: MockDevice;
  private readonly peerDevice: MockDevice;
  private readonly now: () => number;
  private member: MockMember | null = null;
  private enabled = true;
  private background = false;
  private lowPower = false;
  private alias: BetaEnvironmentAlias;
  private injection: { target: InjectionTarget; kind: InjectionKind } | null = null;
  /** Delivered invitations waiting for a decision, exactly like the Host's
   * bounded in-memory inbox. Keys are invitation ids. */
  private inbox = new Map<string, { view: BetaReceivedInvitation; text: string }>();
  private offers = new Map<string, BetaInvitationPreview>();
  /** The other device's view, so a join can be mirrored onto it. */
  private mirror: MockPeerDevice | null = null;
  private identity: { deviceId: string; runtimeId: string; profileId: string } | null = null;

  constructor(options: MockFederationOptions) {
    this.self = options.self;
    this.peerDevice = options.peer;
    this.now = options.now ?? (() => Date.now());
    this.alias = {
      device_id: this.self.id,
      effective_alias: this.self.alias,
      source: 'stable_id',
      custom_alias: null,
      max_chars: 64,
    };
  }

  /** Bind the ids the page compares against. */
  bindIdentity(identity: { deviceId: string; runtimeId: string; profileId: string }): void {
    this.identity = identity;
    // `environmentAlias()` must answer for the same device the page bootstrapped,
    // otherwise every read fails the "本机服务已切换" guard and the name never shows.
    this.alias = { ...this.alias, device_id: identity.deviceId };
  }

  /** Wire this device to its counterpart; a join mirrors onto the other side. */
  link(mirror: MockPeerDevice): void {
    this.mirror = mirror;
  }

  /** Called by the joining side to record the pending claim here. */
  receiveClaim(from: MockPeerDevice): void {
    const existing = this.member;
    if (existing && existing.peer === from.self.id) {
      existing.state = 'pending';
      existing.generation += 1;
      return;
    }
    this.member = {
      peer: from.self.id,
      alias: from.self.alias,
      fingerprint: FP(from.self.id),
      state: 'pending',
      generation: 1,
      lastSyncAt: null,
      events: 0,
      lastError: null,
    };
  }

  inject(target: InjectionTarget, kind: InjectionKind): void {
    this.injection = { target, kind };
  }

  /** Stand-in for the Host's delivery service: the sender writes one entry
   * into this device's inbox. Nothing else changes on either side. */
  receiveDelivery(entry: { view: BetaReceivedInvitation; text: string }): void {
    this.inbox.set(entry.view.invitation_id, entry);
  }

  /** Test hook: read the mock inbox without going through the client. */
  delivered(): BetaReceivedInvitation[] {
    return [...this.inbox.values()].map(entry => entry.view);
  }

  clearInjections(): void {
    this.injection = null;
  }

  /** Test hook: seed a member without going through the UI. */
  seedMember(state: MockMember['state']): void {
    this.member = {
      peer: this.peerDevice.id,
      alias: this.peerDevice.alias,
      fingerprint: FP(this.peerDevice.id),
      state,
      generation: 1,
      lastSyncAt: null,
      events: 0,
      lastError: null,
    };
  }

  hasMember(): boolean {
    return this.member !== null;
  }

  memberState(): MockMember['state'] | null {
    return this.member?.state ?? null;
  }

  events(): number {
    return this.member?.events ?? 0;
  }

  private consume(target: InjectionTarget): InjectionKind | null {
    if (!this.injection || this.injection.target !== target) return null;
    const kind = this.injection.kind;
    this.injection = null;
    return kind;
  }

  private view(): BetaPeerStatus {
    const peers: BetaPeer[] = this.member ? [toPeer(this.member, this.enabled, this.peerDevice.addresses)] : [];
    return {
      runtime_id: this.identity?.runtimeId ?? '00000000-0000-4000-8000-00000000a001',
      device_id: this.identity?.deviceId ?? this.self.id,
      profile_id: this.identity?.profileId ?? '00000000-0000-4000-8000-00000000c001',
      network_enabled: this.enabled,
      supports_address_sync: true,
      local_addresses: this.self.addresses,
      peers,
    };
  }

  private deliver(invitation: BetaInvitation) {
    if (!this.mirror) throw new BetaApiError('unreachable', '对方未上线');
    this.mirror.receiveDelivery({
      view: {
        invitation_id: invitation.invitation_id,
        profile_id: this.view().profile_id,
        profile_name: '演示档案',
        sender_device_id: this.self.id,
        sender_fingerprint_sha256: FP(this.self.id),
        sender_alias: this.alias.effective_alias,
        expires_at_unix_ms: invitation.expires_at_ms,
        received_at_ms: this.now(),
      },
      text: invitation.invitation_text,
    });
  }

  client(): BetaPeersClient {
    return {
      supportsPairingProgress: false,
      nearbyCandidates: async () => {
        const failure = this.consume('scan');
        if (failure) return [];
        return [toNearby(this.peerDevice)];
      },
      networkEnabled: async () => this.enabled,
      activity: async (background, lowPower) => {
        if (this.background === background && this.lowPower === lowPower) return;
        this.background = background;
        this.lowPower = lowPower;
      },
      environmentAlias: async () => this.alias,
      setEnvironmentAlias: async alias => {
        this.alias = { ...this.alias, effective_alias: alias ?? this.self.alias, source: alias ? 'custom' : 'stable_id', custom_alias: alias };
        return this.alias;
      },
      scanScopes: async () => scopes(),
      scanNearby: async () => scanResult(this.consume('scan'), this.peerDevice),
      scanStatus: async (scanId: string) => scanResult(null, this.peerDevice, scanId),
      cancelScan: async (scanId: string) => ({ ...scanResult(null, this.peerDevice, scanId), stage: 'cancelled', cancelled: true }),
      status: async () => this.view(),
      setEnabled: async (enabled: boolean) => { this.enabled = enabled; },
      createInvitation: async (profile, recipient): Promise<BetaInvitation> => {
        if (!recipient) return this.issueInvitation();
        if (!this.member || this.member.peer !== recipient || profile !== this.view().profile_id) {
          throw new BetaApiError('membership_conflict', '当前配对已变化');
        }
        const invitation = this.issueInvitation();
        this.member = { ...this.member, state: 'pending', generation: this.member.generation + 1,
          replacement: { invitation, revision: FP(invitation.invitation_id) }, lastSyncAt: null, lastError: null, attempt: null };
        return invitation;
      },
      requestConfirmation: async (profile, recipient, revision, text, address) => {
        const replacement = this.member?.replacement;
        if (!this.enabled || !replacement || this.member?.state !== 'pending' || profile !== this.view().profile_id
            || this.member.peer !== recipient || replacement.revision !== revision || replacement.invitation.invitation_text !== text
            || this.now() >= replacement.invitation.expires_at_ms || !this.peerDevice.addresses.includes(address)) {
          throw new BetaApiError('membership_conflict', '无法确认这份邀请');
        }
        this.deliver(replacement.invitation);
      },
      sendInvitation: async (_profileId, peerDeviceId, fingerprintSha256) => {
        const failure = this.consume('join');
        if (failure) {
          throw Object.assign(new Error(joinMessage(failure)), {
            code: failure === 'timeout' ? 'join_timeout'
              : failure === 'identity_mismatch' ? 'identity_mismatch' : 'unreachable',
          });
        }
        if (!this.mirror || peerDeviceId !== this.peerDevice.id) {
          throw Object.assign(new Error('该地址不是这次发现的设备'), { code: 'identity_mismatch' });
        }
        if (fingerprintSha256 !== FP(this.peerDevice.id)) {
          // The dial is pinned to the candidate's fingerprint; a mismatch means
          // the address now answers with a different key.
          throw Object.assign(new Error('身份指纹不匹配，地址可能指向了别的设备'), { code: 'identity_mismatch' });
        }
        const invitation = this.issueInvitation();
        this.deliver(invitation);
        return invitation;
      },
      receivedInvitations: async () => [...this.inbox.values()].map(entry => entry.view),
      acceptReceivedInvitation: async invitationId => {
        const entry = this.inbox.get(invitationId);
        if (!entry) throw Object.assign(new Error('没有这份邀请'), { code: 'not_found' });
        this.inbox.delete(invitationId);
        return {
          invitation_text: entry.text,
          invitation_id: entry.view.invitation_id,
          expires_at_ms: entry.view.expires_at_unix_ms,
          local_addresses: this.self.addresses,
        };
      },
      declineReceivedInvitation: async invitationId => {
        if (!this.inbox.delete(invitationId)) {
          throw Object.assign(new Error('没有这份邀请'), { code: 'not_found' });
        }
      },
      inspectInvitation: async text => this.readOffer(text),
      joinInvitation: async (invitationText, _address, revision): Promise<BetaJoinResult> => {
        const failure = this.consume('join');
        if (failure) {
          const code = failure === 'identity_mismatch' ? 'identity_mismatch'
            : failure === 'timeout' ? 'join_timeout' : 'unreachable';
          throw Object.assign(new Error(joinMessage(failure)), {
            code,
            endpoints: endpointsReport(this.peerDevice.addresses, failure === 'identity_mismatch' ? 'identity_mismatch' : 'unreachable'),
          });
        }
        const offer = this.readOffer(invitationText);
        if (offer.pairing_action === 'replace') {
          if (!this.mirror || !this.member || !revision || revision !== offer.preview_revision
              || offer.expires_at_ms <= this.now() || this.view().profile_id !== offer.profile_id) {
            throw new BetaApiError('membership_conflict', '请重新核对当前配对');
          }
          this.member = { ...this.member, state: 'ready', generation: this.member.generation + 1,
            lastSyncAt: null, lastError: null, replacement: undefined, attempt: null };
          this.mirror.accept();
          return { profile_id: offer.profile_id, peer_device_id: offer.issuer_device_id, state: 'ready' };
        }
        // Real protocol: a repeated join for the same pending invitation is a
        // continuation, not a new request. Only a different pairing is blocked.
        if (this.member?.state === 'pending') {
          return { profile_id: offer.profile_id, peer_device_id: offer.issuer_device_id, state: 'pending' };
        }
        // The defect: an existing revoked or ready record blocks a new join.
        const blocked = this.blockingReason();
        if (blocked) throw Object.assign(new Error(blocked), { code: 'membership_denied', endpoints: [] });
        this.member = this.member ?? {
          peer: this.peerDevice.id, alias: this.peerDevice.alias, fingerprint: FP(this.peerDevice.id),
          state: 'pending', generation: 1, lastSyncAt: null, events: 0, lastError: null,
        };
        this.member.state = 'pending';
        this.member.generation += 1;
        // A pairing is two-sided: the Host writes a member row on the issuer
        // too. The demo pairs the two device views, so mirror the claim onto
        // the other side instead of leaving it one-sided (which made B's page
        // show no peer after A joined).
        this.mirror?.receiveClaim(this);
        return { profile_id: offer.profile_id, peer_device_id: offer.issuer_device_id, state: 'pending' };
      },
      sync: async (_profileId, device, address = this.peerDevice.addresses[0]) => {
        if (!this.enabled) throw new BetaApiError('peer_network_disabled', '设备同步已暂停');
        if (!this.member || this.member.peer !== device || this.member.state !== 'ready') {
          throw new BetaApiError('membership_not_ready', '成员资格未就绪');
        }
        const injected = this.consume('sync');
        const failure = injected ?? (this.self.addresses.includes(address) ? 'identity_mismatch'
          : this.peerDevice.addresses.includes(address) ? null : 'unreachable');
        const code = failure === 'identity_mismatch' ? 'pin_mismatch' : failure === 'timeout' ? 'peer_timeout'
          : failure === 'disconnected' ? 'connection_lost' : failure;
        const stage = failure === 'unreachable' ? 'dial' : failure === 'identity_mismatch' || failure === 'timeout' ? 'tls' : 'sync';
        const now = this.now();
        const outcome = failure ? 'failed' : 'confirmed';
        this.member.attempt = {
          started_at_ms: now, finished_at_ms: now, manual: true, outcome, error_code: code,
          current_address: null, current_stage: null,
          endpoints: [{ address, stage, authenticated: stage === 'sync', outcome, elapsed_ms: 0, error_code: code }],
        };
        this.member.lastError = code;
        if (failure && code) throw new BetaApiError(code, failure === 'disconnected' ? '连接中途断开' : joinMessage(failure));
        this.member.events += 1;
        this.member.lastSyncAt = now;
      },
      cancelSync: async () => false,
      setRoutePreference: async () => { throw new BetaApiError('invalid_request', '演示环境没有可修改的持久路由版本。'); },
      revoke: async (_profileId, peerDeviceId, expectedGeneration) => {
        if (!this.member || this.member.peer !== peerDeviceId) throw Object.assign(new Error('没有这个成员'), { code: 'not_found' });
        if (this.member.generation !== expectedGeneration) throw Object.assign(new Error('成员记录已变化'), { code: 'membership_conflict' });
        if (!this.member) return;
        this.member.state = 'revoked';
        this.member.generation += 1;
      },
      removeMember: async (_profileId, peerDeviceId) => {
        if (!this.member || this.member.peer !== peerDeviceId) return;
        this.member = null;
      },
      cancelJoin: async () => { this.member = null; },
      // The demo has no persisted join history, so the dead end this clears
      // cannot arise here; the method exists so the page's controls stay
      // reachable against the same interface.
      forgetPairing: async () => {},
      clearPairings: async () => { this.member = null; this.inbox.clear(); this.offers.clear(); },
      // The demo never reaches the damaged state the real Host can: it has no
      // signed receipts to lose, so there is never anything to repair.
      pairingCheck: async () => [],
      repairPairing: async () => {},
      // The demo has no real transport, so a typed address cannot answer.
      greetAddress: async () => { throw new BetaApiError('unreachable', '演示环境没有真实网络，无法询问该地址'); },
    };
  }

  /** One issued invitation. Each call gets its own id, so a direct delivery and
   * a manual copy are distinguishable rows, matching the Host. */
  private issueInvitation(): BetaInvitation {
    const id = uuid();
    const text = `exomind-mock://${this.self.id}/${id}`;
    const expires = this.now() + 600_000;
    this.offers.set(text, {
      profile_id: this.view().profile_id, profile_name: '演示档案',
      issuer_device_id: this.self.id, issuer_alias: this.alias.effective_alias,
      fingerprint_sha256: FP(this.self.id), expires_at_ms: expires,
      compatible: true, endpoints: endpointsReport(this.self.addresses, 'reachable'),
    });
    return {
      invitation_text: text,
      invitation_id: id,
      expires_at_ms: expires,
      local_addresses: this.self.addresses,
    };
  }

  private readOffer(text: string): BetaInvitationPreview {
    const invitation = text.trim();
    const offer = this.mirror?.offers.get(invitation);
    if (offer && this.mirror?.member?.state === 'pending'
        && this.mirror.member.replacement?.invitation.invitation_text === invitation) {
      return { ...offer, requires_replacement: true, pairing_action: 'replace', profile_exists: true,
        preview_revision: FP(invitation + '/' + this.member?.generation) };
    }
    if (offer) return { ...offer, endpoints: offer.endpoints.map(report => ({ ...report })) };
    const named = /^exomind-mock:\/\/([0-9a-f-]{36})(\/.*)?$/.exec(invitation);
    if (named && (named[1] !== this.peerDevice.id || named[2])) {
      throw new BetaApiError('identity_mismatch', '邀请与签发设备或已保存的模拟邀请不一致');
    }
    return {
      profile_id: this.mirror?.view().profile_id ?? this.view().profile_id,
      profile_name: '演示档案',
      issuer_device_id: this.peerDevice.id,
      issuer_alias: this.peerDevice.alias,
      fingerprint_sha256: FP(this.peerDevice.id),
      expires_at_ms: this.now() + 600_000,
      compatible: true,
      endpoints: endpointsReport(this.peerDevice.addresses, 'reachable'),
    };
  }

  /** What the Host's `local_member` guard would say, in plain words. */
  private blockingReason(): string | null {
    if (!this.member) return null;
    if (this.member.state === 'revoked') {
      return '对方仍有已撤销的成员记录：撤销只停止同步、不删除记录，请先删除配对再重新配对';
    }
    if (this.member.state === 'ready') return '已经配对成功，无需重复配对';
    if (this.member.state === 'pending') return '已有待确认的配对，请先取消或等待对方接受';
    return null;
  }

  /** Accept the pending join; the demo page calls this for the "accept" step. */
  accept(): void {
    if (this.member?.state === 'pending') {
      this.member.state = 'ready';
      this.member.generation += 1;
    }
  }
}

function toPeer(member: MockMember, enabled: boolean, endpoints: string[]): BetaPeer {
  return {
    device_id: member.peer,
    fingerprint_sha256: member.fingerprint,
    effective_alias: member.alias,
    alias_source: 'stable_id',
    alias_verification: 'none',
    alias_confirmed_at_ms: null,
    member_generation: member.generation,
    member_state: member.state,
    ...(member.state === 'pending' && member.replacement ? {
      pending_revision: member.replacement.revision, join_evidence: 'restricted_pending' as const,
    } : {}),
    // Membership alone has no exchange receipt or in-flight transport.
    connection_state: !enabled || member.state === 'revoked' ? 'idle'
      : member.lastError ? 'error' : member.lastSyncAt !== null ? 'idle' : 'waiting',
    endpoints: member.state === 'ready' || member.replacement && member.state === 'pending' ? [...endpoints] : [],
    last_outbound_attempt: member.attempt ?? null,
    last_manual_attempt: member.attempt ?? null,
    last_sync_at_ms: member.lastSyncAt,
    last_error_code: member.lastError,
    event_sync: member.lastSyncAt !== null && member.state === 'ready' ? 'complete' : 'pending',
    originals_sync: 'unknown',
  };
}

function toNearby(device: MockDevice): BetaNearbyCandidate {
  return {
    device_id: device.id,
    fingerprint_sha256: FP(device.id),
    effective_alias: device.alias,
    alias_source: 'stable_id',
    alias_verification: 'none',
    alias_confirmed_at_ms: null,
    addresses: device.addresses,
    expires_at_ms: Date.now() + 60_000,
    verification_state: 'unverified',
  };
}

/** The demo has a single fixed scope; the caller's address list is not needed
 * to describe it. Kept as a parameter so the call sites read like the real
 * scan API, which does derive scopes from local addresses. */
function scopes(): BetaScanScope[] {
  return [{
    scope_id: 'scope-lan',
    interface_name: 'mock-lan',
    kind: 'physical_lan',
    prefix: 24,
    eligible: true,
    network: '10.0.0.0/24',
    reason: null,
  }];
}

function scanResult(failure: InjectionKind | null, peer: MockDevice, scanId = '00000000-0000-4000-8000-00000000b001'): BetaNetworkScan {
  const now = Date.now();
  const discovered = failure ? [] : peer.addresses;
  return {
    scan_id: scanId,
    started_at_ms: now - 1000,
    finished_at_ms: now,
    stage: 'complete',
    scopes: scopes(),
    attempted: peer.addresses.length,
    discovered: discovered.length,
    skipped: 0,
    cancelled: false,
    discovered_addresses: discovered,
    peer_transport_count: discovered.length,
    peer_transport_candidates: discovered.map(address => ({
      address, fingerprint_sha256: FP(peer.id), service_version: 'v2' as const,
      device_id: peer.id, effective_alias: peer.alias,
    })),
  };
}

function endpointsReport(addresses: string[], disposition: BetaInvitationEndpointReport['disposition']): BetaInvitationEndpointReport[] {
  return addresses.map(endpoint => ({
    endpoint,
    disposition,
    elapsed_ms: 12,
    error_code: disposition === 'reachable' ? null : disposition === 'identity_mismatch' ? 'identity_mismatch' : 'unreachable',
  }));
}

function joinMessage(kind: InjectionKind): string {
  if (kind === 'identity_mismatch') return '身份指纹不匹配，地址可能指向了别的设备';
  if (kind === 'timeout') return '连接超时，通道质量差或丢包';
  return '无法连接到该地址';
}

/** Bidirectional facade over two device views.
 *
 * Each side is its own `BetaPeersClient`: an independent in-memory back end
 * with its own member records. This facade connects the two so an action on
 * one device is visible to the other, which is what makes a two-panel page a
 * real federation rather than two unrelated stubs.
 *
 * `accept` is the one operation the Host performs from the accepting side;
 * here it is a plain method because the demo page exposes it as a button. */
export class MockPeersPair {
  readonly a: MockPeerDevice;
  readonly b: MockPeerDevice;

  constructor(now?: () => number) {
    const deviceA: MockDevice = { id: '00000000-0000-4000-8000-00000000000a', alias: '台式机', fingerprint: '', addresses: ['10.0.0.10:43344'] };
    const deviceB: MockDevice = { id: '00000000-0000-4000-8000-00000000000b', alias: '平板', fingerprint: '', addresses: ['10.0.0.11:43344'] };
    this.a = new MockPeerDevice({ self: deviceA, peer: deviceB, now });
    this.b = new MockPeerDevice({ self: deviceB, peer: deviceA, now });
    this.a.link(this.b);
    this.b.link(this.a);
  }

  clientA(): BetaPeersClient { return this.a.client(); }
  clientB(): BetaPeersClient { return this.b.client(); }

  /** B accepts A's pending claim; both sides become ready. */
  accept(): void {
    this.a.accept();
    this.b.accept();
  }
}
