import { Channel, invoke } from '@tauri-apps/api/core';
import { BetaApiError } from './api-error';

export type BetaEnvironmentAliasSource = 'custom' | 'os_default' | 'stable_id';
export type BetaAliasVerification = 'none' | 'signed' | 'confirmed';
/** Every reason the Host can give for a membership row being unusable. Kept as
 * one list so the wire check and the stage timeline cannot drift apart. */
export const MEMBER_ISSUES = ['member_missing', 'member_revoked', 'member_pin_mismatch', 'member_not_ready', 'member_generation_stale'] as const;
export interface BetaEnvironmentAlias {
  device_id: string;
  effective_alias: string;
  source: BetaEnvironmentAliasSource;
  custom_alias: string | null;
  max_chars: number;
}
const SYNC_STAGES = ['dial', 'tls', 'probe', 'sync', 'save_route'] as const;
const SYNC_OUTCOMES = ['running', 'confirmed', 'partial', 'unchanged', 'failed', 'interrupted'] as const;
export type BetaSyncStage = (typeof SYNC_STAGES)[number];
export type BetaSyncOutcome = (typeof SYNC_OUTCOMES)[number];
export interface BetaSyncEndpointAttempt {
  address: string;
  stage: BetaSyncStage;
  authenticated: boolean;
  outcome: Exclude<BetaSyncOutcome, 'running'>;
  elapsed_ms: number;
  error_code: string | null;
}
export interface BetaSyncAttempt {
  attempt_id?: string;
  endpoint_index?: number | null;
  endpoint_count?: number;
  started_at_ms: number;
  finished_at_ms: number | null;
  manual: boolean;
  outcome: BetaSyncOutcome;
  error_code: string | null;
  current_address: string | null;
  current_stage: BetaSyncStage | null;
  endpoints: BetaSyncEndpointAttempt[];
}
export interface BetaPeerExchange {
  observed_at_ms: number;
  sent_facts: number;
  received_facts: number;
  declined_incoming?: string[];
  declined_outgoing?: string[];
  events_complete: boolean;
  local_projection_complete: boolean | null;
  peer_projection_complete: boolean | null;
  local_missing_originals: boolean;
  peer_missing_originals: boolean;
}
export interface BetaPeer {
  temporary_endpoint?: string | null;
  source_confirmations?: Array<{origin_device_id:string; held_seq:number; confirmed_seq:number|null}>;
  retry_after_ms?: number | null;
  failure_count?: number;
  route_revision?: string | null;
  pending_revision?: string | null;
  device_id: string;
  fingerprint_sha256: string;
  effective_alias: string;
  alias_source: BetaEnvironmentAliasSource;
  alias_verification: BetaAliasVerification;
  alias_confirmed_at_ms: number | null;
  member_generation: number;
  member_state: 'pending' | 'ready' | 'revoked';
  /** Set when this device's membership row is not usable, so a stage can name
   * the actual reason instead of showing a generic failure. Absent on older
   * hosts and on pairings that are fine. */
  member_issue?: 'member_missing' | 'member_revoked' | 'member_pin_mismatch' | 'member_not_ready' | 'member_generation_stale' | null;
  connection_state: 'idle' | 'connecting' | 'syncing' | 'waiting' | 'error';
  endpoints: string[];
  last_sync_at_ms: number | null;
  last_error_code: string | null;
  event_sync: 'pending' | 'complete';
  originals_sync: 'unknown' | 'pending' | 'complete';
  history_gaps?:Array<{direction:'from_peer'|'to_peer';origin_device_id:string;materialized_seq:number;available_seq:number|null}>;
  join_evidence?: 'awaiting_finished' | 'finished' | 'ready_receipt' | 'initial_pending' | 'restricted_pending' | null;
  last_outbound_attempt?: BetaSyncAttempt | null;
  last_manual_attempt?: BetaSyncAttempt | null;
  last_exchange?: BetaPeerExchange | null;
}
export interface BetaPeerStatus {
  runtime_id: string; device_id: string; profile_id: string;
  network_enabled: boolean; local_addresses: string[]; peers: BetaPeer[];
  supports_address_sync?: boolean;
}
export interface BetaNearbyCandidate {
  device_id: string;
  fingerprint_sha256: string;
  effective_alias: string;
  alias_source: BetaEnvironmentAliasSource;
  alias_verification: BetaAliasVerification;
  alias_confirmed_at_ms: number | null;
  addresses: string[];
  expires_at_ms: number;
  verification_state: 'unverified';
}
export type BetaScanScopeKind = 'physical_lan' | 'easytier' | 'overlay' | 'other' | 'manual';
export interface BetaScanScope {
  scope_id: string;
  interface_name: string;
  kind: BetaScanScopeKind;
  prefix: number;
  eligible: boolean;
  network: string;
  reason: string | null;
}
export interface BetaNetworkScan {
  scan_id: string;
  started_at_ms: number;
  finished_at_ms: number;
  stage: 'tcp_probe' | 'complete' | 'cancelled' | 'cancelling';
  scopes: BetaScanScope[];
  attempted: number;
  discovered: number;
  skipped: number;
  cancelled: boolean;
  discovered_addresses: string[];
  peer_transport_count: number;
  peer_transport_candidates: BetaPeerTransportScanCandidate[];
}
export interface BetaPeerTransportScanCandidate {
  address: string;
  fingerprint_sha256: string;
  service_version: 'v1' | 'v2';
  device_id?: string;
  effective_alias?: string;
}
export interface BetaInvitation {
  invitation_text: string; invitation_id: string; expires_at_ms: number; local_addresses: string[];
}
export interface BetaInvitationEndpointReport {
  endpoint: string;
  disposition: 'attempted'|'skipped'|'reachable'|'identity_mismatch'|'unreachable'|'protocol_mismatch';
  elapsed_ms: number;
  error_code: string | null;
}
const PAIRING_STAGES = ['dial', 'tls', 'service', 'claim', 'confirm', 'saving', 'saved'] as const;
export interface PairingProgress {
  endpoint: string;
  index: number;
  total: number;
  stage: typeof PAIRING_STAGES[number];
}
type ObservePairing = (progress: PairingProgress) => void;

export interface BetaInvitationPreview {
  profile_exists?: boolean;
  pairing_action?: 'join_profile' | 'connect_device' | 'resume' | 'replace' | 'already_connected';
  preview_revision?: string;
  profile_id: string; profile_name: string; issuer_device_id: string;
  issuer_alias?: string;
  fingerprint_sha256: string; expires_at_ms: number; compatible: boolean;
  endpoints: BetaInvitationEndpointReport[];
  requires_replacement?: boolean;
}
export interface BetaJoinResult { profile_id: string; peer_device_id: string; state: 'pending' | 'ready' }
/** One invitation another device handed to this one over a pinned channel and
 * nobody has decided on yet. The invitation text stays in the Host: accepting
 * fetches it by id and then reuses the ordinary inspect/join path. */
export interface BetaReceivedInvitation {
  invitation_id: string;
  profile_id: string;
  profile_name: string;
  sender_device_id: string;
  sender_fingerprint_sha256: string;
  sender_alias: string | null;
  expires_at_unix_ms: number;
  received_at_ms: number;
}
export class BetaPeerJoinError extends BetaApiError {
  constructor(code: string, message: string, public readonly endpoints: BetaInvitationEndpointReport[]) {
    super(code, message);
    this.name = 'BetaPeerJoinError';
  }
}
export interface BetaPeerGreeting {
  address: string;
  device_id: string;
  effective_alias?: string;
  fingerprint_sha256: string;
  service_version: string;
  schema: number;
}
export interface BetaPeersClient {
  nearbyCandidates(): Promise<BetaNearbyCandidate[]>;
  networkEnabled(): Promise<boolean>;
  activity?(background: boolean, lowPower: boolean): Promise<void>;
  environmentAlias(): Promise<BetaEnvironmentAlias>;
  setEnvironmentAlias(alias: string | null): Promise<BetaEnvironmentAlias>;
  scanScopes(): Promise<BetaScanScope[]>;
  scanNearby(options: { scopeIds: string[]; manualCidrs?: string[] }): Promise<BetaNetworkScan>;
  scanStatus(scanId: string): Promise<BetaNetworkScan>;
  cancelScan(scanId: string): Promise<BetaNetworkScan>;
  status(profileId: string): Promise<BetaPeerStatus>;
  setEnabled(enabled: boolean): Promise<void>;
  createInvitation(profileId: string, peerDeviceId?: string): Promise<BetaInvitation>;
  requestConfirmation?(profileId: string, peerDeviceId: string, pendingRevision: string, invitationText: string, address: string): Promise<void>;
  /** Hand one signed invitation straight to a discovered device.
   * The user's click is the send authorization; the recipient still decides.
   * Optional: older hosts only support the copy-paste path. */
  sendInvitation?(profileId: string, peerDeviceId: string, fingerprintSha256: string, address: string): Promise<BetaInvitation>;
  /** Invitations other devices delivered to this one, undecided. */
  receivedInvitations?(): Promise<BetaReceivedInvitation[]>;
  /** Take one delivered invitation and return its text for the usual
   * inspect-then-join flow. Optional for the same reason as above. */
  acceptReceivedInvitation?(invitationId: string): Promise<BetaInvitation>;
  declineReceivedInvitation?(invitationId: string): Promise<void>;
  supportsPairingProgress?: boolean;
  inspectInvitation(invitationText: string, onProgress?: ObservePairing): Promise<BetaInvitationPreview>;
  joinInvitation(invitationText: string, dialAddress?: string, previewRevision?: string, onProgress?: ObservePairing): Promise<BetaJoinResult>;
  sync(profileId: string, peerDeviceId: string, address?: string): Promise<void>;
  cancelSync?(profileId: string, peerDeviceId: string, attemptId: string): Promise<boolean>;
  setRoutePreference?(profileId: string, peerDeviceId: string, memberGeneration: number, address: string,
    action: 'prefer' | 'remove', routeRevision: string): Promise<void>;
  /** Stop syncing but keep the member record. */
  revoke(profileId: string, peerDeviceId: string, expectedGeneration: number): Promise<void>;
  /** Remove the member record outright so the device can pair again.
   * Optional: older hosts only implement `revoke`. */
  removeMember?(profileId: string, peerDeviceId: string, expectedGeneration: number): Promise<void>;
  /** Ask who is at a typed address, for links broadcast cannot reach.
   * Optional: older hosts have no greeting service. */
  greetAddress?(address: string): Promise<BetaPeerGreeting>;
  /** Abandon a pending join so it stops blocking later attempts.
   * Optional: older hosts have no such operation. */
  cancelJoin?(profileId: string, peerDeviceId: string, expectedGeneration?: number, pendingRevision?: string): Promise<void>;
  /** Clear the leftover join history of an already-deleted pairing, which
   * otherwise refuses every fresh join with `network_recovery_required` while
   * the page has no row left to act on. Optional: older hosts cannot do it. */
  forgetPairing?(profileId: string, peerDeviceId: string): Promise<void>;
  /** Reset the current device's pairing and invitation data for this profile. */
  clearPairings?(profileId: string): Promise<void>;
  /** Pairings whose signed evidence survives but whose member row is gone.
   * Read-only, so the page can offer both outcomes before anything changes.
   * Optional: older hosts do not check for this state. */
  pairingCheck?(profileId: string): Promise<BetaPairingRepair[]>;
  /** Rebuild a member row from the signed receipt already on disk. Does not
   * re-authorize anything: the next handshake still checks the peer's pin. */
  repairPairing?(profileId: string, claimId: string): Promise<void>;
}
/** One pairing that needs repair: the receipt proves the join, the row is gone. */
export interface BetaPairingRepair {
  claim_id: string;
  profile_id: string;
  peer_device_id: string;
  can_rebuild: boolean;
}
type Call = (command: string, args?: Record<string, unknown>) => Promise<unknown>;
const invalid = (): never => { throw new BetaApiError('invalid_peer_response', '设备同步响应无效，请查证后重试'); };
function object(value: unknown, keys: string[], optional: string[] = []): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalid();
  const item = value as Record<string, unknown>;
  const allowed = new Set([...keys, ...optional]);
  if (Object.keys(item).some(key => !allowed.has(key)) || keys.some(key => !(key in item))) return invalid();
  return item;
}
function text(value: unknown, max = 4096): string { if (typeof value !== 'string' || value.length > max) return invalid(); return value; }
function uuid(value: unknown): string {
  const id = text(value, 36);
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id) || id === '00000000-0000-0000-0000-000000000000') return invalid();
  return id;
}
function integer(value: unknown, min = 0, max = Number.MAX_SAFE_INTEGER): number { if (!Number.isSafeInteger(value) || Number(value) < min || Number(value) > max) return invalid(); return Number(value); }
function boolean(value: unknown): boolean { if (typeof value !== 'boolean') return invalid(); return value; }
function hash(value: unknown): string { const result = text(value, 64); if (!/^[0-9a-f]{64}$/.test(result)) return invalid(); return result; }
function strings(value: unknown): string[] { if (!Array.isArray(value) || value.length > 16) return invalid(); return value.map(value => text(value, 256)); }
function choice<T extends string>(value: unknown, values: readonly T[]): T { if (!values.includes(value as T)) return invalid(); return value as T; }
const ALIAS_SOURCES=['custom','os_default','stable_id'] as const;
const ALIAS_VERIFICATIONS=['none','signed','confirmed'] as const;
function aliasText(value: unknown, input=false): string {
  const alias=text(value,input?1024:256);
  const normalized=alias.trim();
  if(!normalized||Array.from(normalized).length>64||new TextEncoder().encode(normalized).length>256)return invalid();
  if(input?/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(alias):/[\u0000-\u001f\u007f]/.test(alias)||alias!==normalized)return invalid();
  return input?alias:normalized;
}
function aliasVerificationState(item:Record<string,unknown>): Pick<BetaPeer,'alias_verification'|'alias_confirmed_at_ms'> {
  const alias_verification=choice(item.alias_verification,ALIAS_VERIFICATIONS);
  const alias_confirmed_at_ms=item.alias_confirmed_at_ms===null?null:integer(item.alias_confirmed_at_ms,1);
  if((alias_verification==='confirmed')!==(alias_confirmed_at_ms!==null))return invalid();
  return {alias_verification,alias_confirmed_at_ms};
}
function environmentAliasView(value: unknown): BetaEnvironmentAlias {
  const item=object(value,['device_id','effective_alias','source','custom_alias','max_chars']);
  const source=choice(item.source,ALIAS_SOURCES);
  const effective_alias=aliasText(item.effective_alias);
  const custom_alias=item.custom_alias===null?null:aliasText(item.custom_alias);
  if((source==='custom')!==(custom_alias!==null)||(custom_alias!==null&&custom_alias!==effective_alias)||integer(item.max_chars,1,256)!==64)return invalid();
  return {device_id:uuid(item.device_id),effective_alias,source,custom_alias,max_chars:64};
}
function nearbyCandidate(value: unknown): BetaNearbyCandidate {
  const item = object(value, ['device_id','fingerprint_sha256','effective_alias','alias_source','alias_verification','alias_confirmed_at_ms','addresses','expires_at_ms','verification_state']);
  if (!Array.isArray(item.addresses) || item.addresses.length < 1 || item.addresses.length > 4) return invalid();
  const addresses = item.addresses.map(value => {
    const address = text(value, 128);
    if (!address || address.trim() !== address || /[\u0000-\u001f\u007f]/.test(address)) return invalid();
    return address;
  });
  if (new Set(addresses).size !== addresses.length) return invalid();
  const alias_source=choice(item.alias_source,ALIAS_SOURCES);
  const aliasState=aliasVerificationState(item);
  if(aliasState.alias_verification==='none'&&alias_source!=='stable_id')return invalid();
  return {
    device_id:uuid(item.device_id),
    fingerprint_sha256:hash(item.fingerprint_sha256),
    effective_alias:aliasText(item.effective_alias),
    alias_source,
    ...aliasState,
    addresses,
    expires_at_ms:integer(item.expires_at_ms, 1),
    verification_state:choice(item.verification_state,['unverified']),
  };
}
const SCAN_SCOPE_KINDS=['physical_lan','easytier','overlay','other','manual'] as const;
const MAX_SCAN_SCOPES=8;
// The Host retains one open-address entry per scanned host, independently of
// the smaller list of identified peer endpoints.
const MAX_SCAN_DISCOVERED_ADDRESSES=1024;
const SCAN_STAGES=['tcp_probe','complete','cancelled','cancelling'] as const;
function scanCidr(value: unknown): string {
  const cidr=text(value,64);
  if(!cidr)return cidr;
  const match=/^([0-9]{1,3}(?:\.[0-9]{1,3}){3})\/([0-9]{1,2})$/.exec(cidr);
  if(!match)return invalid();
  const octets=match[1].split('.');
  if(octets.some(octet=>!/^\d{1,3}$/.test(octet)||Number(octet)>255))return invalid();
  if(Number(match[2])>32)return invalid();
  return cidr;
}
function scanReason(value: unknown): string | null {
  if(value===null)return null;
  const code=text(value,64);
  if(!/^[a-z][a-z0-9_]{0,63}$/.test(code))return invalid();
  return code;
}
function scopeId(value: unknown): string {
  const id=text(value,96);
  if(!id||id.trim()!==id||/[\u0000-\u001f\u007f]/.test(id)||/\s/.test(id))return invalid();
  return id;
}
function scanScope(value: unknown): BetaScanScope {
  const item=object(value,['scope_id','interface_name','kind','prefix','eligible','network','reason']);
  const eligible=boolean(item.eligible);
  const network=scanCidr(item.network);
  if(eligible&&!network)return invalid();
  return {
    scope_id:scopeId(item.scope_id),
    interface_name:text(item.interface_name,256),
    kind:choice(item.kind,SCAN_SCOPE_KINDS),
    prefix:integer(item.prefix,0,32),
    eligible,
    network,
    reason:scanReason(item.reason),
  };
}
function networkScan(value: unknown): BetaNetworkScan {
  const item=object(value,['scan_id','started_at_ms','finished_at_ms','stage','scopes','attempted','discovered','skipped','cancelled','discovered_addresses'],['peer_transport_count','peer_transport_candidates']);
  if(!Array.isArray(item.scopes)||item.scopes.length>MAX_SCAN_SCOPES)return invalid();
  const scopes=item.scopes.map(scanScope);
  if(new Set(scopes.map(scope=>scope.scope_id)).size!==scopes.length)return invalid();
  if(!Array.isArray(item.discovered_addresses)||item.discovered_addresses.length>MAX_SCAN_DISCOVERED_ADDRESSES)return invalid();
  const discovered_addresses=item.discovered_addresses.map(endpointAddress);
  if(new Set(discovered_addresses).size!==discovered_addresses.length)return invalid();
  const rawPeerCandidates=item.peer_transport_candidates??[];
  if(!Array.isArray(rawPeerCandidates)||rawPeerCandidates.length>64)return invalid();
  const peer_transport_candidates=rawPeerCandidates.map(raw=>{
    const candidate=object(raw,['address','fingerprint_sha256','service_version'],['device_id','effective_alias']);
    const address=endpointAddress(candidate.address);
    const fingerprint_sha256=text(candidate.fingerprint_sha256,64);
    if(!/^[a-f0-9]{64}$/.test(fingerprint_sha256)||!discovered_addresses.includes(address))return invalid();
    if ('effective_alias' in candidate && !('device_id' in candidate)) return invalid();
    return {address,fingerprint_sha256,service_version:choice(candidate.service_version,['v1','v2'] as const),
      ...('device_id' in candidate ? {device_id:uuid(candidate.device_id)} : {}),
      ...('effective_alias' in candidate ? {effective_alias:aliasText(candidate.effective_alias)} : {})};
  });
  if(new Set(peer_transport_candidates.map(candidate=>candidate.address)).size!==peer_transport_candidates.length)return invalid();
  const cancelled=boolean(item.cancelled);
  const finished=integer(item.finished_at_ms,0);
  const stage=choice(item.stage,SCAN_STAGES);
  if(finished===0){
    if(cancelled||stage==='complete')return invalid();
  }else if(stage!=='complete'&&stage!=='cancelled')return invalid();
  const attempted=integer(item.attempted,0,1024);
  const discovered=integer(item.discovered,0,1024);
  if(discovered>attempted)return invalid();
  const peer_transport_count=item.peer_transport_count===undefined?0:integer(item.peer_transport_count,0,discovered);
  if(peer_transport_count<peer_transport_candidates.length)return invalid();
  const skipped=integer(item.skipped,0);
  if(cancelled&&stage!=='cancelled')return invalid();
  return {
    scan_id:uuid(item.scan_id),
    started_at_ms:integer(item.started_at_ms,0),
    finished_at_ms:finished,
    stage,
    scopes,
    attempted,
    discovered,
    skipped,
    cancelled,
    discovered_addresses,
    peer_transport_count,
    peer_transport_candidates,
  };
}
const ENDPOINT_DISPOSITIONS=['attempted','skipped','reachable','identity_mismatch','unreachable','protocol_mismatch'] as const;
const MAX_INVITATION_ENDPOINTS=8;
function endpointAddress(value: unknown): string {
  const endpoint=text(value,128);
  if (!endpoint || endpoint.trim()!==endpoint || /[\u0000-\u001f\u007f]/.test(endpoint)) return invalid();
  const v6=/^\[([^\]]+)\]:(\d{1,5})$/.exec(endpoint);
  if(v6){
    try { new URL(`http://[${v6[1]}]/`); } catch { return invalid(); }
    const port=Number(v6[2]);
    if(port>65535) return invalid();
    return endpoint;
  }
  const v4=/^([^:]+):(\d{1,5})$/.exec(endpoint);
  if(!v4) return invalid();
  const octets=v4[1].split('.');
  if(octets.length!==4||octets.some(octet=>!/^\d{1,3}$/.test(octet)||Number(octet)>255)) return invalid();
  const port=Number(v4[2]);
  if(port>65535) return invalid();
  return endpoint;
}
function endpointReports(value: unknown): BetaInvitationEndpointReport[] {
  if (!Array.isArray(value) || value.length > MAX_INVITATION_ENDPOINTS) return invalid();
  const reports=value.map(endpointReport);
  if (new Set(reports.map(report=>report.endpoint)).size !== reports.length) return invalid();
  return reports;
}
function endpointReport(value: unknown): BetaInvitationEndpointReport {
  const item=object(value,['endpoint','disposition','elapsed_ms','error_code']);
  const endpoint=endpointAddress(item.endpoint);
  const disposition=choice(item.disposition,ENDPOINT_DISPOSITIONS);
  const errorCode=item.error_code===null?null:text(item.error_code,64);
  if (errorCode!==null && !/^[a-z][a-z0-9_]{0,63}$/.test(errorCode)) return invalid();
  if(disposition==='reachable'&&errorCode!==null) return invalid();
  if(disposition!=='reachable'&&disposition!=='attempted'&&errorCode===null) return invalid();
  return {
    endpoint,
    disposition,
    elapsed_ms:integer(item.elapsed_ms,0,3_600_000),
    error_code:errorCode,
  };
}
function joinFailure(value: unknown): unknown {
  if(!value||typeof value!=='object'||Array.isArray(value)||!('endpoints' in value)) return value;
  const failure=object(value,['code','message','endpoints']);
  return new BetaPeerJoinError(
    text(failure.code,64),
    text(failure.message,1024),
    endpointReports(failure.endpoints),
  );
}
export function joinFailureEndpointReports(value: unknown): BetaInvitationEndpointReport[] | null {
  if(!value||typeof value!=='object'||Array.isArray(value)||!('endpoints' in value)) return null;
  try { return endpointReports((value as { endpoints: unknown }).endpoints); }
  catch { return null; }
}
function receivedInvitation(value: unknown): BetaReceivedInvitation {
  const item = object(value, ['invitation_id','profile_id','profile_name','sender_device_id','sender_fingerprint_sha256','sender_alias','expires_at_unix_ms','received_at_ms']);
  return {
    invitation_id: uuid(item.invitation_id),
    profile_id: uuid(item.profile_id),
    profile_name: text(item.profile_name, 256),
    sender_device_id: uuid(item.sender_device_id),
    sender_fingerprint_sha256: hash(item.sender_fingerprint_sha256),
    sender_alias: item.sender_alias === null ? null : aliasText(item.sender_alias),
    expires_at_unix_ms: integer(item.expires_at_unix_ms, 1),
    received_at_ms: integer(item.received_at_ms, 0),
  };
}
function safeErrorCode(value: unknown): string | null {
  if (value === null) return null;
  const code = text(value, 64);
  return /^[a-z][a-z0-9_]{0,63}$/.test(code) ? code : invalid();
}

function syncAttempt(value: unknown, manualOnly = false): BetaSyncAttempt | null {
  if (value === null) return null;
  const attempt = object(value, ['started_at_ms', 'finished_at_ms', 'manual', 'outcome', 'error_code', 'current_address', 'current_stage', 'endpoints'],
    ['attempt_id', 'endpoint_count', 'endpoint_index']);
  const outcome = choice(attempt.outcome, SYNC_OUTCOMES);
  const finished = attempt.finished_at_ms === null ? null : integer(attempt.finished_at_ms);
  const current = attempt.current_address === null ? null : endpointAddress(attempt.current_address);
  const stage = attempt.current_stage === null ? null : choice(attempt.current_stage, SYNC_STAGES);
  if ((finished === null) !== (outcome === 'running') || (current === null) !== (stage === null)
      || (finished !== null && current !== null) || !Array.isArray(attempt.endpoints)
      || attempt.endpoints.length > MAX_INVITATION_ENDPOINTS) return invalid();
  const manual = boolean(attempt.manual);
  const code = safeErrorCode(attempt.error_code);
  if ((manualOnly && !manual) || (outcome === 'failed' || outcome === 'interrupted') !== (code !== null)) return invalid();
  const endpoints = attempt.endpoints.map((value): BetaSyncEndpointAttempt => {
    const row = object(value, ['address', 'stage', 'authenticated', 'outcome', 'elapsed_ms', 'error_code']);
    const outcome = choice(row.outcome, SYNC_OUTCOMES);
    const stage = choice(row.stage, SYNC_STAGES);
    const authenticated = boolean(row.authenticated);
    const error_code = safeErrorCode(row.error_code);
    const beforeIdentity = stage === 'dial' || stage === 'tls';
    if (outcome === 'running' || beforeIdentity === authenticated
      || (beforeIdentity && outcome !== 'failed' && outcome !== 'interrupted')
      || (outcome === 'failed' || outcome === 'interrupted') !== (error_code !== null)) return invalid();
    return { address: endpointAddress(row.address), stage, authenticated, outcome, elapsed_ms: integer(row.elapsed_ms), error_code };
  });
  if (new Set(endpoints.map(row => row.address)).size !== endpoints.length) return invalid();
  const count = 'endpoint_count' in attempt ? integer(attempt.endpoint_count, 0, MAX_INVITATION_ENDPOINTS) : undefined;
  const index = attempt.endpoint_index == null ? null : integer(attempt.endpoint_index, 1, count ?? 0);
  if (count !== undefined && (endpoints.length > count || (index === null) !== (stage === null))) return invalid();
  return {
    ...('attempt_id' in attempt ? { attempt_id: uuid(attempt.attempt_id) } : {}),
    ...(count !== undefined ? { endpoint_count: count, endpoint_index: index } : {}),
    started_at_ms: integer(attempt.started_at_ms), finished_at_ms: finished,
    manual, outcome, error_code: code,
    current_address: current, current_stage: stage, endpoints,
  };
}

function declinedSources(value: unknown) {
  if (!Array.isArray(value) || value.length > 256) return invalid();
  const devices = value.map(uuid);
  if (new Set(devices).size !== devices.length) return invalid();
  return devices;
}

function peerExchange(value: unknown): BetaPeerExchange | null {
  if (value === null) return null;
  const exchange = object(value, ['observed_at_ms', 'sent_facts', 'received_facts', 'events_complete',
    'local_projection_complete', 'peer_projection_complete', 'local_missing_originals', 'peer_missing_originals'],
    ['declined_incoming', 'declined_outgoing']);
  const incoming = 'declined_incoming' in exchange ? declinedSources(exchange.declined_incoming) : undefined;
  const outgoing = 'declined_outgoing' in exchange ? declinedSources(exchange.declined_outgoing) : undefined;
  if (exchange.events_complete && (incoming?.length || outgoing?.length)) return invalid();
  return {
    ...(incoming && { declined_incoming: incoming }),
    ...(outgoing && { declined_outgoing: outgoing }),
    observed_at_ms: integer(exchange.observed_at_ms), sent_facts: integer(exchange.sent_facts),
    received_facts: integer(exchange.received_facts), events_complete: boolean(exchange.events_complete),
    local_projection_complete: exchange.local_projection_complete === null ? null : boolean(exchange.local_projection_complete),
    peer_projection_complete: exchange.peer_projection_complete === null ? null : boolean(exchange.peer_projection_complete),
    local_missing_originals: boolean(exchange.local_missing_originals), peer_missing_originals: boolean(exchange.peer_missing_originals),
  };
}

function sourceConfirmations(value: unknown) {
  if (!Array.isArray(value) || value.length > 256) return invalid();
  const seen = new Set<string>();
  return value.map(record => {
    const source = object(record, ['origin_device_id', 'held_seq', 'confirmed_seq']);
    const device = uuid(source.origin_device_id);
    if (seen.has(device)) return invalid();
    seen.add(device);
    const held = integer(source.held_seq);
    return { origin_device_id: device, held_seq: held,
      confirmed_seq: source.confirmed_seq === null ? null : integer(source.confirmed_seq, 0, held) };
  });
}

function peer(value: unknown): BetaPeer {
  const extra=!!value&&typeof value==='object'&&'history_gaps'in value;
  const hasIssue=!!value&&typeof value==='object'&&'member_issue'in value;
  const item = object(value, ['device_id','fingerprint_sha256','effective_alias','alias_source','alias_verification','alias_confirmed_at_ms','member_generation','member_state','connection_state','endpoints','last_sync_at_ms','last_error_code','event_sync','originals_sync',...(extra?['history_gaps']:[]),...(hasIssue?['member_issue']:[])], ['join_evidence', 'last_outbound_attempt', 'last_manual_attempt', 'last_exchange', 'retry_after_ms', 'failure_count', 'route_revision', 'pending_revision', 'source_confirmations', 'temporary_endpoint']);
  const gaps=item.history_gaps;if(gaps!==undefined&&(!Array.isArray(gaps)||gaps.length>256))return invalid();
  const alias_source=choice(item.alias_source,ALIAS_SOURCES);
  const aliasState=aliasVerificationState(item);
  if(aliasState.alias_verification==='none'&&alias_source!=='stable_id')return invalid();
  // Narrowed here rather than inline so the union survives: `choice` returns a
  // bare string, and letting that through would widen `member_issue` back to
  // `string` in the returned object.
  const member_issue:BetaPeer['member_issue']=!hasIssue||item.member_issue===null||item.member_issue===undefined?undefined:choice(item.member_issue,MEMBER_ISSUES) as NonNullable<BetaPeer['member_issue']>;
  return { device_id:uuid(item.device_id),fingerprint_sha256:hash(item.fingerprint_sha256),effective_alias:aliasText(item.effective_alias),alias_source,...aliasState,member_generation:integer(item.member_generation,1),
    ...('retry_after_ms' in item ? {retry_after_ms:item.retry_after_ms === null ? null : integer(item.retry_after_ms)} : {}),
    ...('failure_count' in item ? {failure_count:integer(item.failure_count)} : {}),
    ...('route_revision' in item ? {route_revision:item.route_revision === null ? null : hash(item.route_revision)} : {}),
    ...('pending_revision' in item ? {pending_revision:item.pending_revision === null ? null : hash(item.pending_revision)} : {}),
    ...('source_confirmations' in item ? {source_confirmations:sourceConfirmations(item.source_confirmations)} : {}),
    ...('temporary_endpoint' in item ? { temporary_endpoint: item.temporary_endpoint === null ? null : endpointAddress(item.temporary_endpoint) } : {}),
    member_state:choice(item.member_state,['pending','ready','revoked']),connection_state:choice(item.connection_state,['idle','connecting','syncing','waiting','error']),
    endpoints:strings(item.endpoints),last_sync_at_ms:item.last_sync_at_ms===null?null:integer(item.last_sync_at_ms),last_error_code:item.last_error_code===null?null:text(item.last_error_code,128),
    event_sync:choice(item.event_sync,['pending','complete']),originals_sync:choice(item.originals_sync,['unknown','pending','complete']),
    ...('join_evidence' in item ? { join_evidence: item.join_evidence === null ? null : choice(item.join_evidence, ['ready_receipt', 'awaiting_finished', 'finished', 'initial_pending', 'restricted_pending'] as const) } : {}),
    ...('last_outbound_attempt' in item ? { last_outbound_attempt: syncAttempt(item.last_outbound_attempt) } : {}),
    ...('last_manual_attempt' in item ? { last_manual_attempt: syncAttempt(item.last_manual_attempt, true) } : {}),
    ...('last_exchange' in item ? { last_exchange: peerExchange(item.last_exchange) } : {}),
    ...(hasIssue?{member_issue}:{}),...(extra?{history_gaps:(gaps as unknown[]).map(value=>{const gap=object(value,['direction','origin_device_id','materialized_seq','available_seq']),materialized=integer(gap.materialized_seq),available=gap.available_seq===null?null:integer(gap.available_seq);if(available!==null&&available>materialized)return invalid();return{direction:choice(gap.direction,['from_peer','to_peer']),origin_device_id:uuid(gap.origin_device_id),materialized_seq:materialized,available_seq:available};})}:{}) };
}
function pairingChannel(observe: ObservePairing) {
  const channel = new Channel<unknown>();
  channel.onmessage = value => {
    try {
      const entry = object(value, ['endpoint', 'index', 'total', 'stage']);
      const total = integer(entry.total, 1, MAX_INVITATION_ENDPOINTS + 1);
      observe({ endpoint: endpointAddress(entry.endpoint), index: integer(entry.index, 1, total),
        total, stage: choice(entry.stage, PAIRING_STAGES) });
    } catch (error) {
      if (!(error instanceof BetaApiError)) throw error;
    }
  };
  return channel;
}

export function nativeBetaPeersClient(call: Call = (command, args) => invoke(command, args)): BetaPeersClient {
  return {
    supportsPairingProgress: true,
    async nearbyCandidates() {
      const value = await call('beta_peer_nearby_candidates');
      if (!Array.isArray(value) || value.length > 64) return invalid();
      const candidates = value.map(nearbyCandidate);
      if (new Set(candidates.map(candidate => `${candidate.device_id}:${candidate.fingerprint_sha256}`)).size !== candidates.length) return invalid();
      return candidates;
    },
    async networkEnabled() {
      return boolean(await call('beta_peer_network_enabled'));
    },
    async activity(background, lowPower) {
      await call('beta_peer_activity', { background, lowPower });
    },
    async environmentAlias() {
      return environmentAliasView(await call('beta_peer_get_environment_alias'));
    },
    async setEnvironmentAlias(alias) {
      const value=alias===null?null:aliasText(alias,true);
      return environmentAliasView(await call('beta_peer_set_environment_alias',{alias:value}));
    },
    async scanScopes() {
      const value = await call('beta_peer_scan_scopes');
      if (!Array.isArray(value) || value.length > 64) return invalid();
      const scopes = value.map(scanScope);
      if (new Set(scopes.map(scope => scope.scope_id)).size !== scopes.length) return invalid();
      return scopes;
    },
    async scanNearby(options) {
      if (!options || !Array.isArray(options.scopeIds) || options.scopeIds.length > MAX_SCAN_SCOPES) return invalid();
      const scopeIds = options.scopeIds.map(scopeId);
      if (scopeIds.some(id => !id) || new Set(scopeIds).size !== scopeIds.length) return invalid();
      const manualCidrs = options.manualCidrs ?? [];
      if (!Array.isArray(manualCidrs) || manualCidrs.length > MAX_SCAN_SCOPES) return invalid();
      const cidrs = manualCidrs.map(scanCidr).filter(cidr => cidr !== '');
      if (cidrs.some(cidr => cidr === '')) return invalid();
      return networkScan(await call('beta_peer_scan_start', { scopeIds, manualCidrs: cidrs }));
    },
    async scanStatus(scanId) {
      uuid(scanId);
      return networkScan(await call('beta_peer_scan_status', { scanId }));
    },
    async cancelScan(scanId) {
      uuid(scanId);
      return networkScan(await call('beta_peer_scan_cancel', { scanId }));
    },
    async status(profileId) {
      const raw = object(await call('beta_peer_status', { profileId }), ['runtime_id','device_id','profile_id','network_enabled','local_addresses','peers'], ['supports_address_sync']);
      if (raw.profile_id !== profileId || !Array.isArray(raw.peers) || raw.peers.length > 256) return invalid();
      const peers = raw.peers.map(peer);
      if (new Set(peers.map(peer => peer.device_id)).size !== peers.length) return invalid();
      return { runtime_id:uuid(raw.runtime_id),device_id:uuid(raw.device_id),profile_id:uuid(raw.profile_id),network_enabled:boolean(raw.network_enabled),local_addresses:strings(raw.local_addresses),peers,
        ...('supports_address_sync' in raw ? { supports_address_sync: boolean(raw.supports_address_sync) } : {}),
      };
    },
    async setEnabled(enabled) { await call('beta_peer_set_enabled', { enabled }); },
    async createInvitation(profileId, peerDeviceId) {
      const raw = object(await call('beta_peer_create_invitation', { profileId, ...(peerDeviceId ? { peerDeviceId } : {}) }), ['invitation_text','invitation_id','expires_at_ms','local_addresses']);
      return { invitation_text:text(raw.invitation_text,32768),invitation_id:uuid(raw.invitation_id),expires_at_ms:integer(raw.expires_at_ms),local_addresses:strings(raw.local_addresses) };
    },
    async requestConfirmation(profileId, peerDeviceId, pendingRevision, invitationText, address) {
      await call('beta_peer_request_confirmation', { profileId: uuid(profileId), peerDeviceId: uuid(peerDeviceId),
        pendingRevision: hash(pendingRevision), invitationText: text(invitationText, 16384), address: endpointAddress(address) });
    },
    async sendInvitation(profileId, peerDeviceId, fingerprintSha256, address) {
      if (!profileId || !peerDeviceId) return invalid();
      const raw = object(await call('beta_peer_send_invitation', { profileId, peerDeviceId, fingerprintSha256, address }), ['invitation_text', 'invitation_id', 'expires_at_ms', 'local_addresses']);
      return { invitation_text: text(raw.invitation_text, 32768), invitation_id: uuid(raw.invitation_id), expires_at_ms: integer(raw.expires_at_ms), local_addresses: strings(raw.local_addresses) };
    },
    async receivedInvitations() {
      const value = await call('beta_peer_received_invitations');
      if (!Array.isArray(value) || value.length > 8) return invalid();
      return value.map(receivedInvitation);
    },
    async acceptReceivedInvitation(invitationId) {
      uuid(invitationId);
      const raw = object(await call('beta_peer_accept_received_invitation', { invitationId }), ['invitation_text', 'invitation_id', 'expires_at_ms', 'local_addresses']);
      return { invitation_text: text(raw.invitation_text, 32768), invitation_id: uuid(raw.invitation_id), expires_at_ms: integer(raw.expires_at_ms), local_addresses: strings(raw.local_addresses) };
    },
    async declineReceivedInvitation(invitationId) {
      uuid(invitationId);
      await call('beta_peer_decline_received_invitation', { invitationId });
    },
    async inspectInvitation(invitationText, onProgress) {
      const value = await call('beta_peer_inspect_invitation', {
        invitationText, ...(onProgress ? { onProgress: pairingChannel(onProgress) } : {}),
      });
      const raw = object(value, ['profile_id','profile_name','issuer_device_id','fingerprint_sha256','expires_at_ms','compatible','endpoints'],
        ['requires_replacement','issuer_alias','profile_exists','pairing_action','preview_revision']);
      return { profile_id:uuid(raw.profile_id),profile_name:text(raw.profile_name,256),issuer_device_id:uuid(raw.issuer_device_id),fingerprint_sha256:hash(raw.fingerprint_sha256),expires_at_ms:integer(raw.expires_at_ms),compatible:boolean(raw.compatible),endpoints:endpointReports(raw.endpoints),
        ...('profile_exists' in raw ? {profile_exists:boolean(raw.profile_exists)} : {}),
        ...('preview_revision' in raw ? {preview_revision:hash(raw.preview_revision)} : {}),
        ...('pairing_action' in raw ? {pairing_action:choice(raw.pairing_action,['join_profile','connect_device','resume','replace','already_connected'] as const)} : {}),
        ...('issuer_alias' in raw ? {issuer_alias:aliasText(raw.issuer_alias)} : {}),
        ...('requires_replacement' in raw ? {requires_replacement:boolean(raw.requires_replacement)} : {}) };
    },
    async joinInvitation(invitationText, dialAddress, previewRevision, onProgress) {
      let value: unknown;
      try { value = await call('beta_peer_join_invitation', { invitationText, ...(dialAddress?.trim() ? {dialAddress:dialAddress.trim()} : {}),
        ...(previewRevision !== undefined ? {previewRevision:hash(previewRevision)} : {}),
        ...(onProgress ? { onProgress: pairingChannel(onProgress) } : {}) }); }
      catch (failure) { throw joinFailure(failure); }
      const raw = object(value, ['profile_id','peer_device_id','state']);
      return { profile_id:uuid(raw.profile_id),peer_device_id:uuid(raw.peer_device_id),state:choice(raw.state,['pending','ready']) };
    },
    async sync(profileId, peerDeviceId, address) {
      if (address !== undefined) {
        try {
          address = endpointAddress(address.trim());
          if (Number(address.slice(address.lastIndexOf(':') + 1)) === 0) invalid();
        } catch {
          throw new BetaApiError('invalid_address', '请输入对方设备的 IP 和同步端口，例如 192.0.2.1:43344');
        }
      }
      await call('beta_peer_sync', {
        profileId, peerDeviceId, ...(address !== undefined ? { address } : {}),
      });
    },
    async cancelSync(profileId, peerDeviceId, attemptId) {
      return boolean(await call('beta_peer_sync_cancel', {
        profileId: uuid(profileId), peerDeviceId: uuid(peerDeviceId), attemptId: uuid(attemptId),
      }));
    },
    async setRoutePreference(profileId, peerDeviceId, memberGeneration, address, action, routeRevision) {
      await call('beta_peer_set_route_preference', {
        profileId: uuid(profileId), peerDeviceId: uuid(peerDeviceId), memberGeneration: integer(memberGeneration, 1),
        address: endpointAddress(address), action: choice(action, ['prefer','remove']), routeRevision: hash(routeRevision),
      });
    },
    async revoke(profileId, peerDeviceId, expectedGeneration) { await call('beta_peer_revoke', { profileId, peerDeviceId, expectedGeneration }); },
    async removeMember(profileId, peerDeviceId, expectedGeneration) { await call('beta_peer_remove_member', { profileId, peerDeviceId, expectedGeneration }); },
    async cancelJoin(profileId, peerDeviceId, expectedGeneration, pendingRevision) {
      if (!pendingRevision || !expectedGeneration) throw new BetaApiError('member_generation_stale', '请刷新后核对待确认的申请。');
      await call('beta_peer_cancel_pending', {
        profileId: uuid(profileId), peerDeviceId: uuid(peerDeviceId),
        expectedGeneration: integer(expectedGeneration, 1), pendingRevision: hash(pendingRevision),
      });
    },
    async forgetPairing(profileId, peerDeviceId) {
      await call('beta_peer_forget_pairing', { profileId, peerDeviceId });
    },
    async clearPairings(profileId) {
      uuid(profileId);
      await call('beta_peer_clear_profile_pairings', { profileId });
    },
    async pairingCheck(profileId) {
      const value = await call('beta_peer_pairing_check', { profileId });
      if (!Array.isArray(value) || value.length > 512) return invalid();
      return value.map(entry => {
        const item = object(entry, ['claim_id','profile_id','peer_device_id','can_rebuild']);
        if (typeof item.can_rebuild !== 'boolean') return invalid();
        return {
          claim_id: uuid(item.claim_id),
          profile_id: uuid(item.profile_id),
          peer_device_id: uuid(item.peer_device_id),
          can_rebuild: item.can_rebuild,
        };
      });
    },
    async repairPairing(profileId, claimId) {
      await call('beta_peer_repair_pairing', { profileId, claimId });
    },
    async greetAddress(address) {
      const raw = object(await call('beta_peer_greet_address', { address }), ['address','device_id','fingerprint_sha256','service_version','schema'], ['effective_alias']);
      return { address:text(raw.address,64), device_id:uuid(raw.device_id), fingerprint_sha256:hash(raw.fingerprint_sha256), service_version:text(raw.service_version,16), schema:integer(raw.schema,0,1_000_000),
        ...('effective_alias' in raw ? {effective_alias:aliasText(raw.effective_alias)} : {}) };
    },
  };
}
