# β56 候选与两项后续修订的交接

2026-12-28 核验。先用下表确认程序来源，再排查具体行为。三份 Windows 程序都显示 `0.6.0-beta56`，文件内容各不相同。原候选保留原样。两项后续修订在开发分支共同维护，实际桌面验收使用分开的本机构建。

## 从用户操作找到对应版本

| 操作 | 原候选 | 后续修订与检查入口 |
|---|---|---|
| 在「当下」用同一快捷键开始、结束听写，回到草稿续写 | Windows 已确认 `Ctrl+Alt+M` 同键启停、普通字符与 Shift 及中文选词保护、转写模板三项。输入不会自动发送 | [听写、模板和系统失败恢复](beta-voice-input.md) |
| 在菜单、录键框、下拉列表中按计时组合键，关闭「提到我」再输入 | 已修正快捷键穿透和编辑位置恢复。验证输入焦点与业务状态两个结果 | [快捷键与计时往返](../../tests/visual/timer-quick-start.spec.ts) · [身份和焦点](../../tests/visual/beta-member-references.spec.ts) |
| Android 前台接收系统分享 | 已接入两条通知路径，按当前档案刷新。选择加入草稿和发送仍由人操作 | [收件回归](../../tests/unit/beta/share-handoff-queue.test.tsx) · [设备验收清单](../plans/2026-12-24-beta-daily-follow-up.md) |
| 两端断开后先后开始计时，再同步较早的分支 | 已按因果关系与业务时间重放，保留两端原始事实 | [复制与投影](beta-multiorigin-sync.md) · [跨来源回归](../../crates/exomind-core/tests/replication.rs) |
| 计时期间重开应用，核对提前五分钟提醒 | 可复现漏提醒，旧去重标记不足以追认横幅或声音 | [提醒修订与排查](../architecture/beta-reminder-boundaries.md#前台提醒与本机诊断) |
| 再次启动桌面程序，选择等待、替换或另一个身份 | 同一资料根有独占锁，旧程序没有新窗口协议 | [桌面登录与交接](beta-native-workspace.md#桌面窗口登录与交接) · [作者和操作去重](beta-member-access.md) |

## 构建与验收证据

β56 的应用源码 `26360c1b` 与构建请求 `af87fcd4` 分开核对。四平台构建、源码合同及三平台复制恢复记录见[β56 构建记录](../AI-CONTEXT.md#β56-构建与公开预览)。运行程序前先核对 `build-info.json` 的 `source_sha`、`workflow_recipe_sha` 与文件 SHA-256。以下摘要仅标识本次实际核验的字节。

| 文件 | SHA-256 | 核验范围 |
|---|---|---|
| β56 Windows x64 | `029d3647e7550d22ff79224eb6e3191adacade94115856b004ec73d61c916200` | 未签名的独立 EXE。受控听写、草稿及已恢复倒计时的漏报反例 |
| β56 Android ARM64 | `c5cae89d2104ff645cc6147d1064d1dc241b0d91fff29144d4a3399fa6dcadef` | 包名 `com.exomind.app`、版本码 `6056`、ABI 与仓库稳定调试签名。未验实体设备保数据升级 |
| β56 Android x86_64 | `21449c9fb6625e864a465dc0edaca5f16aa05dbf5941284468a5e854310657f5` | 同包名、版本码和证书。Android 34 模拟器原生探针响应 `unchecked`，WebView 受控转写通过。没有真机麦克风或语言包结论 |
| Windows 提醒修订 | `be1961ecd1f8da61ad9b4ecbba4cf1a9e18655ec8f46ed9eaca25ee89fdafb79` | 以 β56 应用源码单独构建。全新资料、原候选保存的规则、重启、未触发与去重读回 |
| Windows 多窗口修订 | `f628452b872c660926b3942cca07f676121d57915ff9c991b843068e89378046` | 独立桌面、真实双进程和多 WebView。含同档双作者、交接与旧版持锁恢复，未含提醒修订 |

后两份 EXE 均未签名。两份本机试验通过不代表组合后的新候选已做整包验收。每次换包应分离资料根、应用目录、WebView 数据和日志。不要将实验程序指向日用档案。

## 复盘与反例

| 容易误判之处 | 判定方法与必须保留的反例 |
|---|---|
| 最后收到的事件就是当前活动 | 先满足全部父节点，只在可以重放的节点间比较有效时间和稳定 ID。回归同毫秒反馈后串行开始、较新分支已结束后旧开始迟到、旧缓存重算和不同到达顺序。[时间块测试](../../crates/exomind-core/tests/timeblocks.rs) |
| 迁移测试失败就放宽生产校验 | Windows 检出使合成 SQL 夹具换行变化。仅在[夹具入口](../../crates/exomind-core/tests/timeblock_migration.rs)规范化，保留生产恢复保护 |
| 重启后仍有时钟变化标记，所以当前样本无效 | [真实 Host 手动时钟](../../crates/exomind-beta-host/tests/timeblock_clock.rs)证明跨进程标记可持续存在。额外比较当前服务、截止代次和连续样本。用实际程序在跨点前重开，配合已错过、暂停、回拨、后台四个反例 |
| 保存了规则或写了标记就表示提醒成功 | 比较装载、资格、跨点、去重、横幅与播放各步。首次运行不进设置，旧配置不添加日志字段，重启再读。关闭记录只对应主动关闭。[工作区回归](../../tests/unit/beta/foreground-reminders.test.tsx) |
| 看到日志展开就表示切换布局也能保留 | 浏览器可在异步 `toggle` 事件送达前卸载旧节点。源码收尾时改为在激活动作中保存选择，再验证键盘展开和立即缩窄。[浏览器回归](../../tests/visual/timer-deadline.spec.ts)。上表的提醒 EXE 早于这项界面修订 |
| 两个窗口来自同一设备，所以作者相同 | [两个持久 Host](../../crates/exomind-beta-host/src/peers/member_tests.rs)完成真实登录授权，只替换网络字节路径。两个窗口分别发送，逐条核对界面署名和 Host 的 `author_id`。清空编辑器不能证明已提交 |
| 登录页能显示或按钮已隐藏就说明权限正确 | 未登录窗口直接调用业务接口应失败。原窗变为等待后，旧请求、错误票据、迟到确认都不得借用新身份。隐藏的抽屉不能阻塞空闲交接，仍在听写时必须保留原窗。[会话用例](../../src-tauri/src/beta_window_sessions/tests.rs) |

## 复测与接续

在仓库根运行。共享开发目录使用独立输出，Windows 资源与命令监督见[迭代门禁](beta-iteration-guards.md)。

```sh
bun run build:web
node node_modules/vitest/vitest.mjs run --maxWorkers=1 tests/unit/beta/foreground-reminders.test.tsx tests/unit/beta/window-login.test.tsx tests/unit/beta/window-session.test.tsx tests/unit/beta/native-startup.test.tsx tests/unit/beta/main-workspace-client.test.tsx
cargo test --locked -j1 -p exomind-beta-host --test timeblock_clock -- --test-threads=1
cargo test --locked -j1 -p exomind-beta-host --lib identity_login_needs_explicit_pin -- --test-threads=1
cargo test --locked -j1 -p exomind --no-default-features --features custom-protocol,beta-native-only --lib windows_book:: -- --test-threads=1
```

2026-12-28 先在独立提醒版跑过 7 文件 56 项，再从实际待提交内容导出源码，排除并行设置工作。隔离快照的 Web 构建、163 文件 1492 项单测、12 项 Host 集成、21 项多 Host 回归和 144 项 Windows Beta Native 测试通过。前期共享工作区的 164 文件 1495 项包含另一组设置测试，且早于展开状态修订。不同批次的计数不能相加。

静音 Edge 首轮在 5 秒内未确认到点音，后续三个诊断样本和五轮原用例都确认了提前与到点两次起播，首轮原因未证实。另一轮发现日志展开状态在缩窄时丢失。补上节点卸载反例并修复后，17 项完整交互和 3 轮共 6 项计时复跑通过，未放宽断言。独立 EXE 的截图脚本也曾中断，修复脚本后重新跑完整流程。

下一份组合候选需重新绑定源码与制品，复测主窗交接跨越提醒点时只有一个执行者、同档异身份的作者和恢复流、移动端保数据升级。macOS 与 Linux 的重复启动、后台唤醒、物理听感、跨设备在线发现和持续响铃都需独立证据。候选构建、公开发行和设备操作分别授权。
