import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Copy, Info, Link2, Plus, RefreshCw, Send, ShieldOff, Trash2, Waypoints, X } from 'lucide-react';
import { PageShell } from '@/ui/app/components/PageShell';
import { SettingsSection } from '@/ui/app/components/settings/settings-section';
import { Divider, SettingRow } from '@/ui/app/components/settings-shared';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { EventTimestamp } from '@/ui/app/components/EventTimestamp';
import { useBetaNow } from './date-clock';
import { useBetaViewActive } from './view-activity';
import { errorMessage } from './drafts';
import { useBetaDateDisplayMode } from './preferences';
import { BetaPeerJoinError, joinFailureEndpointReports } from './peers-client';
import type { BetaEnvironmentAlias, BetaNearbyCandidate, BetaInvitation, BetaInvitationEndpointReport, BetaInvitationPreview, BetaJoinResult, BetaNetworkScan, BetaPairingRepair, BetaPeer, BetaPeerGreeting, BetaPeerStatus, BetaPeersClient, BetaReceivedInvitation, BetaScanScope } from './peers-client';
import { BetaNearbyDevices } from './NearbyDeviceCandidates';
import { BetaDeviceName } from './BetaDeviceName';
import { BetaEnvironmentAliasSetting } from './BetaEnvironmentAliasSetting';
import { useBetaDeviceNames } from './device-names';
import { peerFailureHeadline, PeerStageTimeline } from './PeerStageTimeline';
import { PeerAddressList } from './PeerAddressList';
import { PeerTopology } from './PeerTopology';
import { PeerSyncAddressInput, PeerSyncDetails } from './PeerSyncDetails';
import { BetaDiagnosticCopy } from './BetaDiagnosticCopy';
import { diagnosticErrorCode, redactedExchange, redactedSyncAttempt } from './peer-diagnostics';
import { betaAppVersion } from './app-identity';
import { resolveBuildHash } from '@/config/version-build-info';
import { readBetaMessageClipboard, writeBetaMessageClipboard } from './beta-message-clipboard';
import { Tooltip } from '@/components/ui/tooltip';

type Life = { active: boolean; requests: Record<string, ManualSyncRequest> };
type NearbySelection = { device_id: string; address: string };
type JoinFailureView = {
  endpoints: BetaInvitationEndpointReport[];
  code: string | null;
  observedAt: number;
};

type ManualSyncRequest = {
  life: Life;
  fingerprint: string;
  memberGeneration: number;
  startedAt: number;
  elapsedMs?: number;
  outcome?: 'returned' | 'failed';
  error?: string;
  code?: string | null;
};

function peerState(peer: BetaPeer, enabled: boolean, stale: boolean): string {
  if (stale) return '状态未更新，以下为上次读回的结果';
  if (peer.member_state === 'revoked') return '同步已停止';
  if (!enabled) return '设备同步已暂停';
  if (peer.member_state === 'pending') return '尚未建立数据同步';
  if (peer.connection_state === 'connecting') return '正在连接';
  if (peer.connection_state === 'syncing') return '正在同步记录';
  if (peer.connection_state === 'error') return '连接需要处理';
  if (peer.member_issue) return '本机授权需要处理';
  if (!peer.endpoints.length && peer.last_sync_at_ms === null) return '已配对，本机尚无保存的地址';
  if (peer.connection_state === 'waiting') return '等待设备恢复连接';
  if (peer.last_sync_at_ms === null) return '等待首次数据确认';
  if (peer.event_sync !== 'complete') return '记录待补齐';
  if (peer.originals_sync === 'complete') return '记录与原件已补齐';
  if (peer.originals_sync === 'pending') return '记录已补齐，原件按需';
  return '记录已补齐，原件状态待确认';
}
function membershipState(peer: BetaPeer): string {
  if (peer.member_state === 'revoked') return '成员资格已撤销';
  if (peer.member_state === 'pending') return '成员资格待确认';
  return '成员资格已接受';
}
const ALIAS_SOURCE_LABEL: Record<BetaPeer['alias_source'], string> = {
  custom: '自定义名称',
  os_default: '系统默认名称',
  stable_id: '稳定短标识',
};
function peerAliasState(peer: BetaPeer): string {
  if (peer.alias_verification === 'confirmed') {
    const at = peer.alias_confirmed_at_ms === null
      ? ''
      : `，确认于 ${new Date(peer.alias_confirmed_at_ms).toLocaleString()}`;
    return `名称与配对身份一致${at}`;
  }
  if (peer.alias_verification === 'signed') return '名称签名有效，等待与配对设备核对';
  return '尚未收到签名名称，当前显示稳定短标识';
}
const ENDPOINT_DISPOSITION_LABEL: Record<BetaInvitationEndpointReport['disposition'], string> = {
  attempted: '已尝试',
  skipped: '已跳过',
  reachable: '安全身份可达，尚未加入',
  identity_mismatch: '身份指纹不符，未加入',
  unreachable: '地址不可达',
  protocol_mismatch: '协议不兼容',
};
function invitationEndpointSummary(report: BetaInvitationEndpointReport): string {
  if (report.disposition === 'attempted') {
    if (report.error_code === 'join_confirmation_lost') return '本机已保存授权，最后确认中断（join_confirmation_lost）';
    if (report.error_code === 'peer_timeout') return '已核验身份，加入期间等待超时（peer_timeout）';
    if (report.error_code === 'connection_lost') return '已核验身份，加入期间连接中断（connection_lost）';
    if (report.error_code === 'unreachable') return '加入未完成，旧版未区分原因（unreachable）';
  }
  const label = report.disposition === 'protocol_mismatch' && report.error_code === 'tls_handshake_failed'
    ? '安全身份验证失败'
    : ENDPOINT_DISPOSITION_LABEL[report.disposition] ?? report.disposition;
  return report.error_code ? `${label}（${report.error_code}）` : label;
}
function buildInvitationDiagnostic(preview: BetaInvitationPreview, failure: JoinFailureView | null, accepted = false): string {
  const endpoints = (failure?.endpoints ?? preview.endpoints).map(row => ({
    ...row, error_code: row.error_code ? diagnosticErrorCode(row.error_code) ?? 'unknown' : null,
  }));
  const endpointCounts = new Map<string, number>();
  for (const report of endpoints) {
    const summary = invitationEndpointSummary(report);
    endpointCounts.set(summary, (endpointCounts.get(summary) ?? 0) + 1);
  }
  const lines = [
    '邀请检查结果',
    '结构：邀请格式与签名有效',
    `协议/schema：${preview.compatible ? '兼容' : '不兼容'}`,
    accepted ? '本机成员资格已确认，打开档案与数据交换另行核对' : failure
      ? `上次加入尝试：${failure.observedAt} · ${failure.code ?? 'unknown'} · ${failure.code === 'join_confirmation_lost' ? '本机已保存授权，最后确认中断' : '成员资格需读回'}` : '检查阶段尚未提交加入',
    `连接来源结果（不含地址）：${[...endpointCounts.entries()].map(([summary, count]) => `${summary}×${count}`).join('、') || '暂无结果'}`,
    ...endpoints.map((row, index) => `路径 ${index + 1}：${row.disposition} · ${row.error_code ?? '无错误码'} · ${row.elapsed_ms} ms`),
  ];
  return lines.join('\n');
}
const SCAN_SCOPE_KIND_LABEL: Record<BetaScanScope['kind'], string> = {
  physical_lan: '物理局域网',
  easytier: 'EasyTier',
  overlay: '覆盖网（未验证，可能为 EasyTier）',
  other: '其他接口',
  manual: '手动范围',
};
const SCAN_REASON_LABEL: Record<string, string> = {
    loopback: '回环接口，默认不扫描',
    virtual_interface: '虚拟接口（WSL/容器/虚拟网卡），默认不扫描',
    link_local_address: '链路本地地址，默认不扫描',
    unspecified_address: '未指定地址',
    multicast_address: '组播地址',
    broadcast_address: '广播地址',
    ipv6_not_scanned: 'IPv6 保留，不参与有界扫描',
    invalid_netmask: '接口子网掩码无效，未扫描',
    scope_too_broad: '接口范围超过 /8，请手动缩小扫描 CIDR',
    no_remote_hosts: '该接口范围没有其他主机',
    scope_limit: '已达扫描接口上限（8 个）',
};
function scanScopeReasonLabel(reason: string): string {
  return knownScanReason(reason) ? SCAN_REASON_LABEL[reason] : '未识别的范围限制';
}
function knownScanReason(reason: string) {
  return Object.prototype.hasOwnProperty.call(SCAN_REASON_LABEL, reason);
}
function canonicalScanCidr(value: string): string | null {
  const match=/^\s*(\d{1,3}(?:\.\d{1,3}){3})\/(\d{1,2})\s*$/.exec(value);
  if(!match)return null;
  const octets=match[1].split('.').map(Number),prefix=Number(match[2]);
  if(octets.some(octet=>octet<0||octet>255)||prefix<8||prefix>32)return null;
  const ip=octets.reduce((result,octet)=>((result<<8)|octet)>>>0,0);
  const mask=prefix===0?0:(0xffffffff<<(32-prefix))>>>0;
  const network=(ip&mask)>>>0;
  const address=[24,16,8,0].map(shift=>(network>>>shift)&255).join('.');
  return `${address}/${prefix}`;
}
// Redaction contract: a scan diagnostic copies only bounded counts, the stage,
// cancellation state, a stable short scan prefix and whitelisted scope reason
// codes. Full scan ids, interface names, networks and open-port endpoints are
// never copied into clipboard diagnostics.
function buildScanDiagnostic(scan: BetaNetworkScan | null, scopes: readonly BetaScanScope[], error: string, networkError: string): string {
  const kindCount = (kind: BetaScanScope['kind']) =>
    scopes.filter(scope => scope.eligible && scope.kind === kind).length;
  const reasonCounts = new Map<string, number>();
  for (const scope of scopes) {
    if (!scope.eligible && scope.reason) {
      const reason = knownScanReason(scope.reason) ? scope.reason : 'unknown';
      reasonCounts.set(reason, (reasonCounts.get(reason) ?? 0) + 1);
    }
  }
  const reasons = [...reasonCounts.entries()]
    .map(([reason, count]) => `${reason}×${count}`)
    .join('、') || '无';
  const lines = [
    '附近扫描诊断',
    ...(scan ? [
      `扫描标识：${scan.scan_id.slice(0, 8)}…`,
      `阶段：${scan.stage}`,
      `尝试：${scan.attempted} · TCP 端口开放：${scan.discovered} · Beta Peer Transport 握手：${scan.peer_transport_count} · 跳过：${scan.skipped}`,
      `已取消：${scan.cancelled ? '是' : '否'}`,
      `开放 TCP 地址样本：${scan.discovered_addresses.length} 个（地址已从诊断中省略）`,
    ] : ['扫描尚未完成']),
    `可选范围：${scopes.filter(scope => scope.eligible).length} 个（物理局域网 ${kindCount('physical_lan')}、EasyTier ${kindCount('easytier')}、覆盖网 ${kindCount('overlay')}、手动 ${kindCount('manual')}、其他 ${kindCount('other')}）`,
    `不可用范围原因：${reasons}`,
    ...(error ? ['错误：扫描失败或进度未确认'] : []),
    ...(networkError ? ['设备同步状态：读取失败'] : []),
  ];
  return lines.join('\n');
}
export function BetaPeersPage({ peers, profileId, profileName, runtimeId, deviceId, onJoined, onEventsChanged, visible = true, copyText = writeBetaMessageClipboard, readClipboardText = readBetaMessageClipboard }: {
  peers: BetaPeersClient | null;
  profileId: string;
  profileName: string;
  runtimeId: string;
  deviceId: string;
  onJoined: (profileId: string) => Promise<void>;
  onEventsChanged?: (profileId: string) => void;
  visible?: boolean;
  copyText?: (value: string) => Promise<void>;
  readClipboardText?: () => Promise<string>;
}) {
  const scope = useMemo(() => ({ peers, profileId, runtimeId, deviceId }), [peers, profileId, runtimeId, deviceId]);
  const names = useBetaDeviceNames(deviceId);
  const [localAlias, setLocalAlias] = useState<BetaEnvironmentAlias | null>(null);
  const localName = names.label(deviceId, localAlias?.device_id === deviceId ? localAlias.effective_alias : undefined);
  const peerLabel = (peer: BetaPeer) => names.label(peer.device_id, peer.effective_alias);
  const currentScope = useRef(scope); currentScope.current = scope;
  const lifecycle = useRef<Life | null>(null);
  const [status, setStatus] = useState<BetaPeerStatus | null>(null);
  function publicName(id: string, fingerprint: string, alias?: string | null) {
    const member = status?.peers.find(peer => peer.device_id === id && peer.fingerprint_sha256 === fingerprint
      && peer.member_state === 'ready' && !peer.member_issue);
    if (member) return names.label(id, alias ?? member.effective_alias);
    return alias ?? `外心 ${id.slice(0, 8)}`;
  }
  const [statusReadAt, setStatusReadAt] = useState<number | null>(null);
  const [syncRequests, setSyncRequests] = useState<Record<string, ManualSyncRequest>>({});
  const greetingRevision = useRef(0);
  const [acceptedPreview, setAcceptedPreview] = useState<BetaInvitationPreview | null>(null);
  const [nearby, setNearby] = useState<BetaNearbyCandidate[]>([]);
  const [nearbyError, setNearbyError] = useState('');
  const [error, setError] = useState('');
  const [errorCode, setErrorCode] = useState('');
  const [statusError, setStatusError] = useState('');
  const [notice, setNotice] = useState('');
  const [operation, setOperation] = useState<string | null>(null);
  const [created, setCreated] = useState<BetaInvitation | null>(null);
  const [invitationText, setInvitationText] = useState('');
  const [clipboardReadError, setClipboardReadError] = useState('');
  const [dialAddress, setDialAddress] = useState('');
  const [scanSelection, setScanSelection] = useState<{ address: string; fingerprint: string | null } | null>(null);
  const peerCards = useRef(new Map<string, HTMLElement>());
  const invitationInput = useRef<HTMLTextAreaElement>(null);
  const [nearbySelection, setNearbySelection] = useState<NearbySelection | null>(null);
  const [nearbyCandidate, setNearbyCandidate] = useState<BetaNearbyCandidate | null>(null);
  const [received, setReceived] = useState<BetaReceivedInvitation[]>([]);
  const [receivedError, setReceivedError] = useState('');
  const [sendingTo, setSendingTo] = useState<string | null>(null);
  const [showDialAddress, setShowDialAddress] = useState(false);
  const [preview, setPreview] = useState<BetaInvitationPreview | null>(null);
  const [joinFailure, setJoinFailure] = useState<JoinFailureView | null>(null);
  const [pendingJoin, setPendingJoin] = useState<string | null>(null);
  const [revoke, setRevoke] = useState<BetaPeer | null>(null);
  const [remove, setRemove] = useState<BetaPeer | null>(null);
  const [confirmClearPairings, setConfirmClearPairings] = useState(false);
  const [forget, setForget] = useState<{ profileId: string; profileName: string; deviceId: string } | null>(null);
  const networkReadSequence = useRef(0);
  const [copyingInvitationId, setCopyingInvitationId] = useState<string | null>(null);
  const inputRevision = useRef(0);
  const operationFlight = useRef<Life | null>(null);
  const copySequence = useRef(0);
  const eventsChanged = useRef(onEventsChanged); eventsChanged.current = onEventsChanged;
  const observedSync = useRef<string | null>(null);
  const readSequence = useRef(0);
  const nearbyReadSequence = useRef(0);
  const scanSequence = useRef(0);
  const scanTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const scanFailuresRef = useRef(0);
  const scanScopesLoaded = useRef(false);
  const [scanScopes, setScanScopes] = useState<BetaScanScope[]>([]);
  const [scanScopesError, setScanScopesError] = useState('');
  const [selectedScopeIds, setSelectedScopeIds] = useState<string[]>([]);
  const [manualCidr, setManualCidr] = useState('');
  const [typedAddress, setTypedAddress] = useState('');
  const [greeting, setGreeting] = useState<BetaPeerGreeting | null>(null);
  const [greetingError, setGreetingError] = useState('');
  const [greetingBusy, setGreetingBusy] = useState(false);
  const [repairs, setRepairs] = useState<BetaPairingRepair[]>([]);
  const [repairsError, setRepairsError] = useState('');
  const [networkEnabled, setNetworkEnabled] = useState<boolean | null>(null);
  const [networkEnabledError, setNetworkEnabledError] = useState('');
  const [scan, setScan] = useState<BetaNetworkScan | null>(null);
  const [scanError, setScanError] = useState('');
  const [scanBusy, setScanBusy] = useState(false);
  const [scanPollPaused, setScanPollPaused] = useState(false);
  const [showUnverifiedAddresses, setShowUnverifiedAddresses] = useState(false);
  const observing = useBetaViewActive(visible);
  const now = useBetaNow(observing); const dateMode = useBetaDateDisplayMode();
  const isCurrent = (life: Life) => life.active && lifecycle.current === life && currentScope.current === scope;
  function syncRequestFor(peer: BetaPeer) {
    const request = syncRequests[peer.device_id];
    return request && isCurrent(request.life) && request.memberGeneration === peer.member_generation
      && request.fingerprint === peer.fingerprint_sha256 ? request : null;
  }
  async function refresh(life: Life) {
    if (!peers || !profileId) return;
    const sequence = ++readSequence.current;
    let result: BetaPeerStatus;
    try { result = await peers.status(profileId); }
    catch (failure) { if (!isCurrent(life) || sequence !== readSequence.current) return; throw failure; }
    if (!isCurrent(life) || sequence !== readSequence.current) return;
    if (result.device_id !== deviceId || result.runtime_id !== runtimeId || result.profile_id !== profileId) {
      throw new Error('本机服务或档案已切换，请重新连接后查看同步状态');
    }
    const members = new Map(result.peers.map(peer => [peer.device_id, peer]));
    for (const [id, request] of Object.entries(life.requests)) {
      const peer = members.get(id);
      if (!result.network_enabled || peer?.member_state !== 'ready' || peer.member_generation !== request.memberGeneration
        || peer.fingerprint_sha256 !== request.fingerprint) delete life.requests[id];
    }
    setSyncRequests({ ...life.requests });
    setStatus(result);
    setStatusReadAt(Date.now());
    setStatusError('');
    // A partial exchange may already have committed local facts even when the
    // new catalog is pending or the address update failed afterwards.
    const confirmed = result.peers.filter(peer => peer.last_sync_at_ms !== null
      && (peer.event_sync === 'complete' || (peer.last_exchange?.received_facts ?? 0) > 0))
      .map(peer => `${peer.device_id}:${peer.last_sync_at_ms}`).sort().join('|');
    if (confirmed && confirmed !== observedSync.current) eventsChanged.current?.(profileId);
    observedSync.current = confirmed;
    if (peers.pairingCheck) {
      try {
        const found = await peers.pairingCheck(profileId);
        if (!isCurrent(life) || sequence !== readSequence.current) return;
        setRepairs(found);
        setRepairsError('');
      } catch (failure) {
        if (!isCurrent(life) || sequence !== readSequence.current) return;
        setRepairs([]);
        setRepairsError(errorMessage(failure));
      }
    }
  }
  /** Ask who is at an address the user typed. Broadcast discovery never leaves
   * one link, so this is the only route to a device behind an overlay. */
  async function greetTypedAddress(life: Life) {
    if (!peers?.greetAddress) return;
    const address = typedAddress.trim();
    if (!address) { setGreetingError('请先填写对方的 IP:端口。'); return; }
    const revision = ++greetingRevision.current;
    const current = () => isCurrent(life) && revision === greetingRevision.current;
    setGreetingBusy(true);
    setGreetingError('');
    setGreeting(null);
    try {
      const result = await peers.greetAddress(address);
      if (current()) setGreeting(result);
    } catch (failure) {
      if (current()) setGreetingError(`这个地址没有回答外心的设备身份：${errorMessage(failure)}`);
    } finally {
      if (current()) setGreetingBusy(false);
    }
  }
  async function refreshNearby(life: Life) {
    if (!peers) return;
    const sequence = ++nearbyReadSequence.current;
    let result: BetaNearbyCandidate[];
    try { result = await peers.nearbyCandidates(); }
    catch (failure) { if (!isCurrent(life) || sequence !== nearbyReadSequence.current) return; throw failure; }
    if (!isCurrent(life) || sequence !== nearbyReadSequence.current) return;
    setNearby(result);
    setNearbyError('');
  }
  function selectScannedAddress(address: string, fingerprint: string | null) {
    setNearbySelection(null);
    setNearbyCandidate(null);
    setScanSelection({ address, fingerprint });
    setDialAddress(address);
    setShowDialAddress(true);
    setNotice(fingerprint ? '' : '该地址仅确认 TCP 端口开放；检查邀请时仍会严格核对 TLS 指纹。');
    inputRevision.current++;
  }
  function selectNearbyCandidate(candidate: BetaNearbyCandidate, address: string) {
    setScanSelection(null);
    setNearbySelection({ device_id: candidate.device_id, address });
    setNearbyCandidate(candidate);
    setDialAddress(address);
    setShowDialAddress(false);
    setPreview(null);
    setJoinFailure(null);
    setPendingJoin(null);
    inputRevision.current++;
    setNotice('已选中设备；可以立即发出邀请，或先确认本机档案名。');
  }
  /** The direct path: one click on a discovered device hands it the invitation.
   * The click is the authorization; the recipient still confirms on its side. */
  async function sendDirectInvitation(life: Life, selection: NearbySelection, candidate: { fingerprint_sha256: string; effective_alias?: string }) {
    if (!peers?.sendInvitation || !profileId) return;
    setSendingTo(selection.device_id);
    try {
      const invitation = await peers.sendInvitation(
        profileId,
        selection.device_id,
        candidate.fingerprint_sha256,
        selection.address,
      );
      if (!isCurrent(life)) return;
      // Reuse the one publishing path so the copy fallback and its failure
      // text stay identical to the manual flow. Await it: the copy sets its own
      // notice, and the delivery result must be the last word, not overwritten.
      setCreated(invitation);
      await copyInvitation(life, invitation, true);
      if (!isCurrent(life)) return;
      setNotice(`邀请已直接送达 ${publicName(selection.device_id, candidate.fingerprint_sha256, candidate.effective_alias)}；对方确认后才会建立同步。`);
      await refreshNearby(life);
    } finally {
      if (isCurrent(life)) setSendingTo(null);
    }
  }
  async function refreshReceived(life: Life) {
    if (!peers?.receivedInvitations) { setReceived([]); return; }
    let result: BetaReceivedInvitation[];
    try { result = await peers.receivedInvitations(); }
    catch (failure) {
      // A host too old to answer simply has no inbox; that is not an error.
      if (!isCurrent(life)) return;
      setReceived([]);
      setReceivedError(failure instanceof BetaPeerJoinError ? '' : errorMessage(failure));
      return;
    }
    if (!isCurrent(life)) return;
    setReceivedError('');
    setReceived(result);
  }
  async function acceptReceived(life: Life, invitationId: string) {
    if (!peers?.acceptReceivedInvitation) return;
    const sender = received.find(item => item.invitation_id === invitationId);
    const invitation = await peers.acceptReceivedInvitation(invitationId);
    if (!isCurrent(life)) return;
    // Hand the text to the ordinary inspect path; joining still needs the
    // separate confirm step.
    inputRevision.current++;
    const revision = inputRevision.current;
    setInvitationText(invitation.invitation_text);
    setPreview(null);
    setJoinFailure(null);
    setPendingJoin(null);
    setNearbySelection(null); setNearbyCandidate(null); setScanSelection(null); setDialAddress(''); setShowDialAddress(false);
    await refreshReceived(life);
    await inspectInvitationText(life, invitation.invitation_text, revision, sender);
    if (isCurrent(life) && revision === inputRevision.current) {
      setNotice('已接受这份邀请的文字；成员资格尚未接受，加入仍需单独确认。');
    }
  }
  async function declineReceived(life: Life, invitationId: string) {
    await peers?.declineReceivedInvitation?.(invitationId);
    if (!isCurrent(life)) return;
    await refreshReceived(life);
    if (isCurrent(life)) setNotice('已忽略这份邀请；邀请方不会看到拒绝，可以重新邀请。');
  }
  async function loadScanScopes(life: Life) {
    if (!peers || scanScopesLoaded.current) return;
    let result: BetaScanScope[];
    try { result = await peers.scanScopes(); }
    catch (failure) {
      if (isCurrent(life)) { scanScopesLoaded.current = false; setScanScopesError(errorMessage(failure)); }
      return;
    }
    if (!isCurrent(life)) return;
    scanScopesLoaded.current = true;
    setScanScopesError('');
    setScanScopes(result);
    setSelectedScopeIds(result.filter(scope => scope.eligible).map(scope => scope.scope_id));
  }
  async function refreshNetworkEnabled(life: Life) {
    if (!peers) return;
    const sequence = ++networkReadSequence.current;
    const current = () => isCurrent(life) && sequence === networkReadSequence.current;
    try {
      const enabled = await peers.networkEnabled();
      if (current()) { setNetworkEnabled(enabled); setNetworkEnabledError(''); }
    } catch (failure) {
      // Keep the last known truth; a read failure must not silently unlock or
      // lock the scan gate.
      if (current()) setNetworkEnabledError(errorMessage(failure));
    }
  }
  function retryNetworkEnabled() {
    setNetworkEnabledError('');
    const life = lifecycle.current;
    if (life) void refreshNetworkEnabled(life);
  }
  function retryScanScopes() {
    scanScopesLoaded.current = false;
    setScanScopesError('');
    const life = lifecycle.current;
    if (life) void loadScanScopes(life);
  }
  async function inspectInvitationText(life: Life, text: string, revision: number, sender?: BetaReceivedInvitation) {
    let result: BetaInvitationPreview;
    try { result = await peers!.inspectInvitation(text.trim()); }
    catch (failure) {
      if (!isCurrent(life) || revision !== inputRevision.current) return;
      throw failure;
    }
    if (!isCurrent(life) || revision !== inputRevision.current) return;
    if (nearbySelection && nearbySelection.device_id !== result.issuer_device_id) {
      setNearbySelection(null); setDialAddress(''); setShowDialAddress(false);
      setNotice('所选候选设备与完整邀请的身份不一致，已清除候选地址。');
    }
    if (!result.issuer_alias && sender?.sender_alias && sender.sender_device_id === result.issuer_device_id
      && sender.sender_fingerprint_sha256 === result.fingerprint_sha256) {
      result = { ...result, issuer_alias: sender.sender_alias };
    }
    setPreview(result);
    setJoinFailure(null);
  }
  async function pasteClipboardAndInspectInvitation() {
    await perform('inspect', async life => {
      setClipboardReadError('');
      const beforeRead = inputRevision.current;
      let text: string;
      try { text = await readClipboardText(); }
      catch {
        if (isCurrent(life) && beforeRead === inputRevision.current) setClipboardReadError('无法读取剪贴板文字；请检查系统权限，或在邀请框中直接使用系统粘贴。');
        return;
      }
      if (!isCurrent(life) || beforeRead !== inputRevision.current) return;
      const invitation = text.trim();
      if (appliedJoin && invitation === invitationText.trim()) {
        setNotice('本机已保存配对，请直接打开已加入的档案。');
        return;
      }
      if (!invitation) {
        setClipboardReadError('剪贴板中没有可检查的文本；请在邀请框中手动粘贴完整邀请。');
        return;
      }
      if (invitation.length > 32768) {
        setClipboardReadError('剪贴板文本超过 32,768 个字符上限，未执行检查；请确认复制的是完整邀请。');
        return;
      }
      inputRevision.current++;
      const revision = inputRevision.current;
      setInvitationText(invitation);
      setPreview(null);
      setJoinFailure(null);
      setPendingJoin(null);
      if (!nearbySelection && !scanSelection) { setDialAddress(''); setShowDialAddress(false); }
      try {
        await inspectInvitationText(life, invitation, revision);
      } catch {
        if (isCurrent(life) && revision === inputRevision.current) {
          setClipboardReadError('邀请已粘贴到文本框，但检查未完成；文本已保留，可重试“检查邀请”。');
          return;
        }
      }
      if (isCurrent(life) && revision === inputRevision.current) {
        setClipboardReadError('');
        setNotice('剪贴板邀请已检查；成员资格尚未接受，加入仍需单独确认。');
      }
    });
  }
  function toggleScope(scopeId: string, selected: boolean) {
    setSelectedScopeIds(current => selected
      ? (current.includes(scopeId) ? current : [...current, scopeId])
      : current.filter(id => id !== scopeId));
  }
  function stopScanPolling() {
    if (scanTimer.current) { clearTimeout(scanTimer.current); scanTimer.current = undefined; }
  }
  async function pollScan(life: Life, scanId: string, sequence: number) {
    if (!isCurrent(life) || sequence !== scanSequence.current) return;
    let result: BetaNetworkScan;
    try { result = await peers!.scanStatus(scanId); }
    catch (failure) {
      if (!isCurrent(life) || sequence !== scanSequence.current) return;
      scanFailuresRef.current += 1;
      if (scanFailuresRef.current <= 3) {
        setScanError(`读取扫描进度失败（第 ${scanFailuresRef.current} 次重试）；后台扫描仍可能运行。`);
        setScanBusy(true);
        setScanPollPaused(false);
        scanTimer.current = setTimeout(() => { void pollScan(life, scanId, sequence); }, 400);
        return;
      }
      setScanError('扫描进度读取持续失败；后台扫描仍可能运行。可继续读取、取消扫描或复制诊断。');
      setScanBusy(true);
      setScanPollPaused(true);
      stopScanPolling();
      return;
    }
    if (!isCurrent(life) || sequence !== scanSequence.current) return;
    scanFailuresRef.current = 0;
    setScanError('');
    setScan(result);
    if (result.finished_at_ms === 0) {
      setScanBusy(true);
      setScanPollPaused(false);
      scanTimer.current = setTimeout(() => { void pollScan(life, scanId, sequence); }, 500);
    } else {
      setScanBusy(false);
      setScanPollPaused(false);
      stopScanPolling();
      if (result.discovered > 0) await refreshNearby(life);
    }
  }
  function resumeScanPolling() {
    if (!scan || scan.finished_at_ms !== 0) return;
    scanFailuresRef.current = 0;
    setScanError('');
    setScanPollPaused(false);
    const life = lifecycle.current;
    if (life) void pollScan(life, scan.scan_id, scanSequence.current);
  }
  async function startScan(life: Life) {
    if (!peers) return;
    if (networkEnabled === false) {
      setScanError('请先开启设备同步后才能扫描附近设备。');
      return;
    }
    const sequence = ++scanSequence.current;
    stopScanPolling();
    scanFailuresRef.current = 0;
    setScanError('');
    setScanPollPaused(false);
    const cidr = manualCidr.trim();
    const manualNetwork = canonicalScanCidr(cidr);
    const duplicatesSelectedScope = !!manualNetwork && scanScopes.some(scope =>
      selectedScopeIds.includes(scope.scope_id) && scope.network === manualNetwork,
    );
    if (cidr && selectedScopeIds.length >= 8 && !duplicatesSelectedScope) {
      setScanError('最多扫描 8 个范围；手动 CIDR 会优先探测，请先取消勾选至少一个自动范围。');
      setScanBusy(false);
      return;
    }
    let result: BetaNetworkScan;
    try {
      result = await peers.scanNearby({ scopeIds: selectedScopeIds, ...(cidr ? { manualCidrs: [cidr] } : {}) });
    } catch (failure) {
      if (!isCurrent(life) || sequence !== scanSequence.current) return;
      setScanError(errorMessage(failure));
      setScanBusy(false);
      return;
    }
    if (!isCurrent(life) || sequence !== scanSequence.current) return;
    setScan(result);
    setScanBusy(result.finished_at_ms === 0);
    setScanPollPaused(false);
    if (result.finished_at_ms === 0) void pollScan(life, result.scan_id, sequence);
  }
  async function cancelScan(life: Life) {
    if (!peers || !scan) return;
    const sequence = scanSequence.current;
    scanFailuresRef.current = 0;
    try {
      const result = await peers.cancelScan(scan.scan_id);
      if (!isCurrent(life) || sequence !== scanSequence.current) return;
      setScan(result);
      setScanBusy(result.finished_at_ms === 0);
      setScanPollPaused(false);
      if (result.finished_at_ms === 0) void pollScan(life, result.scan_id, sequence);
    } catch (failure) {
      if (isCurrent(life) && sequence === scanSequence.current) setScanError(errorMessage(failure));
    }
  }
  const scanDiagnostic = <BetaDiagnosticCopy key={scan?.scan_id ?? scanSequence.current} label="扫描" success="附近扫描诊断已复制"
    copyText={copyText} snapshot={() => buildScanDiagnostic(scan, scanScopes, scanError || scanScopesError, networkEnabledError)}/>;
  useEffect(() => {
    const life: Life = { active: true, requests: {} }; lifecycle.current = life;
    setStatus(null); setNearby([]); setNearbyError(''); setNearbySelection(null); setNearbyCandidate(null); setError(''); setStatusError(''); setNotice(''); setOperation(null); setCreated(null); setPreview(null); setJoinFailure(null); setInvitationText(''); setClipboardReadError(''); setDialAddress(''); setShowDialAddress(false); setPendingJoin(null); setRevoke(null); setRemove(null); setCopyingInvitationId(null); setReceived([]); setReceivedError(''); setSendingTo(null); observedSync.current = null; inputRevision.current++; copySequence.current++;
    setConfirmClearPairings(false); setForget(null); setRepairs([]); setRepairsError('');
    setAcceptedPreview(null);
    setScanSelection(null);
    setSyncRequests({});
    greetingRevision.current++; setGreetingBusy(false); setTypedAddress(''); setGreeting(null); setGreetingError('');
    scanSequence.current++; scanScopesLoaded.current = false; scanFailuresRef.current = 0; setScanScopes([]); setScanScopesError(''); setSelectedScopeIds([]); setManualCidr(''); setNetworkEnabled(null); setNetworkEnabledError(''); setScan(null); setScanError(''); setScanBusy(false); setScanPollPaused(false);
    if (scanTimer.current) { clearTimeout(scanTimer.current); scanTimer.current = undefined; }
    return () => { life.active = false; copySequence.current++; scanSequence.current++; if (scanTimer.current) { clearTimeout(scanTimer.current); scanTimer.current = undefined; } if (operationFlight.current === life) operationFlight.current = null; };
  }, [scope]);
  useEffect(() => {
    const life = lifecycle.current;
    if (!observing || !life) return;
    let timer: ReturnType<typeof setTimeout> | undefined; let stopped = false;
    const poll = async () => {
      void refreshNetworkEnabled(life);
      void loadScanScopes(life);
      if (profileId) {
        try { await refresh(life); }
        catch (failure) { if (isCurrent(life)) setStatusError(errorMessage(failure)); }
      }
      try { await refreshNearby(life); }
      catch (failure) { if (isCurrent(life)) setNearbyError(errorMessage(failure)); }
      try { await refreshReceived(life); }
      catch (failure) { if (isCurrent(life)) setReceivedError(errorMessage(failure)); }
      if (!stopped && isCurrent(life) && peers) timer = setTimeout(() => { void poll(); }, 2000);
    };
    void poll();
    return () => { stopped = true; if (timer) clearTimeout(timer); };
    // The memoized scope is the complete request owner. Status updates do not
    // restart the lifecycle or move an old P response into Q.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scope, observing]);
  // A request is local UI evidence, not a lock on the network owner. Pausing,
  // reading diagnostics and syncing another device remain independent actions.
  async function requestSync(peer: BetaPeer, address?: string) {
    const life = lifecycle.current;
    if (!life || !isCurrent(life) || !peers || !status?.network_enabled || statusError || peer.member_state !== 'ready') return;
    if (address !== undefined && status.supports_address_sync !== true) return;
    const id = peer.device_id;
    if (life.requests[id] && !life.requests[id].outcome) return;
    const request: ManualSyncRequest = {
      life, fingerprint: peer.fingerprint_sha256, memberGeneration: peer.member_generation, startedAt: Date.now(),
    };
    life.requests[id] = request;
    setSyncRequests({ ...life.requests });
    const startTick = performance.now();
    let result: ManualSyncRequest;
    try {
      if (address !== undefined) await peers.sync(profileId, id, address);
      else await peers.sync(profileId, id);
      result = { ...request, outcome: 'returned' };
    } catch (failure) {
      result = { ...request, outcome: 'failed', error: errorMessage(failure), code: diagnosticErrorCode(failure) };
    }
    if (!isCurrent(life) || life.requests[id] !== request) return;
    life.requests[id] = { ...result, elapsedMs: Math.round(performance.now() - startTick) };
    setSyncRequests({ ...life.requests });
    try { await refresh(life); }
    catch (failure) { if (isCurrent(life)) setStatusError(errorMessage(failure)); }
  }

  function syncDiagnostic(peer: BetaPeer) {
    const request = syncRequestFor(peer);
    const build = resolveBuildHash(import.meta.env.VITE_BUILD_HASH);
    return JSON.stringify({
      version: 2,
      exporter: { app_version: betaAppVersion, build: build === 'dev' ? null : build },
      observed_at_ms: statusReadAt, status_stale: !!statusError,
      network_enabled: status?.network_enabled ?? null,
      membership: peer.member_state, member_issue: diagnosticErrorCode(peer.member_issue),
      phase: peer.connection_state, last_error_code: diagnosticErrorCode(peer.last_error_code),
      saved_address_count: peer.endpoints.length,
      records: peer.event_sync, originals: peer.originals_sync, history_gap_count: peer.history_gaps?.length ?? null,
      last_confirmed_at_ms: peer.last_sync_at_ms,
      last_exchange: redactedExchange(peer.last_exchange),
      join_evidence: peer.join_evidence ?? null,
      last_outbound_attempt: redactedSyncAttempt(peer.last_outbound_attempt),
      last_manual_attempt: redactedSyncAttempt(peer.last_manual_attempt),
      manual_request: request && { started_at_ms: request.startedAt, elapsed_ms: request.elapsedMs ?? null,
        result: request.outcome ?? 'pending', error_code: request.code ?? null },
    }, null, 2);
  }
  async function perform(label: string, action: (life: Life) => Promise<void>) {
    const life = lifecycle.current;
    if (!peers || !life || operationFlight.current === life || !isCurrent(life)) return;
    operationFlight.current = life;
    setOperation(label); setError(''); setErrorCode(''); setNotice('');
    try { await action(life); }
    catch (failure) {
      if (isCurrent(life)) {
        setError(errorMessage(failure));
        // Keep the code as well as the sentence: a message can say what went
        // wrong, but only the code can decide which recovery to offer.
        setErrorCode(failure && typeof failure === 'object' && 'code' in failure && typeof failure.code === 'string'
          ? failure.code
          : '');
      }
    }
    finally { if (isCurrent(life)) { operationFlight.current = null; setOperation(null); } }
  }
  async function copyInvitation(life: Life, invitation: BetaInvitation, automatic: boolean) {
    const sequence = ++copySequence.current;
    setCopyingInvitationId(invitation.invitation_id);
    setError('');
    setNotice('');
    try {
      await copyText(invitation.invitation_text);
      if (!isCurrent(life) || sequence !== copySequence.current) return;
      setNotice(automatic ? '邀请已生成并复制到剪贴板' : '完整邀请已复制');
    } catch {
      if (!isCurrent(life) || sequence !== copySequence.current) return;
      setError(`${automatic ? '邀请已生成，但自动复制失败' : '邀请复制失败'}。完整邀请仍保留，请全选文本手动复制或重试。`);
    } finally {
      if (isCurrent(life) && sequence === copySequence.current) setCopyingInvitationId(null);
    }
  }
  function publishInvitation(life: Life, invitation: BetaInvitation) {
    setCreated(invitation);
    void copyInvitation(life, invitation, true);
  }
  async function join(life: Life) {
    if (!peers || !preview || scanConflict || appliedJoin) return;
    const expected = preview; const text = invitationText.trim(); const revision = inputRevision.current;
    if (nearbySelection && nearbySelection.device_id !== expected.issuer_device_id) {
      throw new Error('所选设备与完整邀请中的身份不一致，未加入档案');
    }
    if (Date.now() >= expected.expires_at_ms) {
      throw new Error('邀请已过期，未执行加入；请重新获取邀请。');
    }
    const address = dialAddress.trim()
      || expected.endpoints.find(report => report.disposition === 'reachable')?.endpoint;
    setJoinFailure(null);
    let result: BetaJoinResult;
    try { result = await (address ? peers.joinInvitation(text, address) : peers.joinInvitation(text)); }
    catch (failure) {
      if (!isCurrent(life) || revision !== inputRevision.current) return;
      const reports = failure instanceof BetaPeerJoinError ? failure.endpoints : joinFailureEndpointReports(failure);
      const code = diagnosticErrorCode(failure);
      setPendingJoin(null);
      setJoinFailure({ endpoints: reports ?? [], code, observedAt: Date.now() });
      if (code === 'join_confirmation_lost') {
        if (expected.profile_id === profileId) {
          try { await refresh(life); }
          catch (readFailure) { if (isCurrent(life)) setStatusError(errorMessage(readFailure)); }
        }
        return;
      }
      throw failure;
    }
    if (!isCurrent(life) || revision !== inputRevision.current) return;
    if (result.profile_id !== expected.profile_id || result.peer_device_id !== expected.issuer_device_id) throw new Error('加入结果与邀请不一致，未切换当前档案');
    if (result.state === 'pending') {
      setPendingJoin(result.profile_id); setNotice('成员资格尚未确认；加入尚待确认，当前档案保持不变。请保留完整邀请后继续查证。'); return;
    }
    setAcceptedPreview(expected);
    setPendingJoin(null); setNotice('成员资格已确认，正在打开…');
    try { await onJoined(result.profile_id); }
    catch (failure) { if (isCurrent(life)) setNotice(`成员资格已确认，尚未切换：${errorMessage(failure)}`); }
  }
  async function openAppliedJoin(life: Life) {
    if (!peers || !preview) return;
    const revision = inputRevision.current;
    const expected = preview;
    const result = await peers.status(expected.profile_id);
    if (!isCurrent(life) || revision !== inputRevision.current) return;
    const issuer = result.peers.find(row => row.device_id === expected.issuer_device_id);
    if (result.profile_id !== expected.profile_id || result.device_id !== deviceId || result.runtime_id !== runtimeId
      || issuer?.fingerprint_sha256 !== expected.fingerprint_sha256 || issuer.member_state !== 'ready' || issuer.member_issue) {
      throw new Error('未能确认目标档案的现有授权，未切换档案。请核对设备状态。');
    }
    await onJoined(expected.profile_id);
  }
  const confirmationLost = joinFailure?.code === 'join_confirmation_lost';
  const accepted = !!preview && preview === acceptedPreview;
  const appliedJoin = confirmationLost || accepted;
  const scanConflict = !!preview && !!scanSelection?.fingerprint && scanSelection.address === dialAddress.trim()
    && scanSelection.fingerprint !== preview.fingerprint_sha256;
  const pairingDiagnostic = <BetaDiagnosticCopy key={inputRevision.current} label="配对" copyText={copyText} snapshot={() => JSON.stringify({
    stage: 'pairing', code: diagnosticErrorCode(errorCode), observed_at_ms: joinFailure?.observedAt ?? null,
    recorded_membership: preview?.profile_id === status?.profile_id
      ? status?.peers.find(peer => peer.device_id === preview?.issuer_device_id)?.member_state ?? 'unknown' : 'unknown',
    connection_results: preview ? buildInvitationDiagnostic(preview, joinFailure) : '尚未获取',
  }, null, 2)}/>;
  const previewExpired = preview !== null && now >= preview.expires_at_ms;
  const shownEndpoints = joinFailure?.endpoints ?? preview?.endpoints ?? [];
  const endpointListLabel = joinFailure ? '上次加入尝试的连接来源' : '连接来源检查结果';
  const allUnreachable = shownEndpoints.length > 0
    && shownEndpoints.every(report => report.disposition === 'unreachable' || report.disposition === 'skipped')
    && shownEndpoints.some(report => report.disposition === 'unreachable');
  // Host sorts the verified endpoints first even when it can only return
  // details for a subset of them. The remaining suffix contains TCP-only hits.
  const openUnverifiedAddresses = scan?.discovered_addresses.slice(scan.peer_transport_count) ?? [];
  const unverifiedOpenPortCount = scan
    ? Math.max(0, scan.discovered - scan.peer_transport_count)
    : 0;
  const unverifiedOpenPortCountNotShown = Math.max(0, unverifiedOpenPortCount - openUnverifiedAddresses.length);
  if (!peers) return <PageShell title="设备同步" contentClassName="overflow-y-auto"><div className="mx-auto max-w-3xl px-5 py-8"><SettingsSection title="当前连接"><p className="px-4 py-4 text-sm text-secondary">此连接尚未提供设备同步管理。独立应用会使用本机服务连接设备。</p></SettingsSection></div></PageShell>;
  if (!runtimeId || !deviceId) return <PageShell title="设备同步"><p role="status" className="px-5 py-8 text-sm text-secondary">本机服务尚未就绪，请在当下页面完成连接后继续。</p></PageShell>;
  return <PageShell title="设备同步" contentClassName="overflow-y-auto" headerAction={profileId && <Button variant="ghost" size="icon" aria-label="刷新同步状态" disabled={!!operation} onClick={() => void perform('refresh', refresh)}><RefreshCw size={16}/></Button>}>
    <div className="mx-auto max-w-3xl space-y-5 px-5 pb-8 pt-5 md:px-8 md:py-8">
      <SettingsSection title={profileName || '加入档案'}>
        {status ? <SettingRow icon={<Waypoints className="size-4 text-muted"/>} label="设备同步" right={<Switch aria-label="设备同步" checked={status.network_enabled} disabled={!!operation || !!statusError} onCheckedChange={enabled => void perform('network', async life => {
          await peers.setEnabled(enabled); if (!isCurrent(life)) return; await refresh(life); await refreshNetworkEnabled(life);
          if (enabled) await refreshNearby(life); else setNearby([]);
        })}/>}/> : !statusError && <p role="status" className="px-4 py-4 text-sm text-secondary">{profileId ? '正在读取设备状态…' : '粘贴另一设备的邀请，加入已有档案；也可以先创建本机档案。'}</p>}
        {statusError && <div className="space-y-2 px-4 pb-4">
          <p role="alert" className="text-sm text-destructive">设备状态读取失败{status ? '，以下为上次确认结果' : ''}：{statusError}</p>
          <Button variant="outline" size="sm" disabled={!!operation} onClick={() => void perform('refresh', refresh)}>重读设备状态</Button>
        </div>}
        {status && <p className="px-4 pb-4 text-xs leading-relaxed text-muted">{status.network_enabled ? '已授权设备会自动连接与补齐。记录和原件分别确认。' : '同步已关闭，本机记录仍可继续保存。'}</p>}
        {status && <details className="px-4 pb-4 text-xs text-muted"><summary className="cursor-pointer">本机设备与同步地址</summary><dl className="mt-3 space-y-3 select-text"><div><dt>设备身份</dt><dd className="break-all">{status.device_id}</dd></div><div><dt>当前同步地址</dt><dd data-testid="beta-local-sync-addresses" className="mt-1 space-y-1 break-all">{status.local_addresses.length ? status.local_addresses.map(address => <p key={address}>{address}</p>) : status.network_enabled ? '尚未确认可用的同步地址' : '设备同步已关闭'}</dd></div></dl><p className="mt-3">这些地址供已授权设备连接；本机 HTTP 服务地址可在「当下」标题上方查看。</p></details>}
      </SettingsSection>
      {!!status?.peers.length && <PeerTopology
        localLabel={localName === '本机' ? localName : `本机 · ${localName}`}
        peerLabel={peerLabel}
        peers={status.peers} now={now} paused={!status.network_enabled} stale={!!statusError}
        onSelect={id => {
          const card = peerCards.current.get(id);
          card?.focus({ preventScroll: true });
          card?.scrollIntoView?.({ block: 'start' });
        }}
      />}
      <BetaEnvironmentAliasSetting peers={peers} deviceId={deviceId} onAlias={setLocalAlias} copyText={copyText}/>
      <SettingsSection title="潜在设备">
        <div className="space-y-3 px-4 pb-4">
          <p className="text-xs leading-relaxed text-secondary">
            扫描只发起一次有界探测：先试手动 CIDR，再优先 EasyTier／覆盖网和较小子网。Beta 传输握手只确认当前端点的协议与 TLS 指纹；邀请仍会独立核对签名身份，扫描不会建立路由或成员授权。
          </p>
          {scanScopesError && (
            <div className="space-y-2">
              <p role="alert" className="text-sm text-destructive">扫描范围读取失败：{scanScopesError}</p>
              <div className="flex flex-wrap gap-2">
                <Button variant="outline" size="sm" onClick={retryScanScopes}>重新读取范围</Button>
                {scanDiagnostic}
              </div>
              <p className="text-xs leading-relaxed text-secondary">仍可手动填写 CIDR（例如 EasyTier 的 10.137.0.0/24）。</p>
            </div>
          )}
          {scanScopes.some(scope => scope.eligible) && (
            <div role="group" aria-label="扫描范围" className="space-y-1.5">
              {scanScopes.filter(scope => scope.eligible).map(scope => (
                <label key={scope.scope_id} className="flex items-start gap-2 text-xs">
                  <input type="checkbox" className="mt-0.5" checked={selectedScopeIds.includes(scope.scope_id)}
                    onChange={event => toggleScope(scope.scope_id, event.target.checked)} />
                  <span className="min-w-0 break-all">
                    <span className="text-foreground">{SCAN_SCOPE_KIND_LABEL[scope.kind]}</span>
                    <span className="text-secondary"> · {scope.interface_name} · </span>
                    <span className="font-mono text-secondary">{scope.network}</span>
                  </span>
                </label>
              ))}
            </div>
          )}
          {scanScopes.some(scope => !scope.eligible) && (
            <details className="text-xs text-muted">
              <summary className="cursor-pointer">不可用范围（{scanScopes.filter(scope => !scope.eligible).length}）</summary>
              <ul className="mt-2 space-y-1">
                {scanScopes.filter(scope => !scope.eligible).map(scope => (
                  <li key={scope.scope_id}>{scope.interface_name} · {scope.reason ? scanScopeReasonLabel(scope.reason) : '不适用'}</li>
                ))}
              </ul>
            </details>
          )}
          <label htmlFor="beta-scan-manual-cidr" className="sr-only">手动扫描范围</label>
          <Input id="beta-scan-manual-cidr" value={manualCidr} maxLength={64} placeholder="手动 CIDR，如 10.137.0.0/24" className="w-full max-w-64"
            onChange={event => setManualCidr(event.target.value)} />
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" size="sm" disabled={scanBusy || networkEnabled !== true}
              onClick={() => void startScan(lifecycle.current!)}>
              扫描当前内网
            </Button>
            {scanBusy && <Button variant="ghost" size="sm" onClick={() => void cancelScan(lifecycle.current!)}>取消扫描</Button>}
            {scan && scan.finished_at_ms === 0 && scanPollPaused && (
              <Button variant="ghost" size="sm" onClick={resumeScanPolling}>继续读取</Button>
            )}
          </div>
          {peers.greetAddress && <div className="space-y-2 rounded-lg border border-border-card p-3" data-testid="beta-greet-address">
            <label htmlFor="beta-greet-address" className="text-xs font-medium text-foreground">按地址查找设备</label>
            <p className="text-xs leading-relaxed text-secondary">
              附近没有找到设备时，填写对方的同步地址即可查看设备名称和身份。查找不会授权访问档案。
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <Input id="beta-greet-address" value={typedAddress} maxLength={64} placeholder="设备 IP:端口，如 10.137.0.2:43344"
                className="w-full max-w-64" onChange={event => {
                  greetingRevision.current++;
                  setTypedAddress(event.target.value); setGreetingBusy(false); setGreeting(null); setGreetingError('');
                }} />
              <Button variant="outline" size="sm" disabled={greetingBusy || !typedAddress.trim()}
                onClick={() => void greetTypedAddress(lifecycle.current!)}>
                {greetingBusy ? '正在询问…' : '查找此地址'}
              </Button>
            </div>
            {greetingError && <p role="alert" className="text-xs leading-relaxed text-destructive">{greetingError}</p>}
            {greeting && <div className="space-y-1 rounded-lg border border-border-card p-2" data-testid="beta-greeting-result">
              <p className="break-words text-sm font-medium text-foreground">{publicName(greeting.device_id, greeting.fingerprint_sha256, greeting.effective_alias)}</p>
              <p className="break-all font-mono text-[11px] text-secondary">{greeting.address} · Beta Peer Transport {greeting.service_version}</p>
              <p className="break-all text-[11px] text-secondary">TLS 指纹 {greeting.fingerprint_sha256.slice(0, 16)}…</p>
              <details className="text-xs text-muted"><summary className="cursor-pointer">设备身份</summary><p className="break-all">{greeting.device_id}</p><p className="break-all">{greeting.fingerprint_sha256}</p></details>
              {profileId && peers.sendInvitation ? <Button variant="outline" size="sm" className="min-h-9" disabled={!!operation || !!sendingTo}
                onClick={() => void perform('send', life => sendDirectInvitation(life, greeting, greeting))}><Send size={14}/>向此设备发出邀请</Button>
                : <p className="text-xs leading-relaxed text-secondary">{profileId ? '此版本的本机服务只支持生成邀请后手动发送。' : '先创建或加入一个档案，才能邀请其他设备。'}</p>}
            </div>}
          </div>}
          {networkEnabled === null && networkEnabledError && (
            <div className="space-y-2">
              <p role="alert" className="text-sm text-destructive">设备同步状态读取失败：{networkEnabledError}</p>
              <div className="flex flex-wrap gap-2">
                <Button variant="outline" size="sm" onClick={retryNetworkEnabled}>重新读取状态</Button>
                {scanDiagnostic}
              </div>
            </div>
          )}
          {networkEnabled === null && !networkEnabledError && (
            <p role="status" className="text-xs text-secondary">正在读取设备同步状态…</p>
          )}
          {networkEnabled !== null && networkEnabledError && (
            <div className="space-y-2">
              <p role="status" className="text-xs text-secondary">设备同步状态读取失败；以下保留上次确认值：{networkEnabled ? '已开启' : '已关闭'}（{networkEnabledError}）。</p>
              <div className="flex flex-wrap gap-2">
                <Button variant="outline" size="sm" onClick={retryNetworkEnabled}>重新读取状态</Button>
                {scanDiagnostic}
              </div>
            </div>
          )}
          {networkEnabled === false && (
            <p role="status" className="text-xs text-secondary">{profileId ? '请先开启上方“设备同步”后再扫描附近设备。' : '请先开启设备同步后再扫描附近设备。'}</p>
          )}
          {scanError && <div className="space-y-2">
            <p role="alert" className="text-sm text-destructive">{scanError}</p>
            <p className="text-xs leading-relaxed text-secondary">可重新扫描、勾选其他范围或手动填写 CIDR（例如 EasyTier 的 10.137.0.0/24）；若覆盖网 App 未暴露虚拟网卡，请手动添加该网段。</p>
            {scanDiagnostic}
          </div>}
          {scan && scan.finished_at_ms === 0 && (
            <p role="status" className="text-xs text-secondary">
              {scan.stage === 'cancelling' ? '正在取消扫描' : '正在扫描并识别 Beta Peer Transport'} · 已尝试 {scan.attempted} · 已跳过 {scan.skipped}；协议候选在扫描结束后汇总
            </p>
          )}
          {scan && scan.finished_at_ms > 0 && (
            <div className="space-y-2">
              <p role="status" className="text-xs text-secondary">
                扫描结束 · 已尝试 {scan.attempted} · TCP 端口开放 {scan.discovered} · Beta 传输握手 {scan.peer_transport_count} · 已跳过 {scan.skipped}{scan.cancelled ? ' · 已取消' : ''}
              </p>
              {scan.peer_transport_candidates.length > 0 && (
                <div className="space-y-1">
                  <ul aria-label="Beta 对等传输候选" className="space-y-1">
                    {scan.peer_transport_candidates.map(candidate => {
                      const adopted = dialAddress.trim() === candidate.address;
                      const id = candidate.device_id;
                      const name = id && publicName(id, candidate.fingerprint_sha256, candidate.effective_alias);
                      return (
                      <li key={candidate.address} className="space-y-1 text-xs">
                        {name && <p className="break-words text-sm font-medium text-foreground">{name}</p>}
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="min-w-0 break-all font-mono text-secondary">{candidate.address} · Beta Peer Transport {candidate.service_version} · TLS 指纹 {candidate.fingerprint_sha256.slice(0, 12)}…</span>
                          {id && id !== deviceId && profileId && peers.sendInvitation &&
                            <Button variant="outline" size="sm" disabled={!!operation || !!sendingTo}
                              aria-label={`邀请 ${name} ${candidate.address}`}
                              onClick={() => void perform('send', life => sendDirectInvitation(life, {device_id:id,address:candidate.address}, candidate))}>
                              <Send size={14}/>发出邀请
                            </Button>}
                          <Button variant={adopted ? 'default' : 'outline'} size="sm" disabled={!!operation}
                            aria-pressed={adopted}
                            onClick={() => selectScannedAddress(candidate.address, candidate.fingerprint_sha256)}>
                            {adopted ? '已选为连接地址' : '使用地址'}
                          </Button>
                        </div>
                        {adopted && <div className="space-y-1 rounded-lg border border-border-card p-2" data-testid="beta-adopted-address">
                          <p className="break-all font-mono text-[11px] text-secondary">连接地址：{candidate.address}</p>
                          {preview
                            ? <p className="leading-relaxed text-secondary">确认加入时优先连接此地址，仍以邀请中的签名核对设备。</p>
                            : <p className="leading-relaxed text-secondary">还没有可加入的邀请。在「加入已有档案」粘贴对方生成的完整邀请并检查，确认后优先连接此地址。</p>}
                          <Button variant="outline" size="sm" onClick={() => invitationInput.current?.focus()}>前往加入已有档案</Button>
                        </div>}
                      </li>
                      );
                    })}
                  </ul>
                  <p className="text-xs leading-relaxed text-secondary">扫描只证明该端点当前控制所示 TLS 公钥并支持 Beta 传输协议；尚未核对邀请，也未加入档案。</p>
                  {scan.peer_transport_count > scan.peer_transport_candidates.length && (
                    <p className="text-xs text-secondary">另有 {scan.peer_transport_count - scan.peer_transport_candidates.length} 个 Beta 传输候选未展示（最多展示 64 个）。</p>
                  )}
                </div>
              )}
              {unverifiedOpenPortCount > 0 && (
                <div className="space-y-1">
                  <Button
                    variant="ghost"
                    size="sm"
                    className="min-h-11"
                    aria-expanded={showUnverifiedAddresses}
                    aria-controls="beta-unverified-open-ports"
                    onClick={() => setShowUnverifiedAddresses(value => !value)}
                  >
                    {showUnverifiedAddresses ? '收起' : '查看'}未验证开放端口（{unverifiedOpenPortCount}）
                  </Button>
                  <p className="text-xs leading-relaxed text-secondary">
                    TCP 端口可连接不代表这是 ExoMind 设备；本轮未完成 Beta Peer Transport 握手的地址默认收起。展开后可把地址填入邀请拨号栏，加入仍会严格核对 TLS 指纹。
                  </p>
                  <div id="beta-unverified-open-ports" hidden={!showUnverifiedAddresses} className="space-y-1">
                    {openUnverifiedAddresses.length > 0 ? (
                      <ul aria-label="未验证开放端口地址" className="space-y-1">
                        {openUnverifiedAddresses.map(address => (
                          <li key={address} className="flex flex-wrap items-center justify-between gap-2 text-xs">
                            <span className="min-w-0 break-all font-mono text-secondary">{address} · TCP 开放，未识别 Beta Peer Transport</span>
                            <Button variant="outline" size="sm" disabled={!!operation}
                              aria-label={`填入 ${address} 为邀请拨号地址`}
                              onClick={() => selectScannedAddress(address, null)}>
                              填入邀请拨号地址
                            </Button>
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p role="status" className="text-xs text-secondary">本轮未返回可展示的未验证地址样本。</p>
                    )}
                    {unverifiedOpenPortCountNotShown > 0 && (
                      <p className="text-xs leading-relaxed text-secondary">
                        其中 {unverifiedOpenPortCountNotShown} 个地址只完成了 TCP 连接便超出单次扫描的上限，本机没有再继续核对它们。它们和上面列出的地址一样未经 Beta 传输握手，不能据此判断存在设备；要覆盖更多地址，请缩小扫描范围后重试。
                      </p>
                    )}
                  </div>
                </div>
              )}
              {scan.discovered === 0 && (
                <p className="text-xs leading-relaxed text-secondary">
                  {scan.attempted === 0 && scan.skipped > 0
                    ? `所选范围没有可探测的其他主机（已跳过 ${scan.skipped}）。可勾选其他范围或手动填写 CIDR（例如 EasyTier 的 10.137.0.0/24）。`
                    : '没有发现开放端口。可重新扫描、勾选其他范围或手动填写 CIDR（例如 EasyTier 的 10.137.0.0/24）；若覆盖网 App 未暴露虚拟网卡，请手动添加该网段。'}
                </p>
              )}
              <div className="flex flex-wrap gap-2">
                <Button variant="ghost" size="sm" disabled={scanBusy || networkEnabled !== true} onClick={() => void startScan(lifecycle.current!)}>重新扫描</Button>
                {scanDiagnostic}
              </div>
            </div>
          )}
        </div>
        <BetaNearbyDevices
          candidates={nearby}
          emptyMessage="暂未发现附近设备"
          disabled={!!operation || !!sendingTo}
          onSelect={selectNearbyCandidate}
        />
        {nearbySelection && <div className="space-y-2 px-4 pb-4" data-testid="beta-nearby-selection">
          <p role="status" className="text-xs leading-relaxed text-secondary">
            {nearbyCandidate
              ? `已选中「${nearbyCandidate.effective_alias}」· ${nearbySelection.address}。点击发出邀请就是你的授权；对方仍需在自己的界面上确认。`
              : `已选中设备 ${nearbySelection.device_id} · ${nearbySelection.address}。`}
          </p>
          <div className="flex flex-wrap gap-2">
            {profileId && peers.sendInvitation && nearbyCandidate && <Button
              data-testid="beta-send-invitation"
              className="min-h-11"
              disabled={!!operation || !!sendingTo}
              onClick={() => void perform('send', life => sendDirectInvitation(life, nearbySelection, nearbyCandidate))}
            >
              <Send size={14}/>{sendingTo ? '正在送达…' : '发出邀请'}
            </Button>}
            <Button variant="ghost" size="sm" onClick={() => { setNearbySelection(null); setNearbyCandidate(null); if (!preview) { setDialAddress(''); setShowDialAddress(false); } }}>
              取消选择
            </Button>
          </div>
          {!profileId && <p role="status" className="text-xs text-secondary">先创建或加入一个档案，才能邀请其他设备。</p>}
          {profileId && !peers.sendInvitation && <p role="status" className="text-xs text-secondary">此版本的本机服务只支持生成邀请后手动发送；下面仍可复制完整邀请。</p>}
        </div>}
        {!profileId && <div className="space-y-2 px-4 pb-4">
          {networkEnabled !== null && (
            <p role="status" className="text-xs text-secondary">{networkEnabled
              ? '设备同步已开启；附近发现可用，扫描不会授权任何档案。'
              : '设备同步已关闭；开启后可被动发现与扫描，不会授权任何档案。'}</p>
          )}
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" size="sm" disabled={!!operation || networkEnabled === true} onClick={() => void perform('network', async life => {
              await peers.setEnabled(true);
              if (!isCurrent(life)) return;
              await refreshNetworkEnabled(life);
              await refreshNearby(life);
              setNotice('设备同步与附近发现已开启；这不会授权其他设备。');
            })}>开启设备同步与发现</Button>
            <Button variant="outline" size="sm" disabled={!!operation || networkEnabled === false} onClick={() => void perform('network', async life => {
              await peers.setEnabled(false);
              if (!isCurrent(life)) return;
              await refreshNetworkEnabled(life);
              await refreshNearby(life);
              setNotice('设备同步与附近发现已关闭。');
            })}>关闭设备同步与发现</Button>
          </div>
        </div>}
        {nearbyError && <p role="alert" className="px-4 pb-4 text-sm text-destructive">附近设备状态暂未更新：{nearbyError}</p>}
      </SettingsSection>
      {error && <div className="space-y-2">
        <p role="alert" className="text-sm text-destructive">{error}</p>
        {errorCode === 'membership_conflict' && <div className="space-y-2 rounded-lg border border-border-card p-3">
          <p className="text-xs leading-relaxed text-secondary">本次配对遇到成员或历史记录冲突，双方尚未确认同一份授权。要保留已有配对，请邀请方打开对应设备的「连接详情 → 重新授权此设备」，把这次签发的邀请交给加入方确认。要从头开始，可在两端删除对应配对后，用新邀请重新加入。</p>
          <div className="flex flex-wrap gap-2">
            {peers.clearPairings && profileId && preview?.profile_id === profileId && <Button variant="outline" size="sm" disabled={!!operation} onClick={() => setConfirmClearPairings(true)}>打开配对恢复</Button>}
            {pairingDiagnostic}
          </div>
        </div>}
        {errorCode === 'network_recovery_required' && <div className="space-y-2 rounded-lg border border-border-card p-3" data-testid="beta-pairing-recovery">
          <p className="text-xs leading-relaxed text-secondary">
            本机连接记录需要核对。先查看目标档案的已授权设备和配对自检；有有效收据时优先补回成员。
            仅在没有该成员且准备重新配对时清理遗留记录，不会清空档案。
          </p>
          <div className="flex flex-wrap gap-2">
            {preview?.issuer_device_id && peers.forgetPairing && <Button variant="destructive" size="sm" data-testid="beta-forget-pairing" disabled={!!operation}
              onClick={() => setForget({ profileId: preview.profile_id, profileName: preview.profile_name, deviceId: preview.issuer_device_id })}>
              <Trash2 size={14}/>清理这台设备的配对记录</Button>}
            {pairingDiagnostic}
          </div>
        </div>}
      </div>}
      {notice && <p role="status" className="text-sm text-secondary">{notice}</p>}
      {repairsError && <div className="space-y-2 rounded-lg border border-border-card p-3">
        <p role="alert" className="text-sm text-destructive">配对自检失败：{repairsError}</p>
        <Button variant="outline" size="sm" disabled={!!operation} onClick={() => void perform('pairing-check', refresh)}>重新自检配对</Button>
      </div>}
      {repairs.length > 0 && <div className="space-y-2 rounded-lg border border-border-card p-3" data-testid="beta-pairing-repairs">
        <p className="text-sm font-medium text-foreground">有配对需要恢复</p>
        <p className="text-xs leading-relaxed text-secondary">
          以下配对缺少成员记录。收据与现存授权一致时可补回记录，恢复后的连接仍会核对身份指纹。
        </p>
        <ul role="list" className="space-y-2">
          {repairs.map(repair => <li key={repair.claim_id} className="space-y-2 rounded-lg bg-surface p-2" data-testid={`beta-pairing-repair-${repair.claim_id}`}>
            <p className="text-sm text-foreground">对方设备 {names.label(repair.peer_device_id)}</p>
            <p className="text-xs text-secondary">{repair.can_rebuild
              ? '收据与现存授权一致，可以在不联系对方的情况补回成员记录。'
              : '现有证据无法确定有效授权；可清除这条配对后重新配对。'}</p>
            <div className="flex flex-wrap gap-2">
              {repair.can_rebuild && peers.repairPairing && <Button variant="outline" size="sm" data-testid={`beta-repair-${repair.claim_id}`} disabled={!!operation} onClick={() => void perform('repair', async life => {
                await peers.repairPairing?.(profileId, repair.claim_id);
                if (!isCurrent(life)) return;
                await refresh(life);
                if (isCurrent(life)) setNotice('已用收据补回这台设备的成员记录；可以立即同步。');
              })}><RefreshCw size={14}/>补回成员记录</Button>}
              {peers.forgetPairing && !status?.peers.some(peer => peer.device_id === repair.peer_device_id) && <Button variant="destructive" size="sm" data-testid={`beta-clear-${repair.claim_id}`} disabled={!!operation}
                onClick={() => setForget({ profileId, profileName, deviceId: repair.peer_device_id })}>
                <Trash2 size={14}/>清除这条配对</Button>}
            </div>
          </li>)}
        </ul>
      </div>}
      {profileId && <SettingsSection title="邀请另一设备">
        <SettingRow icon={<Plus className="size-4 text-muted"/>} label="生成完整邀请" right={<Button variant="outline" size="sm" disabled={!!operation || !!copyingInvitationId} onClick={() => void perform('create', async life => {
          const result = await peers.createInvitation(profileId); if (isCurrent(life)) publishInvitation(life,result);
        })}>{operation === 'create' ? '正在生成…' : '生成邀请'}</Button>}/>
        {created && <div className="space-y-3 px-4 pb-4">
          <Textarea aria-label="完整邀请" readOnly value={created.invitation_text} onFocus={event => event.currentTarget.select()} className="min-h-20 text-xs"/>
          <div className="flex flex-wrap items-center justify-between gap-2"><span className="text-xs text-muted">有效期至 {new Date(created.expires_at_ms).toLocaleString()}</span><Button variant="outline" size="sm" disabled={!!operation || !!copyingInvitationId} onClick={() => void perform('copy', async life => {
            await copyInvitation(life, created, false);
          })}><Copy size={14}/>{copyingInvitationId === created.invitation_id ? '正在复制…' : '复制邀请'}</Button></div>
        </div>}
      </SettingsSection>}
      <SettingsSection title="加入已有档案">
        <div className="space-y-3 px-4 py-4">
          {received.length > 0 && <div className="space-y-2 rounded-xl border border-border-card p-3" data-testid="beta-received-invitations">
            <p className="text-sm font-medium text-foreground">收到的邀请（{received.length}）</p>
            <p className="text-xs leading-relaxed text-secondary">其他设备直接送达本机；接受只是把邀请读进下面，加入仍需你确认。</p>
            <ul role="list" aria-label="收到的邀请" className="space-y-2">
              {received.map(item => <li key={item.invitation_id} data-testid={`beta-received-${item.invitation_id}`} className="space-y-2 rounded-lg bg-surface p-2">
                <div className="min-w-0">
                  <p className="break-words text-sm font-medium text-foreground">{publicName(item.sender_device_id, item.sender_fingerprint_sha256, item.sender_alias)}</p>
                  <p className="mt-1 text-xs text-secondary">邀请加入「{item.profile_name}」 · 有效至 {new Date(item.expires_at_unix_ms).toLocaleString()}</p>
                  <p className="mt-1 text-xs text-secondary">收到于 {new Date(item.received_at_ms).toLocaleString()}</p>
                  <details className="mt-1 text-xs text-muted"><summary className="cursor-pointer">身份与指纹</summary><dl className="mt-1 space-y-1"><div><dt>设备身份</dt><dd className="break-all font-mono">{item.sender_device_id}</dd></div><div><dt>身份指纹</dt><dd className="break-all font-mono">{item.sender_fingerprint_sha256}</dd></div></dl></details>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" data-testid={`beta-received-accept-${item.invitation_id}`} disabled={!!operation} onClick={() => void perform('accept-received', life => acceptReceived(life, item.invitation_id))}>
                    <Check size={14}/>{operation === 'accept-received' ? '正在读取…' : '检查并加入'}
                  </Button>
                  <Button variant="ghost" size="sm" data-testid={`beta-received-decline-${item.invitation_id}`} disabled={!!operation} onClick={() => void perform('decline-received', life => declineReceived(life, item.invitation_id))}>
                    <X size={14}/>忽略
                  </Button>
                </div>
              </li>)}
            </ul>
          </div>}
          {receivedError && <p role="alert" className="text-sm text-destructive">收到的邀请暂未更新：{receivedError}</p>}
          <label htmlFor="beta-peer-invitation" className="text-sm font-medium text-foreground">另一设备的完整邀请</label>
          {nearbySelection && <p role="status" className="break-all text-xs text-secondary">{'已选择设备 ' + nearbySelection.device_id + ' · 候选地址 ' + nearbySelection.address + '。仍需检查完整邀请并明确确认加入。'}</p>}
          {scanSelection && <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="break-all text-secondary">本次优先地址：{scanSelection.address}</span>
            <Button variant="outline" size="sm" disabled={!!operation} onClick={() => {
              setScanSelection(null); setDialAddress(''); setShowDialAddress(false); inputRevision.current++;
            }}>改用邀请中的地址</Button>
            {scanConflict && <p role="alert" className="text-destructive">所选地址的指纹与邀请不符。请核对设备，或改用邀请中的地址。</p>}
          </div>}
          <Textarea id="beta-peer-invitation" ref={invitationInput} value={invitationText} maxLength={32768}
            placeholder="粘贴完整邀请" className="min-h-24 text-xs" onChange={event => {
              setInvitationText(event.target.value); setPreview(null); setJoinFailure(null); setPendingJoin(null);
              setClipboardReadError(''); setError(''); setErrorCode(''); setNotice('');
              if (!nearbySelection && !scanSelection) { setDialAddress(''); setShowDialAddress(false); }
              inputRevision.current++;
            }}/>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" className="min-h-11" disabled={!!operation || appliedJoin || !invitationText.trim()} onClick={() => void perform('inspect', async life => {
              await inspectInvitationText(life, invitationText, inputRevision.current);
            })}><Link2 size={14}/>{operation === 'inspect' ? '正在检查…' : '检查邀请'}</Button>
            <Button variant="outline" className="min-h-11" data-testid="beta-paste-invitation" disabled={!!operation} onClick={() => void pasteClipboardAndInspectInvitation()}>
              <Copy size={14}/>{operation === 'inspect' ? '正在读取…' : '从剪贴板粘贴'}
            </Button>
            <Tooltip content="只读取剪贴板纯文本，填入邀请框并检查格式、签名、过期时间与连接来源。来源检查只对邀请列出的地址做只读 TLS 身份探测；不会创建成员资格或切换档案。">
              <span role="img" aria-label="剪贴板读取说明" tabIndex={0} className="inline-flex text-muted">
                <Info size={14} aria-hidden="true"/>
              </span>
            </Tooltip>
          </div>
          {clipboardReadError && <p role="alert" className="text-sm text-destructive">{clipboardReadError}</p>}
          {preview && <div className="space-y-3 rounded-xl bg-surface p-3 text-sm">
            <p className="font-medium text-foreground">加入「{preview.profile_name}」</p>
            <p className="break-words font-medium text-foreground">来自 {publicName(preview.issuer_device_id, preview.fingerprint_sha256, preview.issuer_alias)}</p>
            <details className="text-xs text-muted"><summary className="cursor-pointer">TLS 指纹 {preview.fingerprint_sha256.slice(0, 16)}…</summary>
              <p className="break-all">设备身份 {preview.issuer_device_id}</p><p className="break-all">{preview.fingerprint_sha256}</p>
            </details>
            <p className="text-xs leading-relaxed text-secondary">{profileId && profileId !== preview.profile_id ? `当前「${profileName}」会保留，加入确认后才切换档案。` : '加入成功后才会进入同步阶段；记录与原件是否完成以设备卡的最后确认为准。'}</p>
            {preview.requires_replacement && <p className="text-xs leading-relaxed text-secondary">这次确认会替换原连接授权，保留档案和已保存记录。旧连接的请求将不再继续。</p>}
            <p className="text-xs text-muted">有效期至 {new Date(preview.expires_at_ms).toLocaleString()}</p>
            <dl aria-label="邀请检查状态" className="space-y-1 text-xs">
              <div><dt className="font-medium text-foreground">邀请结构</dt><dd className="text-secondary">邀请格式与签名有效。</dd></div>
              <div><dt className="font-medium text-foreground">协议/schema</dt><dd className="text-secondary">{preview.compatible ? '协议/schema 兼容，可继续检查来源。' : '协议/schema 不兼容，不能加入此档案。'}</dd></div>
              <div><dt className="font-medium text-foreground">档案成员资格</dt><dd className="text-secondary">{accepted
                ? '本机已保存配对。打开档案只核对现有授权，不会再次加入。'
                : confirmationLost ? '本机已保存配对，最后确认中断。无需重新授权，可打开档案核对同步结果。'
                : joinFailure ? '加入未收到最终确认，成员资格以目标档案的设备卡为准。'
                : '确认加入后才会建立或替换档案授权。'}</dd></div>
            </dl>
            {previewExpired && !appliedJoin && <p role="alert" className="text-sm text-destructive">邀请结构有效，但已过期。</p>}
            {shownEndpoints.length > 0 && <div className="space-y-1 rounded-md border border-border-card p-2">
              <p className="text-xs font-medium text-foreground">{endpointListLabel}</p>
              <ul role="list" aria-label={endpointListLabel} className="space-y-1">
                {shownEndpoints.map(report => <li key={report.endpoint} className="break-all text-xs text-secondary">{report.endpoint} · {invitationEndpointSummary(report)}{report.disposition !== 'skipped' && ` · ${report.elapsed_ms} ms`}</li>)}
              </ul>
            </div>}
            {shownEndpoints.length === 0 && <p className="text-xs text-secondary">{joinFailure
              ? '本次加入未返回逐地址结果。'
              : '暂无可检查的连接来源，可手动填写其他连接地址。'}</p>}
            {allUnreachable && <p role="alert" className="text-sm text-destructive">所有可尝试的连接来源均不可达。请填写 EasyTier 或其他网络地址后重试；仍会核对原邀请的设备身份。</p>}
            {pendingJoin && <p role="status" className="text-xs leading-relaxed text-secondary">档案成员资格尚未接受。当前档案保持不变；请保留完整邀请后继续查证。</p>}
            <div className="flex flex-wrap gap-2">
              {!appliedJoin && <Button variant="ghost" size="sm" aria-expanded={showDialAddress} aria-controls={showDialAddress ? 'beta-peer-dial-address' : undefined} onClick={()=>setShowDialAddress(!showDialAddress)}>更换连接地址</Button>}
              <BetaDiagnosticCopy key={`${inputRevision.current}:${joinFailure?.observedAt ?? 'preview'}`} label="连接"
                copyText={copyText} snapshot={() => buildInvitationDiagnostic(preview, joinFailure, accepted)}/>
            </div>
            {showDialAddress && !appliedJoin && <div className="space-y-2">
              <label htmlFor="beta-peer-dial-address" className="text-xs font-medium">其他连接地址</label>
              <Input id="beta-peer-dial-address" value={dialAddress} maxLength={256} placeholder="设备 IP:端口" onChange={event=>{
                setScanSelection(null); setNearbySelection(null); setNearbyCandidate(null);
                setDialAddress(event.target.value); inputRevision.current++;
              }}/>
              <p className="text-xs leading-relaxed text-secondary">留空会优先尝试刚通过身份检查的地址。也可填写其他地址，加入时仍会核对邀请里的设备身份。</p>
            </div>}
            {appliedJoin
              ? <Button disabled={!!operation} onClick={() => void perform('open-joined', openAppliedJoin)}>打开已加入的档案</Button>
              : <Button disabled={!!operation || !preview.compatible || previewExpired || scanConflict} onClick={() => void perform('join', join)}><Check size={14}/>{operation === 'join' ? '正在确认…' : pendingJoin ? '继续查证加入' : preview.requires_replacement ? '确认替换连接并加入' : '确认加入档案'}</Button>}
          </div>}
        </div>
      </SettingsSection>
      {status && <SettingsSection title="已授权设备">
        {status.peers.length === 0 ? <p className="px-4 py-4 text-sm text-secondary">还没有其他设备加入。</p> : status.peers.map((peer, index) => {
          const label = peerLabel(peer);
          const manual = syncRequestFor(peer);
          const syncDisabled = !!operation || !!statusError || !status.network_enabled || (!!manual && !manual.outcome)
            || peer.member_state !== 'ready' || peer.connection_state === 'connecting' || peer.connection_state === 'syncing';
          const canUseAddress = status.supports_address_sync === true && peer.member_state === 'ready';
          const renderTime = (timestamp: number) => <EventTimestamp timestamp={timestamp} now={now} mode={dateMode}/>;
          const failure = status.network_enabled && !statusError ? peerFailureHeadline(peer) : null;
          return <div key={`${profileId}:${peer.device_id}:${peer.fingerprint_sha256}:${peer.member_generation}`}>
          {index > 0 && <Divider/>}
          <div className="scroll-mt-3 space-y-2 px-4 py-4 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            role="region" tabIndex={-1} aria-label={`${label} 的同步与恢复操作`}
            ref={node => { if (node) peerCards.current.set(peer.device_id, node); else peerCards.current.delete(peer.device_id); }}>
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0 flex-1 basis-36">
                <h3 className="break-all text-base font-semibold text-foreground">{label}</h3>
                {label !== peer.effective_alias && <p className="break-words text-xs text-secondary">设备名称 {peer.effective_alias}</p>}
                <p className="mt-1 text-sm text-foreground">{peerState(peer, status.network_enabled, !!statusError)}</p>
                <p className="mt-1 text-xs text-secondary">{membershipState(peer)}</p>
              </div>
              <Button variant="outline" size="sm" className="min-h-10 shrink-0" disabled={syncDisabled}
                onClick={() => void requestSync(peer)}>立即同步</Button>
            </div>
            <p className="text-xs text-secondary">本机备注：<BetaDeviceName localDeviceId={deviceId} deviceId={peer.device_id} alias={peer.effective_alias}/></p>
            {failure && <p className="break-words rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">{failure}</p>}
            {manual?.outcome === 'failed' ? <p role="status" className="text-xs text-secondary">上次手动请求：<span>{manual.error}</span> · {renderTime(manual.startedAt)}</p>
              : manual && !manual.outcome && <p role="status" className="text-xs text-secondary">同步请求处理中</p>}
            {!status.network_enabled && peer.member_state === 'ready' && <p className="text-xs text-secondary">设备同步已暂停。开启本页顶部的「设备同步」后可以重试。</p>}
            <PeerStageTimeline peer={peer} label={label} renderTime={renderTime} paused={!status.network_enabled} stale={!!statusError} canUseAddress={canUseAddress}/>
            <PeerSyncDetails peer={peer} renderTime={renderTime} historical={!status.network_enabled || !!statusError}/>
            {canUseAddress && <PeerSyncAddressInput label={label} disabled={syncDisabled} onSync={address => requestSync(peer, address)}/>}
            <PeerAddressList
              peerDeviceId={peer.device_id}
              fingerprint={peer.fingerprint_sha256}
              addresses={peer.endpoints}
              peers={peers}
              disabled={!!operation}
              copyText={copyText}
              onSync={canUseAddress ? address => void requestSync(peer, address) : undefined}
              syncDisabled={syncDisabled}
            />
            <BetaDiagnosticCopy label="同步" copyText={copyText} snapshot={() => syncDiagnostic(peer)}/>
            <p className="flex items-center gap-1 text-xs text-muted">数据同步：{peer.last_sync_at_ms === null ? (peer.member_state === 'ready' ? '尚未确认' : peer.member_state === 'pending' ? '等待成员资格确认' : '已停止') : <><span>上次数据同步确认 </span><EventTimestamp timestamp={peer.last_sync_at_ms} now={now} mode={dateMode}/></>}</p>
            {!!peer.history_gaps?.length&&<details className="space-y-2 text-xs text-secondary"><summary className="cursor-pointer">部分历史还不能完整中转（{peer.history_gaps.length} 项）</summary><p>上次同步发现：部分已保存历史的可验证转发前缀尚未补齐。请让仍持有原身份的来源设备用新版上线，或核对来源授权；现有资料保留。已知附件可独立获取。</p>{peer.history_gaps.map(gap=><div key={`${gap.direction}:${gap.origin_device_id}`} className="rounded-lg border border-border-card p-2"><BetaDeviceName localDeviceId={deviceId} deviceId={gap.origin_device_id}/><p>{gap.direction==='to_peer'?'本机 → 对方':'对方 → 本机'} · 保存位置 {gap.materialized_seq} · 可验证转发位置 {gap.available_seq??'尚未建立'}</p></div>)}</details>}
            <details className="text-xs text-muted"><summary className="cursor-pointer py-2">连接详情</summary><dl className="space-y-2 py-2"><div><dt>实例名来源：{ALIAS_SOURCE_LABEL[peer.alias_source]}</dt><dd>{peerAliasState(peer)}</dd></div><div><dt>设备身份</dt><dd className="break-all font-mono">{peer.device_id}</dd></div><div><dt>身份指纹</dt><dd className="break-all font-mono">{peer.fingerprint_sha256}</dd></div>{peer.last_error_code && <div><dt>最近错误</dt><dd className="break-all">{peer.last_error_code}</dd></div>}{!!peer.endpoints.length && <div><dt>连接地址</dt><dd className="break-all">{peer.endpoints.join('、')}</dd></div>}</dl>
              <Button variant="outline" size="sm" disabled={!!operation || !!statusError || !!copyingInvitationId} onClick={() => void perform('replace', async life => { const result = await peers.createInvitation(profileId, peer.device_id); if (isCurrent(life)) publishInvitation(life,result); })}>重新授权此设备</Button>
              {peer.member_state !== 'revoked' && <Button variant="ghost" size="sm" disabled={!!operation} onClick={() => setRevoke(peer)}><ShieldOff size={14}/>撤销设备授权</Button>}
              {peer.member_state === 'pending' && peers.cancelJoin && <Button variant="ghost" size="sm" data-testid={`peer-cancel-${peer.device_id}`} disabled={!!operation} onClick={() => void perform('cancel', async life => {
                await peers.cancelJoin?.(profileId, peer.device_id); if (!isCurrent(life)) return; await refresh(life); if (isCurrent(life)) setNotice('已取消这次半途配对，可以重新配对');
              })}>取消配对</Button>}
              {peers.removeMember && <Button variant="ghost" size="sm" data-testid={`peer-remove-${peer.device_id}`} disabled={!!operation} onClick={() => setRemove(peer)}><Trash2 size={14}/>删除配对</Button>}
            </details>
          </div>
        </div>;
        })}
      </SettingsSection>}
      {profileId && peers.clearPairings && <details className="space-y-2 text-sm">
        <summary className="cursor-pointer py-1 text-secondary">配对恢复</summary>
        <p className="text-xs text-secondary">旧邀请反复冲突，且列表里找不到可删除的配对时，可以清空本机在这个档案上的配对数据。</p>
        <Button variant="outline" size="sm" disabled={!!operation} onClick={() => setConfirmClearPairings(true)}>清空本档案配对数据</Button>
      </details>}
    </div>
    <Dialog open={!!forget} onOpenChange={open => { if (!open && !operation) setForget(null); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>清理这台设备的遗留配对？</DialogTitle>
          <DialogDescription>仅清理本机「{forget?.profileName}」与设备 {forget?.deviceId.slice(0, 8)} 的遗留配对记录。此操作不可撤销，需用新邀请重新配对。已有记录、时间块和附件保留，对方设备不受影响。</DialogDescription>
        </DialogHeader>
        {error && errorCode !== 'network_recovery_required' && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <DialogFooter>
          <Button variant="outline" disabled={!!operation} onClick={() => setForget(null)}>取消</Button>
          <Button variant="destructive" disabled={!!operation || !peers.forgetPairing} onClick={() => void perform('forget', async life => {
            if (!forget || !peers.forgetPairing) return;
            await peers.forgetPairing(forget.profileId, forget.deviceId);
            if (!isCurrent(life)) return;
            setForget(null);
            if (preview?.profile_id === forget.profileId && preview.issuer_device_id === forget.deviceId) {
              inputRevision.current++;
              setInvitationText(''); setPreview(null); setJoinFailure(null); setPendingJoin(null);
            }
            setNotice('已清理这台设备的配对记录，请使用新邀请重新配对。');
            if (forget.profileId === profileId) await refresh(life);
          })}>确认清理</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
    <Dialog open={confirmClearPairings} onOpenChange={open => { if (!operation) setConfirmClearPairings(open); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>清空本档案配对数据？</DialogTitle>
          <DialogDescription>清空本机在「{profileName}」的成员、邀请和配对历史。记录、时间块和附件会保留。对端仍保有各自的授权和资料，如对端也有遗留状态，请在那台设备上清理后再用新邀请配对。</DialogDescription>
        </DialogHeader>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <DialogFooter>
          <Button variant="outline" disabled={!!operation} onClick={() => setConfirmClearPairings(false)}>取消</Button>
          <Button variant="destructive" disabled={!!operation} onClick={() => void perform('clear-pairings', async life => {
            await peers.clearPairings?.(profileId);
            if (!isCurrent(life)) return;
            inputRevision.current++;
            setCreated(null); setInvitationText(''); setPreview(null); setJoinFailure(null); setPendingJoin(null);
            setConfirmClearPairings(false);
            setNotice('本机在此档案的配对数据已清空。可以用新邀请重新配对。');
            await refresh(life);
            await refreshReceived(life);
          })}>确认清空配对数据</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
    <Dialog open={!!revoke} onOpenChange={open => { if (!open && !operation) setRevoke(null); }}>
      <DialogContent><DialogHeader><DialogTitle>撤销此设备授权？</DialogTitle><DialogDescription>停止此设备后续的读取、追加和补齐。已经保存到其他设备的副本不会被远程抹除。</DialogDescription></DialogHeader>
        <p className="text-sm text-secondary">{revoke && peerLabel(revoke)} · {profileName}</p>
        <DialogFooter><Button variant="outline" disabled={!!operation} onClick={() => setRevoke(null)}>取消</Button><Button variant="destructive" disabled={!!operation} onClick={() => void perform('revoke', async life => {
          if (!revoke) return; await peers.revoke(profileId, revoke.device_id, revoke.member_generation); if (!isCurrent(life)) return; await refresh(life); if (isCurrent(life)) setRevoke(null);
        })}>撤销授权</Button></DialogFooter>
      </DialogContent>
    </Dialog>
    <Dialog open={!!remove} onOpenChange={open => { if (!open && !operation) setRemove(null); }}>
      <DialogContent><DialogHeader><DialogTitle>删除这台设备的配对记录？</DialogTitle><DialogDescription>与「撤销」不同：这会移除本机保存的成员记录，之后可以重新配对。已保存的历史记录不会回滚。对方设备仍可能保留旧记录，需要在对方也删除或重新配对。</DialogDescription></DialogHeader>
        <p className="text-sm text-secondary">{remove && peerLabel(remove)} · {profileName}</p>
        {remove && remove.member_state === 'revoked' && <p className="text-sm text-destructive">这条记录当前处于「已撤销」状态，正是它会阻止重新配对。</p>}
        <DialogFooter><Button variant="outline" disabled={!!operation} onClick={() => setRemove(null)}>取消</Button><Button variant="destructive" data-testid="peer-remove-confirm" disabled={!!operation} onClick={() => void perform('remove', async life => {
          if (!remove || !peers.removeMember) return;
          await peers.removeMember(profileId, remove.device_id, remove.member_generation);
          if (!isCurrent(life)) return; await refresh(life); if (isCurrent(life)) { setRemove(null); setNotice('已删除配对记录，可以重新配对'); }
        })}>删除配对记录</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  </PageShell>;
}
