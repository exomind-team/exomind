import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { BetaReceipt } from '@/beta/client';
import { deferred } from './fixtures';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BetaNowQuickStart } from '@/beta/BetaNowQuickStart';
import { BetaTimeblockController } from '@/beta/timeblocks-controller';
import { D, P, activeSnapshot, receipt, timeblockClient } from './timeblock-fixtures';
import { memoryIntentJournal } from './timeblock-ui-fixtures';

afterEach(() => { cleanup(); vi.restoreAllMocks(); localStorage.clear(); });

async function idleController() {
  const client = timeblockClient();
  client.timeblocks.snapshot.mockResolvedValue({ ...activeSnapshot(), active: null });
  const owner = await BetaTimeblockController.open(client, D, P, { journal: memoryIntentJournal() });
  await owner.refresh();
  return { owner, client };
}

describe('quick start opens ready to act', () => {
  // The user's ask: opening this panel must leave them able to act at once,
  // not hunt for the field.
  it('focuses the name field as soon as the panel opens', async () => {
    const { owner } = await idleController();
    const ui = render(<BetaNowQuickStart controller={owner} onClose={vi.fn()} onDetails={vi.fn()} />);
    try {
      const name = screen.getByRole('textbox', { name: '时间块名称' });
      await waitFor(() => expect(name).toHaveFocus());
    } finally { ui.unmount(); await owner.close(); }
  });

  it('starts the block on Ctrl+Enter, the same path as the button', async () => {
    const { owner, client } = await idleController();
    const close = vi.fn();
    const ui = render(<BetaNowQuickStart controller={owner} onClose={close} onDetails={vi.fn()} />);
    try {
      const name = screen.getByRole('textbox', { name: '时间块名称' });
      fireEvent.change(name, { target: { value: '快捷键专注' } });
      fireEvent.keyDown(name, { key: 'Enter', ctrlKey: true });
      await waitFor(() => expect(client.timeblocks.command).toHaveBeenCalledOnce());
      expect(client.timeblocks.command.mock.calls[0][0].action.kind).toBe('start');
      await waitFor(() => expect(close).toHaveBeenCalledOnce());
    } finally { ui.unmount(); await owner.close(); }
  });

  it('also accepts Cmd+Enter, so the shortcut is not Windows-only', async () => {
    const { owner, client } = await idleController();
    const ui = render(<BetaNowQuickStart controller={owner} onClose={vi.fn()} onDetails={vi.fn()} />);
    try {
      const name = screen.getByRole('textbox', { name: '时间块名称' });
      fireEvent.change(name, { target: { value: 'Mac 快捷键' } });
      fireEvent.keyDown(name, { key: 'Enter', metaKey: true });
      await waitFor(() => expect(client.timeblocks.command).toHaveBeenCalledOnce());
    } finally { ui.unmount(); await owner.close(); }
  });

  // Plain Enter must not submit: the name field is a place to type, and an
  // accidental Enter while writing a name would start the wrong block.
  it('does not start on plain Enter', async () => {
    const { owner, client } = await idleController();
    const ui = render(<BetaNowQuickStart controller={owner} onClose={vi.fn()} onDetails={vi.fn()} />);
    try {
      const name = screen.getByRole('textbox', { name: '时间块名称' });
      fireEvent.change(name, { target: { value: '不应启动' } });
      fireEvent.keyDown(name, { key: 'Enter' });
      expect(client.timeblocks.command).not.toHaveBeenCalled();
    } finally { ui.unmount(); await owner.close(); }
  });

  it('keeps the same draft when continuing in details or reopening quick start', async () => {
    const { owner, client } = await idleController();
    const details = vi.fn();
    const ui = render(<BetaNowQuickStart controller={owner} onClose={vi.fn()} onDetails={details} />);
    try {
      fireEvent.change(screen.getByRole('textbox', { name: '时间块名称' }), { target: { value: '继续整理' } });
      fireEvent.change(screen.getByLabelText('倒计时分钟'), { target: { value: '32' } });
      fireEvent.click(screen.getByRole('button', { name: '时间块详情' }));
      expect(details).toHaveBeenCalledOnce();
      expect(owner.snapshot().draft).toMatchObject({ name: '继续整理', minutes: 32 });
      ui.rerender(<></>);
      ui.rerender(<BetaNowQuickStart controller={owner} onClose={vi.fn()} onDetails={details} />);
      expect(screen.getByRole('textbox', { name: '时间块名称' })).toHaveValue('继续整理');
      expect(screen.getByLabelText('倒计时分钟')).toHaveValue(32);
      expect(client.timeblocks.command).not.toHaveBeenCalled();
    } finally { ui.unmount(); await owner.close(); }
  });

  it('switches the shared draft both ways without committing, keeping the last valid duration and the deadline policy', async () => {
    const { owner, client } = await idleController();
    owner.setStartDraft({ name: '同一个草稿', endMode: 'hard' });
    const close = vi.fn(); const details = vi.fn();
    const ui = render(<BetaNowQuickStart controller={owner} onClose={close} onDetails={details} />);
    try {
      const minutes = screen.getByLabelText('倒计时分钟');
      fireEvent.change(minutes, { target: { value: '42' } });
      for (const value of ['', '0', '1.5', '721']) {
        fireEvent.change(minutes, { target: { value } });
        fireEvent.keyDown(minutes, { key: 'Enter', ctrlKey: true });
        expect(minutes).toBeInvalid();
      }
      fireEvent.click(screen.getByRole('button', { name: '正计时' }));
      expect(screen.getByRole('button', { name: '正计时', pressed: true })).toBeVisible();
      expect(screen.queryByLabelText('倒计时分钟')).toBeNull();
      expect(owner.snapshot().draft).toMatchObject({ name: '同一个草稿', mode: 'countup', minutes: 42, endMode: 'hard' });
      fireEvent.click(screen.getByRole('button', { name: '固定时长' }));
      expect(screen.getByLabelText('倒计时分钟')).toHaveValue(42);
      expect(screen.getByText(/到点结束/)).toBeVisible();
      fireEvent.click(screen.getByRole('button', { name: '时间块详情' }));
      expect(details).toHaveBeenCalledOnce();
      expect(owner.snapshot().draft).toMatchObject({ mode: 'countdown', name: '同一个草稿', minutes: 42 });
      fireEvent.click(screen.getByRole('button', { name: '关闭快速启动' }));
      expect(close).toHaveBeenCalledOnce();
      expect(client.timeblocks.command).not.toHaveBeenCalled();
    } finally { ui.unmount(); await owner.close(); }
  });

  it('starts count-up by keyboard but never starts a second block after the active snapshot changes', async () => {
    const { owner, client } = await idleController();
    owner.setStartDraft({ name: '起步' });
    const ui = render(<BetaNowQuickStart controller={owner} onClose={vi.fn()} onDetails={vi.fn()} />);
    try {
      fireEvent.click(screen.getByRole('button', { name: '正计时' }));
      const name = screen.getByRole('textbox', { name: '时间块名称' });
      client.timeblocks.snapshot.mockResolvedValueOnce(activeSnapshot());
      await act(async () => { await owner.refresh(); });
      fireEvent.keyDown(name, { key: 'Enter', ctrlKey: true });
      expect(screen.getByRole('button', { name: '开始计时' })).toBeDisabled();
      expect(client.timeblocks.command).not.toHaveBeenCalled();
      await act(async () => { await owner.refresh(); });
      fireEvent.keyDown(name, { key: 'Enter', ctrlKey: true });
      await waitFor(() => expect(client.timeblocks.command).toHaveBeenCalledOnce());
      expect(client.timeblocks.command.mock.calls[0][0].action).toMatchObject({ kind: 'start', name: '起步', timer: { mode: 'count_up' } });
    } finally { ui.unmount(); await owner.close(); }
  });

  it('does not let native Enter submit or turn IME confirmation and held shortcuts into starts', async () => {
    const { owner, client } = await idleController();
    const ui = render(<BetaNowQuickStart controller={owner} onClose={vi.fn()} onDetails={vi.fn()} />);
    try {
      const name = screen.getByRole('textbox', { name: '时间块名称' });
      fireEvent.change(name, { target: { value: '先确认输入' } });
      expect(fireEvent.keyDown(name, { key: 'Enter' })).toBe(false);
      fireEvent.keyDown(name, { key: 'Enter', ctrlKey: true, keyCode: 229 });
      fireEvent.keyDown(name, { key: 'Enter', ctrlKey: true, isComposing: true });
      fireEvent.keyDown(name, { key: 'Enter', ctrlKey: true, repeat: true });
      expect(owner.snapshot().pending).toHaveLength(0);
      expect(client.timeblocks.command).not.toHaveBeenCalled();
    } finally { ui.unmount(); await owner.close(); }
  });

  it('does not close or discard the next draft when a previous start is confirmed late', async () => {
    const { owner, client } = await idleController();
    const result = deferred<BetaReceipt>();
    client.timeblocks.command.mockReturnValueOnce(result.promise);
    const close = vi.fn();
    const ui = render(<BetaNowQuickStart controller={owner} onClose={close} onDetails={vi.fn()} />);
    try {
      const input = screen.getByRole('textbox', { name: '时间块名称' });
      fireEvent.change(input, { target: { value: '原稿' } });
      fireEvent.click(screen.getByRole('button', { name: '开始计时' }));
      await waitFor(() => expect(client.timeblocks.command).toHaveBeenCalledOnce());
      fireEvent.change(input, { target: { value: '下一项' } });
      await act(async () => result.resolve(receipt(client.timeblocks.command.mock.calls[0][0])));
      expect(owner.snapshot().draft.name).toBe('下一项');
      expect(close).not.toHaveBeenCalled();
    } finally { ui.unmount(); await owner.close(); }
  });

  it('does not start when the controls are blocked', async () => {
    const client = timeblockClient();
    client.timeblocks.snapshot.mockRejectedValue({ code: 'timeblock_history_incomplete', message: 'incomplete' });
    const owner = await BetaTimeblockController.open(client, D, P, { journal: memoryIntentJournal() });
    await owner.refresh();
    const ui = render(<BetaNowQuickStart controller={owner} onClose={vi.fn()} onDetails={vi.fn()} />);
    try {
      const name = screen.getByRole('textbox', { name: '时间块名称' });
      fireEvent.change(name, { target: { value: '阻塞态' } });
      fireEvent.keyDown(name, { key: 'Enter', ctrlKey: true });
      expect(client.timeblocks.command).not.toHaveBeenCalled();
    } finally { ui.unmount(); await owner.close(); }
  });
});
