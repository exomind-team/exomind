// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BetaReceipt } from './client';
import {
  BetaDeliveryFeedback, BetaFeedbackAdapters, BetaRecordingTranscript,
  type BetaCaptureFeedbackAdapters,
} from './BetaCaptureFeedback';
import { BetaCaptureStatus } from './BetaCaptureStatus';

afterEach(() => { cleanup(); vi.useRealTimers(); });

const receipt: BetaReceipt = {
  command_id: 'test-cmd', event_id: 'test-event', profile_id: 'test-profile',
  local_seq: 1, event_digest: 'synthetic-digest', durability: 'local_committed', replayed: false,
};
const recording = new File(['synthetic'], 'example.webm', { type: 'audio/webm' });

function deferred<T>() {
  let resolve!: (result: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((ok, fail) => { resolve = ok; reject = fail; });
  return { promise, resolve, reject };
}

type Observer = NonNullable<BetaCaptureFeedbackAdapters['observeDelivery']>;
type Notify = Parameters<Observer>[2];

describe('local recording feedback', () => {
  it('retains the recording when the local transcription adapter is absent', () => {
    const insert = vi.fn();
    render(<BetaRecordingTranscript file={recording} onInsert={insert}/>);
    expect(screen.getByText(/未提供本机语音转写，可保存原声/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: '加入正文' })).toBeNull();
    expect(insert).not.toHaveBeenCalled();
  });

  it('can cancel an in-flight attempt, ignore its late result and explicitly insert the retry', async () => {
    const first = deferred<string>();
    const second = deferred<string>();
    const transcribe = vi.fn((_file: File, _signal: AbortSignal) => first.promise)
      .mockImplementationOnce(() => first.promise).mockImplementationOnce(() => second.promise);
    const insert = vi.fn();
    render(<BetaFeedbackAdapters.Provider value={{ transcribeLocal: transcribe }}>
      <BetaRecordingTranscript file={recording} onInsert={insert}/>
    </BetaFeedbackAdapters.Provider>);
    await act(async () => {});
    expect(transcribe.mock.calls[0][0]).toBe(recording);
    expect(screen.getByText('正在本机转写…')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    expect(transcribe.mock.calls[0][1].aborted).toBe(true);
    await act(async () => { first.resolve('过期结果'); });
    expect(screen.queryByText('过期结果')).toBeNull();
    expect(screen.getByText('已取消转写')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '重试转写' }));
    await act(async () => { second.resolve('合成转写'); });
    expect(insert).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '加入正文' }));
    expect(insert).toHaveBeenCalledTimes(1);
    expect(insert).toHaveBeenCalledWith('合成转写');
    expect(screen.queryByRole('button', { name: '加入正文' })).toBeNull();
    expect(screen.getByText('转写文字已加入草稿')).toBeTruthy();
  });

  it('offers a retry after a failure and keeps raw adapter errors out of feedback', async () => {
    const transcribe = vi.fn().mockRejectedValueOnce(new Error('private-provider-detail'))
      .mockResolvedValueOnce('   ');
    const insert = vi.fn();
    render(<BetaFeedbackAdapters.Provider value={{ transcribeLocal: transcribe }}>
      <BetaRecordingTranscript file={recording} onInsert={insert}/>
    </BetaFeedbackAdapters.Provider>);
    await act(async () => {});
    expect(screen.getByText('转写失败，原声已保留')).toBeTruthy();
    expect(screen.queryByText(/private-provider-detail/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '重试转写' }));
    await act(async () => {});
    expect(transcribe).toHaveBeenCalledTimes(2);
    expect(screen.getByText('转写失败，原声已保留')).toBeTruthy();
    expect(insert).not.toHaveBeenCalled();
  });

  it('keeps the transcript available when the draft refuses an insertion', async () => {
    const insert = vi.fn().mockImplementationOnce(() => { throw new Error('rejected'); });
    render(<BetaFeedbackAdapters.Provider value={{ transcribeLocal: async () => '待插入' }}>
      <BetaRecordingTranscript file={recording} onInsert={insert}/>
    </BetaFeedbackAdapters.Provider>);
    await act(async () => {});
    fireEvent.click(screen.getByRole('button', { name: '加入正文' }));
    expect(screen.queryByText('转写文字已加入草稿')).toBeNull();
    expect(screen.getByText('待插入')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '加入正文' }));
    expect(screen.getByText('转写文字已加入草稿')).toBeTruthy();
  });
});

describe('delivery observation', () => {
  it('does not project a local commit as peer sync or assistant activity', () => {
    const { container } = render(<BetaDeliveryFeedback receipt={receipt}/>);
    expect(container.textContent).toBe('');
  });

  it('shows elapsed waiting time, stops the observer and ignores subsequent notifications', async () => {
    vi.useFakeTimers();
    const pending = deferred<void>();
    let notify!: Notify;
    let signal!: AbortSignal;
    const observe: Observer = (_receipt, s, n) => { notify = n; signal = s; return pending.promise; };
    render(<BetaFeedbackAdapters.Provider value={{ observeDelivery: observe }}>
      <BetaDeliveryFeedback receipt={receipt}/>
    </BetaFeedbackAdapters.Provider>);
    await act(async () => {});
    act(() => notify({ kind: 'assistant-waiting' }));
    act(() => { vi.advanceTimersByTime(2000); });
    expect(screen.getByText(/已等待 2 秒/)).toBeTruthy();
    expect(screen.queryByText(/已同步/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '停止等待' }));
    expect(signal.aborted).toBe(true);
    await act(async () => {
      notify({ kind: 'assistant-finished' });
      notify({ kind: 'peer-synced' });
      pending.resolve();
    });
    expect(screen.queryByText(/已同步|助手已完成|已等待/)).toBeNull();
  });

  it('reports interrupted waiting, retries observation and displays sync only on an explicit peer receipt', async () => {
    const first = deferred<void>();
    const second = deferred<void>();
    let notify!: Notify;
    const observe = vi.fn<Observer>().mockImplementationOnce((_r, _s, n) => {
      notify = n; return first.promise;
    }).mockImplementationOnce((_r, _s, n) => { notify = n; return second.promise; });
    render(<BetaFeedbackAdapters.Provider value={{ observeDelivery: observe }}>
      <BetaDeliveryFeedback receipt={receipt}/>
    </BetaFeedbackAdapters.Provider>);
    await act(async () => {});
    act(() => notify({ kind: 'assistant-waiting' }));
    await act(async () => { first.reject(new Error('private-receipt-detail')); });
    expect(screen.queryByText(/private-receipt-detail/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '重试查证' }));
    await act(async () => {});
    act(() => notify({ kind: 'assistant-finished' }));
    expect(screen.getByText('助手已完成')).toBeTruthy();
    expect(screen.queryByText(/已同步/)).toBeNull();
    await act(async () => { notify({ kind: 'peer-synced' }); second.resolve(); });
    expect(screen.getByText('已同步 · 对端回执')).toBeTruthy();
  });
});

describe('capture status', () => {
  it('dismisses on the status row and reappears on a new state or confirmation', () => {
    const t = Date.UTC(2026, 0, 2, 3, 4, 5);
    const view = render(<BetaCaptureStatus state="draft" message="草稿暂存"/>);
    expect(screen.getByText('最后确认时间暂无记录')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /收起记录状态/ }));
    expect(screen.queryByRole('status')).toBeNull();
    view.rerender(<BetaCaptureStatus state="draft" message="草稿暂存"/>);
    expect(screen.queryByRole('status')).toBeNull();
    view.rerender(<BetaCaptureStatus state="committed" message="本机已保存" confirmedAt={t}/>);
    expect(screen.getByRole('status').textContent).toBe('本机已保存');
    expect(screen.getByText('最后确认 ' + new Date(t).toLocaleString() + ' · 本机提交回执')).toBeTruthy();
    expect(screen.queryByText(/点击消去/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /收起记录状态/ }));
    view.rerender(<BetaCaptureStatus state="committed" message="本机已保存" confirmedAt={t + 1000}/>);
    expect(screen.getByRole('status')).toBeTruthy();
  });
});
