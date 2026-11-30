import assert from 'node:assert/strict';
import type { Clip } from '@scrollkit/protocol';
import { test, vi } from 'vitest';
import { captionFile, loadCaptionTrack } from '../src/captions';

const MASTER = 'https://video.twimg.com/ext_tw_video/1/pu/pl/master.m3u8';
const files: Record<string, string> = {
  [MASTER]: [
    '#EXTM3U',
    '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="subs",NAME="English",LANGUAGE="en",DEFAULT=YES,URI="/ext_tw_video/1/pu/pl/subs-en.m3u8"',
  ].join('\n'),
  'https://video.twimg.com/ext_tw_video/1/pu/pl/subs-en.m3u8': [
    '#EXTM3U',
    '#EXTINF:4.0,',
    'seg-0.vtt',
    '#EXTINF:4.0,',
    'seg-1.vtt',
    '#EXTINF:4.0,',
    'https://evil.example/seg-2.vtt',
  ].join('\n'),
  'https://video.twimg.com/ext_tw_video/1/pu/pl/seg-0.vtt': 'WEBVTT\n\n00:00.500 --> 00:02.000\nFirst line\n',
  'https://video.twimg.com/ext_tw_video/1/pu/pl/seg-1.vtt': 'WEBVTT\n\n00:04.200 --> 00:05.000\nSecond line\n',
};

test('HLS subtitle playlists are resolved and their segments become cues (trusted hosts only)', async () => {
  const fetched: string[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async input => {
    const url = String(input);
    fetched.push(url);
    return url in files ? new Response(files[url]) : new Response('', { status: 404 });
  });
  const clip = { variants: [], captionPlaylist: MASTER, poster: '' } as unknown as Clip;
  const doc = { querySelectorAll: () => [] } as unknown as Document;
  const playlist = await captionFile(clip, doc);
  assert.equal(playlist, 'https://video.twimg.com/ext_tw_video/1/pu/pl/subs-en.m3u8');

  const cues: unknown[][] = [];
  class FakeCue {
    constructor(...values: unknown[]) {
      cues.push(values);
    }
  }
  const video = {
    ownerDocument: { defaultView: { VTTCue: FakeCue } },
    addTextTrack: () => ({ addCue() {} }),
  } as unknown as HTMLVideoElement;
  const track = await loadCaptionTrack(video, playlist);
  assert.ok(track);
  assert.deepEqual(cues, [
    [0.5, 2, 'First line'],
    [4.2, 5, 'Second line'],
  ]);
  assert.equal(
    fetched.some(url => url.startsWith('https://evil.example')),
    false,
  );
});
