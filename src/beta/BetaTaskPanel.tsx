import { useEffect, useMemo, useState } from 'react';
import { ListTodo, Plus, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { getTaskService, type TaskService } from '@/lib/services/task.service';
import type { TaskNode } from '@/lib/types/task';

export type BetaTaskPanelService = Pick<TaskService, 'listTasks' | 'createTask' | 'onTaskChange'>;

const STATUS_LABEL: Record<TaskNode['status'], string> = {
  pending: '待办',
  in_progress: '进行中',
  suspended: '已挂起',
  completed: '已完成',
  cancelled: '已取消',
};

const STATUS_COLOR: Record<TaskNode['status'], string> = {
  pending: 'bg-stone-300',
  in_progress: 'bg-brand-accent',
  suspended: 'bg-amber-400',
  completed: 'bg-emerald-500',
  cancelled: 'bg-stone-400',
};

function taskMeta(task: TaskNode): string {
  const parts = [STATUS_LABEL[task.status]];
  if (task.priority === 'high') parts.push('高优先级');
  if (task.dueAt) {
    parts.push(`截止 ${new Date(task.dueAt).toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' })}`);
  }
  return parts.join(' · ');
}

export function BetaTaskPanel({ service }: { service?: BetaTaskPanelService }) {
  const taskService = useMemo(() => service ?? getTaskService(), [service]);
  const [tasks, setTasks] = useState<TaskNode[]>([]);
  const [draft, setDraft] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let disposed = false;
    const refresh = async () => {
      setLoading(true);
      try {
        const next = await taskService.listTasks(true);
        if (!disposed) {
          setTasks(next.sort((left, right) => right.updatedAt - left.updatedAt));
          setError('');
        }
      } catch (failure) {
        if (!disposed) {
          setError(failure instanceof Error ? failure.message : '任务尚未读取成功，请重试');
        }
      } finally {
        if (!disposed) setLoading(false);
      }
    };

    void refresh();
    const unsubscribe = taskService.onTaskChange(() => {
      void refresh();
    });
    return () => {
      disposed = true;
      unsubscribe();
    };
  }, [taskService]);

  const activeTasks = tasks.filter((task) => task.status !== 'cancelled');

  const createTask = async () => {
    const title = draft.trim();
    if (!title || saving) return;
    setSaving(true);
    try {
      const created = await taskService.createTask({ title });
      setTasks((current) => [created, ...current.filter((task) => task.id !== created.id)]);
      setDraft('');
      setError('');
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '任务尚未创建成功，请重试');
    } finally {
      setSaving(false);
    }
  };

  return (
    <section
      data-testid="beta-task-panel"
      aria-label="任务"
      className="rounded-xl border border-border-page bg-card px-3 py-3"
    >
      <div className="flex items-center gap-2">
        <ListTodo size={15} className="text-brand-accent" aria-hidden="true" />
        <h2 className="text-sm font-semibold">任务</h2>
        <span className="text-[11px] text-muted">{activeTasks.length} 项未取消</span>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="ml-auto h-7 w-7"
          aria-label="刷新任务"
          disabled={loading}
          onClick={() => taskService.listTasks(true).then((next) => setTasks(next.sort((left, right) => right.updatedAt - left.updatedAt))).catch(() => setError('任务刷新失败，请重试'))}
        >
          <RefreshCw size={13} aria-hidden="true" />
        </Button>
      </div>

      <form
        className="mt-3 flex gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          void createTask();
        }}
      >
        <input
          aria-label="新任务标题"
          className="min-w-0 flex-1 rounded-md border border-border-card bg-page px-3 py-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
          placeholder="添加任务与下一步"
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
        />
        <Button type="submit" size="sm" disabled={!draft.trim() || saving}>
          <Plus size={14} aria-hidden="true" />
          添加任务
        </Button>
      </form>

      {error && <p role="alert" className="mt-2 text-xs text-destructive">{error}</p>}
      {loading && !tasks.length && <p role="status" className="mt-3 text-xs text-muted">正在读取任务…</p>}
      {!loading && !activeTasks.length && <p className="mt-3 rounded-lg border border-dashed border-border-card px-3 py-4 text-center text-xs text-muted">还没有可继续的任务。</p>}
      {!!activeTasks.length && (
        <div className="mt-3 space-y-2">
          {activeTasks.map((task) => (
            <article key={task.id} className="flex min-w-0 items-start gap-2 rounded-lg border border-border-card bg-page px-3 py-2">
              <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${STATUS_COLOR[task.status]}`} aria-hidden="true" />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium">{task.title}</p>
                <p className="mt-0.5 text-[11px] text-muted">{taskMeta(task)}</p>
                {task.description && <p className="mt-1 line-clamp-2 text-xs text-secondary">{task.description}</p>}
              </div>
            </article>
          ))}
        </div>
      )}
    </section>
  );
}
