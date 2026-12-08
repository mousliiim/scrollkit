// biome-ignore-all lint/correctness/noComponentHookFactories: shortcut handlers are keyed by KeyboardEvent.key names (ArrowUp, Escape…), not React components.
/**
 * The player application of an x.com tab: wires the media deck, the conversation, the window
 * controller, keyboard shortcuts, theme and the phone remote around the Shadow DOM view.
 */

import {
  createAboutSource,
  createReplySource,
  extractHomePosts,
  type Feed,
  type FeedSession,
  type HomePost,
  isXRequestError,
  type PostActions,
  postURL,
  X_PLATFORM_ID,
  type XClient,
  xAdapter,
  xCaptions,
  xDescriptor,
  xMediaDescriptor,
} from '@scrollkit/adapter-x';
import {
  type ConversationReply,
  createConversation,
  createMediaDeck,
  createPlayerWindow,
  handlePlayerKeys,
  type ShortcutCommands,
} from '@scrollkit/core';
import type { Language } from '@scrollkit/i18n';
import { refreshLanguage } from '@scrollkit/i18n/dom';
import {
  CHANNELS,
  type Clip,
  type DiscoveryCommand,
  isDiscoveryCommand,
  type PlayerTabState,
  type PostActionCommand,
  type PostError,
  type PostResult,
  REMOTE_HISTORY_LIMIT,
  REMOTE_UP_NEXT_LIMIT,
  type RemoteCommand,
  remoteTopic,
  type Seed,
  WINDOW_STATES,
} from '@scrollkit/protocol';
import { readFlag, readSetting, saveSetting } from '@scrollkit/storage';
import { browser } from 'wxt/browser';
import { translatedCaptions } from '../player-view/caption-translate';
import {
  createPlayerView,
  type FeedPost,
  type FeedStatus,
  type MediaItem,
  type MediaListStatus,
  type PlayerView,
} from '../player-view/player';
import { REPLIES_SPEEDS } from '../player-view/template';
import { createTranslator, setTranslationTarget } from '../player-view/translate';
import { saveLanguage } from './language';
import { mountLaunchers, postSeed } from './launcher';
import { createRemoteRelay } from './remote-relay';

/** Where accounts are based ("About this account"), by handle: `chrome.storage.local`, two weeks. */
const ACCOUNT_ABOUT_KEY = 'scrollkit-account-about';

const THEMES = new Set(['system', 'light', 'dark']);
/** A momentary speed requested by a phone expires unless the phone keeps holding. */
const PREVIEW_LEASE_MS = 3500;
const MAX_POST_RESULTS = 8;

export interface PlayerServices {
  client: XClient;
  feed: Feed;
  postActions: PostActions;
}

export interface PlayerApp {
  refresh(): void;
  redrawActions(id: string): void;
  language(locale: Language): void;
  feedStatus(status: { loading: boolean }): void;
  state(): PlayerTabState;
  open(): void;
  /** Opens the player and moves it to the mini player when the browser allows it without a page gesture. */
  mini(): void;
  startRemote(): void;
}

const present = (type: 'state' | 'enter' | 'leave', restore?: string) =>
  browser.runtime
    .sendMessage({
      channel: CHANNELS.window,
      type,
      ...(restore && (WINDOW_STATES as readonly string[]).includes(restore) && { restore }),
    })
    .then((result: unknown) => (result && typeof result === 'object' ? result : undefined));

export function mountPlayer({ client, feed, postActions }: PlayerServices): PlayerApp {
  const system = matchMedia('(prefers-color-scheme: dark)');
  let theme = readSetting('theme', 'dark');
  if (!THEMES.has(theme)) theme = 'system';
  let session: FeedSession | undefined;
  let launcher: HTMLButtonElement | undefined;
  let usedLauncher: HTMLElement | undefined;
  let previewLease: { owner: Window; id: number } | undefined;
  const postResults = new Map<string, PostResult>();
  let open = false;
  let screenConnected = false;
  let screenAudio = false;
  let remoteLink: 'off' | 'online' | 'offline' = 'off';
  /** Videos played in this session, most recent first (bounded). */
  let watched: { clip: Clip; at: number }[] = [];
  const HISTORY_LIMIT = 60;
  /** Videos listed in "Up next": the loaded clips after the active one, in feed order. */
  const UP_NEXT_LIMIT = 12;
  let cinema = readFlag('cinema');
  let ambient = readFlag('ambient');

  /** A row of "Up next" or "History": what X sent with the post, and the reader's own actions on it. */
  function mediaItem(clip: Clip, extra: Partial<MediaItem> = {}): MediaItem {
    const stats = { ...clip.stats, ...postActions.read(clip.postId)?.stats };
    return {
      key: clip.key,
      name: clip.name ?? '',
      handle: clip.user,
      text: clip.text ?? '',
      poster: clip.poster,
      duration: clip.duration,
      date: clip.date,
      preview: clip.variants.at(-1)?.url ?? clip.url,
      like: stats.like,
      repost: stats.repost,
      bookmark: stats.bookmark,
      url: postURL(clip.postId),
      profileURL: clip.user ? xAdapter.profileURL(clip.user) : undefined,
      ...extra,
    };
  }

  /** "Up next": the loaded clips after the active one, why there are no more, and where they come from. */
  function upNextState() {
    const clips: Clip[] = [];
    for (let offset = 1; offset <= UP_NEXT_LIMIT; offset++) {
      const clip = deck.neighbor(offset);
      if (!clip) break;
      clips.push(clip);
    }
    // After the rows: more are on the way, X failed, or this feed has nothing more for now.
    const status: MediaListStatus =
      !session || !deck.clip()
        ? session?.loading && !session.failed
          ? 'loading'
          : 'idle'
        : session.loading
          ? clips.length < UP_NEXT_LIMIT
            ? 'loading'
            : 'idle'
          : session.failed && !clips.length
            ? 'error'
            : clips.length
              ? 'idle'
              : 'end';
    const discovery = session?.discovery;
    const source =
      discovery?.command === 'search'
        ? 'search'
        : discovery?.command === 'shuffle'
          ? 'shuffle'
          : session?.seed
            ? 'related'
            : session?.context === '/home'
              ? 'home'
              : 'page';
    return { clips, status, source, topic: discovery?.command === 'search' ? discovery.topic : '' } as const;
  }

  const UP_NEXT_ORIGINS = {
    search: 'Search “{topic}” · X',
    shuffle: 'Random feed · X',
    related: 'Related videos · X',
    home: 'Home · X',
    page: 'This X page',
  } as const;

  function renderUpNext(): void {
    const { clips, status, source, topic } = upNextState();
    view.searchBar(searchable(), topic);
    view.upNext(
      clips.map(clip => mediaItem(clip)),
      UP_NEXT_ORIGINS[source],
      source === 'search' ? { topic } : undefined,
      status,
    );
  }

  // "X feed" panel: the reader's home timeline, read when the panel opens and as it scrolls.
  /** Opening the panel again after this long starts from the newest posts. */
  const HOME_STALE_MS = 10 * 60_000;
  let homePosts: HomePost[] = [];
  let homeCursor: string | undefined;
  let homeState: FeedStatus = 'idle';
  let homeLoadedAt = 0;
  let homeRequest = 0;
  const feedOpen = () => view.panel() === 'x-feed';
  /** A post of the X feed opened with its replies ("post view"), over the feed. */
  let thread: {
    id: string;
    replies: ConversationReply[];
    cursor: string | undefined;
    state: FeedStatus;
  } | null = null;
  let threadRequest = 0;

  function feedPost(post: HomePost): FeedPost {
    const stats = { ...post.stats, ...postActions.read(post.id)?.stats };
    return {
      id: post.id,
      name: post.name,
      handle: post.handle,
      avatar: post.avatar,
      verified: post.verified,
      verifiedType: post.verifiedType,
      account: {
        handle: post.handle,
        name: post.name,
        avatar: post.avatar,
        bio: post.bio,
        followers: post.followers,
        following: post.following,
        joined: post.joined,
        location: post.location,
        verified: post.verified,
        verifiedType: post.verifiedType,
        banner: post.banner,
      },
      text: post.text,
      lang: post.lang,
      date: post.date,
      url: postURL(post.id),
      profileURL: xAdapter.profileURL(post.handle),
      repostedBy: post.repostedBy,
      media: post.media,
      playable: post.clips.length > 0,
      quote: post.quote && { ...post.quote, url: postURL(post.quote.id) },
      like: stats.like,
      bookmark: stats.bookmark,
      likeCount: stats.likeCount,
      repostCount: stats.repostCount,
      replyCount: stats.replyCount,
    };
  }

  function replyPost(reply: ConversationReply): FeedPost {
    const stats = { ...reply.stats, ...postActions.read(reply.id)?.stats };
    return {
      id: reply.id,
      name: reply.name,
      handle: reply.handle,
      avatar: reply.avatar,
      verified: reply.verified === true,
      verifiedType: reply.verifiedType,
      account: reply,
      text: reply.text,
      lang: reply.lang,
      date: reply.date,
      url: postURL(reply.id),
      profileURL: reply.handle ? xAdapter.profileURL(reply.handle) : undefined,
      media: [],
      playable: false,
      reply: true,
      nested: reply.nested,
      like: stats.like,
      bookmark: stats.bookmark,
      likeCount: stats.likeCount ?? reply.likeCount,
      repostCount: stats.repostCount ?? reply.repostCount,
      replyCount: stats.replyCount,
    };
  }

  function renderThread(top = false): void {
    const post = thread && homePosts.find(item => item.id === thread?.id);
    if (!thread || !post) {
      view.feedThread(null, 'idle');
      return;
    }
    view.feedThread([{ ...feedPost(post), focus: true }, ...thread.replies.map(replyPost)], thread.state, top);
  }

  function openThread(id: string): void {
    if (!homePosts.some(post => post.id === id)) return;
    thread = { id, replies: [], cursor: undefined, state: 'idle' };
    renderThread(true);
    void loadThread(true);
  }

  function closeThread(): void {
    thread = null;
    threadRequest++;
    view.feedThread(null, 'idle');
  }

  /** The next page of replies of the open post (the first one when `first`). */
  async function loadThread(first = false): Promise<void> {
    const current = thread;
    if (!current || current.state === 'loading' || (!first && !current.cursor)) return;
    const request = ++threadRequest;
    current.state = 'loading';
    renderThread();
    try {
      const known = new Map(current.replies.map(reply => [reply.id, reply]));
      const result = await replySource.load(current.id, current.cursor, known);
      if (request !== threadRequest || thread !== current) return;
      if (result.stats) postActions.merge(current.id, result.stats);
      if (!result.page) throw new Error('not a conversation');
      const fresh = result.page.replies.filter(reply => !known.has(reply.id));
      for (const reply of fresh) postActions.merge(reply.id, reply.stats);
      current.replies.push(...fresh);
      current.cursor = result.page.cursor;
      current.state = fresh.length && current.cursor ? 'idle' : 'end';
    } catch {
      if (request !== threadRequest || thread !== current) return;
      current.state = 'error';
    }
    renderThread();
  }

  function renderHome(top = false): void {
    view.homeFeed(homePosts.map(feedPost), homeState, top);
  }

  async function loadHome(reset: boolean): Promise<void> {
    if (!reset && (homeState === 'loading' || !homeCursor)) {
      renderHome();
      return;
    }
    const request = ++homeRequest;
    homeState = 'loading';
    renderHome(reset);
    let page: ReturnType<typeof extractHomePosts> = null;
    try {
      const payload = await client.read('HomeTimeline', {
        count: 20,
        includePromotedContent: false,
        latestControlAvailable: true,
        withCommunity: true,
        ...(!reset && homeCursor ? { cursor: homeCursor } : { requestContext: 'launch' }),
      });
      page = extractHomePosts(payload);
    } catch {
      page = null;
    }
    if (request !== homeRequest) return;
    if (!page) {
      homeState = 'error';
      renderHome();
      return;
    }
    for (const post of page.posts) postActions.merge(post.id, post.stats);
    const known = new Set(reset ? [] : homePosts.map(post => post.id));
    const fresh = page.posts.filter(post => !known.has(post.id));
    homePosts = reset ? fresh : [...homePosts, ...fresh];
    homeCursor = page.cursor;
    if (reset) homeLoadedAt = Date.now();
    homeState = fresh.length && homeCursor ? 'idle' : 'end';
    renderHome(reset);
  }

  function toggleFeed(force = !feedOpen(), focus = true): void {
    if (force) {
      conversation.setOpen(false, false);
      if (!homePosts.length || Date.now() - homeLoadedAt > HOME_STALE_MS) void loadHome(true);
      else renderHome();
    }
    view.toggleFeed(force, focus);
  }

  function playFeedPost(id: string): void {
    const clip = homePosts.find(post => post.id === id)?.clips[0];
    if (clip) start(clip, undefined, undefined, false);
  }

  async function feedAction(kind: 'like' | 'bookmark', id: string): Promise<void> {
    const stats = homePosts.find(item => item.id === id)?.stats ?? thread?.replies.find(item => item.id === id)?.stats;
    if (!stats) return;
    postActions.merge(id, stats);
    const enabled = postActions.read(id)?.stats[kind] !== true;
    const result = await togglePost(kind, id, enabled);
    if (kind === 'bookmark' && result !== undefined) {
      view.message(result ? 'Added to your bookmarks.' : 'Removed from your bookmarks.');
    }
  }

  /** A clip of the feed or of the history, by key. */
  function clipByKey(key: string): Clip | undefined {
    const index = deck.find(key);
    return index >= 0 ? deck.neighbor(index - deck.index()) : watched.find(item => item.clip.key === key)?.clip;
  }

  /** Like or bookmark a video from its row menu: its state is known from the feed, so X is asked only to change it. */
  async function clipAction(kind: 'like' | 'bookmark', key: string): Promise<void> {
    const clip = clipByKey(key);
    if (!clip) return;
    postActions.merge(clip.postId, clip.stats);
    const enabled = postActions.read(clip.postId)?.stats[kind] !== true;
    const result = await togglePost(kind, clip.postId, enabled);
    if (kind === 'bookmark' && result !== undefined) {
      view.message(result ? 'Added to your bookmarks.' : 'Removed from your bookmarks.');
    }
  }

  function toggleAmbient(): void {
    ambient = !ambient;
    saveSetting('ambient', ambient);
    view.ambient(ambient);
    view.searchBar(searchable(), '');
  }

  function setCinema(value = !cinema): void {
    cinema = value;
    saveSetting('cinema', cinema);
    view.cinema(cinema, true);
  }

  /**
   * The side column shows one panel, and the view is the only record of which one: clicks, shortcuts, phone
   * commands and a new session all go through it, so the history never stays "open" behind the replies.
   */
  const historyOpen = () => view.panel() === 'history';

  /** Shows a panel of the side column; `null` collapses the panel area on narrow windows. */
  function showPanel(name: 'up-next' | 'history' | null, focus = false): void {
    if (name === 'history') {
      toggleHistory(true, focus);
      return;
    }
    if (conversation.isOpen()) conversation.setOpen(false, false);
    view.toggleUpNext(name === 'up-next', focus);
  }

  function renderHistory(): void {
    const current = deck.clip()?.key;
    view.history(
      watched.map(({ clip, at }) =>
        mediaItem(clip, {
          watchedAt: at,
          date: undefined,
          state: clip.key === current ? 'current' : deck.find(clip.key) >= 0 ? undefined : 'elsewhere',
        }),
      ),
    );
  }

  function remember(clip: Clip): void {
    watched = [{ clip, at: Date.now() }, ...watched.filter(item => item.clip.key !== clip.key)].slice(0, HISTORY_LIMIT);
    if (historyOpen()) renderHistory();
  }

  function toggleHistory(force = !historyOpen(), focus = true): void {
    if (force) {
      conversation.setOpen(false, false);
      renderHistory();
    }
    view.toggleHistory(force, focus);
  }

  /**
   * Plays a clip by its key (Up next, History, the phone's history). A video of an earlier feed starts a new feed
   * around it, like opening it from X; the focus stays in the list it was chosen from.
   */
  function playClip(key: string): void {
    if (deck.clip()?.key === key) return;
    const target = deck.find(key);
    if (target >= 0) {
      deck.step(target - deck.index());
      return;
    }
    const earlier = watched.find(item => item.clip.key === key)?.clip;
    if (earlier) start(earlier, undefined, undefined, false);
  }

  const translator = createTranslator();
  // Captions in the original language or translated into the reader's; the menu follows the video on screen.
  const captions = translatedCaptions(xCaptions, translator, video => {
    if (video === deck.video()) view.captionDetails(captions.details(video));
  });

  const view: PlayerView = createPlayerView(
    {
      play: () => deck.togglePlay(),
      volume: () => deck.toggleMute(),
      setVolume: value => deck.setVolume(value),
      seek: time => deck.seek(time),
      scrub: time => deck.scrub(time),
      scroll: () => deck.onScroll(),
      up: () => deck.step(-1),
      down: () => deck.step(1),
      quality: value => deck.setQuality(value),
      download: () => void deck.download(),
      speed: value => deck.setRate(Number(value)),
      speedPreview: value => deck.previewRate(value),
      'loop-start': () => deck.loop('start'),
      'loop-end': () => deck.loop('end'),
      'loop-clear': () => deck.loop('clear'),
      theme: setTheme,
      language: value => void saveLanguage(value),
      float: () => void windowController.toggle(),
      fullscreen: () => void windowController.fullscreen(),
      'fullscreen-comments': () => conversation.toggleFullscreenComments(),
      'fullscreen-comments-pause': () => conversation.toggleFullscreenCommentsPause(),
      resize: name => windowController.resize(name),
      fit: value => windowController.fit(value),
      framing: () => windowController.toggleFit(),
      'auto-next': () => deck.toggleAutoNext(),
      ambient: toggleAmbient,
      search: topic => searchTopic(topic),
      captions: () => deck.toggleCaptions(),
      'caption-mode': mode => setCaptionMode(mode),
      'caption-target': code => setTranslationLanguage(code),
      cinema: () => setCinema(),
      'up-next': () => showPanel('up-next'),
      shuffle: () => shuffle(),
      'up-next-item': key => playClip(key),
      'clip-like': key => void clipAction('like', key),
      'clip-bookmark': key => void clipAction('bookmark', key),
      'clip-copy': key => {
        const clip = clipByKey(key);
        if (clip) void sharePost(clip.postId);
      },
      'history-remove': key => {
        watched = watched.filter(item => item.clip.key !== key);
        renderHistory();
        remote.sync();
      },
      // The chevron disappears with the panel: the focus moves to the tab that opens it again.
      'collapse-panel': () => showPanel(null, true),
      split: (value, commit) => windowController.split(value, commit),
      // A tab selects its panel; R toggles the replies.
      replies: () => {
        if (!conversation.isOpen()) conversation.setOpen(true, false);
      },
      history: () => toggleHistory(true),
      'x-feed': () => toggleFeed(true),
      'feed-play': id => playFeedPost(id),
      'feed-like': id => void feedAction('like', id),
      'feed-bookmark': id => void feedAction('bookmark', id),
      'feed-refresh': () => void loadHome(true),
      'feed-more': () => void loadHome(false),
      'feed-thread': id => openThread(id),
      'feed-thread-close': () => closeThread(),
      'feed-thread-more': () => void loadThread(),
      'history-item': key => playClip(key),
      more: () => void conversation.more(),
      auto: () => conversation.toggleAuto(),
      'replies-speed': value => setRepliesSpeed(value),
      like: () => void togglePost('like'),
      repost: () => void togglePost('repost'),
      bookmark: () => void togglePost('bookmark'),
      share: () => void sharePost(),
      retry: () => void feed.replenish(deck.index(), true),
      close,
    },
    {
      // Where accounts are based: looked up only for authors on screen, paced and cached by the adapter.
      about: xDescriptor.capabilities.includes('account-about')
        ? createAboutSource(client, {
            // Countries are public and rarely change: kept two weeks in the extension's own storage, never sent.
            store: {
              read: async () => (await browser.storage.local.get(ACCOUNT_ABOUT_KEY))[ACCOUNT_ABOUT_KEY],
              write: entries => browser.storage.local.set({ [ACCOUNT_ABOUT_KEY]: entries }),
            },
          })
        : undefined,
      translator,
      replyActions: xDescriptor.capabilities.includes('like')
        ? { read: id => postActions.read(id), toggle: (id, kind) => void togglePost(kind, id) }
        : undefined,
      clipActions: {
        like: xDescriptor.capabilities.includes('like'),
        bookmark: xDescriptor.capabilities.includes('bookmark'),
        share: xDescriptor.capabilities.includes('share'),
      },
    },
  );

  const deck = createMediaDeck(
    view,
    {
      onSlide(clip) {
        remember(clip);
        view.captionDetails(captions.details(deck.video()));
        renderUpNext();
        remote.sync();
        routeDisplay(screenConnected, screenAudio);
        feed.mark(clip);
        redrawActions(clip.postId);
        conversation.setClip(clip.postId);
        void feed.replenish(deck.index());
      },
      onPlayback: () => {
        // Play, pause or seek on the video shown: the comments follow that clip, whatever happened before.
        conversation.setClip(deck.clip()?.postId);
        conversation.syncScroll();
      },
      onEnd: () => void feed.replenish(deck.index(), true),
      onSync: () => remote.sync(),
    },
    captions,
  );

  /** Captions menu: off, original, or translated (the click lets Chrome download the language model). */
  function setCaptionMode(mode: string): void {
    if (mode === 'off') {
      deck.setCaptions(false);
      return;
    }
    const translated = mode === 'translated';
    const original = captions.details(deck.video())?.original;
    if (translated && original) translator.prepare(original);
    if (captions.translating() !== translated) {
      captions.setTranslating(translated);
      captions.retry();
      deck.reloadCaptions();
    }
    deck.setCaptions(true);
    view.captionDetails(captions.details(deck.video()));
  }

  /** The reader's translation language: captions, and the "Translate" buttons of posts and replies. */
  function setTranslationLanguage(code: string): void {
    setTranslationTarget(code);
    refreshLanguage(view.shadow);
    const original = captions.details(deck.video())?.original;
    if (original) translator.prepare(original);
    captions.setTranslating(true);
    captions.retry();
    deck.reloadCaptions();
    deck.setCaptions(true);
    view.captionDetails(captions.details(deck.video()));
  }
  const replySource = createReplySource(client);
  const conversation = createConversation({
    replies: {
      async load(id, cursor, known) {
        const result = await replySource.load(id, cursor, known);
        // Replies carry their own state on X: like, repost and bookmark them like the post.
        for (const reply of result.page?.replies ?? []) postActions.merge(reply.id, reply.stats);
        // The conversation carries the post author's full profile: the author's card shows it.
        if (result.author) view.postAuthor(id, result.author);
        return result;
      },
    },
    view,
    onPostStats: (id, stats) => postActions.merge(id, stats),
    currentVideo: deck.video,
    align: () => deck.jump(),
  });
  const windowController = createPlayerWindow({
    view,
    deck,
    handleKeys,
    isOpen: () => open,
    onMove: () => {
      conversation.syncScroll();
      remote.rebind();
    },
    onFullscreen: active => conversation.setFullscreen(active),
    present,
  });

  const remoteActions: Record<Exclude<RemoteCommand, object>, () => void> = {
    previous: () => deck.step(-1),
    next: () => deck.step(1),
    'toggle-play': () => deck.togglePlay(),
    'toggle-mute': () => deck.toggleMute(),
    rewind: () => deck.scrub(-5),
    forward: () => deck.scrub(5),
    slower: () => deck.setRate(deck.rate() - 0.1),
    faster: () => deck.setRate(deck.rate() + 0.1),
    'reset-speed': () => deck.setRate(1),
    replies: () => conversation.setOpen(!conversation.isOpen(), false),
    'replies-auto': () => conversation.toggleAuto(),
    'replies-up': () => conversation.step(-1),
    'replies-down': () => conversation.step(1),
    fullscreen: () => void windowController.remoteFullscreen(),
    'fullscreen-comments': () => conversation.toggleFullscreenComments(),
    'fullscreen-comments-pause': () => conversation.toggleFullscreenCommentsPause(),
    fit: () => windowController.fit('contain'),
    fill: () => windowController.fit('fill'),
    'auto-next': () => deck.toggleAutoNext(),
    captions: () => deck.toggleCaptions(),
    'phone-replies-more': () => void conversation.phoneMore(),
  };

  function clearPreviewLease(): void {
    if (previewLease) previewLease.owner.clearTimeout(previewLease.id);
    previewLease = undefined;
  }

  function previewFromPhone(rate: number | null): void {
    clearPreviewLease();
    deck.previewRate(rate ?? undefined);
    const owner = view.host.ownerDocument.defaultView;
    if (rate === null || !owner) return;
    previewLease = { owner, id: owner.setTimeout(() => previewFromPhone(null), PREVIEW_LEASE_MS) };
  }

  /** Media descriptor of a clip for the external screens (the relay applies the platform's delivery policy). */
  function descriptorOf(item: Clip | undefined, duration?: number) {
    return item ? xMediaDescriptor({ ...item, ...(duration && Number.isFinite(duration) && { duration }) }) : undefined;
  }

  function routeDisplay(connected: boolean, audio: boolean): void {
    screenConnected = connected;
    screenAudio = audio;
    conversation.setScreen(connected);
    deck.screenAudio(audio && Boolean(deck.clip() && !deck.clip()?.screenRestricted));
    view.remote({ link: remoteLink, screen: connected });
  }

  /** "Up next" for phones: the same rows as the player's list, in feed order. */
  function phoneUpNext() {
    const { clips, status, source, topic } = upNextState();
    return {
      source,
      topic,
      phase: status,
      items: clips.slice(0, REMOTE_UP_NEXT_LIMIT).map(clip => {
        const stats = { ...clip.stats, ...postActions.read(clip.postId)?.stats };
        return {
          key: clip.key,
          author: clip.user,
          name: clip.name ?? '',
          text: (clip.text ?? '').slice(0, 160),
          poster: clip.poster,
          duration: clip.duration,
          like: stats.like === true,
          repost: stats.repost === true,
          bookmark: stats.bookmark === true,
        };
      }),
    };
  }

  function remoteState() {
    const video = deck.video();
    const clip = deck.clip();
    const engagement = postActions.read(clip?.postId);
    const captions = deck.captions();
    const descriptor =
      screenConnected && clip && video && !clip.screenRestricted ? descriptorOf(clip, video.duration) : undefined;
    const upcoming = descriptor
      ? (
          [
            ['next', deck.neighbor(1)],
            ['previous', deck.neighbor(-1)],
          ] as const
        ).flatMap(([role, item]) => {
          const next = item && !item.screenRestricted ? descriptorOf(item) : undefined;
          return next ? [{ role, descriptor: next }] : [];
        })
      : [];
    const media =
      descriptor && clip && video
        ? {
            descriptor,
            upcoming,
            key: descriptor.key,
            jump: deck.seekVersion(),
            time: video.currentTime,
            duration: video.duration,
            fit: view.host.dataset.fit,
            text: clip.text,
            author: clip.user,
            name: clip.name,
            avatar: clip.avatar,
            date: clip.date,
            likeCount: engagement?.stats.likeCount ?? clip.stats?.likeCount,
            repostCount: engagement?.stats.repostCount ?? clip.stats?.repostCount,
            bookmarkCount: engagement?.stats.bookmarkCount ?? clip.stats?.bookmarkCount,
            stalled: video.readyState < 3 || video.seeking,
            subtitle: captions.cue,
            loop: video.loop,
            screenComment: conversation.fullscreenReply(),
            commentSize: conversation.fullscreenCommentSize(),
            commentTransparency: conversation.fullscreenCommentTransparency(),
          }
        : screenConnected && video
          ? { unavailable: true }
          : null;
    return {
      ready: open,
      playable: Boolean(video),
      paused: video?.paused,
      muted: deck.isMuted(),
      volume: video?.volume,
      rate: video?.playbackRate ?? deck.rate(),
      rateTarget: deck.rate(),
      replies: conversation.isOpen(),
      autoReplies: conversation.isAuto(),
      discovery: discoveryStatus(),
      fit: view.host.dataset.fit,
      fullscreen: windowController.fullscreenActive(),
      fullscreenFailed: windowController.fullscreenFailed(),
      fullscreenComments: conversation.fullscreenComments(),
      fullscreenCommentSize: conversation.fullscreenCommentSize(),
      fullscreenCommentTransparency: conversation.fullscreenCommentTransparency(),
      fullscreenCommentSpeed: conversation.fullscreenCommentSpeed(),
      fullscreenCommentsPaused: conversation.fullscreenCommentsPaused(),
      autoNext: deck.autoNext(),
      captions: captions.enabled,
      captionsAvailable: captions.available,
      comments: conversation.phoneComments(),
      post:
        engagement && clip
          ? {
              id: clip.postId,
              author: clip.user,
              name: clip.name,
              text: clip.text,
              poster: clip.poster,
              avatar: clip.avatar,
              date: clip.date,
              url: postURL(clip.postId),
              profileURL: clip.user ? xAdapter.profileURL(clip.user) : '',
              replyCount: clip.replyCount ?? engagement.stats.replyCount,
              ...engagement.stats,
              pending: [...engagement.pending],
            }
          : null,
      platform: { id: xDescriptor.id, name: xDescriptor.name, capabilities: xDescriptor.capabilities },
      postResults: [...postResults.values()],
      key: clip?.key ?? '',
      time: video?.currentTime,
      duration: video?.duration,
      stalled: video ? video.readyState < 3 || video.seeking : false,
      zoom: video ? view.tools.zoomState() : null,
      panel: view.visiblePanel(),
      upNext: phoneUpNext(),
      history: watched.slice(0, REMOTE_HISTORY_LIMIT).map(({ clip, at }) => {
        const stats = { ...clip.stats, ...postActions.read(clip.postId)?.stats };
        return {
          key: clip.key,
          author: clip.user,
          name: clip.name ?? '',
          text: (clip.text ?? '').slice(0, 160),
          poster: clip.poster,
          duration: clip.duration,
          at,
          current: clip.key === deck.clip()?.key,
          available: deck.find(clip.key) >= 0,
          like: stats.like === true,
          repost: stats.repost === true,
          bookmark: stats.bookmark === true,
        };
      }),
      media,
    };
  }

  function executeRemote(command: RemoteCommand): void {
    if (!open) return;
    view.activity();
    if (typeof command === 'string') {
      remoteActions[command]();
      return;
    }
    switch (command.command) {
      case 'speed':
        clearPreviewLease();
        deck.setRate(command.rate);
        break;
      case 'speed-preview':
        previewFromPhone(command.rate);
        break;
      case 'volume':
        deck.setVolume(command.volume);
        break;
      case 'comment-size':
        conversation.setFullscreenCommentSize(command.value);
        break;
      case 'comment-transparency':
        conversation.setFullscreenCommentTransparency(command.value);
        break;
      case 'comment-speed':
        conversation.setFullscreenCommentSpeed(command.value);
        break;
      case 'phone-replies':
        conversation.setPhoneOpen(command.open);
        break;
      case 'post-action':
        void applyPhonePostAction(command);
        break;
      case 'history-play':
        playClip(command.key);
        break;
      case 'seek':
        // A seek meant for a video that already left the screen is dropped, never applied to the next one.
        if (deck.clip()?.key === command.key) deck.seek(command.time);
        break;
      case 'zoom':
        view.tools.zoomTo(command.scale, command.x, command.y);
        break;
      case 'scroll':
        view.scrollPanel(command.delta);
        break;
      default:
        if (isDiscoveryCommand(command)) start(null, undefined, command);
    }
  }

  const remote = createRemoteRelay(view.host, remoteState, executeRemote, routeDisplay, link => {
    remoteLink = link;
    view.remote({ link, screen: screenConnected });
  });
  const shuffleButton = view.shadow.querySelector<HTMLElement>('[data-action="shuffle"]');
  if (shuffleButton) shuffleButton.hidden = !xDescriptor.capabilities.includes('shuffle');
  document.body.append(view.host);
  launcher = mountLaunchers(feed, (seed, source) => start(seed, source));
  applyTheme();
  view.ambient(ambient);
  view.cinema(cinema, true);
  setRepliesSpeed(readSetting('replies-speed', '1'), false);
  system.addEventListener('change', applyTheme);

  const commands: ShortcutCommands = {
    ArrowUp: () => deck.step(-1),
    ArrowDown: () => deck.step(1),
    ArrowLeft: event => (event.shiftKey ? deck.setRate(deck.rate() - 0.25) : deck.scrub(-5)),
    ArrowRight: event => (event.shiftKey ? deck.setRate(deck.rate() + 0.25) : deck.scrub(5)),
    j: () => deck.step(1),
    k: () => deck.step(-1),
    '0': () => deck.setRate(1),
    ' ': () => deck.togglePlay(),
    m: () => deck.toggleMute(),
    f: () => void windowController.fullscreen(),
    p: () => void windowController.toggle(),
    z: () => windowController.resizeNext(),
    v: () => windowController.toggleFit(),
    r: () => conversation.setOpen(!conversation.isOpen(), false),
    h: () => toggleHistory(),
    x: () => toggleFeed(),
    // Same conditions as the cinema button: no preference is saved where cinema has no visible effect.
    c: () => {
      if (view.cinemaAvailable()) setCinema();
    },
    a: () => conversation.toggleAuto(),
    t: () => setTheme(effectiveTheme() === 'light' ? 'dark' : 'light'),
    '?': () => view.help(),
    s: () => view.tools.capture(),
    d: () => view.tools.toggleDraw(),
    '+': () => view.tools.zoomStep(1),
    '=': () => view.tools.zoomStep(1),
    '-': () => view.tools.zoomStep(-1),
    '/': () => view.focusSearch(),
    Escape: () => {
      if (windowController.presenting()) void windowController.remoteFullscreen(false);
      else if (conversation.isOpen()) conversation.setOpen(false);
      else if (historyOpen()) toggleHistory(false);
      else if (feedOpen() && thread) closeThread();
      else if (feedOpen()) toggleFeed(false);
      else if (view.panelCollapsible()) view.toggleUpNext(false, true);
      else if (windowController.active()) windowController.closeMini();
      else close();
    },
  };
  window.addEventListener('keydown', handleKeys, true);
  // X keeps playing its own videos underneath; pause them while the in-tab player is open.
  document.addEventListener(
    'play',
    event => {
      if (
        open &&
        !windowController.active() &&
        event.target instanceof HTMLMediaElement &&
        !event.composedPath().includes(view.host)
      ) {
        event.target.pause();
      }
    },
    true,
  );

  function effectiveTheme(): 'light' | 'dark' {
    return theme === 'system' ? (system.matches ? 'dark' : 'light') : theme === 'light' ? 'light' : 'dark';
  }

  function applyTheme(): void {
    view.appearance(theme, effectiveTheme());
  }

  function setRepliesSpeed(value: string, save = true): void {
    const speed = (REPLIES_SPEEDS as readonly string[]).includes(value) ? value : '1';
    if (save) saveSetting('replies-speed', speed);
    view.repliesSpeed(Number(speed));
  }

  function setTheme(value: string): void {
    if (!THEMES.has(value)) return;
    theme = value;
    saveSetting('theme', theme);
    applyTheme();
  }

  function handleKeys(event: KeyboardEvent): void {
    if (!open) return;
    // Drawing owns undo, redo and its tool digits (Ctrl+Z is otherwise left to the page).
    if (!(windowController.active() && event.currentTarget === window) && view.tools.handleKey(event)) return;
    handlePlayerKeys(event, { view, commands, floating: windowController.active() });
  }

  function redrawActions(id: string): void {
    if (open && deck.clip()?.postId === id) view.engagement(postActions.read(id));
    if (open) view.replies.redraw(id);
    if (historyOpen() && watched.some(({ clip }) => clip.postId === id)) renderHistory();
    if (feedOpen() && homePosts.some(post => post.id === id)) renderHome();
    if (thread && (thread.id === id || thread.replies.some(reply => reply.id === id))) renderThread();
    // Rows of "Up next" show the reader's likes and bookmarks too.
    for (let offset = 1; open && offset <= UP_NEXT_LIMIT; offset++) {
      const clip = deck.neighbor(offset);
      if (!clip) break;
      if (clip.postId === id) {
        renderUpNext();
        break;
      }
    }
  }

  /** Like, repost or bookmark the post on screen, or another post (`target`: a reply, a video of the lists). */
  async function togglePost(
    kind: 'like' | 'repost' | 'bookmark',
    target?: string,
    desired?: boolean,
  ): Promise<boolean | undefined> {
    const id = target ?? deck.clip()?.postId;
    if (!id) return undefined;
    try {
      return await postActions.toggle(id, kind, desired);
    } catch (error) {
      if (open && (target || deck.clip()?.postId === id)) {
        view.message(
          isXRequestError(error) && error.code === 'session'
            ? 'Sign in to X to use post actions.'
            : isXRequestError(error) && error.code === 'limited'
              ? error.message
              : 'X couldn’t confirm this action. Open the post to try there.',
        );
      }
      return undefined;
    }
  }

  async function applyPhonePostAction({ id, postId, kind, enabled }: PostActionCommand): Promise<void> {
    let error: PostError | '' = '';
    if (deck.clip()?.postId !== postId) error = 'changed';
    else {
      try {
        const result = await postActions.toggle(postId, kind, enabled);
        if (result === undefined) error = 'busy';
      } catch (failure) {
        error = isXRequestError(failure) && failure.code === 'session' ? 'session' : 'failed';
      }
    }
    postResults.set(id, { id, postId, kind, ok: !error, error });
    if (postResults.size > MAX_POST_RESULTS) {
      const oldest = postResults.keys().next();
      if (!oldest.done) postResults.delete(oldest.value);
    }
  }

  async function sharePost(id = deck.clip()?.postId): Promise<void> {
    if (!id) return;
    try {
      await navigator.clipboard.writeText(postURL(id));
      view.message('Post link copied.');
    } catch {
      window.open(postURL(id), '_blank', 'noopener');
    }
  }

  function refresh(): void {
    if (!open || !session) return;
    deck.update(session.clips);
    renderUpNext();
    void feed.replenish(deck.index());
  }

  function discoveryStatus() {
    const discovery = session?.discovery;
    if (!session || !discovery) return null;
    const phase = session.clips.length
      ? 'ready'
      : session.loading || session.scannedAt < 0
        ? 'loading'
        : session.failed
          ? 'error'
          : 'empty';
    return { ...discovery, phase };
  }

  function start(seed: Seed | null, source?: HTMLElement, discovery?: DiscoveryCommand, focus = true): void {
    if (open && !seed && !discovery) {
      if (windowController.active()) windowController.focus();
      else view.focus();
      return;
    }
    clearPreviewLease();
    view.dismissMenu();
    // Replies open with the player; a new feed started inside it (dice, phone search, a video of an earlier feed)
    // keeps the panel the reader is on.
    const panel = open ? view.panel() : 'replies';
    conversation.reset(panel === 'replies');
    if (!discovery) usedLauncher = source ?? launcher;
    session = feed.start(seed, discovery);
    open = true;
    view.host.hidden = false;
    deck.reset();
    view.empty(
      discovery?.command === 'search'
        ? 'Searching X for “{topic}”…'
        : session.awaitingSeed
          ? 'Loading the selected video…'
          : 'Looking for unseen videos…',
      '',
      { topic: discovery?.command === 'search' ? discovery.topic : undefined },
    );
    view.message('');
    for (const video of document.querySelectorAll('video')) video.pause();
    refresh();
    void feed.prime();
    remote.start();
    if (discovery || !focus) return;
    if (windowController.active()) windowController.focus();
    else view.focus();
  }

  function searchable(): boolean {
    return xDescriptor.capabilities.includes('search');
  }

  /** Search from the header bar: the same discovery command as the phone remote's search. */
  function searchTopic(value: string): void {
    const topic = remoteTopic(value);
    if (!topic || !searchable()) return;
    start(null, undefined, { command: 'search', id: requestId(), topic });
  }

  function requestId(): string {
    return [...crypto.getRandomValues(new Uint8Array(8))].map(byte => byte.toString(16).padStart(2, '0')).join('');
  }

  /** Random feed started from the player itself: the same discovery command as the phone remote's shuffle. */
  function shuffle(): void {
    start(null, undefined, { command: 'shuffle', id: requestId() });
  }

  function close(): void {
    if (!open) return;
    open = false;
    conversation.setFullscreen(false);
    view.full(false);
    if (windowController.presenting()) void windowController.remoteFullscreen(false);
    remote.stop();
    clearPreviewLease();
    view.dismissMenu();
    conversation.reset();
    conversation.setPhoneOpen(false);
    view.toggleHistory(false);
    view.toggleFeed(false);
    closeThread();
    view.toggleUpNext(false);
    feed.stop();
    view.host.hidden = true;
    deck.reset();
    if (view.shadow.fullscreenElement) document.exitFullscreen().catch(() => {});
    if (windowController.active()) windowController.closeMini();
    usedLauncher?.focus({ preventScroll: true });
  }

  return {
    refresh,
    redrawActions,
    language(locale) {
      view.language(locale);
      for (const button of document.querySelectorAll('#scrollkit-launcher, .scrollkit-on-video')) refreshLanguage(button);
    },
    feedStatus({ loading }) {
      if (!open) return;
      if (deck.clip()) {
        renderUpNext();
        return;
      }
      renderUpNext();
      const discovery = session?.discovery;
      if (discovery?.command === 'search') {
        const message = loading
          ? 'Searching X for “{topic}”…'
          : session?.failed
            ? 'X couldn’t load this search. Try again in a moment.'
            : 'No new videos for “{topic}”.';
        view.empty(message, loading ? '' : 'Retry', { topic: discovery.topic });
      } else if (session?.awaitingSeed) {
        view.empty(loading ? 'Loading the selected video…' : 'Couldn’t load the selected video.', loading ? '' : 'Retry');
      } else {
        view.empty(loading ? 'Looking for unseen videos…' : 'You’re caught up for now.', loading ? '' : 'Find more');
      }
    },
    state: () => ({
      site: true,
      platform: X_PLATFORM_ID,
      open,
      floating: windowController.active(),
      theme: effectiveTheme(),
      post: Boolean(postSeed(feed)),
    }),
    open: () => start(postSeed(feed), launcher),
    mini() {
      if (!open) start(postSeed(feed), launcher);
      if (windowController.active()) {
        windowController.focus();
        return;
      }
      // Document Picture-in-Picture needs a gesture in this page; a click in the popup does not count.
      if (navigator.userActivation?.isActive) {
        void windowController.toggle();
        return;
      }
      view.message('Press P or select Mini player to detach the video.');
      requestAnimationFrame(() => view.float.focus());
    },
    startRemote() {
      if (open) remote.start();
    },
  };
}
