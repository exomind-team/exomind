#!/usr/bin/env bun

import { writeFile } from 'node:fs/promises';

function value(name: string): string {
  const index = process.argv.indexOf(name);
  const result = index >= 0 ? process.argv[index + 1] : undefined;
  if (!result) throw new Error(`缺少参数 ${name}`);
  return result;
}

const tag = value('--tag');
const sourceSha = value('--source-sha');
const betaVersion = value('--beta-version');
const validationRun = value('--validation-run');
const output = value('--output');
if (!/^v0\.6\.[0-9]+$/.test(tag)) throw new Error(`不支持的 0.6 preview tag: ${tag}`);
if (!/^[0-9a-f]{40}$/i.test(sourceSha)) throw new Error('source-sha 必须是完整 40 位 SHA');

const body = `## 给使用者看的摘要

${tag} preview：我们把最近一次 Android 相册和剪贴板发送问题的修复，连同 Windows、Linux 和 Android 的同源验证制品整理成一个可下载的 0.6 预览版。它适合继续实测，不建议当作长期稳定版使用。

## What Changed / 本次变化

- 我们让 Android 的“相册”按钮优先打开系统照片选择器，在设备不支持时明确回退到文件选择器并说明原因。
- 我们让剪贴板文字和附件在同一发送事务中完成暂存，再进入发送队列，减少附件处理中途被误取消的情况。
- 我们补齐了候选锁、ADB 相册冒烟和 APK 身份回读的交接入口，后续遇到同类问题可以按同一证据链复查。
- 这是 0.6 预览版，当前公开包覆盖 Windows、Linux 和 Android。macOS runner 在本轮被托管环境取消，未纳入下载资产。跨设备配对、后台策略和具体设备兼容性仍应按实际设备复测。

## Developer Notes / 工程证据

- Git tag：${tag}
- Beta candidate：${betaVersion}
- Candidate source SHA：${sourceSha}
- Beta Build Validation run：https://github.com/exomind-team/exomind/actions/runs/${validationRun}
- Android applicationId：com.exomind.app
- Release assets are promoted from the exact successful Windows/Linux/Android Beta Validation artifacts.\n`;

await writeFile(output, body, 'utf8');
