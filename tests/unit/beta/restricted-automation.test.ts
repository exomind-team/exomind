import { describe, expect, it, vi } from 'vitest';
import { serializeBetaCitation } from '@/beta/citation-markers';
import type { BetaCommand, BetaEvent } from '@/beta/client';
import { referenceTag } from '@/beta/members';
import { AutomationGateway } from '../../../scripts/dev/beta-automation/gateway';
import { answerMentions, reportChanges } from '../../../scripts/dev/beta-automation/programs';
import { B, C, D, P, Q, R } from './timeblock-fixtures';
import { deferred, saved } from './fixtures';

const quote = serializeBetaCitation({
  profileId: P, eventId: C, kind: 'annotation', text: 'A 选段', start: 0, end: 4, prefix: '', suffix: 'B 私密段落', comment: '私密批注',
});
function request(): BetaEvent {
  return { event_id: R, profile_id: P, device_id: D, author_id: D, author_kind: 'human',
    local_seq: 11, digest: 'a'.repeat(64), occurred_at_ms: 100, text: `@助手 请解释\n${quote}`,
    tags: [referenceTag({ kind: 'member', target: B, start: 0, length: 3 }), '私人标签'],
    originals: [{ name: '私人附件' }] as unknown as BetaEvent['originals'] };
}

function setup() {
  const gateway = new AutomationGateway();
  const capture = vi.fn(async (command: BetaCommand) => saved(command));
  const receipt = vi.fn(async (): Promise<ReturnType<typeof saved> | null> => null);
  const issuer = { profile: P, subject: B, after: 10, capture, receipt, allows: () => true };
  const listener = gateway.issue(issuer, ['mentions', 'reply', 'excerpt']);
  const reader = gateway.issue({ ...issuer, subject: C }, ['mentions']);
  const reporter = gateway.issue({ ...issuer, subject: R }, ['publish']);
  return { gateway, listener, reporter, reader, capture, receipt };
}

describe('restricted programs with simulated upstreams', () => {
  it('isolates the approved snapshot, forbids unrelated reads and replies only to its own request', async () => {
    const { gateway, listener, reader, reporter, capture } = setup();
    const event = request();
    const grant = { event: event.event_id, digest: event.digest, selected: 'A 选段', target: B };
    gateway.offerVerifiedMention(listener, event, grant);
    gateway.offerVerifiedMention(listener, event, grant);
    const inbox = gateway.read(listener);
    expect(inbox).toHaveLength(1);
    expect(inbox[0]).toEqual({ id: expect.any(String), question: '@助手 请解释', excerpt: 'A 选段' });
    expect(JSON.stringify(inbox)).not.toMatch(/私密|私人|exomind-|ref1:/);
    expect(gateway.read(reader)).toEqual([]);
    expect(() => gateway.read(reporter)).toThrow();
    expect(() => gateway.read('fake')).toThrow();
    await expect(gateway.reply(reader, inbox[0].id, '冒领')).rejects.toThrow();
    await expect(gateway.reply(listener, C, '伪造')).rejects.toThrow();
    await expect(gateway.publish(listener, 'notice', '广播')).rejects.toThrow();
    const model = vi.fn(async () => '模拟回答');
    const responder = gateway.responder(listener);
    expect(Object.keys(responder).sort()).toEqual(['answer', 'read']);
    expect(Object.keys(gateway.publisher(reporter))).toEqual(['publish']);
    expect(() => gateway.responder(reader)).toThrow();
    expect(() => gateway.publisher(listener)).toThrow();
    await answerMentions(responder, { model, allowModel: false });
    expect(model).not.toHaveBeenCalled();
    await Promise.all([answerMentions(responder, { model, allowModel: true }),
      answerMentions(responder, { model, allowModel: true })]);
    await answerMentions(responder, { model, allowModel: true });
    expect(model).toHaveBeenCalledExactlyOnceWith({ question: '@助手 请解释', excerpt: 'A 选段' });
    expect(capture).toHaveBeenCalledTimes(1);
    expect(capture.mock.calls[0][0].text).toContain(`exomind-beta://event/${P}/${R}`);
    expect(capture.mock.calls[0][0].text).not.toContain('私密');
    expect(capture.mock.calls[0][0].tags).toEqual([]);
    gateway.revoke(listener);
    expect(() => responder.read()).toThrow();
    expect(() => gateway.read(listener)).toThrow();
    expect(gateway.read(reader)).toEqual([]);
  });

  it('rejects history, stale sharing, another profile, ordinary words and mentions inside nested material', () => {
    const { gateway, listener } = setup();
    const event = request();
    for (const change of [{ profile_id: Q }, { local_seq: 10 }, { tags: [] },
      { text: quote }, { text: '@助手 [全文](exomind-beta://event/secret)' },
      { text: '@助手 ' + quote + quote }]) {
      gateway.offerVerifiedMention(listener, { ...event, ...change });
    }
    expect(gateway.read(listener)).toEqual([]);
    gateway.offerVerifiedMention(listener, event, { event: R, digest: 'changed', target: B, selected: 'B 私密段落' });
    expect(gateway.read(listener)[0]).toEqual({ id: expect.any(String), question: '@助手 请解释' });
  });

  it('checks revocation again before publishing model output and preserves other identities', async () => {
    const { gateway, listener, reporter, capture } = setup();
    gateway.offerVerifiedMention(listener, request());
    const answer = deferred<string>();
    const model = vi.fn(() => answer.promise);
    const work = answerMentions(gateway.responder(listener), { model, allowModel: true });
    await Promise.resolve();
    expect(model).toHaveBeenCalledOnce();
    gateway.revoke(listener);
    answer.resolve('迟到的文字');
    await expect(work).rejects.toThrow();
    expect(capture).not.toHaveBeenCalled();
    await gateway.publish(reporter, 'transition-1', '等待确认');
    expect(capture).toHaveBeenCalledOnce();
  });

  it('recovers a committed reply without running the model a second time', async () => {
    const { gateway, listener, capture, receipt } = setup();
    gateway.offerVerifiedMention(listener, request());
    const responder = gateway.responder(listener);
    const options = { allowModel: true, model: vi.fn(async () => '一次回答') };
    capture.mockRejectedValueOnce(new Error('lost'));
    await expect(answerMentions(responder, options)).rejects.toThrow();
    receipt.mockResolvedValueOnce(saved(capture.mock.calls[0][0]));
    await answerMentions(responder, options);
    expect(options.model).toHaveBeenCalledOnce();
    expect(capture).toHaveBeenCalledOnce();
    expect(responder.read()).toEqual([]);
  });

  it('deduplicates observations by occurrence, reports a snapshot honestly and reconciles a lost receipt', async () => {
    const { gateway, reporter, capture, receipt } = setup();
    const change = { id: 'event-1', alias: '构建', at: 100, previous: '运行中', current: '等待确认', body: '线程私密正文' };
    capture.mockRejectedValueOnce(new Error('lost'));
    const port = gateway.publisher(reporter);
    await expect(reportChanges(port, [change])).rejects.toThrow();
    const first = capture.mock.calls[0][0];
    receipt.mockResolvedValueOnce(saved(first));
    await reportChanges(port, [change, change, { ...change, id: 'event-2', at: 200 },
      { ...change, id: 'event-3', at: 300, previous: null }]);
    expect(receipt).toHaveBeenCalledWith(P, first.command_id);
    expect(capture).toHaveBeenCalledTimes(3);
    const texts = capture.mock.calls.map(([command]) => command.text);
    expect(texts.join('')).not.toContain('线程私密正文');
    expect(texts[2]).not.toContain('→');
    expect(texts[2]).toContain('当前');
    await expect(gateway.publish(reporter, 'event-1', '篡改')).rejects.toThrow();
  });
});
