/**
 * Verifies the build output and the release archives (run after `pnpm build`, and after `pnpm package`
 * for the archive checks). Fails with a list of problems; prints a short report otherwise.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { transformSync } from 'esbuild';
import { sourceFiles } from './source-files.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const extension = path.join(root, 'apps/extension/dist/chrome-mv3');
const relay = path.join(root, 'apps/relay/dist');
const version = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')).version;
const problems = [];
const check = (condition, message) => {
  if (!condition) problems.push(message);
};
const sha = data => createHash('sha256').update(data).digest('hex');
const legalFiles = ['LICENSE', 'COPYRIGHT'];
const legalHashes = Object.fromEntries(legalFiles.map(file => [file, sha(readFileSync(path.join(root, file)))]));
check(
  legalHashes.LICENSE === '0d96a4ff68ad6d4b6f1f30f713b18d5184912ba8dd389f86aa7710db079abcb0',
  'LICENSE must match the official GNU AGPLv3 text',
);
for (const build of [extension, relay]) {
  for (const file of legalFiles) {
    const actual = path.join(build, file);
    check(
      existsSync(actual) && sha(readFileSync(actual)) === legalHashes[file],
      `${path.relative(root, actual)} differs from ${file}`,
    );
  }
}

// Extension build.
const manifest = JSON.parse(readFileSync(path.join(extension, 'manifest.json'), 'utf8'));
check(manifest.manifest_version === 3, 'manifest_version must be 3');
check(manifest.name === 'ScrollKit', 'extension name must stay ScrollKit');
check(manifest.version === version, `manifest version ${manifest.version} ≠ package version ${version}`);
check(manifest.default_locale === 'en', 'default_locale must be en');
check(!manifest.host_permissions, 'release builds must not request host permissions (the relay permission is optional)');
check(JSON.stringify(manifest.optional_host_permissions) === '["http://127.0.0.1/*"]', 'optional relay permission changed');
check(JSON.stringify(manifest.permissions) === '["activeTab","storage"]', 'permissions changed');
const scripts = manifest.content_scripts ?? [];
const observer = scripts.find(script => script.js?.some(file => file.includes('observe')));
check(
  observer?.world === 'MAIN' && observer.run_at === 'document_start',
  'observer must run in the MAIN world at document_start',
);
check(
  scripts.some(script => script !== observer && script.run_at === 'document_start' && !script.world),
  'content script must run in the ISOLATED world at document_start',
);
const referenced = [
  manifest.background?.service_worker,
  manifest.action?.default_popup,
  ...Object.values(manifest.icons ?? {}),
  ...Object.values(manifest.action?.default_icon ?? {}),
  ...scripts.flatMap(script => script.js ?? []),
  '_locales/en/messages.json',
  '_locales/fr/messages.json',
  'LICENSE',
  'THIRD_PARTY_LICENSES.txt',
];
for (const file of referenced) check(file && existsSync(path.join(extension, file)), `missing extension file: ${file}`);
for (const locale of ['en', 'fr']) {
  const messages = JSON.parse(readFileSync(path.join(extension, `_locales/${locale}/messages.json`), 'utf8'));
  check(Boolean(messages.extensionDescription?.message), `missing extensionDescription in ${locale}`);
  check((messages.extensionDescription?.message ?? '').length <= 132, `extensionDescription in ${locale} exceeds 132 characters`);
  check(Boolean(messages.actionTitle?.message), `missing actionTitle in ${locale}`);
}

// Icons: the official exports, byte for byte, at their exact pixel size (PNG IHDR width/height).
const brand = path.join(root, 'assets/brand');
const pngSize = data =>
  data.length > 24 && data.toString('ascii', 12, 16) === 'IHDR' ? [data.readUInt32BE(16), data.readUInt32BE(20)] : [];
for (const size of [16, 32, 48, 128]) {
  const file = path.join(extension, `icons/icon${size}.png`);
  if (!existsSync(file)) continue;
  const data = readFileSync(file);
  check(pngSize(data).join('x') === `${size}x${size}`, `icons/icon${size}.png is not ${size}×${size}`);
  check(
    sha(data) === sha(readFileSync(path.join(brand, `icons/icon${size}.png`))),
    `icons/icon${size}.png differs from assets/brand`,
  );
  check(manifest.icons?.[size] === `icons/icon${size}.png`, `manifest icons.${size} must be icons/icon${size}.png`);
}
for (const size of [16, 32])
  check(manifest.action?.default_icon?.[size] === `icons/icon${size}.png`, `action.default_icon.${size} changed`);
check(manifest.action?.default_title === '__MSG_actionTitle__', 'the toolbar title must come from the locales');

// No marketing artwork or absolute checkout path in shipped files.
const files = (directory, base = directory) =>
  readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const full = path.join(directory, entry.name);
    return entry.isDirectory() ? files(full, base) : [path.relative(base, full)];
  });
const extensionFiles = files(extension);
for (const file of extensionFiles) {
  check(
    !/banner|social|preview|brand-identity|readme-|references/i.test(file),
    `marketing asset shipped in the extension: ${file}`,
  );
  if (/\.(js|html|css|json)$/.test(file)) {
    const text = readFileSync(path.join(extension, file), 'utf8');
    check(!text.includes(root), `${file} contains an absolute path of this checkout`);
  }
}
const popup = readFileSync(path.join(extension, 'popup.html'), 'utf8');
check(!/<script[^>]+src="https?:/i.test(popup), 'the popup must not load remote scripts');
const notices = readFileSync(path.join(extension, 'THIRD_PARTY_LICENSES.txt'), 'utf8');
for (const name of ['react@', 'zod@', '@floating-ui/dom@', 'lucide-static@'])
  check(notices.includes(name), `notice missing for ${name}`);

// Every top-level entry of the build must be copied by the Windows installer.
const installer = readFileSync(path.join(root, 'packaging/setup/install-windows.ps1'), 'utf8');
const installed =
  installer
    .match(/\$entries = @\(([^)]*)\)/)?.[1]
    ?.match(/'([^']+)'/g)
    ?.map(entry => entry.slice(1, -1)) ?? [];
for (const entry of readdirSync(extension)) check(installed.includes(entry), `install-windows.ps1 does not copy ${entry}`);

// Relay and pages.
for (const file of [
  'server.mjs',
  'windows-lan.ps1',
  'public/index.html',
  'public/remote.js',
  'public/remote.css',
  'public/screen.html',
  'public/screen.js',
  'public/screen.css',
  'public/screen-boot.js',
  'public/icon.png',
  'public/favicon.svg',
  'public/favicon.ico',
  'public/apple-touch-icon.png',
  'public/icon-512.png',
  'public/manifest.webmanifest',
  'public/scrollkit-mark.svg',
  'public/scrollkit-logo.svg',
  'THIRD_PARTY_LICENSES.txt',
  'start-remote.ps1',
  'start-remote.sh',
]) {
  check(existsSync(path.join(relay, file)), `missing relay file: ${file}`);
}
for (const [shipped, source] of [
  ['public/favicon.svg', 'icons/favicon.svg'],
  ['public/favicon.ico', 'icons/favicon.ico'],
  ['public/scrollkit-mark.svg', 'logo/scrollkit-mark.svg'],
  ['public/icon-512.png', 'icons/icon512.png'],
]) {
  const file = path.join(relay, shipped);
  if (existsSync(file))
    check(sha(readFileSync(file)) === sha(readFileSync(path.join(brand, source))), `${shipped} differs from assets/brand`);
}
for (const page of ['public/index.html', 'public/screen.html']) {
  const html = readFileSync(path.join(relay, page), 'utf8');
  check(html.includes('href="/favicon.svg"'), `${page} must declare the favicon`);
  check(!/(src|href)="https?:/i.test(html), `${page} must not load remote resources`);
}
const server = readFileSync(path.join(relay, 'server.mjs'), 'utf8');
check(!/from\s+["'](?!node:)[^."'][^"']*["']/.test(server), 'the relay bundle must only import node: built-ins');
const boot = readFileSync(path.join(relay, 'public/screen-boot.js'), 'utf8');
try {
  transformSync(boot, { target: 'es5', loader: 'js' });
} catch (error) {
  problems.push(`screen-boot.js is not ES5: ${error.message.split('\n')[0]}`);
}
check(
  readFileSync(path.join(relay, 'public/screen.html'), 'utf8').includes('src="/screen-boot.js"'),
  'screen page must load the ES5 bootstrap',
);

// Release archives (optional: present after `pnpm package`).
const archive = path.join(root, 'downloads/ScrollKit.zip');
const versioned = path.join(root, `dist/scrollkit-${version}.zip`);
const requireArchives = process.argv.includes('--archives');
function unzip(flags, file, ...entries) {
  const result = spawnSync('unzip', [flags, file, ...entries], { maxBuffer: 1 << 26 });
  if (result.error || result.status !== 0) throw result.error ?? new Error(result.stderr.toString().trim());
  return result.stdout;
}
let archives = 'not built (run pnpm package)';
if (
  requireArchives ||
  (existsSync(archive) &&
    existsSync(versioned) &&
    statSync(archive).mtimeMs >= statSync(path.join(extension, 'manifest.json')).mtimeMs)
) {
  const list = new Set(unzip('-Z1', archive).toString().split('\n'));
  for (const entry of [
    'READ ME FIRST.txt',
    'Install ScrollKit (Windows).cmd',
    'Start ScrollKit Remote (Windows).cmd',
    'Start ScrollKit Remote (Mac, Linux).command',
    'remote/server.mjs',
    'remote/windows-lan.ps1',
    'remote/start-remote.ps1',
    'remote/start-remote.sh',
    'remote/public/screen.html',
    'remote/public/screen-boot.js',
    'remote/public/favicon.svg',
    'remote/THIRD_PARTY_LICENSES.txt',
    'setup/scrollkit-logo.svg',
    'setup/favicon.svg',
    'setup/tokens.css',
    'setup/images/x-integration.png',
    ...files(path.join(root, 'packaging/setup')).map(file => `setup/${file}`),
  ]) {
    check(list.has(entry), `portable ZIP is missing ${entry}`);
  }
  check(![...list].some(entry => entry.startsWith('extension/')), 'portable ZIP must load from its root');
  const zipped = name => unzip('-p', archive, name);
  for (const file of legalFiles) {
    check(sha(zipped(`remote/${file}`)) === legalHashes[file], `portable ZIP remote/${file} differs from ${file}`);
  }
  for (const [file, label] of [
    [archive, 'portable ZIP'],
    [versioned, 'extension ZIP'],
  ]) {
    const entries = file === archive ? list : new Set(unzip('-Z1', file).toString().split('\n'));
    for (const entry of extensionFiles) {
      check(entries.has(entry), `${label} is missing ${entry} at its original path`);
      if (entries.has(entry)) {
        const expected = readFileSync(path.join(extension, entry));
        check(unzip('-p', file, entry).equals(expected), `${label} ${entry} differs from the extension build`);
      }
    }
  }
  check(
    sha(zipped('remote/THIRD_PARTY_LICENSES.txt')) === sha(readFileSync(path.join(relay, 'THIRD_PARTY_LICENSES.txt'))),
    'portable ZIP relay third-party notices are stale',
  );

  const source = unzip('-p', versioned, 'source.zip');
  check(sha(zipped('remote/public/source.zip')) === sha(source), 'release archives contain different source ZIPs');
  const temporary = mkdtempSync(path.join(os.tmpdir(), 'scrollkit-verify-'));
  try {
    const sourceZip = path.join(temporary, 'source.zip');
    writeFileSync(sourceZip, source);
    const entries = unzip('-Z1', sourceZip).toString().trimEnd().split('\n').sort();
    const expected = sourceFiles(root);
    const complete = JSON.stringify(entries) === JSON.stringify(expected);
    check(complete, 'source ZIP file list differs from the build sources');
    if (complete) {
      const extracted = path.join(temporary, 'source');
      unzip('-qq', sourceZip, '-d', extracted);
      for (const file of expected) {
        check(
          sha(readFileSync(path.join(extracted, file))) === sha(readFileSync(path.join(root, file))),
          `source ZIP ${file} is stale`,
        );
      }
    }
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }

  check(sha(zipped('remote/server.mjs')) === sha(readFileSync(path.join(relay, 'server.mjs'))), 'portable ZIP relay is stale');
  archives = `${path.relative(root, archive)} (${statSync(archive).size} B), ${path.relative(root, versioned)} (${statSync(versioned).size} B)`;
} else if (existsSync(archive)) {
  archives = 'older than the current build (run pnpm package)';
}

if (problems.length) {
  console.error(`Artifact verification failed:\n- ${problems.join('\n- ')}`);
  process.exit(1);
}
console.log(
  `Artifacts OK · ScrollKit ${version} · extension ${path.relative(root, extension)} · relay ${path.relative(root, relay)} · archives: ${archives}`,
);
