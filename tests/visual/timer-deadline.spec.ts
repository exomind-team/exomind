import { expect, test } from '@playwright/test';

test('plays the configured advance alert and then the countdown end sound', async ({ page }) => {
  await page.addInitScript(() => {
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () {
      return play.call(this).then(() => {
        document.documentElement.dataset.played = `${document.documentElement.dataset.played ?? ''} ${this.getAttribute('src')}`;
      });
    };
  });
  await page.clock.install();
  await page.goto('/beta.html?mock=1&visual=1&mockDeadline=audio');
  await page.getByRole('button', { name: '配置提前 10 秒提醒' }).click();
  await page.getByRole('button', { name: '开始 15 秒有声演示' }).click();
  await page.clock.runFor(6_000);
  await expect(page.getByRole('alert', { name: '前台提醒' })).toContainText('提前 10 秒');
  await expect(page.locator('html')).toHaveAttribute('data-played', /space-center-alert/);
  await expect(page.locator('html')).not.toHaveAttribute('data-played', /timer-end-dang/);
  await page.clock.runFor(10_000);
  await expect(page.locator('html')).toHaveAttribute('data-played', /space-center-alert.*timer-end-dang/);
  expect((await page.locator('html').getAttribute('data-played'))?.match(/space-center-alert/g)).toHaveLength(1);
  await page.getByRole('button', { name: '关闭前台提醒' }).click();
  await page.getByTestId('desktop-sidebar-item-settings').click();
  const history = page.getByRole('region', { name: '本机提醒记录' });
  await history.locator('summary').focus();
  await page.keyboard.press('Enter');
  const entry = history.getByRole('listitem');
  await expect(entry).toHaveCount(1);
  await expect(entry).toContainText('demo-advance');
  await expect(entry).toContainText('横幅已呈现');
  await expect(entry).toContainText('播放器已起播');
  await expect(entry).toContainText('已关闭');
  const trace = page.getByRole('region', { name: '提醒调试日志' });
  await expect(trace.getByRole('switch', { name: '记录提醒调试日志' })).toBeChecked();
  await trace.locator('summary').click();
  await expect(trace.getByText(/跨过提前阈值/).first()).toBeVisible();
  await page.setViewportSize({ width: 350, height: 740 });
  await expect(entry).toBeVisible();
  await expect(trace.locator('details')).toHaveAttribute('open', '');
  for (const section of [history, trace]) expect(await section.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
});

test('a soft deadline stays active until the user ends it in place', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.clock.install();
  await page.goto('/beta.html?mock=1&visual=1&mockDeadline=1');
  const strip = page.getByTestId('beta-now-status');
  await expect(strip).toContainText('剩余');
  await page.clock.runFor(15_000);
  await expect(strip).toContainText('到点继续');
  await strip.click();
  const dock = page.getByTestId('beta-now-timer-dock');
  await expect(dock).toContainText('到点继续');
  await dock.getByRole('button', { name: '结束时间块并填写反馈' }).click();
  const form = page.getByRole('dialog', { name: '结束反馈' });
  await expect(form).toBeVisible();
  await expect(page.locator('.beta-now-drawer-backdrop')).toHaveAttribute('hidden', '');
  await form.getByTestId('new-focus-feedback-textarea').fill('已完成本次专注');
  await form.getByTestId('new-focus-feedback-confirm').click();
  await expect(strip).toContainText('暂无进行中的时间块');
});
