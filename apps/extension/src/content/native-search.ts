/**
 * Topic search through X's own search page. The player asks the service worker (port) for result pages;
 * the worker drives a hidden helper tab whose content script forwards the observed results.
 */

import type { SearchPage, SearchPager } from '@scrollkit/adapter-x';
import {
  acceptClips,
  CHANNELS,
  OBSERVER_CHANNEL,
  parseMessage,
  SEARCH_MARKER,
  SITE,
  searchNextMessage,
  timelineMessage,
} from '@scrollkit/protocol';
import { browser } from 'wxt/browser';

export const isSearchHelper = location.pathname === '/search' && location.hash === SEARCH_MARKER;

/** The service worker closes idle ports after 30 s; pings keep the search alive between pages. */
const KEEP_ALIVE_MS = 18000;

export function openNativeSearch(topic: string): SearchPager {
  const port = browser.runtime.connect({ name: CHANNELS.search });
  let pending: ((page: SearchPage | undefined) => void) | undefined;
  let closed = false;
  const keepAlive = setInterval(() => {
    if (closed) return;
    try {
      port.postMessage({ type: 'ping' });
    } catch {
      close();
    }
  }, KEEP_ALIVE_MS);
  function finish(result?: SearchPage) {
    const resolve = pending;
    pending = undefined;
    resolve?.(result);
  }
  function close() {
    if (closed) return;
    closed = true;
    clearInterval(keepAlive);
    finish();
    port.disconnect();
  }
  port.onDisconnect.addListener(close);
  port.onMessage.addListener((message: unknown) => {
    const result = message && typeof message === 'object' ? message : {};
    if (!('clips' in result) || !Array.isArray(result.clips)) return finish();
    finish({
      clips: acceptClips(result.clips),
      cursor: 'cursor' in result && typeof result.cursor === 'string' ? result.cursor : undefined,
    });
  });
  return {
    page(cursor) {
      if (closed || pending) return Promise.resolve(undefined);
      return new Promise(resolve => {
        pending = resolve;
        try {
          port.postMessage({ type: 'page', topic, cursor });
        } catch {
          close();
        }
      });
    },
    close,
  };
}

/** In the helper tab: forwards search results and scrolls for the next page on request. */
export function listenForNativeResults(): void {
  window.addEventListener('message', event => {
    if (event.source !== window || event.origin !== SITE) return;
    const data = parseMessage(timelineMessage, event.data);
    if (!data || data.channel !== OBSERVER_CHANNEL || data.name !== 'SearchTimeline' || !data.context.startsWith('search:'))
      return;
    void browser.runtime
      .sendMessage({
        channel: CHANNELS.search,
        clips: data.clips.slice(0, 300),
        cursor: data.cursor ?? undefined,
        from: data.from ?? undefined,
      })
      .catch(() => {});
  });
  browser.runtime.onMessage.addListener((message: unknown, sender, respond) => {
    if (sender.id !== browser.runtime.id || !parseMessage(searchNextMessage, message)) return;
    const articles = document.querySelectorAll('main article');
    articles[articles.length - 1]?.scrollIntoView({ block: 'end', behavior: 'instant' });
    window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' });
    respond(true);
  });
}
