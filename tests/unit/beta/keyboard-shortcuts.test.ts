import { describe, expect, it, beforeEach } from 'vitest';
import {
  captureBetaKeyChord,
  formatBetaKeyChord,
  matchesBetaKeyChord,
  betaShortcutBlocked,
  setBetaKeyboardShortcut,
  getBetaKeyboardShortcuts,
  BETA_KEYBOARD_SHORTCUTS_STORAGE_KEY,
} from '@/beta/keyboard-shortcuts';

describe('Beta keyboard shortcut capture', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('exposes a distinct configurable voice transcription shortcut', () => {
    const shortcuts = getBetaKeyboardShortcuts() as unknown as Record<string, unknown>;
    expect(shortcuts.voiceDictation).toEqual({ code: 'KeyM', ctrl: true, alt: true, shift: false, meta: false });
  });

  it('preserves legacy shortcut assignments when the new voice default is already occupied', () => {
    localStorage.setItem(BETA_KEYBOARD_SHORTCUTS_STORAGE_KEY, JSON.stringify({
      pasteQuote: { code: 'KeyV', ctrl: true, alt: true, shift: false, meta: false },
      pasteCode: { code: 'KeyV', ctrl: true, alt: true, shift: true, meta: false },
      quickTimer: { code: 'KeyT', ctrl: true, alt: false, shift: true, meta: false },
      pauseTimer: { code: 'KeyM', ctrl: true, alt: true, shift: false, meta: false },
      endTimer: { code: 'KeyE', ctrl: true, alt: true, shift: true, meta: false },
      focusComposerWithEnter: true,
    }));
    const shortcuts = getBetaKeyboardShortcuts();
    expect(shortcuts.pauseTimer).toEqual({ code: 'KeyM', ctrl: true, alt: true, shift: false, meta: false });
    expect(shortcuts.voiceDictation).not.toEqual(shortcuts.pauseTimer);
  });

  it('allows the owned voice toggle to bypass editor default prevention', () => {
    const event = new KeyboardEvent('keydown', { code: 'KeyM', ctrlKey: true, altKey: true, cancelable: true });
    event.preventDefault();
    expect(betaShortcutBlocked(event)).toBe(true);
    expect(betaShortcutBlocked(event, { ignoreDefaultPrevented: true })).toBe(false);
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

  it('rejects a voice shortcut that would steal Shift typing', () => {
    expect(() => setBetaKeyboardShortcut('voiceDictation', {
      code: 'KeyM', ctrl: false, alt: false, shift: true, meta: false,
    })).toThrow('语音转写快捷键还需包含 Ctrl、Alt 或 Command');
  });

  it('does not restore a Shift-only voice binding saved by a previous build', () => {
    localStorage.setItem(BETA_KEYBOARD_SHORTCUTS_STORAGE_KEY, JSON.stringify({
      voiceDictation: { code: 'KeyT', ctrl: false, alt: false, shift: true, meta: false },
      focusComposerWithEnter: false,
    }));
    const shortcuts = getBetaKeyboardShortcuts();
    expect(formatBetaKeyChord(shortcuts.voiceDictation)).toBe('Ctrl+Alt+M');
    expect(shortcuts.focusComposerWithEnter).toBe(false);
  });

  it('accepts a custom voice chord with a non-typing modifier', () => {
    setBetaKeyboardShortcut('voiceDictation', { code: 'KeyM', ctrl: true, alt: false, shift: true, meta: false });
    expect(getBetaKeyboardShortcuts().voiceDictation).toEqual({
      code: 'KeyM', ctrl: true, alt: false, shift: true, meta: false,
    });
  });
});
