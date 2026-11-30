/**
 * The external screen in other browser engines. The desktop is simulated over HTTP (the extension only runs in
 * Chromium); the screen page, its runtime and the relay are the real builds. Skipped for engines Playwright cannot
 * launch on this machine (`pnpm exec playwright install firefox` installs Firefox).
 */
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { type BrowserType, expect, firefox, test } from '@playwright/test';
import { loadAssets } from '../../apps/relay/src/assets';
import { createRemoteServer, type RemoteServer } from '../../apps/relay/src/server';

const RELAY = 'http://127.0.0.1:4781';
const CLIP = readFileSync(path.resolve(import.meta.dirname, '../fixtures/media/clip-a.webm'));
const URL = 'https://video.twimg.com/ext_tw_video/9001/pu/vid/320x568/clip.mp4';

async function fetchMedia(_url: string, init: RequestInit): Promise<Response> {
  const match = new Headers(init.headers).get('range')?.match(/^bytes=(\d+)-(\d+)$/);
  const start = match ? Number(match[1]) : 0;
  const end = match ? Math.min(Number(match[2]), CLIP.length - 1) : CLIP.length - 1;
  return new Response(new Uint8Array(CLIP.subarray(start, end + 1)), {
    status: match ? 206 : 200,
    headers: {
      'content-type': 'video/webm',
      ...(match && { 'content-range': `bytes ${start}-${end}/${CLIP.length}` }),
    },
  });
}

const descriptor = {
  key: '9001:0',
  platformId: 'x',
  kind: 'video',
  variants: [
    {
      id: 'v0',
      url: URL,
      delivery: 'progressive',
      container: 'webm',
      videoCodec: 'vp8',
      audioCodec: 'none',
      codecSource: 'declared',
      width: 320,
      height: 568,
    },
  ],
  restrictions: { external: 'allowed', cache: 'session' },
};

for (const [name, engine] of [['firefox', firefox]] as [string, BrowserType][]) {
  test(`a ${name} screen pairs, negotiates and plays in sync`, async () => {
    let browser: Awaited<ReturnType<BrowserType['launch']>>;
    try {
      browser = await engine.launch({ firefoxUserPrefs: { 'media.autoplay.default': 0 } });
    } catch (error) {
      test.skip(true, `${name} is not available here: ${String(error).split('\n')[0]}`);
      return;
    }
    const relay: RemoteServer = createRemoteServer({
      fixedCode: '112233',
      fetchMedia,
      assets: loadAssets(path.resolve(import.meta.dirname, '../../apps/relay/dist/public')),
    });
    relay.server.listen(4781, '127.0.0.1');
    await once(relay.server, 'listening');
    let polling = true;
    try {
      const claim = await fetch(`${RELAY}/api/desktop/claim`, {
        method: 'POST',
        headers: { 'X-ScrollKit-Desktop': '1', 'Content-Type': 'application/json' },
        body: '{}',
      });
      const { key } = (await claim.json()) as { key: string };
      const started = Date.now();
      // The simulated desktop: plays the clip in a loop and long-polls like the extension.
      const desktop = (async () => {
        while (polling) {
          const time = ((Date.now() - started) / 1000) % 4;
          await fetch(`${RELAY}/api/desktop/poll`, {
            method: 'POST',
            headers: { 'X-ScrollKit-Desktop': '1', 'X-ScrollKit-Desktop-Key': key, 'Content-Type': 'application/json' },
            body: JSON.stringify({
              state: {
                ready: true,
                playable: true,
                paused: false,
                muted: true,
                rate: 1,
                volume: 1,
                media: { descriptor, upcoming: [], time, duration: 4, loop: true, text: name },
              },
            }),
          }).catch(() => {});
        }
      })();
      const paired = await fetch(`${RELAY}/api/pair`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: '112233' }),
      });
      const phone = (paired.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
      const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
      await page.goto(`${RELAY}/screen`);
      const code = page.locator('#screen-code');
      await expect(code).toHaveText(/^\d{6}$/);
      const approved = await fetch(`${RELAY}/api/screen/approve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', cookie: phone },
        body: JSON.stringify({ code: await code.textContent() }),
      });
      expect(approved.status).toBe(200);
      const video = page.locator('#display-video');
      await expect(video).toHaveAttribute('src', /^\/api\/media\//, { timeout: 15_000 });
      await expect
        .poll(() => video.evaluate((element: HTMLVideoElement) => element.currentTime), { timeout: 20_000 })
        .toBeGreaterThan(0.3);
      await page.keyboard.press('i');
      const doctor = page.locator('#doctor');
      await expect(doctor).toContainText('modern');
      await expect(doctor).toContainText('webm/vp8 supported');
      await expect(doctor).toContainText(/Drift\s*\d+ ms/, { timeout: 10_000 });
      test.info().annotations.push({ type: `${name}-diagnostics`, description: (await doctor.textContent()) ?? '' });
      polling = false;
      await desktop;
    } finally {
      polling = false;
      await browser.close();
      relay.server.closeAllConnections();
      await new Promise<void>(resolve => relay.server.close(() => resolve()));
    }
  });
}
