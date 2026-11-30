/**
 * Media Delivery: `GET|HEAD /api/media/<media id>/<source id>` for authorized receivers.
 *
 * Implements single byte ranges (200, 206, 416, `Accept-Ranges`, `Content-Range`, `Content-Length`, `If-Range` with
 * an opaque ETag), streams from the block cache with a bounded read-ahead and honours backpressure: the next blocks
 * are only requested while the receiver keeps reading. Closing the connection stops everything this request asked
 * for (blocks shared with other requests keep going). Concurrency per receiver and overall is bounded.
 */
import { createHash } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Container } from '@scrollkit/platform-sdk';
import { MEDIA_TRACE_HEADER, type MediaTrace } from '@scrollkit/protocol/media-ticket';
import { type CachedSource, type MediaCache, MediaFetchError, type Priority } from './cache';
import { ifRangeMatches, parseRange, type RangeRequest, resolveRange } from './range';
import type { MediaRegistry, RegisteredMedia } from './registry';

export const MEDIA_ROUTE = /^\/api\/media\/([\w-]{8,48})\/([\w-]{1,48})$/;

const CONTENT_TYPES: Record<Container, string> = {
  mp4: 'video/mp4',
  webm: 'video/webm',
  mpegts: 'video/mp2t',
  unknown: 'video/mp4',
};
const ACCEPT: Record<Container, RegExp> = {
  mp4: /^(?:video\/mp4|video\/quicktime|application\/mp4|application\/octet-stream|binary\/octet-stream)\s*(?:;|$)/i,
  webm: /^(?:video\/webm|application\/octet-stream)\s*(?:;|$)/i,
  mpegts: /^(?:video\/mp2t|application\/octet-stream)\s*(?:;|$)/i,
  unknown: /^(?:video\/[\w.+-]+|application\/octet-stream)\s*(?:;|$)/i,
};

const ERROR_STATUS: Record<string, number> = {
  unavailable: 404,
  expired: 410,
  changed: 409,
  format: 502,
  network: 502,
  'too-large': 502,
  aborted: 499,
};

export interface DeliveryContext {
  registry: MediaRegistry;
  cache: MediaCache;
  /** The receiver making the request (from its session cookie), if any. */
  receiver(request: IncomingMessage): string | undefined;
  /** Extra response headers for a paired screen explicitly asking for a native media retry. */
  ticket?(): Record<string, string>;
  ticketPlayback?: boolean;
  trace?: MediaTrace;
  readTrace?(): string;
  /** Called with what was delivered, for throughput estimates and diagnostics. */
  delivered(receiverId: string, bytes: number, milliseconds: number, fromCache: boolean): void;
  track(media: RegisteredMedia, receiverId: string, response: ServerResponse): () => void;
  /** Current transfers of a receiver / of the relay. */
  transfers(receiverId?: string): number;
  maxPerReceiver?: number;
  maxTotal?: number;
  /** A transfer making no progress for this long is closed. */
  idleTimeoutMs?: number;
  /** Hard limit of one transfer. */
  maxDurationMs?: number;
  readAhead?: number;
}

function fail(response: ServerResponse, status: number, error: string, extra: Record<string, string> = {}): void {
  if (response.headersSent) {
    response.destroy();
    return;
  }
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...extra,
  });
  response.end(JSON.stringify({ error }));
}

const opaqueETag = (etag: string | undefined, sourceId: string) =>
  etag ? `"sk-${createHash('sha256').update(`${etag}\u0000${sourceId}`).digest('base64url').slice(0, 22)}"` : undefined;

function waitDrain(response: ServerResponse, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const done = () => {
      response.off('drain', done);
      signal.removeEventListener('abort', stop);
      resolve();
    };
    const stop = () => {
      response.off('drain', done);
      reject(new MediaFetchError('aborted', 'closed'));
    };
    response.once('drain', done);
    signal.addEventListener('abort', stop, { once: true });
  });
}

export async function serveMedia(
  request: IncomingMessage,
  response: ServerResponse,
  mediaId: string,
  sourceId: string,
  context: DeliveryContext,
): Promise<void> {
  const {
    registry,
    cache,
    maxPerReceiver = 4,
    maxTotal = 32,
    idleTimeoutMs = 20000,
    maxDurationMs = 30 * 60 * 1000,
    readAhead = 8,
  } = context;
  if (request.method !== 'GET' && request.method !== 'HEAD')
    return fail(response, 405, 'Method not allowed.', { Allow: 'GET, HEAD' });
  const receiver = context.receiver(request);
  if (!receiver) return fail(response, 401, 'Screen is not paired.');
  const resolved = registry.resolve(mediaId, sourceId, receiver);
  if (!('source' in resolved)) return fail(response, resolved.status, `Media ${resolved.reason}.`);
  if (context.readTrace) response.setHeader(MEDIA_TRACE_HEADER, context.readTrace());
  if (context.transfers(receiver) >= maxPerReceiver || context.transfers() >= maxTotal) {
    return fail(response, 429, 'Too many transfers.', { 'Retry-After': '1' });
  }
  const { media, source } = resolved;
  const controller = new AbortController();
  const untrack = context.track(media, receiver, response);
  const onClose = () => controller.abort();
  response.once('close', onClose);
  const started = Date.now();
  let lastProgress = started;
  const watchdog = setInterval(() => {
    const time = Date.now();
    if (time - lastProgress > idleTimeoutMs || time - started > maxDurationMs) {
      if (context.trace) context.trace.reason = 'relay-timeout';
      controller.abort();
      response.destroy();
    }
  }, 1000);
  watchdog.unref();
  let delivered = 0;
  let fromCache = true;
  try {
    const cached: CachedSource = cache.open(source.cacheKey, source.url, {
      cacheable: media.descriptor.restrictions.cache === 'session',
      acceptType: ACCEPT[source.variant.container],
    });
    const blockSize = cache.blockSize;
    const read = async (index: number, priority: Priority): Promise<Buffer> => {
      if (!cache.has(cached, index)) fromCache = false;
      try {
        return await cache.read(cached, index, priority, controller.signal);
      } catch (error) {
        // A shared fetch can be preempted by another reader's request; retry once if this request still wants it.
        if (error instanceof MediaFetchError && error.kind === 'aborted' && !controller.signal.aborted) {
          return cache.read(cached, index, priority, controller.signal);
        }
        throw error;
      }
    };

    let range: RangeRequest = parseRange(request.headers.range, cached.info.size);
    if (cached.info.size === undefined) {
      // Learn the size from the first block this request needs (a suffix range needs it before anything else).
      const first = range.kind === 'open' && range.suffix === undefined ? Math.floor(range.start / blockSize) : 0;
      const priority: Priority = first === 0 ? 0 : 1;
      await read(first, priority);
      if (cached.info.size === undefined) throw new MediaFetchError('network', 'Unknown media size.');
      range = range.kind === 'open' ? resolveRange(range, cached.info.size) : parseRange(request.headers.range, cached.info.size);
    }
    const size = cached.info.size;
    const etag = opaqueETag(cached.info.etag, source.id);
    if (
      range.kind === 'partial' &&
      !ifRangeMatches(String(request.headers['if-range'] ?? '') || undefined, etag, cached.info.lastModified)
    ) {
      range = { kind: 'full' };
    }
    const headers: Record<string, string> = {
      'Content-Type': CONTENT_TYPES[source.variant.container],
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...(context.ticketPlayback && {
        'Referrer-Policy': 'no-referrer',
        ...(source.variant.container === 'mp4' && { 'Content-Disposition': 'inline; filename="video.mp4"' }),
      }),
      ...(etag && { ETag: etag }),
      ...(cached.info.lastModified && { 'Last-Modified': cached.info.lastModified }),
    };
    if (range.kind === 'unsatisfiable') {
      response.writeHead(416, { ...headers, 'Content-Range': `bytes */${size}`, 'Content-Length': '0' });
      response.end();
      return;
    }
    const start = range.kind === 'partial' ? range.start : 0;
    const end = range.kind === 'partial' ? range.end : size - 1;
    const length = size === 0 ? 0 : end - start + 1;
    const status = range.kind === 'partial' ? 206 : 200;
    if (context.trace) {
      context.trace.phase = 'sending';
      context.trace.status = status;
      context.trace.length = length;
    }
    response.writeHead(status, {
      ...headers,
      ...context.ticket?.(),
      'Content-Length': String(length),
      ...(range.kind === 'partial' && { 'Content-Range': `bytes ${start}-${end}/${size}` }),
    });
    if (request.method === 'HEAD' || length === 0) {
      response.end();
      return;
    }
    const firstBlock = Math.floor(start / blockSize);
    const lastBlock = Math.floor(end / blockSize);
    for (let index = firstBlock; index <= lastBlock; index++) {
      // Seeks (a range not starting at 0) jump the queue once, then continue as current playback.
      const priority: Priority = index === firstBlock && start > 0 ? 1 : 0;
      const block = await read(index, priority);
      for (let ahead = 1; ahead <= readAhead && index + ahead <= lastBlock; ahead++) cache.ensure(cached, index + ahead, 0);
      const from = index === firstBlock ? start - index * blockSize : 0;
      const to = index === lastBlock ? end - index * blockSize + 1 : block.length;
      if (to > block.length || from > to) throw new MediaFetchError('network', 'Short block.');
      const slice = block.subarray(from, to);
      delivered += slice.length;
      if (context.trace) context.trace.bytes = delivered;
      lastProgress = Date.now();
      if (!response.write(slice)) await waitDrain(response, controller.signal);
      lastProgress = Date.now();
    }
    response.end();
  } catch (error) {
    if (controller.signal.aborted) return;
    const kind = error instanceof MediaFetchError ? error.kind : 'network';
    if (context.trace) context.trace.reason = `upstream-${kind}`;
    fail(response, ERROR_STATUS[kind] ?? 502, `Video source ${kind}.`, kind === 'network' ? { 'Retry-After': '1' } : {});
  } finally {
    clearInterval(watchdog);
    response.off('close', onClose);
    untrack();
    context.delivered(receiver, delivered, Date.now() - started, fromCache);
  }
}
