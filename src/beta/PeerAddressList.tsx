import { useRef, useState } from 'react';
import { Check, Copy, Crosshair, EyeOff } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { errorMessage } from './drafts';
import type { BetaPeersClient } from './peers-client';

/** Per-address exploration.
 *
 * The page used to print endpoints as one comma-joined string, so a user had
 * no way to ask "is *this* address the broken one". Each row can be probed on
 * its own, and the probe result is attached to that row only — probing one
 * address never reclassifies another.
 *
 * Use the exact address, including its port. The greeting must name this device
 * and prove its paired key. The compatibility path checks only the default
 * IPv4 peer port. Stored routes without source metadata are labelled as such. */

const SOURCE_LABEL: Record<string, string> = {
  announcement: '公告',
  scan: '扫描',
  manual: '手填',
  peer: '对方介绍',
};

interface ProbeResult {
  ok: boolean;
  text: string;
  at: number;
}

export function PeerAddressList({
  peerDeviceId,
  fingerprint,
  addresses,
  peers,
  disabled,
  source,
  copyText,
  onDial,
  onSync,
  onRoute,
  routeRevision,
  syncDisabled = false,
}: {
  peerDeviceId: string;
  fingerprint?: string;
  addresses: string[];
  peers: BetaPeersClient | null;
  disabled: boolean;
  /** Where these addresses came from, when the caller knows. */
  source?: keyof typeof SOURCE_LABEL;
  copyText?: (value: string) => Promise<void>;
  /** Hand this address to the join flow as the dial address. */
  onDial?: (address: string) => void;
  onSync?: (address: string) => void;
  onRoute?: (address: string, action: 'prefer' | 'remove') => void;
  routeRevision?: string | null;
  syncDisabled?: boolean;
}) {
  const [probing, setProbing] = useState<ReadonlySet<string>>(new Set());
  const [remove, setRemove] = useState<{ address: string; revision: string } | null>(null);
  const copyRevision = useRef(0);
  const [results, setResults] = useState<Record<string, ProbeResult>>({});
  const [copied, setCopied] = useState<string | null>(null);
  const [copyError, setCopyError] = useState<string | null>(null);
  // Removed rows are remembered locally only. The Host still holds the route;
  // this hides it from the working set without pretending it was deleted.
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());

  async function probe(address: string) {
    if (!peers || probing.has(address)) return;
    function begin() { setProbing(previous => new Set(previous).add(address)); }
    function end() {
      setProbing(previous => {
        const next = new Set(previous);
        next.delete(address);
        return next;
      });
    }
    if (peers.greetAddress) {
      begin();
      try {
        const greeting = await peers.greetAddress(address);
        const matches = greeting.device_id === peerDeviceId
          && (!fingerprint || greeting.fingerprint_sha256 === fingerprint);
        setResults(current => ({ ...current, [address]: {
          ok: matches,
          text: matches ? '已确认此设备在这个地址应答' : '身份不一致：这个地址回答的是另一台设备或另一把密钥',
          at: Date.now(),
        } }));
      } catch (failure) {
        setResults(current => ({ ...current, [address]: {
          ok: false, text: errorMessage(failure), at: Date.now(),
        } }));
      } finally {
        end();
      }
      return;
    }
    if (!address.endsWith(':43344')) {
      setResults(current => ({ ...current, [address]: {
        ok: false, text: '当前服务不能单独探测此端口；可复制或填入拨号后核对身份', at: Date.now(),
      } }));
      return;
    }
    const host = address.replace(/:\d+$/, '');
    // A single host is a /32 scope; the scan API takes CIDR, not a socket addr.
    const cidr = /^\d{1,3}(\.\d{1,3}){3}$/.test(host) ? `${host}/32` : null;
    if (!cidr) {
      setResults(current => ({
        ...current,
        [address]: { ok: false, text: '这不是 IPv4 地址，无法单独探测；可直接复制或填入拨号', at: Date.now() },
      }));
      return;
    }
    begin();
    try {
      const scan = await peers.scanNearby({ scopeIds: [], manualCidrs: [cidr] });
      const at = Date.now();
      if (scan.stage === 'cancelled') {
        setResults(current => ({ ...current, [address]: { ok: false, text: '探测已取消', at } }));
        return;
      }
      const response = scan.peer_transport_candidates?.find(candidate => candidate.address === address);
      const matches = response && (!fingerprint || response.fingerprint_sha256 === fingerprint);
      const text = matches ? '确认有外心设备应答'
        : response ? '指纹不符，不能确认是配对的设备'
        : scan.discovered_addresses?.includes(address) ? '仅确认端口开放，外心身份未核验'
        : scan.finished_at_ms === 0 ? '扫描尚未结束，身份未核验' : '不可达，或未完成外心握手';
      setResults(current => ({ ...current, [address]: { ok: !!matches, text, at } }));
    } catch (failure) {
      setResults(current => ({ ...current, [address]: { ok: false, text: errorMessage(failure), at: Date.now() } }));
    } finally {
      end();
    }
  }

  async function copy(address: string) {
    if (!copyText) return;
    const revision = ++copyRevision.current;
    setCopied(null);
    setCopyError(null);
    try {
      await copyText(address);
      if (copyRevision.current === revision) setCopied(address);
    } catch {
      // Copying only confirms on real success; a failure must not look done.
      if (copyRevision.current !== revision) return;
      setCopied(null);
      setCopyError('剪贴板不可用，请手动选择地址或重试');
    }
  }

  const shown = addresses.filter(address => !hidden.has(address));
  if (addresses.length === 0) return null;
  return <div className="space-y-1" data-testid={`peer-addresses-${peerDeviceId}`}>
    <p className="text-xs font-medium text-secondary">候选地址（每条可单独探测）</p>
    {onRoute && addresses.length === 1 && <p className="text-xs text-muted">保留最后一个地址。要换址，请先用其他地址成功同步。</p>}
    <ul className="space-y-1" aria-label="候选地址">
      {shown.map(address => {
        const result = results[address];
        return <li key={address} className="peer-address">
          <code className="min-w-0 select-text break-all font-mono">{address}</code>
          <span className="rounded bg-surface px-1.5 py-0.5 text-muted">{source ? SOURCE_LABEL[source] : '已保存 · 来源未记录'}</span>
          <div className="peer-address-actions">
          <Button variant="ghost" size="sm" className="min-h-9 px-2" disabled={disabled || probing.has(address)}
            aria-label={`探测 ${address}`} onClick={() => void probe(address)}>
            <Crosshair size={12} aria-hidden="true"/>
            {probing.has(address) ? '探测中…' : '探测'}
          </Button>
          {copyText && <Button variant="ghost" size="sm" className="h-6 px-2" disabled={disabled}
            aria-label={`复制地址 ${address}`} onClick={() => void copy(address)}>
            {copied === address ? <Check size={12} aria-hidden="true"/> : <Copy size={12} aria-hidden="true"/>}
            {copied === address ? '已复制' : '复制'}
          </Button>}
          {onDial && <Button variant="ghost" size="sm" className="h-6 px-2" disabled={disabled}
            aria-label={`用 ${address} 作为拨号地址`} onClick={() => onDial(address)}>
            填入拨号
          </Button>}
          {onSync && <Button variant="ghost" size="sm" className="min-h-9 px-2" disabled={disabled || syncDisabled || probing.has(address)}
            aria-label={`用 ${address} 同步`} onClick={() => onSync(address)}>
            用此地址同步
          </Button>}
          <Button variant="ghost" size="sm" className="min-h-9 px-2" disabled={disabled}
            aria-label={`在本页隐藏 ${address}`}
            onClick={() => setHidden(current => new Set(current).add(address))}>
            <EyeOff size={12} aria-hidden="true"/>隐藏
          </Button>
          {onRoute && routeRevision && <>
            <Button variant="ghost" size="sm" aria-label={`优先使用 ${address}`} disabled={disabled || syncDisabled}
              onClick={() => onRoute(address, 'prefer')}>设为首选</Button>
            <Button variant="ghost" size="sm" aria-label={`移除地址 ${address}`} disabled={disabled || syncDisabled || addresses.length === 1}
              onClick={() => setRemove({ address, revision: routeRevision })}>移除地址</Button>
          </>}
          </div>
          {remove?.address === address && remove.revision !== routeRevision &&
            <p role="status">候选地址已变化，请核对当前顺序后重新选择。</p>}
          {onRoute && addresses.length > 1 && remove?.address === address && remove.revision === routeRevision && <div className="peer-evidence">
            <p>从本机保存的候选中移除 {address}，保留配对和已有记录。设备重新公布地址后仍可能再次发现。</p>
            <div className="peer-actions">
              <Button variant="outline" size="sm" onClick={() => setRemove(null)}>取消</Button>
              <Button variant="destructive" size="sm" disabled={disabled || syncDisabled}
                onClick={() => { setRemove(null); onRoute(address, 'remove'); }}>确认移除地址</Button>
            </div>
          </div>}
          {result && <span role="status" className={result.ok ? 'peer-checked' : 'text-secondary'}>
            {result.ok ? '✓ ' : '· '}{result.text}
            <span className="text-muted"> · {new Date(result.at).toLocaleTimeString()}</span>
          </span>}
        </li>;
      })}
    </ul>
    {copyError && <p role="alert" className="text-xs text-destructive">复制地址失败：{copyError}</p>}
    {shown.length < addresses.length && <p className="text-xs text-muted">
      已从候选集隐藏 {addresses.length - shown.length} 条；只影响本页显示，后台仍可使用已保存的地址。
      <Button variant="ghost" size="sm" className="ml-1 h-6 px-2" onClick={() => setHidden(new Set())}>全部恢复</Button>
    </p>}
  </div>;
}
