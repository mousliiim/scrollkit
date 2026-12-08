/**
 * Geometry of the player tools (Smart Zoom, capture, annotations), free of the DOM and of any platform.
 *
 * Three coordinate spaces:
 * - **box**: CSS pixels of the video element's untransformed box (what `object-fit` lays the picture into);
 * - **view**: the zoom, a scale and a translation applied to the box with `transform-origin: 0 0`
 *   (`screen = translate + scale × box`);
 * - **picture**: the video frame normalized to 0–1 on both axes, independent of the rendition's resolution, so
 *   selections and annotations survive a quality change, a resize, a fit change or a zoom.
 */

export interface Size {
  width: number;
  height: number;
}
export interface Point {
  x: number;
  y: number;
}
export interface Rect extends Point, Size {}

/** How the picture fills its box: whole with black bars (`contain`) or cropped to fill it (`fill`). */
export type PictureFit = 'contain' | 'fill';

/** Zoom applied to the video box: `screen = (x, y) + scale × box`. */
export interface View {
  scale: number;
  x: number;
  y: number;
}

export const IDENTITY_VIEW: Readonly<View> = Object.freeze({ scale: 1, x: 0, y: 0 });
export const MIN_ZOOM = 1;
export const MAX_ZOOM = 8;
/** Below this scale a zoom is a reset: no half-zoomed state that looks like a layout bug. */
const RESET_BELOW = 1.02;

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const finite = (value: number, fallback = 0) => (Number.isFinite(value) ? value : fallback);

export const isZoomed = (view: View): boolean => view.scale > 1;

/** Where the whole picture lies in its box. With `fill` it overflows the box (negative offsets) and is cropped. */
export function pictureRect(box: Size, media: Size, fit: PictureFit): Rect {
  if (!(box.width > 0 && box.height > 0 && media.width > 0 && media.height > 0)) {
    return { x: 0, y: 0, width: Math.max(0, box.width), height: Math.max(0, box.height) };
  }
  const ratio = (fit === 'fill' ? Math.max : Math.min)(box.width / media.width, box.height / media.height);
  const width = media.width * ratio;
  const height = media.height * ratio;
  return { x: (box.width - width) / 2, y: (box.height - height) / 2, width, height };
}

/** The part of the picture shown in the box: the picture itself with `contain`, the box with `fill`. */
export function visibleBounds(box: Size, picture: Rect): Rect {
  const x = Math.max(0, picture.x);
  const y = Math.max(0, picture.y);
  const right = Math.min(box.width, picture.x + picture.width);
  const bottom = Math.min(box.height, picture.y + picture.height);
  return { x, y, width: Math.max(0, right - x), height: Math.max(0, bottom - y) };
}

/**
 * Keeps the zoomed picture useful on each axis:
 * - larger than the box, it always covers it: no empty band opens on a side;
 * - smaller (a vertical video in a wide stage), it may overhang a side of the box by up to half its width, less as
 *   it nears the box's size: zooming near the edge of a narrow picture keeps the pointed point in place, the picture
 *   never leaves the screen, and the limit meets the covering one without a jump when the picture reaches the box.
 */
export function clampView(view: View, box: Size, bounds: Rect): View {
  const scale = clamp(finite(view.scale, 1), MIN_ZOOM, MAX_ZOOM);
  if (scale <= 1) return { ...IDENTITY_VIEW };
  const axis = (offset: number, start: number, length: number, size: number) => {
    const extent = scale * length;
    // The overhang allowed on each side; 0 once the picture is as large as the box.
    const overhang = Math.max(0, Math.min(extent / 2, size - extent));
    // Where the picture's leading edge may sit (a covering picture reverses the pair; the clamp sorts it).
    const low = -overhang - scale * start;
    const high = size - extent + overhang - scale * start;
    // `+ 0` turns -0 into 0.
    return clamp(finite(offset), Math.min(low, high), Math.max(low, high)) + 0;
  };
  return {
    scale,
    x: axis(view.x, bounds.x, bounds.width, box.width),
    y: axis(view.y, bounds.y, bounds.height, box.height),
  };
}

/**
 * Zooms to `scale` keeping the picture point under `point` (box coordinates of the screen, i.e. relative to the
 * untransformed box) where it is, within the limits of {@link clampView}. A scale near 1 resets the view.
 */
export function zoomAround(view: View, point: Point, scale: number, box: Size, bounds: Rect): View {
  const next = clamp(finite(scale, 1), MIN_ZOOM, MAX_ZOOM);
  if (next < RESET_BELOW) return { ...IDENTITY_VIEW };
  const localX = (point.x - view.x) / view.scale;
  const localY = (point.y - view.y) / view.scale;
  return clampView({ scale: next, x: point.x - next * localX, y: point.y - next * localY }, box, bounds);
}

/** Moves the zoomed picture by a pointer delta (screen pixels). */
export function panView(view: View, dx: number, dy: number, box: Size, bounds: Rect): View {
  if (!isZoomed(view)) return view;
  return clampView({ scale: view.scale, x: view.x + finite(dx), y: view.y + finite(dy) }, box, bounds);
}

/** Picture point (0–1) shown at the center of the box: a zoom described independently of the box size. */
export function viewFocus(view: View, box: Size, picture: Rect): Point {
  if (!(picture.width > 0 && picture.height > 0)) return { x: 0.5, y: 0.5 };
  return {
    x: ((box.width / 2 - view.x) / view.scale - picture.x) / picture.width,
    y: ((box.height / 2 - view.y) / view.scale - picture.y) / picture.height,
  };
}

/** The view that shows `focus` at the center of the box at `scale` (after a resize, a fit change, a new box). */
export function viewAtFocus(scale: number, focus: Point, box: Size, picture: Rect, bounds: Rect): View {
  const x = picture.x + focus.x * picture.width;
  const y = picture.y + focus.y * picture.height;
  return clampView({ scale, x: box.width / 2 - scale * x, y: box.height / 2 - scale * y }, box, bounds);
}

/** Picture coordinates (0–1, may fall outside when the point is on a black bar) of a point of the box on screen. */
export function toPicture(point: Point, view: View, picture: Rect): Point {
  const localX = (point.x - view.x) / view.scale;
  const localY = (point.y - view.y) / view.scale;
  return {
    x: picture.width > 0 ? (localX - picture.x) / picture.width : 0,
    y: picture.height > 0 ? (localY - picture.y) / picture.height : 0,
  };
}

/** Screen position (box coordinates) of a picture point. */
export function fromPicture(point: Point, view: View, picture: Rect): Point {
  return {
    x: view.x + view.scale * (picture.x + point.x * picture.width),
    y: view.y + view.scale * (picture.y + point.y * picture.height),
  };
}

/** The part of the picture visible on screen (0–1), e.g. the area observed through Smart Zoom. */
export function visibleRegion(view: View, box: Size, picture: Rect): Rect {
  const start = toPicture({ x: 0, y: 0 }, view, picture);
  const end = toPicture({ x: box.width, y: box.height }, view, picture);
  return clampRegion({ x: start.x, y: start.y, width: end.x - start.x, height: end.y - start.y });
}

/** A region of the picture kept inside it (0–1), with a positive size. */
export function clampRegion(region: Rect, minimum = 0): Rect {
  const left = clamp(finite(Math.min(region.x, region.x + region.width)), 0, 1);
  const top = clamp(finite(Math.min(region.y, region.y + region.height)), 0, 1);
  const right = clamp(finite(Math.max(region.x, region.x + region.width), 1), 0, 1);
  const bottom = clamp(finite(Math.max(region.y, region.y + region.height), 1), 0, 1);
  const width = Math.max(minimum, right - left);
  const height = Math.max(minimum, bottom - top);
  return { x: Math.min(left, 1 - width), y: Math.min(top, 1 - height), width: Math.min(1, width), height: Math.min(1, height) };
}

/** Whole source pixels covered by a picture region, at least one pixel. */
export function regionPixels(region: Rect, media: Size): Rect {
  const width = Math.max(1, Math.floor(media.width));
  const height = Math.max(1, Math.floor(media.height));
  const safe = clampRegion(region);
  const x = clamp(Math.round(safe.x * width), 0, width - 1);
  const y = clamp(Math.round(safe.y * height), 0, height - 1);
  return {
    x,
    y,
    width: clamp(Math.round((safe.x + safe.width) * width) - x, 1, width - x),
    height: clamp(Math.round((safe.y + safe.height) * height) - y, 1, height - y),
  };
}

/** True when two regions describe the same area within half a percent (e.g. "the whole picture"). */
export const sameRegion = (a: Rect, b: Rect, tolerance = 0.005): boolean =>
  Math.abs(a.x - b.x) <= tolerance &&
  Math.abs(a.y - b.y) <= tolerance &&
  Math.abs(a.width - b.width) <= tolerance &&
  Math.abs(a.height - b.height) <= tolerance;

export const WHOLE_PICTURE: Readonly<Rect> = Object.freeze({ x: 0, y: 0, width: 1, height: 1 });
