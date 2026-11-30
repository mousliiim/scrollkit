/**
 * Release archives (run after `pnpm build`):
 * - dist/scrollkit-<version>.zip: the extension alone (Chrome Web Store, "Load unpacked").
 * - downloads/ScrollKit.zip: portable download with the Chrome extension at the root, alongside the installer,
 *   launchers, `setup/` and `remote/` (`node remote/server.mjs --lan`). No pnpm or node_modules needed.
 * Requires the `zip` command.
 */
import { spawnSync } from 'node:child_process';
import { chmod, cp, mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sourceFiles } from './source-files.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const packaging = path.join(root, 'packaging');
/** Files at the top of the portable folder: what a person double-clicks or reads first. */
const TOP_LEVEL = [
  'READ ME FIRST.txt',
  'Install ScrollKit (Windows).cmd',
  'Start ScrollKit Remote (Windows).cmd',
  'Start ScrollKit Remote (Mac, Linux).command',
];
const extension = path.join(root, 'apps/extension/dist/chrome-mv3');
const relay = path.join(root, 'apps/relay/dist');
const manifest = JSON.parse(await readFile(path.join(extension, 'manifest.json'), 'utf8'));

function zip(directory, archive, entries = ['.']) {
  const result = spawnSync('zip', ['-q', '-r', '-X', archive, ...entries], { cwd: directory, stdio: 'inherit' });
  if (result.error || result.status !== 0) throw result.error ?? new Error('Couldn’t create the release archive.');
}

const temporary = await mkdtemp(path.join(os.tmpdir(), 'scrollkit-'));
try {
  const source = path.join(temporary, 'source.zip');
  zip(root, source, sourceFiles(root));

  // Keep the extension at the root so the folder created by Extract All loads in Chrome.
  const portable = path.join(temporary, 'portable');
  await cp(extension, portable, { recursive: true });
  await cp(relay, path.join(portable, 'remote'), { recursive: true });
  for (const file of TOP_LEVEL) await cp(path.join(packaging, file), path.join(portable, file));
  await chmod(path.join(portable, 'Start ScrollKit Remote (Mac, Linux).command'), 0o755);
  await cp(path.join(packaging, 'setup'), path.join(portable, 'setup'), { recursive: true });
  await cp(path.join(root, 'packages/ui/src/tokens.css'), path.join(portable, 'setup', 'tokens.css'));
  await cp(
    path.join(root, 'assets/brand/logo/scrollkit-horizontal-dark.svg'),
    path.join(portable, 'setup', 'scrollkit-logo.svg'),
  );
  await cp(path.join(root, 'assets/brand/icons/favicon.svg'), path.join(portable, 'setup', 'favicon.svg'));
  await cp(
    path.join(root, 'assets/screenshots/desktop/x-integration.png'),
    path.join(portable, 'setup/images/x-integration.png'),
  );
  await cp(source, path.join(portable, 'remote/public/source.zip'));

  const versioned = path.join(temporary, `scrollkit-${manifest.version}.zip`);
  const standalone = path.join(temporary, 'extension');
  await cp(extension, standalone, { recursive: true });
  await cp(source, path.join(standalone, 'source.zip'));
  zip(standalone, versioned);
  const download = path.join(temporary, 'ScrollKit.zip');
  const otherEntries = (await readdir(portable)).filter(entry => !TOP_LEVEL.includes(entry)).sort();
  zip(portable, download, [...TOP_LEVEL, ...otherEntries]);

  await mkdir(path.join(root, 'dist'), { recursive: true });
  await mkdir(path.join(root, 'downloads'), { recursive: true });
  await cp(versioned, path.join(root, 'dist', path.basename(versioned)));
  await cp(download, path.join(root, 'downloads', 'ScrollKit.zip'));
  console.log(`dist/${path.basename(versioned)}\ndownloads/ScrollKit.zip`);
} finally {
  await rm(temporary, { recursive: true, force: true });
}
