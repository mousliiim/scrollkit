/** Captions of X videos: native `<track>` elements on the page, or WebVTT renditions in HLS playlists. */
import { addCaptionTrack, type CaptionCue, type CaptionSource, captionCues } from '@scrollkit/core';
import { language } from '@scrollkit/i18n';
import { type Clip, languageTag, videoURL } from '@scrollkit/protocol';

const MAX_SEGMENTS = 160;
/** Language of the caption files found lately (X's `LANGUAGE`, else the post's), by URL. */
const languages = new Map<string, string>();
const MAX_LANGUAGES = 100;

function rememberLanguage(url: string, lang: string | undefined): string {
  if (url && lang) {
    languages.set(url, lang);
    if (languages.size > MAX_LANGUAGES) {
      const oldest = languages.keys().next();
      if (!oldest.done) languages.delete(oldest.value);
    }
  }
  return url;
}
const PARALLEL_SEGMENTS = 8;

/** A media file URL resolved against `base`, kept only on X's video CDN with the expected extension. */
function mediaFile(value: string | undefined, base: string | undefined, extension: string): string {
  if (!value) return '';
  try {
    const url = new URL(value, base);
    return url.pathname.endsWith(extension) ? videoURL(url.href) : '';
  } catch {
    return '';
  }
}

async function read(url: string): Promise<string> {
  const response = await fetch(url, { signal: AbortSignal.timeout(5500), redirect: 'error' });
  if (!response.ok) throw new Error('Caption request failed');
  return (await response.text()).slice(0, 600000);
}

const isTimedTrack = (track: HTMLTrackElement) => track.kind === 'captions' || track.kind === 'subtitles';

/** Finds a caption file for a clip: a `.vtt` track of the same video on the page, else the HLS subtitles. */
export async function captionFile(clip: Clip, doc: Document): Promise<string> {
  for (const video of doc.querySelectorAll('video')) {
    const sameSource = clip.variants.some(variant => [video.currentSrc, video.src].includes(variant.url));
    if (!sameSource && (!clip.poster || video.poster !== clip.poster)) continue;
    const track = [...video.querySelectorAll('track')].find(item => isTimedTrack(item) && mediaFile(item.src, undefined, '.vtt'));
    if (track) return rememberLanguage(track.src, languageTag(track.srclang) ?? clip.lang);
  }
  const master = mediaFile(clip.captionPlaylist, undefined, '.m3u8');
  if (!master) return '';
  const entries = (await read(master))
    .split(/\r?\n/)
    .filter(line => /^#EXT-X-MEDIA:TYPE=SUBTITLES(?:,|$)/.test(line))
    .map(line => ({
      url: line.match(/\bURI="([^"]+)"/)?.[1],
      locale: line.match(/\bLANGUAGE="([^"]+)"/)?.[1],
      isDefault: /\bDEFAULT=YES\b/.test(line),
    }))
    .filter(entry => entry.url);
  const selected =
    entries.find(entry => entry.locale?.toLowerCase().split('-')[0] === language()) ??
    entries.find(entry => entry.isDefault) ??
    entries[0];
  if (!selected) return '';
  const url = mediaFile(selected.url, master, '.m3u8') || mediaFile(selected.url, master, '.vtt');
  return rememberLanguage(url, languageTag(selected.locale) ?? clip.lang);
}

async function playlistCues(url: string): Promise<CaptionCue[]> {
  let offset = 0;
  let duration = 0;
  const segments: { segment: string; offset: number }[] = [];
  for (const line of (await read(url)).split(/\r?\n/)) {
    if (line.startsWith('#EXTINF:')) duration = Number.parseFloat(line.slice(8)) || 0;
    if (!line || line.startsWith('#')) continue;
    const segment = mediaFile(line, url, '.vtt');
    if (segment) segments.push({ segment, offset });
    offset += duration;
    if (segments.length >= MAX_SEGMENTS) break;
  }
  const cues: CaptionCue[] = [];
  for (let index = 0; index < segments.length; index += PARALLEL_SEGMENTS) {
    const batch = segments.slice(index, index + PARALLEL_SEGMENTS);
    const results = await Promise.all(
      batch.map(async ({ segment, offset: start }) => {
        try {
          return captionCues(await read(segment), start);
        } catch {
          return [];
        }
      }),
    );
    cues.push(...results.flat());
  }
  return cues;
}

/**
 * Loads a `.vtt` file or an HLS subtitle playlist and attaches its cues to the video. The track's `language` is the
 * language of the captions when X or the post tells it ('' otherwise).
 */
export async function loadCaptionTrack(video: HTMLVideoElement, url: string): Promise<TextTrack | undefined> {
  const cues = new URL(url).pathname.endsWith('.vtt') ? captionCues(await read(url)) : await playlistCues(url);
  return addCaptionTrack(video, cues, languages.get(url) ?? '');
}

export const xCaptions: CaptionSource<Clip> = { find: captionFile, load: loadCaptionTrack };
