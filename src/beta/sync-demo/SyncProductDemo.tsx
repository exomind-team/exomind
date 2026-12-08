import { useMemo, useState } from 'react';
import { BetaApp } from '../BetaApp';
import { createBetaMockProfile, type BetaMockProfile } from '../dev-mock-profile';
import { MockPeerDevice, type InjectionKind, type InjectionTarget } from './mock-peers-client';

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

  const inject = (side: 'a' | 'b') => {
    const target = side === 'a' ? backends.a : backends.b;
    target.device.inject(injection.target, injection.kind);
  };

  const accept = () => {
    backends.a.device.accept();
    backends.b.device.accept();
  };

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
          <button type="button" className="btn" data-testid="demo-reset" onClick={() => setGeneration(value => value + 1)}>
            重置两端
          </button>
        </div>
      </header>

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

      <div className="sync-demo-panels">
        <Panel title="A · 台式机" testId="panel-a" backend={backends.a} />
        <Panel title="B · 平板" testId="panel-b" backend={backends.b} />
      </div>

      <footer className="sync-demo-foot">
        <p>
          边界：真实产品界面 + 真实 client 契约；只有传输与持久化是 mock。真实 TCP/TLS、丢包、打洞、休眠唤醒仍需真机。
        </p>
      </footer>
    </div>
  );
}

function Panel({ title, testId, backend }: { title: string; testId: string; backend: PanelBackend }) {
  return (
    <section className="sync-demo-panel" data-testid={testId} aria-label={title}>
      <header className="sync-demo-panel-head">{title}</header>
      <div className="sync-demo-panel-body">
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
