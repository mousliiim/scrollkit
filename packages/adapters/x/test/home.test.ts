import assert from 'node:assert/strict';
import { test } from 'vitest';
import { extractHomePosts } from '../src/home';

const user = (handle: string, name: string) => ({
  result: {
    rest_id: '900',
    core: { screen_name: handle, name },
    avatar: { image_url: `https://pbs.twimg.com/profile_images/1/${handle}.jpg` },
    is_blue_verified: true,
  },
});

const post = (id: string, handle: string, text: string, extra: Record<string, unknown> = {}) => ({
  __typename: 'Tweet',
  rest_id: id,
  core: { user_results: user(handle, handle.toUpperCase()) },
  legacy: {
    id_str: id,
    created_at: 'Wed Nov 27 10:24:00 +0000 2026',
    full_text: text,
    lang: 'fr',
    favorited: true,
    favorite_count: 12,
    reply_count: 3,
    ...extra,
  },
});

const photo = {
  type: 'photo',
  media_url_https: 'https://pbs.twimg.com/media/photo.jpg',
  original_info: { width: 1200, height: 800 },
};

const video = {
  type: 'video',
  id_str: 'v2',
  media_url_https: 'https://pbs.twimg.com/ext_tw_video_thumb/2/pu/img/poster.jpg',
  original_info: { width: 720, height: 1280 },
  video_info: {
    duration_millis: 9000,
    variants: [
      { content_type: 'video/mp4', url: 'https://video.twimg.com/ext_tw_video/2/pu/vid/720x1280/clip.mp4', bitrate: 900 },
    ],
  },
};

const entry = (id: string, result: unknown, content: Record<string, unknown> = {}) => ({
  entryId: `tweet-${id}`,
  content: { itemContent: { itemType: 'TimelineTweet', tweet_results: { result }, ...content } },
});

const page = (entries: unknown[]) => ({
  data: { home: { home_timeline_urt: { instructions: [{ type: 'TimelineAddEntries', entries }] } } },
});

test('home timeline posts keep their order, text, photos, videos, reposts and quotes, without ads', () => {
  const repost = post('30', 'friend', 'RT', {
    retweeted_status_result: { result: post('31', 'origin', 'Original words') },
  });
  const quoting = {
    ...post('40', 'quoter', 'Look at this', { extended_entities: { media: [photo] } }),
    quoted_status_result: { result: { __typename: 'TweetWithVisibilityResults', tweet: post('41', 'quoted', 'Quoted text') } },
  };
  const result = extractHomePosts(
    page([
      entry('10', post('10', 'alice', 'Bonjour &amp; bienvenue', { extended_entities: { media: [photo] } })),
      entry('20', post('20', 'bob', 'A clip', { extended_entities: { media: [video] } })),
      entry('ad', post('99', 'brand', 'Buy now'), { promotedMetadata: { advertiser_results: {} } }),
      entry('30', repost),
      entry('40', quoting),
      // The same post again (X repeats posts across modules): kept once.
      entry('10b', post('10', 'alice', 'Bonjour')),
      { entryId: 'cursor-bottom-1', content: { cursorType: 'Bottom', value: 'NEXT' } },
    ]),
  );
  assert.ok(result);
  assert.equal(result.cursor, 'NEXT');
  assert.deepEqual(
    result.posts.map(item => item.id),
    ['10', '20', '31', '40'],
  );
  const [first, clip, original, quote] = result.posts;
  assert.equal(first?.text, 'Bonjour & bienvenue');
  assert.equal(first?.lang, 'fr');
  assert.equal(first?.verified, true);
  assert.equal(first?.stats.like, true);
  assert.equal(first?.stats.replyCount, 3);
  assert.deepEqual(first?.media, [
    { kind: 'photo', image: 'https://pbs.twimg.com/media/photo.jpg?name=small', width: 1200, height: 800 },
  ]);
  assert.deepEqual(first?.clips, []);
  assert.equal(clip?.media[0]?.kind, 'video');
  assert.equal(clip?.clips.length, 1);
  assert.equal(clip?.clips[0]?.postId, '20');
  // A repost shows the original post and who reposted it.
  assert.equal(original?.handle, 'origin');
  assert.equal(original?.repostedBy, 'FRIEND');
  assert.deepEqual(quote?.quote, { id: '41', handle: 'quoted', name: 'QUOTED', text: 'Quoted text' });
});

test('home timeline payloads that are not a timeline give null', () => {
  assert.equal(extractHomePosts({ data: {} }), null);
  assert.equal(extractHomePosts(null), null);
  assert.deepEqual(extractHomePosts(page([])), { posts: [], cursor: undefined });
});
