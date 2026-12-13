import { useEffect, useState } from 'react';
import { ArrowUpRight, FileText, Paperclip } from 'lucide-react';
import { Button } from '@/components/ui/button';
import type { BetaClient, BetaEvent } from './client';
import { allowedActions, handoffLabels, handoffStages, validHandoffId, type HandoffAction, type HandoffActor, type HandoffItem } from './handoff';
import { parseBetaCitationBody } from './citation-markers';
import { stripBetaMessageReferencesForDisplay } from './message-references';

export function sourcePreview(event: BetaEvent) {
  const body = stripBetaMessageReferencesForDisplay(event.text);
  return parseBetaCitationBody(body).map(part => part.type === 'text' ? part.text : `「${part.citation.text}」`)
    .join('').slice(0, 360) || event.originals?.map(file => file.file_name).join('、') || '查看引用原文';
}

function RecordDelivery({ client, event, deviceName }: {
  client: BetaClient; event: BetaEvent; deviceName: (id: string) => string;
}) {
  const [status, setStatus] = useState('');
  const [refresh, setRefresh] = useState(0);
  const read = client.handoffs?.receivers;
  useEffect(() => {
    if (!read) return;
    let current = true;
    setStatus('正在查证设备回执');
    const timeout = setTimeout(() => {
      current = false;
      setStatus('设备回执查询超时');
    }, 8000);
    void read(event.profile_id, event.event_id).then(targets => {
      if (!current) return;
      if (!Array.isArray(targets) || !targets.every(validHandoffId)) throw new Error('invalid receipt');
      setStatus(targets.length ? '曾确认接收这条记录的设备 · ' + targets.map(target => deviceName(target)).join('、')
        : '本机还没有这条记录的对端回执');
    }).catch(() => { if (current) setStatus('暂时无法核对设备回执'); }).finally(() => clearTimeout(timeout));
    return () => { current = false; clearTimeout(timeout); };
  }, [read, event.profile_id, event.event_id, refresh, deviceName]);
  if (!read) return null;
  return <div className="flex flex-wrap items-center gap-1 text-xs text-secondary">
    <span role="status" className="min-w-0 flex-1 break-words">{status}</span>
    <Button variant="ghost" size="sm" onClick={() => setRefresh(value => value + 1)}>查回执</Button>
    <p className="basis-full text-muted">仅证明记录曾到达。原件、当前在线状态和人工签收需另查。</p>
  </div>;
}

function SourceRecord({ client, profile, source, onLocate }: {
  client: BetaClient; profile: string; source: string; onLocate: (id: string) => void;
}) {
  const [refresh, setRefresh] = useState(0);
  const [record, setRecord] = useState<BetaEvent>();
  const [status, setStatus] = useState('正在核对本机记录');
  useEffect(() => {
    let current = true;
    setStatus('正在核对本机记录');
    setRecord(undefined);
    const deadline = setTimeout(() => {
      current = false;
      setStatus('查验超时，原件状态未知');
    }, 8000);
    void (async () => {
      const found = await client.timelineEvent?.(profile, source);
      if (!current) return;
      if (found?.kind !== 'capture' || found.record.profile_id !== profile || found.record.event_id !== source) {
        setStatus('本机尚未读到这条记录，请检查同步');
        return;
      }
      const event = found.record;
      setRecord(event);
      const files = event.originals ?? [];
      if (!files.length) { setStatus('正文已到本机，没有附件'); return; }
      if (!client.originalAcquisition) { setStatus(`正文已到，${files.length} 件原件待打开核对`); return; }
      let complete = 0;
      for (const file of files) {
        if (!current) return;
        const state = await client.originalAcquisition.status(profile, file.original_id);
        if (state.profile_id !== profile || state.original_id !== file.original_id
          || state.original.sha256 !== file.sha256 || state.byte_length !== file.byte_length) throw new Error('source changed');
        if (state.availability === 'complete') complete++;
      }
      if (current) setStatus(`正文已到，本机原件就绪 ${complete}/${files.length}${complete < files.length ? '，可在原记录补取' : ''}`);
    })().catch(() => { if (current) setStatus('未能查证原件，请打开原记录核对'); }).finally(() => clearTimeout(deadline));
    return () => { current = false; clearTimeout(deadline); };
  }, [client, profile, source, refresh]);
  return <section className="grid min-w-0 gap-1 rounded-2xl bg-surface p-3">
    <p className="flex items-center gap-1 text-xs text-secondary" role="status"><Paperclip aria-hidden size={14}/>{status}</p>
    {record && <p className="line-clamp-3 break-words text-sm">{sourcePreview(record)}</p>}
    <div className="flex flex-wrap gap-1">
      <Button size="sm" variant="outline" onClick={() => onLocate(source)}>查看所附记录<ArrowUpRight size={14} aria-hidden/></Button>
      <Button size="sm" variant="ghost" onClick={() => setRefresh(value => value + 1)}>重新查验</Button>
    </div>
  </section>;
}

export function BetaHandoffDetail({ item, actor, client, actorName, deviceName, disabled, onAction, onLocate }: {
  item: HandoffItem; actor: HandoffActor; client: BetaClient; disabled: boolean;
  actorName: (actor: HandoffActor) => string; deviceName: (id: string) => string;
  onAction: (item: HandoffItem, action: HandoffAction, body: string, pick?: string) => void;
  onLocate: (id: string) => void;
}) {
  const actions = allowedActions(item, actor);
  const [answer, setAnswer] = useState<{ prior: string; text: string }>();
  const [cancel, setCancel] = useState(false);
  const currentId = item.current.event.event_id;
  const notes = answer?.prior === currentId ? answer.text : '';
  const target = item.root.device ? deviceName(item.root.device) + (item.root.agent ? ` · Agent ${item.root.agent.slice(0, 8)}` : '') : '档案内由人签收';
  useEffect(() => { setCancel(false); }, [currentId]);
  const accepting = actions.includes('accept');
  const needsResult = actions.includes('return');
  return <>
    <div className="grid min-w-0 gap-1">
      <span className="handoff-status">{item.conflict.length ? '有并发操作' : handoffStages[item.current.action]}</span>
      <h3 className="whitespace-pre-wrap break-words text-base font-semibold">{item.root.body}</h3>
      <p className="break-words text-xs text-secondary">发起 · {actorName(item.root.event)}</p>
      <p className="break-words text-xs text-secondary">接手 · {item.handler ? actorName(item.handler) : target}</p>
    </div>
    <RecordDelivery client={client} event={item.current.event} deviceName={deviceName}/>
    {item.root.source && <SourceRecord client={client} profile={item.root.event.profile_id} source={item.root.source} onLocate={onLocate}/>}
    {['return', 'revise', 'accept'].includes(item.current.action) && <div className="rounded-2xl bg-surface p-3">
      <p className="text-xs text-secondary">{handoffLabels[item.current.action]} · {actorName(item.current.event)}</p>
      <p className="mt-1 whitespace-pre-wrap break-words text-sm">{item.current.body}</p>
    </div>}
    {item.conflict.length > 0 && <section className="grid min-w-0 gap-2 rounded-2xl border border-border-card p-3">
      <p className="text-sm">同一步出现多个操作，进度已暂停。请发起人选择接续记录，其他记录仍会保留。</p>
      {item.conflict.map(step => <div key={step.event.event_id} className="grid gap-1">
        <span className="text-sm">{actorName(step.event)} · {handoffLabels[step.action]}</span>
        <span className="break-words text-xs text-secondary">{step.body}</span>
        {actions.includes('resolve') && <Button disabled={disabled} size="sm" variant="outline"
          onClick={() => onAction(item, 'resolve', '选定接续记录', step.event.event_id)}>接续这一条 · {step.event.event_id.slice(0, 8)}</Button>}
      </div>)}
    </section>}
    <details className="min-w-0 text-sm">
      <summary className="cursor-pointer py-2 font-medium">交接历史 · {item.history.length} 条记录</summary>
      <ol aria-label="交接历史" className="min-w-0 space-y-2 border-l border-border-card pl-3">
      {item.history.map(step => <li className="grid min-w-0 gap-1" key={step.event.event_id}>
        <button type="button" onClick={() => onLocate(step.event.event_id)}
          className="flex min-h-9 min-w-0 flex-wrap items-center gap-1 text-left text-sm font-medium">
          <FileText size={14} aria-hidden/>{handoffLabels[step.action]}
          <time className="text-xs font-normal text-muted">{new Date(step.event.occurred_at_ms).toLocaleString('zh-CN', { hour12: false })}</time>
          <ArrowUpRight aria-hidden size={14}/>
        </button>
        <span className="break-words text-xs text-secondary">{actorName(step.event)}</span>
        {step.action !== 'offer' && step.body !== handoffLabels[step.action] &&
          <p className="whitespace-pre-wrap break-words rounded-xl bg-surface p-2 text-sm">{step.body}</p>}
      </li>)}
      </ol>
    </details>
    {!!item.alternatives.length && <details className="text-xs text-secondary">
      <summary className="cursor-pointer py-2">其他分支 · {item.alternatives.length}</summary>
      {item.alternatives.map(step => <Button variant="ghost" key={step.event.event_id} onClick={() => onLocate(step.event.event_id)}>
        {handoffLabels[step.action]} · {actorName(step.event)}</Button>)}
    </details>}
    {actions.includes('receive') && <p className="text-xs text-secondary">签收表示已看到这项交接，原件是否齐全需单独核对。</p>}
    {(accepting || needsResult) && <label className="grid gap-2 text-sm">{needsResult ? '回传内容' : '验收意见'}
      <textarea className="resize-none rounded-xl border border-border-card bg-surface p-3" rows={3} maxLength={3000}
        placeholder={needsResult ? '写下结果和依据' : '退回时请说明要修改的地方'} value={notes} onChange={event => setAnswer({ prior: currentId, text: event.target.value })}/>
    </label>}
    {cancel ? <div className="grid gap-2 text-sm">
      <p>撤回会结束交接，原记录、材料和已经发生的操作仍保留。</p>
      <Button variant="outline" onClick={() => setCancel(false)}>继续交接</Button>
      <Button variant="destructive" disabled={disabled} onClick={() => onAction(item, 'cancel', handoffLabels.cancel)}>确认撤回交接</Button>
    </div> : <div className="handoff-actions flex flex-wrap gap-2">
      {actions.filter(action => action !== 'resolve').map(action => <Button key={action}
        variant={action === 'cancel' ? 'ghost' : action === 'revise' ? 'outline' : 'default'}
        disabled={disabled || ((action === 'return' || action === 'revise') && !notes.trim())}
        onClick={() => {
          if (action === 'cancel') { setCancel(true); return; }
          onAction(item, action, ['accept', 'return', 'revise'].includes(action) && notes.trim() ? notes : handoffLabels[action]);
        }}>{handoffLabels[action]}</Button>)}
    </div>}
  </>;
}
