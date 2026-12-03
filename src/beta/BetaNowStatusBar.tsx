import { useEffect, useState, useSyncExternalStore } from 'react';
import type { BetaTimeblockController } from './timeblocks-controller';
import type { BetaActiveBlock } from './timeblocks-types';
import { isBetaVisualMode } from './visual-mode';

function remainingLabel(active: BetaActiveBlock): string {
  if (active.timer.mode === 'count_up') return '已专注';
  const left = Math.max(0, active.timer.duration_ms - active.work_ms);
  return left <= 0 && active.timer.end_mode === 'soft' ? '已超时' : '剩余';
}

/** Compact timeblock strip. It is a read-only projection; `onActivate` adds
 * the configured expand action without changing the displayed facts. */
export function BetaNowStatusBar({ controller, onActivate }: {
  controller: BetaTimeblockController;
  onActivate?: () => void;
}) {
  const state = useSyncExternalStore(controller.subscribe, controller.snapshot);
  const active = state.remote?.active ?? null;
  const clock = controller.displayClock();
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!active || isBetaVisualMode()) return;
    const timer = setInterval(() => setTick(value => value + 1), 1000);
    return () => clearInterval(timer);
  }, [active?.block_id, active?.phase]);
  void tick;
  const progress = active && active.timer.mode === 'count_down'
    ? Math.max(0, Math.min(100, active.work_ms / Math.max(1, active.timer.duration_ms) * 100))
    : 0;
  const phaseLabel = !active ? ''
    : active.phase === 'paused' ? '已暂停'
      : active.phase === 'feedback_pending' ? '待反馈'
        : active.phase === 'completed' ? '已完成' : '进行中';
  const statusText = !active ? ''
    : phaseLabel !== '进行中' ? phaseLabel
      : active.timer.mode === 'count_up' ? '已专注'
        : remainingLabel(active);
  const clockText = active && clock ? clock.text : '';
  const confirmedAt = active && state.remote
    ? state.remote.clock.server_now_ms - active.work_ms
    : 0;
  const confirmedLabel = active
    ? `${new Date(confirmedAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })} 确认`
    : '';
  const className = `beta-now-status${active ? '' : ' idle'}${onActivate ? '' : ' passive'}`;
  const ariaLabel = active
    ? `时间块 ${active.name}，${clockText}，${statusText}，${confirmedLabel}${onActivate ? '，点击展开计时卡' : ''}`
    : '时间块空闲';
  const content = <>
    <span className="dot" aria-hidden="true" />
    {active ? <>
      <b>{active.name || '未命名时间块'}</b>
      <span className="beta-now-status-clock" data-testid="beta-now-status-clock">{clockText}</span>
      <span className="beta-now-status-text">{statusText}</span>
      <span className="beta-now-status-age">{confirmedLabel}</span>
      <span className="spacer" />
      <span className="bar" aria-hidden="true"><i style={{ width: `${progress}%` }} data-testid="beta-now-status-progress" /></span>
    </> : <>
      <b>暂无进行中的时间块</b>
      <span className="spacer" />
      {onActivate && <span className="beta-now-status-text">打开</span>}
    </>}
  </>;
  return onActivate
    ? <button type="button" className={className} data-testid="beta-now-status" aria-label={ariaLabel} onClick={onActivate}>{content}</button>
    : <div className={className} data-testid="beta-now-status" role="group" aria-label={ariaLabel}>{content}</div>;
}
