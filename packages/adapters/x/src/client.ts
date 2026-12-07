/**
 * Read and write access to X's GraphQL API from the x.com content script, using the signed-in session.
 *
 * Operation ids and feature flags change with every X deployment. They are learned from requests the
 * page makes (`remember`) and, as a fallback, discovered in X's own JavaScript bundles. Only allowlisted
 * operations are ever requested; the page can at most suggest an id for one of them.
 */
import { SITE } from '@scrollkit/protocol';
import { at } from './json';
import { findPost, isPostId, postURL } from './model';
import {
  ABOUT_OPERATION,
  BOOKMARK_OPERATIONS,
  bookmarkConfirmed,
  bookmarkDirection,
  MUTATION_OPERATIONS,
  QUERY_OPERATIONS,
} from './operations';

const BUNDLE =
  /\/(?:main|runtime|entry-client-[\w-]+|bundle\.(?:ImmersiveMediaViewer|Conversation|TweetDetail|Bookmarks|TweetAction|Search(?:Timeline)?))\.[\w.-]+\.js$/;
const CHUNK = /(\d+):"(bundle\.(?:ImmersiveMediaViewer|Conversation|TweetDetail|Bookmarks|TweetAction|Search(?:Timeline)?))"/g;
const METADATA =
  /queryId\s*:\s*"([\w-]+)"\s*,\s*operationName\s*:\s*"(\w+)"\s*,\s*operationType\s*:\s*"(query|mutation)"(?:\s*,\s*metadata\s*:\s*\{\s*featureSwitches\s*:\s*(\[[^\]]*\])\s*,\s*fieldToggles\s*:\s*(\[[^\]]*\]))?/g;
const RELAY_OPERATION =
  /params:\{id:\s*["'`]([\w-]+)["'`],\s*metadata:\{[^}]*\},\s*name:\s*["'`](BookmarkAdd|BookmarkDelete|TweetDetail|AboutAccountQuery)["'`],\s*operationKind:\s*["'`](mutation|query)["'`]/g;
const MODULE_ASSET = /^\/x-web\/(?:x-web\/)?(?:entry-client-[\w-]+|assets\/[\w-]+)\.js$/;
const STATIC_IMPORT = /\b(?:from|import)\s*["'](\.\/(?:assets\/)?[\w-]+\.js)["']/g;
const OPERATION_ID = /^[\w-]{1,80}$/;

export interface OperationDefinition {
  id: string;
  /** Requested on api.x.com with the Relay variable format. */
  relay?: boolean;
  /** Serialized `features` query parameter. */
  features?: string;
  /** Serialized `fieldToggles` query parameter. */
  toggles?: string;
  /** Relay provider flags observed on TweetDetail requests. */
  providers?: Record<string, boolean> | undefined;
}

/**
 * Relay operations X only loads on demand (their bundle is never among the ones discovery reads). A Relay id is the
 * hash of the query text, so it holds until X changes the query; the id the page itself uses, when seen, wins.
 */
const ON_DEMAND: Readonly<Record<string, OperationDefinition>> = {
  [ABOUT_OPERATION]: {
    id: 'R6gGgMGsdart9aosWYQybw',
    relay: true,
    providers: { __relay_internal__pv__xclientsfeaturesappviewerisloggedinrelayprovider: true },
  },
};

/** Relay queries sent with the variables of the page plus the provider flags X expects. */
const RELAY_QUERIES = new Set(['TweetDetail', ABOUT_OPERATION]);

export interface OperationCatalog {
  bearer: string | undefined;
  operations: Map<string, OperationDefinition>;
}

export type XErrorCode = 'unavailable' | 'session' | 'limited' | 'server';

export class XRequestError extends Error {
  readonly code: XErrorCode;
  /** When X says the limit resets (ms since the epoch), for `limited` errors that carry X's rate headers. */
  readonly retryAt: number | undefined;

  constructor(code: XErrorCode, message: string, retryAt?: number) {
    super(message);
    this.name = 'XRequestError';
    this.code = code;
    this.retryAt = retryAt;
  }
}

/** X's rate window for one operation, from the `x-rate-limit-*` headers of its last response. */
export interface RateWindow {
  remaining: number;
  /** End of the window, ms since the epoch. */
  resetAt: number;
}

/** Reads X's rate headers; undefined when the response has none (or the browser hides them). */
export function rateWindow(headers: Headers, now = Date.now()): RateWindow | undefined {
  const remaining = Number(headers.get('x-rate-limit-remaining') ?? Number.NaN);
  const reset = Number(headers.get('x-rate-limit-reset') ?? Number.NaN);
  if (!Number.isInteger(remaining) || remaining < 0 || !Number.isFinite(reset)) return undefined;
  // Seconds since the epoch; a window never lasts more than a day.
  const resetAt = Math.min(reset * 1000, now + 86_400_000);
  return resetAt > now ? { remaining, resetAt } : undefined;
}

export const isXRequestError = (error: unknown): error is XRequestError => error instanceof XRequestError;

function detailProviders(values: unknown): Record<string, boolean> {
  if (!values || typeof values !== 'object') return {};
  return Object.fromEntries(
    Object.entries(values)
      .filter(
        (entry): entry is [string, boolean] =>
          /^__relay_internal__pv__[a-z0-9_]{1,140}$/i.test(entry[0]) && typeof entry[1] === 'boolean',
      )
      .slice(0, 100),
  );
}

function safeBundle(url: string): boolean {
  try {
    const parsed = new URL(url);
    return (
      (parsed.origin === SITE || parsed.origin === 'https://abs.twimg.com') &&
      (BUNDLE.test(parsed.pathname) || MODULE_ASSET.test(parsed.pathname))
    );
  } catch {
    return false;
  }
}

function booleanKeys(serialized: string | undefined, initial: boolean): string {
  try {
    const keys: unknown = JSON.parse(serialized ?? '');
    if (!Array.isArray(keys)) return '{}';
    return JSON.stringify(Object.fromEntries(keys.filter(key => typeof key === 'string').map(key => [key, initial])));
  } catch {
    return '{}';
  }
}

/** Extracts the bearer token and allowlisted operation definitions from X's JavaScript sources. */
export function parseOperations(sources: Iterable<string>): OperationCatalog {
  const operations = new Map<string, OperationDefinition>();
  let bearer: string | undefined;
  for (const source of sources) {
    bearer ||= source.match(/["'`](Bearer [A-Za-z0-9%._-]+)["'`]/)?.[1];
    for (const [, id, name, type, features, toggles] of source.matchAll(METADATA)) {
      if (!id || !name) continue;
      const allowed = type === 'query' ? QUERY_OPERATIONS : MUTATION_OPERATIONS;
      if (allowed.has(name)) {
        operations.set(name, { id, features: booleanKeys(features, true), toggles: booleanKeys(toggles, false) });
      }
    }
    for (const [, id, name, type] of source.matchAll(RELAY_OPERATION)) {
      if (!id || !name) continue;
      if ((type === 'query' ? QUERY_OPERATIONS : MUTATION_OPERATIONS).has(name)) operations.set(name, { id, relay: true });
    }
  }
  return { bearer, operations };
}

const readText = (url: string): Promise<string> =>
  fetch(url, { signal: AbortSignal.timeout(8000) })
    .then(response => (response.ok ? response.text() : ''))
    .catch(() => '');

async function discover(): Promise<OperationCatalog> {
  const scripts = [...document.scripts];
  const urls = new Set(scripts.map(script => script.src).filter(safeBundle));
  for (const entry of performance.getEntriesByType('resource')) {
    if (safeBundle(entry.name)) urls.add(entry.name);
  }
  const initial = [...urls].slice(0, 24);
  const sources = await Promise.all(initial.map(readText));
  const bundleURLs = new Set<string>();
  for (const [index, source] of sources.entries()) {
    for (const [, relative] of source.matchAll(STATIC_IMPORT)) {
      if (!relative) continue;
      const url = new URL(relative, initial[index]).href;
      if (safeBundle(url)) bundleURLs.add(url);
    }
  }
  const inline = scripts.filter(script => !script.src).map(script => script.textContent ?? '');
  for (const source of [...inline, ...sources]) {
    for (const [, id, name] of source.matchAll(CHUNK)) {
      const hash = source.match(new RegExp(`[{,]${id}:"([a-f0-9]{8,20})"`))?.[1];
      if (hash && name) bundleURLs.add(`https://abs.twimg.com/responsive-web/client-web/${name}.${hash}a.js`);
    }
  }
  const read = new Set(initial);
  const imported = [...bundleURLs].filter(url => !read.has(url));
  const extra = [...new Set([...imported, ...[...urls].slice(24).reverse()])].slice(0, 16);
  sources.push(...(await Promise.all(extra.map(readText))));
  return parseOperations(sources);
}

/** Operation hints observed in the page (see the MAIN-world observer). */
export interface ObservedOperation {
  name: string;
  id: string;
  features?: string | null | undefined;
  toggles?: string | null | undefined;
  relay?: boolean;
  variables?: string | null | undefined;
}

export type Variables = Record<string, unknown>;

export interface XClient {
  remember(operation: ObservedOperation): void;
  /** GET an allowlisted query. Resolves undefined on any failure. */
  query(name: string, variables: Variables): Promise<unknown>;
  /** GET an allowlisted query. Rejects with an {@link XRequestError} so callers can back off when X limits them. */
  read(name: string, variables: Variables): Promise<unknown>;
  /** Conversation of a post (first page or `cursor`). Falls back to the server-rendered page for the first page. */
  detail(id: string, cursor?: string): Promise<unknown>;
  /** POST an allowlisted mutation and require X's acknowledgement. */
  mutate(name: string, variables: Variables): Promise<unknown>;
  /** X's current rate window for an operation, when its last response said (and the window is still open). */
  rate(name: string): RateWindow | undefined;
}

export function createXClient(): XClient {
  const observed = new Map<string, OperationDefinition>();
  const pendingDetails = new Map<string, Promise<unknown>>();
  const rates = new Map<string, RateWindow>();
  let discovery: Promise<OperationCatalog | null> | undefined;
  let scannedAt = 0;

  function scan(): Promise<OperationCatalog | null> {
    discovery = discover()
      .catch(() => null)
      .finally(() => {
        scannedAt = Date.now();
      });
    return discovery;
  }

  async function renderedDetail(id: string): Promise<unknown> {
    const markup = await readText(postURL(id));
    const params = markup.match(/key:"([\w-]{1,80})(\{(?:[^"\\]|\\.){1,20000}\})",name:"TweetDetail"/);
    if (params?.[1] && params[2]) {
      try {
        observed.set('TweetDetail', {
          id: params[1],
          relay: true,
          providers: detailProviders(JSON.parse(JSON.parse(`"${params[2]}"`))),
        });
      } catch {
        // A legacy page has no Relay variables.
      }
    }
    for (const [, serialized] of markup.matchAll(/kind:"Result\.Ok",value:("(?:[^"\\]|\\.)*")/g)) {
      if (!serialized?.includes('threaded_conversation_with_injections_v2')) continue;
      try {
        const payload: unknown = JSON.parse(JSON.parse(serialized));
        if (findPost(payload, id)) return payload;
      } catch {
        // Ignore unrelated page data.
      }
    }
    return undefined;
  }

  async function request(name: string, variables: Variables, method: 'GET' | 'POST'): Promise<unknown> {
    const allowed = method === 'POST' ? MUTATION_OPERATIONS : QUERY_OPERATIONS;
    if (!allowed.has(name)) throw new XRequestError('unavailable', 'Action unavailable in this version of X.');
    const csrf = document.cookie.match(/(?:^|;\s*)ct0=([^;]+)/)?.[1];
    if (!csrf) throw new XRequestError('session', 'Sign in to X to continue.');
    const modern = BOOKMARK_OPERATIONS[name];
    const definition = (catalog: OperationCatalog | null | undefined, operation: string | undefined) =>
      operation === undefined
        ? undefined
        : (observed.get(operation) ?? catalog?.operations.get(operation) ?? ON_DEMAND[operation]);
    const currentScan = discovery ?? scan();
    let catalog = await currentScan;
    if (currentScan !== discovery) catalog = (await discovery) ?? null;
    else if (
      (!catalog?.bearer || (!definition(catalog, name) && !definition(catalog, modern))) &&
      Date.now() - scannedAt > 3000
    ) {
      catalog = await scan();
    }
    const wireName = modern && (observed.has(modern) || (!observed.has(name) && catalog?.operations.has(modern))) ? modern : name;
    const operation = definition(catalog, wireName);
    if (!operation || !catalog?.bearer) throw new XRequestError('unavailable', 'This action is temporarily unavailable.');
    const relay = operation.relay === true || wireName !== name;
    const relayBookmark = relay && bookmarkDirection(wireName) !== undefined;
    const url = relay
      ? new URL(`https://api.x.com/graphql/${operation.id}/${wireName}`)
      : new URL(`/i/api/graphql/${operation.id}/${name}`, SITE);
    const headers: Record<string, string> = {
      authorization: catalog.bearer,
      'x-csrf-token': csrf,
      'x-twitter-auth-type': 'OAuth2Session',
      'x-twitter-active-user': 'yes',
    };
    const options: RequestInit = {
      method,
      headers,
      credentials: relay ? 'include' : 'same-origin',
      signal: AbortSignal.timeout(10000),
    };
    if (method === 'POST') {
      headers['content-type'] = 'application/json';
      options.body = JSON.stringify({
        queryId: operation.id,
        variables: relayBookmark ? { postId: variables.tweet_id } : variables,
      });
    } else if (relay && name === ABOUT_OPERATION) {
      url.searchParams.set(
        'variables',
        JSON.stringify({ ...ON_DEMAND[ABOUT_OPERATION]?.providers, ...operation.providers, screenName: variables.screenName }),
      );
    } else {
      const detail = relay && name === 'TweetDetail';
      url.searchParams.set(
        'variables',
        JSON.stringify(
          detail
            ? {
                ...operation.providers,
                focalTweetId: variables.focalTweetId,
                cursor: variables.cursor ?? null,
                withFocalTweet: true,
                rankingMode: null,
                referrer: null,
              }
            : variables,
        ),
      );
      if (operation.features) url.searchParams.set('features', operation.features);
      if (operation.toggles) url.searchParams.set('fieldToggles', operation.toggles);
    }
    const response = await fetch(url, options);
    const window = rateWindow(response.headers);
    if (window) rates.set(name, window);
    if (response.status === 429) {
      throw new XRequestError('limited', 'X is rate limiting requests. Try again in a moment.', window?.resetAt);
    }
    if (!response.ok) {
      const code = [400, 401, 403, 404].includes(response.status) ? 'unavailable' : 'server';
      throw new XRequestError(code, 'X could not complete this request.');
    }
    const payload: unknown = await response.json();
    if (method === 'POST') {
      const bookmark = bookmarkDirection(name);
      const data = at(payload, 'data');
      const errors = at(payload, 'errors');
      const failed = Array.isArray(errors) && errors.length > 0;
      const confirmed =
        bookmark !== undefined
          ? bookmarkConfirmed(payload, bookmark)
          : Boolean(data && typeof data === 'object' && Object.values(data).some(Boolean));
      if (!confirmed || failed) {
        throw new XRequestError(!confirmed && failed ? 'unavailable' : 'server', 'X did not confirm this action.');
      }
    } else if (!at(payload, 'data')) {
      throw new XRequestError('server', 'X did not return a result for this request.');
    }
    return payload;
  }

  return {
    remember({ name, id, features, toggles, relay, variables }) {
      if ((!QUERY_OPERATIONS.has(name) && !MUTATION_OPERATIONS.has(name)) || !OPERATION_ID.test(id)) return;
      // The page can only suggest an id and read feature flags. Routes and writes remain allowlisted.
      let providers: Record<string, boolean> | undefined;
      if (relay && RELAY_QUERIES.has(name) && typeof variables === 'string' && variables.length <= 18000) {
        try {
          providers = detailProviders(JSON.parse(variables));
        } catch {
          // Ignore malformed variables.
        }
      }
      observed.set(name, {
        id,
        relay: relay === true && (RELAY_QUERIES.has(name) || bookmarkDirection(name) !== undefined),
        providers,
        features: typeof features === 'string' && features.length < 18000 ? features : '{}',
        toggles: typeof toggles === 'string' && toggles.length < 8000 ? toggles : '{}',
      });
    },
    rate(name) {
      const window = rates.get(name);
      return window && window.resetAt > Date.now() ? window : undefined;
    },
    query(name, variables) {
      return request(name, variables, 'GET').catch(() => undefined);
    },
    read(name, variables) {
      return request(name, variables, 'GET').catch((error: unknown) => {
        throw isXRequestError(error) ? error : new XRequestError('server', 'X could not complete this request.');
      });
    },
    detail(id, cursor) {
      if (!isPostId(id)) return Promise.resolve(undefined);
      const key = JSON.stringify([id, cursor ?? '']);
      let pending = pendingDetails.get(key);
      if (!pending) {
        pending = request(
          'TweetDetail',
          {
            focalTweetId: id,
            ...(cursor && { cursor }),
            includePromotedContent: false,
            with_rux_injections: false,
            withCommunity: true,
            withQuickPromoteEligibilityTweetFields: false,
            withBirdwatchNotes: false,
            withVoice: true,
            rankingMode: 'Relevance',
          },
          'GET',
        )
          .catch(() => (cursor ? undefined : renderedDetail(id)))
          .finally(() => pendingDetails.delete(key));
        pendingDetails.set(key, pending);
      }
      return pending;
    },
    mutate(name, variables) {
      return request(name, variables, 'POST');
    },
  };
}
