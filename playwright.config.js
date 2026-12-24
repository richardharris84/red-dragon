import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests/browser',
  timeout: 45000,
  globalTimeout: 600000,
  workers: 1,
  fullyParallel: false,
  reporter: 'list',
  use: {
    baseURL: 'http://127.0.0.1:5178',
    headless: true,
    channel: process.platform === 'win32' ? 'msedge' : undefined,
    launchOptions: { timeout: 20000 },
    actionTimeout: 10000,
    screenshot: 'only-on-failure',
    trace: { mode: 'retain-on-failure', screenshots: false, snapshots: false },
  },
  webServer: [
    { command: 'node server/index.js', url: 'http://127.0.0.1:3101/healthz', timeout: 30000, env: { PORT: '3101', HOST: '127.0.0.1', DATABASE_PATH: ':memory:', ALLOWED_ORIGINS: 'http://127.0.0.1:5178', MATCH_ANALYTICS_URL: '', MATCH_ANALYTICS_TOKEN: '' } },
    { command: 'npm run dev -- --port 5178', url: 'http://127.0.0.1:5178', timeout: 30000, env: { VITE_SERVER_URL: 'ws://127.0.0.1:3101/ws', VITE_CLOUDFLARE_WEB_ANALYTICS_TOKEN: 'browser-test-token' } },
  ],
});
