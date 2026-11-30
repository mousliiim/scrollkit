/**
 * Page load cost of the relay pages and the popup, old vs new, on an emulated mid-range phone
 * (CPU throttled 4×). Writes test-results/pages-<variant>.json.
 */

import { once } from 'node:events';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { chromium, expect, test } from '@playwright/test';
import { loadAssets } from '../../apps/relay/src/assets';
import { createRemoteServer } from '../../apps/relay/src/server';

const variant = process.env.SCROLLKIT_BENCH === 'old' ? 'old' : 'new';
const baseline = process.env.SCROLLKIT_BASELINE ?? '';
const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0;

test('page load', async () => {
  const relay =
    variant === 'new'
      ? createRemoteServer({ assets: loadAssets(path.resolve(import.meta.dirname, '../../apps/relay/dist/public')) })
      : (await import(path.join(baseline, 'remote/server.mjs'))).createRemoteServer();
  relay.server.listen(4781, '127.0.0.1');
  await once(relay.server, 'listening');
  const browser = await chromium.launch({ channel: 'chromium' });
  const results: Record<string, number> = {};
  for (const [name, url, ready] of [
    ['remote', 'http://127.0.0.1:4781/', '#code:not([disabled])'],
    ['screen', 'http://127.0.0.1:4781/screen', '#screen-code:not(:empty)'],
  ] as const) {
    const samples: number[] = [];
    for (let round = 0; round < 7; round++) {
      const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
      const page = await context.newPage();
      const cdp = await context.newCDPSession(page);
      await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
      const started = Date.now();
      await page.goto(url);
      await expect(page.locator(ready)).toBeAttached();
      samples.push(Date.now() - started);
      await context.close();
    }
    results[`${name}ReadyMs`] = median(samples);
  }
  await browser.close();
  relay.server.closeAllConnections();
  await new Promise<void>(resolve => relay.server.close(() => resolve()));
  mkdirSync('test-results', { recursive: true });
  writeFileSync(`test-results/pages-${variant}.json`, JSON.stringify(results, null, 2));
  console.log(variant, results);
});
