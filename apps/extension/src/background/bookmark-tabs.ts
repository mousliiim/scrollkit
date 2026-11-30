/** Background helper tabs that click X's native bookmark button for the player. */

import { postURL } from '@scrollkit/adapter-x';
import { BOOKMARK_MARKER, type BookmarkJob, type BookmarkResult, isPostId } from '@scrollkit/protocol';
import { type Browser, browser } from 'wxt/browser';

interface Job extends BookmarkJob {
  resolve(result: BookmarkResult): void;
  started: boolean;
}

/** In-flight jobs by helper tab id. Lost if the worker stops, which also closes their tabs' purpose. */
const jobs = new Map<number, Job>();
const JOB_TIMEOUT_MS = 18000;

export async function bookmarkInTab(postId: string, enabled: boolean | undefined, windowId: number): Promise<BookmarkResult> {
  if (!isPostId(postId)) return null;
  const tab = await browser.tabs.create({ windowId, active: false, url: 'about:blank' });
  const tabId = tab.id;
  if (tabId === undefined) return null;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    return await new Promise<BookmarkResult>((resolve, reject) => {
      jobs.set(tabId, { postId, enabled, resolve, started: false });
      timeout = setTimeout(() => resolve(jobs.get(tabId)?.started ? { failed: true } : null), JOB_TIMEOUT_MS);
      browser.tabs.update(tabId, { url: postURL(postId) + BOOKMARK_MARKER }).catch(reject);
    }).catch(() => null);
  } finally {
    clearTimeout(timeout);
    jobs.delete(tabId);
    await browser.tabs.remove(tabId).catch(() => {});
  }
}

/** Handles `ready` and `result` messages from a helper tab. */
export function bookmarkTabReply(
  type: 'ready' | 'result',
  result: unknown,
  sender: Browser.runtime.MessageSender,
): BookmarkJob | null {
  const job = sender.tab?.id === undefined ? undefined : jobs.get(sender.tab.id);
  if (!job || !sender.url) return null;
  const id = new URL(sender.url).pathname.match(/\/status\/(\d+)(?:\/|$)/)?.[1];
  if (id !== job.postId) return null;
  if (type === 'ready' && !job.started) {
    job.started = true;
    return { postId: job.postId, enabled: job.enabled };
  }
  if (type === 'result' && job.started) {
    const value = result && typeof result === 'object' ? result : {};
    job.resolve(
      'failed' in value && value.failed === true
        ? { failed: true }
        : 'enabled' in value && typeof value.enabled === 'boolean'
          ? { enabled: value.enabled }
          : null,
    );
  }
  return null;
}
