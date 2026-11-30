/**
 * Playback Planner: decides, for one media and one receiver, which source to play first and in which order to fall
 * back. Pure and deterministic: the relay calls it with what it knows (descriptor, receiver profile, what failed,
 * observed throughput, quality mode) and gets an ordered plan or an explicit, explained refusal.
 *
 * Strategy order: direct play of a compatible source → other compatible sources (alternatives) → explicit failure.
 * Remux and transcoding are extension points (see docs/MEDIA-ENGINE.md); no provider ships, so the planner never
 * pretends a conversion is available.
 */
import type { MediaDelivery, MediaDescriptor, MediaVariant } from '@scrollkit/platform-sdk';
import type { CapabilityState, MediaProbe, QualityMode, ReceiverCapabilities } from '@scrollkit/protocol';

export type Compatibility = 'yes' | 'maybe' | 'no';

export interface PlannedSource {
  variant: MediaVariant;
  compatibility: Compatibility;
  /** The probe that decided the compatibility (null when the delivery itself is impossible). */
  probe: MediaProbe | null;
}

/** Machine-readable reasons; interfaces translate them. */
export type PlanReason =
  | 'best-fit'
  | 'display'
  | 'throughput'
  | 'data-saver'
  | 'original'
  | 'quality'
  | 'compatibility'
  | 'untested-format'
  | 'restricted'
  | 'no-sources'
  | 'codec-unsupported'
  | 'delivery-unsupported'
  | 'all-failed';

export type PlaybackPlan =
  | { strategy: 'direct'; order: PlannedSource[]; reason: PlanReason }
  | { strategy: 'unsupported' | 'unavailable'; order: PlannedSource[]; reason: PlanReason };

export interface PlanInput {
  descriptor: MediaDescriptor;
  receiver: ReceiverCapabilities;
  mode: QualityMode;
  /** Observed throughput to this receiver in bits per second (0 = unknown). */
  throughput?: number;
  /** Variant ids that already failed for this media on this receiver. */
  failed?: ReadonlySet<string>;
  /** Probe states learned from real playback on this receiver; they override the declared ones. */
  learned?: Partial<Record<MediaProbe, CapabilityState>>;
  /** Short-side ceiling chosen by the quality controller in `auto` mode (0 or Infinity = none). */
  ceiling?: number;
  /** Deliveries the relay can serve for this platform. */
  deliveries: readonly MediaDelivery[];
  /** The receiver identifies itself as a television. Its decoder still decides what actually works. */
  television?: boolean;
}

/** The probe that tells whether a receiver can play a variant. */
export function probeFor(variant: MediaVariant): MediaProbe | null {
  if (variant.delivery === 'hls') return 'hls';
  if (variant.delivery !== 'progressive') return null;
  const { container, videoCodec } = variant;
  if (container === 'mp4') {
    if (videoCodec === 'avc') return shortSide(variant) && shortSide(variant) <= 480 ? 'mp4/avc-baseline' : 'mp4/avc';
    if (videoCodec === 'hevc') return 'mp4/hevc';
    if (videoCodec === 'av1') return 'mp4/av1';
    if (videoCodec === 'vp9') return 'mp4/vp9';
    return 'mp4';
  }
  if (container === 'webm') {
    if (videoCodec === 'vp8') return 'webm/vp8';
    if (videoCodec === 'vp9') return 'webm/vp9';
    return 'webm';
  }
  return null;
}

/** Shortest side in pixels (the `720p` of a vertical 720×1280 video), 0 when unknown. */
export const shortSide = (variant: Pick<MediaVariant, 'width' | 'height'>): number =>
  variant.width && variant.height ? Math.min(variant.width, variant.height) : 0;

const STATE_RANK: Record<CapabilityState, Compatibility> = {
  confirmed: 'yes',
  supported: 'yes',
  unknown: 'maybe',
  unsupported: 'no',
  failed: 'no',
};

function compatibility(variant: MediaVariant, input: PlanInput): { compatibility: Compatibility; probe: MediaProbe | null } {
  if (!input.deliveries.includes(variant.delivery)) return { compatibility: 'no', probe: null };
  const probe = probeFor(variant);
  if (!probe) return { compatibility: 'no', probe: null };
  const state = (probe: MediaProbe): CapabilityState => input.learned?.[probe] ?? input.receiver.media[probe] ?? 'unknown';
  const probeState = state(probe);
  let result = STATE_RANK[probeState];
  // A baseline H.264 probe that is unknown can borrow the answer of the general H.264 probe, and vice versa.
  if (result === 'maybe' && (probe === 'mp4/avc-baseline' || probe === 'mp4/avc')) {
    result = STATE_RANK[state(probe === 'mp4/avc' ? 'mp4/avc-baseline' : 'mp4/avc')] === 'yes' ? 'yes' : result;
  }
  // An inferred AVC codec identifies a family, without telling us the profile, level or audio configuration.
  // The sample probe (or a different file that failed it) cannot rule out this rendition.
  if (
    result === 'no' &&
    (probe === 'mp4/avc' || probe === 'mp4/avc-baseline') &&
    (variant.codecSource === 'inferred' || input.television) &&
    (input.television || state('mp4') !== 'unsupported' || probeState === 'failed')
  ) {
    result = 'maybe';
  }
  if (input.television && probe === 'mp4' && result === 'no') result = 'maybe';
  // Inferred or unknown codecs only reach `maybe`, so a declared match always ranks first.
  if (result === 'yes' && (variant.codecSource === 'unknown' || probe === 'mp4' || probe === 'webm' || probe === 'hls')) {
    result = state(probe) === 'confirmed' ? 'yes' : 'maybe';
  }
  return { compatibility: result, probe };
}

/** Target short side for a mode, from the display and the controller's ceiling. */
function target(input: PlanInput): { height: number; reason: PlanReason } {
  const { receiver, mode } = input;
  if (mode === 'original' || mode === 'quality') return { height: Number.POSITIVE_INFINITY, reason: mode };
  if (mode === 'data-saver') return { height: 360, reason: 'data-saver' };
  if (mode === 'compatibility') return { height: 480, reason: 'compatibility' };
  const { width, height, pixelRatio } = receiver.display;
  const display = width && height ? Math.min(width, height) * (pixelRatio || 1) : 1080;
  const ceiling = input.ceiling && Number.isFinite(input.ceiling) ? input.ceiling : Number.POSITIVE_INFINITY;
  if (receiver.network.saveData) return { height: Math.min(480, display, ceiling), reason: 'data-saver' };
  // Allow a little above the display (a 1080p screen still gets a 1080×1920 vertical video).
  const fromDisplay = display * 1.1;
  if (input.television && Math.min(fromDisplay, ceiling) > 720) return { height: 720, reason: 'compatibility' };
  return ceiling < fromDisplay ? { height: ceiling, reason: 'throughput' } : { height: fromDisplay, reason: 'display' };
}

/**
 * Orders sources: the best one under the target first, then lower ones (descending), then higher ones (ascending),
 * then sources of unknown size; `yes` before `maybe`, progressive before HLS.
 */
function rank(candidates: PlannedSource[], input: PlanInput, limit: number): PlannedSource[] {
  const maxBitrate = input.throughput && input.mode === 'auto' ? input.throughput * 0.75 : Number.POSITIVE_INFINITY;
  const fits = (source: PlannedSource) => {
    const side = shortSide(source.variant);
    const bitrate = source.variant.bitrate ?? 0;
    return side > 0 && side <= limit && bitrate <= maxBitrate;
  };
  const preferAvc = (input.television && input.mode === 'auto') || input.mode === 'compatibility';
  const group = (source: PlannedSource) => {
    const avc = source.probe === 'mp4/avc' || source.probe === 'mp4/avc-baseline';
    return (
      (preferAvc && !avc ? 4 : 0) + (source.compatibility === 'yes' ? 0 : 2) + (source.variant.delivery === 'progressive' ? 0 : 1)
    );
  };
  const sized = (list: PlannedSource[]) => {
    const known = list.filter(source => shortSide(source.variant) > 0);
    const unknown = list.filter(source => shortSide(source.variant) === 0);
    const under = known.filter(fits).sort((a, b) => shortSide(b.variant) - shortSide(a.variant) || bitrateOf(b) - bitrateOf(a));
    const over = known.filter(source => !fits(source)).sort((a, b) => shortSide(a.variant) - shortSide(b.variant));
    return [...under, ...over, ...unknown];
  };
  const groups = new Map<number, PlannedSource[]>();
  for (const candidate of candidates) {
    const key = group(candidate);
    groups.set(key, [...(groups.get(key) ?? []), candidate]);
  }
  return [...groups.keys()].sort((a, b) => a - b).flatMap(key => sized(groups.get(key) ?? []));
}

const bitrateOf = (source: PlannedSource) => source.variant.bitrate ?? 0;

export function planPlayback(input: PlanInput): PlaybackPlan {
  const { descriptor } = input;
  if (descriptor.restrictions.external !== 'allowed') return { strategy: 'unavailable', order: [], reason: 'restricted' };
  if (!descriptor.variants.length) return { strategy: 'unavailable', order: [], reason: 'no-sources' };
  const failed = input.failed ?? new Set<string>();
  const evaluated = descriptor.variants.map(variant => ({ variant, ...compatibility(variant, input) }));
  const playable = evaluated.filter(source => source.compatibility !== 'no' && !failed.has(source.variant.id));
  if (!playable.length) {
    const reason: PlanReason = evaluated.every(source => source.probe === null)
      ? 'delivery-unsupported'
      : evaluated.some(source => failed.has(source.variant.id))
        ? 'all-failed'
        : 'codec-unsupported';
    return { strategy: 'unsupported', order: [], reason };
  }
  const goal = target(input);
  const order = rank(playable, input, goal.height);
  const [first] = order;
  let reason = goal.reason;
  if (first?.compatibility === 'maybe') reason = 'untested-format';
  else if (input.mode === 'auto' && input.throughput && first && (first.variant.bitrate ?? 0) > 0) {
    const better = playable.some(
      source => shortSide(source.variant) > shortSide(first.variant) && shortSide(source.variant) <= goal.height,
    );
    if (better) reason = 'throughput';
    else if (reason === 'display') reason = 'best-fit';
  } else if (reason === 'display') reason = 'best-fit';
  return { strategy: 'direct', order, reason };
}
