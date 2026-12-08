import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { Plugin } from 'vite';

const BRAND = path.resolve(import.meta.dirname, '../assets/brand');

/** Brand files served by the relay next to the pages, by public name. */
export const BRAND_FILES: Readonly<Record<string, { source: string; type: string }>> = {
  'favicon.svg': { source: 'icons/favicon.svg', type: 'image/svg+xml' },
  'favicon.ico': { source: 'icons/favicon.ico', type: 'image/x-icon' },
  // App icon for home-screen shortcuts.
  'icon.png': { source: 'icons/icon128.png', type: 'image/png' },
  'apple-touch-icon.png': { source: 'icons/icon256.png', type: 'image/png' },
  // Large icon of the web app manifest (Android home screen and splash).
  'icon-512.png': { source: 'icons/icon512.png', type: 'image/png' },
  'scrollkit-mark.svg': { source: 'logo/scrollkit-mark.svg', type: 'image/svg+xml' },
  'scrollkit-logo.svg': { source: 'logo/scrollkit-horizontal-dark.svg', type: 'image/svg+xml' },
};

/**
 * Emits the official favicon and logo files with the page build, and serves them from `assets/brand/` in
 * the dev server. Nothing is regenerated: the files are copied byte for byte.
 */
export function brandAssets(): Plugin {
  return {
    name: 'scrollkit-brand-assets',
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const name = request.url?.split('?')[0]?.slice(1) ?? '';
        const file = Object.hasOwn(BRAND_FILES, name) ? BRAND_FILES[name] : undefined;
        if (!file) return next();
        response.setHeader('content-type', file.type);
        response.end(readFileSync(path.join(BRAND, file.source)));
      });
    },
    generateBundle() {
      for (const [fileName, { source }] of Object.entries(BRAND_FILES)) {
        this.emitFile({ type: 'asset', fileName, source: readFileSync(path.join(BRAND, source)) });
      }
    },
  };
}
