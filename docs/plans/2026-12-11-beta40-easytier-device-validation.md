# β40 Windows 与 Android 实机验收

2026-12-11。β40 已完成源码门禁和候选构建。实体平板暂不可用，安装与双端验证暂停。续接时使用下列制品及判据。

## 候选和停点

| 核对项 | 结果 |
|---|---|
| 应用源码 | `53058b1c2b3e9bd3ffb0912c970d98c80a727ad0`，包含 `3810203e` 的配对恢复修订 |
| 构建请求 | `5b8255def0e30d6036d535894316d3f2a72c345a`，锁定 `0.6.0-beta40` |
| 原生制品 | Windows x64 EXE 和 Android arm64-v8a／x86_64 APK 来自同一次 [Beta Build Validation](https://github.com/exomind-team/exomind/actions/runs/48783868284)。核对各自的 `build-info.json`、SHA-256 与实际平台身份。 |
| Android 升级身份 | `com.exomind.app`，versionCode `6040`，仓库签名的 debug 验证包。安装前核对现有包名、ABI 与签名。 |
| 测试证据 | [该构建请求的源码合同](https://github.com/exomind-team/exomind/actions/runs/48783868204)已通过。Windows、Linux、macOS 分别通过四项纯 Rust 多 Host 回归。 |
| 现场停点 | Windows 日用 β39 仍使用原数据根。当前 ADB server 只看到一个模拟器，平板待重新接入。β40 持久配对和三端资料读回仍待验。 |

三份下载制品均已校验归档摘要、文件 SHA-256 和 build-info。Windows PE 的产品版本与文件版本为 β40；两份 APK 已用 SDK 工具验证清单与签名。

| 制品 | 字节数 | SHA-256 |
|---|---:|---|
| `ExoMind-0.6.0-beta40-windows-x64.exe` | 52,085,248 | `7b15843449221e3bce951f3f87e9529281834bdb90f6d96f677761e6a0ad600d` |
| `ExoMind-0.6.0-beta40-debug-arm64-v8a-53058b1c2b3e.apk` | 61,999,166 | `2e18045e07c3a7c5f9f5ad4c57034d563068fa4701012531c369e6dfbb689cdd` |
| `ExoMind-0.6.0-beta40-debug-x86_64-53058b1c2b3e.apk` | 70,445,115 | `d34526aeed767ea43eafbb9ca8d00d5fe3356ffe49c6dcac1625f3e0e485b87f` |

APK 签名证书 SHA-256 为 `c5bcdb845b672b53ec4067f2541b17876e7f180a21d9db05cb8d9c97dbb9f210`。

## 现有网络怎样承载外心连接

Windows 通过 EasyTier TUN 持有覆盖网 IP 和路由。Android 使用 EasyTier 无 TUN 模式和本机 `127.0.0.1:15555` SOCKS5，由 FlClash 持有 Android VPN。FlClash 处于规则模式时，覆盖网 CIDR 匹配内网 SOCKS5 节点。需要确认实际生效的配置、是否绕过私有地址以及外心所在的应用范围。

Android 外心仍向目标 `IP:端口` 建 TCP 连接。VPN 把该目标流量交给 FlClash，匹配后由 EasyTier SOCKS5 把 TCP 字节转给目标。显式 `curl --proxy socks5h://127.0.0.1:15555` 只测 SOCKS5 路径，普通 App 的流量还要过 Android VPN 与 FlClash 的规则。SOCKS 节点未启用 UDP，跨覆盖网使用「按地址查找设备」或指定邀请拨号地址验证。公网网关、订阅及凭据按设备的私有配置维护。

无 TUN 的入站方向另测。此前观察到 EasyTier 用户态 TCP 栈可先应答三次握手，后端没有监听时仍可能连上却收不到字节。以目标应用返回的内容或外心 TLS Greet 的设备 ID 和指纹为准。首次配对由加入方主动拨号；TCP 连接内的复制可双向进行，另开连接的原件或返拨需要按实际来源地址验证。

## 实测顺序

1. **核对候选和测试范围。** 平板覆盖安装同签名的 β40，回读 `versionName`、`versionCode` 和应用启动结果。Windows 使用独立 AppData、Host 和 WebView 数据根，打开一个新建的双端测试档案。现有日用档案保持原样。若 ADB 的普通覆盖安装受限，按设备手册先尝试 Shell 身份的 `pm install -r --user 0`，仍受限时把 APK 放进系统 Download，由设备系统安装器确认。[Android 安装手册](../development/tauri-android-windows-playbook.md#5-覆盖安装-apk)
2. **先测当前方向的字节。** 让平板的 EasyTier 和 FlClash 启用，打开 Windows 覆盖网地址的 APK 直链，确认能下载完成。需要区分问题时，用 Termux 分别发普通 `curl` 和显式 SOCKS5 的 HTTP 请求，比较实际状态与内容。核对 FlClash 是否为这次真实连接命中内网规则。平板处于后台或系统重启后，先确认应用和 peer listener 实际运行。
3. **再测外心身份。** 双方开启设备同步，从各自 UI 取得当前实际监听端口。并行的 Windows 实例可能分到其他端口。在平板设备同步页用「按地址查找设备」查询 `<Windows EasyTier IP>:<当前 peer 端口>`，核对 Windows 设备 ID 和指纹；反向用当前平板覆盖网地址与实际监听端口重复。记录每个方向的 TLS Greet 结果、端口及错误码。HTTP 下载、Greet 与设备列表分别取证。
4. **走完配对和首次复制。** Windows 测试档案先保存一条可辨认记录及小附件，然后生成完整邀请。平板检查邀请，连接来源不可用时手填第 3 步验证的 Windows 地址，再确认加入。两端同一档案的成员都应为 Ready。两端各写一条新记录，接收端按原事件 ID 或唯一内容核对到达和去重，再读取时间块与实际附件。双向 Greet 成功时可另测直送邀请，核对接收端收件、检查及确认加入三个动作。
5. **保留配对，测离线与恢复。** 记下双方最近确认时间与已读回样本。让平板离开网络，分别在两端写入一条测试记录，记录页面的等待或失败原因。恢复原网络并重新打开外心 App，等补齐，确认原记录只出现一次，两条离线记录都到达。锁屏或后台续跑是另一种设备条件，按当时实际进程状态记录。
6. **再测换网与历史清理。** 先只切 Wi-Fi／移动网络，继续使用原 EasyTier IP，验证新连接和增量恢复。要验证地址变更，另选已实证可达的新端点。仅在该测试档案两端删除配对，必要时用「配对恢复 → 清空本档案配对数据」处理遗留，再反向发新邀请。核对档案、旧事实、原件均保留，两端 Ready 后只新增未读回事实。已有日用档案的收据恢复须按现场确认的成员与收据择项验证。[配对恢复操作](../development/beta-nearby-discovery.md#从设备同步页恢复配对)

## 失败时保留的证据

| 观察 | 下一步 |
|---|---|
| 显式 SOCKS5 下载成功，普通请求失败 | 核对 FlClash 的实际规则模式、私有地址绕过、应用范围和本次命中日志。 |
| APK 下载完整，外心 Greet 失败 | 核对该方向的实际 peer 端口、进程、监听与返回字节。测试另一个方向并记清结果。 |
| Greet 返回的身份与预期不同 | 核对运行的实例和数据根，按实际设备身份重新选地址。 |
| Greet 正确，加入停在 Pending 或冲突 | 保留两端配对状态、错误码与脱敏诊断。按缺失成员、可修收据或明确重新授权分别处理。 |
| 双方 Ready，记录仍缺 | 分别记录同步阶段、错码、来源证明缺口和接收端数据读回。原件另外核对长度与 SHA-256。 |

一次执行记录应注明两端制品 SHA、版本、方向、实际网络、第一处失败所在阶段和本次测试档案。可共享的记录使用脱敏后的结果，私有地址、邀请原文、凭据与日用资料保留在本地取证目录。
