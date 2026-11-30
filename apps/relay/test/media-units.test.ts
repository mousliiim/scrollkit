import assert from 'node:assert/strict';
import { xDelivery } from '@scrollkit/adapter-x/delivery';
import type { MediaDescriptor } from '@scrollkit/platform-sdk';
import { MEDIA_TICKET_TTL_MS } from '@scrollkit/protocol/media-ticket';
import { describe, test } from 'vitest';
import { isPublicAddress } from '../src/media/address';
import { createMediaCache } from '../src/media/cache';
import { scanMp4 } from '../src/media/mp4';
import { ifRangeMatches, parseContentRange, parseRange, resolveRange } from '../src/media/range';
import { createMediaRegistry } from '../src/media/registry';
import { createMediaTickets } from '../src/media/tickets';
import { guardedLookup } from '../src/media/upstream';

test('native playback tickets expire and only work for the source and audience they were issued for', () => {
  let now = 1_795_898_880_000;
  const tickets = createMediaTickets(() => now);
  const receiver = 'screen______';
  const audience = '192.168.1.5\0http://192.168.1.2';
  const ticket = tickets.issue(receiver, 'media', 'source', audience);
  assert.equal(tickets.receiver(ticket, 'media', 'source', audience), receiver);
  assert.equal(tickets.receiver(ticket, 'media', 'source', '192.168.1.6\0http://192.168.1.2'), undefined);
  assert.equal(tickets.receiver(ticket, 'other', 'source', audience), undefined);
  assert.equal(tickets.receiver(ticket, 'media', 'another', audience), undefined);
  now += MEDIA_TICKET_TTL_MS;
  assert.equal(tickets.receiver(ticket, 'media', 'source', audience), undefined);
});

describe('upstream address guard (SSRF)', () => {
  test('only public unicast addresses are allowed, in every notation', () => {
    for (const address of ['93.184.216.34', '151.101.1.1', '2606:4700::1111', '2a04:4e42::81']) {
      assert.equal(isPublicAddress(address), true, address);
    }
    for (const address of [
      '127.0.0.1',
      '10.1.2.3',
      '172.16.0.1',
      '172.31.255.255',
      '192.168.1.1',
      '169.254.169.254',
      '100.64.0.1',
      '0.0.0.0',
      '224.0.0.1',
      '255.255.255.255',
      '198.18.0.1',
      '192.0.2.1',
      '::',
      '::1',
      '::ffff:127.0.0.1',
      '::ffff:7f00:1',
      '::ffff:192.168.1.1',
      '::127.0.0.1',
      'fe80::1',
      'fc00::1',
      'fd12:3456::1',
      'ff02::1',
      '64:ff9b::a00:1',
      '2002:c0a8:0101::1',
      '2001:db8::1',
      '2001::1',
      'not-an-ip',
      '',
    ]) {
      assert.equal(isPublicAddress(address), false, address);
    }
    assert.equal(isPublicAddress('::ffff:93.184.216.34'), true, 'mapped public IPv4');
    assert.equal(isPublicAddress('64:ff9b::5db8:d822'), true, 'NAT64 of a public IPv4');
  });

  test('the socket lookup drops private answers and fails when nothing public remains (no TOCTOU)', async () => {
    const answers = (addresses: { address: string; family: number }[]) =>
      ((_host: string, _options: unknown, callback: (error: null, addresses: unknown) => void) =>
        callback(null, addresses)) as never;
    const mixed = guardedLookup(
      answers([
        { address: '10.0.0.5', family: 4 },
        { address: '93.184.216.34', family: 4 },
      ]),
    );
    const chosen = await new Promise<unknown[]>(resolve => mixed('video.example', { all: false }, (...args) => resolve(args)));
    assert.deepEqual(chosen, [null, '93.184.216.34', 4]);
    const rebinding = guardedLookup(answers([{ address: '127.0.0.1', family: 4 }]));
    const refused = await new Promise<unknown[]>(resolve =>
      rebinding('video.example', { all: true }, (...args) => resolve(args)),
    );
    assert.equal((refused[0] as NodeJS.ErrnoException).code, 'ENOTPUBLIC');
  });

  test('the X delivery policy accepts only its CDN, HTTPS, default port, allowed paths and trims queries', () => {
    assert.equal(
      xDelivery.source('https://video.twimg.com/ext_tw_video/1/pu/vid/avc1/720x1280/a.mp4?tag=12&token=secret#x', 'progressive'),
      'https://video.twimg.com/ext_tw_video/1/pu/vid/avc1/720x1280/a.mp4?tag=12',
    );
    for (const url of [
      'http://video.twimg.com/a.mp4',
      'https://video.twimg.com:8443/a.mp4',
      'https://user:pass@video.twimg.com/a.mp4',
      'https://video.twimg.com.evil.example/a.mp4',
      'https://evil.example/video.twimg.com/a.mp4',
      'https://video.twimg.com/a.m3u8',
      'https://127.0.0.1/a.mp4',
      'javascript:alert(1)',
    ]) {
      assert.equal(xDelivery.source(url, 'progressive'), '', url);
    }
    // Dot segments are resolved by URL parsing: the result still targets the CDN root.
    assert.equal(xDelivery.source('https://video.twimg.com/x/%2e%2e/a.mp4', 'progressive'), 'https://video.twimg.com/a.mp4');
    assert.equal(
      xDelivery.source('https://video.twimg.com/a.m3u8?container=fmp4', 'hls'),
      'https://video.twimg.com/a.m3u8?container=fmp4',
    );
    assert.equal(xDelivery.source('https://video.twimg.com/a.mpd', 'dash'), '', 'DASH is not allowed for X');
  });
});

describe('byte ranges', () => {
  test('single ranges, open and suffix ranges, unsatisfiable and ignored headers', () => {
    assert.deepEqual(parseRange(undefined, 100), { kind: 'full' });
    assert.deepEqual(parseRange('bytes=0-', 100), { kind: 'partial', start: 0, end: 99 });
    assert.deepEqual(parseRange('bytes=10-19', 100), { kind: 'partial', start: 10, end: 19 });
    assert.deepEqual(parseRange('bytes=90-500', 100), { kind: 'partial', start: 90, end: 99 });
    assert.deepEqual(parseRange('bytes=-10', 100), { kind: 'partial', start: 90, end: 99 });
    assert.deepEqual(parseRange('bytes=-500', 100), { kind: 'partial', start: 0, end: 99 });
    assert.deepEqual(parseRange('bytes=100-', 100), { kind: 'unsatisfiable' });
    assert.deepEqual(parseRange('bytes=-0', 100), { kind: 'unsatisfiable' });
    // Multi-range and invalid headers are ignored (200 with the full body), as RFC 9110 allows.
    assert.deepEqual(parseRange('bytes=0-1,5-6', 100), { kind: 'full' });
    assert.deepEqual(parseRange('bytes=5-1', 100), { kind: 'full' });
    assert.deepEqual(parseRange('items=0-1', 100), { kind: 'full' });
    assert.deepEqual(parseRange('bytes=0-99999999999999999', 100), { kind: 'full' });
    assert.deepEqual(parseRange('bytes=5-', undefined), { kind: 'open', start: 5 });
    assert.deepEqual(resolveRange({ kind: 'open', start: 0, suffix: 10 }, 50), { kind: 'partial', start: 40, end: 49 });
    assert.deepEqual(resolveRange({ kind: 'open', start: 60 }, 50), { kind: 'unsatisfiable' });
  });

  test('If-Range uses strong ETags or the exact date; upstream Content-Range must be consistent', () => {
    assert.equal(ifRangeMatches(undefined, '"a"', undefined), true);
    assert.equal(ifRangeMatches('"a"', '"a"', undefined), true);
    assert.equal(ifRangeMatches('"b"', '"a"', undefined), false);
    assert.equal(ifRangeMatches('W/"a"', 'W/"a"', undefined), false, 'weak validators never match');
    assert.equal(ifRangeMatches('Wed, 21 Oct 2026 07:28:00 GMT', undefined, 'Wed, 21 Oct 2026 07:28:00 GMT'), true);
    assert.deepEqual(parseContentRange('bytes 0-9/100'), { start: 0, end: 9, size: 100 });
    assert.deepEqual(parseContentRange('bytes 0-9/*'), { start: 0, end: 9, size: undefined });
    assert.equal(parseContentRange('bytes 10-5/100'), null);
    assert.equal(parseContentRange('bytes 0-100/100'), null);
    assert.equal(parseContentRange('bytes 0-1/2, 4-5/6'), null);
  });
});

describe('MP4 layout', () => {
  const box = (type: string, size: number, payload = 0) => {
    const data = Buffer.alloc(Math.min(size, 8 + payload));
    data.writeUInt32BE(size, 0);
    data.write(type, 4, 'latin1');
    return data;
  };
  test('finds moov at the start, or the tail where moov follows mdat', () => {
    const fast = Buffer.concat([box('ftyp', 24, 16), box('moov', 40, 32), box('mdat', 1000)]);
    assert.deepEqual(scanMp4(fast, 2000), { moovInHead: true, unknown: false });
    const slow = Buffer.concat([box('ftyp', 24, 16), box('free', 8), box('mdat', 1_000_000)]);
    assert.deepEqual(scanMp4(slow, 1_000_500), { moovInHead: false, tailStart: 1_000_032, unknown: false });
    assert.equal(scanMp4(Buffer.from('\u001aEß£ webm header', 'latin1'), 100).unknown, true);
  });
});

const VARIANT = 'https://video.twimg.com/ext_tw_video/1/pu/vid/avc1/720x1280/a.mp4';
const descriptor = (key = '1:0', url = VARIANT): MediaDescriptor => ({
  key,
  platformId: 'x',
  kind: 'video',
  variants: [
    { id: 'v0', url, delivery: 'progressive', container: 'mp4', videoCodec: 'avc', audioCodec: 'aac', codecSource: 'inferred' },
  ],
  restrictions: { external: 'allowed', cache: 'session' },
});

describe('media registry', () => {
  test('opaque ids, grants per receiver, epochs and expiry', () => {
    let now = 0;
    const registry = createMediaRegistry({ platforms: [xDelivery], ttlMs: 1000, now: () => now });
    const media = registry.register(descriptor(), 1);
    assert.ok(media);
    assert.match(media.id, /^[\w-]{16}$/);
    const [source] = media.sources;
    assert.ok(source && !source.id.includes('v0') && !media.id.includes('1:0'), 'ids reveal nothing');
    assert.equal(registry.register(descriptor(), 1)?.id, media.id, 'same key and epoch: same id');
    assert.equal(registry.register(descriptor('2:0', 'https://evil.example/a.mp4'), 1), null, 'policy refusal');
    assert.equal(registry.register({ ...descriptor('3:0'), platformId: 'unknown' }, 1), null);
    assert.deepEqual(registry.resolve(media.id, source.id, 'screen-a'), { ok: false, status: 403, reason: 'forbidden' });
    registry.grant(media.id, 'screen-a');
    assert.equal(registry.resolve(media.id, source.id, 'screen-a').ok, true);
    assert.equal(registry.resolve(media.id, source.id, 'screen-b').ok, false, 'a grant is per receiver');
    assert.equal(registry.resolve(media.id, 'other', 'screen-a').ok, false);
    registry.revokeReceiver('screen-a');
    assert.equal(registry.resolve(media.id, source.id, 'screen-a').ok, false, 'revocation removes grants');
    registry.grant(media.id, 'screen-a');
    now = 2000;
    assert.deepEqual(registry.resolve(media.id, source.id, 'screen-a'), { ok: false, status: 410, reason: 'expired' });
    const next = registry.register(descriptor('4:0'), 2);
    assert.ok(next);
    registry.endEpoch(2);
    assert.equal(registry.get(next.id), undefined, 'ending a session removes its media');
  });
});

/** A fake CDN over a buffer: honours single ranges, counts requests, can ignore ranges or change its ETag. */
function cdn(size: number, options: { ignoreRanges?: boolean; delayMs?: number } = {}) {
  const body = Buffer.alloc(size);
  for (let index = 0; index < size; index++) body[index] = index % 251;
  const state = { requests: 0, ranges: [] as string[], etag: '"v1"' };
  const fetchMedia = async (_url: string, init: RequestInit) => {
    state.requests++;
    const range = new Headers(init.headers).get('range') ?? '';
    state.ranges.push(range);
    if (options.delayMs) await new Promise(resolve => setTimeout(resolve, options.delayMs));
    if (init.signal?.aborted) throw new Error('aborted');
    const match = range.match(/^bytes=(\d+)-(\d+)$/);
    if (!match || options.ignoreRanges) {
      return new Response(new Uint8Array(body), {
        status: 200,
        headers: { 'content-type': 'video/mp4', 'content-length': String(size), etag: state.etag },
      });
    }
    const start = Number(match[1]);
    const end = Math.min(Number(match[2]), size - 1);
    if (start >= size) return new Response(null, { status: 416, headers: { 'content-range': `bytes */${size}` } });
    return new Response(new Uint8Array(body.subarray(start, end + 1)), {
      status: 206,
      headers: { 'content-type': 'video/mp4', 'content-range': `bytes ${start}-${end}/${size}`, etag: state.etag },
    });
  };
  return { body, state, fetchMedia };
}

const MP4 = /^video\/mp4/;

describe('media cache', () => {
  test('fetches spans, serves repeats from memory and shares in-flight blocks', async () => {
    const upstream = cdn(10_000, { delayMs: 5 });
    const cache = createMediaCache({ fetchMedia: upstream.fetchMedia, blockSize: 1000, spanBlocks: 4 });
    const source = cache.open('k', VARIANT, { cacheable: true, acceptType: MP4 });
    const [a, b] = await Promise.all([cache.read(source, 0, 0), cache.read(source, 0, 0)]);
    assert.deepEqual(a, upstream.body.subarray(0, 1000));
    assert.equal(a, b);
    assert.equal(upstream.state.requests, 1, 'one upstream request for both readers');
    assert.deepEqual(upstream.state.ranges, ['bytes=0-3999'], 'one span of four blocks');
    assert.equal(source.info.size, 10_000);
    await cache.read(source, 3, 0);
    assert.equal(upstream.state.requests, 1, 'blocks of the same span came with it');
    const last = await cache.read(source, 9, 0);
    assert.equal(last.length, 1000);
    const past = await cache.read(source, 12, 0);
    assert.equal(past.length, 0);
    assert.ok(cache.stats().hits >= 1);
  });

  test('a source that ignores ranges is read once from the start and split into blocks', async () => {
    const upstream = cdn(3500, { ignoreRanges: true });
    const cache = createMediaCache({ fetchMedia: upstream.fetchMedia, blockSize: 1000 });
    const source = cache.open('k', VARIANT, { cacheable: true, acceptType: MP4 });
    const block = await cache.read(source, 2, 0);
    assert.deepEqual(block, upstream.body.subarray(2000, 3000));
    assert.equal((await cache.read(source, 3, 0)).length, 500);
    assert.equal(upstream.state.requests, 1);
  });

  test('a changed ETag invalidates the cached bytes instead of mixing versions', async () => {
    const upstream = cdn(5000);
    const cache = createMediaCache({ fetchMedia: upstream.fetchMedia, blockSize: 1000, spanBlocks: 1 });
    const source = cache.open('k', VARIANT, { cacheable: true, acceptType: MP4 });
    await cache.read(source, 0, 0);
    upstream.state.etag = '"v2"';
    await assert.rejects(cache.read(source, 1, 0), (error: Error & { kind?: string }) => error.kind === 'changed');
    assert.equal(cache.has(source, 0), false);
  });

  test('the budget evicts least recently used blocks; uncacheable sources keep nothing', async () => {
    const upstream = cdn(10_000);
    const cache = createMediaCache({ fetchMedia: upstream.fetchMedia, blockSize: 1000, spanBlocks: 1, budgetBytes: 3000 });
    const source = cache.open('k', VARIANT, { cacheable: true, acceptType: MP4 });
    for (let index = 0; index < 5; index++) await cache.read(source, index, 0);
    assert.ok(cache.stats().bytes <= 3000);
    assert.equal(cache.has(source, 0), false);
    assert.equal(cache.has(source, 4), true);
    const secret = cache.open('private', `${VARIANT}?tag=1`, { cacheable: false, acceptType: MP4 });
    await cache.read(secret, 0, 0);
    assert.equal(cache.has(secret, 0), false);
  });

  test('unexpected content types and upstream errors are reported, never served', async () => {
    const cache = createMediaCache({
      fetchMedia: async () =>
        new Response('<html>', { status: 206, headers: { 'content-type': 'text/html', 'content-range': 'bytes 0-5/6' } }),
      blockSize: 1000,
    });
    const source = cache.open('k', VARIANT, { cacheable: true, acceptType: MP4 });
    await assert.rejects(cache.read(source, 0, 0), (error: Error & { kind?: string }) => error.kind === 'format');
    for (const [status, kind] of [
      [404, 'unavailable'],
      [410, 'expired'],
      [503, 'network'],
    ] as const) {
      const failing = createMediaCache({ fetchMedia: async () => new Response(null, { status }), blockSize: 1000 });
      const entry = failing.open('k', VARIANT, { cacheable: true, acceptType: MP4 });
      await assert.rejects(failing.read(entry, 0, 0), (error: Error & { kind?: string }) => error.kind === kind);
    }
  });

  test('a current-media reader preempts a speculative prefetch when every slot is busy', async () => {
    const upstream = cdn(100_000, { delayMs: 30 });
    const cache = createMediaCache({
      fetchMedia: upstream.fetchMedia,
      blockSize: 1000,
      spanBlocks: 1,
      slots: 1,
      prefetchSlots: 1,
    });
    const next = cache.open('next', `${VARIANT}?tag=2`, { cacheable: true, acceptType: MP4 });
    const current = cache.open('current', VARIANT, { cacheable: true, acceptType: MP4 });
    cache.ensure(next, 0, 2, true);
    const started = Date.now();
    await cache.read(current, 0, 0);
    assert.ok(Date.now() - started < 200);
    assert.equal(cache.stats().preemptions, 1);
  });
});
