import { expect, test, type Browser, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

const OUTPUT_DIR = process.env.BETA_DEMO_OUTPUT
  ?? 'G:/exomind-handoff/visual-baseline/wide-timer-demos';
const BASE = '/beta.html?mock=1&visual=1';
const POSITION_KEY = 'exomind:beta:timer-strip-position';
const CLICK_KEY = 'exomind:beta:timer-strip-click';

async function shot(page: Page, name: string) {
  await page.locator('.beta-now-scroll').evaluate(element => { element.scrollTop = 0; });
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(OUTPUT_DIR, `${name}.png`) });
}

async function mobile(browser: Browser, options: { theme?: 'light' | 'dark'; position?: 'top' | 'bottom'; click?: 'expand' | 'ignore' } = {}) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await context.addInitScript(({ theme, position, click }) => {
    localStorage.setItem('exomind:beta:theme', theme);
    localStorage.setItem('exomind:beta:timer-strip-position', position);
    localStorage.setItem('exomind:beta:timer-strip-click', click);
  }, { theme: options.theme ?? 'light', position: options.position ?? 'bottom', click: options.click ?? 'expand' });
  const pageInstance = await context.newPage();
  await pageInstance.goto(BASE);
  await pageInstance.waitForSelector('[data-testid="beta-now-header"]');
  return { context, page: pageInstance };
}

test('wide-screen demos', async ({ browser }) => {
  mkdirSync(OUTPUT_DIR, { recursive: true });
  const context = await browser.newContext({ viewport: { width: 1200, height: 900 } });
  await context.addInitScript(() => localStorage.setItem('exomind:beta:theme', 'light'));
  const page = await context.newPage();

  await page.goto(BASE);
  await page.waitForSelector('[data-testid="beta-now-header"]');
  await expect(page.getByTestId('desktop-sidebar')).toBeVisible();
  await shot(page, 'wide-full-1200x900');
  await page.getByTestId('desktop-sidebar-toggle').click();
  await expect(page.getByTestId('desktop-sidebar')).toHaveAttribute('data-state', 'collapsed');
  await shot(page, 'wide-full-collapsed-1200x900');
  await page.getByTestId('desktop-sidebar-toggle').click();
  await expect(page.getByTestId('desktop-sidebar')).toHaveAttribute('data-state', 'expanded');

  await page.getByRole('button', { name: /预览图片 白板照片/ }).first().click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await expect(page.getByRole('button', { name: /下载图片 白板照片/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /分享图片 白板照片/ })).toHaveCount(0);
  await shot(page, 'desktop-image-preview-download-1200x900');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);

  await context.close();
});

test('mobile timer demos', async ({ browser }) => {
  mkdirSync(OUTPUT_DIR, { recursive: true });
  const { context, page } = await mobile(browser);
  await page.waitForSelector('[data-testid="beta-now-status-clock"]');
  await shot(page, 'timer-strip-390x844');

  await page.getByTestId('beta-now-status').click();
  await page.waitForSelector('[data-testid="beta-now-timer-dock"]');
  await expect(page.getByTestId('beta-now-timer-dock-clock')).toHaveText(/\d{2}:\d{2}/);
  await shot(page, 'timer-card-390x844');

  await page.getByRole('button', { name: '暂停计时' }).click();
  await expect(page.getByTestId('beta-now-timer-dock').getByText(/已暂停/)).toBeVisible();
  await shot(page, 'timer-card-paused-390x844');

  await page.getByTestId('beta-now-timer-dock-clock').click();
  await expect(page.getByTestId('beta-now-timer-dock')).toHaveCount(0);
  await expect(page.getByTestId('beta-now-status')).toBeVisible();
  await context.close();
});

test('mobile top strip', async ({ browser }) => {
  mkdirSync(OUTPUT_DIR, { recursive: true });
  const { context, page } = await mobile(browser, { position: 'top' });
  await page.waitForSelector('[data-testid="beta-now-status-clock"]');
  await shot(page, 'timer-top-390x844');
  await context.close();
});

test('mobile ignore click', async ({ browser }) => {
  mkdirSync(OUTPUT_DIR, { recursive: true });
  const { context, page } = await mobile(browser, { click: 'ignore' });
  await page.getByTestId('beta-now-status').click();
  await expect(page.getByTestId('beta-now-timer-dock')).toHaveCount(0);
  await shot(page, 'timer-ignore-390x844');
  await context.close();
});

test('mobile timer settings', async ({ browser }) => {
  mkdirSync(OUTPUT_DIR, { recursive: true });
  const { context, page } = await mobile(browser);
  await page.getByRole('button', { name: '设置', exact: true }).click();
  const position = page.getByText('计时条位置', { exact: true });
  await position.scrollIntoViewIfNeeded();
  await expect(position).toBeVisible();
  await expect(page.getByText('点击计时条', { exact: true })).toBeVisible();
  await shot(page, 'settings-timer-strip-390x844');
  await context.close();
});

test('dark demos', async ({ browser }) => {
  mkdirSync(OUTPUT_DIR, { recursive: true });
  const desktop = await browser.newContext({ viewport: { width: 1200, height: 900 } });
  await desktop.addInitScript(() => localStorage.setItem('exomind:beta:theme', 'dark'));
  const desktopPage = await desktop.newPage();
  await desktopPage.goto(BASE);
  await desktopPage.waitForSelector('[data-testid="beta-now-header"]');
  await shot(desktopPage, 'wide-full-1200x900-dark');
  await desktop.close();

  const { context, page } = await mobile(browser, { theme: 'dark' });
  await page.getByTestId('beta-now-status').click();
  await page.waitForSelector('[data-testid="beta-now-timer-dock"]');
  await shot(page, 'timer-card-390x844-dark');
  await context.close();
});
