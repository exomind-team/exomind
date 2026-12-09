# 同步页反馈修订：直接邀请、收件箱、无摩擦剪贴板

2026-12-09。用户对 `sync-demo.html` 的四处反馈，以及对应改动。**这份文档回答「改了什么、为什么这么改、什么还没证明」。**

## 四处反馈

| # | 反馈原话要点 | 判定 |
|---|---|---|
| 1 | 内存档案的设备名没有自动生成，至少应给人手动命名的机会 | demo 真 bug + 产品真缺口 |
| 2 | 点「选择设备」后看不到除通知外的动作，应给「发出邀请」这类 CTA，而非让人干等 | 真缺口：一键投递从未实现 |
| 3 | 希望无感直接邀请加入，不必手动复制粘贴；但要保留手动操作兜底 | 同上，且明确定义了渐进披露 |
| 4 | 那部分应改成「ℹ️」悬浮提示，而不是给交互再加一层操作 | 纯粹的交互摩擦 |

复核依据：[arc-ui-design](file:///C:/Users/56506/.claude/skills/arc-ui-design/SKILL.md) 的 P03（注意范围驱动披露）、P09（最小困惑）、P12（无悬置等待）、I19（环境与连接作用域）。

## 1 · 实例名读不出来

### 根因（demo 侧）

`mock-peers-client.ts` 的 `environmentAlias()` 回的是自造 device id，而 `BetaEnvironmentAliasSetting.load()` 拿 `profileA.deviceId`（随机 uuid）比对：

```ts
if (value.device_id !== deviceId) throw new Error('本机服务已切换，请重新读取实例名');
```

两者必然不等，所以**每次读取都失败**，界面只剩「重新读取名称」。截图里的红字不是偶发，是必然。

修复：`bindIdentity()` 一并把 `alias.device_id` 绑到真实 id。

### 产品缺口（真代码）

读失败后 `BetaEnvironmentAliasSetting` 只给「重新读取」和「复制诊断」，**没有手动命名入口**。而名字读不出来恰恰是最需要手动填的时候。

修复：读失败时额外给「手动命名」。保存路径仍会重新核对设备身份（`save()` 里的同一句守卫），所以真换了 Host 依然会拒绝，不会把名字写到错误设备上。

## 2、3 · 直接邀请

### 为什么之前没有

`docs/plans/2026-11-22-beta26-one-click-invitation.md` 设计过完整的投递协议（proposal service、持久模型、状态机），**但从未实现**。当时的服务枚举只有：

```rust
pub enum PeerServiceKind { Join, Sync, Probe, Originals }
```

邀请只能签发成文本，靠人复制粘贴。所以「选择设备」之后确实无事可做——这是设计未落地，不是交互没写好。

### 这次实现的

新增 `PeerServiceKind::Invite`，与 `docs/plans/2026-12-09-beta-address-not-transport.md` 的「只认地址、不认传输」原则一致：

```
用户点击「发出邀请」
      ↓  这次点击就是发送方授权
connect_peer_transport(addr, pin = 候选设备的指纹)
      ↓  TLS 握手，pin 不符即失败（密钥根本不会发出去）
select_peer_service(Invite, target = 对端 device_id)
      ↓
deliver_invitation_over_transport(完整签名邀请)
      ↓
对端：校验 pin / recipient / 签名 offer / 信封一致性 / 过期 / schema
      ↓
存入内存收件箱（不落盘，不建成员、不写路由、不产事实）
```

**投递不是授权。** 收件方点「检查并加入」只是把邀请文本读进原来的邀请框，仍要走 `检查邀请 → 确认加入` 两步。这与手动粘贴走的是同一条代码路径。

### 关键不变量

| 不变量 | 实现位置 |
|---|---|
| 密钥只送到被选中的设备 | 拨号前用候选指纹做 pin；pin 不符在 TLS 层就失败 |
| 信封必须与签名一致 | `accept_invitation_delivery_over_transport` 五项逐一比对，任一不符即 `Invalid` |
| 收件方必须是被点名的设备 | `delivery.recipient_device_id != local` → `NotForThisDevice` |
| 过期与不兼容不进入收件箱 | 分别 `Expired` / `Incompatible` |
| 投递零副作用 | 有测试断言：对端连档案都不存在（`UnknownProfile`），发起方无对端成员行 |
| 未决邀请不落盘 | 内存 `InvitationInbox`，Host `stop()` 时清空 |

### 兜底仍在

「生成邀请 / 复制邀请 / 从剪贴板粘贴 / 手动粘贴」全部保留。`sendInvitation` 在 `BetaPeersClient` 上是**可选方法**，旧 Host 不支持时页面自动退回纯手动路径并明确说明。

## 4 · 剪贴板确认 → ℹ️

原来点「从剪贴板粘贴并检查」会先弹一个确认对话框，人必须再点一次「读取并检查邀请」。这是纯粹的一层摩擦：按钮文案本身已经说明了要做什么。

改成：一个按钮直接读+检查，旁边一个 ℹ️ 悬浮提示说明实际行为（只读纯文本、只做只读 TLS 探测、不建成员、不切档案）。

无障碍：图标用 `role="img"` + `aria-label`，可键盘聚焦（`tabIndex=0`），Tooltip 组件已处理焦点开合。

## 验收证据

| 层 | 证据 | 结果 |
|---|---|---|
| Rust Host 投递 | `invitation_delivery_tests.rs` 5 条 | 全过 |
| Rust Host 全量 | 333 条 | 332 过，1 条既有 flaky（见下） |
| mock↔真实 client 契约 | `sync-mock-contract.test.ts` 16 条 | 全过 |
| Beta 单元全量 | 127 文件 / 1053 测试 | 全过 |
| 真实浏览器 | `sync-product-demo.spec.ts` 19 条 | 全过 |
| 真机浏览器人工核对 | 本机 Chrome，`sync-demo.html` | 四条反馈逐条目视确认 |

### 相对基线没变的那条

`loopback_proxy_sync_exchanges_facts_both_ways_but_suppresses_self_source_route` 在全量并发下失败、单跑 5 次全过，且**把本次 5 条新测试排除后同样失败**。已用 `git stash` 在干净 HEAD 上复核：`runtime-profile-scope` / `timeblock.service` / `task-backup.service` 三个文件的 8 条失败在基线同样存在。

**结论：这些不是本次改动引入的。** 该 proxy 测试给 5 秒预算，满载时不够。

## 没有证明的

- **真机 TCP/TLS**：Web demo 的传输是 mock。真实丢包、NAT 打洞、休眠唤醒仍需真机。
- **跨版本互通**：新增的 `Invite` 服务在 v1 协议下会被拒绝（V1 头没有 recipient 字段）。旧版本设备之间仍只能走复制粘贴——这是有意的，不做猜测式兼容。
- **收件箱持久化**：有意不落盘。Host 重启会丢弃未决邀请；这是安全默认，不是缺陷，但用户应知道。
- **平板侧**：平板仍跑旧版，需要升级后才能收到直接投递。
