# 远程 Agent 交接：邮箱协议与技能包

本文件规定如何把外心的工作交给另一台设备上的 Agent（例如 GPT），并把它做出来的东西安全地收回来。**通道是文件邮箱，不是隧道**：本机不开放入站连接，远端不需要 Git／Rust／Node／网络，也不需要与我们实时对话。

配套方法论与本机脚本来自 `remote-agent-relay` skill；本文件只固定外心这一侧的具体约定。

## 1. 边界

- **可以交出去的**：源码阅读与修改、文档、测试补强、方案与 demo。β28 的整体工作适合；β27 的「已定性修复」适合。
- **必须留在本机的**：设备验收、候选出包、用户反馈分诊、任何需要真机或体感判断的结论。
- **绝不进入包的**：凭据与 token、用户档案、原件字节、真实截图、私聊内容、`.env`、密钥文件、本机绝对路径清单。
- **默认不随包的**：现场反馈台账（含真实设备 ID 与用户私人记录）、`references/maintenance/` 等含本机路径的维护材料。需要具体现场证据时，按单条脱敏摘录补发。
- **单一写入方**：一轮之内同一条分支只有一个写入方。远端写、我们只读；我们写、远端只读。
- **临时合作，不带仓库**：这是任务级、一次性的协作。包里只放完成本轮任务所需的裁决与参考，**不发送仓库文档、提交历史或完整源码**。对端需要额外上下文时在回传里说明用途，由我们判断是否补发脱敏摘录。

## 2. 目录与角色

```text
handoff/                      # 建议放在仓库之外，例如 G:/exomind-handoff
  outbox/<job_id>/            # 交给远端
    job.json
    package.zip
    package.sha256
    REMOTE-AGENT.md
  inbox/<job_id>/             # 远端放回
    return.zip
    RETURN-MANIFEST.json
    CLEANUP-RECEIPT.json
  jobs/<job_id>/              # 本机工作副本
    job.json
    INTAKE-REPORT.json
    verdict.md
```

`job.json` 里的 `lease.expires_at` 是租约；过期或出现 `REVOKE` 文件时远端必须停止并清理。

## 3. 工作单内容

`package.zip` 解包后至少包含：

```text
00-START-HERE.md        # 本轮目标、非目标、允许改动路径、验收命令
ENVIRONMENT.md          # 能力声明（能否构建/测试/运行/设备）
job.json                # 机器可读的工作单副本
docs/plans/2026-11-30-requirements-decisions.md   # 用户裁决
docs/plans/2026-11-30-user-annotations.md         # 40 条批注原文
skills/                 # 技能包，见第 4 节
ui-references/          # 文字化的界面参考；不放原始截图
```

`ENVIRONMENT.md` 必须如实写：

```json
{
  "can_read": true,
  "can_write": true,
  "can_build": false,
  "can_test": false,
  "can_run": false,
  "can_device": false,
  "notes": "不假设 Git/Rust/Bun；不得自行安装；不得声称完成构建或设备验收"
}
```

能力为 false 时，远端只能编辑与提出命令，不能声称跑过。

## 4. 技能清单

技能位于本机 `C:\Users\56506\.claude\skills\`。打包时复制目录内容，**排除 `.git`**，保留 `LICENSE` 与 `references/`。

| 技能 | 版本／提交 | 文件数 | 大致体积 | 作用 | `SKILL.md` SHA-256（前 16） |
|---|---|---:|---:|---|---|
| `do` | `944761b` | 2 | 0.1 MB | 多步骤任务执行方法论 | `5cb6ea0012a68008` |
| `qiushi-skill` | `1.2.0` / `dcf5742` | 62 | 5.9 MB | 求是方法论合集（调查研究、矛盾分析、集中优势兵力等） | 入口为 `skills/*/SKILL.md`，示例 `arming-thought`：`37df972c0655c014` |
| `arc137-dev-standard` | `0.5.0` | 17 | 0.7 MB | ARC137 开发规范；含「可配置能力与推荐默认值」 | `8423e080f9e83196` |
| `arc-ui-design` | `0.8.0` / `5f5c99d` | 31 | 2.7 MB | UI/UX 原则、渐进披露、状态呈现与验收 | `a3c78e4604861004` |
| `agent-spec-tool-first` | — | 2 | 0.1 MB | 任务合同 CLI 工作流 | `c517e922a252ad3d` |
| `agent-spec-authoring` | — | 2 | 0.04 MB | `.spec.md` 合同写作 | `ecb127a2bcf89794` |

说明：

- `qiushi-skill` 上游为 `HughYau/qiushi-skill`（MIT）；打包时保留其 `LICENSE` 与 `README.md`。
- `arc137-dev-standard` 的 `references/maintenance/` 含本机路径与判例出处，**远端包默认排除该子目录**，只发运行时加载需要的 `SKILL.md` 与 `references/` 其余部分；如需出处再单独授权。
- 其余技能如需完整 `references/`，按同一规则复制。
- 每次打包都要在 `package.sha256` 之外，另写一份 `SKILLS-MANIFEST.json`（名称、提交、文件数、入口哈希），供远端核对版本。生成脚本：`G:\exomind-handoff\tools\gen_manifest.py`。

## 4.1 打包前的脱敏检查

`G:\exomind-handoff\tools\` 下有三个脚本，按顺序跑：

| 脚本 | 作用 |
|---|---|
| `redact_ids.py <src> <dst>` | 把 `设备 abc12345…`／`profile …`／`原件 …` 形式的稳定 ID 前缀替换为 `DEVICE-1`／`PROFILE-1`／`ORIGINAL-1`，保留不同设备的区分 |
| `scrub_paths.py <src> <dst>` | 把 Windows 绝对路径替换为 `LOCAL-PATH/<文件名>` |
| `gen_manifest.py <pkg-root>` | 生成 `SKILLS-MANIFEST.json` |

打包后必须复查三项，任一非零就不发：

```powershell
# 1) 绝对路径
grep -rIl 'H:/A137442|C:/Users' <pkg> | Measure-Object -Line
# 2) 真实设备/档案前缀
grep -rIl '<device-prefix>|<profile-prefix>' <pkg> | Measure-Object -Line
# 3) 令牌与明文口令
grep -rIn 'sk-[A-Za-z0-9]{16,}|ghp_[A-Za-z0-9]{20,}|Bearer [A-Za-z0-9._-]{24,}' <pkg>
```

已知误报（2026-11-30 对端核验）：技能测试夹具里的 `task-boundaries` 会命中 `sk-` 形态；YAML 的 `name: ...` 会被盘符正则误判。复核时按上下文排除，不改技能内容。

## 5. 打包与回收命令

脚本在 `C:\Users\56506\.claude\skills\remote-agent-relay\scripts\handoff_relay.py`。

```powershell
# 1) 建立工作单
python "C:\Users\56506\.claude\skills\remote-agent-relay\scripts\handoff_relay.py" init `
  --job-dir "G:\exomind-handoff\jobs\JOB-20261130-01" `
  --job-id JOB-20261130-01 --project exomind --base-sha <40-hex> `
  --title "β28 需求与界面方案" --purpose design `
  --ttl-hours 72 --task "输入界面五版 demo"

# 2) 打包（package-dir 是已经拼好的 staging 目录）
python "C:\Users\56506\.claude\skills\remote-agent-relay\scripts\handoff_relay.py" pack `
  --job-dir "G:\exomind-handoff\jobs\JOB-20261130-01" `
  --package-dir "G:\exomind-handoff\staging\JOB-20261130-01\pkg" `
  --outbox "G:\exomind-handoff\outbox" --include-media

# 3) 回收
python "C:\Users\56506\.claude\skills\remote-agent-relay\scripts\handoff_relay.py" intake `
  --job-dir "G:\exomind-handoff\jobs\JOB-20261130-01" `
  --return-zip "G:\exomind-handoff\inbox\JOB-20261130-01\return.zip" `
  --base-dir "H:\A137442\Develop\AGI\exomind" `
  --staging "G:\exomind-handoff\jobs\JOB-20261130-01\staging"
```

`--include-media` 只在需要交付 demo 截图／音频样本时使用；默认排除媒体。

**包内 `job.json` 的 `package` 块是打包前快照**：它不可能包含自己的最终哈希。权威值只看 `outbox/<job_id>/package.sha256` 与外层 `job.json`；派发消息里写实际哈希，并明确「包内旧哈希不得用于拒包」。不要在打包后为追哈希反复重打。

## 6. 回传契约

远端必须返回：

```text
RETURN/
  REPORT.md              # 做了什么、为什么、权衡（Carmack 风格）
  RESULT.json            # 每条任务的状态、命令、退出码、产物哈希
  CHANGED-FILES/         # 只放新增/修改文件，保持相对路径
  PENDING-VERIFICATION.md
RETURN-MANIFEST.json     # 每个文件的 path/bytes/sha256
CLEANUP-RECEIPT.json     # 删除与遗留清单
```

只有 `REPORT.md`、没有 `RESULT.json` 的回传视为未完成。`RESULT.json` 中被标为 `ran:false` 的命令一律按「未运行」处理，不能当通过。

## 7. 本机验收

1. `intake` 校验每个文件哈希，输出 `INTAKE-REPORT.json`。
2. 人工审阅 `REPORT.md` 与 diff；把改动应用到本地 staging 副本。
3. 本机跑关键测试与 CI；设备项留在本机。
4. 在 `verdict.md` 写接受或返工；返工只发失败项与反馈，不重发整包。

## 8. 默认决策表（远端不得为此提问）

| 情形 | 默认 |
|---|---|
| 命名、文件布局 | 沿用相邻代码与 `AGENTS.md`；无先例时取最小改动 |
| 测试放哪 | 与现有同类测试同目录；无同类时放 `tests/unit/beta/` |
| 失败时先回退还是先修 | 先保证主路径；不确定就回退并在 `REPORT.md` 说明 |
| 需要新依赖 | 不安装；在 `PENDING-VERIFICATION.md` 提出并说明理由 |
| 文档语言 | 简体中文；代码注释沿用文件现有语言 |
| 无法判断的产品取舍 | 按文档中已写明的默认；没有默认则记录问题，不自行发明规则 |

## 9. 第一轮建议

先做一个**校准轮**：挑一个小的、可逆的 β28 子项（例如某个文档或测试补强），走完整往返，观察它是否遵守边界、是否真的运行了能运行的命令、报告质量如何。校准通过后再交整块需求与五版 demo。

## 9.1 Demo 并置

对端回传包含多个 `index.html` 时，不直接给用户看 ZIP；先生成单文件画廊：

```powershell
python -I "G:\exomind-handoff\tools\make-demo-gallery.py" `
  "<RETURN/T1 目录>" "G:\exomind-handoff\concepts\gallery-<job>.html" `
  --title "<轮次 · 主题>"
```

- 每个 demo 作为一张卡片，在 `sandbox` iframe 的 `srcdoc` 中运行，互不影响；
- 每张卡片标题取该 demo `README.md` 的第一行；
- 支持 1/2/3 列切换；768px 以下自动单列；
- 生成后用 `html_render` 直接在会话里呈现，用户可滚动与切换列数；
- iframe 高度为 520px，内部滚动；若 demo 依赖 `100dvh`，在 iframe 内是固定高度，不影响。

## 10. 对接线程与联络规则（2026-11-30）
远程派单的额度、窗口与回传核验由 T3 线程 [GPT交接包](t3-thread://v2/39db5963-d5de-4afe-8832-523d6ce52c9f/75d25416-3517-4a42-ac15-07e733bcfe0f) 对接。这是**临时合作**，不是长期仓库协作；**仓库文档不发送到远程**。

当前约定：

- **包冻结**：`JOB-20261130-01` 保持 `status=packed`，不重打、不上传。
- **派单三条件**：对端两个专用会话出首轮结果、额度余量可接、明确回复「可派」。
- **变更通知（主线）**：外心任务在对端的状态变更、需要裁决、产物就绪、额度/窗口变化，由对端主动发消息；我们收到即回，不等周期。
- **主动联络**：只在包内容变更（附新 sha）或对端要补材料时发消息；日常不刷屏。
- **拆包**：额度紧张时可拆 T1／T2／T3 三小包逐个派，默认整包。
- **单一写入方**：对端执行期间，本仓库同一分支只读；回传先入 `inbox/` 再验收。

## 11. 参考

- `remote-agent-relay` skill：`references/handoff-contract.md`、`references/safety.md`、`references/industry-patterns.md`。
- 需求来源：[2026-11-30 需求裁决与用户原始批注](../plans/2026-11-30-requirements-decisions.md)。
- 源码协作规则：[AGENTS.md](../../AGENTS.md)；计划索引：[docs/plans/README.md](../plans/README.md)。