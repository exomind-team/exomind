import { Channel, invoke } from '@tauri-apps/api/core';
import { createVolcanoStreamingCapture, type VolcanoStreamingCapture } from '@/lib/asr/volcano-streaming-capture';
import { betaUuid } from './initialization';
import type { DictationAdapter } from './dictation';

interface StreamUpdate { text?: string; code?: string }
export interface VolcanoDependencies {
  media: () => Promise<MediaStream>;
  capture: typeof createVolcanoStreamingCapture;
  channel: (publish: (update: StreamUpdate) => void) => Channel<StreamUpdate>;
  call: (action: string, args: Record<string, unknown>) => Promise<unknown>;
}
const defaults: VolcanoDependencies = {
  media: () => navigator.mediaDevices.getUserMedia({ audio: true, video: false }),
  capture: createVolcanoStreamingCapture,
  channel: publish => {
    const channel = new Channel<StreamUpdate>();
    channel.onmessage = publish;
    return channel;
  },
  call: (action, args) => invoke('beta_volcano_stream', { action, ...args }),
};

export function createVolcanoDictation(dependencies: VolcanoDependencies = defaults): DictationAdapter {
  return {
    start(request, publish) {
      const requestId = betaUuid();
      let stream: MediaStream | undefined;
      let capture: VolcanoStreamingCapture | undefined;
      let closed = false;
      let stopping = false;
      let text = '';
      let buffered = 0;
      let pending = Promise.resolve();
      const invokeStream = (action: string, args: Record<string, unknown> = {}) =>
        dependencies.call(action, { requestId, ...args });

      function releaseMicrophone() {
        stream?.getTracks().forEach(track => track.stop());
        stream = undefined;
      }
      function cancel() {
        if (closed) return;
        closed = true;
        releaseMicrophone();
        void capture?.cancel().catch(() => {});
        void invokeStream('cancel').catch(() => {});
      }
      function fail(code: string) {
        if (closed) return;
        cancel();
        publish({ phase: 'failed', code, text });
      }
      function onChunk(chunk: Uint8Array) {
        if (closed || stopping) return Promise.resolve();
        if (buffered >= 10) { fail('backlog'); return Promise.resolve(); }
        buffered++;
        pending = pending.then(async () => {
          if (!closed) await invokeStream('push', { audioData: Array.from(chunk) });
        }).catch(() => fail('disconnected')).finally(() => { buffered--; });
        return pending;
      }
      async function start() {
        if (!request.network) return fail('consent');
        if (request.language !== 'zh-CN') return fail('language');
        const updates = dependencies.channel(update => {
          if (closed) return;
          if (update.code) return fail(update.code);
          if (typeof update.text !== 'string' || !update.text.trim()) return;
          text = update.text.slice(0, 8000);
          if (update.text.length > 8000) return fail('limit');
          publish({ phase: stopping ? 'processing' : 'listening', text });
        });
        try {
          await invokeStream('start', {
            updates, language: request.language, timeoutMs: request.timeoutMs ?? 60000, pauseForMs: request.pauseForMs ?? 4000,
          });
          if (closed) { await invokeStream('cancel'); return; }
        } catch (error) {
          fail(error === 'credentials' ? 'credentials' : error === 'busy' ? 'busy' : 'service');
          return;
        }
        let level = 0;
        try {
          stream = await dependencies.media();
          if (closed) { releaseMicrophone(); return; }
          capture = dependencies.capture({ stream, onChunk, onLevel: next => {
            if (closed || stopping || Math.abs(level - next) < 0.03) return;
            level += (next - level) * 0.55;
            publish({ phase: 'listening', text, level });
          } });
          await capture.start();
          if (closed) { await capture.cancel(); return; }
          publish({ phase: 'listening' });
        } catch (error) {
          fail(error instanceof DOMException && error.name === 'NotAllowedError' ? 'denied' : 'busy');
        }
      }
      async function finish() {
        if (closed || stopping) return;
        stopping = true;
        if (!capture) return fail('interrupted');
        try {
          const tail = await capture.stop();
          releaseMicrophone();
          await pending;
          if (closed) return;
          const transcript = await invokeStream('finish', { audioData: Array.from(tail ?? []) });
          if (closed) return;
          if (typeof transcript !== 'string' || !transcript.trim()) return fail('no_match');
          cancel();
          publish({ phase: 'result', text: transcript });
        } catch { fail('interrupted'); }
      }
      void start().catch(() => fail('unavailable'));
      return { cancel, stop: () => { void finish(); } };
    },
  };
}
