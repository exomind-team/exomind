import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BetaNowStatusBar } from '@/beta/BetaNowStatusBar';
import { BetaNowTimerDock } from '@/beta/BetaNowTimerDock';
import { BetaTimeblockController } from '@/beta/timeblocks-controller';
import { getBetaTimerStripClick, getBetaTimerStripPosition, setBetaTimerStripClick, setBetaTimerStripPosition } from '@/beta/preferences';
import { D, P, activeSnapshot, timeblockClient } from './timeblock-fixtures';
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
    const ui = render(<BetaNowTimerDock controller={owner} onCollapse={collapse} />);
    try {
      expect(await screen.findByTestId('beta-now-timer-dock-clock')).toHaveTextContent(/\d{2}:\d{2}/);
      expect(screen.getByRole('button', { name: '暂停计时' })).toBeEnabled();
      fireEvent.click(screen.getByTestId('beta-now-timer-dock-clock'));
      expect(collapse).toHaveBeenCalledOnce();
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
