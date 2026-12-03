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
