# 纯 Web 同步 demo：交付计划

2026-12-09。用户目标：**明早要有能跑、能人工实测的纯 Web demo**。

本文是给开发线程的执行计划。设计依据见：

- [只认地址不认传输](2026-12-09-beta-address-not-transport.md) — 地址层、配对删除、地址中继、Web TDD
- [设备同步页重造](2026-12-09-beta-sync-ui-rebuild.md) — 界面规格

## 交付物

**一个纯 Web 页面，浏览器打开就能人工实测同步交互**，不依赖真实网络、不依赖 Rust 编译、不依赖真机。

| 项 | 要求 |
|---|---|
| 入口 | 一个可直达的 URL（dev server 或静态页） |
| 内容 | 双端（A / B）同屏，或可切换，各自渲染完整同步页 |
| 交互 | 发现、配对、删除、取消半途、同步、失败注入**全部可点** |
| 数据 | 内存 mock，刷新即重置；不写真实档案 |
| 状态 | 每个阶段可见，失败挂具体阶段 |

## 必须能演示的七件事

按用户实测顺序排列，**每条都要能在浏览器里点出来**：

| # | 演示动作 | 期望看到 |
|---|---|---|
| D1 | 打开页面 | 两台设备，状态清晰，非颜色单通道 |
| D2 | 一键发现 | A 与 B 互相出现，显示发现来源与时间 |
| D3 | A 发起配对 | B 出现待确认；A 显示进行中阶段 |
| D4 | B 接受 | 两端 `membership` 到 ready，出现同步阶段时间线 |
| D5 | A 写一条记录 | 同步后 B 能读到 |
| D6 | **删除配对** | 两端都不再显示对方，且**能重新配对** |
| D7 | **取消半途配对** | pending 取消后不阻塞重新配对 |

**另有失败注入面板**（测试用，也可演示）：

| 注入 | 期望 |
|---|---|
| `unreachable` | 挂在「可达」阶段 |
| `timeout` | 挂在「可达」阶段，带重试 |
| `identity_mismatch` | 挂在「授权」阶段 |
| 中途断开 | 挂在「同步」阶段，可恢复 |

## 技术路径

### 复用现有资产

| 资产 | 位置 | 用途 |
|---|---|---|
| Mock profile 工厂 | `src/beta/dev-mock-profile.ts` | 已接受 `peers` 注入 |
| Peer 客户端接口 | `src/beta/peers-client.ts` | 定义契约 |
| Peer 页面 | `src/beta/BetaPeersPage.tsx` | 待重造 |
| Playwright 夹具 | `tests/visual/` | 已有 mock 页基础设施 |

### 要新增的

| 组件 | 说明 |
|---|---|
| `MockPeersFederation` | 内存版联邦：两台设备互相发现、配对、同步 |
| `MockTransport` | 可编程注入失败，**只在测试/demo 路径** |
| Demo 页 | 承载双端实例，含失败注入面板 |
| TDD 用例 | F1–F9（见 address-not-transport）与 U1–U10（见 sync-ui-rebuild） |

### 明确不做的

| 不做 | 理由 |
|---|---|
| 真实 TCP / TLS | demo 用 mock 传输 |
| 改生产协议 | 本 demo 只验证交互与契约 |
| 真机 | 明早目标是**能跑能点**，真机另排 |
| 触碰真实档案 | demo 数据全在内存 |

## 执行顺序

1. **先写红测**：D6（删除）、D7（取消半途）对应当前缺陷，先红
2. **Mock 联邦 + Mock 传输**：让双端能跑通 D1–D5
3. **实现删除与取消**：D6、D7 转绿
4. **重造同步页**：按 sync-ui-rebuild 的 G1–G4
5. **接失败注入**：D8 组
6. **出一条可点 URL**，附操作脚本

## 验收（明早人工实测）

用 `arc-ui-design` 的 C05：

- [ ] 打开 URL 就能看到两台设备，无需任何配置
- [ ] D1–D7 每条都能点出来
- [ ] 失败注入四种都能看到对应阶段
- [ ] 任何禁用控件都有可见理由
- [ ] 窄屏（手机浏览器）可用
- [ ] 刷新后回到初始状态，可重演

## 已知边界（交付时必须说明）

- 这是**交互与契约 demo**，不证明真实网络
- 丢包、RTT、打洞、休眠唤醒仍需真机
- mock 传输不得进入生产路径

## 交付结果（2026-12-09 凌晨）

**已完成并推送**，commit `5038442b` + `e4667b46`。

| 项 | 结果 |
|---|---|
| 入口 | `/sync-demo.html`，Vite 多入口注册于 `vite.config.ts:149` |
| 联邦模型 | `src/beta/sync-demo/federation.ts`（520 行），忠实复刻 Host 语义 |
| 页面 | `src/beta/sync-demo/SyncDemo.tsx`（385 行） |
| 单测 | `tests/unit/beta/sync-demo-federation.test.ts` **15/15** |
| 浏览器测 | `tests/visual/sync-demo.spec.ts` **10/10**（D1–D7 + 失败注入 + 重置 + 窄屏） |
| 类型检查 | `tsc --noEmit` 干净 |
| 生产隔离 | `sync-demo` 不被任何生产文件引用；生产构建通过 |

**复核中找到并修正的问题**：交付时 `mock-peers-client.ts` 有一处未使用参数，`tsc` 仍报警，已由 `e4667b46` 修掉。这提醒：开发线程自报「tsc 干净」不足为凭，要独立跑一次。

### 访问地址（dev server 在 1420/1421，`0.0.0.0` 监听）

| 来源 | 地址 |
|---|---|
| 本机 | `http://127.0.0.1:1420/sync-demo.html` |
| 局域网 | `http://10.13.4.241:1420/sync-demo.html` |
| EasyTier | `http://10.137.0.2:1420/sync-demo.html` |

三者实测均返回 200。

### 完成：真实的删除链路（`5cc15e8f`）

开发线程在 demo 之后继续实现了真实删除，我接手补完测试并修了一处缺陷。

| 项 | 结果 |
|---|---|
| Host | `remove_peer_member`（`membership.rs`）+ `delete_member`（`membership_store.rs`） |
| Tauri | `beta_peer_remove_member` 命令，已注册 |
| 前端 | `removeMember`；`cancelJoin` 改为删掉 pending 行 |
| 测试 | 撤销保留记录且状态一致、删除后可重新配对，**2/2 通过** |
| 类型 | `tsc --noEmit` 干净，`cargo check` 通过 |

**修复的真实缺陷**：`revoke_peer_member` 只设 `revoked = true`，但 `state` 仍是 `Ready`。两个字段描述同一事实却互相矛盾，导致所有按 `state` 判断的代码把它当作正常成员。新测试在写的时候就抓到了这一点。

**测试断言修正**：原测试在 joiner 侧断言拒绝，但 `prepare_peer_join` 运行在 joiner、不查 issuer 的成员表，正确位置应在 issuer。已改为验证撤销后的状态一致性。

**并发注意**：`peers::` 全套 223 通过、1 失败（loopback 端口竞争），该测试单独跑与在未修改基线上都通过，不是回归。

### 资源

| 项 | 状态 |
|---|---|
| dev server（1420/1421，PID 27488） | 保留，供明早实测 |
| 另一 1421 服务（PID 33108） | 开发线程起，可回收 |
| 截图 `sync-demo-1-initial.png` / `-2-ready.png` | 在 `C:\Users\56506\temp\` |
