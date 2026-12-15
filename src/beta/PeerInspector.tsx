import { useState, type ReactNode } from 'react';
import { Pause, RefreshCw, ShieldOff, Trash2, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { EventTimestamp } from '@/ui/app/components/EventTimestamp';
import { BetaDeviceName } from './BetaDeviceName';
import { BetaDiagnosticCopy } from './BetaDiagnosticCopy';
import { errorMessage } from './drafts';
import { describePeer } from './peer-observation';
import { pendingHistory, sourceConfirmations } from './peer-confirmations';
import { PeerAddressList } from './PeerAddressList';
import { PeerStageTimeline } from './PeerStageTimeline';
import { PeerElapsed, PeerRetry, PeerSyncAddressInput, PeerSyncDetails } from './PeerSyncDetails';
import { useBetaDateDisplayMode } from './preferences';
import type { BetaPeer } from './peers-client';
import { peerKey, type PeerController } from './usePeerController';

const ALIAS_SOURCE: Record<BetaPeer['alias_source'], string> = {
  custom: '自定义名称', os_default: '系统默认名称', stable_id: '稳定短标识',
};

function aliasState(peer: BetaPeer) {
  if (peer.alias_verification === 'confirmed') {
    const at = peer.alias_confirmed_at_ms === null ? '' : `，确认于 ${new Date(peer.alias_confirmed_at_ms).toLocaleString()}`;
    return `名称与配对身份一致${at}`;
  }
  return peer.alias_verification === 'signed' ? '名称签名有效，等待与配对设备核对' : '尚未收到签名名称，当前显示稳定短标识';
}

function ReceiptSummary({ peer, deviceId, renderTime }: {
  peer: BetaPeer;
  deviceId: string;
  renderTime: (at: number) => ReactNode;
}) {
  const gaps = peer.history_gaps;
  const confirmations = sourceConfirmations(peer);
  const exchange = peer.last_exchange;
  const complete = (value?: boolean | null) => value == null ? '未知' : value ? '已补齐' : '待补齐';
  return <div className="peer-receipts">
    <p>数据同步：{peer.last_sync_at_ms === null
      ? peer.member_state === 'ready' ? '尚未确认' : peer.member_state === 'pending' ? '等待成员资格确认' : '已停止'
      : <><span>上次数据同步确认 </span>{renderTime(peer.last_sync_at_ms)}</>}</p>
    <dl>
      <div><dt>本机时间块</dt><dd>{complete(exchange?.local_projection_complete)}</dd></div>
      <div><dt>对端时间块</dt><dd>{complete(exchange?.peer_projection_complete)}</dd></div>
      <div><dt>原件</dt><dd>{peer.originals_sync === 'unknown' ? '未知' : complete(peer.originals_sync === 'complete')}</dd></div>
      <div><dt>转交缺口</dt><dd>{gaps ? `${gaps.length} 项` : '未知'}</dd></div>
    </dl>
    {!!(exchange?.declined_incoming?.length || exchange?.declined_outgoing?.length) && <div className="peer-evidence">
      <strong>上次交换受限的记录来源</strong>
      {exchange.declined_incoming?.map(source => <p key={`in-${source}`}>
        本机未接收 · <BetaDeviceName localDeviceId={deviceId} deviceId={source}/>
      </p>)}
      {exchange.declined_outgoing?.map(source => <p key={`out-${source}`}>
        对端未接收 · <BetaDeviceName localDeviceId={deviceId} deviceId={source}/>
      </p>)}
      <p>请在未接收的一端核对该来源的授权。与当前设备的直连可以继续使用。</p>
    </div>}
    <details>
      <summary>对端确认位置</summary>
      {confirmations?.positions.length ? <>
        <p>{confirmations.label || '这些来源的已知位置均有回执'}。没有回执时，仍需到对端核对记录是否已保存。</p>
        <ul aria-label="按记录来源核对确认位置">
          {confirmations.positions.map(source => <li key={source.origin_device_id}>
            <span>记录来源 · {source.origin_device_id === deviceId ? '本机' : <BetaDeviceName localDeviceId={deviceId} deviceId={source.origin_device_id}/>}</span>
            <p>本机持有 {source.held_seq} · 对端{source.confirmed_seq === null ? '尚无确认' : `已确认 ${source.confirmed_seq}`}</p>
          </li>)}
        </ul>
      </> : <p>{confirmations ? '没有需要核对的来源位置。' : '本机服务未报告逐来源的确认位置。'}</p>}
      <p>只列本机持有的其他来源，不含接收设备自己写入的记录。</p>
    </details>
    {gaps && gaps.length > 0 ? <details>
      <summary>部分历史还不能完整中转（{gaps.length} 项）</summary>
      <p>部分历史尚未取得可验证的转交证明。可让原始来源设备上线并核对授权，现有资料保留。</p>
      {gaps.map(gap => <div key={`${gap.direction}:${gap.origin_device_id}`} className="peer-evidence">
        <p>记录来源 · <BetaDeviceName localDeviceId={deviceId} deviceId={gap.origin_device_id}/></p>
        <p>{gap.direction === 'to_peer' ? '本机 → 对方' : '对方 → 本机'} · 保存位置 {gap.materialized_seq} · 可验证转交位置 {gap.available_seq ?? '尚未建立'}</p>
      </div>)}
    </details> : <p>转交缺口只核对来源证明。对端是否收到记录需另查确认位置。</p>}
  </div>;
}

type InspectorProps = {
  peer: BetaPeer;
  label: string;
  controller: PeerController;
  now: number;
  active: boolean;
  onClose: () => void;
  onReplace: () => void;
  issuing: boolean;
};

function MemberControls({ peer, label, controller, onReplace, issuing, active }: InspectorProps) {
  const { peers, profileId, profileName, lifecycle, isCurrent, refresh, historical } = controller;
  const [confirm, setConfirm] = useState<'remove' | 'revoke' | 'replace' | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const removing = confirm === 'remove';
  const replacing = confirm === 'replace';
  const disabled = busy || historical;

  async function submit(action: 'remove' | 'revoke' | 'cancel') {
    const owner = lifecycle.current;
    if (!owner || disabled) return;
    setError('');
    setBusy(true);
    try {
      if (action === 'remove' && peers.removeMember) await peers.removeMember(profileId, peer.device_id, peer.member_generation);
      else if (action === 'revoke') await peers.revoke(profileId, peer.device_id, peer.member_generation);
      else if (action === 'cancel' && peers.cancelJoin && peer.member_state === 'pending') {
        if (peer.pending_revision) await peers.cancelJoin(profileId, peer.device_id, peer.member_generation, peer.pending_revision);
        else await peers.cancelJoin(profileId, peer.device_id);
      }
      else throw new Error('本机服务暂未提供此操作。');
      if (!isCurrent(owner)) return;
      setConfirm(null);
      await refresh(owner);
    } catch (failure) {
      if (isCurrent(owner)) setError(errorMessage(failure));
    } finally {
      if (isCurrent(owner)) setBusy(false);
    }
  }

  return <details className="peer-member-controls">
    <summary>连接详情</summary>
    <dl>
      <div><dt>实例名来源：{ALIAS_SOURCE[peer.alias_source]}</dt><dd>{aliasState(peer)}</dd></div>
      <div><dt>设备身份</dt><dd>{peer.device_id}</dd></div>
      <div><dt>身份指纹</dt><dd>{peer.fingerprint_sha256}</dd></div>
      <div><dt>授权版本</dt><dd>{peer.member_generation}</dd></div>
      {peer.last_error_code && <div><dt>最近错误</dt><dd>{peer.last_error_code}</dd></div>}
      {!!peer.endpoints.length && <div><dt>连接地址</dt><dd>{peer.endpoints.join('、')}</dd></div>}
    </dl>
    <div className="peer-actions">
      <Button variant="outline" size="sm" disabled={disabled || issuing} onClick={() => setConfirm('replace')}>重新授权此设备</Button>
      {peer.member_state !== 'revoked' && <Button variant="ghost" size="sm" disabled={disabled} onClick={() => setConfirm('revoke')}>
        <ShieldOff/>撤销设备授权
      </Button>}
      {peer.member_state === 'pending' && peers.cancelJoin && <Button variant="ghost" size="sm"
        data-testid={`peer-cancel-${peer.device_id}`} disabled={disabled} onClick={() => void submit('cancel')}>取消配对</Button>}
      {peers.removeMember && (peer.member_state !== 'pending' || !peers.cancelJoin) && <Button variant="ghost" size="sm" data-testid={`peer-remove-${peer.device_id}`}
        disabled={disabled} onClick={() => setConfirm('remove')}><Trash2/>删除配对</Button>}
    </div>
    <p>重新授权会立即暂停这台设备的旧授权，并生成新邀请。对方确认后才能恢复直连。</p>
    {busy && <p role="status">正在处理这条配对…</p>}
    {!confirm && error && <p role="alert" className="text-destructive">{error}</p>}
    <Dialog open={!!confirm && active} onOpenChange={open => { if (!open && !busy) setConfirm(null); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{replacing ? '重新授权这台设备？' : removing ? '删除这台设备的配对记录？' : '撤销此设备授权？'}</DialogTitle>
          <DialogDescription>{replacing
            ? '生成新邀请会立即暂停这台设备的直连，本机也会暂停接收其他设备转交的该来源记录。对方确认新邀请后才能恢复。其他设备的配对和已有记录保留。仅更换地址时可以取消并使用其他地址同步。'
            : removing
            ? '这会移除本机保存的成员记录，之后可以重新配对。已保存的历史记录保留。对方设备仍可能保留旧记录，需要在对方也删除或重新配对。'
            : '停止此设备后续的读取、追加和补齐。已经保存到其他设备的副本不会被远程抹除。'}</DialogDescription>
        </DialogHeader>
        <p>{label} · {profileName}</p>
        {removing && peer.member_state === 'revoked' && <p>这条记录已撤销，仍会阻止重新配对。</p>}
        {error && <p role="alert" className="text-destructive">{error}</p>}
        {historical && <p>请先重读设备状态，再核对授权。</p>}
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={() => setConfirm(null)}>取消</Button>
          <Button variant="destructive" data-testid={removing ? 'peer-remove-confirm' : undefined} disabled={disabled || (replacing && issuing)}
            onClick={() => {
              if (confirm === 'replace') {
                setConfirm(null);
                onReplace();
              } else if (confirm) void submit(confirm);
            }}>{replacing ? '确认重新授权' : removing ? '删除配对记录' : '撤销授权'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </details>;
}

export function PeerInspector(props: InspectorProps) {
  const { peer, controller, label, now, active, onClose } = props;
  const { status, copyText, peers, historical, deviceId } = controller;
  const dateMode = useBetaDateDisplayMode();
  const renderTime = (timestamp: number) => <EventTimestamp timestamp={timestamp} now={now} mode={dateMode}/>;
  const paused = !status?.network_enabled;
  const model = describePeer(peer, { stale: historical, paused });
  const attempt = model.active;
  const manual = controller.syncRequestFor(peer);
  const blocked = controller.syncBlocked(peer);
  const canUseAddress = status?.supports_address_sync === true && peer.member_state === 'ready';
  const control = controller.controls[peerKey(peer)];
  return <section className="peer-inspector" role="region" aria-label={`${label} 的同步与恢复操作`} tabIndex={-1}
    onKeyDown={event => {
      if (event.key === 'Escape' && event.currentTarget.contains(event.target as Node)) {
        event.stopPropagation();
        onClose();
      }
    }}>
    <div className="peer-inspector-title">
      <div><h3>{label}</h3><p>{model.membershipEvidence}</p></div>
      <Button variant="outline" size="sm" disabled={!!blocked} onClick={() => void controller.requestSync(peer)}>
        <RefreshCw/>立即同步
      </Button>
      <Button className="peer-close" aria-label="关闭设备详情" variant="ghost" size="icon" onClick={onClose}><X/></Button>
    </div>
    <div className="peer-inspector-main">
      <div className="peer-operation">
        <strong>{model.detail}</strong>
        {model.failure && <p role="status" className="text-destructive">{model.failure}</p>}
        {peer.member_state === 'pending' && <p>{pendingHistory(peer)} 请在对方设备上确认。要结束申请，可在连接详情中取消配对。</p>}
        {peer.member_state === 'ready' && peer.member_issue && <p>展开连接阶段查看成员差异和恢复方法。</p>}
        {blocked && <p>{paused ? '开启本页顶部的「设备同步」后可以重试。' : blocked === '同步请求处理中' ? '手动请求等待服务回执' : blocked}</p>}
        {attempt && <div className="peer-evidence">
          <p>{attempt.manual ? '手动拨号' : '后台拨号'} · {model.stage ?? '阶段未报告'}
            {active && <> · <PeerElapsed startedAt={attempt.started_at_ms}/></>}</p>
          <p>{attempt.current_address ?? '当前地址未知'}</p>
          {attempt.endpoint_index != null && attempt.endpoint_count != null && <p>地址 {attempt.endpoint_index} / {attempt.endpoint_count}</p>}
          {attempt.attempt_id && peers.cancelSync
            ? <Button variant="outline" size="sm" disabled={control?.busy} onClick={() => controller.cancelSync(peer)}>
              <Pause/>停止本次同步
            </Button>
            : <p>本次没有可停止的任务标识。可探测其他地址，或暂停本机同步。</p>}
        </div>}
        {!attempt && ((peer.failure_count ?? 0) > 0 || peer.retry_after_ms != null) && <p>
          {peer.failure_count != null && <>连续失败 {peer.failure_count} 次</>}
          {active && !paused && !historical && peer.retry_after_ms != null && controller.statusReadAt != null &&
            <> · <PeerRetry observedAt={controller.statusReadAt} delay={peer.retry_after_ms}/>，也可立即同步。</>}
        </p>}
        {peer.temporary_endpoint && !paused && !historical && <p role="status" className="break-all">
          临时重试 · {peer.temporary_endpoint} · 身份已核验，交换中断。最多保留 5 分钟，交换成功后再保存。
        </p>}
        {control && <p role={control.failed ? 'alert' : 'status'} className={control.failed ? 'text-destructive' : undefined}>{control.message}</p>}
        {manual?.outcome && <p role="status">上次手动请求 · {renderTime(manual.startedAt)} · {manual.elapsedMs} ms · <span>{manual.error ?? '请求已返回'}</span></p>}
        <BetaDiagnosticCopy label="同步" copyText={copyText} snapshot={() => controller.syncDiagnostic(peer)}/>
      </div>
      <PeerStageTimeline peer={peer} label={label} renderTime={renderTime} paused={paused} stale={historical} canUseAddress={canUseAddress}/>
      <PeerSyncDetails peer={peer} renderTime={renderTime} historical={paused || historical}/>
      <ReceiptSummary peer={peer} deviceId={deviceId} renderTime={renderTime}/>
      {canUseAddress && <PeerSyncAddressInput label={label} disabled={!!blocked} onSync={address => void controller.requestSync(peer, address)}/>}
      <PeerAddressList peerDeviceId={peer.device_id} fingerprint={peer.fingerprint_sha256} addresses={peer.endpoints}
        peers={peers} disabled={false} copyText={copyText} syncDisabled={!!blocked} routeRevision={peer.route_revision}
        onRoute={peer.route_revision && peers.setRoutePreference
          ? (address, action) => controller.updateRoute(peer, address, action) : undefined}
        onSync={canUseAddress ? address => void controller.requestSync(peer, address) : undefined}/>
      <div className="peer-remark">
        {label !== peer.effective_alias && <p>设备名称 {peer.effective_alias}</p>}
        <p>本机备注 <BetaDeviceName localDeviceId={deviceId} deviceId={peer.device_id} alias={peer.effective_alias}/></p>
      </div>
      <MemberControls key={peer.pending_revision || peer.member_state} {...props}/>
    </div>
  </section>;
}
