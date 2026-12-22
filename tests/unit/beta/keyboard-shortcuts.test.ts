import { describe, expect, it, beforeEach } from 'vitest';
import {
  captureBetaKeyChord,
  formatBetaKeyChord,
  matchesBetaKeyChord,
  setBetaKeyboardShortcut,
  getBetaKeyboardShortcuts,
  BETA_KEYBOARD_SHORTCUTS_STORAGE_KEY,
} from '@/beta/keyboard-shortcuts';

describe('Beta keyboard shortcut capture', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('captures Alt plus a letter without requiring Ctrl', () => {
    const chord = captureBetaKeyChord({
      code: 'KeyE', key: 'e', ctrlKey: false, altKey: true, shiftKey: false, metaKey: false,
      isComposing: false, repeat: false, getModifierState: () => false,
    });
    expect(chord).toEqual({ code: 'KeyE', ctrl: false, alt: true, shift: false, meta: false });
    expect(formatBetaKeyChord(chord!)).toBe('Alt+E');
  });

  it('rejects an unmodified key and AltGraph', () => {
    expect(captureBetaKeyChord({
      code: 'KeyE', key: 'e', ctrlKey: false, altKey: false, shiftKey: false, metaKey: false,
      isComposing: false, repeat: false, getModifierState: () => false,
    })).toBeNull();
    expect(captureBetaKeyChord({
      code: 'KeyE', key: 'e', ctrlKey: false, altKey: true, shiftKey: false, metaKey: false,
      isComposing: false, repeat: false, getModifierState: name => name === 'AltGraph',
    })).toBeNull();
  });

  it('persists Alt+E and matches only the exact modifier set', () => {
    setBetaKeyboardShortcut('pauseTimer', { code: 'KeyE', ctrl: false, alt: true, shift: false, meta: false });
    const binding = getBetaKeyboardShortcuts().pauseTimer;
    expect(localStorage.getItem(BETA_KEYBOARD_SHORTCUTS_STORAGE_KEY)).toContain('"alt":true');
    expect(matchesBetaKeyChord({
      code: 'KeyE', ctrlKey: false, altKey: true, shiftKey: false, metaKey: false,
      isComposing: false, repeat: false, getModifierState: () => false,
    }, binding)).toBe(true);
    expect(matchesBetaKeyChord({
      code: 'KeyE', ctrlKey: true, altKey: true, shiftKey: false, metaKey: false,
      isComposing: false, repeat: false, getModifierState: () => false,
    }, binding)).toBe(false);
  });
});
