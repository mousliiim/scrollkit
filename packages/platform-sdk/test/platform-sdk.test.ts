import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'vitest';
import {
  adapterContractProblems,
  contentKey,
  createMediaPolicy,
  createPlatformRegistry,
  isPlatformError,
  type PlatformAdapter,
  PlatformError,
  parseCapabilities,
  parseContentKey,
} from '../src';
import { fixtureAdapter } from './fixture-adapter';

test('the fixture adapter satisfies the adapter contract', () => {
  assert.deepEqual(adapterContractProblems(fixtureAdapter, { publication: 'abc-123', handle: 'someone' }), []);
});

test('the registry detects the platform of a page and exposes its capabilities', () => {
  const registry = createPlatformRegistry([fixtureAdapter]);
  assert.equal(registry.detect('https://videos.example.test/watch/abc')?.descriptor.id, 'example');
  assert.equal(registry.detect('https://videos.example.test.attacker.invalid/watch/abc'), undefined);
  assert.equal(registry.detect('http://videos.example.test/watch/abc'), undefined, 'HTTPS only');
  assert.equal(registry.detect('not a url'), undefined);
  assert.equal(registry.detect(undefined), undefined);
  assert.equal(registry.supports('example', 'comments'), true);
  assert.equal(registry.supports('example', 'like'), false, 'undeclared capabilities are unsupported');
  assert.equal(registry.supports('unknown', 'playback'), false);
});

test('the registry refuses invalid or duplicate adapters', () => {
  assert.throws(() => createPlatformRegistry([fixtureAdapter, fixtureAdapter]), /registered twice/);
  const broken: PlatformAdapter = {
    ...fixtureAdapter,
    descriptor: { id: 'Bad Id', name: '', origins: ['http://insecure.test'], capabilities: ['playback', 'playback'] },
  };
  assert.throws(() => createPlatformRegistry([broken]), /invalid id.*empty name.*invalid origin.*duplicate capability/);
});

test('the contract reports an adapter that leaks outside its platform', () => {
  const leaky: PlatformAdapter = {
    ...fixtureAdapter,
    matches: () => true,
    publicationURL: id => `https://elsewhere.invalid/${id}`,
    media: { ...fixtureAdapter.media, video: value => (typeof value === 'string' ? value : '') },
  };
  const problems = adapterContractProblems(leaky, { publication: 'abc', handle: 'someone' });
  assert.ok(problems.some(problem => problem.includes('publicationURL leaves the platform')));
  assert.ok(problems.some(problem => problem.includes('matches() accepts')));
  assert.ok(problems.some(problem => problem.includes('plain HTTP')));
  assert.ok(problems.some(problem => problem.includes('lookalike')));
});

test('media policies only accept HTTPS URLs on their exact hosts', () => {
  const policy = createMediaPolicy({ videoHosts: ['cdn.example.test'], imageHosts: ['img.example.test'], videoPath: /\.mp4$/ });
  assert.equal(policy.video('https://cdn.example.test/a/clip.mp4?x=1'), 'https://cdn.example.test/a/clip.mp4?x=1');
  for (const rejected of [
    'https://cdn.example.test/a/clip.m3u8',
    'http://cdn.example.test/clip.mp4',
    'https://cdn.example.test:8443/clip.mp4',
    'https://user@cdn.example.test/clip.mp4',
    'https://evil.test/clip.mp4',
    'javascript:alert(1)',
    42,
  ]) {
    assert.equal(policy.video(rejected), '', String(rejected));
  }
  assert.equal(policy.image('https://img.example.test/a.png'), 'https://img.example.test/a.png');
  assert.equal(policy.image('https://cdn.example.test/a.png'), '');
  assert.throws(() => createMediaPolicy({ videoHosts: ['*.example.test'], imageHosts: [] }), /Invalid media host/);
});

test('content keys are scoped by platform and parsed strictly', () => {
  assert.equal(contentKey({ platform: 'x', id: '123' }), 'x:123');
  assert.deepEqual(parseContentKey('example:abc-1'), { platform: 'example', id: 'abc-1' });
  for (const invalid of ['123', ':123', 'X:123', 'x:', 'x:a b', 7]) assert.equal(parseContentKey(invalid), null, String(invalid));
});

test('capability lists from untrusted sources keep known values once', () => {
  assert.deepEqual(parseCapabilities(['comments', 'playback', 'teleport', 'playback', 3]), ['playback', 'comments']);
  assert.deepEqual(parseCapabilities('playback'), []);
});

test('platform errors carry their platform and code', () => {
  const error = new PlatformError('example', 'rate-limited');
  assert.ok(isPlatformError(error));
  assert.equal(error.code, 'rate-limited');
  assert.equal(error.platform, 'example');
});

/** Import specifiers of every TypeScript source below `folder`. */
function imports(folder: string): string[] {
  return readdirSync(folder, { recursive: true, encoding: 'utf8' })
    .filter(file => /\.tsx?$/.test(file))
    .flatMap(file =>
      [...readFileSync(path.join(folder, file), 'utf8').matchAll(/from\s+'([^']+)'/g)].map(match => match[1] ?? ''),
    );
}

test('the SDK and the media engine never depend on a platform adapter', () => {
  const root = path.resolve(import.meta.dirname, '../..');
  for (const folder of ['platform-sdk/src', 'core/src', 'protocol/src', 'storage/src', 'ui/src', 'i18n/src']) {
    const offending = imports(path.join(root, folder)).filter(specifier => specifier.startsWith('@scrollkit/adapter-'));
    assert.deepEqual(offending, [], `${folder} imports an adapter`);
  }
  const sdk = imports(path.join(root, 'platform-sdk/src')).filter(specifier => !specifier.startsWith('.'));
  assert.deepEqual(sdk, [], 'the SDK has no dependency at all');
});
