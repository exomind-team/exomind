import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { PeerTopology, peerEdge } from '@/beta/PeerTopology';
import type { BetaPeer } from '@/beta/peers-client';

/** V1: one picture of who can talk to this device, built only from reported
 * facts. The failure this guards against is drawing a hopeful picture: an edge
 * that looks connected when the Host never said so. */

const base: BetaPeer = {
  device_id: '00000000-0000-4000-8000-00000000000b',
  fingerprint_sha256: 'a'.repeat(64),
  effective_alias: '平板',
  alias_source: 'stable_id',
  alias_verification: 'none',
  alias_confirmed_at_ms: null,
  member_generation: 1,
  member_state: 'ready',
  connection_state: 'idle',
  endpoints: ['10.0.0.9:43344'],
  last_sync_at_ms: 1_000,
  last_error_code: null,
  event_sync: 'complete',
  originals_sync: 'unknown',
};

const peer = (overrides: Partial<BetaPeer> = {}): BetaPeer => ({ ...base, ...overrides });

describe('topology edges', () => {
  it('a synced peer reads as synced', () => {
    expect(peerEdge(peer())).toBe('synced');
  });

  it('a ready peer that never synced does not read as synced', () => {
    expect(peerEdge(peer({ event_sync: 'pending', last_sync_at_ms: null }))).toBe('ready');
  });

  it('pending, revoked and error are distinct edges, not one grey line', () => {
    expect(peerEdge(peer({ member_state: 'pending' }))).toBe('pending');
    expect(peerEdge(peer({ member_state: 'revoked' }))).toBe('revoked');
    expect(peerEdge(peer({ last_error_code: 'unreachable' }))).toBe('error');
  });

  it('a reported error outranks a healthy state', () => {
    // The Host recorded a failure; the picture must not look fine.
    expect(peerEdge(peer({ connection_state: 'error', last_sync_at_ms: 5_000 }))).toBe('error');
  });
});

describe('topology rendering', () => {
  it('renders nothing when there are no peers', () => {
    const { container } = render(<PeerTopology localLabel="本机" peers={[]} now={2_000}/>);
    expect(container).toBeEmptyDOMElement();
  });

  it('draws no "connecting" claim for a peer that is idle', () => {
    render(<PeerTopology localLabel="本机" peers={[peer()]} now={61_000}/>);
    // The footer says what is *not* drawn, so match on a node, not any text.
    const list = screen.getByRole('list', { name: '设备拓扑' });
    expect(list).not.toHaveTextContent('正在连接');
    expect(screen.getByText('已同步')).toBeInTheDocument();
  });

  it('states when the sync was last confirmed instead of leaving it blank', () => {
    render(<PeerTopology localLabel="本机" peers={[peer()]} now={61_000}/>);
    expect(screen.getByText(/分钟前确认过同步/)).toBeInTheDocument();
  });

  it('a ready peer that never synced says so rather than showing a blank', () => {
    render(<PeerTopology localLabel="本机" peers={[peer({ event_sync: 'pending', last_sync_at_ms: null })]} now={2_000}/>);
    expect(screen.getByText('尚未确认首次同步')).toBeInTheDocument();
  });

  it('a node opens its own detail and closes again', () => {
    render(<PeerTopology localLabel="本机" peers={[peer()]} now={2_000}/>);
    const node = screen.getByRole('button', { name: /展开 平板 的连接阶段/ });
    expect(screen.queryByTestId(`topology-detail-${base.device_id}`)).not.toBeInTheDocument();
    fireEvent.click(node);
    expect(screen.getByTestId(`topology-detail-${base.device_id}`)).toHaveTextContent('成员资格：已接受');
    fireEvent.click(screen.getByRole('button', { name: /收起 平板 的连接阶段/ }));
    expect(screen.queryByTestId(`topology-detail-${base.device_id}`)).not.toBeInTheDocument();
  });

  it('keeps past confirmation historical when paused, stale or reconnecting', () => {
    const view = render(<PeerTopology localLabel="本机" peers={[peer()]} now={61_000} paused/>);
    expect(screen.getByRole('list')).toHaveTextContent('已暂停');
    expect(screen.queryByText('已同步')).not.toBeInTheDocument();
    view.rerender(<PeerTopology localLabel="本机" peers={[peer()]} now={61_000} stale/>);
    expect(screen.getByRole('list')).toHaveTextContent('上次读回');
    expect(screen.queryByText('已同步')).not.toBeInTheDocument();
    view.rerender(<PeerTopology localLabel="本机" peers={[peer({ connection_state: 'connecting', last_error_code: 'unreachable' })]} now={61_000}/>);
    expect(screen.getByRole('list')).toHaveTextContent('正在重连');
    expect(screen.getByRole('list')).toHaveTextContent('分钟前确认过同步');
  });

  it('does not show a stale working state or a permanent connection after the last completed exchange', () => {
    const view = render(<PeerTopology localLabel="本机" peers={[peer({ connection_state: 'syncing' })]} now={61_000} stale/>);
    fireEvent.click(screen.getByRole('button', { name: /展开 平板/ }));
    expect(screen.getByTestId(`topology-detail-${base.device_id}`)).not.toHaveTextContent('正在同步');
    view.rerender(<PeerTopology localLabel="本机" peers={[peer({ connection_state: 'waiting' })]} now={61_000}/>);
    expect(screen.queryByText('已同步')).not.toBeInTheDocument();
    expect(screen.getByText(/分钟前确认过同步/)).toBeVisible();
  });

  it('a revoked peer shows its boundary instead of a healthy line', () => {
    render(<PeerTopology localLabel="本机" peers={[peer({ member_state: 'revoked' })]} now={2_000}/>);
    expect(screen.getByText('已撤销')).toBeInTheDocument();
    expect(screen.getByTestId('peer-topology')).toHaveTextContent('同步停止');
  });
});
