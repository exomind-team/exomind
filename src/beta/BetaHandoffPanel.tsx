import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import type { BetaClient } from './client';
import { handoffLabels, type HandoffItem } from './handoff';
import { readHandoffs } from './handoff-store';

export interface HandoffEntry { root: string }

interface Props {
  client: BetaClient;
  profile: string;
  entry: HandoffEntry;
  onClose: () => void;
  onLocate: (id: string) => void;
}

export function BetaHandoffPanel({ client, profile, entry, onClose, onLocate }: Props) {
  const [item, setItem] = useState<HandoffItem>();
  const [message, setMessage] = useState('正在读取历史…');
  useEffect(() => {
    const abort = new AbortController();
    const timer = setTimeout(() => {
      abort.abort();
      setMessage('读取超时，请关闭重试或按「外心交接.v1」标签查找。');
    }, 15000);
    const source = client.handoffs;
    if (source) void readHandoffs(profile, source.page, abort.signal).then(result => {
      if (abort.signal.aborted) return;
      const found = result.items.find(row => row.root.event.event_id === entry.root);
      setItem(found);
      setMessage(found ? '' : '尚未收到完整的历史，请在原记录中查看。');
    }, () => {
      if (!abort.signal.aborted) setMessage('暂时无法读取完整历史，请按「外心交接.v1」标签查找。');
    }).finally(() => clearTimeout(timer));
    return () => { abort.abort(); clearTimeout(timer); };
  }, [client, profile, entry.root]);

  return <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
    <DialogContent className="max-h-[85dvh] overflow-y-auto">
      <DialogHeader><DialogTitle>旧交接记录</DialogTitle>
        <DialogDescription>仅供回看。需要继续讨论时，请在原记录上回复或提及成员。</DialogDescription>
      </DialogHeader>
      {message && <p role="status">{message}</p>}
      {item?.root.source && <Button variant="outline" onClick={() => { onClose(); onLocate(item.root.source!); }}>查看所附记录</Button>}
      {item && [...item.history, ...item.conflict, ...item.alternatives].map(step =>
        <button type="button" key={step.event.event_id} className="text-left rounded-xl bg-surface p-3"
          onClick={() => { onClose(); onLocate(step.event.event_id); }}>
          <span className="text-xs text-secondary">{handoffLabels[step.action]} · {step.event.author_id.slice(0, 8)}</span>
          <p className="whitespace-pre-wrap break-words">{step.body}</p>
        </button>)}
    </DialogContent>
  </Dialog>;
}
