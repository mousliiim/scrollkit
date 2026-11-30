/**
 * Bookmarks through X's own button. X now confirms bookmarks with a Relay mutation the content script
 * cannot always reproduce, so the player clicks the native button of the post (on the current page, or
 * in a background helper tab opened by the service worker) and waits for the observed confirmation.
 */

import { nativeButton, nativePost, waitForDOM } from '@scrollkit/adapter-x';
import { BOOKMARK_MARKER, type BookmarkResult, bookmarkObservation, CHANNELS, parseMessage, SITE } from '@scrollkit/protocol';
import { browser } from 'wxt/browser';

export const isBookmarkHelper = location.hash === BOOKMARK_MARKER;

const BUTTON_WAIT_MS = 6500;
const CONFIRMATION_WAIT_MS = 7500;

async function applyNativeBookmark(id: string, desired: boolean | undefined, wait: boolean): Promise<BookmarkResult> {
  function find() {
    const article = nativePost(id);
    const button = nativeButton(article, 'bookmark', true) ?? nativeButton(article, 'bookmark', false);
    return button && !button.disabled ? { button, active: nativeButton(article, 'bookmark', true) === button } : null;
  }

  const target = wait ? await waitForDOM(find, BUTTON_WAIT_MS) : find();
  if (!target) return null;
  const enabled = desired ?? !target.active;
  if (enabled === target.active) return { enabled };
  return new Promise(resolve => {
    const listener = (event: MessageEvent) => {
      if (event.source !== window || event.origin !== SITE) return;
      const result = parseMessage(bookmarkObservation, event.data)?.bookmark;
      if (result?.id === id && result.enabled === enabled) done(result.ok ? { enabled } : { failed: true });
    };
    const timer = setTimeout(() => done({ failed: true }), CONFIRMATION_WAIT_MS);
    function done(result: BookmarkResult) {
      clearTimeout(timer);
      window.removeEventListener('message', listener);
      resolve(result);
    }
    window.addEventListener('message', listener);
    target.button.click();
  });
}

const readResult = (value: unknown): BookmarkResult => {
  if (!value || typeof value !== 'object') return null;
  if ('failed' in value && value.failed === true) return { failed: true };
  return 'enabled' in value && typeof value.enabled === 'boolean' ? { enabled: value.enabled } : null;
};

/** Bookmark requested from the player: native button on this page, else a helper tab. */
export async function bookmarkFromPlayer(postId: string, enabled: boolean | undefined): Promise<{ enabled: boolean } | null> {
  const result =
    (await applyNativeBookmark(postId, enabled, false)) ??
    readResult(
      await browser.runtime.sendMessage({ channel: CHANNELS.bookmark, type: 'open', postId, enabled }).catch(() => null),
    );
  if (result && 'failed' in result) throw new Error('X did not confirm this bookmark.');
  return result;
}

/** In a bookmark helper tab: performs the job assigned by the service worker and reports its result. */
export function listenForBookmarkJob(): void {
  if (!/\/status\/\d+(?:\/|$)/.test(location.pathname)) return;
  void browser.runtime
    .sendMessage({ channel: CHANNELS.bookmark, type: 'ready' })
    .then(async (job: unknown) => {
      const postId = job && typeof job === 'object' && 'postId' in job && typeof job.postId === 'string' ? job.postId : undefined;
      if (!postId) return;
      const enabled =
        job && typeof job === 'object' && 'enabled' in job && typeof job.enabled === 'boolean' ? job.enabled : undefined;
      const result = await applyNativeBookmark(postId, enabled, true).catch((): BookmarkResult => ({ failed: true }));
      await browser.runtime.sendMessage({ channel: CHANNELS.bookmark, type: 'result', result });
    })
    .catch(() => {});
}
