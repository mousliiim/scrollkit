/**
 * Clock of the external screen. Estimates where the desktop video is now from its last sample and decides whether
 * the screen should seek (large drift) or nudge its rate (small drift) to catch up.
 *
 * Written in ES5 style (`var`, function declarations, global `isFinite`): the universal screen runtime that runs on
 * TV and console browsers imports this file and is compiled to ES5. Modern code imports it too, so both runtimes
 * share one synchronization engine.
 */

export interface ClockSample {
  paused: boolean;
  rate: number;
  /** Milliseconds between the desktop sample and the moment the relay sent it. */
  age: number;
  media: { time: number; duration: number; stalled?: boolean; loop?: boolean };
}

export interface ClockPlan {
  running: boolean;
  rate: number;
  /** Set when the screen must jump to this position. */
  seek?: number;
  /** Signed difference (seconds) between where the desktop is and where the screen is. */
  drift: number;
}

export interface ClockOptions {
  /** The receiver cannot change `playbackRate` reliably: never nudge, seek with a wider tolerance instead. */
  noRateControl?: boolean;
}

/** Drift beyond which the screen seeks: generous while playing (seeking stalls TVs), tight while paused. */
var SEEK_TOLERANCE_PLAYING = 1.25;
var SEEK_TOLERANCE_PLAYING_WITHOUT_RATE = 2;
var SEEK_TOLERANCE_PAUSED = 0.16;
var NUDGE_THRESHOLD = 0.12;
var MAX_NUDGE = 0.045;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function wrap(value: number, length: number): number {
  return ((value % length) + length) % length;
}

/**
 * Playback rate that slowly absorbs `drift` (seconds, positive when the screen is behind), in steps of 2 % so a
 * receiver changes its rate rarely: some TV decoders flush their pipeline on every `playbackRate` change.
 */
export function nudgedRate(rate: number, drift: number): number {
  if (Math.abs(drift) < NUDGE_THRESHOLD) return rate;
  var step = Math.round(clamp(drift * 0.075, -MAX_NUDGE, MAX_NUDGE) / 0.02) * 0.02;
  return clamp(Math.round(rate * (1 + step) * 100) / 100, 0.25, 2);
}

/**
 * @param elapsed milliseconds since the sample was received on the screen (plus the estimated one-way delay)
 * @param currentTime current position of the screen video
 * @param duration duration known by the screen video (may be NaN before metadata)
 */
export function screenClock(
  sample: ClockSample,
  elapsed: number,
  currentTime: number,
  duration: number,
  forceSeek?: boolean,
  options?: ClockOptions,
): ClockPlan {
  var media = sample.media;
  var rate = sample.rate;
  var noRate = Boolean(options && options.noRateControl);
  var running = !sample.paused && !media.stalled;
  var length = isFinite(duration) && duration > 0 ? duration : media.duration;
  var sinceSample = clamp(sample.age + elapsed, 0, 8000) / 1000;
  var estimated = media.time + (running ? sinceSample * rate : 0);
  var looping = media.loop !== false;
  if (!looping && length > 0 && estimated >= length) running = false;
  var target = length > 0 ? (running && looping ? wrap(estimated, length) : Math.min(estimated, length)) : estimated;
  var drift = target - currentTime;
  if (running && looping && length > 0) drift = wrap(drift + length / 2, length) - length / 2;

  var tolerance = running ? (noRate ? SEEK_TOLERANCE_PLAYING_WITHOUT_RATE : SEEK_TOLERANCE_PLAYING) : SEEK_TOLERANCE_PAUSED;
  if ((forceSeek && Math.abs(target - currentTime) > 0.045) || Math.abs(drift) >= tolerance) {
    return { running: running, seek: target, rate: rate, drift: drift };
  }

  // Keep the decoder on its current buffer for small differences between the two clocks.
  var adjustment =
    running && !forceSeek && !noRate && Math.abs(drift) >= NUDGE_THRESHOLD ? clamp(drift * 0.075, -MAX_NUDGE, MAX_NUDGE) : 0;
  return { running: running, rate: clamp(Math.round(rate * (1 + adjustment) * 100) / 100, 0.25, 2), drift: drift };
}
