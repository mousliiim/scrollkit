import { expect, type Page, test } from '@playwright/test';
import { type ExtensionSession, launchExtension } from './support/extension';
import { HOME_TWEETS, installXSite, MIXER_TWEETS, REPLIES, type XSite } from './support/x-site';

test.describe.configure({ mode: 'serial' });

let session: ExtensionSession;
let site: XSite;
let page: Page;

const player = () => page.locator('#scrollkit-player');
const activeVideo = () => page.locator('#scrollkit-player .frame.is-active video');
const videoState = () =>
  activeVideo().evaluate((video: HTMLVideoElement) => ({
    time: video.currentTime,
    paused: video.paused,
    muted: video.muted,
    rate: video.playbackRate,
    src: video.currentSrc,
    readyState: video.readyState,
  }));
const activeIndex = () => page.locator('#scrollkit-player .frame.is-active').getAttribute('data-index');
const ALL_NAMES = [...HOME_TWEETS, ...MIXER_TWEETS].map(tweet => tweet.name);
/** Replies open with every new player: Escape closes them first, then the player. */
const closePlayer = () =>
  expect(async () => {
    await page.keyboard.press('Escape');
    await expect(player()).toBeHidden({ timeout: 500 });
  }).toPass();

test.beforeAll(async () => {
  session = await launchExtension();
  site = await installXSite(session.context);
  page = await session.context.newPage();
  await page.goto('https://x.com/home');
});

test.afterAll(async () => {
  await session?.close();
});

test('the observer wraps fetch in the MAIN world before any page script runs', async () => {
  const native = await page.evaluate(() => (window as unknown as { __observerAtStart?: string }).__observerAtStart);
  expect(native).not.toBe('fetch');
  expect(await page.evaluate(() => String(window.fetch).includes('[native code]'))).toBe(false);
  // The page's first timeline request was observed and its videos reached the content script.
  await expect.poll(() => site.requests.some(request => request.name === 'HomeTimeline')).toBe(true);
});

test('the launcher opens the vertical player on a playing video with its post', async () => {
  await expect(page.locator('#scrollkit-launcher')).toBeVisible();
  await page.locator('#scrollkit-launcher').click();
  await expect(player()).toBeVisible();
  await expect(activeVideo()).toHaveAttribute('src', /^https:\/\/video\.twimg\.com\/ext_tw_video\//);
  await expect.poll(async () => (await videoState()).time, { timeout: 15_000 }).toBeGreaterThan(0.2);
  const author = await page.locator('#scrollkit-player .post .author').textContent();
  expect(ALL_NAMES).toContain(author);
  // Wide window: the post sits under the stage, the side column (Up next, Replies, History) beside both.
  const stage = await player().locator('#video-stage').boundingBox();
  const post = await player().locator('.post-bar').boundingBox();
  const side = await player().locator('.side').boundingBox();
  expect(stage).not.toBeNull();
  expect(post).not.toBeNull();
  expect(post?.y ?? 0).toBeGreaterThanOrEqual((stage?.y ?? 0) + (stage?.height ?? 0));
  expect(side?.x ?? 0).toBeGreaterThanOrEqual((stage?.x ?? 0) + (stage?.width ?? 0));
  // Home mixers are requested to fill the feed.
  await expect.poll(() => site.requests.some(request => request.name === 'TVHomeMixer')).toBe(true);
});

test('the subtitles menu shows X subtitles in their language and the page keeps running', async () => {
  const cc = player().locator('[data-menu="captions"]');
  // Only some fixture videos have subtitles: move on until one does.
  await expect(async () => {
    if (!(await cc.isVisible())) await page.keyboard.press('ArrowDown');
    await expect(cc).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 20_000 });
  await cc.click();
  await player().locator('[data-action="caption-mode"][data-value="original"]').click();
  await expect(cc).toHaveAttribute('aria-pressed', 'true');
  const showing = () =>
    activeVideo().evaluate((video: HTMLVideoElement) =>
      [...video.textTracks].filter(track => track.mode === 'showing').map(track => [track.language, track.cues?.length ?? 0]),
    );
  await expect.poll(showing).toEqual([['ru', 10]]);
  // Showing subtitles once froze the page (a loop asking for the same track): the page must still answer.
  for (let check = 0; check < 3; check++) {
    await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 200)), undefined);
  }
  await cc.click();
  await expect(player().locator('[data-action="caption-mode"][data-value="original"] span')).toHaveText('Russian (original)');
  await player().locator('[data-action="caption-mode"][data-value="off"]').click();
  await expect(cc).toHaveAttribute('aria-pressed', 'false');
  await expect.poll(showing).toEqual([]);
});

test('keyboard shortcuts drive playback, speed, framing, theme and help', async () => {
  const first = await activeIndex();
  await page.keyboard.press('ArrowDown');
  await expect.poll(activeIndex).not.toBe(first);
  await page.keyboard.press('ArrowUp');
  await expect.poll(activeIndex).toBe(first);

  await page.keyboard.press('Space');
  await expect.poll(async () => (await videoState()).paused).toBe(true);
  const before = (await videoState()).time;
  await page.keyboard.press('ArrowRight');
  await expect.poll(async () => (await videoState()).time).toBeGreaterThan(before + 0.5);
  await page.keyboard.press('Space');
  await expect.poll(async () => (await videoState()).paused).toBe(false);

  await page.keyboard.press('m');
  await expect.poll(async () => (await videoState()).muted).toBe(true);
  await page.keyboard.press('m');
  await expect.poll(async () => (await videoState()).muted).toBe(false);

  await page.keyboard.press('Shift+ArrowRight');
  await expect.poll(async () => (await videoState()).rate).toBe(1.25);
  await page.keyboard.press('0');
  await expect.poll(async () => (await videoState()).rate).toBe(1);

  const fit = await player().getAttribute('data-fit');
  await page.keyboard.press('v');
  await expect(player()).not.toHaveAttribute('data-fit', fit ?? '');
  await page.keyboard.press('v');
  await expect(player()).toHaveAttribute('data-fit', fit ?? '');

  const theme = await player().getAttribute('data-theme');
  await page.keyboard.press('t');
  await expect(player()).not.toHaveAttribute('data-theme', theme ?? '');
  await page.keyboard.press('t');

  await page.keyboard.press('?');
  await expect(page.locator('#scrollkit-player #menu-help')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#scrollkit-player #menu-help')).toBeHidden();
});

test('preferences are stored under the scrollkit: keys', async () => {
  // Autoplay lives in the "Up next" tab of the side column.
  await page.locator('#scrollkit-player .panel-tab[data-action="up-next"]').click();
  await expect(page.locator('#scrollkit-player .up-next')).toBeVisible();
  const autoplay = player().locator('.up-next [data-action="auto-next"]');
  await autoplay.click();
  await expect(autoplay).toHaveAttribute('aria-pressed', 'true');
  expect(await page.evaluate(() => localStorage.getItem('scrollkit:auto-next'))).toBe('true');
  await autoplay.click();
  expect(await page.evaluate(() => localStorage.getItem('scrollkit:auto-next'))).toBe('false');
  // Cinema mode gives the stage the full width and is remembered.
  const width = (await player().locator('#video-stage').boundingBox())?.width ?? 0;
  await page.keyboard.press('c');
  await expect(player()).toHaveAttribute('data-cinema', '');
  // Ambient light: the colors of the playing video light the bars and the page around the stage.
  await expect(player()).toHaveAttribute('data-ambient', '');
  await expect(player().locator('.ambient')).toHaveCSS('opacity', '1');
  await expect(player().locator('.side')).toBeHidden();
  expect((await player().locator('#video-stage').boundingBox())?.width ?? 0).toBeGreaterThan(width);
  expect(await page.evaluate(() => localStorage.getItem('scrollkit:cinema'))).toBe('true');
  // The column is hidden: the settings menu repeats Autoplay, with the same state.
  await player().locator('[data-menu="appearance"]').click();
  const repeated = player().locator('#menu-appearance [data-action="auto-next"]');
  await expect(repeated).toBeVisible();
  await repeated.click();
  await expect(autoplay).toHaveAttribute('aria-pressed', 'true');
  await expect(repeated).toHaveAttribute('aria-pressed', 'true');
  await repeated.click();
  await expect(autoplay).toHaveAttribute('aria-pressed', 'false');
  await page.keyboard.press('Escape');
  await page.keyboard.press('c');
  await expect(player().locator('#menu-appearance [data-action="auto-next"]')).toBeHidden();
  await expect(player()).not.toHaveAttribute('data-cinema', '');
  await expect(player()).not.toHaveAttribute('data-ambient', '');
  // The replies tab opens the conversation again for the next scenarios.
  await page.locator('#scrollkit-player .panel-tab[data-action="replies"]').click();
});

test('replies show where accounts are based and avatars open a profile card', async () => {
  const replies = player().locator('.reply-list > li');
  await expect(replies.first()).toBeVisible();
  // "About this account" is read for the replies on screen, once per account.
  const japan = replies.filter({ hasText: 'A fixture reply' }).locator('.account-origin');
  await expect(japan).toHaveText('Japan');
  await expect(japan).toHaveAttribute('title', 'Account based in Japan');
  const french = replies.filter({ hasText: 'Une autre réponse de test' });
  const doubtful = french.locator('.account-origin');
  await expect(doubtful).toHaveText('North America');
  await expect(doubtful).toHaveAttribute('data-accurate', 'false');
  // X's check marks, in its current format: gold for organizations.
  await expect(french.locator('.verified-mark')).toHaveAttribute('data-kind', 'business');
  await expect(french.locator('.verified-mark')).toHaveAttribute('title', 'Verified organization');
  await expect(replies.first().locator('.verified-mark')).toHaveCount(0);
  // Text in another language than the player's offers the browser's translator, when the browser has one.
  const translator = await page.evaluate(() => 'Translator' in globalThis);
  const frenchToggle = french.locator('.translate-toggle');
  const englishToggle = replies.first().locator('.translate-toggle');
  if (!translator) {
    await expect(french.locator('.translate')).toHaveCount(0);
  } else {
    // The button shows its whole label, in every language (it once shrank to "Trad…"), and follows the settings.
    const unclipped = (button: typeof frenchToggle) =>
      button.evaluate(element => element.scrollWidth <= element.clientWidth + 1 && element.clientWidth > 40);
    await expect(frenchToggle).toBeVisible();
    await expect(frenchToggle).toHaveText('Translate');
    expect(await unclipped(frenchToggle)).toBe(true);
    await expect(englishToggle).toBeHidden();
    // The translation language is the reader's own (here French), whatever the player's language.
    await page.evaluate(() => localStorage.setItem('scrollkit:translate-to', 'fr'));
    await session.worker.evaluate(() => chrome.storage.local.set({ 'scrollkit-language': 'fr' }));
    await expect(englishToggle).toBeVisible();
    await expect(englishToggle).toHaveText('Traduire');
    expect(await unclipped(englishToggle)).toBe(true);
    await expect(frenchToggle).toBeHidden();
    await page.evaluate(() => localStorage.removeItem('scrollkit:translate-to'));
    await session.worker.evaluate(() => chrome.storage.local.set({ 'scrollkit-language': 'en' }));
    await expect(frenchToggle).toBeVisible();
    await expect(englishToggle).toBeHidden();
  }
  const lookups = site.requests.filter(request => request.name === 'AboutAccountQuery');
  expect(lookups.filter(request => request.url.searchParams.get('variables')?.includes('"replier"'))).toHaveLength(1);

  // Replies can be liked, reposted and bookmarked from the player, like the post.
  const like = replies.first().locator('.reply-action[data-kind="like"]');
  await expect(like).toHaveText('3');
  await like.click();
  await expect(like).toHaveAttribute('aria-pressed', 'true');
  await expect(like).toHaveText('4');
  const replyLike = site.requests.find(request => request.name === 'FavoriteTweet');
  expect(replyLike?.body).toMatchObject({ variables: { tweet_id: '5001' } });
  await expect(replies.first().locator('.reply-action[data-kind="reply"]')).toHaveAttribute(
    'href',
    'https://x.com/intent/post?in_reply_to=5001',
  );

  await replies.first().locator('.avatar-trigger').click();
  const card = player().locator('.profile-card');
  await expect(card).toBeVisible();
  await expect(card.locator('.profile-handle')).toHaveText('@replier');
  await expect(card.locator('.profile-origin')).toHaveText('Based in Japan');
  await expect(card.locator('.profile-following')).toHaveText('300 Following');
  await expect(card.locator('.profile-followers')).toHaveText('45 Followers');
  await expect(card.locator('.profile-open')).toHaveAttribute('href', 'https://x.com/replier');
  await page.keyboard.press('Escape');
  await expect(card).toBeHidden();

  // The post author has a card too, completed by the conversation.
  await player().locator('.post-avatar').click();
  await expect(card).toBeVisible();
  await expect(card.locator('.profile-bio')).toHaveText(/fixture profile/);
  await page.keyboard.press('Escape');
  await expect(card).toBeHidden();
});

test('up next lists the following videos of the feed and plays one', async () => {
  await page.locator('#scrollkit-player .panel-tab[data-action="up-next"]').click();
  const items = player().locator('.up-next-item');
  await expect(items.first()).toBeVisible();
  const first = Number(await activeIndex());
  const target = await items.nth(1).getAttribute('data-value');
  await items.nth(1).click();
  await expect.poll(activeIndex).toBe(String(first + 2));
  expect(await player().locator('.up-next-item').first().getAttribute('data-value')).not.toBe(target);
  // Arrow keys move between tabs without seeking.
  await player().locator('.panel-tab[data-action="up-next"]').focus();
  await page.keyboard.press('ArrowRight');
  await expect(player().locator('.panel-tab[data-action="replies"]')).toHaveAttribute('aria-selected', 'true');
  await expect(player().locator('.thread')).toBeVisible();
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowUp');
  await expect.poll(activeIndex).toBe(String(first));
});

test('the speed flyout holds a temporary rate and returns to the chosen one', async () => {
  await page.locator('#scrollkit-player [data-menu="speed"]').click();
  const hold = page.locator('#scrollkit-player [data-hold-rate="2"]');
  await hold.hover();
  await page.mouse.down();
  await expect.poll(async () => (await videoState()).rate, { timeout: 5000 }).toBe(2);
  await page.mouse.up();
  await expect.poll(async () => (await videoState()).rate, { timeout: 5000 }).toBe(1);
  await page.keyboard.press('Escape');
});

test('replies load from X and post actions update after confirmation', async () => {
  // Replies open with the first video; R closes them until the player closes.
  await expect(page.locator('#scrollkit-player .reply-list li').first()).toBeVisible();
  await expect(page.locator('#scrollkit-player .reply-list')).toContainText(REPLIES[0].text);
  expect(site.requests.some(request => request.name === 'TweetDetail')).toBe(true);
  await page.keyboard.press('r');

  const like = page.locator('#scrollkit-player button[data-action="like"]');
  await expect(like).toHaveAttribute('aria-pressed', 'false');
  await like.click();
  await expect(like).toHaveAttribute('aria-pressed', 'true');
  const mutation = site.requests.findLast(request => request.name === 'FavoriteTweet');
  expect(mutation?.method).toBe('POST');
  expect(mutation?.body).toMatchObject({ variables: { tweet_id: expect.stringMatching(/^\d+$/) } });
  for (const action of ['repost', 'bookmark']) {
    const button = player().locator(`button[data-action="${action}"]`);
    await button.click();
    await expect(button).toHaveAttribute('aria-pressed', 'true');
  }
});

test('the history lists the videos of the session and plays one again', async () => {
  const first = await activeIndex();
  await page.keyboard.press('ArrowDown');
  await expect.poll(activeIndex).not.toBe(first);
  await page.keyboard.press('h');
  const history = page.locator('#scrollkit-player .history');
  await expect(history).toBeVisible();
  await expect(page.locator('#scrollkit-player .panel-tab[data-action="history"]')).toHaveAttribute('aria-selected', 'true');
  const items = history.locator('.history-item');
  expect(await items.count()).toBeGreaterThanOrEqual(2);
  await expect(items.first()).toHaveAttribute('aria-current', 'true');
  await expect(items.first().locator('time')).toHaveAttribute('datetime', /^\d{4}-\d{2}-\d{2}T/);
  const thumbnail = await items.first().locator('.history-thumb').boundingBox();
  expect(thumbnail?.width).toBe(thumbnail?.height);
  for (const action of ['like', 'repost', 'bookmark']) {
    await expect(items.nth(1).locator(`.history-action[data-kind="${action}"]`)).toBeVisible();
  }
  await items.nth(1).click();
  await expect.poll(activeIndex).toBe(first);
  await expect(items.first()).toHaveAttribute('aria-current', 'true');
  // Replies and history share the column: opening one closes the other.
  await page.keyboard.press('r');
  await expect(history).toBeHidden();
  await expect(page.locator('#scrollkit-player .thread')).toBeVisible();
  await page.keyboard.press('r');
  await expect(page.locator('#scrollkit-player .thread')).toBeHidden();
});

test('the random feed button starts a shuffled feed from the player, like the phone remote', async () => {
  const shuffle = player().locator('.top [data-action="shuffle"]');
  await expect(shuffle).toBeVisible();
  await expect(shuffle).toHaveAttribute('aria-label', 'Start a random feed');
  await shuffle.click();
  await page.locator('#scrollkit-player .panel-tab[data-action="up-next"]').click();
  await expect(player().locator('.up-next-origin')).toHaveText('Random feed · X');
  await expect.poll(() => player().locator('.post .author').textContent()).toMatch(new RegExp(ALL_NAMES.join('|')));
  await expect(activeVideo()).toBeAttached();
});

test('closing returns focus to the launcher and pauses nothing on the page afterwards', async () => {
  await page.keyboard.press('Escape');
  await expect(player()).toBeHidden();
  await expect(page.locator('#scrollkit-launcher')).toBeFocused();
  expect(await page.locator('#scrollkit-player video').count()).toBe(0);
});

test('the button on a native video starts the player on that exact video', async () => {
  const target = HOME_TWEETS[2];
  const button = page.locator(`article:has(a[href="/${target.handle}/status/${target.id}"]) .scrollkit-on-video`);
  await expect(button).toBeAttached();
  await button.click({ force: true });
  await expect(player()).toBeVisible();
  await expect(page.locator('#scrollkit-player .post .author')).toHaveText(target.name);
  await expect(activeVideo()).toHaveAttribute('src', new RegExp(`/ext_tw_video/${target.id}/`));
  await closePlayer();
});

test('the watch history skips videos already seen in a new Home session', async () => {
  const stored = await page.evaluate(
    () => JSON.parse(localStorage.getItem('scrollkit:watched:777') ?? '[]') as [string, number][],
  );
  const watched = new Set(stored.flatMap(([alias]) => alias.match(/^media:ext_tw_video:(\d+)$/)?.[1] ?? []));
  expect(watched.size).toBeGreaterThan(0);
  await page.locator('#scrollkit-launcher').click();
  const caughtUp = page.locator('#scrollkit-player .empty:not([hidden]) [role="status"]', {
    hasText: 'You’re caught up for now.',
  });
  await expect(activeVideo().or(caughtUp)).toBeAttached();
  if (await activeVideo().count()) {
    const id = (await activeVideo().getAttribute('src'))?.match(/ext_tw_video\/(\d+)\//)?.[1];
    expect(watched.has(id ?? '')).toBe(false);
  }
  await closePlayer();
});

test('opening and closing repeatedly keeps at most five mounted videos and no leftovers', async () => {
  const button = page.locator('.scrollkit-on-video').first();
  for (let round = 0; round < 6; round++) {
    await button.click({ force: true });
    await expect(activeVideo()).toBeAttached();
    expect(await page.locator('#scrollkit-player video').count()).toBeLessThanOrEqual(5);
    await closePlayer();
  }
  expect(await page.locator('#scrollkit-player video').count()).toBe(0);
  expect(await page.locator('#scrollkit-launcher').count()).toBe(1);
});

test('SPA navigation keeps one launcher and the player works on the new route', async () => {
  await page.locator('a[data-spa]').click();
  await expect(page).toHaveURL(/\/explore$/);
  expect(await page.locator('#scrollkit-launcher').count()).toBe(1);
  await page.locator('.scrollkit-on-video').first().click({ force: true });
  await expect(player()).toBeVisible();
  await expect(activeVideo()).toBeAttached();
  await closePlayer();
});
