/**
 * External screen benchmark: pairing → first frame, video switches seen on the screen (cold and warm), buffering,
 * hard seeks, drift against the desktop, phone command latency and upstream traffic, under a normal and a degraded
 * network. Runs against the current build or a baseline checkout:
 *
 *   SCROLLKIT_BENCH=new pnpm exec playwright test -c tests/bench/playwright.config.ts screen
 *   SCROLLKIT_BENCH=old SCROLLKIT_BASELINE=/path/to/built/checkout pnpm exec playwright test -c tests/bench/playwright.config.ts screen
 *
 * The baseline checkout must be built (`pnpm build` and `pnpm --filter @scrollkit/extension build:e2e`). Both
 * variants use the same fixtures, the same simulated CDN (latency + bandwidth) and the same Chromium build.
 * Results: test-results/screen-<variant>.json. Demo clips are generated once by tools/make-demo-media.mjs.
 */

import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { type CDPSession, expect, type Page, test } from '@playwright/test';
import { launchExtension } from '../e2e/support/extension';
import { HOME_TWEETS, installXSite, MIXER_TWEETS } from '../e2e/support/x-site';

const variant = process.env.SCROLLKIT_BENCH === 'old' ? 'old' : 'new';
const root = variant === 'old' ? path.resolve(process.env.SCROLLKIT_BASELINE ?? '') : path.resolve(import.meta.dirname, '../..');
/** Playwright empties test-results/ before a run, so the clips live in the system temporary folder. */
const DEMO = path.join(os.tmpdir(), 'scrollkit-bench-media');
if (!existsSync(path.join(DEMO, 'studio.webm'))) {
  execFileSync(process.execPath, [path.resolve(import.meta.dirname, '../../tools/make-demo-media.mjs'), DEMO], {
    stdio: 'ignore',
  });
}
const CODE = '424242';

interface Network {
  name: string;
  /** Simulated CDN: time to first byte and bandwidth of every upstream response. */
  cdnLatencyMs: number;
  cdnMbps: number;
  /** Relay → screen link (CDP throttling of the screen page); 0 = unthrottled. */
  lanLatencyMs: number;
  lanMbps: number;
}

const NETWORKS: Network[] = [
  { name: 'normal', cdnLatencyMs: 30, cdnMbps: 50, lanLatencyMs: 0, lanMbps: 0 },
  { name: 'degraded', cdnLatencyMs: 150, cdnMbps: 6, lanLatencyMs: 60, lanMbps: 8 },
];

function percentile(values: number[], p: number): number {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!sorted.length) return Number.NaN;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[index] ?? Number.NaN;
}
const round = (value: number) => Math.round(value * 10) / 10;
const stats = (values: number[]) => ({
  n: values.filter(Number.isFinite).length,
  p50: round(percentile(values, 50)),
  p95: round(percentile(values, 95)),
  min: round(Math.min(...values.filter(Number.isFinite))),
  max: round(Math.max(...values.filter(Number.isFinite))),
});

const clips = ['ridge', 'lights', 'waves', 'studio'].map(name => readFileSync(path.join(DEMO, `${name}.webm`)));

/** Upstream traffic seen by the simulated CDN. */
const upstream = { requests: 0, bytes: 0 };
let network: Network = NETWORKS[0] as Network;

function clipFor(url: string): Buffer {
  const id = url.match(/ext_tw_video\/(\d+)\//)?.[1] ?? '';
  const index = [...HOME_TWEETS, ...MIXER_TWEETS].findIndex(tweet => tweet.id === id);
  return clips[Math.max(0, index) % clips.length] as Buffer;
}

/** A CDN with a fixed time to first byte and a bandwidth cap, honouring single byte ranges. */
async function fetchMedia(url: string, init: RequestInit): Promise<Response> {
  upstream.requests++;
  const body = clipFor(url);
  const match = new Headers(init.headers).get('range')?.match(/^bytes=(\d+)-(\d*)$/);
  const start = match ? Number(match[1]) : 0;
  const end = match?.[2] ? Math.min(Number(match[2]), body.length - 1) : body.length - 1;
  if (start >= body.length) {
    return new Response(null, { status: 416, headers: { 'content-range': `bytes */${body.length}` } });
  }
  const slice = body.subarray(start, end + 1);
  await delay(network.cdnLatencyMs, undefined, { signal: init.signal ?? undefined });
  const bytesPerMs = (network.cdnMbps * 1e6) / 8 / 1000;
  const signal = init.signal;
  let offset = 0;
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (signal?.aborted) return controller.error(new Error('aborted'));
      const chunk = slice.subarray(offset, offset + 64 * 1024);
      offset += chunk.length;
      upstream.bytes += chunk.length;
      await delay(chunk.length / bytesPerMs);
      controller.enqueue(new Uint8Array(chunk));
      if (offset >= slice.length) controller.close();
    },
  });
  const headers: Record<string, string> = {
    'content-type': 'video/mp4',
    'content-length': String(slice.length),
    'accept-ranges': 'bytes',
    etag: `"${body.length}"`,
  };
  if (match) headers['content-range'] = `bytes ${start}-${end}/${body.length}`;
  return new Response(init.method === 'HEAD' ? null : stream, { status: match ? 206 : 200, headers });
}

async function relayServer() {
  const { createRemoteServer } = await import(path.join(root, 'apps/relay/src/server.ts'));
  const { loadAssets } = await import(path.join(root, 'apps/relay/src/assets.ts'));
  return createRemoteServer({ fixedCode: CODE, fetchMedia, assets: loadAssets(path.join(root, 'apps/relay/dist/public')) });
}

/** Records, on the screen, every first presented frame after a source change (wall clock). */
const SCREEN_PROBE = `
  window.__frames = []; window.__waiting = []; window.__seeks = 0; window.__loads = 0;
  document.addEventListener('DOMContentLoaded', () => {
    const video = document.getElementById('display-video');
    if (!video) return;
    let waitingAt = 0;
    video.addEventListener('loadstart', () => {
      window.__loads++;
      const src = video.currentSrc || video.getAttribute('src') || '';
      const wait = () => video.requestVideoFrameCallback(() => {
        if (video.currentTime > 0 && !video.paused) window.__frames.push({ at: performance.timeOrigin + performance.now(), src });
        else wait();
      });
      wait();
    });
    video.addEventListener('waiting', () => { waitingAt = performance.now(); });
    video.addEventListener('playing', () => {
      if (waitingAt) window.__waiting.push(performance.now() - waitingAt);
      waitingAt = 0;
    });
    video.addEventListener('seeking', () => { window.__seeks++; });
  });
`;

const wall = (page: Page) => page.evaluate(() => performance.timeOrigin + performance.now());

async function sample(page: Page, selector: string) {
  return page.locator(selector).evaluate((video: HTMLVideoElement) => ({
    at: performance.timeOrigin + performance.now(),
    time: video.currentTime,
    rate: video.playbackRate,
    paused: video.paused,
    duration: video.duration,
  }));
}

test('external screen benchmark', async () => {
  test.setTimeout(600_000);
  const results: Record<string, unknown> = { variant, date: new Date().toISOString() };
  let relay: Awaited<ReturnType<typeof relayServer>> | undefined;
  const startRelay = async () => {
    relay = await relayServer();
    relay.server.listen(4781, '127.0.0.1');
    await once(relay.server, 'listening');
  };
  await startRelay();
  const extension = path.join(root, 'apps/extension/dist/chrome-mv3-e2e');
  const session = await launchExtension(extension);
  results.chromium = session.context.browser()?.version() ?? 'persistent';
  try {
    await installXSite(session.context, { clips });
    const desktop = await session.context.newPage();
    await desktop.goto('https://x.com/home');
    await desktop.locator('.scrollkit-on-video').first().click({ force: true });
    const desktopVideo = '#scrollkit-player .frame.is-active video';
    await expect(desktop.locator(desktopVideo)).toBeAttached();
    const popup = await session.context.newPage();
    await popup.goto(`chrome-extension://${session.extensionId}/popup.html`);
    await desktop.bringToFront();
    await popup.evaluate(async () => {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      return chrome.runtime.sendMessage({ channel: 'scrollkit.remote.setup', type: 'enable', tabId: tab?.id });
    });
    await popup.close();

    for (const current of NETWORKS) {
      // A fresh relay per network profile: the cold pass really starts without relay cache.
      if (!relay) await startRelay();
      const phone = await session.context.newPage();
      await phone.goto('http://127.0.0.1:4781/');
      await phone.locator('#code').fill(CODE);
      await phone.locator('#pair button[type="submit"]').click();
      await expect(phone.locator('#status')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
      network = current;
      upstream.requests = 0;
      upstream.bytes = 0;
      const screen = await session.context.newPage();
      await screen.addInitScript(SCREEN_PROBE);
      await screen.setViewportSize({ width: 1280, height: 720 });
      const cdp: CDPSession = await session.context.newCDPSession(screen);
      await cdp.send('Network.enable');
      let screenBytes = 0;
      let screenMediaRequests = 0;
      cdp.on('Network.requestWillBeSent', event => {
        if (event.request.url.includes('/api/') && event.type === 'Media') screenMediaRequests++;
      });
      cdp.on('Network.loadingFinished', event => {
        screenBytes += event.encodedDataLength;
      });
      if (current.lanMbps) {
        await cdp.send('Network.emulateNetworkConditions', {
          offline: false,
          latency: current.lanLatencyMs,
          downloadThroughput: (current.lanMbps * 1e6) / 8,
          uploadThroughput: (current.lanMbps * 1e6) / 8,
        });
      }
      const performanceCDP = await session.context.newCDPSession(screen);
      await performanceCDP.send('Performance.enable');
      await screen.goto('http://127.0.0.1:4781/screen');
      await expect(screen.locator('#screen-code')).toHaveText(/^\d{6}$/, { timeout: 15_000 });
      await phone.locator('#tab-screens').click();
      await phone.locator('#external-code').fill((await screen.locator('#screen-code').textContent()) ?? '');
      const pairStarted = await wall(phone);
      await phone.locator('#screen-pair button[type="submit"]').click();
      await expect.poll(() => screen.evaluate(() => window.__frames.length), { timeout: 30_000 }).toBeGreaterThan(0);
      const firstFrame = await screen.evaluate(() => window.__frames[0]?.at ?? Number.NaN);
      const pairToFirstFrameMs = firstFrame - pairStarted;
      await phone.locator('#tab-remote').click();

      // Video switches from the phone: four forward (cold), then four back (warm: already seen).
      const switches: Record<'cold' | 'warm', number[]> = { cold: [], warm: [] };
      const desktopSwitches: number[] = [];
      for (const [pass, name] of [
        ['cold', 'next'],
        ['warm', 'previous'],
      ] as const) {
        for (let step = 0; step < 4; step++) {
          await screen.waitForTimeout(1500);
          const before = await screen.evaluate(() => window.__frames.length);
          const button = phone.locator(`button[data-command="${name}"]`);
          await expect(button).toBeEnabled();
          const started = await wall(phone);
          const desktopBefore = await desktop.locator(desktopVideo).evaluate((video: HTMLVideoElement) => video.src);
          await button.click();
          const ok = await expect
            .poll(() => screen.evaluate(() => window.__frames.length), { timeout: 20_000, intervals: [10] })
            .toBeGreaterThan(before)
            .then(
              () => true,
              () => false,
            );
          const at = ok ? await screen.evaluate(index => window.__frames[index]?.at ?? Number.NaN, before) : Number.NaN;
          switches[pass].push(at - started);
          const desktopAfter = await desktop.locator(desktopVideo).evaluate((video: HTMLVideoElement) => video.src);
          if (desktopAfter === desktopBefore) desktopSwitches.push(Number.NaN);
        }
      }

      // Steady playback: buffering, hard seeks and drift.
      await screen.waitForTimeout(2500);
      const seeksBefore = await screen.evaluate(() => window.__seeks);
      const loadsBefore = await screen.evaluate(() => window.__loads);
      const waitingBefore = await screen.evaluate(() => window.__waiting.length);
      const drift: number[] = [];
      const metricsBefore = (await performanceCDP.send('Performance.getMetrics')).metrics;
      for (let index = 0; index < 40; index++) {
        const [a, b] = await Promise.all([sample(desktop, desktopVideo), sample(screen, '#display-video')]);
        const desktopAt = a.time + (a.paused ? 0 : ((b.at - a.at) / 1000) * a.rate);
        const raw = Math.abs(desktopAt - b.time);
        const duration = Number.isFinite(b.duration) ? b.duration : Number.POSITIVE_INFINITY;
        drift.push(Math.min(raw, Math.abs(duration - raw)) * 1000);
        await screen.waitForTimeout(250);
      }
      const metricsAfter = (await performanceCDP.send('Performance.getMetrics')).metrics;
      const metric = (list: typeof metricsAfter, name: string) => list.find(item => item.name === name)?.value ?? 0;
      const steadySeconds = 40 * 0.25 + 0.5;
      const waits = await screen.evaluate(from => window.__waiting.slice(from), waitingBefore);

      // Phone → desktop command latency.
      const latency: number[] = [];
      const index = () => desktop.locator('#scrollkit-player .frame.is-active').getAttribute('data-index');
      for (let step = 0; step < 10; step++) {
        const button = phone.locator(`button[data-command="${step % 2 ? 'previous' : 'next'}"]`);
        await expect(button).toBeEnabled();
        const before = await index();
        const started = Date.now();
        await button.click();
        await expect.poll(index, { intervals: [5], timeout: 10_000 }).not.toBe(before);
        latency.push(Date.now() - started);
        await desktop.waitForTimeout(400);
      }

      results[current.name] = {
        network: current,
        pairToFirstFrameMs: round(pairToFirstFrameMs),
        switchCold: stats(switches.cold),
        switchWarm: stats(switches.warm),
        switchFailures: [...switches.cold, ...switches.warm].filter(value => !Number.isFinite(value)).length,
        steadyHardSeeks: (await screen.evaluate(() => window.__seeks)) - seeksBefore,
        steadyReloads: (await screen.evaluate(() => window.__loads)) - loadsBefore,
        steadyBufferingEvents: waits.length,
        steadyBufferingMs: round(waits.reduce((sum, value) => sum + value, 0)),
        drift: stats(drift),
        screenTaskSecondsPerSecond:
          Math.round(((metric(metricsAfter, 'TaskDuration') - metric(metricsBefore, 'TaskDuration')) / steadySeconds) * 1000) /
          1000,
        screenHeapMB: round(metric(metricsAfter, 'JSHeapUsedSize') / 1048576),
        commandLatency: stats(latency),
        upstreamRequests: upstream.requests,
        upstreamMB: round(upstream.bytes / 1048576),
        screenMediaRequests,
        screenMB: round(screenBytes / 1048576),
      };
      console.log(current.name, JSON.stringify(results[current.name]));
      // Stop the screen before the next network profile.
      await phone.locator('#tab-screens').click();
      await phone.locator('#disconnect-screen').click();
      await expect(screen.locator('#lobby')).toBeVisible({ timeout: 15_000 });
      await screen.close();
      await phone.close();
      const closing = relay;
      relay = undefined;
      closing?.server.closeAllConnections();
      await new Promise<void>(resolve => (closing ? closing.server.close(() => resolve()) : resolve()));
    }
  } finally {
    await session.close();
    relay?.server.closeAllConnections();
    relay?.server.close();
  }
  mkdirSync('test-results', { recursive: true });
  writeFileSync(`test-results/screen-${variant}.json`, `${JSON.stringify(results, null, 2)}\n`);
});

declare global {
  interface Window {
    __frames: { at: number; src: string }[];
    __waiting: number[];
    __seeks: number;
    __loads: number;
  }
}
