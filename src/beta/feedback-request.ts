import { useEffect, useRef } from 'react';
import type { BetaTimeblockController } from './timeblocks-controller';

/** An explicit in-app request from the compact timer card. Unlike a deadline
 * handoff this never acknowledges an external notification. */
export interface BetaFocusFeedbackRequest { blockId: string; attempt: number }

/** Shared opener for an in-place feedback request.
 *
 * The request may arrive while the block is still running or after it already
 * awaits feedback. Running blocks take the same explicit end path the dock's
 * own action uses, so the dock card and the drawer cannot drift apart.
 *
 * The request identity is what gates opening. Controller snapshots must not
 * reopen a form the user just closed, and a stale snapshot must not swallow a
 * request either: the effect re-evaluates when `ready` flips true after the
 * first authoritative read. */
export function useFeedbackRequest(
  controller: BetaTimeblockController,
  request: BetaFocusFeedbackRequest | undefined,
  ready: boolean,
  onOpen: (blockId: string) => void,
  onError: (message: string) => void,
) {
  const key = request ? `${request.blockId}:${request.attempt}` : '';
  const opened = useRef('');
  useEffect(() => {
    if (!request || !ready) return;
    if (opened.current === key) return;
    const active = controller.snapshot().remote?.active ?? null;
    if (!active) return;
    opened.current = key;
    if (active.phase === 'feedback_pending') {
      onOpen(active.block_id);
      return;
    }
    void controller.control('end_action', active.block_id)
      .then(() => onOpen(active.block_id))
      .catch(failure => onError(
        failure && typeof failure === 'object' && 'message' in failure
          ? String(failure.message)
          : '时间块操作尚未确认，请查证后重试',
      ));
  }, [key, request, ready, controller, onOpen, onError]);
}
