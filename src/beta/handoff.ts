import { betaUuid } from './initialization';
import type { BetaCommand, BetaEvent } from './client';

export const HANDOFF_TAG = '外心交接.v1';
export const handoffLabels = {
  offer: '发起交接', receive: '签收', claim: '认领', start: '开始处理', return: '回传结果',
  accept: '验收通过', revise: '退回修改', cancel: '撤回交接', resolve: '选择接续记录',
} as const;
export const handoffStages = {
  offer: '待签收', receive: '已签收', claim: '已认领', start: '处理中', return: '待验收',
  accept: '已验收', revise: '待修改', cancel: '已撤回', resolve: '已选定分支',
} as const;
export type HandoffAction = keyof typeof handoffLabels;
export type HandoffActor = Pick<BetaEvent, 'device_id' | 'author_id' | 'author_kind'>;
export interface HandoffInput {
  action: HandoffAction;
  body: string;
  root?: string;
  prior?: string;
  device?: string;
  agent?: string;
  source?: string;
  pick?: string;
}
export interface HandoffStep extends HandoffInput { event: BetaEvent }
export interface HandoffItem {
  root: HandoffStep;
  current: HandoffStep;
  handler?: HandoffActor;
  history: HandoffStep[];
  conflict: HandoffStep[];
  alternatives: HandoffStep[];
}
const fields = ['root', 'prior', 'device', 'agent', 'source', 'pick'] as const;
export const validHandoffId = (id: unknown): id is string => typeof id === 'string'
  && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id)
  && id !== '00000000-0000-0000-0000-000000000000';
export const sameActor = (left: HandoffActor, right: HandoffActor) => left.author_kind === right.author_kind
  && left.author_id === right.author_id && left.device_id === right.device_id;

function validShape(input: HandoffInput) {
  if (!Object.prototype.hasOwnProperty.call(handoffLabels, input.action) || !input.body.trim()
    || new TextEncoder().encode(input.body).length > 16_384
    || fields.some(field => input[field] !== undefined && !validHandoffId(input[field]))) return false;
  if (input.action === 'offer') return !input.root && !input.prior && !input.pick && (!input.agent || !!input.device);
  return !!input.root && !!input.prior && !input.device && !input.agent && !input.source
    && (input.action === 'resolve') === !!input.pick;
}

export function handoffCommand(profile: string, input: HandoffInput): BetaCommand {
  if (!validHandoffId(profile) || !validShape(input)) throw new Error('请核对交接对象、内容与前序记录');
  const tags = [HANDOFF_TAG, `action.${input.action}`];
  for (const field of fields) if (input[field]) tags.push(`${field}.${input[field]}`);
  return { command_id: betaUuid(), event_id: betaUuid(), profile_id: profile,
    occurred_at_ms: Date.now(), text: input.body.trim(), tags };
}

export function parseHandoff(event: BetaEvent): HandoffStep | null {
  if (!Array.isArray(event.tags) || !event.tags.includes(HANDOFF_TAG) || typeof event.text !== 'string'
    || !validHandoffId(event.event_id) || !validHandoffId(event.profile_id)
    || !validHandoffId(event.device_id) || !validHandoffId(event.author_id)
    || !['human', 'agent_note'].includes(event.author_kind)) return null;
  const values = new Map<string, string>();
  for (const tag of event.tags) {
    if (typeof tag !== 'string') return null;
    const index = tag.indexOf('.');
    const key = tag.slice(0, index);
    const value = tag.slice(index + 1);
    if (index < 1 || !value || values.has(key) || (tag !== HANDOFF_TAG && key !== 'action'
      && !fields.some(field => field === key))) return null;
    values.set(key, value);
  }
  const action = values.get('action') as HandoffAction;
  const step: HandoffStep = { event, action, body: event.text };
  for (const field of fields) if (values.has(field)) step[field] = values.get(field);
  return validShape(step) && (action !== 'offer' || event.author_kind === 'human') ? step : null;
}

export function allowedActions(item: HandoffItem, actor: HandoffActor): HandoffAction[] {
  const owner = sameActor(item.root.event, actor);
  if (item.conflict.length) return owner ? ['resolve'] : [];
  const progress = item.current.action;
  if (progress === 'accept' || progress === 'cancel') return [];
  const actions: HandoffAction[] = [];
  if (progress === 'offer') {
    const target = item.root;
    const matches = !target.device || target.device === actor.device_id;
    const role = target.agent ? actor.author_kind === 'agent_note' && target.agent === actor.author_id : actor.author_kind === 'human';
    if (matches && role) actions.push('receive');
  } else if (progress === 'return') {
    if (owner) actions.push('accept', 'revise');
  } else if (item.handler && sameActor(item.handler, actor)) {
    if (progress === 'receive') actions.push('claim');
    if (progress === 'claim' || progress === 'revise') actions.push('start');
    if (progress === 'start') actions.push('return');
  }
  if (owner) actions.push('cancel');
  return actions;
}

export function projectHandoffs(profile: string, events: BetaEvent[]) {
  const seen = new Map<string, string>();
  const roots: HandoffStep[] = [];
  const children = new Map<string, HandoffStep[]>();
  let ignored = 0;
  for (const event of events) {
    if (event.profile_id !== profile) continue;
    const digest = seen.get(event.event_id);
    if (digest !== undefined) {
      if (digest !== event.digest) throw new Error('同一交接记录的摘要冲突，请核对来源');
      continue;
    }
    seen.set(event.event_id, event.digest);
    const step = parseHandoff(event);
    if (!step) { ignored++; continue; }
    if (step.action === 'offer') roots.push(step);
    else {
      const siblings = children.get(step.prior!) ?? [];
      siblings.push(step);
      children.set(step.prior!, siblings);
    }
  }
  const visited = new Set<string>();
  const items = roots.map(root => {
    const item: HandoffItem = { root, current: root, history: [root], conflict: [], alternatives: [] };
    while (true) {
      const siblings = (children.get(item.current.event.event_id) ?? []).filter(step => step.root === root.event.event_id);
      if (!siblings.length) break;
      const valid: HandoffStep[] = [];
      const choices: HandoffStep[] = [];
      for (const step of siblings) {
        visited.add(step.event.event_id);
        if (step.action === 'resolve' && sameActor(root.event, step.event)) choices.push(step);
        else if (allowedActions(item, step.event).includes(step.action)) valid.push(step);
        else ignored++;
      }
      if (!valid.length) { ignored += choices.length; break; }
      valid.sort((left, right) => left.event.event_id.localeCompare(right.event.event_id));
      let next = valid[0];
      if (valid.length > 1) {
        const ids = new Set(valid.map(step => step.event.event_id));
        const decisions = choices.filter(choice => ids.has(choice.pick!));
        ignored += choices.length - decisions.length;
        const picks = new Set(decisions.map(choice => choice.pick));
        if (picks.size !== 1) {
          item.conflict = valid;
          item.alternatives.push(...decisions);
          break;
        }
        next = valid.find(step => step.event.event_id === decisions[0].pick)!;
        item.alternatives.push(...valid.filter(step => step !== next));
        item.history.push(...decisions);
      } else ignored += choices.length;
      if (next.action === 'receive') item.handler = next.event;
      item.history.push(next);
      item.current = next;
    }
    return item;
  });
  const detached = [...children.values()].flat().filter(step => !visited.has(step.event.event_id)).length;
  items.sort((left, right) => right.current.event.local_seq - left.current.event.local_seq);
  return { items, ignored, detached };
}
