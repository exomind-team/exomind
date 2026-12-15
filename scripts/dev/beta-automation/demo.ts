import { strict as assert } from 'node:assert';
import { serializeBetaCitation } from '../../../src/beta/citation-markers';
import type { BetaCommand, BetaReceipt } from '../../../src/beta/client';
import { referenceTag } from '../../../src/beta/members';
import { AutomationGateway } from './gateway';
import { answerMentions, reportChanges } from './programs';

const profile = crypto.randomUUID();
const author = crypto.randomUUID();
const assistant = crypto.randomUUID();
const reporter = crypto.randomUUID();
const event = crypto.randomUUID();
const digest = 'a'.repeat(64);
const receipts = new Map<string, BetaReceipt>();
const outputs: { subject: string; text: string }[] = [];

function simulatedHost(subject: string) {
  return {
    subject, profile, after: 0,
    allows: () => true,
    async capture(command: BetaCommand): Promise<BetaReceipt> {
      assert.equal(command.profile_id, profile);
      const known = receipts.get(command.command_id);
      if (known) return { ...known, replayed: true };
      outputs.push({ subject, text: command.text });
      const receipt: BetaReceipt = {
        profile_id: profile, command_id: command.command_id, event_id: command.event_id,
        event_digest: digest, local_seq: outputs.length, durability: 'local_committed', replayed: false,
      };
      receipts.set(command.command_id, receipt);
      return receipt;
    },
    async receipt(scope: string, id: string) {
      assert.equal(scope, profile);
      return receipts.get(id) ?? null;
    },
  };
}

const gateway = new AutomationGateway();
const inbox = gateway.issue(simulatedHost(assistant), ['mentions', 'excerpt', 'reply']);
const notices = gateway.issue(simulatedHost(reporter), ['publish']);
const selected = '最终一致性';
const marker = serializeBetaCitation({ kind: 'annotation', profileId: profile, eventId: crypto.randomUUID(),
  text: selected, start: 0, end: selected.length, prefix: '', suffix: '未分享的后半段', comment: '内部批注' });
const request = {
  profile_id: profile, device_id: crypto.randomUUID(), event_id: event, author_id: author,
  author_kind: 'human' as const, local_seq: 1, occurred_at_ms: Date.now(), digest,
  text: `@研究员 请解释这个概念\n${marker}`,
  tags: [referenceTag({ kind: 'member', target: assistant, start: 0, length: 4 })],
};
const responder = gateway.responder(inbox);
const publisher = gateway.publisher(notices);
assert.deepEqual(responder.read(), []);
for (let attempt = 0; attempt < 2; attempt++) {
  gateway.offerVerifiedMention(inbox, request, { event, digest, target: assistant, selected });
}
await answerMentions(responder, {
  allowModel: true,
  async model(input) {
    assert.deepEqual(input, { question: '@研究员 请解释这个概念', excerpt: selected });
    return '模拟回答：各副本在更新停止并完成交换后得到一致结果。';
  },
});
const update = { id: 'demo-1', alias: '构建验证', previous: '运行中', current: '等待确认', at: Date.now() };
await reportChanges(publisher, [update, update]);
assert.deepEqual(outputs.map(output => output.subject), [assistant, reporter]);
assert.ok(outputs[0].text.includes(event));
assert.ok(!JSON.stringify(outputs).includes('未分享'));
gateway.revoke(inbox);
assert.throws(() => responder.read());
console.log('隔离样例通过。重复提及产生一条关联回复，重复状态变化产生一条播报。撤权后读取被拒绝。');
