import type { ProxyOptions } from 'vite';

/**
 * Dev-server proxy to a local relay on port 4781 (`pnpm dev:relay`). The relay only accepts its own
 * Host and Origin, so the proxy presents requests as same-origin ones.
 */
export function relayProxy(): Record<string, ProxyOptions> {
  return {
    '/api': {
      target: 'http://127.0.0.1:4781',
      changeOrigin: true,
      configure(proxy) {
        proxy.on('proxyReq', request => {
          if (request.getHeader('origin')) request.setHeader('origin', 'http://127.0.0.1:4781');
        });
      },
    },
  };
}
