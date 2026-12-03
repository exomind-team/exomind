/** Presentation-only agent identity for the "now" journal. Agent names are
 * not part of the event contract, so known fixture authors map to explicit
 * display identities and every other agent keeps the neutral record label. */
export interface BetaAgentIdentity {
  name: string;
  initial: string;
  hue: number;
}

export const BETA_VISUAL_AGENT_IDS = {
  materials: 'a0000000-0000-4000-8000-000000000001',
  research: 'a0000000-0000-4000-8000-000000000002',
  schedule: 'a0000000-0000-4000-8000-000000000003',
} as const;

const KNOWN_AGENTS: Record<string, BetaAgentIdentity> = {
  [BETA_VISUAL_AGENT_IDS.materials]: { name: '资料助手', initial: '资', hue: 265 },
  [BETA_VISUAL_AGENT_IDS.research]: { name: '研究助手', initial: '研', hue: 215 },
  [BETA_VISUAL_AGENT_IDS.schedule]: { name: '日程助手', initial: '日', hue: 150 },
};

function hashHue(value: string): number {
  let hash = 0;
  for (let index = 0; index < value.length; index += 1) {
    hash = (hash * 31 + value.charCodeAt(index)) >>> 0;
  }
  return 200 + (hash % 140);
}

export function betaAgentIdentity(authorId: string): BetaAgentIdentity {
  return KNOWN_AGENTS[authorId] ?? { name: 'Agent 记录', initial: 'A', hue: hashHue(authorId) };
}
