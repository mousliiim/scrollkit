/**
 * Reproducible performance scenarios, run once per implementation:
 *   SCROLLKIT_BENCH=new pnpm exec playwright test -c tests/bench/playwright.config.ts
 *   SCROLLKIT_BENCH=old SCROLLKIT_BASELINE=/path/to/previous/checkout pnpm exec playwright test -c tests/bench/playwright.config.ts
 * Results are written to test-results/bench-<variant>.json. Both variants use the same local X fixtures,
 * the same machine and Chromium build; only the extension, relay and pages under test change.
 */

import { once } from 'node:events';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, type Page, test } from '@playwright/test';
import { loadAssets } from '../../apps/relay/src/assets';
import { createRemoteServer } from '../../apps/relay/src/server';
import { EXTENSION_PATH, launchExtension } from '../e2e/support/extension';
import { clipForURL, installXSite } from '../e2e/support/x-site';

const variant = process.env.SCROLLKIT_BENCH === 'old' ? 'old' : 'new';
const baseline = process.env.SCROLLKIT_BASELINE ?? '';
const ROUNDS = 7;
const results: Record<string, unknown> = { variant, rounds: ROUNDS, chromium: '', date: new Date().toISOString() };

const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? (sorted[middle] ?? 0) : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
};
const round = (value: number) => Math.round(value * 10) / 10;

/** The old extension only has an optional relay permission; grant it as the e2e build does. */
function extensionPath(): string {
  if (variant === 'new') return EXTENSION_PATH;
  const copy = mkdtempSync(path.join(os.tmpdir(), 'scrollkit-baseline-'));
  cpSync(path.join(baseline, 'extension'), copy, { recursive: true });
  const manifestFile = path.join(copy, 'manifest.json');
  const manifest = JSON.parse(readFileSync(manifestFile, 'utf8'));
  manifest.host_permissions = ['http://127.0.0.1/*'];
  delete manifest.optional_host_permissions;
  writeFileSync(manifestFile, JSON.stringify(manifest));
  return copy;
}

async function relayServer() {
  const fetchMedia = async (url: string) => new Response(clipForURL(url), { headers: { 'content-type': 'video/mp4' } });
  if (variant === 'new') {
    return createRemoteServer({
      fixedCode: '424242',
      fetchMedia,
      assets: loadAssets(path.resolve(import.meta.dirname, '../../apps/relay/dist/public')),
    });
  }
  const legacy = await import(path.join(baseline, 'remote/server.mjs'));
  return legacy.createRemoteServer({ fixedCode: '424242', fetchMedia });
}

/** Records, from document start, when the launcher appears (main world, before page scripts). */
const LAUNCHER_PROBE = `
  new MutationObserver((_, observer) => {
    if (document.getElementById('scrollkit-launcher')) { window.__launcherAt = performance.now(); observer.disconnect(); }
  }).observe(document, { childList: true, subtree: true });
`;

async function openAndPlay(page: Page): Promise<number> {
  return page.evaluate(
    () =>
      new Promise<number>((resolve, reject) => {
        const started = performance.now();
        setTimeout(() => reject(new Error('The player did not start playing within 15 s.')), 15000);
        const button = document.querySelector<HTMLButtonElement>('.scrollkit-on-video');
        button?.click();
        const check = () => {
          const video = document
            .querySelector('#scrollkit-player')
            ?.shadowRoot?.querySelector<HTMLVideoElement>('.frame.is-active video');
          if (video && !video.paused && video.currentTime > 0) resolve(performance.now() - started);
          else requestAnimationFrame(check);
        };
        check();
      }),
  );
}

test('benchmark', async () => {
  const session = await launchExtension(extensionPath());
  results.chromium = session.context.browser()?.version() ?? 'persistent';
  const site = await installXSite(session.context);
  await session.context.addInitScript(LAUNCHER_PROBE);

  console.log('1. Content');
  // 1. Content script initialization: navigation start → launcher in the page.
  const launcher: number[] = [];
  const page = await session.context.newPage();
  for (let index = 0; index < ROUNDS; index++) {
    await page.goto('https://x.com/home');
    await expect(page.locator('#scrollkit-launcher')).toBeAttached();
    launcher.push(await page.evaluate(() => (window as unknown as { __launcherAt: number }).__launcherAt));
  }
  results.launcherReadyMs = round(median(launcher));

  console.log('2. Player');
  // 2. Player opening: click on a native video → first decoded frame playing.
  const opening: number[] = [];
  for (let index = 0; index < ROUNDS; index++) {
    await page.goto('https://x.com/home');
    await expect(page.locator('.scrollkit-on-video').first()).toBeAttached();
    const before = site.requests.length;
    opening.push(await openAndPlay(page));
    results.requestsPerOpen = site.requests.length - before;
    await page.keyboard.press('Escape');
  }
  results.playerOpenMs = round(median(opening));

  console.log('3. Video');
  // 3. Video switches: ArrowDown → next video playing.
  await page.goto('https://x.com/home');
  await expect(page.locator('.scrollkit-on-video').first()).toBeAttached();
  await openAndPlay(page);
  await page.waitForTimeout(1000);
  const switches: number[] = [];
  for (let index = 0; index < 4; index++) {
    switches.push(
      await page.evaluate(
        () =>
          new Promise<number>(resolve => {
            const root = document.querySelector('#scrollkit-player')?.shadowRoot;
            const before = root?.querySelector('.frame.is-active');
            const started = performance.now();
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
            const check = () => {
              const active = root?.querySelector('.frame.is-active');
              const video = active?.querySelector('video');
              if (active !== before && video && !video.paused && video.currentTime > 0) resolve(performance.now() - started);
              else requestAnimationFrame(check);
            };
            check();
            setTimeout(() => resolve(Number.NaN), 15000);
          }),
      ),
    );
  }
  results.videoSwitchMs = round(median(switches));
  await page.keyboard.press('Escape');

  console.log('4. Memory');
  // 4. Memory after 10 open/close cycles (garbage collected).
  const cdp = await session.context.newCDPSession(page);
  await cdp.send('Performance.enable');
  const heap = async () => {
    await cdp.send('HeapProfiler.collectGarbage');
    const { metrics } = await cdp.send('Performance.getMetrics');
    return metrics.find(metric => metric.name === 'JSHeapUsedSize')?.value ?? 0;
  };
  const heapBefore = await heap();
  for (let index = 0; index < 10; index++) {
    await openAndPlay(page);
    await page.keyboard.press('Escape');
  }
  const heapAfter = await heap();
  results.heapUsedMB = round(heapAfter / 1048576);
  results.heapGrowthAfter10OpensKB = round((heapAfter - heapBefore) / 1024);
  results.domNodes = (await cdp.send('Performance.getMetrics')).metrics.find(metric => metric.name === 'Nodes')?.value;

  console.log('5. Phone');
  // 5. Phone command latency and external screen drift through the relay.
  const relay = await relayServer();
  relay.server.listen(4781, '127.0.0.1');
  await once(relay.server, 'listening');
  try {
    // Fresh watch history so the feed has several videos to step through.
    await page.evaluate(() => {
      for (const key of Object.keys(localStorage)) if (key.startsWith('scrollkit:watched')) localStorage.removeItem(key);
    });
    await session.worker.evaluate(() => chrome.storage.local.clear());
    await page.goto('https://x.com/home');
    await expect(page.locator('.scrollkit-on-video').first()).toBeAttached();
    await openAndPlay(page);
    const popup = await session.context.newPage();
    await popup.goto(`chrome-extension://${session.extensionId}/${variant === 'new' ? 'popup.html' : 'popup/index.html'}`);
    await page.bringToFront();
    await popup.evaluate(async () => {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      return chrome.runtime.sendMessage({ channel: 'scrollkit.remote.setup', type: 'enable', tabId: tab?.id });
    });
    await popup.close();
    console.log('5a. Pairing');
    const phone = await session.context.newPage();
    await phone.goto('http://127.0.0.1:4781/');
    await phone.locator('#code').fill('424242');
    await phone.locator('#pair button[type="submit"]').click();
    await expect(phone.locator('#status')).toHaveAttribute('data-state', 'ready', { timeout: 20_000 });
    const index = () => page.locator('#scrollkit-player .frame.is-active').getAttribute('data-index');
    const latency: number[] = [];
    for (let step = 0; step < ROUNDS; step++) {
      const button = phone.locator(`button[data-command="${step % 2 ? 'previous' : 'next'}"]`);
      await expect(button).toBeEnabled();
      const before = await index();
      const started = Date.now();
      await button.click();
      await expect.poll(index, { intervals: [5], timeout: 10_000 }).not.toBe(before);
      latency.push(Date.now() - started);
      await page.waitForTimeout(400);
    }
    results.remoteCommandLatencyMs = round(median(latency));
    console.log('5b. Screen');

    const screen = await session.context.newPage();
    await screen.setViewportSize({ width: 1280, height: 720 });
    await screen.goto('http://127.0.0.1:4781/screen');
    await expect(screen.locator('#screen-code')).toHaveText(/^\d{6}$/);
    // Screens tab of the remote (`#open-screen` is the dialog of builds being compared).
    await phone.locator('#tab-screens, #open-screen').first().click();
    await phone.locator('#external-code').fill((await screen.locator('#screen-code').textContent()) ?? '');
    await phone.locator('#screen-pair button[type="submit"]').click();
    const screenVideo = screen.locator('#display-video');
    await expect
      .poll(() => screenVideo.evaluate((video: HTMLVideoElement) => video.currentTime), { timeout: 20_000 })
      .toBeGreaterThan(0.3);
    await screen.waitForTimeout(1500);
    const drift: number[] = [];
    for (let sample = 0; sample < 20; sample++) {
      const [desktop, display, duration] = await Promise.all([
        page.locator('#scrollkit-player .frame.is-active video').evaluate((video: HTMLVideoElement) => video.currentTime),
        screenVideo.evaluate((video: HTMLVideoElement) => video.currentTime),
        screenVideo.evaluate((video: HTMLVideoElement) => video.duration),
      ]);
      const raw = Math.abs(desktop - display);
      drift.push(Math.min(raw, Math.abs(duration - raw)) * 1000);
      await screen.waitForTimeout(250);
    }
    results.screenDriftMedianMs = round(median(drift));
    results.screenDriftMaxMs = round(Math.max(...drift));
  } finally {
    relay.server.closeAllConnections();
    await new Promise<void>(resolve => relay.server.close(() => resolve()));
    await session.close();
  }

  mkdirSync('test-results', { recursive: true });
  writeFileSync(`test-results/bench-${variant}.json`, `${JSON.stringify(results, null, 2)}\n`);
  console.log(JSON.stringify(results, null, 2));
});
