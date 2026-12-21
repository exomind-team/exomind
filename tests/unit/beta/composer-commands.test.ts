import { describe, expect, it } from 'vitest';
import { formatClipboardBlock, pasteShortcut } from '@/beta/composer-commands';

describe('formatted paste commands', () => {
  it('quotes every line, preserves blank lines and separates the surrounding draft', () => {
    expect(formatClipboardBlock('quote', 'first\r\n\r\nlast')).toBe('\n\n> first\n> \n> last\n\n');
  });
  it('uses a longer fence than the pasted Markdown', () => {
    expect(formatClipboardBlock('code', 'a\n```\nb')).toBe('\n\n````\na\n```\nb\n````\n\n');
    expect(formatClipboardBlock('code', '')).toBe('');
  });
  it('does not override ordinary paste or IME composition', () => {
    const key = { code: 'KeyV', ctrlKey: true, metaKey: false, altKey: false, shiftKey: false, isComposing: false };
    expect(pasteShortcut(key)).toBeUndefined();
    expect(pasteShortcut({ ...key, altKey: true })).toBe('quote');
    expect(pasteShortcut({ ...key, altKey: true, shiftKey: true })).toBe('code');
    expect(pasteShortcut({ ...key, altKey: true, isComposing: true })).toBeUndefined();
  });
});
