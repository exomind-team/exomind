import { useId, useState, type ReactNode } from 'react';
import { ArrowLeft, ArrowRight, ArrowRightLeft, ChevronRight, CircleCheck, CircleDashed, CirclePause, CircleX, Clock3, Laptop, Link2, Radio, ShieldAlert } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { describePeer, type EdgeKind } from './peer-observation';
import type { BetaPeer } from './peers-client';

export { peerEdge } from './peer-observation';

const SIGNAL = {
  synced: CircleCheck, ready: Link2, pending: Clock3, revoked: CircleX,
  error: ShieldAlert, connecting: Radio, syncing: ArrowRightLeft, paused: CirclePause, stale: CircleDashed,
} satisfies Record<EdgeKind, typeof Clock3>;

function syncLine(peer: BetaPeer, now: number): string {
  if (peer.last_sync_at_ms === null) return peer.member_state === 'ready' ? '尚未确认首次同步' : '还没有数据往来';
  const seconds = Math.max(0, Math.round((now - peer.last_sync_at_ms) / 1000));
  if (seconds < 60) return `${seconds} 秒前确认过同步`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} 分钟前确认过同步`;
  return `${Math.round(minutes / 60)} 小时前确认过同步`;
}

export type PeerView = 'lanes' | 'matrix';

type TopologyProps = {
  localLabel: string;
  peerLabel?: (peer: BetaPeer) => string;
  peers: readonly BetaPeer[];
  now: number;
  view?: PeerView;
  paused?: boolean;
  stale?: boolean;
  selectedDeviceId?: string | null;
  onSelect?: (peer: BetaPeer, button: HTMLButtonElement) => void;
  activity?: (peer: BetaPeer) => ReactNode;
  action?: (peer: BetaPeer) => ReactNode;
};

export function PeerTopology({
  localLabel, peerLabel, peers, now, onSelect, selectedDeviceId, paused = false, stale = false,
  view = 'lanes', activity, action,
}: TopologyProps) {
  const [expanded, setExpanded] = useState<string | null>(null);
  const listId = useId();
  if (!peers.length) return null;
  return <div data-testid="peer-topology" className="peer-topology" data-view={view}>
    <div className="peer-origin">
      <span className="peer-origin-mark"><Laptop aria-hidden="true"/></span>
      <div><strong>{localLabel}</strong><p>上次交换新增的记录</p></div>
    </div>
    {view === 'matrix' && <div className="peer-matrix-labels" aria-hidden="true">
      <span>对端设备</span><span>发出</span><span>收到</span><span>记录状态</span>
    </div>}
    <ul aria-label="设备拓扑">
      {peers.map((peer, index) => {
        const label = peerLabel?.(peer) ?? peer.effective_alias;
        const id = peer.device_id;
        const model = describePeer(peer, { stale, paused });
        const Signal = SIGNAL[model.edge];
        const selected = selectedDeviceId === id;
        const open = expanded === id;
        const known = !!peer.last_exchange;
        const awaiting = model.membership === model.headline;
        const description = `${listId}-${index}`;
        return <li key={id} data-testid={`peer-lane-${id}`} className="peer-lane"
          data-selected={selected} data-edge={model.edge} data-measured={known}>
          <Button variant="ghost" type="button" className="peer-lane-select"
            aria-label={onSelect ? `查看 ${label} 的同步与恢复操作` : `${open ? '收起' : '展开'} ${label} 的连接阶段`}
            aria-describedby={`${description}-member ${description}-out ${description}-in ${description}-signal ${description}-activity`}
            aria-expanded={onSelect ? undefined : open} aria-pressed={onSelect ? selected : undefined}
            onClick={event => onSelect ? onSelect(peer, event.currentTarget) : setExpanded(open ? null : id)}>
            <span className="peer-node">
              <strong>{label}</strong>
              <span id={`${description}-member`}>{model.membership}</span>
            </span>
            <span className="peer-transfer peer-out" id={`${description}-out`}>
              <span><span className="peer-transfer-label">发出 </span>{model.sent}</span><ArrowRight aria-hidden="true"/>
            </span>
            <span className="peer-transfer peer-in" id={`${description}-in`}>
              <ArrowLeft aria-hidden="true"/><span><span className="peer-transfer-label">收到 </span>{model.received}</span>
            </span>
            <span className="peer-signal" id={`${description}-signal`}><Signal aria-hidden="true"/>
              <span>{awaiting ? model.edge === 'revoked' ? '同步停止' : '等待对方确认' : model.headline}</span>
            </span>
            <ChevronRight className="peer-enter" aria-hidden="true"/>
          </Button>
          <div className="peer-lane-bottom">
            <div className="peer-lane-activity" id={`${description}-activity`}>
              <span>{syncLine(peer, now)}</span>
              {activity?.(peer)}
              {model.confirmations?.label && <p className="peer-working">发往对端 · {model.confirmations.label}</p>}
            </div>
            {action?.(peer)}
          </div>
          {open && <div data-testid={`topology-detail-${id}`} className="peer-evidence">
            <p>成员资格：{peer.member_state === 'ready' ? '已接受' : peer.member_state === 'pending' ? '待确认' : '已撤销'}</p>
            <p>连接状态：{model.detail}</p>
            <p>记录补齐：{peer.event_sync === 'complete' ? '已完成' : '未完成'}</p>
            {peer.last_error_code && <p role="status" className="text-destructive">最近错误：{peer.last_error_code}</p>}
          </div>}
        </li>;
      })}
    </ul>
    <p className="peer-legend">按本机收发方向统计。0 表示当次没有新增，未知表示尚无交换读数。</p>
  </div>;
}
