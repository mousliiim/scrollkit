import { once } from 'node:events';
import path from 'node:path';
import { chromium, expect, test } from '@playwright/test';
import { loadAssets } from '../../apps/relay/src/assets';
import { createRemoteServer, type RemoteServer } from '../../apps/relay/src/server';

/** Phone, tablet and desktop widths the remote and the screen must fit without horizontal scrolling. */
const WIDTHS = [320, 375, 390, 430, 768, 1024, 1440];

let relay: RemoteServer;

test.beforeAll(async () => {
  relay = createRemoteServer({
    fixedCode: '135790',
    assets: loadAssets(path.resolve(import.meta.dirname, '../../apps/relay/dist/public')),
  });
  relay.server.listen(4781, '127.0.0.1');
  await once(relay.server, 'listening');
});

test.afterAll(async () => {
  // Browsers keep idle keep-alive sockets: close them, or the port stays taken for the next test file.
  relay.server.closeAllConnections();
  await new Promise<void>(resolve => relay.server.close(() => resolve()));
});

for (const width of WIDTHS) {
  test(`remote and screen fit a ${width}px viewport`, async () => {
    const browser = await chromium.launch({ channel: 'chromium' });
    const context = await browser.newContext({ viewport: { width, height: width < 768 ? 800 : 900 }, hasTouch: width < 768 });
    const page = await context.newPage();
    await page.goto('http://127.0.0.1:4781/');
    await expect(page.locator('#pair')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.locator('#code').fill('135790');
    await page.locator('#pair button[type="submit"]').click();
    await expect(page.locator('#player')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    // Touch targets of the transport keep a usable size.
    const box = await page.locator('button[data-command="toggle-play"]').boundingBox();
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(40);
    await page.screenshot({ path: test.info().outputPath(`remote-${width}.png`), fullPage: true });

    await page.goto('http://127.0.0.1:4781/screen');
    await expect(page.locator('#screen-code')).toHaveText(/^\d{6}$/);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await browser.close();
  });
}

test('the remote honours prefers-reduced-motion', async () => {
  const browser = await chromium.launch({ channel: 'chromium' });
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' });
  const page = await context.newPage();
  await page.goto('http://127.0.0.1:4781/');
  const durations = await page.evaluate(() =>
    [...document.querySelectorAll('button')].map(button => getComputedStyle(button).transitionDuration),
  );
  expect(durations.every(duration => duration.split(',').every(value => Number.parseFloat(value) <= 0.01))).toBe(true);
  await browser.close();
});
