/**
 * Like, repost and bookmark. Writes go through X's GraphQL mutations; when X rejects the request format,
 * the native button of the post on the page is used instead (and bookmarks can use a helper tab).
 */
import type { PostAction, PostStats } from '@scrollkit/protocol';
import type { Variables, XClient } from './client';
import { isXRequestError } from './client';
import { findPost, isPostId, postStats } from './model';

const ACTIONS: Readonly<Record<PostAction, { on: string; off: string; native: readonly [string, string] }>> = {
  like: { on: 'FavoriteTweet', off: 'UnfavoriteTweet', native: ['like', 'unlike'] },
  repost: { on: 'CreateRetweet', off: 'DeleteRetweet', native: ['retweet', 'unretweet'] },
  bookmark: { on: 'CreateBookmark', off: 'DeleteBookmark', native: ['bookmark', 'removeBookmark'] },
};

export const isPostAction = (value: unknown): value is PostAction => typeof value === 'string' && Object.hasOwn(ACTIONS, value);

export function actionRequest(kind: unknown, enabled: boolean, id: unknown): { name: string; variables: Variables } | null {
  if (!isPostAction(kind) || !isPostId(id)) return null;
  const name = ACTIONS[kind][enabled ? 'on' : 'off'];
  const variables =
    name === 'DeleteRetweet'
      ? { source_tweet_id: id }
      : name === 'CreateRetweet'
        ? { tweet_id: id, dark_request: false }
        : { tweet_id: id };
  return { name, variables };
}

/** The `<article>` of a post rendered on the current X page. */
export function nativePost(id: string, root: ParentNode = document): HTMLElement | null {
  for (const article of root.querySelectorAll<HTMLElement>('article')) {
    const anchors = article.querySelectorAll<HTMLAnchorElement>(
      'a[href*="/status/"]:is(:has(time), [data-base-ui-tooltip-trigger], [aria-current="page"])',
    );
    const permalink = [...anchors].find(
      anchor => anchor.closest('article') === article && /^\/\w+\/status\/\d+\/?$/.test(anchor.pathname),
    );
    if (permalink?.pathname.match(/\/status\/(\d+)/)?.[1] === id) return article;
  }
  return null;
}

/** The native action button of a post in the requested state (`enabled` = already liked…). */
export function nativeButton(article: Element | null, kind: PostAction, enabled: boolean): HTMLButtonElement | null {
  if (!article) return null;
  const legacy = article.querySelector<HTMLButtonElement>(`[data-testid="${ACTIONS[kind].native[Number(enabled)]}"]`);
  const button =
    legacy ??
    (kind === 'bookmark'
      ? article.querySelector<HTMLButtonElement>(`[data-engagement-action="bookmark"] button[aria-pressed="${enabled}"]`)
      : null);
  return button?.closest('article') === article ? button : null;
}

/** Resolves with the first truthy `read()` result after DOM changes, or null after `timeout` ms. */
export function waitForDOM<T>(read: () => T | null | undefined, timeout: number): Promise<T | null> {
  return new Promise(resolve => {
    const value = read();
    if (value) {
      resolve(value);
      return;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const observer = new MutationObserver(() => {
      const result = read();
      if (result) finish(result);
    });
    function finish(result: T | null) {
      clearTimeout(timer);
      observer.disconnect();
      resolve(result);
    }
    observer.observe(document.body ?? document.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['data-testid', 'aria-pressed', 'disabled'],
    });
    timer = setTimeout(() => finish(null), timeout);
  });
}

async function nativeToggle(id: string, kind: PostAction, enabled: boolean): Promise<boolean> {
  const article = nativePost(id);
  if (!article) return false;
  if (nativeButton(article, kind, enabled)) return true;
  const button = nativeButton(article, kind, !enabled);
  if (!button) return false;
  button.click();
  if (kind === 'repost') {
    const testId = enabled ? 'retweetConfirm' : 'unretweetConfirm';
    const confirmation = await waitForDOM(() => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`), 1300);
    if (!confirmation) return false;
    confirmation.click();
  }
  return Boolean(await waitForDOM(() => nativeButton(nativePost(id), kind, enabled), 2500));
}

export interface PostRecord {
  stats: PostStats;
  /** Actions waiting for X's confirmation. */
  pending: Set<PostAction>;
  /** Actions confirmed by this player; later timeline data cannot overwrite them. */
  confirmed: Set<string>;
}

export type NativeBookmark = (postId: string, enabled: boolean | undefined) => Promise<{ enabled: boolean } | null>;

export interface PostActions {
  merge(id: string, values: PostStats | undefined, overwrite?: boolean): void;
  read(id: string | undefined): PostRecord | null;
  /** Applies an action; resolves the resulting state, or undefined when the request was ignored. */
  toggle(id: string, kind: PostAction, desired?: boolean): Promise<boolean | undefined>;
}

const MAX_POSTS = 1200;
const FLAGS = ['like', 'repost', 'bookmark'] as const;
const COUNTS = [
  ['likeCount', 'like'],
  ['repostCount', 'repost'],
  ['bookmarkCount', 'bookmark'],
  ['replyCount', 'reply'],
] as const;

export function createPostActions(
  client: Pick<XClient, 'detail' | 'mutate'>,
  notify: (id: string) => void,
  nativeBookmark?: NativeBookmark,
): PostActions {
  const posts = new Map<string, PostRecord>();

  function record(id: string): PostRecord {
    let item = posts.get(id);
    if (!item) {
      if (posts.size >= MAX_POSTS) {
        for (const [key, entry] of posts) {
          if (!entry.pending.size) {
            posts.delete(key);
            break;
          }
        }
      }
      item = { stats: {}, pending: new Set(), confirmed: new Set() };
      posts.set(id, item);
    }
    return item;
  }

  function merge(id: string, values: PostStats | undefined, overwrite = false): void {
    if (!isPostId(id) || !values) return;
    const item = record(id);
    let changed = false;
    const accepts = (kind: string, current: unknown, value: unknown) =>
      value !== undefined && !item.confirmed.has(kind) && (overwrite || current === undefined) && current !== value;
    for (const kind of FLAGS) {
      const value = values[kind];
      if (!accepts(kind, item.stats[kind], value)) continue;
      item.stats[kind] = value;
      changed = true;
    }
    for (const [key, kind] of COUNTS) {
      const value = values[key];
      if (!accepts(kind, item.stats[key], value)) continue;
      item.stats[key] = value;
      changed = true;
    }
    if (changed) notify(id);
  }

  return {
    merge,
    read: id => (isPostId(id) ? record(id) : null),
    async toggle(id, kind, desired) {
      if (!actionRequest(kind, true, id)) return undefined;
      const item = record(id);
      if (item.pending.has(kind)) return undefined;
      item.pending.add(kind);
      notify(id);
      try {
        const saved = kind === 'bookmark' && nativeBookmark ? await nativeBookmark(id, desired) : null;
        if (!saved && item.stats[kind] === undefined) {
          const article = nativePost(id);
          if (nativeButton(article, kind, true)) item.stats[kind] = true;
          else if (nativeButton(article, kind, false)) item.stats[kind] = false;
          else {
            const tweet = findPost(await client.detail(id), id);
            if (tweet) merge(id, postStats(tweet), true);
          }
        }
        const enabled = saved?.enabled ?? desired ?? !item.stats[kind];
        if (item.stats[kind] === enabled) return enabled;
        if (!saved) {
          const request = actionRequest(kind, enabled, id);
          if (!request) return undefined;
          try {
            await client.mutate(request.name, request.variables);
          } catch (error) {
            const unavailable = isXRequestError(error) && error.code === 'unavailable';
            if (kind === 'bookmark' || !unavailable || !(await nativeToggle(id, kind, enabled))) throw error;
          }
        }
        item.stats[kind] = enabled;
        const countKey = `${kind}Count` as const;
        const count = item.stats[countKey];
        if (typeof count === 'number' && Number.isFinite(count)) item.stats[countKey] = Math.max(0, count + (enabled ? 1 : -1));
        item.confirmed.add(kind);
        return enabled;
      } finally {
        item.pending.delete(kind);
        notify(id);
      }
    },
  };
}
