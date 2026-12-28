import { createContext, useContext, useLayoutEffect, useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { getTimerPreferences } from '@/config/timer-preferences';
import { getTimerEndSoundPresetById } from '@/lib/media/timer-end-sounds';
import { MAX_CLOCK_EXTRAPOLATION_MS, type BetaTimeblockController } from './timeblocks-controller';
import type { BetaTimeblockSnapshot } from './timeblocks-types';
import { ReminderTrace, traceLabels, type TraceStage } from './reminder-trace';
import { ReminderHistory, reminderOutcomes, reminderSounds, type ReminderOutcome, type ReminderPlayback, type ReminderResult } from './reminder-history';
import {
  compareReminderPriority, describeTrigger, isDeadlineRule, isWeeklyRule, readReminderRules,
  reminderRulesKey, subscribeReminderRules, type ReminderRule, type WeeklyReminderRule,
} from './reminder-rules';

type Cue = { rule: ReminderRule; key: string; at: number; block?: string };
type Status = { text: string; next: Record<string, string>; reasons: Record<string, string> };
type Report = Status & { scope: string; entries: ReminderResult[]; unavailable: boolean; trace: ReminderTrace; setLogging: (enabled: boolean) => void };
type Banner = { text: string; sound: string; close: () => void; mounted: () => void };
export type ReminderPanel = Report & {
  resultsOpen: boolean; traceOpen: boolean;
  openResults: (open: boolean) => void; openTrace: (open: boolean) => void;
};
const ReportContext = createContext<ReminderPanel | null>(null);
const OutputContext = createContext<{ report: (value: Report | null) => void; show: (value: Banner | null) => void } | null>(null);

export function useReminderReport(profile: string, device: string) {
  const report = useContext(ReportContext);
  return report?.scope === reminderRulesKey(profile, device) ? report : null;
}

export function ForegroundReminderProvider({ children }: { children: ReactNode }) {
  const [report, setReport] = useState<Report | null>(null);
  const [banner, show] = useState<Banner | null>(null);
  const [output] = useState(() => ({ report: setReport, show }));
  useLayoutEffect(() => { banner?.mounted(); }, [banner]);
  // The two settings layouts remount at the desktop breakpoint. Retain the
  // disclosure only for the current scope, independently of that presentation.
  const [resultsScope, setResultsScope] = useState<string>();
  const [traceScope, setTraceScope] = useState<string>();
  return <OutputContext.Provider value={output}><ReportContext.Provider value={report && {
    ...report, resultsOpen: resultsScope === report.scope, traceOpen: traceScope === report.scope,
    openResults: open => setResultsScope(open ? report.scope : undefined),
    openTrace: open => setTraceScope(open ? report.scope : undefined),
  }}>
    {children}
    {banner && <aside role="alert" aria-label="前台提醒" className="fixed inset-x-3 top-[max(12px,env(safe-area-inset-top))] z-50 mx-auto flex max-w-md items-center gap-2 rounded-xl border border-border-page bg-card p-3 text-sm shadow-lg">
      <div className="min-w-0 flex-1 [overflow-wrap:anywhere]"><strong>前台提醒</strong>
        <p className="line-clamp-3">{banner.text}</p><p className="text-xs text-secondary">{banner.sound}</p></div>
      <Button type="button" size="sm" variant="outline" aria-label="关闭前台提醒" onClick={banner.close}>知道了</Button>
    </aside>}
  </ReportContext.Provider></OutputContext.Provider>;
}

// Use local calendar days rather than adding 24 hours across a DST transition.
function nextWeekly(rule: WeeklyReminderRule, after: number): Cue | null {
  const date = new Date(after);
  const [hour, minute] = rule.trigger.atLocalTime.split(':').map(Number);
  for (let offset = 0; offset <= 7; offset++) {
    const day = new Date(date.getFullYear(), date.getMonth(), date.getDate() + offset, hour, minute);
    if (day.getTime() <= after || !rule.conditions.weekdays.includes(day.getDay() || 7)
      || day.getHours() !== hour || day.getMinutes() !== minute) continue;
    return { rule, at: day.getTime(), key: `clock:${day.getFullYear()}-${day.getMonth() + 1}-${day.getDate()}:${rule.trigger.atLocalTime}` };
  }
  return null;
}

function countdown(snapshot: BetaTimeblockSnapshot, device: string) {
  const block = snapshot.active;
  if (!block || block.timer.mode !== 'count_down') return 'idle';
  if (block.phase === 'paused') return 'paused';
  if (block.phase !== 'running' || block.deadline_reached || block.deadline?.remaining_ms === 0) return 'ended';
  if (!block.deadline) return 'missing';
  const blocked: ReminderOutcome | null = !block.deadline.eligible || block.deadline.owner_device_id !== device
    ? 'ineligible' : snapshot.clock.wall_clock_moved_back ? 'rollback' : null;
  // epoch_changed compares the last fact to this process, not two consecutive
  // reads. It stays true throughout a restored run. Follow Host remaining_ms.
  return { id: block.block_id, name: block.name, timer: block.timer, deadline: block.deadline, blocked, recovered: snapshot.clock.epoch_changed };
}

type Sample = { at: number; received: number; server: number; runtime: string; block: ReturnType<typeof countdown> };
function continuous(before: Sample | null, now: Sample): before is Sample {
  if (!before || before.runtime !== now.runtime) return false;
  const deltas = [now.at - before.at, now.received - before.received, now.server - before.server];
  return deltas.every(delta => delta >= 0 && delta <= MAX_CLOCK_EXTRAPOLATION_MS);
}
function sameRun(a: Sample['block'], b: Sample['block']) {
  if (typeof a === 'string' || typeof b === 'string') return false;
  const left = a.deadline, right = b.deadline;
  return a.id === b.id && a.recovered === b.recovered && left.deadline_id === right.deadline_id
    && left.owner_generation === right.owner_generation && left.generation === right.generation
    && left.due_at_ms === right.due_at_ms && left.end_mode === right.end_mode
    && left.remaining_ms - right.remaining_ms <= MAX_CLOCK_EXTRAPOLATION_MS;
}
function displayTime(at: number) {
  const date = new Date(at);
  return `${date.getMonth() + 1}/${date.getDate()} ${date.toTimeString().slice(0, 8)}`;
}

/** The single-writer workspace supplies fresh samples even outside Now.
 * No view timers, background alarms, Host writes or extra snapshot requests. */
export function useForegroundReminders(owner: BetaTimeblockController | null, profile: string, device: string) {
  const output = useContext(OutputContext);
  useLayoutEffect(() => {
    if (!owner || !profile || !output) return;
    const scope = reminderRulesKey(profile, device);
    const receiptKey = `${scope}:foreground-receipts:v1`;
    const history = new ReminderHistory(scope);
    let config: ReturnType<typeof readReminderRules>;
    let activeSince: number;
    let receipts = new Set<string>();
    let storageFailed = false;
    let last: Sample | null = null;
    let gap: ReminderOutcome = 'late';
    // Keep a reason stable across ticks of this run only. Stored results are
    // evidence about earlier observations, never evidence of a new firing.
    const skipped = new Map<string, ReminderOutcome>();
    let observed: BetaTimeblockSnapshot | null = null;
    let status: Status = { text: '', next: {}, reasons: {} };
    let audio: HTMLAudioElement | null = null;
    let current: ReminderResult | null = null;
    let released: (() => void) | null = null;
    const trace = new ReminderTrace(scope);
    const publish = () => {
      trace.flush();
      output.report({ scope, ...status, entries: history.entries, unavailable: history.unavailable, trace, setLogging });
    };
    function setLogging(enabled: boolean) {
      trace.setEnabled(enabled);
      if (enabled && trace.enabled) trace.load(config);
      publish();
    }
    function report(text: string, next: Record<string, string> = {}, reasons: Record<string, string> = {}) {
      const update = { text, next, reasons };
      if (!trace.flush() && JSON.stringify(status) === JSON.stringify(update)) return;
      status = update;
      publish();
    }
    function close() {
      if (current && !current.closed) released?.();
      released = null;
      current = null;
      audio?.pause(); audio = null;
      output!.show(null);
    }
    function deliver(cues: Cue[]) {
      cues.sort((a, b) => compareReminderPriority(a.rule, b.rule));
      const winner = cues[0].rule;
      const entry: ReminderResult = {
        key: cues.find(c => c.block !== undefined)?.key ?? cues[0].key,
        at: Date.now(), revision: config.revision, rules: cues.slice(0, 16).map(c => c.rule.id),
        winner: winner.id, outcome: 'triggered', sound: 'none', mounted: false, closed: false,
      };
      // Reserve the occurrence, not the current deadline generation: pause and
      // resume replace that generation. Only the locked main workspace writes.
      receipts = new Set([...receipts, ...cues.map(c => c.key)].slice(-256));
      try { localStorage.setItem(receiptKey, JSON.stringify([...receipts])); }
      catch {
        storageFailed = true;
        trace.add('storage', winner);
        history.record({ ...entry, outcome: 'storage', winner: null });
        return;
      }
      close();
      current = entry;
      const log = trace.outputFor(winner);
      released = () => log('released');
      log('reserved');
      const text = cues.map(({ rule, block }) => `${block || rule.id} · ${describeTrigger(rule)}`).join('；');
      function save() { history.record({ ...entry }); publish(); }
      function show(sound: ReminderPlayback, label?: string) {
        if (current !== entry) return;
        if (entry.sound === 'none') log('banner');
        log(sound);
        entry.sound = sound;
        save();
        output!.show({ text, sound: [reminderSounds[sound], label].filter(Boolean).join(' · '),
          mounted() {
            if (current !== entry || entry.mounted) return;
            log('mounted'); entry.mounted = true; save();
          },
          close() {
            if (current !== entry) return;
            log('closed'); entry.closed = true; save(); close();
          },
        });
      }
      if (winner.action.kind !== 'notify' || winner.action.sound.kind === 'silent') return show('silent');
      const sound = winner.action.sound;
      if (sound.kind === 'default') return show('system');
      try {
        const prefs = getTimerPreferences();
        if (!prefs.countdownEndSoundEnabled) return show('muted');
        const preset = getTimerEndSoundPresetById(sound.kind === 'preset' ? sound.presetId : prefs.countdownEndSoundPresetId);
        show('requested', preset.label);
        audio = new Audio(preset.url);
        void audio.play().then(() => show('started', preset.label), () => show('failed'));
      } catch { show('failed'); }
    }
    function observe() {
      const { remote, identity, pending, error, receivedAt } = owner!.snapshot();
      const submitting = pending.some(item => item.state !== 'rejected');
      if (document.hidden || error || !remote || remote.profile_id !== profile || identity?.device_id !== device || !identity.runtime_id || submitting) {
        if (document.hidden) gap = 'hidden';
        else if (last) gap = 'interrupted';
        trace.state(document.hidden ? 'background' : error ? 'error' : submitting ? 'pending' : 'waiting');
        last = null; observed = remote;
        report(document.hidden ? '后台暂停，不补发' : '等待本机时间块状态确认');
        return;
      }
      if (config.source === 'invalid' || storageFailed) return report('本机规则或去重记录不可用，已暂停。请检查存储并重新打开档案。');
      if (remote === observed) return;
      observed = remote;
      const at = Date.now();
      const block = countdown(remote, device);
      trace.sample(remote.active?.block_id, remote.active?.deadline?.remaining_ms);
      const qualification: TraceStage = typeof block === 'string' ? block : block.blocked ?? (block.recovered ? 'recovered' : 'eligible');
      trace.state(qualification);
      const sample: Sample = { at, received: receivedAt, server: remote.clock.server_now_ms, runtime: identity.runtime_id, block };
      const before = continuous(last, sample) ? last : null;
      const missed = last && !before ? 'interrupted' : gap;
      const prior = before && typeof before.block !== 'string' && sameRun(before.block, block) ? before.block : null;
      if (!prior) skipped.clear();
      last = sample;
      gap = 'late';
      const due: Cue[] = [];
      const future: Cue[] = [];
      const reasons: Record<string, string> = Object.create(null);
      for (const rule of config.rules) {
        if (!rule.enabled || rule.action.kind !== 'notify') continue;
        if (isWeeklyRule(rule)) {
          const candidate = nextWeekly(rule, before?.at ?? at);
          if (!candidate) continue;
          const duplicate = receipts.has(candidate.key);
          trace.state(duplicate ? 'dedup' : candidate.at <= at ? 'tick' : 'weekly', rule);
          if (candidate.at <= at && !duplicate) due.push(candidate);
          const next = candidate.at <= at || duplicate ? nextWeekly(rule, candidate.at) : candidate;
          if (next) future.push(next);
        } else if (isDeadlineRule(rule) && rule.trigger.offsetSeconds < 0) {
          if (typeof block === 'string') { reasons[rule.id] = traceLabels[block]; continue; }
          const threshold = -rule.trigger.offsetSeconds * 1000;
          const key = `block:${block.id}:${threshold}`;
          const left = block.deadline.remaining_ms - threshold;
          const cue = { rule, key, at: at + left, block: block.name };
          const crossed = prior && prior.deadline.remaining_ms > threshold && left <= 0;
          if (crossed) trace.add('crossed', rule);
          if (receipts.has(key)) {
            trace.state('dedup', rule);
            reasons[rule.id] = '本块已有去重标记，不重复提醒'; continue;
          }
          let blocked: ReminderOutcome | null = block.blocked;
          if (blocked) reasons[rule.id] = reminderOutcomes[blocked];
          else if (block.timer.duration_ms <= threshold) {
            trace.state('short', rule);
            reasons[rule.id] = '提前量须小于本块计划时长'; continue;
          } else if (block.timer.duration_ms < (rule.conditions.minPlannedSeconds ?? 0) * 1000) {
            reasons[rule.id] = '本块短于规则要求的最短时长'; blocked = 'short';
          } else if (rule.conditions.blockMode !== 'any' && rule.conditions.blockMode !== block.timer.end_mode) {
            reasons[rule.id] = `当前为${block.timer.end_mode === 'hard' ? '到点结束' : '到点继续'}，与规则不匹配`;
            blocked = 'mode';
          }
          // A current mismatch does not establish what happened before this view opened.
          if (blocked && !crossed) { trace.state(blocked, rule); continue; }
          if (left > 0) { trace.state('armed', rule); future.push(cue); continue; }
          if (crossed && !blocked && !prior?.blocked && cue.at > activeSince) {
            due.push(cue);
            reasons[rule.id] = '本块已有去重标记，不重复提醒';
            continue;
          }
          const outcome = blocked ?? skipped.get(rule.id) ?? (!before ? missed
            : !prior || prior.blocked ? 'changed' : crossed && cue.at <= activeSince ? 'edited' : 'late');
          skipped.set(rule.id, outcome);
          if (crossed) trace.add(outcome, rule);
          else trace.state(outcome, rule);
          if (!blocked) reasons[rule.id] = reminderOutcomes[outcome];
          if (!history.entries.some(item => item.key === key) && !due.some(item => item.key === key)) {
            history.record({ key, at, revision: config.revision, rules: [rule.id], winner: null,
              outcome, sound: 'none', mounted: false, closed: false });
            publish();
          }
        }
      }
      if (due.length) deliver(due);
      if (storageFailed) return report('无法保存去重记录，已暂停。请检查存储并重新打开档案。');
      future.sort((a, b) => a.at - b.at);
      const next = Object.fromEntries(future.map(cue => [cue.rule.id, displayTime(cue.at)]));
      report(future.length ? `下次前台提醒：${next[future[0].rule.id]} · ${describeTrigger(future[0].rule)}` : '前台已连接 · 暂无下一次提醒', next, reasons);
    }
    function reload() {
      close();
      // The last snapshot may predate a same-window edit by one sample.
      activeSince = Date.now();
      if (config) gap = 'edited';
      config = readReminderRules(profile, device);
      try {
        const saved = JSON.parse(localStorage.getItem(receiptKey) ?? '[]');
        storageFailed = !Array.isArray(saved) || saved.some(value => typeof value !== 'string');
        if (!storageFailed) receipts = new Set(saved);
      } catch { storageFailed = true; }
      trace.load(config);
      if (storageFailed) trace.add('corrupt');
      observed = null; last = null; observe();
    }
    function visibility() {
      close(); activeSince = Date.now(); gap = 'hidden'; last = null; observed = owner!.snapshot().remote;
      trace.state(document.hidden ? 'background' : 'foreground');
      report(document.hidden ? '后台暂停，不补发' : '等待本机时间块状态确认');
    }
    const unsubscribe = owner.subscribe(observe);
    const stop = subscribeReminderRules(scope, reload);
    document.addEventListener('visibilitychange', visibility);
    reload();
    return () => { unsubscribe(); stop(); document.removeEventListener('visibilitychange', visibility); close(); trace.flush(); output.report(null); };
  }, [owner, profile, device, output]);
}
