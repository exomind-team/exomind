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
      const original = await editor.elementHandle();
      const entry = page.getByRole('button', { name: '打开我的身份' });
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
      const members = page.getByRole('region', { name: /身份与提及/ });
      await expect(members).toContainText('总结助手');
      await expect(members.getByRole('button', { name: /署名|登录/ })).toHaveCount(0);
      await members.getByRole('button', { name: '返回管理' }).click();
      await page.getByRole('button', { name: '当下', exact: true }).click();
      await editor.focus();
      await editor.press('Control+Home');
      await editor.press('ArrowRight');
      await editor.press('ArrowRight');
      const more = page.getByTestId('beta-now-more');
      if (width === 360) await more.tap();
      else await more.click();
      await page.getByRole('button', { name: '提到我' }).click();
      await expect(page.getByRole('dialog', { name: /身份与提及/ })).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await expect(editor).toBeVisible();
      expect(await editor.evaluate((node, first) => node === first, original)).toBe(true);
      await expect(editor).toHaveText('日用草稿');
      await expect(editor).toBeFocused();
      await page.keyboard.insertText('继续');
      await expect(editor).toHaveText('日用继续草稿');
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
      const member = page.getByRole('region', { name: /身份与提及/ });
      await expect(member.getByRole('heading', { level: 3 })).toContainText('本机成员');
      await expect(member).not.toContainText('总结助手');
      await page.getByRole('button', { name: '当下', exact: true }).click();
      await page.getByTestId('beta-now-more').click();
      await page.getByRole('button', { name: '提到我' }).click();
      const dialog = page.getByRole('dialog', { name: /身份与提及/ });
      await expect(dialog).toContainText('本档案');
      await expect(dialog.getByRole('button', { name: '提到我' })).toHaveAttribute('aria-pressed', 'true');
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
