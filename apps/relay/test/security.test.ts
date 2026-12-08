import assert from 'node:assert/strict';
import { once } from 'node:events';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, test } from 'vitest';
import { createPairingLimiter } from '../src/pairing-limiter';
import { createRemoteServer, type RemoteServer } from '../src/server';

let relay: RemoteServer;
let port: number;
const approvalCodes: string[] = [];

beforeAll(async () => {
  relay = createRemoteServer({
    fixedCode: '123456',
    assets: new Map([
      ['/', { data: Buffer.from('<!doctype html>'), type: 'text/html; charset=utf-8' }],
      ['/source.zip', { data: Buffer.from('source archive'), type: 'application/zip' }],
      ['/favicon.svg', { data: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), type: 'image/svg+xml' }],
      ['/favicon.ico', { data: Buffer.from([0, 0, 1, 0]), type: 'image/x-icon' }],
      ['/manifest.webmanifest', { data: Buffer.from('{}'), type: 'application/manifest+json; charset=utf-8' }],
    ]),
    fetchMedia: async () => {
      throw new Error('The media proxy must not fetch for unauthorized requests.');
    },
    onApprovalCode: code => approvalCodes.push(code),
  });
  relay.server.listen(0, '127.0.0.1');
  await once(relay.server, 'listening');
  port = (relay.server.address() as AddressInfo).port;
});

afterAll(async () => {
  relay.server.closeAllConnections();
  await new Promise<void>(resolve => relay.server.close(() => resolve()));
});

/** Raw HTTP request so tests control the Host and Origin headers exactly. */
function request(
  path: string,
  { method = 'GET', headers = {}, body }: { method?: string; headers?: Record<string, string>; body?: string } = {},
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const outgoing = http.request(
      { host: '127.0.0.1', port, path, method, headers: { host: `127.0.0.1:${port}`, ...headers }, agent: false },
      response => {
        let data = '';
        response.setEncoding('utf8');
        response.on('data', chunk => {
          data += chunk;
        });
        response.on('end', () => resolve({ status: response.statusCode ?? 0, headers: response.headers, body: data }));
      },
    );
    outgoing.on('error', reject);
    outgoing.end(body);
  });
}

const json = { 'content-type': 'application/json' };

describe('relay network boundary', () => {
  test('rejects unexpected Host headers (DNS rebinding)', async () => {
    const response = await request('/api/status', { headers: { host: 'attacker.example:4781' } });
    assert.equal(response.status, 403);
  });

  test('media ids and unissued playback tickets never authorize a fetch', async () => {
    const path = '/api/media/media___________/rendition__';
    const forged = `1795898880000.screen______.${'a'.repeat(32)}`;
    assert.equal((await request(`${path}?play=${forged}`)).status, 401);
    const head = await request(path, { method: 'HEAD', headers: { 'x-scrollkit-media-ticket': '1' } });
    assert.equal(head.status, 401);
    assert.equal(head.headers['x-scrollkit-media-ticket'], undefined);
  });

  test('pages carry a restrictive CSP and nosniff', async () => {
    const response = await request('/');
    assert.equal(response.status, 200);
    assert.match(String(response.headers['content-security-policy']), /default-src 'self'; frame-ancestors 'none'/);
    assert.equal(response.headers['x-content-type-options'], 'nosniff');
    assert.equal(response.headers['cache-control'], 'no-store');
  });

  test('serves the corresponding source as an attachment behind the relay network checks', async () => {
    assert.match(String((await request('/')).headers.link), /<\/source\.zip>/);
    const archive = await request('/source.zip');
    assert.equal(archive.status, 200);
    assert.equal(archive.headers['content-type'], 'application/zip');
    assert.equal(archive.headers['content-disposition'], 'attachment; filename="scrollkit-source.zip"');
    assert.equal(archive.body, 'source archive');
    assert.equal((await request('/source.zip', { method: 'HEAD' })).body, '');
    assert.equal((await request('/source.zip', { method: 'POST' })).status, 404);
    assert.equal((await request('/source.zip', { headers: { host: 'attacker.example:4781' } })).status, 403);
  });

  test('brand files and the web app manifest are served with their type, nosniff and no script permissions', async () => {
    for (const [path, type] of [
      ['/favicon.svg', 'image/svg+xml'],
      ['/favicon.ico', 'image/x-icon'],
      ['/manifest.webmanifest', 'application/manifest+json; charset=utf-8'],
    ]) {
      const response = await request(path);
      assert.equal(response.status, 200, path);
      assert.equal(response.headers['content-type'], type);
      assert.equal(response.headers['x-content-type-options'], 'nosniff');
      assert.match(String(response.headers['content-security-policy']), /default-src 'self'/);
    }
    assert.equal((await request('/favicon.svg', { headers: { host: 'attacker.example:4781' } })).status, 403);
    assert.equal((await request('/manifest.webmanifest', { headers: { host: 'attacker.example:4781' } })).status, 403);
    assert.equal((await request('/../package.json')).status, 404);
  });

  test('desktop routes need the header, an extension or absent Origin, and a key issued by the relay', async () => {
    assert.equal((await request('/api/desktop/info')).status, 403);
    assert.equal(
      (await request('/api/desktop/info', { headers: { 'x-scrollkit-desktop': '1', origin: 'https://x.com' } })).status,
      403,
    );
    const extension = { 'x-scrollkit-desktop': '1', origin: 'chrome-extension://abcdefghijklmnopabcdefghijklmnop' };
    const keyless = await request('/api/desktop/info', { headers: extension });
    assert.equal(keyless.status, 401, 'the header and Origin alone are not enough');
    assert.equal(JSON.parse(keyless.body).code, undefined, 'the pairing code never leaks without a key');
    const forged = await request('/api/desktop/info', { headers: { ...extension, 'x-scrollkit-desktop-key': 'A'.repeat(43) } });
    assert.equal(forged.status, 401);
    // First claim on a relay that knows no desktop: trust on first use.
    const claim = await request('/api/desktop/claim', { method: 'POST', headers: { ...extension, ...json }, body: '{}' });
    assert.equal(claim.status, 200);
    const { key } = JSON.parse(claim.body);
    const allowed = await request('/api/desktop/info', { headers: { ...extension, 'x-scrollkit-desktop-key': key } });
    assert.equal(allowed.status, 200);
    const info = JSON.parse(allowed.body);
    assert.equal(info.code, '123456');
    assert.equal(info.phones, 0);
    assert.equal(info.screen, false);
    // A second browser now needs the approval code the relay prints in its own window.
    const second = await request('/api/desktop/claim', { method: 'POST', headers: { ...extension, ...json }, body: '{}' });
    assert.equal(second.status, 409);
    assert.equal(JSON.parse(second.body).approval, 'approval-required');
    const wrong = await request('/api/desktop/claim', {
      method: 'POST',
      headers: { ...extension, ...json },
      body: JSON.stringify({ approval: approvalCodes.at(-1) === '000000' ? '111111' : '000000' }),
    });
    assert.equal(wrong.status, 409);
    const approved = await request('/api/desktop/claim', {
      method: 'POST',
      headers: { ...extension, ...json },
      body: JSON.stringify({ approval: approvalCodes.at(-1) }),
    });
    assert.equal(approved.status, 200);
    assert.notEqual(JSON.parse(approved.body).key, key);
  });

  test('the desktop key is only accepted from loopback with the desktop header', async () => {
    const claim = await request('/api/desktop/claim', { method: 'POST', headers: { ...json }, body: '{}' });
    assert.equal(claim.status, 403, 'no desktop header');
  });

  test('cross-origin POSTs and non-JSON bodies are refused (CSRF)', async () => {
    const crossOrigin = await request('/api/pair', {
      method: 'POST',
      headers: { ...json, origin: 'https://evil.example' },
      body: '{"code":"123456"}',
    });
    assert.equal(crossOrigin.status, 403);
    const form = await request('/api/screen/request', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: 'a=1',
    });
    assert.equal(form.status, 400);
  });

  test('oversized bodies are rejected', async () => {
    const response = await request('/api/screen/request', {
      method: 'POST',
      headers: json,
      body: JSON.stringify({ padding: 'x'.repeat(5000) }),
    });
    assert.equal(response.status, 400);
  });

  test('commands, screen approval and status details require a paired phone', async () => {
    assert.equal((await request('/api/command', { method: 'POST', headers: json, body: '{"command":"next"}' })).status, 401);
    assert.equal(
      (await request('/api/screen/approve', { method: 'POST', headers: json, body: '{"code":"000000"}' })).status,
      401,
    );
    const status = JSON.parse((await request('/api/status')).body);
    assert.equal(status.paired, false);
    assert.equal(status.state, undefined);
  });

  test('screen media and events require an approved screen and never fetch otherwise', async () => {
    const legacy = await request(`/api/screen/media?url=${encodeURIComponent('https://video.twimg.com/a.mp4')}`);
    assert.equal(legacy.status, 410, 'arbitrary URLs are never proxied');
    const media = await request('/api/media/AAAAAAAAAAAAAAAA/BBBBBBBBBBB');
    assert.equal(media.status, 401);
    const traversal = await request('/api/media/AAAAAAAAAAAAAAAA/../../desktop/info');
    assert.notEqual(traversal.status, 200);
    const events = await request('/api/screen/events');
    assert.equal(events.status, 403);
    const report = await request('/api/screen/report', { method: 'POST', headers: json, body: '{"state":"playing"}' });
    assert.equal(report.status, 403);
  });

  test('a forged session cookie is not a pairing', async () => {
    const response = await request('/api/command', {
      method: 'POST',
      headers: { ...json, cookie: `scrollkit-remote=${'a'.repeat(48)}` },
      body: '{"command":"next"}',
    });
    assert.equal(response.status, 401);
  });

  test('pairing is throttled after five wrong codes from one address', async () => {
    const attempt = (code: string) => request('/api/pair', { method: 'POST', headers: json, body: JSON.stringify({ code }) });
    for (let index = 0; index < 5; index++) assert.equal((await attempt('000000')).status, 401);
    const throttled = await attempt('123456');
    assert.equal(throttled.status, 429);
  });
});

describe('pairing limiter', () => {
  test('limits each address and all addresses together, and forgets old failures', () => {
    let now = 0;
    const limiter = createPairingLimiter({ perAddress: 2, overall: 3, window: 1000, now: () => now });
    limiter.fail('a');
    limiter.fail('a');
    assert.equal(limiter.blocked('a'), true);
    assert.equal(limiter.blocked('b'), false);
    limiter.fail('b');
    assert.equal(limiter.blocked('c'), true, 'the global budget is shared');
    now = 1001;
    assert.equal(limiter.blocked('a'), false);
    assert.equal(limiter.blocked('c'), false);
    limiter.fail('a');
    limiter.succeed('a');
    assert.equal(limiter.blocked('a'), false);
  });
});
