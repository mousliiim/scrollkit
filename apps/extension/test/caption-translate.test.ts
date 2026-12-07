import assert from 'node:assert/strict';
import { test } from 'vitest';
import { translatedCaptions } from '../src/player-view/caption-translate';
import type { TextTranslator } from '../src/player-view/translate';

/** Just enough of a video and its text tracks. */
function fakeVideo() {
  const tracks: { language: string; mode: string; cues: { startTime: number; endTime: number; text: string }[] }[] = [];
  const addTrack = (_kind: string, _label: string, language: string) => {
    const track = {
      language,
      mode: 'hidden',
      cues: [] as { startTime: number; endTime: number; text: string }[],
      addCue(cue: { startTime: number; endTime: number; text: string }) {
        track.cues.push(cue);
      },
    };
    tracks.push(track);
    return track;
  };
  class VTTCue {
    constructor(
      public startTime: number,
      public endTime: number,
      public text: string,
    ) {}
  }
  const video = { currentTime: 0, ownerDocument: { defaultView: { VTTCue } }, addTextTrack: addTrack };
  return { video: video as unknown as HTMLVideoElement, tracks, addTrack };
}

const settle = () => new Promise(resolve => setTimeout(resolve, 0));

test("captions are shown as they come, or translated into the reader's language with the original as a fallback", async () => {
  const { video, tracks, addTrack } = fakeVideo();
  const base = {
    find: async () => 'https://video.twimg.com/subs.m3u8',
    load: async () => {
      const track = addTrack('subtitles', 'X', 'ru');
      track.addCue({ startTime: 0, endTime: 1, text: 'Привет' });
      track.addCue({ startTime: 1, endTime: 2, text: '<i>Пока</i>' });
      return track as unknown as TextTrack;
    },
  };
  let fail = false;
  const translator: TextTranslator = {
    available: true,
    offers: lang => lang === 'ru',
    prepare() {},
    translate: async text => {
      if (fail) throw new Error('no model');
      return `[fr] ${text}`;
    },
  };
  const captions = translatedCaptions(base, translator);
  captions.setTranslating(false);
  const original = await captions.load(video, 'https://video.twimg.com/subs.m3u8');
  assert.equal(original, tracks[0]);
  assert.deepEqual(captions.details(video), { original: 'ru', translatable: true, translated: false, failed: false });

  captions.setTranslating(true);
  const translated = await captions.load(video, 'https://video.twimg.com/subs.m3u8');
  await settle();
  assert.notEqual(translated, original, 'a translated copy, the original is loaded once');
  assert.deepEqual(
    tracks[1]?.cues.map(cue => cue.text),
    ['[fr] Привет', '[fr] Пока'],
    'markup is dropped before translating',
  );

  // A failed translation keeps the original text, and is tried again after a new choice.
  fail = true;
  captions.retry();
  const { video: other, tracks: otherTracks, addTrack: otherAdd } = fakeVideo();
  base.load = async () => {
    const track = otherAdd('subtitles', 'X', 'ru');
    track.addCue({ startTime: 0, endTime: 1, text: 'Да' });
    return track as unknown as TextTrack;
  };
  await captions.load(other, 'https://video.twimg.com/other.m3u8');
  await settle();
  assert.deepEqual(
    otherTracks[1]?.cues.map(cue => cue.text),
    ['Да'],
  );
  assert.equal(captions.details(other)?.failed, true);
});
