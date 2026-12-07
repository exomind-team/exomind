import { useCallback, useEffect, useState } from 'react';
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
  const retry = useCallback(async () => {
    setRetrying(true);
    try {
      await applyBetaMobileDisplayPreference();
      setError('');
    } catch (failure) {
      setError(errorMessage(failure));
      setDismissed(false);
    } finally {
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
