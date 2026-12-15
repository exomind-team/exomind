import { expect, test } from '@playwright/test';

for (const width of [360, 1100]) {
  test(`management and keyboard focus keep the same draft at ${width}`, async ({ browser }, testInfo) => {
    const page = await browser.newPage({ viewport: { width, height: 780 }, hasTouch: width === 360 });
    try {
      await page.goto('/beta.html?mock=1&visual=1');
      const editor = page.getByRole('textbox', { name: '记录当下' });
      await expect(editor).toBeVisible();
      await page.keyboard.press('Enter');
      await expect(editor).toBeFocused();
      await page.keyboard.insertText('日用草稿');
      const entry = page.getByRole('button', { name: '打开身份管理' });
      if (width === 360) await entry.tap();
      else await entry.click();
      const management = page.getByRole('region', { name: '当前身份与档案' });
      await expect(management).toContainText('本机成员');
      await expect(management.getByRole('button', { name: '跨端登录' })).toHaveCount(0);
      await management.getByText('当前接入', { exact: false }).first().click();
      await expect(management.getByText('持久实例')).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await page.screenshot({ path: testInfo.outputPath('management.png') });
      await management.getByRole('button', { name: '成员与来源' }).click();
      await expect(page.getByRole('dialog')).toContainText('总结助手');
      await page.keyboard.press('Escape');
      await expect(editor).toHaveText('日用草稿');
    } finally { await page.close(); }
  });

  test(`member completion, keyboard selection and scoped inbox at ${width}`, async ({ browser }, testInfo) => {
    const page = await browser.newPage({ viewport: { width, height: 780 }, hasTouch: width === 360 });
    try {
      await page.goto('/beta.html?mock=1&visual=1');
      const editor = page.getByRole('textbox', { name: '记录当下' });
      await editor.focus();
      await page.keyboard.insertText('@');
      const picker = page.getByRole('region', { name: '选择提及成员' });
      await expect(picker.getByRole('button', { name: /^总结助手 Agent/ })).toBeVisible();
      await page.screenshot({ path: testInfo.outputPath('picker.png') });
      await editor.press('ArrowDown');
      await editor.press('Enter');
      await expect(editor).toContainText('@本机成员');
      await page.keyboard.insertText('请看本条');
      await page.getByRole('button', { name: '发送', exact: true }).click();
      await expect(editor).toHaveText('');
      const row = page.getByTestId('new-mobile-user-message-row').filter({ hasText: '请看本条' });
      await row.getByRole('button', { name: '@本机成员', exact: true }).click();
      const dialog = page.getByRole('dialog');
      await expect(dialog).toContainText('本档案');
      await dialog.getByRole('button', { name: '提到我' }).click();
      await expect(dialog.getByRole('button').filter({ hasText: '请看本条' })).toHaveCount(1);
      await dialog.getByRole('button').filter({ hasText: '请看本条' }).click();
      await expect(page.locator('[data-message-located="true"]')).toContainText('请看本条');
      await editor.focus();
      await page.keyboard.insertText('#');
      await expect(page.getByRole('region', { name: '选择引用时间块' })).toBeVisible();
      await expect(picker).toHaveCount(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    } finally { await page.close(); }
  });
}
