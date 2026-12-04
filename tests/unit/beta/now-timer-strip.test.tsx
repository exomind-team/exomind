import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BetaNowStatusBar } from '@/beta/BetaNowStatusBar';
import { BetaNowTimerDock } from '@/beta/BetaNowTimerDock';
import { BetaFocusTimer } from '@/beta/BetaFocusTimer';
import { BetaTimeblockController } from '@/beta/timeblocks-controller';
import { getBetaTimerStripClick, getBetaTimerStripPosition, setBetaTimerStripClick, setBetaTimerStripPosition } from '@/beta/preferences';
import { B, D, P, activeSnapshot, timeblockClient } from './timeblock-fixtures';
import { memoryIntentJournal } from './timeblock-ui-fixtures';

afterEach(() => { cleanup(); vi.restoreAllMocks(); localStorage.clear(); });

async function activeController() {
  const client = timeblockClient(); client.timeblocks.snapshot.mockResolvedValue(activeSnapshot());
  const owner = await BetaTimeblockController.open(client, D, P, { journal: memoryIntentJournal() });
  await owner.refresh();
  return owner;
}

describe('configurable focus timer strip', () => {
  it('shows a live clock and only activates when the click behavior asks for it', async () => {
    const owner = await activeController();
    const activate = vi.fn();
    const ui = render(<BetaNowStatusBar controller={owner} onActivate={activate} />);
    try {
      expect(await screen.findByTestId('beta-now-status-clock')).toHaveTextContent(/\d{2}:\d{2}/);
      fireEvent.click(screen.getByTestId('beta-now-status'));
      expect(activate).toHaveBeenCalledOnce();
    } finally { ui.unmount(); await owner.close(); }

    const quiet = await activeController();
    const quietUi = render(<BetaNowStatusBar controller={quiet} />);
    try {
      expect(screen.getByTestId('beta-now-status').tagName).toBe('DIV');
      fireEvent.click(screen.getByTestId('beta-now-status'));
    } finally { quietUi.unmount(); await quiet.close(); }
  });

  it('collapses the expanded card from blank space but keeps the time control separate', async () => {
    const owner = await activeController();
    const collapse = vi.fn();
    const feedback = vi.fn();
    const ui = render(<BetaNowTimerDock controller={owner} onCollapse={collapse} onRequestFeedback={feedback} />);
    try {
      expect(await screen.findByTestId('beta-now-timer-dock-clock')).toHaveTextContent(/\d{2}:\d{2}/);
      expect(screen.getByRole('button', { name: '暂停计时' })).toBeEnabled();
      fireEvent.click(screen.getByTestId('beta-now-timer-dock-clock'));
      expect(collapse).toHaveBeenCalledOnce();
    } finally { ui.unmount(); await owner.close(); }
  });

  it('offers an explicit end/feedback action without mixing it into the pause control', async () => {
    const owner = await activeController();
    const feedback = vi.fn();
    const ui = render(<BetaNowTimerDock controller={owner} onCollapse={vi.fn()} onRequestFeedback={feedback} />);
    try {
      const end = await screen.findByRole('button', { name: '结束时间块并填写反馈' });
      expect(end).toBeEnabled();
      expect(screen.getByRole('button', { name: '暂停计时' })).not.toBe(end);
      fireEvent.click(end);
      expect(feedback).toHaveBeenCalledOnce();
      expect(screen.getByRole('button', { name: '暂停计时' })).toBeEnabled();
    } finally { ui.unmount(); await owner.close(); }
  });

  it('ends the block on an explicit dock request and opens its feedback form', async () => {
    const client = timeblockClient(); client.timeblocks.snapshot.mockResolvedValue(activeSnapshot());
    const owner = await BetaTimeblockController.open(client, D, P, { journal: memoryIntentJournal() });
    await owner.refresh();
    const ui = render(<BetaFocusTimer controller={owner} client={client} profileId={P}
      feedbackRequest={{ blockId: B, attempt: 1 }} />);
    try {
      const form = await screen.findByTestId('new-focus-feedback-textarea');
      expect(form).toBeInTheDocument();
      await waitFor(() => expect(client.timeblocks.command.mock.calls.map(([command]) => command.action.kind)).toEqual(['end_action']));
      expect(client.timeblocks.command.mock.calls[0][0].action).toMatchObject({ kind: 'end_action', block_id: B });
    } finally { ui.unmount(); await owner.close(); }
  });

  it('opens the feedback form directly when the block already awaits feedback', async () => {
    const client = timeblockClient();
    client.timeblocks.snapshot.mockResolvedValue({ ...activeSnapshot(), active: { ...activeSnapshot().active!, phase: 'feedback_pending', deadline: null, deadline_reached: true }, pending_feedback: [B] });
    const owner = await BetaTimeblockController.open(client, D, P, { journal: memoryIntentJournal() });
    await owner.refresh();
    const ui = render(<BetaFocusTimer controller={owner} client={client} profileId={P}
      feedbackRequest={{ blockId: B, attempt: 1 }} />);
    try {
      expect(await screen.findByTestId('new-focus-feedback-textarea')).toBeInTheDocument();
      expect(client.timeblocks.command).not.toHaveBeenCalled();
      const skip = screen.getByRole('button', { name: '明确跳过反馈' });
      expect(within(skip.closest('[role="dialog"]')!).getByTestId('new-focus-feedback-textarea')).toBeInTheDocument();
    } finally { ui.unmount(); await owner.close(); }
  });

  it('does not end the block when the dock request arrives while controls are blocked', async () => {
    const client = timeblockClient();
    client.timeblocks.snapshot.mockRejectedValue({ code: 'timeblock_history_incomplete', message: 'incomplete' });
    const owner = await BetaTimeblockController.open(client, D, P, { journal: memoryIntentJournal() });
    await owner.refresh();
    const ui = render(<BetaFocusTimer controller={owner} client={client} profileId={P}
      feedbackRequest={{ blockId: B, attempt: 1 }} />);
    try {
      await screen.findByText(/先让参与过此档案时间块的设备上线/);
      expect(client.timeblocks.command).not.toHaveBeenCalled();
      expect(screen.queryByTestId('new-focus-feedback-textarea')).not.toBeInTheDocument();
    } finally { ui.unmount(); await owner.close(); }
  });

  it('persists strip position and click preferences', () => {
    expect(getBetaTimerStripPosition()).toBe('bottom');
    expect(getBetaTimerStripClick()).toBe('expand');
    setBetaTimerStripPosition('top');
    setBetaTimerStripClick('ignore');
    expect(getBetaTimerStripPosition()).toBe('top');
    expect(getBetaTimerStripClick()).toBe('ignore');
  });
});
