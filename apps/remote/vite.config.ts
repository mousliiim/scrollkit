import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { brandAssets } from '../../tools/vite-brand-assets';
import { relayProxy } from '../../tools/vite-relay-proxy';

// Served by the relay at `/` with stable asset names (`/remote.js`, `/remote.css`).
export default defineConfig({
  base: '/',
  plugins: [react(), brandAssets()],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    // Phones: Safari 15+ (iOS 15) and Chrome 90+.
    target: ['es2020', 'safari15', 'chrome90'],
    modulePreload: false,
    rolldownOptions: {
      output: {
        entryFileNames: 'remote.js',
        chunkFileNames: 'remote-[name].js',
        assetFileNames: 'remote[extname]',
      },
    },
  },
  server: { proxy: relayProxy() },
});
