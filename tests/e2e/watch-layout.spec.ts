/**
 * Watch layout regressions: the replies panel among the other panels of the column, keyboard focus around the
 * collapsible panel area, and the transport row at narrow stage widths.
 */
import { expect, type Page, test } from '@playwright/test';
import { type ExtensionSession, launchExtension } from './support/extension';
import { installXSite, type Reply, type Tweet, type XSite } from './support/x-site';

test.describe.configure({ mode: 'serial' });

/** Enough replies to overflow the list at any window size. */
const MANY_REPLIES: Reply[] = Array.from({ length: 24 }, (_, index) => ({
  id: String(6000 + index),
  handle: `viewer_${index}`,
  name: `Viewer ${index}`,
  text: `Reply number ${index} with enough words to take two lines in the side column of the player.`,
}));
/** Every test opens a new Home session, which skips the videos already seen: the feed has plenty. */
const HOME: Tweet[] = Array.from({ length: 48 }, (_, index) => ({
  id: String(8000 + index),
  handle: `creator_${index}`,
  name: `Creator ${index}`,
  // Long enough to be clamped, with links before and after the visible lines.
  text: `Fixture video ${index} with @tidelab, then a long description that keeps going well past the two visible lines of the post under the video, so that the player clamps it and offers to show more, whatever the font of the machine that runs the test, even a narrow one that fits more words on each line. It ends with a link https://example.com/notes/${index} and #fixtures.`,
  likes: index,
  replies: MANY_REPLIES.length,
  clip: index % 3,
}));
/** Mutable: the site reads it at each request. */
const replies: Reply[] = [...MANY_REPLIES];

let session: ExtensionSession;
let site: XSite;

test.beforeAll(async () => {
  session = await launchExtension();
  site = await installXSite(session.context, { home: HOME, mixer: [], replies });
});

test.afterAll(async () => {
  await session?.close();
});

const inPlayer = (page: Page, selector: string) => page.locator(`#scrollkit-player ${selector}`);

async function openPlayer(width: number, height: number): Promise<Page> {
  const page = await session.context.newPage();
  await page.setViewportSize({ width, height });
  await page.goto('https://x.com/home');
  await page.locator('#scrollkit-launcher').click();
  await expect(inPlayer(page, '.frame.is-active video')).toBeAttached();
  await expect
    .poll(() => inPlayer(page, '.frame.is-active video').evaluate((video: HTMLVideoElement) => video.currentTime), {
      timeout: 15_000,
    })
    .toBeGreaterThan(0.1);
  return page;
}

/** `scrollTop` of the scroll area of a panel of the side column. */
const scrollTop = (page: Page, panel: string) =>
  inPlayer(page, `${panel} .thread-scroll`).evaluate(element => Math.round(element.scrollTop));

/** Where the focus is from the page's point of view, and inside the player. */
const focusInside = (page: Page) =>
  page.evaluate(() => {
    const host = document.querySelector('#scrollkit-player');
    const inner = host?.shadowRoot?.activeElement;
    return {
      inPlayer: document.activeElement === host,
      label: inner?.getAttribute('aria-label') ?? inner?.className ?? '',
    };
  });

test('the replies panel auto-scrolls its own list, pauses after a manual scroll and shows its own status', async () => {
  const page = await openPlayer(1280, 720);
  const thread = inPlayer(page, '#thread');
  await expect(thread).toBeVisible();
  await expect(thread.locator('.reply-list li')).toHaveCount(MANY_REPLIES.length);
  const auto = thread.locator('[data-action="auto"]');
  if ((await auto.getAttribute('aria-pressed')) !== 'true') await auto.click();
  await expect(auto).toHaveAttribute('aria-pressed', 'true');

  // The visible list moves while the video plays; the hidden "Up next" list does not.
  await expect.poll(() => scrollTop(page, '#thread'), { timeout: 8000 }).toBeGreaterThan(20);
  expect(await scrollTop(page, '#up-next')).toBe(0);

  // Where accounts are based: only the first replies are looked up on their own; auto-scroll asks X for no more.
  const lookedUp = () =>
    site.requests
      .filter(request => request.name === 'AboutAccountQuery')
      .map(request => JSON.parse(request.url.searchParams.get('variables') ?? '{}').screenName)
      .filter(name => String(name).startsWith('viewer_'));
  await expect.poll(() => lookedUp().length).toBeGreaterThan(0);
  await page.waitForTimeout(1500);
  expect(new Set(lookedUp()).size).toBeLessThanOrEqual(6);
  expect(lookedUp()).not.toContain('viewer_20');
  // A reply the pointer rests on is looked up.
  await thread.locator('.reply-list li').nth(20).hover();
  await page.mouse.move(5, 5, { steps: 1 });
  await thread.locator('.reply-list li').nth(20).hover();
  await expect.poll(() => lookedUp()).toContain('viewer_20');

  // A wheel turn over the list pauses auto-scroll for a few seconds, then it resumes.
  await thread.locator('.reply-list li').first().hover();
  await page.mouse.wheel(0, 120);
  await page.waitForTimeout(400);
  const paused = await scrollTop(page, '#thread');
  await page.waitForTimeout(1500);
  expect(Math.abs((await scrollTop(page, '#thread')) - paused)).toBeLessThanOrEqual(1);
  await expect.poll(() => scrollTop(page, '#thread'), { timeout: 10_000 }).toBeGreaterThan(paused + 10);

  // A post without replies: the message is written in the replies panel, the "Up next" status is untouched.
  replies.length = 0;
  const upNextStatus = await inPlayer(page, '#up-next .thread-status').textContent();
  await expect(async () => {
    await page.keyboard.press('Escape');
    await expect(inPlayer(page, '')).toBeHidden({ timeout: 500 });
  }).toPass();
  await page.locator('#scrollkit-launcher').click();
  await expect(thread.locator('.thread-status')).toHaveText('No replies to show.');
  await expect(thread.locator('.thread-status')).toBeVisible();
  await expect(inPlayer(page, '#up-next .thread-status')).toHaveText(upNextStatus ?? '');
  replies.push(...MANY_REPLIES);
  await page.close();
});

test('the focus stays in the player when the narrow panel area collapses', async () => {
  const page = await openPlayer(600, 800);
  await inPlayer(page, '.panel-tab[data-action="up-next"]').click();
  await expect(inPlayer(page, '#up-next')).toBeVisible();
  // The chevron disappears with the panel: the focus moves to the tab that opens it again.
  await inPlayer(page, '[data-action="collapse-panel"]').click();
  await expect(inPlayer(page, '#up-next')).toBeHidden();
  expect(await focusInside(page)).toEqual({ inPlayer: true, label: 'Up next' });
  // Collapsed: no tab reads as selected.
  for (const name of ['up-next', 'replies', 'history']) {
    await expect(inPlayer(page, `.panel-tab[data-action="${name}"]`)).toHaveAttribute('aria-selected', 'false');
  }

  // Tab and Shift+Tab cycle inside the dialog from the last tab, the native end of the sequence.
  const seen = new Set<string>();
  for (const key of ['Tab', 'Shift+Tab']) {
    await inPlayer(page, '.panel-tab[data-action="up-next"]').focus();
    for (let step = 0; step < 30; step++) {
      await page.keyboard.press(key);
      const focus = await focusInside(page);
      expect(focus.inPlayer, `${key} #${step + 1} left the player (${focus.label})`).toBe(true);
      seen.add(focus.label);
    }
  }
  expect(seen.has('Back to feed (Esc)')).toBe(true);

  // Opened again, the panel is the next stop after its tab.
  await inPlayer(page, '.panel-tab[data-action="up-next"]').click();
  await expect(inPlayer(page, '.panel-tab[data-action="up-next"]')).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Tab');
  expect((await focusInside(page)).label).toBe('Hide panel');
  await page.close();
});

/** Every shown control of the transport row lies inside the stage. */
async function transportOverflow(page: Page) {
  return page.evaluate(() => {
    const shadow = document.querySelector('#scrollkit-player')?.shadowRoot;
    const stage = shadow?.querySelector('.stage')?.getBoundingClientRect();
    if (!shadow || !stage) return ['no stage'];
    const problems: string[] = [];
    for (const element of shadow.querySelectorAll<HTMLElement>('.control-row > :not(.control-spacer)')) {
      if (!element.checkVisibility()) continue;
      const box = element.getBoundingClientRect();
      const name = element.getAttribute('aria-label') ?? element.className;
      if (box.left < stage.left - 0.5 || box.right > stage.right + 0.5) {
        problems.push(
          `${name}: ${Math.round(box.left - stage.left)}–${Math.round(box.right - stage.left)} of ${Math.round(stage.width)}`,
        );
      }
      const glyph = element.matches('button') ? element.querySelector('svg, span') : element;
      if (glyph && !glyph.checkVisibility()) problems.push(`${name}: no visible icon or text`);
    }
    return problems;
  });
}

for (const [width, height, layout] of [
  [320, 700, 'stacked'],
  [375, 760, 'stacked'],
  [480, 800, 'stacked'],
  [700, 450, 'side by side (horizontal mini player)'],
  [860, 450, 'side by side with full-size buttons'],
  [960, 700, 'wide with the column'],
] as const) {
  test(`the transport keeps every control inside the stage at ${width}×${height}, ${layout}`, async () => {
    const page = await openPlayer(width, height);
    const volume = inPlayer(page, '.sound [data-action="volume"]');
    expect(await transportOverflow(page)).toEqual([]);
    // Hovering or focusing the mute button opens the volume slider beside it.
    await volume.hover();
    await expect(inPlayer(page, '.volume')).toHaveCSS('opacity', '1');
    expect(await transportOverflow(page)).toEqual([]);
    await page.mouse.move(0, 0);
    await volume.focus();
    await expect(inPlayer(page, '.volume')).toHaveCSS('opacity', '1');
    expect(await transportOverflow(page)).toEqual([]);
    await page.close();
  });
}

test('a random feed started from the history keeps it on screen, and H then toggles it at once', async () => {
  const page = await openPlayer(1280, 720);
  await page.keyboard.press('h');
  await expect(inPlayer(page, '#history')).toBeVisible();
  const requests = site.requests.length;
  await inPlayer(page, '.top [data-action="shuffle"]').click();
  await expect.poll(() => site.requests.length).toBeGreaterThan(requests);
  // A new feed inside the open player keeps the panel the reader is on (replies open only with the player).
  await expect(inPlayer(page, '.frame.is-active video')).toBeAttached();
  await expect(inPlayer(page, '#history')).toBeVisible();
  await expect(inPlayer(page, '#thread')).toBeHidden();
  await page.keyboard.press('h');
  await expect(inPlayer(page, '#history')).toBeHidden();
  await expect(inPlayer(page, '#up-next')).toBeVisible();
  await page.keyboard.press('h');
  await expect(inPlayer(page, '#history')).toBeVisible();
  await expect(inPlayer(page, '.panel-tab[data-action="history"]')).toHaveAttribute('aria-selected', 'true');
  // R closes the history the same way.
  await page.keyboard.press('r');
  await expect(inPlayer(page, '#history')).toBeHidden();
  await expect(inPlayer(page, '#thread')).toBeVisible();
  await page.close();
});

test('tabs keep their name, and links of a clamped post only join the Tab sequence once it is expanded', async () => {
  const page = await openPlayer(1280, 720);
  const replies = inPlayer(page, '.panel-tab[data-action="replies"]');
  await expect(replies).toHaveAttribute('aria-selected', 'true');
  await expect(replies).toHaveAttribute('aria-label', `Replies (R) · ${MANY_REPLIES.length}`);
  await inPlayer(page, '.panel-tab[data-action="up-next"]').click();
  await expect(replies).toHaveAttribute('aria-label', `Replies (R) · ${MANY_REPLIES.length}`);

  const more = inPlayer(page, '.caption-more');
  const links = inPlayer(page, '.caption a');
  await expect(more).toBeVisible();
  expect(await links.count()).toBe(3);
  await expect(links.last()).toHaveAttribute('tabindex', '-1');
  // From "Show more", Shift+Tab goes back to the transport, not into the hidden end of the text.
  await more.focus();
  await page.keyboard.press('Shift+Tab');
  expect(await inPlayer(page, '.caption').evaluate(element => element.scrollTop)).toBe(0);
  expect(
    await page.evaluate(() => document.querySelector('#scrollkit-player')?.shadowRoot?.activeElement?.closest('.caption')),
  ).toBeNull();
  await more.click();
  await expect(more).toHaveAttribute('aria-expanded', 'true');
  await expect(links.last()).toHaveAttribute('tabindex', '0');
  await page.close();
});
