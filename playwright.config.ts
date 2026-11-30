import { defineConfig } from '@playwright/test';

/**
 * Browser tests load the real extension build (apps/extension/dist/chrome-mv3-e2e) in Chromium and
 * run against local fixtures of x.com and a relay started in-process on port 4781.
 * Build first: `pnpm test:e2e` does it.
 */
export default defineConfig({
  testDir: 'tests/e2e',
  // The relay listens on the fixed port 4781 and the extension profile is per test file.
  workers: 1,
  fullyParallel: false,
  timeout: 90_000,
  expect: { timeout: 10_000 },
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: { trace: 'retain-on-failure' },
});
