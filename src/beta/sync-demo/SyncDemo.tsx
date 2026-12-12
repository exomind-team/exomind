import { useCallback, useMemo, useState } from 'react';
import {
  ADDRESS_SOURCE_LABEL,
  FAILURE_LABEL,
  MockPeersFederation,
  PHASE_LABEL,
  SYNC_PHASES,
  type CandidateAddress,
  type DeviceId,
  type DeviceView,
  type FailureCode,
  type PeerView,
  type PhaseEntry,
} from './federation';

/** Two devices in one page. Every action is a button; nothing is a mock
 * animation pretending to be progress. State lives in memory and resets on
 * reload, which is stated in the header. */
const DEVICE_A = '00000000-0000-4000-8000-00000000000a';
const DEVICE_B = '00000000-0000-4000-8000-00000000000b';

const STATUS_LABEL: Record<PhaseEntry['status'], string> = {
  not_started: '未开始',
  running: '进行中',
  ok: '成功',
  failed: '失败',
  skipped: '不适用',
};

const MEMBER_STATE_LABEL: Record<PeerView['member_state'], string> = {
  prospective: '已发现·未配对',
  pending: '待确认',
  ready: '已配对',
  revoked: '已撤销·记录仍在',
};

const MEMBER_STATE_TONE: Record<PeerView['member_state'], string> = {
  prospective: 'tone-neutral',
  pending: 'tone-warn',
  ready: 'tone-ok',
  revoked: 'tone-bad',
};

function freshFederation(): MockPeersFederation {
  const federation = new MockPeersFederation();
  federation.addDevice(DEVICE_A, '台式机', ['10.0.0.10:43344']);
  federation.addDevice(DEVICE_B, '平板', ['10.0.0.11:43344']);
  return federation;
}

export function SyncDemo() {
  const [federation, setFederation] = useState(freshFederation);
  const [revision, setRevision] = useState(0);
  const [selected, setSelected] = useState<{ device: DeviceId; peer: DeviceId } | null>(null);
  const [injection, setInjection] = useState<{ appliesTo: 'discover' | 'pair' | 'accept' | 'sync'; failure: FailureCode }>({
    appliesTo: 'pair', failure: 'unreachable',
  });
  const [notice, setNotice] = useState<{ tone: 'ok' | 'bad'; text: string } | null>(null);
  const [draft, setDraft] = useState('');
  const refresh = useCallback(() => setRevision(value => value + 1), []);

  // Every mutation goes through this so the view cannot lag behind the model.
  const act = useCallback((action: () => void, label?: string) => {
    try {
      action();
      refresh();
      if (label) setNotice({ tone: 'ok', text: label });
      return true;
    } catch (error) {
      refresh();
      setNotice({ tone: 'bad', text: error instanceof Error ? error.message : String(error) });
      return false;
    }
  }, [refresh]);

  const reset = useCallback(() => {
    const next = freshFederation();
    setFederation(next);
    setSelected(null);
    setNotice(null);
    setDraft('');
    setRevision(value => value + 1);
  }, []);

  const views = useMemo(() => ({
    a: federation.view(DEVICE_A),
    b: federation.view(DEVICE_B),
  }), [federation, revision]);

  const peerOf = (view: DeviceView, peerId: DeviceId): PeerView | null =>
    view.members.find(member => member.device_id === peerId) ?? null;

  return (
    <div className="sync-demo">
      <header className="sync-demo-head">
        <div>
          <h1>外心同步交互 demo</h1>
          <p className="sync-demo-sub">
            两台设备在同一个页面里跑。数据全在内存，刷新即重置。这是<b>交互与契约 demo</b>，不证明真实网络。
          </p>
        </div>
        <button type="button" className="btn" onClick={reset} data-testid="demo-reset">重置</button>
      </header>

      {notice && (
        <p role={notice.tone === 'bad' ? 'alert' : 'status'} data-testid="demo-notice"
          className={`sync-demo-notice ${notice.tone === 'bad' ? 'tone-bad' : 'tone-ok'}`}>
          {notice.text}
        </p>
      )}

      <section className="sync-demo-steps" aria-label="演示步骤">
        <h2>演示脚本 D1–D7</h2>
        <ol>
          <li><b>D1</b> 打开即见两台设备，下面每台都有自己的状态。</li>
          <li><b>D2</b> 点「发现」→ 两端出现对方。</li>
          <li><b>D3</b> 点 A 的「发起配对」→ B 出现「待确认」。</li>
          <li><b>D4</b> 点 B 的「接受配对」→ 两端到「已配对」，记录尚未同步，展开可见阶段时间线。</li>
          <li><b>D5</b> 在 A 里写一条记录点「发送」→ B 的同步阶段显示收到了什么。</li>
          <li><b>D6</b> 点「删除配对」→ 两端消失，可重新走 D2–D4。<b>「撤销」保留记录</b>，与删除配对的范围不同。</li>
          <li><b>D7</b> 配对到「待确认」时点「取消配对」→ 不阻塞下一次配对。</li>
        </ol>
      </section>

      <section className="sync-demo-inject" aria-label="失败注入">
        <h2>失败注入</h2>
        <label>
          挂到
          <select value={injection.appliesTo} data-testid="inject-target"
            onChange={event => setInjection(value => ({ ...value, appliesTo: event.target.value as typeof value.appliesTo }))}>
            <option value="discover">发现</option>
            <option value="pair">配对</option>
            <option value="accept">接受</option>
            <option value="sync">同步</option>
          </select>
        </label>
        <label>
          失败类别
          <select value={injection.failure} data-testid="inject-failure"
            onChange={event => setInjection(value => ({ ...value, failure: event.target.value as FailureCode }))}>
            {(Object.keys(FAILURE_LABEL) as FailureCode[]).map(code => (
              <option key={code} value={code}>{FAILURE_LABEL[code]}</option>
            ))}
          </select>
        </label>
        <button type="button" className="btn" data-testid="inject-apply"
          onClick={() => act(() => federation.inject({ appliesTo: injection.appliesTo, failure: injection.failure }), '已排队一次失败注入（下一次对应操作）')}>
          注入下一次
        </button>
        <button type="button" className="btn btn-quiet" data-testid="inject-clear"
          onClick={() => act(() => federation.clearInjections(), '已清除全部注入')}>清除注入</button>
      </section>

      <div className="sync-demo-grid">
        <DevicePanel
          title="A · 台式机" testId="device-a" view={views.a} selfId={DEVICE_A}
          peer={peerOf(views.a, DEVICE_B)} selected={selected?.device === DEVICE_A}
          onSelect={() => setSelected({ device: DEVICE_A, peer: DEVICE_B })}
          draft={draft} setDraft={setDraft}
          actions={{
            discover: () => act(() => federation.discover(DEVICE_A, DEVICE_B), 'A 已发起发现'),
            pair: () => act(() => federation.pair(DEVICE_A, DEVICE_B), 'A 已发起配对，等待 B 接受'),
            accept: null,
            cancel: () => act(() => federation.cancelPending(DEVICE_A, DEVICE_B), 'A 已取消配对'),
            revoke: () => act(() => federation.revoke(DEVICE_A, DEVICE_B), 'A 已撤销（记录保留）'),
            remove: () => act(() => federation.deleteMember(DEVICE_A, DEVICE_B), 'A 已删除配对记录'),
            send: () => act(() => {
              const result = federation.publish(DEVICE_A, DEVICE_B, draft || '一条来自 A 的记录');
              if (!result.ok) throw new Error(`同步失败：${result.failure ? FAILURE_LABEL[result.failure] : '未知'}`);
              setDraft('');
            }, 'A 已发送一条记录'),
            probe: (address: string) => act(() => {
              const result = federation.probe(DEVICE_A, DEVICE_B, address);
              if (!result.ok) throw new Error(`探测失败：${result.failure ? FAILURE_LABEL[result.failure] : '未知'}`);
            }, '探测完成'),
          }}
        />
        <DevicePanel
          title="B · 平板" testId="device-b" view={views.b} selfId={DEVICE_B}
          peer={peerOf(views.b, DEVICE_A)} selected={selected?.device === DEVICE_B}
          onSelect={() => setSelected({ device: DEVICE_B, peer: DEVICE_A })}
          draft="" setDraft={() => {}}
          actions={{
            discover: () => act(() => federation.discover(DEVICE_B, DEVICE_A), 'B 已发起发现'),
            pair: () => act(() => federation.pair(DEVICE_B, DEVICE_A), 'B 已发起配对'),
            accept: () => act(() => {
              federation.accept(DEVICE_A, DEVICE_B);
              const member = federation.view(DEVICE_B).members.find(row => row.device_id === DEVICE_A);
              if (member?.member_state !== 'ready') throw new Error('配对尚未接受，请查看本次失败阶段');
            }, 'B 已接受配对，尚待首次同步'),
            cancel: () => act(() => federation.cancelPending(DEVICE_B, DEVICE_A), 'B 已取消配对'),
            revoke: () => act(() => federation.revoke(DEVICE_B, DEVICE_A), 'B 已撤销（记录保留）'),
            remove: () => act(() => federation.deleteMember(DEVICE_B, DEVICE_A), 'B 已删除配对记录'),
            send: null,
            probe: (address: string) => act(() => {
              const result = federation.probe(DEVICE_B, DEVICE_A, address);
              if (!result.ok) throw new Error(`探测失败：${result.failure ? FAILURE_LABEL[result.failure] : '未知'}`);
            }, '探测完成'),
          }}
        />
      </div>

      {selected && (
        <DetailPanel
          view={selected.device === DEVICE_A ? views.a : views.b}
          peer={peerOf(selected.device === DEVICE_A ? views.a : views.b, selected.peer)}
          onClose={() => setSelected(null)}
        />
      )}

      <footer className="sync-demo-foot">
        <p>
          边界：本页只演示<b>契约与交互</b>。真实 TCP/TLS、丢包、RTT、打洞、休眠唤醒需要真机。
          Mock 只在 demo 与测试路径，不进入生产。
        </p>
      </footer>
    </div>
  );
}

type Actions = {
  discover: () => void;
  pair: () => void;
  accept: (() => void) | null;
  cancel: () => void;
  revoke: () => void;
  remove: () => void;
  send: (() => void) | null;
  probe: (address: string) => void;
};

function DevicePanel({ title, testId, view, peer, selected, onSelect, draft, setDraft, actions }: {
  title: string; testId: string; view: DeviceView; selfId: DeviceId;
  peer: PeerView | null; selected: boolean; onSelect: () => void;
  draft: string; setDraft: (value: string) => void; actions: Actions;
}) {
  const state = peer?.member_state ?? null;
  // "Pair" stays clickable even when a record blocks it: the user must be able
  // to click and read WHY it cannot proceed, not stare at a greyed button.
  // Per the UI spec, a control only gets disabled when the reason is already
  // visible next to it; here the reason is produced by the attempt itself.
  const blockedReason = !peer
    ? '尚未发现对端：请先点「发现」'
    : state === 'revoked'
      ? '存在已撤销的成员记录：撤销只停同步、不删记录，请先「删除配对」'
      : state === 'pending'
        ? '已有待确认的配对：请先「取消配对」或等待对方接受'
        : state === 'ready'
          ? '已经配对成功，无需重复配对'
          : null;
  const canCancel = state === 'pending';
  const canAccept = state === 'pending';
  const canSync = state === 'ready';
  const canRemove = !!peer;
  return (
    <section className="sync-demo-device" data-testid={testId} aria-label={title}>
      <header className="sync-demo-device-head">
        <h2>{title}</h2>
        <code className="sync-demo-addr">{view.addresses[0]}</code>
      </header>

      <div className="sync-demo-device-body">
        {!peer && (
          <p className="sync-demo-empty" data-testid={`${testId}-empty`}>
            尚未发现任何对端。点「发现」开始。
          </p>
        )}

        {peer && (
          <button type="button" className={`sync-demo-peer ${MEMBER_STATE_TONE[peer.member_state]} ${selected ? 'is-selected' : ''}`}
            data-testid={`${testId}-peer`} onClick={onSelect} aria-pressed={selected}>
            <span className="sync-demo-peer-name">{peer.effective_alias}</span>
            <span className="sync-demo-peer-state" data-testid={`${testId}-peer-state`}>
              {MEMBER_STATE_LABEL[peer.member_state]}
            </span>
            <span className="sync-demo-peer-sync">
              {peer.last_sync_at_ms ? `上次同步 ${new Date(peer.last_sync_at_ms).toLocaleTimeString()}` : '尚未同步'}
            </span>
          </button>
        )}

        <div className="sync-demo-actions">
          <button type="button" className="btn" data-testid={`${testId}-discover`} onClick={actions.discover}>
            发现
          </button>
          <button type="button" className="btn" data-testid={`${testId}-pair`} onClick={actions.pair}
            title={blockedReason ?? '发起配对'}>
            发起配对
          </button>
          {blockedReason && (
            <p className="sync-demo-blocked" data-testid={`${testId}-pair-reason`} role="note">{blockedReason}</p>
          )}
          {actions.accept && (
            <button type="button" className="btn btn-primary" data-testid={`${testId}-accept`} onClick={actions.accept}
              disabled={!canAccept} title={canAccept ? '接受对方配对' : '没有待确认的配对'}>
              接受配对
            </button>
          )}
          <button type="button" className="btn" data-testid={`${testId}-cancel`} onClick={actions.cancel}
            disabled={!canCancel} title={canCancel ? '取消这次半途配对' : '只有待确认状态可以取消'}>
            取消配对
          </button>
          <button type="button" className="btn btn-quiet" data-testid={`${testId}-revoke`} onClick={actions.revoke}
            disabled={!peer || state === 'revoked'} title={!peer ? '没有可撤销的配对' : state === 'revoked' ? '已经撤销' : '停止同步，但保留记录'}>
            撤销（保留记录）
          </button>
          <button type="button" className="btn btn-danger" data-testid={`${testId}-remove`} onClick={actions.remove}
            disabled={!canRemove} title={canRemove ? '真正删除记录，之后可以重新配对' : '没有记录可删'}>
            删除配对
          </button>
        </div>

        {actions.send && (
          <div className="sync-demo-compose">
            <input value={draft} onChange={event => setDraft(event.target.value)}
              placeholder="写一条记录，例如：下午三点开会" data-testid={`${testId}-draft`} aria-label="记录内容" />
            <button type="button" className="btn btn-primary" data-testid={`${testId}-send`} onClick={actions.send}
              disabled={!canSync} title={canSync ? '发送并同步到对端' : '成员资格就绪后才能同步'}>
              发送
            </button>
          </div>
        )}

        {peer && <PhaseTimeline phases={peer.phases} testId={`${testId}-timeline`} />}
        {peer && peer.addresses.length > 0 && (
          <AddressTable addresses={peer.addresses} onProbe={actions.probe} testId={`${testId}-addresses`} />
        )}
      </div>
    </section>
  );
}

function PhaseTimeline({ phases, testId }: { phases: PhaseEntry[]; testId: string }) {
  return (
    <ol className="sync-demo-timeline" data-testid={testId} aria-label="阶段时间线">
      {SYNC_PHASES.map(phase => {
        const entry = phases.find(item => item.phase === phase);
        if (!entry) return null;
        return (
          <li key={phase} className={`sync-demo-phase ${statusTone(entry)}`} data-testid={`${testId}-${phase}`}>
            <span className="sync-demo-phase-name">{PHASE_LABEL[phase]}</span>
            <span className="sync-demo-phase-status">{STATUS_LABEL[entry.status]}</span>
            <span className="sync-demo-phase-detail">{entry.detail}</span>
            <span className="sync-demo-phase-time">{entry.at ? new Date(entry.at).toLocaleTimeString() : '—'}</span>
          </li>
        );
      })}
    </ol>
  );
}

function AddressTable({ addresses, onProbe, testId }: {
  addresses: CandidateAddress[]; onProbe: (address: string) => void; testId: string;
}) {
  return (
    <table className="sync-demo-addresses" data-testid={testId}>
      <caption>候选地址（每条可单独探测）</caption>
      <thead>
        <tr><th scope="col">地址</th><th scope="col">来源</th><th scope="col">上次探测</th><th scope="col">操作</th></tr>
      </thead>
      <tbody>
        {addresses.map(address => (
          <tr key={address.address} data-testid={`${testId}-${address.address}`}>
            <td><code>{address.address}</code></td>
            <td>{ADDRESS_SOURCE_LABEL[address.source]}</td>
            <td>
              {address.lastProbe
                ? address.lastProbe.ok
                  ? `成功 ${new Date(address.lastProbe.at).toLocaleTimeString()}`
                  : `失败（${address.lastProbe.failure ? FAILURE_LABEL[address.lastProbe.failure] : '未知'}）${new Date(address.lastProbe.at).toLocaleTimeString()}`
                : '未探测'}
            </td>
            <td>
              <button type="button" className="btn btn-small" onClick={() => onProbe(address.address)}
                data-testid={`${testId}-probe-${address.address}`}>探测</button>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function DetailPanel({ view, peer, onClose }: { view: DeviceView; peer: PeerView | null; onClose: () => void }) {
  return (
    <section className="sync-demo-detail" aria-label="设备详情" data-testid="demo-detail">
      <header>
        <h2>{view.alias} 的对端详情</h2>
        <button type="button" className="btn btn-small" onClick={onClose}>关闭</button>
      </header>
      {!peer
        ? <p className="sync-demo-empty">该设备当前没有对端记录。</p>
        : <PhaseTimeline phases={peer.phases} testId="demo-detail-timeline" />}
    </section>
  );
}

function statusTone(entry: PhaseEntry): string {
  if (entry.status === 'ok') return 'tone-ok';
  if (entry.status === 'failed') return 'tone-bad';
  if (entry.status === 'running') return 'tone-warn';
  if (entry.status === 'skipped') return 'tone-neutral';
  return 'tone-quiet';
}
