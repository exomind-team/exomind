# β53 Android 相册与剪贴板预发送交接

> 这份文档记录 0.6 Beta 最近一次相册选择器和剪贴板预发送修复的可复用合同、证据与复测入口。它服务于接手开发、候选验收和设备排障，不替代源码中的行为定义。

## 当前候选

- 应用源码提交：`608eb8450a4fa1ef89c1cdddc543630b9a1158bb`
- 候选锁提交：`93121199650185c68eba3571a872cfb935746f83`
- 候选版本：`0.6.0-beta53`
- Android versionCode：`6053`
- Beta Build Validation：[#58 / run 51100805675](https://github.com/exomind-team/exomind/actions/runs/51100805675)
- Tauri 配置 identifier：`com.exomind.app.v06.beta`；Beta APK 的 Android applicationId：`com.exomind.app`

β53 的 Android、Windows 和 Linux 构建通过。macOS job 在该次运行中被取消，不能把它记作通过。β53 APK 已用 ADB `install -r -d` 覆盖安装，并通过 `dumpsys package` 回读版本名和 versionCode。

## Android 相册选择器合同

### 正确路径

Android 13 及以上优先使用系统 Photo Picker，意图必须保持以下形状：

```kotlin
Intent("android.provider.action.PICK_IMAGES").apply {
    type = "image/*"
    putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
}
```

Photo Picker 意图不添加 `Intent.CATEGORY_OPENABLE`。在本轮设备上，添加该 category 会让 `resolveActivity` 返回空，即使系统的 `PhotoPickerActivity` 实际存在。

应用 manifest 还必须声明 package visibility query：

```xml
<queries>
    <intent>
        <action android:name="android.provider.action.PICK_IMAGES" />
    </intent>
</queries>
```

### 回退路径

Photo Picker 不可解析或启动异常时，使用 `ACTION_GET_CONTENT`，类型仍为 `image/*`，允许多选，并添加 `CATEGORY_OPENABLE`。回退必须给出 Toast，分别说明“系统照片选择器不可用”或“系统照片选择器未响应”。所有路径失败时，命令拒绝信息必须说明“系统相册不可用，请改用附件选择”，不能只留下无上下文的失败状态。

实现位置：

- [ClipboardImagePlugin.kt](../../crates/exomind-android-clipboard/android/src/main/java/ClipboardImagePlugin.kt)
- [AndroidManifest.xml](../../crates/exomind-android-clipboard/android/src/main/AndroidManifest.xml)

### 为什么 T3Code 能打开

ADB 检查 T3Code `com.t3tools.t3code` 时，前台 Activity 为 `com.android.providers.media.module/com.android.providers.media.photopicker.PhotoPickerActivity`。T3Code 走的是裸 `PICK_IMAGES` 系统路径，并没有依赖广泛的媒体读取权限。我们之前失败的组合是“Photo Picker 意图附带 `CATEGORY_OPENABLE`，并且 manifest 没有查询该 action”，结果是把存在的 Photo Picker 误判成不可用。

### ADB 证据命令

以下命令验证系统层能力，不依赖应用 UI 坐标：

```powershell
$adb = '<android-sdk-root>\platform-tools\adb.exe'
$device = '<device-serial>'

& $adb -s $device shell am start -W `
  -a android.provider.action.PICK_IMAGES `
  -t 'image/*' `
  --ez android.intent.extra.ALLOW_MULTIPLE true

& $adb -s $device shell dumpsys activity activities
& $adb -s $device logcat -d -v threadtime -t 300
```

预期前台 Activity 包含 `com.android.providers.media.module` 和 `PhotoPickerActivity`。可直接运行脚本化检查：

```powershell
powershell -ExecutionPolicy Bypass -File scripts/dev/android-picker-smoke.ps1 `
  -DeviceSerial <device-serial>
```

若需要同时回读 APK 的包名、版本和 manifest 查询：

```powershell
powershell -ExecutionPolicy Bypass -File scripts/dev/android-intent-audit.ps1 `
  -ApkPath <apk-path> -DeviceSerial <device-serial>
```

## 剪贴板预发送合同

剪贴板预发送是一次不可被附件暂存内部 revision 打断的事务。文字插入和附件暂存完成前，`applyingClipboard` 必须保持为真。事务完成后读取真实草稿 revision，再将完整草稿放入发送队列。

逻辑状态应能归入以下阶段：

```text
idle
  -> applying clipboard
  -> staging attachments
  -> queued
  -> sending
  -> succeeded | failed
```

以下行为是回归合同：

1. 文字剪贴板成功、附件暂存成功时，预发送进入队列，不继续滞留在输入框。
2. 附件暂存产生额外 revision 时，不得被误判为用户修改并取消预发送。
3. 事务内部发生错误时，草稿状态和错误原因必须能被界面读到，不能只显示“未粘贴”。
4. 用户在事务完成后主动改稿，才可以取消该次预发送，且取消原因应指出草稿已变化。
5. 发送队列中的条目必须保留附件阶段、提交阶段和失败原因，便于重试或查证。

实现与测试位置：

- [BetaApp.tsx](../../src/beta/BetaApp.tsx) 的剪贴板读取、revision 仲裁和发送队列逻辑
- [BetaComposerRow.tsx](../../src/beta/BetaComposerRow.tsx) 的状态文案和 `role="status"` 投影
- [original-composer.test.tsx](../../tests/unit/beta/original-composer.test.tsx)
- [beta-composer-media.spec.ts](../../tests/visual/beta-composer-media.spec.ts)
- [beta-workspace-ui.test.ts](../../tests/e2e/beta-workspace-ui.test.ts)

Web 回归的职责是钉住状态机和可见反馈。它不能替代 Android 系统层的 Intent 证据。Android 真实按钮点击还依赖 Native service 在启动后的就绪时序，出现服务尚未就绪时应记录为宿主准备问题，不得反推 Photo Picker Intent 本身失败。

## 验证分层

| 层 | 入口 | 证明内容 |
|---|---|---|
| TypeScript | `bun x tsc --noEmit` | 类型和跨模块接口一致 |
| Vitest | `bunx vitest run tests/unit/beta/original-composer.test.tsx` | 剪贴板事务、附件暂存和错误投影 |
| Playwright | `bunx playwright test tests/e2e/beta-workspace-ui.test.ts --config tests/e2e/playwright.beta-workspace.config.ts --grep "files dropped"` | Web 端队列和附件状态可见 |
| Android ADB | `scripts/dev/android-picker-smoke.ps1` | 系统 Photo Picker 可解析并进入前台 |
| APK 回读 | `scripts/dev/android-intent-audit.ps1` | 安装包身份、版本和 manifest 查询 |
| Beta CI | [Beta Build Validation](../../.github/workflows/beta-build-validation.yml) | 候选锁与四平台构建边界 |

每一层都只宣称它实际证明的事实。系统选择器直启成功不等于应用 Native service 已就绪，Web 测试通过也不等于 Android 系统 Intent 已被设备接受。

## 候选锁操作

候选锁必须同时满足 `source_ref == expected_sha == 当前应用源码提交`。更新前先确认源码提交已经推送，再使用：

```powershell
powershell -ExecutionPolicy Bypass -File scripts/dev/beta-lock-candidate.ps1 `
  -Version 0.6.0-beta53 -SourceRef <40-hex-sha> -Write
```

不带 `-Write` 时脚本只校验当前锁与目标提交，不修改文件。脚本不会自动提交或推送，提交边界仍由当前任务的候选验收负责。

## 已知边界

- Photo Picker 的系统层路径已用 ADB 直启和前台 Activity 回读证明。
- β53 的应用按钮最终点击受 Native service readiness 影响，不能把服务未就绪误记成 Intent 回归。
- 候选验证包不是正式签名发布包。公开 0.6 预览版还必须通过独立的 `Build & Release` 四平台构建和 `create-release` 门禁。
