/** Static pages served by the relay: the phone remote (`/`) and the external screen (`/screen`). */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
};

/** Routes kept stable for bookmarks on phones, TVs and consoles. */
const ALIASES: Record<string, string> = {
  '/': '/index.html',
  '/screen': '/screen.html',
  '/screen/': '/screen.html',
};

export interface Asset {
  data: Buffer;
  type: string;
}

export type AssetTable = ReadonlyMap<string, Asset>;
export const SOURCE_ARCHIVE_ROUTE = '/source.zip';

/** Loads every servable file below `directory` in memory (the pages are small and change only on update). */
export function loadAssets(directory: string): AssetTable {
  const assets = new Map<string, Asset>();
  if (!existsSync(directory)) return assets;
  const visit = (folder: string, depth: number) => {
    for (const name of readdirSync(folder)) {
      const file = path.join(folder, name);
      if (statSync(file).isDirectory()) {
        if (depth < 2) visit(file, depth + 1);
        continue;
      }
      const route = `/${path.relative(directory, file).split(path.sep).join('/')}`;
      const type = route === SOURCE_ARCHIVE_ROUTE ? 'application/zip' : TYPES[path.extname(name).toLowerCase()];
      if (!type) continue;
      assets.set(route, { data: readFileSync(file), type });
    }
  };
  visit(directory, 0);
  for (const [alias, target] of Object.entries(ALIASES)) {
    const asset = assets.get(target);
    if (asset) assets.set(alias, asset);
  }
  return assets;
}

export const isScreenPage = (pathname: string) =>
  pathname === '/screen' || pathname === '/screen/' || pathname === '/screen.html';

/**
 * Content Security Policy of relay pages. The screen plays media from the relay only (opaque media ids); the screen
 * and the phone remote may load images from X's image CDN (thumbnails and avatars, validated before they reach the
 * page).
 */
export function contentSecurityPolicy(pathname: string): string {
  const display = isScreenPage(pathname);
  return [
    "default-src 'self'",
    "frame-ancestors 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    `media-src ${display ? "'self'" : "'none'"}`,
    "img-src 'self' https://pbs.twimg.com",
  ].join('; ');
}
