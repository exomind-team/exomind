import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { getBetaConfirmations, subscribeBetaDisplayPreference } from './preferences';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import type { BetaClient, BetaDelivery, BetaEvent } from './client';
import type { BetaTimelineItem } from './timeblocks-types';

type Check = { report?: BetaDelivery; checking: boolean; failed: boolean; observed?: number };

function checkReport(report: BetaDelivery, profile: string, device: string, runtime: string, ids: string[]) {
  if (report.profile_id !== profile || report.device_id !== device || report.runtime_id !== runtime
      || !Array.isArray(report.targets) || !Array.isArray(report.pending)) return false;
  const all = [...report.targets, ...report.pending];
  const targets = new Set(report.targets);
  return all.length <= 256 && all.every(id => typeof id === 'string' && id && id !== device)
    && new Set(all).size === all.length && report.confirmed && typeof report.confirmed === 'object'
    && !Array.isArray(report.confirmed) && Object.entries(report.confirmed).every(([id, receivers]) =>
      ids.includes(id) && Array.isArray(receivers) && new Set(receivers).size === receivers.length
      && receivers.every(receiver => targets.has(receiver)));
}

export function useEventDelivery(client: BetaClient, profile: string, device: string, runtime: string,
  items: BetaTimelineItem[], pageActive: boolean) {
  const enabled = useSyncExternalStore(subscribeBetaDisplayPreference, getBetaConfirmations, () => true);
  const active = pageActive && enabled;
  const [selected, select] = useState<string>();
  const [revision, refresh] = useState(0);
  const ids = items.filter(item => item.kind === 'capture').slice(0, 100).map(item => item.record.event_id);
  if (selected && !ids.includes(selected)) ids.splice(99, 1, selected);
  const key = ids.join(',');
  const scope = useMemo(() => ({ client, profile, device, runtime }), [client, profile, device, runtime]);
  const [state, setState] = useState<Check & { scope: typeof scope; key: string }>();
  const read = client.delivery;
  useEffect(() => {
    if (!active || !read || !key || !runtime) return;
    let current = true;
    let retry: ReturnType<typeof setTimeout>;
    let deadline: ReturnType<typeof setTimeout>;
    const requested = key.split(',');
    async function fetchReport(attempt: number) {
      if (!current) return;
      if (attempt === 0) setState({ scope, key, checking: true, failed: false });
      function fail() {
        if (!current) return;
        current = false;
        setState({ scope, key, checking: false, failed: true });
      }
      deadline = setTimeout(fail, 10000);
      try {
        const report = await read!(profile, requested);
        if (!current) return;
        if (!checkReport(report, profile, device, runtime, requested)) return fail();
        setState({ scope, key, report, observed: Date.now(), checking: false, failed: false });
        const latest = requested[0];
        if (attempt < 2 && report.confirmed[latest]?.length < report.targets.length) {
          retry = setTimeout(() => void fetchReport(attempt + 1), attempt === 0 ? 1500 : 5000);
        }
      } catch {
        fail();
      } finally {
        clearTimeout(deadline);
      }
    }
    void fetchReport(0);
    return () => { current = false; clearTimeout(retry); clearTimeout(deadline); };
  }, [active, read, key, scope, device, profile, runtime, revision]);
  useEffect(() => { if (!active) select(undefined); }, [active, scope]);
  const snapshot = state?.scope === scope && state.key === key ? state : undefined;
  const selectedItem = items.find(item => item.record.event_id === selected);
  return {
    selected: selectedItem?.kind === 'capture' ? selectedItem.record : undefined,
    snapshot, close: () => select(undefined), refresh: () => refresh(value => value + 1),
    button(record: BetaEvent) {
      if (!read || !runtime || !active) return null;
      const report = snapshot?.report;
      const receivers = report?.confirmed[record.event_id];
      const peers = report?.targets.filter(id => id !== record.device_id) ?? [];
      const count = peers.filter(id => receivers?.includes(id)).length;
      if (!count) return null;
      const label = `已确认 ${count} 台`;
      return <button type="button" className="beta-event-delivery" aria-label={`核对同步 · ${label}`}
        onClick={() => { select(record.event_id); if (snapshot && !snapshot.checking) refresh(value => value + 1); }}>
        {label}
      </button>;
    },
  };
}

export function DeliveryDetails({ record, snapshot, deviceLabel, close, refresh, openSync }: {
  record: BetaEvent; snapshot?: Check; deviceLabel: (id: string) => string;
  close: () => void; refresh: () => void; openSync: () => void;
}) {
  const report = snapshot?.report;
  const confirmed = report?.confirmed[record.event_id];
  const targets = [...(report?.targets ?? []), ...(report?.pending ?? [])].filter(id => id !== record.device_id);
  return <Dialog open onOpenChange={open => { if (!open) close(); }}>
    <DialogContent>
      <DialogHeader><DialogTitle>这条记录的同步情况</DialogTitle>
        <DialogDescription>已存本机 · 来源 {deviceLabel(record.device_id)}。设备确认仅覆盖记录，无法据此判断是否已读。</DialogDescription>
      </DialogHeader>
      {snapshot?.failed ? <p role="alert">回执暂时无法核对，记录仍在本机。</p>
        : !report ? <p role="status">正在核对来源和设备回执…</p> : <>
          {snapshot.observed && <p className="text-xs text-secondary">本机核对于 {new Date(snapshot.observed).toLocaleString()}</p>}
          {!targets.length && <p>没有其他待核对的设备。</p>}
          <ul className="space-y-2">{targets.map(id => <li className="flex justify-between gap-2" key={id}>
            <span className="break-all">{deviceLabel(id)}</span>
            <strong className="shrink-0">{report.pending.includes(id) ? '配对未完成' :
              !confirmed ? '来源位置未知' : confirmed.includes(id) ? '已确认' : '待确认'}</strong>
          </li>)}</ul>
          {!!record.originals?.length && <p>含 {record.originals.length} 个原件，未核实对端原件是否齐全。</p>}
        </>}
      <div className="flex gap-2"><Button variant="outline" onClick={refresh} disabled={snapshot?.checking}>重新核对</Button>
        <Button onClick={() => { close(); openSync(); }}>查看设备同步</Button></div>
    </DialogContent>
  </Dialog>;
}
