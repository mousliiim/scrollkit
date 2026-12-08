/** X GraphQL operations ScrollKit reads or performs. Everything outside these allowlists is ignored. */
import { SITE, X_API_ORIGIN } from '@scrollkit/protocol';
import { at } from './json';

export const QUERY_OPERATIONS: ReadonlySet<string> = new Set([
  'ImmersiveMedia',
  'TweetDetail',
  'TVHomeMixer',
  'MediaTabVideoMixer',
  'SearchTimeline',
  'AboutAccountQuery',
  // The reader's home timeline, for the X feed panel.
  'HomeTimeline',
]);

/** "About this account": where X places an account (country or region) and how it connects. */
export const ABOUT_OPERATION = 'AboutAccountQuery';

/** Legacy bookmark mutation → current Relay mutation. */
export const BOOKMARK_OPERATIONS: Readonly<Record<string, string>> = {
  CreateBookmark: 'BookmarkAdd',
  DeleteBookmark: 'BookmarkDelete',
};

export const MUTATION_OPERATIONS: ReadonlySet<string> = new Set([
  'FavoriteTweet',
  'UnfavoriteTweet',
  'CreateRetweet',
  'DeleteRetweet',
  'CreateBookmark',
  'DeleteBookmark',
  ...Object.values(BOOKMARK_OPERATIONS),
]);

/** `true` for bookmark creation, `false` for removal, `undefined` for other operations. */
export function bookmarkDirection(name: string | undefined): boolean | undefined {
  if (name === 'CreateBookmark' || name === 'BookmarkAdd') return true;
  if (name === 'DeleteBookmark' || name === 'BookmarkDelete') return false;
  return undefined;
}

/** True when X acknowledged the bookmark mutation in the requested direction. */
export function bookmarkConfirmed(payload: unknown, enabled: boolean): boolean {
  const field = enabled ? 'tweet_bookmark_put' : 'tweet_bookmark_delete';
  const errors = at(payload, 'errors');
  const data = at(payload, 'data') ?? payload;
  return !(Array.isArray(errors) && errors.length) && at(data, field) === 'Done';
}

const TIMELINE_OPERATIONS =
  /^(?:Home(?:Latest)?Timeline|User(?:Tweets(?:AndReplies)?|Media|HighlightsTweets|Likes)|SearchTimeline|Community\w*Timeline|List(?:Latest)?TweetsTimeline|TweetResultByRestId|Bookmarks|Explore\w*Timeline)$/;

/** Operations whose responses may contain videos for the feed. */
export function watchesTimeline(name: string): boolean {
  return (QUERY_OPERATIONS.has(name) && name !== ABOUT_OPERATION) || TIMELINE_OPERATIONS.test(name);
}

/** Identifies the page a timeline belongs to: its path, or `search:<query>:<filter>` on search pages. */
export function timelineContext(url: string = location.href): string {
  const current = new URL(url);
  if (current.pathname === '/search') {
    return `search:${current.searchParams.get('q') ?? ''}:${current.searchParams.get('f') ?? ''}`;
  }
  return current.pathname;
}

export interface GraphqlOperation {
  id: string;
  name: string;
  url: URL;
}

/** Parses `https://x.com/i/api/graphql/<id>/<name>` and `https://api.x.com/graphql/<id>/<name>` URLs. */
export function operationFromURL(value: unknown): GraphqlOperation | null {
  if (typeof value !== 'string' && !(value instanceof URL)) return null;
  try {
    const url = new URL(value, SITE);
    const path =
      url.origin === SITE && url.pathname.startsWith('/i/api/')
        ? url.pathname.slice(6)
        : url.origin === X_API_ORIGIN
          ? url.pathname
          : '';
    const [, id, name] = path.match(/^\/graphql\/([\w-]{1,80})\/(\w+)$/) ?? [];
    return id && name ? { id, name, url } : null;
  } catch {
    return null;
  }
}
