import { useSyncExternalStore } from 'react';

export const BETA_KEYBOARD_SHORTCUTS_STORAGE_KEY = 'exomind:beta:keyboard-shortcuts';
const CHANGE_EVENT = 'exomind:beta:keyboard-shortcuts-changed';

export type BetaKeyboardShortcutAction = 'pasteQuote' | 'pasteCode' | 'quickTimer' | 'pauseTimer' | 'endTimer' | 'voiceDictation';
export interface BetaKeyChord {
  code: string;
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
  meta: boolean;
}
export interface BetaKeyboardShortcuts {
  pasteQuote: BetaKeyChord;
  pasteCode: BetaKeyChord;
  quickTimer: BetaKeyChord;
  pauseTimer: BetaKeyChord;
  endTimer: BetaKeyChord;
  voiceDictation: BetaKeyChord;
  focusComposerWithEnter: boolean;
}

export const DEFAULT_BETA_KEYBOARD_SHORTCUTS: Readonly<BetaKeyboardShortcuts> = {
  pasteQuote: { code: 'KeyV', ctrl: true, alt: true, shift: false, meta: false },
  pasteCode: { code: 'KeyV', ctrl: true, alt: true, shift: true, meta: false },
  quickTimer: { code: 'KeyT', ctrl: true, alt: false, shift: true, meta: false },
  pauseTimer: { code: 'KeyP', ctrl: true, alt: true, shift: false, meta: false },
  endTimer: { code: 'KeyE', ctrl: true, alt: true, shift: true, meta: false },
  voiceDictation: { code: 'KeyM', ctrl: true, alt: true, shift: false, meta: false },
  focusComposerWithEnter: true,
};
const VOICE_DICTATION_FALLBACKS: readonly BetaKeyChord[] = [
  DEFAULT_BETA_KEYBOARD_SHORTCUTS.voiceDictation,
  { code: 'KeyM', ctrl: true, alt: true, shift: true, meta: false },
  { code: 'KeyM', ctrl: true, alt: false, shift: true, meta: false },
  { code: 'Space', ctrl: true, alt: true, shift: false, meta: false },
  { code: 'F8', ctrl: true, alt: true, shift: false, meta: false },
];
let cached: BetaKeyboardShortcuts | undefined;
let cachedRaw: string | null | undefined;

type ShortcutEvent = Pick<KeyboardEvent, 'code' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey' | 'isComposing'>
  & Partial<Pick<KeyboardEvent, 'repeat' | 'getModifierState'>>;

const supportedCodes = /^(?:Key[A-Z]|Digit[0-9]|Numpad[0-9]|Space|Enter|Tab|Escape|Arrow(?:Up|Down|Left|Right)|F(?:[1-9]|1[0-2]))$/;

/** Capture runs before the focused control. Only expanded popups own the
 * entire document: the voice settings also have permanent listboxes. */
export function betaShortcutBlocked(event: KeyboardEvent, options: { ignoreDefaultPrevented?: boolean } = {}): boolean {
  if ((!options.ignoreDefaultPrevented && event.defaultPrevented) || document.hidden) return true;
  if (event.target instanceof Element && event.target.closest(
    '[data-shortcut-capture="true"], [data-quick-exit-capture-active="true"], [role="listbox"]',
  )) return true;
  const layers = document.querySelectorAll(
    '[role="dialog"], [role="alertdialog"], [role="menu"], details.beta-now-menu[open], [role="listbox"][data-state="open"]',
  );
  return Array.from(layers).some(panel => !panel.closest('[hidden], [inert], [aria-hidden="true"], [data-state="closed"]'));
}

function defaultCopy(): BetaKeyboardShortcuts {
  return {
    pasteQuote: { ...DEFAULT_BETA_KEYBOARD_SHORTCUTS.pasteQuote },
    pasteCode: { ...DEFAULT_BETA_KEYBOARD_SHORTCUTS.pasteCode },
    quickTimer: { ...DEFAULT_BETA_KEYBOARD_SHORTCUTS.quickTimer },
    pauseTimer: { ...DEFAULT_BETA_KEYBOARD_SHORTCUTS.pauseTimer },
    endTimer: { ...DEFAULT_BETA_KEYBOARD_SHORTCUTS.endTimer },
    voiceDictation: { ...DEFAULT_BETA_KEYBOARD_SHORTCUTS.voiceDictation },
    focusComposerWithEnter: DEFAULT_BETA_KEYBOARD_SHORTCUTS.focusComposerWithEnter,
  };
}

function validChord(value: unknown): value is BetaKeyChord {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return typeof record.code === 'string' && supportedCodes.test(record.code)
    && typeof record.ctrl === 'boolean' && typeof record.alt === 'boolean'
    && typeof record.shift === 'boolean' && typeof record.meta === 'boolean'
    && (record.ctrl || record.alt || record.shift || record.meta);
}

function voiceModifier(chord: BetaKeyChord): boolean {
  return chord.ctrl || chord.alt || chord.meta;
}

function sameChord(left: BetaKeyChord, right: BetaKeyChord): boolean {
  return left.code === right.code && left.ctrl === right.ctrl && left.alt === right.alt
    && left.shift === right.shift && left.meta === right.meta;
}

function normalize(value: unknown): BetaKeyboardShortcuts {
  const defaults = defaultCopy();
  if (!value || typeof value !== 'object' || Array.isArray(value)) return defaults;
  const record = value as Record<string, unknown>;
  const legacy = {
    pasteQuote: validChord(record.pasteQuote) ? record.pasteQuote : defaults.pasteQuote,
    pasteCode: validChord(record.pasteCode) ? record.pasteCode : defaults.pasteCode,
    quickTimer: validChord(record.quickTimer) ? record.quickTimer : defaults.quickTimer,
    pauseTimer: validChord(record.pauseTimer) ? record.pauseTimer : defaults.pauseTimer,
    endTimer: validChord(record.endTimer) ? record.endTimer : defaults.endTimer,
  };
  const occupied = Object.values(legacy);
  const requestedVoice = validChord(record.voiceDictation) && voiceModifier(record.voiceDictation)
    ? record.voiceDictation : undefined;
  const voiceDictation = requestedVoice && !occupied.some(chord => sameChord(chord, requestedVoice))
    ? requestedVoice
    : VOICE_DICTATION_FALLBACKS.find(candidate => !occupied.some(chord => sameChord(chord, candidate)))
      ?? defaults.voiceDictation;
  const next = {
    ...legacy,
    voiceDictation,
    focusComposerWithEnter: typeof record.focusComposerWithEnter === 'boolean'
      ? record.focusComposerWithEnter : defaults.focusComposerWithEnter,
  };
  const chords = [next.pasteQuote, next.pasteCode, next.quickTimer, next.pauseTimer, next.endTimer, next.voiceDictation];
  if (chords.some((chord, index) => chords.some((other, otherIndex) => index !== otherIndex && sameChord(chord, other)))) return defaults;
  return next;
}

function read(): BetaKeyboardShortcuts {
  try {
    if (typeof window === 'undefined') return defaultCopy();
    const raw = localStorage.getItem(BETA_KEYBOARD_SHORTCUTS_STORAGE_KEY);
    return raw ? normalize(JSON.parse(raw) as unknown) : defaultCopy();
  } catch {
    return defaultCopy();
  }
}

function notify(): void {
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

function persist(next: BetaKeyboardShortcuts): void {
  if (typeof window === 'undefined') throw new Error('当前环境无法保存键盘快捷键');
  cachedRaw = JSON.stringify(next);
  localStorage.setItem(BETA_KEYBOARD_SHORTCUTS_STORAGE_KEY, cachedRaw);
  cached = next;
  notify();
}

export function getBetaKeyboardShortcuts(): BetaKeyboardShortcuts {
  let raw: string | null = null;
  try { raw = typeof window === 'undefined' ? null : localStorage.getItem(BETA_KEYBOARD_SHORTCUTS_STORAGE_KEY); } catch {}
  if (raw !== cachedRaw || !cached) { cachedRaw = raw; cached = read(); }
  return cached;
}

export function setBetaKeyboardShortcut(action: BetaKeyboardShortcutAction, chord: BetaKeyChord): void {
  if (!validChord(chord)) throw new Error('请选择包含 Ctrl、Alt、Shift 或 Command 的有效按键组合');
  if ((action === 'pasteQuote' || action === 'pasteCode') && !chord.alt && !chord.shift) {
    throw new Error('粘贴格式快捷键还需包含 Alt 或 Shift，以保留普通粘贴');
  }
  if (action === 'voiceDictation' && !voiceModifier(chord)) {
    throw new Error('语音转写快捷键还需包含 Ctrl、Alt 或 Command');
  }
  const next = read();
  if ((action !== 'pasteQuote' && sameChord(next.pasteQuote, chord))
      || (action !== 'pasteCode' && sameChord(next.pasteCode, chord))
      || (action !== 'quickTimer' && sameChord(next.quickTimer, chord))
      || (action !== 'pauseTimer' && sameChord(next.pauseTimer, chord))
      || (action !== 'endTimer' && sameChord(next.endTimer, chord))
      || (action !== 'voiceDictation' && sameChord(next.voiceDictation, chord))) {
    throw new Error('这个组合键已分配给其他操作');
  }
  next[action] = { ...chord };
  persist(next);
}

export function setBetaComposerEnterFocus(enabled: boolean): void {
  const next = read();
  next.focusComposerWithEnter = enabled;
  persist(next);
}

export function captureBetaKeyChord(event: ShortcutEvent): BetaKeyChord | null {
  if (event.isComposing || event.repeat || event.getModifierState?.('AltGraph') || !supportedCodes.test(event.code)) return null;
  if (!event.ctrlKey && !event.altKey && !event.shiftKey && !event.metaKey) return null;
  return { code: event.code, ctrl: event.ctrlKey, alt: event.altKey, shift: event.shiftKey, meta: event.metaKey };
}

export function matchesBetaKeyChord(event: ShortcutEvent, chord: BetaKeyChord): boolean {
  return !event.isComposing && !event.repeat && !event.getModifierState?.('AltGraph')
    && event.code === chord.code && event.ctrlKey === chord.ctrl && event.altKey === chord.alt
    && event.shiftKey === chord.shift && event.metaKey === chord.meta;
}

export function formatBetaKeyChord(chord: BetaKeyChord): string {
  const modifiers = [chord.ctrl ? 'Ctrl' : '', chord.alt ? 'Alt' : '', chord.shift ? 'Shift' : '', chord.meta ? 'Command' : '']
    .filter(Boolean);
  const key = chord.code.startsWith('Key') ? chord.code.slice(3)
    : chord.code.startsWith('Digit') ? chord.code.slice(5)
      : chord.code === 'Space' ? 'Space'
        : chord.code.startsWith('Arrow') ? chord.code.slice(5)
          : chord.code;
  return [...modifiers, key].join('+');
}

function subscribe(listener: () => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === BETA_KEYBOARD_SHORTCUTS_STORAGE_KEY) { cached = undefined; listener(); }
  };
  window.addEventListener(CHANGE_EVENT, listener);
  window.addEventListener('storage', onStorage);
  return () => {
    window.removeEventListener(CHANGE_EVENT, listener);
    window.removeEventListener('storage', onStorage);
  };
}

export function useBetaKeyboardShortcuts(): BetaKeyboardShortcuts {
  return useSyncExternalStore(subscribe, getBetaKeyboardShortcuts, () => defaultCopy());
}
