import { describe, expect, it, vi } from 'vitest';
import type { Channel } from '@tauri-apps/api/core';
import { createVolcanoDictation, type VolcanoDependencies } from '@/beta/volcano-dictation';

function fixture() {
  const stop = vi.fn();
  const media = vi.fn(async () => ({ getTracks: () => [{ stop }] }) as unknown as MediaStream);
  const disconnect = vi.fn(async () => {});
  let deliver: Parameters<VolcanoDependencies['channel']>[0] = () => {};
  let emit: Parameters<VolcanoDependencies['capture']>[0]['onChunk'] = async () => {};
  const call = vi.fn<VolcanoDependencies['call']>(async action => action === 'finish' ? '识别定稿' : undefined);
  const capture = vi.fn<VolcanoDependencies['capture']>(options => {
    emit = options.onChunk;
    return { start: async () => {}, stop: async () => new Uint8Array([1, 2]), cancel: disconnect };
  });
  const adapter = createVolcanoDictation({ media, capture, call, channel: publish => {
    deliver = publish;
    return {} as Channel<{ text?: string; code?: string }>;
  } });
  const receive = vi.fn();
  return { media, stop, capture, call, disconnect, adapter, receive, publish: (text: string) => deliver({ text }),
    chunk: (data: number[]) => emit(new Uint8Array(data)) };
}
const request = { network: true, language: 'zh-CN' };

describe('native Volcano dictation adapter', () => {
  it('does not open a cloud session for an offline request or unsupported language', async () => {
    const flow = fixture();
    flow.adapter.start({ ...request, network: false }, flow.receive);
    flow.adapter.start({ ...request, language: 'ja-JP' }, flow.receive);
    expect(flow.call.mock.calls.some(([action]) => action === 'start')).toBe(false);
    expect(flow.media).not.toHaveBeenCalled();
    expect(flow.receive).toHaveBeenLastCalledWith({ phase: 'failed', code: 'language', text: '' });
  });

  it('checks the native configuration before acquiring the microphone', async () => {
    const flow = fixture();
    flow.call.mockRejectedValueOnce('credentials');
    flow.adapter.start(request, flow.receive);
    await vi.waitFor(() => expect(flow.receive).toHaveBeenLastCalledWith({ phase: 'failed', code: 'credentials', text: '' }));
    expect(flow.media).not.toHaveBeenCalled();
  });

  it('closes the exact session if cancellation races the microphone permission result', async () => {
    const flow = fixture();
    let allow!: (stream: MediaStream) => void;
    flow.media.mockReturnValueOnce(new Promise(resolve => { allow = resolve; }));
    const session = flow.adapter.start(request, flow.receive);
    await vi.waitFor(() => expect(flow.media).toHaveBeenCalledOnce());
    session.cancel();
    allow({ getTracks: () => [{ stop: flow.stop }] } as unknown as MediaStream);
    await vi.waitFor(() => expect(flow.stop).toHaveBeenCalledOnce());
    expect(flow.capture).not.toHaveBeenCalled();
    expect(flow.call.mock.calls.map(([action]) => action)).toEqual(['start', 'cancel']);
    expect(new Set(flow.call.mock.calls.map(([, args]) => args.requestId)).size).toBe(1);
    flow.publish('迟到');
    expect(flow.receive).not.toHaveBeenCalled();
  });

  it('serializes chunks and the last frame, closes tracks, and does not send credentials from the renderer', async () => {
    const flow = fixture();
    const session = flow.adapter.start(request, flow.receive);
    await vi.waitFor(() => expect(flow.capture).toHaveBeenCalledOnce());
    flow.publish('中间');
    expect(flow.receive).toHaveBeenLastCalledWith({ phase: 'listening', text: '中间' });
    void flow.chunk([1, 2, 3, 4]);
    void flow.chunk([5, 6]);
    session.stop();
    await vi.waitFor(() => expect(flow.receive).toHaveBeenLastCalledWith({ phase: 'result', text: '识别定稿' }));
    expect(flow.call.mock.calls.map(([action]) => action)).toEqual(['start', 'push', 'push', 'finish', 'cancel']);
    expect(flow.call.mock.calls[3][1].audioData).toEqual([1, 2]);
    expect(flow.stop).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(flow.call.mock.calls)).not.toMatch(/appKey|accessKey|中间|识别定稿/);
  });
});
