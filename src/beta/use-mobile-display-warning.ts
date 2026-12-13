import { useCallback, useEffect, useRef, useState } from 'react';
import { applyBetaMobileDisplayPreference } from './initialization';
import { errorMessage } from './drafts';

/** Startup display preference is one best-effort native call. A failure must
 * stay recoverable: the banner offers an explicit retry instead of freezing
 * the first error for the lifetime of the page. Dismissal is view-only and
 * never claims the preference was applied. */
export function useMobileDisplayWarning(enabled: boolean) {
  const [error, setError] = useState('');
  const [retrying, setRetrying] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const applying = useRef(false);
  const retry = useCallback(async () => {
    if (applying.current) return;
    applying.current = true;
    setRetrying(true);
    try {
      await applyBetaMobileDisplayPreference();
      setError('');
    } catch (failure) {
      const detail = errorMessage(failure);
      setError(detail.includes('Android fullscreen update timed out')
        ? '系统栏暂未应答，可以继续使用档案，稍后重试。' : detail);
      setDismissed(false);
    } finally {
      applying.current = false;
      setRetrying(false);
    }
  }, []);
  useEffect(() => { if (enabled) void retry(); }, [enabled, retry]);
  return {
    error,
    retrying,
    visible: !!error && !dismissed,
    retry,
    dismiss: () => setDismissed(true),
  };
}
