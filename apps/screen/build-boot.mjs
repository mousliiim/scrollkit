/**
 * Builds `dist/screen-boot.js`, the classic ES5 bootstrap for TV and console browsers.
 * esbuild refuses syntax it cannot express in ES5, so a modern construct in boot.ts fails the build.
 */
import { build } from 'esbuild';

await build({
  absWorkingDir: new URL('.', import.meta.url).pathname,
  entryPoints: ['src/boot.ts'],
  outfile: 'dist/screen-boot.js',
  bundle: true,
  format: 'iife',
  target: 'es5',
  minify: true,
  legalComments: 'none',
  logLevel: 'warning',
});
