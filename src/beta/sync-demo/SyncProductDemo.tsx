import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BetaApp } from '../BetaApp';
import { createBetaMockProfile, type BetaMockProfile } from '../dev-mock-profile';
import { MockPeerDevice, type InjectionKind, type InjectionTarget } from './mock-peers-client';
import { GUIDE, addTrace, renderTrace, type GuideStep, type GuideStepId, type TraceEntry } from './guide';

/** Two independent in-memory ExoMind back ends, each rendering the SHIPPING
 * sync page side by side.
 *
 * What is real here: `BetaApp` (the whole product shell), `BetaPeersPage`
 * (the page users see), and the `BetaPeersClient` contract every call goes
 * through. What is mocked: only the transport and the Host's on-disk state,
 * because this runs in a browser with no Rust and no sockets.
 *
 * Contract, not fiction: the mock implements the same interface as
 * `nativeBetaPeersClient`, and `tests/unit/beta/sync-mock-contract.test.ts`
 * asserts both clients expose identical method names and argument shapes. If
 * the real client grows or changes a method, that test fails until the mock
 * and the page agree. */

const DEVICE_A = '00000000-0000-4000-8000-00000000000a';
const DEVICE_B = '00000000-0000-4000-8000-00000000000b';
/** Default split: a wide panel next to a narrow one, which is the point —
 * both a desktop-shaped and a compact-shaped view are on screen at once. */
const DEFAULT_SPLIT = 2 / 3;

interface PanelBackend {
  profile: BetaMockProfile;
  device: MockPeerDevice;
}

function buildBackends(): { a: PanelBackend; b: PanelBackend } {
  const backendA = new MockPeerDevice({
    self: { id: DEVICE_A, alias: '台式机', fingerprint: '', addresses: ['10.0.0.10:43344'] },
    peer: { id: DEVICE_B, alias: '平板', fingerprint: '', addresses: ['10.0.0.11:43344'] },
  });
  const backendB = new MockPeerDevice({
    self: { id: DEVICE_B, alias: '平板', fingerprint: '', addresses: ['10.0.0.11:43344'] },
    peer: { id: DEVICE_A, alias: '台式机', fingerprint: '', addresses: ['10.0.0.10:43344'] },
  });
  // Mirror a join onto the other panel, matching the Host writing a member
  // row on the issuer too.
  backendA.link(backendB);
  backendB.link(backendA);
  // The page rejects a status read whose device/runtime ids differ from the
  // ones BetaApp bootstrapped. Create the profile first, then bind its ids to
  // the mock so `status()` echoes them.
  const profileA = createBetaMockProfile({ peers: backendA.client() });
  const profileB = createBetaMockProfile({ peers: backendB.client() });
  backendA.bindIdentity({ deviceId: profileA.deviceId, runtimeId: profileA.runtimeId, profileId: profileA.profileId });
  backendB.bindIdentity({ deviceId: profileB.deviceId, runtimeId: profileB.runtimeId, profileId: profileB.profileId });
  return { a: { profile: profileA, device: backendA }, b: { profile: profileB, device: backendB } };
}

export function SyncProductDemo() {
  const [generation, setGeneration] = useState(0);
  const [injection, setInjection] = useState<{ target: InjectionTarget; kind: InjectionKind }>({
    target: 'join', kind: 'unreachable',
  });
  const backends = useMemo(() => buildBackends(), [generation]);
  const [split, setSplit] = useState(DEFAULT_SPLIT);
  const [trace, setTrace] = useState<TraceEntry[]>([]);
  const [step, setStep] = useState<GuideStepId>(GUIDE[0].id);
  const [copyState, setCopyState] = useState<'idle' | 'ok' | 'failed'>('idle');
  const [copyError, setCopyError] = useState('');
  const panelsRef = useRef<HTMLDivElement | null>(null);
  const dragging = useRef(false);
  const announced = useRef(false);

  const record = useCallback((entry: Omit<TraceEntry, 'at'>) => {
    setTrace(current => addTrace(current, { ...entry, at: Date.now() }));
  }, []);

  useEffect(() => {
    // StrictMode runs effects twice in development; a log that says "loaded"
    // twice would look like two sessions to whoever reads it.
    if (announced.current) return;
    announced.current = true;
    record({ side: 'demo', step: 'note', outcome: 'ok', detail: '演示已加载，两端各自启动内存后端' });
  }, [record]);

  const inject = (side: 'a' | 'b') => {
    const target = side === 'a' ? backends.a : backends.b;
    target.device.inject(injection.target, injection.kind);
    record({ side, step: 'inject', outcome: 'start', detail: `注入 ${injection.target}/${injection.kind}` });
  };
  const accept = () => {
    backends.a.device.accept();
    backends.b.device.accept();
    record({ side: 'both' as 'a', step: 'approve', outcome: 'ok', detail: '右侧接受左侧的配对：两端成员资格置为就绪' });
  };
  const reset = () => {
    setGeneration(value => value + 1);
    setTrace([]);
    setStep(GUIDE[0].id);
    setCopyState('idle');
  };

  // --- splitter -----------------------------------------------------------
  // The drag is pointer-based so mouse, pen and touch share one path (P07).
  // Keyboard users get the same range through the arrow keys on the handle.
  const applyClientX = (clientX: number) => {
    const host = panelsRef.current;
    if (!host) return;
    const bounds = host.getBoundingClientRect();
    if (bounds.width <= 0) return;
    const ratio = (clientX - bounds.left) / bounds.width;
    // Keep both sides usable: a 0-width panel would "present" a view that
    // cannot be operated, which defeats the purpose of showing two.
    setSplit(Math.min(0.85, Math.max(0.15, ratio)));
  };
  useEffect(() => {
    const move = (event: PointerEvent) => { if (dragging.current) applyClientX(event.clientX); };
    const up = () => { dragging.current = false; };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
    return () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
    };
  }, []);

  const copyTrace = async () => {
    setCopyError('');
    const text = renderTrace(trace, {
      当前步骤: step,
      分栏: `${Math.round(split * 100)}:${Math.round((1 - split) * 100)}`,
      注入设置: `${injection.target}/${injection.kind}`,
      版本: 'sync-demo',
    });
    try {
      await navigator.clipboard.writeText(text);
      setCopyState('ok');
    } catch (failure) {
      setCopyState('failed');
      setCopyError(failure instanceof Error && failure.message ? failure.message : '剪贴板不可用');
    }
  };

  const currentIndex = GUIDE.findIndex(item => item.id === step);
  const current = GUIDE[currentIndex] ?? GUIDE[0];

  return (
    <div className="sync-demo">
      <header className="sync-demo-head">
        <div>
          <h1>外心同步 · 真实界面双屏</h1>
          <p className="sync-demo-sub">
            左右各是一份完整的外心应用，各自跑独立的内存后端，渲染的是产品里的「设备同步」页本身。
            只有传输层与 Host 磁盘状态是 mock；页面的每个按钮、每段文案都来自生产代码。
          </p>
        </div>
        <div className="sync-demo-head-actions">
          <button type="button" className="btn" data-testid="demo-reset" onClick={reset}>重置两端</button>
        </div>
      </header>

      <section className="sync-demo-guide" aria-label="操作引导">
        <div className="sync-demo-guide-head">
          <h2>操作顺序</h2>
          <span className="sync-demo-guide-count">{currentIndex + 1}/{GUIDE.length}</span>
        </div>
        <p className="sync-demo-guide-now">
          <strong>{current.title}</strong>
          <span className="sync-demo-guide-panel">{panelLabel(current.panel)}</span>
        </p>
        <p className="sync-demo-guide-line"><span className="sync-demo-guide-key">做什么</span>{current.doing}</p>
        <p className="sync-demo-guide-line"><span className="sync-demo-guide-key">应看到</span>{current.expect}</p>
        <div className="sync-demo-guide-actions">
          <button type="button" className="btn" data-testid="guide-prev" disabled={currentIndex === 0}
            onClick={() => setStep(GUIDE[Math.max(0, currentIndex - 1)].id)}>上一步</button>
          <button type="button" className="btn" data-testid="guide-next" disabled={currentIndex >= GUIDE.length - 1}
            onClick={() => setStep(GUIDE[Math.min(GUIDE.length - 1, currentIndex + 1)].id)}>下一步</button>
          <button type="button" className="btn btn-quiet" data-testid="guide-done"
            onClick={() => {
              record({ side: 'demo', step, outcome: 'ok', detail: `人工标记第 ${currentIndex + 1} 步完成` });
              if (currentIndex < GUIDE.length - 1) setStep(GUIDE[currentIndex + 1].id);
            }}>这一步完成了</button>
        </div>
        <ol className="sync-demo-guide-steps" aria-label="全部步骤">
          {GUIDE.map((item, index) => <li key={item.id}
            className={item.id === step ? 'is-current' : index < currentIndex ? 'is-done' : undefined}>
            <button type="button" onClick={() => setStep(item.id)}>{index + 1}. {item.title}</button>
          </li>)}
        </ol>
      </section>

      <section className="sync-demo-inject" aria-label="失败注入">
        <h2>失败注入（只影响传输层）</h2>
        <label>
          挂到
          <select value={injection.target} data-testid="inject-target"
            onChange={event => setInjection(value => ({ ...value, target: event.target.value as InjectionTarget }))}>
            <option value="scan">扫描</option>
            <option value="join">加入/配对</option>
            <option value="sync">同步</option>
          </select>
        </label>
        <label>
          失败类别
          <select value={injection.kind} data-testid="inject-failure"
            onChange={event => setInjection(value => ({ ...value, kind: event.target.value as InjectionKind }))}>
            <option value="unreachable">无法连接</option>
            <option value="timeout">连接超时</option>
            <option value="identity_mismatch">身份指纹不匹配</option>
            <option value="disconnected">中途断开</option>
          </select>
        </label>
        <button type="button" className="btn" data-testid="inject-a" onClick={() => inject('a')}>注入到左侧下一次操作</button>
        <button type="button" className="btn" data-testid="inject-b" onClick={() => inject('b')}>注入到右侧下一次操作</button>
        <button type="button" className="btn btn-quiet" data-testid="accept-b" onClick={accept}>右侧接受左侧的配对</button>
      </section>

      <div className="sync-demo-split" style={{ ['--split' as string]: `${split * 100}%` }}>
        <div className="sync-demo-panels" ref={panelsRef}
          style={{ gridTemplateColumns: `minmax(0, ${split}fr) minmax(0, ${1 - split}fr)` }}>
          <Panel title="A · 台式机" testId="panel-a" backend={backends.a} wide />
          <Panel title="B · 平板" testId="panel-b" backend={backends.b} />
        </div>
        <div className="sync-demo-gutter" role="separator" aria-orientation="vertical"
          aria-label="调整左右宽度" aria-valuemin={15} aria-valuemax={85}
          aria-valuenow={Math.round(split * 100)}
          tabIndex={0}
          data-testid="panel-splitter"
          onPointerDown={event => { dragging.current = true; event.currentTarget.setPointerCapture?.(event.pointerId); }}
          onDoubleClick={() => setSplit(DEFAULT_SPLIT)}
          onKeyDown={event => {
            // Keyboard equivalence: same range as the drag, stated steps so
            // the result is predictable (P07).
            const step = event.shiftKey ? 0.10 : 0.02;
            if (event.key === 'ArrowLeft') { setSplit(value => Math.max(0.15, value - step)); event.preventDefault(); }
            else if (event.key === 'ArrowRight') { setSplit(value => Math.min(0.85, value + step)); event.preventDefault(); }
            else if (event.key === 'Home') { setSplit(0.15); event.preventDefault(); }
            else if (event.key === 'End') { setSplit(0.85); event.preventDefault(); }
            else if (event.key === 'Enter' || event.key === ' ') { setSplit(DEFAULT_SPLIT); event.preventDefault(); }
          }} />
      </div>

      <section className="sync-demo-trace" aria-label="操作记录">
        <div className="sync-demo-trace-head">
          <h2>操作记录（{trace.length}）</h2>
          <div className="sync-demo-trace-actions">
            <button type="button" className="btn" data-testid="trace-copy" onClick={() => void copyTrace()}>
              {copyState === 'ok' ? '已复制' : '复制可追溯日志'}
            </button>
            <button type="button" className="btn btn-quiet" data-testid="trace-clear" onClick={() => { setTrace([]); setCopyState('idle'); }}>清空</button>
          </div>
        </div>
        <p className="sync-demo-trace-note">
          复制前会去掉完整设备标识与地址主机，只保留端口；不含邀请正文、密钥或任何档案内容。
        </p>
        {copyState === 'failed' && <p role="alert" className="sync-demo-trace-error">复制失败：{copyError}。可在下方手动选择文本复制。</p>}
        <ol className="sync-demo-trace-list" aria-label="操作记录条目">
          {trace.length === 0
            ? <li className="sync-demo-trace-empty">还没有记录；按上面的顺序操作会自动记下来。</li>
            : trace.slice(-40).map((entry, index) => <li key={`${entry.at}-${index}`}>
              <span className="sync-demo-trace-time">{new Date(entry.at).toLocaleTimeString()}</span>
              <span className="sync-demo-trace-side">{entry.side}</span>
              <span className="sync-demo-trace-step">{entry.step}</span>
              <span className={`sync-demo-trace-outcome is-${entry.outcome}`}>{entry.outcome}</span>
              <span className="sync-demo-trace-detail">{entry.detail}</span>
            </li>)}
        </ol>
      </section>

      <footer className="sync-demo-foot">
        <p>
          边界：真实产品界面 + 真实 client 契约；只有传输与持久化是 mock。真实 TCP/TLS、丢包、打洞、休眠唤醒仍需真机。
        </p>
      </footer>
    </div>
  );
}

function panelLabel(panel: GuideStep['panel']): string {
  return panel === 'a' ? '左侧 · 台式机' : panel === 'b' ? '右侧 · 平板' : '两端';
}

function Panel({ title, testId, backend, wide }: {
  title: string; testId: string; backend: PanelBackend; wide?: boolean;
}) {
  return (
    <section className={`sync-demo-panel${wide ? ' is-wide' : ''}`} data-testid={testId} aria-label={title}>
      <header className="sync-demo-panel-head">{title}</header>
      <div className="sync-demo-panel-body" tabIndex={0} role="group" aria-label={`${title} 应用区域`}>
        <BetaApp
          key={backend.profile.instanceId}
          client={backend.profile.client}
          sourceStore={backend.profile.sourceStore}
          intentJournal={backend.profile.intentJournal}
          peers={backend.profile.peers}
          handoffs={backend.profile.handoffs}
          shareHandoffs={backend.profile.shareHandoffs}
        />
      </div>
    </section>
  );
}
