# 纯 Web 同步 demo：交付与验证

2026-12-09。执行计划见 [2026-12-09-beta-web-demo-delivery.md](2026-12-09-beta-web-demo-delivery.md)。

## 可点入口

```
bun run dev -- --port 1421
```

打开 **http://127.0.0.1:1421/sync-demo.html**

- 用 `127.0.0.1` 而不是 `localhost`：本机 `localhost` 解析到 IPv6，Vite 返回 426。
- 页面自带 D1–D7 操作脚本和失败注入面板，无需任何配置。
- 刷新即回到初始状态，可无限重演。

## 自动化验证

| 套件 | 结果 |
|---|---|
| `tests/unit/beta/sync-demo-federation.test.ts` | 15/15 |
| `tests/visual/sync-demo.spec.ts`（真实 Chrome） | 10/10 |
| `tsc --noEmit` | 0 |
| `bun run build:web`（生产构建） | 通过 |
| `tests/unit/beta/peers-page.test.tsx`、`peers-client.test.ts` | 未受影响 |

`bun run test:visual:sync-demo` 可用（配置 `tests/visual/playwright.sync-demo.config.ts`，端口由 `SYNC_DEMO_PORT` 指定）。

## D1–D7 逐条结果（浏览器实测，非模拟）

| # | 动作 | 结果 | 界面证据 |
|---|---|---|---|
| D1 | 打开页面 | ✅ | 两台设备各成卡片，空状态写明「尚未发现任何对端」 |
| D2 | 点「发现」 | ✅ | 两端出现对方，状态「已发现·未配对」，时间线记下「来自 X 的公告」 |
| D3 | A 点「发起配对」 | ✅ | 两端「待确认」；A 记「等待对方接受」，B 记「待确认加入」 |
| D4 | B 点「接受配对」 | ✅ | 两端「已就绪」；八个阶段全部「成功」并带时间 |
| D5 | A 写一条记录点「发送」 | ✅ | B 的同步阶段显示「已收到『下午三点开会』」 |
| D6 | 撤销 / 删除 | ✅ | 撤销后两端「已撤销·记录仍在」，配对按钮旁直接写明「存在已撤销的成员记录：撤销只停同步、不删记录，请先『删除配对』」；点「删除配对」后两端清空，可完整重新配对并再次同步 |
| D7 | 待确认时点「取消配对」 | ✅ | 记录消失，重新发现→配对→接受全部成功 |

D6 的两段行为**分别**是：
- **撤销（保留记录）**：忠实复刻 Rust `revoke_peer_member`——只置 `revoked`，行还在，而 `local_member` 拒绝 `revoked` 记录，所以重新配对必然被拒。这正是用户「删不掉的配对卡住」的根因。
- **删除配对**：真正移除记录，两端都清空，重新配对不受阻。这是要补的能力，demo 里已可视化。

## 失败注入（四种，各自挂在正确阶段）

| 注入 | 挂载阶段 | 界面表现 |
|---|---|---|
| `unreachable` | 可达 | 「无法连接（TCP 不可达）」标在该阶段，后续阶段不前进 |
| `timeout` | 可达 | 「连接超时」 |
| `identity_mismatch` | 授权 | 「身份指纹不匹配」——可达成功但授权失败，与可达失败明确区分 |
| `disconnected`（中途断开） | 同步 | 「连接中途断开」，发送返回失败提示；注入是一次性的，再发一次即可成功 |

注入按「下一次对应操作」生效，所以失败后重试能成功——这验证了恢复路径存在，而不是把人卡死。

## 哪些是 mock，哪些是真实现

| 层 | 实现 | 说明 |
|---|---|---|
| 设备、发现、配对、成员、删除、取消 | **mock**（`src/beta/sync-demo/federation.ts`） | 纯内存；语义按 Rust `membership.rs` 的 `revoke_peer_member` / `local_member` 复刻 |
| 传输与失败 | **mock**（同文件 `inject`） | 只模拟契约结果：连不上/超时/指纹不符/中途断开 |
| 页面 | **真 React** | 真实 DOM、真实事件、真实键盘与窄屏布局；Playwright 在真 Chrome 里点击 |
| 真实 TCP/TLS、丢包、RTT、打洞、休眠唤醒 | **没有** | 这些必须真机，本 demo 不涉及 |
| 真实档案与 Host | **没有** | 页面不加载 `beta-main.tsx`，不连 IPC |

**`MockTransport` 只在 demo 与测试路径。** 证据：生产入口 `src/beta-main.tsx`、`BetaApp.tsx`、`BetaPeersPage.tsx` 均不引用 `sync-demo/`；`sync-demo.html` 是独立 Vite 入口，生产构建产物里单独成块。

## 未完成 / 未做

| 项 | 原因 |
|---|---|
| 把删除/取消写回 Rust Host | 本轮范围是 Web demo；真实实现要动 `membership.rs` 与协议 schema，需要单独设计迁移 |
| 同步页按 G1–G4 改造生产 `BetaPeersPage.tsx` | demo 验证了交互形态；是否原样移植要等用户看过再定 |
| 地址中继（F7）的可视化 | 计划里有，但用户明早要看的七条里没有它；未做，避免扩大范围 |

## 边界（必须说明）

- 这是**交互与契约 demo**，不证明真实网络。
- Web 全绿 ≠ 真机通过。真实会话层故障（4× TIME_WAIT / 0× ESTABLISHED）仍需平板侧证据。
- 数据全在内存，刷新即重置，不触碰任何真实档案。
