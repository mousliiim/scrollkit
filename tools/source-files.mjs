import { readdirSync } from 'node:fs';
import path from 'node:path';

const directories = ['.github', 'apps', 'assets', 'docs', 'packages', 'packaging', 'remote', 'tests', 'tools'];
const excluded = new Set(['node_modules', 'dist', 'test-results', 'playwright-report', 'coverage']);
const rootFiles = [
  '.editorconfig',
  '.gitattributes',
  '.gitignore',
  'AGENTS.md',
  'CONTRIBUTING.md',
  'COPYRIGHT',
  'LICENSE',
  'PRIVACY.md',
  'README.fr.md',
  'README.md',
  'SECURITY.md',
  'biome.json',
  'package.json',
  'playwright.config.ts',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  'tsconfig.base.json',
  'vitest.config.ts',
];

/** Source, build scripts and assets, without local state or generated output. Works in an extracted source ZIP. */
export function sourceFiles(root) {
  function filesIn(directory) {
    return readdirSync(path.join(root, directory), { withFileTypes: true }).flatMap(entry => {
      if (entry.name.startsWith('.') || excluded.has(entry.name) || entry.name.endsWith('.tsbuildinfo')) return [];
      if (directory === 'tests/e2e' && entry.name.endsWith('-snapshots')) return [];
      const relative = path.posix.join(directory, entry.name);
      if (entry.isDirectory()) return filesIn(relative);
      return entry.isFile() ? [relative] : [];
    });
  }

  return [...rootFiles, ...directories.flatMap(filesIn)].sort();
}
