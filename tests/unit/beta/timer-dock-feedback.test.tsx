import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { BetaReceipt } from '@/beta/client';
import { deferred } from './fixtures';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BetaNowTimerFeedback } from '@/beta/BetaNowTimerFeedback';
import { BetaNowTimerDock } from '@/beta/BetaNowTimerDock';
import { BetaTimeblockController } from '@/beta/timeblocks-controller';
import { B, D, P, activeSnapshot, receipt, timeblockClient } from './timeblock-fixtures';
import { memoryIntentJournal } from './timeblock-ui-fixtures';

afterEach(() => { cleanup(); vi.restoreAllMocks(); localStorage.clear(); });

async function activeController() {
  const client = timeblockClient(); client.timeblocks.snapshot.mockResolvedValue(activeSnapshot());
  const owner = await BetaTimeblockController.open(client, D, P, { journal: memoryIntentJournal() });
  await owner.refresh();
  return { owner, client };
}

describe('timer dock feedback stays in place', () => {
  it('distinguishes a confirmed soft deadline from a countdown awaiting confirmation', async () => {
    const { owner, client } = await activeController();
    const snapshot = activeSnapshot();
    const active = { ...snapshot.active!, work_ms: 1000, timer: { mode: 'count_down', duration_ms: 1000, end_mode: 'soft' } as const, deadline: null };
    client.timeblocks.snapshot.mockResolvedValue({ ...snapshot, active });
    await owner.refresh();
    const ui = render(<BetaNowTimerDock controller={owner} onCollapse={vi.fn()} onRequestFeedback={vi.fn()} />);
    try {
      expect(screen.queryByText(/到点继续/)).not.toBeInTheDocument();
      client.timeblocks.snapshot.mockResolvedValue({ ...snapshot, active: { ...active, deadline_reached: true } });
      await waitFor(async () => { await owner.refresh(); expect(screen.getByText(/到点继续/)).toBeVisible(); });
      expect(screen.getByRole('button', { name: '结束时间块并填写反馈' })).toBeEnabled();
    } finally { ui.unmount(); await owner.close(); }
  });
  // This pins the reported bug: the dock reports the request upward and must
  // never be the thing that opens a drawer.
  it('hands the feedback request upward without opening the drawer', async () => {
    const { owner } = await activeController();
    const openDrawer = vi.fn();
    const ui = render(<BetaNowTimerDock controller={owner} onCollapse={vi.fn()}
      onRequestFeedback={openDrawer} />);
    try {
      const end = await screen.findByRole('button', { name: '结束时间块并填写反馈' });
      fireEvent.click(end);
      expect(openDrawer).toHaveBeenCalledOnce();
      // The dock itself stays a passive reporter: no dialog, no drawer.
      expect(screen.queryByTestId('new-focus-feedback-textarea')).not.toBeInTheDocument();
    } finally { ui.unmount(); await owner.close(); }
  });

  it('never ends the new active block in response to a stale request for another block', async () => {
    const { owner, client } = await activeController();
    const ui = render(<BetaNowTimerFeedback controller={owner} client={client} profileId={P}
      request={{ blockId: D, attempt: 1 }}/>);
    try {
      expect(await screen.findByRole('alert')).toHaveTextContent('时间块已变化');
      expect(owner.snapshot().pending).toEqual([]);
      expect(client.timeblocks.command).not.toHaveBeenCalled();
    } finally { ui.unmount(); await owner.close(); }
  });

  it('does not open a feedback form or end another block when ending has no receipt', async () => {
    const { owner, client } = await activeController();
    client.timeblocks.command.mockRejectedValueOnce(new Error('no acknowledgement'));
    const ui = render(<BetaNowTimerFeedback controller={owner} client={client} profileId={P}
      request={{ blockId: B, attempt: 1 }}/>);
    try {
      await waitFor(() => expect(owner.snapshot().pending[0]?.state).toBe('unknown'));
      expect(screen.queryByTestId('new-focus-feedback-textarea')).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: '查证结束操作' }));
      await screen.findByTestId('new-focus-feedback-textarea');
      const [before, after] = client.timeblocks.command.mock.calls;
      expect(after[0]).toEqual(before[0]);
      expect(client.receipt).toHaveBeenCalledWith(P, before[0].command_id);
    } finally { ui.unmount(); await owner.close(); }
  });

  it('keeps unconfirmed feedback editable and reconciles the old command without clearing a newer draft', async () => {
    const { owner, client } = await activeController();
    const committed = vi.fn();
    const ui = render(<BetaNowTimerFeedback controller={owner} client={client} profileId={P}
      request={{ blockId: B, attempt: 1 }} onCommitted={committed}/>);
    try {
      const field = await screen.findByTestId('new-focus-feedback-textarea');
      client.timeblocks.command.mockRejectedValueOnce(new Error('lost receipt'));
      fireEvent.change(field, { target: { value: '第一次反馈' } });
      fireEvent.click(screen.getByTestId('new-focus-feedback-confirm'));
      await waitFor(() => expect(owner.snapshot().pending[0]?.state).toBe('unknown'));
      expect(committed).not.toHaveBeenCalled();
      expect(field).toBeVisible();
      expect(field).toHaveValue('第一次反馈');
      fireEvent.change(field, { target: { value: '保留的新稿' } });
      fireEvent.click(screen.getByRole('button', { name: '查证反馈提交' }));
      await waitFor(() => expect(committed).toHaveBeenCalledOnce());
      const [, original, retry] = client.timeblocks.command.mock.calls;
      expect(retry[0]).toEqual(original[0]);
      expect(owner.snapshot().feedback[B].text).toBe('保留的新稿');
      expect(field).toHaveValue('保留的新稿');
      expect(screen.getByRole('button', { name: '追加反馈' })).toBeEnabled();
    } finally { ui.unmount(); await owner.close(); }
  });

  it('handles an already pending older block without touching the new active one', async () => {
    const client = timeblockClient();
    client.timeblocks.snapshot.mockResolvedValue({ ...activeSnapshot(), pending_feedback: [D] });
    const owner = await BetaTimeblockController.open(client, D, P, { journal: memoryIntentJournal() });
    await owner.refresh();
    const ui = render(<BetaNowTimerFeedback controller={owner} client={client} profileId={P}
      request={{ blockId: D, attempt: 1 }}/>);
    try {
      const field = await screen.findByTestId('new-focus-feedback-textarea');
      expect(client.timeblocks.command).not.toHaveBeenCalled();
      fireEvent.change(field, { target: { value: '给旧块的反馈' } });
      fireEvent.click(screen.getByTestId('new-focus-feedback-confirm'));
      await waitFor(() => expect(client.timeblocks.command).toHaveBeenCalledOnce());
      expect(client.timeblocks.command.mock.calls[0][0].action).toMatchObject({ kind: 'submit_feedback', block_id: D });
    } finally { ui.unmount(); await owner.close(); }
  });

  it('renders the in-place feedback form and submits it without a drawer', async () => {
    const { owner, client } = await activeController();
    const ui = render(<BetaNowTimerFeedback controller={owner} client={client} profileId={P}
      request={{ blockId: B, attempt: 1 }} />);
    try {
      const form = await screen.findByTestId('new-focus-feedback-textarea');
      expect(form).toBeInTheDocument();
      expect(screen.queryByRole('dialog', { name: '时间块' })).not.toBeInTheDocument();
      fireEvent.change(form, { target: { value: '这次专注完成了' } });
      fireEvent.click(screen.getByTestId('new-focus-feedback-confirm'));
      await waitFor(() => expect(client.timeblocks.command.mock.calls.map(([command]) => command.action.kind))
        .toEqual(['end_action', 'submit_feedback']));
    } finally { ui.unmount(); await owner.close(); }
  });

  it('explains an explicit rejection inside the dialog and preserves the draft for review', async () => {
    const { owner, client } = await activeController();
    const ui = render(<BetaNowTimerFeedback controller={owner} client={client} profileId={P} request={{ blockId: B, attempt: 1 }}/>);
    try {
      const field = await screen.findByTestId('new-focus-feedback-textarea');
      client.timeblocks.command.mockRejectedValueOnce({ code: 'timeblock_conflict', message: 'private answer' });
      fireEvent.change(field, { target: { value: '保留反馈' } });
      fireEvent.click(screen.getByTestId('new-focus-feedback-confirm'));
      const dialog = within(screen.getByRole('dialog'));
      expect(await dialog.findByRole('alert')).toHaveTextContent('反馈未被接受');
      expect(field).toHaveValue('保留反馈');
      expect(dialog.getByRole('button', { name: '提交反馈' })).toBeDisabled();
      fireEvent.click(dialog.getByRole('button', { name: '放弃被拒操作并刷新' }));
      expect(owner.snapshot().feedback[B].text).toEqual('保留反馈');
      expect(client.timeblocks.command).toHaveBeenCalledTimes(2);
    } finally { ui.unmount(); await owner.close(); }
  });

  it('does not open a stale feedback dialog when a previous block response arrives late', async () => {
    const { owner, client } = await activeController();
    const first = deferred<BetaReceipt>();
    client.timeblocks.command.mockReturnValueOnce(first.promise);
    const view = (id: string, attempt: number) => <BetaNowTimerFeedback controller={owner} client={client} profileId={P}
      request={{ blockId: id, attempt }}/>;
    const ui = render(view(B, 1));
    try {
      await waitFor(() => expect(client.timeblocks.command).toHaveBeenCalledOnce());
      ui.rerender(view(D, 2));
      await act(async () => first.resolve(receipt(client.timeblocks.command.mock.calls[0][0])));
      expect(screen.queryByTestId('new-focus-feedback-textarea')).not.toBeInTheDocument();
      expect(client.timeblocks.command).toHaveBeenCalledOnce();
    } finally { ui.unmount(); await owner.close(); }
  });

  it('opens the form directly when the block already awaits feedback', async () => {
    const client = timeblockClient();
    client.timeblocks.snapshot.mockResolvedValue({
      ...activeSnapshot(),
      active: { ...activeSnapshot().active!, phase: 'feedback_pending', deadline: null, deadline_reached: true },
      pending_feedback: [B],
    });
    const owner = await BetaTimeblockController.open(client, D, P, { journal: memoryIntentJournal() });
    await owner.refresh();
    const ui = render(<BetaNowTimerFeedback controller={owner} client={client} profileId={P}
      request={{ blockId: B, attempt: 1 }} />);
    try {
      expect(await screen.findByTestId('new-focus-feedback-textarea')).toBeInTheDocument();
      expect(client.timeblocks.command).not.toHaveBeenCalled();
    } finally { ui.unmount(); await owner.close(); }
  });

  it('does not end the block when the in-place request arrives while controls are blocked', async () => {
    const client = timeblockClient();
    client.timeblocks.snapshot.mockRejectedValue({ code: 'timeblock_history_incomplete', message: 'incomplete' });
    const owner = await BetaTimeblockController.open(client, D, P, { journal: memoryIntentJournal() });
    await owner.refresh();
    const ui = render(<BetaNowTimerFeedback controller={owner} client={client} profileId={P}
      request={{ blockId: B, attempt: 1 }} />);
    try {
      // Blocked controls still expose the form so the user can write while the
      // cause is resolved, but no end command may be sent on their behalf.
      await waitFor(() => expect(client.timeblocks.snapshot).toHaveBeenCalled());
      await waitFor(() => expect(owner.snapshot().errorCode).toBe('timeblock_history_incomplete'));
      expect(client.timeblocks.command).not.toHaveBeenCalled();
      expect(screen.queryByTestId('new-focus-feedback-textarea')).not.toBeInTheDocument();
    } finally { ui.unmount(); await owner.close(); }
  });

  it('keeps the feedback dialog above the side drawer so it cannot be covered', async () => {
    const { owner, client } = await activeController();
    const ui = render(<>
      <div className="beta-now-drawer" data-testid="drawer-probe" style={{ zIndex: 81 }} />
      <BetaNowTimerFeedback controller={owner} client={client} profileId={P}
        request={{ blockId: B, attempt: 1 }} />
    </>);
    try {
      const form = await screen.findByTestId('new-focus-feedback-textarea');
      const dialog = form.closest('[role="dialog"]') as HTMLElement | null;
      expect(dialog).not.toBeNull();
      // A dedicated elevated layer must beat the drawer's z-index (81).
      expect(dialog!.className).toMatch(/z-\[(9[0-9]|[1-9][0-9]{2,})\]/);
    } finally { ui.unmount(); await owner.close(); }
  });
});
