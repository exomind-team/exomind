import { describe, expect, it } from 'vitest';
import { formatClipboardBlock, pasteShortcut } from '@/beta/composer-commands';

describe('formatted paste commands', () => {
  it('starts a quote at the insertion point, preserves blank lines and adds two line breaks at draft end', () => {
    expect(formatClipboardBlock('quote', 'first\r\n\r\nlast', { caretAtEnd: true, spacing: 'cursor' }))
      .toBe('> first\n> \n> last\n\n');
  });
  it.each(['quote', 'code'] as const)('starts a %s on its own line without inserting a blank line before it', command => {
    const block = command === 'quote' ? '> text' : '```\ntext\n```';
    for (const previousChar of ['', '\n', '\r', '字']) {
      const prefix = previousChar === '字' ? '\n' : '';
      expect(formatClipboardBlock(command, 'text', { previousChar, caretAtEnd: true, spacing: 'cursor' })).toBe(prefix + block + '\n\n');
      expect(formatClipboardBlock(command, 'text', { previousChar, caretAtEnd: false, spacing: 'cursor' })).toBe(prefix + block + '\n');
      expect(formatClipboardBlock(command, 'text', { previousChar, caretAtEnd: true, spacing: 'none' })).toBe(prefix + block + '\n');
      expect(formatClipboardBlock(command, 'text', { previousChar, caretAtEnd: false, spacing: 'always' })).toBe(prefix + block + '\n\n');
    }
    expect(formatClipboardBlock(command, '', { previousChar: '字', caretAtEnd: true, spacing: 'always' })).toBe('');
  });
  it('keeps only the structural line break after a quote inserted before existing text', () => {
    expect(formatClipboardBlock('quote', 'text', { caretAtEnd: false, spacing: 'cursor' })).toBe('> text\n');
  });
  it('uses a longer fence and only the structural line break when inserted before existing text', () => {
    expect(formatClipboardBlock('code', 'a\n```\nb', { caretAtEnd: false, spacing: 'cursor' }))
      .toBe('````\na\n```\nb\n````\n');
  });
  it('keeps the no-double-line-break preference at the draft end', () => {
    expect(formatClipboardBlock('quote', 'text', { caretAtEnd: true, spacing: 'none' })).toBe('> text\n');
  });
  it('always adds the final blank line, regardless of the caret position', () => {
    expect(formatClipboardBlock('code', 'text', { caretAtEnd: false, spacing: 'always' }))
      .toBe('```\ntext\n```\n\n');
  });
  it('does not create a formatted block from empty clipboard text', () => {
    expect(formatClipboardBlock('code', '', { caretAtEnd: true, spacing: 'cursor' })).toBe('');
  });
  it('does not override ordinary paste or IME composition', () => {
    const key = { code: 'KeyV', ctrlKey: true, metaKey: false, altKey: false, shiftKey: false, isComposing: false };
    expect(pasteShortcut(key)).toBeUndefined();
    expect(pasteShortcut({ ...key, altKey: true })).toBe('quote');
    expect(pasteShortcut({ ...key, altKey: true, shiftKey: true })).toBe('code');
    expect(pasteShortcut({ ...key, altKey: true, isComposing: true })).toBeUndefined();
  });
});
