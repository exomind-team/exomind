# 三端同步不稳定：调查与方案

2026-12-09 的历史调查。起因是电脑重启后三端同步中断。后续采用[用户自备通道](2026-12-09-beta-address-not-transport.md)，β41 已有同版重配首通证据。当前验收与日用措施见[多端同步路线图](2026-12-13-beta-sync-roadmap.md)。下文中的代理、端口及配对推断只适用于当时的现场。

## 结论先行

**网络层是通的，问题在传输层不支持代理。**

| 层 | 实测结果 |
|---|---|
| EasyTier 隧道 | 三端互通，电脑可 `ping` 通 `10.137.0.3` / `10.137.0.4` |
| 外心 peer 端口 43344 | 电脑 → 平板 / 手机 **均可连** |
| Host 进程 | 正常，`hello` 返回全部能力 |
| 历史读取 | 完整，水位 1439 |

所以「EasyTier 没通」「防火墙拦了」「端口错了」全部排除。

## 根因

**平板用 SOCKS5 接入 EasyTier，因为 Android 单 TUN 限制。** 这导致：

1. 平板**没有** EasyTier 虚拟网卡，也就没有 `10.137.0.x` 地址
2. 平板访问 `10.137.0.x` 必须经 SOCKS5 代理发出
3. 平板能广播的唯一真实地址是它自己的网卡地址

平板实际广播的邀请候选：

```json
"candidates": ["192.168.135.151:43344", "198.18.0.1:43344"]
```

| 地址 | 性质 | 电脑能连吗 |
|---|---|---|
| `192.168.135.151` | 平板当时的移动网络/热点网段 | ❌ 不在同一网 |
| `198.18.0.1` | RFC 2544 基准测试保留段，代理软件的 fake-ip 残留 | ❌ 不可路由 |
| `10.137.0.x` | **EasyTier 地址，根本没出现** | — |

**而外心的 peer 传输层是直连 TCP，完全没有代理路径**：

```rust
// crates/exomind-beta-host/src/peers/transport.rs:429
result = tokio::time::timeout_at(deadline, TcpStream::connect(address)) => {
```

全仓 `grep -i socks` 在 `crates/` 下无任何生产代码命中（`network_tests.rs` 里的 `spawn_loopback_byte_proxy` 是测试辅助）。

### 为什么「只能电脑→平板」

不是双向设计的问题，是**单向巧合**：

- 电脑有 EasyTier 网卡 → 能接受来自 `10.137.0.x` 的连接
- 平板经 SOCKS5 访问 `10.137.0.x` → 出站能通
- 反过来：平板广播真实网卡地址，电脑路由不到；电脑的 EasyTier 地址也无法路由到平板

### 平板诊断印证

用户提供的「复制同步诊断」：

```json
{ "membership": "pending", "phase": "error", "records": "pending",
  "last_confirmed_at_ms": null,
  "manual_request": { "elapsed_ms": 19347, "result": "unknown" } }
```

- `membership: pending` → 平板在电脑的成员表里没到 Ready
- `phase: error` → 连接失败
- `elapsed_ms: 19347` → **19.3 秒**卡在直连不可达地址直到超时

## 与 T3Code 的核心差距

**T3Code 不自己枚举网卡拼地址**。它把连接交给系统或显式配置的传输层，用户用什么隧道（EasyTier、Tailscale、SSH 转发、SOCKS5）它都不管。

外心的做法是「枚举网卡 → 挑地址进邀请 → 直连 TCP」，隐含假设**两端在同一可路由网络**。一旦有一端走代理，假设就崩。

**这是架构取舍，不是 bug。** 修它要让传输层承认「可达地址」和「本机地址」是两件不同的事。

## 方案：已被后续裁定取代

本文记录的调查结论仍然有效，但**方案部分已被 [2026-12-09-beta-address-not-transport.md](2026-12-09-beta-address-not-transport.md) 取代**。

原因：本文原方案 A 是「传输层支持 SOCKS5」，用户随后裁定**不允许内置任何传输**——SOCKS5 属于 EasyTier 在安卓上的适配细节，不应暴露到外心的用户心智。正确的做法是外心只认地址、不认传输。

原方案保留在下方仅供追溯。

### 原方案（已否决）：B → A

用户 2026-12-09 早期裁定：**C（反向连接/中继）不做**，按 **B → A** 推进。**该裁定随后被「只认地址、不认传输」取代。**

### B. 手动指定对端地址（止血，先行）

**现状：基础设施已存在，只差把它用起来。**

| 环节 | 位置 | 状态 |
|---|---|---|
| 界面输入框 | `src/beta/BetaPeersPage.tsx:847` 「设备 IP:端口」 | ✅ 已有 |
| 前端传参 | `src/beta/peers-client.ts:394` `joinInvitation(text, dialAddress)` | ✅ 已通 |
| Tauri 命令 | `src-tauri/src/beta_native_peers.rs:397` `beta_peer_join_invitation(dial_address)` | ✅ 已通 |
| 地址校验 | `beta_native_peers.rs:125` `dial_address_rejection` | ✅ `10.x` 私有地址被接受 |
| 路由使用 | `beta_native_peers.rs:441` `join_with_route_diagnosed(.., dial_address)` | ✅ 已接通 |

**结论：B 不需要写新代码，需要的是把它正确用起来。**

待办：
1. 确认在**平板加入电脑**这个方向，手动填电脑的 `10.137.0.x:43344` 能否成功建立 membership（历史失败案例都是自动候选）
2. 若手动地址能建立 membership 但同步仍失败，说明还有第二层问题，再查
3. 显式说明限制：手动地址只修复**加入方向**，之后的路由仍依赖持久化的 endpoint 列表

### A. 传输层支持 SOCKS5（根治）

**改动点**：`crates/exomind-beta-host/src/peers/transport.rs` 的连接路径。

现状（`transport.rs:429`）：
```rust
result = tokio::time::timeout_at(deadline, TcpStream::connect(address)) => {
```

需要：
1. 新增配置项（代理地址，如 `socks5h://127.0.0.1:1080`）
2. 连接路径按配置分流：直连 or 经 SOCKS5
3. 用 `socks5h` 语义（DNS 在代理解析），否则内网域名解析会失败
4. 代理不可用时**明确报错**，不静默回退直连（否则又变成 19 秒超时）

**风险与边界**：
- 代理是**每设备本地设置**，不经 peer 协议传播（对端不需要知道你怎么上网）
- 只影响**出站连接**；listener 仍然直连监听
- 与方案 B 叠加：手动地址 + 代理 = 平板能主动连电脑
- 不在本轮改动协议版本号

**验收**：平板在 SOCKS5 模式下能主动连上电脑并完成一次双向同步；断开代理时代码给出明确错误而不是长时间挂起。

## 未决项

| 项 | 说明 |
|---|---|
| 平板 SOCKS5 实际端口 | 需用户提供，联调时用 |
| 手动地址是否真能建立 membership | 待联调验证，是 B 是否成立的前提 |
| `198.18.0.1` 的来源 | 判断是代理 fake-ip 残留；若还有其他来源需另查 |
| 手机端版本 | 手机仍为旧版，无法取诊断；升级后再补 |

## 交接

- **T3Code 侧的机制对照**：见 [T3Code：源码机制调研](t3-thread://v2/39db5963-d5de-4afe-8832-523d6ce52c9f/828cad4d-6b99-4a20-85b0-a6ec847b0cfb)
- **外心代码实施**：交由 [📌外心0.6 beta开发](t3-thread://v2/39db5963-d5de-4afe-8832-523d6ce52c9f/b69b6a8f-efa6-4a04-9be8-d07d20fafca4)，先验证 B，再实施 A
