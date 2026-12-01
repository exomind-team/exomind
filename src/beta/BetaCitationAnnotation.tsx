import { useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import type { CitationSource } from './citation-selection';

export interface AnnotationTarget {
  source: CitationSource;
  offsets: [number, number] | null;
  selectedText?: string;
}

export function BetaCitationAnnotation({ target, onClose, onInsert }: {
  target: AnnotationTarget;
  onClose: () => void;
  onInsert: (range: [number, number], comment: string) => boolean;
}) {
  const [comment, setComment] = useState('');
  const [insertError, setInsertError] = useState(false);
  const [offsets, setOffsets] = useState(target.offsets);
  const input = useRef<HTMLTextAreaElement>(null);
  const selected = offsets ? target.source.body.slice(...offsets) : '';
  const canInsert = !!offsets && !!selected.trim() && selected.length <= 8000 && !!comment.trim();
  function insert() {
    if (!canInsert || !offsets) return;
    if (onInsert(offsets, comment)) onClose();
    else setInsertError(true);
  }
  return <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
    <DialogContent onOpenAutoFocus={event => { event.preventDefault(); input.current?.focus(); }}
      onCloseAutoFocus={event => event.preventDefault()}>
      <DialogHeader><DialogTitle>批注消息</DialogTitle>
        <DialogDescription>这段批注将加入正在编辑的记录。</DialogDescription></DialogHeader>
      {target.offsets && target.offsets[1] - target.offsets[0] <= 8000 ? <blockquote className="max-h-32 overflow-auto whitespace-pre-wrap border-l-2 border-brand-accent pl-3 text-sm">{selected}</blockquote> :
        <label className="grid gap-1 text-sm">请在原文中选定要批注的片段
          {target.selectedText && <span className="text-xs text-muted">原选区：{target.selectedText.slice(0, 100)}</span>}
          <textarea readOnly value={target.source.body} className="max-h-40 rounded-lg border bg-surface p-2"
            onSelect={e => { const { selectionStart: start, selectionEnd: end } = e.currentTarget;
              setOffsets(end > start ? [start, end] : null); }} /></label>}
      <label className="grid gap-1 text-sm">批注文字<textarea ref={input} maxLength={8000} rows={3}
        className="rounded-lg border bg-surface p-2" value={comment} onChange={e => setComment(e.target.value)}
        onKeyDown={e => { if (!e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229 && e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); insert(); } }} /></label>
      {insertError && <p role="alert" className="text-xs text-destructive">未加入草稿。请完成正在组合的输入，并检查片段和批注中是否含有嵌套引用。</p>}
      <DialogFooter><Button variant="outline" onClick={onClose}>取消</Button><Button disabled={!canInsert} onClick={insert}>加入待发送</Button></DialogFooter>
    </DialogContent></Dialog>;
}

