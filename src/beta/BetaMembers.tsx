import { useEffect, useRef, useState } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { AtSign, Bot, UserRound, RefreshCw } from 'lucide-react';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { createAgentGrantsClient, type AgentGrantMetadata } from './agent-grants-client';
import { groupMembers, ownCard } from './members';
import type { MemberTab } from './BetaManagement';
import type { BetaEvent, BetaPage } from './client';
import type { Member, MemberAction, MemberClient, MemberDirectory, MemberResult } from './members';

interface Props {
  initialTab?: MemberTab;
  api: MemberClient;
  profile: string;
  profileName: string;
  device: string;
  directory?: MemberDirectory;
  error: string;
  deviceLabel: (deviceId: string) => string;
  selected?: string;
  onClose: () => void;
  onDismissFocus?: () => void;
  onRefresh: () => void;
  onLocate: (event: string) => void;
  busyDraft: boolean;
  presentation?: 'dialog' | 'page';
  showMentions?: boolean;
}

function Inbox({ api, profile, directory, onLocate, deviceLabel }: Props) {
  const [page, setPage] = useState<BetaPage>();
  const [items, setItems] = useState<BetaEvent[]>([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const seq = useRef(0);
  async function refresh(previous?: BetaPage) {
    const batch = ++seq.current;
    setLoading(true);
    setError('');
    const timer = setTimeout(() => {
      if (seq.current !== batch) return;
      seq.current++;
      setLoading(false);
      setError('读取超时，请刷新重试。');
    }, 15000);
    try {
      const next = await api.mentions(profile, { limit: 30, through: previous?.highwater, before: previous?.next_before ?? undefined });
      if (seq.current !== batch) return;
      if (!Array.isArray(next.items) || next.items.some(item => item.profile_id !== profile)
        || (previous && next.highwater !== previous.highwater)) throw new Error();
      setItems(current => previous ? [...current, ...next.items] : next.items);
      setPage(next);
    } catch {
      if (seq.current === batch) { setError('读取失败，请核对当前档案及授权。'); setItems([]); setPage(undefined); }
    } finally {
      clearTimeout(timer);
      if (seq.current === batch) setLoading(false);
    }
  }
  useEffect(() => {
    setItems([]);
    setPage(undefined);
    void refresh();
    return () => { seq.current++; };
  }, [api, profile, directory]);
  return <section className="space-y-2">
    <div className="flex items-center justify-between text-sm"><span>仅列出本机已核验的署名</span>
      <Button variant="ghost" size="sm" disabled={loading} onClick={() => void refresh()}><RefreshCw size={14}/>刷新</Button></div>
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    {loading && <p role="status">正在查找提及…</p>}
    {!loading && !error && !items.length && <p className="text-sm text-secondary">本页还没有已核验的提及。新设备请先核对成员名片。</p>}
    {items.map(item => {
      const member = directory?.members.find(card => card.subject === item.author_id && card.device_id === item.device_id && card.trusted);
      return <button type="button" key={item.event_id} onClick={() => onLocate(item.event_id)}
        className="w-full rounded-xl border border-border-card p-3 text-left">
        <span className="text-xs text-secondary">{member?.alias ?? item.author_id.slice(0, 8)} · {deviceLabel(item.device_id)} · {new Date(item.occurred_at_ms).toLocaleString()}</span>
        <span className="mt-1 line-clamp-3 break-words text-sm">{item.text}</span>
      </button>;
    })}
    {page?.next_before != null && <Button variant="outline" disabled={loading} onClick={() => void refresh(page)}>更早的提及</Button>}
  </section>;
}

type Run = (action: MemberAction) => Promise<void>;
function Login({ result, run, busy, busyDraft }: { result?: MemberResult; run: Run; busy: boolean; busyDraft: boolean }) {
  const [packet, setPacket] = useState('');
  const [check, setCheck] = useState('');
  const response = packet.trim().startsWith('EMR1.');
  return <div className="space-y-3 text-sm">
    <p>两端先在同一档案核验身份。新端在「成员」选择自己的名片，申请登录。原端粘贴请求，向新端当面核对 12 位校验码，再送回加密答复。五分钟内有效。</p>
    <p className="text-destructive">只在自己的可信设备间使用。登录后两端都持有同一私钥。取消配对、切回本机身份无法收回对方已经持有的签发能力。</p>
    {result?.packet && <div className="space-y-2 rounded-xl border border-border-card p-3">
      <strong>{result.check ? '本机一次性请求' : '给新端的加密答复'}</strong>
      {result.check && <p>另行核对　<code className="select-text">{result.check}</code></p>}
      <textarea className="w-full select-text break-all rounded-lg bg-surface p-2 text-xs" rows={3} readOnly
        aria-label="待转交的密文或请求" value={result.packet} onFocus={event => event.target.select()}/>
      <p className="text-xs text-secondary">选中复制，通过可信渠道转交，不要发到档案。</p>
    </div>}
    <textarea className="w-full rounded-xl border border-border-card bg-surface p-3" rows={3} maxLength={4096} aria-label="登录材料"
      placeholder="粘贴另一端的请求或加密答复" value={packet} onChange={event => setPacket(event.target.value)}/>
    {!response && <Input aria-label="新端校验码" placeholder="从新端屏幕核对并输入 12 位校验码" maxLength={12} value={check} onChange={event => setCheck(event.target.value)}/>}
    {busyDraft && <p role="status">切换前请先处理当前草稿、预发送和待确认记录。</p>}
    <div className="flex flex-wrap gap-2">
      <Button disabled={busy || (response ? busyDraft : !packet.trim().startsWith('EML1.') || check.length !== 12)}
        onClick={() => void run(response ? { action: 'accept_login', response: packet.trim() }
          : { action: 'approve_login', request: packet.trim(), check })}>
        {response ? '确认登录该身份' : '已核对新端，批准共享私钥'}</Button>
      <Button disabled={busy} variant="outline" onClick={() => { setPacket(''); setCheck(''); void run({ action: 'cancel_login' }); }}>取消请求</Button>
    </div>
  </div>;
}

function Publish({ profile, busy, run, current }: { profile: string; busy: boolean; run: Run; current?: Member }) {
  const [grants, setGrants] = useState<AgentGrantMetadata[]>([]);
  const [grant, setGrant] = useState<AgentGrantMetadata>();
  const [error, setError] = useState('');
  const [name, setName] = useState(current?.name ?? '');
  const [alias, setAlias] = useState(current?.alias ?? '');
  const [program, setProgram] = useState(false);
  useEffect(() => {
    if (!isTauri()) return;
    let active = true;
    void createAgentGrantsClient(invoke).list(profile).then(list => {
      if (active) setGrants(list.filter(item => item.profile_id === profile && !item.revoked && item.agent_id && item.kind !== 'observer'));
    }, () => { if (active) setError('无法读取本机程序授权，可在设置中核对。'); });
    return () => { active = false; };
  }, [profile]);
  function change(next?: AgentGrantMetadata) {
    setGrant(next);
    setProgram(false);
    setName(next ? '' : current?.name ?? '');
    setAlias(next ? '' : current?.alias ?? '');
  }
  return <div className="space-y-3 text-sm">
    <p>发布后，同档案的读者能看到这张名片和来源。公钥与编号可被关联。程序需要本机已有授权，发布不会扩大权限。</p>
    <div className="flex flex-wrap gap-2">
      <Button size="sm" variant={!grant ? 'default' : 'outline'} onClick={() => change()}>我的身份</Button>
      {grants.map(item => <Button size="sm" key={item.grant_id} variant={grant === item ? 'default' : 'outline'} onClick={() => change(item)}>
        {item.kind === 'agent_note' ? '说明' : '摘要'} · {item.agent_id!.slice(0, 8)}</Button>)}
    </div>
    {grant && <Button size="sm" variant="outline" aria-pressed={program} onClick={() => setProgram(!program)}>{program ? '自动化程序' : 'Agent'} · 点击切换类别</Button>}
    {error && <p role="alert">{error}</p>}
    <label className="block">身份名<Input maxLength={32} value={name} placeholder="例如 小林" onChange={event => setName(event.target.value)}/></label>
    <label className="block">本档案称呼<Input maxLength={32} value={alias} placeholder="留空沿用身份名" onChange={event => setAlias(event.target.value)}/></label>
    <p className="text-xs text-secondary">姓名和称呼作为公开快照留在本档案，旧记录不补签。此后发送的记录将附上身份签名。</p>
    <Button disabled={busy || !name.trim()} onClick={() => void run({ action: 'publish', name, alias, program, grant_id: grant?.grant_id ?? null })}>确认并发布名片</Button>
  </div>;
}

export function BetaMembers(props: Props) {
  const { directory, selected, device, profile, profileName, api, onRefresh } = props;
  const [tab, setTab] = useState<string>(props.initialTab ?? '成员');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [result, setResult] = useState<MemberResult>();
  const [confirm, setConfirm] = useState<string>();
  const mounted = useRef(true);
  const dismissed = useRef(false);
  const flight = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const own = ownCard(directory, device);
  const visible = directory?.members.filter(card => !selected || card.subject === selected) ?? [];
  async function run(action: MemberAction) {
    if (!api.manage || flight.current) return;
    flight.current = true;
    setBusy(true);
    setNotice('正在核对本机身份和档案…');
    const timer = setTimeout(() => { if (mounted.current) setNotice('结果尚未确认，可关闭后重新查看，暂勿重复提交。'); }, 10000);
    try {
      const output = await api.manage(profile, action);
      if (!mounted.current) return;
      setResult(output);
      setConfirm(undefined);
      setTab(output.packet || action.action === 'cancel_login' ? '登录' : '成员');
      setNotice(output.packet ? '请在可信渠道完成两端核对。'
        : action.action === 'accept_login' ? '已登录。请在署名页确认本机名片，原设备仍需核验这个新来源。'
        : action.action === 'trust' ? '本机已信任这个来源。当前登录身份没有改变，其他设备须分别核对。'
        : action.action === 'forget' ? '本机已停止信任这个来源。其他来源和已分发的密钥不受影响。'
        : action.action === 'publish' ? '名片已发布，其他设备同步后仍需核验来源。'
        : action.action === 'local_identity' ? '已切回本机原身份。' : '登录请求已取消。');
      onRefresh();
    } catch (failure) {
      if (mounted.current) setNotice(failure && typeof failure === 'object' && 'code' in failure && failure.code === 'already_open'
        ? '该身份正在另一窗口使用，当前身份没有改变。请先在另一窗口退出登录，再重试。'
        : '未确认变更。请核对本机授权、指纹、一次性请求有效期和当前配对，再刷新查证。');
    } finally {
      clearTimeout(timer);
      flight.current = false;
      if (mounted.current) setBusy(false);
    }
  }
  const memberContent = <>
      <div className="flex flex-wrap gap-1">
        {['成员', ...(props.showMentions === false ? [] : ['提到我']), ...(api.manage ? ['署名', '登录'] : [])].map(label =>
          <Button key={label} size="sm" variant={tab === label ? 'default' : 'ghost'} aria-pressed={tab === label} onClick={() => setTab(label)}>
            {label === '提到我' && <AtSign size={15}/>}{label}</Button>)}
      </div>
      {(notice || props.error) && <p role="status" className="break-words text-sm">{props.error || notice}</p>}
      {tab === '成员' && <div className="space-y-3">
        <p className="text-xs text-secondary break-all">当前档案 {profile}<br/>本机实例 {directory?.instance_id ?? '正在核对'}<br/>当前身份 {directory?.subject ?? '尚未确认'}</p>
        <Button variant="outline" size="sm" onClick={onRefresh}>刷新成员</Button>
        {directory?.truncated && <p role="alert">名片超过本次读取范围，名单可能不完整。</p>}
        {!visible.length && directory && <p className="text-sm">{selected ? '本地还没有这位成员的名片。' : '还没有成员名片。请先在「署名」确认自己的名字。'}</p>}
        {groupMembers(visible).map(({ key, representative, cards, conflict }) => <section key={key} className="space-y-2 rounded-xl border border-border-card p-3">
          <h3 className="flex items-center gap-2 break-all font-medium">
            {representative.kind === 'human' ? <UserRound size={16}/> : <Bot size={16}/>}{representative.name}
            {representative.subject === directory?.subject && representative.trusted && <span>我</span>}
          </h3>
          {conflict && <p role="alert">同一编号出现不同公钥，请分别核对来源。未确认的名片不会继承信任。</p>}
          <details open={cards.length === 1 || cards.some(source => !source.trusted)}>
          <summary className="cursor-pointer text-sm">{cards.length} 个来源 · {cards.filter(source => source.trusted).length} 个已核验</summary>
          {cards.map(card => <div key={card.event_id} className="mt-2 space-y-2 border-t border-border-page pt-2">
          <p className="break-all text-sm font-medium">{card.alias} · {props.deviceLabel(card.device_id)}</p>
          <p className="text-xs text-secondary break-all">{card.program ? '程序' : card.kind === 'human' ? '人' : 'Agent'} · {card.name} · {card.subject}<br/>
            {card.active ? '已确认 · 在线状态另查同步' : card.trusted ? '已知 · 当前资格待核对' : '待核对指纹，暂不能提及'}</p>
          <details open={confirm === card.event_id}><summary className="cursor-pointer text-sm">核对公钥指纹与来源</summary>
            <p className="select-text break-all text-xs">SHA-256（公钥编码） {card.fingerprint}<br/>来源实例 {card.instance_id}<br/>来源设备 {card.device_id}</p>
          </details>
          {api.manage && card.device_id !== device && <div className="flex flex-wrap gap-1">
            {confirm !== card.event_id ? <Button variant="outline" size="sm" disabled={busy} onClick={() => setConfirm(card.event_id)}>
              {card.trusted ? '管理信任' : '核对名片'}</Button>
              : <Button variant="outline" size="sm" disabled={busy} onClick={() => void run(card.trusted
                ? { action: 'forget', subject: card.subject, device_id: card.device_id }
                : { action: 'trust', event_id: card.event_id, fingerprint: card.fingerprint })}>
                {card.trusted ? '停止信任该来源' : '已与对方核对，信任此来源'}</Button>}
            {card.active && card.kind === 'human' && card.subject !== directory?.subject &&
              <Button variant="ghost" size="sm" disabled={busy} onClick={() => void run({ action: 'request_login', subject: card.subject })}>这是我，申请登录</Button>}
          </div>}
          </div>)}
          </details>
        </section>)}
        {api.manage && directory?.members.some(card => card.subject === directory.subject && card.device_id !== device && card.trusted) &&
          <Button variant="outline" disabled={busy || props.busyDraft} onClick={() => void run({ action: 'local_identity' })}>切回本机原身份</Button>}
      </div>}
      {tab === '提到我' && <Inbox {...props}/>}
      {api.manage && tab === '署名' && (directory
        ? <Publish key={directory.subject ?? profile} profile={profile} busy={busy} run={run} current={own}/>
        : <p role="status">请先核对本档案名片。</p>)}
      {api.manage && tab === '登录' && <Login result={result} busy={busy} run={run} busyDraft={props.busyDraft}/>}
  </>;
  if (props.presentation === 'page') return <section className="mx-auto max-w-2xl space-y-3 px-4 py-4" aria-label={`身份与提及 · ${profileName}`}>
    <header className="space-y-1">
      <Button type="button" size="sm" variant="ghost" onClick={props.onClose}>返回管理</Button>
      <h2 className="text-lg font-semibold">身份与提及 · {profileName}</h2>
      <p className="text-xs text-secondary">提及对本档案的获准读者可见，不是私信，也不会自动执行。</p>
    </header>
    {memberContent}
  </section>;
  return <Dialog open onOpenChange={open => {
    if (!open) { dismissed.current = true; props.onClose(); }
  }}>
    <DialogContent className="max-h-[86dvh] min-w-0 overflow-y-auto [scrollbar-width:none]"
      onCloseAutoFocus={event => {
        // Locating a record or leaving the workspace has its own focus destination.
        if (!dismissed.current || !props.onDismissFocus) return;
        event.preventDefault();
        props.onDismissFocus();
      }}>
      <DialogHeader><DialogTitle>身份与提及 · {profileName}</DialogTitle>
        <DialogDescription>提及对本档案的获准读者可见，不是私信，也不会自动执行。</DialogDescription>
      </DialogHeader>
      {memberContent}
    </DialogContent>
  </Dialog>;
}
