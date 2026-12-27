export const dictationModes = [
  { value: 'system', label: '系统服务（可能联网）' },
  { value: 'device', label: '仅在本机识别' },
  { value: 'volcano', label: '火山引擎（云端）' },
] as const;

export type DictationMode = typeof dictationModes[number]['value'];
export const dictationLanguages = [
  { value: 'zh-CN', label: '普通话' }, { value: 'en-US', label: '英语' },
  { value: 'zh-TW', label: '中文（台湾）' }, { value: 'ja-JP', label: '日语' },
];
export const dictationDefaults = { pauseForMs: 4000, timeoutMs: 60000 };
export const DEFAULT_DICTATION_TRANSCRIPT_TEMPLATE = '{text}';
export const dictationKeys = {
  mode: 'exomind:beta:dictation-mode', language: 'exomind:beta:dictation-language',
  pauseForMs: 'exomind:beta:dictation-pause', minimumMs: 'exomind:beta:dictation-minimum',
  timeoutMs: 'exomind:beta:dictation-timeout', transcriptTemplate: 'exomind:beta:dictation-transcript-template',
  approval: 'exomind:beta:dictation-approved', history: 'exomind:beta:dictation-consent',
};
export type DictationSetting = Exclude<keyof typeof dictationKeys, 'history' | 'approval'>;
export const dictationLabels = { system: '系统服务', device: '仅在本机识别', volcano: '火山引擎' };

function timing(raw: string | null, fallback: number, min: number, max: number) {
  if (raw === null) return fallback;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < min || value > max) throw new Error('听写时长设置超出范围');
  return value;
}
function transcriptTemplate(raw: string | null): string {
  const value = raw ?? DEFAULT_DICTATION_TRANSCRIPT_TEMPLATE;
  const bytes = new TextEncoder().encode(value).byteLength;
  if (bytes > 512 || /[\u0000-\u001f\u007f]/.test(value) || value.split('{text}').length !== 2) {
    throw new Error('转写文本模板必须包含一个 {text}，且不超过 512 字节');
  }
  return value;
}
export function formatDictationTranscript(text: string, template: string): string {
  return template.replace('{text}', () => text);
}

export function readDictationSettings(replacement?: { name: DictationSetting; value: string | null }) {
  const get = (name: DictationSetting) => replacement?.name === name
    ? replacement.value : localStorage.getItem(dictationKeys[name]);
  const raw = { mode: get('mode'), language: get('language'), pauseForMs: get('pauseForMs'),
    minimumMs: get('minimumMs'), timeoutMs: get('timeoutMs'), transcriptTemplate: get('transcriptTemplate') };
  const mode = dictationModes.find(item => item.value === (raw.mode ?? 'system'))?.value;
  const language = dictationLanguages.find(item => item.value === (raw.language ?? 'zh-CN'))?.value;
  if (!mode || !language) throw new Error('听写服务或语言设置不可用');
  const pauseForMs = timing(raw.pauseForMs, dictationDefaults.pauseForMs, 250, 30000);
  const minimumMs = timing(raw.minimumMs, pauseForMs, 250, 30000);
  const timeoutMs = timing(raw.timeoutMs, dictationDefaults.timeoutMs, 10000, 600000);
  const template = transcriptTemplate(raw.transcriptTemplate);
  if (Math.max(minimumMs, pauseForMs) > timeoutMs) throw new Error('连续识别时限不能短于停顿或最短听取时长');
  return { mode, language, pauseForMs, minimumMs, timeoutMs, transcriptTemplate: template, raw };
}
export type DictationSettings = ReturnType<typeof readDictationSettings>;

export function changeDictationSetting(name: DictationSetting, value: string | null) {
  const updated = readDictationSettings({ name, value });
  if (name === 'mode' && updated.mode !== readDictationSettings().mode) revokeDictation();
  if (value === null) localStorage.removeItem(dictationKeys[name]);
  else localStorage.setItem(dictationKeys[name], value);
  window.dispatchEvent(new Event('beta-dictation-settings'));
}

export function resetDictationSettings() {
  revokeDictation();
  for (const key of Object.keys(readKeys) as DictationSetting[]) localStorage.removeItem(dictationKeys[key]);
  window.dispatchEvent(new Event('beta-dictation-settings'));
}
const { history: historyKey, approval: approvalKey, ...readKeys } = dictationKeys;

export function dictationApproved(mode: DictationMode) {
  return mode === 'device' || localStorage.getItem(approvalKey) === 'v1:' + mode;
}

export function approveDictation(mode: DictationMode) {
  if (mode === 'device') return;
  changeDictationSetting('mode', mode);
  localStorage.setItem(approvalKey, 'v1:' + mode);
  window.dispatchEvent(new Event('beta-dictation-settings'));
}

export function revokeDictation() {
  localStorage.removeItem(approvalKey);
  window.dispatchEvent(new Event('beta-dictation-settings'));
}

export function observeDictationSettings(listener: () => void) {
  const storage = (event: StorageEvent) => { if (!event.key || event.key.startsWith('exomind:beta:dictation-')) listener(); };
  window.addEventListener('beta-dictation-settings', listener);
  window.addEventListener('storage', storage);
  return () => {
    window.removeEventListener('beta-dictation-settings', listener);
    window.removeEventListener('storage', storage);
  };
}

export const dictationProblems: Record<string, string> = {
  unavailable: '没有可用的语音识别服务，请检查系统语音设置，或改用原声录音。',
  offline_unavailable: '本机识别不可用，请检查设备端识别服务。',
  offline_language: '本机识别缺少所选语言，请检查离线语言包。',
  language: '识别服务不支持当前语言，请在设置中更换听写语言。',
  denied: '未取得麦克风权限，请检查系统权限，或继续打字。',
  no_match: '没有听清，请靠近麦克风后重试。',
  busy: '麦克风或识别服务正在使用，请结束其他录音后重试。',
  network: '识别服务报告网络错误，请检查连接后重试。',
  network_timeout: '识别服务响应超时，请稍后重试。',
  disconnected: '识别服务已断开，请重试或更换服务。',
  service: '识别服务处理失败，请稍后重试。',
  timeout: '听写已超时并停止，可调整连续识别时限。',
  interrupted: '听写已中断，请重试或继续打字。',
  consent: '本机无法保存授权记录，未启动识别。请检查存储空间。',
  configuration: '听写设置读取失败，请在设置中检查或恢复默认值。',
  credentials: '请在设置中为火山引擎提供本次运行的凭据。',
  limit: '本次听写已达文字上限，请分段继续。',
  backlog: '识别服务未及时接收语音，请检查连接后重试。',
  revoked: '听写授权已撤销，本次识别已停止。',
};

type ConsentOutcome = 'requested' | 'result' | 'cancelled' | 'failed';
interface ConsentRecord {
  id: string;
  time: number;
  outcome: ConsentOutcome;
  provider: DictationMode;
  durationMs?: number;
  code?: string;
}
const validCode = (value: unknown) => typeof value === 'string' && Object.prototype.hasOwnProperty.call(dictationProblems, value)
  ? value : undefined;

export function readDictationHistory(): ConsentRecord[] {
  const history = JSON.parse(localStorage.getItem(historyKey) ?? '[]');
  if (!Array.isArray(history)) throw new Error('听写记录读取失败');
  return history.filter(item => item && typeof item.id === 'string' && /^[a-f0-9-]{36}$/i.test(item.id)
    && Number.isSafeInteger(item.time) && ['requested', 'result', 'cancelled', 'failed'].includes(item.outcome)
    && (item.provider === undefined || dictationModes.some(mode => mode.value === item.provider))).slice(0, 20)
    .map(({ id, time, outcome, provider, durationMs, code }) => ({ id, time, outcome, provider: provider ?? 'system',
      durationMs: Number.isSafeInteger(durationMs) && durationMs >= 0 ? durationMs : undefined, code: validCode(code) }));
}

export function logDictation(attempt: { id: string; started: number; mode: DictationMode }, outcome: ConsentOutcome, code?: string) {
  const history = readDictationHistory();
  const record: ConsentRecord = { id: attempt.id, time: attempt.started, outcome, provider: attempt.mode,
    durationMs: outcome === 'requested' ? undefined : Math.max(0, Date.now() - attempt.started), code: validCode(code) };
  localStorage.setItem(historyKey, JSON.stringify([record, ...history.filter(item => item.id !== attempt.id)].slice(0, 20)));
  window.dispatchEvent(new Event(historyKey));
}

export function observeDictationHistory(listener: () => void) {
  const storage = (event: StorageEvent) => { if (!event.key || event.key === historyKey) listener(); };
  window.addEventListener(historyKey, listener);
  window.addEventListener('storage', storage);
  return () => { window.removeEventListener(historyKey, listener); window.removeEventListener('storage', storage); };
}
