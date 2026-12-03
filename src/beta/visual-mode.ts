/** Dev-only deterministic rendering for the Beta visual acceptance run.
 * The flag is read from the real page URL and never enabled in a production
 * build; it changes presentation inputs only, not any durable store. */
export const BETA_VISUAL_NOW_MS = Date.UTC(2025, 11, 2, 2, 5, 0);

let visual = false;

export function isBetaVisualRequested(search: string, development: boolean): boolean {
  return development && new URLSearchParams(search).get('visual') === '1';
}

export function initBetaVisualMode(search: string, development: boolean): boolean {
  visual = isBetaVisualRequested(search, development);
  if (visual && typeof document !== 'undefined') {
    document.documentElement.dataset.betaVisual = 'true';
  }
  return visual;
}

export function isBetaVisualMode(): boolean {
  return visual;
}


/** Fixed wall clock for the journal; the regular path stays on Date.now(). */
export function betaNowMs(): number {
  return visual ? BETA_VISUAL_NOW_MS : Date.now();
}
