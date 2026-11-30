/** WebVTT parsing and text track creation, independent of where caption files come from. */

export type CaptionCue = [start: number, end: number, text: string];

const TIMESTAMP = '(?:(\\d+):)?(\\d{2}):(\\d{2}\\.\\d{3})';
const CUE_TIMING = new RegExp(`^${TIMESTAMP}\\s+-->\\s+${TIMESTAMP}`);
const LOCAL_TIMESTAMP = new RegExp(`X-TIMESTAMP-MAP=[^\\r\\n]*LOCAL:${TIMESTAMP}`);
const MAX_BLOCKS = 1500;

const seconds = (hours: string | undefined, minutes: string | undefined, rest: string | undefined) =>
  (Number(hours) || 0) * 3600 + Number(minutes) * 60 + Number(rest);

/**
 * Parses WebVTT cues. HLS subtitle segments carry `X-TIMESTAMP-MAP` and are shifted by the segment
 * `offset` (seconds); plain files with cues earlier than the offset are shifted the same way.
 */
export function captionCues(source: string, offset = 0): CaptionCue[] {
  if (!/^﻿?WEBVTT\b/.test(source)) return [];
  const cues: CaptionCue[] = [];
  const local = source.match(LOCAL_TIMESTAMP);
  for (const block of source.split(/\r?\n\s*\r?\n/).slice(0, MAX_BLOCKS)) {
    const lines = block.split(/\r?\n/);
    const index = lines.findIndex(line => CUE_TIMING.test(line));
    const timing = index < 0 ? null : lines[index]?.match(CUE_TIMING);
    if (!timing) continue;
    const [, h, m, s, endH, endM, endS] = timing;
    const start = seconds(h, m, s);
    const end = seconds(endH, endM, endS);
    const adjustment = local ? Math.max(0, offset - seconds(local[1], local[2], local[3])) : start < offset - 0.5 ? offset : 0;
    const text = lines
      .slice(index + 1)
      .join('\n')
      .trimEnd()
      .slice(0, 800);
    if (end > start && text) cues.push([start + adjustment, end + adjustment, text]);
  }
  return cues;
}

/** Adds a subtitles track with unique cues to a video. Returns undefined when there is nothing to show. */
export function addCaptionTrack(video: HTMLVideoElement, cues: readonly CaptionCue[], language: string): TextTrack | undefined {
  const Cue = video.ownerDocument.defaultView?.VTTCue;
  if (!cues.length || !Cue) return undefined;
  const track = video.addTextTrack('subtitles', 'X', language);
  const unique = new Set<string>();
  for (const cue of cues) {
    const key = cue.join('\u0000');
    if (unique.has(key)) continue;
    unique.add(key);
    track.addCue(new Cue(...cue));
  }
  return track;
}

const isTimedTrack = (track: TextTrack) => track.kind === 'captions' || track.kind === 'subtitles';

/** The first captions or subtitles track already attached to the video. */
export const embeddedCaptions = (video: HTMLVideoElement): TextTrack | undefined => [...video.textTracks].find(isTimedTrack);

/** Where captions of a clip come from (implemented by the X adapter). */
export interface CaptionSource<C> {
  /** URL of a caption file or playlist for the clip, or '' when there is none. */
  find(clip: C, document: Document): Promise<string>;
  /** Loads cues from a URL returned by `find` and attaches them to the video. */
  load(video: HTMLVideoElement, url: string): Promise<TextTrack | undefined>;
}
