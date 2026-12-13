import { test, expect } from '@playwright/test';

for (const width of [360, 1100]) {
  test(`daily capture, handoff and acceptance at ${width}`, async ({ browser }, testInfo) => {
    const page = await browser.newPage({ viewport: { width, height: width === 360 ? 712 : 810 }, hasTouch: width === 360 });
    try {
      await page.addInitScript(() => {
        localStorage.setItem('exomind:beta:theme', innerWidth < 500 ? 'light' : 'dark');
        class Recognition {
          processLocally = false;
          onstart?: () => void;
          onend?: () => void;
          onresult?: (value: unknown) => void;
          start() {
            if (!this.processLocally) throw new Error('unexpected remote recognition');
            this.onstart?.();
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
      await editor.fill('今天');
      const tools = page.getByRole('button', { name: '更多输入工具' });
      await tools.click();
      await page.getByRole('button', { name: '听写', exact: true }).click();
      const dialog = page.getByRole('dialog');
      await dialog.getByRole('button', { name: '说完了' }).click();
      await expect(dialog.getByLabel('听写文字')).toHaveValue('整理会议纪要');
      await dialog.getByLabel('听写文字').fill('整理会议纪要和照片');
      await dialog.getByRole('button', { name: '加入草稿' }).click();
      await expect(editor).toContainText('整理会议纪要和照片');
      await expect(editor).toContainText('今天');
      await page.getByRole('button', { name: '发送', exact: true }).click();
      await expect(editor).toHaveText('');
      await editor.fill('留给自己的另一条草稿');
      const source = page.getByTestId('new-mobile-user-message-row').filter({ hasText: '整理会议纪要和照片' });
      await source.locator('[data-citation-source] p').click();
      await source.getByRole('button', { name: '交接这条记录' }).click();
      await expect(dialog).toContainText('整理会议纪要和照片');
      await dialog.getByLabel('交接说明').fill('请校对会议纪要');
      await dialog.getByRole('button', { name: '确认发起交接' }).click();
      await expect(dialog).toContainText('待签收');
      await page.screenshot({ path: testInfo.outputPath('offer.png'), animations: 'disabled' });
      for (const name of ['签收', '认领', '开始处理']) {
        await dialog.getByRole('button', { name, exact: true }).click();
      }
      await dialog.getByLabel('回传内容').fill('已核对，第二段补充了时间。');
      await dialog.getByRole('button', { name: '回传结果', exact: true }).click();
      await expect(dialog).toContainText('待验收');
      await expect(dialog).toContainText('已核对，第二段补充了时间。');
      await expect(dialog.getByLabel('验收意见')).toHaveValue('');
      await expect(dialog.getByRole('button', { name: '验收通过', exact: true })).toBeInViewport();
      await page.screenshot({ path: testInfo.outputPath('returned.png'), animations: 'disabled' });
      await dialog.getByRole('button', { name: '验收通过', exact: true }).click();
      await expect(dialog).toContainText('已验收');
      await page.keyboard.press('Escape');
      await expect(editor).toHaveText('留给自己的另一条草稿');
      if (await tools.getAttribute('aria-expanded') === 'false') await tools.click();
      await page.getByRole('button', { name: '交接', exact: true }).click();
      await expect(dialog.getByText('请校对会议纪要', { exact: true })).toBeVisible();
      await dialog.getByText('请校对会议纪要', { exact: true }).click();
      await expect(dialog).toContainText('已验收');
      await expect(dialog.getByRole('button', { name: '签收', exact: true })).toHaveCount(0);
      await dialog.getByRole('button', { name: '查看所附记录' }).click();
      await expect(page.locator('[data-message-located="true"]')).toContainText('整理会议纪要和照片');
      await expect(editor).toHaveText('留给自己的另一条草稿');
    } finally { await page.close(); }
  });
}
