import { Button } from '@/components/ui/button';
import type { PendingTimeblock } from './timeblocks-controller';

/** Only reconcile the displayed block's command, never the current editor text. */
export function feedbackOperation(operations: readonly PendingTimeblock[], blockId?: string | null) {
  const matches = operations.filter(({ command: { action } }) =>
    (action.kind === 'submit_feedback' || action.kind === 'append_feedback') && action.block_id === blockId);
  return matches.find(item => item.state !== 'rejected') ?? matches[matches.length - 1];
}

export function BetaFeedbackRecovery({ operation, onRetry, onDismiss }: {
  operation?: PendingTimeblock;
  onRetry: () => void;
  onDismiss: () => void;
}) {
  if (!operation) return null;
  if (operation.state === 'pending') return <p role="status" className="text-xs text-secondary">正在确认反馈…</p>;
  const rejected = operation.state === 'rejected';
  return <div className="space-y-2 text-xs text-secondary">
    <p role="alert">{rejected ? '时间块已变化，反馈未被接受。放弃这次操作不会删除反馈草稿。'
      : '反馈提交结果未确认。查证仍使用原命令，不会提交后来编辑的内容。'}</p>
    <Button size="sm" variant="outline" onClick={rejected ? onDismiss : onRetry}>
      {rejected ? '放弃被拒操作并刷新' : '查证反馈提交'}
    </Button>
  </div>;
}
