import { parseBetaCitationBody, type BetaCitation } from './citation-markers';
import { extractBetaMessageReferences, type BetaMessageReferenceIdentity, type BetaMessageReferenceSource } from './message-references';

export interface CitationSelection {
  eventId: string;
  text: string;
  before: string;
  after: string;
}

export interface CitationSource extends BetaMessageReferenceIdentity {
  body: string;
}

export function attachmentCitationMetadata(originals: readonly { file_name: string }[]): string {
  const names = originals.map(original => original.file_name.trim()).filter(Boolean);
  return names.length ? `附件名：${names.join('、')}` : `附件数：${originals.length}`;
}

export function replyCitation({ profileId, eventId, text, label, metadata }: BetaMessageReferenceSource): BetaCitation {
  const excluded = extractBetaMessageReferences(text).map(reference => reference.isQuoteLine
    ? { start: reference.lineStart, end: reference.lineEnd }
    : { start: reference.start, end: reference.end });
  for (const part of parseBetaCitationBody(text)) {
    if (part.type === 'citation') excluded.push({ start: part.start, end: part.end });
  }
  excluded.sort((left, right) => left.start - right.start);
  let from = 0;
  for (const range of [...excluded, { start: text.length, end: text.length }]) {
    const fragment = text.slice(from, range.start);
    if (fragment.trim()) {
      const start = from + fragment.length - fragment.trimStart().length;
      const excerpt = fragment.trim().slice(0, 8000).replace(/[\uD800-\uDBFF]$/u, '');
      return { profileId, eventId, kind: 'reply', text: excerpt, start, end: start + excerpt.length, prefix: '', suffix: '' };
    }
    from = Math.max(from, range.end);
  }
  const snapshot = (metadata || label || '仅含引用的记录').slice(0, 8000).replace(/[\uD800-\uDBFF]$/u, '');
  return citationFromSource({ profileId, eventId, body: snapshot }, 0, snapshot.length);
}

export function currentCitationSelection(workspace: HTMLElement): CitationSelection | null {
  const selection = workspace.ownerDocument.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return null;
  const range = selection.getRangeAt(0);
  const nearest = (node: Node) => (node instanceof Element ? node : node.parentElement)?.closest<HTMLElement>('[data-citation-source]');
  const region = nearest(range.startContainer);
  if (!region || region !== nearest(range.endContainer) || !workspace.contains(region)) return null;
  const before = range.cloneRange();
  before.selectNodeContents(region);
  before.setEnd(range.startContainer, range.startOffset);
  const after = range.cloneRange();
  after.selectNodeContents(region);
  after.setStart(range.endContainer, range.endOffset);
  const text = range.toString();
  return text.trim() ? { eventId: region.dataset.citationSource!, text, before: before.toString(), after: after.toString() } : null;
}

/** Match rendered text back to the stored UTF-16 string. Repeated text must
 * have a unique contextual match; ambiguous selections require source selection. */
export function selectionOffsets(body: string, selection: CitationSelection): [number, number] | null {
  const { text, before, after } = selection;
  if (!text.trim() || text.length > 8000) return null;
  if (before + text + after === body) return [before.length, before.length + text.length];
  let best = -1, bestScore = -1;
  for (let start = body.indexOf(text); start >= 0; start = body.indexOf(text, start + 1)) {
    let left = 0, right = 0;
    while (left < 32 && left < start && left < before.length &&
      body[start - 1 - left] === before[before.length - 1 - left]) left++;
    const end = start + text.length;
    while (right < 32 && end + right < body.length && right < after.length &&
      body[end + right] === after[right]) right++;
    const score = left + right;
    if (score > bestScore) { best = start; bestScore = score; }
    else if (score === bestScore) best = -1;
  }
  return best < 0 ? null : [best, best + text.length];
}

export function citationFromSource(source: CitationSource, start: number, end: number, comment?: string): BetaCitation {
  const { profileId, eventId, body } = source;
  const prefix = body.slice(Math.max(0, start - 32), start).replace(/^[\uDC00-\uDFFF]/u, '');
  const suffix = body.slice(end, end + 32).replace(/[\uD800-\uDBFF]$/u, '');
  return { profileId, eventId, kind: comment === undefined ? 'reply' : 'annotation',
    text: body.slice(start, end), start, end, prefix, suffix, ...(comment === undefined ? {} : { comment }) };
}

