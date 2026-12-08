/** Normalization of X posts, users and videos from GraphQL payloads. */
import {
  boundedText,
  type Clip,
  counter,
  imageURL,
  isHandle,
  isPostId,
  languageTag,
  type PostStats,
  type VideoVariant,
  videoURL,
} from '@scrollkit/protocol';
import { at, list, objects, record, text, type UnknownRecord } from './json';

export { isHandle, isPostId };

/** Canonical post URL (works for every author). */
export function postURL(id: string): string {
  return `https://x.com/i/status/${encodeURIComponent(id)}`;
}

/** Post text without the trailing media link and with X's HTML entities decoded. */
export function postText(value: unknown): string {
  return boundedText(value, 18000)
    .replace(/\s*https:\/\/t\.co\/\w+$/, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

export interface Identity {
  handle: string;
  name: string;
  avatar: string;
  bio: string;
  followers: number | undefined;
  /** Accounts this one follows. */
  following: number | undefined;
  /** Account creation date as sent by X ('' when unknown). */
  joined: string;
  /** Free-text location of the profile ('' when empty). Not the country X determined: see `about.ts`. */
  location: string;
  verified: boolean;
  /** Organizations (gold mark) and governments (grey mark); undefined for the usual blue mark. */
  verifiedType: 'business' | 'government' | undefined;
  /** Profile banner on the image CDN, in X's 600×200 rendition ('' when none). */
  banner: string;
  userId: string | undefined;
  protected: boolean;
}

/** X's gold (organizations) and grey (governments) check marks. */
function verifiedKind(user: unknown): 'business' | 'government' | undefined {
  const kind = at(user, 'verification', 'verified_type') ?? at(user, 'legacy', 'verified_type');
  return kind === 'Business' ? 'business' : kind === 'Government' ? 'government' : undefined;
}

/** Language X detected for a post. */
export const postLanguage = (tweet: unknown): string | undefined => languageTag(at(tweet, 'legacy', 'lang') ?? at(tweet, 'lang'));

/** X's 600×200 banner rendition of a `profile_banners` URL. */
function bannerURL(value: unknown): string {
  const url = imageURL(value);
  return /^https:\/\/pbs\.twimg\.com\/profile_banners\/\d{1,25}\/\d{1,20}$/.test(url) ? `${url}/600x200` : '';
}

export function identity(tweet: unknown): Identity {
  const user = at(tweet, 'core', 'user_results', 'result');
  const handle = at(user, 'core', 'screen_name') || at(user, 'legacy', 'screen_name');
  const name = at(user, 'core', 'name') || at(user, 'legacy', 'name');
  return {
    handle: isHandle(handle) ? handle : '',
    name: boundedText(name, 80),
    avatar: imageURL(at(user, 'avatar', 'image_url') || at(user, 'legacy', 'profile_image_url_https')),
    bio: postText(at(user, 'profile_bio', 'description') || at(user, 'legacy', 'description')),
    followers: counter(at(user, 'legacy', 'followers_count')),
    following: counter(at(user, 'legacy', 'friends_count')),
    joined: boundedText(at(user, 'core', 'created_at') || at(user, 'legacy', 'created_at'), 80),
    location: boundedText(at(user, 'location', 'location') || at(user, 'legacy', 'location'), 80).trim(),
    verified:
      at(user, 'is_blue_verified') === true ||
      at(user, 'verification', 'is_blue_verified') === true ||
      at(user, 'verification', 'verified') === true ||
      verifiedKind(user) !== undefined,
    verifiedType: verifiedKind(user),
    banner: bannerURL(at(user, 'legacy', 'profile_banner_url')),
    userId: text(at(user, 'rest_id')),
    protected: at(user, 'privacy', 'protected') === true || at(user, 'legacy', 'protected') === true,
  };
}

const flag = (value: unknown): boolean | undefined => (typeof value === 'boolean' ? value : undefined);

export function postStats(tweet: unknown): PostStats {
  const legacy = record(at(tweet, 'legacy')) ?? {};
  return {
    like: flag(legacy.favorited ?? at(tweet, 'favorited')),
    repost: flag(legacy.retweeted ?? at(tweet, 'retweeted')),
    bookmark: flag(legacy.bookmarked ?? at(tweet, 'perspective', 'bookmarked') ?? at(tweet, 'bookmarked')),
    likeCount: counter(legacy.favorite_count),
    repostCount: counter(legacy.retweet_count),
    bookmarkCount: counter(legacy.bookmark_count ?? at(tweet, 'counts', 'bookmark_count')),
    replyCount: counter(legacy.reply_count),
  };
}

const postId = (node: unknown): unknown => at(node, 'rest_id') || at(node, 'legacy', 'id_str');

/** Finds the post object with this id anywhere in a payload. */
export function findPost(root: unknown, id: string): UnknownRecord | undefined {
  for (const node of objects(root)) {
    if ((node.legacy || node.__typename === 'Tweet') && postId(node) === id) return node;
  }
  return undefined;
}

/** Creation date as sent by X (legacy string) or as ISO 8601 for newer payloads. */
export function postDate(tweet: unknown): string {
  const legacy = at(tweet, 'legacy', 'created_at');
  if (typeof legacy === 'string') return legacy;
  const milliseconds = at(tweet, 'details', 'created_at_ms');
  if (typeof milliseconds !== 'number' || !Number.isFinite(milliseconds)) return '';
  const date = new Date(milliseconds);
  return Number.isNaN(date.getTime()) ? '' : date.toJSON();
}

function variantsOf(values: readonly unknown[]): VideoVariant[] {
  return values
    .flatMap(value => {
      if (at(value, 'content_type') !== 'video/mp4') return [];
      const url = videoURL(at(value, 'url'));
      const bitrate = at(value, 'bitrate');
      return url ? [{ url, bitrate: typeof bitrate === 'number' && bitrate ? bitrate : 0 }] : [];
    })
    .sort((a, b) => b.bitrate - a.bitrate)
    .map(({ url, bitrate }) => {
      const resolution = url.match(/\/(\d+)x(\d+)\//);
      return {
        url,
        label: resolution ? `${Math.min(Number(resolution[1]), Number(resolution[2]))}p` : 'Original',
        ...(bitrate > 0 && { bitrate }),
      };
    });
}

/** Extracts every playable MP4 video of every original post in a payload, keyed by media id. */
export function extractVideos(root: unknown): Clip[] {
  const found = new Map<string, Clip>();
  for (const tweet of objects(root)) {
    const legacy = record(tweet.legacy);
    const id = postId(tweet);
    const media = legacy?.extended_entities ? at(legacy.extended_entities, 'media') : undefined;
    if (!legacy || !isPostId(id) || legacy.retweeted_status_result || !Array.isArray(media)) continue;
    const user = identity(tweet);
    const body = postText(at(tweet, 'note_tweet', 'note_tweet_results', 'result', 'text') || legacy.full_text);
    const stats = postStats(tweet);
    const withheld = list(legacy.withheld_in_countries).length > 0;
    const screenRestricted = user.protected || Boolean(tweet.exclusive_tweet_info || tweet.exclusiveTweetInfo || withheld);
    for (const [mediaIndex, item] of media.entries()) {
      const values = at(item, 'video_info', 'variants');
      if (!Array.isArray(values)) continue;
      const variants = variantsOf(values);
      const [first] = variants;
      if (!first) continue;
      const mediaId = at(item, 'id_str');
      // Sent with the post for videos (not for GIFs): shown on thumbnails, never guessed.
      const milliseconds = at(item, 'video_info', 'duration_millis');
      const key = typeof mediaId === 'string' && /^[\w-]{1,80}$/.test(mediaId) ? mediaId : first.url;
      found.set(key, {
        key,
        postId: id,
        mediaIndex,
        screenRestricted,
        poster: imageURL(at(item, 'media_url_https')),
        url: first.url,
        variants,
        captionPlaylist: values.map(value => videoURL(at(value, 'url'))).find(url => /\.m3u8(?:\?|$)/i.test(url)),
        user: user.handle,
        userId: user.userId,
        name: user.name,
        avatar: user.avatar,
        text: body,
        lang: postLanguage(tweet),
        date: postDate(tweet),
        duration: typeof milliseconds === 'number' && milliseconds > 0 ? milliseconds / 1000 : undefined,
        replyCount: stats.replyCount,
        stats,
      });
    }
  }
  return [...found.values()];
}

/** The `Bottom` pagination cursor of a timeline payload. */
export function bottomCursor(root: unknown): string | undefined {
  for (const node of objects(root)) {
    if (node.cursorType === 'Bottom' && typeof node.value === 'string') return node.value;
  }
  return undefined;
}

/** Id of the signed-in X account (from the `twid` cookie), used to keep one watch history per account. */
export function currentAccount(cookie: string = typeof document === 'undefined' ? '' : document.cookie): string | undefined {
  return cookie.match(/(?:^|;\s*)twid=u(?:%3D|=)(\d+)/i)?.[1];
}
