# β32 后续反馈归档：电量、同步速率、附件管道与重试

2026-12-07。来源：β 日用巡检 2026-12-06 夜至 2026-12-07 凌晨（seq 1208–1232）。用户裁定：**除已交付的两处修复外，其余全部归档**；不派工、不出包，等后续排期。

两处已修复的内容见下节；四个议题（电池、附件管道、同步速率、日界）保留为此后设计输入。

## 已交付：两处零风险修复

| 反馈 | 事件 | 修复 |
|---|---|---|
| 系统栏横幅常驻、无恢复入口 | 1214、1215 | 横幅新增「重试」「忽略」；重试重新调用 `mobile_fullscreen_set`，成功后横幅自行消失；忽略只影响本视图，不宣称设置已应用。见 `src/beta/BetaDisplayWarning.tsx`、`src/beta/use-mobile-display-warning.ts`。 |
| 附件校验链路重复整文件重算 | 1230 的前半 | `NativeFileSourceStore.verifySource` 在源已 `Ready` 时直接复用 `seal` 记录的摘要，不再调 `beta_finish_local_source` 重算；`Copying`/`Frozen` 仍照旧密封。见 `src/beta/native-source-store.ts`。 |

**横幅判读修正**：此前巡检推测「Activity onResume 已把系统栏设对」，源码不成立——`exomindFullscreen` 默认 `false`，Activity 只重放当前字段（`scripts/dev/android-manifest-permission-lib.ts:443-466`）。横幅反映的是启动那次 JNI 调用失败，不一定代表当前全屏状态错误。设置页本来就有全屏开关（`settings-registry.tsx:237`），缺的是横幅层面的恢复入口，现已补上。

## 归档议题（不派工）

### 1. 后台耗电（1225，P1，用户首次明确归因）

用户原话：「电量占用，外心是元凶。这比微信还狠，后续需要性能优化、遥测/日志（类似 OpenSwipe 那种）等等，重点分析后台时的性能占用在哪里」。

按可省电量排序的候选（源码核对，均未设备实测）：

| # | 机制 | 频率 | 位置 |
|---|---|---|---|
| 1 | 时间块控制器 1 Hz 轮询，每次 5 个 native 命令（`status` → `snapshot` 内含两次 `status` → 结尾 `status`） | 1 次/秒，后台不停 | `src/beta/timeblocks-controller.ts:103-107`；`src/beta/timeblocks-client.ts:18-23` |
| 2 | Android 到点提醒循环 | 1 次/**500 ms** | `src-tauri/src/beta_native_deadlines.rs:311` |
| 3 | 该循环每 tick 同步写 SharedPreferences（`commit()`），零截止时也照写 | 500 ms/次 ≈ 每天 17 万次 | `crates/exomind-android-timeblock-end-alert/android/src/main/java/BetaDeadlineAlerts.kt:156-158,214` |
| 4 | 前台保活服务在 runtime 启动时无条件开启，之后无人关闭 | 常驻 | `src-tauri/src/lib.rs:483-491`；`beta_native_deadlines.rs:196-213` 只管理自己那一路，初值 `false` |
| 5 | mDNS `MulticastLock` 从 `onCreate` 持到 `onDestroy` | 常驻 | `scripts/dev/android-manifest-permission-lib.ts:191-206` |

现有 `BetaDiagnosticsPanel` 只有 cpu / memory / storage（`src/beta/diagnostics-client.ts:43-52`），没有电量与后台唤醒维度。**先补遥测，再谈优化**；优化项需逐条设备实测，不接受源码推断作为结论。

### 2. 附件管道（1228、1230、1231 合并）

三条大概率同源：附件从选中到对端可见，中间串了串行队列、多阶段校验与同步阻塞。

- **1230 校验链路**：`attachment-progress.ts` 定义 7 个阶段；一张 2 MiB 图在 native 路径上实际经历 4 遍完整字节遍历（导入 hash+copy → `verifySource` 整文件重算 → 写入 stage → `verify_stage` 整文件重算）。其中「导入 hash」与「verifySource 重算」的重复已在本轮消除；`verify_stage` 的独立重算保留（暂存副本可能被篡改，这是完整性设计，不是冗余）。后续可讨论的仍是：按大小分级、后台并行、可见进度与取消语义。
- **1231 重试占地方**：`BetaAttachmentProgress.tsx:14-19` 的「等待自动重试（N/3）」与 `BetaAttachmentCard.tsx:88` 的「分享未完成，请重试或关闭面板」都会占用卡片空间；具体是哪一处需要用户截图才能定责（截图未读）。
- **1228 同步 30 秒未到**：未定位驱动节奏，需要设备、档案、版本三上下文；与 1230 同属一条主线。

建议作为一个「附件管道」议题整体设计，不分别打补丁。

### 3. 日界「一天从几点开始」（1232）

用户裁定：**这是《生活记录》插件的事**，已转交该线程思考（2026-12-07）。外心侧的同构点记录在此备查：`period-window.ts:141-169` 按本地零点切日，无「一天从几点开始」的概念；`reminder-rules.ts` 的 `idle_day` 是「几点检查空闲」，与日界是不同概念。若外心将来跟进，它属于 D19 的档案级分层，而非设备级偏好。

## 明确不做

- 本轮不出包、不改版本号、不触发构建。
- 不实现跨设备自动 modal（沿用 β32 结论）。
- 不基于源码推断写性能结论；所有优化项需设备数据支撑。

## 验证记录

- `tsc --noEmit`：0
- 新增 `tests/unit/beta/mobile-display-warning.test.tsx`（6 条）与 `native-source-store.test.ts` 追加 3 条（Ready 复用、Frozen 密封、取消短路）
- Beta 全量：**125 文件 / 1030 测试通过**（β32 基线为 124 / 1021）

## β33 出包（2026-12-07）

- 版本 `0.6.0-beta33` / versionCode `6033`；应用源码 `dcc8d89d`，构建请求 `65cb54b2`
- [Beta Build Validation #47764880893](https://github.com/exomind-team/exomind/actions/runs/47764880893) 成功（10m36s，四平台 + resolve-source 全绿）
- [Beta Source Contracts #47764880975](https://github.com/exomind-team/exomind/actions/runs/47764880975) 成功
- Windows x64 51,494,912B `c148ef0d…4871`；Android arm64 58,979,955B `de910544…f0d5`；Android x86_64 67,303,024B `09c7a49f…7c70`
- 下载位置 `C:\Users\56506\Downloads\ExoMind-Beta33-65cb54b2\`

**首次构建失败与修复**：β33 第一次构建（`47762614378`）在 `bun run build:web` 的 `tsc --noEmit` 阶段失败，七个文件报 TS18046，全部是本轮未触碰的旧文件。根因是根目录 `bun.lock` 被 gitignore、CI 只能从 `package.json` 重新解析：`@noble/hashes` 的 `^2.0.1` 解析到 2.5.0，其 `digest(): Uint8Array<ArrayBuffer>` 使用 TypeScript 5.7+ 的泛型 typed array，在项目锁定的 `~5.6.2` 下把元素类型折叠成 `unknown`。在干净目录复现：2.5.0 出现全部七个错误，2.0.1 一个都没有。修复为显式钉住 `@noble/hashes` 2.0.1 与 `@types/node` 25.3.3（`dcc8d89d`），随后构建通过。

## β34 依赖可复现性（2026-12-07）

用户裁定：依赖可复现性按业界惯例**纳入**，而非继续忽略。

**做了什么**

- 根 `bun.lock` 恢复跟踪（`.gitignore` 移除 `/bun.lock`）。锁文件用 CI 同版 bun 1.3.8、`--registry https://registry.npmjs.org` 生成；其中 `@noble/hashes@2.0.1`、`@types/node@25.3.3` 已固定，没有任何镜像 URL（resolved 为空＝默认 registry）。
- CI 门禁 `scripts/dev/verify-lockfile.ts verify`：缺锁、非 Bun 格式、钉死项漂移都会非零退出。它单独存在的原因：`bun install --frozen-lockfile` 在**缺锁时不报错**（Bun 官方行为），实测 exit 0 且静默安装；锁与 `package.json` 不同步才由 `--frozen-lockfile` 自身失败（实测 exit 1）。
- 安装后 `report-installed` 打印 `@noble/hashes` / `@types/node` / `typescript` 实际版本。
- 其余 62 个范围为可变依赖**不钉死**：锁文件已固定整棵树，升级走可评审的锁文件 diff。

**门禁自证**：临时分支 `tmp/gate-proof` 删除 `bun.lock` 后 workflow_dispatch 构建 `47772924707`——`android`、`linux-x64`、`macos-arm64`（及 windows）全部在 `Verify the dependency lockfile is committed and pinned` 一步失败，日志为 `bun.lock is missing. CI installs must be reproducible…`，后续步骤全部 skipped。证明门禁真实生效，随后分支已删除。

**出包**：版本 `0.6.0-beta34` / versionCode `6034`；应用源码 `000fc49d`，构建请求 `3f562d53`

- [Beta Build Validation #47776209221](https://github.com/exomind-team/exomind/actions/runs/47776209221) 成功（12m22s，四平台 + resolve-source 全绿）
- [Beta Source Contracts #47776209133](https://github.com/exomind-team/exomind/actions/runs/47776209133) 成功
- Windows x64 51,494,912B `e96f912b…f266e`；Android arm64 58,979,955B `487c2e3a…dbd33e`；Android x86_64 67,303,024B `05fa193c…cdb13a02`
- `build-info` 的 `source_sha` 为 `000fc49d`，PE `ProductVersion/FileVersion` 与 APK `versionCode 6034` 均已核对；实测 SHA-256 与 `build-info` 一致
- 下载位置 `C:\Users\56506\Downloads\ExoMind-Beta34-000fc49d\`

**清理**：删除 `ExoMind-Beta31`、`ExoMind-Beta33`（各自之后被取代；β33 一度在运行，用户随后改用 β34 前保留即可），保留下载目录中的 β34。

## β35 到点机制（2026-12-08）

用户裁定：1295 保留默认 `soft`（到点不收）但要可感知 + 明确结束入口；1308 让手机也有应用内到点音、不能双响；1276 同步延迟先不改逻辑、待补现场信息。

**修了什么**

| 反馈 | 修复 |
|---|---|
| 1295 到点不收却没有提示 | 计时条与计时卡改为依据 Host 确认的 `deadline_reached` 显示「到点继续」。此前只按本地 `work_ms` 与 `duration_ms` 相减判断超时，服务端确认到点后界面仍显示「专注中」。见 `src/beta/timeblocks-controller.ts` 的 `isSoftCountdownOvertime`、`BetaNowStatusBar.tsx`、`BetaNowTimerDock.tsx`。 |
| 1295 结束入口深藏 | 计时卡的「结束」直接就地打开反馈表单，不再经由记录抽屉；抽屉自己的反馈入口保持不变，修掉了同一请求让两处各开一个反馈框的重复。 |
| 1308 手机按了没声 | Android 由同一个原生投递入口 `deliverDeadlineAlert` 选择声音来源：前台用 `MediaPlayer` 播放与 WebView 相同的内置素材（不走 WebView 自动播放限制，也不依赖通知权限），应用音启动成功时系统通知静音；后台或启动失败仍交给系统通知渠道。桌面路径未改。 |
| 空闲计时条点击无反应 | 点击展开就地「快速启动」，填名称与时长即可开始，不打开记录抽屉。 |
| 同步页阶段不清 | 区分「同步请求处理中」「正在同步记录」「上次数据同步确认」，并给单台设备可复制的脱敏诊断（只含状态、时间、计数，不含设备身份、地址或档案内容）。 |
| 提醒偏移显示 | 不足一分钟的偏移按秒显示，`-10` 不再是「提前 0.16666666666666666 分钟」。 |

**复审发现并修掉的构建阻断**：抽取 `deliverDeadlineAlert` 时 `postNotification` 丢失了 `NotificationManagerCompat` 局部变量，Kotlin 编译会直接失败。本地无法验证 Gradle（`src-tauri/gen/android` 未生成），由 β35 的 CI android 任务实际编过证明修复有效。

**验证**：`tsc --noEmit` 0；Beta 单测 1030 通过、7 条既有失败与 β34 基线一致；Playwright 13/13（含新增 `timer-deadline.spec.ts`、`timer-quick-start.spec.ts`）；`beta-build-request` 29/29。

**出包**：版本 `0.6.0-beta35` / versionCode `6035`；应用源码 `c74ad66f`，构建请求 `4a4b0a1c`

- [Beta Build Validation #48038495536](https://github.com/exomind-team/exomind/actions/runs/48038495536)：`resolve-source`、`android`、`windows-x64`、`linux-x64` 成功；`macos-arm64` 在队列中被取消，故整 run 结论为 failure。本机只取 Windows 与 Android。
- Windows x64 51,515,392B `aedcedd0…0a6a1c`；Android arm64 61,388,862B `18117fb2…c607bf79`；签名者 `c5bcdb84…9b2f10`（仓库密钥，与 β34 一致）
- 实测 SHA-256 与 `build-info` 一致；PE `ProductVersion` 与 APK `versionCode` 已核对
- 下载位置 `C:\Users\56506\Downloads\ExoMind-Beta35-4a4b0a1c\`

**安装**：桌面版装到 `C:\Users\56506\AppData\Local\ExoMind\beta35\`，并修复了指向 `F:\` 已不存在路径的桌面快捷方式。手机端 ADB 静默安装被小米 `INSTALL_FAILED_USER_RESTRICTED` 拒绝，改用 `pm install -r -d -g --user 0` 完成覆盖安装（不改系统「USB 安装」开关）；方法已记入 [Android playbook](../development/tauri-android-windows-playbook.md#5-覆盖安装-apk)。装后回读 `0.6.0-beta35` / `6035` 并对设备端实际渲染截图核对。

**未验**：Android 实际发声、前后台切换去重、静音与勿扰行为仍需真机验收；`macos-arm64` 未出制品。

**已知遗留（未改）**：Android 到点音固定播放 `dang` 素材，不读应用内的提示音预设与音量关闭开关；即使 `countdownEndSoundEnabled` 关闭，前台仍会响。用户 2026-12-09 裁定：目标改为「手机后台也按配置发声」，实施方案见[提醒：手机后台按配置发声](2026-11-25-beta-iteration-after-user-review.md#提醒手机后台按配置发声)，本项不在 β35 内补。

## 用户实测确认（2026-12-09）

- **时间块反馈侧边栏问题已解决**：用户实测确认，点击计时卡「结束」不再打开记录抽屉，就地表单正常工作。对应 `488a3ab3` 的 `BetaNowTimerFeedback` 与 β35 的 `beta-now-status` 计时条路径。
- **桌面与手机均已升级 β35**：用户确认两台设备都已更新。

## 巡检记录（2026-12-09）

范围 2026-12-08 15:41 → 12-09，新增 97 条记录，仅 1 条产品反馈。

- **seq 1335**（手机版时间块浮层不按秒更新）：**源码层面已闭合**。β27 无计时条组件（`BetaNowStatusBar.tsx` 在 `452bed08` 之后引入）；β35 计时条有 1 秒 tick，浏览器实测在会推进 `work_ms` 的夹具下采样 `00:09→00:08→00:07→00:06→00:05`（5 采样 5 值）。测试夹具另有两处行为，**不是产品缺陷**：mock 的 `start` 动作后 `work_ms` 恒为 0、`visual=1` 模式故意跳过 tick（视觉基线需要静态画面）。
- 其余 96 条为个人记录（服务器 CVE、学工系统、Acrobat 分发、AirHand 远程等），按来源边界不转发为产品问题。
- seq 1422（「后续性能跟功耗再优化，至少达到微信水平」）与已归档的电池议题同源，无新信息。
