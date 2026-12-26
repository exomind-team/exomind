import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { setBetaConfirmations } from '@/beta/preferences';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { BetaApp } from '@/beta/BetaApp';
import { nativeBetaPeersClient } from '@/beta/peers-client';
import { asyncDraftLocks } from './fixtures';
import { B, C, D, P, R, timeblockClient } from './timeblock-fixtures';
import { memoryIntentJournal } from './timeblock-ui-fixtures';

const locks = Object.getOwnPropertyDescriptor(navigator, 'locks');
const hidden = Object.getOwnPropertyDescriptor(document, 'hidden');
beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  Object.defineProperty(navigator, 'locks', { configurable: true, value: asyncDraftLocks() });
});
afterEach(() => {
  cleanup();
  if (locks) Object.defineProperty(navigator, 'locks', locks);
  else Reflect.deleteProperty(navigator, 'locks');
  if (hidden) Object.defineProperty(document, 'hidden', hidden);
  else Reflect.deleteProperty(document, 'hidden');
});

async function workspace() {
  const client = timeblockClient();
  client.profiles.mockResolvedValue([{ profile_id: P, display_name: '日用实验' }]);
  const call = vi.fn(async (command: string, _args?: Record<string, unknown>) => {
    if (command === 'beta_peer_activity') return null;
    if (command === 'beta_peer_status') return { profile_id: P, device_id: D, runtime_id: (await client.status()).runtime_id,
      network_enabled: false, local_addresses: [], peers: [] };
    throw new Error(command);
  });
  render(<BetaApp client={client} peers={nativeBetaPeersClient(call)} handoffs={null} intentJournal={memoryIntentJournal()}/>);
  const editor = await screen.findByTestId('new-now-input-textarea');
  return { client, call, editor };
}

it('changes activity without enabling a paused network or creating repeated requests', async () => {
  const { call } = await workspace();
  const activity = () => call.mock.calls.filter(([name]) => name === 'beta_peer_activity').map(([, args]) => args);
  await waitFor(() => expect(activity()).toEqual([{ background: false, lowPower: false }]));
  for (const background of [true, true, false]) {
    Object.defineProperty(document, 'hidden', { configurable: true, value: background });
    fireEvent(document, new Event('visibilitychange'));
  }
  await waitFor(() => expect(activity().map(value => value?.background)).toEqual([false, true, false]));
  expect(call.mock.calls.some(([name]) => name === 'beta_peer_set_enabled' || name === 'beta_peer_sync')).toBe(false);
});

it('keeps the first idle character exactly once without taking shortcuts or IME input', async () => {
  const { editor } = await workspace();
  editor.blur();
  for (const init of [{ key: 'v', ctrlKey: true }, { key: 'a', isComposing: true },
    { key: 'Dead' }, { key: 'x', altKey: true }, { key: 'a', keyCode: 229 }]) {
    expect(fireEvent.keyDown(document.body, init)).toBe(true);
    expect(editor).not.toHaveFocus();
  }
  expect(fireEvent.keyDown(document.body, { key: 'A', shiftKey: true })).toBe(false);
  expect(editor).toHaveFocus();
  expect(editor.textContent).toBe('A');
  fireEvent.keyDown(editor, { key: 'b' });
  expect(editor.textContent).toBe('A');
});

it('focuses the actual editor with idle Enter and opens a quick block without submitting', async () => {
  const { editor, client } = await workspace();
  editor.blur();
  fireEvent.keyDown(document.body, { key: 'Enter', isComposing: true });
  expect(editor).not.toHaveFocus();
  fireEvent.keyDown(document.body, { key: 'Enter' });
  expect(editor).toHaveFocus();
  editor.blur();
  fireEvent.keyDown(document.body, { key: 'T', code: 'KeyT', ctrlKey: true, shiftKey: true, isComposing: true });
  expect(screen.queryByRole('group', { name: '快速启动时间块' })).toBeNull();
  fireEvent.keyDown(document.body, { key: 'T', code: 'KeyT', ctrlKey: true, shiftKey: true });
  const name = await screen.findByRole('textbox', { name: '时间块名称' });
  await waitFor(() => expect(name).toHaveFocus());
  fireEvent.keyDown(name, { key: 'Enter' });
  expect(name).toHaveFocus();
  expect(client.timeblocks.command).not.toHaveBeenCalled();
  fireEvent.keyDown(name, { key: 'Escape' });
  await waitFor(() => expect(screen.queryByRole('group', { name: '快速启动时间块' })).toBeNull());
  expect(editor).toHaveFocus();
});

it('shows per-event confirmations without equating a later desktop receipt with tablet delivery', async () => {
  const client = timeblockClient();
  client.profiles.mockResolvedValue([{ profile_id: P, display_name: '日用实验' }]);
  const records = [B, C].map((id, index) => ({
    event_id: id, device_id: index ? 'tablet' : D, profile_id: P, author_id: D, author_kind: 'human' as const,
    text: index ? '平板的较早记录' : '电脑的较晚记录', local_seq: 2 - index, occurred_at_ms: 100 - index,
    digest: 'b'.repeat(64), tags: [],
  }));
  client.eventsPage.mockResolvedValue({ items: records, next_before: null, highwater: 2 });
  const delivery = vi.fn(async () => ({ profile_id: P, device_id: D, runtime_id: R,
    targets: ['phone', 'tablet'], pending: [], confirmed: { [B]: ['phone', 'tablet'], [C]: [] } }));
  render(<BetaApp client={{ ...client, delivery }} peers={null} handoffs={null} intentJournal={memoryIntentJournal()}/>);
  expect(await screen.findByText('平板的较早记录')).toBeVisible();
  expect(await screen.findByRole('button', { name: '核对同步 · 已确认 2 台' })).toBeEnabled();
  expect(screen.queryByRole('button', { name: /台待确认/ })).toBeNull();
  expect(delivery).toHaveBeenCalledTimes(1);
  expect(delivery).toHaveBeenCalledWith(P, [B, C]);
  fireEvent.click(screen.getByRole('button', { name: '核对同步 · 已确认 2 台' }));
  const dialog = await screen.findByRole('dialog', { name: '这条记录的同步情况' });
  expect(dialog).toHaveTextContent('phone');
  expect(dialog).toHaveTextContent('已确认');
  expect(dialog).not.toHaveTextContent('已读完');
  fireEvent.keyDown(dialog, { key: 'Escape' });
  await waitFor(() => expect(screen.queryByRole('dialog', { name: '这条记录的同步情况' })).toBeNull());
  act(() => setBetaConfirmations(false));
  expect(screen.queryByRole('button', { name: /核对同步/ })).toBeNull();
  act(() => setBetaConfirmations(true));
  expect(await screen.findByRole('button', { name: '核对同步 · 已确认 2 台' })).toBeVisible();
});
