import * as z from 'zod/mini';
import { boundedText, counter, handle, imageURL, isFiniteNumber, languageTag, record, videoURL } from './values';

export interface VideoVariant {
  url: string;
  /** `720p`-style label (shortest side), or `Original` when the resolution is unknown. */
  label: string;
  /** Bits per second reported by the platform, when known. */
  bitrate?: number;
}

export interface PostStats {
  like?: boolean;
  repost?: boolean;
  bookmark?: boolean;
  likeCount?: number | undefined;
  repostCount?: number | undefined;
  bookmarkCount?: number | undefined;
  replyCount?: number | undefined;
}

/** A playable video of a post. Variants are sorted from the highest to the lowest bitrate. */
export interface Clip {
  key: string;
  postId: string;
  url: string;
  variants: VideoVariant[];
  user: string;
  poster: string;
  mediaIndex?: number | undefined;
  screenRestricted?: boolean;
  captionPlaylist?: string | undefined;
  userId?: string | undefined;
  name?: string;
  avatar?: string;
  text?: string;
  /** Language of `text` as the platform detected it (BCP 47, lowercase). */
  lang?: string | undefined;
  date?: string;
  /** Length in seconds as the platform reported it with the post (never measured by loading the video). */
  duration?: number | undefined;
  replyCount?: number | undefined;
  stats?: PostStats;
}

/** Longest duration accepted from a platform (same bound as the media descriptors): ten days. */
const MAX_DURATION = 864_000;

export const MAX_CLIPS_PER_MESSAGE = 300;
const MAX_VARIANTS = 16;
const VARIANT_LABEL = /^(?:\d{1,4}p|Original)$/;

export const postIdSchema = z.string().check(z.regex(/^\d{1,25}$/));

/** Minimal shape a clip must have before its fields are sanitized one by one. */
const clipShape = z.looseObject({
  postId: postIdSchema,
  key: z.string().check(z.maxLength(500)),
  variants: z.array(z.unknown()),
});

function sanitizeVariants(values: readonly unknown[]): VideoVariant[] {
  return values.slice(0, MAX_VARIANTS).flatMap(variant => {
    const { url, label, bitrate } = record(variant) ?? {};
    const trusted = videoURL(url);
    if (!trusted || typeof label !== 'string' || !VARIANT_LABEL.test(label)) return [];
    const rate = counter(bitrate);
    return [{ url: trusted, label, ...(rate && rate <= 1e9 && { bitrate: rate }) }];
  });
}

function sanitizeStats(value: unknown): PostStats {
  const source = record(value) ?? {};
  const stats: PostStats = {};
  for (const key of ['like', 'repost', 'bookmark'] as const) {
    const flag = source[key];
    if (typeof flag === 'boolean') stats[key] = flag;
  }
  for (const key of ['likeCount', 'repostCount', 'bookmarkCount', 'replyCount'] as const) stats[key] = counter(source[key]);
  return stats;
}

/** Validates one clip received from an untrusted context (page world, helper tab). */
export function acceptClip(value: unknown): Clip | null {
  const parsed = clipShape.safeParse(value);
  if (!parsed.success) return null;
  const input = parsed.data;
  const variants = sanitizeVariants(input.variants);
  const [first] = variants;
  if (!first) return null;
  return {
    key: input.key,
    postId: input.postId,
    mediaIndex: counter(input.mediaIndex),
    screenRestricted: input.screenRestricted === true,
    variants,
    url: first.url,
    captionPlaylist: videoURL(input.captionPlaylist),
    user: handle(input.user),
    name: boundedText(input.name, 80),
    poster: imageURL(input.poster),
    avatar: imageURL(input.avatar),
    text: boundedText(input.text, 18000),
    lang: languageTag(input.lang),
    date: boundedText(input.date, 80),
    duration: isFiniteNumber(input.duration) && input.duration > 0 && input.duration < MAX_DURATION ? input.duration : undefined,
    replyCount: counter(input.replyCount),
    stats: sanitizeStats(input.stats),
  };
}

/** Validates a list of clips, keeping at most {@link MAX_CLIPS_PER_MESSAGE} inputs. */
export function acceptClips(values: unknown): Clip[] {
  if (!Array.isArray(values)) return [];
  return values.slice(0, MAX_CLIPS_PER_MESSAGE).flatMap((value): Clip[] => {
    const clip = acceptClip(value);
    return clip ? [clip] : [];
  });
}

/** A reference to a post or a video on X before its clip is known (launcher selection, URL). */
export interface VideoSelection {
  postId?: string;
  user?: string;
  /** Zero-based video index inside the post. */
  index?: number | undefined;
  poster?: string;
  source?: string;
}

/** What a feed starts from: a resolved clip, or a selection that must be resolved first. */
export type Seed = Clip | (VideoSelection & { url?: undefined });

/** A seed that is already a playable clip (it has a URL); otherwise it still has to be resolved. */
export const isClip = (value: Seed | null | undefined): value is Clip => typeof value?.url === 'string' && value.url !== '';
