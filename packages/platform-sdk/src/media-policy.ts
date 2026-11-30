/**
 * Restrictive allowlist of the media a platform may load. Every boundary that receives a media URL from an
 * untrusted context (page world, phone, relay) checks it against the policy of the platform it belongs to:
 * HTTPS only, exact host match, default port, no credentials. Adding a platform never widens another one.
 */
export interface MediaPolicyOptions {
  /** Hosts serving video files and caption playlists. */
  videoHosts: readonly string[];
  /** Hosts serving posters and avatars. */
  imageHosts: readonly string[];
  /** Optional extra check on the path of video URLs (for example only `.mp4` files). */
  videoPath?: RegExp;
}

export interface MediaPolicy {
  readonly videoHosts: readonly string[];
  readonly imageHosts: readonly string[];
  /** The normalized URL when it is an allowed video, otherwise an empty string. */
  video(value: unknown): string;
  /** The normalized URL when it is an allowed image, otherwise an empty string. */
  image(value: unknown): string;
}

const HOST = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;

function allowed(value: unknown, hosts: ReadonlySet<string>, path?: RegExp): string {
  if (typeof value !== 'string' || value.length > 2048) return '';
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.port || !hosts.has(url.hostname)) return '';
    if (path && !path.test(url.pathname)) return '';
    return url.href;
  } catch {
    return '';
  }
}

export function createMediaPolicy({ videoHosts, imageHosts, videoPath }: MediaPolicyOptions): MediaPolicy {
  for (const host of [...videoHosts, ...imageHosts]) {
    if (!HOST.test(host)) throw new Error(`Invalid media host: ${host}`);
  }
  const videos = new Set(videoHosts);
  const images = new Set(imageHosts);
  return {
    videoHosts: [...videoHosts],
    imageHosts: [...imageHosts],
    video: value => allowed(value, videos, videoPath),
    image: value => allowed(value, images),
  };
}
