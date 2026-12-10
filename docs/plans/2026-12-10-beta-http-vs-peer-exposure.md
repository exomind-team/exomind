# HTTP API 与 peer 面的暴露策略：清点与计划

2026-12-10。用户裁定：**先遵循 `/arc137-dev-standard` 的原则，不擅自拆分配置**；若确需分开配置，**必须提供设置界面里的对应配置项**。本文只清点事实与给出计划，**实施方案交开发线程**。

## 事实

### 两个面，两种访问者

| 面 | 端口 | 谁访问 | 当前绑定 |
|---|---|---|---|
| **peer 面** | `43344`（固定） | 其他设备 | 跟随 `access_scope` |
| **HTTP API** | 动态 | 本机进程（巡检脚本、Agent、自动化） | 跟随 `access_scope` |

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

### 第一步：修复当前缺陷（必修，不涉及配置）

**目标**：HTTP 面在任何 `access_scope` 下都能正常监听。

**最小修法**：`start_listener` 不再使用 `access_scope.bind_address(port)`，改为固定 `RuntimeAccessScope::Local.bind_address(port)`。peer 面继续跟随 `access_scope`。

**验收**：
- `access_scope = "lan"` 时，HTTP 面监听 `127.0.0.1:<port>`
- peer 面仍监听 `0.0.0.0:43344`
- 巡检脚本能连上
- 覆盖三种启动场景（全新、`local`、`lan`）

### 第二步：消除命名误导（同批或紧随）

`RuntimeAccessScope` 这个名字暗示它管全局，实际（修完后）只管 peer 面。按 `system-architecture.md` 的层分离原则，**名字应反映真实作用域**。

选项：
- 重命名为 `PeerAccessScope`（动前端 + 持久化文件 + 迁移）
- 或保留名字但在类型文档与设置项文案里明确「仅影响设备间同步」

**倾向后者**：改动面小，且用户可见文案本来就说「设备同步」。持久化文件的 `access_scope` 字段含义不变。

### 第三步：若将来要开放 HTTP 面到局域网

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

## 需要用户裁定

| 项 | 问题 |
|---|---|
| 第二步 | 重命名还是保留名 + 改文案？ |
| 第三步 | 是否要现在就设计「HTTP 面开放到局域网」？还是等真实需求出现 |

## 相关位置

| 文件 | 行 | 作用 |
|---|---|---|
| `src-tauri/src/beta_native.rs` | 398–414 | `start_listener`，绑定地址来源 |
| `src-tauri/src/beta_native.rs` | 98–103 | `bind_address`，Local/Lan 的实际地址 |
| `src-tauri/src/beta_native.rs` | 1401–1412 | 启动失败的错误日志与事件 |
| `crates/exomind-beta-host/src/http.rs` | 728–731 | `UntrustedBind` 硬拒绝 |
| `crates/exomind-beta-host/src/http.rs` | 691–722 | `validate_frontend_origin`，origin 校验 |
| `src-tauri/src/beta_native.rs` | 1126–1138 | 持久化读取，默认 `Local` |
