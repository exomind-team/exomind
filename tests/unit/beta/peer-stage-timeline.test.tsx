import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { PeerStageTimeline, peerStages } from '@/beta/PeerStageTimeline';
import type { BetaPeer } from '@/beta/peers-client';

afterEach(() => { cleanup(); });

const base: BetaPeer = {
  device_id: '55555555-5555-4555-8555-555555555555',
  fingerprint_sha256: 'a'.repeat(64),
  effective_alias: '平板',
  alias_source: 'custom',
  alias_verification: 'signed',
  alias_confirmed_at_ms: 1000,
  member_generation: 2,
  member_state: 'ready',
  connection_state: 'idle',
  endpoints: ['10.0.0.11:43344'],
  last_sync_at_ms: 2000,
  last_error_code: null,
  event_sync: 'complete',
  originals_sync: 'unknown',
};

function peer(overrides: Partial<BetaPeer>): BetaPeer {
  return { ...base, ...overrides };
}

describe('peer stage timeline', () => {
  // The defect this replaces: the page showed one `connection_state` word, so
  // "never found" looked the same as "found but refused".
  it('shows every stage instead of collapsing them into one state word', () => {
    const stages = peerStages(peer({}));
    expect(stages.map(stage => stage.id)).toEqual([
      'discovery', 'reachability', 'identity', 'membership', 'route', 'sync', 'ready',
    ]);
    expect(stages.every(stage => stage.status === 'ok')).toBe(true);
  });

  it('a revoked peer reports the membership stage as failed, not healthy', () => {
    const stages = peerStages(peer({ member_state: 'revoked' }));
    const membership = stages.find(stage => stage.id === 'membership');
    expect(membership?.status).toBe('failed');
    expect(membership?.detail).toContain('已撤销');
    // Revoked is not "ready", so that stage must not read as a green tick.
    expect(stages.find(stage => stage.id === 'ready')?.status).toBe('skipped');
  });

  it('a pending peer shows membership in progress rather than done', () => {
    const stages = peerStages(peer({ member_state: 'pending', event_sync: 'pending', last_sync_at_ms: null }));
    expect(stages.find(stage => stage.id === 'membership')?.status).toBe('running');
    expect(stages.find(stage => stage.id === 'sync')?.status).toBe('not_started');
  });

  it('a reported error lands on reachability instead of hiding in a generic word', () => {
    const stages = peerStages(peer({ last_error_code: 'unreachable' }));
    const reachability = stages.find(stage => stage.id === 'reachability');
    expect(reachability?.status).toBe('failed');
    expect(reachability?.detail).toContain('unreachable');
  });

  it('does not mark a saved address reachable when no connection answered', () => {
    const stages = peerStages(peer({
      member_state: 'pending', event_sync: 'pending', last_sync_at_ms: null,
      alias_verification: 'none', alias_confirmed_at_ms: null,
    }));
    expect(stages.find(stage => stage.id === 'route')?.status).toBe('ok');
    expect(stages.find(stage => stage.id === 'reachability')?.status).toBe('not_started');
    expect(stages.find(stage => stage.id === 'identity')?.detail).not.toContain('指纹与本机记录一致');
  });

  it('records interrupted sync on the sync stage and takes readiness away', () => {
    const stages = peerStages(peer({
      connection_state: 'error', last_error_code: 'connection_lost',
    }));
    expect(stages.find(stage => stage.id === 'sync')?.status).toBe('failed');
    expect(stages.find(stage => stage.id === 'reachability')?.status).not.toBe('failed');
    expect(stages.find(stage => stage.id === 'ready')?.status).not.toBe('ok');
  });

  it('does not invent evidence: a peer with no endpoints has no route', () => {
    const stages = peerStages(peer({ endpoints: [], event_sync: 'pending', last_sync_at_ms: null }));
    expect(stages.find(stage => stage.id === 'route')?.status).toBe('not_started');
    expect(stages.find(stage => stage.id === 'sync')?.status).not.toBe('ok');
  });

  it('renders a non-colour signal for each status', () => {
    render(<PeerStageTimeline peer={peer({ member_state: 'revoked' })} renderTime={() => null}/>);
    // The glyph is what carries the meaning when colour is unavailable.
    expect(screen.getByTestId(`peer-stages-${base.device_id}`)).toHaveTextContent('✕');
    expect(screen.getByText(/卡在「成员」/)).toBeInTheDocument();
  });

  it('every failure carries a concrete next step, never just "wait"', () => {
    // P12 forbids leaving the user with only wait/refresh/close, so each of
    // these codes must produce an actionable line on the failed stage.
    for (const code of ['unreachable', 'no_listener', 'identity_mismatch', 'pin_mismatch', 'timeout', 'tls_handshake_failed', 'invalid_address', 'connection_lost', 'something_new']) {
      const stages = peerStages(peer({ last_error_code: code }));
      const failed = stages.find(stage => stage.status === 'failed');
      expect(failed, `${code} produced no failed stage`).toBeDefined();
      expect(failed?.next, `${code} left the user with no next step`).toBeTruthy();
      expect(failed?.next?.length).toBeGreaterThan(8);
    }
  });

  it('a revoked peer explains how to pair again instead of dead-ending', () => {
    const stages = peerStages(peer({ member_state: 'revoked' }));
    const membership = stages.find(stage => stage.id === 'membership');
    expect(membership?.next).toContain('删除');
  });

  it('a pending peer tells the user to confirm on the other device', () => {
    const stages = peerStages(peer({ member_state: 'pending' }));
    expect(stages.find(stage => stage.id === 'membership')?.next).toContain('对方设备');
  });

  // The Host distinguishes why a membership is unusable. Flattening those into
  // one "denied" leaves the user with the wrong next step, so each must survive
  // to the stage the user reads.
  it.each([
    ['member_missing', '没有这台设备的成员记录', '重建'],
    ['member_revoked', '授权已撤销', '删除配对'],
    ['member_pin_mismatch', '指纹不一致', '核对地址'],
    ['member_not_ready', '还没有双方确认完成', '对方设备'],
    ['member_generation_stale', '授权在连接期间发生了变化', '刷新'],
  ] as const)('names %s on the membership stage instead of a generic failure', (issue, detail, next) => {
    const membership = peerStages(peer({ member_issue: issue }))
      .find(stage => stage.id === 'membership');
    expect(membership?.status).toBe('failed');
    expect(membership?.detail).toContain(detail);
    expect(membership?.next).toContain(next);
  });

  it('an issue wins over the coarse member_state so it cannot be hidden', () => {
    // A row can read `ready` and still have a pin mismatch recorded against it;
    // showing "双方已接受" there would contradict the recorded reason.
    const membership = peerStages(peer({ member_state: 'ready', member_issue: 'member_pin_mismatch' }))
      .find(stage => stage.id === 'membership');
    expect(membership?.status).toBe('failed');
  });

  it('the client accepts a peer view that carries member_issue and one that does not', () => {
    // Older hosts omit the field entirely; a strict shape check must not reject
    // them, or every upgraded page would fail against an unupgraded Host.
    const withoutIssue: BetaPeer = { ...base };
    delete (withoutIssue as { member_issue?: unknown }).member_issue;
    expect(peerStages(withoutIssue).find(stage => stage.id === 'membership')?.status).toBe('ok');
  });
});
