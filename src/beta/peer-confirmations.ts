import type { BetaPeer } from './peers-client';

export function pendingHistory(peer: BetaPeer) {
  if (peer.join_evidence === 'initial_pending') return '首次配对未完成，仍可核验其他设备转交的此来源记录。';
  if (peer.join_evidence === 'restricted_pending') return '本机暂不接收其他设备转交的此来源记录。请核对是否正在替换配对或缺少申请凭据。';
  return '本机配对待确认，尚不清楚对方的进度。';
}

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
