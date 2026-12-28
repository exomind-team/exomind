import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { BetaWindowGate, useWindowRelease, type WindowView } from '@/beta/window-session';
import { ProfileSwitchGuardGate } from '@/beta/profile-switch-guard';
import { BetaComposerRow } from '@/beta/BetaComposerRow';
import { BetaAudioRecordingController } from '@/beta/beta-audio-recording';
import { deferred } from './fixtures';

const { invoke, listen } = vi.hoisted(() => ({ invoke: vi.fn(), listen: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke, isTauri: () => true }));
vi.mock('@tauri-apps/api/event', () => ({ listen }));
afterEach(() => { vi.resetAllMocks(); localStorage.clear(); });

function controller() {
  const gate = new ProfileSwitchGuardGate();
  const view: WindowView = {
    active: { id: 'login1', binding: 'view1', primary: true, login: { name: null, local: true, subject: 'human', profile: 'P' } },
    number: 1, sessions: [], waiting: null, revision: 1, notice: null, release: null, taking: false,
  };
  let wake: () => void;
  const finish = vi.fn();
  listen.mockImplementation(async (_, changed) => { wake = changed; return vi.fn(); });
  invoke.mockImplementation(async (key, args) => {
    if (key === 'beta_window_state') return { ...view };
    if (key === 'beta_window_action') { finish(args.action); view.release = null; ++view.revision; return; }
    throw new Error(key);
  });
  function Editor({ hidden }: { hidden: boolean }) {
    useWindowRelease(gate, false);
    return <><input aria-label="合成草稿" defaultValue="初稿"/><div hidden={hidden}><aside role="dialog">尚未提交</aside></div></>;
  }
  function draw(hidden: boolean) { return <BetaWindowGate><Editor hidden={hidden}/></BetaWindowGate>; }
  function request(ticket: string) { act(() => { view.release = ticket; ++view.revision; wake(); }); }
  return { request, draw, finish, gate };
}

it('ignores a retained hidden drawer, waits for persistence and acks a ticket once', async () => {
  const { request, draw, finish, gate } = controller();
  const flushed = deferred<void>();
  const flush = vi.fn(() => flushed.promise);
  gate.bind(flush);
  render(draw(true));
  await screen.findByRole('textbox');
  request('a');
  await waitFor(() => expect(flush).toHaveBeenCalledTimes(1));
  request('a');
  expect(finish).not.toHaveBeenCalled();
  flushed.resolve();
  await waitFor(() => expect(finish).toHaveBeenCalledWith({ kind: 'finish', ticket: 'a', ready: true }));
  expect(finish).toHaveBeenCalledTimes(1);
});

it('keeps the editor when a dialog owns input, the writer changes, or the flush fails', async () => {
  const { request, draw, finish, gate } = controller();
  const delayed = deferred<void>();
  const flush = vi.fn(() => delayed.promise);
  gate.bind(flush);
  const ui = render(draw(false));
  const editor = await screen.findByRole('textbox');
  request('dialog');
  await waitFor(() => expect(finish).toHaveBeenCalledWith({ kind: 'finish', ticket: 'dialog', ready: false }));
  expect(flush).not.toHaveBeenCalled();
  ui.rerender(draw(true));
  request('stale');
  await waitFor(() => expect(flush).toHaveBeenCalledTimes(1));
  gate.bind(async () => { throw new Error('storage unavailable'); });
  delayed.resolve();
  await waitFor(() => expect(finish).toHaveBeenCalledWith({ kind: 'finish', ticket: 'stale', ready: false }));
  request('failed');
  await waitFor(() => expect(finish).toHaveBeenCalledWith({ kind: 'finish', ticket: 'failed', ready: false }));
  expect(screen.getByRole('textbox')).toBe(editor);
  expect(editor).toHaveValue('初稿');
});

it('does not start an unmanageable recording when this window can only transcribe', () => {
  localStorage.setItem('exomind:beta:voice-primary-action', 'recording');
  const dictate = vi.fn();
  const recorder = new BetaAudioRecordingController();
  render(<BetaComposerRow editor={null} voiceControl={false} beforeControls={null} inputStatus={null}
    onSend={vi.fn()} onPasteClick={vi.fn()} onDictate={dictate} audioController={recorder}
    pasteFeedback="idle" sendLabel="发送" sendDisabled hasContent={false} tags={null} showTags={false}/>);
  const button = screen.getByRole('button', { name: '开始语音转写' });
  fireEvent.click(button);
  expect(dictate).toHaveBeenCalledOnce();
  expect(screen.queryByRole('button', { name: '开始原声录音' })).toBeNull();
  recorder.dispose();
});
