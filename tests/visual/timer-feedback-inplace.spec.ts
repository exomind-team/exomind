import { expect, test, type Page } from '@playwright/test';

/** Regression guard for the reported bug: pressing the timer card's feedback
 * action must open the form in place. Opening the record drawer to host the
 * form both moved the user away from the log and rendered the dialog beneath
 * the drawer (drawer z-index 81 vs dialog z-index 50). */
const PHONE = { width: 390, height: 844 };

async function openMockPage(page: Page) {
  await page.setViewportSize(PHONE);
  await page.goto('/beta.html?mock=1&visual=1');
  await page.waitForSelector('[data-testid="beta-now-status"]', { timeout: 30_000 });
}

async function openTimerCard(page: Page) {
  const status = page.locator('[data-testid="beta-now-status"]');
  // The strip only activates when the click preference is "expand".
  if (await status.evaluate(node => node.tagName === 'BUTTON')) await status.click();
  return page.locator('[data-testid="beta-now-timer-dock"]');
}

function visibleForm(page: Page) {
  return page.getByTestId('new-focus-feedback-textarea').filter({ visible: true }).first();
}

test.describe('timer card feedback stays in place', () => {
  test('opens the form without opening the drawer', async ({ page }) => {
    await openMockPage(page);
    const dock = await openTimerCard(page);
    test.skip(!(await dock.count()), 'mock profile has no active block');

    const feedback = dock.getByTestId('beta-now-timer-feedback');
    await expect(feedback).toBeVisible();
    await feedback.click();

    await expect(visibleForm(page)).toBeVisible();
    // The drawer must remain closed: its backdrop stays hidden.
    await expect(page.locator('.beta-now-drawer-backdrop')).toHaveAttribute('hidden', '');
  });

  test('renders the form above the drawer layer', async ({ page }) => {
    await openMockPage(page);
    const dock = await openTimerCard(page);
    test.skip(!(await dock.count()), 'mock profile has no active block');
    await dock.getByTestId('beta-now-timer-feedback').click();

    const form = visibleForm(page);
    await expect(form).toBeVisible();
    const layers = await form.evaluate(node => {
      const dialog = node.closest('[role="dialog"]') as HTMLElement | null;
      return { dialogZ: dialog ? Number(getComputedStyle(dialog).zIndex) : NaN };
    });
    expect(Number.isNaN(layers.dialogZ)).toBe(false);
    // The record drawer sits at 81.
    expect(layers.dialogZ).toBeGreaterThan(81);
  });

  test('accepts typed feedback and never submits while controls are blocked', async ({ page }) => {
    await openMockPage(page);
    const dock = await openTimerCard(page);
    test.skip(!(await dock.count()), 'mock profile has no active block');
    await dock.getByTestId('beta-now-timer-feedback').click();

    const form = visibleForm(page);
    await expect(form).toBeVisible();
    await form.fill('端到端验证：计时卡就地反馈');
    await expect(form).toHaveValue('端到端验证：计时卡就地反馈');
    // In the visual fixture the timeblock history is intentionally incomplete,
    // so controls stay blocked. Submitting must remain disabled rather than
    // silently sending a command whose result the user cannot see.
    await expect(page.getByTestId('new-focus-feedback-confirm').filter({ visible: true }).first()).toBeDisabled();
  });
});
