import { peerFailureHeadline } from './PeerStageTimeline';
import { sourceConfirmations } from './peer-confirmations';
import type { BetaPeer, BetaSyncStage } from './peers-client';

export const SYNC_STAGE_LABEL: Record<BetaSyncStage, string> = {
  dial: '建立 TCP 连接',
  tls: '核验 TLS 身份',
  probe: '检查档案变化',
  sync: '同步档案',
  save_route: '保存地址',
};

export type EdgeKind = 'synced' | 'ready' | 'pending' | 'revoked' | 'error' | 'connecting' | 'syncing' | 'paused' | 'stale';

const LABEL: Record<EdgeKind, string> = {
  synced: '已同步', ready: '待同步', pending: '待确认', revoked: '已撤销',
  error: '连接异常', connecting: '正在重连', syncing: '交换记录中', paused: '已暂停', stale: '上次读回',
};

function hasDeclinedSource(peer: BetaPeer) {
  return !!(peer.last_exchange?.declined_incoming?.length || peer.last_exchange?.declined_outgoing?.length);
}

export function peerEdge(peer: BetaPeer): EdgeKind {
  if (peer.member_state === 'revoked') return 'revoked';
  if (peer.member_state === 'pending') return 'pending';
  if (peer.member_issue) return 'error';
  if (peer.connection_state === 'connecting' || peer.connection_state === 'syncing') return peer.connection_state;
  const attempt = peer.last_outbound_attempt;
  if (attempt?.outcome === 'running') return attempt.current_stage === 'sync' ? 'syncing' : 'connecting';
  if (peer.connection_state === 'error' || peer.last_error_code) return 'error';
  if (peer.connection_state === 'idle' && peer.event_sync === 'complete' && peer.last_sync_at_ms !== null
    && !sourceConfirmations(peer)?.label) return 'synced';
  return 'ready';
}

function progress(peer: BetaPeer, edge: EdgeKind) {
  if (edge === 'stale') return '状态未更新，以下为上次读回的结果';
  if (edge === 'paused') return '设备同步已暂停';
  if (edge === 'revoked') return '同步已停止';
  if (edge === 'pending') return '尚未建立数据同步';
  if (peer.member_issue) return '本机授权需要处理';
  if (edge === 'connecting') return '正在连接';
  if (edge === 'syncing') return '正在同步记录';
  if (edge === 'error') return '连接需要处理';
  if (!peer.endpoints.length && peer.last_sync_at_ms === null) return '已配对，本机尚无保存的地址';
  if (peer.connection_state === 'waiting') return '等待设备恢复连接';
  if (peer.last_sync_at_ms === null) return '等待首次数据确认';
  if (hasDeclinedSource(peer)) return '上次交换有来源受限，其他记录仍可同步';
  if (sourceConfirmations(peer)?.label) return '部分记录等待对端确认';
  if (peer.event_sync !== 'complete') return '记录待补齐';
  if (peer.originals_sync === 'complete') return '记录与原件已补齐';
  if (peer.originals_sync === 'pending') return '记录已补齐，原件按需';
  return '记录已补齐，原件状态待确认';
}

export function describePeer(peer: BetaPeer, flags: { paused?: boolean; stale?: boolean }) {
  const edge = flags.stale ? 'stale' : flags.paused && peer.member_state !== 'revoked' ? 'paused' : peerEdge(peer);
  const membership = peer.member_state === 'revoked' ? '已撤销' : peer.member_state === 'pending' ? '待确认'
    : peer.member_issue ? '授权需核对' : '已配对';
  const membershipEvidence = peer.member_state === 'revoked' ? '成员资格已撤销'
    : peer.member_state === 'pending' ? '成员资格待确认'
    : peer.member_issue ? '本机成员行已保存，双方资格仍需核对' : '成员资格已接受';
  const latest = peer.last_outbound_attempt;
  const stopped = latest?.outcome === 'interrupted' && (latest.error_code === 'cancelled' || latest.error_code === 'stopped');
  const running = edge === 'connecting' || edge === 'syncing';
  const active = running && latest?.outcome === 'running' ? latest : null;
  const stage = active?.current_stage ? SYNC_STAGE_LABEL[active.current_stage] : null;
  const failure = edge === 'error' && !stopped ? peerFailureHeadline(peer) : null;
  const denied = peer.last_error_code === 'membership_denied';
  const confirmations = sourceConfirmations(peer);
  const headline = stage ?? (edge === 'error' && stopped ? '本次同步已停止'
    : edge === 'error' && denied ? '交换被拒绝'
    : edge === 'ready' && hasDeclinedSource(peer) ? '部分来源受限'
    : edge === 'ready' && confirmations?.label ? '等待回执'
    : edge === 'ready' && peer.connection_state === 'waiting' ? '等待重连'
    : edge === 'ready' && peer.event_sync === 'pending' ? '记录待补齐' : LABEL[edge]);
  return {
    edge, membership, membershipEvidence, failure, headline, active, stage, confirmations,
    detail: edge === 'error' && stopped ? '本次同步已停止，已提交的记录保留' : progress(peer, edge),
    sent: peer.last_exchange?.sent_facts ?? '未知',
    received: peer.last_exchange?.received_facts ?? '未知',
  };
}
