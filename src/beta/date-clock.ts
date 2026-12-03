import { useEffect, useState } from 'react';
import { betaNowMs } from './visual-mode';

/** Date omission depends on wall time, including waking across midnight. */
export function useBetaNow(active = true): number {
  const [now, setNow] = useState(betaNowMs);
  useEffect(() => {
    if (!active) return;
    let timer: ReturnType<typeof setTimeout>;
    function refresh() {
      clearTimeout(timer);
      const current = betaNowMs(); setNow(current);
      timer = setTimeout(refresh, 60_000 - (current % 60_000));
    }
    function visible() { if (!document.hidden) refresh(); }
    refresh();
    window.addEventListener('focus', refresh); window.addEventListener('pageshow', refresh);
    document.addEventListener('visibilitychange', visible);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('focus', refresh); window.removeEventListener('pageshow', refresh);
      document.removeEventListener('visibilitychange', visible);
    };
  }, [active]);
  return now;
}
