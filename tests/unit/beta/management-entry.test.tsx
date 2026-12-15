import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { BetaApp } from '@/beta/BetaApp';
import type { Member, MemberClient } from '@/beta/members';
import { asyncDraftLocks } from './fixtures';
import { B, C, D, P, Q, R, timeblockClient } from './timeblock-fixtures';
import { memoryIntentJournal } from './timeblock-ui-fixtures';

const original = Object.getOwnPropertyDescriptor(navigator, 'locks');
beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  Object.defineProperty(navigator, 'locks', { configurable: true, value: asyncDraftLocks() });
});
afterEach(() => {
  cleanup();
  if (original) Object.defineProperty(navigator, 'locks', original);
  else Reflect.deleteProperty(navigator, 'locks');
});

const card: Member = { name: '小林', alias: '林', subject: B, kind: 'human', program: false,
  device_id: Q, instance_id: R, event_id: P, fingerprint: 'a'.repeat(64), public_key: 'key-one',
  revision: 1, trusted: true, active: true };

function open(cards: Member[], canManage = true) {
  const client = timeblockClient();
  client.profiles.mockResolvedValue([{ profile_id: P, display_name: '实验档案' }]);
  const members: MemberClient = {
    directory: vi.fn(async () => ({ profile_id: P, instance_id: C, subject: B, members: cards, truncated: false })),
    mentions: vi.fn(async () => ({ items: [], highwater: 0, next_before: null })),
    verified: vi.fn(async () => []),
    manage: canManage ? vi.fn(async () => ({})) : undefined,
  };
  render(<BetaApp client={{ ...client, members }} peers={null} handoffs={null} intentJournal={memoryIntentJournal()}/>);
  return members;
}

it('opens management from the journal, keeps the draft owner and prefills a verified remote name', async () => {
  const members = open([card]);
  const editor = await screen.findByTestId('new-now-input-textarea');
  fireEvent.click(await screen.findByRole('button', { name: '打开身份管理' }));
  const page = await screen.findByRole('region', { name: '当前身份与档案' });
  await waitFor(() => expect(page).toHaveTextContent('小林'));
  expect(page).toHaveTextContent('实验档案');
  expect(page).toHaveTextContent(C);
  expect(page).toHaveTextContent(R);
  fireEvent.click(within(page).getByRole('button', { name: '身份与署名' }));
  const name = await screen.findByLabelText('身份名');
  await waitFor(() => expect(name).toHaveValue('小林'));
  expect(screen.getByLabelText('本档案称呼')).toHaveValue('林');
  expect(screen.getByTestId('new-now-input-textarea')).toBe(editor);
  expect(members.manage).not.toHaveBeenCalled();
});

it('groups the same credential across devices while separating a conflicting key and preserving per-source trust', async () => {
  const pending = { ...card, event_id: C, device_id: D, instance_id: C, trusted: false, active: false };
  open([card, pending, { ...pending, event_id: R, device_id: B, public_key: 'key-two', fingerprint: 'b'.repeat(64) }]);
  fireEvent.click(await screen.findByRole('button', { name: '身份与提及' }));
  const dialog = await screen.findByRole('dialog', { name: /身份与提及/ });
  await waitFor(() => expect(within(dialog).getAllByRole('heading', { level: 3 })).toHaveLength(2));
  expect(dialog).toHaveTextContent('2 个来源');
  expect(dialog).toHaveTextContent('同一编号出现不同公钥');
  expect(dialog).toHaveTextContent('待核对指纹');
});

it('never exposes login or signing controls to a read-only session', async () => {
  open([card], false);
  fireEvent.click(await screen.findByRole('button', { name: '打开身份管理' }));
  const page = await screen.findByRole('region', { name: '当前身份与档案' });
  expect(within(page).queryByRole('button', { name: '身份与署名' })).toBeNull();
  expect(within(page).queryByRole('button', { name: '跨端登录' })).toBeNull();
});
