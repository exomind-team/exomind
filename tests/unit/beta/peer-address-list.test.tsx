import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { PeerAddressList } from '@/beta/PeerAddressList';
import type { BetaPeersClient } from '@/beta/peers-client';

/** G2: every address is something the user can act on, not a printed string. */

function client(overrides: Partial<BetaPeersClient> = {}): BetaPeersClient {
  return {
    nearbyCandidates: async () => [],
    networkEnabled: async () => true,
    environmentAlias: vi.fn(),
    setEnvironmentAlias: vi.fn(),
    scanScopes: async () => [],
    scanNearby: async () => ({
      scan_id: '00000000-0000-4000-8000-000000000001',
      started_at_ms: 1, finished_at_ms: 2, stage: 'complete', scopes: [],
      attempted: 1, discovered: 1, skipped: 0, cancelled: false,
      discovered_addresses: ['10.0.0.9:43344'],
      peer_transport_count: 1,
      peer_transport_candidates: [{ address: '10.0.0.9:43344', fingerprint_sha256: 'a'.repeat(64), service_version: 'v2' }],
    }),
    scanStatus: vi.fn(),
    cancelScan: vi.fn(),
    status: vi.fn(),
    setEnabled: vi.fn(),
    createInvitation: vi.fn(),
    inspectInvitation: vi.fn(),
    joinInvitation: vi.fn(),
    sync: vi.fn(),
    revoke: vi.fn(),
    ...overrides,
  } as BetaPeersClient;
}

const addresses = ['10.0.0.9:43344', '10.0.0.10:43344'];

describe('per-address actions', () => {
  it('keeps another address actionable while waiting for one greeting', async () => {
    const greetAddress = vi.fn(() => new Promise<never>(() => {}));
    const onSync = vi.fn();
    render(<PeerAddressList peerDeviceId="p" addresses={addresses} peers={client({ greetAddress })} disabled={false} onSync={onSync}/>);
    fireEvent.click(screen.getByRole('button', { name: `探测 ${addresses[0]}` }));
    expect(screen.getByRole('button', { name: `探测 ${addresses[0]}` })).toBeDisabled();
    expect(screen.getByRole('button', { name: `探测 ${addresses[1]}` })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: `用 ${addresses[1]} 同步` }));
    expect(onSync).toHaveBeenCalledWith(addresses[1]);
    expect(greetAddress).toHaveBeenCalledOnce();
  });

  it('copies one address and only confirms after the write succeeds', async () => {
    const copyText = vi.fn(async () => {});
    render(<PeerAddressList peerDeviceId="p" addresses={addresses} peers={client()} disabled={false} copyText={copyText}/>);
    fireEvent.click(screen.getByRole('button', { name: '复制地址 10.0.0.9:43344' }));
    await waitFor(() => expect(copyText).toHaveBeenCalledWith('10.0.0.9:43344'));
    expect(await screen.findByText('已复制')).toBeInTheDocument();
  });

  it('a failed copy never reports success', async () => {
    const copyText = vi.fn(async () => { throw new Error('剪贴板不可用'); });
    render(<PeerAddressList peerDeviceId="p" addresses={addresses} peers={client()} disabled={false} copyText={copyText}/>);
    fireEvent.click(screen.getByRole('button', { name: '复制地址 10.0.0.9:43344' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('剪贴板不可用');
    expect(screen.queryByText('已复制')).not.toBeInTheDocument();
  });

  it('hands the chosen address to the dial flow', () => {
    const onDial = vi.fn();
    render(<PeerAddressList peerDeviceId="p" addresses={addresses} peers={client()} disabled={false} onDial={onDial}/>);
    fireEvent.click(screen.getByRole('button', { name: '用 10.0.0.10:43344 作为拨号地址' }));
    expect(onDial).toHaveBeenCalledWith('10.0.0.10:43344');
  });

  it('removes a row from the working set without touching the other one', () => {
    render(<PeerAddressList peerDeviceId="p" addresses={addresses} peers={client()} disabled={false}/>);
    const hide = screen.getByRole('button', { name: '在本页隐藏 10.0.0.9:43344' });
    expect(hide).toHaveTextContent('隐藏');
    fireEvent.click(hide);
    expect(screen.queryByText('10.0.0.9:43344')).not.toBeInTheDocument();
    expect(screen.getByText('10.0.0.10:43344')).toBeInTheDocument();
    // Removal is local only, and the page says so rather than implying a delete.
    expect(screen.getByText(/只影响本页显示，后台仍可使用已保存的地址/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '全部恢复' }));
    expect(screen.getByText('10.0.0.9:43344')).toBeInTheDocument();
  });

  it('labels where an address came from', () => {
    render(<PeerAddressList peerDeviceId="p" addresses={addresses} peers={client()} disabled={false} source="scan"/>);
    expect(screen.getAllByText('扫描')).toHaveLength(addresses.length);
  });

  it('probing one address keeps the other address untouched', async () => {
    const scanNearby = vi.fn(async () => ({
      scan_id: '00000000-0000-4000-8000-000000000002',
      started_at_ms: 1, finished_at_ms: 2, stage: 'complete' as const, scopes: [],
      attempted: 1, discovered: 0, skipped: 0, cancelled: false,
      discovered_addresses: [] as string[],
      peer_transport_count: 0, peer_transport_candidates: [] as [],
    }));
    render(<PeerAddressList peerDeviceId="p" addresses={addresses} peers={client({ scanNearby })} disabled={false}/>);
    fireEvent.click(screen.getByRole('button', { name: '探测 10.0.0.9:43344' }));
    await waitFor(() => expect(scanNearby).toHaveBeenCalledWith({ scopeIds: [], manualCidrs: ['10.0.0.9/32'] }));
    // Only the probed row grows a result; the other one stays bare.
    const list = screen.getByRole('list', { name: '候选地址' });
    await waitFor(() => expect(list.querySelectorAll('[role="status"]')).toHaveLength(1));
  });

  it('probes the displayed port and rejects a different device answering there', async () => {
    const address = '10.0.0.9:39925';
    const greetAddress = vi.fn(async () => ({
      address, device_id: 'other', fingerprint_sha256: 'b'.repeat(64), service_version: 'v2', schema: 11,
    }));
    const scanNearby = vi.fn();
    render(<PeerAddressList peerDeviceId="p" fingerprint="a" addresses={[address]}
      peers={client({greetAddress, scanNearby})} disabled={false}/>);
    fireEvent.click(screen.getByRole('button', {name: `探测 ${address}`}));
    expect(await screen.findByRole('status')).toHaveTextContent('身份不一致');
    expect(greetAddress).toHaveBeenCalledWith(address);
    expect(scanNearby).not.toHaveBeenCalled();
  });

  it('keeps the native failure reason on the address that was probed', async () => {
    const address = addresses[0];
    const greetAddress = vi.fn(async () => {
      throw { code: 'peer_timeout', message: '安全连接超时' };
    });
    render(<PeerAddressList peerDeviceId="p" addresses={addresses}
      peers={client({greetAddress})} disabled={false}/>);
    fireEvent.click(screen.getByRole('button', {name: `探测 ${address}`}));
    expect(await screen.findByRole('status')).toHaveTextContent('安全连接超时');
    expect(greetAddress).toHaveBeenCalledWith(address);
  });

  it('does not identify a device from a TCP-only hit or a different TLS key', async () => {
    const scanNearby = vi.fn().mockResolvedValueOnce({ stage: 'complete', discovered_addresses: [addresses[0]] })
      .mockResolvedValueOnce({ stage: 'complete', peer_transport_candidates: [{ address: addresses[0], fingerprint_sha256: 'b'.repeat(64) }] });
    render(<PeerAddressList peerDeviceId="p" fingerprint={'a'.repeat(64)} addresses={addresses}
      peers={client({ scanNearby })} disabled={false}/>);
    const button = screen.getByRole('button', { name: `探测 ${addresses[0]}` });
    fireEvent.click(button);
    expect(await screen.findByRole('status')).toHaveTextContent('仅确认端口开放');
    fireEvent.click(button);
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('指纹不符'));
  });

  it('keeps the last probe result with its time, as a record not a passing word', async () => {
    render(<PeerAddressList peerDeviceId="p" addresses={addresses} peers={client()} disabled={false}/>);
    fireEvent.click(screen.getByRole('button', { name: '探测 10.0.0.9:43344' }));
    const status = await screen.findByRole('status');
    expect(status).toHaveTextContent('确认有外心设备应答');
    // The time stays attached so "last checked" is answerable later.
    await waitFor(() => expect(status.textContent).toMatch(/\d{1,2}:\d{2}/));
  });
});
