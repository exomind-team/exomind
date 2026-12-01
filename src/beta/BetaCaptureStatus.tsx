import { useState } from 'react';
import { Check, Circle, Clock3, FilePenLine, Info, TriangleAlert } from 'lucide-react';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';

export function BetaCaptureStatus({ message, state, confirmedAt }: {
  message: string;
  state: 'idle' | 'draft' | 'committed' | 'pending' | 'error';
  confirmedAt?: number;
}) {
  const [dismissed, setDismissed] = useState(false);
  const [previous, setPrevious] = useState({ message, state, confirmedAt });
  if (message !== previous.message || state !== previous.state || confirmedAt !== previous.confirmedAt) {
    setPrevious({ message, state, confirmedAt });
    setDismissed(false);
  }
  const Icon = state === 'error' ? TriangleAlert : state === 'pending' ? Clock3 : state === 'committed' ? Check : state === 'draft' ? FilePenLine : Circle;
  const confirmation = typeof confirmedAt === 'number' && Number.isFinite(confirmedAt)
    ? '最后确认 ' + new Date(confirmedAt).toLocaleString() + ' · 本机提交回执' : '最后确认时间暂无记录';
  return <div className="flex items-center gap-1 text-xs text-secondary" data-capture-state={state}>
    {!dismissed && <button type="button" aria-label={'收起记录状态：' + message} onClick={() => setDismissed(true)}
      className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 rounded-lg px-2 py-1 text-left focus-visible:ring-2">
      <Icon size={14} aria-hidden="true" /><span role="status">{message}</span><span className="text-muted">{confirmation}</span>
    </button>}
    <Dialog><DialogTrigger asChild><button type="button" aria-label="记录保存状态" className="ml-auto rounded p-1">
      <Info size={14} aria-hidden="true"/></button></DialogTrigger>
      <DialogContent><DialogHeader><DialogTitle>记录保存状态</DialogTitle>
        <DialogDescription>草稿暂存与本机提交回执仅反映本机状态，不代表其他设备已收到。</DialogDescription></DialogHeader><p>{message}</p><p>{confirmation}</p></DialogContent>
    </Dialog>
  </div>;
}
