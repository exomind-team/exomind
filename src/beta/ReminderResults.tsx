import type { ReminderPanel } from './foreground-reminders';
import { HISTORY_LIMIT, reminderOutcomes, reminderSounds } from './reminder-history';
import { TRACE_LIMIT, traceLabels } from './reminder-trace';

function occurrence(key: string) {
  const [, block, threshold] = key.split(':');
  if (key.startsWith('clock:')) return `定时 ${key.slice(-5)}`;
  const seconds = Number(threshold) / 1000;
  return `时间块 ${block.slice(0, 8)} · 提前 ${seconds % 60 === 0 ? `${seconds / 60} 分钟` : `${seconds} 秒`}`;
}
const stamp = new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
const scroll = 'mt-2 max-h-64 space-y-2 overflow-y-auto [overflow-wrap:anywhere] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden';

export function ReminderResults({ report }: { report: ReminderPanel }) {
  const { entries, unavailable, trace } = report;
  return <div className="divide-y divide-border-page rounded-xl border border-border-page bg-card px-3 text-xs">
    <section aria-label="本机提醒记录" className="py-2">
      <details open={report.resultsOpen}>
        <summary className="flex min-h-8 cursor-pointer flex-wrap items-center gap-2 font-medium"
          onClick={event => { event.preventDefault(); report.openResults(!report.resultsOpen); }}>
          <span className="text-sm">本机提醒记录</span>
          <span className="text-secondary">{entries.length ? `最近：${reminderOutcomes[entries[0].outcome]}` : '暂无记录'}</span>
        </summary>
        <p className="mt-2 text-secondary">仅本档案、本机最近 {HISTORY_LIMIT} 次前台判断。未提交系统通知。横幅呈现和播放器起播都不代表本人看见或听见。旧版只有去重标记，不能追认结果。</p>
        <ol className={scroll} tabIndex={0} aria-label="提醒记录明细">
          {entries.map(entry => <li key={entry.key} className="space-y-1 border-t border-border-page pt-2">
            <p className="font-medium"><time className="tabular-nums">{stamp.format(entry.at)}</time> · {occurrence(entry.key)}</p>
            <p>{reminderOutcomes[entry.outcome]}{entry.outcome === 'triggered' && ` · ${entry.mounted ? '横幅已呈现' : '横幅呈现未确认'} · ${reminderSounds[entry.sound]}`}{entry.closed && ' · 已关闭'}</p>
            <p className="text-secondary">规则修订 {entry.revision} · {entry.rules.join('、')}{entry.winner && ` · 声音规则：${entry.winner}`}</p>
          </li>)}
        </ol>
      </details>
      {unavailable && <p role="alert" className="mt-2 text-destructive">历史读取或保存失败，本次结果仅供当前查看。请检查本机存储，旧记录未被替换。</p>}
    </section>
    <section aria-label="提醒调试日志" className="relative py-2">
      <button type="button" role="switch" aria-label="记录提醒调试日志" aria-checked={trace.enabled}
        onClick={() => report.setLogging(!trace.enabled)} className="absolute right-0 top-2 min-h-8 rounded-md px-2 text-secondary aria-checked:bg-secondary/40 aria-checked:text-foreground">
        {trace.enabled ? '记录中' : '已停用'}
      </button>
      <details open={report.traceOpen}>
        <summary className="mr-16 flex min-h-8 cursor-pointer items-center gap-2 text-sm font-medium"
          onClick={event => { event.preventDefault(); report.openTrace(!report.traceOpen); }}>提醒调试日志</summary>
        <p className="mt-2 text-secondary">默认开启，只在本机按档案保留最近 {TRACE_LIMIT} 条变化，不上传。停用不清除已有日志，不影响提醒或结果记录。# 表示该修订中的规则序号。</p>
        {trace.events.length === 0 ? <p className="mt-2">暂无调试记录</p> : <ol className={scroll} tabIndex={0} aria-label="调试日志明细">
          {trace.events.map((event, index) => <li key={`${event.at}-${event.stage}-${index}`} className="space-y-0.5 border-t border-border-page pt-1">
            <p>{traceLabels[event.stage]}</p>
            <p className="text-secondary"><time className="tabular-nums">{stamp.format(event.at)}</time>
              {event.block && ` · 块 ${event.block}`}{event.remaining !== null && ` · 剩 ${event.remaining} 秒`}
              {event.revision > 0 && ` · 修订 ${event.revision}`}{event.rule && ` · ${event.rule}`}{event.offset !== null && ` · 偏移 ${event.offset} 秒`}</p>
          </li>)}
        </ol>}
      </details>
      {trace.preferenceFailed && <p role="alert" className="text-destructive">日志开关未能读写，请检查本机存储。</p>}
      {trace.unavailable && <p role="alert" className="text-destructive">日志未能持久保存，当前新记录仅本次可查，原日志保留。</p>}
    </section>
  </div>;
}
