/**
 * Smart media cache and upstream fetcher.
 *
 * Bytes are kept in fixed-size blocks per source, in memory only, under a global budget with LRU eviction and a
 * per-source cap. Upstream requests cover a "span" of contiguous missing blocks (one HTTP range for up to
 * `spanBlocks` blocks), and every block resolves as soon as its bytes arrive, so delivery streams progressively.
 *
 * - Identical in-flight requests are shared: a block being fetched is never fetched twice.
 * - Priorities: P0 current media, P1 user seek, P2 next media, P3 previous media, P4 speculative. P0/P1 can preempt
 *   (abort) running P2+ fetches when every upstream slot is busy; P2+ never use more than `prefetchSlots` slots.
 * - Validators: a change of ETag, Last-Modified or size invalidates the cached source (no mixing of versions).
 * - Upstream servers that ignore ranges are handled: a 200 is read from the start and split into blocks (bounded
 *   by `maxWholeBytes`), and the source is then served from memory.
 * - Sources marked `cache: 'none'` are streamed through without keeping blocks.
 * The cache is cleared when the desktop session ends; it never outlives the authorization of its media.
 */

import { parseContentRange, unsatisfiedSize } from './range';
import type { FetchMedia } from './upstream';

export type Priority = 0 | 1 | 2 | 3 | 4;

export type MediaErrorKind = 'unavailable' | 'expired' | 'changed' | 'format' | 'network' | 'too-large' | 'aborted';

export class MediaFetchError extends Error {
  readonly kind: MediaErrorKind;
  readonly status: number;

  constructor(kind: MediaErrorKind, message: string, status = 0) {
    super(message);
    this.name = 'MediaFetchError';
    this.kind = kind;
    this.status = status;
  }
}

export interface SourceInfo {
  size?: number | undefined;
  etag?: string | undefined;
  lastModified?: string | undefined;
  contentType?: string | undefined;
}

interface Block {
  data: Buffer;
  prefetched: boolean;
  used: boolean;
}

interface Pending {
  promise: Promise<Buffer>;
  resolve(data: Buffer): void;
  reject(error: unknown): void;
  waiters: number;
  span: Span;
}

interface Span {
  controller: AbortController;
  priority: Priority;
  prefetch: boolean;
  indexes: number[];
  /** Highest priority (lowest number) of real readers waiting on this span. */
  readers: number;
}

export interface CachedSource {
  readonly key: string;
  readonly url: string;
  readonly info: SourceInfo;
  readonly cacheable: boolean;
}

interface Entry extends CachedSource {
  info: SourceInfo;
  blocks: Map<number, Block>;
  pending: Map<number, Pending>;
  bytes: number;
  acceptType: RegExp;
  noRanges: boolean;
  usedAt: number;
}

export interface CacheStats {
  bytes: number;
  blocks: number;
  sources: number;
  hits: number;
  misses: number;
  sharedWaits: number;
  upstreamRequests: number;
  upstreamBytes: number;
  prefetchedBytes: number;
  prefetchUsedBytes: number;
  evictions: number;
  preemptions: number;
  errors: number;
  /** Upstream throughput estimate (bits/s), 0 until measured. */
  upstreamBitsPerSecond: number;
}

export interface MediaCacheOptions {
  fetchMedia: FetchMedia;
  budgetBytes?: number;
  maxSourceBytes?: number;
  blockSize?: number;
  spanBlocks?: number;
  slots?: number;
  prefetchSlots?: number;
  maxWholeBytes?: number;
  /** No byte received for this long aborts an upstream request. */
  idleTimeoutMs?: number;
  now?: () => number;
}

export interface MediaCache {
  readonly blockSize: number;
  open(key: string, url: string, options: { cacheable: boolean; acceptType: RegExp }): CachedSource;
  /** Reads one block (fetching its span if needed). Rejects with MediaFetchError. */
  read(source: CachedSource, index: number, priority: Priority, signal?: AbortSignal): Promise<Buffer>;
  /** Starts fetching a block without waiting (read-ahead, prefetch). */
  ensure(source: CachedSource, index: number, priority: Priority, prefetch?: boolean): void;
  /** True when the block is in memory. */
  has(source: CachedSource, index: number): boolean;
  /** Aborts speculative fetches nobody reads, except for the sources `keep` accepts. */
  cancelPrefetch(keep?: (key: string) => boolean): void;
  drop(key: string): void;
  clear(): void;
  stats(): CacheStats;
}

interface Waiting {
  priority: Priority;
  prefetch: boolean;
  grant(): void;
  fail(error: unknown): void;
}

const aborted = () => new MediaFetchError('aborted', 'Request aborted.');

export function createMediaCache({
  fetchMedia,
  budgetBytes = 96 * 1024 * 1024,
  maxSourceBytes = 48 * 1024 * 1024,
  blockSize = 128 * 1024,
  spanBlocks = 16,
  slots = 6,
  prefetchSlots = 2,
  maxWholeBytes = 64 * 1024 * 1024,
  idleTimeoutMs = 15000,
  now = Date.now,
}: MediaCacheOptions): MediaCache {
  const entries = new Map<string, Entry>();
  /** LRU of cached blocks: oldest first. */
  const lru = new Map<string, { entry: Entry; index: number }>();
  let total = 0;
  const active = new Set<Span>();
  const queue: Waiting[] = [];
  let upstreamEstimate = 0;
  const counters = {
    hits: 0,
    misses: 0,
    sharedWaits: 0,
    upstreamRequests: 0,
    upstreamBytes: 0,
    prefetchedBytes: 0,
    prefetchUsedBytes: 0,
    evictions: 0,
    preemptions: 0,
    errors: 0,
  };

  const lruKey = (entry: Entry, index: number) => `${entry.key}#${index}`;

  function removeBlock(entry: Entry, index: number): void {
    const block = entry.blocks.get(index);
    if (!block) return;
    entry.blocks.delete(index);
    entry.bytes -= block.data.length;
    total -= block.data.length;
    lru.delete(lruKey(entry, index));
  }

  function evict(): void {
    for (const [key, { entry, index }] of lru) {
      if (total <= budgetBytes) break;
      lru.delete(key);
      removeBlock(entry, index);
      counters.evictions++;
    }
  }

  function store(entry: Entry, index: number, data: Buffer, prefetch: boolean): void {
    if (!entry.cacheable || !entries.has(entry.key)) return;
    removeBlock(entry, index);
    entry.blocks.set(index, { data, prefetched: prefetch, used: false });
    entry.bytes += data.length;
    total += data.length;
    lru.set(lruKey(entry, index), { entry, index });
    if (entry.bytes > maxSourceBytes) {
      for (const [key, value] of lru) {
        if (entry.bytes <= maxSourceBytes) break;
        if (value.entry !== entry || value.index === index) continue;
        lru.delete(key);
        removeBlock(entry, value.index);
        counters.evictions++;
      }
    }
    evict();
  }

  function invalidate(entry: Entry): void {
    for (const index of [...entry.blocks.keys()]) removeBlock(entry, index);
    entry.info = {};
    entry.noRanges = false;
  }

  // ------------------------------------------------------------ upstream slots

  function grantNext(): void {
    while (queue.length && active.size < slots) {
      const index = queue.findIndex(
        waiting => !waiting.prefetch || [...active].filter(span => span.prefetch).length < prefetchSlots,
      );
      if (index < 0) return;
      const [waiting] = queue.splice(index, 1);
      waiting?.grant();
    }
  }

  function acquire(span: Span): Promise<void> {
    const prefetchRunning = [...active].filter(item => item.prefetch).length;
    if (
      active.size < slots &&
      (!span.prefetch || prefetchRunning < prefetchSlots) &&
      !queue.some(item => item.priority < span.priority)
    ) {
      active.add(span);
      return Promise.resolve();
    }
    // A reader that cannot start preempts the least important speculative fetch nobody reads.
    if (span.priority <= 1 && active.size >= slots) {
      const victim = [...active]
        .filter(item => item.priority >= 2 && item.readers > 1)
        .sort((a, b) => b.priority - a.priority)[0];
      if (victim) {
        counters.preemptions++;
        victim.controller.abort();
      }
    }
    return new Promise((resolve, reject) => {
      const waiting: Waiting = {
        priority: span.priority,
        prefetch: span.prefetch,
        grant: () => {
          active.add(span);
          resolve();
        },
        fail: reject,
      };
      // Keep the queue ordered by priority (stable for equal priorities).
      const position = queue.findIndex(item => item.priority > span.priority);
      if (position < 0) queue.push(waiting);
      else queue.splice(position, 0, waiting);
      span.controller.signal.addEventListener(
        'abort',
        () => {
          const index = queue.indexOf(waiting);
          if (index >= 0) {
            queue.splice(index, 1);
            reject(aborted());
          }
        },
        { once: true },
      );
    });
  }

  function release(span: Span): void {
    active.delete(span);
    grantNext();
  }

  // ------------------------------------------------------------ fetching

  function classify(status: number): MediaFetchError {
    if (status === 410) return new MediaFetchError('expired', 'The video link expired.', status);
    if (status === 401 || status === 403 || status === 404) {
      return new MediaFetchError('unavailable', 'The video is not available.', status);
    }
    return new MediaFetchError('network', `The video source answered ${status}.`, status);
  }

  function checkValidators(entry: Entry, headers: Headers): void {
    const etag = headers.get('etag') ?? undefined;
    const lastModified = headers.get('last-modified') ?? undefined;
    const changed =
      (entry.info.etag && etag && entry.info.etag !== etag) ||
      (entry.info.lastModified && lastModified && entry.info.lastModified !== lastModified);
    if (changed) {
      invalidate(entry);
      throw new MediaFetchError('changed', 'The video changed at its source.');
    }
    if (etag && etag.length <= 200) entry.info.etag = etag;
    if (lastModified && lastModified.length <= 100) entry.info.lastModified = lastModified;
    const type = headers.get('content-type') ?? undefined;
    if (type && !entry.acceptType.test(type)) throw new MediaFetchError('format', 'The source returned an unexpected format.');
    if (type) entry.info.contentType = type.slice(0, 100);
  }

  function setSize(entry: Entry, size: number | undefined): void {
    if (size === undefined) return;
    if (entry.info.size !== undefined && entry.info.size !== size) {
      invalidate(entry);
      throw new MediaFetchError('changed', 'The video size changed at its source.');
    }
    entry.info.size = size;
  }

  async function runSpan(entry: Entry, span: Span): Promise<void> {
    const [first = 0] = span.indexes;
    const last = span.indexes.at(-1) ?? first;
    const settle = (index: number, data: Buffer) => {
      const pending = entry.pending.get(index);
      if (pending?.span === span) {
        entry.pending.delete(index);
        pending.resolve(data);
      }
      if (span.prefetch) counters.prefetchedBytes += data.length;
      store(entry, index, data, span.prefetch);
    };
    const fail = (error: unknown) => {
      for (const index of span.indexes) {
        const pending = entry.pending.get(index);
        if (pending?.span !== span) continue;
        entry.pending.delete(index);
        pending.reject(error);
      }
    };
    let idle: ReturnType<typeof setTimeout> | undefined;
    const arm = () => {
      clearTimeout(idle);
      idle = setTimeout(() => span.controller.abort(), idleTimeoutMs);
    };
    try {
      await acquire(span);
    } catch (error) {
      fail(error);
      return;
    }
    try {
      arm();
      const start = first * blockSize;
      const size = entry.info.size;
      const end = size !== undefined ? Math.min((last + 1) * blockSize, size) - 1 : (last + 1) * blockSize - 1;
      const headers: Record<string, string> = entry.noRanges ? {} : { range: `bytes=${start}-${end}` };
      counters.upstreamRequests++;
      const startedAt = now();
      const response = await fetchMedia(entry.url, { method: 'GET', headers, redirect: 'error', signal: span.controller.signal });
      if (response.status === 416) {
        void response.body?.cancel();
        setSize(entry, unsatisfiedSize(response.headers.get('content-range')));
        for (const index of span.indexes) settle(index, Buffer.alloc(0));
        return;
      }
      if (response.status !== 206 && response.status !== 200) {
        void response.body?.cancel();
        throw classify(response.status);
      }
      checkValidators(entry, response.headers);
      let offset = start;
      let limit = end;
      if (response.status === 206) {
        const range = parseContentRange(response.headers.get('content-range'));
        if (!range || range.start !== start || range.end > end) {
          void response.body?.cancel();
          throw new MediaFetchError('network', 'The source answered an inconsistent range.');
        }
        setSize(entry, range.size);
        limit = range.end;
      } else {
        // The source ignored the range: read the representation from its start, within a bound.
        const length = Number(response.headers.get('content-length') ?? Number.NaN);
        if (Number.isFinite(length)) {
          if (length > maxWholeBytes) {
            void response.body?.cancel();
            throw new MediaFetchError('too-large', 'The source does not support ranges and is too large.');
          }
          setSize(entry, length);
        }
        entry.noRanges = true;
        offset = 0;
        limit = Number.isFinite(length) ? length - 1 : maxWholeBytes - 1;
      }
      if (!response.body) throw new MediaFetchError('network', 'The source sent no data.');
      let current = Math.floor(offset / blockSize);
      let parts: Buffer[] = [];
      let partBytes = 0;
      let received = 0;
      const flush = (final: boolean) => {
        if (!partBytes) return;
        const blockEnd = (current + 1) * blockSize;
        const complete = offset >= blockEnd || final;
        if (!complete) return;
        const data = parts.length === 1 && parts[0] ? parts[0] : Buffer.concat(parts, partBytes);
        settle(current, data);
        parts = [];
        partBytes = 0;
        current++;
      };
      for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
        arm();
        let data = Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
        received += data.length;
        counters.upstreamBytes += data.length;
        if (offset + data.length - 1 > limit) {
          throw new MediaFetchError('network', 'The source sent more data than announced.');
        }
        while (data.length) {
          const room = (current + 1) * blockSize - offset;
          const piece = data.subarray(0, room);
          parts.push(Buffer.from(piece));
          partBytes += piece.length;
          offset += piece.length;
          data = data.subarray(piece.length);
          flush(false);
        }
      }
      if (response.status === 200) setSize(entry, offset);
      else if (offset !== limit + 1) throw new MediaFetchError('network', 'The source ended early.');
      flush(true);
      const elapsed = now() - startedAt;
      if (received >= 128 * 1024 && elapsed > 20) {
        const sample = (received * 8 * 1000) / elapsed;
        upstreamEstimate = upstreamEstimate ? upstreamEstimate * 0.7 + sample * 0.3 : sample;
      }
      // Blocks past the end of the media resolve empty.
      const known = entry.info.size;
      if (known !== undefined) for (const index of span.indexes) if (index * blockSize >= known) settle(index, Buffer.alloc(0));
      fail(new MediaFetchError('network', 'The source did not send this part.'));
    } catch (error) {
      const result =
        error instanceof MediaFetchError
          ? error
          : span.controller.signal.aborted
            ? aborted()
            : new MediaFetchError('network', error instanceof Error ? error.message : 'Upstream error.');
      if (result.kind !== 'aborted') counters.errors++;
      fail(result);
    } finally {
      clearTimeout(idle);
      release(span);
    }
  }

  function startSpan(entry: Entry, index: number, priority: Priority, prefetch: boolean): void {
    const indexes: number[] = [];
    const size = entry.info.size;
    const count = entry.noRanges ? Number.MAX_SAFE_INTEGER : spanBlocks;
    for (let next = index; indexes.length < count; next++) {
      if (size !== undefined && next * blockSize >= size && indexes.length) break;
      if (entry.blocks.has(next) || entry.pending.has(next)) break;
      indexes.push(next);
      if (entry.noRanges && size === undefined) break;
      if (entry.noRanges && size !== undefined && (next + 1) * blockSize >= size) break;
    }
    if (!indexes.length) return;
    const span: Span = { controller: new AbortController(), priority, prefetch, indexes, readers: prefetch ? 5 : priority };
    for (const value of indexes) {
      let resolve: (data: Buffer) => void = () => {};
      let reject: (error: unknown) => void = () => {};
      const promise = new Promise<Buffer>((ok, ko) => {
        resolve = ok;
        reject = ko;
      });
      // Unobserved prefetch failures are expected (aborts); readers attach their own handlers.
      promise.catch(() => {});
      entry.pending.set(value, { promise, resolve, reject, waiters: 0, span });
    }
    void runSpan(entry, span);
  }

  const entryOf = (source: CachedSource): Entry => {
    const entry = entries.get(source.key);
    if (!entry) throw new MediaFetchError('unavailable', 'The video is no longer available.');
    entry.usedAt = now();
    return entry;
  };

  return {
    blockSize,
    open(key, url, { cacheable, acceptType }) {
      const existing = entries.get(key);
      if (existing && existing.url === url) return existing;
      if (existing) this.drop(key);
      const entry: Entry = {
        key,
        url,
        cacheable,
        info: {},
        blocks: new Map(),
        pending: new Map(),
        bytes: 0,
        acceptType,
        noRanges: false,
        usedAt: now(),
      };
      entries.set(key, entry);
      return entry;
    },
    async read(source, index, priority, signal) {
      const entry = entryOf(source);
      const cached = entry.blocks.get(index);
      if (cached) {
        counters.hits++;
        if (cached.prefetched && !cached.used) counters.prefetchUsedBytes += cached.data.length;
        cached.used = true;
        const key = lruKey(entry, index);
        lru.delete(key);
        lru.set(key, { entry, index });
        return cached.data;
      }
      let pending = entry.pending.get(index);
      if (pending) {
        counters.sharedWaits++;
      } else {
        counters.misses++;
        startSpan(entry, index, priority, false);
        pending = entry.pending.get(index);
      }
      if (!pending) {
        // Past the end of a known size.
        return Buffer.alloc(0);
      }
      const current = pending;
      current.waiters++;
      current.span.readers = Math.min(current.span.readers, priority);
      if (signal?.aborted) throw aborted();
      try {
        return await new Promise<Buffer>((resolve, reject) => {
          const onAbort = () => reject(aborted());
          signal?.addEventListener('abort', onAbort, { once: true });
          current.promise.then(
            data => {
              signal?.removeEventListener('abort', onAbort);
              if (current.span.prefetch) counters.prefetchUsedBytes += data.length;
              resolve(data);
            },
            error => {
              signal?.removeEventListener('abort', onAbort);
              reject(error);
            },
          );
        });
      } finally {
        current.waiters--;
      }
    },
    ensure(source, index, priority, prefetch = false) {
      const entry = entries.get(source.key);
      if (!entry || entry.blocks.has(index) || entry.pending.has(index)) return;
      if (entry.info.size !== undefined && index * blockSize >= entry.info.size) return;
      startSpan(entry, index, priority, prefetch);
    },
    has(source, index) {
      return entries.get(source.key)?.blocks.has(index) === true;
    },
    cancelPrefetch(keep = () => false) {
      for (const entry of entries.values()) {
        if (keep(entry.key)) continue;
        // Only speculative spans that no reader waits for.
        for (const pending of entry.pending.values())
          if (pending.span.prefetch && pending.span.readers > 1) pending.span.controller.abort();
      }
    },
    drop(key) {
      const entry = entries.get(key);
      if (!entry) return;
      for (const pending of entry.pending.values()) pending.span.controller.abort();
      for (const index of [...entry.blocks.keys()]) removeBlock(entry, index);
      entries.delete(key);
    },
    clear() {
      for (const key of [...entries.keys()]) this.drop(key);
    },
    stats: () => ({
      bytes: total,
      blocks: lru.size,
      sources: entries.size,
      ...counters,
      upstreamBitsPerSecond: Math.round(upstreamEstimate),
    }),
  };
}
