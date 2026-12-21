import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { BetaTaskPanel, type BetaTaskPanelService } from '@/beta/BetaTaskPanel';
import type { TaskNode } from '@/lib/types/task';

function task(overrides: Partial<TaskNode> = {}): TaskNode {
  return {
    id: 'task-1',
    title: '整理学校材料',
    description: '把课程材料整理成可打印版本',
    status: 'pending',
    priority: 'high',
    tags: [],
    dependsOn: [],
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

function service(tasks: TaskNode[] = []): BetaTaskPanelService {
  return {
    listTasks: vi.fn().mockResolvedValue(tasks),
    createTask: vi.fn().mockImplementation(async ({ title }) => task({ id: 'task-2', title })),
    transitionTask: vi.fn().mockImplementation(async (id, status) => task({ id, status, title: '整理学校材料' })),
    cancelTask: vi.fn().mockImplementation(async (id) => task({ id, status: 'cancelled', title: '整理学校材料' })),
    onTaskChange: vi.fn().mockReturnValue(() => {}),
  };
}

describe('BetaTaskPanel', () => {
  it('reads existing tasks and creates a new task through TaskService', async () => {
    const taskService = service([task()]);
    render(<BetaTaskPanel service={taskService}/>);

    expect(await screen.findByText('整理学校材料')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('新任务标题'), { target: { value: '准备考试资料' } });
    fireEvent.click(screen.getByRole('button', { name: '添加任务' }));

    await waitFor(() => {
      expect(taskService.createTask).toHaveBeenCalledWith({ title: '准备考试资料' });
    });
    expect(await screen.findByText('准备考试资料')).toBeInTheDocument();
  });

  it('keeps cancelled tasks out of the active list', async () => {
    const taskService = service([task({ status: 'cancelled', title: '已取消事项' })]);
    render(<BetaTaskPanel service={taskService}/>);

    await waitFor(() => expect(taskService.listTasks).toHaveBeenCalledWith(true));
    expect(screen.queryByText('已取消事项')).toBeNull();
    expect(screen.getByText('还没有可继续的任务。')).toBeInTheDocument();
  });

  it('shows the current root and advances a task through the existing lifecycle', async () => {
    const taskService = service([task()]);
    render(<BetaTaskPanel service={taskService}/>);

    expect(await screen.findByTestId('beta-task-root')).toHaveTextContent('当前根任务：整理学校材料');
    fireEvent.click(screen.getByTestId('beta-task-transition-task-1'));

    await waitFor(() => {
      expect(taskService.transitionTask).toHaveBeenCalledWith('task-1', 'in_progress');
    });
    expect(screen.getByText('进行中 · 高优先级')).toBeInTheDocument();
  });
});
