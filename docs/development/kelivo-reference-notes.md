# Kelivo 参考笔记（输入界面与系统 ASR）

> 用途：D5、D6、D7、D34 的参考取证。**Kelivo 是 AGPL-3.0**，本文只记录行为与结构，不复制其源码；任何代码复用都需要先做许可证决策。

## 版本与许可

| 项 | 值 |
|---|---|
| 仓库 | `Chevey339/kelivo`（GitHub） |
| 许可 | **AGPL-3.0** |
| 读取的提交 | `f621167ce45d6acfd265dcc756937c8a885565ee`（2026-11-30） |
| 技术栈 | Flutter / Dart；移动端 + 桌面 |
| 相关依赖 | `speech_to_text ^7.4.0`、`record ^7.1.1` |

**边界**：AGPL 具有传染性。外心只借鉴交互模式与状态划分，不复制代码、不复制其资源；若确需移植实现，必须先单独评估许可证与发布方式。

## 一、ASR 的服务形态

Kelivo 把 ASR 做成**可选的多种服务**，用户选一个作为当前服务：

| 类型 | 实现文件 | 说明 |
|---|---|---|
| 系统 ASR | `lib/core/services/asr/system_asr_service.dart` | 走 `speech_to_text` 插件，免费、由系统提供 |
| 本地模型 | `sherpa_asr_service.dart` + `sherpa_model_manager.dart` | ONNX 本地模型，需下载 |
| 云服务 | `cloud_asr_service.dart` 与 `asr_service_options.dart` | OpenAI Realtime、DashScope、Volcengine、Mimo、Step、Qwen Audio、通用 audio transcription 等 |

共同的抽象：`AsrServiceOptions`（`asr_service_options.dart`）与 `AsrServiceKind`（`system`、`sherpa_onnx` 及云类型）。

**对 D6 的直接印证**：「两者可配、默认系统」在 Kelivo 里就是既有形态，不是新发明。

## 二、系统 ASR 的关键行为

来自 `system_asr_service.dart`：

- 状态机：`uninitialized → initializing → ready → listening → stopping`，另有 `unavailable`、`disposed`。
- 会话参数：`listenFor = 1 分钟`、`pauseFor = 4 秒`，`ListenMode.dictation`，`partialResults: true`，`cancelOnError: true`。
- 有**部分结果**：`onResult` 持续回传 `recognizedWords` 与 `finalResult`。
- 有**音量回调**：`onSoundLevelChange`；`asr_provider.dart` 做了归一化（负 dB 用 `(v+60)/60`，否则 `v/12`，都夹到 0–1）。
- 系统识别器可能**自己结束**：收到 `done` 状态时会清会话并回到 ready；调用方要知道「用户没说话」与「正常结束」的区别。
- 会话有代次（`_sessionGeneration`），迟到回调会被丢弃——这一点与外心草稿的「旧结果隔离」原则一致。
- macOS 的 debug/profile 构建被排除在系统 ASR 之外（TCC 会把权限记到 IDE 上），release 包正常。**桌面端要做能力探测，不能假设有系统 ASR。**

## 三、录音时的界面（`chat_input_bar.dart`）

录音态是**替换底行**，不是弹窗：

```text
[× 取消]  [实时波形]  [■ 停止]  [保存为音频]  [✓ 发送]
```

细节：

- 行高保持 32，与普通操作行一致，切换时不跳。
- 波形是**滚动式**，由真实麦克风幅度采样驱动，最新在右；采样间隔 60 ms，带平滑（`previous + (level - previous) * 0.55`）。
- 识别中显示旋转图标 + 文案（`正在转写`），替换波形。
- 「停止」把转写结果写进草稿；**没有识别器时**则把录音作为音频附件。
- 有识别器时仍可显式选择「保存为音频」，把这次录音作为附件而不是文字。
- 识别结果**实时写入输入框**：录制前的文本作为 base，部分结果不断替换其后半段；结束时保留。
- 没检测到语音会给出「没有识别到语音」的提示，而不是静默丢掉。

## 四、输入栏的渐进披露（`chat_input_bar.dart`）

- 左侧动作是**响应式溢出**：按可用宽度逐个放入，预留一个 32 px 的「+」按钮；放不下的全部收进菜单。不是写死显示几个。
- 桌面端「+」打开锚定菜单；移动端「+」打开底部工具面板（`lib/features/chat/widgets/bottom_tools_sheet.dart`）。
- 底部面板：**相机 / 相册 / 文件** 三个等宽卡片（高 72），下面才是技能、世界书、指令注入、OCR、浏览器、清空等低频项。
- 输入框可展开为多行编辑态，展开时保留附件、工具与发送在可达位置。

**对 D2、D7 的直接印证**：默认态极简、低频入口收进面板、拍照/相册/文件三入口——用户裁决与 Kelivo 的既有做法一致。

## 五、照搬到外心时需要改的地方

| Kelivo 的做法 | 外心的差异 | 建议 |
|---|---|---|
| 识别结果实时写进输入框 | 外心草稿有 revision 与跨窗同步 | 转写作为**草稿编辑**进入同一 revision 通道，不能绕开 `setDraft` |
| 音频附件走本地文件 | 外心原件有 256 KiB 单次读取与原件生命周期 | 录音附件按原件流程注册，不新建旁路 |
| 系统 ASR 直接采音 | 外心已有 `beta-audio-recording.ts` 的 MediaRecorder 会话 | 二选一：复用现有录制会话，或系统 ASR 独立会话；**不要两套同时抢麦** |
| 多种云 ASR | 外心当前只有回顾模型配置 | 云 ASR 作为显式新增配置，沿用「外发需明确同意」 |
| 面板里放技能/世界书 | 外心没有这些概念 | 只保留相机/相册/文件，其余按外心自身功能重排 |

## 六、仍未确认

- 系统 ASR 在各平台的权限弹窗文案与时序（Android/iOS 差异）。
- 系统识别器在弱网/离线时的行为（部分机型依赖云端）。
- Kelivo 是否对系统 ASR 做过「识别语言」的自动选择；代码里有 locale 列表与系统 locale，但默认策略需再读。
