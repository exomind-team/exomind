import { describe, expect, it } from 'vitest';
import {
  parseBetaCitationBody, parseBetaCitationMarker, serializeBetaCitation, type BetaCitation,
} from './citation-markers';
import { extractBetaMessageReferences } from './message-references';

const reply: BetaCitation = {
  kind: 'reply', profileId: 'p/()?#', eventId: '消息/一', text: '整条🙂\r\n消息',
  start: 0, end: '整条🙂\r\n消息'.length, prefix: '', suffix: '',
};
const annotation: BetaCitation = {
  ...reply, kind: 'annotation', text: 'e\u0301', start: 3, end: 5, prefix: '前', suffix: '后',
  comment: '批注：<>&#%])\r\n🙂e\u0301',
};
const serialized = serializeBetaCitation(reply);
const tick = '\x60';

describe('plain-text citation markers', () => {
  it.each([reply, annotation])('round-trips $kind without changing Unicode, offsets or line endings', c => {
    const raw = serializeBetaCitation(c);
    const decoded = parseBetaCitationMarker(raw);
    expect(decoded).toEqual(c);
    expect(serializeBetaCitation(decoded!)).toBe(raw);
    expect(raw).toContain('p%2F%28%29%3F%23');
  });

  it('takes kind from the URI and retains the exact original spelling in a body', () => {
    const marker = serialized.replace('[回复]', '[自定义]').replace('%2F', '%2f');
    expect(parseBetaCitationMarker(marker)).toEqual(reply);
    expect(parseBetaCitationBody(marker)).toEqual([
      { type: 'citation', citation: reply, raw: marker, start: 0, end: marker.length },
    ]);
    expect(serialized).not.toContain('comment=');
  });

  it('preserves positions for repeated and distinct sources and fragments', () => {
    const otherFragment = { ...annotation, text: '前', start: 2, end: 3 };
    const otherEvent = { ...reply, eventId: 'B' };
    const all = [annotation, otherFragment, otherEvent, annotation];
    const body = '🙂**前** ' + all.map(serializeBetaCitation).join(' ↔ ') + '\r\n尾';
    const parts = parseBetaCitationBody(body);
    expect(parts.flatMap(p => p.type === 'citation' ? [p.citation] : [])).toEqual(all);
    expect(parts.map(p => {
      const raw = p.type === 'text' ? p.text : p.raw;
      expect(body.slice(p.start, p.end)).toBe(raw);
      return raw;
    }).join('')).toBe(body);
  });

  it('retains original prose, ordinary links and legacy reference lines', () => {
    const profile = '11111111-1111-4111-8111-111111111111';
    const event = '22222222-2222-4222-8222-222222222222';
    const old = '> 引用：[旧消息](exomind-beta://event/' + profile + '/' + event + ')';
    const prose = '普通 [站点](https://example.test)\r\n' + old + '\n';
    expect(parseBetaCitationBody(prose)).toEqual([{ type: 'text', text: prose, start: 0, end: prose.length }]);
    expect(extractBetaMessageReferences(prose + serialized)).toHaveLength(1);
    expect(parseBetaCitationBody(prose + serialized)[1]).toMatchObject({ type: 'citation', citation: reply });
  });

  it.each([
    serialized.replace('kind=reply', 'kind=unknown'),
    serialized.replace('&start=0', '&start=99999'),
    serialized.replace(/&end=\d+/, '&end=0'),
    serialized.replace(/text=[^&]*/, 'text=++'),
    serialized.replace('&prefix=', ''),
    serialized.replace('kind=reply', 'kind=annotation'),
    serialized.replace('kind=reply', 'kind=reply&comment=oops'),
    serialized.replace('kind=reply', 'kind=reply&kind=annotation'),
    serialized.replace(/text=[^&]*/, 'text=%F0%9F'),
    serialized.replace(/text=[^&]*/, 'text=' + 'x'.repeat(8001)),
    serialized.replace('p%2F', 'z'.repeat(4097)),
    serialized.replace('exomind-citation://v1', 'exomind-citation://v2'),
    serialized.replace('prefix=&', 'prefix=' + 'p'.repeat(33) + '&'),
    serialized.replace(/text=[^&]*/, 'text=' + encodeURIComponent(serialized)),
    serialized.replace(/text=[^&]*/, 'text=' + serialized),
    serialized.slice(0, -1),
  ])('leaves a malformed marker entirely in the text', raw => {
    expect(parseBetaCitationMarker(raw)).toBeNull();
    expect(parseBetaCitationBody(raw)).toEqual([{ type: 'text', text: raw, start: 0, end: raw.length }]);
  });

  it('rejects invalid construction before changing a draft', () => {
    expect(() => serializeBetaCitation({ ...annotation, comment: '  ' })).toThrow();
    expect(() => serializeBetaCitation({ ...annotation, comment: 'x'.repeat(8001) })).toThrow();
    expect(() => serializeBetaCitation({ ...reply, text: serialized })).toThrow();
    expect(() => serializeBetaCitation({ ...reply, text: '\uD800' })).toThrow();
  });

  it('skips fenced and inline code, escaped labels and Markdown images', () => {
    const literal = ['~~~md', serialized, '~~~~', '> ' + tick.repeat(4), '> ' + serialized,
      '> ' + tick.repeat(4), tick.repeat(2) + serialized + tick.repeat(2), '\\' + serialized, '!' + serialized].join('\r\n');
    const body = literal + '\r\n\r\n' + serialized;
    expect(parseBetaCitationBody(body)).toEqual([
      { type: 'text', text: literal + '\r\n\r\n', start: 0, end: literal.length + 4 },
      { type: 'citation', raw: serialized, citation: reply, start: literal.length + 4, end: body.length },
    ]);
  });

  it('keeps a valid occurrence after an unmatched backtick or escaped backslash', () => {
    const body = tick + ' unfinished \\\\' + serialized;
    expect(parseBetaCitationBody(body).filter(p => p.type === 'citation')).toHaveLength(1);
  });

  it('leaves fenced text and an empty draft untouched', () => {
    expect(parseBetaCitationBody('')).toEqual([]);
    const body = '~~~\n' + serialized;
    expect(parseBetaCitationBody(body)).toEqual([{ type: 'text', text: body, start: 0, end: body.length }]);
  });
});
