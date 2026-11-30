import assert from 'node:assert/strict';
import { createPlatformDelivery, type MediaDescriptor, type MediaVariant } from '@scrollkit/platform-sdk';
import { type ReceiverCapabilities, UNKNOWN_RECEIVER } from '@scrollkit/protocol';
import { test } from 'vitest';
import {
  backoffDelay,
  createQualityController,
  createThroughputEstimator,
  planPlayback,
  probeFor,
  shortSide,
} from '../src/media';

/**
 * A synthetic platform, unrelated to X: WebM and MP4 renditions with declared codecs, an HLS master and a DASH
 * manifest. It shows that the engine plans from descriptors alone.
 */
const fixtureDelivery = createPlatformDelivery({
  platformId: 'fixture',
  hosts: ['media.fixture.test'],
  paths: { progressive: /^\/[\w/.-]+\.(?:mp4|webm)$/, hls: /^\/[\w/.-]+\.m3u8$/ },
});

const variant = (id: string, values: Partial<MediaVariant>): MediaVariant => ({
  id,
  url: `https://media.fixture.test/${id}.mp4`,
  delivery: 'progressive',
  container: 'mp4',
  videoCodec: 'avc',
  audioCodec: 'aac',
  codecSource: 'declared',
  ...values,
});

const media = (
  variants: MediaVariant[],
  restrictions: MediaDescriptor['restrictions'] = { external: 'allowed', cache: 'session' },
) => ({
  key: 'clip:0',
  platformId: 'fixture',
  kind: 'video' as const,
  variants,
  restrictions,
});

const LADDER = [
  variant('hevc-2160', { videoCodec: 'hevc', width: 2160, height: 3840, bitrate: 16_000_000 }),
  variant('avc-1080', { width: 1080, height: 1920, bitrate: 5_000_000 }),
  variant('avc-720', { width: 720, height: 1280, bitrate: 2_200_000 }),
  variant('avc-360', { width: 360, height: 640, bitrate: 800_000 }),
  variant('vp9-720', { container: 'webm', videoCodec: 'vp9', audioCodec: 'opus', width: 720, height: 1280, bitrate: 1_500_000 }),
  variant('hls', {
    delivery: 'hls',
    container: 'unknown',
    videoCodec: 'unknown',
    codecSource: 'unknown',
    url: 'https://media.fixture.test/master.m3u8',
  }),
  variant('dash', { delivery: 'dash', container: 'mp4', url: 'https://media.fixture.test/manifest.mpd' }),
];

const receiver = (values: Partial<ReceiverCapabilities> = {}): ReceiverCapabilities => ({
  ...UNKNOWN_RECEIVER,
  protocol: 2,
  runtime: 'modern',
  display: { width: 1920, height: 1080, pixelRatio: 1 },
  media: {
    'mp4/avc': 'supported',
    'mp4/avc-baseline': 'supported',
    'mp4/hevc': 'unsupported',
    'webm/vp9': 'supported',
    mp4: 'supported',
    hls: 'unsupported',
  },
  ...values,
});

const ids = (plan: ReturnType<typeof planPlayback>) => plan.order.map(item => item.variant.id);
const plan = (values: Partial<Parameters<typeof planPlayback>[0]> = {}) =>
  planPlayback({
    descriptor: media(LADDER),
    receiver: receiver(),
    mode: 'auto',
    deliveries: ['progressive'],
    ...values,
  });

test('the fixture descriptor passes its own delivery policy (an adapter needs no relay code)', () => {
  assert.equal(fixtureDelivery.source(LADDER[1]?.url, 'progressive'), LADDER[1]?.url);
  assert.equal(fixtureDelivery.source(LADDER[6]?.url, 'dash'), '', 'no DASH rule: refused');
});

test('direct play of the best compatible source for the display; incompatible codecs are excluded', () => {
  const result = plan();
  assert.equal(result.strategy, 'direct');
  assert.equal(ids(result)[0], 'avc-1080', '1080p fits a 1080p display');
  assert.equal(ids(result).includes('hevc-2160'), false, 'HEVC is unsupported on this receiver');
  assert.equal(ids(result).includes('hls'), false, 'the relay does not proxy HLS here');
  assert.equal(ids(result).includes('dash'), false);
  // Fallbacks go down first (smaller), then up.
  assert.deepEqual(ids(result), ['avc-1080', 'avc-720', 'vp9-720', 'avc-360']);
});

test('modes: original, data saver, compatibility; a small display caps the resolution', () => {
  const capable = receiver({ media: { ...receiver().media, 'mp4/hevc': 'supported' } });
  assert.equal(ids(plan({ receiver: capable, mode: 'original' }))[0], 'hevc-2160');
  assert.equal(ids(plan({ receiver: capable, mode: 'quality' }))[0], 'hevc-2160');
  assert.equal(ids(plan({ mode: 'data-saver' }))[0], 'avc-360');
  assert.equal(plan({ mode: 'data-saver' }).reason, 'data-saver');
  assert.equal(ids(plan({ mode: 'compatibility' }))[0], 'avc-360');
  const phone = receiver({ display: { width: 390, height: 844, pixelRatio: 1 } });
  assert.equal(ids(plan({ receiver: phone }))[0], 'avc-360');
  const saveData = receiver({ network: { saveData: true, downlinkMbps: 0 } });
  assert.equal(ids(plan({ receiver: saveData }))[0], 'avc-360');
});

test('auto mode respects the measured throughput and the controller ceiling', () => {
  const slow = plan({ throughput: 2_500_000 });
  assert.equal(ids(slow)[0], 'vp9-720', 'the best rendition under 75 % of 2.5 Mbit/s');
  assert.equal(slow.reason, 'throughput');
  assert.equal(ids(plan({ ceiling: 720 }))[0], 'avc-720');
  assert.equal(plan({ ceiling: 720 }).reason, 'throughput');
  // An old browser is not penalized for being old: with avc support it still gets 1080p.
  assert.equal(ids(plan({ receiver: receiver({ runtime: 'legacy' }) }))[0], 'avc-1080');
});

test('failed sources and learned failures are skipped; nothing left is an explicit refusal', () => {
  const result = plan({ failed: new Set(['avc-1080']) });
  assert.equal(ids(result)[0], 'avc-720');
  const learned = plan({ learned: { 'mp4/avc': 'failed', 'mp4/avc-baseline': 'failed' } });
  assert.deepEqual(ids(learned), ['vp9-720']);
  const hevcOnly = planPlayback({ ...base(), descriptor: media([LADDER[0] as MediaVariant]) });
  assert.deepEqual([hevcOnly.strategy, hevcOnly.reason], ['unsupported', 'codec-unsupported']);
  const allFailed = planPlayback({ ...base(), descriptor: media([LADDER[2] as MediaVariant]), failed: new Set(['avc-720']) });
  assert.deepEqual([allFailed.strategy, allFailed.reason], ['unsupported', 'all-failed']);
  const restricted = planPlayback({ ...base(), descriptor: media(LADDER, { external: 'forbidden', cache: 'none' }) });
  assert.deepEqual([restricted.strategy, restricted.reason], ['unavailable', 'restricted']);
  const dashOnly = planPlayback({ ...base(), descriptor: media([LADDER[6] as MediaVariant]) });
  assert.deepEqual([dashOnly.strategy, dashOnly.reason], ['unsupported', 'delivery-unsupported']);
});

test('unknown codecs are tried after declared ones, and native HLS only where it plays', () => {
  const unknown = variant('mystery', { codecSource: 'unknown', videoCodec: 'unknown', width: 1080, height: 1920 });
  const result = planPlayback({ ...base(), descriptor: media([unknown, LADDER[2] as MediaVariant]) });
  assert.deepEqual(ids(result), ['avc-720', 'mystery']);
  const onlyUnknown = planPlayback({ ...base(), descriptor: media([unknown]) });
  assert.deepEqual([onlyUnknown.strategy, onlyUnknown.reason], ['direct', 'untested-format']);
  const safari = receiver({ media: { ...receiver().media, hls: 'supported' } });
  const withHls = planPlayback({ ...base(), receiver: safari, deliveries: ['progressive', 'hls'] });
  assert.equal(ids(withHls).at(-1), 'hls', 'HLS comes after every progressive source');
  assert.equal(probeFor(LADDER[5] as MediaVariant), 'hls');
  assert.equal(probeFor(LADDER[3] as MediaVariant), 'mp4/avc-baseline');
  assert.equal(shortSide({ width: 720, height: 1280 }), 720);
});

function base() {
  return { descriptor: media(LADDER), receiver: receiver(), mode: 'auto' as const, deliveries: ['progressive'] as const };
}

test('quality controller: quick step down after buffering, slow step up with hysteresis', () => {
  let now = 0;
  const controller = createQualityController({ now: () => now, holdMs: 10_000 });
  assert.equal(controller.ceiling(), Number.POSITIVE_INFINITY);
  controller.observe({ side: 1080, playingMs: 10_000, bufferingMs: 2000, stalls: 3, throughput: 4_000_000 });
  assert.equal(controller.ceiling(), 720);
  now = 1000;
  controller.observe({ side: 720, playingMs: 10_000, bufferingMs: 0, stalls: 0, throughput: 20_000_000 });
  assert.equal(controller.ceiling(), 720, 'one clean sample is not enough');
  now = 12_000;
  controller.observe({ side: 720, playingMs: 10_000, bufferingMs: 0, stalls: 0, throughput: 2_000_000 });
  assert.equal(controller.ceiling(), 720, 'not enough spare throughput for 1080p');
  now = 24_000;
  controller.observe({ side: 720, playingMs: 10_000, bufferingMs: 0, stalls: 0, throughput: 20_000_000 });
  assert.equal(controller.ceiling(), 1080);
  controller.observe({ side: 1080, playingMs: 500, bufferingMs: 400, stalls: 1, throughput: 0 });
  assert.equal(controller.ceiling(), 1080, 'too short a sample to decide');
  controller.reset();
  assert.equal(controller.ceiling(), Number.POSITIVE_INFINITY);
});

test('throughput estimate ignores tiny samples; backoff grows with jitter and stays bounded', () => {
  const estimator = createThroughputEstimator();
  estimator.add(1000, 10);
  assert.equal(estimator.value(), 0);
  estimator.add(1_000_000, 1000);
  assert.equal(estimator.value(), 8_000_000);
  assert.equal(backoffDelay(0, { random: () => 0 }), 250);
  assert.equal(backoffDelay(3, { random: () => 1 }), 4000);
  assert.equal(backoffDelay(30, { random: () => 1 }), 15_000);
});
