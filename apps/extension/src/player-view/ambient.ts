/**
 * Ambient light of cinema mode: the colors of the video playing now fill the bars beside the picture, inside the
 * stage only.
 *
 * A tiny canvas is painted from the active video a dozen times per second; CSS blurs and scales it so only color
 * remains, never shapes. It holds the whole picture scaled to cover the stage, so the bars take the colors of the
 * content next to them, even when the video carries its own black borders. Each frame is blended over the previous ones, so colors drift smoothly across cuts and from one video to the next.
 * Pixels are never read back (cross-origin videos taint the canvases, which only matters for reading). The loop runs
 * only while cinema is on and the player is shown, and slows down while the video is paused.
 */

const PLAYING_INTERVAL_MS = 80;
const PAUSED_INTERVAL_MS = 400;
/** Weight of a new frame: about a quarter-second for colors to settle. */
const BLEND = 0.2;
/** Width of the canvas; its height follows the stage's proportions. Tiny on purpose: only colors survive. */
const WIDTH = 12;

/** Paints the picture scaled to cover the whole canvas, centered. */
function paintCover(context: CanvasRenderingContext2D, video: HTMLVideoElement): void {
  const { width, height } = context.canvas;
  const scale = Math.max(width / video.videoWidth, height / video.videoHeight);
  const w = video.videoWidth * scale;
  const h = video.videoHeight * scale;
  context.drawImage(video, (width - w) / 2, (height - h) / 2, w, h);
}

/** Follows the host: the light is on while it is shown in cinema mode, or in the tab with `data-ambient-light`. */
export function createAmbient(host: HTMLElement, track: HTMLElement, fill: HTMLCanvasElement): void {
  let active = false;
  let frame: { owner: Window; id: number } | null = null;
  let last = 0;
  let lit = false;

  const setLit = (value: boolean) => {
    if (lit === value) return;
    lit = value;
    host.toggleAttribute('data-ambient', value);
  };

  /** Keeps the canvas in the stage's proportions; a resize clears it, so the next frame lands at full weight. */
  const fit = (): boolean => {
    const box = fill.parentElement;
    if (!box?.clientWidth || !box.clientHeight) return false;
    const height = Math.max(4, Math.round((WIDTH * box.clientHeight) / box.clientWidth));
    if (fill.width === WIDTH && fill.height === height) return false;
    fill.width = WIDTH;
    fill.height = height;
    return true;
  };

  const draw = (video: HTMLVideoElement): boolean => {
    const context = fill.getContext('2d', { alpha: false });
    if (!context) return false;
    const weight = lit && !fit() ? BLEND : 1;
    try {
      context.globalAlpha = weight;
      paintCover(context, video);
    } catch {
      // A video without a decodable frame yet: try again on the next tick.
      return false;
    }
    return true;
  };

  const tick = (now: number) => {
    frame = null;
    if (!active) return;
    const video = track.querySelector<HTMLVideoElement>('.frame.is-active video');
    const interval = video && !video.paused ? PLAYING_INTERVAL_MS : PAUSED_INTERVAL_MS;
    if (video && now - last >= interval) {
      last = now;
      // The first frame lands at full weight; later ones blend (also across videos).
      if (video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0 && draw(video)) setLit(true);
    }
    schedule();
  };

  const schedule = () => {
    if (frame || !active) return;
    const owner = host.ownerDocument.defaultView;
    if (!owner) return;
    frame = { owner, id: owner.requestAnimationFrame(tick) };
  };

  const setActive = (value: boolean) => {
    if (active === value) return;
    active = value;
    if (value) {
      last = 0;
      schedule();
      return;
    }
    if (frame) frame.owner.cancelAnimationFrame(frame.id);
    frame = null;
    setLit(false);
  };
  const sync = () =>
    setActive(
      !host.hidden &&
        (host.hasAttribute('data-cinema') || (host.hasAttribute('data-ambient-light') && !host.hasAttribute('data-floating'))),
    );
  new MutationObserver(sync).observe(host, {
    attributes: true,
    attributeFilter: ['data-cinema', 'data-ambient-light', 'data-floating', 'hidden'],
  });
  sync();
}
