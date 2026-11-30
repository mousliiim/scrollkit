/**
 * Playback rate control. Live changes are ramped over animation frames so the browser's pitch-preserving
 * time stretcher settles between steps instead of producing audio artifacts.
 */
import { MAX_RATE, MIN_RATE } from '@scrollkit/protocol';

export { MAX_RATE, MIN_RATE };

const SAMPLE_MS = 48;
const SETTLE_DISTANCE = 0.03;

/** Clamps a rate to [0.25, 2] with hundredth precision; 1 for non-numbers. */
export function normalizeRate(value: unknown): number {
  const rate = Number(value);
  return Number.isFinite(rate) ? Math.max(MIN_RATE, Math.min(MAX_RATE, Math.round(rate * 100) / 100)) : 1;
}

export interface RateRamp {
  cancel(): void;
  /** Applies a rate immediately. */
  snap(video: HTMLMediaElement | undefined, value: number): void;
  /** Moves towards a rate over the next frames while the video plays. */
  set(video: HTMLMediaElement | undefined, value: number): void;
}

interface RampState {
  video: HTMLMediaElement;
  owner: Window;
  sampledAt: number;
  target: number;
  frame?: number | undefined;
}

export function createRateRamp(): RateRamp {
  let current: RampState | undefined;

  function cancel(): void {
    if (current?.frame !== undefined) current.owner.cancelAnimationFrame(current.frame);
    current = undefined;
  }

  function apply(video: HTMLMediaElement, rate: number): void {
    if (video.playbackRate !== rate) video.playbackRate = rate;
  }

  function remember(video: HTMLMediaElement, rate: number): void {
    if (video.defaultPlaybackRate !== rate) video.defaultPlaybackRate = rate;
  }

  function snap(video: HTMLMediaElement | undefined, value: number): void {
    cancel();
    if (!video) return;
    const rate = normalizeRate(value);
    video.preservesPitch = true;
    apply(video, rate);
    remember(video, rate);
  }

  function sample(state: RampState, now: number): void {
    state.frame = undefined;
    const { video, target, owner } = state;
    const distance = target - video.playbackRate;
    if (video.paused || distance === 0 || now - state.sampledAt >= SAMPLE_MS) {
      // Coalesce drag events and let the audio time stretcher settle between rate changes.
      const next =
        video.paused || Math.abs(distance) <= SETTLE_DISTANCE ? target : normalizeRate(video.playbackRate + distance * 0.55);
      apply(video, next);
      state.sampledAt = now;
      if (next === target) {
        remember(video, target);
        return;
      }
    }
    state.frame = owner.requestAnimationFrame(time => sample(state, time));
  }

  function set(video: HTMLMediaElement | undefined, value: number): void {
    const owner = video?.ownerDocument.defaultView;
    if (!video || !owner || video.paused || video.ownerDocument.hidden) {
      snap(video, value);
      return;
    }
    if (current?.video !== video) {
      cancel();
      video.preservesPitch = true;
      current = { video, owner, sampledAt: Number.NEGATIVE_INFINITY, target: normalizeRate(value) };
    }
    const state = current;
    state.target = normalizeRate(value);
    state.frame ??= state.owner.requestAnimationFrame(now => sample(state, now));
  }

  return { cancel, snap, set };
}
