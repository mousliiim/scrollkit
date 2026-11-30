/**
 * Predictive prefetch. When the desktop reports what comes next, the relay fetches only what a receiver needs to
 * start that media quickly: the first bytes of the source the planner would pick for each receiver and, for MP4
 * files that keep their index (`moov`) after the media data, the end of the file. Never whole videos.
 *
 * Prefetches run at P2 (next) / P3 (previous) in at most two upstream slots and are aborted as soon as a reader
 * needs the slot, the probable next media changes, or the session ends. Current playback is never slowed down for
 * a speculative fetch.
 */
import type { MediaCache, Priority } from './cache';
import { scanMp4 } from './mp4';

export interface PrefetchTarget {
  cacheKey: string;
  url: string;
  cacheable: boolean;
  acceptType: RegExp;
  priority: Priority;
  mp4: boolean;
}

export interface Prefetcher {
  /** Replaces the wanted set: targets not listed anymore are cancelled. */
  want(targets: PrefetchTarget[]): void;
  stop(): void;
  stats(): { requested: number; tails: number };
}

export function createPrefetcher(cache: MediaCache, { headBlocks = 8, tailBytes = 1024 * 1024 } = {}): Prefetcher {
  let wanted = new Set<string>();
  let requested = 0;
  let tails = 0;
  let generation = 0;

  async function warm(target: PrefetchTarget, run: number): Promise<void> {
    const source = cache.open(target.cacheKey, target.url, { cacheable: target.cacheable, acceptType: target.acceptType });
    if (!target.cacheable) return;
    if (!cache.has(source, 0)) {
      requested++;
      cache.ensure(source, 0, target.priority, true);
    }
    let head: Buffer;
    try {
      head = await cache.read(source, 0, 4);
    } catch {
      return;
    }
    if (run !== generation || !wanted.has(target.cacheKey)) return;
    for (let index = 1; index < headBlocks; index++) cache.ensure(source, index, target.priority, true);
    const size = source.info.size;
    if (!target.mp4 || size === undefined) return;
    const layout = scanMp4(head, size);
    if (layout.moovInHead || layout.tailStart === undefined) return;
    // The index is at the end of the file: fetch the blocks holding it (bounded).
    const from = Math.max(layout.tailStart, size - tailBytes);
    const first = Math.floor(from / cache.blockSize);
    const last = Math.floor((size - 1) / cache.blockSize);
    for (let index = first; index <= last; index++) cache.ensure(source, index, target.priority, true);
    tails++;
  }

  return {
    want(targets) {
      const next = new Set(targets.map(target => target.cacheKey));
      const changed = next.size !== wanted.size || [...next].some(key => !wanted.has(key));
      if (!changed) return;
      generation++;
      wanted = next;
      cache.cancelPrefetch(key => wanted.has(key));
      const run = generation;
      for (const target of targets) void warm(target, run);
    },
    stop() {
      generation++;
      wanted = new Set();
      cache.cancelPrefetch();
    },
    stats: () => ({ requested, tails }),
  };
}
