import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { TimeBlockFeedbackDialog } from '@/ui/app/components/TimeBlockFeedbackDialog';
import { Button } from '@/components/ui/button';
import { runActionOnPrimaryModifierEnter } from '@/ui/app/components/dialog-submit-shortcuts';
import type { BetaClient } from './client';
import { timeblockControlsBlocked, type BetaTimeblockController } from './timeblocks-controller';
import { useFeedbackRequest, type BetaFocusFeedbackRequest } from './feedback-request';
import { BetaFeedbackRecovery, feedbackOperation } from './BetaFeedbackRecovery';

const message = (error: unknown) => error && typeof error === 'object' && 'message' in error
  ? String(error.message) : '时间块操作尚未确认，请查证后重试';

/** In-place feedback for the compact timer card.
 *
 * The drawer hosts a full timeblock panel, but the card must be able to finish
 * the same job where the user pressed it: opening the drawer to fill a form is
 * a detour, and on a phone it covers the very record list the user is reading.
 * This component owns only the dialog and the local draft; controller, journal
 * and Host still own the intent and the committed fact. */
export function BetaNowTimerFeedback({ controller, client, profileId, request, onCommitted }: {
  controller: BetaTimeblockController;
  client: BetaClient;
  profileId: string;
  request?: BetaFocusFeedbackRequest;
  onCommitted?: () => void;
}) {
  const state = useSyncExternalStore(controller.subscribe, controller.snapshot);
  const [openBlockId, setOpenBlockId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [confirmingSkip, setConfirmingSkip] = useState(false);
  const pending = feedbackOperation(state.pending, openBlockId);
  const disabled = timeblockControlsBlocked(state) || !!pending;
  const roster = useRoster(state, client, profileId);

  const [append, setAppend] = useState(false);
  const requestRevision = useRef(0);
  useEffect(() => {
    requestRevision.current++;
    setOpenBlockId(null);
    setError('');
    return () => { requestRevision.current++; };
  }, [controller, request?.blockId, request?.attempt]);
  const open = useCallback((blockId: string) => {
    setError('');
    setConfirmingSkip(false);
    setAppend(false);
    setOpenBlockId(blockId);
  }, []);
  useFeedbackRequest(controller, request, !!state.remote, open, setError);

  const blockId = openBlockId;
  const draft = blockId ? state.feedback[blockId]?.text ?? '' : '';
  const close = () => { requestRevision.current++; setConfirmingSkip(false); setOpenBlockId(null); setError(''); };
  const ending = state.pending.find(({ state, command: { action } }) => state === 'unknown'
    && action.kind === 'end_action' && action.block_id === request?.blockId);
  function dismissRejected() {
    if (pending?.state !== 'rejected') return;
    try { controller.dismissRejected(pending.command.command_id); void controller.refresh(); }
    catch (failure) { setError(message(failure)); }
  }

  async function reconcileEnd() {
    if (!ending || !request) return;
    const revision = requestRevision.current;
    try {
      const receipt = await controller.retry(ending.command.command_id);
      if (revision === requestRevision.current && receipt) open(request.blockId);
    } catch (failure) { if (revision === requestRevision.current) setError(message(failure)); }
  }

  async function submit(intent: 'submit' | 'skip' | 'reconcile' = 'submit') {
    if (!blockId) return;
    if (intent === 'reconcile' ? pending?.state !== 'unknown' : disabled || (confirmingSkip && intent !== 'skip')) return;
    const revision = requestRevision.current;
    setError('');
    try {
      const receipt = intent === 'reconcile' && pending ? await controller.retry(pending.command.command_id)
        : append ? await controller.appendFeedback(blockId) : await controller.submitFeedback(blockId, intent === 'skip');
      if (revision !== requestRevision.current || !receipt) return;
      onCommitted?.();
      // The journal clears only the submitted revision. A newer draft belongs
      // to the same block but must now be an explicit append, never a resubmit.
      if (controller.snapshot().feedback[blockId]?.text.trim()) setAppend(true);
      else close();
    } catch (failure) { if (revision === requestRevision.current) setError(message(failure)); }
  }
  const footer = confirmingSkip
    ? <>
        <span role="status" className="mr-auto text-xs text-secondary">确认后会记录为“已明确跳过反馈”。</span>
        <Button className="h-9 rounded-[10px]" variant="ghost" disabled={disabled} onClick={() => setConfirmingSkip(false)}>返回填写</Button>
        <Button aria-label="确认跳过反馈" className="h-9 rounded-[10px]" variant="ghost" disabled={disabled}
          onClick={() => { setConfirmingSkip(false); void submit('skip'); }}>确认跳过反馈</Button>
      </>
    : <Button aria-label="明确跳过反馈" className="h-9 rounded-[10px]" variant="ghost" disabled={disabled}
        onClick={() => setConfirmingSkip(true)}>跳过</Button>;

  return <>
    {!blockId && (error || ending) && <div className="flex flex-wrap items-center gap-2 px-5 py-2">
      <p role="alert" className="text-xs text-destructive">{error || '结束操作尚未确认，请先查证原操作。'}</p>
      {ending && <Button size="sm" variant="outline" onClick={() => void reconcileEnd()}>查证结束操作</Button>}
    </div>}
    <TimeBlockFeedbackDialog open={!!blockId} onOpenChange={next => { if (!next) close(); }}
      title={append ? '追加反馈' : '结束反馈'} description={blockId ? roster[blockId] ?? blockId.slice(0, 8) : ''} compact autoFocusFeedback
      feedback={draft}
      onFeedbackChange={text => {
        if (!blockId) return;
        try { controller.setFeedbackDraft(blockId, text); } catch (failure) { setError(message(failure)); }
      }}
      onFeedbackKeyDown={event => { runActionOnPrimaryModifierEnter(event, () => submit()); }}
      feedbackPlaceholder="记录本次专注的反馈..." feedbackTestId="new-focus-feedback-textarea"
      onSubmit={() => void submit()} submitLabel={append ? '追加反馈' : '提交反馈'}
      submitDisabled={disabled || !draft.trim() || confirmingSkip} submitTestId="new-focus-feedback-confirm"
      tasks={[]}
      textareaClassName="min-h-[96px] resize-none dark:bg-[rgba(255,255,255,0.06)] dark:border-[#FFFFFF15] dark:text-[#FAFAF9] dark:placeholder:text-[#78716C]"
      submitButtonClassName="inline-flex items-center justify-center rounded-[10px] bg-brand-accent px-4 py-2 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-60 hover:bg-brand-accent/90"
      extraContent={<>
        {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
        <BetaFeedbackRecovery operation={pending} onRetry={() => void submit('reconcile')} onDismiss={dismissRejected}/>
        {append && <p className="text-xs text-secondary">上次反馈已确认。新稿已保留，可另行追加。</p>}
        <p className="hidden text-[11px] text-muted [@media(pointer:fine)]:block">Ctrl/Cmd+Enter 提交 · Enter 换行</p>
      </>}
      footerContent={append || pending ? undefined : footer}
      // The record drawer sits at z-index 81; an in-place form must never be
      // covered by it (the reported bug showed a dialog opening underneath).
      overlayClassName="z-[94]"
      dialogClassName="z-[95]"
    />
  </>;
}

/** Known names for blocks in this profile. Explicit IDs remain readable when a
 * name is not yet known; this is not a completeness claim. */
function useRoster(
  state: ReturnType<BetaTimeblockController['snapshot']>,
  client: BetaClient,
  profileId: string,
): Record<string, string> {
  const [names, setNames] = useState<Record<string, string>>({});
  const revision = state.remote?.revision;
  useEffect(() => {
    let cancelled = false;
    void client.timeblocks?.nodes(profileId, { limit: 100 }).then(page => {
      if (cancelled) return;
      setNames(previous => {
        const next = { ...previous };
        for (const node of page.items) {
          if (node.payload.kind !== 'action') continue;
          const action = node.payload.action;
          if (action.kind === 'start') next[action.block_id] = action.name;
          else if (action.kind === 'rotate') next[action.next.block_id] = action.next.name;
        }
        return next;
      });
    }).catch(() => { /* Labels can remain explicit IDs; this is not a completeness claim. */ });
    return () => { cancelled = true; };
  }, [client, profileId, revision]);
  const roster: Record<string, string> = { ...names };
  if (state.remote?.active) roster[state.remote.active.block_id] = state.remote.active.name;
  for (const id of state.remote?.pending_feedback ?? []) roster[id] ??= `时间块 ${id.slice(0, 8)}`;
  return roster;
}
