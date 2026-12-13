import { StrictMode } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BetaDictation } from '@/beta/BetaDictation';
import { type DictationAdapter, type DictationUpdate, createAndroidDictation, readDictationHistory } from '@/beta/dictation';

function fixture() {
  let notify: (update: DictationUpdate) => void = () => {};
  const cancel = vi.fn();
  const stop = vi.fn();
  const start = vi.fn<DictationAdapter['start']>((_request, publish) => {
    notify = publish;
    return { cancel, stop };
  });
  const insert = vi.fn();
  const close = vi.fn();
  const props = { adapter: { start }, profileName: '当前档案', onInsert: insert, onClose: close };
  return { start, cancel, stop, insert, close, props, send: (update: DictationUpdate) => act(() => notify(update)) };
}

beforeEach(() => localStorage.clear());
afterEach(() => { cleanup(); vi.useRealTimers(); localStorage.clear(); });

describe('explicit dictation in the current draft', () => {
  it('starts only the device recognizer and inserts edited text once without attaching audio', async () => {
    const flow = fixture();
    render(<BetaDictation {...flow.props}/>);
    await waitFor(() => expect(flow.start).toHaveBeenCalledTimes(1));
    expect(flow.start.mock.calls[0][0].network).toBe(false);
    flow.send({ phase: 'listening', text: '中间词', level: 0.45 });
    expect(screen.getByText('中间词')).toBeVisible();
    expect(screen.getByRole('meter')).toHaveAttribute('aria-valuenow', '45');
    fireEvent.click(screen.getByRole('button', { name: '说完了' }));
    expect(flow.stop).toHaveBeenCalledTimes(1);
    flow.send({ phase: 'result', text: '整理资料' });
    expect(flow.insert).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('听写文字'), { target: { value: '整理会议资料' } });
    fireEvent.click(screen.getByRole('button', { name: '加入草稿' }));
    expect(flow.insert).toHaveBeenCalledWith('整理会议资料');
    expect(flow.close).toHaveBeenCalledOnce();
    expect(JSON.stringify(readDictationHistory())).not.toContain('整理');
  });

  it('requires fresh permission for each network attempt, including retries, and ignores late results', async () => {
    localStorage.setItem('exomind:beta:dictation-mode', 'system');
    const flow = fixture();
    render(<BetaDictation {...flow.props}/>);
    expect(flow.start).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '同意本次使用系统服务' }));
    expect(flow.start.mock.calls[0][0].network).toBe(true);
    const stale = flow.start.mock.calls[0][1];
    flow.send({ phase: 'failed', code: 'no_match' });
    fireEvent.click(screen.getByRole('button', { name: '重新听写' }));
    expect(flow.start).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: '同意本次使用系统服务' }));
    expect(flow.start).toHaveBeenCalledTimes(2);
    act(() => stale({ phase: 'result', text: '旧结果' }));
    expect(screen.queryByLabelText('听写文字')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '取消听写' }));
    flow.send({ phase: 'result', text: '迟到的结果' });
    expect(flow.insert).not.toHaveBeenCalled();
    expect(readDictationHistory().map(item => item.outcome)).toEqual(['cancelled', 'failed']);
    expect(JSON.stringify(readDictationHistory())).not.toMatch(/档案|结果/);
  });

  it('offers a one-time fallback without changing the offline default or double-starting on remount', async () => {
    const flow = fixture();
    render(<StrictMode><BetaDictation {...flow.props}/></StrictMode>);
    await waitFor(() => expect(flow.start).toHaveBeenCalledOnce());
    flow.send({ phase: 'failed', code: 'offline_unavailable' });
    fireEvent.click(screen.getByRole('button', { name: '本次改用系统服务' }));
    expect(flow.start).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: '同意本次使用系统服务' }));
    expect(flow.start.mock.calls[1][0].network).toBe(true);
    expect(localStorage.getItem('exomind:beta:dictation-mode')).toBeNull();
  });

  it('bounds a silent permission request, keeps manual text when insertion is rejected and cancels on unmount', async () => {
    vi.useFakeTimers();
    const flow = fixture();
    const view = render(<BetaDictation {...flow.props}/>);
    await act(async () => { await Promise.resolve(); });
    act(() => vi.advanceTimersByTime(65_000));
    expect(flow.cancel).toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent('超时');
    fireEvent.click(screen.getByRole('button', { name: '重新听写' }));
    flow.send({ phase: 'result', text: '留在这里' });
    flow.insert.mockImplementation(() => { throw new Error('not ready'); });
    fireEvent.click(screen.getByRole('button', { name: '加入草稿' }));
    expect(screen.getByLabelText('听写文字')).toHaveValue('留在这里');
    expect(flow.close).not.toHaveBeenCalled();
    view.unmount();
    act(() => vi.advanceTimersByTime(1000));
    expect(vi.getTimerCount()).toBe(0);
  });

  it('stops listening when the profile leaves and cannot reuse the previous result', async () => {
    const flow = fixture();
    const view = render(<BetaDictation {...flow.props}/>);
    await act(async () => { await Promise.resolve(); });
    const notify = flow.start.mock.calls[0][1];
    view.unmount();
    expect(flow.cancel).toHaveBeenCalledOnce();
    act(() => notify({ phase: 'result', text: '晚到的听写' }));
    expect(flow.insert).not.toHaveBeenCalled();
  });

  it('cancels a native request even if its permission response arrives after leaving', async () => {
    let release!: (value: unknown) => void;
    const pending = new Promise(resolve => { release = resolve; });
    const call = vi.fn(async (_name: string, args: Record<string, unknown>) =>
      args.action === 'start' ? pending : { phase: 'cancelled' });
    const emit = vi.fn();
    const session = createAndroidDictation(call).start({ network: false, language: 'zh-CN' }, emit);
    session.cancel();
    release({ phase: 'listening', text: '迟到', level: 0 });
    await pending;
    await Promise.resolve();
    await waitFor(() => expect(call.mock.calls.filter(([, args]) => args.action === 'cancel')).toHaveLength(2));
    expect(new Set(call.mock.calls.map(([, args]) => args.requestId)).size).toBe(1);
    expect(emit).not.toHaveBeenCalled();
  });
});
