import { editComposer, readComposer } from './composer-dom';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BetaApp } from '@/beta/BetaApp';
import { BetaApiError } from '@/beta/api-error';
import { asyncDraftLocks, openBetaRecordsDrawer, openBetaTimerDrawer } from './fixtures';
import { D, P, activeSnapshot, timeblockClient } from './timeblock-fixtures';
import { BetaFocusTimer } from '@/beta/BetaFocusTimer';
import { BetaTimeblockController } from '@/beta/timeblocks-controller';
import { memoryIntentJournal } from './timeblock-ui-fixtures';

const locks = Object.getOwnPropertyDescriptor(navigator, 'locks');
beforeEach(() => {
  localStorage.clear(); sessionStorage.clear();
  Object.defineProperty(navigator, 'locks', { configurable: true, value: asyncDraftLocks() });
});
afterEach(() => {
  if (locks) Object.defineProperty(navigator, 'locks', locks);
  else Reflect.deleteProperty(navigator, 'locks');
});

describe('Beta daily workspace continuity', () => {
  it('hides and collapses panes without replacing the input or reading context, and always offers recovery', async () => {
    const client = timeblockClient();
    client.profiles.mockResolvedValue([{ profile_id: P, display_name: '我的档案' }]);
    const view = render(<BetaApp client={client} intentJournal={memoryIntentJournal()} />);
    const input = await screen.findByRole('textbox', { name: '记录当下' });
    const history = screen.getByLabelText('记录历史');
    await waitFor(() => expect(history).toHaveAttribute('aria-busy', 'false'));
    editComposer(input, '还在写的半句话');
    Object.defineProperties(history, { scrollHeight: { configurable: true, value: 1000 }, clientHeight: { configurable: true, value: 200 } });
    history.scrollTop = 280; fireEvent.scroll(history);
    const readsBefore = client.eventsPage.mock.calls.length;
    openBetaRecordsDrawer();
    expect(history).toBe(history);
    expect(history).toBeVisible();
    expect(screen.getByRole('textbox', { name: '记录当下' })).toBe(input);
    expect(readComposer(input)).toBe('还在写的半句话');
    expect(screen.queryByRole('button', { name: '折叠记录' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '隐藏记录' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '简洁记录' })).not.toBeInTheDocument();
    expect(client.eventsPage).toHaveBeenCalledTimes(readsBefore);
    fireEvent.click(screen.getByRole('button', { name: '关闭' }));
    expect(history).toBeVisible(); expect(history.scrollTop).toBe(280);
    expect(readComposer(input)).toBe('还在写的半句话');
    expect(client.capture).not.toHaveBeenCalled(); expect(client.timeblocks.command).not.toHaveBeenCalled();
    const closing = vi.mocked(navigator.locks.request).mock.results.at(-1)?.value;
    view.unmount();
    await act(async () => { await closing; });
    const next = render(<BetaApp client={client} intentJournal={memoryIntentJournal()} />);
    await screen.findByRole('textbox', { name: '记录当下' });
    expect(screen.getByLabelText('记录历史')).toBeVisible();
    next.unmount();
  });

  it('keeps feedback on Ctrl/Cmd+Enter even when message sending uses Enter', async () => {
    localStorage.setItem('exomind:beta:input-send-mode', 'enter-send');
    const client = timeblockClient();
    client.profiles.mockResolvedValue([{ profile_id: P, display_name: '我的档案' }]);
    client.timeblocks.snapshot.mockResolvedValue(activeSnapshot());
    render(<BetaApp client={client} intentJournal={memoryIntentJournal()} />);
    await screen.findByRole('textbox', { name: '记录当下' });
    openBetaTimerDrawer();
    fireEvent.click(await screen.findByRole('button', { name: '追加反馈' }));
    const input = screen.getByTestId('new-focus-feedback-textarea');
    fireEvent.change(input, { target: { value: '保留输入上下文' } });
    await waitFor(() => expect(screen.getByTestId('new-focus-feedback-confirm')).toBeEnabled());
    await act(async () => { fireEvent.keyDown(input, { key: 'Enter' }); });
    expect(client.timeblocks.command).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: 'Enter', ctrlKey: true, isComposing: true });
    expect(client.timeblocks.command).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: 'Enter', ctrlKey: true });
    await waitFor(() => expect(client.timeblocks.command).toHaveBeenCalledTimes(1));
    expect(client.timeblocks.command.mock.calls[0][0].action.kind).toBe('append_feedback');
    expect(client.capture).not.toHaveBeenCalled();
  });

  it('keeps a failed submission visible and retains its content when records are hidden', async () => {
    const client = timeblockClient(); client.profiles.mockResolvedValue([{ profile_id: P, display_name: '我的档案' }]);
    client.capture.mockRejectedValue(new Error('合成存储失败，原提交保留'));
    client.receipt.mockResolvedValue(null);
    render(<BetaApp client={client} intentJournal={memoryIntentJournal()} />);
    const input = await screen.findByRole('textbox', { name: '记录当下' });
    editComposer(input, '不能被隐藏的失败记录');
    fireEvent.click(screen.getByRole('button', { name: '发送' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toBeVisible();
    expect(alert).toHaveTextContent('结果待确认，保留原命令以便查证');
    expect(screen.queryByText(/合成存储失败，原提交保留/)).not.toBeInTheDocument();
    expect(readComposer(screen.getByRole('textbox', { name: '记录当下' }))).toBe('不能被隐藏的失败记录');
    expect(client.capture).toHaveBeenCalledTimes(1);
    const original = client.capture.mock.calls[0][0];
    expect(original).toMatchObject({ profile_id: P, text: '不能被隐藏的失败记录' });
    fireEvent.click(screen.getByRole('button', { name: '查证并重试' }));
    await waitFor(() => expect(client.receipt).toHaveBeenCalledWith(P, original.command_id));
    await waitFor(() => expect(client.capture).toHaveBeenCalledTimes(2));
    expect(client.capture.mock.calls[1][0]).toEqual(original);
    expect(await screen.findByRole('alert')).toBeVisible();
    expect(readComposer(input)).toBe('不能被隐藏的失败记录');
  });

  it('explains a recognized capture error without exposing provider diagnostics', async () => {
    const client = timeblockClient();
    client.profiles.mockResolvedValue([{ profile_id: P, display_name: '我的档案' }]);
    const diagnostic = 'synthetic-private-provider-detail';
    client.capture.mockRejectedValue(new BetaApiError('storage_failed', diagnostic));
    render(<BetaApp client={client} intentJournal={memoryIntentJournal()} />);
    const input = await screen.findByRole('textbox', { name: '记录当下' });
    editComposer(input, '保留待查证的存储失败草稿');
    fireEvent.click(screen.getByRole('button', { name: '发送' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toBeVisible();
    expect(alert).toHaveTextContent('存储操作失败');
    expect(alert).toHaveTextContent('保留原命令以便查证');
    expect(document.body).not.toHaveTextContent(diagnostic);
    expect(screen.getByRole('button', { name: '查证并重试' })).toBeEnabled();
    expect(readComposer(input)).toBe('保留待查证的存储失败草稿');
    expect(client.capture).toHaveBeenCalledTimes(1);
    expect(client.capture.mock.calls[0][0]).toMatchObject({ profile_id: P, text: '保留待查证的存储失败草稿' });
  });

  it('keeps the now page usable when the legacy layout preference cannot be saved', async () => {
    const client = timeblockClient(); client.profiles.mockResolvedValue([{ profile_id: P, display_name: '我的档案' }]);
    render(<BetaApp client={client} intentJournal={memoryIntentJournal()} />);
    const input = await screen.findByRole('textbox', { name: '记录当下' });
    const original = localStorage.setItem.bind(localStorage);
    const write = vi.spyOn(localStorage, 'setItem').mockImplementation(function(key, value) {
      if (key === 'exomind:beta:workspace-layout') throw new Error('synthetic preference write failure');
      return original(key, value);
    });
    try {
      openBetaRecordsDrawer();
      expect(screen.getByLabelText('记录历史')).toBeVisible();
      expect(screen.queryByText('布局已应用，但本机偏好未能保存')).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: '关闭' }));
      editComposer(input, '仍然可以记录');
      expect(readComposer(input)).toBe('仍然可以记录');
      expect(client.capture).not.toHaveBeenCalled();
    } finally { write.mockRestore(); }
  });

  it('keeps the history read scope stable while the records drawer opens and the draft is sent', async () => {
    const client = timeblockClient(); client.profiles.mockResolvedValue([{ profile_id: P, display_name: '我的档案' }]);
    render(<BetaApp client={client} intentJournal={memoryIntentJournal()} />);
    const input = await screen.findByRole('textbox', { name: '记录当下' });
    await waitFor(() => expect(screen.getByLabelText('记录历史')).toHaveAttribute('aria-busy', 'false'));
    const before = client.eventsPage.mock.calls.length;
    openBetaRecordsDrawer();
    expect(client.eventsPage).toHaveBeenCalledTimes(before);
    editComposer(input, '隐藏时仍然记录');
    fireEvent.click(screen.getByRole('button', { name: '发送' }));
    await screen.findByText('本机已保存');
    expect(screen.getByRole('textbox', { name: '记录当下' })).toBe(input);
    fireEvent.click(screen.getByRole('button', { name: '关闭' }));
    expect(screen.getByRole('textbox', { name: '记录当下' })).toBe(input);
    expect(readComposer(input)).toBe('');
  });

  it('stops hidden repaint work while the data owner keeps observing independently of the view', async () => {
    vi.useFakeTimers();
    const client = timeblockClient();
    const owner = await BetaTimeblockController.open(client, D, P, { journal: memoryIntentJournal() });
    await vi.advanceTimersByTimeAsync(0);
    const view = render(<BetaFocusTimer controller={owner} client={client} profileId={P} visible={false} />);
    try {
      const baseline = client.timeblocks.snapshot.mock.calls.length;
      await act(async () => { await vi.advanceTimersByTimeAsync(4000); });
      expect(client.timeblocks.snapshot).toHaveBeenCalledTimes(baseline + 4);
      view.rerender(<BetaFocusTimer controller={owner} client={client} profileId={P} visible />);
      await act(async () => { await vi.advanceTimersByTimeAsync(4000); });
      expect(client.timeblocks.snapshot).toHaveBeenCalledTimes(baseline + 8);
      view.unmount(); await owner.close();
      await act(async () => { await vi.advanceTimersByTimeAsync(4000); });
      expect(client.timeblocks.snapshot).toHaveBeenCalledTimes(baseline + 8);
      expect(client.timeblocks.command).not.toHaveBeenCalled();
    } finally { view.unmount(); await owner.close(); vi.useRealTimers(); }
  });
});
