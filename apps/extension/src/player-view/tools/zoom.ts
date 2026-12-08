/**
 * Smart Zoom: a camera move into the playing video. The active `<video>` and the annotation layer receive the same
 * `transform` (composited by the GPU, no new frames, no re-encoding); the player's size, its transport and its
 * overlays never move. The geometry (black bars, fit, bounds) comes from `@scrollkit/core`.
 *
 * The zoom is kept as a scale and the picture point at the center of the box, so a resize, the mini player or a fit
 * change re-derives the same view instead of drifting.
 */
import {
  clampView,
  IDENTITY_VIEW,
  isZoomed,
  MAX_ZOOM,
  type PictureFit,
  type Point,
  panView,
  pictureRect,
  type Rect,
  type Size,
  type View,
  viewAtFocus,
  viewFocus,
  visibleBounds,
  zoomAround,
} from '@scrollkit/core';

/**
 * - `camera`: double right-click, buttons and keys, reset: a short move that decelerates on the detail;
 * - `wheel`: one wheel notch, quick so successive notches chain smoothly;
 * - `glide`: the end of a flicked drag;
 * - `instant`: dragging, resizing, a new video.
 */
export type ZoomMotion = 'camera' | 'wheel' | 'glide' | 'instant';

const MOTIONS: Record<Exclude<ZoomMotion, 'instant'>, string> = {
  camera: '260ms cubic-bezier(0.2, 0.75, 0.15, 1)',
  wheel: '140ms cubic-bezier(0.25, 0.8, 0.3, 1)',
  glide: '420ms cubic-bezier(0.15, 0.85, 0.25, 1)',
};

/** Scale of a double right-click: close enough to read small text, with room left for the wheel. */
export const QUICK_ZOOM = 2.5;
/** One step of the buttons and the `+` / `-` keys. */
export const ZOOM_STEP = 1.5;

export interface ZoomGeometry {
  box: Size;
  media: Size;
  picture: Rect;
  bounds: Rect;
}

export interface ZoomController {
  view(): View;
  zoomed(): boolean;
  /** The active video changed: the previous one returns to normal at once, the new one starts unzoomed. */
  setVideo(video: HTMLVideoElement | undefined): void;
  video(): HTMLVideoElement | undefined;
  geometry(): ZoomGeometry | undefined;
  /** A point of the window (`clientX`, `clientY`) in the coordinates of the video box. */
  boxPoint(clientX: number, clientY: number): Point | undefined;
  zoomAt(point: Point, scale: number, motion: ZoomMotion): void;
  /** Double right-click: zooms in at the point, or back to normal when already zoomed. */
  toggleAt(point: Point): void;
  /** Buttons and keys: one step in or out around the center of what is on screen. */
  step(direction: 1 | -1): void;
  pan(dx: number, dy: number, motion?: ZoomMotion): void;
  reset(motion?: ZoomMotion): void;
  /** The picture point (0–1) at the center of the view (the middle of the picture when not zoomed). */
  focus(): Point;
  /** Shows `focus` at the center at `scale` (the phone remote sends absolute zoom states). */
  setFocus(scale: number, focus: Point, motion?: ZoomMotion): void;
  /** The box, the fit or the media size may have changed: keep the same picture point at the center. */
  layout(): void;
}

export function createZoom(host: HTMLElement, layer: HTMLElement, onChange: () => void): ZoomController {
  let video: HTMLVideoElement | undefined;
  let view: View = { ...IDENTITY_VIEW };
  /** The zoom independently of the box size: its scale and the picture point at the center. */
  let focus: Point = { x: 0.5, y: 0.5 };
  let settle: ReturnType<typeof setTimeout> | undefined;

  const reducedMotion = () => host.ownerDocument.defaultView?.matchMedia('(prefers-reduced-motion: reduce)').matches ?? false;
  const fit = (): PictureFit => (host.dataset.fit === 'fill' ? 'fill' : 'contain');

  function geometry(): ZoomGeometry | undefined {
    if (!video) return undefined;
    const box = { width: video.clientWidth, height: video.clientHeight };
    if (!(box.width > 0 && box.height > 0)) return undefined;
    const media = { width: video.videoWidth, height: video.videoHeight };
    const picture = pictureRect(box, media, fit());
    return { box, media, picture, bounds: visibleBounds(box, picture) };
  }

  function paint(target: HTMLElement, transform: string, transition: string): void {
    target.style.transition = transition;
    target.style.transform = transform;
    target.style.willChange = transform ? 'transform' : '';
  }

  function apply(next: View, motion: ZoomMotion): void {
    view = next;
    const zoomed = isZoomed(view);
    const transform = zoomed ? `matrix(${view.scale}, 0, 0, ${view.scale}, ${view.x}, ${view.y})` : '';
    const transition = motion === 'instant' || reducedMotion() ? 'none' : `transform ${MOTIONS[motion]}`;
    if (video) paint(video, transform, transition);
    paint(layer, transform, transition);
    host.toggleAttribute('data-zoomed', zoomed);
    // will-change keeps a layer per video only while it is useful.
    clearTimeout(settle);
    if (!zoomed) {
      settle = setTimeout(() => {
        if (isZoomed(view)) return;
        for (const target of [video, layer]) if (target) target.style.willChange = '';
      }, 500);
    }
    const shape = geometry();
    if (shape) focus = viewFocus(view, shape.box, shape.picture);
    if (!zoomed) focus = { x: 0.5, y: 0.5 };
    onChange();
  }

  function zoomAt(point: Point, scale: number, motion: ZoomMotion): void {
    const shape = geometry();
    if (!shape || !(shape.media.width > 0)) return;
    apply(zoomAround(view, point, scale, shape.box, shape.bounds), motion);
  }

  function reset(motion: ZoomMotion = 'camera'): void {
    if (!isZoomed(view) && !layer.style.transform) return;
    apply({ ...IDENTITY_VIEW }, motion);
  }

  return {
    view: () => view,
    zoomed: () => isZoomed(view),
    video: () => video,
    geometry,
    setVideo(next) {
      if (next === video) return;
      if (video) paint(video, '', 'none');
      video = next;
      apply({ ...IDENTITY_VIEW }, 'instant');
    },
    boxPoint(clientX, clientY) {
      const frame = video?.parentElement;
      if (!frame) return undefined;
      // The frame is never transformed: its corner is the corner of the untransformed video box.
      const rect = frame.getBoundingClientRect();
      return { x: clientX - rect.left, y: clientY - rect.top };
    },
    zoomAt,
    toggleAt(point) {
      if (isZoomed(view)) reset();
      else zoomAt(point, QUICK_ZOOM, 'camera');
    },
    step(direction) {
      const shape = geometry();
      if (!shape) return;
      const center = { x: shape.box.width / 2, y: shape.box.height / 2 };
      const scale = direction > 0 ? Math.min(MAX_ZOOM, view.scale * ZOOM_STEP) : view.scale / ZOOM_STEP;
      // Zooming in from the normal view aims at the center of the picture, not of a black bar.
      const target = isZoomed(view)
        ? center
        : { x: shape.picture.x + shape.picture.width / 2, y: shape.picture.y + shape.picture.height / 2 };
      zoomAt(target, scale, 'camera');
    },
    pan(dx, dy, motion = 'instant') {
      const shape = geometry();
      if (!shape || !isZoomed(view)) return;
      apply(panView(view, dx, dy, shape.box, shape.bounds), motion);
    },
    reset,
    focus: () => ({ ...focus }),
    setFocus(scale, target, motion = 'wheel') {
      const shape = geometry();
      if (!shape || !(shape.media.width > 0)) return;
      if (!(scale > 1)) {
        reset(motion);
        return;
      }
      const next = viewAtFocus(Math.min(MAX_ZOOM, scale), target, shape.box, shape.picture, shape.bounds);
      apply(clampView(next, shape.box, shape.bounds), motion);
    },
    layout() {
      const shape = geometry();
      if (!shape || !isZoomed(view)) return;
      apply(
        clampView(viewAtFocus(view.scale, focus, shape.box, shape.picture, shape.bounds), shape.box, shape.bounds),
        'instant',
      );
    },
  };
}
