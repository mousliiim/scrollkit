/**
 * Quality controller of one receiver in `auto` mode. Progressive MP4 cannot switch quality seamlessly, so the
 * controller only moves a resolution ceiling that the planner applies to the next media (or to a reload after a
 * real problem). Hysteresis: it steps down quickly after buffering and steps up slowly after clean playback with
 * spare throughput, never more than one rung at a time and not more often than `holdMs`.
 */

/** Short-side rungs, in pixels. */
export const QUALITY_LADDER = [240, 360, 480, 540, 720, 1080, 1440, 2160] as const;

/** Typical bitrates of X-like H.264 renditions per rung, used when a source does not report its bitrate. */
const TYPICAL_BITRATE: Record<number, number> = {
  240: 400_000,
  360: 800_000,
  480: 1_200_000,
  540: 1_600_000,
  720: 2_200_000,
  1080: 5_000_000,
  1440: 9_000_000,
  2160: 16_000_000,
};

export const typicalBitrate = (side: number): number => {
  const rung = QUALITY_LADDER.find(value => value >= side) ?? 2160;
  return TYPICAL_BITRATE[rung] ?? 16_000_000;
};

export interface PlaybackSample {
  /** Short side of the source that played (0 when unknown). */
  side: number;
  playingMs: number;
  bufferingMs: number;
  stalls: number;
  /** Bits per second observed while delivering that media to the receiver (0 = unknown). */
  throughput: number;
  droppedFrames?: number;
  decodedFrames?: number;
}

export interface QualityController {
  /** Current ceiling (short side); Infinity when nothing limits quality. */
  ceiling(): number;
  observe(sample: PlaybackSample): void;
  reset(): void;
}

export interface QualityOptions {
  now?: () => number;
  /** Minimum time between two changes. */
  holdMs?: number;
  /** Buffering share of playing time that triggers a step down. */
  bufferingRatio?: number;
  /** Spare throughput factor (against the next rung's bitrate) needed to step up. */
  upgradeFactor?: number;
  /** Clean samples in a row needed to step up. */
  cleanSamples?: number;
}

export function createQualityController({
  now = Date.now,
  holdMs = 15_000,
  bufferingRatio = 0.08,
  upgradeFactor = 1.6,
  cleanSamples = 2,
}: QualityOptions = {}): QualityController {
  let ceiling = Number.POSITIVE_INFINITY;
  let changedAt = Number.NEGATIVE_INFINITY;
  let clean = 0;

  const below = (side: number) => [...QUALITY_LADDER].reverse().find(rung => rung < side) ?? QUALITY_LADDER[0];
  const above = (side: number) => QUALITY_LADDER.find(rung => rung > side);

  return {
    ceiling: () => ceiling,
    observe(sample) {
      const played = sample.playingMs + sample.bufferingMs;
      if (played < 1500) return;
      const dropped =
        sample.decodedFrames && sample.droppedFrames !== undefined && sample.decodedFrames > 60
          ? sample.droppedFrames / sample.decodedFrames
          : 0;
      const struggling = sample.bufferingMs / played > bufferingRatio || sample.stalls >= 2 || dropped > 0.15;
      const time = now();
      if (struggling) {
        clean = 0;
        if (time - changedAt < holdMs / 3 || !sample.side) return;
        // Step below what was playing, not below an older ceiling: a rung at a time.
        const next = below(Math.min(sample.side, ceiling));
        if (next < ceiling) {
          ceiling = next;
          changedAt = time;
        }
        return;
      }
      clean++;
      if (!Number.isFinite(ceiling) || clean < cleanSamples || time - changedAt < holdMs) return;
      const next = above(ceiling);
      if (!next) {
        ceiling = Number.POSITIVE_INFINITY;
        changedAt = time;
        return;
      }
      if (sample.throughput && sample.throughput < typicalBitrate(next) * upgradeFactor) return;
      ceiling = next === QUALITY_LADDER.at(-1) ? Number.POSITIVE_INFINITY : next;
      changedAt = time;
      clean = 0;
    },
    reset() {
      ceiling = Number.POSITIVE_INFINITY;
      changedAt = Number.NEGATIVE_INFINITY;
      clean = 0;
    },
  };
}

/** Exponentially weighted throughput estimate from delivery samples (bytes over milliseconds). */
export interface ThroughputEstimator {
  add(bytes: number, milliseconds: number): void;
  /** Bits per second, 0 until a meaningful sample was seen. */
  value(): number;
  samples(): number;
}

export function createThroughputEstimator({ alpha = 0.3, minBytes = 128 * 1024, minMs = 40 } = {}): ThroughputEstimator {
  let estimate = 0;
  let count = 0;
  return {
    add(bytes, milliseconds) {
      if (bytes < minBytes || milliseconds < minMs || !Number.isFinite(bytes) || !Number.isFinite(milliseconds)) return;
      const sample = (bytes * 8 * 1000) / milliseconds;
      estimate = count ? estimate * (1 - alpha) + sample * alpha : sample;
      count++;
    },
    value: () => Math.round(estimate),
    samples: () => count,
  };
}

/** Delay before retry `attempt` (0-based): exponential with "equal jitter", bounded by `max`. */
export function backoffDelay(attempt: number, { base = 500, max = 15_000, random = Math.random } = {}): number {
  const exponential = Math.min(max, base * 2 ** Math.max(0, Math.min(attempt, 20)));
  return Math.round(exponential / 2 + (random() * exponential) / 2);
}
