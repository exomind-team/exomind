import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import type { BetaReceipt } from './client';

/** Optional adapters supplied by the owning application after its own capability
 * checks. The Beta frontend never chooses an endpoint or opens the microphone here. */
export interface BetaCaptureFeedbackAdapters {
  transcribeLocal?: (recording: File, signal: AbortSignal) => Promise<string>;
  observeDelivery?: (receipt: BetaReceipt, signal: AbortSignal, notify: (event:
    { kind: 'peer-synced' } | { kind: 'assistant-waiting' } | { kind: 'assistant-finished' } | { kind: 'assistant-failed' }) => void) => Promise<void>;
}
export const BetaFeedbackAdapters = createContext<BetaCaptureFeedbackAdapters>({});

export function BetaDeliveryFeedback({ receipt }: { receipt: BetaReceipt }) {
  const { observeDelivery } = useContext(BetaFeedbackAdapters);
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<'observing'|'waiting'|'finished'|'failed'|'closed'>('observing');
  const [synced, setSynced] = useState(false);
  const [since, setSince] = useState<number | null>(null);
  const [now, setNow] = useState(Date.now);
  const flight = useRef<AbortController | null>(null);
  useEffect(() => {
    if (!observeDelivery) return;
    const abort = new AbortController(); flight.current = abort;
    let settled = false;
    setState('observing'); setSince(null);
    void Promise.resolve().then(() => {
      if (abort.signal.aborted) return;
      return observeDelivery(receipt, abort.signal, event => {
        if (settled || abort.signal.aborted) return;
        if (event.kind === 'peer-synced') { setSynced(true); return; }
        if (event.kind === 'assistant-waiting') { setSince(value => value ?? Date.now()); setNow(Date.now()); setState('waiting'); }
        else setState(event.kind === 'assistant-finished' ? 'finished' : 'failed');
      });
    }).then(() => { settled = true; if (!abort.signal.aborted) setState(value => value === 'waiting' ? 'failed' : value === 'observing' ? 'closed' : value); })
      .catch(() => { settled = true; if (!abort.signal.aborted) setState('failed'); });
    return () => { abort.abort(); };
  }, [observeDelivery, receipt, attempt]);
  useEffect(() => { if (state !== 'waiting') return; const id = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(id); }, [state]);
  if (!observeDelivery) return null;
  return <div className="flex items-center gap-2 text-xs text-muted" role="status">
    {synced && <span>已同步 · 对端回执</span>}
    {state === 'waiting' && since !== null && <span>助手正在整理 · 已等待 {Math.max(0, Math.floor((now - since) / 1000))} 秒</span>}
    {state === 'finished' && <span>助手已完成</span>}
    {state === 'failed' && <><span>后续回执未确认</span><Button size="sm" variant="ghost" onClick={() => setAttempt(n => n + 1)}>重试查证</Button></>}
    {(state === 'observing' || state === 'waiting' || state === 'failed') &&
      <Button size="sm" variant="ghost" onClick={() => { flight.current?.abort(); setState('closed'); }}>停止等待</Button>}
  </div>;
}

export function BetaRecordingTranscript({ file, onInsert }: { file: File; onInsert: (text: string) => void }) {
  const { transcribeLocal } = useContext(BetaFeedbackAdapters);
  const [attempt, setAttempt] = useState(0);
  const [phase, setPhase] = useState<'pending'|'ready'|'failed'|'cancelled'|'inserted'>('pending');
  const [result, setResult] = useState('');
  const [insertFailed, setInsertFailed] = useState(false);
  const flight = useRef<AbortController | null>(null);
  useEffect(() => {
    if (!transcribeLocal) return;
    const abort = new AbortController(); flight.current = abort;
    setPhase('pending'); setResult(''); setInsertFailed(false);
    void Promise.resolve().then(() => abort.signal.aborted ? '' : transcribeLocal(file, abort.signal)).then(text => {
      if (abort.signal.aborted) return;
      if (!text.trim()) { setPhase('failed'); return; }
      setResult(text); setPhase('ready');
    }).catch(() => { if (!abort.signal.aborted) setPhase('failed'); });
    return () => abort.abort();
  }, [file, transcribeLocal, attempt]);
  if (!transcribeLocal) return <p className="text-xs text-muted">当前环境未提供本机语音转写，可保存原声。</p>;
  return <div aria-live="polite" className="flex flex-wrap items-center gap-2 text-xs">
    {phase === 'pending' && <span>正在本机转写…</span>}
    {phase === 'failed' && <span>转写失败，原声已保留</span>}
    {phase === 'cancelled' && <span>已取消转写</span>}
    {phase === 'inserted' && <span>转写文字已加入草稿</span>}
    {phase === 'ready' && insertFailed && <span>草稿暂时不能接收文字，可稍后重试。</span>}
    {phase === 'ready' && <><span className="line-clamp-2">{result}</span><Button size="sm" onClick={() => { try { onInsert(result); setPhase('inserted'); } catch { setInsertFailed(true); } }}>加入正文</Button></>}
    {(phase === 'failed' || phase === 'cancelled') && <Button size="sm" variant="ghost" onClick={() => setAttempt(n => n + 1)}>重试转写</Button>}
    {(phase === 'pending' || phase === 'failed' || phase === 'ready') && <Button size="sm" variant="ghost" onClick={() => {
      flight.current?.abort(); setResult(''); setPhase('cancelled');
    }}>取消</Button>}
  </div>;
}

