import { expect, test } from '@playwright/test';

test('starts an idle timeblock without opening the history drawer', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/beta.html?mock=1');
  await page.getByTestId('beta-now-status').click();
  const panel = page.getByRole('group', { name: '快速启动时间块' });
  await panel.getByRole('textbox', { name: '时间块名称' }).fill('手机快速专注');
  await panel.getByRole('button', { name: '开始计时' }).click();
  await expect(page.getByTestId('beta-now-status')).toContainText('手机快速专注');
  await expect(page.locator('.beta-now-drawer-backdrop')).toHaveAttribute('hidden', '');
});
