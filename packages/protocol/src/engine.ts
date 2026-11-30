/**
 * Contracts of the Adaptive Media Engine: media descriptors sent by the desktop, receiver capability profiles,
 * receiver reports and quality modes. Plain functions without Zod (the relay and the screen tooling use them, and
 * TV-facing code must stay small). Every parser returns a bounded value or null; nothing is trusted as received.
 */
import {
  AUDIO_CODECS,
  type AudioCodec,
  CONTAINERS,
  type Container,
  type MediaDelivery,
  type MediaDescriptor,
  type MediaVariant,
  PLATFORM_ID,
  VIDEO_CODECS,
  type VideoCodec,
} from '@scrollkit/platform-sdk';
import { type ScreenMediaDetails, screenMediaDetails } from './media';
import { CAPABILITY_STATES, type CapabilityState, ENGINE_PROTOCOL, MEDIA_PROBE_KEYS, type MediaProbe } from './probes';
import { boundedText, isFiniteNumber, record, type UnknownRecord } from './values';

export * from './probes';

const oneOf = <T extends string>(values: readonly T[], value: unknown): T | undefined =>
  typeof value === 'string' && (values as readonly string[]).includes(value) ? (value as T) : undefined;

const integer = (value: unknown, minimum: number, maximum: number): number | undefined =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= minimum && value <= maximum ? value : undefined;

// ---------------------------------------------------------------- quality

export const QUALITY_MODES = ['auto', 'original', 'data-saver', 'quality', 'compatibility'] as const;
export type QualityMode = (typeof QUALITY_MODES)[number];
export const qualityMode = (value: unknown): QualityMode => oneOf(QUALITY_MODES, value) ?? 'auto';

// ---------------------------------------------------------------- media descriptors (desktop → relay)

const MEDIA_KEY = /^[\w.:-]{1,128}$/;
const VARIANT_ID = /^[\w-]{1,32}$/;
const DELIVERIES: readonly MediaDelivery[] = ['progressive', 'hls', 'dash'];
const MAX_VARIANTS = 16;

function wireVariant(value: unknown): MediaVariant | null {
  const input = record(value);
  if (!input || typeof input.id !== 'string' || !VARIANT_ID.test(input.id)) return null;
  if (typeof input.url !== 'string' || input.url.length > 2048 || !input.url.startsWith('https://')) return null;
  const delivery = oneOf(DELIVERIES, input.delivery);
  if (!delivery) return null;
  const width = integer(input.width, 16, 16384);
  const height = integer(input.height, 16, 16384);
  const bitrate = integer(input.bitrate, 1, 1e9);
  const frameRate =
    isFiniteNumber(input.frameRate) && input.frameRate > 0 && input.frameRate <= 240 ? input.frameRate : undefined;
  const expiresAt = integer(input.expiresAt, 0, Number.MAX_SAFE_INTEGER);
  return {
    id: input.id,
    url: input.url,
    delivery,
    container: oneOf<Container>(CONTAINERS, input.container) ?? 'unknown',
    videoCodec: oneOf<VideoCodec>(VIDEO_CODECS, input.videoCodec) ?? 'unknown',
    audioCodec: oneOf<AudioCodec>(AUDIO_CODECS, input.audioCodec) ?? 'unknown',
    codecSource: oneOf(['declared', 'inferred', 'unknown'] as const, input.codecSource) ?? 'unknown',
    ...(width && height && { width, height }),
    ...(bitrate && { bitrate }),
    ...(frameRate && { frameRate }),
    ...(expiresAt && { expiresAt }),
  };
}

/** Shape and bounds of a descriptor. URLs are only checked to be HTTPS here: the relay applies the platform policy. */
export function wireDescriptor(value: unknown): MediaDescriptor | null {
  const input = record(value);
  if (!input || typeof input.key !== 'string' || !MEDIA_KEY.test(input.key)) return null;
  if (typeof input.platformId !== 'string' || !PLATFORM_ID.test(input.platformId)) return null;
  const restrictions = record(input.restrictions);
  const seen = new Set<string>();
  const variants = (Array.isArray(input.variants) ? input.variants.slice(0, MAX_VARIANTS) : []).flatMap(item => {
    const variant = wireVariant(item);
    if (!variant || seen.has(variant.id)) return [];
    seen.add(variant.id);
    return [variant];
  });
  const duration = isFiniteNumber(input.duration) && input.duration > 0 && input.duration < 864000 ? input.duration : undefined;
  return {
    key: input.key,
    platformId: input.platformId,
    kind: input.kind === 'audio' ? 'audio' : 'video',
    ...(duration && { duration }),
    ...(input.live === true && { live: true }),
    variants,
    restrictions: {
      // Anything but an explicit `allowed` keeps the media on the desktop.
      external: restrictions?.external === 'allowed' ? 'allowed' : 'forbidden',
      cache: restrictions?.cache === 'session' ? 'session' : 'none',
    },
  };
}

export interface UpcomingMedia {
  role: 'next' | 'previous';
  descriptor: MediaDescriptor;
}

/** The media block of the desktop status: what plays now, its display details and what probably comes next. */
export interface DesktopMedia extends ScreenMediaDetails {
  descriptor: MediaDescriptor;
  upcoming: UpcomingMedia[];
}

export type DesktopMediaState = DesktopMedia | { unavailable: true };

export function desktopMedia(value: unknown): DesktopMediaState | null {
  const input = record(value);
  if (!input) return null;
  if (input.unavailable === true) return { unavailable: true };
  const descriptor = wireDescriptor(input.descriptor);
  if (!descriptor) return null;
  if (descriptor.restrictions.external !== 'allowed') return { unavailable: true };
  const upcoming = (Array.isArray(input.upcoming) ? input.upcoming.slice(0, 3) : []).flatMap((item): UpcomingMedia[] => {
    const entry = record(item);
    const role = oneOf(['next', 'previous'] as const, entry?.role);
    const next = wireDescriptor(entry?.descriptor);
    return role && next && next.restrictions.external === 'allowed' ? [{ role, descriptor: next }] : [];
  });
  return { ...screenMediaDetails(input), key: descriptor.key, descriptor, upcoming };
}

// ---------------------------------------------------------------- receiver capabilities (screen → relay)

export interface ReceiverCapabilities {
  protocol: number;
  runtime: 'modern' | 'legacy';
  media: Partial<Record<MediaProbe, CapabilityState>>;
  mse: CapabilityState;
  playbackRate: CapabilityState;
  autoplay: 'allowed' | 'muted' | 'blocked' | 'unknown';
  transport: { sse: boolean; fetch: boolean; xhr: boolean; websocket: boolean };
  /** CSS pixels and device pixel ratio of the screen; 0 when unknown. */
  display: { width: number; height: number; pixelRatio: number };
  features: { fullscreen: boolean; frameCallbacks: boolean; monotonicClock: boolean; playbackQuality: boolean };
  /** Only `saveData` and a rounded downlink, when the browser exposes them; 0 when unknown. */
  network: { saveData: boolean; downlinkMbps: number };
  /** Approximate browser family and major version (`Chrome 159`), for diagnostics only. */
  browser: string;
}

export const UNKNOWN_RECEIVER: ReceiverCapabilities = {
  protocol: 1,
  runtime: 'legacy',
  media: {},
  mse: 'unknown',
  playbackRate: 'unknown',
  autoplay: 'unknown',
  transport: { sse: false, fetch: false, xhr: true, websocket: false },
  display: { width: 0, height: 0, pixelRatio: 0 },
  features: { fullscreen: false, frameCallbacks: false, monotonicClock: false, playbackQuality: false },
  network: { saveData: false, downlinkMbps: 0 },
  browser: '',
};

const state = (value: unknown): CapabilityState => oneOf(CAPABILITY_STATES, value) ?? 'unknown';
const flag = (input: UnknownRecord | undefined, name: string) => input?.[name] === true;

/** Parses a receiver profile. Untrusted: it only steers the planner and never grants anything. */
export function receiverCapabilities(value: unknown): ReceiverCapabilities {
  const input = record(value);
  if (!input) return UNKNOWN_RECEIVER;
  const media = record(input.media);
  const transport = record(input.transport);
  const display = record(input.display);
  const features = record(input.features);
  const network = record(input.network);
  const probes: Partial<Record<MediaProbe, CapabilityState>> = {};
  for (const key of MEDIA_PROBE_KEYS) if (media?.[key] !== undefined) probes[key] = state(media[key]);
  return {
    protocol: integer(input.protocol, 1, 99) ?? 1,
    runtime: input.runtime === 'modern' ? 'modern' : 'legacy',
    media: probes,
    mse: state(input.mse),
    playbackRate: state(input.playbackRate),
    autoplay: oneOf(['allowed', 'muted', 'blocked', 'unknown'] as const, input.autoplay) ?? 'unknown',
    transport: {
      sse: flag(transport, 'sse'),
      fetch: flag(transport, 'fetch'),
      xhr: transport?.xhr !== false,
      websocket: flag(transport, 'websocket'),
    },
    display: {
      width: integer(display?.width, 0, 16384) ?? 0,
      height: integer(display?.height, 0, 16384) ?? 0,
      pixelRatio: isFiniteNumber(display?.pixelRatio) ? Math.min(8, Math.max(0, Math.round(display.pixelRatio * 100) / 100)) : 0,
    },
    features: {
      fullscreen: flag(features, 'fullscreen'),
      frameCallbacks: flag(features, 'frameCallbacks'),
      monotonicClock: flag(features, 'monotonicClock'),
      playbackQuality: flag(features, 'playbackQuality'),
    },
    network: {
      saveData: flag(network, 'saveData'),
      downlinkMbps: isFiniteNumber(network?.downlinkMbps) ? Math.min(10000, Math.max(0, Math.round(network.downlinkMbps))) : 0,
    },
    browser: boundedText(input.browser, 48).replace(/[^\w .()/-]/g, ''),
  };
}

export const negotiatedProtocol = (capabilities: ReceiverCapabilities) => Math.min(ENGINE_PROTOCOL, capabilities.protocol);

// ---------------------------------------------------------------- receiver reports (screen → relay)

export const PLAYBACK_STATES = [
  'idle',
  'resolving',
  'loading',
  'playing',
  'paused',
  'buffering',
  'recovering',
  'switching',
  'unsupported',
  'error',
  'blocked',
  'disconnected',
] as const;
export type PlaybackState = (typeof PLAYBACK_STATES)[number];

export const PLAYBACK_ERRORS = [
  'network',
  'expired',
  'decode',
  'unsupported',
  'autoplay',
  'unauthorized',
  'unavailable',
  'internal',
] as const;
export type PlaybackError = (typeof PLAYBACK_ERRORS)[number];

export interface ReceiverReport {
  state: PlaybackState;
  /** Opaque media and source ids the report is about ('' when none). */
  media: string;
  source: string;
  /** `started`: first frame of a source; `failed`: a source was abandoned. */
  event: 'started' | 'failed' | 'none';
  error: PlaybackError | '';
  /** Milliseconds from loading the source to its first frame. */
  startupMs: number | null;
  bufferingMs: number | null;
  /** Milliseconds spent playing the current media. */
  playingMs: number | null;
  stalls: number | null;
  hardSeeks: number | null;
  droppedFrames: number | null;
  decodedFrames: number | null;
  driftMs: number | null;
  rttMs: number | null;
  /** The receiver is playing sound right now (unmuted, not blocked). */
  audible: boolean;
  /** Decoded size of the current source, when known. */
  videoWidth: number | null;
  videoHeight: number | null;
}

const OPAQUE = /^[\w-]{1,48}$/;
const metric = (value: unknown, maximum: number): number | null =>
  isFiniteNumber(value) && value >= 0 && value <= maximum ? Math.round(value) : null;

export function receiverReport(value: unknown): ReceiverReport | null {
  const input = record(value);
  const reportedState = oneOf(PLAYBACK_STATES, input?.state);
  if (!input || !reportedState) return null;
  return {
    state: reportedState,
    media: typeof input.media === 'string' && OPAQUE.test(input.media) ? input.media : '',
    source: typeof input.source === 'string' && OPAQUE.test(input.source) ? input.source : '',
    event: oneOf(['started', 'failed', 'none'] as const, input.event) ?? 'none',
    error: oneOf(PLAYBACK_ERRORS, input.error) ?? '',
    startupMs: metric(input.startupMs, 600000),
    bufferingMs: metric(input.bufferingMs, 86400000),
    playingMs: metric(input.playingMs, 86400000),
    stalls: metric(input.stalls, 1e6),
    hardSeeks: metric(input.hardSeeks, 1e6),
    droppedFrames: metric(input.droppedFrames, 1e9),
    decodedFrames: metric(input.decodedFrames, 1e9),
    driftMs: metric(input.driftMs, 600000),
    rttMs: metric(input.rttMs, 60000),
    audible: input.audible === true,
    videoWidth: metric(input.videoWidth, 16384),
    videoHeight: metric(input.videoHeight, 16384),
  };
}
