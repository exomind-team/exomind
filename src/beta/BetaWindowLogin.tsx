import { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { ArrowLeft, ArrowRight, ArrowRightLeft, Check, ChevronRight, Folder, Hourglass, Monitor, Plus, UserRound } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { isComposingKey } from '@/ui/app/components/dialog-submit-shortcuts';
import { betaBrandLabel } from './app-identity';
import type { BetaProfile } from './client';
import { betaProfileLabels } from './profile-display';
import type { WindowAction, WindowView } from './window-session';

type Identity = { subject: string; name: string | null; local: boolean };
export function identityName(identity: Identity) {
  return identity.name || (identity.local ? '本机默认身份' : '已登录身份');
}

function useOptions<T>(command: string, profile?: string) {
  const [result, setResult] = useState<{ items?: T[]; failed?: boolean }>({});
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let current = true;
    setResult({});
    const timeout = setTimeout(() => { current = false; setResult({ failed: true }); }, 10_000);
    void invoke<T[]>(command, profile ? { profileId: profile } : undefined).then(items => {
      if (current) setResult({ items });
    }, () => { if (current) setResult({ failed: true }); }).finally(() => clearTimeout(timeout));
    return () => { current = false; clearTimeout(timeout); };
  }, [command, profile, attempt]);
  return { ...result, retry: () => setAttempt(value => value + 1) };
}

type Props = { view: WindowView; action: (action: WindowAction) => Promise<void>; busy?: boolean };
function IdentityStep({ profile, view, action, busy }: Props & { profile: string }) {
  const { items, failed, retry } = useOptions<Identity>('beta_window_identities', profile);
  const [selected, setSelected] = useState<string>();
  const occupant = (subject: string) => view.sessions.find(([, s]) => s.login?.profile === profile && s.login.subject === subject)?.[0];
  if (failed) return <div role="alert">未能核对本机身份。<Button variant="outline" onClick={retry}>重试</Button></div>;
  if (!items) return <p role="status">正在核对本机身份…</p>;
  const available = items.some(i => !occupant(i.subject));
  const chosen = items.find(i => i.subject === selected && !occupant(i.subject));
  return <>
    <div className="space-y-2" role="group" aria-label="可用身份">
      {items.map(identity => {
        const number = occupant(identity.subject);
        const name = identityName(identity);
        return <Button type="button" key={identity.subject} variant="outline" aria-pressed={identity.subject === selected}
          className="h-auto min-h-16 w-full justify-start gap-3 whitespace-normal rounded-xl px-4 py-3 text-left aria-pressed:border-primary aria-pressed:bg-secondary/50"
          disabled={busy || !!number} onClick={() => setSelected(identity.subject)}>
          <UserRound size={18} aria-hidden/><span className="min-w-0 flex-1 break-all">{name}
            <span className="block text-xs font-normal text-secondary">{identity.subject.slice(0, 8)} · {number ? `已在窗口 ${number} 登录` : identity.local ? '本机原身份' : '已在本机核验'}</span>
          </span>{identity.subject === selected && <Check size={17} aria-hidden/>}
        </Button>;
      })}
    </div>
    {!available && <p role="status" className="text-sm text-secondary">没有其他可用身份。可以换个档案，或在主窗口的「管理 → 跨端登录」核验另一身份后刷新。</p>}
    <div className="flex flex-wrap justify-end gap-2">
      <Button variant="ghost" onClick={() => { setSelected(undefined); retry(); }} disabled={busy}>刷新身份</Button>
      <Button disabled={busy || !chosen} onClick={() => chosen && void action({ kind: 'login', profile, subject: chosen.subject })}>登录此窗口<ArrowRight size={16}/></Button>
    </div>
  </>;
}

export function BetaWindowLogin({ view, action, busy }: Props) {
  const { items: profiles, failed, retry } = useOptions<BetaProfile>('beta_window_profiles');
  const [step, setStep] = useState<'sessions' | 'profiles' | 'identities'>('sessions');
  const [profile, setProfile] = useState('');
  const [target, setTarget] = useState('');
  const [confirm, setConfirm] = useState('');
  const heading = useRef<HTMLHeadingElement>(null);
  const labels = betaProfileLabels(profiles ?? []);
  const label = (id: string) => labels.get(id)?.text ?? `档案 ${id.slice(0, 8)}`;
  const requested = view.waiting || confirm || target;
  const [number, active] = (requested ? view.sessions.find(([, s]) => s.id === requested) : view.sessions[0]) ?? [];
  const restoring = view.sessions.some(([, s]) => s.primary && !s.login);
  const login = active?.login;
  const waiting = !!view.waiting;
  const replacing = !!active && confirm === active.id;
  function back() {
    setConfirm('');
    setStep(step === 'identities' ? 'profiles' : 'sessions');
  }
  useEffect(() => { heading.current?.focus({ preventScroll: true }); }, [step, replacing]);
  return <main className="flex min-h-0 flex-1 flex-col overflow-y-auto bg-page text-foreground dark:bg-page-dark [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" aria-label="窗口登录"
    onKeyDown={e => { if (!busy && e.key === 'Escape' && !isComposingKey(e.nativeEvent)) back(); }}>
    <header className="flex items-center justify-between gap-4 px-5 py-5 text-xs text-secondary sm:px-8">
      <div className="flex items-center gap-2"><img src="/icons/32x32.png" alt="" width={24} height={24}/>{betaBrandLabel}</div>
      <span>窗口 {view.number}</span>
    </header>
    <div className="mx-auto my-auto w-full max-w-[488px] space-y-5 px-5 pb-12 pt-4 sm:px-8">
      {step !== 'sessions' && <Button variant="ghost" className="-ml-3 gap-2 text-secondary" disabled={busy} onClick={back}>
        <ArrowLeft size={16}/>{step === 'identities' ? '返回选择档案' : '返回已有登录'}</Button>}
      <div className="space-y-2"><h1 ref={heading} tabIndex={-1} className="text-2xl font-semibold tracking-tight outline-none">
        {step === 'profiles' ? '选择档案' : step === 'identities' ? '选择身份' : replacing ? '替换这个窗口？' : waiting ? '正在等待登录' : '已有窗口登录'}
      </h1>
      <p className="break-words text-sm leading-6 text-secondary">{step === 'profiles' ? '只打开本机已有的档案，不改变其他窗口。'
        : step === 'identities' ? `${label(profile)} · 记录会以所选身份署名。`
        : replacing ? '暂存原窗口的草稿后，在这里继续。原窗口将退出这个会话，转为等待。'
        : waiting ? `窗口 ${number} 关闭并完成暂存后，这里会自动接上。` : '可以接续原会话，也可以用另一个身份同时记录。'}</p></div>
      {failed && <div role="alert">档案列表未能读取。<Button variant="outline" onClick={retry}>重试</Button></div>}
      {step === 'sessions' && <>
        {view.sessions.length > 1 && !waiting && !replacing && <div role="group" aria-label="选择已有窗口" className="flex flex-wrap gap-1">
          {view.sessions.map(([n, s]) => <Button size="sm" key={s.id} disabled={busy} aria-pressed={active?.id === s.id} variant={active?.id === s.id ? 'secondary' : 'ghost'} onClick={() => { setConfirm(''); setTarget(s.id); }}>窗口 {n}</Button>)}
        </div>}
        {restoring && <p role="status" className="text-sm text-secondary">请等主窗口恢复登录，或先在主窗口创建或选择档案。</p>}
        {requested && !active && <p role="alert" className="text-sm">原会话已变化，请重新选择。<Button variant="ghost" onClick={() => { setConfirm(''); setTarget(''); }}>重新选择</Button></p>}
        {active && <div className="space-y-4 rounded-2xl border border-border-card bg-surface p-5 shadow-sm">
          <div className="flex items-center gap-3"><span className="grid size-11 shrink-0 place-items-center rounded-full bg-secondary text-lg font-semibold">{login ? Array.from(identityName(login))[0] : <Monitor size={19}/>}</span>
            <div className="min-w-0 flex-1"><div className="break-all font-medium">{login ? identityName(login) : '尚未选择档案'}</div>
              <p className="mt-0.5 break-all text-xs text-secondary">{login && `${label(login.profile)} · `}窗口 {number}{login && ` · ${login.subject.slice(0, 8)}`}</p></div>
            <Button variant="ghost" size="sm" disabled={busy} onClick={() => void action({ kind: 'focus', id: active.id })}>查看原窗</Button>
          </div>
          <div className="flex flex-wrap gap-2">
            {replacing ? <><Button className="flex-1" variant="outline" disabled={busy} onClick={back}>返回</Button>
              <Button className="flex-1" disabled={busy} onClick={() => { setConfirm(''); void action({ kind: 'replace', id: active.id }); }}>确认替换</Button></>
              : <><Button className="flex-1 gap-2" variant={waiting ? 'secondary' : 'default'} aria-pressed={waiting} disabled={busy || !login}
                onClick={() => void action(waiting ? { kind: 'cancel' } : { kind: 'wait', id: active.id })}>
                <Hourglass aria-hidden size={16}/>{waiting ? '取消等待' : '等待登录'}</Button>
              <Button className="flex-1 gap-2" variant="outline" disabled={busy || !login} onClick={() => setConfirm(active.id)}><ArrowRightLeft aria-hidden size={16}/>替换窗口</Button></>}
          </div>
        </div>}
        {!replacing && <Button variant="outline" className="min-h-12 w-full justify-between rounded-xl px-4" disabled={busy || waiting || restoring} onClick={() => setStep('profiles')}>
          <Plus aria-hidden size={17}/>进入新的登录<ChevronRight aria-hidden size={16}/></Button>}
      </>}
      {step === 'profiles' && <div className="space-y-2">
        {!profiles && !failed && <p role="status">正在读取档案…</p>}
        {profiles?.length === 0 && <p role="status">请先在主窗口创建或加入档案。</p>}
        {profiles?.map(p => <Button key={p.profile_id} variant="outline" className="h-auto min-h-14 w-full justify-start gap-3 whitespace-normal rounded-xl px-4 text-left" disabled={busy}
          onClick={() => { setProfile(p.profile_id); setStep('identities'); }}><Folder size={17} aria-hidden/><span className="min-w-0 flex-1 break-all">{label(p.profile_id)}</span><ChevronRight size={16} aria-hidden/></Button>)}
        {!!profiles && <Button variant="ghost" disabled={busy} onClick={retry}>刷新档案</Button>}
      </div>}
      {step === 'identities' && <IdentityStep key={profile} profile={profile} view={view} action={action} busy={busy}/>}
      {view.taking && <p role="status" className="text-sm">正在等原窗口确认草稿已暂存…</p>}
    </div>
  </main>;
}
