export const pasteCommands = {
  plain: { label: '原样粘贴' },
  quote: { label: '粘贴引用' },
  code: { label: '粘贴代码块' },
} as const;

export type PasteCommand = keyof typeof pasteCommands;

type ShortcutEvent = Pick<KeyboardEvent, 'code' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey' | 'isComposing'>;

export function pasteShortcut(event: ShortcutEvent): PasteCommand | undefined {
  if (event.code !== 'KeyV' || event.ctrlKey === event.metaKey || !event.altKey || event.isComposing) return;
  return event.shiftKey ? 'code' : 'quote';
}

export function formatClipboardBlock(command: Exclude<PasteCommand, 'plain'>, text: string): string {
  if (!text) return '';
  const normalized = text.replace(/\r\n?/g, '\n');
  if (command === 'quote') return '\n\n' + normalized.split('\n').map(line => '> ' + line).join('\n') + '\n\n';
  let longest = 2;
  for (const run of normalized.matchAll(/`+/g)) longest = Math.max(longest, run[0].length);
  const fence = '`'.repeat(longest + 1);
  return '\n\n' + fence + '\n' + normalized + '\n' + fence + '\n\n';
}
