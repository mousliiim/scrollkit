/**
 * Gestures of the touch pad, recognized from pointer events (no DOM here, so the rules are unit tested).
 *
 * One finger: a tap plays or pauses; a vertical swipe changes video (up: next, like a vertical feed); a horizontal
 * drag scrubs through the video. While the desktop picture is zoomed, one finger pans it instead, so moving
 * around the picture never changes video by accident. Two fingers: pinching zooms, moving both fingers together
 * scrolls the panel open beside the video on the computer (the trackpad convention).
 *
 * A gesture commits to one meaning once the finger has clearly moved (`SLOP`), so small wobbles at the start never
 * trigger anything, and it never changes meaning afterwards.
 */

/** Movement (px) under which a touch is still a tap. */
export const SLOP = 10;
/** A tap is shorter than this (ms). */
export const TAP_MS = 350;
/** Vertical travel (px) that changes video on release… */
export const SWIPE_DISTANCE = 72;
/** …or a shorter flick, faster than this (px/ms) and longer than `FLICK_DISTANCE`. */
export const FLICK_SPEED = 0.45;
export const FLICK_DISTANCE = 28;
/** Relative change of the distance between two fingers that starts a pinch. */
export const PINCH_START = 0.06;
/** …and at least this change (px), so small hands on small pads still pinch deliberately. */
export const PINCH_MIN_PX = 12;
/** Travel (px) of two fingers together that starts a scroll. */
export const SCROLL_START = 10;

export type GestureEvent =
  | { type: 'tap' }
  /** A vertical drag in progress (visual feedback only). */
  | { type: 'drag'; dy: number }
  | { type: 'swipe'; direction: 'next' | 'previous' }
  /** A vertical drag released too short to change video. */
  | { type: 'drag-cancel' }
  | { type: 'scrub'; dx: number }
  | { type: 'scrub-end'; dx: number }
  | { type: 'scrub-cancel' }
  /** Incremental movement (px) of one finger on a zoomed picture. */
  | { type: 'pan'; dx: number; dy: number }
  | { type: 'pan-end' }
  /** Pinch from its start: scale factor and movement (px) of the point between the fingers. */
  | { type: 'pinch'; scale: number; dx: number; dy: number }
  | { type: 'pinch-end' }
  /** Incremental vertical movement (px) of two fingers moving together. */
  | { type: 'scroll'; dy: number }
  | { type: 'scroll-end' };

interface Touch {
  x: number;
  y: number;
}

type Mode = 'pending' | 'vertical' | 'scrub' | 'pan' | 'two-pending' | 'pinch' | 'scroll' | 'done';

export interface GestureRecognizer {
  down(id: number, x: number, y: number, time: number): void;
  move(id: number, x: number, y: number, time: number): void;
  up(id: number, x: number, y: number, time: number): void;
  cancel(id: number): void;
  /** Whether one finger pans the picture (the desktop picture is zoomed). Read when a gesture starts. */
  setZoomed(zoomed: boolean): void;
  /** Forgets fingers whose end never arrived (call when a new touch starts with no other finger down). */
  reset(): void;
}

const distance = (a: Touch, b: Touch) => Math.hypot(a.x - b.x, a.y - b.y);
const middle = (a: Touch, b: Touch): Touch => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

export function createGestureRecognizer(emit: (event: GestureEvent) => void): GestureRecognizer {
  const touches = new Map<number, Touch>();
  let zoomed = false;
  let mode: Mode = 'done';
  let start: Touch & { time: number } = { x: 0, y: 0, time: 0 };
  let last: Touch = { x: 0, y: 0 };
  /** Recent samples of the single finger, for the flick speed. */
  let samples: { y: number; time: number }[] = [];
  let pair: { distance: number; middle: Touch; lastMiddle: Touch } | undefined;

  /** Ends whatever one-finger gesture was running (a second finger came, or the touch was cancelled). */
  function abandonSingle(): void {
    if (mode === 'vertical') emit({ type: 'drag-cancel' });
    else if (mode === 'scrub') emit({ type: 'scrub-cancel' });
    else if (mode === 'pan') emit({ type: 'pan-end' });
  }

  function endPair(): void {
    if (mode === 'pinch') emit({ type: 'pinch-end' });
    else if (mode === 'scroll') emit({ type: 'scroll-end' });
  }

  function startPair(): void {
    const [a, b] = [...touches.values()];
    if (!a || !b) return;
    const center = middle(a, b);
    pair = { distance: Math.max(1, distance(a, b)), middle: center, lastMiddle: center };
    mode = 'two-pending';
  }

  const recognizer: GestureRecognizer = {
    setZoomed(value) {
      zoomed = value;
    },
    reset() {
      if (pair) endPair();
      else if (touches.size) abandonSingle();
      touches.clear();
      pair = undefined;
      mode = 'done';
    },
    down(id, x, y, time) {
      touches.set(id, { x, y });
      if (touches.size === 1) {
        mode = 'pending';
        start = { x, y, time };
        last = { x, y };
        samples = [{ y, time }];
        return;
      }
      if (touches.size === 2 && (mode === 'pending' || mode === 'vertical' || mode === 'scrub' || mode === 'pan')) {
        abandonSingle();
        startPair();
        return;
      }
      // A third finger: the gesture stops meaning anything until every finger is lifted.
      if (touches.size > 2) {
        endPair();
        mode = 'done';
      }
    },
    move(id, x, y, time) {
      const touch = touches.get(id);
      if (!touch) return;
      touch.x = x;
      touch.y = y;
      if (pair && (mode === 'two-pending' || mode === 'pinch' || mode === 'scroll')) {
        const [a, b] = [...touches.values()];
        if (!a || !b) return;
        const center = middle(a, b);
        const scale = distance(a, b) / pair.distance;
        if (mode === 'two-pending') {
          // Each finger reports its own moves, so a scroll briefly looks like a small pinch between two events:
          // a pinch needs the spread to change more than the fingers travel together, and the reverse for a scroll.
          const spread = Math.abs(distance(a, b) - pair.distance);
          const travel = Math.hypot(center.x - pair.middle.x, center.y - pair.middle.y);
          if (Math.abs(scale - 1) > PINCH_START && spread > PINCH_MIN_PX && spread > travel) mode = 'pinch';
          else if (Math.abs(center.y - pair.middle.y) > SCROLL_START && travel >= spread) mode = 'scroll';
          else return;
        }
        if (mode === 'pinch') {
          emit({ type: 'pinch', scale, dx: center.x - pair.middle.x, dy: center.y - pair.middle.y });
        } else {
          const dy = center.y - pair.lastMiddle.y;
          if (dy) emit({ type: 'scroll', dy });
        }
        pair.lastMiddle = center;
        return;
      }
      if (touches.size !== 1) return;
      samples.push({ y, time });
      while (samples.length > 2 && time - (samples[0]?.time ?? time) > 100) samples.shift();
      const dx = x - start.x;
      const dy = y - start.y;
      if (mode === 'pending') {
        if (Math.hypot(dx, dy) < SLOP) return;
        if (zoomed) mode = 'pan';
        else if (Math.abs(dy) > Math.abs(dx) * 1.2) mode = 'vertical';
        else if (Math.abs(dx) > Math.abs(dy) * 1.2) mode = 'scrub';
        else if (Math.hypot(dx, dy) < SLOP * 2.4) return;
        else mode = Math.abs(dy) >= Math.abs(dx) ? 'vertical' : 'scrub';
        if (mode === 'pan') last = { x: start.x, y: start.y };
      }
      if (mode === 'vertical') emit({ type: 'drag', dy });
      else if (mode === 'scrub') emit({ type: 'scrub', dx });
      else if (mode === 'pan') {
        emit({ type: 'pan', dx: x - last.x, dy: y - last.y });
        last = { x, y };
      }
    },
    up(id, x, y, time) {
      if (!touches.has(id)) return;
      if (touches.size === 1) recognizer.move(id, x, y, time);
      touches.delete(id);
      if (pair) {
        // Lifting one of two fingers ends the two-finger gesture; the other finger means nothing more.
        endPair();
        pair = undefined;
        mode = 'done';
        return;
      }
      if (touches.size) return;
      const dx = x - start.x;
      const dy = y - start.y;
      if (mode === 'pending') {
        if (time - start.time <= TAP_MS && Math.hypot(dx, dy) < SLOP) emit({ type: 'tap' });
      } else if (mode === 'vertical') {
        const first = samples[0];
        const speed = first && time > first.time ? Math.abs(y - first.y) / (time - first.time) : 0;
        if (Math.abs(dy) >= SWIPE_DISTANCE || (speed >= FLICK_SPEED && Math.abs(dy) >= FLICK_DISTANCE)) {
          emit({ type: 'swipe', direction: dy < 0 ? 'next' : 'previous' });
        } else emit({ type: 'drag-cancel' });
      } else if (mode === 'scrub') emit({ type: 'scrub-end', dx });
      else if (mode === 'pan') emit({ type: 'pan-end' });
      mode = 'done';
    },
    cancel(id) {
      if (!touches.delete(id)) return;
      if (pair) {
        endPair();
        pair = undefined;
      } else abandonSingle();
      mode = 'done';
    },
  };
  return recognizer;
}

/** Keeps the pointer's events on `element` even when the finger leaves it (ignored for pointers the browser ended). */
export function capturePointer(element: Element, pointerId: number): void {
  try {
    element.setPointerCapture(pointerId);
  } catch {
    // The pointer is already gone: its last events still arrive.
  }
}

/**
 * Keeps the browser from scrolling or zooming the page while a finger moves on `element`. iOS Safari otherwise takes
 * over a drag it believes is a scroll and cancels the pointer, even under `touch-action: none`.
 */
export function holdTouches(element: HTMLElement): () => void {
  const stop = (event: Event) => {
    if (event.cancelable) event.preventDefault();
  };
  element.addEventListener('touchmove', stop, { passive: false });
  // Safari's own pinch events (page zoom), which ignore the viewport settings.
  element.addEventListener('gesturestart', stop);
  element.addEventListener('gesturechange', stop);
  return () => {
    element.removeEventListener('touchmove', stop);
    element.removeEventListener('gesturestart', stop);
    element.removeEventListener('gesturechange', stop);
  };
}
