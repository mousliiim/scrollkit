/**
 * Video discovery for the player feed.
 *
 * A session collects clips from the page the user is on (observed timelines), Home video mixers,
 * related videos (`ImmersiveMedia`) around a seed post, or X's native video search for a topic.
 * Clips watched recently are skipped; Home and shuffle sessions are shuffled.
 */
import { type Clip, type DiscoveryCommand, isClip, type PostStats, type Seed, type VideoSelection } from '@scrollkit/protocol';
import type { WatchHistory } from '@scrollkit/storage';
import type { Variables, XClient } from './client';
import { bottomCursor, extractVideos } from './model';
import { timelineContext } from './operations';
import { clipIdentities, directVideo, selectVideo } from './selection';

const RETAINED_CONTEXTS = 16;
const CONTEXT_LIMIT = 180;
const VIDEO_INDEX_LIMIT = 1400;
const PREFILL = 5;
const SCAN_BUDGET = 5;
const HOME_MIXERS = ['TVHomeMixer', 'MediaTabVideoMixer'] as const;

interface Source {
  name: string;
  cursor: string | undefined;
  seenCursors: Set<string>;
  done: boolean;
  anchor?: Clip | VideoSelection;
}

export interface SearchPage {
  clips: Clip[];
  cursor?: string | undefined;
  from?: string | undefined;
}

/** Paginated access to X's native video search (opened in a helper tab by the service worker). */
export interface SearchPager {
  page(cursor: string | undefined): Promise<SearchPage | undefined>;
  close(): void;
}

export interface FeedSession {
  context: string;
  seed: Seed | undefined;
  discovery: DiscoveryCommand | undefined;
  awaitingSeed: boolean;
  mix: boolean;
  clips: Clip[];
  keys: Set<string>;
  seenBefore: Set<string>;
  mixers: Source[];
  suggestions: Map<string, Clip>;
  usedAnchors: Set<string>;
  related: Source | undefined;
  /** Index the last scan stopped at without finding anything (-1 when a scan added clips). */
  scannedAt: number;
  loading: boolean;
  failed: boolean;
  search?: SearchPager | undefined;
}

export interface FeedStatus {
  loading: boolean;
  added?: boolean;
}

export interface FeedOptions {
  client: Pick<XClient, 'query' | 'detail'>;
  history: Pick<WatchHistory, 'snapshot' | 'mark'>;
  onClips: () => void;
  onPost: (id: string, stats: PostStats | undefined) => void;
  onStatus?: (status: FeedStatus) => void;
  getContext?: () => string;
  advanceTimeline?: () => void;
  random?: () => number;
  openSearch?: (topic: string) => SearchPager;
}

export interface Feed {
  ingest(clips: Clip[], context?: string, expected?: FeedSession): number;
  seedFor(selection: VideoSelection): Seed | null;
  start(seed: Seed | null | undefined, discovery?: DiscoveryCommand): FeedSession;
  prime(): Promise<void> | undefined;
  stop(): void;
  mark(clip: Clip): void;
  replenish(index: number, forced?: boolean): Promise<void> | undefined;
}

function sourcesFor(context: string, seed: Seed | null | undefined, discovery: DiscoveryCommand | undefined): Source[] {
  if (discovery?.command === 'search') return [createSource('SearchTimeline')];
  return !seed && context === '/home' ? HOME_MIXERS.map(name => createSource(name)) : [];
}

function boundedSet<K, V>(map: Map<K, V>, key: K, value: V, limit: number): void {
  map.delete(key);
  map.set(key, value);
  if (map.size > limit) {
    const oldest = map.keys().next();
    if (!oldest.done) map.delete(oldest.value);
  }
}

function rememberCursor(source: Source, next: string | undefined): void {
  if (next && !source.seenCursors.has(next)) {
    source.seenCursors.add(next);
    source.cursor = next;
    return;
  }
  source.cursor = undefined;
  source.done = true;
}

function createSource(name: string): Source {
  return { name, cursor: undefined, seenCursors: new Set(), done: false };
}

export function createFeed({
  client,
  onClips,
  onPost,
  onStatus = () => {},
  getContext = timelineContext,
  advanceTimeline = () => window.scrollTo(0, document.documentElement.scrollHeight),
  history,
  random = Math.random,
  openSearch,
}: FeedOptions): Feed {
  const contexts = new Map<string, Map<string, Clip>>();
  const byMedia = new Map<string, Clip>();
  let session: FeedSession | undefined;
  let lastNativeScroll = -Infinity;

  function mix(clips: Iterable<Clip>): Clip[] {
    const items = [...clips];
    for (let index = items.length - 1; index > 0; index--) {
      const choice = Math.min(index, Math.floor(random() * (index + 1)));
      const current = items[index];
      const other = items[choice];
      if (current && other) [items[index], items[choice]] = [other, current];
    }
    return items;
  }

  function append(active: FeedSession, clips: Iterable<Clip>, force = false): number {
    let count = 0;
    for (const clip of clips) {
      const aliases = clipIdentities(clip);
      if (aliases.some(key => active.keys.has(key) || (!force && active.seenBefore.has(key)))) continue;
      for (const alias of aliases) active.keys.add(alias);
      active.clips.push(clip);
      count++;
    }
    return count;
  }

  function cache(clips: readonly Clip[], context: string): void {
    if (!clips.length) return;
    const list = contexts.get(context) ?? new Map<string, Clip>();
    for (const clip of clips) {
      boundedSet(list, clip.key, clip, CONTEXT_LIMIT);
      boundedSet(byMedia, clip.key, clip, VIDEO_INDEX_LIMIT);
      onPost(clip.postId, clip.stats);
    }
    boundedSet(contexts, context, list, RETAINED_CONTEXTS);
  }

  function pinSelection(active: FeedSession, clip: Clip | undefined): number {
    if (!active.awaitingSeed || !clip) return 0;
    active.awaitingSeed = false;
    active.seed = clip;
    return append(active, [clip], true) + append(active, contexts.get(active.context)?.values() ?? []);
  }

  function ingest(clips: Clip[], context = getContext(), expected = session): number {
    cache(clips, context);
    if (!expected || expected !== session) return 0;
    let inserted = 0;
    if (expected.awaitingSeed && expected.seed) {
      inserted += pinSelection(expected, selectVideo(expected.seed, clips));
    }
    if (!expected.awaitingSeed && expected.context === context) {
      inserted += append(expected, expected.mix ? mix(clips) : clips);
    }
    if (inserted) onClips();
    return inserted;
  }

  function nextRelated(active: FeedSession, index: number): Source | undefined {
    if (active.related && !active.related.done) return active.related;
    const options: (Seed | undefined)[] = active.awaitingSeed
      ? [active.seed]
      : [
          active.seed,
          active.clips[index],
          active.clips.at(-1),
          ...[...active.suggestions.values()].reverse(),
          ...[...(contexts.get(active.context)?.values() ?? [])].reverse(),
        ];
    const anchor = options.find(clip => clip?.postId && !active.usedAnchors.has(clip.postId));
    if (!anchor?.postId) return undefined;
    active.usedAnchors.add(anchor.postId);
    active.related = { ...createSource('ImmersiveMedia'), anchor };
    return active.related;
  }

  async function scan(active: FeedSession, index: number, forced: boolean, opening = false): Promise<void> {
    active.loading = true;
    active.failed = false;
    const sizeBefore = active.clips.length;
    onStatus({ loading: true });
    try {
      if (active.awaitingSeed && active.seed?.postId) {
        const detail = await client.detail(active.seed.postId);
        if (active !== session) return;
        if (active.awaitingSeed) {
          const clip = selectVideo(active.seed, extractVideos(detail));
          if (clip) ingest([clip], active.context, active);
        }
      }

      if (
        !active.seed &&
        active.discovery?.command !== 'search' &&
        getContext() === active.context &&
        (forced || performance.now() - lastNativeScroll > 1000)
      ) {
        lastNativeScroll = performance.now();
        advanceTimeline();
      }

      for (let request = 0; request < SCAN_BUDGET && active === session; request++) {
        if (active.clips.length - index >= PREFILL && !(opening && request === 0)) break;
        let source = active.mixers.find(item => !item.done);
        if (!source && (active.seed || active.context === '/home')) source = nextRelated(active, index);
        if (!source) break;

        const { name, cursor, anchor } = source;
        const variables: Variables = cursor ? { cursor } : {};
        const topic = active.discovery?.command === 'search' ? active.discovery.topic : '';
        if (name === 'SearchTimeline') {
          Object.assign(variables, {
            rawQuery: `${topic} filter:native_video -filter:replies`,
            querySource: 'typed_query',
            product: 'Top',
            count: 20,
          });
        }
        if (anchor) {
          Object.assign(variables, {
            pinned_tweet_id: anchor.postId,
            page_name: anchor.user || '',
            includePromotedContent: false,
          });
        }
        if (name === 'SearchTimeline' && openSearch && !active.search) active.search = openSearch(topic);
        const pager = name === 'SearchTimeline' && openSearch ? active.search : undefined;
        const page = pager ? await pager.page(cursor) : undefined;
        const payload = pager ? undefined : await client.query(name, variables);
        if (active !== session) return;
        if (name === 'SearchTimeline' && !(pager ? page : payload)) {
          active.failed = true;
          source.done = true;
          active.search?.close();
          active.search = undefined;
          break;
        }
        rememberCursor(source, pager ? page?.cursor : bottomCursor(payload));
        if (pager && source.done) {
          active.search?.close();
          active.search = undefined;
        }
        const clips = pager ? (page?.clips ?? []) : extractVideos(payload);
        for (const clip of clips) boundedSet(active.suggestions, clip.key, clip, CONTEXT_LIMIT);
        ingest(clips, active.context, active);
      }
    } finally {
      active.loading = false;
      if (session === active) {
        active.scannedAt = active.clips.length === sizeBefore ? index : -1;
        onStatus({ loading: false, added: active.clips.length > sizeBefore });
      }
    }
  }

  return {
    ingest,
    seedFor(selection) {
      const { postId, poster, source } = selection;
      if (!postId && !poster && !source) return null;
      return selectVideo(selection, byMedia.values()) ?? directVideo(selection) ?? selection;
    },
    start(seed, discovery) {
      session?.search?.close();
      const shuffled = discovery?.command === 'shuffle';
      const context =
        discovery?.command === 'search'
          ? `search:remote:${discovery.topic}`
          : shuffled
            ? '/home'
            : seed
              ? `immersive:${seed.postId}`
              : getContext();
      const active: FeedSession = {
        context,
        seed: seed ?? undefined,
        discovery,
        awaitingSeed: Boolean(seed && !isClip(seed)),
        mix: !seed && context === '/home',
        clips: [],
        keys: new Set(),
        seenBefore: history.snapshot(),
        mixers: sourcesFor(context, seed, discovery),
        suggestions: new Map(),
        usedAnchors: new Set(),
        related: undefined,
        scannedAt: -1,
        loading: false,
        failed: false,
      };
      session = active;
      if (isClip(seed)) append(active, [seed], true);
      for (const clip of byMedia.values()) {
        if (!active.seenBefore.has(clip.key)) continue;
        for (const alias of clipIdentities(clip)) active.seenBefore.add(alias);
      }
      const cached = contexts.get(context)?.values() ?? [];
      if (shuffled) {
        const pool = [...byMedia.values()].slice(-CONTEXT_LIMIT);
        const candidates = new Map([...cached, ...pool].map(clip => [clip.key, clip]));
        append(active, mix(candidates.values()));
        for (const clip of pool) boundedSet(active.suggestions, clip.key, clip, CONTEXT_LIMIT);
      } else if (!active.awaitingSeed) append(active, active.mix ? mix(cached) : cached);
      return active;
    },
    prime() {
      const active = session;
      if (!active || active.loading || (!active.seed && !active.discovery && active.context !== '/home')) return undefined;
      return scan(active, 0, false, true);
    },
    stop() {
      session?.search?.close();
      session = undefined;
    },
    mark: clip => history.mark(clip),
    replenish(index, forced = false) {
      const active = session;
      if (!active || active.loading || active.clips.length - index >= PREFILL || (!forced && active.scannedAt >= index)) {
        return undefined;
      }
      if (forced && active.mixers.every(source => source.done) && (!active.related || active.related.done)) {
        active.search?.close();
        active.search = undefined;
        active.mixers = sourcesFor(active.context, active.seed, active.discovery);
        active.usedAnchors.clear();
        active.related = undefined;
      }
      return scan(active, index, forced);
    },
  };
}
