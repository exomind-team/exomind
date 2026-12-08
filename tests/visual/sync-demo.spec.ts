import { expect, test } from '@playwright/test';

/** Drives the standalone sync demo in a real browser, one test per demo step.
 * These are the same D1–D7 the user will click by hand, so a green run here
 * means the page is actually operable, not merely that the model compiles. */

test.describe('sync demo · D1–D7', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/sync-demo.html');
    await expect(page.getByRole('heading', { name: '外心同步交互 demo' })).toBeVisible();
  });

  test('D1 shows two devices with a clear non-colour state', async ({ page }) => {
    await expect(page.getByTestId('device-a')).toBeVisible();
    await expect(page.getByTestId('device-b')).toBeVisible();
    await expect(page.getByTestId('device-a-empty')).toHaveText(/尚未发现/);
    await expect(page.getByTestId('device-b-empty')).toHaveText(/尚未发现/);
  });

  test('D2 discovery makes both sides see each other', async ({ page }) => {
    await page.getByTestId('device-a-discover').click();
    await expect(page.getByTestId('device-a-peer-state')).toHaveText('已发现·未配对');
    await expect(page.getByTestId('device-b-peer-state')).toHaveText('已发现·未配对');
    await expect(page.getByTestId('device-a-timeline-discovered')).toContainText('公告');
  });

  test('D3 pairing leaves B waiting for confirmation', async ({ page }) => {
    await page.getByTestId('device-a-discover').click();
    await page.getByTestId('device-a-pair').click();
    await expect(page.getByTestId('device-a-peer-state')).toHaveText('待确认');
    await expect(page.getByTestId('device-b-peer-state')).toHaveText('待确认');
    await expect(page.getByTestId('device-a-timeline-member')).toContainText('等待对方接受');
  });

  test('D4 accepting brings both sides to ready with a stage timeline', async ({ page }) => {
    await page.getByTestId('device-a-discover').click();
    await page.getByTestId('device-a-pair').click();
    await page.getByTestId('device-b-accept').click();
    await expect(page.getByTestId('device-a-peer-state')).toHaveText('已就绪');
    await expect(page.getByTestId('device-b-peer-state')).toHaveText('已就绪');
    for (const stage of ['scan', 'discovered', 'reachable', 'authorized', 'member', 'route', 'sync', 'ready']) {
      await expect(page.getByTestId(`device-a-timeline-${stage}`)).toContainText('成功');
    }
  });

  test('D5 a written record reaches B', async ({ page }) => {
    await page.getByTestId('device-a-discover').click();
    await page.getByTestId('device-a-pair').click();
    await page.getByTestId('device-b-accept').click();
    await page.getByTestId('device-a-draft').fill('下午三点开会');
    await page.getByTestId('device-a-send').click();
    await expect(page.getByTestId('device-b-timeline-sync')).toContainText('下午三点开会');
  });

  test('D6 revoke blocks re-pairing, delete clears it and allows re-pairing', async ({ page }) => {
    const pair = async () => {
      await page.getByTestId('device-a-discover').click();
      await page.getByTestId('device-a-pair').click();
      await page.getByTestId('device-b-accept').click();
      await expect(page.getByTestId('device-a-peer-state')).toHaveText('已就绪');
    };
    await pair();

    // Revoke keeps the record and blocks the next pairing. This is the defect.
    await page.getByTestId('device-a-revoke').click();
    await expect(page.getByTestId('device-a-peer-state')).toHaveText('已撤销·记录仍在');
    // The block is visible before clicking: the reason sits next to the button.
    await expect(page.getByTestId('device-a-pair-reason')).toContainText('已撤销的成员记录');
    await page.getByTestId('device-a-pair').click();
    await expect(page.getByTestId('demo-notice')).toContainText('已撤销的成员记录');

    // Delete removes it from both sides.
    await page.getByTestId('device-a-remove').click();
    await expect(page.getByTestId('device-a-empty')).toBeVisible();
    await expect(page.getByTestId('device-b-empty')).toBeVisible();

    // And pairing works again.
    await pair();
    await page.getByTestId('device-a-draft').fill('重新配对后的记录');
    await page.getByTestId('device-a-send').click();
    await expect(page.getByTestId('device-b-timeline-sync')).toContainText('重新配对后的记录');
  });

  test('D7 a half-finished pairing can be cancelled without blocking', async ({ page }) => {
    await page.getByTestId('device-a-discover').click();
    await page.getByTestId('device-a-pair').click();
    await expect(page.getByTestId('device-a-peer-state')).toHaveText('待确认');
    await page.getByTestId('device-a-cancel').click();
    await expect(page.getByTestId('device-a-empty')).toBeVisible();

    await page.getByTestId('device-a-discover').click();
    await page.getByTestId('device-a-pair').click();
    await page.getByTestId('device-b-accept').click();
    await expect(page.getByTestId('device-a-peer-state')).toHaveText('已就绪');
  });

  test('failure injection lands on the right stage', async ({ page }) => {
    const inject = async (target: string, failure: string) => {
      await page.getByTestId('inject-target').selectOption(target);
      await page.getByTestId('inject-failure').selectOption(failure);
      await page.getByTestId('inject-apply').click();
    };

    await page.getByTestId('device-a-discover').click();
    await inject('pair', 'unreachable');
    await page.getByTestId('device-a-pair').click();
    await expect(page.getByTestId('device-a-timeline-reachable')).toContainText('失败');

    await page.getByTestId('demo-reset').click();
    await page.getByTestId('device-a-discover').click();
    await inject('pair', 'timeout');
    await page.getByTestId('device-a-pair').click();
    await expect(page.getByTestId('device-a-timeline-reachable')).toContainText('超时');

    await page.getByTestId('demo-reset').click();
    await page.getByTestId('device-a-discover').click();
    await inject('pair', 'identity_mismatch');
    await page.getByTestId('device-a-pair').click();
    await expect(page.getByTestId('device-a-timeline-authorized')).toContainText('失败');

    await page.getByTestId('demo-reset').click();
    await page.getByTestId('device-a-discover').click();
    await page.getByTestId('device-a-pair').click();
    await page.getByTestId('device-b-accept').click();
    await inject('sync', 'disconnected');
    await page.getByTestId('device-a-draft').fill('中途断开');
    await page.getByTestId('device-a-send').click();
    await expect(page.getByTestId('device-a-timeline-sync')).toContainText('断开');
    await expect(page.getByTestId('demo-notice')).toContainText('同步失败');
  });

  test('reset returns to the initial state', async ({ page }) => {
    await page.getByTestId('device-a-discover').click();
    await page.getByTestId('device-a-pair').click();
    await page.getByTestId('device-b-accept').click();
    await expect(page.getByTestId('device-a-peer-state')).toHaveText('已就绪');
    await page.getByTestId('demo-reset').click();
    await expect(page.getByTestId('device-a-empty')).toBeVisible();
    await expect(page.getByTestId('device-b-empty')).toBeVisible();
  });

  test('narrow viewport keeps the primary actions reachable', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.getByTestId('device-a-discover')).toBeVisible();
    await page.getByTestId('device-a-discover').click();
    await page.getByTestId('device-a-pair').click();
    await expect(page.getByTestId('device-a-peer-state')).toHaveText('待确认');
    const body = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
    expect(body).toBe(true);
  });
});
