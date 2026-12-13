import { invoke, isTauri } from '@tauri-apps/api/core';
import { betaUuid } from './initialization';

export const dictationModes = [
  { value: 'device', label: '仅在本机识别' },
  { value: 'system', label: '系统服务（可能联网）' },
];
export const dictationLanguages = [
  { value: 'zh-CN', label: '普通话' }, { value: 'en-US', label: '英语' },
  { value: 'zh-TW', label: '中文（台湾）' }, { value: 'ja-JP', label: '日语' },
];
const modeKey = 'exomind:beta:dictation-mode';
const languageKey = 'exomind:beta:dictation-language';
const historyKey = 'exomind:beta:dictation-consent';
function preference(key: string, options: typeof dictationModes) {
  return {
    get() {
      try { return options.find(option => option.value === localStorage.getItem(key))?.value ?? options[0].value; }
      catch { return options[0].value; }
    },
    set(value: string) {
      if (!options.some(option => option.value === value)) throw new Error('当前听写选项不可用');
      localStorage.setItem(key, value);
      window.dispatchEvent(new Event(key));
    },
    subscribe(listener: (value: string) => void) {
      const refresh = () => listener(preference(key, options).get());
      const storage = (event: StorageEvent) => { if (event.key === key || !event.key) refresh(); };
      window.addEventListener(key, refresh);
      window.addEventListener('storage', storage);
      return () => { window.removeEventListener(key, refresh); window.removeEventListener('storage', storage); };
    },
  };
}
export const dictationMode = preference(modeKey, dictationModes);
export const dictationLanguage = preference(languageKey, dictationLanguages);

type ConsentOutcome = 'requested' | 'result' | 'cancelled' | 'failed';
interface ConsentRecord { id: string; time: number; outcome: ConsentOutcome }
export function readDictationHistory(): ConsentRecord[] {
  try {
    const history = JSON.parse(localStorage.getItem(historyKey) ?? '[]');
    return Array.isArray(history) ? history.filter(item => item && typeof item.id === 'string'
      && /^[a-f0-9-]{36}$/i.test(item.id) && Number.isSafeInteger(item.time)
      && ['requested', 'result', 'cancelled', 'failed'].includes(item.outcome)).slice(0, 20)
      .map(({ id, time, outcome }) => ({ id, time, outcome })) : [];
  } catch { return []; }
}
export function logSystemConsent(id: string, outcome: ConsentOutcome): void {
  const history = readDictationHistory();
  const previous = history.find(item => item.id === id);
  const record = { id, time: previous?.time ?? Date.now(), outcome };
  localStorage.setItem(historyKey, JSON.stringify([record, ...history.filter(item => item.id !== id)].slice(0, 20)));
  window.dispatchEvent(new Event(historyKey));
}
export function observeDictationHistory(listener: () => void) {
  window.addEventListener(historyKey, listener);
  return () => window.removeEventListener(historyKey, listener);
}

export type DictationUpdate =
  | { phase: 'preparing' | 'listening' | 'processing'; text?: string; level?: number }
  | { phase: 'failed'; code: string }
  | { phase: 'result'; text: string };
export interface DictationSession { stop(): void; cancel(): void }
export interface DictationAdapter {
  start(request: { network: boolean; language: string }, publish: (update: DictationUpdate) => void): DictationSession;
}
export const dictationProblems: Record<string, string> = {
  unavailable: '当前设备没有可用的系统识别服务。可检查系统语音设置，或改用原声录音。',
  offline_unavailable: '本机识别不可用。请安装相应的离线语言包，或在设置中选择系统服务。',
  denied: '未取得麦克风权限。请检查系统权限，或继续打字。',
  no_match: '没有听清。请靠近麦克风后重试。',
  busy: '麦克风或识别服务正在使用，请结束其他录音后重试。',
  network: '识别服务连接失败，请检查网络或改用本机识别。',
  timeout: '听写超时，已停止本次请求。可以重新听写或继续打字。',
  interrupted: '听写已中断，请重新听写或继续打字。',
  consent: '本机无法保存授权记录，未启动联网识别。请检查存储空间。',
};

type NativeCall = (name: string, args: Record<string, unknown>) => Promise<unknown>;
export function createAndroidDictation(call: NativeCall = invoke): DictationAdapter {
  return {
    start(request, publish) {
      const requestId = betaUuid();
      let closed = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let generation = 0;
      const control = (action: string) => call('plugin:exomind-android-dictation|control', { action, requestId, ...request });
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
          const text = typeof response.text === 'string' ? response.text.slice(0, 8000) : '';
          const phase = response.phase;
          if (phase === 'result' || phase === 'failed') {
            cancel();
            publish(phase === 'result' && text.trim() ? { phase, text }
              : { phase: 'failed', code: typeof response.code === 'string' ? response.code : 'no_match' });
            return;
          }
          if (phase !== 'preparing' && phase !== 'listening' && phase !== 'processing') throw new Error('bad recognition state');
          const level = typeof response.level === 'number' && Number.isFinite(response.level)
            ? Math.max(0, Math.min(1, response.level)) : undefined;
          publish({ phase, text, level });
          if (!closed) timer = setTimeout(() => void update('read'), 200);
        } catch {
          if (closed || generation !== current) return;
          cancel();
          publish({ phase: 'failed', code: 'interrupted' });
        }
      }
      void update('start');
      return { cancel, stop() { if (!closed) void update('stop'); } };
    },
  };
}

type BrowserSpeechConstructor = new () => SpeechRecognition & { processLocally?: boolean };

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
      recognition.continuous = false;
      recognition.interimResults = true;
      let closed = false;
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
        final = results.filter(result => result.isFinal).map(result => result[0].transcript).join('').slice(0, 8000);
        publish({ phase: 'listening', text: results.map(result => result[0].transcript).join('').slice(0, 8000) });
      };
      recognition.onerror = event => {
        const codes: Record<string, string> = { 'not-allowed': 'denied', 'service-not-allowed': 'denied',
          'network': 'network', 'no-speech': 'no_match', 'language-not-supported': 'offline_unavailable', 'audio-capture': 'busy' };
        finish({ phase: 'failed', code: codes[event.error] ?? 'unavailable' });
      };
      recognition.onend = () => finish(final.trim() ? { phase: 'result', text: final } : { phase: 'failed', code: 'no_match' });
      recognition.start();
      return {
        stop() { if (!closed) recognition.stop(); },
        cancel() { if (!closed) { closed = true; recognition.abort(); } },
      };
    },
  };
}

export function systemDictation(): DictationAdapter {
  if (isTauri() && /android/i.test(navigator.userAgent)) return createAndroidDictation();
  return createBrowserDictation(window.SpeechRecognition ?? window.webkitSpeechRecognition);
}
