import { validateReceipt, type BetaClient, type BetaCommand, type BetaEvent, type BetaPage, type BetaQuery } from './client';
import { HANDOFF_TAG, parseHandoff, projectHandoffs, sameActor, validHandoffId, type HandoffActor } from './handoff';
import type { LocalIntentJournal } from './local-intent-journal';

type ReadPage = (profile: string, query: BetaQuery, tag: string) => Promise<BetaPage>;

export async function currentWriter(client: BetaClient, profile: string, device: string): Promise<HandoffActor> {
  const writer = await client.handoffs?.writer(profile);
  if (!writer || writer.profile_id !== profile || writer.device_id !== device || writer.author_kind !== 'human'
    || !validHandoffId(writer.author_id) || !validHandoffId(device)) throw new Error('当前档案的写入身份未能核对');
  return { device_id: device, author_kind: 'human', author_id: writer.author_id };
}

export async function readHandoffs(profile: string, page: ReadPage, signal?: AbortSignal) {
  let through: number | undefined;
  let before: number | undefined;
  const records: BetaEvent[] = [];
  for (let index = 0; index < 64; index++) {
    signal?.throwIfAborted();
    const batch = await page(profile, { limit: 100, through, before }, HANDOFF_TAG);
    signal?.throwIfAborted();
    through ??= batch.highwater;
    if (!Number.isSafeInteger(through) || through < 0 || through !== batch.highwater || batch.items.length > 100) {
      throw new Error('交接快照已变化，请重新读取');
    }
    let prior = before ?? through + 1;
    for (const record of batch.items) {
      if (record.profile_id !== profile || !record.tags.includes(HANDOFF_TAG) || !Number.isSafeInteger(record.local_seq)
        || record.local_seq <= 0 || record.local_seq >= prior) throw new Error('交接记录的档案或顺序不一致');
      prior = record.local_seq;
      records.push(record);
    }
    if (batch.next_before === null) return { ...projectHandoffs(profile, records), through };
    if (!batch.items.length || batch.next_before !== prior) throw new Error('交接分页未推进，请重新读取');
    before = batch.next_before;
  }
  throw new Error('交接记录超过本次读取上限。仍可从当下按交接标签查看原始记录。');
}

export class HandoffOutbox {
  private readonly key: string;
  constructor(private journal: LocalIntentJournal, private client: Pick<BetaClient, 'capture' | 'receipt'>,
    private actor: HandoffActor, private profile: string) {
    this.key = 'exomind:beta:handoffs:' + JSON.stringify([actor.device_id, profile]);
  }
  private async change(previous: string | null, next: string) {
    if (this.journal.compareWrite) return this.journal.compareWrite(this.key, previous, next);
    if (await this.journal.read(this.key) !== previous) throw new Error('另一窗口已更新这条交接，请刷新');
    await this.journal.write(this.key, next);
  }
  private decode(raw: string | null): BetaCommand | null {
    if (raw === null || raw === 'null') return null;
    const entry = JSON.parse(raw);
    const command = entry?.command;
    if (entry?.version !== 1 || !entry.actor || !sameActor(entry.actor, this.actor)
      || command?.profile_id !== this.profile || !validHandoffId(command.command_id)
      || !Number.isSafeInteger(command.occurred_at_ms) || typeof command.text !== 'string'
      || !Array.isArray(command.tags) || command.tags.some((tag: unknown) => typeof tag !== 'string')
      || Object.keys(command).some(key => !['profile_id', 'event_id', 'command_id', 'text', 'occurred_at_ms', 'tags'].includes(key))
      || !parseHandoff({ ...command, ...this.actor })) {
      throw new Error('待查交接的档案、作者或内容不匹配，原请求已保留');
    }
    return command;
  }
  async pending() { return this.decode(await this.journal.read(this.key)); }
  private requireMatch(command: BetaCommand | null, expected: BetaCommand) {
    if (!command || command.command_id !== expected.command_id || command.event_id !== expected.event_id
      || command.profile_id !== expected.profile_id || command.text !== expected.text
      || command.occurred_at_ms !== expected.occurred_at_ms || JSON.stringify(command.tags) !== JSON.stringify(expected.tags)) {
      throw new Error('待查请求已变化，请重新核对');
    }
    return command;
  }
  async abandon(expected: BetaCommand) {
    const raw = await this.journal.read(this.key);
    const command = this.requireMatch(this.decode(raw), expected);
    const receipt = await this.client.receipt(this.profile, command.command_id);
    if (receipt) validateReceipt(receipt, command);
    await this.change(raw, 'null');
    return receipt;
  }
  async send(command: BetaCommand) {
    const previous = await this.journal.read(this.key);
    if (this.decode(previous)) throw new Error('请先查证上次交接');
    const raw = JSON.stringify({ version: 1, actor: this.actor, command });
    const fixed = this.decode(raw)!;
    await this.change(previous, raw);
    return this.submit(fixed, raw);
  }
  private async submit(command: BetaCommand, raw: string) {
    const receipt = validateReceipt(await this.client.capture(command), command);
    await this.change(raw, 'null');
    return receipt;
  }
  async check(resend: boolean, expected: BetaCommand) {
    const raw = await this.journal.read(this.key);
    const command = this.requireMatch(this.decode(raw), expected);
    const result = await this.client.receipt(this.profile, command.command_id);
    if (!result) {
      if (!resend || !raw) return null;
      this.requireMatch(await this.pending(), expected);
      return this.submit(command, raw);
    }
    const receipt = validateReceipt(result, command);
    await this.change(raw, 'null');
    return receipt;
  }
}
