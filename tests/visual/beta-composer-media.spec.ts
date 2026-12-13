import { expect, test } from '@playwright/test';

for (const width of [360, 768, 1280]) {
  test(`composer tools, reply and settings round trip at ${width}`, async ({ browser }, testInfo) => {
    const mobile = width < 1024;
    const page = await browser.newPage({
      viewport: { width, height: width === 360 ? 660 : 850 }, hasTouch: mobile,
      ...(mobile ? { userAgent: 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Mobile' } : {}),
    });
    try {
      await page.addInitScript(() => localStorage.setItem('exomind:beta:theme', innerWidth === 768 ? 'dark' : 'light'));
      await page.goto('/beta.html?mock=1&visual=1');
      const more = page.getByRole('button', { name: '更多输入工具' });
      const editor = page.getByRole('textbox', { name: '记录当下' });
      const tools = page.getByRole('group', { name: '输入工具与附件' });
      if (mobile) await more.tap();
      else await more.click();
      await expect(tools).toBeInViewport();
      await page.screenshot({ path: testInfo.outputPath('tools.png') });
      await expect(tools.getByRole('button', { name: '拍照' })).toHaveCount(mobile ? 1 : 0);
      if (mobile) {
        const [capture] = await Promise.all([page.waitForEvent('filechooser'), tools.getByText('拍照').tap()]);
        expect(capture.isMultiple()).toBe(false);
        expect(await capture.element().getAttribute('capture')).toBe('environment');
        await capture.setFiles([]);
      }
      const [picker] = await Promise.all([page.waitForEvent('filechooser'), tools.getByText('相册').click()]);
      expect(picker.isMultiple()).toBe(true);
      await picker.setFiles([{ name: 'sample.png', mimeType: 'image/png', buffer: Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jq5sAAAAASUVORK5CYII=', 'base64') }]);
      await expect(tools).toBeHidden();
      await expect(page.getByLabel('原件队列').getByText('sample.png', { exact: true })).toBeVisible();
      await editor.fill('照片说明');
      const row = page.locator('.beta-now-msg').last();
      await row.locator('[data-citation-source] p').first().click();
      await row.getByRole('button', { name: '回复', exact: true }).click();
      await expect(editor.locator('.beta-citation-chip')).toHaveCount(1);
      await expect(editor).toContainText('照片说明');
      await page.getByTestId(mobile ? 'beta-now-settings' : 'desktop-sidebar-item-settings').click();
      const search = page.getByRole('searchbox', { name: '搜索设置' });
      await search.fill('相册');
      await page.screenshot({ path: testInfo.outputPath('search.png') });
      await search.press('Enter');
      const target = page.locator('[data-setting-id="beta-composer-shortcut"]');
      await expect(target).toBeFocused();
      await expect(target).toBeInViewport();
      await target.getByText('当下快捷入口', { exact: true }).click();
      await page.screenshot({ path: testInfo.outputPath('shortcut.png'), animations: 'disabled' });
      await page.getByRole('dialog').getByText('相册', { exact: true }).click();
      if (mobile) await page.getByRole('button', { name: '当下', exact: true }).click();
      else await page.getByTestId('desktop-sidebar-item-now').click();
      await expect(page.getByRole('button', { name: '快捷打开相册' })).toBeInViewport();
      await expect(editor.locator('.beta-citation-chip')).toHaveCount(1);
      await expect(editor).toContainText('照片说明');
      await expect(page.getByRole('button', { name: '发送', exact: true })).toBeInViewport();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await page.getByRole('button', { name: '发送', exact: true }).click();
      await expect(editor).toHaveText('');
      const saved = page.getByTestId('new-mobile-user-message-row').filter({ hasText: '照片说明' });
      await expect(saved.getByRole('button', { name: /^回复 ·/ })).toBeVisible();
      await expect(saved.getByTestId('beta-now-attachment')).toHaveCount(1);
      await page.screenshot({ path: testInfo.outputPath('sent.png') });
      await page.reload();
      await expect(page.getByRole('button', { name: '快捷打开相册' })).toBeInViewport();
    } finally {
      await page.close();
    }
  });
}

test('multiple photos and a long draft leave the editor and send button reachable in a short viewport', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 392 });
  await page.goto('/beta.html?mock=1&visual=1');
  const editor = page.getByRole('textbox', { name: '记录当下' });
  const history = page.getByLabel('记录历史', { exact: true });
  await expect(history).toBeVisible();
  await history.evaluate(element => { element.scrollTop = 0; });
  await editor.click();
  await expect.poll(() => history.evaluate(element => element.scrollHeight - element.scrollTop - element.clientHeight)).toBeLessThan(3);
  await editor.fill('随手记一段多行文字\n'.repeat(12));
  await page.getByRole('button', { name: '更多输入工具' }).click();
  const [picker] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: '相册', exact: true }).click()]);
  await picker.setFiles(Array.from({ length: 6 }, (_, index) => ({
    name: `photo-${index}.png`, mimeType: 'image/png', buffer: Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jq5sAAAAASUVORK5CYII=', 'base64'),
  })));
  await expect(page.getByText('photo-5.png', { exact: true })).toBeAttached();
  await expect(editor).toBeInViewport({ ratio: 0.98 });
  await expect(page.getByRole('button', { name: '发送', exact: true })).toBeInViewport({ ratio: 1 });
  await expect(page.getByLabel('原件队列')).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
