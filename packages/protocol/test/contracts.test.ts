import assert from 'node:assert/strict';
import { test } from 'vitest';
import {
  acceptClips,
  bookmarkMessage,
  desktopPoll,
  parseMessage,
  phoneStatus,
  popupMessage,
  remotePollMessage,
  remoteSetupMessage,
  screenSnapshot,
  timelineMessage,
  windowMessage,
} from '../src';

test('extension messages are accepted only in their documented shape', () => {
  assert.deepEqual(parseMessage(popupMessage, { channel: 'scrollkit.popup', type: 'state' }), {
    channel: 'scrollkit.popup',
    type: 'state',
  });
  assert.equal(parseMessage(popupMessage, { channel: 'scrollkit.popup', type: 'eval' }), undefined);
  assert.equal(parseMessage(remoteSetupMessage, { channel: 'scrollkit.remote.setup', type: 'enable', tabId: -1 }), undefined);
  assert.equal(parseMessage(remoteSetupMessage, { channel: 'scrollkit.remote.setup', type: 'enable', tabId: 1.5 }), undefined);
  assert.deepEqual(parseMessage(remoteSetupMessage, { channel: 'scrollkit.remote.setup', type: 'enable', tabId: 4 }), {
    channel: 'scrollkit.remote.setup',
    type: 'enable',
    tabId: 4,
  });
  assert.equal(parseMessage(remotePollMessage, { channel: 'scrollkit.remote.poll', type: 'disconnect' }), undefined);
  assert.equal(parseMessage(windowMessage, { channel: 'scrollkit.window', type: 'leave', restore: 'minimized' })?.type, 'leave');
  const leave = parseMessage(windowMessage, { channel: 'scrollkit.window', type: 'leave', restore: 'minimized' });
  assert.equal(leave?.type === 'leave' ? leave.restore : 'not-leave', undefined, 'an unknown window state is dropped');
  assert.equal(parseMessage(bookmarkMessage, { channel: 'scrollkit.bookmark.native', type: 'open', postId: '../1' }), undefined);
});

test('observer messages from the page are bounded and checked', () => {
  const base = { channel: 'scrollkit.timeline.v1', name: 'HomeTimeline', id: 'abc', clips: [] };
  assert.ok(parseMessage(timelineMessage, { ...base, context: '/home' }));
  assert.ok(parseMessage(timelineMessage, { ...base, context: 'search:cats:video' }));
  assert.equal(parseMessage(timelineMessage, { ...base, context: 'javascript:alert(1)' }), undefined);
  assert.equal(parseMessage(timelineMessage, { ...base, context: `/${'x'.repeat(1000)}` }), undefined);
  assert.equal(parseMessage(timelineMessage, { ...base, context: '/home', features: 'x'.repeat(20000) })?.features, undefined);
  assert.equal(parseMessage(timelineMessage, { ...base, context: '/home', clips: 'nope' })?.clips.length, 0);
});

test('clips keep only X media hosts, known labels and bounded text', () => {
  const [clip] = acceptClips([
    {
      key: 'm1',
      postId: '42',
      variants: [
        { url: 'https://video.twimg.com/a/720x1280/a.mp4', label: '720p' },
        { url: 'https://evil.example/a.mp4', label: '480p' },
        { url: 'https://video.twimg.com/b.mp4', label: '<img>' },
      ],
      poster: 'https://evil.example/p.jpg',
      avatar: 'https://pbs.twimg.com/profile_images/1/a.jpg',
      user: 'not a handle!',
      text: 'x'.repeat(20000),
      lang: 'JA',
    },
  ]);
  assert.deepEqual(clip.variants, [{ url: 'https://video.twimg.com/a/720x1280/a.mp4', label: '720p' }]);
  assert.equal(clip.poster, '');
  assert.equal(clip.avatar, 'https://pbs.twimg.com/profile_images/1/a.jpg');
  assert.equal(clip.user, '');
  assert.equal(clip.text.length, 18000);
  assert.equal(clip.lang, 'ja');
  for (const lang of ['und', 'zxx', 'qme', 'qht', 'ja"><img', 'x'.repeat(40), 42]) {
    assert.equal(acceptClips([{ key: 'k', postId: '1', variants: clip.variants, lang }])[0]?.lang, undefined);
  }
  assert.equal(acceptClips([{ key: 'k', postId: '1', variants: clip.variants, lang: 'pt-BR' }])[0]?.lang, 'pt-br');
  assert.deepEqual(acceptClips(new Array(400).fill({ key: 'k', postId: '1', variants: [] })), []);
});

test('clips keep a duration only when it is a plausible number of seconds', () => {
  const variants = [{ url: 'https://video.twimg.com/a/720x1280/a.mp4', label: '720p' }];
  const duration = (value: unknown) => acceptClips([{ key: 'k', postId: '1', variants, duration: value }])[0]?.duration;
  assert.equal(duration(42.5), 42.5);
  for (const value of [0, -3, Number.NaN, Number.POSITIVE_INFINITY, 864_000, '42', null, undefined]) {
    assert.equal(duration(value), undefined);
  }
});

test('relay responses are parsed into safe defaults', () => {
  assert.deepEqual(desktopPoll({ screenConnected: true, commands: ['next', 'rm -rf', { command: 'volume', volume: 5 }] }), {
    screenConnected: true,
    screenAudio: false,
    commands: ['next'],
  });
  const phone = phoneStatus({
    paired: true,
    active: true,
    state: { ready: true, media: { url: 'https://video.twimg.com/a.mp4' }, screenConnected: true },
  });
  assert.equal(phone.state?.screenConnected, true);
  assert.equal('media' in (phone.state ?? {}), false, 'phones never receive media URLs');
  assert.deepEqual(phoneStatus({ paired: false, state: { ready: true } }), { paired: false, active: false });
  const revised = phoneStatus({
    paired: true,
    active: true,
    state: { ready: true, age: 120_000 },
    revisions: { lists: 'a1b2', comments: 'c3' },
    kept: { lists: true, comments: 'yes' },
  });
  assert.equal(revised.state?.age, 60_000, 'the age of a report is bounded');
  assert.deepEqual(revised.revisions, { lists: 'a1b2', comments: 'c3' });
  assert.deepEqual(revised.kept, { lists: true, comments: false });
  assert.equal(phoneStatus({ paired: true, state: {}, revisions: { lists: 'NOT OK', comments: 'c3' } }).revisions, undefined);

  const snapshot = screenSnapshot({
    phase: 'connected',
    v: 2,
    device: { id: 'screen-123', name: 'Salon' },
    playback: {
      paused: false,
      rate: 1,
      age: 10,
      epoch: 3,
      seq: 9,
      audio: 'here',
      media: {
        id: 'MEDIA_abcdef12',
        text: 'hello',
        sources: [
          { id: 'direct', path: 'https://video.twimg.com/direct.mp4' },
          { id: 'low', path: '/api/media/MEDIA_abcdef12/low', videoCodec: 'avc', container: 'mp4', width: 360, height: 640 },
          { id: 'evil', path: '/api/media/MEDIA_abcdef12/../../desktop/info' },
        ],
      },
    },
  });
  assert.equal(snapshot.phase, 'connected');
  const playback = snapshot.phase === 'connected' ? snapshot.playback : undefined;
  const media = playback?.media;
  assert.ok(media && 'sources' in media);
  assert.deepEqual(
    media.sources.map(source => source.path),
    ['/api/media/MEDIA_abcdef12/low'],
    'the screen only loads opaque relay paths',
  );
  assert.equal(media.url, '/api/media/MEDIA_abcdef12/low');
  assert.deepEqual(media.fallbacks, []);
  assert.deepEqual([playback?.epoch, playback?.seq, playback?.audio], [3, 9, 'here']);
  assert.deepEqual(screenSnapshot({ phase: 'pending', code: 'abc' }), { phase: 'expired' });
});
