/**
 * Normalized content shared by every platform. Adapters map their own payloads to these shapes at their
 * boundary; the player, the remote and future tools (notes, collections, exports) only read these.
 * Identifiers are scoped by platform: `x:1234` and `youtube:1234` never collide.
 */

/** Lowercase slug identifying a platform (`x`, `youtube`, …). */
export type PlatformId = string;

export const PLATFORM_ID = /^[a-z][a-z0-9-]{0,31}$/;

export interface ContentId {
  platform: PlatformId;
  /** Identifier of the publication on its platform (opaque, at most 128 characters). */
  id: string;
}

const CONTENT_ID = /^[\w.-]{1,128}$/;

/** Stable key of a publication across platforms: `<platform>:<id>`. */
export const contentKey = ({ platform, id }: ContentId): string => `${platform}:${id}`;

/** Parses a key made by {@link contentKey}; returns null for anything else. */
export function parseContentKey(value: unknown): ContentId | null {
  if (typeof value !== 'string') return null;
  const separator = value.indexOf(':');
  const platform = value.slice(0, separator);
  const id = value.slice(separator + 1);
  return separator > 0 && PLATFORM_ID.test(platform) && CONTENT_ID.test(id) ? { platform, id } : null;
}

export interface Author {
  /** Platform account id, when the platform exposes one. */
  id?: string | undefined;
  /** Public handle without a leading `@`. */
  handle: string;
  /** Display name. */
  name?: string | undefined;
  /** Avatar URL accepted by the platform's media policy. */
  avatar?: string | undefined;
}

/** Counts are absent when the platform does not report them; never invent a value. */
export interface EngagementStats {
  likes?: number | undefined;
  reposts?: number | undefined;
  bookmarks?: number | undefined;
  replies?: number | undefined;
  liked?: boolean | undefined;
  reposted?: boolean | undefined;
  bookmarked?: boolean | undefined;
}

/** One rendition of a video, best first in {@link MediaItem.sources}. */
export interface MediaSource {
  url: string;
  /** `720p`-style label, or `Original` when the resolution is unknown. */
  label: string;
}

export interface MediaItem {
  /** The publication the media belongs to. */
  content: ContentId;
  /** Position of the media inside its publication (zero-based). */
  index: number;
  sources: MediaSource[];
  poster?: string | undefined;
  /** Caption playlist or track URL accepted by the media policy. */
  captions?: string | undefined;
  /** The platform forbids playback outside its own pages (protected or withheld content). */
  restricted?: boolean | undefined;
}

export interface Publication {
  content: ContentId;
  author: Author;
  text?: string | undefined;
  /** ISO 8601 date, when known. */
  publishedAt?: string | undefined;
  /** Canonical public URL on the platform. */
  url: string;
  stats: EngagementStats;
  media: MediaItem[];
}

export interface Comment {
  content: ContentId;
  /** The publication this comment answers. */
  parent: ContentId;
  author: Author;
  text: string;
  publishedAt?: string | undefined;
  stats: EngagementStats;
  /** 0 for a direct reply, 1 for a reply to a reply. */
  depth: number;
}
