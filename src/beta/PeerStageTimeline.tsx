import type { ReactNode } from 'react';
import type { BetaPeer } from './peers-client';
import { pendingHistory, sourceConfirmations } from './peer-confirmations';

/** The stages a peer connection actually passes through. The shipping page
 * used to collapse all of this into one `connection_state` word, so a user
 * could not tell "never found" from "found but refused". Each stage is shown
 * with its own status and the evidence behind it. */
export const PEER_STAGES = [
  { id: 'discovery', label: '发现', hint: '对方从公告、扫描或邀请中被看到' },
  { id: 'reachability', label: '可达', hint: '至少一个地址能建立 TCP 连接' },
  { id: 'identity', label: '身份', hint: '对端出示的指纹与本机记录一致' },
  { id: 'membership', label: '成员', hint: '本机档案的配对授权' },
  { id: 'route', label: '路由', hint: '本机保存的候选地址' },
  { id: 'sync', label: '同步', hint: '完成过一次完整的数据交换' },
  { id: 'ready', label: '就绪', hint: '上次确认的记录是否仍与本机目录一致' },
] as const;

export type PeerStageId = (typeof PEER_STAGES)[number]['id'];
export type PeerStageStatus = 'ok' | 'running' | 'failed' | 'not_started' | 'skipped';

const STATUS_LABEL: Record<PeerStageStatus, string> = {
  ok: '成功',
  running: '进行中',
  failed: '失败',
  not_started: '未确认',
  skipped: '不适用',
};

/** Non-colour signal for each status: a glyph and a shape, so the state is
 * readable without relying on the colour channel alone. */
const STATUS_GLYPH: Record<PeerStageStatus, string> = {
  ok: '✓',
  running: '⋯',
  failed: '✕',
  not_started: '·',
  skipped: '—',
};

const STATUS_TONE: Record<PeerStageStatus, string> = {
  ok: 'peer-checked',
  running: 'peer-working',
  failed: 'text-destructive',
  not_started: 'text-muted',
  skipped: 'text-muted',
};

export interface StageRow {
  id: PeerStageId;
  status: PeerStageStatus;
  /** What the status is based on, in the user's words. Never invent a reason:
   * when the evidence is missing say so rather than guessing. */
  detail: string;
  at?: number | null;
  /** What the user can do about this stage right now. A failed stage without
   * one would leave them with only "wait, refresh or close", which P12
   * forbids; so a failure always carries at least one concrete next step. */
  next?: string;
}

/** What a given failure code means for the user, in actionable words. */
function failureNextStep(code: string): string {
  switch (code) {
    case 'unreachable': return '本次未建立安全连接。展开「最近一次拨号」查看地址，也可使用设备卡里的其他地址。';
    case 'membership_denied': return '核对两端同一档案的成员授权和同步权限，再重试。';
    case 'peer_remote_unavailable': return '对方已应答，服务暂不可用。请从对方设备复制同步诊断。';
    case 'protocol_mismatch': return '核对两端运行的外心版本，再重试。';
    case 'no_listener': return '地址能连上但没人应答。端口可能不对，或对方的外心没有启动同步。';
    case 'identity_mismatch': return '这个地址指向了别的设备。核对设备指纹，或换回对方的真实地址。';
    case 'pin_mismatch': return '指纹与配对记录不符。先核对设备和地址，保留配对并尝试正确的地址。';
    case 'peer_timeout':
    case 'timeout': return '等待超时。核对对端是否在线，再重试或换一个地址。';
    case 'tls_handshake_failed': return '安全连接没建立。确认双方版本兼容，再重试。';
    case 'invalid_address': return '地址格式不被接受。改成“IP:端口”的形式再试。';
    case 'connection_lost': return '同步中途断开。网络恢复后点“立即同步”重试。';
    case 'membership_storage_unavailable': return '暂时无法读取或保存配对状态。保留现有配对，点“复制同步诊断”。';
    case 'sync_storage_unavailable':
    case 'storage_error': return '同步确认暂未保存。点“复制同步诊断”，再重试同步。';
    default: return '点“复制同步诊断”保留失败信息，再点“立即同步”重试。';
  }
}

/** What a membership issue means for the user, in actionable words. The Host
 * distinguishes these so the page does not have to guess: each one has a
 * different way out, and showing a generic "denied" would hide the only one that
 * applies. */
function memberIssueDetail(issue: string): string {
  switch (issue) {
    case 'member_missing': return '本机没有这台设备的成员记录';
    case 'member_revoked': return '这台设备的授权已撤销';
    case 'member_pin_mismatch': return '对方出示的身份与记录的指纹不一致';
    case 'member_not_ready': return '这次配对还没有双方确认完成';
    case 'member_generation_stale': return '授权在连接期间发生了变化';
    default: return '成员资格当前不可用';
  }
}

function memberIssueNextStep(issue: string): string {
  switch (issue) {
    case 'member_missing': return '用已有收据重建这台设备的成员记录；做不到就删除配对后重新配对。';
    case 'member_revoked': return '要恢复同步，先删除配对，再用对方的新邀请加入。';
    case 'member_pin_mismatch': return '核对地址是否指向了别的设备；对方重装过就先删除配对再重新加入。';
    case 'member_not_ready': return '在对方设备上确认这次配对；一直没确认可以取消后重发。';
    case 'member_generation_stale': return '刷新后重试；仍然失败就重新配对。';
    default: return '先刷新；仍然失败就删除配对后重新配对。';
  }
}

/** Keep the failure shown on the card and in the detailed timeline tied to
 * the same address, including when several candidates had a timeout. */
function failedEndpoint(peer: BetaPeer) {
  const code = peer.last_error_code;
  const attempt = peer.last_outbound_attempt;
  if (!code || !attempt || attempt.error_code !== code) return undefined;
  const failures = attempt.endpoints.filter(row => row.error_code === code).reverse();
  return failures.find(row => row.authenticated) ?? failures.find(row => row.stage === 'tls') ?? failures[0];
}

export function peerFailureHeadline(peer: BetaPeer): string | null {
  if (peer.connection_state !== 'error') return null;
  const failed = failedEndpoint(peer);
  if (peer.last_error_code === 'membership_denied') {
    return failed?.authenticated ? '已核验身份，交换被拒绝。拒绝范围未知，请核对双方的档案权限。'
      : '交换被拒绝。拒绝范围未知，请核对双方的档案权限。';
  }
  if (failed?.stage === 'save_route') return '地址未能保存，记录交换结果另见下方';
  if (failed?.stage === 'tls' && peer.last_error_code === 'peer_timeout') return 'TCP 已接通，TLS 身份核验超时';
  if (peer.last_error_code === 'peer_remote_unavailable') return '对方已应答，服务暂不可用';
  if (peer.last_error_code === 'peer_route_missing') return '没有可拨地址，可使用其他地址继续';
  if (peer.last_error_code === 'pin_mismatch') return '应答设备与配对指纹不同，请先核对地址';
  if (failed?.stage === 'dial') return '未能建立 TCP 连接，请核对设备和地址';
  if (failed?.stage === 'tls') return 'TCP 已接通，TLS 身份未核验通过';
  return null;
}

/** Derive the stage timeline from what the Host actually reported.
 *
 * This is deliberately conservative. A stage only reads `ok` when the Host's
 * fields prove it; anything the Host does not report stays `not_started` and
 * says so. A green tick here must mean the same thing as a green tick
 * elsewhere in the app, so nothing is inferred. */
export function peerStages(peer: BetaPeer, { historical = false, canUseAddress = false } = {}): StageRow[] {
  const revoked = peer.member_state === 'revoked';
  const ready = peer.member_state === 'ready';
  const pending = peer.member_state === 'pending';
  const synced = peer.event_sync === 'complete' && peer.last_sync_at_ms !== null;
  const hasRoute = peer.endpoints.length > 0;
  const addressRecovery = canUseAddress
    ? '在设备卡点「使用其他地址」，填写对方的 IP 和同步端口，无需重新配对。'
    : '请在对方设备开启同步，确认双方能互相发现，或从有地址的一端发起同步。';
  const attempt = peer.last_outbound_attempt;
  const busy = peer.connection_state === 'connecting' || peer.connection_state === 'syncing' || attempt?.outcome === 'running';
  const active = !historical && busy;
  const stage = active && attempt?.outcome === 'running' ? attempt.current_stage : null;
  const failedCode = busy ? null : peer.last_error_code;
  const failure = failedCode ? failedEndpoint(peer) : undefined;
  const tls = active ? stage === 'tls' : !busy && failure?.stage === 'tls';
  const issue = peer.member_issue;
  const identityFailure = (tls && failedCode !== null) || failedCode === 'pin_mismatch' || failedCode === 'identity_mismatch'
    || failedCode === 'tls_handshake_failed' || (failedCode === 'protocol_mismatch' && !failure?.authenticated);
  const reachabilityFailure = !tls && (failedCode === 'unreachable' || failedCode === 'no_listener'
    || failedCode === 'invalid_address' || failedCode === 'timeout'
    || (failedCode === 'peer_timeout' && failure?.stage === 'dial'));
  const routeFailure = failedCode === 'peer_route_missing' || failure?.stage === 'save_route';
  const syncFailure = failedCode && !identityFailure && !reachabilityFailure && !routeFailure;
  const authenticated = busy ? stage === 'sync' || stage === 'probe' || stage === 'save_route'
    : failure?.authenticated ?? attempt?.endpoints.some(endpoint => endpoint.authenticated);
  const reached = (!busy && peer.last_sync_at_ms !== null) || authenticated;
  const failedAt = busy ? null : attempt?.finished_at_ms ?? null;
  const receipt = peer.join_evidence === 'awaiting_finished' ? '本机已签发授权，未收到对方最后确认'
    : peer.join_evidence === 'finished' ? '本机已收到对方最后确认'
    : peer.join_evidence === 'ready_receipt' ? '本机已保存邀请方签发的授权回执' : '本机配对授权已就绪';

  const discovery: StageRow = {
    id: 'discovery', status: 'ok', at: null,
    detail: hasRoute ? `已知设备，保存了 ${peer.endpoints.length} 个候选地址` : '已知设备',
  };
  const reachability: StageRow = reachabilityFailure
    ? { id: 'reachability', status: 'failed', detail: `上次失败：${failedCode}`, at: failedAt, next: failureNextStep(failedCode) }
    : tls ? { id: 'reachability', status: 'ok', detail: 'TCP 已接通，不代表对方身份已验证', at: failedAt }
    : active && (stage === 'dial' || peer.connection_state === 'connecting') && !authenticated
      ? { id: 'reachability', status: 'running', detail: '正在尝试连接候选地址' }
      : reached
        ? { id: 'reachability', status: 'ok', detail: authenticated ? '本次拨号有安全连接应答' : '有历史连接应答', at: authenticated ? failedAt : peer.last_sync_at_ms }
        : { id: 'reachability', status: 'not_started', detail: hasRoute ? '有候选地址，当前可达性未确认' : '尚无候选地址', next: hasRoute && !historical ? '可用「立即同步」尝试已保存的地址。' : undefined };
  const identity: StageRow = identityFailure
    ? { id: 'identity', status: 'failed', detail: `上次安全连接失败：${tls ? 'TLS 握手未完成 · ' : ''}${failedCode}`, next: failureNextStep(failedCode), at: failedAt }
    : tls ? { id: 'identity', status: 'running', detail: '正在核验 TLS 身份' }
    : authenticated ? { id: 'identity', status: 'ok', detail: '本次拨号已核验身份', at: failedAt }
    : !busy && !failedCode && synced ? { id: 'identity', status: 'ok', detail: '上次交换时已核验身份', at: peer.last_sync_at_ms }
    : { id: 'identity', status: 'not_started', detail: pending ? '当前会话未确认身份' : '已保存配对指纹，本次身份未确认' };
  // The membership stage names the Host's own reason when it reports one. Only
  // falling back to the coarse `member_state` when it does not keeps a future
  // issue from being silently flattened into "pending".
  const membership: StageRow = issue && !(pending && issue === 'member_not_ready')
    ? { id: 'membership', status: 'failed', detail: memberIssueDetail(issue), at: null, next: memberIssueNextStep(issue) }
    : revoked
        ? { id: 'membership', status: 'failed', detail: '已撤销：同步停止，记录仍在', next: '要重新配对，先删除这条记录，再用对方的邀请加入。', at: null }
        : ready
          ? { id: 'membership', status: 'ok', detail: receipt, at: null }
          : { id: 'membership', status: 'running', detail: pendingHistory(peer), next: '请在对方设备上核对当前申请，确认档案、来源与替换范围后再继续。', at: null };
  const route: StageRow = routeFailure
    ? { id: 'route', status: 'failed', detail: failure?.stage === 'save_route' ? '本次地址未能保存' : '本次没有可尝试的地址',
      next: historical ? undefined : failure?.stage === 'save_route'
        ? '先查看「上次记录交换」，无需重复发送记录。核对地址后重试，仍无法保存时复制同步诊断。'
        : addressRecovery, at: failedAt }
    : stage === 'save_route'
      ? { id: 'route', status: 'running', detail: '正在保存这次核验的地址' }
    : hasRoute
      ? { id: 'route', status: 'ok', detail: `本机已保存 ${peer.endpoints.length} 个候选地址`, at: null }
      : { id: 'route', status: 'not_started', detail: '尚未保存路由', at: null, next: ready && !issue && !busy && !historical ? addressRecovery : undefined };
  const sync: StageRow = syncFailure
    ? { id: 'sync', status: 'failed', detail: failedCode === 'membership_denied'
      ? '本次交换被拒绝，拒绝范围未知' : `上次同步失败：${failedCode}`, next: failureNextStep(failedCode), at: failedAt }
    : stage === 'probe'
      ? { id: 'sync', status: 'running', detail: '正在检查档案变化' }
    : stage === 'sync' || (active && !stage && peer.connection_state === 'syncing')
      ? { id: 'sync', status: 'running', detail: '正在交换记录' }
      : synced
        ? { id: 'sync', status: 'ok', detail: '上次记录已确认补齐', at: peer.last_sync_at_ms }
        : { id: 'sync', status: 'not_started', detail: !ready ? '需要先完成配对' : peer.last_sync_at_ms === null ? '首次同步尚未确认' : '记录仍待补齐' };
  const readyStage: StageRow = revoked || historical
    ? { id: 'ready', status: 'skipped', detail: revoked ? '已撤销，不再同步' : '仅显示上次记录，当前状态未确认' }
    : synced && ready && !busy && !failedCode && !issue && peer.connection_state === 'idle' && !sourceConfirmations(peer)?.label
      ? { id: 'ready', status: 'ok', detail: '上次记录同步完成，原件另行确认', at: peer.last_sync_at_ms }
      : { id: 'ready', status: 'not_started', detail: '当前同步就绪状态尚未确认' };

  return [discovery, reachability, identity, membership, route, sync, readyStage];
}

export function peerStageSummary(stages: StageRow[]): { ok: number; total: number; failed: StageRow | null } {
  const ok = stages.filter(stage => stage.status === 'ok').length;
  return { ok, total: stages.length, failed: stages.find(stage => stage.status === 'failed') ?? null };
}

const CHECK_GROUPS: { label: string; checks: PeerStageId[] }[] = [
  { label: '本机条件', checks: ['discovery', 'membership', 'route'] },
  { label: '连接与交换', checks: ['reachability', 'identity', 'sync'] },
  { label: '上次结果', checks: ['ready'] },
];

export function PeerStageTimeline({ peer, label, renderTime, paused = false, stale = false, canUseAddress = false }: {
  peer: BetaPeer;
  label?: string;
  renderTime: (timestamp: number) => ReactNode;
  paused?: boolean;
  stale?: boolean;
  canUseAddress?: boolean;
}) {
  const stages = peerStages(peer, { historical: paused || stale, canUseAddress });
  const { failed } = peerStageSummary(stages);
  return <details className="peer-stages" data-testid={`peer-stages-${peer.device_id}`}>
    <summary className="cursor-pointer py-1 text-secondary">
      {stale ? '连接阶段 · 上次读回' : paused ? '连接阶段 · 已暂停'
        : `连接阶段${failed ? ` · 卡在「${PEER_STAGES.find(stage => stage.id === failed.id)?.label}」` : ''}`}
    </summary>
    <div role="group" aria-label={`${label ?? peer.effective_alias} 的连接阶段`}>
      {CHECK_GROUPS.map(group => <section key={group.label}>
        <h4>{group.label}</h4>
        {group.checks.map(id => {
          const stage = stages.find(item => item.id === id)!;
          const meta = PEER_STAGES.find(item => item.id === id)!;
          return <div className="peer-stage" key={id}>
            <span className={STATUS_TONE[stage.status]}>
              <span aria-hidden="true">{STATUS_GLYPH[stage.status]} </span>{meta.label}
              <span className="sr-only"> {STATUS_LABEL[stage.status]}</span>
            </span>
            <div>
              <p>{stage.detail}</p>
              {stage.at != null && <span className="text-muted">{renderTime(stage.at)}</span>}
              {stage.next && !stale && !paused && <p data-testid={`stage-next-${id}`}>{stage.next}</p>}
            </div>
          </div>;
        })}
      </section>)}
    </div>
    <p className="mt-2 text-muted">依据本机保存的成员、地址和最近的交换回执。未标时间的项目没有独立时间记录。</p>
  </details>;
}
