import { useEffect, useState, useSyncExternalStore } from 'react';
import { Pause, Play } from 'lucide-react';
import type { BetaTimeblockController } from './timeblocks-controller';
import { isSoftCountdownOvertime, timeblockControlsBlocked } from './timeblocks-controller';
import { isBetaVisualMode } from './visual-mode';

/** Expanded timer card. Blank space collapses it; the round control only
 * pauses/resumes. Ending the block lives in its own explicit action so it can
 * never be confused with the time control. */
export function BetaNowTimerDock({ controller, onCollapse, onRequestFeedback }: {
  controller: BetaTimeblockController;
  onCollapse: () => void;
  onRequestFeedback: () => void;
}) {
  const state = useSyncExternalStore(controller.subscribe, controller.snapshot);
  const active = state.remote?.active ?? null;
  const [tick, setTick] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!active || isBetaVisualMode()) return;
    const timer = setInterval(() => setTick(value => value + 1), 1000);
    return () => clearInterval(timer);
  }, [active?.block_id, active?.phase]);
  useEffect(() => {
    if (state.remote && !active) onCollapse();
  }, [active, onCollapse, state.remote]);
  void tick;
  if (!active) return null;
  const block = active;
  const disabled = timeblockControlsBlocked(state) || busy;
  const phaseLabel = block.phase === 'paused' ? '已暂停'
    : block.phase === 'feedback_pending' ? '待反馈'
      : block.phase === 'completed' ? '已完成'
        : isSoftCountdownOvertime(block) ? '到点继续' : '专注中';
  const progress = block.timer.mode === 'count_down'
    ? Math.max(0, Math.min(100, block.work_ms / Math.max(1, block.timer.duration_ms) * 100))
    : 0;
  const confirmedAt = state.remote ? state.remote.clock.server_now_ms - block.work_ms : 0;
  const confirmedLabel = `${new Date(confirmedAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })} 开始`;
  const clockText = controller.displayClock()?.text ?? '00:00';
  async function togglePause() {
    if (disabled) return;
    setBusy(true); setError('');
    try {
      await controller.control(block.phase === 'paused' ? 'resume' : 'pause', block.block_id);
    } catch (failure) {
      setError(failure && typeof failure === 'object' && 'message' in failure
        ? String(failure.message)
        : '时间块操作尚未确认，请查证后重试');
    } finally {
      setBusy(false);
    }
  }
  return <section className="beta-now-timer-dock" data-testid="beta-now-timer-dock" role="group" tabIndex={0}
    aria-label={`专注计时卡 ${block.name}，${clockText}，${phaseLabel}，点击空白处收起`}
    onClick={onCollapse}
    onKeyDown={event => {
      if (event.key === 'Escape' || event.key === 'Enter' || event.key === ' ') {
        event.preventDefault(); onCollapse();
      }
    }}>
    <span className="dot" aria-hidden="true" />
    <span className="copy">
      <b>{block.name || '未命名时间块'}</b>
      <small>{phaseLabel} · {confirmedLabel}</small>
    </span>
    <span className="clock" data-testid="beta-now-timer-dock-clock">{clockText}</span>
    <button type="button" className="feedback" data-testid="beta-now-timer-feedback" disabled={disabled}
      aria-label={block.phase === 'feedback_pending' ? '填写结束反馈' : '结束时间块并填写反馈'}
      onClick={event => { event.stopPropagation(); onRequestFeedback(); }}
      onKeyDown={event => event.stopPropagation()}>
      {block.phase === 'feedback_pending' ? '填写反馈' : '结束'}
    </button>
    <button type="button" className="control" disabled={disabled} aria-label={block.phase === 'paused' ? '继续计时' : '暂停计时'}
      onClick={event => { event.stopPropagation(); void togglePause(); }}
      onKeyDown={event => event.stopPropagation()}>
      {block.phase === 'paused' ? <Play size={15} aria-hidden="true" /> : <Pause size={15} aria-hidden="true" />}
    </button>
    {block.timer.mode === 'count_down' && <span className="bar" aria-hidden="true"><i style={{ width: `${progress}%` }} /></span>}
    {error && <p role="alert" className="error">{error}</p>}
  </section>;
}
