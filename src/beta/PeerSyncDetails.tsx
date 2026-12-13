import { useEffect, useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import type { BetaPeer, BetaSyncAttempt, BetaSyncOutcome, BetaSyncStage } from './peers-client';

import { SYNC_STAGE_LABEL } from './peer-observation';
export { SYNC_STAGE_LABEL } from './peer-observation';

function useSecondClock() {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

export function PeerElapsed({ startedAt }: { startedAt: number }) {
  const now = useSecondClock();
  return <span className="peer-elapsed">{now < startedAt ? '用时未知' : `已等待 ${Math.floor((now - startedAt) / 1000)} 秒`}</span>;
}

export function PeerRetry({ observedAt, delay }: { observedAt: number; delay: number }) {
  const now = useSecondClock();
  const seconds = Math.ceil((delay - Math.max(0, now - observedAt)) / 1000);
  return <span className="peer-elapsed">{seconds > 0 ? `约 ${seconds} 秒后自动重试` : '重试时间已到，等待读回'}</span>;
}

const OUTCOME_LABEL: Record<BetaSyncOutcome, string> = {
  running: '进行中',
  confirmed: '已确认补齐本次记录',
  partial: '已交换部分记录，仍待补齐',
  unchanged: '已核对，本次无新记录',
  failed: '未完成',
  interrupted: '已中断',
};

function endpointOutcome(stage: BetaSyncStage, outcome: BetaSyncOutcome, code: string | null) {
  if (code === 'membership_denied') return '交换被拒绝，范围未知';
  if (code === 'peer_remote_unavailable') return '对方已应答，服务暂不可用';
  if (code === 'connection_lost') return stage === 'probe' ? '检查档案变化时连接中断' : '同步期间连接中断';
  if (stage === 'tls' && code === 'unreachable') return 'TLS 握手中断';
  if (code === 'pin_mismatch') return '应答设备的身份指纹不符';
  if (code === 'unreachable') return '未建立安全连接';
  if (code === 'peer_timeout') return `${SYNC_STAGE_LABEL[stage]}超时`;
  if (code) return `${SYNC_STAGE_LABEL[stage]}遇到问题`;
  return OUTCOME_LABEL[outcome];
}

type RenderTime = (timestamp: number) => ReactNode;

function AttemptDetails({ attempt, label, renderTime, historical }: {
  attempt: BetaSyncAttempt;
  label: string;
  renderTime: RenderTime;
  historical: boolean;
}) {
  return <div className="space-y-2 pb-2">
      <p>{attempt.manual ? '手动同步' : '后台同步'} · {historical && attempt.outcome === 'running' ? '上次读回时进行中' : OUTCOME_LABEL[attempt.outcome]}</p>
      <p className="flex flex-wrap gap-x-2 text-muted">
        <span>开始 {renderTime(attempt.started_at_ms)}</span>
        {attempt.finished_at_ms !== null && <span>结束 {renderTime(attempt.finished_at_ms)}</span>}
      </p>
      {attempt.error_code && <p>本次结果 <code>{attempt.error_code}</code></p>}
      {attempt.current_address && attempt.current_stage && <p className="break-all" role="status">{historical ? '上次读回：' : ''}{SYNC_STAGE_LABEL[attempt.current_stage]} · <code>{attempt.current_address}</code></p>}
      {attempt.endpoints.length > 0 && <ul className="space-y-1" aria-label={`${label}的逐地址结果`}>
        {attempt.endpoints.map((endpoint, index) => <li key={`${index}:${endpoint.address}`} className="peer-evidence">
          <code className="select-text break-all">{endpoint.address}</code>
          <p>{endpoint.authenticated ? '已核验身份 · ' : endpoint.stage === 'tls' ? 'TCP 已接通 · ' : ''}{endpointOutcome(endpoint.stage, endpoint.outcome, endpoint.error_code)} · {endpoint.elapsed_ms} ms
            {endpoint.error_code && <> · <code className="break-all">{endpoint.error_code}</code></>}</p>
        </li>)}
      </ul>}
  </div>;
}

export function PeerSyncDetails({ peer, renderTime, historical = false }: {
  peer: BetaPeer;
  renderTime: RenderTime;
  historical?: boolean;
}) {
  const attempt = peer.last_outbound_attempt;
  const manual = !attempt?.manual && peer.last_manual_attempt;
  const exchange = peer.last_exchange;
  if (!attempt && !manual && !exchange) return null;

  return <details className="text-xs text-secondary">
    <summary className="cursor-pointer py-2 font-medium">{attempt || manual ? '最近一次拨号' : '最近一次交换'}</summary>
    {attempt && <AttemptDetails label="最近一次拨号" attempt={attempt} renderTime={renderTime} historical={historical}/>}
    {manual && <div className="space-y-1 border-t border-border-card pt-2">
      <p className="font-medium">上次手动拨号</p>
      <AttemptDetails label="上次手动拨号" attempt={manual} renderTime={renderTime} historical/>
    </div>}
    {!attempt && !manual && <p className="pb-2">本机尚无拨号记录，已收到对端的同步结果。</p>}
    {exchange && <dl className="space-y-1 border-t border-border-card pt-2">
      <div><dt className="inline font-medium">上次记录交换 </dt><dd className="inline">{renderTime(exchange.observed_at_ms)} · 发出 {exchange.sent_facts} 条，收到 {exchange.received_facts} 条{exchange.events_complete ? ' · 当次目录已补齐' : ' · 还有记录待补齐'}</dd></div>
      <div><dt className="inline font-medium">时间块投影 </dt><dd className="inline">本机{projection(exchange.local_projection_complete)}，对方{projection(exchange.peer_projection_complete)}</dd></div>
      <div><dt className="inline font-medium">原件 </dt><dd className="inline">交换时{exchange.local_missing_originals ? '本机有缺件' : '本机未报告缺件'}，{exchange.peer_missing_originals ? '对方有缺件' : '对方未报告缺件'}</dd></div>
    </dl>}
  </details>;
}

function projection(complete: boolean | null) {
  return complete === null ? '待核对' : complete ? '完整' : '待补齐';
}

export function PeerSyncAddressInput({ label, disabled, onSync }: {
  label: string;
  disabled: boolean;
  onSync: (address: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [address, setAddress] = useState('');
  return <div className="space-y-2">
    <Button variant="ghost" size="sm" className="min-h-9" aria-expanded={open} onClick={() => setOpen(!open)}>
      {open ? '收起地址输入' : '使用其他地址'}
    </Button>
    {open && <form className="space-y-2" onSubmit={event => {
      event.preventDefault();
      if (!disabled && address.trim()) onSync(address.trim());
    }}>
      <label className="block space-y-1 text-xs font-medium">
        <span>{label}的同步地址</span>
        <Input autoFocus value={address} maxLength={128} autoCapitalize="none" spellCheck={false}
          placeholder="对方设备的 IP:端口" onChange={event => setAddress(event.target.value)}/>
      </label>
      <p className="text-xs text-secondary">使用现有配对核验设备身份。确认交换后才保存地址。</p>
      <Button variant="outline" size="sm" className="min-h-9" type="submit" disabled={disabled || !address.trim()}>用此地址同步</Button>
    </form>}
  </div>;
}
