import type { IncomingMessage, ServerResponse } from 'node:http';

export const BASE_HEADERS = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
} as const;

export function reply(response: ServerResponse, status: number, data: unknown, headers: Record<string, string> = {}): void {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', ...BASE_HEADERS, ...headers });
  response.end(JSON.stringify(data));
}

/** Value of a 48-hex-character session cookie, if present. */
export function cookie(request: IncomingMessage, name: string): string | undefined {
  return request.headers.cookie?.match(new RegExp(`(?:^|;\\s*)${name}=([a-f0-9]{48})(?:;|$)`))?.[1];
}

/**
 * Reads a JSON body of at most `limit` characters. Requires `Content-Type: application/json`, which a
 * cross-site form cannot send without a CORS preflight the relay never answers (CSRF protection).
 */
export function readJSON(request: IncomingMessage, limit = 3000): Promise<unknown> {
  if (request.headers['content-type']?.split(';')[0] !== 'application/json') return Promise.resolve(null);
  return new Promise(resolve => {
    let data = '';
    let tooLarge = false;
    request.setEncoding('utf8');
    request.on('data', (chunk: string) => {
      if (tooLarge) return;
      data += chunk;
      if (data.length > limit) {
        tooLarge = true;
        resolve(null);
      }
    });
    request.on('end', () => {
      if (tooLarge) return;
      try {
        resolve(JSON.parse(data));
      } catch {
        resolve(null);
      }
    });
    request.on('error', () => resolve(null));
  });
}
