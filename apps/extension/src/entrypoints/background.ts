/**
 * Service worker. Stateless between events except `chrome.storage.session` (remote tab) and the
 * helper-tab jobs that are in flight; Manifest V3 may stop it whenever it is idle.
 */

import {
  bookmarkMessage,
  parseMessage,
  REMOTE_PERMISSION,
  remotePollMessage,
  remoteSetupMessage,
  SITE,
  searchResultsMessage,
  windowMessage,
} from '@scrollkit/protocol';
import { browser } from 'wxt/browser';
import { defineBackground } from 'wxt/utils/define-background';
import { bookmarkInTab, bookmarkTabReply } from '../background/bookmark-tabs';
import { hasRemotePermission, pollRemote, remoteTab, resumeRemoteSetup, setupRemote } from '../background/remote-bridge';
import { connectSearchTabs, nativeSearchResults } from '../background/search-tabs';
import { presentWindow } from '../background/window-presentation';

/** Only the extension popup may enable or disable the phone remote. */
const POPUP_URLS = () => [browser.runtime.getURL('/popup.html')];

export default defineBackground(() => {
  browser.runtime.onConnect.addListener(connectSearchTabs);
  // Chrome's access prompt closes the popup: finish the remote setup the person started once access is granted.
  browser.permissions.onAdded.addListener(permissions => {
    if (permissions.origins?.includes(REMOTE_PERMISSION)) void resumeRemoteSetup();
  });

  browser.runtime.onMessage.addListener((message: unknown, sender, respond) => {
    if (sender.id !== browser.runtime.id || !message || typeof message !== 'object') return undefined;
    const fromX = sender.frameId === 0 && sender.origin === SITE && sender.tab !== undefined;

    const results = parseMessage(searchResultsMessage, message);
    if (results) {
      nativeSearchResults(results, sender);
      return undefined;
    }

    const bookmark = parseMessage(bookmarkMessage, message);
    const windowId = sender.tab?.windowId;
    if (bookmark && fromX && windowId !== undefined) {
      if (bookmark.type !== 'open') {
        respond(bookmarkTabReply(bookmark.type, bookmark.type === 'result' ? bookmark.result : undefined, sender));
        return undefined;
      }
      bookmarkInTab(bookmark.postId, bookmark.enabled, windowId).then(respond, () => respond(null));
      return true;
    }

    const presentation = parseMessage(windowMessage, message);
    if (presentation && fromX && sender.tab?.id !== undefined && windowId !== undefined) {
      const tabId = sender.tab.id;
      const allowed = async () => tabId === (await remoteTab()) && (await hasRemotePermission());
      presentWindow(presentation, tabId, windowId, allowed).then(respond, () => respond({ failed: true }));
      return true;
    }

    const setup = parseMessage(remoteSetupMessage, message);
    if (setup && sender.url && POPUP_URLS().includes(sender.url)) {
      setupRemote(setup).then(respond, () => respond({ enabled: false, offline: true }));
      return true;
    }

    const poll = parseMessage(remotePollMessage, message);
    if (poll && sender.frameId === 0 && sender.tab?.id !== undefined) {
      pollRemote(poll, sender.tab.id).then(respond, () => respond({ offline: true }));
      return true;
    }
    return undefined;
  });
});
