import { COMMENT_SETTINGS, type CommentSetting, IMAGE_HOST, MAX_TOPIC_LENGTH, VIDEO_HOST } from './constants';

const POST_ID = /^\d{1,25}$/;
const HANDLE = /^\w{1,15}$/;
const REQUEST_ID = /^[a-f0-9]{16}$/;

export type UnknownRecord = Readonly<Record<string, unknown>>;

/** Narrows an untrusted value to a readable record (every property stays `unknown`). */
export function record(value: unknown): UnknownRecord | undefined {
  // Reading properties of a non-null object is always safe; each property is still validated by the caller.
  return value !== null && typeof value === 'object' ? (value as UnknownRecord) : undefined;
}

export const isPostId = (value: unknown): value is string => typeof value === 'string' && POST_ID.test(value);
export const isHandle = (value: unknown): value is string => typeof value === 'string' && HANDLE.test(value);
export const isRequestId = (value: unknown): value is string => typeof value === 'string' && REQUEST_ID.test(value);

/** A valid X handle, or an empty string. */
export const handle = (value: unknown): string => (isHandle(value) ? value : '');

/** A non-negative safe integer, or undefined. */
export const counter = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;

export const clamp = (value: number, minimum: number, maximum: number): number => Math.max(minimum, Math.min(maximum, value));

export const isFiniteNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

/** A string truncated to `length`, or an empty string for other values. */
export const boundedText = (value: unknown, length: number): string => (typeof value === 'string' ? value.slice(0, length) : '');

/**
 * The language of a text as a lowercase BCP 47 tag ('ja', 'pt-br'), or undefined. Codes that name no language
 * ('und', 'zxx', and X's private `q…` codes for hashtags, mentions or links only) are dropped.
 */
export function languageTag(value: unknown): string | undefined {
  if (typeof value !== 'string' || !/^[a-z]{2,3}(?:-[a-z0-9]{2,8}){0,2}$/i.test(value)) return undefined;
  const tag = value.toLowerCase();
  return /^(?:und|zxx|mul|mis|q[a-t][a-z])(?:-|$)/.test(tag) ? undefined : tag;
}

/**
 * Returns the normalized URL when it is an `https:` URL on exactly `host` without credentials, otherwise ''.
 * Every media URL that crosses a trust boundary goes through this allowlist.
 */
export function trustedURL(value: unknown, host: string): string {
  if (typeof value !== 'string') return '';
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.hostname === host && !url.username && !url.password ? url.href : '';
  } catch {
    return '';
  }
}

export const videoURL = (value: unknown): string => trustedURL(value, VIDEO_HOST);
export const imageURL = (value: unknown): string => trustedURL(value, IMAGE_HOST);

/** Collapses whitespace and control characters of a discovery topic; '' when invalid. */
export function remoteTopic(value: unknown): string {
  if (typeof value !== 'string' || value.length > MAX_TOPIC_LENGTH) return '';
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what this removes.
  return value.replace(/[\u0000-\u001f\u007f\s]+/g, ' ').trim();
}

const THUMBNAIL_PATH = /^\/(?:ext_tw_video_thumb|amplify_video_thumb|tweet_video_thumb|media)\/[\w./-]{1,300}$/;

/**
 * A public video thumbnail on the image CDN, for the phone's now-playing card; '' otherwise. Only the `format` and
 * `name` (size) query parameters are kept.
 */
export function remoteThumbnail(value: unknown): string {
  if (typeof value !== 'string' || value.length > 600) return '';
  try {
    const url = new URL(value);
    if (url.origin !== `https://${IMAGE_HOST}` || url.username || url.password || !THUMBNAIL_PATH.test(url.pathname)) {
      return '';
    }
    const format = url.searchParams.get('format');
    const name = url.searchParams.get('name');
    const query = new URLSearchParams();
    if (format && /^(?:jpg|png|webp)$/.test(format)) query.set('format', format);
    if (name && /^(?:thumb|small|medium|large|\d{2,4}x\d{2,4})$/.test(name)) query.set('name', name);
    const search = query.toString();
    return url.origin + url.pathname + (search ? `?${search}` : '');
  } catch {
    return '';
  }
}

/** A public profile picture path on the image CDN, without query parameters; '' otherwise. */
export function screenAvatar(value: unknown): string {
  if (typeof value !== 'string' || value.length > 420) return '';
  try {
    const url = new URL(value);
    if (
      url.origin !== `https://${IMAGE_HOST}` ||
      url.username ||
      url.password ||
      !/^\/(?:profile_images|sticky\/default_profile_images)\//.test(url.pathname)
    ) {
      return '';
    }
    return url.origin + url.pathname;
  } catch {
    return '';
  }
}

/** Snaps a comment card setting to its 5-step grid inside its bounds. */
export function commentSetting(name: CommentSetting, value: unknown): number {
  const [minimum, maximum, fallback] = COMMENT_SETTINGS[name];
  return isFiniteNumber(value) ? minimum + Math.round((clamp(value, minimum, maximum) - minimum) / 5) * 5 : fallback;
}

/** True when `value` is exactly on the 5-step grid of a comment card setting. */
export function isCommentSetting(name: CommentSetting, value: unknown): value is number {
  if (typeof value !== 'number' || !Number.isInteger(value)) return false;
  const [minimum, maximum] = COMMENT_SETTINGS[name];
  return value >= minimum && value <= maximum && (value - minimum) % 5 === 0;
}
