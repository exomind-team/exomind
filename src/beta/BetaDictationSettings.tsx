import { useEffect, useState } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { Button } from '@/components/ui/button';
import { DesktopVoiceSettings } from './BetaDesktopVoice';
import { providerFor, type DictationCapability } from './dictation';
import {
  changeDictationSetting, dictationApproved, dictationLabels, dictationLanguages, dictationModes, dictationProblems,
  observeDictationHistory, observeDictationSettings, readDictationHistory, readDictationSettings,
  resetDictationSettings, revokeDictation, type DictationMode, type DictationSetting, type DictationSettings,
} from './dictation-settings';
import './beta-dictation.css';

const outcomeLabels = { requested: '已启动，结果未知', failed: '未成功', cancelled: '已取消', result: '已返回文字' };
const explicitLabel = (value: string | null) => value === null ? '默认' : '已设置';
function history() {
  try { return readDictationHistory(); } catch { return undefined; }
}
export function DictationHistory() {
  const [records, setRecords] = useState(history);
  useEffect(() => observeDictationHistory(() => setRecords(history())), []);
  return <details className="px-4 py-3 text-xs text-secondary">
    <summary className="cursor-pointer py-1 text-sm text-strong">听写授权记录 · {records?.length ?? '读取失败'}</summary>
    <p className="my-2">本机最近 20 次听写，仅保留服务、时间、时长和结果。系统服务的实际联网情况由操作系统决定。</p>
    {records?.map(record => <div key={record.id} className="flex flex-wrap justify-between gap-2 py-1">
      <time>{new Date(record.time).toLocaleString()}</time><span>{dictationLabels[record.provider]}</span>
      <span>{record.durationMs === undefined ? '时长未知' : (record.durationMs / 1000).toFixed(1) + ' 秒'}</span>
      <span>{record.code ? dictationProblems[record.code] : outcomeLabels[record.outcome]}</span>
    </div>)}
  </details>;
}

type Apply = (name: DictationSetting, value: string | null) => void;
type Timing = 'pauseForMs' | 'minimumMs' | 'timeoutMs';

function TimingField({ settings, name, title, hint, apply }: {
  settings: DictationSettings; name: Timing; title: string; hint: string; apply: Apply;
}) {
  const seconds = name === 'timeoutMs';
  const factor = seconds ? 1000 : 1;
  const [draft, setDraft] = useState(String(settings[name] / factor));
  const [custom, setCustom] = useState(![2000, 4000, 6000].includes(settings[name]));
  const unit = seconds ? '秒' : '毫秒';
  useEffect(() => {
    setDraft(String(settings[name] / factor));
    setCustom(![2000, 4000, 6000].includes(settings[name]));
  }, [settings[name], factor]);
  return <fieldset>
    <legend className="voice-caption">{title} · {settings[name] / factor} {unit}（{explicitLabel(settings.raw[name])}）</legend>
    <small>{hint}</small>
    {name === 'pauseForMs' && <div className="mt-2 flex flex-wrap gap-1">
      {[2, 4, 6].map(value => <Button type="button" size="sm" key={value}
        variant={!custom && settings.pauseForMs === value * 1000 ? 'secondary' : 'outline'}
        aria-pressed={!custom && settings.pauseForMs === value * 1000}
        onClick={() => { setCustom(false); apply(name, String(value * 1000)); }}>{value} 秒</Button>)}
      <Button type="button" size="sm" variant="outline" aria-pressed={custom} onClick={() => setCustom(true)}>自定义</Button>
    </div>}
    {(name !== 'pauseForMs' || custom) && <div className="voice-row mt-2">
      <input type="number" aria-label={title + '（' + unit + '）'} value={draft} min={seconds ? 10 : 250}
        max={seconds ? 600 : 30000} step={1} onChange={event => setDraft(event.target.value)}/>
      <Button type="button" variant="outline" size="sm" disabled={!draft || !Number.isSafeInteger(Number(draft))}
        onClick={() => apply(name, String(Number(draft) * factor))}>应用{unit}值</Button>
    </div>}
    <Button type="button" variant="ghost" size="sm" aria-label={title + '恢复默认'} onClick={() => {
      setCustom(false); apply(name, null);
    }} disabled={settings.raw[name] === null}>恢复默认</Button>
  </fieldset>;
}

function TranscriptTemplateField({ settings, apply }: { settings: DictationSettings; apply: Apply }) {
  const [draft, setDraft] = useState(settings.transcriptTemplate);
  useEffect(() => setDraft(settings.transcriptTemplate), [settings.transcriptTemplate]);
  return <fieldset className="voice-field">
    <legend className="voice-caption">转写文本模板 · {explicitLabel(settings.raw.transcriptTemplate)}</legend>
    <small>必须包含一次 <code>{'{text}'}</code>。示例：<code>【语音】{'{text}'}</code>；设置为 <code>{'{text}'}</code> 可不加标识。</small>
    <div className="voice-row">
      <input aria-label="转写文本模板" value={draft} maxLength={512} onChange={event => setDraft(event.target.value)}/>
      <Button type="button" variant="outline" size="sm" onClick={() => apply('transcriptTemplate', draft)}>应用模板</Button>
      <Button type="button" variant="ghost" size="sm" onClick={() => { setDraft(''); apply('transcriptTemplate', null); }} disabled={settings.raw.transcriptTemplate === null}>恢复默认</Button>
    </div>
  </fieldset>;
}

function VolcanoSettings() {
  const [appKey, setAppKey] = useState('');
  const [accessKey, setAccessKey] = useState('');
  const [resourceId, setResourceId] = useState('volc.seedasr.sauc.duration');
  const [status, setStatus] = useState('正在检查本次运行配置…');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let active = true;
    void invoke<boolean>('beta_volcano_config', { action: 'status' })
      .then(configured => { if (active) setStatus(configured ? '本次运行已配置' : '尚未配置'); })
      .catch(() => { if (active) setStatus('读取配置失败'); });
    return () => { active = false; };
  }, []);
  async function update(clear: boolean) {
    setBusy(true);
    try {
      revokeDictation();
      await invoke('beta_volcano_config', clear ? { action: 'clear' }
        : { action: 'configure', appKey, accessKey, resourceId });
      setStatus(clear ? '已清除本次运行的凭据' : '本次运行已配置。开始识别前仍需同意音频外发。');
      setAppKey('');
      setAccessKey('');
    } catch { setStatus('未能修改配置，请结束当前听写并核对凭据格式。'); }
    finally { setBusy(false); }
  }
  return <div className="voice-field">
    <strong>火山引擎 · {status}</strong>
    <small>当前流式通道按普通话配置。凭据只在本进程内使用，退出即清除。资源 ID 请按开通的服务填写。</small>
    <label>App Key<input type="password" autoComplete="off" value={appKey} maxLength={512} onChange={event => setAppKey(event.target.value)}/></label>
    <label>Access Key<input type="password" autoComplete="off" value={accessKey} maxLength={512} onChange={event => setAccessKey(event.target.value)}/></label>
    <label>资源 ID<input value={resourceId} maxLength={128} onChange={event => setResourceId(event.target.value)}/></label>
    <div className="voice-row"><Button type="button" size="sm" disabled={busy || !appKey || !accessKey || !resourceId}
      onClick={() => void update(false)}>仅用于本次运行</Button>
      <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void update(true)}>清除凭据</Button>
    </div>
  </div>;
}

function snapshot() {
  try {
    const settings = readDictationSettings();
    return { settings, approved: dictationApproved(settings.mode) };
  } catch { return undefined; }
}

export function BetaDictationSettings() {
  const [current, setCurrent] = useState(snapshot);
  const [error, setError] = useState('');
  const [revision, refresh] = useState(0);
  const [capabilities, setCapabilities] = useState<Partial<Record<DictationMode, DictationCapability>>>({});
  const settings = current?.settings;
  useEffect(() => observeDictationSettings(() => setCurrent(snapshot())), []);
  useEffect(() => {
    if (!settings) return;
    let active = true;
    setCapabilities({});
    const timeout = setTimeout(() => {
      if (!active) return;
      active = false;
      setCapabilities(previous => Object.fromEntries(dictationModes.map(({ value }) =>
        [value, previous[value] ?? { available: false, reason: '检查超时，请重查。' }])));
    }, 6000);
    void Promise.all(dictationModes.map(async ({ value }) => {
      const status = await providerFor(value).capabilities(value, settings.language)
        .catch(() => ({ available: false, reason: '检查失败，请重查。' }));
      if (active) setCapabilities(previous => ({ ...previous, [value]: status }));
    })).finally(() => clearTimeout(timeout));
    return () => { active = false; clearTimeout(timeout); };
  }, [settings?.language, revision]);

  function save(operation: () => void) {
    try { operation(); setCurrent(snapshot()); setError(''); }
    catch (failure) {
      setError(failure instanceof Error && failure.message.startsWith('连续识别') ? failure.message
        : '未能更新听写设置，请核对范围与本机存储。');
    }
  }
  const apply: Apply = (name, value) => save(() => changeDictationSetting(name, value));
  return <div className="beta-voice-settings text-sm">
    <h3 className="voice-caption">快捷语音输入</h3>
    {current && settings ? <>
      <div className="voice-field">
        <span>识别服务 · {explicitLabel(settings.raw.mode)}</span>
        <div className="voice-row" role="listbox" aria-label="识别服务">
          {dictationModes.map(({ value, label }) => <Button key={value} type="button" role="option"
            variant={settings.mode === value ? 'default' : 'outline'} aria-selected={settings.mode === value}
            onClick={() => apply('mode', value)} disabled={!capabilities[value]?.available}>
            {label}{capabilities[value]?.available ? '' : capabilities[value] ? ' · 不可用' : ' · 检查中'}
          </Button>)}
        </div>
        <small>{/Windows/i.test(navigator.userAgent)
          ? 'Windows 默认通过浏览器语音接口识别。接口存在时，服务仍可能无法连接。可在输入框中按 Win + H 使用 Windows 语音键入。'
          : '默认系统服务，沿用系统已有的语言能力。'}仅本机识别不会自动改用联网服务。</small>
        {dictationModes.map(({ value, label }) => capabilities[value]?.reason &&
          <small key={value}>{label} · {capabilities[value]?.reason}</small>)}
        <div className="voice-row">
          <Button type="button" size="sm" variant="outline" onClick={() => refresh(value => value + 1)}>重新检查服务</Button>
          <Button type="button" size="sm" variant="ghost" onClick={() => apply('mode', null)}
            disabled={settings.raw.mode === null}>恢复默认服务</Button>
        </div>
        {settings.mode !== 'device' && <div className="voice-row"><span>{current.approved ? '已记住本机授权' : '开始前询问，尚未记住授权'}</span>
          {current.approved && <Button type="button" size="sm" variant="outline" onClick={() => save(revokeDictation)}>撤销授权</Button>}</div>}
      </div>
      {settings.mode === 'volcano' && isTauri() && <VolcanoSettings/>}
      <div className="voice-field">听写语言 · {explicitLabel(settings.raw.language)}
        <div className="voice-row" role="listbox" aria-label="听写语言">
          {dictationLanguages.map(option => <Button key={option.value} size="sm" type="button" role="option"
            aria-selected={settings.language === option.value} variant={settings.language === option.value ? 'default' : 'outline'}
            onClick={() => apply('language', option.value)}>{option.label}</Button>)}
        </div>
        <small>默认普通话。实际可用语言由服务与本机语言包决定。</small>
      </div>
      <Button type="button" variant="ghost" size="sm" disabled={settings.raw.language === null}
        onClick={() => apply('language', null)}>恢复默认语言</Button>
      <TranscriptTemplateField settings={settings} apply={apply}/>
      <TimingField settings={settings} name="pauseForMs" title="停顿多久算说完" apply={apply}
        hint="默认 4 秒，给句间留一点思考时间。安卓断句提示可设 250–30000 毫秒，服务可能忽略。断句后继续听写。"/>
      <details>
        <summary>更多时长设置</summary>
        <TimingField settings={settings} name="minimumMs" title="最短听多久" apply={apply}
          hint="安卓提示，默认跟随停顿时长，避免过早收尾。可设 250–30000 毫秒。"/>
        <TimingField settings={settings} name="timeoutMs" title="连续识别时限" apply={apply}
          hint="默认 60 秒，限制意外持续占用麦克风。可设 10–600 秒，达到上限停止并保留已有文字。"/>
      </details>
      <DesktopVoiceSettings/>
    </> : <p role="alert">听写设置读取失败。当前未启用任何替代设置。</p>}
    <Button type="button" size="sm" variant="outline" onClick={() => save(resetDictationSettings)}>恢复听写默认值并撤销授权</Button>
    {error && <p role="alert">{error}</p>}
  </div>;
}
