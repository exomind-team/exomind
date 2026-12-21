import { useMemo, useState, useSyncExternalStore } from 'react';
import { Activity, Bell, Clock3, LayoutDashboard, ListTodo, Moon, NotebookPen, Plus, Sparkles, Target } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { BetaTaskPanel, type BetaTaskPanelService } from './BetaTaskPanel';
import type { BetaTimeblockController } from './timeblocks-controller';
import type { BetaTimelineItem } from './timeblocks-types';
import type { BetaHomeMode } from './home-view';

type ActivityFilter = 'all' | 'agent' | 'task' | 'mine' | 'timer' | 'reminder';
type ActivityRow = { id: string; kind: ActivityFilter; label: string; detail: string; at: number };

const FILTERS: { value: ActivityFilter; label: string }[] = [
  { value: 'all', label: '全部' },
  { value: 'agent', label: 'Agent Note' },
  { value: 'task', label: '任务' },
  { value: 'mine', label: '我的记录' },
  { value: 'timer', label: '计时' },
  { value: 'reminder', label: '提醒' },
];

function timeText(at: number): string {
  return new Date(at).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
}

function actionName(item: Extract<BetaTimelineItem, { kind: 'timeblock' }>): { name: string; at: number; kind: string } | null {
  const record = item.record;
  if (record.payload.kind !== 'action') return null;
  const action = record.payload.action;
  const at = record.effective_at_ms || record.occurred_at_ms;
  if (action.kind === 'start') return { name: action.name || '未命名时间块', at, kind: 'start' };
  if (action.kind === 'rotate') return { name: action.next.name || '未命名时间块', at, kind: 'rotate' };
  if (action.kind === 'end_action') return { name: '时间块结束', at, kind: 'end' };
  if (action.kind === 'pause' || action.kind === 'resume') return { name: action.kind === 'pause' ? '时间块暂停' : '时间块恢复', at, kind: action.kind };
  return null;
}

function activityRow(item: BetaTimelineItem): ActivityRow | null {
  if (item.kind === 'capture') {
    const text = (item.record.text || '').replace(/\s+/g, ' ').trim();
    if (!text) return null;
    const agent = item.record.author_kind === 'agent_note';
    return {
      id: `capture:${item.record.event_id}`,
      kind: agent ? 'agent' : 'mine',
      label: agent ? 'Agent Note' : '我的记录',
      detail: text.slice(0, 96),
      at: item.record.occurred_at_ms,
    };
  }
  if (item.kind === 'timeblock') {
    const action = actionName(item);
    if (action) return { id: `timeblock:${item.record.event_id}`, kind: action.kind === 'start' || action.kind === 'rotate' ? 'timer' : 'task', label: '计时', detail: action.name, at: action.at };
    return { id: `timeblock:${item.record.event_id}`, kind: 'reminder', label: '提醒', detail: item.record.payload.kind === 'deadline_reached' || item.record.payload.kind === 'run_deadline_reached' ? '时间块到点提醒' : '时间块状态', at: item.record.effective_at_ms || item.record.occurred_at_ms };
  }
  if (item.kind === 'agent_summary/1') {
    return { id: `agent:${item.record.event_id ?? item.record.local_seq ?? 'unknown'}`, kind: 'agent', label: 'Agent Note', detail: '外部 Agent 记录', at: item.record.occurred_at_ms ?? 0 };
  }
  if (item.kind === 'summary/1') {
    return { id: `summary:${item.record.event_id ?? item.record.local_seq ?? 'unknown'}`, kind: 'agent', label: '回顾', detail: '档案回顾', at: item.record.occurred_at_ms ?? 0 };
  }
  return null;
}

function upcoming(items: BetaTimelineItem[], now: number): { name: string; at: number } | null {
  const candidates = items
    .filter((item): item is Extract<BetaTimelineItem, { kind: 'timeblock' }> => item.kind === 'timeblock')
    .map(actionName)
    .filter((value): value is { name: string; at: number; kind: string } => !!value && (value.kind === 'start' || value.kind === 'rotate') && value.at > now)
    .sort((left, right) => left.at - right.at);
  return candidates[0] ? { name: candidates[0].name, at: candidates[0].at } : null;
}

function phaseText(phase: string): string {
  if (phase === 'running') return '进行中';
  if (phase === 'paused') return '已暂停';
  if (phase === 'feedback_pending') return '等待反馈';
  if (phase === 'completed') return '已完成';
  return phase;
}

export function BetaHomePanel({ mode, onModeChange, focus, items, now, quiet, onQuietChange, onQuickRecord, onOpenTimer, taskService, visible = true }: {
  mode: BetaHomeMode;
  onModeChange: (mode: BetaHomeMode) => void;
  focus: BetaTimeblockController;
  items: BetaTimelineItem[];
  now: number;
  quiet: boolean;
  onQuietChange: (quiet: boolean) => void;
  onQuickRecord: () => void;
  onOpenTimer: () => void;
  taskService?: BetaTaskPanelService;
  visible?: boolean;
}) {
  const state = useSyncExternalStore(focus.subscribe, focus.snapshot, focus.snapshot);
  const [filter, setFilter] = useState<ActivityFilter>('all');
  const active = state.remote?.active;
  const clock = focus.displayClock();
  const pending = state.remote?.pending_feedback?.length ?? 0;
  const next = useMemo(() => upcoming(items, now), [items, now]);
  const rows = useMemo(() => mode !== 'activity' ? [] : items.flatMap(item => {
    const row = activityRow(item);
    return row ? [row] : [];
  }).sort((left, right) => right.at - left.at), [items, mode]);
  const filtered = filter === 'all' ? rows : rows.filter(row => row.kind === filter);
  if (!visible) return null;
  const current = active
    ? <article className={`rounded-xl border border-brand-accent/30 bg-brand-accent/5 ${mode === 'focus' ? 'px-4 py-3 md:col-span-2' : 'px-3 py-2'}`}>
      <div className="flex items-center gap-2 text-[11px] font-medium text-brand-accent"><Target size={13} aria-hidden="true"/>{phaseText(active.phase)}</div>
      <p className={`mt-1 truncate font-semibold ${mode === 'focus' ? 'text-lg' : 'text-base'}`}>{active.name || '未命名时间块'}</p>
      {active.note && <p className="truncate text-xs text-secondary">{active.note}</p>}
      <div className="mt-1 flex items-baseline gap-2"><span className={`font-mono font-semibold tabular-nums ${mode === 'focus' ? 'text-3xl' : 'text-2xl'}`}>{clock?.text ?? '00:00'}</span><span className="text-[11px] text-muted">{active.timer.mode === 'count_up' ? '正计时' : `${active.timer.end_mode} · 倒计时`}{clock?.endTimeText ? ` · ${clock.endTimeText}` : ''}</span></div>
      <Button className="mt-2 h-8 px-2" size="sm" variant="outline" onClick={onOpenTimer}>打开时间块</Button>
    </article>
    : <article className="rounded-xl border border-border-page bg-card px-3 py-2">
      <div className="flex items-center gap-2 text-[11px] font-medium text-muted"><Clock3 size={13} aria-hidden="true"/>当前</div>
      <p className="mt-1 text-sm font-medium">没有运行中的时间块</p>
      <Button className="mt-2 h-8 px-2" size="sm" onClick={onOpenTimer}><Plus size={14} aria-hidden="true"/>开始时间块</Button>
    </article>;

  const nextCard = <article className="rounded-xl border border-border-page bg-card px-3 py-2">
    <div className="flex items-center gap-2 text-[11px] font-medium text-muted"><Clock3 size={13} aria-hidden="true"/>下一件事</div>
    {next ? <><p className="mt-1 truncate text-sm font-medium">{next.name}</p><p className="text-xs text-secondary">{timeText(next.at)} · 还有 {Math.max(0, Math.round((next.at - now) / 60000))} 分钟</p></> : <p className="mt-1 text-xs text-muted">今天暂无计划中的下一件事</p>}
  </article>;

  const quick = <article className="rounded-xl border border-border-page bg-card px-3 py-2">
    <div className="flex items-center gap-2 text-[11px] font-medium text-muted"><Sparkles size={13} aria-hidden="true"/>快速</div>
    <div className="mt-2 flex flex-wrap gap-2">
      <Button size="sm" className="h-8" onClick={onQuickRecord}><NotebookPen size={14} aria-hidden="true"/>记录</Button>
      <Button size="sm" variant="outline" className="h-8" onClick={onOpenTimer}><Target size={14} aria-hidden="true"/>时间块</Button>
      {pending > 0 && <span role="status" className="inline-flex items-center gap-1 rounded-full bg-amber-500/10 px-2 py-1 text-[11px] text-amber-700 dark:text-amber-300"><Bell size={12} aria-hidden="true"/>待反馈 {pending}</span>}
    </div>
  </article>;

  const activity = <article className="rounded-xl border border-border-page bg-card px-3 py-2 md:col-span-2">
    <div className="flex flex-wrap items-center gap-1">
      <Activity size={13} className="text-muted" aria-hidden="true"/>
      {FILTERS.map(item => <Button key={item.value} size="sm" variant={filter === item.value ? 'secondary' : 'ghost'} className="h-7 px-2 text-[11px]" aria-pressed={filter === item.value} onClick={() => setFilter(item.value)}>{item.label}</Button>)}
      <span className="ml-auto text-[11px] text-muted">{filtered.length} 条</span>
    </div>
    <div className="mt-1 max-h-none space-y-1">
      {filtered.slice(0, 6).map(row => <div key={row.id} className="flex min-w-0 items-baseline gap-2 text-xs">
        <span className="w-9 shrink-0 text-[10px] tabular-nums text-muted">{timeText(row.at)}</span>
        <span className="shrink-0 text-[10px] text-brand-accent">{row.label}</span>
        <span className="min-w-0 flex-1 truncate text-secondary">{row.detail}</span>
      </div>)}
      {!filtered.length && <p className="py-2 text-xs text-muted">这个筛选下还没有记录。</p>}
      {filtered.length > 6 && <p className="text-[11px] text-muted">还有 {filtered.length - 6} 条，在下方记录历史中查看。</p>}
    </div>
  </article>;

  return <section data-testid="beta-home-panel" aria-label="主面板" className="shrink-0 border-b border-border-page bg-page/70 px-3 py-2">
    <div className="flex items-center gap-1">
      <div role="group" aria-label="主面板视图" className="flex items-center gap-1">
        <Button size="sm" variant={mode === 'workbench' ? 'secondary' : 'ghost'} className="h-8 px-2 text-xs" aria-pressed={mode === 'workbench'} data-testid="beta-home-mode-workbench" onClick={() => onModeChange('workbench')}><LayoutDashboard size={14} aria-hidden="true"/>工作台</Button>
        <Button size="sm" variant={mode === 'activity' ? 'secondary' : 'ghost'} className="h-8 px-2 text-xs" aria-pressed={mode === 'activity'} data-testid="beta-home-mode-activity" onClick={() => onModeChange('activity')}><Activity size={14} aria-hidden="true"/>活动流</Button>
        <Button size="sm" variant={mode === 'focus' ? 'secondary' : 'ghost'} className="h-8 px-2 text-xs" aria-pressed={mode === 'focus'} data-testid="beta-home-mode-focus" onClick={() => onModeChange('focus')}><Target size={14} aria-hidden="true"/>专注</Button>
        <Button size="sm" variant={mode === 'tasks' ? 'secondary' : 'ghost'} className="h-8 px-2 text-xs" aria-pressed={mode === 'tasks'} data-testid="beta-home-mode-tasks" onClick={() => onModeChange('tasks')}><ListTodo size={14} aria-hidden="true"/>任务</Button>
      </div>
      <div className="ml-auto flex items-center gap-2 text-[11px] text-muted">
        {quiet && <span className="inline-flex items-center gap-1"><Moon size={12} aria-hidden="true"/>安静</span>}
        {mode === 'focus' && <Button size="sm" variant={quiet ? 'secondary' : 'ghost'} className="h-7 px-2 text-[11px]" aria-pressed={quiet} onClick={() => onQuietChange(!quiet)}><Moon size={12} aria-hidden="true"/>安静模式</Button>}
      </div>
    </div>
    {mode === 'tasks' ? <div className="mt-2"><BetaTaskPanel service={taskService}/></div> : <div className={`mt-2 grid grid-cols-1 gap-2 md:grid-cols-3 ${quiet && mode === 'focus' ? 'opacity-90' : ''}`}>
      {current}
      {nextCard}
      {mode !== 'focus' && quick}
      {mode === 'activity' && activity}
      {mode === 'focus' && <article className="rounded-xl border border-border-page bg-card px-3 py-2">
        <div className="flex items-center gap-2 text-[11px] font-medium text-muted"><Bell size={13} aria-hidden="true"/>通知摘要</div>
        <p className="mt-1 text-sm font-medium">{pending ? `有 ${pending} 条等待反馈` : '没有待处理提醒'}</p>
        <p className="text-xs text-secondary">{next ? `下一件：${next.name} · ${timeText(next.at)}` : '今天暂无下一件事'}</p>
        {quiet && <p className="mt-1 text-[11px] text-muted">安静模式已开启：活动流收起，只保留时间块与通知摘要。</p>}
      </article>}
    </div>}
  </section>;
}
