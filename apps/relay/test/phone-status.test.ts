import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, test } from 'vitest';
import { loadAssets } from '../src/assets';
import { createRemoteServer, type RemoteServer } from '../src/server';

let relay: RemoteServer;
let origin: string;
let key = '';
let cookie = '';
const extension = { 'x-scrollkit-desktop': '1', origin: 'chrome-extension://abcdefghijklmnopabcdefghijklmnop' };

beforeAll(async () => {
  const folder = mkdtempSync(path.join(tmpdir(), 'scrollkit-assets-'));
  writeFileSync(path.join(folder, 'index.html'), '<!doctype html>');
  writeFileSync(path.join(folder, 'manifest.webmanifest'), '{"name":"ScrollKit Remote"}');
  relay = createRemoteServer({ fixedCode: '135790', assets: loadAssets(folder) });
  relay.server.listen(0, '127.0.0.1');
  await once(relay.server, 'listening');
  origin = `http://127.0.0.1:${(relay.server.address() as AddressInfo).port}`;
  const claim = await fetch(`${origin}/api/desktop/claim`, {
    method: 'POST',
    headers: { ...extension, 'content-type': 'application/json' },
    body: '{}',
  });
  key = (await claim.json()).key;
  const paired = await fetch(`${origin}/api/pair`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ code: '135790' }),
  });
  cookie = (paired.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
});

afterAll(async () => {
  relay.server.closeAllConnections();
  await new Promise<void>(resolve => relay.server.close(() => resolve()));
});

const item = (index: number) => ({
  key: `12345:${index}`,
  author: 'a',
  name: 'A',
  text: 'clip',
  poster: '',
  at: 5,
  current: index === 0,
});

/** One desktop report; the relay answers the long poll when a command arrives or after its delay. */
function report(state: Record<string, unknown>): void {
  void fetch(`${origin}/api/desktop/poll`, {
    method: 'POST',
    headers: { ...extension, 'x-scrollkit-desktop-key': key, 'content-type': 'application/json' },
    body: JSON.stringify({ state: { ready: true, playable: true, ...state } }),
  }).catch(() => {});
}

async function status(query = '') {
  const response = await fetch(`${origin}/api/status${query}`, { headers: { cookie } });
  return response.json();
}

test('the phone only receives the lists again when they changed', async () => {
  report({ history: [item(0), item(1)], time: 3 });
  await new Promise(resolve => setTimeout(resolve, 80));
  const first = await status();
  assert.equal(first.paired, true);
  assert.equal(first.state.history.length, 2);
  assert.match(first.revisions.lists, /^[a-z0-9]{1,16}$/);
  assert.deepEqual(first.kept, { lists: false, comments: false });
  assert.equal(typeof first.state.age, 'number');

  const same = await status(`?lists=${first.revisions.lists}`);
  assert.equal(same.kept.lists, true);
  assert.equal('history' in same.state, false, 'unchanged lists are left out');
  assert.equal(same.state.time, 3, 'the rest of the state is always sent');

  const stale = await status('?lists=0000');
  assert.equal(stale.kept.lists, false);
  assert.equal(stale.state.history.length, 2);

  report({ history: [item(2), item(0), item(1)], time: 4 });
  await new Promise(resolve => setTimeout(resolve, 80));
  const changed = await status(`?lists=${first.revisions.lists}`);
  assert.equal(changed.kept.lists, false);
  assert.equal(changed.state.history.length, 3);
  assert.notEqual(changed.revisions.lists, first.revisions.lists);
});

test('replies are only sent to a phone reading them, and a held revision never unlocks them', async () => {
  const first = await status();
  assert.equal(first.state.comments, null);
  const sneaky = await status(`?comments=${first.revisions.comments}`);
  assert.equal(sneaky.kept.comments, false, 'a phone that does not read the replies keeps nothing');
});

test('the web app manifest loaded from the pages folder is served with its type', async () => {
  const manifest = await fetch(`${origin}/manifest.webmanifest`);
  assert.equal(manifest.status, 200);
  assert.equal(manifest.headers.get('content-type'), 'application/manifest+json; charset=utf-8');
  assert.equal(manifest.headers.get('x-content-type-options'), 'nosniff');
});
