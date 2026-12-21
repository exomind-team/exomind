import { useSyncExternalStore } from 'react';

export type BetaHomeMode = 'workbench' | 'activity' | 'focus' | 'tasks';

const MODE_KEY = 'exomind:beta:home-mode';
const QUIET_KEY = 'exomind:beta:home-quiet';
const MODE_EVENT = 'exomind:beta:home-mode-changed';
const QUIET_EVENT = 'exomind:beta:home-quiet-changed';

function readMode(): BetaHomeMode {
  try {
    const value = localStorage.getItem(MODE_KEY);
    if (value === 'activity' || value === 'focus' || value === 'workbench' || value === 'tasks') return value;
  } catch { /* Device-local presentation only. */ }
  return 'workbench';
}

function readQuiet(): boolean {
  try { return localStorage.getItem(QUIET_KEY) === 'true'; } catch { return false; }
}

function subscribeMode(listener: () => void): () => void {
  const storage = (event: StorageEvent) => { if (!event.key || event.key === MODE_KEY) listener(); };
  window.addEventListener(MODE_EVENT, listener);
  window.addEventListener('storage', storage);
  return () => { window.removeEventListener(MODE_EVENT, listener); window.removeEventListener('storage', storage); };
}

function subscribeQuiet(listener: () => void): () => void {
  const storage = (event: StorageEvent) => { if (!event.key || event.key === QUIET_KEY) listener(); };
  window.addEventListener(QUIET_EVENT, listener);
  window.addEventListener('storage', storage);
  return () => { window.removeEventListener(QUIET_EVENT, listener); window.removeEventListener('storage', storage); };
}

export function setBetaHomeMode(mode: BetaHomeMode): void {
  try { localStorage.setItem(MODE_KEY, mode); } catch { /* Keep the in-memory view usable. */ }
  window.dispatchEvent(new Event(MODE_EVENT));
}

export function setBetaHomeQuiet(quiet: boolean): void {
  try { localStorage.setItem(QUIET_KEY, String(quiet)); } catch { /* Keep the in-memory view usable. */ }
  window.dispatchEvent(new Event(QUIET_EVENT));
}

export function useBetaHomeMode(): [BetaHomeMode, (mode: BetaHomeMode) => void] {
  const mode = useSyncExternalStore(subscribeMode, readMode, () => 'workbench' as BetaHomeMode);
  return [mode, setBetaHomeMode];
}

export function useBetaHomeQuiet(): [boolean, (quiet: boolean) => void] {
  const quiet = useSyncExternalStore(subscribeQuiet, readQuiet, () => false);
  return [quiet, setBetaHomeQuiet];
}
