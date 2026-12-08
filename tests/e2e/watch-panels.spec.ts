/**
 * Watch page additions: the header search (recent searches, the background search tab that closes on its own), the
 * description panel, ambient light outside cinema, the X feed panel and its post view, thumbnail previews and the
 * loading skeletons.
 */
import { expect, type Page, test } from '@playwright/test';
import { type ExtensionSession, launchExtension } from './support/extension';
import { HOME_TWEETS, installXSite, REPLIES, SEARCH_TWEETS, type Tweet, type XSite } from './support/x-site';

test.describe.configure({ mode: 'serial' });

const LONG_TEXT = `${'A long description that does not fit in two lines under the video. '.repeat(8)}#landscape`;
/** The first post has a long description, the second one is written in French. */
const HOME: Tweet[] = HOME_TWEETS.map((tweet, index) =>
  index === 0
    ? { ...tweet, text: LONG_TEXT }
    : index === 1
      ? { ...tweet, text: 'Une vidéo tournée au bord de la mer ce matin.', lang: 'fr' }
      : tweet,
);

let session: ExtensionSession;
let site: XSite;
let page: Page;

const player = () => page.locator('#scrollkit-player');
const inPlayer = (selector: string) => page.locator(`#scrollkit-player ${selector}`);

/** Delays an X operation for every page of the browser (the search runs in its own tab). */
async function slow(operation: string, ms: number): Promise<() => Promise<void>> {
  const pattern = new RegExp(`/i/api/graphql/[\\w-]+/${operation}\\b`);
  const handler = async (route: import('@playwright/test').Route) => {
    await new Promise(resolve => setTimeout(resolve, ms));
    await route.fallback().catch(() => {});
  };
  await session.context.route(pattern, handler);
  return () => session.context.unroute(pattern, handler);
}

test.beforeAll(async () => {
  session = await launchExtension();
  site = await installXSite(session.context, { home: HOME, replies: REPLIES, search: SEARCH_TWEETS });
  page = await session.context.newPage();
  await page.goto('https://x.com/home');
  await page.locator('#scrollkit-launcher').click();
  await expect
    .poll(() => inPlayer('.frame.is-active video').evaluate((video: HTMLVideoElement) => video.currentTime), {
      timeout: 15_000,
    })
    .toBeGreaterThan(0.1);
});

test.afterAll(async () => {
  await session?.close();
});

test('the header has a back arrow, the logo and a search field focused with /', async () => {
  await expect(inPlayer('.top .back')).toHaveAttribute('aria-label', 'Back to feed (Esc)');
  await expect(inPlayer('.brand-name')).toHaveText('ScrollKit');
  await inPlayer('.stage').focus();
  await page.keyboard.press('/');
  await expect(inPlayer('.search-input')).toBeFocused();
  // The submit button appears once there is text; Escape leaves the field without closing the player.
  await expect(inPlayer('.search-submit')).toBeHidden();
  await page.keyboard.type('waves');
  await expect(inPlayer('.search-submit')).toBeVisible();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await expect(player()).toBeVisible();
});

test('a search plays X results as a new feed, then the background search tab closes', async () => {
  const restore = await slow('SearchTimeline', 1500);
  const input = inPlayer('.search-input');
  await input.fill('waves');
  await input.press('Enter');
  // While X answers, the stage, its bar and the post row show their skeleton, and Up next placeholder rows.
  await expect(player()).toHaveAttribute('data-pending', '');
  await expect(inPlayer('.stage-skeleton')).toBeVisible();
  await expect(inPlayer('.post-skeleton')).toBeVisible();
  await expect(inPlayer('.up-next .media-row.is-placeholder').first()).toBeVisible();
  await expect(player()).not.toHaveAttribute('data-pending', '', { timeout: 20_000 });
  await restore();
  await inPlayer('.panel-tab[data-action="up-next"]').click();
  await expect(inPlayer('.up-next-origin')).toHaveText('Search “waves” · X');
  await expect(inPlayer('.post .author')).toHaveText(new RegExp(SEARCH_TWEETS.map(tweet => tweet.name).join('|')));
  // The search tab reads its pages ahead, then closes: no X search tab is left next to the reader's.
  await expect
    .poll(() => session.context.pages().filter(tab => tab.url().startsWith('https://x.com/search')).length, {
      timeout: 15_000,
    })
    .toBe(0);
  // The topic becomes a recent search, offered when the field is focused again.
  await input.fill('');
  await input.focus();
  await expect(inPlayer('.search-option')).toHaveText(['waves']);
  await page.keyboard.press('Escape');
  expect(await page.evaluate(() => localStorage.getItem('scrollkit:searches'))).toBe('["waves"]');
  await inPlayer('.stage').focus();
});

test('Show more opens the description panel without resizing the video', async () => {
  // Back to Home, where the first post has a long description.
  await page.keyboard.press('Escape');
  await expect(player()).toBeHidden();
  await page.locator('.scrollkit-on-video').first().click({ force: true });
  await expect(player()).toBeVisible();
  const more = inPlayer('.caption-more');
  await expect(more).toBeVisible();
  const before = await inPlayer('#video-stage').boundingBox();
  await more.click();
  const sheet = inPlayer('.description-sheet');
  await expect(sheet).toBeVisible();
  await expect(sheet.locator('.description-text')).toContainText('#landscape');
  await expect(more).toHaveAttribute('aria-expanded', 'true');
  expect(await inPlayer('#video-stage').boundingBox()).toEqual(before);
  // The panel lies over the side column (once it has slid in).
  const side = await inPlayer('.side').boundingBox();
  await expect.poll(async () => Math.abs(((await sheet.boundingBox())?.x ?? 0) - (side?.x ?? 0))).toBeLessThan(2);
  await page.keyboard.press('Escape');
  await expect(sheet).toBeHidden();
  await expect(player()).toBeVisible();
  await expect(more).toHaveAttribute('aria-expanded', 'false');
});

test('ambient light can light the bars beside the video outside cinema', async () => {
  await inPlayer('[data-menu="appearance"]').click();
  const toggle = inPlayer('[data-action="ambient"]');
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  await expect(player()).toHaveAttribute('data-ambient-light', '');
  expect(await page.evaluate(() => localStorage.getItem('scrollkit:ambient'))).toBe('true');
  await toggle.click();
  await expect(player()).not.toHaveAttribute('data-ambient-light', '');
  await page.keyboard.press('Escape');
});

test('the X feed panel shows the home timeline, plays a video and opens a post with its replies', async () => {
  await inPlayer('.stage').focus();
  await page.keyboard.press('x');
  const feed = inPlayer('.x-feed');
  await expect(feed).toBeVisible();
  await expect(inPlayer('.panel-tab[data-action="x-feed"]')).toHaveAttribute('aria-selected', 'true');
  const posts = feed.locator('.feed-list:not(.feed-thread-list) > .feed-post:not(.is-placeholder)');
  await expect(posts).toHaveCount(HOME.length);
  await expect(posts.nth(1).locator('.feed-text')).toHaveText(/Une vidéo tournée/);
  // Text in another language offers the browser's translator, when the browser has one.
  if (await page.evaluate(() => 'Translator' in globalThis)) {
    await expect(posts.nth(1).locator('.translate-toggle')).toBeVisible();
    await expect(posts.nth(2).locator('.translate-toggle')).toBeHidden();
  }
  // A video of the feed plays in the player, the panel stays.
  await posts.nth(2).locator('[data-action="feed-play"]').first().click();
  await expect(inPlayer('.post .author')).toHaveText(HOME[2]?.name ?? '');
  await expect(feed).toBeVisible();
  // The bubble opens the post with its replies; Escape goes back to the feed.
  await posts.nth(1).locator('[data-action="feed-thread"]').click();
  await expect(feed).toHaveAttribute('data-thread', '');
  const thread = feed.locator('.feed-thread-list');
  await expect(thread.locator('.feed-post.is-focus .feed-text')).toHaveText(/Une vidéo tournée/);
  await expect(thread.locator('.feed-post[data-nested], .feed-post:not(.is-focus)').first()).toBeVisible();
  await expect(thread).toContainText(REPLIES[0]?.text ?? '');
  await expect(inPlayer('.feed-thread-back')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(feed).not.toHaveAttribute('data-thread', '');
  await expect(posts.first()).toBeVisible();
  expect(site.requests.some(request => request.name === 'TweetDetail')).toBe(true);
});

test('replies show placeholder rows while they load', async () => {
  const restore = await slow('TweetDetail', 1500);
  await inPlayer('.stage').focus();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('r');
  await expect(inPlayer('.reply-skeleton .reply-skeleton-row')).toHaveCount(6);
  await expect(inPlayer('.thread .thread-status')).toHaveClass(/visually-hidden/);
  await expect(inPlayer('.reply-list li').first()).toBeVisible({ timeout: 15_000 });
  await expect(inPlayer('.reply-skeleton')).toBeHidden();
  await restore();
});

test('resting the mouse on an Up next thumbnail previews the video', async () => {
  await inPlayer('.panel-tab[data-action="up-next"]').click();
  const thumb = inPlayer('.up-next .media-row:not(.is-placeholder) .media-thumb').first();
  await thumb.hover();
  await expect(thumb).toHaveAttribute('data-previewing', '', { timeout: 5000 });
  await page.mouse.move(1, 1);
  await expect(thumb).not.toHaveAttribute('data-previewing', '');
});

test('the reader’s own fullscreen keeps the picture clear of the post card', async () => {
  await inPlayer('.stage').focus();
  await page.keyboard.press('f');
  await expect.poll(() => page.evaluate(() => Boolean(document.fullscreenElement))).toBe(true);
  await expect(inPlayer('[data-action="fullscreen-comments"]')).toBeVisible();
  await expect(inPlayer('.fullscreen-post-caption')).toBeHidden();
  await page.keyboard.press('f');
  await expect.poll(() => page.evaluate(() => Boolean(document.fullscreenElement))).toBe(false);
});
