import type { BetaPeer } from './peers-client';

export function sourceConfirmations(peer: BetaPeer) {
  const positions = peer.source_confirmations;
  if (positions == null || peer.member_state !== 'ready') return null;
  let pending = 0;
  let unknown = 0;
  for (const source of positions) {
    if (source.confirmed_seq === null) unknown++;
    else pending += Math.max(0, source.held_seq - source.confirmed_seq);
  }
  const label = [
    pending > 0 ? `${pending} 条待确认` : '',
    unknown > 0 ? `${unknown} 个来源未回执` : '',
  ].filter(Boolean).join(' · ');
  return { positions, pending, unknown, label };
}
