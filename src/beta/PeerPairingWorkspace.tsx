import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Check, Copy, Info, Link2, MailOpen, Send, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { Input } from '@/components/ui/input';
import { Tooltip } from '@/components/ui/tooltip';
import { useBetaNow } from './date-clock';
import { useBetaDeviceNames } from './device-names';
import { errorMessage } from './drafts';
import { diagnosticErrorCode } from './peer-diagnostics';
import { BetaPeerJoinError, joinFailureEndpointReports } from './peers-client';
import type { BetaInvitation, BetaInvitationPreview, BetaReceivedInvitation, PairingProgress } from './peers-client';
import { PeerElapsed } from './PeerSyncDetails';
import { PeerDiscovery, type InvitationTarget } from './PeerDiscovery';
import { PeerInvitationPreview, pairingIntent, type JoinFailureView } from './PeerInvitationPreview';
import { PeerPairingRecovery } from './PeerPairingRecovery';
import type { PeerController, PeerLife } from './usePeerController';

const PAIRING_ACTIVITY: Record<PairingProgress['stage'], string> = {
  dial: '正在连接', tls: '核验 TLS 身份', service: '正在核对对方服务',
  claim: '正在申请配对，等待对方回执', confirm: '正在确认授权，等待对方保存',
  saving: '正在保存本机配对和地址', saved: '本机已保存配对，等待对方最终确认',
};

export function usePeerOutbox(controller: PeerController) {
  const { peers, profileId, lifecycle, isCurrent, copyText } = controller;
  const [created, setCreated] = useState<BetaInvitation | null>(null);
  const [replacement, setReplacement] = useState<string>();
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState<'send' | 'create' | 'copy' | null>(null);
  const [direct, setDirect] = useState(false);
  const revision = useRef(0);
  function clear() {
    revision.current++;
    setCreated(null);
    setReplacement(undefined);
    setBusy(null);
    setDirect(false);
    setNotice('');
    setError('');
  }
  useEffect(clear, [controller.scope]);

  async function issue(request: { kind: 'send'; target: InvitationTarget } | { kind: 'create'; replace?: string } | { kind: 'copy' }) {
    const owner = lifecycle.current;
    if (!owner || !profileId || busy) return;
    const sequence = ++revision.current;
    const current = () => isCurrent(owner) && sequence === revision.current;
    setBusy(request.kind);
    setDirect(request.kind === 'send');
    setError('');
    setNotice('');
    try {
      let invitation = created;
      if (request.kind === 'send') {
        const target = request.target;
        if (!peers.sendInvitation) return;
        invitation = await peers.sendInvitation(profileId, target.device_id, target.fingerprint_sha256, target.address);
        if (!current()) return;
        setNotice(`邀请已直接送达 ${target.effective_alias || target.device_id.slice(0, 8)}。对方确认后才会建立同步。`);
        void controller.refreshNearby(owner);
      } else if (request.kind === 'create') {
        invitation = request.replace
          ? await peers.createInvitation(profileId, request.replace) : await peers.createInvitation(profileId);
      }
      if (!current() || !invitation) return;
      if (request.kind !== 'copy') setReplacement(request.kind === 'create' ? request.replace : undefined);
      if (request.kind === 'create' && request.replace) void controller.refreshStatus();
      setCreated(invitation);
      try {
        await copyText(invitation.invitation_text);
        if (current() && request.kind !== 'send') setNotice(request.kind === 'create' ? '邀请已生成并复制到剪贴板' : '完整邀请已复制');
      } catch {
        if (current()) setError(`${request.kind === 'copy' ? '邀请复制失败' : '邀请已生成，但自动复制失败'}。完整邀请仍保留，请全选文本手动复制或重试。`);
      }
    } catch (failure) {
      if (current()) setError(errorMessage(failure));
    } finally {
      if (current()) setBusy(null);
    }
  }
  return { created, notice, error, busy, direct, issue, clear, replacement };
}

function ConfirmationRequest({ controller, invitation, recipient, now }: {
  controller: PeerController; invitation: BetaInvitation; recipient: string; now: number;
}) {
  const peer = controller.status?.peers.find(item => item.device_id === recipient);
  const [address, setAddress] = useState(peer?.endpoints[0] ?? '');
  const [started, setStarted] = useState<number>();
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const busy = useRef(false);
  const request = controller.peers.requestConfirmation;
  const revision = peer?.pending_revision;
  if (!request || !peer || peer.member_state !== 'pending' || !revision) return null;
  const expired = now >= invitation.expires_at_ms;
  async function send() {
    if (busy.current || !request || !revision || Date.now() >= invitation.expires_at_ms) return;
    busy.current = true;
    setStarted(Date.now());
    setError('');
    setNotice('');
    try {
      await request(controller.profileId, recipient, revision, invitation.invitation_text, address.trim());
      setNotice('请求已送达，仍需对方核对并确认。请在对方的设备同步页查看收到的邀请。');
    } catch {
      setError('未确认送达。请检查对方是否在前台、地址是否可达和申请是否有效。可重试同一份邀请。');
    } finally {
      busy.current = false;
      setStarted(undefined);
    }
  }
  return <div className="peer-group">
    <label className="peer-form-label">向 {peer.effective_alias} 发送本次替换邀请
      <Input aria-label="请求确认的设备地址" value={address} placeholder="IP:端口" maxLength={128}
        disabled={!!started} onChange={event => { setAddress(event.target.value); setNotice(''); setError(''); }}/>
    </label>
    <Button type="button" size="sm" disabled={!!started || !address.trim() || expired || controller.historical
        || !controller.status?.network_enabled} onClick={() => void send()}>请求对方确认</Button>
    {expired ? <p role="status">这份邀请已过期，请核对当前配对后再操作。</p>
      : started ? <p role="status">正在核验对方并发送邀请 · <PeerElapsed startedAt={started}/></p>
      : notice && <p role="status">{notice}</p>}
    {error && <p role="alert" className="text-destructive">{error}</p>}
  </div>;
}

export type PairingSection = 'inbox' | 'discovery' | 'outbox' | 'recovery';

type WorkspaceProps = {
  controller: PeerController;
  outbox: ReturnType<typeof usePeerOutbox>;
  active: boolean;
  destination?: PairingSection;
  onJoined: (profileId: string) => Promise<void>;
  readClipboardText: () => Promise<string>;
};

function useIncomingInvitation({ controller, onJoined, readClipboardText }: WorkspaceProps) {
  const { peers, profileId, deviceId, runtimeId, lifecycle, isCurrent, refresh, refreshReceived, onEventsChanged } = controller;
  const [text, setText] = useState('');
  const [preview, setPreview] = useState<BetaInvitationPreview | null>(null);
  const [failure, setFailure] = useState<JoinFailureView | null>(null);
  const [pending, setPending] = useState(false);
  const [accepted, setAccepted] = useState(false);
  const [operation, setOperation] = useState<string | null>(null);
  const [startedAt, setStartedAt] = useState(0);
  const [progress, setProgress] = useState<PairingProgress | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [target, setTarget] = useState<InvitationTarget | null>(null);
  const [address, setAddress] = useState('');
  const [showAddress, setShowAddress] = useState(false);
  const [scan, setScan] = useState<{ address: string; fingerprint: string | null } | null>(null);
  const revision = useRef(0);
  const inFlight = useRef<symbol | null>(null);
  const applied = accepted || failure?.code === 'join_confirmation_lost';
  const conflict = !!preview && !!scan?.fingerprint && scan.address === address.trim() && scan.fingerprint !== preview.fingerprint_sha256;

  function route(next: string, show: boolean, candidate: InvitationTarget | null = null, scanned: typeof scan = null) {
    setTarget(candidate);
    setScan(scanned);
    setAddress(next);
    setShowAddress(show);
  }
  function reset(value: string) {
    setText(value);
    setPreview(null);
    setFailure(null);
    setAccepted(false);
    setPending(false);
    setError('');
    setNotice('');
    if (!target && !scan) route('', false);
  }
  function edit(value: string) {
    revision.current++;
    reset(value);
  }
  useEffect(() => {
    edit('');
    route('', false);
    setOperation(null);
    inFlight.current = null;
  }, [controller.scope]);

  async function run(label: string, task: (owner: PeerLife, current: () => boolean) => Promise<void>) {
    const owner = lifecycle.current;
    if (!owner || inFlight.current) return;
    const id = Symbol();
    const version = revision.current;
    const current = () => isCurrent(owner) && version === revision.current && inFlight.current === id;
    inFlight.current = id;
    setProgress(null);
    setStartedAt(Date.now());
    setOperation(label);
    setError('');
    setNotice('');
    try { await task(owner, current); }
    catch (failure) {
      if (current()) setError(errorMessage(failure));
    } finally {
      if (inFlight.current === id && isCurrent(owner)) {
        inFlight.current = null;
        setOperation(null);
      }
    }
  }
  function select(candidate: InvitationTarget | null) {
    revision.current++;
    if (candidate) reset(text);
    route(candidate?.address ?? '', false, candidate);
  }
  function adopt(address: string, fingerprint: string | null) {
    revision.current++;
    route(address, true, null, { address, fingerprint });
    setNotice(fingerprint ? '' : '该地址仅确认 TCP 端口开放，检查邀请时仍会严格核对 TLS 指纹。');
  }
  function manualRoute(value: string, show = true) {
    revision.current++;
    route(value, show);
  }

  function inspect(source: 'input' | 'paste' | 'recheck' | BetaReceivedInvitation) {
    void run('inspect', async (owner, current) => {
      let invitation = text.trim();
      if (source === 'paste') {
        try { invitation = (await readClipboardText()).trim(); }
        catch { throw new Error('无法读取剪贴板文字。请检查系统权限，或在邀请框中直接使用系统粘贴。'); }
        if (!current()) return;
        if (!invitation) throw new Error('剪贴板中没有可检查的文本，请在邀请框中手动粘贴完整邀请。');
        if (invitation.length > 32768) throw new Error('剪贴板文本超过 32,768 个字符上限，未执行检查。');
        if (applied && invitation === text.trim()) {
          setNotice('本机已保存配对，请核对已有授权。');
          return;
        }
      } else if (typeof source === 'object') {
        if (!peers.acceptReceivedInvitation) return;
        const received = await peers.acceptReceivedInvitation(source.invitation_id);
        if (!current()) return;
        invitation = received.invitation_text;
        void refreshReceived(owner);
        route('', false);
      }
      if (source !== 'recheck') reset(invitation);
      let result: BetaInvitationPreview;
      try {
        result = await (peers.supportsPairingProgress
          ? peers.inspectInvitation(invitation, event => { if (current()) setProgress(event); })
          : peers.inspectInvitation(invitation));
      }
      catch (failure) {
        if (source === 'paste') throw new Error('邀请已粘贴到文本框，但检查未完成。文本已保留，可重试“检查邀请”。');
        throw failure;
      }
      if (!current()) return;
      if (source === 'recheck') {
        if (!preview || result.issuer_device_id !== preview.issuer_device_id || result.profile_id !== preview.profile_id
          || result.fingerprint_sha256 !== preview.fingerprint_sha256 || !result.preview_revision) {
          throw new Error('这份申请的设备或档案无法核对。请重新检查完整邀请。');
        }
        setFailure(null);
        setPending(false);
      }
      if (typeof source === 'object') {
        if (source.sender_device_id !== result.issuer_device_id || source.sender_fingerprint_sha256 !== result.fingerprint_sha256
          || source.profile_id !== result.profile_id) throw new Error('收到的邀请与签发身份或档案不一致，未执行配对。');
        if (!result.issuer_alias && source.sender_alias) result = { ...result, issuer_alias: source.sender_alias };
      } else if (target && (target.device_id !== result.issuer_device_id || target.fingerprint_sha256 !== result.fingerprint_sha256)) {
        route('', false);
        setNotice('所选候选设备与完整邀请的身份不一致，已清除候选地址。');
      }
      setPreview(result);
    });
  }

  async function finish(owner: PeerLife, expected: BetaInvitationPreview, current: () => boolean) {
    setAccepted(true);
    setPending(false);
    if (profileId && pairingIntent(expected, profileId).existing) {
      setNotice('已核对这台设备的配对。当前档案保持不变，记录和原件分别确认。');
      onEventsChanged?.(expected.profile_id);
      await refresh(owner);
      return;
    }
    setNotice('成员资格已确认，正在打开…');
    try { await onJoined(expected.profile_id); }
    catch (failure) {
      if (current()) setNotice(`成员资格已确认，尚未切换：${errorMessage(failure)}`);
    }
  }

  function verify() {
    if (!preview) return;
    void run('verify', async (owner, current) => {
      const result = await peers.status(preview.profile_id);
      if (!current()) return;
      const issuer = result.peers.find(row => row.device_id === preview.issuer_device_id);
      if (result.profile_id !== preview.profile_id || result.device_id !== deviceId || result.runtime_id !== runtimeId
        || issuer?.fingerprint_sha256 !== preview.fingerprint_sha256 || issuer.member_state !== 'ready' || issuer.member_issue) {
        throw new Error('未能确认目标档案的现有授权，未切换档案。请核对设备状态。');
      }
      await finish(owner, preview, current);
    });
  }

  function join() {
    if (!preview || conflict || applied || !preview.compatible || pairingIntent(preview, profileId).connected) return;
    void run('join', async (owner, current) => {
      if (Date.now() >= preview.expires_at_ms) throw new Error('邀请已过期，未执行加入。请重新获取邀请。');
      const selected = address.trim() || preview.endpoints.find(item => item.disposition === 'reachable')?.endpoint;
      setFailure(null);
      let result;
      try {
        if (peers.supportsPairingProgress) {
          result = await peers.joinInvitation(text.trim(), selected, preview.preview_revision,
            event => { if (current()) setProgress(event); });
        } else if (preview.preview_revision) {
          result = await peers.joinInvitation(text.trim(), selected, preview.preview_revision);
        } else {
          result = await (selected ? peers.joinInvitation(text.trim(), selected) : peers.joinInvitation(text.trim()));
        }
      } catch (failure) {
        if (!current()) return;
        const reports = failure instanceof BetaPeerJoinError ? failure.endpoints : joinFailureEndpointReports(failure);
        const code = diagnosticErrorCode(failure);
        setPending(false);
        setFailure({ endpoints: reports ?? [], code, observedAt: Date.now() });
        if (code === 'join_confirmation_lost') {
          if (preview.profile_id === profileId) await refresh(owner);
          return;
        }
        throw failure;
      }
      if (!current()) return;
      if (result.profile_id !== preview.profile_id || result.peer_device_id !== preview.issuer_device_id) {
        throw new Error('加入结果与邀请不一致，未切换当前档案');
      }
      if (result.state === 'pending') {
        setPending(true);
        setNotice(pairingIntent(preview, profileId).existing
          ? '成员资格待确认。直连申请已发出，原有关系保留。'
          : '成员资格尚未确认；加入尚待确认，当前档案保持不变。请保留完整邀请后继续查证。');
        if (result.profile_id === profileId) await refresh(owner);
        return;
      }
      await finish(owner, preview, current);
    });
  }
  function ignore(item: BetaReceivedInvitation) {
    void run('ignore', async (owner, current) => {
      if (!peers.declineReceivedInvitation) return;
      await peers.declineReceivedInvitation(item.invitation_id);
      if (!current()) return;
      setNotice('已忽略这份邀请。邀请方不会看到拒绝，可以重新邀请。');
      await refreshReceived(owner);
    });
  }
  return {
    text, edit, inspect, verify, join, ignore, select, adopt, target, address, showAddress, manualRoute, scan,
    preview, failure, notice, error, accepted, pending, applied, operation, startedAt, progress, conflict,
    toggleAddress: () => setShowAddress(!showAddress),
  };
}

export function PeerPairingWorkspace(props: WorkspaceProps) {
  const { controller, outbox, active } = props;
  const { peers, profileId, profileName, status, received, receivedError, networkEnabled, deviceId } = controller;
  const incoming = useIncomingInvitation(props);
  const { preview, failure, target, scan, operation } = incoming;
  const names = useBetaDeviceNames(deviceId);
  const invitation = useRef<HTMLTextAreaElement>(null);
  const pane = useRef<HTMLDivElement>(null);
  function jump(destination: PairingSection) {
    const container = pane.current;
    const target = container?.querySelector<HTMLElement>(`.peer-${destination}`);
    if (!container || !target) return;
    container.scrollTop += target.getBoundingClientRect().top - container.getBoundingClientRect().top - 8;
    target.focus({ preventScroll: true });
  }
  useLayoutEffect(() => {
    if (active && props.destination) jump(props.destination);
  }, [active, props.destination]);
  const now = useBetaNow(controller.observing && active);
  function publicName(id: string, fingerprint: string, alias?: string | null) {
    const member = status?.peers.find(peer => peer.device_id === id && peer.fingerprint_sha256 === fingerprint
      && peer.member_state === 'ready' && !peer.member_issue);
    return member ? names.label(id, alias ?? member.effective_alias) : alias ?? `外心 ${id.slice(0, 8)}`;
  }
  return <>
    {active && <nav className="peer-pairing-links" aria-label="配对工作区">
      <Button variant="ghost" size="sm" onClick={() => jump('inbox')}>接收</Button>
      <Button variant="ghost" size="sm" onClick={() => jump('discovery')}>查找</Button>
      {profileId && <Button variant="ghost" size="sm" onClick={() => jump('outbox')}>邀请</Button>}
      {(peers.clearPairings && profileId || controller.repairs.length > 0 || controller.repairsError) &&
        <Button variant="ghost" size="sm" onClick={() => jump('recovery')}>恢复</Button>}
    </nav>}
    {active && outbox.direct && <div className="peer-feedback">
      {outbox.busy === 'send' && !outbox.notice && <p role="status">正在送达邀请…</p>}
      {outbox.notice && <p role="status">{outbox.notice}</p>}
      {outbox.error && <p role="alert" className="text-destructive">{outbox.error}</p>}
      {outbox.created && <Button variant="ghost" size="sm" onClick={() => jump('outbox')}>查看完整邀请</Button>}
    </div>}
    <div ref={pane} hidden={!active} className="peer-pairing">
    {!profileId && <section className="peer-panel peer-group">
      <p>粘贴另一设备的邀请，加入已有档案。也可以先创建本机档案。</p>
      {networkEnabled !== null && <p role="status">{networkEnabled
        ? '设备同步已开启；附近发现可用，扫描不会授权任何档案。'
        : '设备同步已关闭；开启后可被动发现与扫描，不会授权任何档案。'}</p>}
      <div className="peer-actions">{[true, false].map(enabled => <Button key={String(enabled)}
        variant="outline" size="sm" disabled={controller.networkBusy || networkEnabled === enabled}
        onClick={() => void controller.setNetwork(enabled)}>
        {enabled ? '开启设备同步与发现' : '关闭设备同步与发现'}
      </Button>)}</div>
    </section>}
    <section className="peer-panel peer-inbox" tabIndex={-1}>
      <h2><MailOpen/>接收邀请</h2>
      {received.length > 0 && <div className="peer-group" data-testid="beta-received-invitations">
        <strong>收到的邀请（{received.length}）</strong>
        <ul aria-label="收到的邀请">{received.map(item => <li key={item.invitation_id} data-testid={`beta-received-${item.invitation_id}`}>
          <strong>{publicName(item.sender_device_id, item.sender_fingerprint_sha256, item.sender_alias)}</strong>
          <p>「{item.profile_name}」 · 有效至 {new Date(item.expires_at_unix_ms).toLocaleString()}</p>
          <details><summary>身份与指纹</summary>
            <p>收到于 {new Date(item.received_at_ms).toLocaleString()}</p>
            <p>设备身份 {item.sender_device_id}</p><p>身份指纹 {item.sender_fingerprint_sha256}</p>
          </details>
          <div className="peer-actions">
            {peers.acceptReceivedInvitation && <Button size="sm" disabled={!!operation}
              data-testid={`beta-received-accept-${item.invitation_id}`} onClick={() => incoming.inspect(item)}>
              <Check/>检查这份邀请
            </Button>}
            {peers.declineReceivedInvitation && <Button variant="ghost" size="sm" disabled={!!operation}
              data-testid={`beta-received-decline-${item.invitation_id}`} onClick={() => incoming.ignore(item)}>
              <X/>忽略
            </Button>}
          </div>
        </li>)}</ul>
      </div>}
      {receivedError && <p role="alert" className="peer-group text-destructive">收到的邀请暂未更新：{receivedError}</p>}
      <div className="peer-group">
        <label className="peer-form-label">
          <span>另一设备的完整邀请</span>
          <Textarea id="beta-peer-invitation" ref={invitation} value={incoming.text} maxLength={32768}
            placeholder="粘贴完整邀请" className="min-h-24 text-xs" onChange={event => incoming.edit(event.target.value)}/>
        </label>
        {target && <p role="status">已选择设备 {target.device_id} · 候选地址 {target.address}。仍需检查完整邀请并明确确认加入。</p>}
        {scan && <div className="peer-actions">
          <span>本次优先地址：{scan.address}</span>
          <Button variant="outline" size="sm" onClick={() => incoming.manualRoute('', false)}>改用邀请中的地址</Button>
          {incoming.conflict && <p role="alert" className="text-destructive">所选地址的指纹与邀请不符。请核对设备，或改用邀请中的地址。</p>}
        </div>}
        <div className="peer-actions">
          <Button variant="outline" size="sm" disabled={!!operation || incoming.applied || !incoming.text.trim()} onClick={() => incoming.inspect('input')}>
            <Link2/>{operation === 'inspect' ? '正在检查…' : '检查邀请'}
          </Button>
          <Button variant="outline" size="sm" data-testid="beta-paste-invitation" disabled={!!operation} onClick={() => incoming.inspect('paste')}>
            <Copy/>从剪贴板粘贴
          </Button>
          <Tooltip content="只读取剪贴板纯文本，检查格式、签名、过期时间与连接来源。只读 TLS 探测不会创建成员或切换档案。">
            <span role="img" aria-label="剪贴板读取说明" tabIndex={0}><Info size={16} aria-hidden="true"/></span>
          </Tooltip>
        </div>
        {!preview && <p>检查只核对签名、档案和连接来源。确认前不会授权设备。</p>}
        {active && operation && <div className="peer-feedback" role="status" data-testid="pairing-progress">
          <strong>{incoming.progress ? PAIRING_ACTIVITY[incoming.progress.stage]
            : operation === 'inspect' ? '正在读取并检查邀请' : operation === 'join' ? '正在核对本机配对状态' : '正在处理邀请'}</strong>
          {incoming.progress && <p>地址 {incoming.progress.index} / {incoming.progress.total} · <code>{incoming.progress.endpoint}</code></p>}
          <PeerElapsed startedAt={incoming.startedAt}/>
          <span>可以返回设备总览，处理其他设备。</span>
        </div>}
        {incoming.error && <p role="alert" className="text-destructive">{incoming.error}</p>}
        {incoming.notice && <p role="status">{incoming.notice}</p>}
        {preview && <PeerInvitationPreview preview={preview} profileId={profileId} profileName={profileName}
          issuer={publicName(preview.issuer_device_id, preview.fingerprint_sha256, preview.issuer_alias)}
          failure={failure} accepted={incoming.accepted} pending={incoming.pending} expired={now >= preview.expires_at_ms}
          busy={!!operation} conflict={incoming.conflict} showAddress={incoming.showAddress} dialAddress={incoming.address}
          onToggleAddress={incoming.toggleAddress} onAddress={incoming.manualRoute} onConfirm={incoming.join}
          onVerify={incoming.verify} onRecheck={() => incoming.inspect('recheck')} copyText={controller.copyText}/>}
      </div>
    </section>
    <PeerDiscovery controller={controller} active={active} target={target} onSelect={incoming.select}
      onSend={target => void outbox.issue({ kind: 'send', target })} sending={!!outbox.busy} publicName={publicName}
      adoptedAddress={incoming.address.trim()} onAdopt={incoming.adopt} inspected={!!preview}
      focusInvitation={() => invitation.current?.focus()}/>
    {profileId && <section className="peer-panel peer-outbox" tabIndex={-1}>
      <h2><Send/>邀请另一设备</h2>
      <div className="peer-group">
        <p>邀请对方访问「{profileName}」。生成后自动复制，仅交给要配对的设备。</p>
        <p>配对后可同步这份档案的历史与原件。与他人协作请先新建独立档案，切勿发送个人档案的邀请。</p>
        <Button variant="outline" size="sm" disabled={!!outbox.busy} onClick={() => void outbox.issue({ kind: 'create' })}>
          {outbox.busy === 'create' ? '正在生成…' : '生成邀请'}
        </Button>
        {!outbox.direct && outbox.notice && <p role="status">{outbox.notice}</p>}
        {!outbox.direct && outbox.error && <p role="alert" className="text-destructive">{outbox.error}</p>}
        {outbox.created && <>
          {outbox.replacement && <ConfirmationRequest key={outbox.created.invitation_id} controller={controller}
            invitation={outbox.created} recipient={outbox.replacement} now={now}/>}
          <Textarea aria-label="完整邀请" readOnly value={outbox.created.invitation_text} onFocus={event => event.currentTarget.select()} className="min-h-20 text-xs"/>
          <div className="peer-actions">
            <span>有效期至 {new Date(outbox.created.expires_at_ms).toLocaleString()}</span>
            <Button variant="outline" size="sm" disabled={!!outbox.busy} onClick={() => void outbox.issue({ kind: 'copy' })}>
              <Copy/>{outbox.busy === 'copy' ? '正在复制…' : '复制邀请'}
            </Button>
          </div>
        </>}
      </div>
    </section>}
    <PeerPairingRecovery controller={controller} preview={preview} failure={failure}
      busy={!!operation || !!outbox.busy} errorCode={failure?.code ?? null}
      onClear={action => {
        if (action.kind === 'clear') outbox.clear();
        if (action.kind === 'clear' || (preview?.profile_id === action.profileId && preview?.issuer_device_id === action.deviceId)) {
          incoming.edit('');
          incoming.manualRoute('', false);
        }
      }}/>
    </div>
  </>;
}
