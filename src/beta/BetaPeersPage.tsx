import { useLayoutEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRightLeft, ChevronDown, Grid2X2, Inbox, Laptop, Plus, RefreshCw, ShieldAlert } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { PageShell } from '@/ui/app/components/PageShell';
import { BetaEnvironmentAliasSetting } from './BetaEnvironmentAliasSetting';
import { readBetaMessageClipboard, writeBetaMessageClipboard } from './beta-message-clipboard';
import { useBetaNow } from './date-clock';
import { useBetaDeviceNames } from './device-names';
import { describePeer } from './peer-observation';
import type { BetaEnvironmentAlias, BetaPeer, BetaPeersClient } from './peers-client';
import { PeerDiagnosticStream } from './PeerDiagnosticStream';
import { PeerInspector } from './PeerInspector';
import { PeerPairingWorkspace, usePeerOutbox, type PairingSection } from './PeerPairingWorkspace';
import { PeerElapsed, PeerRetry } from './PeerSyncDetails';
import { PeerTopology, type PeerView } from './PeerTopology';
import { peerKey, usePeerController, type PeerController } from './usePeerController';
import { useBetaViewActive } from './view-activity';
import './beta-peers.css';

type PageProps = {
  peers: BetaPeersClient | null;
  profileId: string;
  profileName: string;
  runtimeId: string;
  deviceId: string;
  onJoined: (profileId: string) => Promise<void>;
  onEventsChanged?: (profileId: string) => void;
  visible?: boolean;
  copyText?: (value: string) => Promise<void>;
  readClipboardText?: () => Promise<string>;
};

function selectionKey(peer: BetaPeer) {
  return `${peer.device_id}:${peer.fingerprint_sha256}`;
}

function PeerActivity({ controller, peer, active }: { controller: PeerController; peer: BetaPeer; active: boolean }) {
  const manual = controller.syncRequestFor(peer);
  const model = describePeer(peer, { stale: controller.historical, paused: !controller.status?.network_enabled });
  const attempt = model.active;
  const latest = peer.last_outbound_attempt;
  const pending = manual && !manual.outcome;
  const showRetry = active && !controller.historical && controller.status?.network_enabled && !attempt && !pending;
  const previousError = peer.last_error_code && !model.failure && (attempt || pending);
  return <div className="peer-activity">
    {pending && <span role="status">同步请求处理中</span>}
    {attempt ? <>
      <span>{attempt.manual ? '手动' : '后台'}拨号 · {attempt.current_address || '地址未知'}</span>
      {active && <PeerElapsed startedAt={attempt.started_at_ms}/>}
    </> : pending ? active && <PeerElapsed startedAt={manual.startedAt}/>
      : model.failure ? <span role="status" className="text-destructive">{model.headline} · 查看原因</span>
      : manual?.outcome === 'failed' ? <span role="status" className="text-destructive">上次手动请求未确认</span>
      : latest?.finished_at_ms != null ? <span>上次{latest.manual ? '手动' : '后台'}拨号 · {latest.finished_at_ms - latest.started_at_ms} ms</span>
      : <span>{peer.history_gaps?.length ? `转交缺口 ${peer.history_gaps.length} 项` : `保存地址 ${peer.endpoints.length} 个`}</span>}
    {previousError && <span>上次异常 · {peer.last_error_code}</span>}
    {showRetry && peer.retry_after_ms != null && controller.statusReadAt != null &&
      <PeerRetry delay={peer.retry_after_ms} observedAt={controller.statusReadAt}/>}
  </div>;
}

function PeerDashboard({ controller, label, localLabel, active, onPair, onReplace, issuing }: {
  controller: PeerController;
  label: (peer: BetaPeer) => string;
  localLabel: string;
  active: boolean;
  onPair: (section?: PairingSection) => void;
  onReplace: (peer: BetaPeer) => void;
  issuing: boolean;
}) {
  const { status, historical, observing, received, receivedError, repairs, repairsError } = controller;
  const [view, setView] = useState<PeerView>('lanes');
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [inspecting, setInspecting] = useState(false);
  const [visited, setVisited] = useState<ReadonlySet<string>>(new Set());
  const inspector = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const now = useBetaNow(active && observing);
  const [later, setLater] = useState<ReadonlySet<string>>(new Set());
  const request = active && observing && !historical && !issuing && status?.network_enabled
    ? received.find(item => item.profile_id === controller.profileId && !later.has(item.invitation_id)
        && item.expires_at_unix_ms > now && status.peers.some(peer =>
          peer.device_id === item.sender_device_id && peer.fingerprint_sha256 === item.sender_fingerprint_sha256
          && peer.member_state === 'ready' && !peer.member_issue))
    : undefined;
  function deferRequest() {
    if (request) setLater(previous => new Set([...previous, request.invitation_id].slice(-32)));
  }
  const members = status?.peers ?? [];
  const chosen = members.find(peer => selectionKey(peer) === selectedKey);
  const selected = chosen ?? members[0];
  const alerts = members.filter(peer => ['pending', 'error'].includes(describePeer(peer, {}).edge));
  const open = inspecting && !!chosen;
  function select(peer: BetaPeer, button: HTMLButtonElement) {
    trigger.current = button;
    setSelectedKey(selectionKey(peer));
    setVisited(previous => new Set(previous).add(peerKey(peer)));
    setInspecting(true);
    if (open && chosen === peer) inspector.current?.querySelector<HTMLElement>('.peer-inspector')?.focus();
  }
  function close() {
    setInspecting(false);
    trigger.current?.focus({ preventScroll: true });
  }
  useLayoutEffect(() => {
    if (open) inspector.current?.querySelector<HTMLElement>('.peer-inspector')?.focus({ preventScroll: true });
  }, [open, selectedKey]);
  useLayoutEffect(() => {
    if (selectedKey && !chosen) {
      setSelectedKey(null);
      setInspecting(false);
    }
  }, [chosen, selectedKey]);

  return <div hidden={!active} className="peer-dashboard" data-inspecting={open} data-empty={!members.length}>
    {request && <Dialog open onOpenChange={value => { if (!value) deferRequest(); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>已配对设备发来邀请</DialogTitle>
          <DialogDescription>「{controller.profileName}」收到新的邀请。请先核对来源，检查邀请不会替换当前授权。</DialogDescription>
        </DialogHeader>
        <div className="space-y-1 break-all text-sm">
          <p>设备 {request.sender_alias || request.sender_device_id}</p>
          <p>指纹 {request.sender_fingerprint_sha256}</p>
          <p>有效至 {new Date(request.expires_at_unix_ms).toLocaleString()}</p>
        </div>
        <div className="peer-actions">
          <Button variant="outline" onClick={deferRequest}>稍后处理</Button>
          <Button onClick={() => { deferRequest(); onPair('inbox'); }}>前往核对或忽略</Button>
        </div>
      </DialogContent>
    </Dialog>}
    <div className="peer-overview" tabIndex={0} aria-label="设备关系总览">
      {(received.length > 0 || receivedError) && <Button variant="ghost" className="peer-attention" onClick={() => onPair('inbox')}>
        <Inbox/>{receivedError ? '邀请暂未更新，查看详情' : `收到 ${received.length} 份邀请，前往核对`}
      </Button>}
      {(repairs.length > 0 || repairsError) && <Button variant="ghost" className="peer-attention" onClick={() => onPair('recovery')}>
        <ShieldAlert/>{repairsError ? '配对自检失败，前往恢复' : `${repairs.length} 条配对需要恢复`}
      </Button>}
      {members.length > 0 && <>
        <div className="peer-toolbar">
          <h2>设备关系 <span>{members.length}</span></h2>
          <div className="peer-view" role="group" aria-label="设备关系视图">
            <Button size="sm" variant="ghost" aria-pressed={view === 'lanes'} onClick={() => setView('lanes')}><ArrowRightLeft/>通道</Button>
            <Button size="sm" variant="ghost" aria-pressed={view === 'matrix'} onClick={() => setView('matrix')}><Grid2X2/>矩阵</Button>
          </div>
        </div>
        <PeerTopology peers={members} now={now} localLabel={localLabel} peerLabel={label} view={view}
          paused={!status?.network_enabled} stale={historical} selectedDeviceId={selected?.device_id} onSelect={select}
          activity={peer => <PeerActivity controller={controller} peer={peer} active={active && observing}/>}
          action={peer => {
            const blocked = controller.syncBlocked(peer);
            if (peer.member_state !== 'ready' || peer.member_issue) {
              return <Button variant="outline" size="sm" onClick={event => select(peer, event.currentTarget)}>
                {peer.member_state === 'pending' ? '核对配对' : '查看授权'}
              </Button>;
            }
            return <Button size="sm" variant="outline" aria-label={`立即同步 ${label(peer)}`}
              aria-disabled={!!blocked} onClick={() => { if (!blocked) void controller.requestSync(peer); }}>
              <RefreshCw/>立即同步
            </Button>;
          }}/>
      </>}
      {status && !members.length && <section className="peer-empty">
        <Laptop size={32} aria-hidden="true"/>
        <h2>{localLabel}</h2>
        <p>还没有其他设备加入。</p>
        <p>把另一台设备接入同一份档案。可从附近设备发出邀请，也可以粘贴收到的邀请。</p>
        <Button variant="outline" onClick={() => onPair('discovery')}><Plus/>添加第一台设备</Button>
      </section>}
      <PeerDiagnosticStream controller={controller}/>
      {status && <p className="peer-footnote">
        {historical ? '上次读回' : '本机读回'} {controller.statusReadAt == null ? '时间未知' : new Date(controller.statusReadAt).toLocaleTimeString()}
        {alerts.length > 0 && ` · ${alerts.length} 台需要核对`}
      </p>}
    </div>
    {open && <button type="button" className="peer-inspector-dismiss" aria-label="返回设备关系" tabIndex={-1} onClick={close}/>}
    {members.map(peer => {
      const key = peerKey(peer);
      if (peer !== members[0] && peer !== selected && !visited.has(key)) return null;
      return <div key={key} className="peer-inspector-slot" hidden={peer !== selected} ref={peer === selected ? inspector : null}>
        <PeerInspector peer={peer} controller={controller} label={label(peer)} now={now} active={active && observing && peer === selected}
          onClose={close} onReplace={() => onReplace(peer)} issuing={issuing}/>
      </div>;
    })}
  </div>;
}

function ConnectedPeersPage({ peers, visible = true, copyText = writeBetaMessageClipboard,
  readClipboardText = readBetaMessageClipboard, ...context }: PageProps & { peers: BetaPeersClient }) {
  const { deviceId, profileId, profileName, onJoined } = context;
  const observing = useBetaViewActive(visible);
  const controller = usePeerController({ ...context, peers, observing, copyText });
  const { status, statusError, networkBusy, refreshing } = controller;
  const outbox = usePeerOutbox(controller);
  const [pairing, setPairing] = useState(!profileId);
  const [destination, setDestination] = useState<PairingSection>();
  const [alias, setAlias] = useState<BetaEnvironmentAlias | null>(null);
  const names = useBetaDeviceNames(deviceId);
  const localName = names.label(deviceId, alias?.device_id === deviceId ? alias.effective_alias : undefined);
  const localLabel = localName === '本机' ? localName : `本机 · ${localName}`;
  function openPairing(section?: PairingSection) {
    setDestination(section);
    setPairing(true);
  }
  return <PageShell title="设备同步" className="beta-now-app peer-page" headerClassName="peer-header" contentClassName="peer-content"
    headerAction={profileId && <div className="peer-header-actions">
      <Button variant="ghost" size="icon" aria-label="刷新同步状态" disabled={refreshing}
        onClick={controller.refreshStatus}><RefreshCw size={16}/></Button>
      <Button className="peer-primary" size="sm" onClick={() => pairing ? setPairing(false) : openPairing()}>
        {pairing ? <><ArrowLeft/>返回设备</> : <><Plus/>配对设备</>}
      </Button>
    </div>}>
    <div className="peer-context">
      <details className="peer-local">
        <summary aria-label="本机名称与地址">
          <Laptop aria-hidden="true"/><strong>{profileName || '尚未打开档案'}</strong><ChevronDown size={14} aria-hidden="true"/>
        </summary>
        <div className="peer-local-details">
          <BetaEnvironmentAliasSetting peers={peers} deviceId={deviceId} onAlias={setAlias} copyText={copyText}/>
          <dl>
            <div><dt>设备身份</dt><dd>{deviceId}</dd></div>
            <div><dt>当前同步地址</dt><dd data-testid="beta-local-sync-addresses">
              {status?.local_addresses.length ? status.local_addresses.map(address => <p key={address}>{address}</p>)
                : status?.network_enabled === false ? '设备同步已关闭' : '尚未确认可用的同步地址'}
            </dd></div>
          </dl>
          <p>这些地址供已授权设备连接。本机 HTTP 服务地址可在「当下」标题上方查看。</p>
        </div>
      </details>
      {status && <div className="peer-toggle">
        <span>{networkBusy ? '切换中…' : status.network_enabled ? '自动同步' : '同步已暂停'}</span>
        <Switch aria-label="设备同步" checked={status.network_enabled} disabled={networkBusy || !!statusError}
          onCheckedChange={enabled => void controller.setNetwork(enabled)}/>
      </div>}
    </div>
    {profileId && !status && !statusError && <p role="status" className="peer-feedback">正在读取设备状态…</p>}
    {(statusError || (controller.historical && status && observing)) && <div className="peer-feedback">
      <p role="alert" className="text-destructive">{statusError ? `设备状态读取失败${status ? '，以下为上次确认结果' : ''}：${statusError}` : '设备状态已过期，以下为上次读回。'}</p>
      <Button variant="outline" size="sm" disabled={refreshing} onClick={controller.refreshStatus}>重读设备状态</Button>
    </div>}
    {controller.networkError && <p role="alert" className="peer-feedback text-destructive">{controller.networkError}</p>}
    {controller.networkNotice && <p role="status" className="peer-feedback">{controller.networkNotice}</p>}
    {profileId && <PeerDashboard controller={controller} active={!pairing} localLabel={localLabel} onPair={openPairing}
      label={peer => names.label(peer.device_id, peer.effective_alias)} issuing={!!outbox.busy}
      onReplace={peer => { openPairing('outbox'); void outbox.issue({ kind: 'create', replace: peer.device_id }); }}/>}
    <PeerPairingWorkspace controller={controller} outbox={outbox} active={pairing} destination={destination} onJoined={onJoined} readClipboardText={readClipboardText}/>
  </PageShell>;
}

export function BetaPeersPage(props: PageProps) {
  if (!props.peers) return <PageShell title="设备同步"><p className="px-5 py-8 text-sm text-secondary">
    此连接尚未提供设备同步管理。独立应用会使用本机服务连接设备。
  </p></PageShell>;
  if (!props.runtimeId || !props.deviceId) return <PageShell title="设备同步">
    <p role="status" className="px-5 py-8 text-sm text-secondary">本机服务尚未就绪，请在当下页面完成连接后继续。</p>
  </PageShell>;
  return <ConnectedPeersPage key={`${props.deviceId}:${props.runtimeId}:${props.profileId}`} {...props} peers={props.peers}/>;
}
