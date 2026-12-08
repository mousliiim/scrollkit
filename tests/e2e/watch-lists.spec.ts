/**
 * Video rows of "Up next" and "History": durations sent by X, the keyboard focus while videos change, the row menu
 * (keyboard, real post actions, links) and the history (removal, videos of an earlier feed).
 */
import { expect, type Page, test } from '@playwright/test';
import { type ExtensionSession, launchExtension } from './support/extension';
import { installXSite, type Tweet, type XSite } from './support/x-site';

test.describe.configure({ mode: 'serial' });

/** Every other video has a duration; GIF-like posts have none. Every test opens a new Home session. */
const HOME: Tweet[] = Array.from({ length: 40 }, (_, index) => ({
  id: String(9100 + index),
  handle: `maker_${index}`,
  name: `Maker ${index}`,
  text: `List fixture ${index}`,
  likes: index,
  clip: index % 3,
  ...(index % 2 === 0 && { duration: 42_000 + index * 60_000 }),
}));

let session: ExtensionSession;
let site: XSite;

test.beforeAll(async () => {
  session = await launchExtension();
  site = await installXSite(session.context, { home: HOME, mixer: [], replies: [] });
});

test.afterAll(async () => {
  await session?.close();
});

const inPlayer = (page: Page, selector: string) => page.locator(`#scrollkit-player ${selector}`);
const activeIndex = (page: Page) => inPlayer(page, '.frame.is-active').getAttribute('data-index');
/** Class names of the element focused inside the player. */
const focused = (page: Page) =>
  page.evaluate(() => {
    const inner = document.querySelector('#scrollkit-player')?.shadowRoot?.activeElement;
    return { className: inner?.className ?? '', key: inner?.closest<HTMLElement>('.media-row')?.dataset.key ?? '' };
  });

async function openPlayer(width = 1280, height = 800): Promise<Page> {
  const page = await session.context.newPage();
  await page.setViewportSize({ width, height });
  await page.goto('https://x.com/home');
  await page.locator('#scrollkit-launcher').click();
  await expect
    .poll(() => inPlayer(page, '.frame.is-active video').evaluate((video: HTMLVideoElement) => video.currentTime), {
      timeout: 15_000,
    })
    .toBeGreaterThan(0.1);
  await inPlayer(page, '.panel-tab[data-action="up-next"]').click();
  await expect(inPlayer(page, '.up-next .media-row').nth(2)).toBeVisible();
  return page;
}

test('up next shows the durations X sent and keeps the keyboard focus while videos change', async () => {
  const page = await openPlayer();
  const rows = inPlayer(page, '.up-next .media-row');
  // A duration only where X sent one: the active video is the first of the feed, so the next rows alternate.
  const badges = await rows.evaluateAll(items => items.map(item => item.querySelector('.media-duration')?.textContent ?? ''));
  expect(badges.filter(Boolean).length).toBeGreaterThan(0);
  expect(badges.some(badge => !badge)).toBe(true);
  for (const badge of badges.filter(Boolean)) expect(badge).toMatch(/^\d{1,2}:\d{2}$/);

  // Arrows move between rows without changing the video.
  const first = await activeIndex(page);
  await rows.first().locator('.media-main').focus();
  await page.keyboard.press('ArrowDown');
  expect((await focused(page)).key).toBe(await rows.nth(1).getAttribute('data-key'));
  expect(await activeIndex(page)).toBe(first);

  // Playing a row removes it from "Up next": the focus moves to the row now at its place, not to the page.
  await page.keyboard.press('Enter');
  await expect.poll(() => activeIndex(page)).toBe(String(Number(first) + 2));
  await expect.poll(async () => (await focused(page)).className).toContain('media-main');
  await page.close();
});

test('the row menu opens from the keyboard, offers real actions and gives the focus back', async () => {
  const page = await openPlayer();
  const row = inPlayer(page, '.up-next .media-row').first();
  const key = await row.getAttribute('data-key');
  const more = row.locator('.media-more');
  await more.focus();
  await page.keyboard.press('Enter');
  const menu = inPlayer(page, '#menu-media');
  await expect(menu).toBeVisible();
  await expect(more).toHaveAttribute('aria-expanded', 'true');
  const items = menu.locator('[role="menuitem"]');
  const labels = async () => (await items.locator('span').allTextContents()).map(label => label.trim());
  expect(await labels()).toEqual(['Like', 'Bookmark', 'Copy link', 'Open on X', expect.stringMatching(/^View @maker_\d+$/)]);
  // Links lead to the post and the author on X.
  const handle = (await labels())[4]?.replace('View @', '');
  await expect(items.nth(3)).toHaveAttribute('href', /^https:\/\/x\.com\/i\/status\/91\d\d$/);
  await expect(items.nth(4)).toHaveAttribute('href', `https://x.com/${handle}`);
  // Up, down, Home and End move inside the menu; Escape closes it on its button.
  await expect(items.first()).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(items.nth(1)).toBeFocused();
  await page.keyboard.press('End');
  await expect(items.last()).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(items.first()).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await expect(more).toBeFocused();

  // Like from the menu: X is asked once, the row then shows the reader's like.
  const likes = () => site.requests.filter(request => request.name === 'FavoriteTweet').length;
  const before = likes();
  await row.click({ button: 'right' });
  await expect(menu).toBeVisible();
  await items.first().click();
  await expect(menu).toBeHidden();
  await expect.poll(likes).toBe(before + 1);
  await expect(inPlayer(page, `.media-row[data-key="${key}"] .media-state[data-kind="like"]`)).toBeVisible();
  await row.click({ button: 'right' });
  await expect(items.first().locator('span')).toHaveText('Unlike');
  await page.keyboard.press('Escape');
  await page.close();
});

test('the history removes a video and plays one of an earlier feed again', async () => {
  const page = await openPlayer();
  for (let step = 0; step < 2; step++) {
    const index = await activeIndex(page);
    await page.keyboard.press('ArrowDown');
    await expect.poll(() => activeIndex(page)).not.toBe(index);
  }
  await page.keyboard.press('h');
  const rows = inPlayer(page, '.history .media-row');
  await expect(rows).toHaveCount(3);
  await expect(rows.first().locator('.media-main')).toHaveAttribute('aria-current', 'true');
  // The thumbnail keeps the 16:9 frame of the other lists.
  const thumb = await rows.first().locator('.media-thumb').boundingBox();
  expect(Math.abs((thumb?.width ?? 0) / (thumb?.height ?? 1) - 16 / 9)).toBeLessThan(0.05);

  const removed = await rows.nth(2).getAttribute('data-key');
  await rows.nth(2).hover();
  await rows.nth(2).locator('.media-more').click();
  await inPlayer(page, '#menu-media [data-action="history-remove"]').click();
  await expect(rows).toHaveCount(2);
  await expect(inPlayer(page, `.history .media-row[data-key="${removed}"]`)).toHaveCount(0);

  // A random feed skips the videos already watched: the history keeps them, marked as from an earlier feed.
  await inPlayer(page, '.top [data-action="shuffle"]').click();
  const earlier = inPlayer(page, '.history .media-row[data-state="elsewhere"]').first();
  await expect(earlier).toBeVisible({ timeout: 15_000 });
  await expect(earlier).toContainText('Earlier feed');
  const key = await earlier.getAttribute('data-key');
  const author = await earlier.locator('.media-author').textContent();
  await earlier.locator('.media-main').click();
  await expect(inPlayer(page, '.post .author')).toHaveText(author ?? '');
  await expect(inPlayer(page, '.history .media-row').first()).toHaveAttribute('data-key', key ?? '');
  await expect(inPlayer(page, '.history .media-row').first()).toHaveAttribute('data-state', 'current');
  await expect(inPlayer(page, '.up-next-origin')).toHaveText('Related videos · X');
  await page.close();
});
