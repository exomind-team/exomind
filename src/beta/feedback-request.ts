import { useEffect, useRef } from 'react';
import { timeblockControlsBlocked, type BetaTimeblockController } from './timeblocks-controller';

/** An in-app action, never an acknowledgement of an external notification. */
export interface BetaFocusFeedbackRequest { blockId: string; attempt: number }

async function prepareFeedback(controller: BetaTimeblockController, id: string) {
  const state = controller.snapshot();
  const active = state.remote?.active;
  if (state.remote?.pending_feedback.includes(id) || (active?.block_id === id && active.phase === 'feedback_pending')) return;
  if (active?.block_id !== id || active.phase === 'completed') {
    throw new Error('时间块已变化，未结束其他时间块。请在时间块详情中核对。');
  }
  if (timeblockControlsBlocked(state)) throw new Error('计时状态未确认，请在时间块详情中查证后重试。');
  const receipt = await controller.control('end_action', id);
  if (!receipt) throw new Error('结束操作尚未确认，请先查证原操作。');
}

/** The exact request owns the transition, not whichever block happens to be
 * active when a view re-renders. A StrictMode effect replay can observe the
 * same promise but must not create a second command or reopen a closed form. */
export function useFeedbackRequest(
  controller: BetaTimeblockController,
  request: BetaFocusFeedbackRequest | undefined,
  ready: boolean,
  onOpen: (blockId: string) => void,
  onError: (message: string) => void,
) {
  const operation = useRef<{ controller: BetaTimeblockController; key: string; result: Promise<void> }>();
  const handlers = useRef({ onOpen, onError });
  handlers.current = { onOpen, onError };
  const id = request?.blockId;
  const attempt = request?.attempt;
  useEffect(() => {
    if (!id || !ready) return;
    const key = `${id}:${attempt}`;
    if (operation.current?.controller !== controller || operation.current.key !== key) {
      operation.current = { controller, key, result: prepareFeedback(controller, id) };
    }
    let observing = true;
    void operation.current.result.then(() => {
      if (observing) handlers.current.onOpen(id);
    }, failure => {
      if (observing) handlers.current.onError(failure instanceof Error ? failure.message : '结束操作未确认，请在时间块详情中查证。');
    });
    return () => { observing = false; };
  }, [controller, id, attempt, ready]);
}
