/**
 * The capture workshop: a frozen frame over the stage (playback goes on underneath), a selection to adjust with the
 * pointer or the keyboard, the choice of the whole image, the area observed through Smart Zoom and the drawings,
 * then Copy or Download as PNG at the source resolution. A failure is said as such, never shown as a success.
 */

import {
  clampRegion,
  type Rect,
  regionPixels,
  type Shape,
  type Size,
  sameRegion,
  shapePath,
  shapeStyle,
  WHOLE_PICTURE,
} from '@scrollkit/core';
import { language } from '@scrollkit/i18n';
import { attribute, text } from '@scrollkit/i18n/dom';
import { clock } from '../markup';
import { type FrozenFrame, freezeFrame, readableFrame } from './frame';

export interface CaptureRequest {
  video: HTMLVideoElement;
  /** Media URLs of the same video, best rendition first. */
  sources: string[];
  /** Height of the best rendition when the platform says it (the export size shown before decoding). */
  bestHeight?: number | undefined;
  /** The area observed through Smart Zoom (picture coordinates), when zoomed. */
  visible?: Rect | undefined;
  shapes: readonly Shape[];
  /** Who and which post, for the file name (the frozen time is added). */
  nameParts: readonly (string | undefined)[];
}

export interface CaptureWorkshop {
  open(request: CaptureRequest): Promise<boolean>;
  close(): void;
  isOpen(): boolean;
  layout(): void;
}

export interface CaptureHost {
  /** Shows the shapes in the preview SVG (same renderer as the drawing layer). */
  renderShapes(target: SVGSVGElement, shapes: readonly Shape[]): void;
  /** A short confirmation over the stage once the workshop is closed. */
  notify(message: string): void;
  /** The workshop opened or closed (the rest of the stage is inert meanwhile). */
  toggled(open: boolean): void;
}

type Handle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';
type Drag = { mode: 'create' | 'move' | Handle; start: Rect; x: number; y: number; id: number };

/** Smallest selection, as a fraction of the picture: a few pixels on any rendition. */
const MIN_SIZE = 0.01;

const isElement = (value: unknown): value is Element =>
  typeof value === 'object' && value !== null && 'closest' in value && typeof value.closest === 'function';

export function createCapture(section: HTMLElement, host: CaptureHost): CaptureWorkshop {
  const get = <T extends Element>(selector: string) => {
    const element = section.querySelector<T>(selector);
    if (!element) throw new Error(`Capture markup is missing ${selector}.`);
    return element;
  };
  const body = get<HTMLElement>('.capture-body');
  const frame = get<HTMLElement>('.capture-frame');
  const image = get<HTMLCanvasElement>('.capture-image');
  const drawings = get<SVGSVGElement>('.capture-drawings');
  const selection = get<HTMLElement>('.capture-selection');
  const sizeLabel = get<HTMLElement>('.capture-size');
  const status = get<HTMLElement>('.capture-status');
  const meta = get<HTMLElement>('.capture-meta');
  const button = (name: string) => get<HTMLButtonElement>(`[data-capture="${name}"]`);

  let frozen: FrozenFrame | undefined;
  let request: CaptureRequest | undefined;
  let region: Rect = { ...WHOLE_PICTURE };
  let includeDrawings = true;
  let drag: Drag | undefined;
  let job: AbortController | undefined;
  /** The readable decode of the frozen instant, started on open so the size shown is the one exported. */
  let preparing: AbortController | undefined;
  let source: Promise<HTMLCanvasElement> | undefined;
  let prepared: Size | undefined;
  let returnFocus: HTMLElement | undefined;

  const exportSize = (): Size => {
    if (!frozen) return { width: 1, height: 1 };
    if (prepared) return prepared;
    // Until the decode answers: the size of the best rendition, the one it tries first.
    const best = request?.bestHeight;
    return best && best > frozen.height
      ? { width: Math.round((frozen.width * best) / frozen.height), height: best }
      : { width: frozen.width, height: frozen.height };
  };

  function renderSelection(): void {
    Object.assign(selection.style, {
      left: `${region.x * 100}%`,
      top: `${region.y * 100}%`,
      width: `${region.width * 100}%`,
      height: `${region.height * 100}%`,
    });
    const pixels = regionPixels(region, exportSize());
    const format = new Intl.NumberFormat(language());
    sizeLabel.textContent = `${format.format(pixels.width)} × ${format.format(pixels.height)}`;
    attribute(selection, 'aria-valuetext', '{width} by {height} pixels', {
      width: String(pixels.width),
      height: String(pixels.height),
    });
    const whole = sameRegion(region, WHOLE_PICTURE);
    button('whole').setAttribute('aria-pressed', String(whole));
    const visible = request?.visible;
    button('visible').setAttribute('aria-pressed', String(Boolean(visible && sameRegion(region, visible))));
    // Bottom-edge selections keep their size label inside the frame.
    selection.toggleAttribute('data-label-inside', region.y + region.height > 0.9);
  }

  function renderDrawings(): void {
    const shapes = request?.shapes ?? [];
    const on = includeDrawings && shapes.length > 0;
    drawings.toggleAttribute('hidden', !on);
    if (on) host.renderShapes(drawings, shapes);
    button('drawings').setAttribute('aria-pressed', String(includeDrawings));
  }

  /** The frozen image takes the largest size of its proportions inside the body. */
  function layout(): void {
    if (!frozen || section.hidden) return;
    const style = getComputedStyle(body);
    const width = body.clientWidth - Number.parseFloat(style.paddingLeft) - Number.parseFloat(style.paddingRight);
    const height = body.clientHeight - Number.parseFloat(style.paddingTop) - Number.parseFloat(style.paddingBottom);
    if (!(width > 0 && height > 0)) return;
    const ratio = Math.min(width / frozen.width, height / frozen.height);
    frame.style.width = `${Math.floor(frozen.width * ratio)}px`;
    frame.style.height = `${Math.floor(frozen.height * ratio)}px`;
  }

  function setBusy(busy: boolean, message = ''): void {
    section.setAttribute('aria-busy', String(busy));
    for (const name of ['copy', 'download']) button(name).disabled = busy;
    status.hidden = !message;
    if (message) text(status, message);
    status.toggleAttribute('data-error', !busy && Boolean(message));
  }

  async function open(next: CaptureRequest): Promise<boolean> {
    close();
    const shot = await freezeFrame(next.video);
    if (!shot) {
      host.notify('The video has no image to capture yet.');
      return false;
    }
    const root = section.getRootNode() as Document | ShadowRoot;
    const focused = root.activeElement;
    returnFocus = isElement(focused) && 'focus' in focused ? (focused as HTMLElement) : undefined;
    frozen = shot;
    request = next;
    image.width = shot.width;
    image.height = shot.height;
    image.getContext('2d', { alpha: false })?.drawImage(shot.canvas, 0, 0);
    region = next.visible ? clampRegion(next.visible, MIN_SIZE) : { ...WHOLE_PICTURE };
    includeDrawings = true;
    button('visible').hidden = !next.visible;
    button('drawings').hidden = next.shapes.length === 0;
    prepare();
    text(meta, 'Frozen frame · {time}', { time: clock(shot.time) });
    setBusy(false);
    section.hidden = false;
    host.toggled(true);
    layout();
    renderSelection();
    renderDrawings();
    selection.focus({ preventScroll: true });
    return true;
  }

  function prepare(): Promise<HTMLCanvasElement> {
    if (!frozen || !request) return Promise.reject(new Error('closed'));
    preparing?.abort();
    preparing = new AbortController();
    const pending = readableFrame(frozen, request.sources, preparing.signal);
    source = pending;
    prepared = undefined;
    pending.then(
      canvas => {
        if (source !== pending) return;
        prepared = { width: canvas.width, height: canvas.height };
        renderSelection();
      },
      () => {
        // A failed decode is tried again by the next copy or download.
        if (source === pending) source = undefined;
      },
    );
    return pending;
  }

  function close(): void {
    job?.abort();
    job = undefined;
    preparing?.abort();
    preparing = undefined;
    source = undefined;
    prepared = undefined;
    drag = undefined;
    if (section.hidden) return;
    section.hidden = true;
    frozen = undefined;
    request = undefined;
    image.width = image.height = 0;
    drawings.replaceChildren();
    host.toggled(false);
    if (returnFocus?.isConnected) returnFocus.focus({ preventScroll: true });
    returnFocus = undefined;
  }

  /** The PNG of the selected area, from a readable decode of the frozen instant. */
  async function render(signal: AbortSignal): Promise<Blob> {
    if (!frozen || !request) throw new Error('closed');
    const picture = await (source ?? prepare());
    if (signal.aborted) throw new Error('aborted');
    const size = { width: picture.width, height: picture.height };
    const crop = regionPixels(region, size);
    const output = document.createElement('canvas');
    output.width = crop.width;
    output.height = crop.height;
    const context = output.getContext('2d');
    if (!context) throw new Error('canvas');
    context.drawImage(picture, crop.x, crop.y, crop.width, crop.height, 0, 0, crop.width, crop.height);
    if (includeDrawings && request.shapes.length) {
      context.translate(-crop.x, -crop.y);
      context.lineJoin = 'round';
      for (const shape of request.shapes) {
        const style = shapeStyle(shape, size);
        context.globalAlpha = style.opacity;
        context.strokeStyle = shape.color;
        context.lineWidth = style.width;
        context.lineCap = style.cap;
        context.stroke(new Path2D(shapePath(shape, size)));
      }
    }
    return new Promise((resolve, reject) =>
      output.toBlob(blob => (blob ? resolve(blob) : reject(new Error('encode'))), 'image/png'),
    );
  }

  const failure = (error: unknown) =>
    error instanceof Error && error.message === 'unreadable'
      ? 'This video doesn’t allow reading its image. Nothing was captured.'
      : 'The image couldn’t be prepared. Try again.';

  async function copy(): Promise<void> {
    if (!frozen || job) return;
    const controller = new AbortController();
    job = controller;
    setBusy(true, 'Preparing the image…');
    const owner = section.ownerDocument.defaultView;
    const blob = render(controller.signal);
    try {
      const clipboard = owner?.navigator.clipboard;
      const Item = owner?.ClipboardItem;
      if (!clipboard || !Item) throw new Error('clipboard');
      // A promise keeps the click's user activation while the frame is decoded.
      await clipboard.write([new Item({ 'image/png': blob })]);
      if (controller.signal.aborted) return;
      job = undefined;
      close();
      host.notify('Image copied.');
    } catch {
      if (controller.signal.aborted) return;
      job = undefined;
      const reason = await blob.then(
        () => undefined,
        (problem: unknown) => problem,
      );
      setBusy(false, reason ? failure(reason) : 'The browser refused to copy the image. Download it instead.');
    }
  }

  async function download(): Promise<void> {
    if (!frozen || !request || job) return;
    const controller = new AbortController();
    job = controller;
    setBusy(true, 'Preparing the image…');
    try {
      const blob = await render(controller.signal);
      if (controller.signal.aborted) return;
      const owner = section.ownerDocument;
      const url = URL.createObjectURL(blob);
      const link = owner.createElement('a');
      link.href = url;
      link.download = `${captureName(request.nameParts, frozen?.time ?? 0)}.png`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 30_000);
      job = undefined;
      close();
      host.notify('Download started.');
    } catch (error) {
      if (controller.signal.aborted) return;
      job = undefined;
      setBusy(false, failure(error));
    }
  }

  // ---- pointer: draw a new selection, move it, or resize it by a handle
  const framePoint = (event: PointerEvent) => {
    const rect = frame.getBoundingClientRect();
    return {
      x: Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width)),
      y: Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height)),
    };
  };

  function resize(start: Rect, handle: Handle, dx: number, dy: number): Rect {
    let left = start.x;
    let top = start.y;
    let right = start.x + start.width;
    let bottom = start.y + start.height;
    if (handle.includes('w')) left = Math.min(right - MIN_SIZE, Math.max(0, left + dx));
    if (handle.includes('e')) right = Math.max(left + MIN_SIZE, Math.min(1, right + dx));
    if (handle.includes('n')) top = Math.min(bottom - MIN_SIZE, Math.max(0, top + dy));
    if (handle.includes('s')) bottom = Math.max(top + MIN_SIZE, Math.min(1, bottom + dy));
    return { x: left, y: top, width: right - left, height: bottom - top };
  }

  frame.addEventListener('pointerdown', event => {
    if (event.button !== 0 || !frozen || job) return;
    const target = event.target;
    const handle = isElement(target)
      ? (target.closest<HTMLElement>('[data-handle]')?.dataset.handle as Handle | undefined)
      : undefined;
    const point = framePoint(event);
    // Inside the selection a drag moves it, except when it is the whole image (nowhere to go): it draws a new one.
    const inside = isElement(target) && selection.contains(target) && !sameRegion(region, WHOLE_PICTURE);
    const mode = handle ?? (inside ? 'move' : 'create');
    drag = { mode, start: mode === 'create' ? { ...point, width: 0, height: 0 } : { ...region }, ...point, id: event.pointerId };
    frame.setPointerCapture(event.pointerId);
    frame.toggleAttribute('data-dragging', true);
    event.preventDefault();
    selection.focus({ preventScroll: true });
  });
  frame.addEventListener('pointermove', event => {
    if (!drag || event.pointerId !== drag.id) return;
    const point = framePoint(event);
    const dx = point.x - drag.x;
    const dy = point.y - drag.y;
    if (drag.mode === 'create') {
      // Below a few pixels it is a click, not a selection: keep the current one.
      const rect = frame.getBoundingClientRect();
      if (Math.abs(dx * rect.width) < 4 && Math.abs(dy * rect.height) < 4) return;
      region = clampRegion({ x: drag.x, y: drag.y, width: dx, height: dy }, MIN_SIZE);
    } else if (drag.mode === 'move') {
      const x = Math.min(1 - drag.start.width, Math.max(0, drag.start.x + dx));
      const y = Math.min(1 - drag.start.height, Math.max(0, drag.start.y + dy));
      region = { ...drag.start, x, y };
    } else {
      region = resize(drag.start, drag.mode, dx, dy);
    }
    renderSelection();
  });
  const endDrag = (event: PointerEvent) => {
    if (!drag || event.pointerId !== drag.id) return;
    drag = undefined;
    frame.removeAttribute('data-dragging');
  };
  frame.addEventListener('pointerup', endDrag);
  frame.addEventListener('pointercancel', endDrag);

  // ---- keyboard: the workshop owns its keys (data-own-keys); Escape closes it through the player's layers
  section.addEventListener('keydown', event => {
    if (!frozen) return;
    const target = event.target;
    if (event.key === 'Enter' && !(isElement(target) && target.matches('button'))) {
      event.preventDefault();
      void copy();
      return;
    }
    if (!(isElement(target) && target === selection)) return;
    const step = event.shiftKey ? 0.05 : 0.01;
    const moves: Record<string, [number, number]> = {
      ArrowLeft: [-step, 0],
      ArrowRight: [step, 0],
      ArrowUp: [0, -step],
      ArrowDown: [0, step],
    };
    const move = moves[event.key];
    if (!move) return;
    event.preventDefault();
    const [dx, dy] = move;
    if (event.altKey) region = resize(region, 'se', dx, dy);
    else {
      region = {
        ...region,
        x: Math.min(1 - region.width, Math.max(0, region.x + dx)),
        y: Math.min(1 - region.height, Math.max(0, region.y + dy)),
      };
    }
    renderSelection();
  });

  section.addEventListener('click', event => {
    const target = event.target;
    const name = isElement(target) ? target.closest<HTMLElement>('[data-capture]')?.dataset.capture : undefined;
    if (!name || !frozen) return;
    if (name === 'cancel') close();
    else if (name === 'copy') void copy();
    else if (name === 'download') void download();
    else if (name === 'whole') region = { ...WHOLE_PICTURE };
    else if (name === 'visible' && request?.visible) region = clampRegion(request.visible, MIN_SIZE);
    else if (name === 'drawings') {
      includeDrawings = !includeDrawings;
      renderDrawings();
    }
    if (name === 'whole' || name === 'visible') renderSelection();
  });

  return { open, close, isOpen: () => !section.hidden, layout };
}

/** `author-1234-0m12s`: who, which post and when, without characters file systems refuse. */
export function captureName(parts: readonly (string | undefined)[], time: number): string {
  const minutes = Math.floor(time / 60);
  const seconds = Math.floor(time % 60);
  const stem = parts
    .filter((part): part is string => Boolean(part))
    .join('-')
    .replace(/[^\w.-]+/g, '_')
    .slice(0, 80);
  return `${stem || 'scrollkit'}-${minutes}m${String(seconds).padStart(2, '0')}s`;
}
