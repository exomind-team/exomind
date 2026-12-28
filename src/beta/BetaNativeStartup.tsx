import { useEffect, useState, type ReactNode } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { Button } from '@/components/ui/button';

const STARTUP_BUDGET_MS = 30_000;
const SLOW_PROBE_MS = 3_000;
const MAX_RETRY_DELAY_MS = 1_000;
const waiting = {
  checking: '正在等待本机资料服务启动',
  starting: '本机资料服务仍未就绪，正在等待',
  retrying: '本机检查暂时失败，正在自动重试',
  silent: '上次检查未收到回应，正在重新检查',
  origin: '正在重新核对窗口来源',
};
const timeout = `前台等待已达 ${STARTUP_BUDGET_MS / 1000} 秒，`;
const failures = {
  starting: timeout + '本机资料服务仍未就绪。',
  silent: timeout + '检查未收到回应。',
  retrying: timeout + '本机检查未能完成。',
  origin: '窗口来源未通过核验。',
  invalid: '本机服务的回应格式异常。',
};
type Phase = 'waiting' | 'ready' | 'stopped' | 'occupied' | 'unavailable' | keyof typeof failures;

/** Only the read-only readiness command may be retried. No workspace or display
 * preference is allowed through until the current visible check returns true. */
function checkStartup(finish: (phase: Phase) => void, progress: (step: keyof typeof waiting, seconds: number) => void) {
  let active = true;
  let generation = 0;
  let pending = 0;
  let replacedSlowProbe = false;
  let retriedOrigin = false;
  let delay = 250;
  let step: keyof typeof waiting = 'checking';
  let spent = 0;
  let visibleSince: number | null = null;
  let next: ReturnType<typeof setTimeout> | undefined;
  let deadline: ReturnType<typeof setTimeout> | undefined;
  let clock: ReturnType<typeof setInterval> | undefined;

  const elapsed = () => spent + (visibleSince === null ? 0 : performance.now() - visibleSince);
  const update = () => progress(step, Math.floor(elapsed() / 1000));
  function pause() {
    ++generation;
    spent = elapsed();
    visibleSince = null;
    clearInterval(clock);
    clearTimeout(next);
    clearTimeout(deadline);
  }
  function dispose() {
    active = false;
    pause();
    document.removeEventListener('visibilitychange', visibility);
  }
  function done(phase: Phase) {
    dispose();
    finish(phase);
  }
  function timedOut() {
    if (!active || visibleSince === null) return;
    done(step === 'checking' ? 'silent' : step);
  }
  function current(id: number) {
    if (!active || visibleSince === null || generation !== id || document.hidden) return false;
    if (elapsed() < STARTUP_BUDGET_MS) return true;
    timedOut();
    return false;
  }
  async function probe() {
    if (!current(generation)) return;
    // Tauri invoke cannot be cancelled. A lost callback gets one replacement;
    // repeated foreground transitions must not accumulate abandoned requests.
    if (pending >= 2) {
      next = setTimeout(probe, MAX_RETRY_DELAY_MS);
      return;
    }
    const id = ++generation;
    pending++;
    if (!replacedSlowProbe && pending === 1) {
      next = setTimeout(() => {
        if (!current(id)) return;
        replacedSlowProbe = true;
        step = 'silent';
        update();
        void probe();
      }, SLOW_PROBE_MS);
    }
    try {
      const ready = await invoke<unknown>('beta_native_ready');
      if (!current(id)) return;
      if (ready === true) return done('ready');
      if (ready !== false) return done('invalid');
      step = 'starting';
    } catch (error) {
      if (!current(id)) return;
      // Native uses the same refusal for an unavailable window URL and an
      // untrusted URL. Recheck once with the same guard; never infer approval.
      if (error && typeof error === 'object' && 'code' in error) {
        if (error.code === 'root_in_use') return done('occupied');
        if (error.code === 'startup_failed') return done('unavailable');
      }
      if (error && typeof error === 'object' && 'code' in error && error.code === 'forbidden') {
        if (retriedOrigin) return done('origin');
        retriedOrigin = true;
        step = 'origin';
      } else step = 'retrying';
    } finally { pending--; }
    clearTimeout(next);
    update();
    next = setTimeout(probe, delay);
    delay = Math.min(delay * 2, MAX_RETRY_DELAY_MS);
  }
  function visibility() {
    if (!active) return;
    if (document.hidden) { pause(); return; }
    if (visibleSince !== null) return;
    visibleSince = performance.now();
    step = 'checking';
    update();
    clock = setInterval(update, 1000);
    deadline = setTimeout(timedOut, STARTUP_BUDGET_MS - spent);
    void probe();
  }
  document.addEventListener('visibilitychange', visibility);
  // Let StrictMode discard its first effect before issuing native IPC.
  void Promise.resolve().then(visibility);
  return dispose;
}

export function BetaNativeStartup({ children, bypass = false }: { children: ReactNode; bypass?: boolean }) {
  const [phase, setPhase] = useState<Phase>(() =>
    !bypass && isTauri() ? 'waiting' : 'ready');
  const [status, setStatus] = useState(waiting.checking);

  useEffect(() => {
    if (phase !== 'waiting') return;
    return checkStartup(setPhase, (step, seconds) => setStatus(`${waiting[step]} · ${seconds} 秒`));
  }, [phase]);

  const [restartFailed, setRestartFailed] = useState(false);
  if (phase === 'ready') return <>{children}</>;
  if (phase === 'occupied' || phase === 'unavailable') {
    return <main className="grid h-full place-items-center overflow-y-auto bg-page px-6 dark:bg-page-dark">
      <div className="max-w-sm space-y-4">
        <img src="/icons/32x32.png" alt="外心" width={32} height={32}/>
        <h1 role="alert" className="text-xl font-semibold">{phase === 'occupied' ? '已有外心正在使用这份资料' : '暂时无法打开本机资料'}</h1>
        <p className="text-sm leading-6 text-secondary">{phase === 'occupied'
          ? '原窗口可能还在启动，或使用了旧版本。可从系统托盘回到原窗口，或在原窗口退出后重新打开。'
          : '已保留原有资料。请检查资料目录的访问权限，或保留启动日志以便排查。'}</p>
        <div className="flex gap-2"><Button onClick={() => void invoke('beta_retry_startup').catch(() => setRestartFailed(true))}>重新打开</Button>
          <Button variant="outline" onClick={() => void invoke('beta_close_startup').catch(() => setRestartFailed(true))}>关闭此窗口</Button></div>
        {restartFailed && <p role="status">操作未确认，请关闭此窗口后重新打开外心。</p>}
      </div>
    </main>;
  }
  return <main className="flex h-full flex-col items-center justify-center gap-3 bg-page px-6 text-center dark:bg-page-dark">
    {phase === 'waiting' ? <>
      <p role="status">{status}</p>
      <Button variant="outline" onClick={() => setPhase('stopped')}>停止等待</Button>
    </> : <>
      <p role="alert">{phase === 'stopped' ? '已停止等待。' : `未能确认本机服务已就绪。${failures[phase]}`}重新检查会保留现有档案和配对。</p>
      <Button onClick={() => { setStatus(waiting.checking); setPhase('waiting'); }}>重新检查</Button>
    </>}
  </main>;
}
