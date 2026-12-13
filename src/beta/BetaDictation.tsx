import { useEffect, useRef, useState } from 'react';
import { AudioLines, Mic, Square } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { betaUuid } from './initialization';
import {
  dictationLanguage, dictationLanguages, dictationMode, dictationProblems, logSystemConsent,
  observeDictationHistory, readDictationHistory, systemDictation,
  type DictationAdapter, type DictationSession, type DictationUpdate,
} from './dictation';

type View = DictationUpdate | { phase: 'consent' };
type Attempt = { id: string; session?: DictationSession; network: boolean; started: number };
const outcomeLabels = { requested: '已同意，结果未知', failed: '未成功', cancelled: '已取消', result: '已返回文字' };

export function DictationHistory() {
  const [records, setRecords] = useState(readDictationHistory);
  useEffect(() => observeDictationHistory(() => setRecords(readDictationHistory())), []);
  return <details className="px-4 py-3 text-xs text-secondary">
    <summary className="cursor-pointer py-1 text-sm text-strong">听写授权记录 · {records.length}</summary>
    <p className="my-2">本机最近 20 次允许系统服务联网的请求。仅记录授权和结果，实际网络传输由系统服务决定。</p>
    {records.map(record => <div key={record.id} className="flex flex-wrap justify-between gap-1 py-1">
      <time>{new Date(record.time).toLocaleString()}</time><span>{outcomeLabels[record.outcome]}</span>
    </div>)}
  </details>;
}

export function BetaDictation({ profileName, onInsert, onClose, adapter }: {
  profileName: string; onInsert: (text: string) => void; onClose: () => void; adapter?: DictationAdapter;
}) {
  const [engine] = useState(() => adapter ?? systemDictation());
  const [language] = useState(dictationLanguage.get);
  const [network] = useState(() => dictationMode.get() === 'system');
  const [oneTime, setOneTime] = useState(false);
  const [view, setView] = useState<View>({ phase: network ? 'consent' : 'preparing' });
  const [seconds, setSeconds] = useState(0);
  const [edited, setEdited] = useState('');
  const [insertError, setInsertError] = useState(false);
  const [logError, setLogError] = useState(false);
  const active = useRef<Attempt | null>(null);
  const inserted = useRef(false);
  const running = view.phase === 'listening' || view.phase === 'preparing' || view.phase === 'processing';

  function retire(outcome: 'failed' | 'cancelled' | 'result') {
    const attempt = active.current;
    active.current = null;
    if (!attempt) return;
    try { attempt.session?.cancel(); } catch {}
    if (attempt.network) {
      try { logSystemConsent(attempt.id, outcome); } catch { setLogError(true); }
    }
  }
  function begin(allowNetwork: boolean) {
    if (active.current) return;
    setInsertError(false);
    setSeconds(0);
    setEdited('');
    const attempt: Attempt = { id: betaUuid(), network: allowNetwork, started: Date.now() };
    if (allowNetwork) {
      try { logSystemConsent(attempt.id, 'requested'); }
      catch { setView({ phase: 'failed', code: 'consent' }); return; }
    }
    active.current = attempt;
    setView({ phase: 'preparing' });
    try {
      attempt.session = engine.start({ network: allowNetwork, language }, update => {
        if (active.current !== attempt) return;
        if (update.phase === 'result' || update.phase === 'failed') {
          if (update.phase === 'result') setEdited(update.text);
          retire(update.phase);
        }
        setView(update);
      });
      if (active.current !== attempt) attempt.session.cancel();
    } catch {
      retire('failed');
      setView({ phase: 'failed', code: 'unavailable' });
    }
  }
  useEffect(() => {
    let mounted = true;
    if (!network) void Promise.resolve().then(() => { if (mounted && !document.hidden) begin(false); });
    function interrupt() {
      if (!document.hidden || !active.current) return;
      retire('cancelled');
      setView({ phase: 'failed', code: 'interrupted' });
    }
    document.addEventListener('visibilitychange', interrupt);
    return () => { mounted = false; document.removeEventListener('visibilitychange', interrupt); retire('cancelled'); };
  }, [engine, network]);
  useEffect(() => {
    if (!running) return;
    const interval = setInterval(() => {
      if (!active.current) return;
      const elapsed = Math.floor((Date.now() - active.current.started) / 1000);
      setSeconds(elapsed);
      if (elapsed >= 60) {
        retire('failed');
        setView({ phase: 'failed', code: 'timeout' });
      }
    }, 1000);
    return () => clearInterval(interval);
  }, [running]);
  function close() { retire('cancelled'); onClose(); }
  function stop() {
    setView({ phase: 'processing' });
    try { active.current?.session?.stop(); }
    catch { retire('failed'); setView({ phase: 'failed', code: 'interrupted' }); }
  }
  function insert() {
    if (inserted.current || !edited.trim()) return;
    try { onInsert(edited); }
    catch { setInsertError(true); return; }
    inserted.current = true;
    close();
  }
  const level = view.phase === 'listening' && view.level !== undefined ? Math.round(view.level * 100) : null;
  return <Dialog open onOpenChange={open => { if (!open) close(); }}>
    <DialogContent className="beta-dictation max-h-[88dvh] max-w-md overflow-y-auto rounded-3xl" onCloseAutoFocus={event => {
      if (inserted.current) event.preventDefault();
    }}>
      <DialogHeader>
        <DialogTitle className="flex items-center gap-2"><AudioLines aria-hidden size={20}/>语音转文字</DialogTitle>
        <DialogDescription>{profileName} · {dictationLanguages.find(option => option.value === language)?.label}
          {' · '}{network || oneTime ? '系统服务' : '仅在本机识别'}</DialogDescription>
      </DialogHeader>
      {view.phase === 'consent' && <p className="text-sm leading-relaxed">系统识别服务可能把本次麦克风音频发送给服务提供方。外心不保存原声，只在本机记下本次授权时间和处理结果。取消不会启动麦克风。</p>}
      {running && <div className="space-y-3 rounded-2xl bg-surface p-4">
        <div className="flex items-center justify-between text-sm">
          <span role="status">{view.phase === 'preparing' ? '正在等待麦克风权限和识别服务' : view.phase === 'processing' ? '正在整理文字' : '正在听，请说话'}</span>
          <span className="shrink-0 font-mono tabular-nums">{seconds} / 60 秒</span>
        </div>
        {level !== null && <div role="meter" aria-label="输入音量" aria-valuenow={level} aria-valuemin={0} aria-valuemax={100}
          className="flex h-10 items-center gap-1">{Array.from({ length: 20 }, (_, index) => <span key={index}
            className={'flex-1 rounded-full ' + (index * 5 < level ? 'bg-brand-accent' : 'bg-border-card')}
            style={{ height: `${20 + index * 4}%` }}/>)}</div>}
        {view.text && <p className="max-h-40 overflow-y-auto whitespace-pre-wrap break-words">{view.text}</p>}
      </div>}
      {view.phase === 'failed' && <p role="alert" className="text-sm text-destructive">{dictationProblems[view.code] ?? dictationProblems.interrupted}</p>}
      {view.phase === 'result' && <label className="grid gap-2 text-sm">听写文字
        <textarea className="min-h-28 resize-none rounded-2xl border border-border-card bg-surface p-3" maxLength={8000}
          value={edited} onChange={event => setEdited(event.target.value)}/>
      </label>}
      {insertError && <p role="alert">未能加入草稿。请保留或复制文字，再重试。</p>}
      {logError && <p role="alert">授权已记录，处理结果未能更新。</p>}
      <p className="text-xs text-muted">不自动发送。要保留原声，请使用输入框旁的录音按钮。</p>
      <DialogFooter className="gap-2">
        <Button type="button" variant="ghost" onClick={close}>{running ? '取消听写' : '取消'}</Button>
        {view.phase === 'listening' && <Button type="button" onClick={stop}><Square size={14} aria-hidden/>说完了</Button>}
        {view.phase === 'consent' && <Button type="button" onClick={() => begin(true)}>同意本次使用系统服务</Button>}
        {view.phase === 'failed' && !network && !oneTime && view.code === 'offline_unavailable' &&
          <Button type="button" variant="outline" onClick={() => { setOneTime(true); setView({ phase: 'consent' }); }}>本次改用系统服务</Button>}
        {view.phase === 'failed' && <Button type="button" onClick={() => {
          setOneTime(false);
          if (network) setView({ phase: 'consent' });
          else begin(false);
        }}>
          <Mic aria-hidden size={16}/>重新听写</Button>}
        {view.phase === 'result' && <Button type="button" onClick={insert} disabled={!edited.trim()}>加入草稿</Button>}
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}
