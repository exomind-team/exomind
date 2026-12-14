import { describe, expect, it } from 'vitest';
import { BetaDraftController } from '@/beta/drafts';
import { fakeClient, memoryStorage } from './fixtures';
import { activeTrigger, readReferences, memberChoices, type Member } from '@/beta/members';

const subject = '11111111-1111-4111-8111-111111111111';
const other = '22222222-2222-4222-8222-222222222222';
const target = { kind: 'member' as const, target: subject, start: 3, length: 3 };
const label = '🌱 @小林';
const create = (storage = memoryStorage(), client = fakeClient()) =>
  new BetaDraftController(client, 'device', storage, () => crypto.randomUUID(), () => 1234);

describe('structured references in the selected profile', () => {
  it('never delivers unselected text, guards reserved tags and separates # and @', () => {
    const draft = create();
    draft.setDraft('p', label);
    expect(readReferences(label, draft.snapshot().drafts.p.tags ?? [])).toEqual([]);
    expect(() => draft.setTags('p', ['ref1:member:' + subject + ':3:3'])).toThrow();
    expect(activeTrigger('联系 a@b', 6)).toBeNull();
    expect(activeTrigger('请 @小林', 5)).toEqual({ prefix: '@', start: 2, query: '小林' });
    expect(activeTrigger('看 #昨天', 5)).toEqual({ prefix: '#', start: 2, query: '昨天' });
    expect(activeTrigger('请@小林', 4)).toEqual({ prefix: '@', start: 1, query: '小林' });
  });
  it('keeps a picked UUID across restart, prefix edits, tagging, other profiles and send truncation', async () => {
    const storage = memoryStorage();
    const first = create(storage);
    first.setDraft('p', label, target);
    first.setTags('p', ['work']);
    first.setDraft('q', label);
    const client = fakeClient();
    const draft = create(storage, client);
    draft.setDraft('p', '  新' + label);
    expect(draft.snapshot().drafts.q.tags).toEqual([]);
    const row = draft.snapshot().drafts.p;
    expect(readReferences(row.text, row.tags ?? [])).toEqual([{ ...target, start: 6 }]);
    await draft.submit('p');
    expect(client.capture).toHaveBeenCalledWith(expect.objectContaining({
      text: '新' + label, tags: expect.arrayContaining(['work', 'ref1:member:' + subject + ':4:3']),
    }));
  });
  it('drops edited references without retargeting a matching name elsewhere', () => {
    const draft = create();
    draft.setDraft('p', label + ' @小林', target);
    draft.setDraft('p', '🌱 @小李 @小林');
    expect(draft.snapshot().drafts.p.tags).toEqual([]);
  });
  it('can keep the words while withdrawing a delivery target', () => {
    const draft = create();
    draft.setDraft('p', label, target);
    draft.detachReference('p', target);
    expect(draft.snapshot().drafts.p).toMatchObject({ text: label, tags: [] });
  });
  it('deduplicates devices, not same-named identities, and never selects pending members', () => {
    const card = { subject, name: '小林', alias: '小林', trusted: true, active: true, revision: 1 } as Member;
    const choices = memberChoices([card, { ...card, revision: 2, alias: '林老师' }, { ...card, subject: other }, { ...card, subject: 'third', trusted: false }]);
    expect(choices.map(member => member.subject)).toEqual([subject, other]);
    expect(choices[0].alias).toBe('林老师');
  });
});
