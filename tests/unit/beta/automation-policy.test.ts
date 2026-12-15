// @vitest-environment node
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { ProfilePolicy, signDecision } from '../../../scripts/dev/beta-automation/policy';
import { AutomationGateway } from '../../../scripts/dev/beta-automation/gateway';

it('requires a pinned creator, binds identity and profile, and never revives a revoked credential on replay', async () => {
  const creator = generateKeyPairSync('ed25519');
  const stranger = generateKeyPairSync('ed25519');
  const profile = randomUUID();
  const identity = { subject: randomUUID(), fingerprint: 'a'.repeat(64) };
  const grant = { profile, ...identity, grant: randomUUID(), operations: ['publish'] as const };
  const allow = signDecision(creator.privateKey, grant, 'grant');
  const revoke = signDecision(creator.privateKey, grant, 'revoke');
  const laptop = new ProfilePolicy(profile, creator.publicKey);
  const tablet = new ProfilePolicy(profile, creator.publicKey);
  const offline = new ProfilePolicy(profile, creator.publicKey);
  expect(() => new ProfilePolicy(profile, null).apply(allow)).toThrow();
  expect(() => new ProfilePolicy(randomUUID(), creator.publicKey).apply(allow)).toThrow();
  expect(() => tablet.apply(signDecision(stranger.privateKey, grant, 'grant'))).toThrow();
  expect(() => tablet.apply({ ...allow, operations: ['reply'] })).toThrow();
  expect(() => tablet.apply({ ...allow, subject: randomUUID() })).toThrow();
  laptop.apply(allow);
  tablet.apply(allow);
  expect(tablet.permits(grant.grant, identity, 'publish')).toBe(true);
  expect(tablet.permits(grant.grant, { ...identity, fingerprint: 'b'.repeat(64) }, 'publish')).toBe(false);
  expect(tablet.permits(grant.grant, identity, 'manage_identity')).toBe(false);
  const gateway = new AutomationGateway();
  const capture = vi.fn();
  const issued = gateway.issue({ ...identity, profile, after: 0, capture, receipt: vi.fn(),
    allows: action => tablet.permits(grant.grant, identity, action) }, ['publish']);
  const port = gateway.publisher(issued);
  laptop.apply(revoke);
  expect(laptop.permits(grant.grant, identity, 'publish')).toBe(false);
  expect(tablet.permits(grant.grant, identity, 'publish')).toBe(true);
  for (const replica of [tablet, offline]) {
    replica.apply(revoke);
    replica.apply(allow);
    replica.apply(revoke);
    expect(replica.permits(grant.grant, identity, 'publish')).toBe(false);
  }
  await expect(port.publish('announcement-1', '晚到的广播')).rejects.toThrow();
  expect(capture).not.toHaveBeenCalled();
  const fresh = { ...grant, grant: randomUUID() };
  tablet.apply(signDecision(creator.privateKey, fresh, 'grant'));
  expect(tablet.permits(fresh.grant, identity, 'publish')).toBe(true);
  await expect(port.publish('announcement-1', '仍是原凭据')).rejects.toThrow();
});

it('denies conflicting signed grants under one id in either order', () => {
  const creator = generateKeyPairSync('ed25519');
  const grant = { profile: randomUUID(), subject: randomUUID(), fingerprint: 'a'.repeat(64), grant: randomUUID() };
  const read = signDecision(creator.privateKey, { ...grant, operations: ['mentions'] }, 'grant');
  const write = signDecision(creator.privateKey, { ...grant, operations: ['publish'] }, 'grant');
  for (const pair of [[read, write], [write, read]]) {
    const replica = new ProfilePolicy(grant.profile, creator.publicKey);
    pair.forEach(decision => replica.apply(decision));
    expect(replica.permits(grant.grant, grant, 'mentions')).toBe(false);
    expect(replica.permits(grant.grant, grant, 'publish')).toBe(false);
  }
});
