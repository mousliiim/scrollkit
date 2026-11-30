/**
 * Media delivery contract of the Adaptive Media Engine. An adapter describes each playable media with a
 * {@link MediaDescriptor} (every rendition it knows, with what it knows about codecs and sizes) and declares a
 * {@link PlatformDelivery}: the exact hosts and paths the local relay may fetch for that platform. The engine
 * (planner, relay, receivers) only reads these shapes; it never knows the platform's URLs or APIs.
 *
 * Real URLs stay inside the relay's media registry: receivers get opaque identifiers.
 */
import { PLATFORM_ID, type PlatformId } from './content';

export type MediaDelivery = 'progressive' | 'hls' | 'dash';
export type MediaKind = 'video' | 'audio';

/** Codec families the engine can reason about; anything else is `unknown` and is only tried, never assumed. */
export const VIDEO_CODECS = ['avc', 'hevc', 'vp8', 'vp9', 'av1', 'unknown'] as const;
export type VideoCodec = (typeof VIDEO_CODECS)[number];
export const AUDIO_CODECS = ['aac', 'opus', 'vorbis', 'mp3', 'none', 'unknown'] as const;
export type AudioCodec = (typeof AUDIO_CODECS)[number];
export const CONTAINERS = ['mp4', 'webm', 'mpegts', 'unknown'] as const;
export type Container = (typeof CONTAINERS)[number];

/** One rendition of a media. */
export interface MediaVariant {
  /** Stable within its descriptor (for example the URL path); never shown to receivers. */
  id: string;
  /** Absolute HTTPS URL, accepted by the platform's {@link PlatformDelivery}. */
  url: string;
  delivery: MediaDelivery;
  container: Container;
  videoCodec: VideoCodec;
  audioCodec: AudioCodec;
  /** Whether the codec was declared by the platform or inferred from the URL (inferred codecs may be wrong). */
  codecSource: 'declared' | 'inferred' | 'unknown';
  width?: number | undefined;
  height?: number | undefined;
  /** Bits per second, when the platform reports it. */
  bitrate?: number | undefined;
  frameRate?: number | undefined;
  /** Epoch milliseconds after which the URL stops working, when the platform signs URLs. */
  expiresAt?: number | undefined;
}

export interface CaptionTrack {
  url: string;
  language?: string | undefined;
  format: 'webvtt' | 'hls-webvtt';
}

export interface MediaRestrictions {
  /** `forbidden`: the platform does not allow playback outside its own pages (protected or withheld content). */
  external: 'allowed' | 'forbidden';
  /** `none`: never keep bytes after delivery; `session`: keep while the desktop session lasts. */
  cache: 'session' | 'none';
}

export interface MediaDescriptor {
  /** Platform-scoped key of the media (`<publication>:<index>`), at most 128 characters. */
  key: string;
  platformId: PlatformId;
  kind: MediaKind;
  /** Seconds, when known. */
  duration?: number | undefined;
  live?: boolean | undefined;
  /** Best first. May be empty when the media is known but not playable. */
  variants: MediaVariant[];
  captions?: CaptionTrack[] | undefined;
  restrictions: MediaRestrictions;
}

/**
 * What the relay may fetch for a platform. Every URL a relay fetches (media, playlists, segments, captions) is
 * checked here first, then again against the resolved network address (see the relay's upstream guard).
 */
export interface PlatformDelivery {
  platformId: PlatformId;
  /** Normalized URL when `value` is an allowed source for `delivery`, otherwise an empty string. */
  source(value: unknown, delivery: MediaDelivery): string;
  /** Normalized URL when `value` may be fetched as a child of an HLS playlist (segment, key-less init, subtitle). */
  segment(value: unknown): string;
  /** Deliveries the relay may proxy for this platform. */
  deliveries: readonly MediaDelivery[];
}

export interface PlatformDeliveryOptions {
  platformId: PlatformId;
  /** Exact HTTPS hosts (no wildcard). */
  hosts: readonly string[];
  /** Path rule per delivery; a delivery without a rule is refused. */
  paths: Partial<Record<MediaDelivery, RegExp>>;
  /** Path rule for HLS children (segments, init segments, subtitle playlists). */
  segmentPath?: RegExp;
  /** Query parameters kept on normalized URLs (everything else, fragments included, is removed). */
  keepQuery?: (name: string, value: string) => boolean;
  maxLength?: number;
}

const HOST = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;

/** Builds a strict delivery policy: HTTPS, exact host, default port, no credentials, allowed path, trimmed query. */
export function createPlatformDelivery(options: PlatformDeliveryOptions): PlatformDelivery {
  const { platformId, hosts, paths, segmentPath, keepQuery = () => false, maxLength = 2048 } = options;
  if (!PLATFORM_ID.test(platformId)) throw new Error(`Invalid platform id: ${platformId}`);
  for (const host of hosts) if (!HOST.test(host)) throw new Error(`Invalid delivery host: ${host}`);
  const allowed = new Set(hosts);
  const normalize = (value: unknown, path: RegExp | undefined): string => {
    if (!path || typeof value !== 'string' || value.length > maxLength) return '';
    try {
      const url = new URL(value);
      if (url.protocol !== 'https:' || url.username || url.password || url.port || !allowed.has(url.hostname)) return '';
      if (!path.test(url.pathname) || url.pathname.includes('..')) return '';
      const query = new URLSearchParams();
      for (const [name, entry] of url.searchParams) if (keepQuery(name, entry)) query.append(name, entry);
      const search = query.toString();
      return `${url.origin}${url.pathname}${search ? `?${search}` : ''}`;
    } catch {
      return '';
    }
  };
  const deliveries = (Object.keys(paths) as MediaDelivery[]).filter(delivery => paths[delivery]);
  return {
    platformId,
    deliveries,
    source: (value, delivery) => normalize(value, paths[delivery]),
    segment: value => normalize(value, segmentPath),
  };
}

const KEY = /^[\w.:-]{1,128}$/;

/** Problems of a descriptor against its platform's delivery policy (empty when valid). Used by adapter tests. */
export function mediaDescriptorProblems(descriptor: MediaDescriptor, delivery: PlatformDelivery): string[] {
  const problems: string[] = [];
  if (!KEY.test(descriptor.key)) problems.push('key must be 1–128 characters of [A-Za-z0-9_.:-]');
  if (descriptor.platformId !== delivery.platformId) problems.push('platformId does not match the delivery policy');
  const ids = new Set<string>();
  for (const variant of descriptor.variants) {
    if (ids.has(variant.id)) problems.push(`duplicate variant id ${variant.id}`);
    ids.add(variant.id);
    if (delivery.source(variant.url, variant.delivery) === '') problems.push(`variant ${variant.id} is refused by the policy`);
    if (variant.codecSource === 'declared' && variant.videoCodec === 'unknown') {
      problems.push(`variant ${variant.id} declares an unknown codec`);
    }
  }
  return problems;
}
