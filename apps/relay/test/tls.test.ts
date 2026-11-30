import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import https from 'node:https';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { test } from 'vitest';
import { createRemoteServer } from '../src/server';

const hasOpenSSL = (() => {
  try {
    execFileSync('openssl', ['version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

/** A certificate for 127.0.0.1 that this test trusts explicitly (validation stays on). */
function certificate() {
  const folder = mkdtempSync(path.join(os.tmpdir(), 'scrollkit-tls-'));
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'ec',
      '-pkeyopt',
      'ec_paramgen_curve:prime256v1',
      '-nodes',
      '-days',
      '1',
      '-subj',
      '/CN=127.0.0.1',
      '-addext',
      'subjectAltName=IP:127.0.0.1',
      '-keyout',
      path.join(folder, 'key.pem'),
      '-out',
      path.join(folder, 'cert.pem'),
    ],
    { stdio: 'ignore' },
  );
  const result = { cert: readFileSync(path.join(folder, 'cert.pem')), key: readFileSync(path.join(folder, 'key.pem')) };
  rmSync(folder, { recursive: true, force: true });
  return result;
}

test.skipIf(!hasOpenSSL)('with a certificate, screens use HTTPS and get Secure cookies; HTTP stays for loopback', async () => {
  const tls = certificate();
  const relay = createRemoteServer({ assets: new Map(), tls });
  assert.ok(relay.secureServer);
  relay.server.listen(0, '127.0.0.1');
  relay.secureServer.listen(0, '127.0.0.1');
  await Promise.all([once(relay.server, 'listening'), once(relay.secureServer, 'listening')]);
  try {
    const port = (relay.secureServer.address() as AddressInfo).port;
    const response = await new Promise<{ status: number; cookie: string }>((resolve, reject) => {
      const request = https.request(
        {
          host: '127.0.0.1',
          port,
          path: '/api/screen/request',
          method: 'POST',
          ca: tls.cert,
          headers: { 'content-type': 'application/json', host: `127.0.0.1:${port}` },
        },
        incoming => {
          incoming.resume();
          resolve({ status: incoming.statusCode ?? 0, cookie: String(incoming.headers['set-cookie'] ?? '') });
        },
      );
      request.on('error', reject);
      request.end('{}');
    });
    assert.equal(response.status, 200);
    assert.match(response.cookie, /; Secure/);
    // Without trusting the certificate, a client refuses the connection: validation is never disabled.
    await assert.rejects(
      new Promise((resolve, reject) => {
        const request = https.get({ host: '127.0.0.1', port, path: '/api/status' }, resolve);
        request.on('error', reject);
      }),
    );
    const plain = await fetch(`http://127.0.0.1:${(relay.server.address() as AddressInfo).port}/api/status`);
    assert.equal(plain.status, 200, 'loopback HTTP keeps working for the extension');
  } finally {
    relay.server.closeAllConnections();
    relay.secureServer.closeAllConnections();
    relay.server.close();
    await once(relay.server, 'close');
  }
});
