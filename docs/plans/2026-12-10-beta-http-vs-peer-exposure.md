# HTTP API 与 peer 面的暴露策略：清点与计划

2026-12-10。用户裁定：**先遵循 `/arc137-dev-standard` 的原则，不擅自拆分配置**；若确需分开配置，**必须提供设置界面里的对应配置项**。本文只清点事实与给出计划，**实施方案交开发线程**。

## β41 核对

2026-12-13 按应用提交 `58013d26` 复核。[Native 启动](../../src-tauri/src/beta_native.rs)分别恢复设备同步和 HTTP 监听。`RuntimeAccessScope` 作用于 HTTP。设备同步优先绑定上次保存的端口，必要时回退并保存实际值。β41 桌面已观察到 HTTP 与 peer 同时监听。原记录中的 `UntrustedBind` 说明当时的 HTTP 故障，不能据此判断新版设备同步是否可达。[重启与网络检查](2026-12-13-beta-sync-roadmap.md#关机再开后哪一步会自己恢复)

## 2026-12-10 现场

### 两个面，两种访问者

| 面 | 端口 | 谁访问 | 当前绑定 |
|---|---|---|---|
| **peer 面** | `43344`（初始首选） | 其他设备 | 设备同步开启时独立监听，不跟随 HTTP `access_scope` |
| **HTTP API** | 动态 | 本机进程（巡检脚本、Agent、自动化） | 跟随 `access_scope` |

> **2026-12-10 实现期更正。** 本文件初稿称「peer 面跟随 `access_scope`」，与代码相反。
> `peers/network.rs` 与 `beta_native_peers.rs` 中 `access_scope` 出现次数均为 **0**；
> peer 监听地址自 `7306702b`（2026-11-15）起写死 `UNSPECIFIED`。`access_scope` 在全仓库的
> 唯一读者是 `beta_native.rs` 的 `start_listener`，即 **HTTP 面**。
>
> 这推翻了原「第二步」方案：若按原计划把 HTTP 面改回硬绑回环，该开关会变成零效果，
> 而再补一句「仅影响设备间同步」就成了反向谎话。实际处理是把 `lan` 修成真的可用
> ——它本来就是 HTTP 面的暴露开关，第三步要的东西与它是同一件事，不另建重复键。

### 已确认的故障

`access_scope = "lan"` 时（持久化于 `%APPDATA%/com.exomind.app.v06.beta/beta-runtime-access-scope.json`）：

```
src-tauri/src/beta_native.rs:405   access_scope.bind_address(port) → 0.0.0.0:PORT
                                           ↓
crates/exomind-beta-host/src/http.rs:730   if !address.ip().is_loopback() { return Err(UntrustedBind) }
                                           ↓
[ERROR] Beta HTTP listener unavailable: only a loopback listener is permitted
```

**结果：HTTP API 完全不监听。** 日志中 2026-12-09 11:37、12:06、14:14 三次均为该错误。

### 用户的判断修正

- 原假设「至少本地兼容，除非主动暴露上局域网」——**不成立**。`Lan` 模式下本地也连不上，因为服务根本没起来。
- HTTP API 并非只服务巡检：**用户明确「以后会有，现在 Agent 也有。自动化程序跟 Agent 都依赖这部分 API 接入」**。这是真实依赖，不是可选项。

### 受影响的功能

| 功能 | 依赖 HTTP API | 现状 |
|---|---|---|
| 日用记录（界面内） | 否（走 IPC） | ✅ 正常 |
| peer 同步 | 否（走 43344） | ✅ 正常 |
| 巡检读取 | **是** | ❌ 阻塞两轮 |
| Agent / 自动化接入 | **是** | ❌ 不可用 |

## 按条例的分析

### 这是不是可配置的偏好？

按 `configurable-capabilities.md` 第 8 条，先判定差异性质：

| 维度 | 判定 |
|---|---|
| 正确性 | 「绑 `0.0.0.0` 却被校验拒绝」是**错误**，不是偏好 |
| 授权 | HTTP API 的鉴权由 grant 承担，与绑定地址无关 |
| 数据完整性 | 无关 |
| 宿主能力 | 无关 |

**结论：「LAN 模式下 HTTP 面起不来」属于缺陷，必须修，不进入配置讨论。**

### 那「是否把 HTTP 面开放到局域网」呢？

这才是偏好差异。按第 7 条：**同一目标的多条可行路径，默认提供可切换配置与明确默认**。按第 2 条：**界面可发现性沿 UI 路由，不用仅有底层配置键冒充可用界面**。

**因此：如果要分开配置，必须有设置界面里的独立项。** 这正是用户的裁定。

但按第 8 条还有一条约束：**不制造假选择**。如果证据表明某方案明显更优，不该为「有选择」造劣质替代。

现状证据：
- HTTP API 的鉴权基于 grant（`summary_producer`），已有身份层
- 但 `UntrustedOrigin` 校验（`http.rs:691-722`）显式要求 loopback origin
- 这两处设计意图一致：**HTTP 面基于本机信任模型**

**所以「开放到局域网」不是简单改绑地址**，需要先回答：跨设备访问时的鉴权与来源校验如何成立？这是个独立的安全设计问题，不是配置项能解决的。

## 计划（交开发线程）

> **实施结果（2026-12-10，`b226ae3a` + `57591965`）。** 下面的「最小修法」没有采用：它建立在
> 「peer 面跟随 `access_scope`」的错误前提上，照做会让开关变成零效果。实际修的是 Host 的
> 拒绝理由本身——通配绑定是局域网监听的正常形态，该拒绝的是**来源**而非**绑定地址**。
> 第一步与第三步因此合并为一次实现，不另建第二个配置键。

### 第一步：修复当前缺陷（已完成）

**目标**：HTTP 面在任何 `access_scope` 下都能正常监听。

**实际修法**：`http.rs` 的 `UntrustedBind` 不再把通配地址当作传输故障，只拒绝组播/广播这类
真正不可服务的地址。Host 白名单改由「本机真实接口地址 + `localhost`」构成——列举而非回显
请求的 `Host`，这正是抗 DNS rebinding 的关键。回环绑定保持原有规则不变，避免影响既有开发
前端与测试。通配绑定也不再把自己发布成 `0.0.0.0` 端点，描述文件记录可拨号的回环地址。

**验收**（已达成）：
- `access_scope = "lan"` 时 HTTP 面正常监听，本机客户端可连（`lan_scope_starts_the_http_listener_and_stays_locally_reachable`）
- `local` 行为未变（`local_scope_starts_the_http_listener_too`）
- 外来 `Host` 仍被拒绝（`wildcard_bind_accepts_this_hosts_own_interface_but_not_a_foreign_authority`）
- 组播绑定仍被拒绝（`rejects_nonlocal_origins_and_multicast_bind_without_creating_a_listener`）
- 巡检脚本恢复连接：**需部署新构建后验证**

### 第二步：消除命名误导（已完成）

保留 `RuntimeAccessScope` 名字，改的是文案与类型文档。设置项现在写明：只影响 HTTP API，
不影响设备间同步（同步由「设备同步」开关单独控制，始终监听局域网接口）。原方案想写
「仅影响设备间同步」，与代码相反，未采用。

### 第三步：把 HTTP 面开放到局域网（同上，已完成）

**用户 2026-12-10 裁定：要做。** 因此 `lan` 被修成真正可用，而不是把 HTTP 面钉死在回环。

由于 `access_scope` 本来就是 HTTP 面的暴露开关，第三步与第二步收敛为同一件事：不新建
`http_lan_exposure` 之类的重复键（那会得到两个重叠控件，其中一个永不干活，正是
`configurable-capabilities` 第 8 条禁止的假选择）。

设置界面四要素已齐（`BetaRuntimeLocation.tsx`）：
1. 开关本身（`local` / `lan` 两个按钮，可发现入口）
2. 当前有效值（`active_access_scope`，与 `configured_access_scope` 分开展示）
3. 风险告知（仅 `configured = lan` 时显示）：传输不加密、同网段可见、端口可达即意味着可尝试连接
4. 恢复默认入口（`lan` 时出现「恢复默认（仅本机）」）

### 原始计划存档（已被上文取代）

**原第一步最小修法**：`start_listener` 不再使用 `access_scope.bind_address(port)`，改为固定 `RuntimeAccessScope::Local.bind_address(port)`。peer 面继续跟随 `access_scope`。

**原验收**：
- `access_scope = "lan"` 时，HTTP 面监听 `127.0.0.1:<port>`
- peer 面仍监听 `0.0.0.0:43344`
- 巡检脚本能连上
- 覆盖三种启动场景（全新、`local`、`lan`）

**用户 2026-12-10 裁定：要做。** 理由：「这部分有成熟机制，如法炮制应该工作量不大」。

「成熟机制」指的是**设置界面与配置项这套既有机制**（`settings-registry` 的枚举项、持久化、推荐默认、恢复默认），不是传输安全机制。**风险在开启前告知即可**（用户裁定）。

#### 已核实的起点

HTTP 面**已有鉴权**，缺的只是暴露许可：

| 已有 | 位置 |
|---|---|
| Bearer token 鉴权 | `http.rs:364` `.strip_prefix("Bearer ")`、`host.authenticate` |
| grant 签发与撤销 | `http.rs:416`、`439` |
| 设置项注册机制 | `src/beta/settings-registry.tsx`（已有 `beta-timer-strip-click` 等枚举项范例） |
| 持久化 + 恢复默认 | 同一机制 |

**唯一挡路的是两处硬校验**：

| 位置 | 现状 |
|---|---|
| `http.rs:730` | `if !address.ip().is_loopback() { Err(UntrustedBind) }` |
| `http.rs:691-722` `validate_frontend_origin` | 只接受 loopback origin |

#### 设计

**新增独立配置项**，与 peer 面的 `access_scope` **互不耦合**（这是本次的核心教训）。

| 属性 | 值 |
|---|---|
| 推荐默认 | **关闭**（只绑回环） |
| 开启后 | HTTP 面绑 `0.0.0.0`，接受非 loopback origin |
| 作用域 | 只影响 HTTP 面；peer 面继续跟随它自己的 scope |
| 可恢复 | 关闭即回到只绑回环 |
| 生效时点 | 需重启监听；界面上说明 |

**设置界面必须包含**（按 `configurable-capabilities` 第 2 条「不用仅有底层配置键冒充可用界面」）：

1. 开关本身，可发现入口
2. **当前有效值与来源**（现在是「仅本机」还是「局域网」）
3. **风险告知**——开启前明确说明（用户裁定「风险在开启前告知即可」）：

   > 开启后，本机的 HTTP API 会接受局域网内的连接。该接口使用 Bearer token 鉴权，但**传输不加密**：同一网段内的其他设备可能看到请求内容。只在你信任当前网络时开启。

4. **恢复默认**的入口

#### 风险边界（必须如实告知，不淡化）

| 风险 | 说明 |
|---|---|
| Token 明文过网 | 无 TLS；同网段嗅探可见 |
| Origin 不再是安全边界 | 放开后任意来源可发起请求，由 token 兜底 |
| 攻击面扩大 | 局域网可达即意味着任何能路由到本机的设备都能尝试 |

**用户已裁定接受这些风险，以开启前告知为条件。** 文档与界面文案都必须写明，不能只在代码注释里。

#### 不做的部分

| 不做 | 理由 |
|---|---|
| 给 HTTP 面加 TLS | 用户未要求；若将来需要另立设计 |
| 与 peer 面共享一个开关 | 这正是本次故障的成因 |
| 默认开启 | 安全默认必须是关闭 |
| 绕过 Bearer 鉴权 | 配置不得绕过授权（`configurable-capabilities` 适用边界） |

## 需要用户裁定（已全部裁定并落地）

| 项 | 裁定 |
|---|---|
| 第二步 | 保留 `RuntimeAccessScope` 名字，改文案与类型文档 |
| 第三步 | 要做，且已并入 `access_scope`（不另建重复键） |

## 已知未覆盖项

| 项 | 现状 |
|---|---|
| 巡检脚本恢复 | 当时运行 β37。后续 β41 桌面已可读 HTTP 问候，跨机脚本的授权与端到端结果单独核对。 |

## 相关位置

| 文件 | 行 | 作用 |
|---|---|---|
| `src-tauri/src/beta_native.rs` | 398–424 | `start_listener`，绑定地址来源 |
| `src-tauri/src/beta_native.rs` | 76–120 | `RuntimeAccessScope` 类型文档与 `bind_address` |
| `src-tauri/src/beta_native.rs` | 1400–1420 | 启动失败的错误日志与事件 |
| `crates/exomind-beta-host/src/http.rs` | `canonical_bind_address` | 只拒绝组播/广播；通配可绑 |
| `crates/exomind-beta-host/src/http.rs` | `local_interface_ips` | 由真实接口构造 Host 白名单 |
| `crates/exomind-beta-host/src/http.rs` | `validate_frontend_origin` | origin 校验，回环绑定保持旧规则 |
| `src/beta/BetaRuntimeLocation.tsx` | `HTTP API 的监听范围` | 设置项文案、风险告知、恢复默认 |
