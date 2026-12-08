/**
 * Frames for the capture tool.
 *
 * Freezing draws the frame on screen into a canvas at the video's own resolution: it is immediate and exact
 * (`requestVideoFrameCallback` gives the media time of the frame actually presented). That canvas is enough to show
 * the frozen picture, but the player's videos are cross-origin without CORS, so its pixels cannot be read back.
 *
 * Exporting therefore decodes the same instant again from a separate, CORS-enabled video element that never plays
 * and never touches playback: the platform's best rendition first (sharper than what is on screen when the player
 * picked a lower quality), then the rendition on screen. Both are the platform's own media URLs, already accepted
 * by the adapter. Nothing is re-encoded but the final PNG.
 */

export interface FrozenFrame {
  /** The frame as shown, at the rendition's resolution (may be unreadable: display only). */
  canvas: HTMLCanvasElement;
  /** Media time of the frame, in seconds. */
  time: number;
  width: number;
  height: number;
}

const LOAD_TIMEOUT = 12_000;

/** True when the canvas pixels can be read back (not tainted by cross-origin media). */
export function readable(canvas: HTMLCanvasElement): boolean {
  try {
    canvas.getContext('2d')?.getImageData(0, 0, 1, 1);
    return true;
  } catch {
    return false;
  }
}

function drawFrame(video: HTMLVideoElement, time: number): FrozenFrame {
  const canvas = document.createElement('canvas');
  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;
  canvas.getContext('2d', { alpha: false })?.drawImage(video, 0, 0, canvas.width, canvas.height);
  return { canvas, time, width: canvas.width, height: canvas.height };
}

/** Freezes the frame on screen; undefined when the video has no frame yet. */
export function freezeFrame(video: HTMLVideoElement): Promise<FrozenFrame | undefined> {
  if (video.readyState < 2 || !(video.videoWidth > 0 && video.videoHeight > 0)) return Promise.resolve(undefined);
  if (video.paused || video.ended || typeof video.requestVideoFrameCallback !== 'function') {
    return Promise.resolve(drawFrame(video, video.currentTime));
  }
  // Playing: wait for the next presented frame, whose exact media time is known (a frame at most, ~16–40 ms).
  return new Promise(resolve => {
    let done = false;
    const finish = (time: number) => {
      if (done) return;
      done = true;
      clearTimeout(fallback);
      resolve(drawFrame(video, time));
    };
    const handle = video.requestVideoFrameCallback((_, frame) => finish(frame.mediaTime));
    const fallback = setTimeout(() => {
      video.cancelVideoFrameCallback(handle);
      finish(video.currentTime);
    }, 150);
  });
}

function once(target: EventTarget, type: string, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const cleanup = new AbortController();
    const stop = () => cleanup.abort();
    target.addEventListener(
      type,
      () => {
        stop();
        resolve();
      },
      { signal: cleanup.signal },
    );
    target.addEventListener(
      'error',
      () => {
        stop();
        reject(new Error('media'));
      },
      { signal: cleanup.signal },
    );
    signal.addEventListener(
      'abort',
      () => {
        stop();
        reject(new Error('aborted'));
      },
      { signal: cleanup.signal },
    );
  });
}

/** Decodes the frame at `time` from `url` with CORS, into a readable canvas. */
async function decodeAt(url: string, time: number, signal: AbortSignal): Promise<HTMLCanvasElement> {
  const video = document.createElement('video');
  video.crossOrigin = 'anonymous';
  video.muted = true;
  video.preload = 'auto';
  video.playsInline = true;
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), LOAD_TIMEOUT);
  const stop = AbortSignal.any([signal, timeout.signal]);
  try {
    const loaded = once(video, 'loadeddata', stop);
    video.src = url;
    await loaded;
    // Just past the frame's start, so rounding never lands on the frame before.
    const target = Math.min(Math.max(0, time + 0.001), Math.max(0, video.duration - 0.001));
    if (Math.abs(video.currentTime - target) > 0.0005) {
      const seeked = once(video, 'seeked', stop);
      video.currentTime = target;
      await seeked;
    }
    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    canvas.getContext('2d', { alpha: false })?.drawImage(video, 0, 0, canvas.width, canvas.height);
    if (!(canvas.width > 0) || !readable(canvas)) throw new Error('unreadable');
    return canvas;
  } finally {
    clearTimeout(timer);
    video.removeAttribute('src');
    video.load();
  }
}

/**
 * A readable copy of the frozen frame, as sharp as the platform serves it. Tries `sources` in order (best rendition
 * first); the frozen canvas itself when it is readable and no larger source answers. Rejects when no source allows
 * reading its pixels: the caller says so, it never pretends.
 */
export async function readableFrame(
  frozen: FrozenFrame,
  sources: readonly string[],
  signal: AbortSignal,
): Promise<HTMLCanvasElement> {
  const own = readable(frozen.canvas) ? frozen.canvas : undefined;
  for (const url of sources) {
    if (signal.aborted) break;
    try {
      const canvas = await decodeAt(url, frozen.time, signal);
      // Same picture: only a larger (or, without a readable frozen frame, any) decode is worth it.
      if (!own || canvas.height > own.height) return canvas;
      break;
    } catch {
      // Next source.
    }
  }
  if (own) return own;
  throw new Error(signal.aborted ? 'aborted' : 'unreadable');
}
