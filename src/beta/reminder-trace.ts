import { BUILTIN_RULE_IDS, isDeadlineRule, type ReminderRule } from './reminder-rules';
import { reminderOutcomes, reminderSounds } from './reminder-history';

export const TRACE_LIMIT = 128;
export const traceLabels = {
  ...reminderOutcomes, ...reminderSounds,
  default: '已装载内建规则', stored: '已装载保存的规则', invalid: '规则无法读取，已暂停',
  noRules: '没有启用的通知规则', disabled: '规则已停用', trial: '仅试跑，不参与前台调度',
  pending: '等待时间块命令确认', waiting: '等待本机状态', error: '本机状态读取失败',
  background: '应用在后台，暂停判断', foreground: '回到前台，等待新样本',
  idle: '当前没有倒计时', paused: '倒计时已暂停', ended: '已到点或已结束',
  missing: '本机没有到点资格或尚未确认截止', eligible: '本机有资格', recovered: '恢复倒计时，本机有资格',
  armed: '符合条件，等待跨点', crossed: '跨过提前阈值', weekly: '等待本地定时时刻', tick: '已到定时时刻',
  dedup: '已有去重标记，不重复提醒', reserved: '已保存去重标记', corrupt: '去重记录不可用，暂停输出',
  banner: '已请求横幅', mounted: '横幅已呈现', closed: '主动关闭', released: '结束展示，未主动关闭',
} as const;
export type TraceStage = keyof typeof traceLabels;
export interface TraceEvent {
  at: number;
  revision: number;
  stage: TraceStage;
  rule: string | null;
  block: string | null;
  offset: number | null;
  remaining: number | null;
}

function valid(row: TraceEvent) {
  return row && Object.keys(row).length === 7 && typeof row.stage === 'string'
    && Object.prototype.hasOwnProperty.call(traceLabels, row.stage)
    && Number.isSafeInteger(row.at) && row.at >= 0 && row.at <= 8640000000000000
    && Number.isSafeInteger(row.revision) && row.revision >= 0
    && (row.rule === null || typeof row.rule === 'string' && (BUILTIN_RULE_IDS.has(row.rule) || /^#\d+$/.test(row.rule)))
    && (row.block === null || typeof row.block === 'string' && /^[a-f0-9]{8}$/i.test(row.block))
    && (row.offset === null || Number.isSafeInteger(row.offset) && Math.abs(row.offset) <= 86400)
    && (row.remaining === null || Number.isSafeInteger(row.remaining) && row.remaining >= 0);
}

/** Diagnostic evidence is never used for eligibility, deduplication or recovery.
 * Missing preferences (including v2 rules saved by earlier builds) opt in. */
export class ReminderTrace {
  private readonly key: string;
  private readonly preference: string;
  private states = new Map<string, string>();
  private labels = new Map<string, string>();
  private revision = 0;
  private dirty = false;
  private block: string | null = null;
  private remaining: number | null = null;
  events: TraceEvent[] = [];
  enabled = true;
  unavailable = false;
  preferenceFailed = false;

  constructor(scope: string) {
    this.key = `${scope}:foreground-trace:v1`;
    this.preference = `${scope}:trace-enabled:v1`;
    try { this.enabled = localStorage.getItem(this.preference) !== 'false'; }
    catch { this.enabled = false; this.preferenceFailed = true; }
    try {
      const raw = localStorage.getItem(this.key) ?? '[]';
      if (raw.length > 64 * 1024) throw new Error('oversized');
      const events = JSON.parse(raw);
      if (!Array.isArray(events) || events.length > TRACE_LIMIT || !events.every(valid)) throw new Error('invalid');
      this.events = events;
    } catch { this.unavailable = true; }
  }

  setEnabled(enabled: boolean) {
    try {
      localStorage.setItem(this.preference, String(enabled));
      this.enabled = enabled;
      this.preferenceFailed = false;
      this.states.clear();
    } catch { this.preferenceFailed = true; }
  }

  load(config: { revision: number; rules: ReminderRule[]; source: 'default' | 'stored' | 'invalid' }) {
    this.revision = config.revision;
    this.states.clear();
    this.sample();
    // A custom ID is editable. Refer to its position in this revision, never its raw value.
    this.labels = new Map(config.rules.map((r, i) => [r.id, BUILTIN_RULE_IDS.has(r.id) ? r.id : `#${i + 1}`]));
    this.add(config.source);
    if (config.source !== 'invalid' && !config.rules.some(rule => rule.enabled && rule.action.kind === 'notify')) this.add('noRules');
    for (const rule of config.rules) {
      if (!rule.enabled || rule.action.kind === 'none') this.add('disabled', rule);
      else if (rule.trigger.kind === 'idle_day' || isDeadlineRule(rule) && rule.trigger.offsetSeconds >= 0) this.add('trial', rule);
    }
  }

  sample(block?: string, remaining?: number) {
    this.block = block?.slice(0, 8) ?? null;
    this.remaining = remaining === undefined ? null : Math.ceil(remaining / 1000);
  }

  // One transition per scope/rule, not a write on every one-second sample.
  state(stage: TraceStage, rule?: ReminderRule) {
    const key = rule?.id ?? '';
    const signature = `${this.block}:${stage}`;
    if (this.states.get(key) === signature) return;
    if (!rule) this.states.clear();
    this.states.set(key, signature);
    this.add(stage, rule);
  }

  outputFor(rule: ReminderRule) {
    // Output callbacks may come much later. A sampled remaining time only
    // describes the threshold observation, never a later player or UI event.
    const block = isDeadlineRule(rule) ? this.block : null;
    return (stage: TraceStage) => this.add(stage, rule, block, null);
  }

  add(stage: TraceStage, rule?: ReminderRule, block = this.block, remaining = this.remaining) {
    if (!this.enabled) return;
    const row: TraceEvent = {
      at: Date.now(), revision: this.revision, stage,
      rule: rule ? this.labels.get(rule.id) ?? null : null,
      offset: rule && isDeadlineRule(rule) ? rule.trigger.offsetSeconds : null,
      block: rule && !isDeadlineRule(rule) ? null : block,
      remaining: rule && !isDeadlineRule(rule) ? null : remaining,
    };
    this.events = [row, ...this.events.slice(0, TRACE_LIMIT - 1)];
    this.dirty = true;
  }

  flush() {
    if (!this.dirty) return false;
    this.dirty = false;
    if (!this.unavailable) {
      try { localStorage.setItem(this.key, JSON.stringify(this.events)); }
      catch { this.unavailable = true; }
    }
    return true;
  }
}
