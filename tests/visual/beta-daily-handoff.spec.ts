import { test, expect } from '@playwright/test';

test('voice shortcut starts dictation and applies the configured transcript template', async ({ browser }) => {
  const page = await browser.newPage();
  try {
    await page.addInitScript(() => {
      localStorage.setItem('exomind:beta:dictation-mode', 'device');
      localStorage.setItem('exomind:beta:dictation-transcript-template', '【语音】{text}');
      class Recognition {
        processLocally = false;
        onstart?: () => void;
        onend?: () => void;
        onresult?: (value: unknown) => void;
        start() {
          if (!this.processLocally) throw new Error('unexpected remote recognition');
          this.onstart?.();
          this.onresult?.({ results: [{ isFinal: false, 0: { transcript: '整理中' } }] });
        }
        stop() {
          this.onresult?.({ results: [{ isFinal: true, 0: { transcript: '整理会议' } }] });
          this.onend?.();
        }
        abort() {}
      }
      Object.defineProperty(window, 'SpeechRecognition', { configurable: true, value: Recognition });
    });
    await page.goto('/beta.html?mock=1&visual=1');
    const editor = page.getByRole('textbox', { name: '记录当下' });
    await editor.focus();
    await page.keyboard.insertText('今天');
    await page.keyboard.press('Control+Alt+m');
    await expect(page.getByRole('button', { name: '结束语音转写' })).toBeVisible();
    await expect(editor).toHaveText('今天整理中');
    await page.keyboard.press('Control+Alt+m');
    await expect(editor).toHaveText('今天【语音】整理会议');
    await expect(editor).toBeFocused();
  } finally { await page.close(); }
});

test('Windows network failure keeps the draft and inserts voice typing at the original caret', async ({ browser }) => {
  const page = await browser.newPage({ userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' });
  try {
    await page.addInitScript(() => {
      class Recognition {
        onerror?: (event: { error: string }) => void;
        start() { this.onerror?.({ error: 'network' }); }
        abort() {}
      }
      Object.defineProperty(window, 'SpeechRecognition', { value: Recognition });
    });
    await page.goto('/beta.html?mock=1&visual=1');
    const editor = page.getByRole('textbox', { name: '记录当下' });
    await editor.focus();
    await page.keyboard.insertText('前后');
    await editor.press('ArrowLeft');
    await page.getByRole('button', { name: '开始语音转写' }).click();
    await page.getByRole('button', { name: '开启', exact: true }).click();
    await page.getByRole('button', { name: '改用 Windows 语音键入' }).click();
    await expect(page.getByRole('textbox', { name: '听写文字' })).toBeFocused();
    await page.keyboard.insertText('中');
    await expect(editor).toHaveText('前后');
    await page.getByRole('button', { name: '加入草稿', exact: true }).click();
    await expect(editor).toHaveText('前中后');
    await expect(editor).toBeFocused();
    await editor.press('Control+z');
    await expect(editor).toHaveText('前后');
  } finally { await page.close(); }
});

for (const width of [360, 1100]) {
  test(`inline dictation and journal capture at ${width}`, async ({ browser }, testInfo) => {
    const page = await browser.newPage({ viewport: { width, height: width === 360 ? 712 : 810 }, hasTouch: width === 360 });
    try {
      await page.addInitScript(() => {
        localStorage.setItem('exomind:beta:theme', innerWidth < 500 ? 'light' : 'dark');
        localStorage.setItem('exomind:beta:dictation-mode', 'device');
        class Recognition {
          processLocally = false;
          onstart?: () => void;
          onend?: () => void;
          onresult?: (value: unknown) => void;
          start() {
            if (!this.processLocally) throw new Error('unexpected remote recognition');
            this.onstart?.();
            this.onresult?.({ results: [{ isFinal: false, 0: { transcript: '正在整理' } }] });
          }
          stop() {
            this.onresult?.({ results: [{ isFinal: true, 0: { transcript: '整理会议纪要' } }] });
            this.onend?.();
          }
          abort() {}
        }
        Object.defineProperty(window, 'SpeechRecognition', { configurable: true, value: Recognition });
      });
      await page.goto('/beta.html?mock=1&visual=1');
      const editor = page.getByRole('textbox', { name: '记录当下' });
      await editor.focus();
      await page.keyboard.insertText('今天');
      await page.getByRole('button', { name: '开始语音转写', exact: true }).click();
      const dialog = page.getByRole('dialog');
      await expect(dialog).toHaveCount(0);
      await expect(editor).toHaveText('今天正在整理');
      await page.getByRole('button', { name: '结束语音转写', exact: true }).click();
      await expect(editor).toHaveText('今天整理会议纪要');
      await expect(editor).toBeFocused();
      await editor.press('Control+z');
      await expect(editor).toHaveText('今天');
      await editor.press('Control+Shift+z');
      await expect(editor).toHaveText('今天整理会议纪要');
      await page.keyboard.insertText('和照片');
      await expect(editor).toHaveText('今天整理会议纪要和照片');
      await page.getByRole('button', { name: '发送', exact: true }).click();
      await expect(editor).toHaveText('');
      await editor.fill('留给自己的另一条草稿');
      const source = page.getByTestId('new-mobile-user-message-row').filter({ hasText: '整理会议纪要和照片' });
      await source.locator('[data-citation-source] p').click();
      await expect(source.getByRole('button', { name: '交接这条记录' })).toHaveCount(0);
      await expect(editor).toHaveText('留给自己的另一条草稿');
      await page.screenshot({ path: testInfo.outputPath('dictation.png'), animations: 'disabled' });
    } finally { await page.close(); }
  });
}
