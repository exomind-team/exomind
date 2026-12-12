import type { CSSProperties, MouseEvent, ReactNode, Ref } from 'react';

/** α's message row, shared without its event store, profile or router hooks. */
export function ChatMessageRowView({
  eventId, tone, avatar, metadata, content, afterBubble, actions, rowRef,
  className = '', timelineKind, onBubbleBlankClick, located = false, variant = 'default', rowStyle,
}: {
  eventId: string;
  tone: 'user' | 'system' | 'agent-feedback';
  avatar: ReactNode;
  metadata: ReactNode;
  content: ReactNode;
  afterBubble?: ReactNode;
  actions?: ReactNode;
  rowRef?: Ref<HTMLDivElement>;
  className?: string;
  timelineKind?: 'capture' | 'timeblock' | 'summary/1' | 'agent_summary/1';
  onBubbleBlankClick?: () => void;
  located?: boolean;
  variant?: 'default' | 'journal';
  rowStyle?: CSSProperties;
}) {
  const journal = variant === 'journal';
  const locatedClass = located
    ? journal
      ? 'beta-now-located'
      : 'rounded-2xl bg-brand-accent/5 ring-2 ring-brand-accent/60 ring-offset-2 ring-offset-page scroll-mt-6 dark:ring-offset-page-dark'
    : '';
  const handleBubbleClick = (event: MouseEvent<HTMLDivElement>) => {
    if (!onBubbleBlankClick || event.defaultPrevented || event.button !== 0) return;
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || event.detail > 1) return;
    if (event.target !== event.currentTarget) {
      // Plain journal text is a fallback trigger. Never steal a link, embedded
      // control, selection or a click that bubbled through a React portal.
      const target = event.target;
      if (!journal || !(target instanceof Element) || !event.currentTarget.contains(target)
        || !target.closest('[data-citation-source]')
        || target.closest('a, button, input, textarea, select, label, summary, audio, video, img, [role="button"], [role="link"], [contenteditable]')) return;
    }
    if (event.currentTarget.ownerDocument.getSelection()?.isCollapsed === false) return;
    onBubbleBlankClick();
  };

  if (tone === 'user') return <div ref={rowRef} style={rowStyle} className={`flex justify-end gap-2 ${locatedClass} ${journal ? 'beta-now-msg user' : ''} ${className}`}
    data-event-id={eventId} data-testid="new-mobile-user-message-row" data-timeline-kind={timelineKind}
    data-message-located={located ? 'true' : undefined}>
    <div className={`flex max-w-[84%] flex-col items-end ${journal ? 'beta-now-body' : ''}`}>
      <div className={`mb-1 flex flex-wrap items-center justify-end gap-1 text-[11px] leading-[1.4] ${journal ? 'beta-now-meta' : ''}`} data-testid="new-mobile-message-meta">{metadata}</div>
      {content !== null && content !== undefined && <div onClick={onBubbleBlankClick ? handleBubbleClick : undefined} data-testid={onBubbleBlankClick ? 'beta-message-bubble' : undefined} className={journal
        ? 'beta-now-bubble bg-user-bubble w-fit max-w-full'
        : `${onBubbleBlankClick ? 'w-fit max-w-full ' : ''}rounded-2xl bg-user-bubble px-[14px] py-[10px] text-[13px] leading-[1.6] text-user-bubble-text [&_.prose]:text-inherit [&_.prose_p]:text-inherit [&_.prose_li]:text-inherit`}>{content}</div>}
      {afterBubble}{actions}
    </div>
    {avatar}
  </div>;
  const feedback = tone === 'agent-feedback';
  return <div ref={rowRef} style={rowStyle} className={`flex items-start gap-2 ${locatedClass} ${journal ? 'beta-now-msg agent' : ''} ${className}`}
    data-event-id={eventId} data-testid="new-mobile-system-message-row" data-timeline-kind={timelineKind}
    data-message-located={located ? 'true' : undefined}>
    {avatar}
    <div className={`min-w-0 max-w-[85%] flex-1 ${journal ? 'beta-now-body' : ''}`}>
      <div className={`mb-1 flex flex-wrap items-center gap-1 text-[11px] leading-[1.4] ${journal ? 'beta-now-meta' : ''}`} data-testid="new-mobile-message-meta">{metadata}</div>
      {content !== null && content !== undefined && <div onClick={onBubbleBlankClick ? handleBubbleClick : undefined} className={journal
        ? 'beta-now-bubble w-fit max-w-full'
        : `${onBubbleBlankClick ? 'w-fit max-w-full ' : ''}rounded-2xl border px-[14px] py-3 text-[13px] leading-[1.6] ${feedback ? 'border-violet-200 bg-violet-50 text-violet-950 dark:border-violet-800 dark:bg-violet-950/35 dark:text-violet-100' : 'border-card bg-card text-strong'}`}
        data-testid={onBubbleBlankClick ? 'beta-message-bubble' : feedback ? 'new-mobile-agent-feedback-bubble' : undefined}>{content}</div>}
      {afterBubble}{actions}
    </div>
  </div>;
}
