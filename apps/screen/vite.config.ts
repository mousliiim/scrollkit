import { defineConfig } from 'vite';
import { brandAssets } from '../../tools/vite-brand-assets';
import { relayProxy } from '../../tools/vite-relay-proxy';

// The relay serves these files at stable URLs (`/screen`, `/screen.js`, `/screen.css`, `/screen-boot.js`)
// that TV browsers and bookmarks already use, so the build emits fixed names without hashes.
export default defineConfig({
  base: '/',
  plugins: [brandAssets()],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    // Broader than the defaults: the module also runs on older smart-TV browsers with ES2017 support.
    target: 'es2017',
    cssTarget: 'chrome61',
    modulePreload: false,
    rolldownOptions: {
      input: 'screen.html',
      output: {
        entryFileNames: 'screen.js',
        chunkFileNames: 'screen-[name].js',
        assetFileNames: 'screen[extname]',
      },
    },
  },
  server: { proxy: relayProxy() },
});
