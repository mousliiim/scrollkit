import http from 'node:http';
import { RELAY_INSTANCE_HEADER } from '@scrollkit/protocol';

/**
 * Another relay already answering on this computer (another window or WSL).
 * On Windows a WSL relay or a stale port forward can shadow a new relay even when `listen` succeeds.
 */
export function runningRelay(port: number): Promise<boolean> {
  return new Promise(resolve => {
    const request = http.get(
      { host: '127.0.0.1', port, path: '/api/status', agent: false, signal: AbortSignal.timeout(800) },
      response => {
        response.resume();
        const headers = response.headers;
        resolve(Boolean(headers[RELAY_INSTANCE_HEADER.toLowerCase()]));
      },
    );
    request.once('error', () => resolve(false));
  });
}
