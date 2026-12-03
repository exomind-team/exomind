import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { BetaHomePanel } from '@/beta/BetaHomePanel';
import { BetaReminderRulesSettings } from '@/beta/BetaReminderRulesSettings';
import { reminderRulesKey } from '@/beta/reminder-rules';
import type { BetaTimeblockController } from '@/beta/timeblocks-controller';

const PROFILE = 'bbfe8ac8-c340-4bd7-aac0-9af25ce43d86';
const DEVICE = '87fad756-6fe1-40f0-8975-09bf9098ab1f';

beforeEach(() => localStorage.clear());

function fakeFocus(): BetaTimeblockController {
  const snapshot = { remote: null, draft: { name: '', note: '', mode: 'countdown', minutes: 25, endMode: 'soft', revision: 0 }, feedback: {}, pending: [], confirmed: [], identity: null, receivedAt: 0, loading: false, error: null, errorCode: null, cacheError: null, persistenceState: 'idle' };
  return {
    subscribe: () => () => {},
    snapshot: () => snapshot,
    displayClock: () => null,
  } as unknown as BetaTimeblockController;
}

describe('home panel', () => {
  it('switches the three views and exposes quick actions', () => {
    const onModeChange = vi.fn();
    render(<BetaHomePanel mode="workbench" onModeChange={onModeChange} focus={fakeFocus()} items={[]} now={Date.now()} quiet={false} onQuietChange={() => {}} onQuickRecord={() => {}} onOpenTimer={() => {}}/>);
    expect(screen.getByTestId('beta-home-mode-workbench')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText('没有运行中的时间块')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('beta-home-mode-activity'));
    expect(onModeChange).toHaveBeenCalledWith('activity');
    fireEvent.click(screen.getByTestId('beta-home-mode-focus'));
    expect(onModeChange).toHaveBeenCalledWith('focus');
  });

  it('shows the quiet toggle only in focus and calls the handler', () => {
    const onQuietChange = vi.fn();
    const { rerender } = render(<BetaHomePanel mode="focus" onModeChange={() => {}} focus={fakeFocus()} items={[]} now={Date.now()} quiet={false} onQuietChange={onQuietChange} onQuickRecord={() => {}} onOpenTimer={() => {}}/>);
    fireEvent.click(screen.getByText('安静模式'));
    expect(onQuietChange).toHaveBeenCalledWith(true);
    rerender(<BetaHomePanel mode="workbench" onModeChange={() => {}} focus={fakeFocus()} items={[]} now={Date.now()} quiet={false} onQuietChange={onQuietChange} onQuickRecord={() => {}} onOpenTimer={() => {}}/>);
    expect(screen.queryByText('安静模式')).toBeNull();
  });
});

describe('reminder rules settings', () => {
  it('renders the three layouts, searches and creates a rule', () => {
    render(<BetaReminderRulesSettings profileId={PROFILE} deviceId={DEVICE}/>);
    expect(screen.getAllByText('soft-due').length).toBeGreaterThan(0);
    fireEvent.click(screen.getByText('时间轴'));
    expect(screen.getByText('soft-due · 到点提醒')).toBeInTheDocument();
    fireEvent.click(screen.getByText('按事件分组'));
    expect(screen.getByText('到点 · 1 条')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('搜索提醒规则'), { target: { value: 'prepare-five' } });
    const searchRows = [...document.querySelectorAll('article')].map(node => node.textContent ?? '');
    expect(searchRows.some(text => text.includes('soft-followup'))).toBe(false);
    fireEvent.click(screen.getByText('新建规则'));
    expect(screen.getByText('新建提醒规则')).toBeInTheDocument();
    fireEvent.click(screen.getByText('保存'));
    expect(screen.getByRole('status')).toHaveTextContent('已新增规则');
  });

  it('persists an enable toggle to the device-local key', () => {
    render(<BetaReminderRulesSettings profileId={PROFILE} deviceId={DEVICE}/>);
    fireEvent.click(screen.getByLabelText('停用 soft-due'));
    const stored = JSON.parse(localStorage.getItem(reminderRulesKey(PROFILE, DEVICE)) ?? '{}') as { rules?: { id: string; enabled: boolean }[] };
    expect(stored.rules?.find(rule => rule.id === 'soft-due')?.enabled).toBe(false);
  });
});
