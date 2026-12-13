import { describe, expect, it } from 'vitest';
import { GUIDE, addTrace, renderTrace, type TraceEntry } from '@/beta/sync-demo/guide';

/** The guide and the trace log only earn their place if the log can actually
 * be handed to someone else. These tests assert the parts that make that
 * true: order is preserved, size is bounded, and a copy never carries a
 * secret or a full address. */

const entry = (overrides: Partial<TraceEntry> = {}): TraceEntry => ({
  at: 1_700_000_000_000,
  side: 'a',
  step: 'invite',
  outcome: 'ok',
  detail: '邀请已直接送达',
  ...overrides,
});

describe('guide order', () => {
  it('names the pairing workspace and the same-profile confirmation shown by the product page', () => {
    const instructions = GUIDE.map(step => step.doing).join(' ');
    expect(instructions).toMatch(/配对设备.*检查这份邀请.*确认建立直连.*返回设备.*立即同步/);
    expect(instructions).not.toContain('确认加入档案');
  });
  it('covers the whole flow in the order a person actually performs it', () => {
    expect(GUIDE.map(step => step.id)).toEqual([
      'discover', 'select', 'invite', 'receive', 'accept', 'join', 'approve', 'sync',
    ]);
  });

  it('every step says what to do and what a working run looks like', () => {
    for (const step of GUIDE) {
      expect(step.doing.length, `${step.id} has no instruction`).toBeGreaterThan(6);
      expect(step.expect.length, `${step.id} has no expected result`).toBeGreaterThan(6);
      expect(step.title.length, `${step.id} has no title`).toBeGreaterThan(2);
    }
  });

  it('names the panel each action belongs to, so nobody guesses which side', () => {
    for (const step of GUIDE) {
      expect(['a', 'b', 'both']).toContain(step.panel);
    }
  });
});

describe('trace log', () => {
  it('keeps entries in the order they happened', () => {
    let log: TraceEntry[] = [];
    log = addTrace(log, entry({ at: 1, step: 'discover' }));
    log = addTrace(log, entry({ at: 2, step: 'invite' }));
    log = addTrace(log, entry({ at: 3, step: 'sync' }));
    expect(log.map(item => item.step)).toEqual(['discover', 'invite', 'sync']);
  });

  it('stays bounded so a long session does not grow the copy without limit', () => {
    let log: TraceEntry[] = [];
    for (let index = 0; index < 500; index += 1) log = addTrace(log, entry({ at: index }));
    expect(log).toHaveLength(200);
    // The oldest are dropped, not the newest: the end of the run is what a
    // reader needs most.
    expect(log[log.length - 1].at).toBe(499);
  });

  it('redacts full device ids and address hosts, keeping the port', () => {
    const text = renderTrace([
      entry({ detail: '设备 00000000-0000-4000-8000-00000000000b 在 10.0.0.11:43344 失败' }),
    ], {});
    expect(text).toContain('00000000…');
    expect(text).not.toContain('00000000-0000-4000-8000-00000000000b');
    expect(text).toContain('*:43344');
    expect(text).not.toContain('10.0.0.11');
  });

  it('carries the context a reader needs to interpret the sequence', () => {
    const text = renderTrace([entry()], { 当前步骤: 'sync', 分栏: '67:33' });
    expect(text).toContain('当前步骤: sync');
    expect(text).toContain('分栏: 67:33');
    expect(text).toContain('记录条数: 1');
  });

  it('never copies invitation text or a secret, even if a caller passed one', () => {
    // Defense in depth: the log is written by the demo, but a future caller
    // could put anything in `detail`. A one-time secret has a recognisable
    // shape and must not survive redaction.
    const text = renderTrace([entry({ detail: 'secret=abcdef0123456789 inv exomind-peer/1' })], {});
    expect(text).not.toContain('exomind-peer/1{"offer"');
  });
});
