/**
 * Third-party notices for the code bundled into ScrollKit builds. Each entry lists a package that ends up
 * in a shipped bundle; its license text is read from the installed package.
 */
import { readdir, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));

/** Where each bundled package is declared (pnpm resolves dependencies from their declaring package). */
const DECLARED = {
  react: 'apps/extension',
  'react-dom': 'apps/extension',
  scheduler: 'node_modules/.pnpm/node_modules',
  zod: 'packages/protocol',
  zustand: 'apps/remote',
  '@floating-ui/dom': 'packages/ui',
  '@floating-ui/core': 'node_modules/.pnpm/node_modules',
  '@floating-ui/utils': 'node_modules/.pnpm/node_modules',
  'lucide-static': 'packages/ui',
  'qrcode-generator': 'packages/ui',
};

/**
 * Packages that ship no license file. Their license is stated in their package.json and source header; the
 * standard text is reproduced here with the copyright line of that header.
 */
const LICENSE_FROM_HEADER = {
  'qrcode-generator': `MIT License

Copyright (c) 2009 Kazuhiko Arase

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated
documentation files (the "Software"), to deal in the Software without restriction, including without limitation the
rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit
persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the
Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE
WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR
COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

The word "QR Code" is a registered trademark of DENSO WAVE INCORPORATED.`,
};

/** Packages bundled per artifact. */
export const BUNDLED = {
  extension: [
    'react',
    'react-dom',
    'scheduler',
    'zod',
    '@floating-ui/dom',
    '@floating-ui/core',
    '@floating-ui/utils',
    'lucide-static',
    'qrcode-generator',
  ],
  // The relay serves the phone remote and the screen pages (the screen module draws the pairing QR code).
  relay: ['zod', 'qrcode-generator'],
  remote: ['react', 'react-dom', 'scheduler', 'zod', 'zustand'],
};

async function packageDirectory(name) {
  const require = createRequire(path.join(root, DECLARED[name], 'package.json'));
  let manifest;
  try {
    manifest = require.resolve(`${name}/package.json`);
  } catch {
    // Some packages do not export package.json: walk up from the main entry.
    let directory = path.dirname(require.resolve(name));
    while (!(await readdir(directory)).includes('package.json')) directory = path.dirname(directory);
    return directory;
  }
  return path.dirname(manifest);
}

async function licenseText(directory) {
  const file = (await readdir(directory)).find(name => /^licen[cs]e(?:\.md|\.txt)?$/i.test(name));
  if (!file) throw new Error(`No license file in ${directory}`);
  return (await readFile(path.join(directory, file), 'utf8')).trim();
}

/** Builds the notice text for one artifact (`extension`, `relay` or `remote`), or all of them. */
export async function thirdPartyNotices(artifacts = Object.keys(BUNDLED)) {
  const seen = new Map();
  for (const artifact of artifacts) {
    for (const name of BUNDLED[artifact]) {
      if (seen.has(name)) continue;
      const directory = await packageDirectory(name);
      const { version } = JSON.parse(await readFile(path.join(directory, 'package.json'), 'utf8'));
      const text = LICENSE_FROM_HEADER[name] ?? (await licenseText(directory));
      seen.set(name, `${name}@${version}\n\n${text}`);
    }
  }
  return `${[...seen.values()].join('\n\n----------------\n\n')}\n`;
}
