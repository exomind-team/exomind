import { useContext, useEffect, useMemo, useRef, useState } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { ArrowLeft, ChevronRight, Inbox, Plus, RefreshCw, Users } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { createAgentGrantsClient } from './agent-grants-client';
import { betaAgentIdentity } from './beta-agent-presentation';
import type { BetaClient, BetaCommand, BetaEvent } from './client';
import { collaborationNames, DeviceNameSource, useBetaDeviceNames, useCollaborationNames } from './device-names';
import { allowedActions, handoffCommand, handoffStages, sameActor, validHandoffId,
  type HandoffAction, type HandoffActor, type HandoffInput, type HandoffItem } from './handoff';
import { currentWriter, HandoffOutbox, readHandoffs } from './handoff-store';
import { IndexedDbLocalIntentJournal, type LocalIntentJournal } from './local-intent-journal';
import { productionIntentStorage } from './native-intent-journal';
import { BetaHandoffDetail, sourcePreview } from './BetaHandoffDetail';

export interface HandoffEntry { source?: BetaEvent; root?: string }
interface Props {
  client: BetaClient;
  profile: string;
  profileName: string;
  device: string;
  runtime: string;
  highwater?: number;
  journal?: LocalIntentJournal;
  entry: HandoffEntry;
  onClose: () => void;
  onCommitted: () => void;
  onProfiles: () => void;
  onPeers: () => void;
  onSettings: () => void;
  onLocate: (eventId: string) => void;
}

interface Recipient { key: string; label: string; device?: string; agent?: string }
type Board = Awaited<ReturnType<typeof readHandoffs>>;
const openRecipient: Recipient = { key: 'open', label: '档案内由人签收' };

export function BetaHandoffPanel({ client, profile, profileName, device, runtime, highwater, journal, entry,
  onClose, onCommitted, onProfiles, onPeers, onSettings, onLocate }: Props) {
  const { label } = useBetaDeviceNames(device);
  const distinguish = useCollaborationNames(device, profile);
  const peers = useContext(DeviceNameSource);
  const [store] = useState(() => journal ?? productionIntentStorage().journal ?? new IndexedDbLocalIntentJournal());
  const [actor, setActor] = useState<HandoffActor>();
  function actorName(source: HandoffActor) {
    if (actor && sameActor(actor, source)) return '我 · ' + label(device);
    const author = source.author_kind === 'human' ? '成员' : betaAgentIdentity(source.author_id).name;
    return `${author} · ${label(source.device_id)} · ${source.author_id.slice(0, 8)}`;
  }
  const [board, setBoard] = useState<Board>();
  const [selection, setSelection] = useState(entry.root);
  const [creating, setCreating] = useState(!!entry.source);
  const [recipients, setRecipients] = useState<Recipient[]>([openRecipient]);
  const [target, setTarget] = useState('open');
  const [notes, setNotes] = useState('');
  const [filter, setFilter] = useState<'all'|'mine'|'active'|'ended'>('all');
  const [search, setSearch] = useState('');
  const [limit, setLimit] = useState(30);
  const [reload, setReload] = useState(0);
  const [pending, setPending] = useState<BetaCommand | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [targetError, setTargetError] = useState('');
  const [checkingTargets, setCheckingTargets] = useState(false);
  const [discard, setDiscard] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const operation = useRef<AbortController>();
  const outbox = useMemo(() => actor && new HandoffOutbox(store, client, actor, profile), [actor, client, profile, store]);
  const selected = board?.items.find(item => item.root.event.event_id === selection);
  const recipient = recipients.find(option => option.key === target);
  const refresh = () => setReload(value => value + 1);
  const locked = busy || loading || !!pending || !actor || !board || !!error;
  const session = useRef(0);
  useEffect(() => {
    const current = ++session.current;
    return () => {
      operation.current?.abort();
      queueMicrotask(() => {
        if (session.current === current && store instanceof IndexedDbLocalIntentJournal && !journal) store.close();
      });
    };
  }, [store, journal]);
  useEffect(() => {
    if (!busy && !loading) return;
    setElapsed(0);
    const timer = setInterval(() => setElapsed(value => value + 1), 1000);
    return () => clearInterval(timer);
  }, [busy, loading]);

  useEffect(() => {
    if (operation.current || !client.handoffs) return;
    const source = client.handoffs;
    const abort = new AbortController();
    setLoading(true);
    setError('');
    const timeout = setTimeout(() => {
      abort.abort();
      setError('读取交接超时，保留上次结果。请刷新后再操作。');
      setLoading(false);
    }, 15_000);
    void (async () => {
      const writer = await currentWriter(client, profile, device);
      const saved = await new HandoffOutbox(store, client, writer, profile).pending();
      const snapshot = await readHandoffs(profile, source.page, abort.signal);
      if (abort.signal.aborted) return;
      setActor(writer);
      setBoard(snapshot);
      setPending(saved);
    })().catch(() => {
      if (!abort.signal.aborted) setError('未能核对写入身份、待查请求或完整记录。请检查服务和档案后刷新。');
    }).finally(() => {
      clearTimeout(timeout);
      if (!abort.signal.aborted) setLoading(false);
    });
    return () => { abort.abort(); clearTimeout(timeout); };
  }, [profile, client, device, store, highwater, reload]);

  useEffect(() => {
    if (!creating) return;
    let current = true;
    setTargetError('');
    setCheckingTargets(true);
    const timer = setTimeout(() => {
      current = false;
      setCheckingTargets(false);
      setTargetError('接手人列表读取超时，可刷新或选档案内签收。');
    }, 8000);
    void Promise.allSettled([
      peers?.status(profile),
      isTauri() ? createAgentGrantsClient(invoke).list(profile) : Promise.resolve([]),
    ]).then(([membership, grants]) => {
      if (!current) return;
      clearTimeout(timer);
      const options: Recipient[] = [openRecipient, { key: device, device, label: '仅本机接手' }];
      const status = membership.status === 'fulfilled' ? membership.value : null;
      const sameScope = status?.profile_id === profile && status.device_id === device && status.runtime_id === runtime;
      if (sameScope) {
        for (const peer of status.peers) {
          if (peer.member_state !== 'ready' || peer.member_issue || !validHandoffId(peer.device_id)) continue;
          options.push({ key: peer.device_id, device: peer.device_id, label: `${label(peer.device_id, peer.effective_alias)} · ${peer.device_id.slice(0, 8)}` });
        }
      }
      if (grants.status === 'fulfilled') for (const grant of grants.value) {
        if (grant.profile_id !== profile || grant.kind !== 'agent_note' || grant.revoked || !validHandoffId(grant.agent_id)) continue;
        const key = `agent:${grant.agent_id}`;
        if (!options.some(option => option.key === key)) options.push({ key, device, agent: grant.agent_id,
          label: `${betaAgentIdentity(grant.agent_id).name} · 本机 Agent · ${grant.agent_id.slice(0, 8)}` });
      }
      setRecipients(options);
      setCheckingTargets(false);
      if (membership.status === 'rejected' || grants.status === 'rejected' || (peers && !sameScope)) {
        setTargetError('部分接手人未能核对，未列出的设备或 Agent 可从同步或设置检查。');
      }
    });
    return () => { current = false; clearTimeout(timer); };
  }, [client, device, profile, runtime, peers, creating, reload, label]);

  async function submit(input: HandoffInput | 'check' | 'retry' | 'abandon') {
    if (!client.handoffs || !outbox || !actor || operation.current) return;
    const abort = new AbortController();
    operation.current = abort;
    setBusy(true);
    setNotice('');
    setDiscard(false);
    const timer = setTimeout(() => {
      abort.abort();
      operation.current = undefined;
      setError('交接结果尚未确认。刷新后查证原请求，请勿重复创建。');
      setBusy(false);
    }, 15_000);
    try {
      const writer = await currentWriter(client, profile, device);
      if (!sameActor(actor, writer)) throw new Error('writer changed');
      const command = typeof input === 'string' ? pending : handoffCommand(profile, input);
      if (!command) throw new Error('missing pending command');
      if (typeof input !== 'string' && input.action === 'offer' && input.device) {
        if (input.agent) {
          const grants = await createAgentGrantsClient(invoke).list(profile);
          if (!grants.some(grant => grant.kind === 'agent_note' && !grant.revoked && grant.profile_id === profile && grant.agent_id === input.agent)
            || input.device !== device) {
            setTargetError('该 Agent 的说明授权已变化，未发起交接。请刷新后重新选择。');
            return;
          }
        } else if (input.device !== device) {
          const status = await peers?.status(profile);
          if (status?.device_id !== device || status.profile_id !== profile || status.runtime_id !== runtime
            || !status.peers.some(peer => peer.device_id === input.device && peer.member_state === 'ready' && !peer.member_issue)) {
            setTargetError('接手设备的配对已变化，未发起交接。请刷新后重新选择。');
            return;
          }
        }
      }
      if (typeof input !== 'string' && input.action !== 'offer') {
        const fresh = await readHandoffs(profile, client.handoffs.page, abort.signal);
        const item = fresh.items.find(candidate => candidate.root.event.event_id === input.root);
        if (!item || item.current.event.event_id !== input.prior || !allowedActions(item, writer).includes(input.action)
          || (input.action === 'resolve' && !item.conflict.some(step => step.event.event_id === input.pick))) {
          setBoard(fresh);
          setNotice('交接进度已经改变，未提交。请核对后再操作。');
          return;
        }
      }
      abort.signal.throwIfAborted();
      const receipt = input === 'abandon' ? await outbox.abandon(command)
        : typeof input === 'string' ? await outbox.check(input === 'retry', command) : await outbox.send(command);
      if (abort.signal.aborted) return;
      if (!receipt && input !== 'abandon') {
        setNotice('本机还没有匹配回执。可以用原编号重试。');
        return;
      }
      setPending(null);
      if (receipt) {
        const root = command.tags.find(tag => tag.startsWith('root.'))?.slice(5) ?? command.event_id;
        setSelection(root);
        setNotes('');
        setCreating(false);
        setNotice('本机已保存，其他设备的签收另行显示。');
        onCommitted();
      } else setNotice('已停止重试。若原请求仍在途中，之后仍可能出现。');
      refresh();
    } catch {
      if (abort.signal.aborted) return;
      setNotice('本次操作未能确认。刷新后请先查看待查请求和交接进度。');
      refresh();
    } finally {
      clearTimeout(timer);
      if (operation.current === abort) {
        operation.current = undefined;
        setBusy(false);
      }
    }
  }

  function advance(item: HandoffItem, action: HandoffAction, body: string, pick?: string) {
    void submit({ action, body, root: item.root.event.event_id, prior: item.current.event.event_id, pick });
  }
  function openEvent(id: string) { onClose(); onLocate(id); }
  const filtered = board?.items.filter(item => {
    const ended = ['accept', 'cancel'].includes(item.current.action);
    if (filter === 'mine' && (!actor || !allowedActions(item, actor).some(action => action !== 'cancel'))) return false;
    if (filter === 'active' && ended || filter === 'ended' && !ended) return false;
    return !search.trim() || item.history.some(step => step.body.toLowerCase().includes(search.trim().toLowerCase()));
  }) ?? [];
  const back = () => { setCreating(false); setSelection(undefined); setNotice(''); };
  const list = !creating && !selection;
  return <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
    <DialogContent className="beta-handoffs flex max-h-[90dvh] max-w-2xl flex-col gap-2 overflow-hidden rounded-3xl p-4 sm:p-6">
      <DialogHeader className="text-left sm:text-left">
        <DialogTitle className="flex items-center gap-2 pr-8">
          {list ? <Inbox size={20} aria-hidden/> : <Button size="icon" variant="ghost" aria-label="返回交接簿" onClick={back}><ArrowLeft size={18}/></Button>}
          {creating ? '发起交接' : selection ? '交接详情' : '交接簿'}
          <Button variant="ghost" size="icon" aria-label="刷新交接" onClick={refresh} disabled={busy || loading}><RefreshCw size={16}/></Button>
        </DialogTitle>
        <DialogDescription className="break-words">{profileName} · {actor ? actorName(actor) : '正在核对本机身份'}</DialogDescription>
      </DialogHeader>
      <div className="grid min-h-0 gap-3 overflow-y-auto overscroll-contain px-1 pb-1" key={creating ? 'new' : selection ?? 'board'}>
      {list && <details className="rounded-xl border border-border-card p-3 text-xs text-secondary">
        <summary className="cursor-pointer font-medium"><Users size={14} className="mr-1 inline" aria-hidden/>共享档案与权限</summary>
        <p className="my-2">跨人协作建议先新建独立档案，再从同步页邀请。配对可能共享该档案的历史和原件。指定接手人只限制交接操作，其他获准成员仍可阅读。</p>
        <p>本机署名来自当前档案的写入权限。设备名仅供识别。Agent 使用自己的授权，不会自动执行消息。</p>
        {actor && <p className="mt-2 break-all">档案 {profile} · 本机作者 {actor.author_id} · 设备 {device}</p>}
        <div className="mt-2 flex flex-wrap gap-1">
          <Button variant="outline" size="sm" aria-pressed={distinguish} onClick={() => {
            try { collaborationNames(device, profile).set(!distinguish); }
            catch { setNotice('本机没有保存署名偏好，请检查存储空间。'); }
          }}>{distinguish ? '已区分协作成员' : '区分协作成员'}</Button>
          <Button variant="outline" size="sm" onClick={onProfiles}>新建或切换档案</Button>
          <Button variant="outline" size="sm" onClick={onPeers}>邀请与连接</Button>
          <Button variant="outline" size="sm" onClick={onSettings}>设置与授权</Button>
        </div>
      </details>}
      {(busy || loading) && <p role="status" className="text-sm text-secondary">{busy ? '正在核对并提交' : '正在核对身份和交接记录'} · {elapsed} 秒</p>}
      {error && <div role="alert" className="text-sm text-destructive">{error}<Button variant="ghost" onClick={refresh}>刷新</Button></div>}
      {notice && <p role="status" className="rounded-xl bg-surface p-2 text-xs text-secondary">{notice}</p>}
      {pending && <div className="grid gap-2 rounded-xl border border-border-card p-3 text-sm">
        <p>待查交接 · {pending.text.slice(0, 90)}</p>
        <div className="flex flex-wrap gap-2">
          <Button disabled={busy} onClick={() => void submit('check')}>查证回执</Button>
          <Button disabled={busy} variant="outline" onClick={() => void submit('retry')}>重试原请求</Button>
          <Button disabled={busy} variant="ghost" onClick={() => setDiscard(true)}>停止重试</Button>
        </div>
        {discard && <><p>将清除这份本机重试请求，已提交或在途的记录仍可能到达。</p>
          <Button variant="outline" disabled={busy} onClick={() => void submit('abandon')}>确认停止重试</Button></>}
      </div>}
      {board && (board.detached > 0 || board.ignored > 0) && <p className="text-xs text-secondary">
        {board.detached} 条未接续，{board.ignored} 条不符合交接规则。原记录保留，可从当下核对。</p>}
      {creating ? <div className="grid min-w-0 gap-3">
        {entry.source && <div className="rounded-2xl bg-surface p-3 text-sm">
          <p className="text-xs text-muted">所附记录 · {entry.source.originals?.length ?? 0} 件原件</p>
          <p className="line-clamp-3 break-words">{sourcePreview(entry.source)}</p>
        </div>}
        <label className="grid gap-1 text-sm">交接说明
          <textarea value={notes} maxLength={3000} rows={3} disabled={busy} onChange={event => setNotes(event.target.value)}
            className="resize-none rounded-xl border border-border-card bg-surface p-3" placeholder="需要做什么，怎样算完成？"/>
        </label>
        {checkingTargets && <p role="status" className="text-xs text-muted">正在核对设备和 Agent 授权…</p>}
        <div role="group" aria-label="选择接手人" className="flex flex-wrap gap-2">
          {recipients.map(option => <Button key={option.key} variant={target === option.key ? 'secondary' : 'outline'}
            aria-pressed={target === option.key} className="h-auto min-h-10 max-w-full whitespace-normal break-all"
            onClick={() => setTarget(option.key)}>{option.label}</Button>)}
        </div>
        {targetError && <p role="alert" className="text-xs text-destructive">{targetError}</p>}
        <p className="text-xs text-secondary">将保存到「{profileName}」。获准成员都能看到说明和所附记录。选择接手人不会新增授权。</p>
        <Button disabled={locked || !recipient || (checkingTargets && target !== 'open') || !notes.trim() || (!!entry.source && entry.source.profile_id !== profile)}
          onClick={() => void submit({ action: 'offer', body: notes, device: recipient?.device,
            agent: recipient?.agent, source: entry.source?.event_id })}>确认发起交接</Button>
      </div> : selection ? selected && actor ?
        <BetaHandoffDetail key={selection} item={selected} actor={actor} client={client} disabled={locked}
          actorName={actorName} deviceName={label} onAction={advance} onLocate={openEvent}/>
        : !loading && <p>当前快照没有这条交接，请检查档案或等待原记录同步。</p>
      : <>
        <div className="flex items-center gap-2">
          <Input value={search} aria-label="搜索交接" placeholder="查说明或回传内容" onChange={event => { setSearch(event.target.value); setLimit(30); }}/>
          <Button onClick={() => setCreating(true)} disabled={locked}><Plus size={16} aria-hidden/>发起交接</Button>
        </div>
        <div className="flex flex-wrap gap-1" role="group" aria-label="交接筛选">
          {([['all', '全部'], ['mine', '待我处理'], ['active', '进行中'], ['ended', '已结束']] as const).map(([key, title]) =>
            <Button key={key} size="sm" variant={filter === key ? 'secondary' : 'ghost'} aria-pressed={filter === key}
              onClick={() => { setFilter(key); setLimit(30); }}>{title}</Button>)}
        </div>
        {board && !filtered.length && <p className="rounded-2xl bg-surface p-5 text-sm text-secondary">{board.items.length
          ? '未找到匹配交接，请调整筛选。' : '当前档案还没有交接。可以直接发起，或点一条带图记录，选择「交接」。'}</p>}
        {filtered.slice(0, limit).map(item => <button key={item.root.event.event_id} type="button" className="grid min-w-0 gap-1 rounded-2xl border border-border-card bg-card p-3 text-left"
          onClick={() => setSelection(item.root.event.event_id)}>
          <span className="flex items-center justify-between gap-2 text-xs text-secondary">
            {item.conflict.length ? '待选择接续记录' : handoffStages[item.current.action]} <ChevronRight size={16} aria-hidden/>
          </span>
          <span className="line-clamp-2 break-words font-medium">{item.root.body}</span>
          <span className="truncate text-xs text-muted">{actorName(item.root.event)} · {new Date(item.current.event.occurred_at_ms).toLocaleString('zh-CN')}</span>
        </button>)}
        {filtered.length > limit && <Button variant="outline" onClick={() => setLimit(value => value + 30)}>查看更多 · 还有 {filtered.length - limit} 项</Button>}
      </>}
      </div>
    </DialogContent>
  </Dialog>;
}
