import { act, fireEvent } from '@testing-library/react';

function selectionOf(editor: HTMLElement): Selection {
  const selection = editor.ownerDocument.getSelection();
  if (!selection) throw new Error('A DOM selection is required');
  return selection;
}

function installRange(editor: HTMLElement, range: Range) {
  const selection = selectionOf(editor);
  selection.removeAllRanges();
  selection.addRange(range);
}

/** Simulate selecting the entire editor and entering replacement text. jsdom
 * dispatches input events but leaves the default contenteditable edit to us. */
export function editComposer(editor: HTMLElement, value: string) {
  if (editor.getAttribute('contenteditable') !== 'true') throw new Error('Expected an editable composer');
  act(() => editor.focus());
  const doc = editor.ownerDocument;
  const range = doc.createRange();
  range.selectNodeContents(editor);
  installRange(editor, range);
  const inputType = value ? 'insertText' : 'deleteContentBackward';
  const init = { bubbles: true, inputType, data: value || null };
  if (!fireEvent(editor, new InputEvent('beforeinput', { ...init, cancelable: true }))) return;
  range.deleteContents();
  if (value) {
    const text = doc.createTextNode(value);
    range.insertNode(text);
    range.setStartAfter(text);
  }
  range.collapse(true);
  installRange(editor, range);
  fireEvent(editor, new InputEvent('input', init));
}

// Read the projected DOM independently of the component's serializer. Chip
// labels and the final caret placeholder occupy no characters in the draft.
function rangeText(range: Range): string {
  const fragment = range.cloneContents();
  for (const chip of fragment.querySelectorAll('[data-beta-citation-marker]')) {
    chip.replaceWith(chip.getAttribute('data-beta-citation-marker')!);
  }
  for (const br of fragment.querySelectorAll('br')) {
    br.replaceWith(br.hasAttribute('data-beta-editor-tail') ? '' : '\n');
  }
  return fragment.textContent ?? '';
}

export function readComposer(editor: HTMLElement): string {
  if (!editor.hasAttribute('contenteditable')) throw new Error('Expected a contenteditable composer');
  const range = editor.ownerDocument.createRange();
  range.selectNodeContents(editor);
  return rangeText(range);
}

/** UTF-16 offsets refer to the raw draft. Chips are atomic, and the caret
 * cannot be placed in their labels or in the middle of a serialized marker. */
export function selectComposer(editor: HTMLElement, start: number, end = start) {
  function point(offset: number): [Node, number] {
    let remaining = offset;
    if (remaining < 0) throw new RangeError('Negative composer offset');
    for (const [index, child] of Array.from(editor.childNodes).entries()) {
      if (child.nodeType === Node.TEXT_NODE) {
        const length = child.textContent!.length;
        if (remaining <= length) return [child, remaining];
        remaining -= length;
      } else {
        if (remaining === 0) return [editor, index];
        const range = editor.ownerDocument.createRange();
        range.selectNode(child);
        remaining -= rangeText(range).length;
        if (remaining < 0) throw new RangeError('Offset is inside an atomic composer child');
      }
    }
    if (remaining === 0) return [editor, editor.childNodes.length];
    throw new RangeError('Composer offset exceeds text length');
  }
  const range = editor.ownerDocument.createRange();
  range.setStart(...point(start));
  range.setEnd(...point(end));
  installRange(editor, range);
}

export function readComposerSelection(editor: HTMLElement): { start: number; end: number } {
  const selection = selectionOf(editor);
  if (!selection.rangeCount) throw new Error('Expected a selected composer range');
  const range = selection.getRangeAt(0);
  if (!editor.contains(range.commonAncestorContainer)) throw new Error('Selection is outside the composer');
  const prefix = editor.ownerDocument.createRange();
  prefix.selectNodeContents(editor);
  prefix.setEnd(range.startContainer, range.startOffset);
  const start = rangeText(prefix).length;
  prefix.setEnd(range.endContainer, range.endOffset);
  return { start, end: rangeText(prefix).length };
}
