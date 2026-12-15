// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { nativeBetaPeersClient, type BetaPeersClient } from '@/beta/peers-client';
import { MockPeerDevice, MockPeersPair } from '@/beta/sync-demo/mock-peers-client';
import { MockPeersFederation } from '@/beta/sync-demo/federation';

/** Contract lock between the shipping client and the demo mock.
 *
 * The demo renders the real `BetaPeersPage`, so the mock MUST behave like
 * `nativeBetaPeersClient` at the interface level. These tests fail the moment
 * the real client adds, renames, or re-shapes a method without the mock — and
 * that is the point: the difference between mock and production stays
 * explicit and enforced, not assumed. */

const required: Array<keyof BetaPeersClient> = [
  'nearbyCandidates', 'networkEnabled', 'environmentAlias', 'setEnvironmentAlias',
  'scanScopes', 'scanNearby', 'scanStatus', 'cancelScan', 'status', 'setEnabled',
  'createInvitation', 'inspectInvitation', 'joinInvitation', 'sync', 'revoke',
];

const invitationDelivery: Array<keyof BetaPeersClient> = [
  'sendInvitation', 'requestConfirmation', 'receivedInvitations', 'acceptReceivedInvitation', 'declineReceivedInvitation',
];

function methods(client: BetaPeersClient): string[] {
  return Object.keys(client).sort();
}

const mock = () => new MockPeersPair();

it('the standalone design model also requires a real publish action before claiming a simulated exchange', () => {
  const model = new MockPeersFederation();
  model.addDevice('a', '台式机', ['192.0.2.10:43344']);
  model.addDevice('b', '平板', ['192.0.2.11:43344']);
  model.discover('a', 'b');
  model.pair('a', 'b');
  model.accept('a', 'b');
  for (const id of ['a', 'b']) {
    const [member] = model.view(id).members;
    expect(member.member_state).toBe('ready');
    expect(member.last_sync_at_ms).toBeNull();
    expect(member.phases.find(entry => entry.phase === 'sync')?.status).toBe('not_started');
  }
  expect(model.publish('a', 'b', '一条记录').ok).toBe(true);
  expect(model.view('b').members[0].last_sync_at_ms).toBe(model.now());
});

describe('mock implements the shipping BetaPeersClient contract', () => {
  it('exposes every required method the real client exposes', () => {
    const real = nativeBetaPeersClient(vi.fn());
    for (const name of required) {
      expect(typeof (real as Record<string, unknown>)[name], `real client missing ${name}`).toBe('function');
    }
    const client = mock().clientA();
    for (const name of required) {
      expect(typeof (client as Record<string, unknown>)[name], `mock missing ${name}`).toBe('function');
    }
  });

  it('exposes exactly the real method set, with no mock-only helper leaking', () => {
    const real = methods(nativeBetaPeersClient(vi.fn()));
    const mockKeys = methods(mock().clientA());
    // Any divergence is drift: the page must not be able to call something
    // only the mock provides.
    expect(mockKeys, 'mock and real clients diverged').toEqual(real);
  });

  it('declare removeMember and cancelJoin on the interface (so the page may rely on them)', () => {
    const real = nativeBetaPeersClient(vi.fn());
    expect(typeof real.removeMember).toBe('function');
    expect(typeof real.cancelJoin).toBe('function');
  });

  it('declare the invitation-delivery set on both clients', () => {
    const real = nativeBetaPeersClient(vi.fn());
    const client = mock().clientA();
    for (const name of invitationDelivery) {
      expect(typeof real[name], `real client missing ${name}`).toBe('function');
      expect(typeof client[name], `mock missing ${name}`).toBe('function');
    }
  });

  it('does not fabricate an exchange when accepting membership in the two-panel fixture', async () => {
    const pair = mock();
    const client = pair.clientA();
    await client.joinInvitation('exomind-mock://peer');
    pair.accept();
    const [member] = (await client.status('p')).peers;
    expect(member).toMatchObject({ member_state: 'ready', last_sync_at_ms: null, event_sync: 'pending', connection_state: 'waiting' });
    await client.sync('p', member.device_id);
    expect((await client.status('p')).peers[0].last_sync_at_ms).not.toBeNull();
  });

  it('passes simulated exact-address attempts through the production status decoder and preserves the saved route', async () => {
    const pair = mock();
    const target = pair.b.self.id;
    const client = pair.clientA();
    const profile = (await client.status('p')).profile_id;
    const native = nativeBetaPeersClient(vi.fn(async () => client.status(profile)));
    await client.joinInvitation('exomind-mock://x');
    pair.accept();
    const wrong = pair.a.self.addresses[0];
    const right = pair.b.self.addresses[0];
    await expect(client.sync(profile, target, wrong)).rejects.toMatchObject({ code: 'pin_mismatch' });
    expect((await native.status(profile)).peers[0]).toMatchObject({ member_state: 'ready', endpoints: [right],
      last_sync_at_ms: null, last_manual_attempt: { outcome: 'failed', endpoints: [{ address: wrong, stage: 'tls', authenticated: false }] } });
    await client.sync(profile, target, right);
    expect((await native.status(profile)).peers[0]).toMatchObject({ event_sync: 'complete',
      last_manual_attempt: { outcome: 'confirmed', endpoints: [{ address: right, authenticated: true }] } });
  });

  it('a direct delivery lands in the recipient inbox and authorizes nothing', async () => {
    const pair = mock();
    const sender = pair.clientA();
    const recipient = pair.clientB();
    const [candidate] = await sender.nearbyCandidates();
    await sender.sendInvitation?.('p', candidate.device_id, candidate.fingerprint_sha256, candidate.addresses[0]);
    const inbox = await recipient.receivedInvitations?.();
    expect(inbox).toHaveLength(1);
    expect(inbox?.[0].sender_device_id).toBe(pair.a.self.id);
    // Delivery is not membership: neither side has a member row yet.
    expect((await sender.status('p')).peers).toHaveLength(0);
    expect((await recipient.status('p')).peers).toHaveLength(0);
  });

  it('keeps replacement pending until the peer checks it and does not unpause for activity', async () => {
    const pair = mock();
    pair.a.seedMember('ready');
    pair.b.seedMember('ready');
    const sender = pair.clientA();
    const receiver = pair.clientB();
    const profile = (await sender.status('p')).profile_id;
    const recipient = pair.b.self.id;
    const invite = await sender.createInvitation(profile, recipient);
    const pending = (await sender.status(profile)).peers[0];
    const send = () => sender.requestConfirmation!(profile, recipient, pending.pending_revision!,
      invite.invitation_text, pair.b.self.addresses[0]);
    await sender.setEnabled(false);
    await sender.activity!(true, true);
    await sender.activity!(false, true);
    await expect(send()).rejects.toThrow();
    expect(await sender.networkEnabled()).toBe(false);
    await sender.setEnabled(true);
    await send();
    await send();
    expect(await receiver.receivedInvitations!()).toHaveLength(1);
    expect(pair.a.memberState()).toBe('pending');
    const preview = await receiver.inspectInvitation(invite.invitation_text);
    expect(preview.pairing_action).toBe('replace');
    await expect(receiver.joinInvitation(invite.invitation_text, undefined, 'stale')).rejects.toThrow();
    await receiver.joinInvitation(invite.invitation_text, undefined, preview.preview_revision);
    expect(pair.a.memberState()).toBe('ready');
    await expect(send()).rejects.toThrow();
  });

  it('ties the offer, signed preview and repeated join results to the issuing profile', async () => {
    const pair = mock();
    const original = '00000000-0000-4000-8000-000000000031';
    const other = '00000000-0000-4000-8000-000000000032';
    pair.a.bindIdentity({ profileId: original, deviceId: pair.a.self.id, runtimeId: 'runtime-a' });
    pair.b.bindIdentity({ profileId: other, deviceId: pair.b.self.id, runtimeId: 'runtime-b' });
    const sender = pair.clientA();
    const receiver = pair.clientB();
    const [candidate] = await sender.nearbyCandidates();
    const offer = await sender.sendInvitation!(original, candidate.device_id, candidate.fingerprint_sha256, candidate.addresses[0]);
    const [row] = await receiver.receivedInvitations!();
    expect(row.profile_id).toBe(original);
    const accepted = await receiver.acceptReceivedInvitation!(row.invitation_id);
    expect(accepted.invitation_text).toBe(offer.invitation_text);
    const preview = await receiver.inspectInvitation(accepted.invitation_text);
    expect(preview).toMatchObject({ profile_id: original, issuer_device_id: pair.a.self.id, fingerprint_sha256: row.sender_fingerprint_sha256 });
    expect((await receiver.status(other)).peers).toHaveLength(0);
    expect((await receiver.joinInvitation(accepted.invitation_text)).profile_id).toBe(original);
    expect((await receiver.joinInvitation(accepted.invitation_text)).profile_id).toBe(original);
  });

  it('a delivery to a mismatched fingerprint is refused before anything is queued', async () => {
    const pair = mock();
    const sender = pair.clientA();
    const [candidate] = await sender.nearbyCandidates();
    await expect(sender.sendInvitation?.('p', candidate.device_id, 'f'.repeat(64), candidate.addresses[0]))
      .rejects.toMatchObject({ code: 'identity_mismatch' });
    expect(await pair.clientB().receivedInvitations?.()).toHaveLength(0);
  });

  it('accepting hands back the invitation text and clears the inbox row', async () => {
    const pair = mock();
    const sender = pair.clientA();
    const recipient = pair.clientB();
    const [candidate] = await sender.nearbyCandidates();
    await sender.sendInvitation?.('p', candidate.device_id, candidate.fingerprint_sha256, candidate.addresses[0]);
    const [received] = (await recipient.receivedInvitations?.()) ?? [];
    const invitation = await recipient.acceptReceivedInvitation?.(received.invitation_id);
    expect(invitation?.invitation_id).toBe(received.invitation_id);
    expect(await recipient.receivedInvitations?.()).toHaveLength(0);
    // The text is what the ordinary join then consumes.
    const result = await recipient.joinInvitation?.(invitation?.invitation_text);
    expect(result?.state).toBe('pending');
  });

  it('declining drops only that row', async () => {
    const pair = mock();
    const sender = pair.clientA();
    const recipient = pair.clientB();
    const [candidate] = await sender.nearbyCandidates();
    await sender.sendInvitation?.('p', candidate.device_id, candidate.fingerprint_sha256, candidate.addresses[0]);
    await sender.sendInvitation?.('p', candidate.device_id, candidate.fingerprint_sha256, candidate.addresses[0]);
    const inbox = (await recipient.receivedInvitations?.()) ?? [];
    expect(inbox).toHaveLength(2);
    await recipient.declineReceivedInvitation?.(inbox[0].invitation_id);
    const left = await recipient.receivedInvitations?.();
    expect(left).toHaveLength(1);
    expect(left?.[0].invitation_id).toBe(inbox[1].invitation_id);
  });

  it('status() returns the exact BetaPeerStatus shape the page reads', async () => {
    const pair = mock();
    const view = await pair.clientA().status('00000000-0000-4000-8000-00000000c001');
    expect(Object.keys(view).sort()).toEqual(
      ['device_id', 'local_addresses', 'network_enabled', 'peers', 'profile_id', 'runtime_id', 'supports_address_sync'],
    );
    expect(view.runtime_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(view.device_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(Array.isArray(view.peers)).toBe(true);
  });

  it('nearby candidates carry the fields the page renders', async () => {
    const [candidate] = await mock().clientA().nearbyCandidates();
    expect(Object.keys(candidate).sort()).toEqual(
      ['addresses', 'alias_confirmed_at_ms', 'alias_source', 'alias_verification',
        'device_id', 'effective_alias', 'expires_at_ms', 'fingerprint_sha256', 'verification_state'],
    );
  });

  it('a peer row after a join has the fields the page copies in diagnostics', async () => {
    const pair = mock();
    const client = pair.clientA();
    await client.joinInvitation('exomind-mock://x');
    const [peer] = (await client.status('00000000-0000-4000-8000-00000000c001')).peers;
    for (const key of [
      'alias_source', 'alias_verification', 'alias_confirmed_at_ms', 'connection_state',
      'effective_alias', 'endpoints', 'event_sync', 'fingerprint_sha256', 'last_error_code',
      'last_sync_at_ms', 'member_generation', 'member_state', 'originals_sync',
    ]) {
      expect(peer, `peer missing ${key}`).toHaveProperty(key);
    }
    expect(peer.member_state).toBe('pending');
  });
});

describe('mock reproduces the Host semantics the page depends on', () => {
  it('join starts pending, accept reaches ready on both sides', async () => {
    const pair = mock();
    const a = pair.clientA(), b = pair.clientB();
    await a.joinInvitation('exomind-mock://x');
    expect((await a.status('p')).peers[0].member_state).toBe('pending');
    pair.accept();
    expect((await a.status('p')).peers[0].member_state).toBe('ready');
    expect((await b.status('p')).peers[0].member_state).toBe('ready');
  });

  it('revoke keeps the row and blocks the next join, mirroring local_member', async () => {
    const pair = mock();
    const client = pair.clientA();
    await client.joinInvitation('exomind-mock://x');
    pair.accept();
    const generation = (await client.status('p')).peers[0].member_generation;
    await client.revoke('p', pair.b.self.id, generation);
    expect((await client.status('p')).peers[0].member_state).toBe('revoked');
    await expect(client.joinInvitation('exomind-mock://x')).rejects.toMatchObject({ code: 'membership_denied' });
  });

  it('removeMember deletes the row so a fresh join succeeds', async () => {
    const pair = mock();
    const client = pair.clientA();
    await client.joinInvitation('exomind-mock://x');
    pair.accept();
    await client.removeMember?.('p', pair.b.self.id, (await client.status('p')).peers[0].member_generation);
    expect((await client.status('p')).peers).toHaveLength(0);
    await client.joinInvitation('exomind-mock://x');
    expect((await client.status('p')).peers[0].member_state).toBe('pending');
  });

  it('cancelJoin clears a half-finished pairing without blocking', async () => {
    const pair = mock();
    const client = pair.clientA();
    await client.joinInvitation('exomind-mock://x');
    await client.cancelJoin?.('p', pair.b.self.id);
    expect((await client.status('p')).peers).toHaveLength(0);
    await client.joinInvitation('exomind-mock://x');
    expect((await client.status('p')).peers[0].member_state).toBe('pending');
  });

  it('sync requires a ready member and reports transport failure as an error code', async () => {
    const pair = mock();
    const client = pair.clientA();
    await client.joinInvitation('exomind-mock://x');
    await expect(client.sync('p', pair.b.self.id)).rejects.toMatchObject({ code: 'membership_not_ready' });
    pair.accept();
    await client.sync('p', pair.b.self.id);
    const [peer] = (await client.status('p')).peers;
    expect(peer.last_sync_at_ms).toBeTypeOf('number');

    pair.a.inject('sync', 'disconnected');
    await expect(client.sync('p', pair.b.self.id)).rejects.toMatchObject({ code: 'connection_lost' });
    expect((await client.status('p')).peers[0].last_error_code).toBe('connection_lost');
  });
});
