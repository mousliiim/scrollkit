import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { afterEach, describe, test } from 'vitest';
import { createRemoteServer, type RemoteServer } from '../src/server';
import { fileStore, type RelayStore } from '../src/store';

const CODE = '135790';
const SIZE = 3 * 1024 * 1024 + 123;
const BODY = Buffer.alloc(SIZE);
for (let index = 0; index < SIZE; index++) BODY[index] = (index * 7) % 256;

interface Upstream {
  requests: { url: string; range: string }[];
  etag: string;
}

function fakeCDN(upstream: Upstream) {
  return async (url: string, init: RequestInit): Promise<Response> => {
    const range = new Headers(init.headers).get('range') ?? '';
    upstream.requests.push({ url, range });
    const match = range.match(/^bytes=(\d+)-(\d+)$/);
    if (!match)
      return new Response(new Uint8Array(BODY), { status: 200, headers: { 'content-type': 'video/mp4', etag: upstream.etag } });
    const start = Number(match[1]);
    const end = Math.min(Number(match[2]), SIZE - 1);
    return new Response(new Uint8Array(BODY.subarray(start, end + 1)), {
      status: 206,
      headers: { 'content-type': 'video/mp4', 'content-range': `bytes ${start}-${end}/${SIZE}`, etag: upstream.etag },
    });
  };
}

const url = (id: string, size = '720x1280') => `https://video.twimg.com/ext_tw_video/${id}/pu/vid/avc1/${size}/a.mp4`;
const descriptor = (
  id: string,
  variants: [string, number][] = [
    ['720x1280', 2_000_000],
    ['360x640', 600_000],
  ],
) => ({
  key: `${id}:0`,
  platformId: 'x',
  kind: 'video',
  variants: variants.map(([size, bitrate], index) => {
    const [width, height] = size.split('x').map(Number);
    return {
      id: `v${index}`,
      url: url(id, size),
      delivery: 'progressive',
      container: 'mp4',
      videoCodec: 'avc',
      audioCodec: 'aac',
      codecSource: 'inferred',
      width,
      height,
      bitrate,
    };
  }),
  restrictions: { external: 'allowed', cache: 'session' },
});

const AVC = { 'mp4/avc': 'supported', 'mp4/avc-baseline': 'supported', 'mp4/hevc': 'unsupported', mp4: 'supported' };

interface Harness {
  relay: RemoteServer;
  origin: string;
  upstream: Upstream;
  approvals: string[];
  desktopKey: string;
  desktop(path: string, body?: unknown): Promise<Response>;
  poll(state: Record<string, unknown>): Promise<Record<string, unknown>>;
  phone: string;
  call(
    path: string,
    options?: { body?: unknown; cookie?: string; headers?: Record<string, string>; method?: string },
  ): Promise<Response>;
  screen(capabilities?: Record<string, unknown>, remember?: boolean, userAgent?: string): Promise<string>;
}

const harnesses: RemoteServer[] = [];
afterEach(async () => {
  for (const relay of harnesses.splice(0)) {
    relay.server.closeAllConnections();
    await new Promise<void>(resolve => relay.server.close(() => resolve()));
  }
});

const cookieOf = (response: Response) => (response.headers.get('set-cookie') ?? '').split(';')[0] ?? '';

async function start(store?: RelayStore): Promise<Harness> {
  const upstream: Upstream = { requests: [], etag: '"v1"' };
  const approvals: string[] = [];
  const relay = createRemoteServer({
    fixedCode: CODE,
    assets: new Map(),
    fetchMedia: fakeCDN(upstream),
    onApprovalCode: code => approvals.push(code),
    ...(store && { store }),
  });
  relay.server.listen(0, '127.0.0.1');
  await once(relay.server, 'listening');
  harnesses.push(relay);
  const origin = `http://127.0.0.1:${(relay.server.address() as AddressInfo).port}`;
  const call: Harness['call'] = (target, { body, cookie, headers = {}, method } = {}) =>
    fetch(`${origin}${target}`, {
      method: method ?? (body === undefined ? 'GET' : 'POST'),
      headers: { ...(body !== undefined && { 'content-type': 'application/json' }), ...(cookie && { cookie }), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const claim = await call('/api/desktop/claim', { body: {}, headers: { 'x-scrollkit-desktop': '1' } });
  const { key } = (await claim.json()) as { key: string };
  const desktop: Harness['desktop'] = (target, body) =>
    call(`/api/desktop/${target}`, { body, headers: { 'x-scrollkit-desktop': '1', 'x-scrollkit-desktop-key': key } });
  const paired = await call('/api/pair', { body: { code: CODE } });
  assert.equal(paired.status, 200);
  const phone = cookieOf(paired);
  const harness: Harness = {
    relay,
    origin,
    upstream,
    approvals,
    desktopKey: key,
    desktop,
    async poll(state) {
      const response = await desktop('poll', {
        state: { ready: true, playable: true, paused: false, rate: 1, volume: 1, ...state },
      });
      return (await response.json()) as Record<string, unknown>;
    },
    phone,
    call,
    async screen(
      capabilities = { protocol: 2, runtime: 'modern', media: AVC, display: { width: 1920, height: 1080, pixelRatio: 1 } },
      remember = false,
      userAgent?: string,
    ) {
      const headers = userAgent ? { 'user-agent': userAgent } : undefined;
      const requested = await call('/api/screen/request', { body: {}, headers });
      const cookie = cookieOf(requested);
      const { code } = (await requested.json()) as { code: string };
      const approved = await call('/api/screen/approve', { body: { code, remember }, cookie: phone });
      assert.equal(approved.status, 200);
      const hello = await call('/api/screen/hello', { body: { capabilities }, cookie, headers });
      assert.equal(hello.status, 200);
      return cookie;
    },
  };
  return harness;
}

async function snapshot(harness: Harness, cookie: string, userAgent?: string) {
  const headers = userAgent ? { 'user-agent': userAgent } : undefined;
  return (await (await harness.call('/api/screen/status', { cookie, headers })).json()) as {
    phase: string;
    device: { id: string };
    playback?: {
      epoch: number;
      seq: number;
      audio: string;
      media: {
        id: string;
        url: string;
        sources: { id: string; path: string; label: string }[];
        unsupported?: boolean;
        reason?: string;
      };
    };
  };
}

const media = (id: string, extra: Record<string, unknown> = {}) => ({
  descriptor: descriptor(id),
  upcoming: [],
  time: 1,
  duration: 10,
  ...extra,
});

describe('adaptive media engine over HTTP', () => {
  test('a paired screen gets opaque paths planned for it, and byte ranges are exact', async () => {
    const harness = await start();
    const screen = await harness.screen();
    await harness.poll({ media: media('1001') });
    const view = await snapshot(harness, screen);
    const playback = view.playback;
    assert.ok(playback);
    assert.deepEqual(
      playback.media.sources.map(source => source.label),
      ['720p', '360p'],
    );
    assert.ok(!JSON.stringify(view).includes('twimg'), 'no platform URL reaches the receiver');
    const path = playback.media.url;
    assert.match(path, /^\/api\/media\/[\w-]{16}\/[\w-]{11}$/);

    const partial = await harness.call(path, { cookie: screen, headers: { range: 'bytes=100-1099' } });
    assert.equal(partial.status, 206);
    assert.equal(partial.headers.get('content-range'), `bytes 100-1099/${SIZE}`);
    assert.equal(partial.headers.get('content-length'), '1000');
    assert.equal(partial.headers.get('accept-ranges'), 'bytes');
    assert.deepEqual(Buffer.from(await partial.arrayBuffer()), BODY.subarray(100, 1100));
    const etag = partial.headers.get('etag') ?? '';
    assert.match(etag, /^"sk-[\w-]+"$/, 'opaque validator, not the CDN one');

    const full = await harness.call(path, { cookie: screen });
    assert.equal(full.status, 200);
    assert.equal(full.headers.get('content-length'), String(SIZE));
    assert.deepEqual(Buffer.from(await full.arrayBuffer()), BODY);
    const suffix = await harness.call(path, { cookie: screen, headers: { range: 'bytes=-10' } });
    assert.equal(suffix.headers.get('content-range'), `bytes ${SIZE - 10}-${SIZE - 1}/${SIZE}`);
    assert.deepEqual(Buffer.from(await suffix.arrayBuffer()), BODY.subarray(SIZE - 10));
    const beyond = await harness.call(path, { cookie: screen, headers: { range: `bytes=${SIZE}-` } });
    assert.equal(beyond.status, 416);
    assert.equal(beyond.headers.get('content-range'), `bytes */${SIZE}`);
    const head = await harness.call(path, { cookie: screen, method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(head.headers.get('content-length'), String(SIZE));
    const stale = await harness.call(path, { cookie: screen, headers: { range: 'bytes=0-9', 'if-range': '"sk-old"' } });
    assert.equal(stale.status, 200, 'a stale If-Range gets the whole representation');
    await stale.body?.cancel();
    const fresh = await harness.call(path, { cookie: screen, headers: { range: 'bytes=0-9', 'if-range': etag } });
    assert.equal(fresh.status, 206);
    await fresh.body?.cancel();
    const multi = await harness.call(path, { cookie: screen, headers: { range: 'bytes=0-1,5-6' } });
    assert.equal(multi.status, 200, 'multi-range requests are answered with the full body');
    await multi.body?.cancel();

    // Everything above came from at most one fetch per 2 MiB span of the file: the cache served the rest.
    const spans = Math.ceil(SIZE / (2 * 1024 * 1024));
    assert.ok(harness.upstream.requests.length <= spans, `${harness.upstream.requests.length} upstream requests`);
    assert.ok(harness.upstream.requests.every(request => /^bytes=\d+-\d+$/.test(request.range)));
  });

  test('media access needs this screen’s grant: phones, pending screens and revoked screens are refused', async () => {
    const harness = await start();
    const screen = await harness.screen();
    // Paired before the media existed and has not received it since: no grant yet.
    const other = await harness.screen();
    await harness.poll({ media: media('1001') });
    const path = (await snapshot(harness, screen)).playback?.media.url ?? '';
    assert.equal((await harness.call(path, { cookie: harness.phone })).status, 401);
    const pending = cookieOf(await harness.call('/api/screen/request', { body: {} }));
    assert.equal((await harness.call(path, { cookie: pending })).status, 401);
    assert.equal((await harness.call(path, { cookie: other })).status, 403, 'a screen only reads media it was given');
    const otherPath = (await snapshot(harness, other)).playback?.media.url ?? '';
    assert.equal((await harness.call(otherPath, { cookie: other, headers: { range: 'bytes=0-0' } })).status, 206);
    // Revocation from the phone: sessions, grants and transfers disappear.
    const devices = (await (await harness.call('/api/devices', { cookie: harness.phone })).json()) as {
      devices: { id: string; role: string }[];
    };
    const target = (await snapshot(harness, screen)).device.id;
    assert.ok(devices.devices.some(device => device.id === target));
    const revoked = await harness.call('/api/devices/revoke', { body: { id: target }, cookie: harness.phone });
    assert.equal(revoked.status, 200);
    assert.equal((await harness.call(path, { cookie: screen })).status, 401);
    assert.equal((await snapshot(harness, screen)).phase, 'expired');
    assert.equal((await harness.call('/api/media/AAAAAAAAAAAAAAAA/AAAAAAAAAAA', { cookie: other })).status, 404);
  });

  test('stopping the desktop session ends every media id of the epoch', async () => {
    const harness = await start();
    const screen = await harness.screen();
    await harness.poll({ media: media('1001') });
    const first = await snapshot(harness, screen);
    const path = first.playback?.media.url ?? '';
    await harness.desktop('stop', {});
    assert.equal((await harness.call(path, { cookie: screen })).status, 404);
    await harness.poll({ media: media('1001') });
    const second = await snapshot(harness, screen);
    assert.ok((second.playback?.epoch ?? 0) > (first.playback?.epoch ?? 0), 'a new session has a new epoch');
    assert.notEqual(second.playback?.media.id, first.playback?.media.id);
  });

  test('native playback retries have a scoped ticket obtained from an authenticated HEAD', async () => {
    const harness = await start();
    const screen = await harness.screen();
    await harness.poll({ media: media('1001') });
    const view = await snapshot(harness, screen);
    const path = view.playback?.media.url ?? '';
    const header = 'x-scrollkit-media-ticket';
    const issue = { method: 'HEAD', headers: { [header]: '1' } };
    const unauthenticated = await harness.call(path, issue);
    assert.equal(unauthenticated.status, 401);
    assert.equal(unauthenticated.headers.get(header), null);
    const foreign = await harness.call(path, {
      ...issue,
      cookie: screen,
      headers: { ...issue.headers, origin: 'https://example.test' },
    });
    assert.equal(foreign.headers.get(header), null);
    const check = await harness.call(path, { ...issue, cookie: screen });
    assert.equal(check.status, 200);
    const ticket = check.headers.get(header);
    assert.ok(ticket);
    const ticketPath = `${path}?play=${ticket}`;
    const native = await harness.call(ticketPath, { headers: { range: 'bytes=0-15' } });
    assert.equal(native.status, 206);
    assert.equal(native.headers.get('content-disposition'), 'inline; filename="video.mp4"');
    assert.deepEqual(Buffer.from(await native.arrayBuffer()), BODY.subarray(0, 16));
    assert.equal((await harness.call(`${ticketPath}0`)).status, 401);
    assert.equal((await harness.call(ticketPath, { headers: { origin: 'https://example.test' } })).status, 401);
    const otherSource = view.playback?.media.sources[1]?.path ?? '';
    assert.equal((await harness.call(`${otherSource}?play=${ticket}`)).status, 401);
    const status = await harness.call(`/api/screen/status?play=${ticket}`);
    assert.equal((await status.json()).phase, 'expired');

    await harness.poll({ media: media('1002') });
    assert.equal((await harness.call(ticketPath)).status, 401, 'only the current media can be fetched');
    await harness.poll({ media: media('1001') });
    await harness.call('/api/devices/revoke', { body: { id: view.device.id }, cookie: harness.phone });
    assert.equal((await harness.call(ticketPath)).status, 401, 'revocation ends the ticket');
  });

  test('each screen gets its own plan; failures re-plan without the failed source', async () => {
    const harness = await start();
    const tv = await harness.screen();
    const phoneSized = await harness.screen({ protocol: 2, media: AVC, display: { width: 390, height: 844, pixelRatio: 1 } });
    await harness.poll({ media: media('1001') });
    const tvView = await snapshot(harness, tv);
    const smallView = await snapshot(harness, phoneSized);
    assert.equal(tvView.playback?.media.sources[0]?.label, '720p');
    assert.equal(smallView.playback?.media.sources[0]?.label, '360p');
    const failed = tvView.playback?.media.sources[0]?.id;
    await harness.call('/api/screen/report', {
      cookie: tv,
      body: { state: 'switching', media: tvView.playback?.media.id, source: failed, event: 'failed', error: 'decode' },
    });
    const replanned = await snapshot(harness, tv);
    assert.deepEqual(
      replanned.playback?.media.sources.map(source => source.label),
      ['360p'],
    );
    // A decoding failure of a declared codec family teaches the relay that this screen cannot decode it.
    const diagnostics = (await (await harness.desktop('diagnostics')).json()) as {
      devices: { id: string; screen?: { learned: Record<string, string>; fallbacks: number } }[];
    };
    const entry = diagnostics.devices.find(device => device.id === tvView.device.id);
    assert.equal(entry?.screen?.fallbacks, 1);
    assert.equal(entry?.screen?.learned['mp4/avc'], 'failed');
    assert.ok(!JSON.stringify(diagnostics).includes(harness.desktopKey));
    assert.ok(!JSON.stringify(diagnostics).includes('twimg'), 'diagnostics carry no media URL');
    assert.ok(!JSON.stringify(diagnostics).includes(CODE), 'diagnostics carry no pairing code');
  });

  test('a format the screen cannot decode is refused explicitly', async () => {
    const harness = await start();
    const screen = await harness.screen();
    const hevc = descriptor('2001', [['720x1280', 2_000_000]]);
    hevc.variants[0] = {
      ...hevc.variants[0],
      url: url('2001').replace('/avc1/', '/hevc/'),
      videoCodec: 'hevc',
    } as (typeof hevc.variants)[0];
    await harness.poll({ media: { ...media('2001'), descriptor: hevc } });
    const view = await snapshot(harness, screen);
    assert.deepEqual(view.playback?.media, { unsupported: true, reason: 'codec-unsupported' });
    await harness.poll({ media: { unavailable: true } });
    assert.deepEqual((await snapshot(harness, screen)).playback?.media, { unavailable: true });
  });

  test('a TV tries original AVC files even when its profile probes return unsupported', async () => {
    const harness = await start();
    const ua = 'Mozilla/5.0 (Linux; Web0S) AppleWebKit/537.36 Chrome/38.0.2125.122 Safari/537.36';
    const tv = await harness.screen(
      { protocol: 2, media: { 'mp4/avc': 'unsupported', 'mp4/avc-baseline': 'unsupported', mp4: 'unsupported' } },
      false,
      ua,
    );
    const ladder = descriptor('1001', [
      ['1080x1920', 5_000_000],
      ['720x1280', 2_000_000],
      ['360x640', 600_000],
    ]);
    await harness.poll({ media: media('1001', { descriptor: ladder }) });
    const initial = (await snapshot(harness, tv, ua)).playback?.media;
    assert.deepEqual(
      initial?.sources.map(source => source.label),
      ['720p', '360p', '1080p'],
    );
    const response = await harness.call(initial?.url ?? '', { cookie: tv, headers: { range: 'bytes=0-15' } });
    assert.equal(response.status, 206);
    assert.equal(response.headers.get('content-type'), 'video/mp4');
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), BODY.subarray(0, 16));

    await harness.call('/api/screen/report', {
      cookie: tv,
      body: { state: 'switching', media: initial?.id, source: initial?.sources[0]?.id, event: 'failed', error: 'decode' },
    });
    const fallback = (await snapshot(harness, tv, ua)).playback?.media;
    assert.deepEqual(
      fallback?.sources.map(source => source.label),
      ['360p', '1080p'],
    );
    const next = descriptor('1002', [['1280x720', 2_000_000]]);
    await harness.poll({ media: media('1002', { descriptor: next }) });
    assert.equal((await snapshot(harness, tv, ua)).playback?.media.sources[0]?.label, '720p');
  });

  test('the next video is prefetched (only its first bytes) before the desktop moves to it', async () => {
    const harness = await start();
    await harness.screen();
    await harness.poll({ media: { ...media('1001'), upcoming: [{ role: 'next', descriptor: descriptor('1002') }] } });
    await delay(100);
    const next = harness.upstream.requests.filter(request => request.url.includes('/1002/'));
    assert.ok(next.length >= 1, 'the start of the next video was requested');
    assert.ok(
      next.every(request => Number(request.range.split('=')[1]?.split('-')[0]) < 2 * 1024 * 1024),
      'never the whole file',
    );
    assert.ok(
      next.every(request => request.url.includes('720x1280')),
      'the source this screen would play',
    );
  });

  test('sound moves to a screen only once it really plays sound, and comes back when it leaves', async () => {
    const harness = await start();
    const screen = await harness.screen();
    await harness.poll({ media: media('1001') });
    await harness.call('/api/screen/audio', { cookie: screen, body: { enabled: true } });
    assert.equal((await harness.poll({ media: media('1001') })).screenAudio, false, 'wanted but not audible yet');
    const view = await snapshot(harness, screen);
    await harness.call('/api/screen/report', {
      cookie: screen,
      body: { state: 'playing', media: view.playback?.media.id, source: view.playback?.media.sources[0]?.id, audible: true },
    });
    assert.equal((await harness.poll({ media: media('1001') })).screenAudio, true);
    assert.equal((await snapshot(harness, screen)).playback?.audio, 'here');
    const second = await harness.screen();
    assert.equal((await snapshot(harness, second)).playback?.audio, 'other');
    await harness.call('/api/screen/disconnect', { cookie: harness.phone, body: {} });
    assert.equal((await harness.poll({ media: media('1001') })).screenAudio, false, 'back on the desktop');
  });

  test('a retried social command is acknowledged again but queued once', async () => {
    const harness = await start();
    await harness.poll({ media: media('1001'), post: { id: '1001', author: 'alice' } });
    const command = { command: 'post-action', postId: '1001', kind: 'like', enabled: true, requestId: 'aaaaaaaaaaaaaaaa' };
    const first = (await (await harness.call('/api/command', { cookie: harness.phone, body: command })).json()) as { id: string };
    const again = (await (await harness.call('/api/command', { cookie: harness.phone, body: command })).json()) as {
      id: string;
      duplicate: boolean;
    };
    assert.equal(again.id, first.id);
    assert.equal(again.duplicate, true);
    const polled = await harness.poll({ media: media('1001'), post: { id: '1001', author: 'alice' } });
    assert.equal((polled.commands as unknown[]).length, 1);
  });

  test('remembered screens and desktop keys survive a relay restart (hashes only, file readable by the user only)', async () => {
    const folder = mkdtempSync(path.join(os.tmpdir(), 'scrollkit-state-'));
    try {
      const file = path.join(folder, 'relay.json');
      const first = await start(fileStore(file));
      const screen = await first.screen(undefined, true);
      const key = first.desktopKey;
      if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o600);
      const written = JSON.stringify(fileStore(file).read());
      assert.ok(!written.includes(key) && !written.includes(screen.split('=')[1] ?? '?'), 'no secret in clear');
      first.relay.server.closeAllConnections();
      await new Promise<void>(resolve => first.relay.server.close(() => resolve()));

      const second = createRemoteServer({
        fixedCode: CODE,
        assets: new Map(),
        store: fileStore(file),
        fetchMedia: fakeCDN({ requests: [], etag: '' }),
      });
      second.server.listen(0, '127.0.0.1');
      await once(second.server, 'listening');
      harnesses.push(second);
      const origin = `http://127.0.0.1:${(second.server.address() as AddressInfo).port}`;
      const status = (await (await fetch(`${origin}/api/screen/status`, { headers: { cookie: screen } })).json()) as {
        phase: string;
      };
      assert.equal(status.phase, 'connected', 'the remembered screen reconnects without a new code');
      const info = await fetch(`${origin}/api/desktop/info`, {
        headers: { 'x-scrollkit-desktop': '1', 'x-scrollkit-desktop-key': key },
      });
      assert.equal(info.status, 200, 'the desktop key is still valid');
      const stranger = await fetch(`${origin}/api/desktop/claim`, {
        method: 'POST',
        headers: { 'x-scrollkit-desktop': '1', 'content-type': 'application/json' },
        body: '{}',
      });
      assert.equal(stranger.status, 409, 'a new browser needs the approval code');
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
});
