/**
 * Native X video search (header search, phone remote). One background tab per search port runs X's search page;
 * its content script forwards observed result pages, which this module hands back page by page.
 *
 * The tab is only there for a few seconds: once the first page arrives it scrolls for the next ones right away, up to
 * {@link PAGES_PER_SEARCH}, then closes. Later pages come from that buffer, and the search ends after it — the reader
 * never finds a leftover X search tab next to theirs.
 */

import type { SearchPage } from '@scrollkit/adapter-x';
import {
  acceptClips,
  CHANNELS,
  parseMessage,
  remoteTopic,
  SEARCH_MARKER,
  type SearchResultsMessage,
  SITE,
  searchPortMessage,
} from '@scrollkit/protocol';
import { type Browser, browser } from 'wxt/browser';

interface SearchJob {
  receive(result: SearchPage): void;
}

const jobs = new Map<number, SearchJob>();
const FIRST_PAGE_TIMEOUT_MS = 18000;
const NEXT_PAGE_TIMEOUT_MS = 7500;
/** A search with more pages stays open this long between page requests. */
const IDLE_TIMEOUT_MS = 120000;
const MAX_BUFFERED_PAGES = 4;
/** Pages read before the tab closes (the first one included). */
const PAGES_PER_SEARCH = 5;
/** Pause between two scrolls of the tab, so X's page loads the next results. */
const PREFETCH_DELAY_MS = 400;

const senderURL = (sender: Browser.runtime.MessageSender | undefined): URL | null => {
  try {
    return sender?.url ? new URL(sender.url) : null;
  } catch {
    return null;
  }
};

/** Results posted by a helper tab's content script. */
export function nativeSearchResults(message: SearchResultsMessage, sender: Browser.runtime.MessageSender): void {
  const job = sender.tab?.id === undefined ? undefined : jobs.get(sender.tab.id);
  const url = senderURL(sender);
  if (!job || sender.frameId !== 0 || url?.origin !== SITE || url.pathname !== '/search') return;
  job.receive({ clips: acceptClips(message.clips), cursor: message.cursor, from: message.from });
}

/** A content script opened a search port (`CHANNELS.search`). */
export function connectSearchTabs(port: Browser.runtime.Port): void {
  const sender = port.sender;
  const url = senderURL(sender);
  const windowId = sender?.tab?.windowId;
  if (
    port.name !== CHANNELS.search ||
    sender?.id !== browser.runtime.id ||
    sender.frameId !== 0 ||
    url?.origin !== SITE ||
    url.hash === SEARCH_MARKER ||
    !Number.isInteger(sender.tab?.id) ||
    windowId === undefined
  ) {
    return;
  }
  let closed = false;
  let tab: number | undefined;
  let topic: string | undefined;
  let expected: string | undefined;
  let pending = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const pages = new Map<string | undefined, SearchPage>();
  /** The tab was closed after its pages were read: pages not in the buffer end the search. */
  let tabDone = false;
  /** Pages read from the tab (by the cursor that loaded them) and the cursor of the newest one. */
  const read = new Set<string | undefined>();
  let tip: string | undefined;
  let prefetchTimer: ReturnType<typeof setTimeout> | undefined;

  function closeTab(): void {
    clearTimeout(prefetchTimer);
    tabDone = true;
    if (tab === undefined) return;
    jobs.delete(tab);
    void browser.tabs.remove(tab).catch(() => {});
  }

  function close(): void {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    closeTab();
    port.disconnect();
  }

  /** Scrolls the tab for the page after the newest one, or closes it once enough are read or X has no more. */
  function prefetch(): void {
    clearTimeout(prefetchTimer);
    if (closed || tabDone || tab === undefined) return;
    if (!tip || read.size >= PAGES_PER_SEARCH) {
      closeTab();
      return;
    }
    const target = tab;
    prefetchTimer = setTimeout(() => {
      if (closed || tabDone) return;
      void browser.tabs.sendMessage(target, { channel: CHANNELS.search, type: 'next' }).catch(() => {});
      // X did not load the next page in time: keep what was read.
      prefetchTimer = setTimeout(closeTab, NEXT_PAGE_TIMEOUT_MS);
    }, PREFETCH_DELAY_MS);
  }

  function answer(result?: SearchPage): void {
    if (closed) return;
    pending = false;
    try {
      port.postMessage(result ?? {});
    } catch {
      close();
      return;
    }
    clearTimeout(timer);
    timer = setTimeout(close, result?.cursor ? IDLE_TIMEOUT_MS : 0);
  }

  const job: SearchJob = {
    receive(result) {
      if (tabDone || read.has(result.from)) return;
      read.add(result.from);
      tip = result.cursor;
      if (pending && result.from === expected) answer(result);
      else if (pages.size < MAX_BUFFERED_PAGES) pages.set(result.from, result);
      prefetch();
    },
  };

  async function page(requestedTopic: unknown, cursor: string | undefined): Promise<void> {
    if (closed || pending) return;
    const subject = remoteTopic(requestedTopic);
    if (!subject || (topic && subject !== topic)) return close();
    topic = subject;
    expected = cursor;
    pending = true;
    clearTimeout(timer);
    timer = setTimeout(() => answer(), tab === undefined ? FIRST_PAGE_TIMEOUT_MS : NEXT_PAGE_TIMEOUT_MS);
    const cached = pages.get(expected);
    if (cached) {
      pages.delete(expected);
      answer(cached);
      return;
    }
    // The tab is closed and this page was not read: the search ends here.
    if (tabDone) {
      answer({ clips: [], cursor: undefined });
      return;
    }
    if (tab === undefined) {
      const created = await browser.tabs.create({ active: false, url: 'about:blank', windowId });
      if (created.id === undefined) return close();
      if (closed) {
        void browser.tabs.remove(created.id).catch(() => {});
        return;
      }
      tab = created.id;
      jobs.set(tab, job);
      const search = new URL('/search', SITE);
      // X's Videos tab for the topic, original posts only: replies quoting a video are mostly noise for a topic.
      search.search = new URLSearchParams({
        q: `${topic} filter:native_video -filter:replies`,
        src: 'typed_query',
        f: 'video',
      }).toString();
      search.hash = SEARCH_MARKER;
      await browser.tabs.update(tab, { url: search.href });
      return;
    }
    // The tab is still reading ahead: the page arrives with the prefetch.
  }

  port.onMessage.addListener((value: unknown) => {
    const message = parseMessage(searchPortMessage, value);
    if (message?.type === 'page') void page(message.topic, message.cursor).catch(() => answer());
  });
  port.onDisconnect.addListener(close);
}
