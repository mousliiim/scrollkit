import assert from 'node:assert/strict';
import { test } from 'vitest';
import {
  type DesktopMedia,
  desktopInfo,
  desktopMedia,
  REMOTE_HISTORY_LIMIT,
  REMOTE_UP_NEXT_LIMIT,
  remoteCommand,
  remoteStatus,
  remoteThumbnail,
  wireDescriptor,
} from '../src';

const DESCRIPTOR = {
  key: '1:0',
  platformId: 'x',
  kind: 'video',
  variants: [{ id: 'v0', url: 'https://video.twimg.com/a.mp4', delivery: 'progressive', container: 'mp4' }],
  restrictions: { external: 'allowed', cache: 'session' },
};

/** A media block of the desktop status around a valid descriptor (assertions below check the details). */
const screenMedia = (value: Record<string, unknown>) => desktopMedia({ descriptor: DESCRIPTOR, ...value }) as DesktopMedia;

const id = '0123456789abcdef';
test('accepts existing playback commands and validates discovery payloads', () => {
  assert.equal(remoteCommand('next'), 'next');
  assert.equal(remoteCommand('search'), null);
  assert.deepEqual(remoteCommand({ command: 'shuffle', id, extra: 'ignored' }), { command: 'shuffle', id });
  assert.deepEqual(remoteCommand({ command: 'search', id, topic: '  photo   de rue\n ' }), {
    command: 'search',
    id,
    topic: 'photo de rue',
  });
  for (const topic of [' ', 'x'.repeat(121), null]) assert.equal(remoteCommand({ command: 'search', id, topic }), null);
  assert.equal(remoteCommand({ command: 'search', id: 'bad', topic: 'cats' }), null);
});

test('reports discovery progress even when the open player has no video yet', () => {
  const discovery = { command: 'search', id, topic: 'photo', phase: 'loading' };
  const state = remoteStatus({ ready: true, playable: false, discovery });
  assert.equal(state.ready, true);
  assert.equal(state.playable, false);
  assert.deepEqual(state.discovery, discovery);
  assert.equal(remoteStatus({ discovery: { ...discovery, phase: 'other' } }).discovery, null);
  assert.equal(remoteStatus({ ready: true }).playable, true);
});

test('restricted media never reach the screen block, and a descriptor must allow external playback', () => {
  assert.deepEqual(remoteStatus({ ready: true, media: { unavailable: true, text: 'private' } }).media, { unavailable: true });
  const forbidden = { ...DESCRIPTOR, restrictions: { external: 'forbidden', cache: 'session' } };
  assert.deepEqual(desktopMedia({ descriptor: forbidden }), { unavailable: true });
  // Missing restrictions default to the safe side.
  const { restrictions: _restrictions, ...unknown } = DESCRIPTOR;
  assert.deepEqual(desktopMedia({ descriptor: unknown }), { unavailable: true });
});

test('validates live speed and momentary previews separately from discovery', () => {
  assert.deepEqual(remoteCommand({ command: 'speed', rate: 1.253 }), { command: 'speed', rate: 1.25 });
  assert.equal(remoteCommand({ command: 'speed', rate: 100 }), null);
  assert.deepEqual(remoteCommand({ command: 'speed-preview', rate: null }), { command: 'speed-preview', rate: null });
  assert.equal(remoteCommand({ command: 'speed-preview', rate: 1.1 }), null);
  assert.equal(remoteCommand('replies-auto'), 'replies-auto');
  assert.equal(remoteCommand('fullscreen-comments-pause'), 'fullscreen-comments-pause');
  assert.equal(remoteStatus({ autoReplies: true, rate: 0.55, rateTarget: 1.5 }).rateTarget, 1.5);
});

test('a phone action identifies the exact post and its intended state', () => {
  const input = { command: 'post-action', id, postId: '137', kind: 'bookmark', enabled: false };
  assert.deepEqual(remoteCommand(input), input);
  assert.equal(remoteCommand({ ...input, enabled: 'false' }), null);
  assert.equal(remoteCommand({ ...input, postId: '/not-a-post' }), null);
  assert.equal(remoteCommand({ ...input, kind: 'unrelated' }), null);
  const status = remoteStatus({
    ready: true,
    post: { id: '137', like: true, pending: ['bookmark', 'unrelated'] },
    postResults: [{ ...input, error: 'changed' }],
  });
  assert.deepEqual(status.post.pending, ['bookmark']);
  assert.equal(status.post.like, true);
  assert.equal(status.postResults[0].error, 'changed');
});

test('validates remote playback settings and keeps comments bounded', () => {
  assert.deepEqual(remoteCommand({ command: 'volume', volume: 0.437 }), { command: 'volume', volume: 0.44 });
  assert.equal(remoteCommand({ command: 'volume', volume: 2 }), null);
  assert.deepEqual(remoteCommand({ command: 'comment-size', value: 125 }), { command: 'comment-size', value: 125 });
  assert.deepEqual(remoteCommand({ command: 'comment-size', value: 50 }), { command: 'comment-size', value: 50 });
  assert.equal(remoteCommand({ command: 'comment-size', value: 145 }), null);
  assert.equal(remoteCommand({ command: 'comment-size', value: 83 }), null);
  assert.deepEqual(remoteCommand({ command: 'comment-transparency', value: 45 }), { command: 'comment-transparency', value: 45 });
  assert.deepEqual(remoteCommand({ command: 'comment-transparency', value: 90 }), { command: 'comment-transparency', value: 90 });
  assert.equal(remoteCommand({ command: 'comment-transparency', value: 95 }), null);
  assert.equal(remoteCommand({ command: 'comment-transparency', value: 44 }), null);
  assert.deepEqual(remoteCommand({ command: 'comment-speed', value: 125 }), { command: 'comment-speed', value: 125 });
  assert.equal(remoteCommand({ command: 'comment-speed', value: 203 }), null);
  assert.equal(remoteCommand({ command: 'comment-speed', value: 128 }), null);
  assert.equal(remoteCommand('fullscreen-comments-pause'), 'fullscreen-comments-pause');
  assert.equal(remoteCommand({ command: 'phone-replies', open: 'yes' }), null);
  assert.deepEqual(remoteCommand({ command: 'phone-replies', open: true }), { command: 'phone-replies', open: true });
  const state = remoteStatus({
    ready: true,
    fullscreen: true,
    fullscreenCommentsPaused: true,
    fullscreenCommentSpeed: 125,
    autoNext: true,
    fit: 'fill',
    captionsAvailable: true,
    comments: {
      id: '123',
      phase: 'ready',
      items: [
        { id: '456', author: 'alice', text: 'x'.repeat(500) },
        { id: 'bad', text: 'ignored' },
      ],
    },
  });
  assert.equal(state.fullscreen, true);
  assert.equal(state.fullscreenCommentSize, 100);
  assert.equal(state.fullscreenCommentTransparency, 30);
  assert.equal(state.fullscreenCommentSpeed, 125);
  assert.equal(state.fullscreenCommentsPaused, true);
  const clampedCard = remoteStatus({ fullscreenCommentSize: 200, fullscreenCommentTransparency: 0, fullscreenCommentSpeed: 220 });
  assert.equal(clampedCard.fullscreenCommentSize, 140);
  assert.equal(clampedCard.fullscreenCommentTransparency, 0);
  assert.equal(clampedCard.fullscreenCommentSpeed, 200);
  assert.equal(state.autoNext, true);
  assert.equal(state.fit, 'fill');
  assert.equal(state.comments.items.length, 1);
  assert.equal(state.comments.items[0].text.length, 440);
});

test('a display avatar uses the public profile CDN path without parameters', () => {
  assert.equal(
    screenMedia({ avatar: 'https://pbs.twimg.com/profile_images/1/face_normal.jpg?token=secret' }).avatar,
    'https://pbs.twimg.com/profile_images/1/face_normal.jpg',
  );
  for (const avatar of ['https://host.example/profile_images/1/face.jpg', 'https://pbs.twimg.com/media/face.jpg']) {
    assert.equal(screenMedia({ avatar }).avatar, '');
  }
});

test('media descriptors are bounded: unique variant ids, HTTPS only, known enums, at most 16 variants', () => {
  const variant = (id: string, url = `https://video.twimg.com/${id}.mp4`) => ({
    id,
    url,
    delivery: 'progressive',
    container: 'mp4',
  });
  const descriptor = wireDescriptor({
    ...DESCRIPTOR,
    variants: [
      variant('a'),
      variant('a'),
      variant('b', 'http://video.twimg.com/b.mp4'),
      { ...variant('c'), videoCodec: 'teleport', width: 720, height: 1280, bitrate: -1 },
      { ...variant('d'), delivery: 'rtsp' },
      ...Array.from({ length: 20 }, (_, index) => variant(`v${index}`)),
    ],
  });
  assert.ok(descriptor);
  assert.deepEqual(
    descriptor.variants.slice(0, 2).map(item => item.id),
    ['a', 'c'],
  );
  assert.equal(descriptor.variants[1]?.videoCodec, 'unknown');
  assert.equal(descriptor.variants[1]?.width, 720);
  assert.equal(descriptor.variants[1]?.bitrate, undefined);
  assert.ok(descriptor.variants.length <= 16);
  assert.equal(wireDescriptor({ ...DESCRIPTOR, key: 'has spaces' }), null);
  assert.equal(wireDescriptor({ ...DESCRIPTOR, platformId: 'X!' }), null);
  const upcoming = desktopMedia({
    descriptor: DESCRIPTOR,
    upcoming: [
      { role: 'next', descriptor: { ...DESCRIPTOR, key: '2:0' } },
      { role: 'sideways', descriptor: DESCRIPTOR },
      { role: 'previous', descriptor: { ...DESCRIPTOR, restrictions: { external: 'forbidden' } } },
    ],
  }) as DesktopMedia;
  assert.deepEqual(
    upcoming.upcoming.map(item => [item.role, item.descriptor.key]),
    [['next', '2:0']],
  );
});

test('a fullscreen reply is safely included in the external screen video state', () => {
  const media = screenMedia({
    screenComment: {
      id: '456',
      handle: 'alice',
      name: 'Alice',
      text: 'Readable reply',
      date: 'Wed Nov 27 10:24:00 +0000 2026',
      likeCount: 1234,
      repostCount: 5,
      bookmarkCount: 2,
      avatar: 'https://pbs.twimg.com/profile_images/1/alice.jpg?token=private',
    },
  });
  assert.deepEqual(media.screenComment, {
    id: '456',
    author: 'alice',
    name: 'Alice',
    text: 'Readable reply',
    date: 'Wed Nov 27 10:24:00 +0000 2026',
    likeCount: 1234,
    repostCount: 5,
    bookmarkCount: 2,
    avatar: 'https://pbs.twimg.com/profile_images/1/alice.jpg',
  });
  assert.equal(screenMedia({ screenComment: { id: 'bad', text: 'ignored' } }).screenComment, null);
});

test('the phone sees a bounded post summary and the platform capabilities it may use', () => {
  const status = remoteStatus({
    ready: true,
    post: { id: '42', author: 'alice', name: 'Alice'.repeat(40), text: 'x'.repeat(2000), like: false },
    platform: { id: 'x', name: 'X', capabilities: ['playback', 'comments', 'teleport', 'comments'] },
  });
  assert.equal(status.post?.name.length, 80);
  assert.equal(status.post?.text.length, 1000);
  assert.deepEqual(status.platform, { id: 'x', name: 'X', capabilities: ['playback', 'comments'] });
  assert.equal(remoteStatus({ ready: true, platform: { id: 'Not A Slug', capabilities: [] } }).platform, null);
  assert.equal(remoteStatus({ ready: false, platform: { id: 'x', name: 'X', capabilities: [] } }).platform, null);
});

test('desktop info keeps known device counts, the LAN state and the launcher folder only', () => {
  const defaults = { lan: 'off', lanError: '', launcher: false, folder: '', devices: [] };
  assert.deepEqual(
    desktopInfo({ code: '123456', urls: ['http://192.168.1.2:4781/', 'javascript:x'], active: true, phones: 2, screen: true }),
    { code: '123456', urls: ['http://192.168.1.2:4781/'], active: true, phones: 2, screen: true, ...defaults },
  );
  assert.deepEqual(desktopInfo({ phones: -3, screen: 'yes', lan: 'maybe', folder: 'C:\\a\nb' }), {
    code: '',
    urls: [],
    active: false,
    phones: 0,
    screen: false,
    ...defaults,
  });
  const launched = desktopInfo({ lan: 'unavailable', lanError: 'Firewall', launcher: true, folder: 'C:\\Users\\me\\ScrollKit' });
  assert.deepEqual(
    [launched.lan, launched.lanError, launched.launcher, launched.folder],
    ['unavailable', 'Firewall', true, 'C:\\Users\\me\\ScrollKit'],
  );
});

test('the screen caption carries the post date and bounded public counts', () => {
  const media = screenMedia({
    date: '2026-11-27T10:24:00.000Z',
    likeCount: 12,
    repostCount: -1,
    bookmarkCount: 1.5,
  });
  assert.equal(media.date, '2026-11-27T10:24:00.000Z');
  assert.equal(media.likeCount, 12);
  assert.equal(media.repostCount, undefined);
  assert.equal(media.bookmarkCount, undefined);
  assert.equal(screenMedia({ date: 'x'.repeat(81) }).date, '');
});

test('the card settings chosen on the phone reach the screen on the same grid', () => {
  const media = screenMedia({ commentSize: 121, commentTransparency: 55 });
  assert.equal(media.commentSize, 120);
  assert.equal(media.commentTransparency, 55);
  const clamped = screenMedia({ commentSize: 900, commentTransparency: -4 });
  assert.equal(clamped.commentSize, 140);
  assert.equal(clamped.commentTransparency, 0);
  const defaults = screenMedia({});
  assert.equal(defaults.commentSize, 100);
  assert.equal(defaults.commentTransparency, 30);
});

test('a screen comment keeps its handle after the relay sanitized it once', () => {
  const comment = { id: '42', handle: 'mira_lens', name: 'Mira', text: 'Hello' };
  const relayed = screenMedia({ screenComment: comment });
  assert.equal(relayed.screenComment?.author, 'mira_lens');
  // The relay validates the desktop block again before building snapshots.
  assert.equal(screenMedia({ ...relayed, descriptor: DESCRIPTOR }).screenComment?.author, 'mira_lens');
});

test('the phone card only receives public thumbnails and avatars from the X image CDN', () => {
  const status = remoteStatus({
    ready: true,
    post: {
      id: '42',
      poster: 'https://pbs.twimg.com/ext_tw_video_thumb/1/pu/img/a.jpg?token=secret',
      avatar: 'https://pbs.twimg.com/profile_images/1/a_normal.jpg?x=1',
      date: '2026-11-27T10:24:00.000Z',
      likeCount: 3,
      replyCount: 9,
    },
  });
  assert.equal(status.post?.poster, 'https://pbs.twimg.com/ext_tw_video_thumb/1/pu/img/a.jpg');
  assert.equal(status.post?.avatar, 'https://pbs.twimg.com/profile_images/1/a_normal.jpg');
  assert.equal(status.post?.replyCount, 9);
  assert.equal(status.post?.repostCount, undefined);
  assert.equal(
    remoteThumbnail('https://pbs.twimg.com/media/abc?format=jpg&name=small&x=1'),
    'https://pbs.twimg.com/media/abc?format=jpg&name=small',
  );
  for (const rejected of [
    'http://pbs.twimg.com/media/abc',
    'https://evil.test/media/abc',
    'https://pbs.twimg.com/profile_banners/1/2',
    'javascript:alert(1)',
  ]) {
    assert.equal(remoteThumbnail(rejected), '', rejected);
  }
});

test('the phone history is bounded, sanitized and only plays a valid media key', () => {
  const item = (index: number) => ({
    key: `12345:${index}`,
    author: '@creator',
    name: 'Creator',
    text: 'x'.repeat(400),
    poster: 'https://evil.example/poster.jpg',
    at: 1_795_898_880_000,
    current: index === 0,
    like: true,
    url: 'https://video.twimg.com/secret.mp4',
  });
  const status = remoteStatus({ ready: true, history: Array.from({ length: 40 }, (_, index) => item(index)) });
  assert.equal(status.history.length, REMOTE_HISTORY_LIMIT);
  const [first] = status.history;
  assert.equal(first?.text.length, 160);
  assert.equal(first?.poster, '', 'only the X image CDN');
  assert.equal(first?.current, true);
  assert.equal(first?.like, true);
  assert.equal(first?.available, true);
  assert.ok(!('url' in (first ?? {})));
  assert.deepEqual(remoteStatus({ ready: false, history: [item(0)] }).history, []);
  assert.deepEqual(remoteCommand({ command: 'history-play', key: '12345:0' }), { command: 'history-play', key: '12345:0' });
  assert.equal(remoteCommand({ command: 'history-play', key: '../x?y' }), null);
});

test('seek, zoom and scroll commands are bounded and rounded', () => {
  assert.deepEqual(remoteCommand({ command: 'seek', key: '12345:0', time: 12.3456 }), {
    command: 'seek',
    key: '12345:0',
    time: 12.35,
  });
  assert.equal(remoteCommand({ command: 'seek', key: '12345:0', time: -1 }), null);
  assert.equal(remoteCommand({ command: 'seek', key: '12345:0', time: 90_000 }), null);
  assert.equal(remoteCommand({ command: 'seek', key: '../x', time: 3 }), null);
  assert.equal(remoteCommand({ command: 'seek', key: '12345:0', time: Number.NaN }), null);
  assert.deepEqual(remoteCommand({ command: 'zoom', scale: 2.3456, x: 0.12345, y: 1 }), {
    command: 'zoom',
    scale: 2.35,
    x: 0.123,
    y: 1,
  });
  for (const bad of [
    { scale: 0.5, x: 0.5, y: 0.5 },
    { scale: 9, x: 0.5, y: 0.5 },
    { scale: 2, x: -0.1, y: 0.5 },
    { scale: 2, x: 0.5, y: 1.2 },
  ]) {
    assert.equal(remoteCommand({ command: 'zoom', ...bad }), null);
  }
  assert.deepEqual(remoteCommand({ command: 'scroll', delta: -0.41234 }), { command: 'scroll', delta: -0.412 });
  for (const delta of [0, 4, -4, '1']) assert.equal(remoteCommand({ command: 'scroll', delta }), null);
});

test('the phone sees position, zoom, visible panel and the bounded up-next list', () => {
  const item = (index: number) => ({
    key: `12345:${index}`,
    author: 'creator',
    name: 'Creator',
    text: 'hello',
    poster: 'https://pbs.twimg.com/ext_tw_video_thumb/1/pu/img/a.jpg',
    duration: 18.4,
    at: 99,
    current: true,
    available: false,
  });
  const status = remoteStatus({
    ready: true,
    key: '12345:3',
    time: 4.25,
    duration: 18.4,
    stalled: true,
    zoom: { scale: 2, x: 0.25, y: 0.75 },
    panel: 'replies',
    upNext: { source: 'search', topic: 'cats', phase: 'loading', items: Array.from({ length: 30 }, (_, index) => item(index)) },
  });
  assert.equal(status.key, '12345:3');
  assert.equal(status.time, 4.25);
  assert.equal(status.duration, 18.4);
  assert.equal(status.stalled, true);
  assert.deepEqual(status.zoom, { scale: 2, x: 0.25, y: 0.75 });
  assert.equal(status.panel, 'replies');
  assert.equal(status.upNext?.source, 'search');
  assert.equal(status.upNext?.items.length, REMOTE_UP_NEXT_LIMIT);
  const [first] = status.upNext?.items ?? [];
  assert.equal(first?.at, 0, 'up-next rows have no watch time');
  assert.equal(first?.current, false);
  assert.equal(first?.available, true);
  assert.equal(first?.duration, 18.4);

  const odd = remoteStatus({
    ready: true,
    key: 'bad key',
    time: -3,
    duration: Number.POSITIVE_INFINITY,
    zoom: { scale: 'big', x: 0.5, y: 0.5 },
    panel: 'settings',
    upNext: { source: 'elsewhere', phase: 'idle', items: [] },
  });
  assert.equal(odd.key, '');
  assert.equal(odd.time, 0);
  assert.equal(odd.duration, 0);
  assert.equal(odd.zoom, null);
  assert.equal(odd.panel, null);
  assert.equal(odd.upNext?.source, 'page', 'an unknown source falls back to the page feed');
  assert.equal(odd.upNext?.topic, '');
  assert.equal(remoteStatus({ ready: true, upNext: 'list' }).upNext, null);
  assert.deepEqual(remoteStatus({ ready: true, zoom: { scale: 20, x: 2, y: -1 } }).zoom, { scale: 8, x: 1, y: 0 });
  assert.equal(remoteStatus({ ready: false, time: 3, zoom: { scale: 2, x: 0.5, y: 0.5 } }).zoom, null);
});

test('post links only point to a post or a profile on the platform site', () => {
  const links = (url: unknown, profileURL: unknown) => {
    const post = remoteStatus({ ready: true, post: { id: '42', author: 'alice', url, profileURL } }).post;
    return [post?.url, post?.profileURL];
  };
  assert.deepEqual(links('https://x.com/alice/status/42', 'https://x.com/alice'), [
    'https://x.com/alice/status/42',
    'https://x.com/alice',
  ]);
  assert.deepEqual(links('https://x.com/i/status/42', ''), ['https://x.com/i/status/42', '']);
  for (const [url, profile] of [
    ['https://evil.example/alice/status/42', 'https://evil.example/alice'],
    ['javascript:alert(1)', 'http://x.com/alice'],
    ['https://x.com/alice/status/42?ref=1', 'https://x.com/alice#top'],
    ['https://x.com/settings', 'https://x.com/alice/likes'],
  ]) {
    assert.deepEqual(links(url, profile), ['', '']);
  }
});
