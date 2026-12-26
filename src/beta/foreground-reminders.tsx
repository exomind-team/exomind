import { createContext, useContext, useLayoutEffect, useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { getTimerPreferences } from '@/config/timer-preferences';
import { getTimerEndSoundPresetById } from '@/lib/media/timer-end-sounds';
import { MAX_CLOCK_EXTRAPOLATION_MS, type BetaTimeblockController } from './timeblocks-controller';
import type { BetaTimeblockSnapshot } from './timeblocks-types';
import {
  compareReminderPriority, describeTrigger, isDeadlineRule, isWeeklyRule, readReminderRules,
  reminderRulesKey, subscribeReminderRules, type ReminderRule, type WeeklyReminderRule,
} from './reminder-rules';

type Cue = { rule: ReminderRule; key: string; at: number; block?: string };
type Report = { scope: string; text: string; next: Record<string, string> };
type Banner = { text: string; sound: string; close: () => void };
const ReportContext = createContext<Report | null>(null);
const OutputContext = createContext<{ report: (value: Report | null) => void; show: (value: Banner | null) => void } | null>(null);

export function useReminderReport(profile: string, device: string) {
  const report = useContext(ReportContext);
  return report?.scope === reminderRulesKey(profile, device) ? report : null;
}

export function ForegroundReminderProvider({ children }: { children: ReactNode }) {
  const [report, setReport] = useState<Report | null>(null);
  const [banner, show] = useState<Banner | null>(null);
  const [output] = useState(() => ({ report: setReport, show }));
  return <OutputContext.Provider value={output}><ReportContext.Provider value={report}>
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
  if (!block || block.phase !== 'running' || block.deadline_reached || block.timer.mode !== 'count_down'
    || !block.deadline?.eligible || block.deadline.owner_device_id !== device || !block.deadline.remaining_ms
    || snapshot.clock.epoch_changed || snapshot.clock.wall_clock_moved_back) return null;
  return { id: block.block_id, name: block.name, timer: block.timer, deadline: block.deadline };
}

function displayTime(at: number) {
  const date = new Date(at);
  return `${date.getMonth() + 1}/${date.getDate()} ${date.toTimeString().slice(0, 8)}`;
}

/** The existing single-writer workspace supplies fresh samples even outside Now.
 * No view timers, background alarms, Host writes or extra snapshot requests. */
export function useForegroundReminders(owner: BetaTimeblockController | null, profile: string, device: string) {
  const output = useContext(OutputContext);
  useLayoutEffect(() => {
    if (!owner || !profile || !output) return;
    const scope = reminderRulesKey(profile, device);
    const receiptKey = `${scope}:foreground-receipts:v1`;
    let config: ReturnType<typeof readReminderRules>;
    let activeSince: number;
    let receipts = new Set<string>();
    let storageFailed = false;
    let last: { at: number; runtime: string; block: ReturnType<typeof countdown> } | null = null;
    let observed: BetaTimeblockSnapshot | null = null;
    let previousReport = '';
    let audio: HTMLAudioElement | null = null;
    const close = () => { audio?.pause(); audio = null; output.show(null); };
    function report(text: string, next: Record<string, string> = {}) {
      const key = text + JSON.stringify(next);
      if (key === previousReport) return;
      previousReport = key;
      output!.report({ scope, text, next });
    }
    function deliver(cues: Cue[]) {
      // Reserve the occurrence, not the current deadline generation: pause and
      // resume replace that generation. Only the locked main workspace writes.
      for (const cue of cues) receipts.add(cue.key);
      receipts = new Set([...receipts].slice(-256));
      try { localStorage.setItem(receiptKey, JSON.stringify([...receipts])); }
      catch { storageFailed = true; return; }
      close();
      const winner = cues.sort((a, b) => compareReminderPriority(a.rule, b.rule))[0].rule;
      const text = cues.map(({ rule, block }) => `${block || rule.id} · ${describeTrigger(rule)}`).join('；');
      const show = (sound: string) => output!.show({ text, sound, close });
      if (winner.action.kind !== 'notify' || winner.action.sound.kind === 'silent') return show('静音');
      const sound = winner.action.sound;
      if (sound.kind === 'default') return show('系统默认声未接入，仅显示横幅');
      const prefs = getTimerPreferences();
      if (!prefs.countdownEndSoundEnabled) return show('本机应用提示音已关闭');
      const preset = getTimerEndSoundPresetById(sound.kind === 'preset' ? sound.presetId : prefs.countdownEndSoundPresetId);
      show(`已请求播放 ${preset.label}`);
      try {
        const player = new Audio(preset.url);
        audio = player;
        void player.play().catch(() => { if (audio === player) show('声音未能播放，请检查应用声音与设备输出'); });
      } catch { show('当前环境无法播放提示音'); }
    }
    function observe() {
      const { remote, identity, pending, error } = owner!.snapshot();
      if (document.hidden || error || remote?.profile_id !== profile || identity?.device_id !== device || !identity.runtime_id
        || pending.some(item => item.state !== 'rejected')) {
        last = null; observed = remote;
        report(document.hidden ? '后台暂停，不补发' : '等待本机时间块状态确认');
        return;
      }
      if (config.source === 'invalid' || storageFailed) return report('本机规则或去重记录不可用，已暂停。请检查存储并重新打开档案。');
      if (remote === observed) return;
      observed = remote;
      const at = Date.now();
      const block = countdown(remote, device);
      const before = last && last.runtime === identity.runtime_id && at >= last.at && at - last.at <= MAX_CLOCK_EXTRAPOLATION_MS ? last : null;
      last = { at, runtime: identity.runtime_id, block };
      const due: Cue[] = [];
      const future: Cue[] = [];
      for (const rule of config.rules) {
        if (!rule.enabled || rule.action.kind !== 'notify') continue;
        if (isWeeklyRule(rule)) {
          const candidate = nextWeekly(rule, before?.at ?? at);
          if (!candidate) continue;
          if (candidate.at <= at && !receipts.has(candidate.key)) due.push(candidate);
          const next = candidate.at <= at || receipts.has(candidate.key) ? nextWeekly(rule, candidate.at) : candidate;
          if (next) future.push(next);
        } else if (block && isDeadlineRule(rule) && rule.trigger.offsetSeconds < 0) {
          const threshold = -rule.trigger.offsetSeconds * 1000;
          const key = `block:${block.id}:${threshold}`;
          if (receipts.has(key) || block.timer.duration_ms <= threshold || block.timer.duration_ms < (rule.conditions.minPlannedSeconds ?? 0) * 1000
            || (rule.conditions.blockMode !== 'any' && rule.conditions.blockMode !== block.timer.end_mode)) continue;
          const left = block.deadline.remaining_ms - threshold;
          const cue = { rule, key, at: at + left, block: block.name };
          if (left > 0) future.push(cue);
          else if (cue.at > activeSince && before?.block?.id === block.id && before.block.deadline.deadline_id === block.deadline.deadline_id
            && before.block.deadline.remaining_ms > threshold && -left <= MAX_CLOCK_EXTRAPOLATION_MS) due.push(cue);
        }
      }
      if (due.length) deliver(due);
      if (storageFailed) return report('无法保存去重记录，已暂停。请检查存储并重新打开档案。');
      future.sort((a, b) => a.at - b.at);
      const next = Object.fromEntries(future.map(cue => [cue.rule.id, displayTime(cue.at)]));
      report(future.length ? `下次前台提醒：${next[future[0].rule.id]} · ${describeTrigger(future[0].rule)}` : '前台已连接 · 暂无下一次提醒', next);
    }
    function reload() {
      close();
      // The last snapshot may predate a same-window edit by one sample.
      activeSince = Date.now();
      config = readReminderRules(profile, device);
      try {
        const saved = JSON.parse(localStorage.getItem(receiptKey) ?? '[]');
        storageFailed = !Array.isArray(saved) || saved.some(value => typeof value !== 'string');
        if (!storageFailed) receipts = new Set(saved);
      } catch { storageFailed = true; }
      observed = null; last = null; observe();
    }
    function visibility() {
      close(); activeSince = Date.now(); last = null; observed = owner!.snapshot().remote;
      report(document.hidden ? '后台暂停，不补发' : '等待本机时间块状态确认');
    }
    const unsubscribe = owner.subscribe(observe);
    const stop = subscribeReminderRules(scope, reload);
    document.addEventListener('visibilitychange', visibility);
    reload();
    return () => { unsubscribe(); stop(); document.removeEventListener('visibilitychange', visibility); close(); output.report(null); };
  }, [owner, profile, device, output]);
}
