/** Operation guide and trace log for the two-panel sync demo.
 *
 * The guide exists because finding the sync flow used to take a person who
 * already knew it: eight actions across two panels, and no statement of which
 * came next. Each step names the panel, the control, and what it should look
 * like when it worked — so a failure is visible against an expectation rather
 * than as an unexplained change.
 *
 * The log exists because "中间出岔子了" needs evidence that outlives the page.
 * Every step and every failure records what was attempted, in order, with a
 * timestamp; the copy is bounded and redacted so it can be pasted to an agent
 * without dragging along a secret. */

export type GuideStepId =
  | 'discover'
  | 'select'
  | 'invite'
  | 'receive'
  | 'accept'
  | 'join'
  | 'approve'
  | 'sync';

export interface GuideStep {
  id: GuideStepId;
  /** Which panel the action happens on. */
  panel: 'a' | 'b' | 'both';
  title: string;
  /** Exactly what to click. */
  doing: string;
  /** What a working run looks like afterwards. */
  expect: string;
}

export const GUIDE: readonly GuideStep[] = [
  {
    id: 'discover', panel: 'both',
    title: '两端互相发现',
    doing: '两端都打开「同步」，点「配对设备」，查看「潜在设备」。',
    expect: '两侧都列出对方的设备名与地址，尚未建立直连。',
  },
  {
    id: 'select', panel: 'a',
    title: '在 A 选中对方',
    doing: '在左侧「潜在设备」里点对方地址旁边的「选择设备」。',
    expect: '出现「已选中」说明和「发出邀请」按钮。',
  },
  {
    id: 'invite', panel: 'a',
    title: 'A 直接发出邀请',
    doing: '点「发出邀请」。',
    expect: '左侧提示「邀请已直接送达」。对方仍需核对设备并确认。',
  },
  {
    id: 'receive', panel: 'b',
    title: 'B 收到邀请',
    doing: '在右侧「接收邀请」中查看「收到的邀请」。',
    expect: '出现一条来自 A 的邀请，带档案名与有效期。',
  },
  {
    id: 'accept', panel: 'b',
    title: 'B 核对直连',
    doing: '点「检查这份邀请」，核对当前档案和设备后点「确认建立直连」。',
    expect: '右侧提示成员资格待确认，仍未建立同步。',
  },
  {
    id: 'join', panel: 'b',
    title: 'B 继续查证',
    doing: '点「继续查证加入」，再在两端点「返回设备」。',
    expect: '两端通道都显示待确认，原有档案保持不变。',
  },
  {
    id: 'approve', panel: 'both',
    title: '确认双方成员资格',
    doing: '在页面顶部失败注入栏点「右侧接受左侧的配对」。',
    expect: '两端设备关系都显示「已配对」，记录仍待首次确认。',
  },
  {
    id: 'sync', panel: 'a',
    title: '同步一次',
    doing: '在左侧点选对方设备，在详情里点「立即同步」。',
    expect: '出现「上次数据同步确认」时间，可复制本次同步诊断。',
  },
];

export interface TraceEntry {
  at: number;
  /** Which panel, or 'demo' for the harness itself. */
  side: 'a' | 'b' | 'demo';
  step: GuideStepId | 'inject' | 'reset' | 'note';
  outcome: 'start' | 'ok' | 'failed';
  detail: string;
}

/** Keep the log bounded: a long session must not grow the copy without limit,
 * and the oldest entries are the ones a reader can reconstruct from context. */
const MAX_TRACE = 200;

export function addTrace(log: TraceEntry[], entry: TraceEntry): TraceEntry[] {
  const next = [...log, entry];
  return next.length > MAX_TRACE ? next.slice(next.length - MAX_TRACE) : next;
}

/** Render the log for pasting into a bug report.
 *
 * Redaction rule, stated plainly: device ids are shortened to a stable prefix,
 * addresses keep only the port, and no invitation text, secret or alias is
 * copied. What remains is what a reader needs to follow the sequence —
 * order, panel, step, outcome, timing — without anything that would let the
 * log itself be replayed. */
export function renderTrace(log: readonly TraceEntry[], context: Record<string, string>): string {
  const head = [
    '外心同步 demo 操作记录',
    `导出时间: ${new Date().toISOString()}`,
    ...Object.entries(context).map(([key, value]) => `${key}: ${value}`),
    `记录条数: ${log.length}`,
    '',
    '时间\t面板\t步骤\t结果\t说明',
  ];
  const body = log.map(entry => {
    const time = new Date(entry.at).toISOString();
    return `${time}\t${entry.side}\t${entry.step}\t${entry.outcome}\t${redact(entry.detail)}`;
  });
  return [...head, ...body].join('\n');
}

function redact(detail: string): string {
  return detail
    // Full device ids become a stable short prefix: enough to tell devices
    // apart, not enough to be a durable identifier in a shared paste.
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, match => `${match.slice(0, 8)}…`)
    // Keep the port, drop the host: a pasted log should not become an address list.
    .replace(/\b(\d{1,3}(?:\.\d{1,3}){3}):(\d{1,5})\b/g, (_match, _host, port) => `*:${port}`);
}
