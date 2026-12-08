import { once } from 'node:events';
import path from 'node:path';
import { chromium, expect, type Page, test } from '@playwright/test';
import { loadAssets } from '../../apps/relay/src/assets';
import { createRemoteServer, type RemoteServer } from '../../apps/relay/src/server';
import { type ExtensionSession, launchExtension } from './support/extension';
import { clipForURL, HOME_TWEETS, installXSite, REPLIES, SEARCH_TWEETS, type XSite } from './support/x-site';

test.describe.configure({ mode: 'serial' });

const RELAY = 'http://127.0.0.1:4781';
const assets = loadAssets(path.resolve(import.meta.dirname, '../../apps/relay/dist/public'));

let session: ExtensionSession;
let site: XSite;
let desktop: Page;
let phone: Page;
let screen: Page;
let relay: RemoteServer;
const mediaRequests: string[] = [];

/** The relay fetches X media for the screen; here it serves the fixture clips with byte ranges. */
async function fetchMedia(url: string, init: RequestInit): Promise<Response> {
  mediaRequests.push(url);
  const body = clipForURL(url);
  const range = new Headers(init.headers).get('range')?.match(/^bytes=(\d+)-(\d*)$/);
  if (!range)
    return new Response(new Uint8Array(body), {
      status: 200,
      headers: { 'content-type': 'video/mp4', 'content-length': String(body.length) },
    });
  const start = Number(range[1]);
  const end = range[2] ? Math.min(Number(range[2]), body.length - 1) : body.length - 1;
  return new Response(new Uint8Array(body.subarray(start, end + 1)), {
    status: 206,
    headers: {
      'content-type': 'video/mp4',
      'content-length': String(end - start + 1),
      'content-range': `bytes ${start}-${end}/${body.length}`,
    },
  });
}

const approvals: string[] = [];

async function startRelay(): Promise<RemoteServer> {
  const server = createRemoteServer({ fixedCode: '246810', assets, fetchMedia, onApprovalCode: code => approvals.push(code) });
  server.server.listen(4781, '127.0.0.1');
  await once(server.server, 'listening');
  return server;
}

const desktopVideo = () => desktop.locator('#scrollkit-player .frame.is-active video');
const desktopIndex = () => desktop.locator('#scrollkit-player .frame.is-active').getAttribute('data-index');
const desktopState = () =>
  desktopVideo().evaluate((video: HTMLVideoElement) => ({
    time: video.currentTime,
    rate: video.playbackRate,
    volume: video.volume,
    muted: video.muted,
    paused: video.paused,
  }));
const command = (name: string) => phone.locator(`button[data-command="${name}"]`);
/** Enough replies to scroll the desktop list from the phone. */
const THREAD = [
  ...REPLIES,
  ...Array.from({ length: 22 }, (_, index) => ({
    id: String(5100 + index),
    handle: `viewer_${index}`,
    name: `Viewer ${index}`,
    text: `Fixture reply ${index}, long enough to wrap on two lines in the side column of the desktop player.`,
  })),
];
const scrollOf = (panel: string) =>
  desktop.locator(`#scrollkit-player ${panel} .thread-scroll`).evaluate(element => Math.round(element.scrollTop));
/** Fingers on the phone's touch pad: touch events as a phone sends them (one move event per finger), `[x, y]` from its center. */
async function touchPad(steps: [number, number][][]): Promise<void> {
  await phone.locator('#touchpad').evaluate((pad, frames) => {
    const box = pad.getBoundingClientRect();
    const touch = (identifier: number, [x, y]: [number, number]) =>
      new Touch({ identifier, target: pad, clientX: box.x + box.width / 2 + x, clientY: box.y + box.height / 2 + y });
    const fire = (type: string, changed: Touch[], down: Touch[]) =>
      pad.dispatchEvent(new TouchEvent(type, { bubbles: true, cancelable: true, changedTouches: changed, touches: down }));
    const first = frames[0] ?? [];
    let down = first.map((point, index) => touch(index + 1, point));
    fire('touchstart', down, down);
    for (const frame of frames.slice(1)) {
      for (const [index, point] of frame.entries()) {
        const moved = touch(index + 1, point);
        down = down.map(item => (item.identifier === moved.identifier ? moved : item));
        fire('touchmove', [moved], down);
      }
    }
    for (const lifted of [...down]) {
      down = down.filter(item => item.identifier !== lifted.identifier);
      fire('touchend', [lifted], down);
    }
  }, steps);
}

test.beforeAll(async () => {
  relay = await startRelay();
  session = await launchExtension();
  site = await installXSite(session.context, { replies: THREAD });
  desktop = await session.context.newPage();
  await desktop.goto('https://x.com/home');
  await desktop.locator('.scrollkit-on-video').first().click({ force: true });
  await expect(desktopVideo()).toBeAttached();

  // What the popup does when the user clicks "Enable phone remote" (the permission is pre-granted):
  // the popup targets the active tab, which `activeTab` exposes without the `tabs` permission.
  const popup = await session.context.newPage();
  await popup.goto(`chrome-extension://${session.extensionId}/popup.html`);
  await desktop.bringToFront();
  const result = await popup.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    return chrome.runtime.sendMessage({ channel: 'scrollkit.remote.setup', type: 'enable', tabId: tab?.id });
  });
  expect(result).toMatchObject({ enabled: true, code: '246810' });
  await popup.close();
});

test.afterAll(async () => {
  await session?.close();
  await new Promise<void>(resolve => relay?.server.close(() => resolve()));
});

test('a phone pairs with the code and sees the player connected', async () => {
  phone = await session.context.newPage();
  await phone.setViewportSize({ width: 390, height: 844 });
  await phone.goto(RELAY);
  await expect(phone.locator('#pair')).toBeVisible();
  await phone.locator('#code').fill('000000');
  await phone.locator('#pair button[type="submit"]').click();
  await expect(phone.locator('#pair-error')).not.toBeEmpty();
  await phone.locator('#code').fill('246810');
  await phone.locator('#pair button[type="submit"]').click();
  await expect(phone.locator('#player')).toBeVisible();
  await expect(phone.locator('#status')).toHaveAttribute('data-state', 'ready', { timeout: 15_000 });
});

test('phone transport commands reach the desktop player quickly', async () => {
  await expect(command('next')).toBeEnabled();
  const before = await desktopIndex();
  const sent = Date.now();
  await command('next').click();
  await expect.poll(desktopIndex, { intervals: [20] }).not.toBe(before);
  const latency = Date.now() - sent;
  test.info().annotations.push({ type: 'remote-command-latency-ms', description: String(latency) });
  expect(latency).toBeLessThan(2000);
  await command('previous').click();
  await expect.poll(desktopIndex).toBe(before);

  await command('toggle-play').click();
  await expect.poll(async () => (await desktopState()).paused).toBe(true);
  await command('toggle-play').click();
  await expect.poll(async () => (await desktopState()).paused).toBe(false);
});

test('speed and volume sliders on the phone set the desktop video', async () => {
  await phone.locator('#open-speed').click();
  await expect(phone.locator('#speed-sheet')).toBeVisible();
  await phone.locator('#speed-range').fill('1.5');
  await expect.poll(async () => (await desktopState()).rate, { timeout: 5000 }).toBe(1.5);
  await expect(phone.locator('#open-speed')).toContainText(/1[.,]5×/);
  await command('reset-speed').click();
  await expect.poll(async () => (await desktopState()).rate, { timeout: 5000 }).toBe(1);
  await phone.locator('#speed-sheet form[method="dialog"] button').click();
  await expect(phone.locator('#speed-sheet')).toBeHidden();

  // The volume slider answers the keyboard like a native range (and the finger anywhere on its row).
  const volume = phone.locator('#remote-volume');
  await volume.focus();
  await phone.keyboard.press('Home');
  for (let step = 0; step < 8; step++) await phone.keyboard.press('ArrowRight');
  await expect.poll(async () => (await desktopState()).volume, { timeout: 5000 }).toBe(0.4);
  await expect(volume).toHaveAttribute('aria-valuenow', '40');
  await phone.keyboard.press('End');
  await expect.poll(async () => (await desktopState()).volume, { timeout: 5000 }).toBe(1);
});

test('the phone shows the position and seeks the desktop video', async () => {
  await command('toggle-play').click();
  await expect.poll(async () => (await desktopState()).paused).toBe(true);
  const seek = phone.locator('#remote-seek');
  await expect(seek).not.toHaveAttribute('aria-disabled', 'true');
  await seek.focus();
  await phone.keyboard.press('Home');
  await expect.poll(async () => (await desktopState()).time, { timeout: 5000 }).toBeLessThan(0.3);
  await phone.keyboard.press('ArrowRight');
  await expect.poll(async () => (await desktopState()).time, { timeout: 5000 }).toBeGreaterThan(2);
  await expect(phone.locator('#remote-time')).not.toHaveText('0:00', { timeout: 5000 });
  await command('toggle-play').click();
  await expect.poll(async () => (await desktopState()).paused).toBe(false);
});

test('the display dialog changes framing and the comments dialog lists replies', async () => {
  await phone.locator('#open-playback').click();
  await expect(phone.locator('#playback-dialog')).toBeVisible();
  await phone.locator('#playback-dialog button[data-command="fill"]').click();
  await expect(desktop.locator('#scrollkit-player')).toHaveAttribute('data-fit', 'fill');
  await phone.locator('#playback-dialog button[data-command="fit"]').click();
  await expect(desktop.locator('#scrollkit-player')).toHaveAttribute('data-fit', 'contain');
  await phone.locator('#playback-dialog form[method="dialog"] button').click();
  await expect(phone.locator('#playback-dialog')).toBeHidden();

  await phone.locator('#tab-replies').click();
  await expect(phone.locator('#tab-replies')).toHaveAttribute('aria-current', 'page');
  await expect(phone.locator('#phone-comments li').first()).toBeVisible({ timeout: 15_000 });
  await expect(phone.locator('#phone-comments')).toContainText(REPLIES[0].text);
  await phone.locator('#tab-remote').click();
  await expect(phone.locator('#view-replies')).toBeHidden();
});

test('touch pad gestures change video, scroll the desktop panel and zoom the picture', async () => {
  // Reading the replies on the phone loads them; the desktop shows its own replies panel beside the video.
  await phone.locator('#tab-replies').click();
  await expect(phone.locator('#phone-comments li').first()).toBeVisible({ timeout: 15_000 });
  await phone.locator('#tab-remote').click();
  await phone.locator('#open-playback').click();
  const repliesSwitch = phone.locator('#playback-dialog [data-command="replies"]');
  if ((await repliesSwitch.getAttribute('aria-checked')) !== 'true') await repliesSwitch.click();
  await expect(repliesSwitch).toHaveAttribute('aria-checked', 'true');
  await phone.locator('#playback-dialog form[method="dialog"] button').click();
  await expect(desktop.locator('#scrollkit-player #thread .reply-list li')).toHaveCount(THREAD.length);

  await phone.locator('#mode-pad').click();
  await expect(phone.locator('#touchpad')).toBeVisible();

  // Swipe up: next video; swipe down: back.
  const before = await desktopIndex();
  await touchPad([[[0, 80]], [[0, 40]], [[0, 0]], [[0, -40]], [[0, -60]]]);
  await expect.poll(desktopIndex).not.toBe(before);
  await touchPad([[[0, -60]], [[0, -20]], [[0, 20]], [[0, 60]], [[0, 80]]]);
  await expect.poll(desktopIndex).toBe(before);

  // Two fingers up: the visible desktop panel scrolls down, and back.
  await touchPad([
    [
      [-40, 80],
      [40, 80],
    ],
    [
      [-40, 40],
      [40, 40],
    ],
    [
      [-40, 0],
      [40, 0],
    ],
    [
      [-40, -60],
      [40, -60],
    ],
  ]);
  await expect.poll(() => scrollOf('#thread')).toBeGreaterThan(40);
  const lowered = await scrollOf('#thread');
  await touchPad([
    [
      [-40, -60],
      [40, -60],
    ],
    [
      [-40, 0],
      [40, 0],
    ],
    [
      [-40, 60],
      [40, 60],
    ],
  ]);
  await expect.poll(() => scrollOf('#thread')).toBeLessThan(lowered);
  expect(await scrollOf('#up-next')).toBe(0);

  // Zoom buttons and a pinch zoom the desktop picture; reset brings it back.
  await expect(phone.locator('[data-zoom="in"]')).toBeEnabled({ timeout: 5000 });
  await phone.locator('[data-zoom="in"]').click();
  await expect(desktop.locator('#scrollkit-player')).toHaveAttribute('data-zoomed', '', { timeout: 5000 });
  await expect(phone.locator('#zoom-level')).toHaveText(/1[.,]5×/);
  await touchPad([
    [
      [-30, 0],
      [30, 0],
    ],
    [
      [-50, 0],
      [50, 0],
    ],
    [
      [-80, 0],
      [80, 0],
    ],
  ]);
  await expect(desktop.locator('#scrollkit-player .zoom-level')).not.toHaveText(/^1[.,]5×$/, { timeout: 5000 });
  await phone.locator('[data-zoom="reset"]').click();
  await expect(desktop.locator('#scrollkit-player')).not.toHaveAttribute('data-zoomed', '', { timeout: 5000 });

  await phone.locator('#mode-buttons').click();
});

test('a post action from the phone is applied on X and reported back', async () => {
  const like = phone.locator('button[data-post="like"]');
  await expect(like).toBeEnabled();
  await like.click();
  await expect(like).toHaveAttribute('aria-pressed', 'true', { timeout: 10_000 });
  expect(site.requests.some(request => request.name === 'FavoriteTweet')).toBe(true);
});

test('the external screen pairs through the phone and plays in sync with the desktop', async () => {
  screen = await session.context.newPage();
  await screen.setViewportSize({ width: 1280, height: 720 });
  await screen.goto(`${RELAY}/screen`);
  const code = screen.locator('#screen-code');
  await expect(code).toHaveText(/^\d{6}$/);
  await phone.locator('#tab-screens').click();
  await phone.locator('#external-code').fill((await code.textContent()) ?? '');
  await phone.locator('#screen-pair button[type="submit"]').click();
  await expect(phone.locator('#screen-feedback')).not.toBeEmpty();
  await expect(screen.locator('#viewer')).toBeVisible({ timeout: 15_000 });
  const screenVideo = screen.locator('#display-video');
  // Opaque relay paths only: the screen never sees the platform URL.
  await expect(screenVideo).toHaveAttribute('src', /^\/api\/media\/[\w-]{16}\/[\w-]{11}$/);
  await expect
    .poll(() => screenVideo.evaluate((video: HTMLVideoElement) => video.currentTime), { timeout: 20_000 })
    .toBeGreaterThan(0.3);
  expect(mediaRequests.every(url => url.startsWith('https://video.twimg.com/'))).toBe(true);

  // Drift between the desktop clock and the screen, sampled while both play.
  const drifts: number[] = [];
  for (let sample = 0; sample < 6; sample++) {
    const [desktopTime, screenTime, duration] = await Promise.all([
      desktopVideo().evaluate((video: HTMLVideoElement) => video.currentTime),
      screenVideo.evaluate((video: HTMLVideoElement) => video.currentTime),
      screenVideo.evaluate((video: HTMLVideoElement) => video.duration),
    ]);
    const raw = Math.abs(desktopTime - screenTime);
    drifts.push(Math.min(raw, Math.abs(duration - raw)));
    await screen.waitForTimeout(500);
  }
  const worst = Math.max(...drifts);
  test.info().annotations.push({ type: 'screen-drift-max-s', description: worst.toFixed(3) });
  expect(worst).toBeLessThan(1.5);
});

test('the screen negotiated its capabilities and shows its own diagnostics', async () => {
  await screen.keyboard.press('i');
  const doctor = screen.locator('#doctor');
  await expect(doctor).toBeVisible();
  await expect(doctor).toContainText('modern');
  await expect(doctor).toContainText('mp4/avc supported');
  await expect(doctor).toContainText(/Startup\s*\d+ ms/);
  await screen.keyboard.press('i');
  await expect(doctor).toBeHidden();
});

test('a second screen plays at the same time, granted the same opaque media separately', async () => {
  // Another device: its own browser, so its own screen cookie.
  const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
  const second = await browser.newPage();
  await second.setViewportSize({ width: 800, height: 600 });
  await second.goto(`${RELAY}/screen`);
  const code = second.locator('#screen-code');
  await expect(code).toHaveText(/^\d{6}$/);
  await phone.locator('#external-code').fill((await code.textContent()) ?? '');
  await phone.locator('#screen-pair button[type="submit"]').click();
  const video = second.locator('#display-video');
  await expect
    .poll(() => video.evaluate((element: HTMLVideoElement) => element.currentTime), { timeout: 20_000 })
    .toBeGreaterThan(0.2);
  const [first, other] = await Promise.all([screen.locator('#display-video').getAttribute('src'), video.getAttribute('src')]);
  const media = (src: string | null) => src?.split('/')[3];
  expect(media(first)).toBe(media(other));
  await browser.close();
});

test('the phone lists paired devices and the Connection Doctor reports real measurements', async () => {
  const devices = phone.locator('#devices-panel');
  await expect(devices.locator('.device[data-role="screen"]')).toHaveCount(2, { timeout: 10_000 });
  await expect(devices.locator('.device[data-role="phone"]')).toHaveCount(1);
  // Rename the first screen.
  const first = devices.locator('.device[data-role="screen"]').first();
  await first.locator('.device-rename-button').click();
  await first.locator('input').fill('Salon');
  await first.locator('input').press('Enter');
  await expect(devices.locator('.device-name').first()).toHaveText('Salon', { timeout: 10_000 });
  await phone.locator('#doctor-refresh').click();
  const doctor = phone.locator('#doctor-panel');
  await expect(doctor.locator('.doctor-device').first()).toContainText('modern');
  await expect(doctor).toContainText(/\d+ ms/);
  const [download] = await Promise.all([phone.waitForEvent('download'), phone.locator('#doctor-export').click()]);
  const path = await download.path();
  const { readFileSync } = await import('node:fs');
  const report = readFileSync(path, 'utf8');
  expect(report).toContain('"devices"');
  expect(report).not.toContain('twimg');
  expect(report).not.toContain('246810');
});

test('turning on sound on the screen moves the audio away from the desktop', async () => {
  await screen.locator('#screen-audio').click();
  await expect.poll(async () => (await desktopState()).muted, { timeout: 10_000 }).toBe(true);
  await screen.locator('#screen-audio').click();
  await expect.poll(async () => (await desktopState()).muted, { timeout: 10_000 }).toBe(false);
});

test('the phone stops the external screen', async () => {
  await phone.locator('#disconnect-screen').click();
  await expect(screen.locator('#lobby')).toBeVisible({ timeout: 15_000 });
  await phone.locator('#tab-remote').click();
});

test('remote commands keep working after the service worker is stopped', async () => {
  const cdp = await session.context.newCDPSession(desktop);
  await cdp.send('ServiceWorker.enable');
  await cdp.send('ServiceWorker.stopAllWorkers');
  await cdp.detach();
  const before = await desktopIndex();
  await command('next').click();
  await expect.poll(desktopIndex, { timeout: 15_000 }).not.toBe(before);
});

test('the phone lists what plays next and plays one of them', async () => {
  await phone.locator('#tab-lists').click();
  const rows = phone.locator('#phone-up-next .history-item');
  await expect.poll(() => rows.count(), { timeout: 15_000 }).toBeGreaterThan(0);
  const before = await desktopIndex();
  // Right after the service worker restart, the relay can briefly report no playable video: tap again then.
  await expect(async () => {
    await rows.first().click();
    await expect.poll(desktopIndex, { timeout: 3000 }).not.toBe(before);
  }).toPass({ timeout: 15_000 });
  // The mini player keeps the controls at hand outside the main view.
  await expect(phone.locator('#mini-player')).toBeVisible();
  await phone.locator('#tab-remote').click();
});

test('the phone lists the session history and plays a previous video again', async () => {
  await phone.locator('#tab-lists').click();
  await phone.locator('#segment-history').click();
  const items = phone.locator('#phone-history .history-item');
  await expect.poll(() => items.count(), { timeout: 15_000 }).toBeGreaterThan(1);
  await expect(items.first()).toHaveAttribute('aria-current', 'true');
  const before = await desktopIndex();
  // Right after the service worker restart, the relay can briefly report no playable video: tap again then.
  await expect(async () => {
    await items.nth(1).click();
    await expect.poll(desktopIndex, { timeout: 3000 }).not.toBe(before);
  }).toPass({ timeout: 15_000 });
  await phone.locator('#tab-remote').click();
});

test('shuffle and topic search from the phone start new desktop feeds', async () => {
  // Discovery sits at the top of "Up next" (the view kept the History segment chosen before).
  await phone.locator('#tab-lists').click();
  await phone.locator('#segment-up-next').click();
  await expect(phone.locator('#view-lists #topic')).toBeVisible();
  await phone.locator('#shuffle').click();
  await expect(phone.locator('#discover-status')).toHaveAttribute('data-phase', /loading|ready|empty/);

  await phone.locator('#topic').fill('fixture topic');
  await phone.locator('#search button[type="submit"]').click();
  // The service worker opens X's search in a background tab and relays its results. The helper tab can close
  // as soon as its results arrive, so the search request it made is checked rather than the tab itself.
  await expect
    .poll(
      () =>
        site.requests.some(
          request => request.name === 'SearchTimeline' && request.url.searchParams.get('variables')?.includes('fixture topic'),
        ),
      { timeout: 15_000 },
    )
    .toBe(true);
  await expect(desktop.locator('#scrollkit-player .post .author')).toHaveText(SEARCH_TWEETS[0].name, { timeout: 20_000 });
});

test('the phone reports a relay outage and the desktop reconnects after a restart', async () => {
  await new Promise<void>(resolve => {
    relay.server.closeAllConnections();
    relay.server.close(() => resolve());
  });
  await expect(phone.locator('#status')).toHaveAttribute('data-state', 'offline', { timeout: 10_000 });
  relay = await startRelay();
  // Sessions live in relay memory: the phone pairs again, then sees the desktop polling again.
  await phone.reload();
  await phone.locator('#code').fill('246810');
  await phone.locator('#pair button[type="submit"]').click();
  await expect(phone.locator('#status')).toHaveAttribute('data-state', 'ready', { timeout: 20_000 });
  expect(HOME_TWEETS.length).toBeGreaterThan(0);
});

test('a relay already bound to another browser asks for the approval code it prints', async () => {
  await new Promise<void>(resolve => {
    relay.server.closeAllConnections();
    relay.server.close(() => resolve());
  });
  relay = await startRelay();
  // Another browser claims the new relay first.
  const claim = await fetch(`${RELAY}/api/desktop/claim`, {
    method: 'POST',
    headers: { 'X-ScrollKit-Desktop': '1', 'Content-Type': 'application/json' },
    body: '{}',
  });
  expect(claim.status).toBe(200);
  const popup = await session.context.newPage();
  await popup.goto(`chrome-extension://${session.extensionId}/popup.html`);
  // The popup describes the active tab: make the X tab active, as when the toolbar button is clicked there.
  await desktop.bringToFront();
  await popup.reload();
  const form = popup.locator('#relay-approval');
  await expect(form).toBeVisible({ timeout: 15_000 });
  await popup.locator('#approval-code').fill('000000');
  await form.locator('button[type="submit"]').click();
  await expect(form.locator('[role="alert"]')).toBeVisible();
  await popup.locator('#approval-code').fill(approvals.at(-1) ?? '');
  await form.locator('button[type="submit"]').click();
  await expect(form).toBeHidden({ timeout: 15_000 });
  await expect(popup.locator('#remote-code')).toHaveText('246810');
  await popup.close();
});

test('a screen can authorize this browser and pair from the popup without a phone', async () => {
  const popup = await session.context.newPage();
  await popup.goto(`chrome-extension://${session.extensionId}/popup.html`);
  await popup.evaluate(async () => {
    await chrome.runtime.sendMessage({ channel: 'scrollkit.remote.setup', type: 'disable' });
    await chrome.storage.local.remove('scrollkitRelayKey');
  });
  await desktop.bringToFront();
  await popup.reload();
  const screenRow = popup.getByRole('button', { name: /External screen/ });
  await expect(screenRow).toBeEnabled();
  await screenRow.click();
  const approval = popup.locator('#relay-approval');
  await expect(approval).toBeVisible();
  // The screen page replaces the launch page and names what it waits for.
  await expect(screenRow).toBeHidden();
  await expect(popup.locator('.detail-bar')).toContainText('External screen');
  await expect(popup.locator('.detail-bar')).toContainText('Approval required');
  await expect(popup.locator('#screen-panel')).toBeHidden();
  await expect(popup.locator('#remote-code')).toBeHidden();
  await popup.reload();
  await expect(approval).toBeVisible();
  await popup.locator('#approval-code').fill(approvals.at(-1) ?? '');
  await approval.getByRole('button', { name: 'Allow' }).click();
  await expect(popup.locator('#screen-panel')).toBeVisible();

  const receiver = await session.context.newPage();
  await receiver.goto(`${RELAY}/screen`);
  const code = receiver.locator('#screen-code');
  await expect(code).toHaveText(/^\d{6}$/);
  await popup.locator('#popup-screen-code').fill((await code.textContent()) ?? '');
  await popup.getByRole('button', { name: 'Pair screen' }).click();
  await expect(receiver.locator('#viewer')).toBeVisible();
  await expect(popup.locator('#screen-panel')).toContainText('Screen paired.');
  await receiver.close();
  await popup.close();
});
