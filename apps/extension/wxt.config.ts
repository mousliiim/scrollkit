import { copyFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { defineConfig } from 'wxt';
import { thirdPartyNotices } from '../../tools/licenses.mjs';

const e2e = process.env.SCROLLKIT_E2E === '1';
/** Runtime icons are taken from the brand folder at build time (single source, exact pixel sizes). */
const ICON_SIZES = [16, 32, 48, 128] as const;
const brandIcons = path.resolve(import.meta.dirname, '../../assets/brand/icons');

// https://wxt.dev/api/config.html
export default defineConfig({
  srcDir: 'src',
  outDir: 'dist',
  // End-to-end builds go to their own folder so they are never packaged by mistake.
  ...(e2e && { outDirTemplate: 'chrome-mv3-e2e' }),
  modules: ['@wxt-dev/module-react'],
  // Explicit imports only. Auto-imports rewrote identifiers inside the shared packages (e.g. a `storage`
  // parameter). WXT 0.21.5 forwards `imports: false` as `disabled`, which the unimport Vite plugin
  // ignores, so injection is turned off with `autoImport: false` instead.
  imports: { autoImport: false },
  // `pnpm dev:extension` rebuilds and reloads; load dist/chrome-mv3-dev in your own Chrome profile.
  webExt: { disabled: true },
  manifest: {
    name: 'ScrollKit',
    description: '__MSG_extensionDescription__',
    default_locale: 'en',
    minimum_chrome_version: '121',
    permissions: ['activeTab', 'storage'],
    // The local relay is optional: the popup requests this permission when the phone remote is enabled.
    // End-to-end tests build with the permission granted because a test cannot accept Chrome's prompt.
    ...(e2e ? { host_permissions: ['http://127.0.0.1/*'] } : { optional_host_permissions: ['http://127.0.0.1/*'] }),
    icons: {
      16: 'icons/icon16.png',
      32: 'icons/icon32.png',
      48: 'icons/icon48.png',
      128: 'icons/icon128.png',
    },
    action: {
      default_icon: { 16: 'icons/icon16.png', 32: 'icons/icon32.png' },
    },
  },
  hooks: {
    // WXT derives the toolbar title from the popup's <title>; the localized title comes from the locales.
    'build:manifestGenerated': (_wxt, manifest) => {
      if (manifest.action) manifest.action.default_title = '__MSG_actionTitle__';
    },
    'build:publicAssets': (_wxt, files) => {
      for (const size of ICON_SIZES) {
        files.push({ absoluteSrc: path.join(brandIcons, `icon${size}.png`), relativeDest: `icons/icon${size}.png` });
      }
    },
    'build:done': async wxt => {
      for (const file of ['LICENSE', 'COPYRIGHT']) {
        await copyFile(path.resolve(wxt.config.root, '../..', file), path.join(wxt.config.outDir, file));
      }
      await writeFile(path.join(wxt.config.outDir, 'THIRD_PARTY_LICENSES.txt'), await thirdPartyNotices(['extension']));
    },
  },
  vite: () => ({
    build: {
      // Same baseline as `minimum_chrome_version`.
      target: 'chrome121',
    },
  }),
});
