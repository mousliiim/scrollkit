import { defineConfig } from '@playwright/test';

/** Before/after benchmark (see docs/BENCHMARKS.md). Not part of `pnpm test:e2e`. */
export default defineConfig({
  testDir: '.',
  workers: 1,
  timeout: 300_000,
  reporter: 'list',
});
