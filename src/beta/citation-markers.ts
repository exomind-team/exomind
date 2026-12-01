import type { BetaMessageReferenceIdentity } from './message-references';

export type CitationKind = 'reply' | 'annotation';

export interface BetaCitation extends BetaMessageReferenceIdentity {
  kind: CitationKind;
  text: string;
  start: number;
  end: number;
  prefix: string;
  suffix: string;
  comment?: string;
}

export type BetaCitationSegment =
  | { type: 'text'; text: string; start: number; end: number }
  | { type: 'citation'; citation: BetaCitation; raw: string; start: number; end: number };

const URI_PREFIX = 'exomind-citation://v1/';
const embeddedMarker = /\[[^[\]\r\n]*\]\(exomind-citation:\/\//i;
// A UTF-16 unit takes at most nine URI characters. Bound decoding before allocations.
const maxEncodedLength = (4096 * 2 + 8000 * 2 + 32 * 2) * 9 + 256;
const loneSurrogate = /[\uD800-\uDFFF]/u;

function validString(value: string, limit: number, required = true): boolean {
  return typeof value === 'string' && value.length <= limit && (!required || !!value.trim())
    && !loneSurrogate.test(value) && !embeddedMarker.test(value);
}

function validCitation(c: BetaCitation): boolean {
  return validString(c.profileId, 4096) && validString(c.eventId, 4096)
    && validString(c.text, 8000) && validString(c.prefix, 32, false) && validString(c.suffix, 32, false)
    && Number.isSafeInteger(c.start) && c.start >= 0 && Number.isSafeInteger(c.end) && c.end > c.start
    && ((c.kind === 'reply' && c.comment === undefined)
      || (c.kind === 'annotation' && c.comment !== undefined && validString(c.comment, 8000)));
}

// Parentheses are legal in URI paths but delimit Markdown link destinations.
function pathSegment(value: string): string {
  return encodeURIComponent(value).replace(/[()]/g, ch => ch === '(' ? '%28' : '%29');
}

export function serializeBetaCitation(c: BetaCitation): string {
  if (!validCitation(c)) throw new RangeError('引用的正文、批注、来源或位置无效');
  const params = new URLSearchParams({
    kind: c.kind, text: c.text, start: String(c.start), end: String(c.end), prefix: c.prefix, suffix: c.suffix,
  });
  if (c.comment !== undefined) params.set('comment', c.comment);
  const uri = URI_PREFIX + pathSegment(c.profileId) + '/' + pathSegment(c.eventId) + '?' + params.toString();
  return '[' + (c.kind === 'reply' ? '回复' : '批注') + '](' + uri + ')';
}

export function parseBetaCitationMarker(marker: string): BetaCitation | null {
  if (marker.length > maxEncodedLength) return null;
  const match = /^\[[^[\]\r\n]*\]\(exomind-citation:\/\/v1\/([^/?#()\s]+)\/([^/?#()\s]+)\?([^#()[\]\s]+)\)$/u.exec(marker);
  if (!match) return null;

  try {
    const fields = new Map<string, string>();
    for (const pair of match[3].split('&')) {
      const separator = pair.indexOf('=');
      if (separator < 1) return null;
      const name = pair.slice(0, separator);
      if (!['kind', 'text', 'start', 'end', 'prefix', 'suffix', 'comment'].includes(name) || fields.has(name)) return null;
      fields.set(name, decodeURIComponent(pair.slice(separator + 1).replace(/\+/g, ' ')));
    }
    const kind = fields.get('kind');
    const text = fields.get('text');
    const prefix = fields.get('prefix');
    const suffix = fields.get('suffix');
    const start = fields.get('start');
    const end = fields.get('end');
    if ((kind !== 'reply' && kind !== 'annotation') || text === undefined || prefix === undefined
      || suffix === undefined || !start || !end || !/^\d+$/.test(start) || !/^\d+$/.test(end)) return null;
    const c: BetaCitation = {
      kind, profileId: decodeURIComponent(match[1]), eventId: decodeURIComponent(match[2]),
      text, prefix, suffix, start: Number(start), end: Number(end),
    };
    if (fields.has('comment')) c.comment = fields.get('comment');
    return validCitation(c) ? c : null;
  } catch {
    // decodeURIComponent rejects malformed UTF-8 and incomplete percent escapes.
    return null;
  }
}

function escaped(source: string, offset: number): boolean {
  let i = offset;
  while (i > 0 && source[i - 1] === '\\') i--;
  return (offset - i) % 2 === 1;
}

interface Span { start: number; end: number }

// CommonMark inline code closes on the next backtick run of exactly the same length.
// Index once in reverse so an unmatched delimiter cannot swallow subsequent citations.
function inlineCodeSpans(prose: string): Span[] {
  const runs = Array.from(prose.matchAll(/\x60+/g));
  const next = new Map<number, number>();
  const closer: number[] = [];
  for (let i = runs.length - 1; i >= 0; i--) {
    const length = runs[i][0].length;
    closer[i] = next.get(length) ?? -1;
    next.set(length, i);
  }
  const spans: Span[] = [];
  for (let i = 0; i < runs.length; i++) {
    const open = runs[i].index!;
    if (escaped(prose, open)) continue;
    const close = closer[i];
    if (close < 0) continue;
    spans.push({ start: open, end: runs[close].index! + runs[close][0].length });
    i = close;
  }
  return spans;
}

// Scan only prose paragraphs. Fences can appear in quoted blocks and list items.
function proseRanges(body: string): Span[] {
  const result: Span[] = [];
  let fence: { char: string; length: number } | undefined;
  let from = 0;
  let frontmatter = /^(?:\uFEFF)?---[ \t]*\r?\n/.test(body) && /\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/.test(body);
  for (let i = 0; i < body.length;) {
    const newline = body.indexOf('\n', i);
    const end = newline === -1 ? body.length : newline + 1;
    const line = body.slice(i, newline === -1 ? end : newline).replace(/\r$/, '');
    const container = line.replace(/^(?: {0,3}>[ \t]?)+/, '');
    const boundary = /^ {0,3}(?:(?:[-+*]|\d{1,9}[.)])[ \t]+)?(\x60{3,}|~{3,})(.*)$/.exec(container);
    let skip = frontmatter || !!fence || /^\s*$/.test(container);
    if (frontmatter) {
      if (i > 0 && /^(?:---|\.\.\.)[ \t]*$/.test(line)) frontmatter = false;
    } else if (fence) {
      if (boundary && boundary[1][0] === fence.char && boundary[1].length >= fence.length && !boundary[2].trim()) fence = undefined;
    } else if (boundary && (boundary[1][0] === '~' || !boundary[2].includes('\x60'))) {
      fence = { char: boundary[1][0], length: boundary[1].length };
      skip = true;
    } else if (from === i && /^(?: {4}|\t)/.test(container)) {
      skip = true;
    }
    if (skip) {
      if (from < i) result.push({ start: from, end: i });
      from = end;
    }
    i = end;
  }
  if (from < body.length) result.push({ start: from, end: body.length });
  return result;
}

export function parseBetaCitationBody(body: string): BetaCitationSegment[] {
  const segments: BetaCitationSegment[] = [];
  let textStart = 0;
  if (body.includes('exomind-citation://')) {
    for (const range of proseRanges(body)) {
      const prose = body.slice(range.start, range.end);
      const code = inlineCodeSpans(prose);
      let codeIndex = 0;
      const starts = /\[[^[\]\r\n]*\]\(exomind-citation:\/\//g;
      for (let found = starts.exec(prose); found; found = starts.exec(prose)) {
        const index = found.index;
        while (codeIndex < code.length && code[codeIndex].end <= index) codeIndex++;
        if (codeIndex < code.length && index >= code[codeIndex].start) {
          starts.lastIndex = code[codeIndex].end;
          continue;
        }
        if (escaped(prose, index) || (prose[index - 1] === '!' && !escaped(prose, index - 1))) continue;
        let close = starts.lastIndex;
        while (close < prose.length && prose[close] !== ')' && !/\s/.test(prose[close])) close++;
        if (prose[close] !== ')') {
          starts.lastIndex = close;
          continue;
        }
        const end = close + 1;
        const raw = prose.slice(index, end);
        starts.lastIndex = end;
        const citation = parseBetaCitationMarker(raw);
        if (!citation) continue;
        const start = range.start + index;
        if (textStart < start) segments.push({ type: 'text', text: body.slice(textStart, start), start: textStart, end: start });
        textStart = range.start + end;
        segments.push({ type: 'citation', raw, citation, start, end: textStart });
      }
    }
  }
  if (textStart < body.length) segments.push({ type: 'text', text: body.slice(textStart), start: textStart, end: body.length });
  return segments;
}
