import assert from 'node:assert/strict';
import { IDBFactory } from 'fake-indexeddb';
import { test } from 'vitest';
import {
  createMemoryStorage,
  createWatchHistory,
  openKeyValueStore,
  readSetting,
  type SettingsBackend,
  saveSetting,
} from '../src';

function backend(initial: Record<string, string> = {}): SettingsBackend & { values: Map<string, string> } {
  const values = new Map(Object.entries(initial));
  return {
    values,
    get length() {
      return values.size;
    },
    key: index => [...values.keys()][index] ?? null,
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
  };
}

test('settings use the scrollkit: keys', () => {
  const storage = backend({ 'scrollkit:theme': 'light' });
  assert.equal(readSetting('theme', 'system', storage), 'light');
  saveSetting('quality', '480p', storage);
  assert.equal(storage.values.get('scrollkit:quality'), '480p');
  assert.equal(readSetting('quality', 'auto', storage), '480p');
  assert.equal(readSetting('captions', 'off', storage), 'off');
});

test('blocked storage falls back without throwing', () => {
  const blocked: SettingsBackend = {
    length: 0,
    key: () => null,
    getItem: () => {
      throw new Error('blocked');
    },
    setItem: () => {
      throw new Error('blocked');
    },
  };
  assert.equal(readSetting('quality', 'auto', blocked), 'auto');
  saveSetting('quality', 'best', blocked);
});

test('watch history is kept per X account in both stores and shared across tabs', async () => {
  const storage = createMemoryStorage();
  const local = backend();
  const first = createWatchHistory({
    account: () => '777',
    storage,
    load: key => local.getItem(`scrollkit:${key}`) ?? '[]',
    save: (key, value) => local.setItem(`scrollkit:${key}`, value),
    now: () => 1_700_000_000_000,
  });
  first.mark({ key: 'clip-1' });
  assert.ok(local.values.has('scrollkit:watched:777'));
  const saved = await storage.local.get('history:watched:777');
  assert.deepEqual(saved['history:watched:777'], [['clip-1', 1_700_000_000_000]]);

  // Another tab (fresh in-memory state) sees the history through extension storage.
  const second = createWatchHistory({ account: () => '777', storage, load: () => '[]', now: () => 1_700_000_000_000 });
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(second.snapshot().has('clip-1'), true);
  const otherAccount = createWatchHistory({ account: () => '888', storage, load: () => '[]', now: () => 1_700_000_000_000 });
  assert.equal(otherAccount.snapshot().has('clip-1'), false);
  for (const history of [first, second, otherAccount]) history.dispose();
});

test('entries older than 14 days are dropped', () => {
  let now = 0;
  const history = createWatchHistory({ load: () => '[]', save: () => {}, now: () => now });
  history.mark({ key: 'old' });
  now = 15 * 24 * 60 * 60 * 1000;
  assert.equal(history.snapshot().has('old'), false);
});

test('the IndexedDB key-value store round-trips structured values', async () => {
  const store = await openKeyValueStore<{ note: string }>({
    database: 'scrollkit-test',
    store: 'notes',
    factory: new IDBFactory(),
  });
  await store.set('a', { note: 'first' });
  await store.set('b', { note: 'second' });
  assert.deepEqual(await store.get('a'), { note: 'first' });
  assert.deepEqual((await store.keys()).sort(), ['a', 'b']);
  await store.delete('a');
  assert.equal(await store.get('a'), undefined);
  store.close();
});
