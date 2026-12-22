# β54 快捷键与尺寸优化交接

> 这份文档记录 β54 的快捷键根因修复、低风险 Android 资源瘦身和验收边界。它是维护合同与证据索引，不把未完成的 Android 实机验收写成通过。

## 候选身份

- Beta 版本：`0.6.0-beta54`
- Android versionCode：`6054`
- 候选锁提交：`b68fdf3fc17ffa358ede7f09261b20ec1266f4f3`
- 应用源码提交：`c437a6eb0f3de66970bc3bf2351a3e6ff98286f3`
- Beta Build Validation：[run 51174067532](https://github.com/exomind-team/exomind/actions/runs/51174067532)
- CI 结论：Windows、Linux、macOS、Android 全部通过

## 快捷键根因与修复

### 原因

时间块暂停/结束快捷键有三个独立缺陷：

1. `keyboard-shortcuts.ts` 的 `validChord` 和 `captureBetaKeyChord` 强制要求 `Ctrl` 或 `Command`，因此 `Alt+E` 无法捕获或保存。
2. `BetaFocusTimer` 的监听器只在时间块抽屉可见时注册，外心窗口聚焦但停留在其他工作区时不会响应。
3. 监听器位于 bubble phase，浏览器可能先处理 `Ctrl+D` 等默认快捷键。

此前这些时间块快捷键只有 WebView 局部监听，没有 Native 全局注册。它们不能被描述成“系统全局快捷键”。

### β54 合同

- 允许 `Ctrl`、`Alt`、`Shift` 或 `Command` 中至少一个修饰键
- 拒绝无修饰键、AltGraph、IME composing、重复 keydown
- 监听器使用 capture phase，在匹配后调用 `preventDefault()` 和 `stopPropagation()`
- 时间块快捷键常驻工作区，只要外心窗口获得焦点即可工作，不依赖时间块抽屉是否打开
- 对话框、菜单和 IME 状态继续屏蔽
- 按完整修饰键集合精确匹配，`Alt+E` 不会误匹配 `Ctrl+Alt+E`

实现位置：

- [keyboard-shortcuts.ts](../../src/beta/keyboard-shortcuts.ts)
- [BetaFocusTimer.tsx](../../src/beta/BetaFocusTimer.tsx)
- [BetaApp.tsx](../../src/beta/BetaApp.tsx)
- [keyboard-shortcuts.test.ts](../../tests/unit/beta/keyboard-shortcuts.test.ts)

当前版本修复的是 app scope。global scope 仍需要 Native 注册层接入统一命令分发，不能在全局回调中直接操作 React 状态。

## 尺寸优化

β53 Release ARM64 APK 为约 25.9 MiB，Debug APK 约 63.1 MiB。β54 的低风险改动只压缩提醒音频，保留相同 preset ID 和播放入口：

- 三个 WAV 转为 OGG
- 总提醒音频从约 2.37 MiB 降到约 0.82 MiB
- `dang`、`level-up`、`space-center-alert` 的既有 ID 未改变

Beta 已有 release profile 的 `lto=true`、`opt-level="s"`、`panic="abort"` 和 `strip=true`。Android Release APK 的主要体积仍是 Native Rust `.so`，要降到十几 MiB，需要后续拆分 `shortcut_commands.rs` 和 `asr_commands.rs` 的 Alpha 代码路径，并单独验证每条 Native 命令。

## 验收证据

### 已通过

- `bun x tsc --noEmit`
- Beta Native Rust check
- 快捷键、时间块、剪贴板相关 Vitest，共 55 项
- Windows EXE 真实启动与 `exomind-monitor doctor`
- β54 四平台 Beta Build Validation

PC 制品和 Android 制品位于本机 `artifacts/beta54-ci/`。Android build-info 已核对版本、versionCode、包名、源码 SHA 和 APK SHA-256。

### 未通过或未完成

Android 实机验收仍缺少设备。当前 `adb devices -l` 为空，本机没有可用 AVD。已实际运行 `android-intent-audit.ps1`，在启动 Photo Picker 阶段得到 `device not found`。这不是 APK 或 Photo Picker 的失败证据，不能把它记为功能通过或失败。

恢复验收时执行：

```powershell
adb devices -l
powershell -ExecutionPolicy Bypass -File scripts/dev/android-intent-audit.ps1 `
  -ApkPath <beta54-arm64-apk> -DeviceSerial <serial>
powershell -ExecutionPolicy Bypass -File scripts/dev/android-picker-smoke.ps1 `
  -DeviceSerial <serial>
```

随后回读 `dumpsys package com.exomind.app` 的 versionName、versionCode、lastUpdateTime，并实测相册按钮、附件按钮、`Alt+E` 和时间块暂停/结束。
