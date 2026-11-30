import assert from 'node:assert/strict';
import { adapterContractProblems, createPlatformRegistry } from '@scrollkit/platform-sdk';
import { acceptClip } from '@scrollkit/protocol';
import { test } from 'vitest';
import { toPublication, xAdapter } from '../src';

test('the X adapter satisfies the adapter contract', () => {
  assert.deepEqual(adapterContractProblems(xAdapter, { publication: '1234567890', handle: 'scrollkit' }), []);
});

test('the registry detects X pages and posts', () => {
  const registry = createPlatformRegistry([xAdapter]);
  const adapter = registry.detect('https://x.com/alice/status/1001/video/1');
  assert.equal(adapter?.descriptor.id, 'x');
  assert.equal(adapter?.publicationFromURL(new URL('https://x.com/alice/status/1001/video/1')), '1001');
  assert.equal(registry.detect('https://twitter.example/alice/status/1'), undefined);
  assert.equal(registry.supports('x', 'external-playback'), true);
});

test('X media are limited to the X video and image hosts', () => {
  assert.ok(xAdapter.media.video('https://video.twimg.com/ext_tw_video/1/pu/vid/720x1280/a.mp4'));
  assert.equal(xAdapter.media.video('https://pbs.twimg.com/ext_tw_video/1/a.mp4'), '');
  assert.ok(xAdapter.media.image('https://pbs.twimg.com/profile_images/1/a.png'));
});

test('X clips map to normalized publications without inventing values', () => {
  const clip = acceptClip({
    postId: '1001',
    key: '1001:0',
    user: 'alice',
    name: 'Alice',
    text: 'Hello',
    variants: [{ url: 'https://video.twimg.com/ext_tw_video/1/pu/vid/720x1280/a.mp4', label: '720p' }],
    stats: { likeCount: 3 },
  });
  assert.ok(clip);
  const publication = toPublication(clip);
  assert.deepEqual(publication.content, { platform: 'x', id: '1001' });
  assert.equal(publication.url, 'https://x.com/i/status/1001');
  assert.equal(publication.stats.likes, 3);
  assert.equal(publication.stats.reposts, undefined);
  assert.equal(publication.media[0]?.sources[0]?.label, '720p');
  assert.equal(publication.author.handle, 'alice');
});
