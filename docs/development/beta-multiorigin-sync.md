# Beta 多来源复制合同

> 多来源复制合同始于 Core8／Host auth5。β27 采用 Core11、Host auth7 和 `exomind-peer-sync/2`。本文解释事件、投影、来源证明与原件的各项结果。按[版本状态](../AI-CONTEXT.md)找到对应制品和设备验证。[B1a 连接配置与实际选路边界](../plans/2026-11-22-beta26-b1a-connection-store.md)

## 要解决的缺口

A 与 B 共同操作一个时间块后，A 已保存 B 的父节点。若 C 只连接 A，而 A 只导出自己的 origin，C 会收到子节点却缺 B 的父节点。同步界面仅看 A 自身游标也会漏掉 A 刚从 B 收到的更新。关联 `8d49542c`、`68e5bd54`、`ac1dcc95`、`90d8bd80`；隔离案例不是现场手机数据库的唯一根因证明。

复制单位是 P 中各来源的不可变规范事实及其位置链，不是接收设备重新发表的记录。导入不创建接收端的 human 回执，不改原 event ID、作者、digest 或原件引用。

### 并发活动时间块的投影仲裁

两台设备离线时可分别开始计时。Core 保留所有事实，先处理父节点，再把可重放的节点按 `effective_at_ms` 从早到晚处理，同刻按设备 ID、事件 ID 确定顺序。较早的活动仍计入自己的时间段。较新的块已结束并提交反馈时，补到的旧开始不会让计时重新出现。同一毫秒内先提交反馈再开始新块，仍以因果顺序为准。旧顺序的快照从不可变事实重算。本机提交仍检查 `expected_revision`。回归见 [时间块](../../crates/exomind-core/tests/timeblocks.rs)和[跨端重放](../../crates/exomind-core/tests/replication.rs)。

## 权限与真实性分开核验

| 层 | 负责什么 | 不能证明什么 |
| --- | --- | --- |
| 当前 TLS / `PeerProfileScope` | 当前载体的 pin、P、runtime、channel、双方成员代次、claim 绑定及能力。每次 Core/ACK 操作重核。 | 第三来源的作者身份、原件到达 |
| 载体历史背书 `SourceOffer` | 当前有 P 追加能力的成员，明确为它持有的来源 key、epoch、已物化 head 和可提供证明的 head 背书 | 新设备成员、owner、Agent grant、全局身份或原作者在线 |
| 原作者位置签名 | 原作者 key 对每个位置以及 frozen head 独立签名 | P 网络成员资格；只签最终 head 也不足以安全提交中间页 |
| Core 导入事务 | 规范字节/digest、链连续、epoch、重放、引用、事实与游标/证明原子提交 | 远端原件字节已保存 |

接收端首次接受来源 key 的依据是当前 P 追加成员的显式背书与原作者签名。这份信任限于 P 内的历史数据。已固定的来源 key 也约束之后的直连。签发方在受理申请时、加入方在接受收据时分别核对，直到双方写入 Ready 都不能用另一把密钥接管同一个来源。既有撤销不能由另一个载体转发旧签名绕过。已经保存的事实继续保留。

### β42 同档案直连与第三来源

设电脑 A 已分别与手机 B、平板 C 配对。B 接受 C 的邀请时，Host 复用 B 在该档案里的有效本机资格。签名收据、设备指纹、能力与版本必须一致。B 与 C 有独立的申请，双方可以继续使用与 A 的配对。只持有相同的档案 ID 无法直接读写。

1. C 收到 B 的首份申请后断线，C 上的 B 仍待确认。只有当前首轮、未撤销、非替换且申请证据完整时，A 才能继续按原规则转交 B 的签名历史。B 直接访问 C 仍须通过双方 Ready 检查。模拟现场时在 C 重启后分别由 A 和 C 主拨，核对 B 的来源位置、时间块 ID 和三方新增事件。
2. 若 C 已明确撤权或该来源没有追加能力，C 不交出游标，也不导入该来源的页。两端都运行 β42 时，接收端可在交换目录后用 `SourceDeclined` 指明本次不接收的第三来源。发送端只能接受冻结目录中对应的来源和代次，不得据此推进 ACK。其他合格来源可继续交换，双方都保留 `events_complete=false`。旧版不识别这个新分支，遇到受限来源仍可能中断，需要双方升级。正常交换不增加消息。
3. 如果是载体资格失效、档案不符、密钥冲突、伪造背书或非法数据，仍中止会话。传页时再次核验资格。没有足够证据定位到具体来源时，页面保留「拒绝范围未知」。

同步页按 `目标设备 × 来源设备 × 恢复代次` 读回发送确认。`held_seq` 表示本机持有的位置，`confirmed_seq` 为空表示没有可用的确认。位置差表示待确认的事实数，不能据此断言对端丢了多少条消息。`history_gaps` 单独报告可转交证明的缺口。检查器中的上次交换分列本机、对端未接收的来源，复制诊断只带相应的数量。

发送仍要求 `local.append_facts && remote.read_timeline`，接收要求 `local.read_timeline && remote.append_facts`。来源历史不创建配对/邀请/凭据；外部 Agent 的档案 grant 不变，设备邀请不能充当 observer token。原件读取能力另行核验。

关键代码：[来源背书和最终资格](../../crates/exomind-beta-host/src/peers/source_history.rs)、[原作者签名](../../crates/exomind-beta-host/src/peers/origin_proof.rs)、[channel/成员围栏](../../crates/exomind-beta-host/src/peers/authorization.rs)。

## 两种游标

接收端的 data cursor 表示事实已经落库，verified-prefix 表示逐位置证明已保留。旧 Core7 历史可能为 `data=N, verified=0, proofs_present=false`，不能把它当作已认证的空源或全量完整。

回补从 verified-prefix 开始。Core 会重新核对已存在事实的规范字节，但不重复造事实或回执；data ACK 可以继续为 N，证明前缀逐页推进。空来源也须一次性保存原作者签名的 genesis 和 accepted epoch，之后无变化不反复导入空页。

Core8 将公开来源 key、位置证明、verified-prefix 与事实/data cursor 放入同一 SQLite 事务。证明写失败、key 冲突、证明空洞、错 epoch、非法引用或正文冲突会回滚整个页。Host 的私钥和成员/授权仍在私有存储，不进入 Core 的公开来源表。Core7 升级先保护性备份，旧 rowid/值/BLOB/回执保持；同版坏 schema 不静默重建。

关键代码：[证明存储与受信任上下文](../../crates/exomind-core/src/replication/provenance.rs)、[同事务导入](../../crates/exomind-core/src/replication/ingest.rs)、[迁移](../../crates/exomind-core/src/migrations.rs)。

## 会话、预算与 ACK

每端冻结本次来源目录，独立报告可传来源与缺证明来源；接收端自己的 origin 不经载体回送。缺证明、预算耗尽或断线不会被当作完整。实际事实页沿用现有规范校验，载体不为第三方事实重新署名。

目录有 256 来源上限，超限明确失败而非静默截断；每页最多 100 条，字节和有限会话截止另有限制。两个方向各共用 `max_pages` 总预算，按已验证前缀进度分配来源，避免固定首来源持续增长时饿死后续来源。大原件仍走独立队列。

ACK 按 P / 原始来源 device+epoch / 目标 device 持久保存，并经当前资格门验证真实前缀。服务端在发送目录前捕获会话基线，逐页回复前另捕获 RPC 基线；推送端在查询游标/发送页之前捕获对应基线。并发新 ACK 不得把早已发出的旧请求误判为回滚；全局高水位只增，新会话仍拒绝回退已持久确认的游标。不能通过清库、降游标或替换 epoch 假装恢复。

关键代码：[sync/2 会话](../../crates/exomind-beta-host/src/peers/multi_sync.rs)、[ACK 存储](../../crates/exomind-beta-host/src/peers/sync_store.rs)。

## 闲置判变与完整度

闲置 memo/probe 比较整个 P 的来源 head 和 verified-head 指纹，并检查当前成员代次与 peer runtime；缺少指纹不命中旧缓存。指纹只用于决定是否补齐，不可代替签名、事实 ACK 或授权。它在目录冻结时记录；传输中新到事实会使下一次探测失配，而不会被误计为已经发送。

`origin_inventory` 使用有界、按来源排序的元数据查询，检查 head/proof endpoint、签名长度及 key 元数据的存在；不读取事实正文或原件。Native 闲置路径不为判变解码末条正文，也不提高原有轮询频率。实际资源收益仍需同候选真机测量。

以下结果分别解释，不能合并成一个“已同步”承诺：

- `events_complete`：本次冻结目录的事实及证明补齐结果。
- `local/peer_projection_complete`：时间块父节点及投影是否可解释。
- `local/peer_missing_originals`：引用原件是否仍缺；原件传输还须独立字节/hash验收。

关键代码：[元数据 inventory](../../crates/exomind-core/src/replication/origin.rs)、[Native memo/probe](../../crates/exomind-beta-host/src/peers/network.rs)、[服务探测](../../crates/exomind-beta-host/src/peers/service.rs)。

## 写入后的同步调度

这是 β43 出包后的源码变更。已发出的 `2218e400` 仍按周期发现历史变化。

记录、更正、时间块、到点结果、原件生命周期、摘要请求与控制、摘要产出在成功提交后通知当前 Host 的同步工作线程。重放回执不重复唤醒。收到新事实时按实际交付设备排除原路，允许接力到同档案的其他设备。通知中只含档案和目标范围，既不携带正文也不授予同步权限。

[通知合并](../../crates/exomind-beta-host/src/peers/history_wake.rs) 从首条通知起等 100 ms，单批最多 64 条。等待被其他任务暂时打断时保留首条通知和原截止时刻。队列溢出后继续处理最近的通知。触发和定时两种调度使用独立轮转位置，复用当前可用路由、最多两项自动拨号、配对资格、单次取消和失败退避。写入不会强制重拨，也不消耗另一项操作留下的强制检查请求。

如果收发正在进行，按当前关系记住需要补查。只有匹配代次、配对和尝试的成功回执可以触发这次定向补查。迟到回执不能替换当前任务，失败或取消仍按原规则处理。新数据在发送目录冻结之后到来时，补查会重新核对真实来源目录。通知不是持久队列。无可用地址、无空闲拨号位置、接收端离线、重开或丢了通知时，仍靠原有周期调度和磁盘上的签名历史恢复。

单独执行 `cargo test --locked -p exomind-beta-host --lib -- peers::network::tests::committed_records_ peers::history_wake::tests:: --test-threads=1`，按名称核对每个反例。真实负载另见[三端重档案复制](beta-heavy-profile-performance.md#三端重档案复制)。

## 配对与复制回归

变更配对或恢复流程时，先写能暴露缺陷的回归。让多个无头 Host 各自创建独立磁盘 SQLite 根，
使用真实密钥、TLS、帧协议、档案权限和复制服务。复用可断开的内存字节通道模拟拨号、换址和断线。
先解析临时目录的真实路径再创建各数据根。macOS 的临时路径可能经过 `/var` 符号链接，Host 会拒绝带符号链接祖先的根。
[多 Host 场景](../../crates/exomind-beta-host/src/peers/federation_tests.rs) · [内存传输夹具](../../crates/exomind-beta-host/src/peers/test_transport.rs)

```sh
cargo test --locked -p exomind-beta-host --lib peers::federation_tests:: -- --test-threads=1
cargo test --locked -p exomind-beta-host --lib peers::pairing::tests::losing_join_completion_keeps_the_dialed_route_with_ready_membership -- --exact
node ./node_modules/vitest/vitest.mjs run tests/unit/beta/peers-page.test.tsx tests/unit/beta/peers-client.test.ts tests/unit/beta/peer-address-list.test.tsx tests/unit/beta/peer-stage-timeline.test.tsx --maxWorkers=1
```

- 邀请码和直送邀请都走到双方持久 Ready。完整握手后读回两端各自产生的事实，按事件 ID 检查去重，并在第三端读取可解释的时间块。
- `handoff_round_trip_preserves_writers_across_non_overlapping_connections` 使用[共享样本](../../tests/fixtures/beta/handoff-v1.json)在两台不同写入设备上提交各自步骤。每条命令重放一次，两端通过第三台设备分时接力。每段重开中间副本，最终重开两端核对每条来源、作者、正文与前序。记录动作规则与读回边界见[交接接口](beta-handoffs.md)。
- `independent_device_approval_trial_binds_applicant_scope_and_policy_epoch` 只使用临时密钥。三台登记设备中的两台批准，第四台确认申请。检查单签、重复签名、名单缩减、错误申请人、跨邀请、代次和档案拒绝。没有把此实验接到生产授权。
- `same_profile_adds_a_direct_link_without_rebinding_the_first_issuer` 在已有档案新增第三条边，重启后让电脑离线，检查两个移动副本互传、重新授权及删除直连后原关系仍可用。
- `pending_direct_link_keeps_verified_history_moving_in_both_dial_directions` 覆盖来源指纹冲突、首次申请中断、重启接力和撤权。撤权后再生成一条受限记录，并在两个拨号方向分别生成允许的记录，核对双方实际读回和被拒来源的 ACK。
- `cancelling_an_old_pending_link_cannot_remove_a_new_or_completed_pairing` 覆盖代次复用和确认先于取消到达。两次迟到取消都必须被拒绝。
- `three_hosts_catch_up_concurrent_offline_batches_after_restart_without_manual_sync` 模拟两个移动端分别向电脑单向拨号。每轮断开链路，三端并发各写 64 条，再开放链路，第二轮只用磁盘上的启动设置。两轮共 384 条，逐来源核对代次、序号、链哈希及已验证前缀，并在每轮重启后按固定水位翻页，检查所有事件 ID 唯一且齐全。
- `a_restarted_replica_supplies_the_photo_after_its_author_goes_offline` 先让三台 Host 交换记录，验证末端已收到事件但读取图片返回 `OriginalNotReady`。中间副本自动取得原件后关闭来源端、重启中间副本。末端只连接中间副本，自动补齐图片。再关闭中间副本并重启末端，核对唯一事件 ID 和全部字节。使用小型合成 PNG、完整授权和模拟网络。此用例不测跨人授权、大文件、安卓息屏或真实网络时延。
- `device_names_travel_with_an_invitation_and_pairing_without_udp` 从无广播的直送、预览、加入开始，检查双向名称、记录读回、重启保留、无新记录时的改名和错误签名拒绝。[名称与身份边界](beta-nearby-discovery.md#按名称识别设备)
- 断线后以原数据根重启并增量补齐。加入方应用 Ready 前断线，仍须继续原申请。应用后丢失 `Finished`，双方各自保留可用地址。双方支持补交回执时，首次完整同步核对同一 claim 的 Ready 摘要，无需重发邀请。
- 换址重配同时检查当前地址和复制水位。删除后代次可能重用，最终资格门通过双方 claim 拒绝旧会话。
- 核对清除后的审批、收据和拓扑，确认其他档案及设备的有效连接仍可使用。用与现存授权一致的签名收据恢复。原件以接收端读回的字节为准。
- 页面回归验证错误实际落在哪个阶段、可执行控件调用哪个当前档案，以及诊断是否脱敏。业务握手与数据读回由上面的 Rust 用例验证。

`Beta Source Contracts` 的 `peer-recovery` 在 Windows、Linux 和 macOS 配置九个多 Host 用例与独立的最终确认中断回归，页面回归随完整 Beta UI 测试运行。[工作流](../../.github/workflows/beta-contract-guard.yml)

`DialTable` 只在测试构建中替代监听和拨号的字节路径。未登记地址不落到系统网络。新配对和丢失 `Finished` 两组用例只开放加入方向邀请方的拨号，不运行 UDP 发现、页面或手动同步。用两端独立的记录查询等待原事件 ID 出现，再核对邀请方的最后确认。另一组在运行中移除测试路由，保持成员，验证自动补回，随后删除配对并重启网络，旧地址不得复活。

旧版空路由用例先在加入方持久化 Ready 后截断字节，确认双方关停后能从原数据根重开。夹具移除双方路由以重现 β40 的持久状态。暂停时 `PeerNetwork::restore` 不改变路由，启用后正式 worker 从签名邀请补回候选并双向交换。手动换址用例单独保留拨号时序，避免自动 tick 消耗故障。它只在夹具自己的 SQLite 连接用临时触发器拒绝地址更新，先查两端事实、交换回执、旧路由及保存错误，再解除故障，核对零重复、后续新增一条只传一条。

`last_exchange.events_complete` 对应交换时冻结的目录；`event_sync` 还要比对当前目录。收到新来源后前者可以为真而后者仍为 `pending`。时间线按已收到的事实刷新，不等待保存地址成功，也不把这次刷新当成新 ACK。`last_outbound_attempt` 与 `last_manual_attempt` 是本次网络生命周期内当前配对的有界快照，不是持久活动日志；重启后以成员、路由、ACK 和事实读回为准。

自动调度、路由、取消和第三来源探测由[网络控制器回归](../../crates/exomind-beta-host/src/peers/network_tests.rs)补充，
[真实套接字同步回归](../../crates/exomind-beta-host/src/peers/synchronization_tests.rs)覆盖小页预算、丢 ACK 后重启等时序，
[Core 回归](../../crates/exomind-core/tests/origin_provenance.rs)覆盖事务和来源证明。实际网卡、Android 后台及跨版本安装继续按精确候选验收。
