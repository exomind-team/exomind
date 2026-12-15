import type { BetaClient, BetaCommand, BetaEvent } from '../../../src/beta/client';
import { parseBetaCitationBody } from '../../../src/beta/citation-markers';
import { readReferences } from '../../../src/beta/members';
import { buildBetaMessageReferenceUri } from '../../../src/beta/message-references';

type Permission = 'mentions' | 'excerpt' | 'reply' | 'publish';
type Issuer = Pick<BetaClient, 'capture' | 'receipt'> & {
  profile: string; subject: string; after: number; allows: (operation: Permission) => boolean;
};
type Approval = { event: string; digest: string; selected: string; target: string };
export type Question = { question: string; excerpt?: string };
type Request = { id: string; event: string; input: Question; work?: Promise<void> };
type Write = { command: BetaCommand; done: boolean; flight?: Promise<void> };
type Seat = {
  issuer: Issuer;
  permissions: Set<Permission>;
  inbox: Map<string, Request>;
  writes: Map<string, Write>;
};

function project(issuer: Issuer, event: BetaEvent, approval?: Approval): Question | undefined {
  if (event.profile_id !== issuer.profile || event.local_seq <= issuer.after || event.author_kind !== 'human') return;
  const parts = parseBetaCitationBody(event.text);
  const quotes = parts.filter(part => part.type === 'citation');
  const prose = parts.filter(part => part.type === 'text');
  if (quotes.length > 1 || prose.some(part => /exomind-(?:beta|citation):/i.test(part.text))) return;
  const mentions = readReferences(event.text, event.tags).filter(ref => ref.kind === 'member');
  if (!mentions.length || mentions.some(ref => ref.target !== issuer.subject
    || !prose.some(part => ref.start >= part.start && ref.start + ref.length <= part.end))) return;
  const question = prose.map(part => part.text).join(' ').trim();
  const quote = quotes[0]?.citation;
  if (quote && quote.profileId === issuer.profile && approval?.target === issuer.subject
      && approval.event === event.event_id && approval.digest === event.digest
      && approval.selected === quote.text && !/exomind-(?:beta|citation):/i.test(quote.text)) {
    return { question, excerpt: quote.text };
  }
  return { question };
}

export class AutomationGateway {
  readonly #sessions = new Map<string, Seat>();

  issue(issuer: Issuer, permissions: Permission[]) {
    if (!Number.isSafeInteger(issuer.after) || issuer.after < 0 || !issuer.profile || !issuer.subject
        || (!permissions.includes('mentions') && permissions.some(value => value === 'excerpt' || value === 'reply'))) {
      throw new Error('接入范围无效');
    }
    const token = crypto.randomUUID();
    this.#sessions.set(token, { issuer: { ...issuer }, permissions: new Set(permissions), inbox: new Map(), writes: new Map() });
    return token;
  }

  revoke(token: string) {
    this.#sessions.delete(token);
  }

  responder(token: string) {
    this.#require(token, 'mentions');
    this.#require(token, 'reply');
    return Object.freeze({
      read: () => this.read(token),
      answer: (id: string, model: (input: Question) => Promise<string>) => this.#answer(token, id, model),
    });
  }

  publisher(token: string) {
    this.#require(token, 'publish');
    return Object.freeze({
      publish: (occurrence: string, text: string) => this.publish(token, occurrence, text),
    });
  }

  #require(token: string, permission: Permission) {
    const seat = this.#sessions.get(token);
    if (!seat?.permissions.has(permission) || !seat.issuer.allows(permission)) throw new Error('无权限');
    return seat;
  }

  offerVerifiedMention(token: string, event: BetaEvent, approval?: Approval) {
    const seat = this.#require(token, 'mentions');
    if ([...seat.inbox.values()].some(request => request.event === event.event_id)) return;
    const input = project(seat.issuer, event,
      seat.permissions.has('excerpt') && seat.issuer.allows('excerpt') ? approval : undefined);
    if (!input) return;
    if (seat.inbox.size >= 256) throw new Error('请求队列已满');
    const id = crypto.randomUUID();
    seat.inbox.set(id, { id, event: event.event_id, input });
  }

  read(token: string) {
    const seat = this.#require(token, 'mentions');
    return [...seat.inbox.values()].filter(request => !seat.writes.get('reply/' + request.event)?.done)
      .map(({ id, input }) => seat.issuer.allows('excerpt') ? { id, ...input } : { id, question: input.question });
  }

  async #answer(token: string, id: string, model: (input: Question) => Promise<string>) {
    const seat = this.#require(token, 'reply');
    const request = seat.inbox.get(id);
    if (!request) throw new Error('无权限');
    if (request.work) return request.work;
    const key = 'reply/' + request.event;
    const pending = seat.writes.get(key);
    if (pending) return this.#submit(token, 'reply', key, pending.command.text);
    request.work = Promise.resolve().then(async () => {
      const current = this.#require(token, 'mentions');
      this.#require(token, 'reply');
      const text = await model(current.issuer.allows('excerpt') ? { ...request.input } : { question: request.input.question });
      if (typeof text !== 'string' || !text.trim()) throw new Error('没有可提交的回答');
      await this.reply(token, id, text);
    });
    try { await request.work; } finally { request.work = undefined; }
  }

  async reply(token: string, id: string, answer: string) {
    const seat = this.#require(token, 'reply');
    const request = seat.inbox.get(id);
    if (!request) throw new Error('无权限');
    const uri = buildBetaMessageReferenceUri({ profileId: seat.issuer.profile, eventId: request.event });
    return this.#submit(token, 'reply', 'reply/' + request.event, `> 引用：[原请求](${uri})\n${answer}`);
  }

  async publish(token: string, occurrence: string, text: string) {
    return this.#submit(token, 'publish', 'publish/' + occurrence, text);
  }

  async #submit(token: string, permission: Permission, key: string, text: string) {
    const seat = this.#require(token, permission);
    let write = seat.writes.get(key);
    if (write && write.command.text !== text) throw new Error('相同操作的内容已变化');
    if (!write) {
      if (seat.writes.size >= 512) throw new Error('待核对操作过多');
      write = { command: { profile_id: seat.issuer.profile, command_id: crypto.randomUUID(),
        event_id: crypto.randomUUID(), occurred_at_ms: Date.now(), text, tags: [] }, done: false };
      seat.writes.set(key, write);
      return this.#commit(token, permission, write, false);
    }
    if (write.done) return;
    if (write.flight) return write.flight;
    return this.#commit(token, permission, write, true);
  }

  async #commit(token: string, permission: Permission, write: Write, reconcile: boolean) {
    const { issuer } = this.#require(token, permission);
    const { command } = write;
    const execute = async () => {
      const prior = reconcile ? await issuer.receipt(issuer.profile, command.command_id) : null;
      this.#require(token, permission);
      const receipt = prior ?? await issuer.capture(structuredClone(command));
      if (receipt.command_id !== command.command_id || receipt.event_id !== command.event_id
          || receipt.profile_id !== issuer.profile || receipt.durability !== 'local_committed') {
        throw new Error('写入结果待核对');
      }
      write.done = true;
    };
    write.flight = execute();
    try { await write.flight; } finally { write.flight = undefined; }
  }
}
