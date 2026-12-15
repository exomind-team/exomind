import { useEffect, useState } from 'react';
import type { BetaPeersClient } from './peers-client';
import { getBetaLowPower, subscribeBetaDisplayPreference } from './preferences';

export function useSyncActivity(peers: BetaPeersClient | null) {
  const [failure, setFailure] = useState(false);
  useEffect(() => {
    if (!peers?.activity) return;
    const report = peers.activity;
    let active = true;
    let previous = '';
    let chain = Promise.resolve();
    function publish() {
      const background = document.hidden;
      const lowPower = getBetaLowPower();
      const key = JSON.stringify([background, lowPower]);
      if (key === previous) return;
      previous = key;
      chain = chain.then(async () => {
        if (!active) return;
        try {
          await report(background, lowPower);
          if (active) setFailure(false);
        } catch {
          if (active && previous === key) {
            previous = '';
            setFailure(true);
          }
        }
      });
    }
    publish();
    const unsubscribe = subscribeBetaDisplayPreference(publish);
    document.addEventListener('visibilitychange', publish);
    window.addEventListener('pageshow', publish);
    return () => {
      active = false;
      unsubscribe();
      document.removeEventListener('visibilitychange', publish);
      window.removeEventListener('pageshow', publish);
    };
  }, [peers]);
  return failure;
}
