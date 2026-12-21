import { parseBetaCitationBody, type BetaCitation } from './citation-markers';

export interface DraftSelection { start: number; end: number }
type SourceLabel = (citation: BetaCitation) => string | undefined;

const chipAttribute = 'data-beta-citation-marker';
const tailAttribute = 'data-beta-editor-tail';
const blockTags = new Set(['DIV', 'P', 'LI']);

function isBlock(node: Node | null): boolean {
  return node instanceof Element && blockTags.has(node.tagName);
}

/** A chip occupies exactly the UTF-16 length of its original marker. Its DOM
 * descendants (including the remove button) never contribute draft text. */
export function inspectEditor(root: HTMLElement) {
  const parts: string[] = [];
  const starts = new WeakMap<Node, number>();
  const boundaries = new WeakMap<Node, number[]>();
  const leaves: Array<{ node: Node; start: number; end: number }> = [];
  let length = 0;
  function append(value: string) {
    parts.push(value);
    length += value.length;
  }
  function visit(node: Node) {
    const start = length;
    starts.set(node, start);
    if (node instanceof Element && node.hasAttribute('data-dictation-preview')) {
      return;
    } else if (node.nodeType === Node.TEXT_NODE) {
      append(node.textContent ?? '');
    } else if (node instanceof Element && node.hasAttribute(chipAttribute)) {
      append(node.getAttribute(chipAttribute)!);
    } else if (node instanceof Element && node.tagName === 'BR') {
      const emptyBlock = isBlock(node.parentNode) && node.parentNode?.childNodes.length === 1;
      if (!node.hasAttribute(tailAttribute) && !emptyBlock) append('\n');
    } else {
      const offsets = [length];
      for (const child of Array.from(node.childNodes)) {
        if (child.previousSibling && (isBlock(child) || isBlock(child.previousSibling))) append('\n');
        visit(child);
        offsets.push(length);
      }
      boundaries.set(node, offsets);
      return;
    }
    leaves.push({ node, start, end: length });
  }
  visit(root);
  function offset(node: Node, index: number): number {
    if (!starts.has(node)) {
      const chip = node.parentElement?.closest('[' + chipAttribute + ']');
      return chip && starts.has(chip) ? starts.get(chip)! : length;
    }
    if (node.nodeType === Node.TEXT_NODE) return starts.get(node)! + index;
    const offsets = boundaries.get(node);
    return offsets?.[Math.min(index, offsets.length - 1)] ?? starts.get(node)!;
  }
  function point(index: number, endBias: boolean): [Node, number] {
    const pos = Math.max(0, Math.min(length, index));
    for (const leaf of leaves) {
      if (pos > leaf.end) continue;
      if (leaf.node.nodeType === Node.TEXT_NODE) {
        return [leaf.node, Math.max(0, pos - leaf.start)];
      }
      // Browsers cannot put a caret inside contenteditable=false. Normalize
      // caller-supplied interior offsets to the appropriate edge.
      const parent = leaf.node.parentNode!;
      const childIndex = Array.prototype.indexOf.call(parent.childNodes, leaf.node);
      const after = leaf.end > leaf.start && (pos === leaf.end || (pos > leaf.start && endBias));
      return [parent, childIndex + Number(after)];
    }
    return [root, root.childNodes.length];
  }
  return { text: parts.join(''), offset, point };
}

export function readDraftSelection(root: HTMLElement, inspected?: ReturnType<typeof inspectEditor>): DraftSelection | null {
  const selection = root.ownerDocument.getSelection();
  if (!selection?.rangeCount) return null;
  const range = selection.getRangeAt(0);
  if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) return null;
  const model = inspected ?? inspectEditor(root);
  return {
    start: model.offset(range.startContainer, range.startOffset),
    end: model.offset(range.endContainer, range.endOffset),
  };
}

export function applyDraftSelection(root: HTMLElement, selection: DraftSelection) {
  const model = inspectEditor(root);
  const range = root.ownerDocument.createRange();
  range.setStart(...model.point(selection.start, false));
  if (selection.start === selection.end) range.collapse(true);
  else range.setEnd(...model.point(selection.end, true));
  const browserSelection = root.ownerDocument.getSelection();
  browserSelection?.removeAllRanges();
  browserSelection?.addRange(range);
}

function summarize(text: string, max: number): string {
  const chars = Array.from(text.replace(/\s+/gu, ' ').trim());
  return chars.length <= max ? chars.join('') : chars.slice(0, max).join('') + '…';
}

function makeChip(doc: Document, citation: BetaCitation, raw: string, source: string) {
  const chip = doc.createElement('span');
  chip.className = 'beta-citation-chip';
  chip.contentEditable = 'false';
  chip.setAttribute(chipAttribute, raw);
  chip.dataset.kind = citation.kind;
  const isReply = citation.kind === 'reply';
  const kind = isReply ? '回复' : '批注';
  const icon = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
  icon.setAttribute('viewBox', '0 0 24 24');
  icon.setAttribute('aria-hidden', 'true');
  const path = doc.createElementNS(icon.namespaceURI, 'path');
  path.setAttribute('d', isReply ? 'M9 6 3 12l6 6M3 12h11c4 0 6 2 7 6' : 'm14 5 5 5M4 20l5-1L21 7l-4-4L5 15z');
  icon.append(path);
  const label = doc.createElement('span');
  label.className = 'beta-citation-chip-label';
  label.textContent = kind + ' · ' + source + ' · ' + summarize(citation.text, 24)
    + (isReply ? '' : ' · ' + summarize(citation.comment ?? '', 24));
  const remove = doc.createElement('button');
  remove.type = 'button';
  remove.dataset.removeCitation = '';
  remove.setAttribute('aria-label', '移除' + kind + '：' + summarize(citation.text, 20));
  remove.textContent = '×';
  chip.append(icon, label, remove);
  return chip;
}

/** Reuse the live DOM while it already represents the model, in particular
 * for ordinary typing. IME callers defer all projection until compositionend. */
export function projectDraft(root: HTMLElement, body: string, sourceLabel?: SourceLabel): boolean {
  const parts = parseBetaCitationBody(body);
  const children = root.childNodes;
  const tail = root.lastChild;
  const labels = parts.map(p => p.type === 'citation'
    ? summarize(sourceLabel?.(p.citation) || (p.citation.profileId + '/' + p.citation.eventId), 30)
    : '');
  const same = children.length === parts.length + 1
    && tail instanceof Element && tail.hasAttribute(tailAttribute)
    && parts.every((p, i) => {
      const node = children[i];
      return p.type === 'text'
        ? node.nodeType === Node.TEXT_NODE && node.textContent === p.text
        : node instanceof HTMLElement && node.getAttribute(chipAttribute) === p.raw && node.dataset.source === labels[i];
    });
  if (same) return false;
  const doc = root.ownerDocument;
  const fragment = doc.createDocumentFragment();
  parts.forEach((part, i) => {
    if (part.type === 'text') fragment.append(doc.createTextNode(part.text));
    else {
      const chip = makeChip(doc, part.citation, part.raw, labels[i]);
      chip.dataset.source = labels[i];
      fragment.append(chip);
    }
  });
  // A final visual break keeps the insertion point after an atomic last chip
  // and after a trailing newline. It contributes zero characters.
  const end = doc.createElement('br');
  end.setAttribute(tailAttribute, '');
  fragment.append(end);
  root.replaceChildren(fragment);
  return true;
}

export function chipRange(root: HTMLElement, target: Element): DraftSelection | null {
  const chip = target.closest('[' + chipAttribute + ']');
  if (!chip || !root.contains(chip)) return null;
  const model = inspectEditor(root);
  const start = model.offset(chip, 0);
  return { start, end: start + chip.getAttribute(chipAttribute)!.length };
}
