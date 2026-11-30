/** Matching between what the user selected on X (post URL, poster, video source) and extracted clips. */
import { type Clip, imageURL, isPostId, type VideoSelection, videoURL } from '@scrollkit/protocol';

/** Parses `/<user>/status/<id>[/video/<n>]` paths. */
export function postReference(pathname: string | undefined): VideoSelection {
  const [, user, postId, index] = pathname?.match(/^\/(\w+)\/status\/(\d{1,25})(?:\/video\/(\d+))?(?:\/|$)/) ?? [];
  return postId ? { postId, user, index: index ? Number(index) - 1 : undefined } : {};
}

/** Identifies a CDN asset independently of its quality variant and of the post that shares it. */
function assetKey(value: unknown): string {
  const trusted = videoURL(value) || imageURL(value);
  if (!trusted) return '';
  const { pathname } = new URL(trusted);
  const asset = pathname.match(/^\/(ext_tw_video|amplify_video|tweet_video)(?:_thumb)?\/([^/]+)/);
  if (asset) return `${asset[1]}:${asset[2]?.replace(/\.[a-z]+\d*$/i, '')}`;
  return pathname.replace(/\/\d+x\d+\//, '/');
}

function matchesAsset(selection: VideoSelection, video: Clip): boolean {
  const hints = [assetKey(selection.poster), assetKey(selection.source)].filter(Boolean);
  return [video.poster, video.url, ...video.variants.map(item => item.url)].some(url => {
    const key = assetKey(url);
    return key && hints.includes(key);
  });
}

/** Picks the clip that corresponds to a selection, or undefined when it is not (yet) known. */
export function selectVideo(selection: VideoSelection, clips: Iterable<Clip>): Clip | undefined {
  const videos = [...clips];
  const samePost = videos.filter(video => video.postId === selection.postId);
  const hasMediaHint = Boolean(selection.poster || selection.source);
  if (hasMediaHint) {
    const exact = samePost.find(video => matchesAsset(selection, video)) ?? videos.find(video => matchesAsset(selection, video));
    if (exact) return exact;
  }
  if (Number.isInteger(selection.index) && (selection.index ?? -1) >= 0) {
    return samePost.find(video => video.mediaIndex === selection.index);
  }
  return hasMediaHint ? undefined : samePost[0];
}

/**
 * Sources for the external screen: TVs and consoles decode ≤ 480p MP4 most reliably, so the highest such
 * variant comes first, followed by fallbacks up to 720p (≤ 480p first, then increasing sizes).
 */
export function screenVideoSources(clip: Pick<Clip, 'variants'> | undefined): { url: string; fallbacks: string[] } {
  const variants = (clip?.variants ?? [])
    .map(variant => ({ url: variant.url, size: Number.parseInt(variant.label, 10), label: variant.label }))
    .filter(variant => typeof variant.url === 'string' && variant.url);
  const compatible = variants.filter(variant => variant.size > 0 && variant.size <= 480).sort((a, b) => b.size - a.size);
  const known = variants.filter(variant => variant.size > 0).sort((a, b) => a.size - b.size);
  const preferred = compatible[0] ?? known[0] ?? variants.at(-1);
  const fallbacks = variants
    .filter(
      variant => variant.url !== preferred?.url && ((variant.size > 0 && variant.size <= 720) || variant.label === 'Original'),
    )
    .sort((a, b) => {
      const firstGroup = a.size > 0 && a.size <= 480 ? 0 : 1;
      const secondGroup = b.size > 0 && b.size <= 480 ? 0 : 1;
      return firstGroup - secondGroup || (firstGroup ? (a.size || Infinity) - (b.size || Infinity) : b.size - a.size);
    });
  return { url: preferred?.url ?? '', fallbacks: fallbacks.map(variant => variant.url) };
}

/** A clip built directly from a native MP4 the user selected, before X's data for it is known. */
export function directVideo(selection: VideoSelection): Clip | undefined {
  const url = videoURL(selection.source);
  if (!isPostId(selection.postId) || !url || !/\.mp4$/i.test(new URL(url).pathname)) return undefined;
  return {
    key: url,
    url,
    variants: [{ url, label: 'Original' }],
    postId: selection.postId,
    user: selection.user ?? '',
    poster: selection.poster ?? '',
  };
}

/** Every alias of a clip in the watch history: its media key and its canonical CDN path. */
export function clipIdentities(clip: unknown): string[] {
  if (!clip || typeof clip !== 'object') return [];
  const key = 'key' in clip ? clip.key : undefined;
  if (typeof key !== 'string' || key.length > 500) return [];
  const identities = [key];
  const source = 'url' in clip ? clip.url : undefined;
  if (typeof source !== 'string') return identities;
  try {
    const url = new URL(source);
    if (url.origin !== 'https://video.twimg.com') return identities;
    const media = url.pathname.match(/^\/(ext_tw_video|amplify_video|tweet_video)\/([\w-]+)/);
    if (media) identities.push(`media:${media[1]}:${media[2]?.replace(/\.mp4$/i, '')}`);
    else identities.push(`media:${url.pathname.replace(/\/\d+x\d+\//, '/')}`);
  } catch {
    // A media key still identifies videos without a canonical URL.
  }
  return identities.filter(identity => identity.length <= 500);
}
