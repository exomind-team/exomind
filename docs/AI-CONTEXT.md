# ExoMind 0.6 · 版本与维护入口

候选核对日期为 2026-12-28。公开分发记录以 GitHub Releases 实际状态为准。首次开发从[快速上手](development/quickstart.md)进入，按功能查资料使用[文档导航](README.md)。

## 当前阶段

**锁定候选为 `0.6.0-beta56`。** Windows 多窗口与前台提醒诊断属于后续开发，不包含在原候选中。

### β56 构建与公开预览

| 核对对象 | 可复查的证据 |
|---|---|
| β56 应用源码 | [26360c1b](https://github.com/exomind-team/exomind/commit/26360c1bcb1925b2a30b08f4aacbd0c48c023053) 的 [Beta 配置](https://github.com/exomind-team/exomind/blob/26360c1bcb1925b2a30b08f4aacbd0c48c023053/src-tauri/tauri.beta.conf.json)声明 `0.6.0-beta56`、Android `versionCode=6056`。行为与实测范围见[β56 交接](development/beta56-validation-and-handoff.md#从用户操作找到对应版本) |
| 构建请求 | [af87fcd4](https://github.com/exomind-team/exomind/commit/af87fcd42aa457183822613d7c7a64b9a2e8d3fd) 更新[候选锁](../.github/beta-build-candidate.json)。`source_ref` 与 `expected_sha` 均为 `26360c1bcb1925b2a30b08f4aacbd0c48c023053` |
| 验证结果 | [Beta Build Validation 52177829751](https://github.com/exomind-team/exomind/actions/runs/52177829751) 的 Windows x64、Linux x64、macOS arm64、Android 构建通过。[Beta Source Contracts 52177829596](https://github.com/exomind-team/exomind/actions/runs/52177829596) 的源码合同及三平台 peer 恢复作业通过 |
| 公开预览 | [Preview v0.6.2](https://github.com/exomind-team/exomind/releases/tag/v0.6.2) 发布说明标明来源为 β53，提供 Windows、Linux、Android 资产。其它版本以 [Releases](https://github.com/exomind-team/exomind/releases) 中对应标签和实际资产为准 |

历史构建和实测边界见 [β55 交接与复测](development/beta55-reminders-and-startup.md)。

β45 及 β44 的交接、身份、语音和同步材料保留为历史验收证据，不再作为当前候选入口。新候选优先以候选锁、源码 SHA、对应 Actions run 和设备回读为真值。

[β44 修订路线及制品](plans/2026-12-14-beta44-daily-collaboration.md#交付记录) · [身份与提及（替代交接的方向）](development/2026-12-15-identity-and-mention.md) · [交接（降级为实验）](development/beta-handoffs.md) · [β43 制品](plans/2026-12-13-beta43-idle.md#候选制品) · [压力与功耗手册](development/beta-heavy-profile-performance.md) · [多端同步路线图与重启措施](plans/2026-12-13-beta-sync-roadmap.md)

**2026-12-15 方向调整**：交接不再进入主路径。用户裁定轻量级消息总线不承担任务状态机；后续以「身份 + 提及（`@XX`）」替代，见[身份与提及](development/2026-12-15-identity-and-mention.md)。β44 已有的交接记录保留可读，不新增。2026-12-25 的多身份、事件消息通知、系统通知与自动化接入路线见[路线图](plans/2026-12-25-identity-notification-roadmap.md)，当前仍为规划。

电脑异常重启后复核了原配对和移动端读回。**提交唤醒与在途补查属于 β43 之后的源码**。复测请区分[设备现场](plans/2026-12-13-beta43-idle.md#日用电脑异常重启后的回读)和[三端副本的时延对照](plans/2026-12-13-beta43-idle.md#β43-出包后的提交唤醒)。

## 候选与验收入口

产品优先级与 32 条批注见[批注后迭代计划](plans/2026-11-25-beta-iteration-after-user-review.md)。β27 第一轮已收束，β35 时间块反馈就地表单已由用户确认。[第一轮实测清单](plans/2026-11-25-beta27-round1-closeout.md) · [β35 到点机制](plans/2026-12-07-beta-feedback-archive.md#β35-到点机制2026-12-08)

| 核对对象 | 可复查的版本 | 证据能回答的问题 |
|---|---|---|
| β26 日用基线 | `0.6.0-beta26`，应用源码 `87d510bc`，构建请求 `7438a0ae`，Android versionCode `6026` | 四平台构建和该批次交付记录。[构建 #27](https://github.com/exomind-team/exomind/actions/runs/45320820956) · [冻结基线](plans/2026-11-24-beta27-feedback-investigation.md#β26-冻结基线) |
| β27 首个焦点修复 | 应用源码 `f0ab0fbf`，构建请求 `7cfa90f8` | 四平台构建，Windows EXE 已按该批次的来源、build-info 和 SHA-256 核验交付。[构建 #28](https://github.com/exomind-team/exomind/actions/runs/45537104031) |
| β27 键盘更新候选 | `0.6.0-beta27`，应用源码 `5e704ec8`，构建请求 `ac682eab`，Android versionCode `6027` | Windows x64、macOS arm64、Linux x64、Android 构建均成功。同一构建请求的源码 CI #101 失败，后续 `4a241ceb` 的 #102 通过。设备验收按实际制品记录。[构建 #29](https://github.com/exomind-team/exomind/actions/runs/45548377937) · [源码 CI #101](https://github.com/exomind-team/exomind/actions/runs/45548377895) · [#102](https://github.com/exomind-team/exomind/actions/runs/45553925101) |
| β27 第一轮可测构建 | 实际构建提交 `2d4e166f`（构建锁 `14c34093`，dispatch 覆盖）；构建验证 `45624168457`（制品名带 `2d4e166f`） | 图片分享（`dfb2b73c`）、预发送（`e5c61220`）、时间块结束提示与通知文案（`8077d0f7`）、快捷退出作用域（`14c34093`）、键盘 fallback（`5e704ec8`）；第二批的 `401d8d7e`、`a42ea51f`、`e95083a6`、`27e22949` 也已包含。不包含 `a47974cf` 与 `f9a76e35`。四平台构建成功；设备待验。[构建 #31](https://github.com/exomind-team/exomind/actions/runs/45624168457) · [源码 CI #103](https://github.com/exomind-team/exomind/actions/runs/45588938602) · [#104](https://github.com/exomind-team/exomind/actions/runs/45596484811) |
| β28 输入区构建 | `0.6.0-beta28`，构建提交 `232fd29a`（含 `f9a76e35` 与版本/文档更正），构建验证 `46802456854`，Android versionCode `6028` | 纯文本 citation markers、回复/批注、图片/视频/音频/文本预览、文件打开/分享、引用呈现三态；四平台成功。Windows x64 51,462,656B，SHA-256 `a632ce67a1df0e3877b39d510643fc3048336067e4c701c31da64458f3a5a71d`；Android arm64 58,947,187B，SHA-256 `956de65b8208625ac31b08ef0251a913159f54cebafcab74a9523f498e5dd1e4`，versionCode 6028。已下载核验，待设备验收。[构建 #46802456854](https://github.com/exomind-team/exomind/actions/runs/46802456854) · [源码提交](https://github.com/exomind-team/exomind/commit/f9a76e352d0a49e7c1f166e1af2b63b1dd87dc1d) |
| β29 主面板与提醒规则构建 | `0.6.0-beta29`，应用源码 `bc9ade66`，构建请求 `02a3b61f`，构建验证 `47130788036`（attempt 2），Android versionCode `6029` | r04 主面板三视图（工作台/活动流/专注）与安静模式、r03 提醒规则三布局（列表/时间轴/分组）与固定时钟试跑、设置搜索入口；四平台与 source contracts 全绿。Windows x64 51,470,848B，SHA-256 `f5f7809d3d14672c9a44802e09625a64518d76289cf74d7f796bca7939ee868f`；Android arm64 58,955,379B，SHA-256 `39a7e5c5d26aa2e59d3d344a205f6677202c7c6595309770710432a97936ce33`，versionCode 6029。已下载核验，待设备验收；提醒规则尚未接入 Host 调度，试跑不会创建真实时间块。[构建 #47130788036](https://github.com/exomind-team/exomind/actions/runs/47130788036) · [源码提交](https://github.com/exomind-team/exomind/commit/bc9ade666663387ac5b480912442f93f432350d5) |
| β30「当下」页视觉重建 | `0.6.0-beta30`，应用源码 `452bed08`，构建请求 `2b353455`，构建验证 `47181910083`，Android versionCode `6030` | 按 integrated-final 重建 560px 日志列：图标顶栏（主题/同步/设置/更多）、消息时间线、两列附件卡（图片缩略图、视频首帧、音频波形）、时间块状态条与胶囊输入；记录/时间块/检索/周期/导出移入抽屉。新增视觉自动化 `tests/visual`（4 视口 × 8 项，32/32），Beta 全量 122 文件 1008 测试通过。四平台构建、Beta Source Contracts `47181881604` 与 Grant Layout `47181881537` 全绿。Windows x64 51,487,232B，SHA-256 `4e4621e47a0fb1e6752960b4507377efc002b596fbc08246f548067e77762962`；Android arm64 58,971,763B，SHA-256 `a60823f27c85a73075a2a2c3def89301bb4fc9bd446c7303bf61fab84c2e4e22`，versionCode 6030。已下载核验，待设备验收。[构建 #47181910083](https://github.com/exomind-team/exomind/actions/runs/47181910083) · [源码提交](https://github.com/exomind-team/exomind/commit/452bed085133f6d0271af4079876656fcff421a7) |
| β31 宽屏与计时条 | `0.6.0-beta31`，应用源码 `bcacf650`，构建请求 `20ccb1c2`，构建验证 `47205948558`（Linux/macOS attempt 2），Android versionCode `6031` | 宽屏恢复可折叠侧栏，日志填满剩余宽度；桌面同步/设置回到侧栏，顶栏只保留主题与更多。手机计时条默认底栏，可设顶栏；点击可展开计时卡或忽略；展开卡显示实时 mm:ss、暂停/继续与进度，空白处收起，右侧唯一按钮只控制时间。移除空闲输入框的语音/Enter 提示。桌面图片预览的分享改为下载，原生保存对话框默认 Downloads。Beta 全量 124 文件 1012 测试通过，视觉 32/32 与布局变体 6/6。Windows x64 51,490,816B，SHA-256 `06506b35b66ba090304c449871cda196ecfcd56cbcfecf5f57593c9bf217c643`；Android arm64 58,975,859B，SHA-256 `aad0a31583c1a0d3fa4e6a4255a7546684e4b7f38ecf3f70fc7a0423b62fb106`，versionCode 6031。已下载核验，待设备验收。[构建 #47205948558](https://github.com/exomind-team/exomind/actions/runs/47205948558) · [源码合同](https://github.com/exomind-team/exomind/actions/runs/47205925315) · [源码提交](https://github.com/exomind-team/exomind/commit/bcacf6500d2e4e96c21b68b91270efa7426ec0bf) |
| β32 搜索、计时反馈与分享 | `0.6.0-beta32`，应用源码 `33e731b5`，构建请求 `0c0ac0a9`，构建验证 `47385123064`，Android versionCode `6032` | 顶栏「搜索记录」图标打开记录抽屉并聚焦输入；手机计时卡的「结束」独立于暂停/继续，结束后打开反馈表单；journal 图片/文件卡片与图片预览接入 native share，`navigator.share` 仅回退；删除无引用的 `BetaWorkspaceView`。Beta 全量 124 文件 1021 测试、视觉 32/32 与 7/7 通过。Windows x64 51,494,912B，SHA-256 `8a917f1c62f8ee2cb8dda42a490176573fcf3d825ee631b18c78fed87021df0e`；Android arm64 58,975,859B，SHA-256 `1d1cb83377b6be0177ddb1a8ebdd64693afcabba4f2a654e86dccceaeb43a8e8`，versionCode 6032。已下载核验，待设备验收。四个后续范围见[β32 后续计划](plans/2026-12-05-beta32-follow-up-scopes.md)；β32 后的现场反馈与已修复项见[β32 后续反馈归档](plans/2026-12-07-beta-feedback-archive.md)。[构建 #47385123064](https://github.com/exomind-team/exomind/actions/runs/47385123064) · [源码合同](https://github.com/exomind-team/exomind/actions/runs/47385099046) · [源码提交](https://github.com/exomind-team/exomind/commit/33e731b5c513f1a7b74193c1a6e6ce779f9efa1c) |
| β33 横幅恢复与附件校验提速 | `0.6.0-beta33`，应用源码 `dcc8d89d`，构建请求 `65cb54b2`，构建验证 `47764880893`，Android versionCode `6033` | 系统栏横幅新增「重试」「忽略」，失败后不再冻结到页面生命周期；`verifySource` 在源已 Ready 时复用 `seal` 摘要，去掉一次整文件重算（暂存 `verify_stage` 保留）。同时钉住 `@noble/hashes` 2.0.1 与 `@types/node` 25.3.3：CI 无锁解析曾漂到 2.5.0，其 `digest(): Uint8Array<ArrayBuffer>` 与 TS 5.6 不兼容，导致 `bun run build:web` 在七个文件报 TS18046。四平台与源码合同全绿。Windows x64 51,494,912B，SHA-256 `c148ef0d217d350cfb8c0285896cd1cfafb52ea03b9fa1f1dfdcba04567c4871`；Android arm64 58,979,955B，SHA-256 `de910544d39547bb8c221304e3a834d0b2e8d9b49c0df744774b02fbfde3f0d5`，versionCode 6033。已下载核验，待设备验收。归档议题见[β32 后续反馈归档](plans/2026-12-07-beta-feedback-archive.md)。[构建 #47764880893](https://github.com/exomind-team/exomind/actions/runs/47764880893) · [源码合同](https://github.com/exomind-team/exomind/actions/runs/47764880975) · [源码提交](https://github.com/exomind-team/exomind/commit/dcc8d89dd92752803006713c4888093c635604a1) |
| β34 依赖可复现性 | `0.6.0-beta34`，应用源码 `000fc49d`，构建请求 `3f562d53`，构建验证 `47776209221`，Android versionCode `6034` | 根 `bun.lock` 恢复跟踪，CI 在安装前断言锁文件存在、是 Bun 格式、且 `@noble/hashes@2.0.1` / `@types/node@25.3.3` 未被漂移；安装后打印实际解析版本。`bun install --frozen-lockfile` 在缺锁时**不报错**，所以这道门禁单独存在（`scripts/dev/verify-lockfile.ts`），并用一次临时分支的真实构建自证：缺锁时四平台在门禁处失败、后续步骤全部跳过。详见[依赖锁文件](development/repo-agent-workflow.md#依赖锁文件根-bunlock-纳入版本控制)。[构建 #47776209221](https://github.com/exomind-team/exomind/actions/runs/47776209221) · [源码合同](https://github.com/exomind-team/exomind/actions/runs/47776209133) · [源码提交](https://github.com/exomind-team/exomind/commit/000fc49d) |
| β35 到点机制 | `0.6.0-beta35`，应用源码 `c74ad66f`，构建请求 `4a4b0a1c`，构建验证 `48038495536`，Android versionCode `6035` | soft 到点后继续但界面显示「到点继续」；计时卡就地结束并开反馈；空闲计时条就地快速启动；Android 前台用 `MediaPlayer` 播同一素材、成功则系统通知静音（后台或失败仍交系统）；同步页区分请求中/正在同步并给脱敏诊断。`macos-arm64` 在队列中被取消，未出制品。声音开关对 Android 到点路径尚未生效（固定 `dang`）；用户 2026-12-09 把目标改为「手机后台也按配置发声」，见[提醒策略](plans/2026-11-25-beta-iteration-after-user-review.md#提醒手机后台按配置发声)。详见[反馈归档](plans/2026-12-07-beta-feedback-archive.md#β35-到点机制2026-12-08)。[构建 #48038495536](https://github.com/exomind-team/exomind/actions/runs/48038495536) · [源码提交](https://github.com/exomind-team/exomind/commit/c74ad66f) |
| β27 第二批 | `401d8d7e`/`a42ea51f`/`e95083a6`/`27e22949` 已随 #31；`a47974cf` 已随 β28 构建 `232fd29a` | 消息就地定位/标签/引用 Markdown、时间块名称+备注/提醒重试、运行范围持久化、别名测试已在 #31；`scrollIntoView` 保护（`a47974cf`）已随 β28 构建出包。[源码合同](https://github.com/exomind-team/exomind/actions/runs/45624555297) · [分层验收](development/beta-iteration-guards.md) |

**β40 配对恢复候选（2026-12-11）**已通过构建和源码合同。应用源码为 `53058b1c`，构建请求 `5b8255de`，Android versionCode `6040`。Windows x64 和 Android APK 已下载并校验。手机与 Windows 实测通过身份核验并写入成员，最终确认中断后手机缺路由，双端资料读回待验。[制品与实测记录](plans/2026-12-11-beta40-easytier-device-validation.md) · [配对故障与源码修复](plans/2026-12-11-peer-pairing-delete-and-repair.md#五β39-复查后的验收修订)

**β41 三端实测（2026-12-12）**。应用源码 `58013d26`，构建请求 `a495483b`，[四平台构建 #49](https://github.com/exomind-team/exomind/actions/runs/48961885999) 通过。Android ARM64 包名和签名与 β40 一致，versionCode `6041`。电脑、手机、平板同版，用户清空历史配对、重新配对并放行 Windows 入站后，首次确认记录同步恢复。电脑侧两份配对均收到最终确认，首轮复制水位一致。后续电脑新增事实已获平板确认，另一端确认仍落后。小原件续传和旧配对原地升级待验。[现场证据与边界](plans/2026-12-11-beta40-easytier-device-validation.md#β41-三端首次恢复) · [后续源码的设备名修订](development/beta-nearby-discovery.md#按名称识别设备)

源码版本看 [Beta 配置](../src-tauri/tauri.beta.conf.json)，请求打包的应用提交看[构建锁](../.github/beta-build-candidate.json)，已构建的包以对应 run 的产物及 build-info 为准。日用验收看具体设备、操作和回读。公开分发单独查 [GitHub Releases](https://github.com/exomind-team/exomind/releases)：当前公开版本仍以实际 Release 列表为准，0.6 预览版必须走独立的 `Build & Release` 四平台构建、`create-release` 和 Pages 同步门禁，不能用内部 Beta Validation 制品代替。

**跨端地址与验证边界**：Android 的具体 VPN／转发配置由系统环境负责，外心 peer 传输层向指定地址发起普通 TCP（`crates/exomind-beta-host/src/peers/transport.rs`）。手机 β40 实测能够经覆盖网预检身份，不能将最终确认中断推定为缺少代理支持。后续源码的[保留配对换址与诊断](development/beta-nearby-discovery.md#从设备同步页恢复配对)不在原 β40 包内。用户 2026-12-09 三次裁定：**不允许内置任何传输**（SOCKS5、EasyTier、SSH 一律不做）、**不实现 T3Code relay**（中心化）、**外心只认地址**。方案改为「发现优先、手填兜底」加地址类型解耦与失败分类，见[只认地址不认传输](plans/2026-12-09-beta-address-not-transport.md)；原始实测见[三端同步调查](plans/2026-12-09-beta-three-device-sync-diagnosis.md)。

## 选择运行入口

| 要做的事 | 入口与数据范围 |
|---|---|
| 纯前端验证 0.6 Beta | 在开发用 Vite 打开 `/beta.html?mock=1`。页面使用合成内存档案，刷新后重建。参见[快速上手](development/quickstart.md)与[前端维护入口](../src/beta/README.md)。 |
| 验证真实提交、档案或 peer | `crates/exomind-core` 持有 SQLite 事实和事务回执。`crates/exomind-beta-host` 检查档案资格并运行服务。测试使用新建独立根。[Host 启动](../crates/exomind-beta-host/README.md) · [Core](../crates/exomind-core/README.md) |
| 验证 Windows 或移动端能力 | Beta Native 用独立配置、`beta-native-only` feature 与 `beta.html`。平台文件、通知、窗口和草稿仲裁从 Native 入口追踪。[构建说明](../BUILD.md) · [Native 工作区](development/beta-native-workspace.md) |
| 接入外部 Agent | `exomind-beta/1` 使用同档案授权。运行地址、授权资格、读取覆盖和写入回执分别验证。[公共 Skill](development/agent-skills.md) · [授权](development/beta-agent-grants.md) |
| 维护既有产品或参考实现 | 根包默认入口 `index.html` 和默认 Tauri feature 对应 Alpha05／旧 Runtime。`crates/exomind-cli` 指向旧 Runtime。`next/` 是独立迁移候选。按所选产品使用对应的根目录和协议。[旧架构](architecture/overview.md) · [迁移候选](../next/README.md) |

## 关键目录

| 责任 | 实现与维护合同 |
|---|---|
| 主窗口、浮窗、时间线和输入 | [`src/beta`](../src/beta/README.md) → [`src/beta-main.tsx`](../src/beta-main.tsx) → Native IPC 或 Beta HTTP；[原件、输入及宿主要求](development/beta-ui-user-requirements.md) |
| Core、Host、Native | [当前架构导览](architecture/README.md)及[首组提交合同](development/v0.6-beta-core-contract.md)。追踪一条记录可从 Host 的 `capture` 到 Core 的 `submit`。 |
| 设备发现与复制 | [发现边界](development/beta-nearby-discovery.md)、[多来源复制](development/beta-multiorigin-sync.md)、[连接持久层](plans/2026-11-22-beta26-b1a-connection-store.md)。成员资格、事件、时间块投影、原件字节分别查证。 |
| 维护与作业规则 | [源码 Agent 合同](../AGENTS.md)、[产品愿景](product/vision.md)、[架构原则](architecture/principles.md)、[Git 与发布](development/repo-agent-workflow.md)。 |
| 规划与历史 | [计划索引](plans/README.md)列出执行入口、待审提案和历史候选证据；[档案索引](ARCHIVE-INDEX.md)保留文档搬迁记录。 |
