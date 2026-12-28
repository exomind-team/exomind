import React from 'react';
import ReactDOM from 'react-dom/client';
import { isTauri } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { BetaDesktopVoice, BetaVoiceLauncher } from './beta/BetaDesktopVoice';
import { BetaApp } from './beta/BetaApp';
import { BetaNativeStartup } from './beta/BetaNativeStartup';
import { BetaWindowGate, useWindowSession } from './beta/window-session';
import { BetaDisplayWarning } from './beta/BetaDisplayWarning';
import { useMobileDisplayWarning } from './beta/use-mobile-display-warning';
import { initializeBetaUuid } from './beta/initialization';
import { errorMessage } from './beta/drafts';
import { isBetaMockProfileRequested } from './beta/dev-mock-mode';
import { BETA_VISUAL_NOW_MS, initBetaVisualMode } from './beta/visual-mode';
import { initQuickExitShortcutRuntime } from './services/quick-exit-shortcut-runtime';
import type { BetaMockProfile } from './beta/dev-mock-profile';
import './index.css';
import './beta/beta-ui.css';
import './beta/beta-now.css';

document.documentElement.classList.add('beta-ui');
const visualMode = initBetaVisualMode(window.location.search, import.meta.env.DEV);
const mockMode = isBetaMockProfileRequested(window.location.search, import.meta.env.DEV) || visualMode;
const audibleDemo = visualMode && new URLSearchParams(location.search).get('mockDeadline') === 'audio';
const AudibleDeadlineDemo = React.lazy(() => import('./beta/BetaMockDeadlineDemo').then(module => ({ default: module.BetaMockDeadlineDemo })));

function BetaEntry() {
  const [mockError, setMockError] = React.useState('');
  const [mockProfile, setMockProfile] = React.useState<BetaMockProfile | null>(null);
  const demoStartedAt = React.useRef<number>();
  const display = useMobileDisplayWarning(!mockMode);
  const primary = useWindowSession()?.active.primary ?? true;
  React.useEffect(() => {
    if (primary && !mockMode) void initQuickExitShortcutRuntime({
      exitCommand: 'beta_request_exit', bindingSource: 'persisted-settings',
    });
  }, [primary]);
  React.useEffect(() => {
    if (!mockMode) return;
    let active = true;
    void import('./beta/dev-mock-profile').then(({ createBetaMockProfile }) => {
      if (!active) return;
      const deadlineScenario = visualMode && new URLSearchParams(window.location.search).get('mockDeadline') === '1';
      const startedAt = performance.now();
      demoStartedAt.current = undefined;
      setMockProfile(createBetaMockProfile(visualMode ? {
        visual: true,
        now: () => BETA_VISUAL_NOW_MS + Math.floor(audibleDemo
          ? demoStartedAt.current === undefined ? 0 : performance.now() - demoStartedAt.current
          : deadlineScenario ? performance.now() - startedAt : 0),
        visualDeadlineDurationMs: audibleDemo ? 15_000 : deadlineScenario ? 10_000 : undefined,
      } : undefined));
    }).catch(error => { if (active) setMockError(errorMessage(error)); });
    return () => { active = false; };
  }, []);

  if (mockMode && !mockProfile) {
    return <div className="flex h-full items-center justify-center p-5" role={mockError ? 'alert' : 'status'}>
      {mockError || '正在准备内存测试档案…'}
    </div>;
  }

  return <div className="flex h-full flex-col">
    {!mockMode && primary && <BetaVoiceLauncher/>}
    {display.visible && <BetaDisplayWarning error={display.error} retrying={display.retrying}
      onRetry={() => { void display.retry(); }} onDismiss={display.dismiss} />}
    {!visualMode && mockMode && mockProfile && <div className="flex shrink-0 items-center gap-3 border-b border-border-page bg-page px-4 py-2 text-xs text-secondary dark:bg-page-dark" data-testid="beta-mock-profile-banner">
      <p role="status" className="min-w-0 flex-1">内存测试档案：事件、附件和时间块只存在于本页面；刷新或重置后恢复为合成样本。</p>
      <button type="button" className="rounded-md border border-border-page px-2 py-1" data-testid="beta-mock-profile-reset"
        onClick={() => { void import('./beta/dev-mock-profile').then(({ createBetaMockProfile }) => setMockProfile(createBetaMockProfile(visualMode ? { visual: true, now: () => BETA_VISUAL_NOW_MS } : undefined))); }}>
        重置测试档案
      </button>
    </div>}
    {audibleDemo && mockProfile && <React.Suspense fallback={null}>
      <AudibleDeadlineDemo profile={mockProfile} startClock={() => { demoStartedAt.current = performance.now(); }}/>
    </React.Suspense>}
    <div className="min-h-0 flex-1"><BetaApp key={mockProfile?.instanceId ?? 'live'} client={mockProfile?.client}
      sourceStore={mockProfile?.sourceStore} intentJournal={mockProfile?.intentJournal}
      peers={mockProfile?.peers} handoffs={mockProfile?.handoffs} shareHandoffs={mockProfile?.shareHandoffs}/></div>
  </div>;
}
const root = ReactDOM.createRoot(document.getElementById('root')!);
try {
  const voiceWindow = isTauri() && getCurrentWindow().label === 'beta-voice';
  if (!mockMode) initializeBetaUuid();
  const desktop = isTauri() && !mockMode && !/Android|iPhone|iPad/i.test(navigator.userAgent);
  root.render(<React.StrictMode>{voiceWindow ? <BetaDesktopVoice/> :
    <BetaNativeStartup bypass={mockMode}>{desktop
      ? <BetaWindowGate><BetaEntry/></BetaWindowGate> : <BetaEntry/>}</BetaNativeStartup>}</React.StrictMode>);
} catch (failure) {
  root.render(<main className="flex h-full items-center justify-center bg-page p-5 dark:bg-page-dark"><p role="alert" className="text-destructive">{errorMessage(failure)}</p></main>);
}
