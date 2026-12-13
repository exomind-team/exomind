import { describe, expect, it, vi } from 'vitest';
import type { BetaCommand, BetaEvent, BetaReceipt } from '@/beta/client';
import { handoffCommand, projectHandoffs, allowedActions, type HandoffActor, type HandoffAction } from '@/beta/handoff';
import { HandoffOutbox, readHandoffs } from '@/beta/handoff-store';
import { memoryIntentJournal } from './timeblock-ui-fixtures';
import flow from '../../fixtures/beta/handoff-v1.json';
import { collaborationNames } from '@/beta/device-names';

const uuid = (value: number) => `00000000-0000-4000-8000-${String(value).padStart(12, '0')}`;
const profile = uuid(1);
const owner: HandoffActor = { device_id: uuid(2), author_id: uuid(3), author_kind: 'human' };
const peer: HandoffActor = { device_id: uuid(4), author_id: uuid(5), author_kind: 'human' };
const agent: HandoffActor = { ...peer, author_kind: 'agent_note', author_id: uuid(6) };
const other: HandoffActor = { ...peer, device_id: uuid(7) };
const make = (action: HandoffAction, author: HandoffActor, root?: BetaEvent, prior?: BetaEvent, extra = {}): BetaEvent => ({
  ...handoffCommand(profile, { action, body: '校对两处说明', root: root?.event_id, prior: prior?.event_id, ...extra }),
  ...author, digest: 'a'.repeat(64), local_seq: 1,
});
const only = (events: BetaEvent[]) => projectHandoffs(profile, events).items[0];

describe('profile handoffs', () => {
  it('keeps member labels local to one device and profile', () => {
    const option = collaborationNames(owner.device_id, profile);
    const changed = vi.fn();
    const release = option.subscribe(changed);
    try {
      option.set(true);
      expect(changed).toHaveBeenCalledWith(true);
      expect(collaborationNames(owner.device_id, profile).get()).toBe(true);
      expect(collaborationNames(peer.device_id, profile).get()).toBe(false);
      expect(collaborationNames(owner.device_id, uuid(50)).get()).toBe(false);
    } finally {
      option.set(false);
      release();
    }
  });
  it('projects the same issuer and recipient fixture used by three independent Hosts', () => {
    const history: BetaEvent[] = [];
    for (const entry of flow) {
      const source = entry.writer === 'issuer' ? owner : peer;
      const prior = history.at(-1);
      const record = make(entry.action as HandoffAction, source, history[0], prior,
        prior ? { body: entry.body } : { body: entry.body, device: peer.device_id });
      expect(record.tags).toEqual(['外心交接.v1', `action.${entry.action}`, ...(prior
        ? [`root.${history[0].event_id}`, `prior.${prior.event_id}`] : [`device.${peer.device_id}`])]);
      history.push(record);
    }
    expect(only(history.reverse()).current.action).toBe('accept');
  });
  it('accepts only the actual recipient and author, on every device in any delivery order', () => {
    const root = make('offer', owner, undefined, undefined, { device: peer.device_id });
    const receipt = make('receive', peer, root, root);
    const claim = make('claim', peer, root, receipt);
    const start = make('start', peer, root, claim);
    const returned = make('return', peer, root, start);
    const rejected = make('revise', owner, root, returned);
    const redo = make('start', peer, root, rejected);
    const update = make('return', peer, root, redo);
    const accepted = make('accept', owner, root, update);
    const history = [root, receipt, claim, start, returned, rejected, redo, update, accepted];
    const attempts = [
      make('receive', other, root, root), make('receive', agent, root, root),
      make('return', other, root, start), make('accept', peer, root, returned),
      make('accept', { ...owner, author_id: uuid(77) }, root, returned),
      make('cancel', owner, root, accepted),
    ];
    const projected = projectHandoffs(profile, [...attempts, ...history.slice().reverse(), claim]);
    expect(projected.items).toHaveLength(1);
    expect(projected.items[0].history.map(step => step.event.event_id)).toEqual(history.map(event => event.event_id));
    expect(projected.ignored).toBe(attempts.length);
    expect(allowedActions(projected.items[0], owner)).toEqual([]);
    expect(only([root, returned]).current.action).toBe('offer');
    expect(projectHandoffs(uuid(999), history).items).toEqual([]);
  });

  it('makes simultaneous offline claims explicit and honors only the initiator’s choice', () => {
    const root = make('offer', owner);
    const first = make('receive', peer, root, root);
    const second = make('receive', other, root, root);
    const spoof = make('resolve', other, root, root, { pick: second.event_id });
    const forked = only([root, first, second, spoof]);
    expect(forked.conflict).toHaveLength(2);
    expect(allowedActions(forked, peer)).toEqual([]);
    expect(allowedActions(forked, owner)).toContain('resolve');
    const choice = make('resolve', owner, root, root, { pick: first.event_id });
    const winner = only([second, choice, first, root]);
    expect(winner.current.event.event_id).toBe(first.event_id);
    expect(allowedActions(winner, peer)).toContain('claim');
    expect(allowedActions(winner, other)).toEqual([]);
  });

  it('keeps agent authority separate from both local people and the relaying device', () => {
    const root = make('offer', owner, undefined, undefined, { device: peer.device_id, agent: agent.author_id });
    expect(allowedActions(only([root]), peer)).not.toContain('receive');
    expect(allowedActions(only([root]), agent)).toContain('receive');
    const receipt = make('receive', agent, root, root);
    expect(allowedActions(only([root, receipt]), peer)).toEqual([]);
    expect(allowedActions(only([root, receipt]), agent)).toEqual(['claim']);
    expect(projectHandoffs(profile, [{ ...root, author_kind: 'agent_note' }]).items).toHaveLength(0);
    expect(projectHandoffs(profile, [{ ...root, tags: [...root.tags, ...root.tags] }]).items).toHaveLength(0);
  });

  it('requires a complete, pinned page sequence and rejects mixed scopes', async () => {
    const root = make('offer', owner);
    const event = { ...make('receive', peer, root, root), local_seq: 2 };
    const page = vi.fn().mockResolvedValueOnce({ items: [event], highwater: 2, next_before: 2 })
      .mockResolvedValueOnce({ items: [root], highwater: 2, next_before: null });
    expect((await readHandoffs(profile, page)).items[0].current.action).toBe('receive');
    expect(page.mock.calls[1][1]).toMatchObject({ through: 2, before: 2 });
    await expect(readHandoffs(profile, async () => ({ items: [{ ...root, profile_id: uuid(99) }], highwater: 2, next_before: null }))).rejects.toThrow();
    await expect(readHandoffs(profile, async () => ({ items: [root], highwater: 2, next_before: 1 }))).rejects.toThrow();
  });

  it('reconciles a lost response after reopening without issuing a second capture or clearing a different profile', async () => {
    const journal = memoryIntentJournal();
    let receipt: BetaReceipt | null = null;
    const client = {
      capture: vi.fn(async (command: BetaCommand) => {
        receipt = { ...command, event_digest: 'a'.repeat(64), local_seq: 1, durability: 'local_committed', replayed: false };
        throw new Error('lost response');
      }),
      receipt: vi.fn(async () => receipt),
    };
    const command = handoffCommand(profile, { action: 'offer', body: '测试材料' });
    const store = new HandoffOutbox(journal, client, owner, profile);
    await expect(store.send(command)).rejects.toThrow();
    const restored = new HandoffOutbox(journal, client, owner, profile);
    expect((await restored.pending())?.event_id).toBe(command.event_id);
    expect(await new HandoffOutbox(journal, client, owner, uuid(11)).pending()).toBeNull();
    await expect(new HandoffOutbox(journal, client, { ...owner, author_id: uuid(11) }, profile).pending()).rejects.toThrow();
    expect((await restored.check(false, command))?.event_id).toBe(command.event_id);
    expect(client.capture).toHaveBeenCalledOnce();
    expect(await restored.pending()).toBeNull();
  });

  it('does not retry or forget another window’s replacement operation', async () => {
    const journal = memoryIntentJournal();
    const client = { receipt: vi.fn(async () => null), capture: vi.fn(async () => { throw new Error('unknown'); }) };
    const store = new HandoffOutbox(journal, client, owner, profile);
    const old = handoffCommand(profile, { action: 'offer', body: '旧请求' });
    const latest = handoffCommand(profile, { action: 'offer', body: '新请求' });
    await expect(store.send(old)).rejects.toThrow();
    await store.abandon(old);
    await expect(store.send(latest)).rejects.toThrow();
    await expect(store.check(true, old)).rejects.toThrow();
    await expect(store.abandon(old)).rejects.toThrow();
    expect(client.capture).toHaveBeenCalledTimes(2);
    expect(await store.pending()).toEqual(latest);
  });
});
