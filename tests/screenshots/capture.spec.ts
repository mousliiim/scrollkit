/**
 * Product screenshots, rendered from the real builds: the e2e extension in Chromium, the relay in-process,
 * the phone remote and the external screen served by it. Everything runs against the synthetic x.com of the
 * browser tests with demonstration data: fictional accounts, generated clips (tools/make-demo-media.mjs)
 * and generated avatars. Nothing reaches the real X.
 *
 *   pnpm screenshots      → assets/screenshots/{extension,desktop,mobile,screen}/*.png
 *
 * Mini player layouts are rendered in a tab resized to mini-player dimensions (the same stylesheet applies
 * inside Document Picture-in-Picture, which headless Chromium does not open).
 */
import { once } from 'node:events';
import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { type BrowserContext, expect, type Locator, type Page, test } from '@playwright/test';
import { loadAssets } from '../../apps/relay/src/assets';
import { createRemoteServer, type RemoteServer } from '../../apps/relay/src/server';
import { makeDemoMedia } from '../../tools/make-demo-media.mjs';
import { type ExtensionSession, launchExtension } from '../e2e/support/extension';
import { type Account, installXSite, type Reply, type Tweet } from '../e2e/support/x-site';

test.describe.configure({ mode: 'serial' });

const ROOT = path.resolve(import.meta.dirname, '../..');
const OUTPUT = path.resolve(ROOT, process.env.SCROLLKIT_SCREENSHOTS ?? 'assets/screenshots');
const RELAY = 'http://127.0.0.1:4781';
const CODE = '246810';
const LAN_ADDRESS = '192.168.1.20';

const HOME: Tweet[] = [
  {
    id: '3001',
    duration: 5_000,
    handle: 'ridgeline',
    name: 'Ridgeline Studio',
    text: 'First light over the ridge. One slow pan, no grading. We waited three mornings for the haze to settle between the layers; on the last one the wind dropped just before sunrise and the whole valley turned blue for about four minutes. Shot handheld on a small mirrorless camera, 24 fps, then stabilized lightly. Full-length version and the location notes are in the replies.',
    likes: 1240,
    replies: 86,
    reposts: 132,
    bookmarks: 410,
    clip: 0,
  },
  {
    id: '3002',
    duration: 5_000,
    handle: 'nightwalks',
    name: 'Night Walks',
    text: 'City lights after the rain.',
    likes: 382,
    replies: 24,
    reposts: 41,
    bookmarks: 77,
    clip: 1,
  },
  {
    id: '3003',
    duration: 5_000,
    handle: 'tidelab',
    name: 'Tide Lab',
    text: 'Twelve seconds of calm water.',
    likes: 96,
    replies: 8,
    reposts: 9,
    bookmarks: 30,
    clip: 2,
  },
];
const MIXER: Tweet[] = [
  {
    id: '3004',
    duration: 5_000,
    handle: 'formframe',
    name: 'Form & Frame',
    text: 'Three cards, one play button. A motion study.',
    likes: 512,
    replies: 31,
    reposts: 58,
    bookmarks: 144,
    clip: 3,
  },
  {
    id: '3005',
    duration: 5_000,
    handle: 'slowcity',
    name: 'Slow City',
    text: 'Same street, ten minutes later.',
    likes: 64,
    replies: 5,
    reposts: 3,
    bookmarks: 12,
    clip: 1,
  },
];
const REPLIES: Reply[] = [
  { id: '6001', handle: 'mira_lens', name: 'Mira Lens', text: 'The way the haze sits between the layers is perfect.', likes: 54 },
  { id: '6002', handle: 'jonas_k', name: 'Jonas K', text: 'Is this a single take? The pan is so smooth.', likes: 21 },
  {
    id: '6009',
    handle: 'ridgeline',
    name: 'Ridgeline Studio',
    text: '@jonas_k Single take, handheld. Stabilized lightly in post.',
    likes: 46,
    parent: '6002',
  },
  { id: '6003', handle: 'atlas_walks', name: 'Atlas Walks', text: 'Saved for my wallpaper rotation.', likes: 12 },
  {
    id: '6009',
    handle: 'kumo_film',
    name: 'Kumo Film',
    // Latin script: the screenshot machine may lack CJK fonts.
    text: 'La niebla entre las montañas es preciosa. Esos colores solo duran unos minutos al amanecer.',
    lang: 'es',
    likes: 64,
  },
  {
    id: '6004',
    handle: 'nora_frames',
    name: 'Nora Frames',
    text: 'Longer comment to check wrapping: I keep coming back to these quiet clips at the end of the day. They feel like taking a breath before the feed starts again.',
    likes: 87,
  },
  { id: '6005', handle: 'pixelpine', name: 'Pixel Pine', text: 'Colour palette goals.', likes: 9 },
  { id: '6006', handle: 'leo_m', name: 'Leo M', text: 'What time of day was this?', likes: 4 },
  { id: '6007', handle: 'sunday_reels', name: 'Sunday Reels', text: 'More of these, please.', likes: 31 },
  { id: '6008', handle: 'quietcuts', name: 'Quiet Cuts', text: 'The sun drifting up at the end is a nice touch.', likes: 18 },
];
/** Fictional profiles: where X places each account, and the details of the profile card. */
const ACCOUNTS: Record<string, Account> = {
  ridgeline: {
    basedIn: 'Norway',
    location: 'Lofoten, Norway',
    followers: 48_200,
    following: 312,
    verified: true,
    joined: 'Tue Mar 12 09:00:00 +0000 2019',
    source: 'Norway App Store',
  },
  mira_lens: { basedIn: 'Germany', followers: 2_310, following: 540, joined: 'Sat Jun 05 09:00:00 +0000 2021' },
  jonas_k: { basedIn: 'Sweden', followers: 870, following: 410 },
  atlas_walks: { basedIn: 'Canada', followers: 15_400, following: 220, verified: true },
  kumo_film: { basedIn: 'Spain', followers: 3_900, following: 160, verifiedType: 'Business' },
  nora_frames: { basedIn: 'Japan', followers: 6_120, following: 95 },
  pixelpine: { basedIn: 'North America', accurate: false, followers: 302, following: 288 },
  leo_m: { basedIn: 'Brazil' },
  sunday_reels: { basedIn: 'United Kingdom' },
  quietcuts: { basedIn: 'Australia' },
};
const NAMES = new Map([...HOME, ...MIXER, ...REPLIES].map(item => [item.id, item.name]));
const TONES = ['#3a3a3a', '#4a4a4a', '#5c5c5c', '#2f2f2f', '#525252'];

/** A neutral initial avatar for a fictional account, or a dark poster. */
function image(url: URL) {
  const avatar = url.pathname.match(/^\/profile_images\/(\d+)\//)?.[1];
  if (avatar) {
    const name = NAMES.get(avatar) ?? 'Demo';
    const tone = TONES[Number(avatar) % TONES.length];
    return {
      contentType: 'image/svg+xml',
      body: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96"><rect width="96" height="96" fill="${tone}"/><text x="48" y="61" font-family="system-ui,sans-serif" font-size="40" font-weight="600" fill="#ededeb" text-anchor="middle">${name.slice(0, 1)}</text></svg>`,
    };
  }
  // Video thumbnails: a still in the colors of the generated clip of that post.
  const post = url.pathname.match(/^\/ext_tw_video_thumb\/(\d+)\//)?.[1];
  const clip = [...HOME, ...MIXER].find(tweet => tweet.id === post)?.clip ?? 0;
  const tones = [
    ['#1c2228', '#59636b'],
    ['#0d0d10', '#3a2f22'],
    ['#0e1517', '#3f5a5f'],
    ['#151515', '#5a5a5a'],
  ];
  const [top, bottom] = tones[clip] ?? ['#151515', '#2a2a2a'];
  // Same orientation as the generated clip (the studio scene is horizontal), as X's posters are.
  if (clip === 3) {
    return {
      contentType: 'image/svg+xml',
      body: `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360" viewBox="0 0 160 90"><defs><linearGradient id="g" x2="0" y2="1"><stop stop-color="${top}"/><stop offset="1" stop-color="${bottom}"/></linearGradient></defs><rect width="160" height="90" fill="url(#g)"/><rect x="34" y="22" width="26" height="40" rx="3" fill="#d9d6cf" opacity=".8"/><rect x="68" y="22" width="26" height="40" rx="3" fill="#a9a6a0" opacity=".8"/><rect x="102" y="22" width="26" height="40" rx="3" fill="#77746f" opacity=".8"/></svg>`,
    };
  }
  return {
    contentType: 'image/svg+xml',
    body: `<svg xmlns="http://www.w3.org/2000/svg" width="360" height="640" viewBox="0 0 90 160"><defs><linearGradient id="g" x2="0" y2="1"><stop stop-color="${top}"/><stop offset="1" stop-color="${bottom}"/></linearGradient></defs><rect width="90" height="160" fill="url(#g)"/><circle cx="58" cy="62" r="9" fill="#e9e3d6" opacity=".85"/><path d="M0 110 Q25 90 45 104 T90 98 V160 H0Z" fill="#000" opacity=".35"/></svg>`,
  };
}

let session: ExtensionSession;
let relay: RemoteServer;
let clips: Buffer[];

async function shot(target: Page | Locator, name: string): Promise<void> {
  const file = path.join(OUTPUT, `${name}.png`);
  mkdirSync(path.dirname(file), { recursive: true });
  const page = 'page' in target ? target.page() : target;
  // No hover state left where the last click happened.
  await page.mouse.move(0, 0);
  // Keyboard focus rings left by the scenario are not part of the picture.
  await page.evaluate(() => {
    const active = document.activeElement;
    const inner = active?.shadowRoot?.activeElement ?? active;
    if (inner instanceof HTMLElement) inner.blur();
  });
  await target.screenshot({ path: file, animations: 'disabled', caret: 'hide' });
}

async function xPage(context: BrowserContext, viewport = { width: 1440, height: 900 }): Promise<Page> {
  const page = await context.newPage();
  await page.setViewportSize(viewport);
  await page.goto('https://x.com/home');
  await expect(page.locator('.scrollkit-on-video').first()).toBeAttached();
  return page;
}

const player = (page: Page) => page.locator('#scrollkit-player');
const activeVideo = (page: Page) => page.locator('#scrollkit-player .frame.is-active video');

/** Opens or closes the replies panel, whatever its current state. */
async function replies(page: Page, open: boolean): Promise<void> {
  const button = page.locator('#scrollkit-player [data-action="replies"]');
  if ((await button.getAttribute('aria-selected')) !== String(open)) await page.keyboard.press('r');
  await expect(button).toHaveAttribute('aria-selected', String(open));
  if (open) await expect(page.locator('#scrollkit-player .reply-list li').first()).toBeVisible();
}

/** Opens the player on a specific video (the watch history skips videos already seen in Home sessions). */
async function openOn(page: Page, index = 0): Promise<void> {
  await page.locator('.scrollkit-on-video').nth(index).click({ force: true });
  await expect(player(page)).toBeVisible();
  await expect
    .poll(() => activeVideo(page).evaluate((video: HTMLVideoElement) => video.currentTime), { timeout: 15_000 })
    .toBeGreaterThan(0.3);
}

/** Waits for the frame shown by the player to settle (seek bar, fonts, images). */
async function settle(page: Page, ms = 600): Promise<void> {
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(ms);
}

async function popupPage(context: BrowserContext, front: Page, theme?: 'light'): Promise<Page> {
  const popup = await context.newPage();
  await popup.setViewportSize({ width: 340, height: 640 });
  await popup.goto(`chrome-extension://${session.extensionId}/popup.html`);
  await front.bringToFront();
  await popup.reload();
  await expect(popup.locator('#launch')).toBeEnabled();
  if (theme) await expect(popup.locator('html')).toHaveAttribute('data-theme', theme);
  await settle(popup, 300);
  return popup;
}

test.beforeAll(async () => {
  const folder = await makeDemoMedia();
  clips = ['ridge', 'lights', 'waves', 'studio'].map(name => readFileSync(path.join(folder, `${name}.webm`)));
  const assets = loadAssets(path.resolve(ROOT, 'apps/relay/dist/public'));
  relay = createRemoteServer({
    fixedCode: CODE,
    assets,
    lan: true,
    allowedAddresses: () => [LAN_ADDRESS],
    fetchMedia: async (url, init) => {
      const id = url.match(/ext_tw_video\/(\d+)\//)?.[1];
      const body = clips[[...HOME, ...MIXER].find(tweet => tweet.id === id)?.clip ?? 0] ?? clips[0];
      const range = new Headers(init.headers).get('range')?.match(/^bytes=(\d+)-(\d*)$/);
      if (!body) return new Response(null, { status: 404 });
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
    },
  });
  relay.server.listen(4781, '127.0.0.1');
  await once(relay.server, 'listening');
  relay.setLan('ready', [`http://${LAN_ADDRESS}:4781/`]);
  session = await launchExtension();
  await installXSite(session.context, {
    home: HOME,
    mixer: MIXER,
    search: [],
    replies: REPLIES,
    accounts: ACCOUNTS,
    clips,
    image,
    styled: true,
  });
});

test.afterAll(async () => {
  await session?.close();
  await new Promise<void>(resolve => relay?.server.close(() => resolve()));
});

test('X integration: launcher and the button on a video', async () => {
  const page = await xPage(session.context, { width: 1120, height: 540 });
  await page.evaluate(() => {
    const feed = document.querySelector('main');
    if (!feed) throw new Error('The demonstration timeline is missing.');
    const shell = document.createElement('div');
    shell.className = 'demo-shell';
    shell.innerHTML = `
      <nav class="demo-navigation"><strong>𝕏</strong><b>Home</b><span>Explore</span><span>Bookmarks</span><span>Profile</span></nav>
      <div class="demo-timeline"><header class="demo-tabs"><strong>For you</strong><span>Following</span></header></div>
      <aside class="demo-sidebar"><p class="demo-search">Search</p><section><h2>What’s happening</h2>
        <p><small>Photography</small><b>Morning light</b></p><p><small>Travel</small><b>Across the ridge</b></p>
      </section></aside>`;
    document.body.prepend(shell);
    shell.querySelector('.demo-timeline')?.append(feed);
  });
  await page.addStyleTag({
    content: `
      body { color-scheme: dark; background: #000; color: #e7e9ea; }
      .demo-shell { display: grid; grid-template-columns: 164px 500px 246px; gap: 22px; max-width: 1050px; margin: auto; }
      .demo-navigation { display: grid; align-content: start; gap: 16px; padding: 12px 20px; font-size: 18px; }
      .demo-navigation strong { font-size: 29px; }
      .demo-timeline { border-inline: 1px solid #2f3336; }
      .demo-tabs { display: grid; grid-template-columns: 1fr 1fr; align-items: center; min-height: 52px; text-align: center; }
      .demo-tabs strong { justify-self: center; padding: 14px 0 10px; border-bottom: 3px solid #1d9bf0; }
      .demo-tabs span, article header small, .demo-sidebar small { color: #8b9297; }
      main { max-width: none; padding: 0; gap: 0; }
      article { padding: 13px 14px; background: #000; border: 0; border-block-start: 1px solid #2f3336; border-radius: 0; }
      article p { font-size: 14px; }
      [data-testid="videoComponent"] { height: 256px !important; }
      .demo-sidebar { padding-top: 63px; }
      .demo-search, .demo-sidebar section { border: 1px solid #2f3336; border-radius: 15px; padding: 11px 14px; }
      .demo-search { margin: 0 0 14px; color: #a5acb1; border-radius: 100px; }
      .demo-sidebar h2, .demo-sidebar p { margin: 0 0 12px; }
      .demo-sidebar h2 { font-size: 18px; } .demo-sidebar small, .demo-sidebar b { display: block; }
      #scrollkit-launcher, article:first-of-type .scrollkit-on-video { outline: 3px solid #e6cb8f; outline-offset: 2px; }
    `,
  });
  await expect(page.locator('#scrollkit-launcher')).toBeVisible();
  await expect(page.locator('.scrollkit-on-video').first()).toBeVisible();
  await shot(page, 'desktop/x-integration');
  await page.close();
});

test('popup, player, replies, settings and themes', async () => {
  const page = await xPage(session.context);
  const popup = await popupPage(session.context, page);
  await shot(popup.locator('.popup'), 'extension/popup');
  await popup.close();

  await openOn(page, 0);
  await replies(page, false);
  await settle(page);
  await shot(page, 'desktop/player');
  await replies(page, true);
  await page.keyboard.press('a');
  await expect(page.locator('#scrollkit-player [data-action="auto"]')).toHaveAttribute('aria-pressed', 'true');
  // Countries arrive one account at a time, for the first six replies (the others when the reader points at them).
  await expect(player(page).locator('.reply-list .account-origin[data-handle="nora_frames"]')).toHaveText('Japan', {
    timeout: 15_000,
  });
  await settle(page, 1500);
  await shot(page, 'desktop/player-replies');
  // Profile card of a reply author, pinned by a click; then cinema mode with its ambient light.
  await page.keyboard.press('a');
  await player(page).locator('.reply-list .avatar-trigger').first().click();
  await expect(player(page).locator('.profile-card .profile-origin')).toBeVisible();
  await settle(page, 300);
  await shot(page, 'desktop/player-profile');
  await page.keyboard.press('Escape');
  await page.keyboard.press('c');
  await expect(player(page)).toHaveAttribute('data-ambient', '');
  await settle(page, 1200);
  await shot(page, 'desktop/player-cinema');
  await page.keyboard.press('c');
  await page.keyboard.press('a');
  // History of the session in the same column.
  for (const action of ['like', 'repost', 'bookmark']) {
    const button = player(page).locator(`button[data-action="${action}"]`);
    await button.click();
    await expect(button).toHaveAttribute('aria-pressed', 'true');
  }
  const active = player(page).locator('.frame.is-active');
  for (const key of ['ArrowDown', 'ArrowDown', 'ArrowUp', 'ArrowUp']) {
    const index = await active.getAttribute('data-index');
    await page.keyboard.press(key);
    await expect(active).not.toHaveAttribute('data-index', index ?? '');
  }
  await page.locator('#scrollkit-player .panel-tab[data-action="history"]').click();
  await expect(page.locator('#scrollkit-player .history-item').first()).toBeVisible();
  await expect(page.locator('#scrollkit-player .history-item')).toHaveCount(3);
  await shot(page, 'desktop/player-history');
  await page.locator('#scrollkit-player .panel-tab[data-action="replies"]').click();
  await expect(page.locator('#scrollkit-player .reply-list li').first()).toBeVisible();

  await page.locator('#scrollkit-player [data-menu="speed"]').click();
  await settle(page, 300);
  await shot(page, 'desktop/player-speed');
  await page.keyboard.press('Escape');

  await page.locator('#scrollkit-player [data-menu="appearance"]').click();
  await settle(page, 300);
  await shot(page, 'desktop/player-settings');
  await page.keyboard.press('Escape');

  await page.locator('#scrollkit-player [data-menu="replies-speed"]').click();
  await settle(page, 300);
  await shot(page, 'desktop/player-replies-speed');
  await page.keyboard.press('Escape');

  await page.keyboard.press('t');
  await expect(player(page)).toHaveAttribute('data-theme', 'light');
  await settle(page);
  await shot(page, 'desktop/player-light');
  const lightPopup = await popupPage(session.context, page, 'light');
  await shot(lightPopup.locator('.popup'), 'extension/popup-light');
  await lightPopup.close();
  await page.keyboard.press('t');
  // Later scenarios choose the replies state themselves.
  await page.keyboard.press('a');
  await expect(page.locator('#scrollkit-player [data-action="auto"]')).toHaveAttribute('aria-pressed', 'false');
  await page.close();
});

test('player tools: Smart Zoom with drawings, then the capture workshop', async () => {
  const page = await xPage(session.context);
  await openOn(page, 0);
  await replies(page, false);
  await settle(page);
  await player(page)
    .locator('.frame.is-active video')
    .evaluate((video: HTMLVideoElement) => video.pause());
  const frame = await player(page).locator('.frame.is-active').boundingBox();
  if (!frame) throw new Error('no active frame');
  const at = (u: number, v: number) => ({ x: frame.x + frame.width * u, y: frame.y + (frame.height - 56) * v });
  const drag = async (from: { x: number; y: number }, to: { x: number; y: number }) => {
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 8 });
    await page.mouse.up();
  };
  // Double right-click: Smart Zoom on the point under the pointer.
  const focus = at(0.5, 0.42);
  await page.mouse.click(focus.x, focus.y, { button: 'right' });
  await page.mouse.click(focus.x, focus.y, { button: 'right' });
  await expect(player(page)).toHaveAttribute('data-zoomed', '');
  await page.keyboard.press('d');
  await page.keyboard.press('4');
  await drag(at(0.42, 0.34), at(0.58, 0.56));
  await page.keyboard.press('3');
  await drag(at(0.72, 0.18), at(0.6, 0.32));
  await settle(page, 500);
  await shot(page, 'desktop/player-tools');
  await page.keyboard.press('s');
  await expect(player(page).locator('.capture')).toBeVisible();
  await settle(page, 800);
  await shot(page, 'desktop/player-capture');
  await page.keyboard.press('Escape');
  await page.close();
});

test('fullscreen on-screen comments', async () => {
  const page = await xPage(session.context, { width: 1920, height: 1080 });
  await openOn(page, 0);
  await page.keyboard.press('f');
  await expect(page.locator('#scrollkit-player [data-action="fullscreen-comments"]')).toBeVisible();
  await page.locator('#scrollkit-player [data-action="fullscreen-comments"]').click();
  await expect(page.locator('#scrollkit-player .fullscreen-comment')).toBeVisible({ timeout: 15_000 });
  await page.mouse.move(900, 500);
  await settle(page, 900);
  await shot(page, 'desktop/fullscreen-comments');
  await page.keyboard.press('Escape');
  await page.close();
});

test('mini player layouts', async () => {
  for (const [name, viewport, withReplies] of [
    ['mini-compact', { width: 360, height: 420 }, false],
    ['mini-vertical', { width: 400, height: 720 }, true],
    ['mini-horizontal', { width: 780, height: 440 }, true],
  ] as const) {
    const page = await xPage(session.context, viewport);
    await openOn(page, 1);
    await replies(page, withReplies);
    await settle(page);
    await shot(page, `desktop/${name}`);
    await page.close();
  }
});

test('popup with the mobile remote, phone remote views and the external screen', async () => {
  const desktop = await xPage(session.context);
  await openOn(desktop, 0);
  const popup = await popupPage(session.context, desktop);
  const result = await popup.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    return chrome.runtime.sendMessage({ channel: 'scrollkit.remote.setup', type: 'enable', tabId: tab?.id });
  });
  expect(result).toMatchObject({ enabled: true, code: CODE });

  const phone = await session.context.newPage();
  await phone.setViewportSize({ width: 390, height: 844 });
  // The remote follows the system theme: the reference captures are dark, one light capture follows.
  await phone.emulateMedia({ colorScheme: 'dark' });
  await phone.goto(RELAY);
  await expect(phone.locator('#pair')).toBeVisible();
  await settle(phone, 300);
  await shot(phone, 'mobile/remote-pairing');
  await phone.locator('#code').fill(CODE);
  await phone.locator('#pair button[type="submit"]').click();
  await expect(phone.locator('#status')).toHaveAttribute('data-state', 'ready', { timeout: 15_000 });
  await expect(phone.locator('.now-author')).toBeVisible();
  // The remote view fits phone screens without scrolling (visible areas with browser bars).
  for (const size of [
    { width: 375, height: 640 },
    { width: 390, height: 664 },
    { width: 430, height: 740 },
  ]) {
    await phone.setViewportSize(size);
    await settle(phone, 200);
    const overflow = await phone.evaluate(() => document.documentElement.scrollHeight - window.innerHeight);
    expect(overflow, `remote view scrolls at ${size.width}×${size.height}`).toBeLessThanOrEqual(1);
  }
  await phone.setViewportSize({ width: 390, height: 844 });
  await settle(phone, 900);
  await shot(phone, 'mobile/remote-player');
  await phone.setViewportSize({ width: 390, height: 664 });
  await settle(phone, 300);
  await shot(phone, 'mobile/remote-player-compact');
  await phone.setViewportSize({ width: 390, height: 844 });
  await phone.emulateMedia({ colorScheme: 'light' });
  await settle(phone, 300);
  await shot(phone, 'mobile/remote-player-light');
  await phone.emulateMedia({ colorScheme: 'dark' });
  await phone.setViewportSize({ width: 390, height: 844 });
  await phone.locator('#mode-pad').click();
  await expect(phone.locator('#touchpad')).toBeVisible();
  await settle(phone, 300);
  await shot(phone, 'mobile/remote-touchpad');
  await phone.locator('#mode-buttons').click();
  await phone.locator('#now-playing').click();
  await expect(phone.locator('#post-sheet')).toBeVisible();
  await settle(phone, 500);
  await shot(phone, 'mobile/remote-post');
  await phone.locator('#post-sheet form[method="dialog"] button').click();

  await phone.locator('#open-playback').click();
  await expect(phone.locator('#playback-dialog')).toBeVisible();
  await settle(phone, 500);
  await shot(phone, 'mobile/remote-display-settings');
  await phone.locator('#playback-dialog form[method="dialog"] button').click();

  await phone.locator('#tab-lists').click();
  await expect(phone.locator('#phone-up-next .history-item').first()).toBeVisible({ timeout: 15_000 });
  await settle(phone, 300);
  await shot(phone, 'mobile/remote-up-next');
  await phone.locator('#segment-history').click();
  await expect(phone.locator('#phone-history .history-item').first()).toBeVisible({ timeout: 15_000 });
  await settle(phone, 300);
  await shot(phone, 'mobile/remote-history');

  await phone.locator('#tab-replies').click();
  await expect(phone.locator('#phone-comments li').first()).toBeVisible({ timeout: 15_000 });
  await settle(phone, 500);
  await shot(phone, 'mobile/remote-replies');

  const screen = await session.context.newPage();
  await screen.setViewportSize({ width: 1280, height: 720 });
  await screen.goto(`${RELAY}/screen`);
  const code = screen.locator('#screen-code');
  await expect(code).toHaveText(/^\d{6}$/);
  await settle(screen, 300);
  await shot(screen, 'screen/pairing');

  await phone.locator('#tab-screens').click();
  await phone.locator('#external-code').fill((await code.textContent()) ?? '');
  await settle(phone, 200);
  await shot(phone, 'mobile/remote-screens');
  await phone.locator('#screen-pair button[type="submit"]').click();
  await expect(screen.locator('#viewer')).toBeVisible({ timeout: 15_000 });
  await expect
    .poll(() => screen.locator('#display-video').evaluate((video: HTMLVideoElement) => video.currentTime), { timeout: 15_000 })
    .toBeGreaterThan(0.3);
  await desktop.bringToFront();
  // Fullscreen on-screen comments on the desktop are mirrored on the external screen.
  await desktop.keyboard.press('f');
  const overlayToggle = desktop.locator('#scrollkit-player [data-action="fullscreen-comments"]');
  await expect(overlayToggle).toBeVisible();
  if ((await overlayToggle.getAttribute('aria-pressed')) !== 'true') await overlayToggle.click();
  await expect(screen.locator('#screen-comment')).toBeVisible({ timeout: 15_000 });
  await settle(screen, 1200);
  await shot(screen, 'screen/playing');
  await desktop.keyboard.press('Escape');

  await popup.reload();
  await popup.locator('[aria-controls="remote-panel"]').click();
  await expect(popup.locator('#remote-code')).toHaveText(CODE);
  await shot(popup.locator('.popup'), 'extension/popup-remote');
  await popup.locator('.detail-bar .back').click();
  await popup.locator('[aria-controls~="screen-panel"]').click();
  await expect(popup.locator('#screen-panel')).toBeVisible();
  await shot(popup.locator('.popup'), 'extension/popup-screen');
  await popup.evaluate(() => chrome.storage.local.remove('scrollkitRelayKey'));
  await popup.reload();
  await expect(popup.locator('#relay-approval')).toBeVisible();
  await shot(popup.locator('.popup'), 'extension/popup-approval');
  await popup.close();
  await screen.close();
  await phone.close();
  await desktop.close();
});
