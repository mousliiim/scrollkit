/**
 * Captions in the reader's translation language. Wraps the platform's caption source: the original track is loaded
 * once per video, then the deck gets either that track or a translated copy, filled cue by cue with the browser's
 * on-device translator, starting at the current time. When the translator fails (no model for the language, no
 * download allowed), the copy shows the original text, so captions never go missing.
 */
import type { CaptionSource } from '@scrollkit/core';
import { readFlag, saveSetting } from '@scrollkit/storage';
import { type TextTranslator, translationTarget } from './translate';

type Cue = [start: number, end: number, text: string];

/** What the captions menu shows for a video. */
export interface CaptionDetails {
  /** Language of the original captions ('' when unknown). */
  original: string;
  /** Whether the captions can be translated into the reader's translation language. */
  translatable: boolean;
  /** Whether the captions shown are translated. */
  translated: boolean;
  /** The last translation failed: the original text is shown instead. */
  failed: boolean;
}

interface Entry {
  url: string;
  original: TextTrack;
  cues: Cue[];
  lang: string;
  translations: Map<string, Slot>;
}

interface Slot {
  track: TextTrack;
  failed: boolean;
  /** The reader's choice it was made for: a failed copy is tried again after a new choice. */
  attempt: number;
}

export interface TranslatedCaptions<C> extends CaptionSource<C> {
  details(video: HTMLVideoElement | undefined): CaptionDetails | undefined;
  /** Whether captions are shown translated (saved as `captions-translate`). */
  translating(): boolean;
  setTranslating(enabled: boolean): void;
  /** The reader changed the translation choice: copies that failed are tried again. */
  retry(): void;
}

/** Cue text without WebVTT markup (`<i>`, `<c.color>`, karaoke timestamps). */
const plain = (text: string) =>
  text
    .replace(/<[^>]*>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ');

export function translatedCaptions<C>(
  base: CaptionSource<C>,
  translator: TextTranslator | undefined,
  onDetails: (video: HTMLVideoElement) => void = () => {},
): TranslatedCaptions<C> {
  const entries = new WeakMap<HTMLVideoElement, Entry>();
  let translating = readFlag('captions-translate');
  let attempt = 0;

  const offered = (entry: Entry) => Boolean(translator && entry.lang && translator.offers(entry.lang));

  /** Fills a translated copy of the captions, nearest cues first; the original text stands in for failures. */
  async function fill(video: HTMLVideoElement, entry: Entry, target: string, slot: Slot) {
    const Cue = video.ownerDocument.defaultView?.VTTCue;
    if (!Cue || !translator) return;
    const now = video.currentTime || 0;
    // From the cue playing now onwards, then the earlier ones.
    const order = entry.cues
      .map((cue, index) => ({ cue, index }))
      .sort((a, b) => {
        const late = (item: { cue: Cue }) => (item.cue[1] < now ? 1 : 0);
        return late(a) - late(b) || a.cue[0] - b.cue[0];
      });
    const translations = new Map<string, string>();
    for (const { cue } of order) {
      if (entry.translations.get(target) !== slot) return;
      const text = plain(cue[2]).trim();
      let result = translations.get(text);
      if (result === undefined && text && !slot.failed) {
        try {
          result = await translator.translate(text, entry.lang);
        } catch {
          slot.failed = true;
          onDetails(video);
        }
      }
      result ??= cue[2];
      translations.set(text, result);
      slot.track.addCue(new Cue(cue[0], cue[1], result));
    }
  }

  function track(video: HTMLVideoElement, entry: Entry): TextTrack {
    if (!translating || !offered(entry)) return entry.original;
    const target = translationTarget();
    let slot = entry.translations.get(target);
    if (slot?.failed && slot.attempt !== attempt) {
      slot.track.mode = 'disabled';
      slot = undefined;
    }
    if (!slot) {
      slot = { track: video.addTextTrack('subtitles', 'ScrollKit', target), failed: false, attempt };
      slot.track.mode = 'hidden';
      entry.translations.set(target, slot);
      void fill(video, entry, target, slot);
    }
    return slot.track;
  }

  return {
    find: (clip, document) => base.find(clip, document),
    async load(video, url) {
      let entry = entries.get(video);
      if (!entry || entry.url !== url) {
        const original = await base.load(video, url);
        if (!original) return undefined;
        // Cues are only readable while the track is not disabled: keep a copy.
        if (original.mode === 'disabled') original.mode = 'hidden';
        const cues = Array.from(
          original.cues ?? [],
          (cue): Cue => [cue.startTime, cue.endTime, 'text' in cue && typeof cue.text === 'string' ? cue.text : ''],
        ).filter(cue => cue[2]);
        entry = { url, original, cues, lang: original.language.toLowerCase(), translations: new Map() };
        entries.set(video, entry);
      }
      const result = track(video, entry);
      onDetails(video);
      return result;
    },
    details(video) {
      const entry = video && entries.get(video);
      if (!entry) return undefined;
      const slot = entry.translations.get(translationTarget());
      const translated = translating && offered(entry);
      return { original: entry.lang, translatable: offered(entry), translated, failed: translated && Boolean(slot?.failed) };
    },
    translating: () => translating,
    retry() {
      attempt++;
    },
    setTranslating(enabled) {
      translating = enabled;
      saveSetting('captions-translate', enabled);
    },
  };
}
