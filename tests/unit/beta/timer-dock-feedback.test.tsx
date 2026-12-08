import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BetaNowTimerFeedback } from '@/beta/BetaNowTimerFeedback';
import { BetaNowTimerDock } from '@/beta/BetaNowTimerDock';
import { BetaTimeblockController } from '@/beta/timeblocks-controller';
import { B, D, P, activeSnapshot, timeblockClient } from './timeblock-fixtures';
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
