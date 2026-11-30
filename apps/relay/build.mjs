/**
 * Bundles the relay into a single dependency-free `dist/server.mjs` (Node ≥ 22) and assembles
 * `dist/public/` from the phone remote and external screen builds. The portable ZIP ships `dist/` as
 * `remote/`, so `node remote/server.mjs --lan` keeps working without `node_modules`.
 */

import { existsSync, readFileSync } from 'node:fs';
import { chmod, cp, mkdir, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build, context } from 'esbuild';
import { thirdPartyNotices } from '../../tools/licenses.mjs';

const root = fileURLToPath(new URL('.', import.meta.url));
const output = `${root}dist`;
const watch = process.argv.includes('--watch');
const { version } = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));

const options = {
  absWorkingDir: root,
  entryPoints: { server: 'src/cli.ts' },
  outdir: 'dist',
  outExtension: { '.js': '.mjs' },
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  minify: false,
  legalComments: 'eof',
  define: { __SCROLLKIT_VERSION__: JSON.stringify(version) },
  logLevel: 'info',
};

await rm(output, { recursive: true, force: true });
await mkdir(`${output}/public`, { recursive: true });
for (const file of ['LICENSE', 'COPYRIGHT']) await cp(new URL(`../../${file}`, import.meta.url), `${output}/${file}`);
await writeFile(`${output}/THIRD_PARTY_LICENSES.txt`, await thirdPartyNotices(['relay', 'remote']));
await cp(`${root}src/windows-lan.ps1`, `${output}/windows-lan.ps1`);
// Double-click launchers (Windows / macOS, Linux): they prepare Node.js when needed, then start this relay.
await cp(`${root}src/start-remote.ps1`, `${output}/start-remote.ps1`);
await cp(`${root}src/start-remote.sh`, `${output}/start-remote.sh`);
await chmod(`${output}/start-remote.sh`, 0o755);
for (const app of ['remote', 'screen']) {
  const built = `${root}../${app}/dist`;
  if (existsSync(built)) await cp(built, `${output}/public`, { recursive: true });
  else console.warn(`apps/${app} is not built: run \`pnpm build\` to serve its pages.`);
}

if (watch) {
  const ctx = await context(options);
  await ctx.watch();
} else {
  await build(options);
}
