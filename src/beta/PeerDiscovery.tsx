import { useEffect, useRef, useState } from 'react';
import { Check, Globe, Radar, Send } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { BetaDiagnosticCopy } from './BetaDiagnosticCopy';
import { BetaNearbyDevices } from './NearbyDeviceCandidates';
import { errorMessage } from './drafts';
import type { BetaNetworkScan, BetaPeerGreeting, BetaScanScope } from './peers-client';
import type { PeerController } from './usePeerController';

export type InvitationTarget = {
  device_id: string;
  address: string;
  fingerprint_sha256: string;
  effective_alias?: string;
};

type DiscoveryProps = {
  controller: PeerController;
  active: boolean;
  target: InvitationTarget | null;
  onSelect: (target: InvitationTarget | null) => void;
  sending: boolean;
  onSend: (target: InvitationTarget) => void;
  publicName: (deviceId: string, fingerprint: string, alias?: string) => string;
  adoptedAddress: string;
  onAdopt: (address: string, fingerprint: string | null) => void;
  inspected: boolean;
  focusInvitation: () => void;
};

const SCOPE_LABEL: Record<BetaScanScope['kind'], string> = {
  physical_lan: '物理局域网', easytier: 'EasyTier', overlay: '覆盖网（未验证，可能为 EasyTier）',
  other: '其他接口', manual: '手动范围',
};
const SCOPE_REASON: Record<string, string> = {
  loopback: '回环接口，默认不扫描',
  virtual_interface: '虚拟接口（WSL/容器/虚拟网卡），默认不扫描',
  link_local_address: '链路本地地址，默认不扫描',
  unspecified_address: '未指定地址',
  multicast_address: '组播地址',
  broadcast_address: '广播地址',
  ipv6_not_scanned: 'IPv6 保留，不参与有界扫描',
  invalid_netmask: '接口子网掩码无效，未扫描',
  scope_too_broad: '接口范围超过 /8，请手动缩小扫描 CIDR',
  no_remote_hosts: '该接口范围没有其他主机',
  scope_limit: '已达扫描接口上限（8 个）',
};

function scopeReason(reason: string | null) {
  return reason && Object.prototype.hasOwnProperty.call(SCOPE_REASON, reason) ? reason : 'unknown';
}

function canonicalScanCidr(value: string): string | null {
  const match = /^\s*(\d{1,3}(?:\.\d{1,3}){3})\/(\d{1,2})\s*$/.exec(value);
  if (!match) return null;
  const octets = match[1].split('.').map(Number);
  const prefix = Number(match[2]);
  if (octets.some(octet => octet > 255) || prefix < 8 || prefix > 32) return null;
  const ip = octets.reduce((result, octet) => ((result << 8) | octet) >>> 0, 0);
  const network = ip & (0xffffffff << (32 - prefix));
  return `${[24, 16, 8, 0].map(shift => (network >>> shift) & 255).join('.')}/${prefix}`;
}

function scanDiagnostic(scan: BetaNetworkScan | null, scopes: BetaScanScope[], failure: boolean, networkError: boolean) {
  const counts = new Map<string, number>();
  for (const scope of scopes) {
    const kind = scope.eligible ? scope.kind : scopeReason(scope.reason);
    counts.set(kind, (counts.get(kind) ?? 0) + 1);
  }
  return [
    '附近扫描诊断',
    ...(scan ? [
      `扫描标识：${scan.scan_id.slice(0, 8)}…`,
      `阶段：${scan.stage}`,
      `尝试：${scan.attempted} · TCP 端口开放：${scan.discovered} · Beta Peer Transport 握手：${scan.peer_transport_count} · 跳过：${scan.skipped}`,
      `已取消：${scan.cancelled ? '是' : '否'}`,
      `开放 TCP 地址样本：${scan.discovered_addresses.length} 个（地址已从诊断中省略）`,
    ] : ['扫描尚未完成']),
    `范围及限制：${[...counts].map(([kind, count]) => `${kind}×${count}`).join('、') || '无'}`,
    ...(failure ? ['错误：扫描失败或进度未确认'] : []),
    ...(networkError ? ['设备同步状态：读取失败'] : []),
  ].join('\n');
}

function useNetworkScan(controller: PeerController, active: boolean) {
  const { peers, lifecycle, isCurrent, scope, refreshNearby, networkEnabled } = controller;
  const [scopes, setScopes] = useState<BetaScanScope[] | null>(null);
  const [scopesError, setScopesError] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const [manualCidr, setManualCidr] = useState('');
  const [scan, setScan] = useState<BetaNetworkScan | null>(null);
  const [error, setError] = useState('');
  const [starting, setStarting] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [retries, setRetries] = useState(0);
  const [resume, setResume] = useState(0);
  const generation = useRef(0);
  const busy = starting || scan?.finished_at_ms === 0;
  const paused = retries > 3;

  async function loadScopes() {
    const owner = lifecycle.current;
    if (!owner) return;
    try {
      const result = await peers.scanScopes();
      if (!isCurrent(owner)) return;
      setScopes(result);
      setSelected(result.filter(item => item.eligible).map(item => item.scope_id));
      setScopesError('');
    } catch (failure) {
      if (isCurrent(owner)) setScopesError(errorMessage(failure));
    }
  }
  useEffect(() => {
    if (active && scopes === null && !scopesError) void loadScopes();
  }, [active, scope]);

  function toggle(scopeId: string) {
    setSelected(previous => previous.includes(scopeId)
      ? previous.filter(id => id !== scopeId) : [...previous, scopeId]);
  }

  async function start() {
    const owner = lifecycle.current;
    if (!owner || busy || !networkEnabled) return;
    const cidr = manualCidr.trim();
    const duplicate = scopes?.some(item => selected.includes(item.scope_id) && item.network === canonicalScanCidr(cidr));
    if (cidr && selected.length >= 8 && !duplicate) {
      setError('最多扫描 8 个范围。手动 CIDR 会优先探测，请先取消勾选至少一个自动范围。');
      return;
    }
    generation.current++;
    setError('');
    setScan(null);
    setRetries(0);
    setStarting(true);
    try {
      const result = await peers.scanNearby({ scopeIds: selected, ...(cidr ? { manualCidrs: [cidr] } : {}) });
      if (isCurrent(owner)) setScan(result);
    } catch (failure) {
      if (isCurrent(owner)) setError(errorMessage(failure));
    } finally {
      if (isCurrent(owner)) setStarting(false);
    }
  }

  useEffect(() => {
    const owner = lifecycle.current;
    if (!active || !owner || !scan || scan.finished_at_ms !== 0 || paused || cancelling) return;
    const sequence = ++generation.current;
    const current = () => isCurrent(owner) && generation.current === sequence;
    const poll = async () => {
      try {
        const result = await peers.scanStatus(scan.scan_id);
        if (!current()) return;
        if (result.scan_id !== scan.scan_id) throw new Error('扫描任务已切换');
        setRetries(0);
        setError('');
        setScan({ ...result });
        if (result.finished_at_ms > 0 && result.discovered > 0) void refreshNearby(owner);
      } catch {
        if (!current()) return;
        setRetries(retries + 1);
        setError(retries < 3 ? `读取扫描进度失败（第 ${retries + 1} 次重试），后台扫描仍可能运行。`
          : '扫描进度读取持续失败，后台扫描仍可能运行。可继续读取、取消扫描或复制诊断。');
      }
    };
    const timer = setTimeout(() => void poll(), retries ? 400 : 500);
    return () => { clearTimeout(timer); generation.current++; };
  }, [scope, active, scan, cancelling, retries, resume]);

  async function cancel() {
    const owner = lifecycle.current;
    if (!owner || !scan || cancelling) return;
    generation.current++;
    setCancelling(true);
    try {
      const result = await peers.cancelScan(scan.scan_id);
      if (!isCurrent(owner) || result.scan_id !== scan.scan_id) return;
      setScan(result);
      setError('');
      setRetries(0);
    } catch (failure) {
      if (isCurrent(owner)) setError(errorMessage(failure));
    } finally {
      if (isCurrent(owner)) setCancelling(false);
    }
  }

  return {
    scopes: scopes ?? [], scopesError, loadScopes, selected, toggle, manualCidr, setManualCidr,
    scan, error, busy, starting, cancelling, paused, start, cancel,
    retry: () => { setRetries(0); setResume(value => value + 1); setError(''); },
  };
}

function AddressLookup({ controller, publicName, sending, onSend }: DiscoveryProps) {
  const { peers, profileId, lifecycle, isCurrent } = controller;
  const [address, setAddress] = useState('');
  const [answer, setAnswer] = useState<BetaPeerGreeting | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const revision = useRef(0);
  if (!peers.greetAddress) return null;
  async function lookup() {
    const owner = lifecycle.current;
    if (!peers.greetAddress || !owner || !address.trim() || busy) return;
    const sequence = ++revision.current;
    const current = () => isCurrent(owner) && sequence === revision.current;
    setBusy(true);
    setError('');
    setAnswer(null);
    try {
      const greeting = await peers.greetAddress(address.trim());
      if (current()) setAnswer(greeting);
    } catch (failure) {
      if (current()) setError(`这个地址没有回答外心的设备身份：${errorMessage(failure)}`);
    } finally {
      if (current()) setBusy(false);
    }
  }
  return <form className="peer-group" data-testid="beta-greet-address" onSubmit={event => { event.preventDefault(); void lookup(); }}>
    <label className="peer-form-label">
      <span>按地址查找设备</span>
      <Input value={address} maxLength={64} placeholder="设备 IP:端口，如 10.137.0.2:43344"
        onChange={event => {
          revision.current++;
          setAddress(event.target.value);
          setBusy(false);
          setAnswer(null);
          setError('');
        }}/>
    </label>
    <div className="peer-actions">
      <Button variant="outline" size="sm" disabled={busy || !address.trim()} type="submit">
        <Globe/>{busy ? '正在询问…' : '查找此地址'}
      </Button>
      <span>只读查询设备身份</span>
    </div>
    {error && <p role="alert" className="text-destructive">{error}</p>}
    {answer && <div className="peer-evidence" data-testid="beta-greeting-result">
      <strong>{publicName(answer.device_id, answer.fingerprint_sha256, answer.effective_alias)}</strong>
      <p>{answer.address} · Beta Peer Transport {answer.service_version}</p>
      <details><summary>TLS 指纹 {answer.fingerprint_sha256.slice(0, 16)}…</summary>
        <p>{answer.device_id}</p><p>{answer.fingerprint_sha256}</p>
      </details>
      {profileId && peers.sendInvitation
        ? <Button variant="outline" size="sm" type="button" disabled={sending} onClick={() => onSend(answer)}>
          <Send/>向此设备发出邀请
        </Button>
        : <p>{profileId ? '此版本的本机服务只支持生成邀请后手动发送。' : '先创建或加入一个档案，才能邀请其他设备。'}</p>}
    </div>}
  </form>;
}

function ScanResults({ scan, props }: { scan: BetaNetworkScan; props: DiscoveryProps }) {
  const [showUnverified, setShowUnverified] = useState(false);
  const { peers, deviceId, profileId } = props.controller;
  const unverified = scan.discovered_addresses.slice(scan.peer_transport_count);
  const unverifiedCount = Math.max(0, scan.discovered - scan.peer_transport_count);
  const complete = scan.finished_at_ms !== 0;
  return <div className="peer-group">
    {complete
      ? <p role="status">扫描结束 · 已尝试 {scan.attempted} · TCP 端口开放 {scan.discovered} · Beta 传输握手 {scan.peer_transport_count} · 已跳过 {scan.skipped}{scan.cancelled ? ' · 已取消' : ''}</p>
      : <p role="status">{scan.stage === 'cancelling' ? '正在取消扫描' : '正在扫描并识别 Beta Peer Transport'} · 已尝试 {scan.attempted} · 已跳过 {scan.skipped} · 已识别 {scan.peer_transport_count} 个传输地址{scan.peer_transport_count > 0 && '，现在就能选择'}</p>}
    {scan.peer_transport_candidates.length > 0 && <>
      <ul aria-label="Beta 对等传输候选" className="peer-evidence">
        {scan.peer_transport_candidates.map(candidate => {
          const { address, device_id: id, fingerprint_sha256: fingerprint } = candidate;
          const name = id && props.publicName(id, fingerprint, candidate.effective_alias);
          const adopted = props.adoptedAddress === address;
          return <li key={address}>
            {name && <strong>{name}</strong>}
            <p>{address} · Beta Peer Transport {candidate.service_version} · TLS 指纹 {fingerprint.slice(0, 12)}…</p>
            <div className="peer-actions">
              {id && id !== deviceId && profileId && peers.sendInvitation &&
                <Button variant="outline" size="sm" disabled={props.sending} aria-label={`邀请 ${name} ${address}`}
                  onClick={() => props.onSend({ ...candidate, device_id: id })}><Send/>发出邀请</Button>}
              <Button variant="outline" size="sm" aria-pressed={adopted} onClick={() => props.onAdopt(address, fingerprint)}>
                {adopted ? '已选为连接地址' : '使用地址'}
              </Button>
            </div>
            {adopted && <div data-testid="beta-adopted-address">
              <p>连接地址：{address}</p>
              <p>{props.inspected ? '确认时优先连接此地址，仍以邀请中的签名核对设备。' : '还没有可加入的邀请。请粘贴对方生成的完整邀请并检查，确认后优先连接此地址。'}</p>
              <Button variant="outline" size="sm" onClick={props.focusInvitation}>前往加入已有档案</Button>
            </div>}
          </li>;
        })}
      </ul>
      <p>扫描只确认端点的 TLS 公钥与传输协议。尚未核对邀请，也未加入档案。</p>
      {scan.peer_transport_count > scan.peer_transport_candidates.length && <p>另有 {scan.peer_transport_count - scan.peer_transport_candidates.length} 个 Beta 传输候选未展示。</p>}
    </>}
    {complete && unverifiedCount > 0 && <>
      <Button variant="ghost" size="sm" aria-expanded={showUnverified} onClick={() => setShowUnverified(!showUnverified)}>
        {showUnverified ? '收起' : '查看'}未验证开放端口（{unverifiedCount}）
      </Button>
      <p>TCP 端口应答尚未证明外心身份。使用该地址时仍会核对 TLS 指纹。</p>
      {showUnverified && <ul aria-label="未验证开放端口地址">
        {unverified.map(address => <li key={address}>
          <span>{address} · TCP 开放，未识别 Beta Peer Transport</span>
          <Button variant="outline" size="sm" aria-label={`填入 ${address} 为邀请拨号地址`}
            onClick={() => props.onAdopt(address, null)}>填入邀请拨号地址</Button>
        </li>)}
        {unverifiedCount > unverified.length && <li>还有 {unverifiedCount - unverified.length} 个未返回的地址。可缩小扫描范围后重试。</li>}
      </ul>}
    </>}
    {complete && !scan.cancelled && scan.discovered === 0 && <p>{scan.attempted === 0 && scan.skipped > 0
      ? `所选范围没有可探测的其他主机（已跳过 ${scan.skipped}）。`
      : '没有发现开放端口。'}可勾选其他范围或手动填写 CIDR（例如 EasyTier 的 10.137.0.0/24）。</p>}
  </div>;
}

export function PeerDiscovery(props: DiscoveryProps) {
  const { controller, target, onSelect, onSend, sending } = props;
  const { peers, profileId, networkEnabled, networkEnabledError, nearby, nearbyError, lifecycle, copyText } = controller;
  const scan = useNetworkScan(controller, controller.observing && props.active);
  const eligible = scan.scopes.filter(item => item.eligible);
  const unavailable = scan.scopes.filter(item => !item.eligible);
  return <section className="peer-panel peer-discovery" aria-label="查找设备" tabIndex={-1}>
    <h2><Radar/>潜在设备</h2>
    <BetaNearbyDevices candidates={nearby.map(item => ({
      ...item, effective_alias: props.publicName(item.device_id, item.fingerprint_sha256, item.effective_alias),
    }))} emptyMessage="暂未发现附近设备"
      onSelect={(candidate, address) => onSelect({ ...candidate, address })}/>
    {target && <div className="peer-group" data-testid="beta-nearby-selection">
      <p role="status">已选中「{target.effective_alias}」· {target.address}。发出邀请后，对方仍需核对并确认。</p>
      <div className="peer-actions">
        {profileId && peers.sendInvitation && <Button data-testid="beta-send-invitation" disabled={sending} onClick={() => onSend(target)}>
          <Send/>{sending ? '正在送达…' : '发出邀请'}
        </Button>}
        <Button variant="ghost" size="sm" onClick={() => onSelect(null)}>取消选择</Button>
      </div>
      {!profileId && <p>先创建或加入一个档案，才能邀请其他设备。</p>}
      {profileId && !peers.sendInvitation && <p>本机服务只支持生成邀请后手动发送。</p>}
    </div>}
    {nearbyError && <p className="peer-group text-destructive" role="alert">附近设备状态暂未更新：{nearbyError}</p>}
    <AddressLookup {...props}/>
    <div className="peer-group">
      <h3>扫描范围</h3>
      <p>只探测所选网络。手动 CIDR 优先，其次是覆盖网和较小子网。扫描不创建成员或路由。</p>
      {scan.scopesError && <>
        <p role="alert" className="text-destructive">扫描范围读取失败：{scan.scopesError}</p>
        <Button variant="outline" size="sm" onClick={() => void scan.loadScopes()}>重新读取范围</Button>
      </>}
      {!!eligible.length && <div role="group" aria-label="扫描范围">
        {eligible.map(item => <Button variant="ghost" className="peer-scope" key={item.scope_id}
          role="checkbox" aria-checked={scan.selected.includes(item.scope_id)} onClick={() => scan.toggle(item.scope_id)}>
          <span aria-hidden="true">{scan.selected.includes(item.scope_id) && <Check/>}</span>
          {SCOPE_LABEL[item.kind]} · {item.interface_name} · {item.network}
        </Button>)}
      </div>}
      {!!unavailable.length && <details>
        <summary>不可用范围（{unavailable.length}）</summary>
        {unavailable.map(item => <p key={item.scope_id}>{item.interface_name} · {SCOPE_REASON[scopeReason(item.reason)] ?? '未识别的范围限制'}</p>)}
      </details>}
      <Input aria-label="手动扫描范围" maxLength={64} placeholder="手动 CIDR，如 10.137.0.0/24"
        value={scan.manualCidr} onChange={event => scan.setManualCidr(event.target.value)}/>
      {networkEnabledError && <>
        <p role={networkEnabled === null ? 'alert' : 'status'}>设备同步状态读取失败{networkEnabled === null ? '' : `；以下保留上次确认值：${networkEnabled ? '已开启' : '已关闭'}`}（{networkEnabledError}）。</p>
        <Button variant="outline" size="sm" onClick={() => lifecycle.current && void controller.refreshNetworkEnabled(lifecycle.current)}>重新读取状态</Button>
      </>}
      {!networkEnabledError && networkEnabled === null && <p role="status">正在读取设备同步状态…</p>}
      {networkEnabled === false && <p role="status">{profileId ? '请先开启上方“设备同步”后再扫描附近设备。' : '请先开启设备同步后再扫描附近设备。'}</p>}
      <div className="peer-actions">
        <Button variant="outline" size="sm" disabled={scan.busy || !networkEnabled} onClick={() => void scan.start()}>
          {scan.starting ? '正在启动扫描…' : scan.scan && !scan.busy ? '重新扫描' : '扫描当前内网'}
        </Button>
        {scan.scan?.finished_at_ms === 0 && <Button variant="ghost" size="sm" disabled={scan.cancelling} onClick={() => void scan.cancel()}>
          {scan.cancelling ? '正在取消…' : '取消扫描'}
        </Button>}
        {scan.paused && <Button variant="ghost" size="sm" onClick={scan.retry}>继续读取</Button>}
      </div>
      {scan.error && <>
        <p role="alert" className="text-destructive">{scan.error}</p>
        <p>可重新扫描、勾选其他范围或手动填写 CIDR（例如 EasyTier 的 10.137.0.0/24）。</p>
      </>}
      {scan.scan && <ScanResults key={`results-${scan.scan.scan_id}`} scan={scan.scan} props={props}/>}
      {(scan.scan || scan.error || scan.scopesError || networkEnabledError) && <BetaDiagnosticCopy key={`diagnostic-${scan.scan?.scan_id ?? 'scope'}`}
        label="扫描" success="附近扫描诊断已复制" copyText={copyText}
        snapshot={() => scanDiagnostic(scan.scan, scan.scopes, !!(scan.error || scan.scopesError), !!networkEnabledError)}/>}
    </div>
  </section>;
}
