import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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
  editor.textContent = '未发送的记录';
  fireEvent.input(editor, { inputType: 'insertText' });
  fireEvent.click(await screen.findByRole('button', { name: '打开我的身份' }));
  const name = await screen.findByLabelText('身份名');
  await waitFor(() => expect(name).toHaveValue('小林'));
  expect(screen.getByLabelText('本档案称呼')).toHaveValue('林');
  fireEvent.click(screen.getByRole('button', { name: '返回管理' }));
  const page = await screen.findByRole('region', { name: '当前身份与档案' });
  expect(page).toHaveTextContent('小林');
  expect(page).toHaveTextContent('实验档案');
  fireEvent.click(within(page).getByText('当前接入 · 身份、实例与本次运行'));
  expect(within(page).getByText(C)).toBeVisible();
  expect(within(page).getByText(R)).toBeVisible();
  fireEvent.click(within(page).getByRole('button', { name: '身份与署名' }));
  expect(await screen.findByLabelText('身份名')).toHaveValue('小林');
  fireEvent.click(screen.getByRole('button', { name: '当下' }));
  expect(screen.getByTestId('new-now-input-textarea')).toBe(editor);
  expect(editor).toHaveTextContent('未发送的记录');
  expect(members.manage).not.toHaveBeenCalled();
});

it('groups the same credential across devices while separating a conflicting key and preserving per-source trust', async () => {
  const pending = { ...card, event_id: C, device_id: D, instance_id: C, trusted: false, active: false };
  open([card, pending, { ...pending, event_id: R, device_id: B, public_key: 'key-two', fingerprint: 'b'.repeat(64) }]);
  await screen.findByTestId('new-now-input-textarea');
  fireEvent.click(screen.getByRole('button', { name: '管理' }));
  fireEvent.click(await screen.findByRole('button', { name: '成员与来源' }));
  const page = await screen.findByRole('region', { name: '身份与提及 · 实验档案' });
  expect(await within(page).findAllByRole('heading', { level: 3 })).toHaveLength(2);
  expect(page).toHaveTextContent('2 个来源 · 1 个已核验');
  expect(page).toHaveTextContent('1 个来源 · 0 个已核验');
  expect(page).toHaveTextContent('同一编号出现不同公钥');
  expect(within(page).getAllByText(/待核对指纹/)).toHaveLength(2);
});

it.each(['提到我', '管理'])('guards both ways to change identity with the same unsent draft via %s', async entry => {
  const members = open([card]);
  const editor = await screen.findByTestId('new-now-input-textarea');
  editor.textContent = '保留当前署名';
  fireEvent.input(editor, { inputType: 'insertText' });
  if (entry === '提到我') {
    fireEvent.click(screen.getByTestId('beta-now-more'));
    fireEvent.click(screen.getByRole('button', { name: '提到我' }));
    const dialog = await screen.findByRole('dialog', { name: /身份与提及/ });
    fireEvent.click(within(dialog).getByRole('button', { name: '成员' }));
  } else {
    fireEvent.click(screen.getByRole('button', { name: '管理' }));
    fireEvent.click(await screen.findByRole('button', { name: '成员与来源' }));
  }
  const restore = await screen.findByRole('button', { name: '切回本机原身份' });
  expect(restore).toBeDisabled();
  fireEvent.click(restore);
  fireEvent.click(screen.getByRole('button', { name: '登录' }));
  fireEvent.change(screen.getByLabelText('登录材料'), { target: { value: 'EMR1.synthetic' } });
  const accept = screen.getByRole('button', { name: '确认登录该身份' });
  expect(accept).toBeDisabled();
  fireEvent.click(accept);
  expect(members.manage).not.toHaveBeenCalled();
  expect(editor).toHaveTextContent('保留当前署名');
});

it('restores the draft selection after dismissing the mentions dialog with Escape', async () => {
  open([card]);
  const editor = await screen.findByTestId('new-now-input-textarea');
  act(() => editor.focus());
  editor.textContent = '前文后文';
  fireEvent.input(editor, { inputType: 'insertText' });
  const range = document.createRange();
  range.setStart(editor.firstChild!, 1);
  range.setEnd(editor.firstChild!, 3);
  const selection = document.getSelection()!;
  const more = screen.getByTestId('beta-now-more');
  await act(async () => {
    selection.removeAllRanges();
    selection.addRange(range);
    more.focus();
  });
  fireEvent.click(more);
  fireEvent.click(screen.getByRole('button', { name: '提到我' }));
  const dialog = await screen.findByRole('dialog', { name: /身份与提及/ });
  await act(async () => { fireEvent.keyDown(dialog, { key: 'Escape', code: 'Escape' }); });
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  await waitFor(() => expect(editor).toHaveFocus());
  expect(selection.toString()).toBe('文后');
  expect(editor).toHaveTextContent('前文后文');
});

it('allows switching again after clearing the draft', async () => {
  open([card]);
  const editor = await screen.findByTestId('new-now-input-textarea');
  for (const text of ['临时', '']) {
    editor.textContent = text;
    fireEvent.input(editor, { inputType: 'insertText' });
  }
  fireEvent.click(screen.getByRole('button', { name: '管理' }));
  fireEvent.click(await screen.findByRole('button', { name: '成员与来源' }));
  expect(await screen.findByRole('button', { name: '切回本机原身份' })).toBeEnabled();
});

it('never exposes login or signing controls to a read-only session', async () => {
  open([card], false);
  fireEvent.click(await screen.findByRole('button', { name: '打开我的身份' }));
  const page = await screen.findByRole('region', { name: '当前身份与档案' });
  expect(await within(page).findByText('小林')).toBeVisible();
  expect(within(page).queryByRole('button', { name: '身份与署名' })).toBeNull();
  expect(within(page).queryByRole('button', { name: '跨端登录' })).toBeNull();
  fireEvent.click(within(page).getByRole('button', { name: '成员与来源' }));
  const members = await screen.findByRole('region', { name: '身份与提及 · 实验档案' });
  expect(within(members).getByRole('heading', { level: 3 })).toHaveTextContent('小林');
  expect(within(members).queryByRole('button', { name: /署名|登录|管理信任|切回本机原身份/ })).toBeNull();
});
