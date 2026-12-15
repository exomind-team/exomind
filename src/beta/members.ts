import type { BetaEvent, BetaPage, BetaQuery } from './client';

export interface Member {
  subject: string;
  name: string;
  alias: string;
  device_id: string;
  instance_id: string;
  event_id: string;
  kind: BetaEvent['author_kind'];
  program: boolean;
  public_key: string;
  fingerprint: string;
  revision: number;
  trusted: boolean;
  active: boolean;
}
export interface MemberDirectory {
  instance_id: string;
  profile_id: string;
  subject: string | null;
  members: Member[];
  truncated: boolean;
}
export type MemberAction =
  | { action: 'publish'; name: string; alias: string; program: boolean; grant_id: string | null }
  | { action: 'trust'; event_id: string; fingerprint: string }
  | { action: 'forget'; subject: string; device_id: string }
  | { action: 'request_login'; subject: string }
  | { action: 'approve_login'; request: string; check: string }
  | { action: 'accept_login'; response: string }
  | { action: 'cancel_login' | 'local_identity' };
export interface MemberResult { packet?: string | null; check?: string | null; event_id?: string | null }
export interface MemberClient {
  directory(profile: string): Promise<MemberDirectory>;
  mentions(profile: string, query: BetaQuery): Promise<BetaPage>;
  verified(profile: string, ids: string[]): Promise<string[]>;
  manage?(profile: string, action: MemberAction): Promise<MemberResult>;
}

export interface ObjectReference {
  kind: 'member' | 'timeblock';
  target: string;
  start: number;
  length: number;
}

const marker = /^ref1:(member|timeblock):([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}):(\d+):(\d+)$/;
export function referenceTag(ref: ObjectReference) {
  return `ref1:${ref.kind}:${ref.target}:${ref.start}:${ref.length}`;
}
export const reservedTag = (tag: string) => /^(?:id1\.|ref1:|to1:|外心交接\.v1$)/.test(tag);
export function readReferences(text: string, tags: readonly string[]) {
  const result: ObjectReference[] = [];
  for (const tag of tags) {
    const match = marker.exec(tag);
    if (!match) continue;
    const [, kind, target, offset, size] = match;
    const start = Number(offset);
    const length = Number(size);
    if (length < 2 || length > 256 || start + length > text.length || text[start] !== (kind === 'member' ? '@' : '#')) continue;
    result.push({ kind: kind === 'member' ? 'member' : 'timeblock', target, start, length });
  }
  return result.sort((left, right) => left.start - right.start);
}

export function rebaseReferences(previous: string, next: string, tags: readonly string[], picked?: ObjectReference): string[] {
  const plain = tags.filter(tag => !reservedTag(tag));
  const refs = readReferences(previous, tags);
  if (refs.length) {
    let first = 0;
    while (first < previous.length && previous[first] === next[first]) first++;
    let suffix = 0;
    while (suffix + first < Math.min(previous.length, next.length) && previous[previous.length - 1 - suffix] === next[next.length - 1 - suffix]) suffix++;
    for (const ref of refs) {
      if (ref.start + ref.length <= first) plain.push(referenceTag(ref));
      else if (ref.start >= previous.length - suffix) plain.push(referenceTag({ ...ref, start: ref.start + next.length - previous.length }));
    }
  }
  if (picked) {
    const encoded = referenceTag(picked);
    if (!readReferences(next, [encoded]).length) throw new Error('引用位置已变化，请重新选择');
    return [...plain.filter(tag => !readReferences(next, [tag]).some(ref => ref.start === picked.start)), encoded];
  }
  return plain;
}

export function activeTrigger(text: string, offset: number) {
  const match = /(?:^|[\s，。！？、（：\u3400-\u9fff])([@#])([^@#\s\[\]()]{0,32})$/u.exec(text.slice(0, offset));
  if (!match) return null;
  return { prefix: match[1], query: match[2], start: offset - match[2].length - 1 };
}

export function groupMembers(members: Member[]) {
  const groups = new Map<string, Member[]>();
  const credentials = new Map<string, Set<string>>();
  for (const card of members) {
    const key = JSON.stringify([card.subject, card.kind, card.public_key]);
    const cards = groups.get(key) ?? [];
    cards.push(card);
    groups.set(key, cards);
    const keys = credentials.get(card.subject) ?? new Set<string>();
    keys.add(key);
    credentials.set(card.subject, keys);
  }
  return [...groups].map(([key, cards]) => ({
    key, cards, representative: cards.find(card => card.trusted && card.active) ?? cards.find(card => card.trusted) ?? cards[0],
    conflict: (credentials.get(cards[0].subject)?.size ?? 0) > 1,
  }));
}

export function ownCard(directory: MemberDirectory | undefined, device: string) {
  const cards = directory?.members.filter(card => card.subject === directory.subject && card.kind === 'human' && card.trusted);
  return cards?.find(card => card.device_id === device) ?? cards?.find(card => card.active) ?? cards?.[0];
}

export function memberChoices(members: Member[]) {
  const actors = new Map<string, Member>();
  for (const card of members) {
    if (!card.trusted || !card.active) continue;
    const current = actors.get(card.subject);
    if (!current || current.revision < card.revision || (current.revision === card.revision && current.event_id < card.event_id)) actors.set(card.subject, card);
  }
  return [...actors.values()];
}

export function assertDirectory(profile: string, result: MemberDirectory) {
  if (!result || result.profile_id !== profile || !result.instance_id || !Array.isArray(result.members)
      || result.members.length > 800 || result.members.some(member => !member.subject || !member.instance_id
        || typeof member.alias !== 'string' || typeof member.name !== 'string' || typeof member.active !== 'boolean'
        || typeof member.trusted !== 'boolean' || typeof member.fingerprint !== 'string' || !member.device_id
        || !Number.isSafeInteger(member.revision) || !['human','agent_note'].includes(member.kind))) {
    throw new Error('成员资料与当前档案不符');
  }
  return result;
}
