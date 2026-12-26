import type { BetaKeyChord } from './keyboard-shortcuts';

export const pasteCommands = {
  plain: { label: '原样粘贴' },
  quote: { label: '粘贴引用' },
  code: { label: '粘贴代码块' },
} as const;

export type PasteCommand = keyof typeof pasteCommands;
export type PasteBlockSpacing = 'cursor' | 'none' | 'always';

type ShortcutEvent = Pick<KeyboardEvent, 'code' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey' | 'isComposing'>;

export function pasteShortcut(event: ShortcutEvent, shortcuts?: {
  pasteQuote: BetaKeyChord;
  pasteCode: BetaKeyChord;
}): PasteCommand | undefined {
  if (event.isComposing) return;
  const quote = shortcuts?.pasteQuote ?? { code: 'KeyV', ctrl: true, alt: true, shift: false, meta: false };
  const code = shortcuts?.pasteCode ?? { code: 'KeyV', ctrl: true, alt: true, shift: true, meta: false };
  const matches = (chord: typeof quote) => event.code === chord.code && event.ctrlKey === chord.ctrl
    && event.altKey === chord.alt && event.shiftKey === chord.shift && event.metaKey === chord.meta;
  if (matches(code)) return 'code';
  if (matches(quote)) return 'quote';
  return undefined;
}

export function formatClipboardBlock(command: Exclude<PasteCommand, 'plain'>, text: string, options: {
  previousChar?: string;
  caretAtEnd: boolean;
  spacing: PasteBlockSpacing;
}): string {
  if (!text) return '';
  const normalized = text.replace(/\r\n?/g, '\n');
  // The Markdown marker needs its own line, not a blank line before it.
  const prefix = options.previousChar && !/[\r\n]/.test(options.previousChar) ? '\n' : '';
  const addBlankLine = options.spacing === 'always' || options.spacing === 'cursor' && options.caretAtEnd;
  const suffix = addBlankLine ? '\n\n' : '\n';
  if (command === 'quote') return prefix + normalized.split('\n').map(line => '> ' + line).join('\n') + suffix;
  let longest = 2;
  for (const run of normalized.matchAll(/`+/g)) longest = Math.max(longest, run[0].length);
  const fence = '`'.repeat(longest + 1);
  return prefix + fence + '\n' + normalized + '\n' + fence + suffix;
}
