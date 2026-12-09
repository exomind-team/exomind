import { useState } from 'react';
import { Check, Copy, Crosshair, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import type { BetaPeersClient } from './peers-client';

/** Per-address exploration.
 *
 * The page used to print endpoints as one comma-joined string, so a user had
 * no way to ask "is *this* address the broken one". Each row can be probed on
 * its own, and the probe result is attached to that row only — probing one
 * address never reclassifies another.
 *
 * The probe reuses the existing scan API with a single-host CIDR rather than
 * inventing a new transport call: a `/32` scope is exactly "check this one
 * address", and it goes through the same TLS identity check as a full scan.
 *
 * Where an address came from is shown per row. The Host does not tag sources,
 * so a route never claims to know: the only thing it can honestly say is that
 * the address survived authentication, and the row says exactly that. */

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
  addresses,
  peers,
  disabled,
  source = 'peer',
  copyText,
  onDial,
}: {
  peerDeviceId: string;
  addresses: string[];
  peers: BetaPeersClient | null;
  disabled: boolean;
  /** Where these addresses came from, when the caller knows. */
  source?: keyof typeof SOURCE_LABEL;
  copyText?: (value: string) => Promise<void>;
  /** Hand this address to the join flow as the dial address. */
  onDial?: (address: string) => void;
}) {
  const [probing, setProbing] = useState<string | null>(null);
  const [results, setResults] = useState<Record<string, ProbeResult>>({});
  const [copied, setCopied] = useState<string | null>(null);
  const [copyError, setCopyError] = useState<string | null>(null);
  // Removed rows are remembered locally only. The Host still holds the route;
  // this hides it from the working set without pretending it was deleted.
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());

  async function probe(address: string) {
    if (!peers || probing) return;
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
    setProbing(address);
    try {
      const scan = await peers.scanNearby({ scopeIds: [], manualCidrs: [cidr] });
      const at = Date.now();
      if (scan.stage === 'cancelled') {
        setResults(current => ({ ...current, [address]: { ok: false, text: '探测已取消', at } }));
        return;
      }
      const found = scan.peer_transport_candidates?.some(candidate => candidate.address === address)
        ?? scan.discovered_addresses?.includes(address)
        ?? false;
      setResults(current => ({
        ...current,
        [address]: found
          ? { ok: true, text: '确认有外心设备应答', at }
          : { ok: false, text: '不可达，或未完成外心握手', at },
      }));
    } catch (failure) {
      const message = failure && typeof failure === 'object' && 'message' in failure
        ? String(failure.message)
        : '探测未完成';
      setResults(current => ({ ...current, [address]: { ok: false, text: message, at: Date.now() } }));
    } finally {
      setProbing(null);
    }
  }

  async function copy(address: string) {
    if (!copyText) return;
    setCopyError(null);
    try {
      await copyText(address);
      setCopied(address);
    } catch (failure) {
      // Copying only confirms on real success; a failure must not look done.
      setCopied(null);
      setCopyError(failure instanceof Error && failure.message ? failure.message : '复制失败');
    }
  }

  const shown = addresses.filter(address => !hidden.has(address));
  if (addresses.length === 0) return null;
  return <div className="space-y-1" data-testid={`peer-addresses-${peerDeviceId}`}>
    <p className="text-xs font-medium text-secondary">候选地址（每条可单独探测）</p>
    <ul className="space-y-1" aria-label="候选地址">
      {shown.map(address => {
        const result = results[address];
        return <li key={address} className="flex flex-wrap items-center gap-2 text-xs">
          <code className="font-mono">{address}</code>
          <span className="rounded bg-surface px-1.5 py-0.5 text-muted">{SOURCE_LABEL[source] ?? source}</span>
          <Button variant="ghost" size="sm" className="h-6 px-2" disabled={disabled || !!probing}
            aria-label={`探测 ${address}`} onClick={() => void probe(address)}>
            <Crosshair size={12} aria-hidden="true"/>
            {probing === address ? '探测中…' : '探测'}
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
          <Button variant="ghost" size="sm" className="h-6 px-2" disabled={disabled}
            aria-label={`从候选集移除 ${address}`}
            onClick={() => setHidden(current => new Set(current).add(address))}>
            <Trash2 size={12} aria-hidden="true"/>移除
          </Button>
          {result && <span role="status" className={result.ok ? 'text-emerald-600 dark:text-emerald-400' : 'text-secondary'}>
            {result.ok ? '✓ ' : '· '}{result.text}
            <span className="text-muted"> · {new Date(result.at).toLocaleTimeString()}</span>
          </span>}
        </li>;
      })}
    </ul>
    {copyError && <p role="alert" className="text-xs text-destructive">复制地址失败：{copyError}</p>}
    {hidden.size > 0 && <p className="text-xs text-muted">
      已从候选集隐藏 {hidden.size} 条；只影响本页显示，不会删除对方保存的地址。
      <Button variant="ghost" size="sm" className="ml-1 h-6 px-2" onClick={() => setHidden(new Set())}>全部恢复</Button>
    </p>}
  </div>;
}
