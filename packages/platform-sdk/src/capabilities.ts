/**
 * What a platform adapter can do. Interfaces show a control only when the active platform declares the
 * matching capability, so a new adapter never displays buttons it cannot honour.
 */
export const PLATFORM_CAPABILITIES = [
  /** Native video playback in the ScrollKit player. */
  'playback',
  /** Previous / next through a feed of videos. */
  'navigation',
  /** Feeds beyond the current page (recommendations, related videos). */
  'discovery',
  /** Topic search. */
  'search',
  /** Random feed. */
  'shuffle',
  /** Replies or comments of the current publication. */
  'comments',
  /** Automatic scrolling of the comments panel. */
  'auto-scroll',
  'like',
  'repost',
  'bookmark',
  /** Saving the media file locally when the platform serves plain files. */
  'download',
  /** Copying a public link to the publication. */
  'share',
  /** Playback on an external screen through the local relay. */
  'external-playback',
  /** Subtitles provided by the platform. */
  'captions',
  /** Quality (rendition) selection. */
  'quality',
  /** Account details beyond the profile: where the platform places an account (country or region). */
  'account-about',
] as const;

export type PlatformCapability = (typeof PLATFORM_CAPABILITIES)[number];

const KNOWN = new Set<string>(PLATFORM_CAPABILITIES);

export const isPlatformCapability = (value: unknown): value is PlatformCapability =>
  typeof value === 'string' && KNOWN.has(value);

/** True when `capabilities` declares `capability`. */
export const supports = (capabilities: readonly PlatformCapability[], capability: PlatformCapability): boolean =>
  capabilities.includes(capability);

/** Keeps the known capabilities of an untrusted list, once each, in declaration order. */
export function parseCapabilities(value: unknown): PlatformCapability[] {
  if (!Array.isArray(value)) return [];
  const listed = new Set(value.filter(isPlatformCapability));
  return PLATFORM_CAPABILITIES.filter(capability => listed.has(capability));
}
