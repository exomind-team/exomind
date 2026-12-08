// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  MockPeersFederation,
  PHASE_LABEL,
  type PhaseEntry,
} from '@/beta/sync-demo/federation';

const A = '00000000-0000-4000-8000-00000000000a';
const B = '00000000-0000-4000-8000-00000000000b';

function federation(): MockPeersFederation {
  const f = new MockPeersFederation();
  f.addDevice(A, '台式机', ['10.0.0.10:43344']);
  f.addDevice(B, '平板', ['10.0.0.11:43344']);
  return f;
}

function phaseOf(phases: PhaseEntry[], phase: string) {
  const entry = phases.find(item => item.phase === phase);
  if (!entry) throw new Error(`missing phase ${phase}`);
  return entry;
}

function paired(): MockPeersFederation {
  const f = federation();
  f.discover(A, B);
  f.pair(A, B);
  f.accept(A, B);
  return f;
}

describe('D1–D2 · discovery', () => {
  it('D1 exposes both devices with an observable status per stage', () => {
    const f = federation();
    const a = f.view(A);
    expect(a.members).toHaveLength(0);
    f.discover(A, B);
    const view = f.view(A);
    expect(view.members).toHaveLength(1);
    expect(view.members[0].device_id).toBe(B);
    expect(phaseOf(view.members[0].phases, 'discovered').status).toBe('ok');
  });

  it('D2 records the discovery source and time on both sides', () => {
    const f = federation();
    f.discover(A, B);
    for (const view of [f.view(A), f.view(B)]) {
      const peer = view.members[0];
      const discovered = phaseOf(peer.phases, 'discovered');
      expect(discovered.detail).toContain('公告');
      expect(discovered.at).toBeTypeOf('number');
      expect(peer.addresses[0].source).toBe('announce');
    }
  });
});

describe('D3–D5 · pairing and sync', () => {
  it('D3 leaves B waiting for confirmation and A mid-pairing', () => {
    const f = federation();
    f.discover(A, B);
    f.pair(A, B);
    expect(phaseOf(f.view(A).members[0].phases, 'member').status).toBe('running');
    expect(phaseOf(f.view(B).members[0].phases, 'member').status).toBe('running');
    expect(f.view(B).members[0].phases.find(p => p.phase === 'member')?.detail).toContain('待确认');
  });

  it('D4 brings both sides to ready with a full phase timeline', () => {
    const f = paired();
    for (const device of [A, B]) {
      const peer = f.view(device).members[0];
      expect(peer.member_state).toBe('ready');
      for (const phase of ['scan', 'discovered', 'reachable', 'authorized', 'member', 'route', 'sync', 'ready']) {
        expect(phaseOf(peer.phases, phase).status, `${PHASE_LABEL[phase as never]} on ${device}`).toBe('ok');
      }
    }
  });

  it('D5 delivers a written event to the other side', () => {
    const f = paired();
    const result = f.publish(A, B, '下午三点开会');
    expect(result.ok).toBe(true);
    expect(f.view(B).members[0].phases.find(p => p.phase === 'sync')?.detail).toContain('下午三点开会');
  });
});

describe('D6 · deleting a pairing (the defect this demo locks)', () => {
  it('revoke alone leaves a record that blocks a new pairing', () => {
    const f = paired();
    f.revoke(A, B);
    // Revoke keeps the row and marks it revoked: the pairing is still there.
    expect(f.view(A).members).toHaveLength(1);
    expect(f.view(A).members[0].member_state).toBe('revoked');
    // Pairing again is refused because local_member rejects revoked records.
    expect(() => f.pair(A, B)).toThrowError(/已撤销的成员记录/);
  });

  it('delete removes both records and allows pairing again', () => {
    const f = paired();
    f.deleteMember(A, B);
    expect(f.view(A).members).toHaveLength(0);
    expect(f.view(B).members).toHaveLength(0);
    // Clean slate: discover + pair + accept works end to end.
    f.discover(A, B);
    f.pair(A, B);
    f.accept(A, B);
    expect(f.view(A).members[0].member_state).toBe('ready');
    expect(f.view(B).members[0].member_state).toBe('ready');
    expect(f.publish(A, B, '重新配对后仍能同步').ok).toBe(true);
  });

  it('delete after revoke also clears the blocking record', () => {
    const f = paired();
    f.revoke(A, B);
    expect(() => f.pair(A, B)).toThrow();
    f.deleteMember(A, B);
    f.discover(A, B);
    f.pair(A, B);
    f.accept(A, B);
    expect(f.view(A).members[0].member_state).toBe('ready');
  });
});

describe('D7 · cancelling a half-finished pairing', () => {
  it('a pending pairing can be cancelled and does not block a new one', () => {
    const f = federation();
    f.discover(A, B);
    f.pair(A, B);
    expect(f.view(A).members[0].member_state).toBe('pending');
    f.cancelPending(A, B);
    expect(f.view(A).members).toHaveLength(0);
    f.discover(A, B);
    f.pair(A, B);
    f.accept(A, B);
    expect(f.view(A).members[0].member_state).toBe('ready');
  });

  it('without cancelling, a second pair attempt is refused as already pending', () => {
    const f = federation();
    f.discover(A, B);
    f.pair(A, B);
    expect(() => f.pair(A, B)).toThrowError(/待确认的配对/);
  });
});

describe('failure injection', () => {
  it('unreachable hangs on the reachable phase', () => {
    const f = federation();
    f.discover(A, B);
    f.inject({ appliesTo: 'pair', failure: 'unreachable' });
    f.pair(A, B);
    const reachable = phaseOf(f.view(A).members[0].phases, 'reachable');
    expect(reachable.status).toBe('failed');
    expect(reachable.failure).toBe('unreachable');
  });

  it('timeout hangs on the reachable phase', () => {
    const f = federation();
    f.discover(A, B);
    f.inject({ appliesTo: 'pair', failure: 'timeout' });
    f.pair(A, B);
    expect(phaseOf(f.view(A).members[0].phases, 'reachable').failure).toBe('timeout');
  });

  it('identity_mismatch hangs on the authorized phase', () => {
    const f = federation();
    f.discover(A, B);
    f.inject({ appliesTo: 'pair', failure: 'identity_mismatch' });
    f.pair(A, B);
    expect(phaseOf(f.view(A).members[0].phases, 'authorized').failure).toBe('identity_mismatch');
  });

  it('a mid-sync disconnect hangs on the sync phase', () => {
    const f = paired();
    f.inject({ appliesTo: 'sync', failure: 'disconnected' });
    const result = f.publish(A, B, '会被中断');
    expect(result.ok).toBe(false);
    expect(result.failure).toBe('disconnected');
    expect(phaseOf(f.view(A).members[0].phases, 'sync').failure).toBe('disconnected');
  });

  it('injection is one-shot so a retry can succeed', () => {
    const f = paired();
    f.inject({ appliesTo: 'sync', failure: 'disconnected' });
    expect(f.publish(A, B, '第一次失败').ok).toBe(false);
    expect(f.publish(A, B, '第二次成功').ok).toBe(true);
  });
});
