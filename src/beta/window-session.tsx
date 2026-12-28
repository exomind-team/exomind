import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { Button } from '@/components/ui/button';
import { BetaWindowLogin, identityName } from './BetaWindowLogin';
import { useBetaThemePresentation } from './preferences';
import type { BetaClient, BetaProfile } from './client';
import type { ProfileSwitchGuardGate } from './profile-switch-guard';

interface Login { profile: string; subject: string; name: string | null; local: boolean }
interface Active { id: string; binding: string; primary: boolean; login: Login | null }
export interface WindowView {
  revision: number; number: number; active: Active | null; sessions: [number, Active][];
  waiting: string | null; notice: string | null; release: string | null; taking: boolean;
}
export type WindowAction = { kind: 'wait' | 'replace' | 'focus'; id: string }
  | { kind: 'cancel' | 'release' | 'dismiss' | 'new' }
  | { kind: 'login'; profile: string; subject: string }
  | { kind: 'announce'; profile: string }
  | { kind: 'finish'; ticket: string; ready: boolean };

interface WindowSession {
  active: Active;
  number: number;
  action: (action: WindowAction) => Promise<void>;
  guard: { current: (() => Promise<void>) | null };
  editing: { current: boolean };
}
const Context = createContext<WindowSession | null>(null);
export const useWindowSession = () => useContext(Context);
export const windowAction = (action: WindowAction) => invoke<void>('beta_window_action', { action });

// Only present tools that use the admitted human session. Primary-only services
// (credentials, tray, pairing, external exports) are not mounted in this view.
export function independentClient(client: BetaClient, login: Login): BetaClient {
  const members = client.members;
  return {
    status: client.status,
    async profiles() {
      const profiles = await invoke<BetaProfile[]>('beta_window_profiles');
      return profiles.filter(profile => profile.profile_id === login.profile);
    },
    async provisionProfile() { throw new Error('请在主窗口创建档案'); },
    serviceScope: client.serviceScope, capture: client.capture, receipt: client.receipt,
    eventsPage: client.eventsPage, timeblocks: client.timeblocks, timelinePage: client.timelinePage,
    timelineEvent: client.timelineEvent, timelinePeriodPage: client.timelinePeriodPage,
    recordOrganization: client.recordOrganization, correctionSource: client.correctionSource,
    members: members && { directory: members.directory, verified: members.verified, mentions: members.mentions },
  };
}

export function useWindowRelease(gate: ProfileSwitchGuardGate, busy: boolean) {
  const session = useWindowSession();
  const guard = session?.guard;
  useLayoutEffect(() => {
    if (!guard) return;
    guard.current = async () => {
      const flush = gate.current;
      if (!flush || busy) throw new Error('尚未就绪');
      await flush();
      if (flush !== gate.current) throw new Error('会话已切换');
    };
    return () => { guard.current = null; };
  }, [gate, guard, busy]);
}

export function BetaWindowGate({ children }: { children: ReactNode }) {
  useBetaThemePresentation();
  const [view, setView] = useState<WindowView>();
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const guard = useRef<(() => Promise<void>) | null>(null);
  const editing = useRef(false);
  const inFlight = useRef(false);
  const sequence = useRef(0);
  const lastTicket = useRef<string>();
  const refresh = useCallback(async () => {
    const id = ++sequence.current;
    const timeout = setTimeout(() => { if (id === sequence.current) setProblem('窗口状态尚未确认，请重新读取。'); }, 8000);
    try {
      const fresh = await invoke<WindowView>('beta_window_state');
      if (id === sequence.current) {
        setView(previous => !previous || previous.revision <= fresh.revision ? fresh : previous);
      }
    } catch { if (id === sequence.current) setProblem('窗口状态读取失败，请重试。'); }
    finally { clearTimeout(timeout); }
  }, []);
  useEffect(() => {
    let live = true;
    let stop: (() => void) | undefined;
    const recheck = () => { if (live) void refresh(); };
    void listen('beta-window-changed', recheck).then(unlisten => {
      if (!live) { unlisten(); return; }
      stop = unlisten;
      recheck();
    }, () => { if (live) setProblem('无法订阅窗口变化，请重新打开此窗口。'); });
    recheck();
    window.addEventListener('focus', recheck);
    return () => { live = false; ++sequence.current; stop?.(); window.removeEventListener('focus', recheck); };
  }, [refresh]);
  const action = useCallback(async (command: WindowAction) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true); setProblem('');
    try { await windowAction(command); }
    catch (error) {
      const code = error && typeof error === 'object' && 'code' in error ? error.code : '';
      setProblem(code === 'already_open' ? '该身份已在另一窗口使用。可返回已有登录，等待或替换窗口。'
        : code === 'already_waiting' ? '另一个窗口正在等待该会话。请选择其他登录。'
        : '未能确认这次操作，请核对当前窗口和身份后重试。');
    } finally { inFlight.current = false; setBusy(false); void refresh(); }
  }, [refresh]);
  const session = useMemo(() => view?.active ? { active: view.active, number: view.number, action, guard, editing } : null, [view, action]);
  const ticket = view?.release;
  useLayoutEffect(() => {
    if (!ticket || lastTicket.current === ticket) return;
    lastTicket.current = ticket;
    void (async () => {
      const flush = guard.current;
      let ready = false;
      try {
        // The record drawer stays mounted under a hidden backdrop. The inert
        // handoff shield, unlike that backdrop, does not mean an editor closed.
        const canRelease = () => !editing.current && !Array.from(document.querySelectorAll('[role="dialog"], [role="alertdialog"]'))
          .some(panel => !panel.closest('[hidden], [aria-hidden="true"], [data-state="closed"]'));
        if (flush && canRelease()) {
          await flush();
          ready = flush === guard.current && canRelease();
        }
      } catch { /* Explicit negative acknowledgement; keep the original editor mounted. */ }
      try { await windowAction({ kind: 'finish', ticket, ready }); }
      catch { setProblem('交接结果待确认，请核对两个窗口。'); }
      void refresh();
    })();
  }, [ticket, refresh]);
  const notice = problem || view?.notice;
  return <div className="flex h-full min-h-0 flex-col bg-page dark:bg-page-dark">
    {notice && <div className="flex shrink-0 items-center justify-center gap-2 px-4 py-2 text-sm" role="alert">{notice}
      <Button size="sm" variant="outline" onClick={() => { setProblem(''); if (view?.notice) void action({ kind: 'dismiss' }); else void refresh(); }}>重新核对</Button></div>}
    {!view ? !problem && <p role="status" className="m-auto">正在核对本机登录…</p>
      : !session ? <BetaWindowLogin view={view} action={action} busy={busy || view.taking}/>
        : <Context.Provider value={session} key={session.active.binding}>
          {!session.active.primary && session.active.login && <div className="flex shrink-0 items-center gap-2 border-b border-border-page px-4 py-2 text-sm">
            <span className="min-w-0 flex-1 truncate">窗口 {view.number} · {identityName(session.active.login)} · {session.active.login.subject.slice(0, 8)}</span>
            <Button size="sm" variant="outline" disabled={busy || !!ticket} onClick={() => void action({ kind: 'release' })}>退出本窗口登录</Button>
          </div>}
          <div className="min-h-0 flex-1" ref={node => { if (node) node.inert = !!ticket; }}>{children}</div>
          {ticket && <div role="status" className="fixed inset-0 z-[100] grid place-items-center bg-page/95 dark:bg-page-dark/95">正在暂存并交接…</div>}
        </Context.Provider>}
  </div>;
}
