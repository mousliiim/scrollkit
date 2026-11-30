import assert from 'node:assert/strict';
import { once } from 'node:events';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { onTestFinished, test } from 'vitest';
import { runningRelay } from '../src/running';
import { createRemoteServer } from '../src/server';

async function listen(server: http.Server): Promise<number> {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  onTestFinished(() => new Promise<void>(resolve => server.close(() => resolve())));
  return (server.address() as AddressInfo).port;
}

const keys = new Map<number, string>();

/** What the extension does: claims a desktop key on first use, then sends it with every desktop request. */
async function desktopInfo(port: number): Promise<Record<string, unknown>> {
  let key = keys.get(port);
  if (!key) {
    const claim = await fetch(`http://127.0.0.1:${port}/api/desktop/claim`, {
      method: 'POST',
      headers: { 'X-ScrollKit-Desktop': '1', 'Content-Type': 'application/json' },
      body: '{}',
    });
    key = ((await claim.json()) as { key: string }).key;
    keys.set(port, key);
  }
  const response = await fetch(`http://127.0.0.1:${port}/api/desktop/info`, {
    headers: { 'X-ScrollKit-Desktop': '1', 'X-ScrollKit-Desktop-Key': key },
  });
  return (await response.json()) as Record<string, unknown>;
}

test('LAN addresses are only published once they are verified', async () => {
  const relay = createRemoteServer({ lan: true, allowedAddresses: () => ['192.168.1.20'], assets: new Map() });
  const port = await listen(relay.server);
  assert.deepEqual(await desktopInfo(port), {
    ...(await desktopInfo(port)),
    urls: [],
    lan: 'checking',
    launcher: false,
  });
  relay.setLan('unavailable', [], 'Firewall closed');
  const failed = await desktopInfo(port);
  assert.deepEqual([failed.urls, failed.lan, failed.lanError], [[], 'unavailable', 'Firewall closed']);
  relay.setLan('ready', [`http://192.168.1.20:${port}/`]);
  const ready = await desktopInfo(port);
  assert.deepEqual([ready.urls, ready.lan, ready.lanError], [[`http://192.168.1.20:${port}/`], 'ready', undefined]);
});

test('a relay started by the launcher reports it and its folder to the desktop', async () => {
  const relay = createRemoteServer({ launcher: true, folder: 'C:\\Users\\me\\ScrollKit', assets: new Map() });
  const port = await listen(relay.server);
  const info = await desktopInfo(port);
  assert.equal(info.launcher, true);
  assert.equal(info.folder, 'C:\\Users\\me\\ScrollKit');
  assert.equal(info.lan, 'off');
});

test('a second relay notices the first one instead of shadowing it', async () => {
  const relay = createRemoteServer({ assets: new Map() });
  const port = await listen(relay.server);
  assert.equal(await runningRelay(port), true);
  const other = http.createServer((_, response) => response.end('not a relay'));
  const otherPort = await listen(other);
  assert.equal(await runningRelay(otherPort), false, 'another service on the port is not a relay');
  other.close();
  relay.server.close();
  await once(relay.server, 'close');
  assert.equal(await runningRelay(port), false, 'nothing listens any more');
});
