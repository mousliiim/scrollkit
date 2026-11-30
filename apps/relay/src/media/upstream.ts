/**
 * Guarded upstream fetch. The relay fetches media for receivers, so it must never become a way to reach the
 * computer itself, the local network or internal services (SSRF):
 *
 * - only `https:` on the default port; callers have already applied the platform's exact host allowlist;
 * - DNS answers are filtered in the socket's own `lookup`: the connection can only use an address that was
 *   validated, so there is no window between the check and the connection (no TOCTOU, no DNS rebinding);
 * - the connected peer address is checked again before the response is used;
 * - redirects are never followed (a 3xx is returned as is and treated as an error by callers);
 * - TLS validation stays on (Node's defaults); no cookie, no credential, no Authorization header is ever sent.
 *
 * The result is a WHATWG `Response` so tests and benchmarks can inject a plain `fetch`-like function instead.
 */
import dns, { type LookupAddress } from 'node:dns';
import https from 'node:https';
import type { LookupFunction } from 'node:net';
import { Readable } from 'node:stream';
import { isPublicAddress } from './address';

export type FetchMedia = (url: string, init: RequestInit) => Promise<Response>;

export class UpstreamRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UpstreamRefused';
  }
}

type LookupCallback = (error: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void;

/** A `lookup` that only returns public addresses. Exported for tests. */
export function guardedLookup(resolve: typeof dns.lookup = dns.lookup): LookupFunction {
  return ((hostname: string, options: dns.LookupOptions, callback: LookupCallback) => {
    resolve(hostname, { all: true, family: options.family ?? 0 }, (error, addresses) => {
      if (error) return callback(error, '');
      const allowed = (addresses as LookupAddress[]).filter(entry => isPublicAddress(entry.address));
      const [first] = allowed;
      if (!first) {
        const refused: NodeJS.ErrnoException = new UpstreamRefused(`${hostname} does not resolve to a public address`);
        refused.code = 'ENOTPUBLIC';
        return callback(refused, '');
      }
      if (options.all) return callback(null, allowed);
      callback(null, first.address, first.family);
    });
  }) as LookupFunction;
}

const NULL_BODY = new Set([101, 204, 205, 304]);
const FORWARDED_REQUEST_HEADERS = ['range', 'if-range'];

export interface GuardedFetchOptions {
  /** Connection and idle timeout of a socket, in milliseconds. */
  timeoutMs?: number;
  /** Open connections per host (kept alive and reused between ranges of the same videos). */
  maxSockets?: number;
  lookup?: LookupFunction;
}

/** Creates the relay's upstream `fetch`. One keep-alive agent: consecutive ranges reuse TLS connections. */
export function createGuardedFetch({ timeoutMs = 15000, maxSockets = 8, lookup }: GuardedFetchOptions = {}): FetchMedia & {
  close(): void;
} {
  const agent = new https.Agent({
    keepAlive: true,
    maxSockets,
    maxFreeSockets: 4,
    timeout: timeoutMs,
    lookup: lookup ?? guardedLookup(),
  });
  const fetchMedia = (url: string, init: RequestInit): Promise<Response> =>
    new Promise((resolve, reject) => {
      let target: URL;
      try {
        target = new URL(url);
      } catch {
        return reject(new UpstreamRefused('invalid URL'));
      }
      if (target.protocol !== 'https:' || (target.port && target.port !== '443') || target.username || target.password) {
        return reject(new UpstreamRefused('only https on the default port is allowed'));
      }
      const incoming = new Headers(init.headers);
      const headers: Record<string, string> = { accept: '*/*', 'accept-encoding': 'identity', 'user-agent': 'ScrollKit-Relay' };
      for (const name of FORWARDED_REQUEST_HEADERS) {
        const value = incoming.get(name);
        if (value) headers[name] = value;
      }
      const request = https.request(
        target,
        { method: init.method === 'HEAD' ? 'HEAD' : 'GET', headers, agent, timeout: timeoutMs, signal: init.signal ?? undefined },
        response => {
          // Defense in depth: the lookup only returns public addresses, but check what the socket really reached.
          if (!isPublicAddress(response.socket.remoteAddress?.replace(/^::ffff:(?=\d)/, ''))) {
            response.destroy();
            return reject(new UpstreamRefused('connected to a non-public address'));
          }
          const responseHeaders = new Headers();
          for (const [name, value] of Object.entries(response.headers)) {
            if (value === undefined || name === 'set-cookie') continue;
            responseHeaders.set(name, Array.isArray(value) ? value.join(', ') : value);
          }
          const status = response.statusCode ?? 502;
          const body =
            init.method === 'HEAD' || NULL_BODY.has(status)
              ? null
              : (Readable.toWeb(response) as unknown as ReadableStream<Uint8Array>);
          if (!body) response.resume();
          resolve(new Response(body, { status: status < 200 || status > 599 ? 502 : status, headers: responseHeaders }));
        },
      );
      request.on('timeout', () => request.destroy(new Error('upstream timeout')));
      request.on('error', reject);
      request.end();
    });
  return Object.assign(fetchMedia, { close: () => agent.destroy() });
}
