import { defineConfig } from '@playwright/test';
import { existsSync } from 'node:fs';

const localChrome = process.env.BETA_VISUAL_EXECUTABLE
  ?? (process.platform === 'win32' && existsSync('C:/Program Files/Google/Chrome/Application/chrome.exe')
    ? 'C:/Program Files/Google/Chrome/Application/chrome.exe'
    : undefined);

const port = process.env.SYNC_DEMO_PORT ?? '1420';

export default defineConfig({
  testDir: '.',
  testMatch: 'sync-demo.spec.ts',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list']],
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    headless: true,
    trace: 'off',
    video: 'off',
    launchOptions: localChrome ? { executablePath: localChrome } : {},
  },
  webServer: {
    command: `bun run dev -- --port ${port} --strictPort`,
    url: `http://127.0.0.1:${port}`,
    reuseExistingServer: true,
    timeout: 120_000,
  },
});
