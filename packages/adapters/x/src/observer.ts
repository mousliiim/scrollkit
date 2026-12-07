/**
 * MAIN-world network observer. Runs at `document_start` on x.com, before X issues its first GraphQL
 * requests, and wraps `fetch` and `XMLHttpRequest.prototype.send` to read (never alter) responses of
 * allowlisted operations. Findings are posted to the ISOLATED-world content script.
 *
 * This module must stay small and dependency-light: it is injected into every x.com page.
 */
import { OBSERVER_CHANNEL, SITE } from '@scrollkit/protocol';
import { bottomCursor, extractVideos } from './model';
import {
  ABOUT_OPERATION,
  bookmarkConfirmed,
  bookmarkDirection,
  type GraphqlOperation,
  MUTATION_OPERATIONS,
  operationFromURL,
  timelineContext,
  watchesTimeline,
} from './operations';

const isObserved = (operation: GraphqlOperation | null): operation is GraphqlOperation =>
  Boolean(
    operation &&
      (watchesTimeline(operation.name) || MUTATION_OPERATIONS.has(operation.name) || operation.name === ABOUT_OPERATION),
  );

function relay(operation: GraphqlOperation, data: unknown, context: string): void {
  const clips = watchesTimeline(operation.name) ? extractVideos(data) : [];
  const { name, id, url } = operation;
  const search = name === 'SearchTimeline';
  let from: unknown;
  if (search) {
    try {
      const variables: unknown = JSON.parse(url.searchParams.get('variables') ?? '');
      from = variables && typeof variables === 'object' && 'cursor' in variables ? variables.cursor : undefined;
    } catch {
      // Searches without variables start from the first page.
    }
  }
  window.postMessage(
    {
      channel: OBSERVER_CHANNEL,
      name,
      id,
      context,
      clips,
      ...(search && { from, cursor: bottomCursor(data) }),
      features: url.searchParams.get('features'),
      toggles: url.searchParams.get('fieldToggles'),
      relay: url.origin === 'https://api.x.com',
      ...((name === 'TweetDetail' || name === ABOUT_OPERATION) && { variables: url.searchParams.get('variables') }),
    },
    SITE,
  );
}

function reportBookmark(operation: GraphqlOperation, body: string, payload: unknown, ok: boolean): void {
  const enabled = bookmarkDirection(operation.name);
  if (enabled === undefined) return;
  try {
    const parsed: unknown = JSON.parse(body);
    const variables = parsed && typeof parsed === 'object' && 'variables' in parsed ? parsed.variables : undefined;
    const record = variables && typeof variables === 'object' ? variables : {};
    const id = 'postId' in record ? record.postId : 'tweet_id' in record ? record.tweet_id : undefined;
    if (typeof id === 'string' && /^\d{1,25}$/.test(id)) {
      window.postMessage(
        { channel: OBSERVER_CHANNEL, bookmark: { id, enabled, ok: ok && bookmarkConfirmed(payload, enabled) } },
        SITE,
      );
    }
  } catch {
    // Other requests do not carry a bookmark identifier.
  }
}

function requestURL(input: unknown): unknown {
  return input instanceof Request ? input.url : input;
}

/** Installs the observer once per page. */
export function installNetworkObserver(): void {
  const nativeFetch = window.fetch;
  const nativeSend = XMLHttpRequest.prototype.send;

  window.fetch = async function observedFetch(this: unknown, ...args: Parameters<typeof fetch>) {
    const [input, init] = args;
    const context = timelineContext();
    const before = operationFromURL(requestURL(input));
    const body: string | Promise<string> | false =
      bookmarkDirection(before?.name) !== undefined &&
      (typeof init?.body === 'string'
        ? init.body
        : input instanceof Request
          ? input
              .clone()
              .text()
              .catch(() => '')
          : '');
    const response = await nativeFetch.apply(this, args);
    const operation = operationFromURL(response.url);
    if (isObserved(operation)) {
      response
        .clone()
        .json()
        .catch(() => null)
        .then(async (data: unknown) => {
          if (response.ok) relay(operation, data, context);
          if (body !== false) reportBookmark(operation, await body, data, response.ok);
        })
        .catch(() => {});
    }
    return response;
  };

  XMLHttpRequest.prototype.send = function observedSend(this: XMLHttpRequest, ...args: Parameters<XMLHttpRequest['send']>) {
    const context = timelineContext();
    this.addEventListener(
      'load',
      () => {
        const operation = operationFromURL(this.responseURL);
        if (!isObserved(operation)) return;
        const ok = this.status >= 200 && this.status < 300;
        let data: unknown;
        try {
          data = this.responseType === '' || this.responseType === 'text' ? JSON.parse(this.responseText) : this.response;
          if (ok) relay(operation, data, context);
        } catch {
          // Other X endpoints can return a response format the observer does not consume.
        }
        const [body] = args;
        if (typeof body === 'string') reportBookmark(operation, body, data, ok);
      },
      { once: true },
    );
    return nativeSend.apply(this, args);
  };
}
