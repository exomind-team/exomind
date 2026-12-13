import { useEffect, useState, type ReactNode } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { Button } from '@/components/ui/button';

export function BetaNativeStartup({ children, bypass = false }: { children: ReactNode; bypass?: boolean }) {
  const [phase, setPhase] = useState<'waiting' | 'failed' | 'ready'>(() =>
    !bypass && isTauri() && /android/i.test(navigator.userAgent) ? 'waiting' : 'ready');
  const [elapsed, setElapsed] = useState(0);

  useEffect(() => {
    if (phase !== 'waiting') return;
    let active = true;
    let nextCheck: ReturnType<typeof setTimeout> | undefined;
    const started = performance.now();
    const finish = (result: 'ready' | 'failed') => {
      if (!active) return;
      active = false;
      setPhase(result);
    };
    const check = async () => {
      if (!active) return;
      try {
        const ready = await invoke<boolean>('beta_native_ready');
        if (ready === true) finish('ready');
        else if (active) nextCheck = setTimeout(check, 250);
      } catch {
        finish('failed');
      }
    };
    const clock = setInterval(() => setElapsed(Math.floor((performance.now() - started) / 1000)), 1000);
    const deadline = setTimeout(() => finish('failed'), 30_000);
    void check();
    return () => {
      active = false;
      clearInterval(clock);
      clearTimeout(deadline);
      clearTimeout(nextCheck);
    };
  }, [phase]);

  if (phase === 'ready') return <>{children}</>;
  return <main className="flex h-full flex-col items-center justify-center gap-3 bg-page px-6 text-center dark:bg-page-dark">
    {phase === 'waiting' ? <>
      <p role="status">正在等待本机资料服务启动 · {elapsed} 秒</p>
      <Button variant="outline" onClick={() => setPhase('failed')}>停止等待</Button>
    </> : <>
      <p role="alert">未能确认本机服务已就绪。重新检查会保留现有档案和配对。</p>
      <Button onClick={() => { setElapsed(0); setPhase('waiting'); }}>重新检查</Button>
    </>}
  </main>;
}
