import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { BetaHomePanel } from '@/beta/BetaHomePanel';
import type { BetaTaskPanelService } from '@/beta/BetaTaskPanel';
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

  it('keeps the existing views and exposes the task migration entry', async () => {
    const taskService: BetaTaskPanelService = {
      listTasks: vi.fn().mockResolvedValue([]),
      createTask: vi.fn(),
      transitionTask: vi.fn(),
      cancelTask: vi.fn(),
      onTaskChange: vi.fn().mockReturnValue(() => {}),
    };
    const onModeChange = vi.fn();
    const { rerender } = render(<BetaHomePanel mode="workbench" onModeChange={onModeChange} focus={fakeFocus()} items={[]} now={Date.now()} quiet={false} onQuietChange={() => {}} onQuickRecord={() => {}} onOpenTimer={() => {}} taskService={taskService}/>);

    expect(screen.getByTestId('beta-home-mode-workbench')).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByTestId('beta-home-mode-tasks'));
    expect(onModeChange).toHaveBeenCalledWith('tasks');
    rerender(<BetaHomePanel mode="tasks" onModeChange={onModeChange} focus={fakeFocus()} items={[]} now={Date.now()} quiet={false} onQuietChange={() => {}} onQuickRecord={() => {}} onOpenTimer={() => {}} taskService={taskService}/>);
    expect(screen.getByTestId('beta-task-panel')).toBeInTheDocument();
    expect(await screen.findByText('还没有可继续的任务。')).toBeInTheDocument();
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

  it('does not consume shortcuts from hidden settings, composition, other modifiers or another dialog', () => {
    const view = (hidden: boolean) => <section hidden={hidden}>
      <BetaReminderRulesSettings profileId={PROFILE} deviceId={DEVICE}/>
    </section>;
    const ui = render(view(true));
    expect(fireEvent.keyDown(window, { key: '/' })).toBe(true);
    ui.rerender(view(false));
    for (const extra of [{ isComposing: true }, { keyCode: 229 }, { ctrlKey: true }, { metaKey: true }, { altKey: true }]) {
      expect(fireEvent.keyDown(window, { key: '/', ...extra })).toBe(true);
    }
    const modal = render(<div role="dialog"><button>其他任务</button></div>);
    expect(fireEvent.keyDown(screen.getByText('其他任务'), { key: '/' })).toBe(true);
    modal.unmount();
    fireEvent.keyDown(window, { key: '/' });
    const search = screen.getByLabelText('搜索提醒规则');
    expect(search).toHaveFocus();
    fireEvent.change(search, { target: { value: '保留筛选' } });
    fireEvent.keyDown(search, { key: 'Escape', isComposing: true });
    expect(search).toHaveValue('保留筛选');
  });

  it('shows the scope and next trial, never a scheduled alarm, and saves weekly times independently of idle checks', () => {
    const view = () => <BetaReminderRulesSettings profileId={PROFILE} deviceId={DEVICE} profileName="实验档案"/>;
    const ui = render(view());
    const panel = screen.getByRole('region', { name: '提醒规则' });
    expect(panel).toHaveTextContent('实验档案 · 本机');
    expect(panel).toHaveTextContent('尚未连接前台提醒');
    fireEvent.change(screen.getByLabelText('时长（分钟）'), { target: { value: '30' } });
    expect(panel).toHaveTextContent('下一次试算：09:55');
    fireEvent.click(screen.getByLabelText('停用 prepare-five'));
    expect(panel).toHaveTextContent('下一次试算：10:00');
    fireEvent.click(screen.getByRole('button', { name: '新建定时提醒' }));
    fireEvent.change(screen.getByLabelText('规则 ID'), { target: { value: 'weekly' } });
    fireEvent.change(screen.getByLabelText('定时时刻'), { target: { value: '09:45' } });
    fireEvent.click(screen.getByRole('button', { name: '周二', pressed: true }));
    fireEvent.click(screen.getByRole('button', { name: '保存' }));
    expect(screen.getByRole('status')).toHaveTextContent('未排程');
    expect(panel).toHaveTextContent('下一次试算：09:45');
    fireEvent.click(screen.getByRole('button', { name: /跳到下一时刻/ }));
    expect(panel).not.toHaveTextContent('已触发');
    expect(panel).toHaveTextContent('模拟命中');
    ui.unmount();
    render(view());
    expect(screen.getByRole('region', { name: '提醒规则' })).toHaveTextContent('每周一、三、四、五、六、日 09:45');
    fireEvent.click(screen.getByLabelText('停用 weekly'));
    expect(screen.getByLabelText('时长（分钟）')).toHaveValue(25);
    expect(screen.getByRole('region', { name: '提醒规则' })).toHaveTextContent('下一次试算：09:55');
  });

  it('persists an enable toggle to the device-local key', () => {
    render(<BetaReminderRulesSettings profileId={PROFILE} deviceId={DEVICE}/>);
    fireEvent.click(screen.getByLabelText('停用 soft-due'));
    const stored = JSON.parse(localStorage.getItem(reminderRulesKey(PROFILE, DEVICE)) ?? '{}') as { rules?: { id: string; enabled: boolean }[] };
    expect(stored.rules?.find(rule => rule.id === 'soft-due')?.enabled).toBe(false);
  });
});
