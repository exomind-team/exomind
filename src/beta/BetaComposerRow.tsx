import { useId, useRef, useState, type ReactNode } from 'react';
import { ArrowUp, ClipboardPaste, Paperclip, Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';

/** The Beta-specific body editor shares the existing controller and attachment controls. */
export function BetaComposerRow({ editor, voiceControl, beforeControls, inputStatus, onSend, onPasteClick,
  onAttachmentClick, pasteFeedback, sendLabel, sendDisabled, hasContent, tags, showTags, variant = 'default' }: {
  tags: ReactNode; showTags: boolean; editor: ReactNode; voiceControl: ReactNode; beforeControls: ReactNode; inputStatus: ReactNode;
  onSend: () => void; onPasteClick: () => void; onAttachmentClick?: () => void;
  pasteFeedback: 'idle' | 'success' | 'error'; sendLabel: string; sendDisabled: boolean; hasContent: boolean;
  variant?: 'default' | 'journal';
}) {
  const [focused, setFocused] = useState(false);
  const [tools, setTools] = useState(false);
  const toolPanelId = useId();
  const toolTrigger = useRef<HTMLButtonElement>(null);
  const expanded = focused || tools || hasContent;
  const journal = variant === 'journal';
  return <section data-testid="new-now-input-row" aria-label="记录输入区"
    className={journal ? 'beta-now-composer' : 'shrink-0 max-h-[65dvh] overflow-y-auto border-t border-border-page bg-background px-3 py-2'}
    onFocus={() => setFocused(true)} onBlur={event => {
      if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false);
    }} onKeyDown={event => {
      if (event.key === 'Escape' && tools) {
        event.preventDefault();
        event.stopPropagation();
        setTools(false);
        toolTrigger.current?.focus({ preventScroll: true });
      }
    }}>
    {beforeControls}
    <div className={journal ? 'beta-now-composer-row' : 'flex items-end gap-1 rounded-2xl border border-border-card bg-card p-2 shadow-sm focus-within:border-brand-accent'}>
      <div className={journal ? 'beta-now-input min-w-0 flex-1' : 'min-w-0 flex-1'}>{editor}</div>
      {voiceControl}
      {expanded && <><Button ref={toolTrigger} type="button" variant="ghost" size="icon" aria-label="更多输入工具" aria-expanded={tools} aria-controls={toolPanelId}
        onClick={() => setTools(value => !value)} className={journal ? 'beta-now-icon-btn' : undefined}><Plus aria-hidden="true" size={18} /></Button>
        <Button type="button" size="icon" title={sendLabel} aria-label={sendLabel} disabled={sendDisabled}
          className={journal ? 'beta-now-send' : undefined}
          onMouseDown={e => e.preventDefault()} onClick={onSend}><ArrowUp aria-hidden="true" size={18} /></Button></>}
    </div>
    <div id={toolPanelId} hidden={!tools && !showTags}>
      {(tools || showTags) && tags}
      {tools && <div role="group" aria-label="输入工具与附件" className="mt-1 flex flex-wrap gap-1">
        {onAttachmentClick && <Button type="button" size="sm" variant="ghost" onClick={onAttachmentClick}><Paperclip aria-hidden="true" size={14} />附件</Button>}
        <Button type="button" size="sm" variant="ghost" onClick={onPasteClick}><ClipboardPaste aria-hidden="true" size={14} />剪贴板</Button>
      </div>}
    </div>
    {pasteFeedback !== 'idle' && <span role="status" className="text-xs text-muted">{pasteFeedback === 'success' ? '已粘贴' : '未粘贴'}</span>}
    {inputStatus ? <div className={journal ? 'beta-now-hint' : undefined}>{inputStatus}</div> : null}
  </section>;
}

