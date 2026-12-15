import type { AutomationGateway, Question } from './gateway';

type Model = (input: Question) => Promise<string>;

export async function answerMentions(
  port: ReturnType<AutomationGateway['responder']>,
  options: { allowModel: boolean; model: Model },
) {
  if (!options.allowModel) return;
  for (const { id } of port.read()) {
    await port.answer(id, options.model);
  }
}

interface Change {
  id: string;
  alias: string;
  previous: string | null;
  current: string;
  at: number;
}

export async function reportChanges(
  port: ReturnType<AutomationGateway['publisher']>,
  changes: readonly Change[],
) {
  for (const { id, alias, previous, current, at } of changes) {
    if (previous === current) continue;
    const summary = previous === null ? `当前为${current}` : `${previous} → ${current}`;
    await port.publish(id, `${alias} · ${summary} · ${new Date(at).toISOString()}`);
  }
}
