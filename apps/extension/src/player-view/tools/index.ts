/**
 * Player tools: Smart Zoom, drawing and capture, wired to the stage.
 *
 * One mode at a time: watching (zoom allowed), drawing (zoom allowed, the left button draws), capturing (a workshop
 * covers the stage). Inputs on the picture:
 * - right click: a double right-click zooms where it points (or back to normal); a single one opens the video's menu
 *   after the double-click delay, and a right click while that menu is open lets the browser's own menu through
 *   (YouTube's convention);
 * - wheel: zoom while zoomed or drawing (vertical), otherwise the feed scrolls and the horizontal wheel seeks as before;
 * - left drag: pans while zoomed (a click still plays or pauses), draws in drawing mode; middle drag always pans;
 * - touch: one finger pans and two fingers pinch while zoomed.
 * A new video resets the zoom and shows that video's own drawings. Nothing here depends on a platform: the view
 * passes the active clip's media URLs.
 */
import { MAX_ZOOM, type Rect, toPicture, visibleRegion } from '@scrollkit/core';
import { language } from '@scrollkit/i18n';
import { attribute } from '@scrollkit/i18n/dom';
import type { Clip } from '@scrollkit/protocol';
import type { Overlays } from '@scrollkit/ui';
import { type Annotator, createAnnotator, DRAW_TOOL_NAMES, type DrawTool } from './annotate';
import { createCapture } from './capture';
import { DRAW_WIDTHS } from './markup';
import { createZoom, QUICK_ZOOM, ZOOM_STEP } from './zoom';

export { toolsButton, toolsMenus, toolsStage } from './markup';

export interface PlayerTools {
  /** The clip on screen changed (or left). */
  clip(clip: Clip | undefined): void;
  /** The active video element (called with every playback update; cheap when unchanged). */
  video(video: HTMLVideoElement): void;
  /** The stage, the fit or the window changed. */
  layout(): void;
  /** The player moved to another window (mini player) or back. */
  moved(): void;
  /** Escape: closes the capture, ends drawing, then resets the zoom. True when something was closed. */
  dismiss(): boolean;
  /** Keys the tools own while drawing (undo, redo, tool digits). True when handled. */
  handleKey(event: KeyboardEvent): boolean;
  zoomStep(direction: 1 | -1): void;
  /** Zoom as the phone remote sees it; null while no video can be zoomed. */
  zoomState(): { scale: number; x: number; y: number } | null;
  /** Applies a zoom chosen on the phone remote (scale 1 resets). */
  zoomTo(scale: number, x: number, y: number): void;
  capture(): void;
  toggleDraw(active?: boolean): void;
}

export interface ToolsContext {
  host: HTMLElement;
  shadow: ShadowRoot;
  stage: HTMLElement;
  overlays: Overlays;
  notify(message: string): void;
}

/** Two right presses closer than this (ms) and this (px) are a double right-click. */
const DOUBLE_RIGHT_DELAY = 320;
const DOUBLE_RIGHT_SLOP = 12;
/** A left press that moves less than this is a click (play / pause), not a pan. */
const DRAG_THRESHOLD = 4;

const isElement = (value: unknown): value is Element =>
  typeof value === 'object' && value !== null && 'closest' in value && typeof value.closest === 'function';
const typing = (event: Event) => {
  const origin = event.composedPath()[0];
  return isElement(origin) && origin.matches('input, textarea, select, [contenteditable], [contenteditable] *');
};

export function createPlayerTools({ host, shadow, stage, overlays, notify }: ToolsContext): PlayerTools {
  const get = <T extends Element>(selector: string) => {
    const element = shadow.querySelector<T>(selector);
    if (!element) throw new Error(`Player markup is missing ${selector}.`);
    return element;
  };
  const layer = get<HTMLElement>('.tool-layer');
  const anchor = get<HTMLElement>('.tool-anchor');
  const badge = get<HTMLElement>('.zoom-badge');
  const level = get<HTMLOutputElement>('.zoom-level');
  const map = get<HTMLElement>('.zoom-map');
  const mapView = get<HTMLElement>('.zoom-map i');
  const drawBar = get<HTMLElement>('.draw-bar');
  const swatch = get<HTMLElement>('.draw-current');
  const captureSection = get<HTMLElement>('.capture');
  const inertDuringCapture = ['.track', '.controls', '.stage-nav', '.zoom-badge', '.draw-bar', '.tool-layer'].map(selector =>
    get<HTMLElement>(selector),
  );

  let clip: Clip | undefined;
  let drawing = false;
  let videoListeners: AbortController | undefined;
  let resizeObserver: ResizeObserver | undefined;

  const levelFormat = () => new Intl.NumberFormat(language(), { minimumFractionDigits: 1, maximumFractionDigits: 1 });

  // ---------------------------------------------------------------- rendering of the tools' state
  function renderZoom(): void {
    const view = zoom.view();
    const zoomed = zoom.zoomed();
    badge.hidden = !zoomed;
    for (const row of shadow.querySelectorAll<HTMLElement>('.tools-menu [data-tool="zoom-reset"]')) row.hidden = !zoomed;
    get<HTMLButtonElement>('.zoom-badge [data-tool="zoom-in"]').disabled = view.scale >= MAX_ZOOM;
    if (!zoomed) return;
    level.textContent = `${levelFormat().format(view.scale)}×`;
    const shape = zoom.geometry();
    if (!shape || !(shape.media.width > 0)) return;
    // The map has the picture's proportions; the lit rectangle is the area on screen.
    const ratio = shape.media.width / shape.media.height;
    map.style.width = `${Math.round(ratio >= 1 ? 40 : 26 * ratio)}px`;
    map.style.height = `${Math.round(ratio >= 1 ? 40 / ratio : 26)}px`;
    const area = visibleRegion(view, shape.box, shape.picture);
    Object.assign(mapView.style, {
      left: `${area.x * 100}%`,
      top: `${area.y * 100}%`,
      width: `${area.width * 100}%`,
      height: `${area.height * 100}%`,
    });
  }

  function renderDraw(): void {
    host.toggleAttribute('data-drawing', drawing);
    host.dataset.drawTool = annotator.tool();
    drawBar.hidden = !drawing;
    for (const row of shadow.querySelectorAll<HTMLElement>('.tools-menu [data-tool="draw"]')) {
      row.setAttribute('aria-pressed', String(drawing));
    }
    for (const name of DRAW_TOOL_NAMES) {
      get(`[data-tool="draw-${name}"]`).setAttribute('aria-pressed', String(annotator.tool() === name));
    }
    const history = annotator.history();
    get<HTMLButtonElement>('[data-tool="draw-undo"]').disabled = !history.canUndo();
    get<HTMLButtonElement>('[data-tool="draw-redo"]').disabled = !history.canRedo();
    get<HTMLButtonElement>('[data-tool="draw-clear"]').disabled = !annotator.shapes().length;
    swatch.style.setProperty('--swatch', annotator.color());
    swatch.style.setProperty('--width', `${annotator.width()}px`);
    for (const button of shadow.querySelectorAll<HTMLElement>('[data-draw-color]')) {
      button.setAttribute('aria-pressed', String(button.dataset.drawColor === annotator.color()));
    }
    for (const button of shadow.querySelectorAll<HTMLElement>('[data-draw-width]')) {
      const width = DRAW_WIDTHS.find(([value]) => value === button.dataset.drawWidth)?.[1];
      button.setAttribute('aria-pressed', String(width === annotator.width()));
    }
  }

  const zoom = createZoom(host, layer, renderZoom);
  const annotator: Annotator = createAnnotator(get<SVGSVGElement>('.annotations'), renderDraw);
  const capture = createCapture(captureSection, {
    renderShapes: (target, shapes) => annotator.render(target, shapes),
    notify,
    toggled(open) {
      host.toggleAttribute('data-capturing', open);
      for (const element of inertDuringCapture) element.inert = open;
      if (open) {
        overlays.dismiss();
        endGesture();
      }
    },
  });

  /** Media size and fit of the active video, for the drawing layer. */
  function syncMedia(): void {
    const video = zoom.video();
    annotator.setMedia({ width: video?.videoWidth ?? 0, height: video?.videoHeight ?? 0 }, host.dataset.fit === 'fill');
  }

  const ready = () => {
    const video = zoom.video();
    return Boolean(video && video.videoWidth > 0 && video.videoHeight > 0);
  };

  // ---------------------------------------------------------------- actions
  function toggleDraw(active = !drawing): void {
    if (active && !ready()) {
      notify('Wait for the video to load to draw on it.');
      return;
    }
    if (!active) annotator.cancel();
    drawing = active;
    overlays.dismiss();
    renderDraw();
  }

  function openCapture(): void {
    const video = zoom.video();
    if (!video || !ready() || capture.isOpen()) {
      if (!capture.isOpen()) notify('The video has no image to capture yet.');
      return;
    }
    overlays.dismiss();
    annotator.cancel();
    const best = clip?.variants[0];
    const shape = zoom.geometry();
    const visible: Rect | undefined = zoom.zoomed() && shape ? visibleRegion(zoom.view(), shape.box, shape.picture) : undefined;
    const sources = [...new Set([best?.url, video.currentSrc || video.src].filter((url): url is string => Boolean(url)))];
    void capture.open({
      video,
      sources,
      bestHeight: best ? Number.parseInt(best.label, 10) || undefined : undefined,
      visible,
      shapes: annotator.shapes(),
      nameParts: [clip?.user, clip?.postId],
    });
  }

  function zoomStep(direction: 1 | -1): void {
    if (capture.isOpen()) return;
    if (!ready()) {
      if (direction > 0) notify('Wait for the video to load to zoom.');
      return;
    }
    zoom.step(direction);
  }

  function openVideoMenu(clientX: number, clientY: number): void {
    const rect = stage.getBoundingClientRect();
    const x = clientX || rect.left + rect.width / 2;
    const y = clientY || rect.top + rect.height / 2;
    anchor.style.left = `${x - rect.left}px`;
    anchor.style.top = `${y - rect.top}px`;
    menuPoint = { clientX: x, clientY: y };
    overlays.show('video', anchor);
  }
  let menuPoint = { clientX: 0, clientY: 0 };

  // ---------------------------------------------------------------- pointer input on the picture
  /** The picture: the feed of videos or the drawing layer (not the transport, the badge or the toolbar). */
  const onPicture = (target: EventTarget | null) =>
    isElement(target) && Boolean(target.closest('.track, .tool-layer')) && !target.closest('.empty');

  let lastRight: { time: number; x: number; y: number } | undefined;
  let rightPressedAt = Number.NEGATIVE_INFINITY;
  let menuTimer: ReturnType<typeof setTimeout> | undefined;
  let nativeMenu = false;
  type Gesture =
    | { kind: 'pan'; id: number; x: number; y: number; moved: boolean; samples: { t: number; x: number; y: number }[] }
    | { kind: 'draw'; id: number };
  let gesture: Gesture | undefined;
  const touches = new Map<number, { x: number; y: number }>();
  let pinch: { distance: number; scale: number; x: number; y: number } | undefined;
  let suppressClick = false;

  function endGesture(): void {
    if (gesture?.kind === 'draw') annotator.cancel();
    gesture = undefined;
    touches.clear();
    pinch = undefined;
    host.removeAttribute('data-panning');
  }

  function strokeAt(event: PointerEvent) {
    const shape = zoom.geometry();
    const point = zoom.boxPoint(event.clientX, event.clientY);
    if (!shape || !point) return undefined;
    const view = zoom.view();
    return {
      point: toPicture(point, view, shape.picture),
      pixelsPerPicture: shape.picture.width * view.scale,
      constrain: event.shiftKey,
    };
  }

  stage.addEventListener(
    'pointerdown',
    event => {
      if (!onPicture(event.target) || capture.isOpen()) return;
      if (event.button === 2) {
        rightPressedAt = event.timeStamp;
        if (overlays.current()?.name === 'video') {
          // Second right click on our menu: the browser's own menu (the overlays close ours).
          nativeMenu = true;
          lastRight = undefined;
          clearTimeout(menuTimer);
          return;
        }
        const previous = lastRight;
        if (
          previous &&
          event.timeStamp - previous.time < DOUBLE_RIGHT_DELAY &&
          Math.hypot(event.clientX - previous.x, event.clientY - previous.y) < DOUBLE_RIGHT_SLOP
        ) {
          clearTimeout(menuTimer);
          lastRight = undefined;
          const point = zoom.boxPoint(event.clientX, event.clientY);
          if (point && ready()) zoom.toggleAt(point);
          return;
        }
        lastRight = { time: event.timeStamp, x: event.clientX, y: event.clientY };
        clearTimeout(menuTimer);
        const { clientX, clientY } = event;
        menuTimer = setTimeout(() => {
          lastRight = undefined;
          openVideoMenu(clientX, clientY);
        }, DOUBLE_RIGHT_DELAY);
        return;
      }
      if (event.pointerType === 'touch' && (zoom.zoomed() || drawing)) {
        touches.set(event.pointerId, { x: event.clientX, y: event.clientY });
        if (touches.size === 2 && zoom.zoomed()) {
          if (gesture?.kind === 'draw') annotator.cancel();
          gesture = undefined;
          const [a, b] = [...touches.values()];
          if (a && b) {
            pinch = {
              distance: Math.hypot(a.x - b.x, a.y - b.y),
              scale: zoom.view().scale,
              x: (a.x + b.x) / 2,
              y: (a.y + b.y) / 2,
            };
          }
          return;
        }
      }
      const pan = event.button === 1 || (event.button === 0 && !drawing);
      if (pan && zoom.zoomed()) {
        if (event.button === 1) event.preventDefault();
        gesture = { kind: 'pan', id: event.pointerId, x: event.clientX, y: event.clientY, moved: false, samples: [] };
        return;
      }
      if (event.button === 0 && drawing) {
        const stroke = strokeAt(event);
        if (!stroke) return;
        event.preventDefault();
        stage.setPointerCapture(event.pointerId);
        gesture = { kind: 'draw', id: event.pointerId };
        annotator.begin(stroke);
      }
    },
    true,
  );

  stage.addEventListener('pointermove', event => {
    if (pinch && touches.has(event.pointerId)) {
      touches.set(event.pointerId, { x: event.clientX, y: event.clientY });
      const [a, b] = [...touches.values()];
      if (!a || !b) return;
      const x = (a.x + b.x) / 2;
      const y = (a.y + b.y) / 2;
      const point = zoom.boxPoint(x, y);
      if (point) zoom.zoomAt(point, (pinch.scale * Math.hypot(a.x - b.x, a.y - b.y)) / Math.max(1, pinch.distance), 'instant');
      zoom.pan(x - pinch.x, y - pinch.y);
      pinch.x = x;
      pinch.y = y;
      return;
    }
    if (!gesture || event.pointerId !== gesture.id) return;
    if (gesture.kind === 'draw') {
      const stroke = strokeAt(event);
      if (stroke) annotator.move(stroke);
      return;
    }
    const dx = event.clientX - gesture.x;
    const dy = event.clientY - gesture.y;
    if (!gesture.moved) {
      if (Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
      // Captured only once it is a drag: a click keeps its target (play / pause on the video).
      gesture.moved = true;
      stage.setPointerCapture(event.pointerId);
      host.toggleAttribute('data-panning', true);
    }
    gesture.x = event.clientX;
    gesture.y = event.clientY;
    gesture.samples.push({ t: event.timeStamp, x: event.clientX, y: event.clientY });
    if (gesture.samples.length > 6) gesture.samples.shift();
    zoom.pan(dx, dy);
  });

  function release(event: PointerEvent): void {
    touches.delete(event.pointerId);
    if (touches.size < 2) pinch = undefined;
    if (!gesture || event.pointerId !== gesture.id) return;
    const ended = gesture;
    gesture = undefined;
    if (ended.kind === 'draw') {
      if (event.type === 'pointercancel') annotator.cancel();
      else annotator.end();
      return;
    }
    host.removeAttribute('data-panning');
    if (!ended.moved) return;
    suppressClick = true;
    // A flick keeps gliding a little, slowing down.
    const first = ended.samples[0];
    const last = ended.samples.at(-1);
    if (event.type === 'pointerup' && first && last && last.t - first.t > 0 && event.timeStamp - last.t < 60) {
      const time = last.t - first.t;
      const vx = (last.x - first.x) / time;
      const vy = (last.y - first.y) / time;
      if (Math.hypot(vx, vy) > 0.35) zoom.pan(vx * 160, vy * 160, 'glide');
    }
  }
  stage.addEventListener('pointerup', release);
  stage.addEventListener('pointercancel', release);
  stage.addEventListener(
    'click',
    event => {
      if (!suppressClick) return;
      suppressClick = false;
      event.stopPropagation();
      event.preventDefault();
    },
    true,
  );

  stage.addEventListener(
    'contextmenu',
    event => {
      if (!onPicture(event.target) || capture.isOpen()) return;
      if (nativeMenu) {
        nativeMenu = false;
        return;
      }
      event.preventDefault();
      // The Menu key, Shift+F10 or a Ctrl+click on a Mac: no right press came before, open the menu now.
      if (event.timeStamp - rightPressedAt > 1000) openVideoMenu(event.clientX, event.clientY);
    },
    true,
  );

  stage.addEventListener(
    'wheel',
    event => {
      if (!onPicture(event.target) || capture.isOpen() || !(zoom.zoomed() || drawing) || !ready()) return;
      // Sideways scrolling keeps seeking, as without the zoom.
      if (!event.ctrlKey && Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
      event.preventDefault();
      event.stopPropagation();
      const point = zoom.boxPoint(event.clientX, event.clientY);
      if (!point) return;
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 400 : 1;
      // Pinching a touchpad sends small ctrl+wheel deltas: a stronger factor keeps it in step with the fingers.
      const factor = Math.exp(-event.deltaY * unit * (event.ctrlKey ? 0.01 : 0.0022));
      zoom.zoomAt(point, zoom.view().scale * factor, 'wheel');
    },
    { capture: true, passive: false },
  );

  // ---------------------------------------------------------------- buttons of the badge, toolbar and menus
  shadow.addEventListener('click', event => {
    const target = event.target;
    if (!isElement(target)) return;
    const color = target.closest<HTMLElement>('[data-draw-color]')?.dataset.drawColor;
    if (color) {
      annotator.setColor(color);
      return;
    }
    const width = target.closest<HTMLElement>('[data-draw-width]')?.dataset.drawWidth;
    if (width) {
      annotator.setWidth(DRAW_WIDTHS.find(([value]) => value === width)?.[1] ?? annotator.width());
      return;
    }
    const tool = target.closest<HTMLElement>('[data-tool]')?.dataset.tool;
    if (!tool) return;
    const fromMenu = Boolean(target.closest('.tools-menu'));
    if (fromMenu) overlays.dismiss(true);
    switch (tool) {
      case 'zoom-in':
        zoomStep(1);
        break;
      case 'zoom-out':
        zoomStep(-1);
        break;
      case 'zoom-reset':
        zoom.reset();
        break;
      case 'zoom-here': {
        const point = zoom.boxPoint(menuPoint.clientX, menuPoint.clientY);
        if (point && ready()) zoom.zoomAt(point, zoom.zoomed() ? zoom.view().scale * ZOOM_STEP : QUICK_ZOOM, 'camera');
        break;
      }
      case 'capture':
        openCapture();
        break;
      case 'draw':
        toggleDraw();
        break;
      case 'draw-undo':
        annotator.undo();
        break;
      case 'draw-redo':
        annotator.redo();
        break;
      case 'draw-clear':
        annotator.clear();
        break;
      default:
        if (tool.startsWith('draw-')) {
          const name = tool.slice(5) as DrawTool;
          if (DRAW_TOOL_NAMES.includes(name)) annotator.setTool(name);
        }
    }
  });

  // ---------------------------------------------------------------- layout
  function layout(): void {
    syncMedia();
    zoom.layout();
    capture.layout();
    renderZoom();
  }

  function moved(): void {
    resizeObserver?.disconnect();
    const Observer = host.ownerDocument.defaultView?.ResizeObserver;
    if (!Observer) return;
    resizeObserver = new Observer(() => layout());
    resizeObserver.observe(stage);
  }
  moved();

  // The badge's labels follow the language like the rest of the player.
  attribute(level, 'aria-label', 'Zoom level');
  renderDraw();
  renderZoom();

  return {
    clip(next) {
      if (next?.key === clip?.key && next) return;
      clip = next;
      endGesture();
      zoom.reset('instant');
      annotator.setClip(next?.key);
    },
    video(video) {
      if (video === zoom.video()) return;
      videoListeners?.abort();
      videoListeners = new AbortController();
      zoom.setVideo(video);
      for (const type of ['loadedmetadata', 'resize'] as const) {
        video.addEventListener(type, layout, { signal: videoListeners.signal });
      }
      layout();
    },
    layout,
    moved() {
      moved();
      layout();
    },
    dismiss() {
      if (capture.isOpen()) {
        capture.close();
        return true;
      }
      if (gesture?.kind === 'draw' || annotator.drawing()) {
        endGesture();
        annotator.cancel();
        return true;
      }
      if (drawing) {
        toggleDraw(false);
        return true;
      }
      if (zoom.zoomed()) {
        zoom.reset();
        return true;
      }
      return false;
    },
    handleKey(event) {
      if (!drawing || capture.isOpen() || event.altKey || typing(event)) return false;
      const key = event.key.toLowerCase();
      const command = event.ctrlKey || event.metaKey;
      let handled = false;
      if (command && key === 'z') handled = event.shiftKey ? annotator.redo() || true : annotator.undo() || true;
      else if (command && key === 'y') handled = annotator.redo() || true;
      else if (!command && /^[1-6]$/.test(key)) {
        const name = DRAW_TOOL_NAMES[Number(key) - 1];
        if (name) annotator.setTool(name);
        handled = true;
      }
      if (handled) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
      return handled;
    },
    zoomStep,
    zoomState() {
      const shape = zoom.geometry();
      if (!shape || !(shape.media.width > 0) || capture.isOpen()) return null;
      const { x, y } = zoom.focus();
      return { scale: zoom.view().scale, x, y };
    },
    zoomTo(scale, x, y) {
      if (capture.isOpen()) return;
      zoom.setFocus(scale, { x, y });
    },
    capture: openCapture,
    toggleDraw,
  };
}
