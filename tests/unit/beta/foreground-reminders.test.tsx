import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { BetaApp } from '@/beta/BetaApp';
import { defaultReminderRules, writeReminderRules, type ReminderRule } from '@/beta/reminder-rules';
import { asyncDraftLocks } from './fixtures';
import { B, C, D, P, Q, activeSnapshot, timeblockClient } from './timeblock-fixtures';
import { memoryIntentJournal } from './timeblock-ui-fixtures';

const originalLocks = Object.getOwnPropertyDescriptor(navigator, 'locks');
const originalHidden = Object.getOwnPropertyDescriptor(document, 'hidden');
const play = vi.fn(async () => {});
const advance = defaultReminderRules(P, D)[1];
const monday = new Date(2026, 11, 21, 9, 54, 58);
const banner = () => screen.queryByRole('alert', { name: '前台提醒' });
const tick = async (ms = 1000) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };

beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(monday);
  localStorage.clear(); sessionStorage.clear(); play.mockClear();
  Object.defineProperty(navigator, 'locks', { configurable: true, value: asyncDraftLocks() });
  Object.defineProperty(document, 'hidden', { configurable: true, value: false });
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(play);
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
});
afterEach(() => {
  cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); localStorage.clear();
  if (originalLocks) Object.defineProperty(navigator, 'locks', originalLocks);
  else Reflect.deleteProperty(navigator, 'locks');
  if (originalHidden) Object.defineProperty(document, 'hidden', originalHidden);
  else Reflect.deleteProperty(document, 'hidden');
});

async function workspace(remaining = 302000, recovered = false) {
  const client = timeblockClient();
  client.profiles.mockResolvedValue([{ profile_id: P, display_name: '提醒实验' }]);
  const clock = { due: Date.now() + remaining, paused: false, deadline: C, eligible: true,
    recovered, rollback: false, mode: 'soft' as 'soft' | 'hard', duration: 1800000, generation: 2 };
  client.timeblocks.snapshot.mockImplementation(async () => {
    const snapshot = activeSnapshot();
    const block = snapshot.active!;
    const left = Math.max(0, clock.due - Date.now());
    block.name = '合成专注';
    block.phase = clock.paused ? 'paused' : 'running';
    block.timer = { mode: 'count_down', duration_ms: clock.duration, end_mode: clock.mode };
    block.work_ms = Math.max(0, clock.duration - left);
    block.deadline = clock.paused ? null : { ...block.deadline!, deadline_id: clock.deadline, due_at_ms: clock.due,
      remaining_ms: left, end_mode: clock.mode, eligible: clock.eligible, generation: clock.generation };
    snapshot.clock = { server_now_ms: Date.now(), epoch_changed: clock.recovered, wall_clock_moved_back: clock.rollback };
    return snapshot;
  });
  const ui = render(<BetaApp client={client} peers={null} handoffs={null} intentJournal={memoryIntentJournal()}/>);
  for (let step = 0; !client.timeblocks.snapshot.mock.calls.length && step < 20; step++) await tick(1);
  expect(client.timeblocks.snapshot).toHaveBeenCalled();
  return { client, clock, ui };
}

it('delivers a five-minute banner and one sound outside the journal; never ends the soft block or replays on reopen', async () => {
  const { client, clock, ui } = await workspace();
  fireEvent.click(screen.getByRole('button', { name: '设置' }));
  await tick();
  expect(screen.getByRole('region', { name: '提醒规则' })).toHaveTextContent(/下次前台提醒：.*09:55/);
  expect(banner()).toBeNull();
  await tick();
  expect(banner()).toHaveTextContent('提前 5 分钟');
  expect(banner()).toHaveTextContent('合成专注');
  expect(play).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button', { name: '关闭前台提醒' }));
  clock.paused = true; await tick();
  clock.paused = false; clock.deadline = Q; clock.due = Date.now() + 302000;
  await tick(3000);
  expect(banner()).toBeNull();
  expect(client.timeblocks.command).not.toHaveBeenCalled();
  ui.unmount(); await tick(0);
  await workspace(); await tick(3000);
  expect(banner()).toBeNull();
  expect(play).toHaveBeenCalledTimes(1);
});

it('cancels the previous crossing on pause and follows only the resumed local deadline', async () => {
  const { clock } = await workspace();
  clock.paused = true; await tick(3000);
  expect(play).not.toHaveBeenCalled();
  clock.paused = false; clock.deadline = B; clock.due = Date.now() + 302500;
  await tick(2000); expect(banner()).toBeNull();
  await tick(); expect(banner()).toHaveTextContent('提前 5 分钟');
  expect(play).toHaveBeenCalledTimes(1);
});

it('honors the settings switch before the crossing without affecting the original countdown', async () => {
  const { client } = await workspace();
  fireEvent.click(screen.getByRole('button', { name: '设置' }));
  fireEvent.click(screen.getByLabelText('停用 prepare-five'));
  await tick(3000);
  expect(play).not.toHaveBeenCalled();
  expect(banner()).toBeNull();
  expect(client.timeblocks.command).not.toHaveBeenCalled();
  expect(client.timeblocks.snapshot.mock.calls.length).toBeLessThanOrEqual(4);
});

it('honors a changed advance time, ignores another profile and preserves the banner if audio fails', async () => {
  await workspace();
  play.mockRejectedValueOnce(new Error('synthetic denied'));
  const edited: ReminderRule = { ...advance, trigger: { kind: 'deadline', offsetSeconds: -299 }, conditions: { blockMode: 'soft' } };
  act(() => { writeReminderRules(P, D, [edited], 1); });
  await tick(2000);
  expect(play).not.toHaveBeenCalled();
  act(() => { writeReminderRules(Q, D, [], 1); });
  await tick(1000);
  expect(banner()).toHaveTextContent('提前 299 秒');
  expect(banner()).toHaveTextContent('声音未能播放');
  expect(play).toHaveBeenCalledTimes(1);
});

it('disabling prevents a pending sound and enabling late does not backfill', async () => {
  await workspace();
  const earlier: ReminderRule = { ...advance, trigger: { kind: 'deadline', offsetSeconds: -299 }, conditions: { blockMode: 'soft' } };
  act(() => { writeReminderRules(P, D, [earlier], 1); });
  await tick(2000); expect(banner()).toBeNull();
  act(() => { writeReminderRules(P, D, [{ ...earlier, enabled: false }], 2); });
  await tick(2000); expect(play).not.toHaveBeenCalled();
  act(() => { writeReminderRules(P, D, [advance], 3); });
  await tick(); expect(banner()).toBeNull();
});

it('never backfills an overdue, ineligible or hidden crossing', async () => {
  const { clock } = await workspace(295000);
  await tick(); expect(banner()).toBeNull();
  clock.eligible = false; clock.due = Date.now() + 302000; await tick(3000);
  clock.eligible = true; clock.due = Date.now() + 302000; await tick();
  Object.defineProperty(document, 'hidden', { configurable: true, value: true });
  fireEvent(document, new Event('visibilitychange')); await tick(3000);
  Object.defineProperty(document, 'hidden', { configurable: true, value: false });
  fireEvent(document, new Event('visibilitychange')); await tick();
  expect(banner()).toBeNull(); expect(play).not.toHaveBeenCalled();
});

it('does not fire a rule that was enabled after the threshold but before the next sample', async () => {
  writeReminderRules(P, D, [], 1);
  await workspace(301500);
  await tick(1750);
  act(() => { writeReminderRules(P, D, [advance], 2); });
  await tick();
  expect(banner()).toBeNull();
  expect(play).not.toHaveBeenCalled();
});

const scope = `exomind:timerReminderRules:v2:${P}:${D}`;
const history = () => screen.getByLabelText('本机提醒记录');
function settings() { fireEvent.click(screen.getByRole('button', { name: '设置' })); }

it('fires on continuous eligible samples of the same recovered deadline, then remembers the actual result', async () => {
  const { ui, client } = await workspace(302000, true);
  settings();
  await tick(2000);
  expect(banner()).toHaveTextContent('提前 5 分钟');
  expect(play).toHaveBeenCalledTimes(1);
  expect(history()).toHaveTextContent('prepare-five');
  expect(history()).toHaveTextContent('09:55:00');
  expect(history()).toHaveTextContent('横幅已呈现');
  expect(history()).toHaveTextContent('播放器已起播');
  expect(history()).not.toHaveTextContent('合成专注');
  fireEvent.click(screen.getByRole('button', { name: '关闭前台提醒' }));
  expect(client.timeblocks.command).not.toHaveBeenCalled();
  ui.unmount(); await tick(0);
  await workspace(270000, true); settings(); await tick();
  expect(history()).toHaveTextContent('已关闭');
  expect(history().querySelectorAll('li')).toHaveLength(1);
  expect(play).toHaveBeenCalledTimes(1);
  expect(banner()).toBeNull();
});

it('does not infer a firing from 04:30, an old reservation, or a simulated hit', async () => {
  const { ui } = await workspace(270000, true); settings(); await tick();
  expect(history()).toHaveTextContent('首次确认时已过');
  expect(history()).not.toHaveTextContent('横幅已呈现');
  expect(screen.getByLabelText('提醒规则')).not.toHaveTextContent('会登记普通通知');
  ui.unmount(); await tick(0); localStorage.clear();
  localStorage.setItem(`${scope}:foreground-receipts:v1`, JSON.stringify([`block:${B}:300000`]));
  await workspace(); settings(); await tick(3000);
  expect(screen.getByLabelText('提醒规则')).toHaveTextContent('已有去重标记');
  expect(history()).not.toHaveTextContent('横幅已呈现');
  expect(play).not.toHaveBeenCalled();
});

it('records an observed background gap once, without replaying on visibility or claiming a notification', async () => {
  await workspace(); settings(); await tick();
  Object.defineProperty(document, 'hidden', { configurable: true, value: true });
  fireEvent(document, new Event('visibilitychange')); await tick(3000);
  Object.defineProperty(document, 'hidden', { configurable: true, value: false });
  fireEvent(document, new Event('visibilitychange')); await tick(3000);
  expect(history()).toHaveTextContent('后台');
  expect(history().querySelectorAll('li')).toHaveLength(1);
  expect(play).not.toHaveBeenCalled();
  expect(banner()).toBeNull();
});

it('will not borrow continuity across deadline generations, a clock jump or a rollback', async () => {
  const { clock } = await workspace(); settings(); await tick();
  clock.generation++; await tick();
  expect(play).not.toHaveBeenCalled();
  clock.due = Date.now() + 340000; await tick();
  clock.due = Date.now() + 300500; await tick();
  expect(play).not.toHaveBeenCalled();
  clock.due = Date.now() + 302000; clock.rollback = true; await tick(3000);
  expect(screen.getByLabelText('提醒规则')).toHaveTextContent('时钟回拨');
  expect(play).not.toHaveBeenCalled();
});

it('reports an ineligible local deadline and a mode mismatch rather than advertising an alarm', async () => {
  const { clock } = await workspace(); settings();
  clock.eligible = false; await tick();
  expect(screen.getByLabelText('提醒规则')).toHaveTextContent('本机没有到点资格');
  clock.eligible = true; clock.mode = 'hard'; await tick(2000);
  expect(screen.getByLabelText('提醒规则')).toHaveTextContent('当前为到点结束');
  expect(play).not.toHaveBeenCalled();
});

it('records failure separately from a rendered banner and cannot resurrect it with late playback', async () => {
  let reject!: (error: Error) => void;
  play.mockImplementationOnce(() => new Promise<void>((_, fail) => { reject = fail; }));
  await workspace(); settings(); await tick(2100);
  expect(history()).toHaveTextContent('已请求播放');
  fireEvent.click(screen.getByRole('button', { name: '关闭前台提醒' }));
  await act(async () => reject(new Error('sensitive audio path')));
  expect(banner()).toBeNull();
  expect(history()).toHaveTextContent('已关闭');
  expect(history()).not.toHaveTextContent('sensitive audio path');
  expect(history()).not.toHaveTextContent('播放器已起播');
});

it('records a single merged occurrence with the real silent rule, even after refresh', async () => {
  const silent: ReminderRule = { ...advance, id: 'custom', action: { kind: 'notify', sound: { kind: 'silent' } } };
  writeReminderRules(P, D, [advance, silent], 1);
  await workspace(); settings(); await tick(4000);
  expect(history().querySelectorAll('li')).toHaveLength(1);
  expect(history()).toHaveTextContent('prepare-five');
  expect(history()).toHaveTextContent('声音规则：custom');
  expect(history()).toHaveTextContent('静音');
  expect(play).not.toHaveBeenCalled();
});

it('reports a skipped mode crossing even after the countdown is no longer visible', async () => {
  const { clock } = await workspace(303000); settings();
  clock.mode = 'hard'; await tick(4000);
  clock.paused = true; await tick();
  expect(history()).toHaveTextContent('模式不匹配');
  expect(history()).toHaveTextContent('prepare-five');
  expect(play).not.toHaveBeenCalled();
});

it('keeps actual failure evidence without storing personal text or raw errors', async () => {
  play.mockRejectedValueOnce(new Error('private path'));
  await workspace(); settings(); await tick(3000);
  expect(history()).toHaveTextContent('声音未能播放');
  expect(history()).toHaveTextContent('横幅已呈现');
  const raw = localStorage.getItem(`${scope}:foreground-history:v1`)!;
  expect(raw).not.toMatch(/合成专注|private path/);
  expect(localStorage.getItem(`exomind:timerReminderRules:v2:${Q}:${D}:foreground-history:v1`)).toBeNull();
});

it('honors a saved custom hard warning after restart and does not also count the excluded soft rule', async () => {
  writeReminderRules(P, D, [advance, { ...advance, id: 'hard-only', conditions: { blockMode: 'hard' },
    trigger: { kind: 'deadline', offsetSeconds: -300 } }], 1);
  const { clock } = await workspace(303000, true); settings();
  clock.mode = 'hard'; await tick(4000);
  expect(play).toHaveBeenCalledTimes(1);
  expect(history()).toHaveTextContent('hard-only');
  expect(history()).not.toHaveTextContent('prepare-five');
  expect(history().querySelectorAll('li')).toHaveLength(1);
});

it('retains a corrupt history and still deduplicates, but refuses output if reservation storage fails', async () => {
  const key = `${scope}:foreground-history:v1`;
  localStorage.setItem(key, '{');
  const { ui } = await workspace(); settings(); await tick(3000);
  expect(history()).toHaveTextContent('历史读取或保存失败');
  expect(history()).toHaveTextContent('横幅已呈现');
  expect(localStorage.getItem(key)).toBe('{');
  expect(play).toHaveBeenCalledTimes(1);
  ui.unmount(); await tick(0); localStorage.clear(); play.mockClear();
  const store = localStorage;
  const attempt = vi.fn((name: string, value: string) => {
    if (name.endsWith(':foreground-receipts:v1')) throw new Error('synthetic');
    store.setItem(name, value);
  });
  vi.stubGlobal('localStorage', new Proxy(store, { get(target, key) {
    if (key === 'setItem') return attempt;
    const value = Reflect.get(target, key);
    return typeof value === 'function' ? value.bind(target) : value;
  } }));
  try {
    await workspace(); settings(); await tick(3000);
    expect(attempt).toHaveBeenCalledWith(`${scope}:foreground-receipts:v1`, expect.any(String));
    expect(history()).toHaveTextContent('去重标记保存失败，未触发');
    expect(play).not.toHaveBeenCalled(); expect(banner()).toBeNull();
  } finally { vi.unstubAllGlobals(); }
});

const traceKey = `${scope}:foreground-trace:v1`;
const trace = () => screen.getByLabelText('提醒调试日志');

it('keeps both disclosure choices when the settings panel remounts before queued toggle events', async () => {
  await workspace(); settings(); await tick(0);
  // Native details dispatches toggle in a later task. Replace the settings
  // layout in the same turn, while the previous DOM no longer owns the choice.
  const before = trace().querySelector('details')!;
  // happy-dom may notify synchronously. The outgoing nodes must be able to
  // disappear without the browser delivering that pending notification.
  for (const panel of [history(), trace()]) {
    panel.querySelector('details')!.addEventListener('toggle', event => event.stopImmediatePropagation(), { capture: true });
  }
  fireEvent.click(history().querySelector('summary')!);
  fireEvent.click(trace().querySelector('summary')!);
  fireEvent.click(screen.getByRole('button', { name: '当下' }));
  settings(); await tick(0);
  expect(trace().querySelector('details')).not.toBe(before);
  expect(history().querySelector('details')).toHaveAttribute('open');
  expect(trace().querySelector('details')).toHaveAttribute('open');
  fireEvent.click(trace().querySelector('summary')!);
  expect(trace().querySelector('details')).not.toHaveAttribute('open');
  expect(history().querySelector('details')).toHaveAttribute('open');
});

it.each(['fresh', 'legacy'] as const)('defaults diagnostics on before opening settings with %s preferences and preserves evidence on restart', async kind => {
  const old = JSON.stringify({ version: 2, revision: 8, rules: [advance] });
  if (kind === 'legacy') localStorage.setItem(scope, old);
  const { ui } = await workspace(302000, true);
  await tick(3000);
  expect(banner()).not.toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '关闭前台提醒' }));
  const raw = localStorage.getItem(traceKey);
  expect(raw).toBeTruthy();
  expect(raw).not.toMatch(/合成专注|提醒实验|blob:|data:|http:|token|credential|transcript|33333333-3333/);
  expect(localStorage.getItem(scope)).toBe(kind === 'legacy' ? old : null);
  expect(localStorage.getItem(traceKey.replace(P, Q))).toBeNull();
  expect(localStorage.getItem(traceKey.replace(D, Q))).toBeNull();
  ui.unmount(); await tick(0);
  await workspace(270000, true); await tick(); settings();
  expect(screen.getByRole('switch', { name: '记录提醒调试日志' })).toBeChecked();
  expect(trace()).toHaveTextContent(kind === 'legacy' ? '已装载保存的规则' : '已装载内建规则');
  for (const stage of ['恢复倒计时，本机有资格', '符合条件，等待跨点', '跨过提前阈值', '已保存去重标记', '已请求横幅', '横幅已呈现', '已请求播放', '播放器已起播', '主动关闭', '已有去重标记']) {
    expect(trace()).toHaveTextContent(stage);
  }
  expect(trace()).toHaveTextContent('09:55:00');
  expect(trace()).toHaveTextContent('prepare-five');
  expect(play).toHaveBeenCalledTimes(1);
  const stable = localStorage.getItem(traceKey);
  await tick(4000);
  expect(localStorage.getItem(traceKey)).toBe(stable);
});

it('records why there was no trigger, limits transitions, and does not log once per tick', async () => {
  writeReminderRules(P, D, [{ ...advance, enabled: false }], 1);
  const { clock, client } = await workspace(420000); await tick();
  const stable = localStorage.getItem(traceKey);
  expect(stable).not.toBeNull();
  await tick(5000);
  expect(localStorage.getItem(traceKey)).toBe(stable);
  act(() => { writeReminderRules(P, D, [advance], 2); });
  clock.eligible = false; await tick();
  clock.eligible = true; clock.mode = 'hard'; await tick();
  clock.paused = true; await tick(); settings();
  for (const text of ['规则已停用', '本机没有到点资格', '模式不匹配', '倒计时已暂停']) expect(trace()).toHaveTextContent(text);
  expect(play).not.toHaveBeenCalled();
  for (let i = 0; i < 140; i++) {
    clock.paused = !clock.paused;
    await act(() => vi.advanceTimersByTimeAsync(1000));
  }
  expect(JSON.parse(localStorage.getItem(traceKey)!)).toHaveLength(128);
  expect(client.timeblocks.command).not.toHaveBeenCalled();
});

it('does not attach the old countdown reading to a late close or turn historical evidence into a new firing', async () => {
  const { ui } = await workspace(); await tick(6000);
  fireEvent.click(screen.getByRole('button', { name: '关闭前台提醒' }));
  const rows = () => JSON.parse(localStorage.getItem(traceKey)!) as { stage: string; remaining: number | null }[];
  expect(rows()[0]).toMatchObject({ stage: 'closed', remaining: null });
  expect(rows().find(row => row.stage === 'crossed')).toMatchObject({ remaining: 300 });
  ui.unmount(); await tick(0);
  localStorage.removeItem(`${scope}:foreground-receipts:v1`);
  await workspace(270000, true); await tick();
  expect(rows()[0].stage).toBe('late');
  expect(rows().filter(row => row.stage === 'reserved')).toHaveLength(1);
  expect(play).toHaveBeenCalledTimes(1);
});

it('captures an edit after the crossing between reads without diagnosing it as a fresh start', async () => {
  writeReminderRules(P, D, [], 1);
  await workspace(301500); await tick(1750);
  act(() => { writeReminderRules(P, D, [advance], 2); });
  await tick(2500); settings(); await tick(0);
  expect(trace()).toHaveTextContent('规则生效时已过提醒点');
  expect(trace()).not.toHaveTextContent('首次确认时已过提醒点');
  expect(play).not.toHaveBeenCalled();
});

it('respects an explicit opt-out across restart without turning off actual reminders', async () => {
  const { ui } = await workspace(345000); settings();
  fireEvent.click(screen.getByRole('switch', { name: '记录提醒调试日志' }));
  const saved = localStorage.getItem(traceKey);
  ui.unmount(); await tick(0);
  await workspace(); await tick(3000); settings();
  expect(screen.getByRole('switch', { name: '记录提醒调试日志' })).not.toBeChecked();
  expect(localStorage.getItem(traceKey)).toBe(saved);
  expect(play).toHaveBeenCalledTimes(1);
});

it('does not render untrusted diagnostic payloads or let a broken log suppress a real reminder', async () => {
  const corrupt = '[{"kind":"constructor","message":"untrusted path"}]';
  localStorage.setItem(traceKey, corrupt);
  play.mockRejectedValueOnce(new Error('private failure detail'));
  await workspace(); await tick(3000); settings();
  expect(trace()).toHaveTextContent('日志未能持久保存');
  expect(trace()).toHaveTextContent('声音未能播放');
  expect(trace()).not.toHaveTextContent('untrusted path');
  expect(trace()).not.toHaveTextContent('private failure detail');
  expect(localStorage.getItem(traceKey)).toBe(corrupt);
  expect(banner()).toHaveTextContent('声音未能播放');
});

it('fires a local weekly rule in the foreground without relying on a countdown or a system permission request', async () => {
  const clock: ReminderRule = { ...advance, id: 'morning', trigger: { kind: 'weekly', atLocalTime: '09:55' }, conditions: { weekdays: [1] } };
  writeReminderRules(P, D, [clock, { ...clock, id: 'second' }], 1);
  const { clock: block, client } = await workspace(100000);
  block.paused = true;
  await tick(2000);
  expect(banner()).toHaveTextContent('morning');
  expect(banner()).toHaveTextContent('second');
  expect(play).toHaveBeenCalledTimes(1);
  expect(client.timeblocks.command).not.toHaveBeenCalled();
});
