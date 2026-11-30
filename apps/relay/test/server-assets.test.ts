import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { buildSync } from 'esbuild';
import { onTestFinished, test } from 'vitest';
import type { AssetTable } from '../src/assets';
import { createRemoteServer } from '../src/server';

/** The screen page and ES5 bootstrap as the relay serves them, built from the screen app sources. */
function screenAssets(): AssetTable {
  const page = readFileSync(new URL('../../screen/screen.html', import.meta.url));
  const boot = buildSync({
    entryPoints: [new URL('../../screen/src/boot.ts', import.meta.url).pathname],
    bundle: true,
    format: 'iife',
    target: 'es5',
    write: false,
  });
  return new Map([
    ['/screen', { data: page, type: 'text/html; charset=utf-8' }],
    ['/screen-boot.js', { data: Buffer.from(boot.outputFiles[0].text), type: 'text/javascript; charset=utf-8' }],
  ]);
}

test('remote server exposes the universal ES5 screen runtime to TV browsers', async () => {
  const { server } = createRemoteServer({ assets: screenAssets() });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  onTestFinished(() => new Promise<void>(resolve => server.close(() => resolve())));

  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const [page, bootstrap] = await Promise.all([fetch(`${origin}/screen`), fetch(`${origin}/screen-boot.js`)]);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /screen-boot\.js/);
  assert.equal(bootstrap.status, 200);
  assert.match(await bootstrap.text(), /scrollkitScreen/);
  assert.match(page.headers.get('content-security-policy') ?? '', /media-src 'self';/, 'screens load media from the relay only');
});
