import { clipIdentities, createFeed, createPostActions, createXClient, currentAccount } from '@scrollkit/adapter-x';
import {
  acceptClips,
  CHANNELS,
  OBSERVER_CHANNEL,
  type PlayerTabState,
  parseMessage,
  popupMessage,
  remoteStartMessage,
  SITE,
  timelineMessage,
} from '@scrollkit/protocol';
import { createWatchHistory } from '@scrollkit/storage';
import { browser } from 'wxt/browser';
import { extensionLanguage } from './language';
import { bookmarkFromPlayer, isBookmarkHelper, listenForBookmarkJob } from './native-bookmark';
import { isSearchHelper, listenForNativeResults, openNativeSearch } from './native-search';
import { mountPlayer, type PlayerApp } from './player-app';

export function startContentScript(): void {
  let app: PlayerApp | undefined;
  const client = createXClient();
  const postActions = createPostActions(client, id => app?.redrawActions(id), bookmarkFromPlayer);
  const feed = createFeed({
    client,
    history: createWatchHistory({ identities: clipIdentities, account: () => currentAccount(), storage: browser.storage }),
    openSearch: openNativeSearch,
    onClips: () => app?.refresh(),
    onPost: (id, stats) => postActions.merge(id, stats),
    onStatus: status => app?.feedStatus(status),
  });

  // Registered immediately: X's first timeline responses arrive before the DOM is ready.
  window.addEventListener('message', event => {
    if (isSearchHelper || event.source !== window || event.origin !== SITE) return;
    const data = parseMessage(timelineMessage, event.data);
    if (!data || data.channel !== OBSERVER_CHANNEL) return;
    client.remember(data);
    feed.ingest(acceptClips(data.clips), data.context);
  });

  async function initializePlayer(): Promise<void> {
    await extensionLanguage(locale => app?.language(locale));
    app = mountPlayer({ client, feed, postActions });
  }

  listenForBookmarkJob();
  if (!isBookmarkHelper) {
    if (isSearchHelper) listenForNativeResults();
    else if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', () => void initializePlayer(), { once: true });
    } else void initializePlayer();
  }

  browser.runtime.onMessage.addListener((message: unknown, sender, respond) => {
    if (sender.id !== browser.runtime.id) return undefined;
    if (parseMessage(remoteStartMessage, message)) {
      app?.startRemote();
      respond({ ok: true });
      return undefined;
    }
    const request = parseMessage(popupMessage, message);
    if (request?.channel !== CHANNELS.popup) return undefined;
    if (request.type === 'state') {
      const state: PlayerTabState = app?.state() ?? { site: true, ready: false };
      respond(state);
    } else if (app) {
      if (request.type === 'mini') app.mini();
      else app.open();
      respond({ opened: true });
    }
    return undefined;
  });
}
