import { useEffect, useState, useSyncExternalStore } from 'react';
import type { BetaTimeblockController } from './timeblocks-controller';
import type { BetaActiveBlock } from './timeblocks-types';
import { isBetaVisualMode } from './visual-mode';

function remainingLabel(active: BetaActiveBlock): string {
  if (active.timer.mode === 'count_up') return '计时中';
  const left = Math.max(0, active.timer.duration_ms - active.work_ms);
  if (left <= 0) return active.timer.end_mode === 'soft' ? '已到点 · 可继续' : '已到点';
  return `剩余 ${Math.max(1, Math.ceil(left / 60_000))} 分钟`;
}

/** Compact timeblock strip directly above the composer. It is a read-only
 * projection; opening the sheet exposes the full BetaFocusTimer controller. */
export function BetaNowStatusBar({ controller, onOpenTimer }: {
  controller: BetaTimeblockController;
  onOpenTimer: () => void;
}) {
  const state = useSyncExternalStore(controller.subscribe, controller.snapshot);
  const active = state.remote?.active ?? null;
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
  const confirmedAt = active && state.remote
    ? state.remote.clock.server_now_ms - active.work_ms
    : 0;
  const confirmedLabel = active
    ? `${new Date(confirmedAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })} 确认`
    : '';
  return <button type="button" className={`beta-now-status${active ? '' : ' idle'}`}
    data-testid="beta-now-status" title={phaseLabel || undefined} aria-label={active ? `时间块 ${active.name}，${remainingLabel(active)}，${confirmedLabel}` : '时间块空闲，打开时间块面板'}
    onClick={onOpenTimer}>
    <span className="dot" aria-hidden="true" />
    {active ? <>
      <b>{active.name || '未命名时间块'}</b>
      <span className="beta-now-status-text">{remainingLabel(active)}</span>
      <span className="beta-now-status-age">{confirmedLabel}</span>
      <span className="spacer" />
      <span className="bar" aria-hidden="true"><i style={{ width: `${progress}%` }} data-testid="beta-now-status-progress" /></span>
    </> : <>
      <b>暂无进行中的时间块</b>
      <span className="spacer" />
      <span className="beta-now-status-text">打开</span>
    </>}
  </button>;
}
