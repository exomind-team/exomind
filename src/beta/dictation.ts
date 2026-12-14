import { invoke, isTauri } from '@tauri-apps/api/core';
import { betaUuid } from './initialization';
import { dictationDefaults, dictationProblems, type DictationMode } from './dictation-settings';
import { createVolcanoDictation } from './volcano-dictation';

export { readDictationHistory, dictationProblems } from './dictation-settings';

export type DictationUpdate =
  | { phase: 'preparing' | 'listening' | 'processing'; text?: string; level?: number }
  | { phase: 'failed'; code: string; text?: string }
  | { phase: 'result'; text: string };
export interface DictationSession { stop(): void; cancel(): void }
export interface DictationRequest {
  network: boolean;
  language: string;
  pauseForMs?: number;
  minimumMs?: number;
  timeoutMs?: number;
}
export interface DictationAdapter {
  start(request: DictationRequest, publish: (update: DictationUpdate) => void): DictationSession;
}
export interface DictationCapability { available: boolean; reason?: string }
interface AsrProvider {
  modes: readonly DictationMode[];
  capabilities(mode: DictationMode, language: string): Promise<DictationCapability>;
  adapter(): DictationAdapter;
}

const android = () => isTauri() && /android/i.test(navigator.userAgent);
const plugin = 'plugin:exomind-android-dictation|control';
const MAX_TRANSCRIPT = 8_000;
type NativeCall = (name: string, args: Record<string, unknown>) => Promise<unknown>;

function nativeOptions(request: DictationRequest) {
  const pauseForMs = request.pauseForMs ?? dictationDefaults.pauseForMs;
  return { network: request.network, language: request.language, pauseForMs,
    minimumMs: request.minimumMs ?? pauseForMs, timeoutMs: request.timeoutMs ?? dictationDefaults.timeoutMs };
}

export function createAndroidDictation(call: NativeCall = invoke): DictationAdapter {
  return {
    start(request, publish) {
      const requestId = betaUuid();
      let closed = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let generation = 0;
      let partial = '';
      const control = (action: string) => call(plugin, { action, requestId, ...nativeOptions(request) });
      function cancel() {
        if (closed) return;
        closed = true;
        clearTimeout(timer);
        void control('cancel').catch(() => {});
      }
      async function update(action: string) {
        const current = ++generation;
        clearTimeout(timer);
        try {
          const response = await control(action) as Record<string, unknown>;
          if (closed) {
            if (action === 'start') void control('cancel').catch(() => {});
            return;
          }
          if (generation !== current) return;
          if (response.requestId !== requestId) throw new Error('wrong recognition attempt');
          const text = typeof response.text === 'string' ? response.text.slice(0, MAX_TRANSCRIPT) : '';
          if (text.trim()) partial = text;
          const phase = response.phase;
          if (phase === 'result' || phase === 'failed') {
            cancel();
            publish(phase === 'result' && text.trim() ? { phase, text }
              : { phase: 'failed', code: typeof response.code === 'string' ? response.code : 'no_match', text: partial });
            return;
          }
          if (phase !== 'preparing' && phase !== 'listening' && phase !== 'processing') throw new Error('bad recognition state');
          const level = typeof response.level === 'number' && Number.isFinite(response.level)
            ? Math.max(0, Math.min(1, response.level)) : undefined;
          publish({ phase, text: partial, level });
          if (!closed) timer = setTimeout(() => void update('read'), 200);
        } catch {
          if (closed || generation !== current) return;
          cancel();
          publish({ phase: 'failed', code: 'interrupted', text: partial });
        }
      }
      void update('start');
      return { cancel, stop() { if (!closed) void update('stop'); } };
    },
  };
}

type BrowserSpeechConstructor = {
  new (): SpeechRecognition & { processLocally?: boolean };
  available?(options: { langs: string[]; processLocally: boolean }): Promise<string>;
};
const browserRecognition = (): BrowserSpeechConstructor | undefined => window.SpeechRecognition ?? window.webkitSpeechRecognition;

export function createBrowserDictation(Recognition?: BrowserSpeechConstructor): DictationAdapter {
  return {
    start(request, publish) {
      const unavailable = { stop() {}, cancel() {} };
      if (!Recognition) {
        publish({ phase: 'failed', code: 'unavailable' });
        return unavailable;
      }
      const recognition = new Recognition();
      if (!request.network) {
        if ('processLocally' in recognition) recognition.processLocally = true;
        if (recognition.processLocally !== true) {
          publish({ phase: 'failed', code: 'offline_unavailable' });
          return unavailable;
        }
      }
      recognition.lang = request.language;
      recognition.continuous = true;
      recognition.interimResults = true;
      let closed = false;
      let partial = '';
      let final = '';
      function finish(update: DictationUpdate) {
        if (closed) return;
        closed = true;
        publish(update);
      }
      recognition.onstart = () => { if (!closed) publish({ phase: 'listening' }); };
      recognition.onresult = event => {
        if (closed) return;
        const results = Array.from(event.results);
        final = results.filter(result => result.isFinal).map(result => result[0].transcript).join('');
        const text = results.map(result => result[0].transcript).join('');
        if (text.trim()) partial = text;
        if (partial.length > MAX_TRANSCRIPT) {
          finish({ phase: 'failed', code: 'limit', text: partial.slice(0, MAX_TRANSCRIPT) });
          recognition.abort();
          return;
        }
        publish({ phase: 'listening', text: partial });
      };
      recognition.onerror = event => {
        const codes: Record<string, string> = { 'not-allowed': 'denied', 'service-not-allowed': 'denied',
          'network': 'network', 'no-speech': 'no_match', 'language-not-supported': request.network ? 'language' : 'offline_language',
          'audio-capture': 'busy' };
        finish({ phase: 'failed', code: codes[event.error] ?? 'unavailable', text: partial });
      };
      recognition.onend = () => finish(final.trim() && partial === final ? { phase: 'result', text: final }
        : { phase: 'failed', code: partial ? 'interrupted' : 'no_match', text: partial });
      recognition.start();
      return {
        stop() { if (!closed) recognition.stop(); },
        cancel() { if (!closed) { closed = true; recognition.abort(); } },
      };
    },
  };
}

export async function probeSystem(mode: DictationMode, language: string): Promise<DictationCapability> {
  const network = mode === 'system';
  const unavailable = { available: false, reason: network ? dictationProblems.unavailable : dictationProblems.offline_unavailable };
  if (android()) {
    const requestId = betaUuid();
    const result = await invoke<{ requestId: string; phase: string; code?: string }>(plugin,
      { action: 'probe', requestId, ...nativeOptions({ language, network }) });
    if (result.requestId !== requestId) return unavailable;
    if (result.phase === 'unchecked') return { available: true, reason: '设备端服务可用，语言包状态未能确认。' };
    if (result.code === 'offline_language') return { available: false, reason: dictationProblems.offline_language };
    return result.phase === 'available' ? { available: true } : unavailable;
  }
  const Recognition = browserRecognition();
  if (!Recognition) return unavailable;
  if (network) return { available: true };
  if (!('processLocally' in new Recognition())) return unavailable;
  if (Recognition.available && await Recognition.available({ langs: [language], processLocally: true }) !== 'available') {
    return { available: false, reason: dictationProblems.offline_language };
  }
  return { available: true };
}

export const asrProviders: AsrProvider[] = [
  {
    modes: ['system', 'device'],
    capabilities: probeSystem,
    adapter: () => android() ? createAndroidDictation() : createBrowserDictation(browserRecognition()),
  },
  {
    modes: ['volcano'],
    capabilities: async () => isTauri() && !!navigator.mediaDevices?.getUserMedia
      ? { available: true } : { available: false, reason: '请在支持麦克风的外心客户端中使用。' },
    adapter: createVolcanoDictation,
  },
];

export function providerFor(mode: DictationMode) {
  const provider = asrProviders.find(candidate => candidate.modes.includes(mode));
  if (!provider) throw new Error('unknown recognition service');
  return provider;
}
