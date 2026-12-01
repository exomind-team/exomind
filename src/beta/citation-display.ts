import { useSyncExternalStore } from 'react';

export type CitationDisplayMode = 'inline' | 'below' | 'compact';
const key = 'exomind:beta:citation-display';
export function getCitationMode(): CitationDisplayMode {
  try { const value = localStorage.getItem(key); if (value === 'below' || value === 'compact') return value; } catch { /* Use the inline default. */ }
  return 'inline';
}
export function setCitationMode(value: string) {
  if (value !== 'inline' && value !== 'below' && value !== 'compact') throw new Error('请选择有效的引用呈现方式');
  localStorage.setItem(key, value);
  window.dispatchEvent(new Event(key));
}
export function subscribeCitationMode(listener: (mode: CitationDisplayMode) => void) {
  const notify = () => listener(getCitationMode());
  const onStorage = (event: StorageEvent) => { if (event.key === key || event.key === null) notify(); };
  window.addEventListener(key, notify);
  window.addEventListener('storage', onStorage);
  return () => { window.removeEventListener(key, notify); window.removeEventListener('storage', onStorage); };
}
export function useCitationMode() { return useSyncExternalStore(subscribeCitationMode, getCitationMode, () => 'inline' as const); }

