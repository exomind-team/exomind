# β55 日用交接：提醒、启动与输入

## 先确认装的是哪份程序

2026-12-26。这里分开记录两种来源：**锁定候选**和**最新源码内部验证构建**。两者都保留 β55 身份，不能混写成 β56，也不能写成公开发行。

### 锁定候选 β55

应用源码是 `f6edb5787d9a6a2b4e1174dc40447deaeda9d742`，构建请求是 `bef2e07fde17c81c0d1f41b73be87ad4143b4346`。[四平台构建](https://github.com/exomind-team/exomind/actions/runs/51897552673)通过；[同一请求的源码合同](https://github.com/exomind-team/exomind/actions/runs/51897552708)未通过。历史结果保持不变，后续修复不改写历史 run。

| CI 产物 | 字节 | SHA-256 |
|---|---:|---|
| Windows x64 debug EXE | 54,756,864 | `ea07b69aed33dacaeaf5eac1807a4a5f76de81501f777f1384dadd715ca6a38d` |
| Android arm64-v8a debug APK | 63,166,585 | `323031addbd6060fb26e3435eddddc56f9e57e1613a6875e5f0af3a45251c4af` |

### 最新源码内部验证构建

最新源码是 `8530134e8c6acd9c3af81cdae0f39a88d7737467`，通过[显式 immutable dispatch 的 Beta Build Validation](https://github.com/exomind-team/exomind/actions/runs/51942323000)构建；没有修改候选锁。`build-info.json`、文件哈希和用户测试说明保存在本机交付目录，不进入仓库。该构建的版本仍为 `0.6.0-beta55`，Android 稳定包 `com.exomind.app`、versionCode `6055`，因此它是“最新源码的 β55 内部验证包”，不是 β56。

| 平台 | 文件 | 字节 | SHA-256 |
|---|---|---:|---|
| Windows x64 debug EXE | `ExoMind-0.6.0-beta55-windows-x64.exe` | 54,756,864 | `04bce23ca838d209497f87012cf48596506d8aaf1a1a365b618b024ec87c067a` |
| Android arm64-v8a debug APK | `ExoMind-0.6.0-beta55-debug-arm64-v8a-8530134e8c6a.apk` | 63,170,681 | `a56c921b9304ca9217933353272a1318e25aa767afa45e8ec51b4f0d31e56613` |
| Android x86_64 debug APK | `ExoMind-0.6.0-beta55-debug-x86_64-8530134e8c6a.apk` | 72,497,270 | `51afa86d5559e0857b4e4180dd4049bf498a42b500799e4566d0c53dc2589fb0` |

两个 APK 的签名指纹均为 `c5bcdb845b672b53ec4067f2541b17876e7f180a21d9db05cb8d9c97dbb9f210`。CI 已核对包名、ABI、versionCode 和签名；这批制品的 `runtime_tested=false`、`upgrade_tested=false`、`published=false`，不能代替真机安装和保数据升级验收。源码合同 [#51940952011](https://github.com/exomind-team/exomind/actions/runs/51940952011) 的 `source-contracts` job 成功，但 macOS peer-recovery 被取消，整体 run 为 failure。

Android 稳定包 `com.exomind.app`。相同包名、版本和 ABI 不能替代证书核对；普通本地 debug 包与仓库签名包不同，不能靠卸载、清数据或降级解决。候选构建和内部验证构建都不等于公开发行。

## 提醒：实际触发与试算分开

设置中搜索“提前5分钟”或“闹钟”。确认显示的档案与本机，再看“下次前台提醒”。`prepare-five` 默认启用，匹配**超过 5 分钟、到点继续**的倒计时，且本机须持有本次到点资格。正计时没有截止点。定时提醒按本机星期重复，不要求有倒计时。切换工作区页面不停止消费，不等于可以关掉主窗口。

要听到提前音，先检查规则的动作与音源，再检查本机计时提示音开关。内置提前规则选用 `ring-10`；关闭本机声音时仅显示横幅。选择系统默认声也只显示横幅，因为这个前台消费者尚未接入系统默认声。“已请求播放”不是播放成功回执。

- **前台规则**：[设置](../../src/beta/BetaReminderRulesSettings.tsx)按档案和设备保存，[工作区消费者](../../src/beta/foreground-reminders.tsx)使用已有时间块快照。提前和定时规则可显示横幅、请求应用播放，不登记 Android 系统闹钟或结束时间块。空闲、延后和零偏移自定义动作只供试跑。
- **时间块到点**：[Core 投影](../../crates/exomind-core/src/timeblocks/alerts.rs)经 [Native](../../src-tauri/src/beta_native_deadlines.rs) 交给 [Android](../../crates/exomind-android-timeblock-end-alert/android/src/main/java/BetaDeadlineAlerts.kt)。[投递计数](../../crates/exomind-android-timeblock-end-alert/android/src/main/java/BetaDeadlineDelivery.kt)可来自前台应用音起播或系统通知提交，不能推断系统已经显示、扬声器可听或用户确认。Android 原生前台到点使用固定应用素材，后台声音受通知渠道和系统策略约束。桌面原有[结束提示音](../../src/beta/timeblock-end-sound.ts)也不等于常驻闹钟。
- **试算**：固定时钟下 09:30 开始、25 分钟、到点继续，提前、到点、延后示例分别为 09:50、09:55、09:57。这里只检验规则计算，不检验真实时间或权限。

**设备观察**：在获准的规则页建立临时静音规则。先演练取消，后保存每天 15:04。前台横幅在设备当地 15:04:00 可见，单次观测距目标约 860 ms；下一次显示次日 15:04。关闭测试横幅、停用并核实下次消失，删除测试规则，复核原四个开关和滚动位置。没有更改实际时间块。392 CSS px 下，输入区、规则表单、横幅未见横向裁切。

**现场检查原则**：锁屏策略字段与前台观测矛盾时，不凭单一字段操作。先核对唯一获准设备、当前用户锁屏、Activity、前台焦点、空闲和输入状态，无法确认即停。记录区有可见行不证明所有历史和原件已同步。合成档案、实际安装包与本人验收须分开记录。

## 如何回归

- [身份入口](../../tests/unit/beta/management-entry.test.tsx)：有未发送记录时，分别从“提到我”和“管理 → 成员与来源”检验切回本机身份与确认登录。不能只看按钮，检查没有调用变更接口，草稿和编辑器仍在；清空后再测可用。只读会话不得落在空白署名页。此处是界面保护，不是后端授权重构。
- [浏览器的身份与提及路径](../../tests/visual/beta-member-references.spec.ts)：“打开我的身份 → 成员与来源”和点击消息内的 `@成员` 进入管理页，后者只展示目标成员。“当下 → 更多 → 提到我”才打开收件对话框。分别核对关闭后仍是原编辑器和原草稿、收件项不重复且定位到对应消息。
- [快速启动](../../tests/unit/beta/quick-start-focus.test.tsx)：固定时长和正计时共用名称、最后有效分钟数和到点策略。切换和普通 Enter 不启动；已有活动块时不重复提交。
- [引用和批注](../../tests/unit/beta/message-integration.test.tsx)：定位到同一档案的目标事件不代表所引文字与原选区吻合；仅含附件时分别核实附件信息。长串换行必须在[真实消息列](../../tests/visual/beta-citation-layout.spec.ts)检查几何，不能只看页面根宽度。

## 最新源码修订与内部验证包（仍为 β55 身份）

以下四项修订已进入源码 `8530134e8c6acd9c3af81cdae0f39a88d7737467` 和内部验证构建 `51942323000`；它们不在早先锁定候选 `f6edb578` 的 β55 包中。

- [启动检查](../../src/beta/BetaNativeStartup.tsx)：Native 未注册可返回 `false`；[窗口来源检查](../../src-tauri/src/beta_native.rs)还可能拒绝请求。只对只读的 `beta_native_ready` 自动重查，只认本轮可见时返回的布尔 `true`。前台累计 30 秒，调用 3 秒无响应时允许一次替代检查；窗口来源拒绝只复核一次。手动停止、后台、旧轮迟到及超时后均不得提前读档或写系统栏。开发模式 StrictMode 的额外挂载曾掩盖首包问题，须另在生产 Web 资源上只替换 IPC。首次失败后点重查能进入是现场现象，未锁定唯一原因。
- [格式化粘贴](../../src/beta/composer-commands.ts)：点“更多输入工具”，在“剪贴板”上右键或长按；快捷键默认 Ctrl+Alt+V，加 Shift 为代码。测试不能只替换旧选择器。用真实 Markdown 渲染核对自己的前文在引文外，外部第一行和后续行都在引用中。非行首只补必要结构换行，避免无条件前置空白段落。末尾偏好、选区、一次撤销、读取期间有新稿时拒绝覆盖分别验证。
- [听写落稿](../../src/beta/BetaCitationEditor.tsx)：预览是临时节点。按钮持有焦点时，清掉预览并重建正文，会使浏览器仍留在编辑器内的选区缩到开头。不能用这个位置覆盖失焦时保存的草稿偏移。用[保留实时选区的单测](../../src/beta/BetaCitationEditor.test.tsx)和[浏览器实际输入](../../tests/visual/beta-daily-handoff.spec.ts)核对预览、最终位置、一次撤销、重做与直接续写，不要用 `End` 掩盖光标问题。

**本机复现与复测**：用生产 Web 资源模拟 Android 入口的首包异常、无回应、临时来源拒绝、未注册和持续拒绝，五组均未提前读档或设置系统栏。日用浏览器回归先发现身份、提及、听写在两种宽度下的六处失败。修正路径后，真实键入再听写仍会打乱文字顺序。修复编辑器后，开头、中间、末尾与整段填充四个光标样本及六个原失败场景均通过。浏览器使用合成档案和本机识别替身，不证明真实麦克风、识别服务或移动端输入法行为。

**最新源码回归证据**：全量 Beta UI 为 156 个文件、1,401/1,401；CI feature 集合为 16 个文件、136/136；配置中的 5 个浏览器文件为 44/44；生产 Web `tsc` 与 Vite build 通过。两轮旗舰 DeepSeek 独立静态盲审均 PASS。上述均是源码/合成环境证据，不等于真实 EXE 运行、APK 安装、真机升级、后台唤醒或物理声音通过。

## 最新源码制品的用户实测入口

[最新源码 Build Validation #51942323000](https://github.com/exomind-team/exomind/actions/runs/51942323000)提供 Windows x64 raw debug EXE、Android `arm64-v8a` APK 和模拟器 `x86_64` APK。下载时以同一 run 的 `build-info.json` 和 SHA-256 为准；不要把历史 β55 构建的哈希套到新源码。

Windows 首次实测先创建新的绝对数据根，再在同一进程环境设置 `EXOMIND_BETA_DATA_DIR` 后启动 EXE。隔离冒烟通过前不要使用日用根；测试结束移除该环境变量。Android 使用 `arm64-v8a` 真机包或 `x86_64` 模拟器包，包名仍是 `com.exomind.app`、versionCode `6055`。安装前核对目标设备空闲、没有未保存草稿或在途时间块；遇签名、包名、版本或 ABI 不符立即停止，不卸载、不清数据、不降级。该批制品尚未做真实安装和升级验收。

建议按“冷启动 → 听写开头/中间/末尾 → 引用/代码粘贴 → 未发送草稿下的身份/提及 → 可删除的前台提醒规则 → 已知快捷键穿透反例”顺序记录。真实麦克风、Android 输入法、系统通知、后台/锁屏/Doze、进程重启、物理声音和保数据升级分别取证，不能合并为一个“通过”。

## 仍需现场验收和后续工作

- 自定义规则只适用于当前档案、应用可见且状态连续的场景。隐藏、重启、运行代次改变或快照相隔超过 2 秒时，跨过的触发点可能错过，不补发。配置损坏时停止消费，不用默认规则覆盖用户选择；持续损坏没有自动修复路径，不能建议清除应用数据。需要另行设计保留原值、明确确认的恢复动作。
- 下次签名候选分别验证真实提前五分钟、跨天重复、物理出声、系统通知渠道与点击定位。前台、后台、锁屏、系统回收、用户明确停止与重启不能合并为一个“通过”。权限拒绝时，后台一次性到点未取得回执并不表示系统会自行重新排队。后续桌面配置、持续响铃和明确停止见[共享策略与平台边界](../architecture/beta-reminder-boundaries.md)。
- 用独立档案验证身份切换阻塞、启动失败恢复、输入法与剪贴板。不要为验收变更日用档案。需要物理试铃时先确认时间窗和停止方式。
