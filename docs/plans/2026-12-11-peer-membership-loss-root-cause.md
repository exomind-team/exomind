# 同步失效根因：成员行丢失与删除不彻底

日期：2026-12-11
状态：β39 现场取证记录。后续复核校正了孤儿收据的时间归属和连接观测字段的含义，现行修复与验收见[配对删除和恢复](2026-12-11-peer-pairing-delete-and-repair.md)。
证据来源：桌面 β39 实机 SQLite 与对应源码

## 现象

三端（桌面 / 平板 / 手机）地址可达，握手能建立，但同步永远失败。用户从 2026-12-09 起记录了至少四次「同步依然有问题」，并描述为「三端上下文有很长的分叉」。

## 实测数据

读取 `%APPDATA%\com.exomind.app.v06.beta\beta-host\host-auth.sqlite3`（只读）：

| 表 | 实况 |
|---|---|
| `peer_members` | 只有桌面自己 1 行（`b4ceb658`）。平板 `4cac94d0`、手机 `10bc95d5` 无任何成员行 |
| `peer_claims` | 0 行 |
| `peer_pending` | 1 行，body 含完整的 `binding` / `receipt` / `ready` 三段 |
| `peer_connections` | 2 行，两台设备均 `last_test_state='untested'`、`last_success_at_ms=NULL` |
| `peer_connection_endpoints` | 13 行 |
| `peer_network_routes` | 平板路由全为 `10.137.0.4:{39925,42695,42513,42717,40411,38753,41243}` + `192.168.249.134:39925`；手机路由 `10.137.0.3:43344` + `10.40.205.186:43344` + `198.18.0.1:43344` |

`peer_pending` 里有 Ready 证据，`peer_members` 里却没有对应行 —— 这是矛盾状态。

## 根因 A：成员行缺失后，所有同步路径被静默拒绝

`crates/exomind-beta-host/src/peers/authorization.rs:74-87`：

```rust
fn ready_member(...) -> Result<PeerMember, HostError> {
    let member = store::member(&resources.persistence.auth, profile, device)?
        .ok_or(HostError::PeerMembershipDenied)?;
    ...
}
```

`authorization.rs:114` 的 `qualify()` 对每个 Sync / Probe / Originals 请求都调用它。

`crates/exomind-beta-host/src/peers/service.rs:369-380` 的入站路由学习同样要求 Ready：

```rust
let Some(_member) = member.filter(|member| {
    !member.revoked && member.state == PeerJoinState::Ready && ...
}) else {
    return Ok(false);
};
```

结果：对端打进来自 `qualify()` 拒绝；我方主动连时路由不更新，永远使用旧端口快照。

## 根因 B：删除只清一半，且故意保留路由

`crates/exomind-beta-host/src/peers/membership_store.rs:598` 的 `forget_join_history`（2026-12-10 的 `e43058ad` 引入）只清理 `peer_claims` / `peer_pending` / 孤儿 `peer_invitations`，注释写明路由保留：

> Membership, sync watermarks, routes and fact data are untouched.

在成员行缺失后 `save_authenticated_peer_routes` 不再写入，保留的路由是永久过期的快照，没有任何路径能刷新。全仓库没有一处 `DELETE FROM peer_connections` / `peer_connection_endpoints` / `peer_network_routes` / `peer_environments`（唯一一处是 `f5_peer_network_probe_tests.rs:63` 的测试手写 SQL）。这四张表从不清理。

后果就是用户描述的「删不掉的配对」：UI 上还在、地址还在、点同步必失败、也无法真正删干净。

## 根因 C：`peer_pending.ready` 无法兑现

`crates/exomind-beta-host/src/peers/membership.rs:1009-1032` 的 `peer_join_status` 在 `pending_members()` 返回 `PeerMembershipDenied` 时直接映射为 `PeerJoinState::Revoked`（1020 行），不尝试用已有证据重建成员。一份可修复的配对会永久显示为「已撤销」。

## 修复方向

1. `remove_peer_member` / `forget_join_pairing` 在同一事务里清掉该 `(profile, device)` 的 `peer_members`、`peer_claims`、`peer_pending`、孤儿 `peer_invitations`、`peer_connections`、`peer_connection_endpoints`、`peer_network_routes`、`peer_environments`（后者需要引用计数条件）。同时修正 `forget_join_history` 的错误注释。
2. 启动自检：`peer_pending` 有 `ready` 但 `peer_members` 缺行时，报告「配对不完整」并提供「用已有证据重建」与「彻底清除」两个动作。`peer_join_status` 增加 `NeedsRepair` 而不是 `Revoked`。
3. `ready_member` 的拒绝原因要区分（成员行缺失 / 已撤销 / pin 不匹配 / generation 过期），并上报到 `PeerStageTimeline` 的 `next` 字段。
4. 回归测试覆盖：Ready → 删除 → 逐表断言零残留；手工删成员行 → 自检识别并修复；成员缺失时返回可区分错误码。

## 不在本次范围

- 发现 / 探测的超时预算（`e43058ad` 已修）
- HTTP access scope 的 LAN 暴露（`b226ae3a` 已修）
- EasyTier / SOCKS5 代理路径（属于传输层，与本根因正交）
