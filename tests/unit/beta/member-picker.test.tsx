// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { BetaReferencePicker } from '@/beta/BetaReferencePicker';
import { BetaCaptureMarkdown } from '@/beta/BetaCaptureMarkdown';
import type { BetaClient } from '@/beta/client';
import type { ObjectReference } from '@/beta/members';

afterEach(cleanup);
const target = '522048cf-8e3c-4980-8266-15981b74fe70';
it('selects a timeblock by original event even when another profile has the same block name', async () => {
  const start = { name: '讨论', kind: 'start', block_id: target };
  const node = { event_id: target, profile_id: 'p', effective_at_ms: 12000, payload: { kind: 'action', action: start } };
  const nodes = vi.fn(async () => ({ items: [node, { ...node, profile_id: 'q', event_id: 'other' }] }));
  const pick = vi.fn();
  render(<BetaReferencePicker trigger={{ prefix: '#', start: 1, query: '讨' }}
    profile="p" device="tablet" editor={null} error="" client={{ timeblocks: { nodes } } as unknown as BetaClient}
    onManage={vi.fn()} onDismiss={vi.fn()} onPick={pick}/>);
  const option = await screen.findByRole('button', { name: /讨论/ });
  fireEvent.click(option);
  expect(pick).toHaveBeenCalledWith({ kind: 'timeblock', target, start: 1, length: 3 }, '#讨论');
  expect(nodes).toHaveBeenCalledWith('p', { limit: 100 });
});

it('links only the selected span and preserves the literal duplicate in a code block', () => {
  const open = vi.fn();
  const ref: ObjectReference = { kind: 'timeblock', target, start: 3, length: 3 };
  render(<BetaCaptureMarkdown content={'📌 #讨论 和 `#讨论`'} objectReferences={[ref]} onObjectReference={open}/>);
  const link = screen.getByRole('button', { name: '#讨论' });
  fireEvent.click(link);
  expect(open).toHaveBeenCalledWith(ref);
  expect(document.querySelector('code')?.textContent).toBe('#讨论');
});
