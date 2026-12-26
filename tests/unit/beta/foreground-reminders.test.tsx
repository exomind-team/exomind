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

async function workspace(remaining = 302000) {
  const client = timeblockClient();
  client.profiles.mockResolvedValue([{ profile_id: P, display_name: '提醒实验' }]);
  const clock = { due: Date.now() + remaining, paused: false, deadline: C, eligible: true };
  client.timeblocks.snapshot.mockImplementation(async () => {
    const snapshot = activeSnapshot();
    const block = snapshot.active!;
    const left = Math.max(0, clock.due - Date.now());
    block.name = '合成专注';
    block.phase = clock.paused ? 'paused' : 'running';
    block.timer = { mode: 'count_down', duration_ms: 1800000, end_mode: 'soft' };
    block.work_ms = 1800000 - left;
    block.deadline = clock.paused ? null : { ...block.deadline!, deadline_id: clock.deadline, due_at_ms: clock.due,
      remaining_ms: left, end_mode: 'soft', eligible: clock.eligible };
    snapshot.clock.server_now_ms = Date.now();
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
