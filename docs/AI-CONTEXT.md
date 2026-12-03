# ExoMind 0.6 · 版本与维护入口

核对日期 2026-12-04。本页回答三个问题：应该运行哪条产品线、哪个候选包含这项改动、该从哪里验证。首次开发从[快速上手](development/quickstart.md)进入；按功能查资料使用[文档导航](README.md)。

## 当前阶段

`dev-0.6` 的日用反馈基线是 **β27**（#31，实际构建提交 `2d4e166f`）。**β28** 输入区已出包：构建 `46802456854`，源码 `232fd29a`（含 `f9a76e35`），版本 `0.6.0-beta28` / versionCode `6028`。**β29** 主面板与提醒规则已出包：构建 `47130788036`（attempt 2），源码 `bc9ade66`，版本 `0.6.0-beta29` / versionCode `6029`。**β30**「当下」页已按 integrated-final 重建并出包：构建 `47181910083`，源码 `452bed08`，版本 `0.6.0-beta30` / versionCode `6030`；β29 的旧「当下」页已被用户打回，β30 取代其 UI。**β31** 宽屏与计时条已出包：构建 `47205948558`（Linux/macOS attempt 2），源码 `bcacf650`，版本 `0.6.0-beta31` / versionCode `6031`；恢复可折叠桌面侧栏与满宽日志，计时条支持底栏/顶栏与展开/忽略，桌面图片预览改为下载。四版 Windows/Android 制品均已下载核验，待设备验收。产品优先级、32 条批注及验收条件由[批注后迭代计划](plans/2026-11-25-beta-iteration-after-user-review.md)维护。β27 第一轮已收束；#31 已包含第二批四个主要提交，`a47974cf` 与 β28 输入区已随 β28 构建出包。见[第一轮实测清单](plans/2026-11-25-beta27-round1-closeout.md)。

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
| β27 第二批 | `401d8d7e`/`a42ea51f`/`e95083a6`/`27e22949` 已随 #31；`a47974cf` 已随 β28 构建 `232fd29a` | 消息就地定位/标签/引用 Markdown、时间块名称+备注/提醒重试、运行范围持久化、别名测试已在 #31；`scrollIntoView` 保护（`a47974cf`）已随 β28 构建出包。[源码合同](https://github.com/exomind-team/exomind/actions/runs/45624555297) · [分层验收](development/beta-iteration-guards.md) |

源码版本看 [Beta 配置](../src-tauri/tauri.beta.conf.json)，请求打包的应用提交看[构建锁](../.github/beta-build-candidate.json)，已构建的包以对应 run 的产物及 build-info 为准。日用验收看具体设备、操作和回读。公开分发单独查 [GitHub Releases](https://github.com/exomind-team/exomind/releases)：在上述核对日，Latest 标记为 `v0.4.23`，`v0.5.1` 标记为 prerelease，β27/β28/β29/β30/β31 通过 Actions 分发验证制品。跨批次更新时应同时核对这四类证据。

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
