export type ReminderPresetId = 'dang' | 'ring-10' | 'cow-mooing' | 'pass-round' | 'level-up' | 'space-center-alert';
export type ReminderSound =
  | { kind: 'default' }
  | { kind: 'silent' }
  | { kind: 'timer_preference' }
  | { kind: 'preset'; presetId: ReminderPresetId };
type RuleBase = {
  version: 2;
  id: string;
  enabled: boolean;
  scope: { level: 'device'; profileId: string; deviceId: string };
  action: { kind: 'notify'; sound: ReminderSound } | { kind: 'none' };
  blockEffect: 'preserve';
};
export type DeadlineReminderRule = RuleBase & {
  trigger: { kind: 'deadline'; offsetSeconds: number };
  conditions: { blockMode: 'soft' | 'hard' | 'any'; minPlannedSeconds?: number };
};
export type IdleReminderRule = RuleBase & {
  trigger: { kind: 'idle_day'; atLocalTime: string };
  conditions: { minIdleSeconds: number };
};
export type ReminderRule = DeadlineReminderRule | IdleReminderRule;

export function isDeadlineRule(rule: ReminderRule): rule is DeadlineReminderRule {
  return rule.trigger.kind === 'deadline';
}

export function isIdleRule(rule: ReminderRule): rule is IdleReminderRule {
  return rule.trigger.kind === 'idle_day';
}

export const BUILTIN_RULE_IDS = new Set(['soft-due', 'prepare-five', 'idle-check', 'soft-followup']);
export const PRESET_IDS: ReminderPresetId[] = ['dang', 'ring-10', 'cow-mooing', 'pass-round', 'level-up', 'space-center-alert'];

export function reminderRulesKey(profileId: string, deviceId: string): string {
  return `exomind:timerReminderRules:v2:${profileId}:${deviceId}`;
}

export function defaultReminderRules(profileId: string, deviceId: string): ReminderRule[] {
  const scope = { level: 'device' as const, profileId, deviceId };
  return [
    { version: 2, id: 'soft-due', enabled: true, scope, trigger: { kind: 'deadline', offsetSeconds: 0 }, conditions: { blockMode: 'soft' }, action: { kind: 'notify', sound: { kind: 'timer_preference' } }, blockEffect: 'preserve' },
    { version: 2, id: 'prepare-five', enabled: true, scope, trigger: { kind: 'deadline', offsetSeconds: -300 }, conditions: { blockMode: 'soft', minPlannedSeconds: 300 }, action: { kind: 'notify', sound: { kind: 'preset', presetId: 'ring-10' } }, blockEffect: 'preserve' },
    { version: 2, id: 'idle-check', enabled: false, scope, trigger: { kind: 'idle_day', atLocalTime: '10:00' }, conditions: { minIdleSeconds: 0 }, action: { kind: 'notify', sound: { kind: 'default' } }, blockEffect: 'preserve' },
    { version: 2, id: 'soft-followup', enabled: true, scope, trigger: { kind: 'deadline', offsetSeconds: 120 }, conditions: { blockMode: 'any' }, action: { kind: 'notify', sound: { kind: 'silent' } }, blockEffect: 'preserve' },
  ];
}

export function cloneRule(rule: ReminderRule): ReminderRule {
  return JSON.parse(JSON.stringify(rule)) as ReminderRule;
}

export function validateRule(rule: ReminderRule): string | null {
  if (rule.version !== 2) return '规则版本必须为 2。';
  if (rule.blockEffect !== 'preserve') return '规则不得改变时间块生命周期（blockEffect 必须为 preserve）。';
  if (rule.scope?.level !== 'device') return '当前只支持设备级规则。';
  if (!/^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}$/.test(rule.scope.profileId)) return '档案 ID 无效。';
  if (!/^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}$/.test(rule.scope.deviceId)) return '设备 ID 无效。';
  if (!rule.id.trim() || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(rule.id)) return '规则 ID 需以字母或数字开头，只能包含字母、数字、点、下划线、连字符。';
  if (isDeadlineRule(rule)) {
    if (!Number.isInteger(rule.trigger.offsetSeconds) || rule.trigger.offsetSeconds < -86400 || rule.trigger.offsetSeconds > 86400) return '偏移需在 -86400 到 86400 秒之间。';
    if (!['soft', 'hard', 'any'].includes(rule.conditions.blockMode)) return '请选择 soft / hard / any。';
    if (rule.conditions.minPlannedSeconds !== undefined && (!Number.isInteger(rule.conditions.minPlannedSeconds) || rule.conditions.minPlannedSeconds < 0 || rule.conditions.minPlannedSeconds > 604800)) return '最短计划时长需在 0 到 604800 秒之间。';
  } else {
    if (!/^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/.test(rule.trigger.atLocalTime)) return '空闲时刻需为 HH:MM。';
    if (!Number.isInteger(rule.conditions.minIdleSeconds) || rule.conditions.minIdleSeconds < 0 || rule.conditions.minIdleSeconds > 86400) return '最短空闲需在 0 到 86400 秒之间。';
  }
  if (rule.action.kind === 'notify' && rule.action.sound.kind === 'preset' && !PRESET_IDS.includes(rule.action.sound.presetId)) return '声音预设无效。';
  return null;
}

export function readReminderRules(profileId: string, deviceId: string): { rules: ReminderRule[]; revision: number; source: 'stored' | 'default' } {
  if (!profileId || !deviceId) return { rules: [], revision: 0, source: 'default' };
  try {
    const raw = localStorage.getItem(reminderRulesKey(profileId, deviceId));
    if (!raw) return { rules: defaultReminderRules(profileId, deviceId), revision: 1, source: 'default' };
    const value = JSON.parse(raw) as { version?: number; revision?: number; rules?: ReminderRule[] };
    if (value.version !== 2 || !Array.isArray(value.rules)) return { rules: defaultReminderRules(profileId, deviceId), revision: 1, source: 'default' };
    const rules = value.rules.filter((rule): rule is ReminderRule => !!rule && rule.version === 2 && rule.scope?.profileId === profileId && rule.scope?.deviceId === deviceId && !validateRule(rule));
    const seen = new Set<string>();
    return { rules: rules.filter(rule => { if (seen.has(rule.id)) return false; seen.add(rule.id); return true; }), revision: Number.isSafeInteger(value.revision) ? value.revision! : 1, source: 'stored' };
  } catch {
    return { rules: defaultReminderRules(profileId, deviceId), revision: 1, source: 'default' };
  }
}

export function writeReminderRules(profileId: string, deviceId: string, rules: ReminderRule[], revision: number): number {
  const next = revision + 1;
  localStorage.setItem(reminderRulesKey(profileId, deviceId), JSON.stringify({ version: 2, revision: next, rules }));
  return next;
}

export function describeTrigger(rule: ReminderRule): string {
  if (rule.trigger.kind === 'idle_day') return `每天 ${rule.trigger.atLocalTime} 空闲检查`;
  const offset = rule.trigger.offsetSeconds;
  if (offset === 0) return '到点提醒';
  const seconds = Math.abs(offset);
  const duration = seconds % 60 === 0 ? `${seconds / 60} 分钟` : `${seconds} 秒`;
  return `${offset < 0 ? '提前' : '延后'} ${duration}`;
}

export function describeConditions(rule: ReminderRule): string {
  if (isIdleRule(rule)) return `空闲至少 ${rule.conditions.minIdleSeconds} 秒`;
  const mode = rule.conditions.blockMode;
  const min = rule.conditions.minPlannedSeconds ? ` · 计划 ≥ ${rule.conditions.minPlannedSeconds} 秒` : '';
  return `${mode}${min}`;
}

export function describeSound(rule: ReminderRule): string {
  if (rule.action.kind === 'none') return '停用同 ID 提醒';
  const sound = rule.action.sound;
  if (sound.kind === 'default') return '系统默认声';
  if (sound.kind === 'silent') return '静音';
  if (sound.kind === 'timer_preference') return '跟随计时偏好';
  return `预设 ${sound.presetId}`;
}

export type TrialInput = {
  startLocalTime: string;
  durationMinutes: number;
  mode: 'soft' | 'hard' | 'count_up';
  nowLocalTime?: string;
  idleHistory?: 'none' | 'active' | 'unknown';
};
export type TrialResult = {
  id: string;
  title: string;
  fireAt: string | null;
  fireAtMinutes: number | null;
  status: 'fire' | 'wait' | 'skip' | 'check';
  reason: string;
  mergedInto?: string;
};

function minutesOf(value: string): number {
  const [hour, minute] = value.split(':').map(Number);
  return ((hour || 0) * 60 + (minute || 0)) % (24 * 60);
}

function clockText(minutes: number): string {
  const day = Math.floor(minutes / (24 * 60));
  const value = ((minutes % (24 * 60)) + 24 * 60) % (24 * 60);
  return `${day > 0 ? '+1 天 ' : ''}${String(Math.floor(value / 60)).padStart(2, '0')}:${String(value % 60).padStart(2, '0')}`;
}

export function runReminderTrial(rules: ReminderRule[], input: TrialInput): TrialResult[] {
  const start = minutesOf(input.startLocalTime);
  const duration = Math.max(0, input.durationMinutes);
  const deadline = start + duration;
  const now = input.nowLocalTime ? minutesOf(input.nowLocalTime) : deadline + 5;
  const idleHistory = input.idleHistory ?? 'none';
  const results: TrialResult[] = rules.map(rule => {
    const title = `${rule.id} · ${describeTrigger(rule)}`;
    const skip = (reason: string): TrialResult => ({ id: rule.id, title, fireAt: null, fireAtMinutes: null, status: 'skip', reason });
    if (!rule.enabled) return skip('规则已停用');
    if (rule.action.kind === 'none') return skip('动作是 none，只覆盖同 ID 提醒');
    if (isIdleRule(rule)) {
      const fire = minutesOf(rule.trigger.atLocalTime);
      if (fire < start) return skip('触发早于示例开始');
      if (idleHistory === 'active') return skip('当天已有活动块，空闲检查跳过');
      if (idleHistory === 'unknown') return { id: rule.id, title, fireAt: clockText(fire), fireAtMinutes: fire, status: 'check', reason: '活动历史未知，暂缓提醒' };
      return { id: rule.id, title, fireAt: clockText(fire), fireAtMinutes: fire, status: fire <= now ? 'fire' : 'wait', reason: fire <= now ? '空闲条件成立，会登记普通通知' : '尚未到检查时刻' };
    }
    if (input.mode === 'count_up') return skip('CountUp 没有截止');
    if (rule.conditions.blockMode !== 'any' && rule.conditions.blockMode !== input.mode) return skip(`模式不匹配（规则 ${rule.conditions.blockMode}）`);
    if (rule.conditions.minPlannedSeconds && rule.conditions.minPlannedSeconds > duration * 60) return skip(`计划时长短于 ${rule.conditions.minPlannedSeconds} 秒`);
    if (input.mode === 'hard' && rule.trigger.offsetSeconds >= 0) return skip('hard 到点由原路径处理，零或正偏移不新增通知');
    const fire = deadline + rule.trigger.offsetSeconds / 60;
    if (fire < start) return skip('触发早于示例开始');
    return {
      id: rule.id, title, fireAt: clockText(fire), fireAtMinutes: fire,
      status: fire <= now ? 'fire' : 'wait',
      reason: fire <= now ? `会登记普通通知（${input.mode === 'soft' ? 'soft 到点后继续' : 'hard 原路径结束'}）` : '尚未到触发时刻',
    };
  });

  // Same-instant rules merge into one ordinary notification. A local explicit
  // rule outranks a pristine built-in; then the rule ID byte order decides.
  const groups = new Map<number, TrialResult[]>();
  for (const result of results) {
    if (result.fireAtMinutes === null || result.status === 'skip' || result.status === 'check') continue;
    const list = groups.get(result.fireAtMinutes) ?? [];
    list.push(result);
    groups.set(result.fireAtMinutes, list);
  }
  for (const list of groups.values()) {
    if (list.length < 2) continue;
    const winner = [...list].sort((left, right) => {
      const builtin = Number(BUILTIN_RULE_IDS.has(left.id)) - Number(BUILTIN_RULE_IDS.has(right.id));
      return builtin || left.id.localeCompare(right.id);
    })[0];
    for (const result of list) {
      if (result === winner) {
        result.reason += ` · 同刻合并，由 ${winner.id} 提供声音`;
      } else {
        result.mergedInto = winner.id;
        result.reason += ` · 同刻合并进 ${winner.id}，不单独通知`;
      }
    }
  }
  return results;
}

/** Next instant after `nowLocalTime` that any rule can fire, for fast-forward. */
export function nextTrialMoment(rules: ReminderRule[], input: TrialInput): string | null {
  const results = runReminderTrial(rules, input);
  const now = input.nowLocalTime ? minutesOf(input.nowLocalTime) : minutesOf(input.startLocalTime) + input.durationMinutes + 5;
  const future = results
    .filter(result => (result.status === 'wait' || result.status === 'check') && result.fireAtMinutes !== null && result.fireAtMinutes > now)
    .map(result => result.fireAtMinutes!)
    .sort((left, right) => left - right);
  return future.length ? clockText(future[0]) : null;
}
