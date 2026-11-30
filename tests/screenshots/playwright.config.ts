import { defineConfig } from '@playwright/test';

/**
 * Product screenshots (`pnpm screenshots`): real builds, demonstration data, written to assets/screenshots.
 * Set SCROLLKIT_SCREENSHOTS to write them somewhere else (for example while iterating on a design).
 */
export default defineConfig({
  testDir: '.',
  workers: 1,
  fullyParallel: false,
  timeout: 120_000,
  expect: { timeout: 10_000 },
  reporter: 'list',
  use: { trace: 'retain-on-failure' },
});
