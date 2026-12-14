import { defineConfig } from '@playwright/test';
import { existsSync } from 'node:fs';

const localChrome = process.env.BETA_VISUAL_EXECUTABLE
  ?? (process.platform === 'win32' && existsSync('C:/Program Files/Google/Chrome/Application/chrome.exe')
    ? 'C:/Program Files/Google/Chrome/Application/chrome.exe'
    : undefined);

const port = Number(process.env.SYNC_DEMO_PORT ?? '1420');
if (!Number.isInteger(port) || port < 1 || port > 65534) throw new Error('Invalid sync demo port');

export default defineConfig({
  testDir: '.',
  testMatch: ['sync-product-demo.spec.ts', 'timer-quick-start.spec.ts', 'beta-composer-media.spec.ts', 'beta-daily-handoff.spec.ts', 'beta-member-references.spec.ts'],
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list']],
  timeout: 30_000,
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    headless: true,
    trace: 'off',
    video: 'off',
    launchOptions: localChrome ? { executablePath: localChrome } : {},
  },
  webServer: {
    command: `node node_modules/vite/bin/vite.js --host 127.0.0.1 --port ${port} --strictPort`,
    cwd: process.cwd(),
    env: { EXOMIND_WEB_PORT: String(port), EXOMIND_HMR_PORT: String(port + 1) },
    url: `http://127.0.0.1:${port}/sync-demo.html`,
    reuseExistingServer: false,
    timeout: 120_000,
  },
});
