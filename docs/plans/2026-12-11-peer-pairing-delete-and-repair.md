# 配对删除的完整语义与配对自检修复

日期：2026-12-11
状态：已实现，270 项宿主测试 + 88 项前端测试通过
上游文档：`2026-12-11-peer-membership-loss-root-cause.md`
相关提交：`f387340a`（claim/pending 清理）、`e43058ad`（配对修复入口）

## 一、实测复核（先纠正上游文档的两处口径）

桌面 β39 的 `host-auth.sqlite3`（只读副本）复核结果：

| 表 | 实况 |
|---|---|
| `peer_members` | 1 行，只有桌面自己 `b4ceb658`（state=ready，generation=1） |
| `peer_claims` | 0 行 |
| `peer_pending` | 1 行，`804d72b2`，**joiner = 桌面 `b4ceb658`，issuer = 平板 `4cac94d0`** |
| `peer_invitations` | 2 行，均为桌面**发出**的新邀请（12-11 生成，`claim_id` 为空） |
| `peer_connections` | 2 行，均 `legacy` / `untested` / `last_success_at_ms=NULL` |
| `peer_network_routes` | 2 行（平板 8 个地址、手机 3 个地址） |
| `peer_environments` | 2 行（平板、手机） |

两处需要纠正：

1. **孤儿 `peer_pending` 不是当前删除路径留下的。** 它的邀请 `expires_at_unix_ms = 1795510095074`，
   即 2026-11-24；而「删除时清 claim/pending」是 `f387340a`（2026-12-09）才有的。
   所以它属于旧版本删配对后残留。当前 `delete_member` 已覆盖 claim/pending，
   缺的是拓扑四表。
2. **`peer_connections` 的 `untested` 与 `last_success_at_ms=NULL` 不代表从没连上。**
   全仓库没有任何非测试代码写 `last_test_state` / `last_success_at_ms`（只有建行时写 `untested`）。
   这两列是**预留但未接线**的观测字段，不能当作「同步从未成功」的证据。

数据里能确认的一点：桌面这一侧**对平板和手机都没有成员行**，而路由还在。
这直接命中 `authorization.rs:80` 的 `ready_member` 与 `service.rs:369` 的路由学习门槛：
入站被拒、出站不学新地址，路由冻结在旧快照。

## 二、修改范围

### 1. 删除配对 = 一次事务清空该 `(profile, device)` 的全部投影

新增 `connection_store::forget_device_topology_in_tx`，与 `membership_store::delete_member` /
`forget_join_history` 在**同一个事务**里执行。

清理顺序（受外键约束，顺序不可换）：

| 步骤 | 表 | 条件 |
|---|---|---|
| 1 | `peer_connection_endpoints` | `connection_id` ∈ 该设备在 `peer_connections` 的全部行 |
| 2 | `peer_connections` | `remote_device_id = device` |
| 3 | `peer_environments` | `device_id = device` **且** 无任何 `peer_connections` 仍引用它 |
| 4 | `peer_network_routes` | `profile_id` + `device_id`；删除后把 `peer_network_settings.route_count` 减到与新计数一致 |

`peer_environments` 的引用计数：环境行按 `device_id` 唯一，一台设备可能同时有
`legacy`、`manual`、`easytier` 等多条 connection。删除条件写成
`NOT EXISTS (SELECT 1 FROM peer_connections WHERE remote_device_id = :device)`，
而不是「删了 legacy 那一条就删环境」。

`forget_join_history` 的注释要改：原句
> Membership, sync watermarks, routes and fact data are untouched.

改为说明它清理 join 历史**与拓扑投影**，不动成员行、同步水位与事实数据。

**不清理**：`peer_sync_ack`（按 profile+origin+epoch+target 记录，是复制水位，不是配对投影）、
`peer_environment_alias_claims`（按 device+pin 记录的对端自述，pin 变了自然失效）。

### 2. 配对自检：`NeedsRepair` 而不是静默 `Revoked`

`membership.rs::peer_join_status` 现在把 `PeerMembershipDenied` 一律映射为 `Revoked`。
改为区分三种情形：

- `pending_members()` 返回 `PeerMembershipRecoveryRequired`（缺行）→ 新增 `PeerJoinState::NeedsRepair`
- 返回 `PeerMembershipDenied`（行在但不匹配：pin/generation/claim 变了）→ 仍是 `Revoked`
- 其余透传

`NeedsRepair` 加进 `PeerJoinState` 枚举。它是**可修复**状态：不改变任何授权判断，
只影响呈现与可用动作。

另加一个只读自检 `BetaHost::peer_pairing_check`（`owner + profile` → `Vec<PairingRepair>`），
扫描 `peer_pending` / `peer_claims`，找出「有完整 receipt/ready 证据、但 `peer_members` 缺对应行」
的配对，供页面列出并提供两个动作：重建 / 彻底清除。

### 3. 用已有证据重建成员（无损恢复）

新增 `BetaHost::repair_peer_pairing(owner, profile, claim_id)`：

- 从 `peer_pending`（或 `peer_claims`）取 `receipt.evidence`，`validate_pending` / `validate_claim`
  已经验证过签名与 binding 自洽，无需重新联网。
- 以证据里的 `joiner_device_id` / `joiner_pin` / `capabilities` / `generation` 重建成员行，
  `state = Ready`，`claim_id = Some(claim_id)`。
- 对端（issuer）那一行同样按 `pending.signed.offer.issuer` 重建。
- 只在该 `(profile, device)` **没有**成员行时才允许，避免覆盖现有授权。
- 重建后 `reconcile_current_topology_in_tx` 会把环境/连接投影补齐。

这是用户要求的「用已有证据重建成员」；它不联网、不改 pin、不改 generation，
因此不会放宽任何授权。

### 4. 拒绝原因可区分，并上报到阶段时间线

`authorization.rs::ready_member` 现在四种失败都返回 `PeerMembershipDenied`。改为：

| 情形 | 新错误 | 前端码 |
|---|---|---|
| 成员行不存在 | `PeerMemberMissing` | `member_missing` |
| 已撤销 | `PeerMemberRevoked` | `member_revoked` |
| pin 不匹配 | `PeerMemberPinMismatch` | `member_pin_mismatch` |
| state 非 Ready | `PeerMemberNotReady` | `member_not_ready` |
| generation 与 scope 不符（在 `qualify_peer_scope`） | `PeerMemberGenerationStale` | `member_generation_stale` |

这五种在 `network.rs::error_code`、`synchronization.rs::Rejection::from_error`、
`pairing.rs::Rejection::of`、`beta_native.rs::From<HostError>` 都要保持
**对外仍是拒绝语义**（`Denied` 家族），只把**本机状态**里的码细分。

同时把 `PeerConnectionView` 增加一个 `member_issue: Option<&'static str>`，
由 `status()` 计算本机对端成员行的实际状态（存在/缺失/撤销/pin 不符），
页面在「成员」阶段用它显示具体原因，而不是等一次同步失败。

### 5. 回归测试（先红后绿）

1. `pairing_ready_then_delete_leaves_no_projection`：配对 Ready → `remove_peer_member`
   → 逐表断言 `peer_members` / `peer_claims` / `peer_pending` / `peer_connections` /
   `peer_connection_endpoints` / `peer_network_routes` / `peer_environments` 对该设备均为 0，
   `route_count` 与实况一致，另一台设备的行完好。
2. `deleting_one_pairing_keeps_another_devices_topology`：两台对端，删一台，另一台不受影响。
3. `a_pending_with_ready_and_no_member_is_repairable`：手工删成员行（模拟现网）→
   `peer_join_status` 报 `NeedsRepair` → `repair_peer_pairing` 后回到 `Ready` 且
   成员行的 pin/generation/claim_id 与证据一致。
4. `repair_refuses_to_overwrite_a_live_member`：成员行存在时重建被拒。
5. `a_missing_member_reports_a_distinct_code`：`synchronize_peer_profile_over_transport`
   在成员行缺失时返回 `PeerMemberMissing`，撤销/ pin 不符各返回各自错误。
6. 前端：`PeerStageTapeline` 的「成员」阶段在 `member_issue` 非空时显示对应原因与下一步。

## 三、边界

- 不做开机自启（用户 2026-12-11 裁定）。
- 不改发现/探测预算（`e43058ad` 已完成）。
- 不改 `peer_sync_ack`：那是复制水位，重建成员不能重置它，否则会重放已同步事实。
- 重建成员不重新校验对端在线的 pin：证据里的 pin 由发行方签名覆盖，且仅在该设备
  没有现任成员行时使用；下一次真实握手仍会按 `channel.binding_pin` 复核。

## 四、实现记录

### 落点

| 文件 | 改动 |
|---|---|
| `peers/connection_store.rs` | 新增 `forget_device_topology(_in_tx)`：端点 → 连接 → 环境（引用计数）→ 路由与预算 |
| `peers/network_store.rs` | 新增 `delete_route` / `recount_routes`，把 `route_count` 从「自增」改为「按实况重算」 |
| `peers/membership_store.rs` | `delete_member` / `forget_join_history` 抽出共用的 `delete_join_evidence`，并各自收尾拓扑；新增 `member_pending_link` 读取器 |
| `peers/membership.rs` | `PeerJoinState::NeedsRepair` 的判定；`peer_pairing_check` 只读自检；`repair_peer_pairing` 证据重建 |
| `peers/authorization.rs` | `ready_member` 拆成四种拒绝；`qualify_peer_scope` 用 `PeerMemberGenerationStale` |
| `peers/network.rs` | `error_code` 上报细分码；`PeerConnectionView.member_issue` |
| `src-tauri/src/beta_native_peers.rs` | `beta_peer_pairing_check` / `beta_peer_repair_pairing` |
| `src/beta/*` | 客户端方法、可选的 `member_issue` 解析、「成员」阶段按原因给下一步、修复卡片 |
| `tests/unit/beta/*` | 4 条修复卡片测试、5 条阶段原因测试 |

### 设计取舍

1. **`NeedsRepair` 不可存储。** 它描述的是「行不存在」，若写进成员行会自相矛盾，
   `validate_member` 因此拒绝它。它只由 `peer_join_status` 计算。
2. **对端拒绝语义不变。** 五个细分错误在 `synchronization` / `pairing` /
   `original_transfer` 的 `Rejection` 映射里仍归入 `Denied`，线上协议无变化；
   只有本机状态与页面文案能分辨它们。
3. **`route_count` 重算而非自减。** 该列有 CHECK 约束绑住真实行数，
   任一路径漏删都会让整库校验失败；重算是唯一能收敛的做法。
4. **重建的幂等性。** 收据描述的行已经存在时返回该行而不是报冲突——
   「已经修好了」不该在页面上显示为失败。只有**别的**行占位才算冲突。
5. **不碰 `peer_sync_ack`。** 那是复制水位；重建成员若重置它会把已同步的事实重放一遍。

### 实测验证（β39 数据库只读副本）

现网那条孤儿 `peer_pending` 上：
- 自检判定命中（`ready=1`，issuer 成员行 0）；
- 重建所需字段逐条自洽：`local_generation=1`、`issuer_generation=1`、
  本机成员行的 pin / capabilities / claim_id 与收据完全一致。

这证明桌面有足够的本机收据字段可尝试重建。对端的成员与路由状态仍须从重新握手及数据读回确认。β39 的构建提交 `ef489355` 早于这个修复。2026-12-11 12:15（UTC+8）用户在 β39 上仍遇到配对失败；桌面只读核对发现，一条新申请已领取收据、尚未 Ready，另有一条历史 Ready 收据缺少对端成员行。

### 遗留

- 撤销（`revoke`）保留成员和历史，用于停止同步。删除允许重新配对。

## 五、β39 复查后的验收修订

双方删除后，旧测试在 `prepare_peer_join` 就结束。完整握手在 `accept_peer_claim_verified` 会遇见本机旧 claim 冲突，发起端已经消耗新邀请并停在 `Claimed`。旧授权消失后同一设备再次加入时，代次可能重复，因此在途授权还要绑定两端的 claim。

- 单项删除清理前置审批、收据、对应邀请、无引用的路由以及遗留本机配对绑定。另一档案仍使用的设备级连接应保留。
- 设备同步页的「配对恢复 → 清空本档案配对数据」是显式本机兜底。它清空当前档案的成员、已发与已收邀请、历史和路由，并保留原档案、设备身份、事实、原件、复制水位和其他档案。对端各自管理其配对状态。
- 自检覆盖邀请方和加入方。有效收据能与当前绑定对应时才允许补回；邀请方存在多份候选历史而缺权威成员行时，给出清理路径。修复不会覆盖已存在的不同授权。
- Rust 多 Host 门禁使用独立磁盘 SQLite、真实 TLS、帧协议、档案权限和复制实现；使用内存字节通道模拟网络。断言双方 Ready、双向记录、第三来源时间块、断线重启后增量追齐和换网重配。页面测试另验证错误落点、可执行入口和脱敏诊断。

运行 `cargo test -p exomind-beta-host --lib peers::federation_tests:: -- --test-threads=1`。该用例没有真实网卡、虚拟网、模拟器或中心服务依赖。已下载的 β39 与三端真机当前的状态仍按各自版本核验。
