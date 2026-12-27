import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { AudioLines, RotateCcw, Square } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { betaUuid } from './initialization';
import { providerFor, type DictationAdapter, type DictationSession, type DictationUpdate } from './dictation';
import {
  approveDictation, dictationApproved, dictationLabels, dictationProblems, formatDictationTranscript, logDictation,
  observeDictationSettings, readDictationSettings, type DictationMode, type DictationSettings,
} from './dictation-settings';
import './beta-dictation.css';

export interface BetaDictationHandle { stop(): void }
type View = DictationUpdate | { phase: 'consent' };
type Attempt = {
  id: string;
  mode: DictationMode;
  started: number;
  approved: boolean;
  session?: DictationSession;
  generation: number;
  previous: string;
  text: string;
  stopping: boolean;
  continuation?: ReturnType<typeof setTimeout>;
};
interface Props {
  profileName: string;
  onInsert: (text: string) => void | Promise<void>;
  onPreview?: (text: string) => void;
  onClose: () => void;
  adapter?: DictationAdapter;
  desktop?: boolean;
  onCopy?: (text: string) => Promise<void>;
  copyOnly?: boolean;
}

function configuration(): { settings: DictationSettings; approved: boolean } | undefined {
  try {
    const settings = readDictationSettings();
    return { settings, approved: dictationApproved(settings.mode) };
  } catch { return undefined; }
}

function concatenate(before: string, next: string) {
  return /[a-z0-9]$/i.test(before) && /^[a-z0-9]/i.test(next) ? before + ' ' + next : before + next;
}

export const BetaDictation = forwardRef<BetaDictationHandle, Props>(function BetaDictation(props, ref) {
  const [{ settings, approved }] = useState(() => configuration() ?? { settings: undefined, approved: false });
  const [mode, setMode] = useState<DictationMode>(settings?.mode ?? 'system');
  const [remember, setRemember] = useState(false);
  const [view, setView] = useState<View>(() => !settings ? { phase: 'failed', code: 'configuration' }
    : { phase: approved ? 'preparing' : 'consent' });
  const [seconds, setSeconds] = useState(0);
  const [edited, setEdited] = useState('');
  const [windowsTyping, setWindowsTyping] = useState(false);
  const typingField = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const input = typingField.current;
    if (!windowsTyping || !input) return;
    input.focus({ preventScroll: true });
    input.setSelectionRange(input.value.length, input.value.length);
  }, [windowsTyping]);
  const [insertError, setInsertError] = useState(false);
  const [logError, setLogError] = useState(false);
  const [inserting, setInserting] = useState(false);
  const [copyStatus, setCopyStatus] = useState('');
  const active = useRef<Attempt | null>(null);
  const inserted = useRef(false);
  const mounted = useRef(false);
  const preserved = useRef('');
  const latest = useRef(props);
  latest.current = props;
  const running = view.phase === 'listening' || view.phase === 'preparing' || view.phase === 'processing';

  function preview(text: string) {
    preserved.current = text;
    latest.current.onPreview?.(text);
  }
  function retire(outcome: 'failed' | 'cancelled' | 'result', code?: string) {
    const attempt = active.current;
    active.current = null;
    if (!attempt) return;
    clearTimeout(attempt.continuation);
    try { attempt.session?.cancel(); } catch {}
    try { logDictation(attempt, outcome, code); } catch { if (mounted.current) setLogError(true); }
  }
  function close() {
    retire('cancelled');
    preview('');
    latest.current.onClose();
  }
  function insert(text: string) {
    if (inserted.current || !text.trim()) return;
    inserted.current = true;
    const committed = settings ? formatDictationTranscript(text, settings.transcriptTemplate) : text;
    latest.current.onPreview?.('');
    const recover = () => {
      if (!mounted.current) return;
      inserted.current = false;
      setInserting(false);
      setInsertError(true);
      setEdited(text);
      setView({ phase: 'result', text });
    };
    try {
      const result = latest.current.onInsert(committed);
      if (result) {
        setInserting(true);
        void result.then(() => { if (mounted.current) close(); }, recover);
      } else close();
    } catch { recover(); }
  }
  function finish(attempt: Attempt, code?: string) {
    if (active.current !== attempt) return;
    const text = attempt.text;
    const problem = code ?? (text.trim() ? undefined : 'no_match');
    retire(problem ? 'failed' : 'result', problem);
    if (problem) {
      preview(text);
      setView({ phase: 'failed', code: problem, text });
    } else {
      setEdited(text);
      setView({ phase: 'result', text });
      if (!latest.current.desktop) insert(text);
    }
  }
  function segment(attempt: Attempt) {
    if (!settings || attempt !== active.current) return;
    attempt.continuation = undefined;
    const generation = ++attempt.generation;
    const engine = latest.current.adapter ?? providerFor(attempt.mode).adapter();
    try {
      const session = engine.start({
        network: attempt.mode !== 'device', language: settings.language, pauseForMs: settings.pauseForMs,
        minimumMs: settings.minimumMs, timeoutMs: settings.timeoutMs,
      }, update => {
        if (active.current !== attempt || generation !== attempt.generation) return;
        if (update.text?.trim()) {
          const text = concatenate(attempt.previous, update.text);
          if (text.length > 8000) {
            attempt.text = text.slice(0, 8000);
            finish(attempt, 'limit');
            return;
          }
          if (attempt.text !== text) {
            attempt.text = text;
            preview(text);
          }
        }
        if (update.phase === 'failed') {
          finish(attempt, update.code);
        } else if (update.phase === 'result') {
          if (attempt.stopping || attempt.mode === 'volcano' || !update.text.trim()) {
            finish(attempt);
            return;
          }
          attempt.generation++;
          attempt.session?.cancel();
          attempt.session = undefined;
          attempt.previous = attempt.text;
          setView({ phase: 'preparing', text: attempt.text });
          attempt.continuation = setTimeout(() => segment(attempt), 180);
        } else {
          setView({ ...update, phase: attempt.stopping ? 'processing' : update.phase, text: attempt.text });
        }
      });
      if (active.current !== attempt || generation !== attempt.generation) session.cancel();
      else attempt.session = session;
    } catch { finish(attempt, 'unavailable'); }
  }
  function begin(provider: DictationMode, authorized: boolean) {
    if (!settings || active.current || !mounted.current) return;
    if (document.hidden) { setView({ phase: 'failed', code: 'interrupted' }); return; }
    setInsertError(false);
    setSeconds(0);
    const attempt: Attempt = {
      id: betaUuid(), mode: provider, started: Date.now(), approved: authorized,
      generation: 0, previous: preserved.current, text: preserved.current, stopping: false,
    };
    try { logDictation(attempt, 'requested'); }
    catch { setView({ phase: 'failed', code: 'consent' }); return; }
    active.current = attempt;
    setView({ phase: 'preparing', text: attempt.previous });
    segment(attempt);
  }
  function authorize() {
    try {
      if (remember) approveDictation(mode);
      begin(mode, remember);
    } catch { setView({ phase: 'failed', code: 'consent' }); }
  }
  function retry(provider: DictationMode) {
    setRemember(false);
    setMode(provider);
    try {
      if (dictationApproved(provider)) begin(provider, true);
      else setView({ phase: 'consent' });
    } catch { setView({ phase: 'failed', code: 'configuration' }); }
  }
  function stop() {
    const attempt = active.current;
    if (!attempt || attempt.stopping) return;
    attempt.stopping = true;
    if (attempt.continuation) {
      finish(attempt);
      return;
    }
    setView({ phase: 'processing', text: attempt.text });
    try { attempt.session?.stop(); }
    catch { finish(attempt, 'interrupted'); }
  }
  useImperativeHandle(ref, () => ({ stop }));
  useEffect(() => {
    mounted.current = true;
    let cancelled = false;
    if (settings && approved) void Promise.resolve().then(() => {
      if (!cancelled) retry(settings.mode);
    });
    const interrupt = (event: Event) => {
      if ((document.hidden || event.type === 'pagehide') && active.current) finish(active.current, 'interrupted');
    };
    const changed = observeDictationSettings(() => {
      const attempt = active.current;
      if (!attempt || !attempt.approved || attempt.mode === 'device') return;
      try {
        if (!dictationApproved(attempt.mode)) finish(attempt, 'revoked');
      } catch { finish(attempt, 'configuration'); }
    });
    document.addEventListener('visibilitychange', interrupt);
    window.addEventListener('pagehide', interrupt);
    return () => {
      mounted.current = false;
      cancelled = true;
      changed();
      document.removeEventListener('visibilitychange', interrupt);
      window.removeEventListener('pagehide', interrupt);
      retire('cancelled');
      latest.current.onPreview?.('');
    };
  }, [settings, approved]);
  useEffect(() => {
    if (!running || !settings) return;
    const interval = setInterval(() => {
      const attempt = active.current;
      if (!attempt) return;
      const elapsed = Math.max(0, Date.now() - attempt.started);
      setSeconds(Math.floor(elapsed / 1000));
      if (elapsed >= settings.timeoutMs) finish(attempt, 'timeout');
    }, 1000);
    return () => clearInterval(interval);
  }, [running, settings]);

  const windowsNetworkError = view.phase === 'failed' && view.code === 'network'
    && mode === 'system' && /Windows/i.test(navigator.userAgent);
  const level = view.phase === 'listening' && view.level !== undefined ? Math.round(view.level * 100) : null;
  return <section aria-label="语音转文字" className="beta-dictation beta-voice-bar" onKeyDown={event => {
    if (event.key === 'Escape' && !inserting) { event.preventDefault(); event.stopPropagation(); close(); }
  }}>
    {view.phase === 'consent' && <div className="beta-voice-consent">
      <strong>开启{dictationLabels[mode]}语音识别？</strong>
      <span className="ml-2 text-xs">{props.profileName}</span>
      <p>{mode === 'volcano' ? '麦克风音频将发送给火山引擎，可能产生费用。' : '系统识别服务可能把麦克风音频发送给服务提供方。'}
        外心不保存原声，只在本机记录服务、时间、时长和结果。可在设置撤销。</p>
      <label className="inline-flex items-center gap-2"><input type="checkbox" checked={remember}
        onChange={event => setRemember(event.target.checked)}/>以后默认开启</label>
    </div>}
    {running && <div className="beta-voice-state">
      <AudioLines size={17} aria-hidden/><span role="status">{view.phase === 'preparing' ? '正在准备听写'
        : view.phase === 'processing' ? '正在整理文字' : '正在听'}</span>
      <span className="text-xs">{dictationLabels[mode]} · {seconds} / {(settings?.timeoutMs ?? 0) / 1000} 秒</span>
      {level !== null && <meter aria-label="输入音量" aria-valuenow={level} min={0} max={100} value={level}/>}
    </div>}
    {view.phase === 'failed' && <div role="alert">
      {preserved.current && <strong>识别已中断，已保留部分文字。 </strong>}
      {windowsNetworkError
        ? props.desktop
          ? '内置语音识别服务报告网络错误。可关闭悬浮窗，在原窗口按 Win + H 使用 Windows 语音键入。'
          : '内置语音识别服务报告网络错误。可重试，或改用 Windows 语音键入（Win + H）。'
        : Object.prototype.hasOwnProperty.call(dictationProblems, view.code) ? dictationProblems[view.code] : dictationProblems.interrupted}
    </div>}
    {(props.desktop || !props.onPreview) && view.phase !== 'consent' && view.phase !== 'result'
      && preserved.current && <p className="beta-voice-text">{preserved.current}</p>}
    {windowsTyping && <p role="status">在下方文本框按 Win + H 开始语音键入。Windows 可能联网处理语音，完成后请核对文字。</p>}
    {view.phase === 'result' && <label className="grid gap-1">听写文字
      <textarea ref={typingField} className="beta-voice-text border" maxLength={8000} rows={2} value={edited}
        readOnly={props.desktop} onChange={event => setEdited(event.target.value)}/>
    </label>}
    {insertError && <p role="alert">{props.desktop ? '目标窗口已变化或无法插入，请核对原窗口，或复制文字。' : '未能加入草稿，请保留或复制文字，再重试。'}</p>}
    {logError && <p role="alert">处理结果未能写入听写记录。</p>}
    {copyStatus && <p role="status">{copyStatus}</p>}
    <div className="beta-voice-actions">
      <Button type="button" variant="ghost" size="sm" onClick={close} disabled={inserting}>{running ? '取消听写' : '取消'}</Button>
      {running && <Button type="button" size="sm" onClick={stop} disabled={!!active.current?.stopping}><Square size={13}/>说完了</Button>}
      {view.phase === 'consent' && <Button type="button" size="sm" onClick={authorize}>开启</Button>}
      {view.phase === 'failed' && (view.code === 'offline_unavailable' || view.code === 'offline_language') && mode === 'device' &&
        <Button type="button" size="sm" variant="outline" onClick={() => retry('system')}>本次改用系统服务</Button>}
      {windowsNetworkError && !props.desktop && <Button type="button" size="sm" variant="outline" onClick={() => {
        setEdited(preserved.current);
        setWindowsTyping(true);
        setView({ phase: 'result', text: preserved.current });
      }}>改用 Windows 语音键入</Button>}
      {view.phase === 'failed' && settings &&
        <Button type="button" size="sm" variant="outline" onClick={() => retry(mode)}><RotateCcw size={14}/>重新听写</Button>}
      {view.phase === 'failed' && preserved.current &&
        <Button type="button" size="sm" onClick={() => {
          if (props.desktop) { setEdited(preserved.current); setView({ phase: 'result', text: preserved.current }); }
          else insert(preserved.current);
        }}>就这样</Button>}
      {view.phase === 'result' && props.onCopy && <Button type="button" size="sm" variant="outline"
        onClick={() => void props.onCopy?.(edited).then(() => setCopyStatus('已复制到系统剪贴板'), () => setCopyStatus('未能复制，请重试'))}
        disabled={inserting || !edited.trim()}>复制</Button>}
      {view.phase === 'result' && !props.copyOnly && <Button type="button" size="sm" onClick={() => insert(edited)}
        disabled={inserting || !edited.trim()}>{props.desktop ? '插入原窗口' : '加入草稿'}</Button>}
    </div>
  </section>;
});
