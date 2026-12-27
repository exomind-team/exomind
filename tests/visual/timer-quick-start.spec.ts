import { expect, test } from '@playwright/test';

test('narrow workspace keeps its draft through search, Escape and a section round trip', async ({ browser }) => {
  const page = await browser.newPage({ viewport: { width: 360, height: 740 }, hasTouch: true });
  try {
    await page.goto('/beta.html?mock=1');
    const editor = page.getByRole('textbox', { name: '记录当下' });
    await editor.fill('切走还要继续写');
    const trigger = page.getByTestId('beta-now-search');
    await trigger.tap();
    const filter = page.getByRole('textbox', { name: '搜索记录' });
    await expect(filter).toBeFocused();
    await filter.fill('没有这样的历史记录');
    await filter.press('Enter');
    await filter.press('Escape');
    await expect(trigger).toBeFocused();
    await expect(page.getByRole('group', { name: '当前记录筛选' })).toBeVisible();
    await page.getByTestId('beta-now-settings').tap();
    await page.getByRole('button', { name: '同步', exact: true }).tap();
    await page.getByRole('button', { name: '当下', exact: true }).tap();
    await page.getByRole('button', { name: '清除记录筛选' }).tap();
    await expect(editor).toHaveText('切走还要继续写');
    await expect(editor).toBeInViewport();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  } finally { await page.close(); }
});

test('retains the actual editor, draft and single navigation path across desktop and mobile widths', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.setViewportSize({ width: 1200, height: 900 });
  await page.goto('/beta.html?mock=1');
  const editor = page.getByRole('textbox', { name: '记录当下' });
  await editor.fill('跨断点草稿');
  const initial = await editor.elementHandle();
  await editor.press('End');
  await editor.press('Shift+ArrowLeft');
  await editor.press('Shift+ArrowLeft');
  expect(await editor.evaluate(() => window.getSelection()?.toString())).toBe('草稿');
  for (const width of [390, 1200]) {
    await page.setViewportSize({ width, height: 844 });
    await expect(page.getByTestId(width < 1024 ? 'beta-now-sync' : 'desktop-sidebar')).toBeVisible();
    await expect(page.getByRole('button', { name: '同步', exact: true })).toHaveCount(1);
    await expect(editor).toBeFocused();
    await expect(editor).toHaveText('跨断点草稿');
    expect(await editor.evaluate(() => window.getSelection()?.toString())).toBe('草稿');
    expect(await editor.evaluate((element, first) => element === first, initial)).toBe(true);
    expect(errors).toEqual([]);
  }
});

test('menu, shortcut recorder and open select own their keys before the timer', async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 820 });
  await page.goto('/beta.html?mock=1&visual=1');
  const strip = page.getByTestId('beta-now-status');
  const end = 'Control+Alt+Shift+e';
  const dialog = page.getByRole('dialog', { name: '结束反馈' });
  await expect(strip).toContainText('剩余');
  await page.getByTestId('beta-now-more').click();
  await page.getByRole('button', { name: '记录选项', exact: true }).focus();
  await page.keyboard.press(end);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('beta-now-more')).toBeFocused();
  await page.getByTestId('desktop-sidebar-item-settings').click();
  const recorder = page.getByRole('button', { name: '设置快捷键：暂停/继续当前时间块' });
  await recorder.click();
  await page.keyboard.press(end);
  await expect(page.getByText('这个组合键已分配给其他操作')).toBeVisible();
  await page.keyboard.press('Escape');
  await page.locator('summary').filter({ hasText: '新块默认值与本机声音' }).click();
  await page.getByRole('combobox', { name: '新规则默认启用' }).click();
  const popup = page.locator('[role="listbox"][data-state="open"]');
  await expect(popup).toBeVisible();
  await page.keyboard.press(end);
  await expect(popup).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(popup).toHaveCount(0);
  await page.getByRole('button', { name: '当下', exact: true }).click();
  await expect(strip).toContainText('剩余');
  await expect(dialog).toHaveCount(0);
  await page.getByRole('textbox', { name: '记录当下' }).press(end);
  await expect(dialog).toBeVisible();
  await expect(strip).toContainText('待反馈');
});

test('starts an idle timeblock without opening the history drawer', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/beta.html?mock=1');
  await page.getByTestId('beta-now-status').click();
  const panel = page.getByRole('group', { name: '快速启动时间块' });
  const name = panel.getByRole('textbox', { name: '时间块名称' });
  await expect(name).toBeFocused();
  await name.fill('手机快速专注');
  await panel.getByLabel('倒计时分钟').fill('37');
  await panel.getByRole('button', { name: '正计时' }).click();
  await expect(panel.getByLabel('倒计时分钟')).toHaveCount(0);
  await panel.getByRole('button', { name: '固定时长' }).click();
  await expect(panel.getByLabel('倒计时分钟')).toHaveValue('37');
  await name.press('Enter');
  await expect(panel).toBeVisible();
  await panel.getByRole('button', { name: '关闭快速启动' }).click();
  await page.getByTestId('beta-now-status').click();
  await expect(name).toHaveValue('手机快速专注');
  await panel.getByRole('button', { name: '开始计时' }).click();
  await expect(page.getByTestId('beta-now-status')).toContainText('手机快速专注');
  await expect(page.locator('.beta-now-drawer-backdrop')).toHaveAttribute('hidden', '');
});
