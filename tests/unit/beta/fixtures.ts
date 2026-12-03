import { vi, expect } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { selectField } from './select-field';
import type { BetaClient, BetaCommand, BetaReceipt, BetaPage, BetaQuery } from '@/beta/client';

export const saved = (command: BetaCommand): BetaReceipt => ({ command_id: command.command_id, event_id: command.event_id,
  profile_id: command.profile_id, local_seq: 1, event_digest: 'a'.repeat(64), durability: 'local_committed', replayed: false });
export function fakeClient() {
  return {
    status: vi.fn(async () => ({ protocol: 'exomind-beta/1', device_id: 'device-a', runtime_id: 'runtime-a', running: true })),
    profiles: vi.fn(async () => [{ profile_id: 'p', display_name: '我的档案' }, { profile_id: 'q', display_name: '另一档案' }]),
    provisionProfile: vi.fn(async (profile_id: string, display_name: string) => ({ profile_id, display_name })),
    capture: vi.fn(async (command: BetaCommand) => saved(command)),
    eventsPage: vi.fn(async (_profile: string, _query: BetaQuery): Promise<BetaPage> => ({ items: [], next_before: null, highwater: 0 })),
    receipt: vi.fn(async (_profile: string, _command: string) => null as BetaReceipt | null),
  } satisfies BetaClient;
}
export function memoryStorage() {
  const values = new Map<string, string>();
  return { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); } };
}
export function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

/** The now page keeps its secondary entries in the icon-led header menu. */
export function openBetaNowMenu(): void {
  const details = document.querySelector<HTMLDetailsElement>('details.beta-now-menu');
  const trigger = document.querySelector<HTMLElement>('[data-testid="beta-now-more"]');
  if (!trigger) throw new Error('More menu trigger is not mounted');
  if (details && !details.open) fireEvent.click(trigger);
}
export function openBetaRecordsDrawer(): void {
  openBetaNowMenu();
  fireEvent.click(screen.getByRole('button', { name: '记录选项', exact: true }));
}
export function openBetaTimerDrawer(): void {
  openBetaNowMenu();
  fireEvent.click(screen.getByRole('button', { name: '时间块', exact: true }));
}

/** Select a profile through the drawer. A switch remounts the workspace and
 * closes the drawer, so callers must reopen it before another query. */
export async function chooseBetaProfile(value: string): Promise<void> {
  openBetaRecordsDrawer();
  await waitFor(() => {
    const current = screen.getByRole('combobox', { name: '当前档案' });
    if (current.hasAttribute('disabled')) throw new Error('profile selector is still preparing');
  }, { timeout: 5000 });
  const select = screen.getByRole('combobox', { name: '当前档案' });
  await selectField(select, value);
  await waitFor(() => expect(screen.queryByRole('combobox', { name: '当前档案' })).not.toBeInTheDocument());
  await screen.findByRole('textbox', { name: '记录当下' });
}

export async function expectBetaProfile(value: string): Promise<void> {
  openBetaRecordsDrawer();
  await waitFor(() => expect(screen.getByRole('combobox', { name: '当前档案' })).toHaveValue(value));
}

/** Models grant reservation, callback delivery, and release as distinct turns. */
export function asyncDraftLocks() {
  const held = new Set<string>();
  const request = vi.fn((name: string, _options: { ifAvailable: boolean }, callback: (lock: Lock | null) => Promise<void>) => new Promise<void>((resolve, reject) => {
    queueMicrotask(() => {
      const granted = !held.has(name);
      if (granted) held.add(name);
      setTimeout(() => {
        // Web Locks release ownership after either callback outcome. Recovery
        // opens deliberately reject; retaining that fixture lock would prevent
        // an explicit retry even though the browser has released the real lock.
        const settle = (succeeded: boolean, failure?: unknown) => setTimeout(() => {
          if (granted) held.delete(name);
          if (succeeded) resolve(); else reject(failure);
        }, 0);
        Promise.resolve().then(() => callback(granted ? { name, mode: 'exclusive' } as Lock : null)).then(() => settle(true), failure => settle(false, failure));
      }, 0);
    });
  }));
  return { request };
}
