# Beta Native 工作区：窗口只是客户端

主窗和浮窗是两个客户端。Native 工作区持有共享草稿、档案绑定和在途命令，主窗关闭后浮窗仍可使用它自己的档案。这个约定来自 2026-11-18 的用户决定。Beta13 的窗口验收和后续候选记录可分别查阅。[Beta13 窗口记录](../plans/2026-11-18-beta13-shell-and-desktop-feedback.md) · [当前版本状态](../AI-CONTEXT.md)

```mermaid
flowchart TB
    H[BetaHost：Core事实 / 计时 / peer / 原件]
    W[NativeWorkspace：命令确认 / 共享草稿 / 比较更新]
    M[主窗口客户端]
    F[悬浮工作台客户端]
    H <--> W
    M <--> H
    M <--> W
    F <--> W
```

主窗口没有到浮窗的状态发布箭头。主页面是否挂载、是否展开专注、是否切到其他档案，都不决定 Native 工作区是否存在。浮窗读取当前 Core 投影与本机私有草稿，Native 执行其请求。主窗的领域控制器目前仍是本窗的读写客户端，不能借给另一窗口作为执行器。

## 所有者与边界

| 对象 | 所有者与生命期 | 不得作为启停条件 |
|---|---|---|
| 时间块事实、Native 到点、同步与原件任务 | BetaHost / Native 应用运行期 | 折叠、隐藏、切页、主文档重载 |
| 浮窗命令与共享草稿仲裁 | `NativeState.workspace`，Rust `NativeWorkspace` | 主窗控制器、Web Lock、前端发布心跳 |
| 浮窗档案与传输代际 | Native 的档案绑定；可持久化恢复，显式打开某档案才变更 | 主窗选 P/Q 或重新挂载 |
| 绘制、预览与纯显示查询 | 每个界面自己的观察期 | 不反向获得业务停止权 |
| 主窗草稿镜像 | 本窗控制器；可销毁/重新读取 | 不能覆盖另一客户端更新的共享草稿 |

`beta_overlay_read/request` 在可信浮窗内直接进入 Native；`beta_workspace_bind` 是显式对象选择，主窗正常挂载只同步应用级呈现偏好并订阅已提交事件。浮窗无绑定且存在多个档案时可以自行选择。`beta_overlay_main` 不再登记到生产 invoke handler；旧 TS 主窗执行模型已移入 [历史测试夹具](../../tests/unit/beta/fixtures/legacy-main-overlay-owner.ts)，只保留拒绝语义回归；无消费者的旧 250ms 转发循环已删除，不属于产品装配。

保留 `ui_owner_generation` 这一内部 wire 字段名以兼容解析与已有夹具，其语义已变为 Native 工作区绑定代际，绝不能再由主文档重载生成。Native 仍核对窗口 label、精确 URL/origin、运行实例、设备、档案、代际、顺序、请求体和幂等回执；不是给任意窗口或 HTTP Actor 发放 owner 能力。

## 桌面窗口登录与交接

β56 之后的开发源码支持桌面登录窗。Android 仍走原单窗入口。首窗等 `beta_native_ready` 后恢复上次档案，无档案时可创建或加入。再次启动程序或点「当下 → 更多 → 新建登录窗口」，按窗口号、档案、署名与短标识辨认原会话。

| 想做什么 | 操作与结果 |
|---|---|
| 等原窗口用完 | 点「等待登录」，激活后可取消。原窗关闭并暂存成功后自动接续。主窗无人等待时仍按原托盘行为处理。选择「退出应用」会停止整个实例 |
| 立即接续 | 点「替换窗口」并确认。暂存完成后接过原草稿、当前计时和窗口角色，原窗转为等待。不会重放时间块开始命令，也不迁移麦克风、弹层或临时选区 |
| 同时记录 | 点「进入新的登录」，先选档案再选可用身份。独立窗可记录、计时、查看成员。管理、同步控制、原件管理和全局快捷键仍由主窗承担。见[作者和去重](beta-member-access.md#桌面选择身份与多处使用) |

**资料锁与权限**。每根一个 Host。[本机通道](../../src-tauri/src/beta_single_instance.rs)只接收打开登录窗的请求，收到成功确认后新进程退出，不转发命令行。若旧版持锁无法转交，关闭恢复页或在原实例正常退出后点「重新打开」。不要删除锁文件。`beta_retry_startup` 与 `beta_close_startup` 只供启动受阻的主窗使用。

[窗口命令](../../src-tauri/src/beta_window_sessions/commands.rs)先核对注册窗口和来源。`beta_window_state` 返回本窗状态与可选会话，`beta_window_profiles` 和 `beta_window_identities` 提供选择项，`beta_window_action` 提交动作。业务写入另验活动绑定和档案授权。`beta-window-changed` 只唤醒重读。独立窗的[恢复流](../../crates/exomind-beta-host/src/local_intents.rs)按档案、身份和原始键隔离，不导入旧浏览器缓存或主窗草稿。主窗与浮窗保留原共享恢复流。同一系统账号下的 WebView 仍可共享浏览器偏好。

**交接失败时**。`already_open` 表示同档身份正在使用，`already_waiting` 表示已有等待者。`window_changed` 后应重新选择，不能将旧请求指向新会话。原窗回到「当下」、处理未完成的录音和弹层，再重试。只接受原窗口对当次票据的确认。目标消失、暂存失败或 15 秒内未确认时保留原会话。切换档案或身份会取消旧目标的等待。每个实例上限 16 个工作或登录窗口，一次处理一笔交接。

[Native 会话状态机](../../src-tauri/src/beta_window_sessions/tests.rs) · [选择与等待](../../tests/unit/beta/window-login.test.tsx) · [交接与编辑保护](../../tests/unit/beta/window-session.test.tsx)。实机需核对双侧署名、忙碌拒绝、关闭接回，再冷启核对草稿和时间块起始事实。

## 命令、草稿与失败

Native 在执行 Core 变更前，先保存固定命令和未知结果状态；请求 ID 与 Native 票据固定命令/事件身份。Core 成功后只清理已提交草稿版本，较新的编辑保留。Core 事实库和私有草稿库不冒充一个跨库原子事务：若事实已提交而草稿确认失败，固定命令仍可按回执查证，不能换 ID 重发。

记录标签也属于共享提交快照。Native 浮窗提交从同一份持久草稿读取 tags，旧草稿缺少字段时
按空集合处理，不能固定写空集合让另一控制面丢标签。恢复未知回执时复用原命令中的标签；
用户后来修改的正文和标签由新的 revision 保护。相关实际回归先复现空标签，再在完整
`native_workspace` 五项中验证提交、重试、新稿保留与无主窗口执行；这不替代新候选的浮窗实测。

共享草稿通过 `compare_local_intent` 在 Host 同一个 gate 下比较旧值并写入。主窗持有自己的已确认基线；Native 浮窗持有当前基线。另一方先写入时，陈旧写者得到明确冲突，保留本窗输入，不覆盖新稿。Native 变更只广播 cache key / 已提交档案 ID；没有把草稿正文或凭据放进事件日志。干净镜像可以重读，正在写的本地输入不会被迟到的外部读取替换。

草稿、布局和档案偏好不是 Core 事实，也不参与 peer 复制。权限撤销、真正停止应用与档案领域动作仍按原合同收束；本原则不要求进程退出后继续运行。模板和来源数据未知/损坏时保留原资料并停止不安全写入。

## 观察成本与验收

浮窗正常观察改为约 1 秒一次；用户命令提交后立即读回，不等待下一次周期。旧的主窗 250ms 发布/取票循环已经退出生产装配。主窗读模型仍有 1 秒观察；这部分和 Native scheduler、summary worker、图像与 peer 成本都需单独度量。移除依赖不等于完成能耗优化。

回归入口：Host 的 `tests/native_workspace.rs` 在没有前端/窗口时执行暂停、继续、结束、反馈与文字提交，检查 CAS 与停止；`tests/unit/beta/main-workspace-client.test.tsx` 锁住切主窗档案/卸载不绑定、不发布、不代执行、不撤销浮窗；`presentation-independence` 和 `timeblock-observation` 检查本窗显隐及迟到读取；`local-intent-journal` 检查共享变更与冲突。实际 EXE 还必须覆盖主页面离场、恢复、P/Q 隔离、双向草稿与重复请求。

消息行离场也没有取消原生导出的权力：原生导出由 Native 执行，客户端任务/回执在档案范围保留，搜索只取消该行的观察。当前任务入口保留同一页面运行期最近 32 个终态；整页重载后的完整导出任务管理仍需扩展 Native 查询能力，不能把这轮行级回归扩大为全部生命周期验收。

## Android 符号与构建身份

以往 Android debug 配置显式保留所有 ABI 的原生符号，Beta12 也确为未优化的 debug 候选。生成目录被 Git 忽略，因此修复位于维护源 `scripts/dev/beta-android-prepare.ts`，每次 fresh init 后应用；不是手改生成文件。Beta13 正常调试包保留 Java/WebView 调试能力，交由 AGP 裁剪非装载符号；需要 LLDB 时使用 `-Pexomind.keepNativeSymbols=true`。首个包因 AGP 选择未安装 NDK、缺 strip 工具而没有缩小；维护源进一步共用已安装 NDK 的解析与 Gradle 固定逻辑，准备策略 9 项及 NDK 10 项回归分别通过。

最终 `835d0620` ARM64 包 68,910,081B，`.text/.rodata/.dynsym/.dynstr` 与未裁剪 SO 字节一致，原始 Rust `.so` 已单独归档在仓库外。V2 签名、实际安装哈希、Java/WebView 调试与同源 PC/平板同步均已核验。Windows 同源 22 项实测还覆盖主页面换成无应用代码的图片文档后，浮窗继续读写和计时，主窗重挂/P→Q 不重建或转移其绑定。文件体积、安装占用、运行内存和能耗是不同证据；正式 release 同源对照、长时性能与真机升级仍待单独完成。
