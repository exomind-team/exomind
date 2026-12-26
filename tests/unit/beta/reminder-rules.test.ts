import { beforeEach, describe, expect, it } from 'vitest';
import {
  defaultReminderRules, readReminderRules, runReminderTrial, validateRule, writeReminderRules,
  type ReminderRule,
} from '@/beta/reminder-rules';

const PROFILE = 'bbfe8ac8-c340-4bd7-aac0-9af25ce43d86';
const DEVICE = '87fad756-6fe1-40f0-8975-09bf9098ab1f';

beforeEach(() => localStorage.clear());

describe('reminder rule schema v2', () => {
  it('creates the four built-in device-scoped rules', () => {
    const rules = defaultReminderRules(PROFILE, DEVICE);
    expect(rules.map(rule => rule.id)).toEqual(['soft-due', 'prepare-five', 'idle-check', 'soft-followup']);
    expect(rules.every(rule => rule.version === 2 && rule.scope.profileId === PROFILE && rule.scope.deviceId === DEVICE)).toBe(true);
  });

  it('validates offsets, modes and idle time', () => {
    const base = defaultReminderRules(PROFILE, DEVICE)[0];
    expect(validateRule(base)).toBeNull();
    expect(validateRule({ ...base, trigger: { kind: 'deadline', offsetSeconds: 90000 } } as ReminderRule)).toContain('偏移');
    expect(validateRule({ ...base, id: 'bad id' } as ReminderRule)).toContain('规则 ID');
    const idle = defaultReminderRules(PROFILE, DEVICE)[2];
    expect(validateRule({ ...idle, trigger: { kind: 'idle_day', atLocalTime: '25:00' } } as ReminderRule)).toContain('HH:MM');
  });

  it('persists and reloads rules with a revision', () => {
    const rules = defaultReminderRules(PROFILE, DEVICE);
    const revision = writeReminderRules(PROFILE, DEVICE, rules, 1);
    expect(revision).toBe(2);
    const loaded = readReminderRules(PROFILE, DEVICE);
    expect(loaded.source).toBe('stored');
    expect(loaded.revision).toBe(2);
    expect(loaded.rules).toHaveLength(4);
  });

  it('does not replace unreadable or cross-profile rules with active defaults, or accept a stale writer', () => {
    const defaults = defaultReminderRules(PROFILE, DEVICE);
    writeReminderRules(PROFILE, DEVICE, [], 1);
    expect(() => writeReminderRules(PROFILE, DEVICE, defaults, 1)).toThrow();
    expect(() => writeReminderRules(DEVICE, PROFILE, defaults, 1)).toThrow();
    localStorage.setItem(`exomind:timerReminderRules:v2:${PROFILE}:${DEVICE}`, '{');
    expect(readReminderRules(PROFILE, DEVICE)).toMatchObject({ source: 'invalid', rules: [] });
    expect(() => writeReminderRules(PROFILE, DEVICE, defaults, 1)).toThrow();
  });

  it('trials soft deadline rules against a fixed clock', () => {
    const results = runReminderTrial(defaultReminderRules(PROFILE, DEVICE), { startLocalTime: '09:30', durationMinutes: 30, mode: 'soft' });
    const byId = Object.fromEntries(results.map(result => [result.id, result]));
    expect(byId['soft-due'].status).toBe('fire');
    expect(byId['soft-due'].fireAt).toBe('10:00');
    expect(byId['prepare-five'].status).toBe('fire');
    expect(byId['prepare-five'].fireAt).toBe('09:55');
    expect(byId['soft-followup'].fireAt).toBe('10:02');
    expect(byId['idle-check'].status).toBe('skip');
  });

  it('skips deadline rules for CountUp and for hard zero/positive offsets', () => {
    const rules = defaultReminderRules(PROFILE, DEVICE);
    const countUp = runReminderTrial(rules, { startLocalTime: '09:30', durationMinutes: 30, mode: 'count_up' });
    expect(countUp.filter(result => result.id !== 'idle-check').every(result => result.status === 'skip')).toBe(true);
    const hard = runReminderTrial(rules, { startLocalTime: '09:30', durationMinutes: 30, mode: 'hard' });
    expect(hard.find(result => result.id === 'soft-due')?.status).toBe('skip');
    expect(hard.find(result => result.id === 'soft-followup')?.status).toBe('skip');
    const hardPrepare = {
      ...rules[1], id: 'hard-prepare',
      trigger: { kind: 'deadline' as const, offsetSeconds: -300 },
      conditions: { blockMode: 'hard' as const },
    };
    const withHard = runReminderTrial([...rules, hardPrepare], { startLocalTime: '09:30', durationMinutes: 30, mode: 'hard' });
    expect(withHard.find(result => result.id === 'hard-prepare')?.status).toBe('fire');
  });

  it('previews the next selected local weekday independently of activity, and recomputes after edits and disable', () => {
    const clock: ReminderRule = {
      ...defaultReminderRules(PROFILE, DEVICE)[1], id: 'morning',
      trigger: { kind: 'weekly', atLocalTime: '08:10' }, conditions: { weekdays: [1, 3] },
    };
    const input = { startLocalTime: '07:30', nowLocalTime: '08:05', durationMinutes: 40, mode: 'count_up', idleHistory: 'active' } as const;
    const trial = (rule: ReminderRule) => runReminderTrial([rule], input)[0];
    expect(trial(clock)).toMatchObject({ status: 'wait', fireAt: '08:10' });
    expect(trial({ ...clock, trigger: { kind: 'weekly', atLocalTime: '08:00' } })).toMatchObject({ status: 'wait', fireAt: '+2 天 08:00' });
    expect(trial({ ...clock, enabled: false })).toMatchObject({ status: 'skip', fireAt: null });
    expect(validateRule({ ...clock, conditions: { weekdays: [] } })).toContain('星期');
    writeReminderRules(PROFILE, DEVICE, [clock], 1);
    expect(readReminderRules(PROFILE, DEVICE).rules).toEqual([clock]);
  });

  it('keeps seconds and the day when jumping past midnight; groups a fixed time with a five-minute warning only once', () => {
    const advance = defaultReminderRules(PROFILE, DEVICE)[1];
    const clock: ReminderRule = { ...advance, id: 'midnight', trigger: { kind: 'weekly', atLocalTime: '00:05' }, conditions: { weekdays: [2] } };
    const input = { startLocalTime: '23:40', durationMinutes: 30, mode: 'soft', nowLocalTime: '23:55' } as const;
    const results = runReminderTrial([advance, clock], input);
    expect(results[0]).toMatchObject({ status: 'wait', fireAt: '+1 天 00:05', mergedInto: 'midnight' });
    expect(results[1]).toMatchObject({ status: 'wait', fireAt: '+1 天 00:05' });
    const at = runReminderTrial([advance, clock], { ...input, nowDay: 1, nowLocalTime: '00:05' });
    expect(at.filter(row => row.status === 'fire' && !row.mergedInto)).toHaveLength(1);
    const early: ReminderRule = { ...advance, trigger: { kind: 'deadline', offsetSeconds: -301 }, conditions: { blockMode: 'soft' } };
    expect(runReminderTrial([early], input)[0].fireAt).toBe('+1 天 00:04:59');
  });

  it('merges rules that fire at the same instant and names the sound owner', () => {
    const rules = defaultReminderRules(PROFILE, DEVICE);
    const a = { ...rules[1], id: 'a-prep' };
    const z = { ...rules[1], id: 'z-prep' };
    const results = runReminderTrial([...rules, a, z], { startLocalTime: '09:30', durationMinutes: 30, mode: 'soft', nowLocalTime: '10:05' });
    const byId = Object.fromEntries(results.map(result => [result.id, result]));
    expect(byId['a-prep'].mergedInto).toBeUndefined();
    expect(byId['a-prep'].reason).toContain('同刻合并，由 a-prep 提供声音');
    expect(byId['z-prep'].mergedInto).toBe('a-prep');
    expect(byId['prepare-five'].mergedInto).toBe('a-prep');
    expect(byId['soft-followup'].mergedInto).toBeUndefined();
  });
});
