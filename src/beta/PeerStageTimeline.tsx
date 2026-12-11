import type { ReactNode } from 'react';
import type { BetaPeer } from './peers-client';

/** The stages a peer connection actually passes through. The shipping page
 * used to collapse all of this into one `connection_state` word, so a user
 * could not tell "never found" from "found but refused". Each stage is shown
 * with its own status and the evidence behind it. */
export const PEER_STAGES = [
  { id: 'discovery', label: '发现', hint: '对方从公告、扫描或邀请中被看到' },
  { id: 'reachability', label: '可达', hint: '至少一个地址能建立 TCP 连接' },
  { id: 'identity', label: '身份', hint: '对端出示的指纹与本机记录一致' },
  { id: 'membership', label: '成员', hint: '双方都接受这次配对' },
  { id: 'route', label: '路由', hint: '至少一条可拨号地址已保存' },
  { id: 'sync', label: '同步', hint: '完成过一次完整的数据交换' },
  { id: 'ready', label: '就绪', hint: '当前可以正常同步' },
] as const;

export type PeerStageId = (typeof PEER_STAGES)[number]['id'];
export type PeerStageStatus = 'ok' | 'running' | 'failed' | 'not_started' | 'skipped';

const STATUS_LABEL: Record<PeerStageStatus, string> = {
  ok: '成功',
  running: '进行中',
  failed: '失败',
  not_started: '未开始',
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
  ok: 'text-emerald-600 dark:text-emerald-400',
  running: 'text-sky-600 dark:text-sky-400',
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
    case 'unreachable': return '对方地址当前连不上。确认对方设备在线、地址仍有效，或换一个候选地址再试。';
    case 'no_listener': return '地址能连上但没人应答。端口可能不对，或对方的外心没有启动同步。';
    case 'identity_mismatch': return '这个地址指向了别的设备。核对设备指纹，或换回对方的真实地址。';
    case 'pin_mismatch': return '证书与记录的身份不符。先确认对方是否重装过；是则删除配对后重新配对。';
    case 'timeout': return '连接在预算内没完成。网络质量差或丢包；可换一个地址，或稍后重试。';
    case 'tls_handshake_failed': return '安全连接没建立。确认双方版本兼容，再重试。';
    case 'invalid_address': return '地址格式不被接受。改成“IP:端口”的形式再试。';
    case 'connection_lost': return '同步中途断开。网络恢复后点“立即同步”重试。';
    default: return '先点“立即同步”重试；仍失败就复制诊断，并换一个候选地址试试。';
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

/** Derive the stage timeline from what the Host actually reported.
 *
 * This is deliberately conservative. A stage only reads `ok` when the Host's
 * fields prove it; anything the Host does not report stays `not_started` and
 * says so. A green tick here must mean the same thing as a green tick
 * elsewhere in the app, so nothing is inferred. */
export function peerStages(peer: BetaPeer): StageRow[] {
  const revoked = peer.member_state === 'revoked';
  const ready = peer.member_state === 'ready';
  const pending = peer.member_state === 'pending';
  const synced = peer.event_sync === 'complete';
  const hasRoute = peer.endpoints.length > 0;
  const failedCode = peer.last_error_code ?? null;
  const issue = peer.member_issue ?? (failedCode?.startsWith('member_') ? failedCode : null);
  const identityFailure = failedCode === 'pin_mismatch' || failedCode === 'identity_mismatch'
    || failedCode === 'tls_handshake_failed' || failedCode === 'protocol_mismatch';
  const reachabilityFailure = failedCode === 'unreachable' || failedCode === 'no_listener'
    || failedCode === 'invalid_address' || failedCode === 'timeout';
  const syncFailure = failedCode && !issue && !identityFailure && !reachabilityFailure;
  const reached = peer.last_sync_at_ms !== null || peer.connection_state === 'syncing';

  const discovery: StageRow = {
    id: 'discovery', status: 'ok', at: null,
    detail: hasRoute ? `已知设备，保存了 ${peer.endpoints.length} 个候选地址` : '已知设备',
  };
  const reachability: StageRow = reachabilityFailure
    ? { id: 'reachability', status: 'failed', detail: `上次失败：${failedCode}`, at: null, next: failureNextStep(failedCode) }
    : peer.connection_state === 'connecting'
      ? { id: 'reachability', status: 'running', detail: '正在尝试连接候选地址' }
      : reached
        ? { id: 'reachability', status: 'ok', detail: '有连接应答记录', at: peer.last_sync_at_ms }
        : { id: 'reachability', status: 'not_started', detail: hasRoute ? '有候选地址，当前可达性未确认' : '尚无候选地址', next: '探测已保存的地址，或在发现区填写对端地址。' };
  const identity: StageRow = identityFailure
    ? { id: 'identity', status: 'failed', detail: `上次安全连接失败：${failedCode}`, next: failureNextStep(failedCode) }
    : { id: 'identity', status: pending ? 'not_started' : 'ok', detail: pending ? '当前会话未确认身份' : '已有配对指纹', at: peer.alias_confirmed_at_ms ?? null };
  // The membership stage names the Host's own reason when it reports one. Only
  // falling back to the coarse `member_state` when it does not keeps a future
  // issue from being silently flattened into "pending".
  const membership: StageRow = issue
    ? { id: 'membership', status: 'failed', detail: memberIssueDetail(issue), at: null, next: memberIssueNextStep(issue) }
    : revoked
      ? { id: 'membership', status: 'failed', detail: '已撤销：同步停止，记录仍在', next: '要重新配对，先删除这条记录，再用对方的邀请加入。', at: null }
      : ready
        ? { id: 'membership', status: 'ok', detail: '双方已接受', at: null }
        : { id: 'membership', status: 'running', detail: '等待对方接受', next: '在对方设备上确认这次配对；一直没确认可以取消后重发。', at: null };
  const route: StageRow = hasRoute
    ? { id: 'route', status: 'ok', detail: '已保存可拨号地址', at: null }
    : { id: 'route', status: 'not_started', detail: '尚未保存路由', at: null };
  const sync: StageRow = syncFailure
    ? { id: 'sync', status: 'failed', detail: `上次同步失败：${failedCode}`, next: failureNextStep(failedCode) }
    : synced
      ? { id: 'sync', status: 'ok', detail: '上次记录已确认补齐', at: peer.last_sync_at_ms }
      : peer.connection_state === 'syncing'
        ? { id: 'sync', status: 'running', detail: '记录传输进行中' }
        : { id: 'sync', status: 'not_started', detail: ready ? '首次同步尚未确认' : '需要先完成配对' };
  const readyStage: StageRow = revoked
    ? { id: 'ready', status: 'skipped', detail: '已撤销，不再同步' }
    : synced && ready && !failedCode && !issue && peer.connection_state === 'idle'
      ? { id: 'ready', status: 'ok', detail: '上次确认可正常同步', at: peer.last_sync_at_ms }
      : { id: 'ready', status: 'not_started', detail: '当前同步就绪状态尚未确认' };

  return [discovery, reachability, identity, membership, route, sync, readyStage];
}

export function peerStageSummary(stages: StageRow[]): { ok: number; total: number; failed: StageRow | null } {
  const ok = stages.filter(stage => stage.status === 'ok').length;
  return { ok, total: stages.length, failed: stages.find(stage => stage.status === 'failed') ?? null };
}

/** One peer's stage timeline. Collapsed by default so the list stays scannable,
 * but the summary line always states how far it got and which stage failed. */
export function PeerStageTimeline({ peer, renderTime }: {
  peer: BetaPeer;
  renderTime: (timestamp: number) => ReactNode;
}) {
  const stages = peerStages(peer);
  const { ok, total, failed } = peerStageSummary(stages);
  return <details className="text-xs" data-testid={`peer-stages-${peer.device_id}`}>
    <summary className="cursor-pointer py-1 text-secondary">
      连接阶段 {ok}/{total} 完成{failed ? ` · 卡在「${PEER_STAGES.find(stage => stage.id === failed.id)?.label}」` : ''}
    </summary>
    <ol className="mt-2 space-y-1" aria-label={`${peer.effective_alias} 的连接阶段`}>
      {stages.map(stage => {
        const meta = PEER_STAGES.find(item => item.id === stage.id);
        return <li key={stage.id} className="flex flex-wrap items-start gap-2">
          <span className={`w-4 shrink-0 text-center ${STATUS_TONE[stage.status]}`} aria-hidden="true">{STATUS_GLYPH[stage.status]}</span>
          <span className="w-8 shrink-0 font-medium">{meta?.label}</span>
          <span className={`w-12 shrink-0 ${STATUS_TONE[stage.status]}`}>{STATUS_LABEL[stage.status]}</span>
          <span className="min-w-0 flex-1 text-secondary">{stage.detail}</span>
          {stage.at ? <span className="shrink-0 text-muted">{renderTime(stage.at)}</span> : null}
          {stage.next ? <span className="basis-full pl-14 text-secondary" data-testid={`stage-next-${stage.id}`}>
            <span className="text-muted">下一步：</span>{stage.next}
          </span> : null}
        </li>;
      })}
    </ol>
    <p className="mt-2 text-muted">阶段状态只依据服务已报告的事实；未报告的不推断。</p>
  </details>;
}
