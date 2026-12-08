/**
 * Player tools: Smart Zoom (double right-click, wheel, drag, reset), the video's context menu, drawing on the picture
 * and the capture workshop (copy and download from a CORS decode of the source).
 */
import { expect, type Page, test } from '@playwright/test';
import { type ExtensionSession, launchExtension } from './support/extension';
import { HOME_TWEETS, installXSite } from './support/x-site';

test.describe.configure({ mode: 'serial' });

let session: ExtensionSession;
let page: Page;

const player = () => page.locator('#scrollkit-player');
const inPlayer = (selector: string) => page.locator(`#scrollkit-player ${selector}`);
const video = () => inPlayer('.frame.is-active video');

test.beforeAll(async () => {
  session = await launchExtension();
  await session.context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: 'https://x.com' });
  await installXSite(session.context, { home: HOME_TWEETS });
  page = await session.context.newPage();
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('https://x.com/home');
  await page.locator('#scrollkit-launcher').click();
  await expect
    .poll(() => video().evaluate((element: HTMLVideoElement) => element.currentTime), { timeout: 15_000 })
    .toBeGreaterThan(0.1);
  await pause();
});

test.afterAll(async () => {
  await session?.close();
});

async function pause(): Promise<void> {
  await video().evaluate((element: HTMLVideoElement) => {
    element.pause();
    element.currentTime = 0.5;
  });
  await expect.poll(() => video().evaluate((element: HTMLVideoElement) => element.readyState)).toBeGreaterThan(1);
}

/** A window point over the unzoomed picture (fractions of the picture, black bars excluded). */
async function onPicture(u: number, v: number): Promise<{ x: number; y: number }> {
  return video().evaluate(
    (element: HTMLVideoElement, [pu, pv]) => {
      // The frame, not the video: the video's own box grows with the zoom.
      const box = (element.parentElement as HTMLElement).getBoundingClientRect();
      const ratio = Math.min(element.clientWidth / element.videoWidth, element.clientHeight / element.videoHeight);
      const width = element.videoWidth * ratio;
      const height = element.videoHeight * ratio;
      return {
        x: box.left + (element.clientWidth - width) / 2 + width * pu,
        y: box.top + (element.clientHeight - height) / 2 + height * pv,
      };
    },
    [u, v],
  );
}

/** The picture point (fractions) under a window point, read from the transform actually applied to the video. */
async function pictureAt(point: { x: number; y: number }): Promise<{ x: number; y: number; scale: number }> {
  return video().evaluate(
    (element: HTMLVideoElement, [x, y]) => {
      const frame = (element.parentElement as HTMLElement).getBoundingClientRect();
      const transform = getComputedStyle(element).transform;
      const matrix = new DOMMatrix(transform === 'none' ? undefined : transform);
      const localX = (x - frame.left - matrix.e) / matrix.a;
      const localY = (y - frame.top - matrix.f) / matrix.d;
      const ratio = Math.min(element.clientWidth / element.videoWidth, element.clientHeight / element.videoHeight);
      const width = element.videoWidth * ratio;
      const height = element.videoHeight * ratio;
      return {
        x: (localX - (element.clientWidth - width) / 2) / width,
        y: (localY - (element.clientHeight - height) / 2) / height,
        scale: matrix.a,
      };
    },
    [point.x, point.y],
  );
}

async function doubleRightClick(point: { x: number; y: number }): Promise<void> {
  await page.mouse.move(point.x, point.y);
  await page.mouse.click(point.x, point.y, { button: 'right' });
  await page.mouse.click(point.x, point.y, { button: 'right' });
}

/** Waits for the zoom's camera move to settle. */
const settled = () => page.waitForTimeout(450);

test('a double right-click zooms around the pointer without stopping playback', async () => {
  await video().evaluate((element: HTMLVideoElement) => element.play());
  // The fixtures are vertical: on the picture's middle column the framing limits never move the anchor.
  const point = await onPicture(0.5, 0.35);
  const before = await pictureAt(point);
  await doubleRightClick(point);
  await expect(player()).toHaveAttribute('data-zoomed', '');
  await settled();
  const after = await pictureAt(point);
  expect(after.scale).toBeCloseTo(2.5, 2);
  expect(after.x).toBeCloseTo(before.x, 2);
  expect(after.y).toBeCloseTo(before.y, 2);
  expect(await video().evaluate((element: HTMLVideoElement) => element.paused)).toBe(false);
  // The level and its controls appear over the picture; the transport bar is not transformed.
  await expect(inPlayer('.zoom-badge')).toBeVisible();
  await expect(inPlayer('.zoom-level')).toHaveText('2.5×');
  expect(await inPlayer('.controls').evaluate(element => getComputedStyle(element).transform)).toBe('none');
  // No ScrollKit menu was left open by the two presses.
  await expect(inPlayer('#menu-video')).toBeHidden();
  await pause();
});

test('the wheel adjusts the zoom around the pointer and a drag pans without toggling play', async () => {
  const point = await onPicture(0.5, 0.6);
  const before = await pictureAt(point);
  await page.mouse.move(point.x, point.y);
  await page.mouse.wheel(0, -200);
  await settled();
  const zoomed = await pictureAt(point);
  expect(zoomed.scale).toBeGreaterThan(2.5);
  expect(zoomed.x).toBeCloseTo(before.x, 2);
  expect(zoomed.y).toBeCloseTo(before.y, 2);

  await page.mouse.down();
  await page.mouse.move(point.x - 80, point.y - 40, { steps: 6 });
  await page.mouse.up();
  await settled();
  const panned = await pictureAt(point);
  expect(panned.x).toBeGreaterThan(zoomed.x);
  expect(panned.y).toBeGreaterThan(zoomed.y);
  // The click that ends a drag does not play the video.
  expect(await video().evaluate((element: HTMLVideoElement) => element.paused)).toBe(true);
});

test('a pan never shows an empty band beside a picture larger than the stage', async () => {
  const point = await onPicture(0.5, 0.5);
  await page.mouse.move(point.x, point.y);
  await page.mouse.down();
  await page.mouse.move(point.x + 4000, point.y + 4000, { steps: 8 });
  await page.mouse.up();
  await settled();
  const frame = await inPlayer('.frame.is-active').boundingBox();
  if (!frame) throw new Error('no active frame');
  // The top-left corner of the window shows the picture's top-left edge at most, never what lies beyond it.
  const corner = await pictureAt({ x: frame.x + 1, y: frame.y + 1 });
  expect(corner.x).toBeGreaterThanOrEqual(-0.01);
  expect(corner.y).toBeGreaterThanOrEqual(-0.01);
});

test('Escape and a second double right-click reset the zoom; + and - step it', async () => {
  await inPlayer('.stage').focus();
  await page.keyboard.press('Escape');
  await expect(player()).not.toHaveAttribute('data-zoomed', '');
  await expect(player()).toBeVisible();
  await page.keyboard.press('+');
  await expect(player()).toHaveAttribute('data-zoomed', '');
  await expect(inPlayer('.zoom-level')).toHaveText('1.5×');
  await page.keyboard.press('-');
  await expect(player()).not.toHaveAttribute('data-zoomed', '');

  const point = await onPicture(0.3, 0.6);
  await doubleRightClick(point);
  await expect(player()).toHaveAttribute('data-zoomed', '');
  await page.waitForTimeout(350);
  await doubleRightClick(point);
  await expect(player()).not.toHaveAttribute('data-zoomed', '');
  await settled();
  expect(await video().evaluate(element => getComputedStyle(element).transform)).toBe('none');
});

test('a single right-click opens the video menu; another one lets the browser menu through', async () => {
  await page.evaluate(() => {
    const seen: boolean[] = [];
    (window as unknown as { contextMenus: boolean[] }).contextMenus = seen;
    document.addEventListener('contextmenu', event => seen.push(event.defaultPrevented));
  });
  const point = await onPicture(0.5, 0.4);
  await page.mouse.click(point.x, point.y, { button: 'right' });
  await expect(inPlayer('#menu-video')).toBeVisible();
  await page.waitForTimeout(400);
  await page.mouse.click(point.x, point.y, { button: 'right' });
  const seen = await page.evaluate(() => (window as unknown as { contextMenus: boolean[] }).contextMenus);
  expect(seen).toEqual([true, false]);
  await page.keyboard.press('Escape');
  await expect(inPlayer('#menu-video')).toBeHidden();

  // "Zoom here" zooms on the point that was right-clicked.
  await page.mouse.click(point.x, point.y, { button: 'right' });
  await inPlayer('#menu-video [data-tool="zoom-here"]').click();
  await expect(player()).toHaveAttribute('data-zoomed', '');
  await settled();
  const after = await pictureAt(point);
  expect(after.x).toBeCloseTo(0.5, 2);
  expect(after.y).toBeCloseTo(0.4, 2);
});

test('the zoom resets on the next video', async () => {
  await inPlayer('.stage').focus();
  await page.keyboard.press('ArrowDown');
  await expect(player()).not.toHaveAttribute('data-zoomed', '');
  await page.keyboard.press('ArrowUp');
  await expect(player()).not.toHaveAttribute('data-zoomed', '');
  await pause();
});

test('drawings stay on the picture through a zoom, with undo and redo', async () => {
  await inPlayer('.stage').focus();
  await page.keyboard.press('d');
  await expect(player()).toHaveAttribute('data-drawing', '');
  await expect(inPlayer('.draw-bar')).toBeVisible();
  // A rectangle from (0.2, 0.2) to (0.5, 0.6) of the picture.
  await page.keyboard.press('4');
  const start = await onPicture(0.2, 0.2);
  const end = await onPicture(0.5, 0.6);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(end.x, end.y, { steps: 6 });
  await page.mouse.up();
  const shape = inPlayer('.annotations path[data-id]');
  await expect(shape).toHaveCount(1);
  const drawn = await shape.boundingBox();
  if (!drawn) throw new Error('no shape');
  expect(drawn.x).toBeCloseTo(start.x, -1);
  expect(drawn.y).toBeCloseTo(start.y, -1);
  expect(drawn.x + drawn.width).toBeCloseTo(end.x, -1);

  // Zoomed, the shape grows with the picture and keeps its picture position.
  await page.mouse.move(start.x, start.y);
  await page.mouse.wheel(0, -300);
  await settled();
  const zoomed = await shape.boundingBox();
  if (!zoomed) throw new Error('no shape');
  expect(zoomed.width).toBeGreaterThan(drawn.width * 1.5);
  const corner = await pictureAt({ x: zoomed.x, y: zoomed.y });
  expect(corner.x).toBeCloseTo(0.2, 1);
  expect(corner.y).toBeCloseTo(0.2, 1);

  await page.keyboard.press('Control+z');
  await expect(shape).toHaveCount(0);
  await page.keyboard.press('Control+Shift+z');
  await expect(shape).toHaveCount(1);
  // Escape leaves the drawing mode first, then resets the zoom; the drawing stays on this video.
  await page.keyboard.press('Escape');
  await expect(player()).not.toHaveAttribute('data-drawing', '');
  await expect(player()).toHaveAttribute('data-zoomed', '');
  await page.keyboard.press('Escape');
  await expect(player()).not.toHaveAttribute('data-zoomed', '');
  await expect(shape).toHaveCount(1);
});

async function clipboardImage(): Promise<{ width: number; height: number }> {
  return page.evaluate(async () => {
    const [item] = await navigator.clipboard.read();
    if (!item) throw new Error('empty clipboard');
    const bitmap = await createImageBitmap(await item.getType('image/png'));
    return { width: bitmap.width, height: bitmap.height };
  });
}

test('the capture copies the whole frame at the source resolution, then a selected area', async () => {
  const source = await video().evaluate((element: HTMLVideoElement) => ({
    width: element.videoWidth,
    height: element.videoHeight,
  }));
  await inPlayer('.stage').focus();
  await page.keyboard.press('s');
  await expect(player()).toHaveAttribute('data-capturing', '');
  await expect(inPlayer('.capture')).toBeVisible();
  await expect(inPlayer('.capture-size')).toContainText(String(source.height));
  await inPlayer('[data-capture="copy"]').click();
  await expect(inPlayer('.capture')).toBeHidden();
  await expect(inPlayer('.notice')).toHaveText('Image copied.');
  expect(await clipboardImage()).toEqual(source);

  // A drag over the frozen frame selects an area; the copy holds those source pixels only.
  await page.keyboard.press('s');
  const frame = await inPlayer('.capture-frame').boundingBox();
  if (!frame) throw new Error('no capture frame');
  await page.mouse.move(frame.x + frame.width * 0.25, frame.y + frame.height * 0.25);
  await page.mouse.down();
  await page.mouse.move(frame.x + frame.width * 0.75, frame.y + frame.height * 0.75, { steps: 6 });
  await page.mouse.up();
  await page.keyboard.press('Enter');
  await expect(inPlayer('.capture')).toBeHidden();
  const area = await clipboardImage();
  expect(area.width).toBeCloseTo(source.width / 2, -1);
  expect(area.height).toBeCloseTo(source.height / 2, -1);
});

test('the capture downloads a PNG and Escape closes it without capturing', async () => {
  await inPlayer('.stage').focus();
  await page.keyboard.press('s');
  await expect(inPlayer('.capture')).toBeVisible();
  // The drawing made earlier on this video can be left out.
  await expect(inPlayer('[data-capture="drawings"]')).toHaveAttribute('aria-pressed', 'true');
  const download = page.waitForEvent('download');
  await inPlayer('[data-capture="download"]').click();
  expect((await download).suggestedFilename()).toMatch(/\.png$/);
  await expect(inPlayer('.capture')).toBeHidden();

  await page.keyboard.press('s');
  await expect(inPlayer('.capture')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(inPlayer('.capture')).toBeHidden();
  await expect(player()).not.toHaveAttribute('data-capturing', '');
  await expect(player()).toBeVisible();
});

test('the tools menu lists zoom, capture and drawing with their shortcuts', async () => {
  await inPlayer('[data-menu="tools"]').click();
  const menu = inPlayer('#menu-tools');
  await expect(menu).toBeVisible();
  await expect(menu.locator('[data-tool="zoom-in"]')).toBeVisible();
  await expect(menu.locator('[data-tool="capture"] kbd')).toHaveText('S');
  await expect(menu.locator('[data-tool="draw"] kbd')).toHaveText('D');
  await menu.locator('[data-tool="draw"]').click();
  await expect(player()).toHaveAttribute('data-drawing', '');
  await page.keyboard.press('Escape');
  await expect(player()).not.toHaveAttribute('data-drawing', '');
});
