import { useState } from 'react';
import type { BetaPeer } from './peers-client';

/** One picture of who is connected to this device, built only from what the
 * Host reports.
 *
 * The point is the shape, not decoration: an edge is solid when the peer can
 * actually sync right now, dashed when the pairing exists but cannot carry
 * data yet, and cut when it is revoked. Nothing animates "connecting" — the
 * Host either reported a sync or it did not, and a spinner would claim work
 * that may not be happening (P08). */

type EdgeKind = 'synced' | 'ready' | 'pending' | 'revoked' | 'error';

const EDGE_LABEL: Record<EdgeKind, string> = {
  synced: '已同步',
  ready: '已配对，待同步',
  pending: '等待对方确认',
  revoked: '已撤销',
  error: '连接失败',
};

const EDGE_GLYPH: Record<EdgeKind, string> = {
  synced: '━━',
  ready: '──',
  pending: '┈┈',
  revoked: '✕ ',
  error: '⚠ ',
};

const EDGE_TONE: Record<EdgeKind, string> = {
  synced: 'text-emerald-600 dark:text-emerald-400',
  ready: 'text-sky-600 dark:text-sky-400',
  pending: 'text-amber-600 dark:text-amber-500',
  revoked: 'text-muted',
  error: 'text-destructive',
};

export function peerEdge(peer: BetaPeer): EdgeKind {
  if (peer.member_state === 'revoked') return 'revoked';
  if (peer.connection_state === 'error' || peer.last_error_code) return 'error';
  if (peer.member_state === 'pending') return 'pending';
  if (peer.event_sync === 'complete' && peer.last_sync_at_ms !== null) return 'synced';
  return 'ready';
}

/** Ties a timestamp to the text the user reads. A peer that never synced has
 * no "last confirmed" time, and saying so beats showing a blank. */
function syncLine(peer: BetaPeer, now: number): string {
  if (peer.last_sync_at_ms === null) return peer.member_state === 'ready' ? '尚未确认首次同步' : '还没有数据往来';
  const seconds = Math.max(0, Math.round((now - peer.last_sync_at_ms) / 1000));
  if (seconds < 60) return `${seconds} 秒前确认过同步`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} 分钟前确认过同步`;
  return `${Math.round(minutes / 60)} 小时前确认过同步`;
}

export function PeerTopology({
  localLabel,
  peers,
  now,
  onSelect,
  selectedDeviceId,
}: {
  localLabel: string;
  peers: readonly BetaPeer[];
  now: number;
  onSelect?: (deviceId: string) => void;
  selectedDeviceId?: string | null;
}) {
  const [expanded, setExpanded] = useState<string | null>(selectedDeviceId ?? null);
  if (peers.length === 0) return null;

  const select = (deviceId: string) => {
    const next = expanded === deviceId ? null : deviceId;
    setExpanded(next);
    if (next) onSelect?.(next);
  };

  return <div className="space-y-3" data-testid="peer-topology">
    <p className="text-xs font-medium text-secondary">拓扑（每条边是一种真实状态）</p>
    <ul className="space-y-1" aria-label="设备拓扑">
      {peers.map(peer => {
        const kind = peerEdge(peer);
        const open = expanded === peer.device_id;
        return <li key={peer.device_id} className="space-y-1">
          <p className="flex flex-wrap items-center gap-2 text-xs">
            <span className="font-medium text-foreground">{localLabel}</span>
            <span className={`font-mono ${EDGE_TONE[kind]}`} aria-hidden="true">{EDGE_GLYPH[kind]}</span>
            <span className={EDGE_TONE[kind]}>{EDGE_LABEL[kind]}</span>
            <button type="button" className="min-h-6 rounded px-1 text-left font-medium text-foreground underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              aria-expanded={open}
              aria-label={`${open ? '收起' : '展开'} ${peer.effective_alias} 的连接阶段`}
              onClick={() => select(peer.device_id)}>
              {peer.effective_alias}
            </button>
            <span className="text-muted">{syncLine(peer, now)}</span>
          </p>
          {open && <div className="ml-4 border-l border-border-subtle pl-3 text-xs text-secondary" data-testid={`topology-detail-${peer.device_id}`}>
            <p>成员资格：{peer.member_state === 'ready' ? '已接受' : peer.member_state === 'pending' ? '待确认' : '已撤销'}</p>
            <p>连接状态：{peer.connection_state === 'idle' ? '空闲'
              : peer.connection_state === 'connecting' ? '正在连接'
              : peer.connection_state === 'syncing' ? '正在同步'
                : peer.connection_state === 'waiting' ? '等待恢复' : '需要处理'}</p>
            <p>记录补齐：{peer.event_sync === 'complete' ? '已完成' : '未完成'}</p>
            {peer.last_error_code && <p className="text-destructive">最近错误：{peer.last_error_code}</p>}
          </div>}
        </li>;
      })}
    </ul>
    <p className="text-xs text-muted">边的形态只反映服务已报告的状态；没有报告的不画成“正在连接”。</p>
  </div>;
}
