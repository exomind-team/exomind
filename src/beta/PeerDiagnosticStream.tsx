import { useEffect, useState } from 'react';
import { Activity } from 'lucide-react';
import { Switch } from '@/components/ui/switch';
import { BetaDiagnosticCopy } from './BetaDiagnosticCopy';
import { diagnosticErrorCode } from './peer-diagnostics';
import { describePeer } from './peer-observation';
import { peerKey, type PeerController } from './usePeerController';

const PREFERENCE = 'exomind:beta:peer-diagnostic-stream';
export const STREAM_LIMIT = 64;

type Observation = { number: number; summary: string };
type Entry = Observation & { observedAt: number };
type Snapshot = {
  entries: Entry[];
  previous: Map<string, Observation>;
  nextNumber: number;
  observedAt: number | null;
  interrupted: boolean;
};

function emptySnapshot(): Snapshot {
  return { entries: [], previous: new Map(), nextNumber: 1, observedAt: null, interrupted: false };
}

export function samplePeers(
  previous: Snapshot = emptySnapshot(), { status, statusReadAt, historical }: Pick<PeerController, 'status' | 'statusReadAt' | 'historical'>,
): Snapshot {
  if (!status || statusReadAt === null) return previous;
  if (historical) return previous.interrupted ? previous : { ...previous, interrupted: true };
  const entries: Entry[] = [];
  const known = new Map<string, Observation>();
  let nextNumber = previous.nextNumber;
  const gap = previous.observedAt !== null && statusReadAt - previous.observedAt > 4_000;
  if (previous.observedAt !== null && (previous.interrupted || gap)) {
    entries.push({ number: 0, observedAt: statusReadAt, summary: '采样中断，期间的变化未知' });
  }
  for (const peer of status.peers) {
    const key = peerKey(peer);
    const last = previous.previous.get(key);
    const model = describePeer(peer, { paused: !status.network_enabled });
    const attempt = peer.last_outbound_attempt;
    const summary = [
      model.membership, model.headline,
      attempt && `${attempt.manual ? '手动' : '后台'}拨号 ${attempt.outcome} · ${attempt.endpoints.length} 条地址结果`,
      diagnosticErrorCode(peer.member_issue), diagnosticErrorCode(peer.last_error_code),
      `发出 ${model.sent} · 收到 ${model.received}`,
      model.confirmations?.label,
      `转交缺口 ${peer.history_gaps?.length ?? '未知'}`,
      `确认 ${peer.last_sync_at_ms ?? '未知'}`,
    ].filter(Boolean).join(' · ');
    const current = { number: last?.number ?? nextNumber++, summary };
    known.set(key, current);
    if (summary !== last?.summary) entries.push({ ...current, observedAt: statusReadAt });
  }
  for (const [key, item] of previous.previous) {
    if (!known.has(key)) entries.push({ number: item.number, observedAt: statusReadAt, summary: '本次读回已无此关系' });
  }
  return {
    entries: [...previous.entries, ...entries].slice(-STREAM_LIMIT),
    previous: known, observedAt: statusReadAt, nextNumber, interrupted: false,
  };
}

function Samples({ controller }: { controller: PeerController }) {
  const { status, statusReadAt, historical, copyText } = controller;
  const [snapshot, setSnapshot] = useState(emptySnapshot);
  useEffect(() => {
    setSnapshot(previous => samplePeers(previous, { status, statusReadAt, historical }));
  }, [status, statusReadAt, historical]);
  return <div className="peer-samples">
    <p>按本机读回时刻列出最近 {STREAM_LIMIT} 条变化。仅保留本页采样，间隔内的阶段可能未记录。关流或离页即清空。</p>
    <div role="log" aria-label="同步诊断流" tabIndex={0}>
      {!snapshot.entries.length && <p>暂无设备读数</p>}
      {snapshot.entries.map((entry, index) =>
        <p key={`${entry.observedAt}:${index}`}>
          <time>{new Date(entry.observedAt).toLocaleTimeString()}</time>
          {entry.number > 0 && <strong>关系 {entry.number}</strong>}
          <span>{entry.summary}</span>
        </p>)}
    </div>
    {snapshot.interrupted && <p role="status">采样中断，等待下一次有效读回。</p>}
    <BetaDiagnosticCopy label="同步变化" copyText={copyText} snapshot={() => JSON.stringify(snapshot.entries, null, 2)}/>
  </div>;
}

function initialPreference() {
  try { return { enabled: localStorage.getItem(PREFERENCE) === 'on', error: '' }; }
  catch { return { enabled: false, error: '无法读取本机偏好，诊断流暂时关闭。' }; }
}

export function PeerDiagnosticStream({ controller }: { controller: PeerController }) {
  const [{ enabled, error }, setPreference] = useState(initialPreference);
  function update(next: boolean) {
    try {
      localStorage.setItem(PREFERENCE, next ? 'on' : 'off');
      setPreference({ enabled: next, error: '' });
    } catch {
      setPreference({ enabled: next, error: '无法保存本机偏好，本次切换仅在当前页面有效。' });
    }
  }
  return <section className="peer-stream">
    <div className="peer-stream-toggle">
      <Activity size={16} aria-hidden="true"/><span>诊断流</span><small>本机 · 只记变化</small>
      <Switch aria-label="诊断流" checked={enabled} onCheckedChange={update}/>
    </div>
    {error && <p role="alert" className="text-destructive">{error}</p>}
    {enabled && controller.observing && <Samples controller={controller}/>}
  </section>;
}
