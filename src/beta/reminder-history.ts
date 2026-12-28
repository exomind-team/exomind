// Local diagnostic evidence, never an admission ticket. Only the existing
// occurrence reservations decide deduplication. Do not store block names or errors.
export const reminderOutcomes = {
  triggered: '已触发',
  late: '首次确认时已过提醒点，不补发',
  hidden: '后台期间未连续观察，不补发',
  interrupted: '状态未连续确认，不补发',
  changed: '截止或时钟发生变化，不补发',
  edited: '规则生效时已过提醒点，不补发',
  storage: '去重标记保存失败，未触发',
  mode: '模式不匹配，未触发',
  short: '计划时长不足，未触发',
  ineligible: '本机没有到点资格，未触发',
  rollback: '检测到时钟回拨，未触发',
} as const;
export const reminderSounds = {
  none: '未请求播放', silent: '静音', muted: '本机应用提示音已关闭',
  system: '系统默认声未接入，仅显示横幅', requested: '已请求播放，起播未确认',
  started: '播放器已起播', failed: '声音未能播放，请检查应用声音与设备输出',
} as const;
export type ReminderOutcome = keyof typeof reminderOutcomes;
export type ReminderPlayback = keyof typeof reminderSounds;
export interface ReminderResult {
  key: string;
  at: number;
  revision: number;
  rules: string[];
  winner: string | null;
  outcome: ReminderOutcome;
  sound: ReminderPlayback;
  mounted: boolean;
  closed: boolean;
}
export const HISTORY_LIMIT = 64;
const ruleId = (value: unknown): value is string => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/.test(value);
function valid(entry: ReminderResult) {
  return entry && typeof entry.key === 'string' && /^(block:[0-9a-f-]{36}:\d{1,8}|clock:\d{4}-\d{1,2}-\d{1,2}:\d\d:\d\d)$/i.test(entry.key)
    && Number.isSafeInteger(entry.at) && entry.at >= 0 && entry.at <= 8640000000000000
    && Number.isSafeInteger(entry.revision) && entry.revision > 0
    && Array.isArray(entry.rules) && entry.rules.length > 0 && entry.rules.length <= 16 && entry.rules.every(ruleId)
    && (entry.winner === null || ruleId(entry.winner))
    && typeof entry.outcome === 'string' && Object.prototype.hasOwnProperty.call(reminderOutcomes, entry.outcome)
    && typeof entry.sound === 'string' && Object.prototype.hasOwnProperty.call(reminderSounds, entry.sound)
    && typeof entry.mounted === 'boolean' && typeof entry.closed === 'boolean';
}

export class ReminderHistory {
  readonly storageKey: string;
  entries: ReminderResult[] = [];
  unavailable = false;
  constructor(scope: string) {
    this.storageKey = `${scope}:foreground-history:v1`;
    try {
      const raw = localStorage.getItem(this.storageKey) ?? '[]';
      if (raw.length > 128 * 1024) throw new Error('oversized');
      const entries = JSON.parse(raw);
      if (!Array.isArray(entries) || entries.length > HISTORY_LIMIT || !entries.every(valid)) throw new Error('invalid');
      this.entries = entries;
    } catch { this.unavailable = true; }
  }
  record(entry: ReminderResult) {
    this.entries = [entry, ...this.entries.filter(item => item.key !== entry.key)].slice(0, HISTORY_LIMIT);
    if (!this.unavailable) {
      try { localStorage.setItem(this.storageKey, JSON.stringify(this.entries)); }
      catch { this.unavailable = true; }
    }
  }
}
