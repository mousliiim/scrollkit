import assert from 'node:assert/strict';
import { mediaDescriptorProblems } from '@scrollkit/platform-sdk';
import { test } from 'vitest';
import { xDelivery, xMediaDescriptor } from '../src/delivery';

test('an X clip becomes a descriptor with sizes, codec hints, bitrates and its HLS master last', () => {
  const descriptor = xMediaDescriptor({
    postId: '1234',
    mediaIndex: 1,
    variants: [
      {
        url: 'https://video.twimg.com/ext_tw_video/1/pu/vid/avc1/720x1280/a.mp4?tag=12&token=x',
        label: '720p',
        bitrate: 2176000,
      },
      { url: 'https://video.twimg.com/ext_tw_video/1/pu/vid/hevc/1080x1920/b.mp4', label: '1080p' },
      { url: 'https://video.twimg.com/tweet_video/c.mp4', label: 'Original' },
      { url: 'https://evil.example/d.mp4', label: '360p' },
    ],
    captionPlaylist: 'https://video.twimg.com/ext_tw_video/1/pu/pl/master.m3u8?tag=12',
  });
  assert.deepEqual(mediaDescriptorProblems(descriptor, xDelivery), []);
  assert.equal(descriptor.key, '1234:1');
  assert.equal(descriptor.restrictions.external, 'allowed');
  const [avc, hevc, gif, hls] = descriptor.variants;
  assert.deepEqual(
    [avc?.url, avc?.width, avc?.height, avc?.videoCodec, avc?.audioCodec, avc?.bitrate, avc?.codecSource],
    ['https://video.twimg.com/ext_tw_video/1/pu/vid/avc1/720x1280/a.mp4?tag=12', 720, 1280, 'avc', 'aac', 2176000, 'inferred'],
  );
  assert.equal(hevc?.videoCodec, 'hevc');
  assert.deepEqual([gif?.videoCodec, gif?.audioCodec], ['avc', 'none'], 'X GIFs are silent H.264');
  assert.deepEqual([hls?.delivery, hls?.id], ['hls', 'hls']);
  assert.equal(descriptor.variants.length, 4, 'the foreign host is dropped');
  const restricted = xMediaDescriptor({ postId: '1', screenRestricted: true, variants: [] });
  assert.equal(restricted.restrictions.external, 'forbidden');
  // Fixture-like URLs without a codec segment stay unknown: the planner only tries them.
  const unknown = xMediaDescriptor({
    postId: '2',
    variants: [{ url: 'https://video.twimg.com/ext_tw_video/2/pu/vid/320x568/a.mp4', label: '320p' }],
  });
  assert.deepEqual([unknown.variants[0]?.videoCodec, unknown.variants[0]?.codecSource], ['unknown', 'unknown']);
});
