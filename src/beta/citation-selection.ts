import type { BetaCitation } from './citation-markers';
import type { BetaMessageReferenceIdentity } from './message-references';

export interface CitationSelection {
  eventId: string;
  text: string;
  before: string;
  after: string;
}

export interface CitationSource extends BetaMessageReferenceIdentity {
  body: string;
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

