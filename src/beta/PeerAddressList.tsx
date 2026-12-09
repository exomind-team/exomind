import { useState } from 'react';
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
 * address", and it goes through the same TLS identity check as a full scan. */
export function PeerAddressList({ peerDeviceId, addresses, peers, disabled }: {
  peerDeviceId: string;
  addresses: string[];
  peers: BetaPeersClient | null;
  disabled: boolean;
}) {
  const [probing, setProbing] = useState<string | null>(null);
  const [results, setResults] = useState<Record<string, { ok: boolean; text: string }>>({});

  async function probe(address: string) {
    if (!peers || probing) return;
    const host = address.replace(/:\d+$/, '');
    // A single host is a /32 scope; the scan API takes CIDR, not a socket addr.
    const cidr = /^\d{1,3}(\.\d{1,3}){3}$/.test(host) ? `${host}/32` : null;
    if (!cidr) {
      setResults(current => ({ ...current, [address]: { ok: false, text: '这不是 IPv4 地址，无法单独探测' } }));
      return;
    }
    setProbing(address);
    try {
      const scan = await peers.scanNearby({ scopeIds: [], manualCidrs: [cidr] });
      if (scan.stage === 'cancelled') {
        setResults(current => ({ ...current, [address]: { ok: false, text: '探测已取消' } }));
        return;
      }
      const found = scan.peer_transport_candidates?.some(candidate => candidate.address === address)
        ?? scan.discovered_addresses?.includes(address)
        ?? false;
      setResults(current => ({
        ...current,
        [address]: found
          ? { ok: true, text: '该地址上确认有外心设备' }
          : { ok: false, text: 'TCP 可连但未完成外心握手，或不可达' },
      }));
    } catch (failure) {
      setResults(current => ({
        ...current,
        [address]: { ok: false, text: failure && typeof failure === 'object' && 'message' in failure ? String(failure.message) : '探测未完成' },
      }));
    } finally {
      setProbing(null);
    }
  }

  if (addresses.length === 0) return null;
  return <div className="space-y-1" data-testid={`peer-addresses-${peerDeviceId}`}>
    <p className="text-xs font-medium text-secondary">候选地址（每条可单独探测）</p>
    <ul className="space-y-1" aria-label="候选地址">
      {addresses.map(address => {
        const result = results[address];
        return <li key={address} className="flex flex-wrap items-center gap-2 text-xs">
          <code className="font-mono">{address}</code>
          <Button variant="ghost" size="sm" className="h-6 px-2" disabled={disabled || !!probing}
            aria-label={`探测 ${address}`} onClick={() => void probe(address)}>
            {probing === address ? '探测中…' : '探测'}
          </Button>
          {result && <span role="status" className={result.ok ? 'text-emerald-600 dark:text-emerald-400' : 'text-secondary'}>
            {result.ok ? '✓ ' : '· '}{result.text}
          </span>}
        </li>;
      })}
    </ul>
  </div>;
}
