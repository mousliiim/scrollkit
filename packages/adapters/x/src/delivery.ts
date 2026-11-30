/**
 * X media for the Adaptive Media Engine: the delivery policy the relay applies to X URLs, and the descriptor of a
 * clip. Imported by the relay through `@scrollkit/adapter-x/delivery`, so it must stay free of browser APIs and of
 * the rest of the adapter.
 */
import {
  type AudioCodec,
  createPlatformDelivery,
  type MediaDescriptor,
  type MediaVariant,
  type VideoCodec,
} from '@scrollkit/platform-sdk';

export const X_DELIVERY_HOST = 'video.twimg.com';

/**
 * Only X's video CDN, MP4 files for progressive playback and `.m3u8` playlists for HLS. HLS children (segments,
 * init segments, rendition and subtitle playlists) stay on the same host. Only the numeric `tag` and the
 * `container=fmp4` query parameters survive normalization; access parameters and fragments are removed.
 */
export const xDelivery = createPlatformDelivery({
  platformId: 'x',
  hosts: [X_DELIVERY_HOST],
  paths: { progressive: /^\/[\w./-]{1,400}\.mp4$/i, hls: /^\/[\w./-]{1,400}\.m3u8$/i },
  segmentPath: /^\/[\w./-]{1,400}\.(?:ts|m4s|mp4|m4a|aac|vtt|webvtt|m3u8)$/i,
  keepQuery: (name, value) => (name === 'tag' && /^\d{1,4}$/.test(value)) || (name === 'container' && value === 'fmp4'),
  maxLength: 750,
});

/** The fields of a clip the descriptor needs (the full `Clip` lives in `@scrollkit/protocol`). */
export interface XMediaInput {
  postId: string;
  mediaIndex?: number | undefined;
  screenRestricted?: boolean | undefined;
  variants: readonly { url: string; label: string; bitrate?: number | undefined }[];
  captionPlaylist?: string | undefined;
  duration?: number | undefined;
}

/** Codec hints in X's URL paths (`/vid/avc1/720x1280/…`). They are inferences: the planner can still fall back. */
function codecs(path: string): { video: VideoCodec; audio: AudioCodec; source: MediaVariant['codecSource'] } {
  const gif = path.startsWith('/tweet_video/');
  if (/\/(?:hevc|hvc1|hev1)\//i.test(path)) return { video: 'hevc', audio: gif ? 'none' : 'aac', source: 'inferred' };
  if (/\/avc1\//i.test(path) || gif) return { video: 'avc', audio: gif ? 'none' : 'aac', source: 'inferred' };
  return { video: 'unknown', audio: 'unknown', source: 'unknown' };
}

function size(path: string): { width?: number; height?: number } {
  const match = path.match(/\/(\d{2,5})x(\d{2,5})\//);
  return match ? { width: Number(match[1]), height: Number(match[2]) } : {};
}

/** Describes an X clip: every MP4 rendition (best first) and, last, the HLS master playlist when present. */
export function xMediaDescriptor(clip: XMediaInput): MediaDescriptor {
  const variants: MediaVariant[] = [];
  clip.variants.forEach((variant, index) => {
    const url = xDelivery.source(variant.url, 'progressive');
    if (!url) return;
    const path = new URL(url).pathname;
    const codec = codecs(path);
    variants.push({
      id: `v${index}`,
      url,
      delivery: 'progressive',
      container: 'mp4',
      videoCodec: codec.video,
      audioCodec: codec.audio,
      codecSource: codec.source,
      ...size(path),
      ...(variant.bitrate && { bitrate: variant.bitrate }),
    });
  });
  const playlist = xDelivery.source(clip.captionPlaylist, 'hls');
  if (playlist) {
    variants.push({
      id: 'hls',
      url: playlist,
      delivery: 'hls',
      container: 'unknown',
      videoCodec: 'unknown',
      audioCodec: 'unknown',
      codecSource: 'unknown',
    });
  }
  return {
    key: `${clip.postId}:${clip.mediaIndex ?? 0}`,
    platformId: 'x',
    kind: 'video',
    ...(clip.duration && Number.isFinite(clip.duration) && { duration: clip.duration }),
    variants,
    restrictions: { external: clip.screenRestricted ? 'forbidden' : 'allowed', cache: 'session' },
  };
}
