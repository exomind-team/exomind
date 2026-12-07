# Repo Agent Workflow

> 面向源码工作目录 Agent 的技术操作细节。是否必须执行某条规则，以 [AGENTS.md](../../AGENTS.md) 为准。

## 默认开发环境（Termux / Web-first）

1. 默认开发环境是 **Termux**，默认执行链路是 **Web-first**（先保证 Web 端功能正确）。
2. 0.6 Beta 的前端改动先使用 Vite 与合成内存档案，涉及提交、复制或文件字节时再使用独立数据根的 Beta Host。
3. 涉及原生能力时，在目标 Windows／Android 候选上继续验证。
4. 按本次启动输出核实 Web 和 Host 的监听地址。多实例分配独立端口和数据根。见[快速上手](quickstart.md)。

## Issue 修复标准链路

1. 先在 issue 评论中给出方案与验收链路，再开始编码。
2. 新功能必须先补失败测试（单测 / E2E），再写实现，再跑通过。
3. 在已获准的 worktree 中按该产品线的[快速上手](quickstart.md)准备依赖，Beta Web 验证使用根项目的 Bun 工具链。
4. 端到端测试优先使用 `tests/e2e/playwright.issue*.config.ts` 的独立端口配置，避免污染主开发端口。
5. 完成后给出测试证据（命令 + 通过结果）并同步到 PR / Issue 评论。
6. 执行中必须维护任务清单，持续更新进行中 / 完成状态。
7. 默认执行顺序：先改代码，再编译 / 测试，再启动服务联调，再提交推送。

重复缺陷、共享写入、原生/网络与生命周期变更，按
[Beta 迭代门禁的预防规则](beta-iteration-guards.md#重复缺陷的预防规则)
记录所有者、其他入口、在途结果及反例。任务修改范围和持续行为约束分别选择；
不要为旧任务白名单制造的误报修改产品实现。源码、候选、设备与人审结果分别记录。
中文文档/报告必须按 UTF-8 落盘并回读；本机 PowerShell 文本管道不自动保证传给外部
解释器的源码仍是 UTF-8。脚本退出 0 不证明中文或发布正文正确，优先结构化补丁/明确编码文件。

### 编译与测试（默认 Node 链路）

```bash
npx tsc --noEmit
npx vitest run <相关测试>
```

### 依赖锁文件（根 `bun.lock` 纳入版本控制）

根 `bun.lock` **必须提交**。CI 只拿得到 `package.json`，没有锁文件时每次构建都可能解析到不同的传递依赖；β33 首次构建即因此失败：`@noble/hashes` 的 `^2.0.1` 漂到 2.5.0，其 `digest(): Uint8Array<ArrayBuffer>` 使用 TypeScript 5.7+ 的泛型 typed array，在项目锁定的 `~5.6.2` 下把元素类型折叠成 `unknown`，七个文件报 TS18046。

**为什么纳入**：npm、pnpm、yarn、bun 四个生态的官方文档一致要求应用型仓库提交锁文件（`npm ci` 更以「缺锁即失败」为语义）；本仓库的 `packages/mcp/bun.lock` 与 `website/bun.lock` 一直是被跟踪的，根目录只是历史例外。Renovate/Dependabot 会在锁文件存在时自动开 PR 更新它，所以「提交锁文件 = 升级噪音」并不成立。

**为什么不全钉死**：锁文件已经固定了整棵解析树；保留其余 `^`/`~` 范围，升级才会以可评审的锁文件 diff 出现，而不是变成一堆没有语义的版本常量。只有经过验证必须锁的两项显式钉死（`@noble/hashes@2.0.1`、`@types/node@25.3.3`）。

**生成规则**：用 CI 的 `BUN_VERSION` 生成，且指定官方 registry（`bun install --registry https://registry.npmjs.org`）。本地 1.3.14 写出的锁可能被 1.3.8 判为需更新；用国内镜像会让锁里写进镜像 URL，把镜像依赖带进 CI。

**门禁**：`bun install --frozen-lockfile` 在**锁文件缺失时不报错**（Bun 官方行为），所以 Beta 构建在安装前先跑 `bun scripts/dev/verify-lockfile.ts verify`——缺锁、非 Bun 格式、或钉死项漂移都会非零退出；锁与 `package.json` 不同步则由 `--frozen-lockfile` 自身失败。安装后 `report-installed` 打印实际版本，便于下次漂移一行定位。

### Windows 有限命令的执行监督

构建、测试等可能长时间运行的有限命令，使用 [supervised-command 合同](../../scripts/dev/supervised-command-contract.md) 的后台启动/短查询模式，明确总时限与无进展时限。任务输出直写自有日志，不能让子孙进程继承工具输出管道并靠 EOF 判定结束。

```text
bun scripts/dev/supervised-command.ts start --config <绝对配置路径>
bun scripts/dev/supervised-command.ts status --dir <本次独立产物目录>
bun scripts/dev/supervised-command.ts cancel --dir <同一产物目录>
```

启动回执不等于成功；以同一 runId 的终态、退出码及自有 Job 清理确认判断完成。工具观察超时后先查询同一 run，不自动重开；超时也不代表已完成的副作用回滚。无法核验进程归属时拒绝终止，禁止按镜像名/端口全局清理。启动器、独立看门狗及业务命令各有有限截止；宿主休眠或 UI 回传异常不能计作正常构建时间。

捕获的stdout/stderr默认合计上限32MiB，可用`maxOutputBytes`显式设置1KiB–1GiB；
超限以`output_limit`结束自有Job，正常退出0也不能覆盖超限结果。SDK包装进程应继承
监督器捕获句柄，另写文件不在该预算内。读取正在增长的日志用
`bun scripts/dev/bounded-log.ts <绝对文件> [最大字节]`，默认4KiB、最多64KiB，
只读一个文件长度快照；不要用可能追着增长文件读到新EOF的`Get-Content -Tail`。
输出有界不代表已脱敏，原始日志仍只在受控证据目录中检查。

若外层工具先返回会话 ID，先短轮询收取启动器回执或明确失败，再转去其他工作；不能因后台命令已有独立监督，就让已结束的启动器在工具界面长期显示运行。常规启动调用可等待20秒，后续观察仍保持短调用。

内存密集步骤仍执行现有 Windows 资源门禁并串行；后台启动并不授权并行编译/测试。长驻开发服务应有明确、有限的验收会话及独立生命周期，不把它伪装成永不结束的构建。

### 联调服务启动（Web-first）

从[开发快速上手](quickstart.md)选择内存档案或真实 Beta Host。前端显示合成档案标识后可开始界面走查。需要服务端行为时，在明确的独立测试根启动 [Beta Host](../../crates/exomind-beta-host/README.md)。

### 服务可用性验证

对该实例实际公布的 loopback 地址请求 `GET /beta/v1/hello`，确认协议、设备和本次 runtime。业务验证使用目标档案的合法授权与实际读回。跨端和原件验收另查[复制合同](beta-multiorigin-sync.md)。

## GitHub 评论发布与纠错章程（Windows / PowerShell）

1. 所有 PR / Issue 评论默认使用**简体中文**撰写；仅在线程已有明确英文要求时才切换语言。
2. 禁止直接用 PowerShell here-string、管道拼接或内联字符串把评论正文直接喂给 `gh pr comment` / `gh issue comment`。
3. 正确发布方式必须是：
   - 先把评论正文写入临时 Markdown 文件（UTF-8）
   - 本地回读该文件，确认语言、措辞、换行、代码块都正确
   - 再使用 `gh ... --body-file <temp-file>` 发布
4. 评论发布后必须二次验证：
   - 用 GitHub API 回读刚发布的评论正文，例如 `gh api repos/<owner>/<repo>/issues/comments/<id> --jq .body`
   - 确认线上存储的正文仍是**可读的简体中文**
5. 若发现评论正文语言错误、编码损坏或信息丢失：
   - 必须**编辑原评论本体**修复，不要新增一条“更正说明”评论替代
   - 编辑原评论时同样遵守“临时文件写入 -> 本地回读 -> GitHub 回读”的完整链路

## jj (Jujutsu) 兼容规范

**优先级**：开发者本机安装了 `jj` 时优先使用 `jj` 管理版本，否则沿用 Git。两者 colocated 共存，操作同一个 `.git` 仓库。

**不可变原则**：已推送到远端的提交视为不可变。不允许修改远端 bookmark（含）之前的修订。

### 常用命令

| 用户说 | jj 命令 | Git 等价 | 说明 |
|--------|---------|---------|------|
| 拆分 | `jj split` | `git rebase -i` | 将当前 change 拆成多个 |
| 描述 | `jj describe -m "..."` | `git commit -m "..."` | 给已有 change 写描述 |
| 推送 | `jj git push` | `git push` | 推送 bookmark 到远端 |
| 撤销 | `jj undo` | `git reset` | 撤销上一步操作 |
| 查看状态 | `jj st` / `jj log` | `git status` / `git log` | 查看工作区 / 历史 |
| 新建修订 | `jj new -m "..."` | `git commit`（空提交） | 封存当前 change，开始新 change |

更多 Git / worktree 规则见 [docs/development/git-spec.md](git-spec.md)。

## Multi-Agent 协作最佳实践

1. 仅在任务可拆成 **2 个及以上相互独立子问题** 时启用 multi-agent；共享同一文件或强顺序依赖的问题优先单线程处理。
2. 主代理（Lead）负责关键路径：复现问题、维护计划、合并结论、最终改码与验收；子代理优先做只读分析或在明确边界内修改。
3. 拆分任务时按领域分工，例如：`Tauri window`、`React/Tailwind shell`、`tests`、`runtime/service`，避免多个 agent 同时编辑同一文件。
4. 不直接信任子代理“已修复 / 已通过”的口头结论；主代理必须重新检查 `git diff`、运行测试并在真实运行环境复核。
5. 提交前由主代理统一做 verification：至少覆盖相关 `tsc`、`vitest`、`Playwright` 或真实窗口 / 截图复核。

## 图标刷新命令

- 全量刷新（推荐）：`bun run icon:all`
  - 用途：以 `src-tauri/icons/icon.svg` 为母版图生成 Tauri + Web 全部图标，并同步 `src-tauri/app-icon.png`
- 分步命令（按需）：
  - `bun run icon:tauri`
  - `bun run icon:sync-source`
  - `bun run icon:web`

## 发布流程

0.6 Beta 验证制品使用[构建指南](../../BUILD.md)中的候选锁和 Beta Build Validation。公开版本采用下列 tag 流程，规则维护在[发布治理 Skill](../../skills/release-governance/SKILL.md)。

| Tag 格式 | 产出 | Release 类型 |
|---------|------|-------------|
| `v0.4.0` | GitHub Release assets + GitHub Pages `preview` 元数据 | Pre-release（预览版） |
| `v0.4.0 promotion` | 同一 tag / 同一 commit，仅切换 GitHub Release `prerelease=false` 并刷新 GitHub Pages `release` 元数据 | 正式版 |

```bash
# 先对候选 ref 跑完整四平台构建；此模式不创建 Release
gh workflow run release.yml --ref <candidate-ref> -f validate_release=true
gh run watch <run-id> --exit-status

# 验证全绿后，才进入默认预览发版入口
bun run release:build --dry-run
bun run release:build

# 手动 fallback 仅在明确需要从已对齐版本文件推 tag 时使用
bun run build:tag
```

版本号规范：

- 唯一版本号格式：`0.x.y`
- 唯一 tag 格式：`v0.x.y`
- `preview / release` 只作为 GitHub Release 状态与 GitHub Pages 元数据视图
- 有功能 / 修复：bump patch
- 纯资源变更（图标等）：不单独 bump，随下一个功能版本一起发
- 四平台只构建预验证全绿后，必须下载该精确候选的 Windows 与 Android 产物，完成同版本 PC/Android 发布前实测：新装空状态和从上一日用版本升级两条路径都要覆盖发现、PIN 配对、EventLog live sync 与 snapshot/backfill。任何一项失败都不得推 tag。
- 只有 tag 触发的 `Build & Release` 四个平台构建和 `create-release` 全绿，才算发版成功
- 手工上传资产或单独通过 `Sync Release Pages` 不能覆盖失败的发布 CI；已公开 tag 不移动，修复后使用下一个 patch

公开发布说明规范：

1. 发布前先按 release-governance 产出 `给使用者看的摘要` 和第一段 `What Changed / 本次变化`。
2. 官网和下载页优先使用“我们作为贡献者也在使用 ExoMind”的口吻，简体中文先行；英文提交标题、依赖名、CI 术语和内部模块名只放到 `Developer Notes / 工程证据`。
3. 如果某版只是构建、下载、依赖或发布流水线修复，就诚实写成“发布/下载可靠性修复”，不要包装成产品功能。
4. 正式发版是 promote 既有 tag：在 GitHub Actions 手动执行 `workflow_dispatch`，传入 `promote_tag=v0.x.y`，然后确认 GitHub Pages 的 `release` / `preview` 元数据和官网 changelog 都已同步。
