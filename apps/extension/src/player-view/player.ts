/**
 * The player view: an isolated Shadow DOM overlay on x.com that can move into a Document
 * Picture-in-Picture window. It renders state pushed by the media deck, the conversation and the window
 * controller, and forwards user intents to {@link PlayerActions}. It never owns playback state.
 */

import type { PostRecord } from '@scrollkit/adapter-x';
import { postURL } from '@scrollkit/adapter-x';
import {
  type AccountIdentity,
  type ConversationReply,
  type ConversationView,
  createFullscreenIdle,
  type DeckView,
  type KeyboardView,
  type LoopRange,
  type MiniPlayerSize,
  type VideoFit,
  type WindowView,
} from '@scrollkit/core';
import { language, translate } from '@scrollkit/i18n';
import { attribute, localizeMarkup, refreshLanguage, text } from '@scrollkit/i18n/dom';
import type { Clip, PostAction } from '@scrollkit/protocol';
import { brandMark, brandMarkBlue, createOverlays, type IconName, icon } from '@scrollkit/ui';
import tokens from '@scrollkit/ui/tokens.css?inline';
import { createAmbient } from './ambient';
import type { CaptionDetails } from './caption-translate';
import { createHomeFeed, type FeedPost, type FeedStatus } from './home-feed';
import { choice, clock, countLabel, rateLabel, richText } from './markup';
import { createMediaList, createMediaMenu, type MediaItem, type MediaListStatus, type MediaMenuOptions } from './media-list';
import styles from './player.css?inline';
import { type AboutLookup, createProfileCard, renderOrigin, verifiedMark } from './profile';
import { createRepliesView, type RepliesView, type ReplyActions } from './replies';
import { createSearch } from './search';
import { createSpeedControls } from './speed-controls';
import { playerMarkup, REPLIES_SPEEDS } from './template';
import { createPlayerTools, type PlayerTools } from './tools';
import { languageName, type TextTranslator, TRANSLATION_LANGUAGES, translateToggle, translationTarget } from './translate';

/** User intents raised by the view. */
export interface PlayerActions {
  play(): void;
  volume(): void;
  setVolume(value: number): void;
  seek(time: number): void;
  scrub(change: number): void;
  scroll(): void;
  up(): void;
  down(): void;
  quality(value: string): void;
  download(): void;
  speed(value: string): void;
  speedPreview(value?: number): void;
  'loop-start'(): void;
  'loop-end'(): void;
  'loop-clear'(): void;
  theme(value: string): void;
  language(value: string): void;
  float(): void;
  fullscreen(): void;
  'fullscreen-comments'(): void;
  'fullscreen-comments-pause'(): void;
  resize(value: string): void;
  fit(value: string): void;
  framing(): void;
  'auto-next'(): void;
  /** Ambient light in the default view (cinema mode always has it). */
  ambient(): void;
  /** Finds videos about a topic (from the header search bar). */
  search(topic: string): void;
  captions(): void;
  /** Captions menu: 'off', 'original' or 'translated' (into the reader's translation language). */
  'caption-mode'(value: string): void;
  /** The reader's translation language, for captions, posts and replies. */
  'caption-target'(value: string): void;
  /** Theater layout: the stage takes the full width, the side column steps aside. */
  cinema(): void;
  /** Shows the "Up next" tab (and expands the panel area on narrow windows). */
  'up-next'(): void;
  /** Plays a video of the "Up next" list (its clip key). */
  'up-next-item'(value: string): void;
  /** Row menus of "Up next" and "History" (the clip key): like, bookmark, copy the link, leave the history. */
  'clip-like'(value: string): void;
  'clip-bookmark'(value: string): void;
  'clip-copy'(value: string): void;
  'history-remove'(value: string): void;
  /** Collapses the panel area on narrow windows (the mini player keeps a bigger video). */
  'collapse-panel'(): void;
  split(value: number, commit: boolean): void;
  replies(): void;
  /** Opens or closes the history panel. */
  history(): void;
  /** Shows the "X feed" panel: the posts of the reader's home timeline. */
  'x-feed'(): void;
  /** Plays the video of a post of the X feed (its post id). */
  'feed-play'(value: string): void;
  'feed-like'(value: string): void;
  'feed-bookmark'(value: string): void;
  /** Loads the X feed again from its newest posts. */
  'feed-refresh'(): void;
  /** The X feed was scrolled near its end: load the next page. */
  'feed-more'(): void;
  /** Opens a post of the X feed with its replies, in the panel. */
  'feed-thread'(value: string): void;
  'feed-thread-close'(): void;
  'feed-thread-more'(): void;
  /** Plays a video of the history (its clip key). */
  'history-item'(value: string): void;
  more(): void;
  auto(): void;
  'replies-speed'(value: string): void;
  like(): void;
  repost(): void;
  bookmark(): void;
  share(): void;
  retry(): void;
  /** Replaces the feed with a random mix of videos (same as the phone remote's shuffle). */
  shuffle(): void;
  close(): void;
}

/** Actions reachable from `data-action` buttons (they receive the button's `data-value`). */
type ButtonAction = Exclude<keyof PlayerActions, 'setVolume' | 'seek' | 'scrub' | 'scroll' | 'split' | 'speedPreview'>;

/** Panels of the side column. */
export type PanelName = 'up-next' | 'replies' | 'history' | 'x-feed';
export type { FeedPost, FeedStatus };

export interface PlayerView extends DeckView, ConversationView, WindowView, KeyboardView {
  host: HTMLElement;
  shadow: ShadowRoot;
  track: HTMLElement;
  replies: RepliesView;
  /** Smart Zoom, drawing and capture over the video. */
  tools: PlayerTools;
  /** Ambient light in the default view (saved setting; cinema mode always has it). */
  ambient(enabled: boolean): void;
  /** The header search: shown when the platform can search; the topic of the feed on screen ('' otherwise). */
  searchBar(available: boolean, topic: string): void;
  /** Focuses the search field (`/`). */
  focusSearch(): void;
  /** Languages of the active video's captions, for the captions menu (undefined until they are loaded). */
  captionDetails(details: CaptionDetails | undefined): void;
  empty(message: string, retry?: string, values?: Record<string, string | undefined>): void;
  language(locale: string): void;
  help(): void;
  appearance(theme: string, effective: 'light' | 'dark'): void;
  engagement(record: PostRecord | null): void;
  /** Auto-scroll speed of the replies panel (multiple of the default pace). */
  repliesSpeed(value: number): void;
  /** Videos watched in this session, most recent first. */
  history(items: readonly MediaItem[]): void;
  toggleHistory(active: boolean, focus?: boolean): void;
  /** Next videos of the current feed and where they come from. */
  upNext(
    items: readonly MediaItem[],
    origin: string,
    values?: Record<string, string | undefined>,
    status?: MediaListStatus,
  ): void;
  toggleUpNext(active: boolean, focus?: boolean): void;
  /** True when the panel area can collapse (narrow windows, mini player). */
  panelCollapsible(): boolean;
  /** The panel chosen in the side column; `null` when none was (wide: "Up next", narrow: collapsed). */
  panel(): PanelName | null;
  /** The panel a person sees beside the video right now (none in cinema, fullscreen or a collapsed area). */
  visiblePanel(): PanelName | null;
  /** Scrolls the visible panel by a fraction of its height (phone touch pad). False when no panel is visible. */
  scrollPanel(delta: number): boolean;
  /** Shows or hides the "X feed" panel. */
  toggleFeed(active: boolean, focus?: boolean): void;
  /** Posts of the X feed panel and its loading state. */
  homeFeed(posts: readonly FeedPost[], status: FeedStatus, top?: boolean): void;
  /** The post view of the X feed: the post then its replies, or null to go back to the feed. */
  feedThread(posts: readonly FeedPost[] | null, status: FeedStatus, top?: boolean): void;
  /** The cinema button is on screen: the layout can take the full width (wide tab, not fullscreen). */
  cinemaAvailable(): boolean;
  cinema(active: boolean, available: boolean): void;
  /** Phone remote link and external screen state, for the header indicator. */
  remote(state: RemoteIndicator): void;
  /** Profile of a post's author found in its conversation (bio, counts, banner), for the author's card. */
  postAuthor(postId: string, account: AccountIdentity): void;
}

/** Platform services the view reads on its own (gated on the adapter's capabilities by the caller). */
export interface PlayerServices {
  /** Account details ("based in"), when the platform has them. */
  about?: AboutLookup | undefined;
  /** Like, repost and bookmark on replies (the platform's post actions). */
  replyActions?: ReplyActions | undefined;
  /** The browser's on-device translator, for text in another language. */
  translator?: TextTranslator | undefined;
  /** Which post actions the rows of "Up next" and "History" offer (gated on the platform's capabilities). */
  clipActions?: { like: boolean; bookmark: boolean; share: boolean } | undefined;
}

export type { MediaItem, MediaListStatus };

export interface RemoteIndicator {
  link: 'off' | 'online' | 'offline';
  screen: boolean;
}

const POST_ACTION_LABELS: readonly (readonly [PostAction, string, string, string])[] = [
  ['like', 'Like', 'Unlike', 'Like'],
  ['repost', 'Repost', 'Undo repost', 'Repost'],
  ['bookmark', 'Bookmark', 'Remove bookmark', 'Save'],
];
/** Button actions dismiss their menu first when they change a setting shown inside it. */
const MENU_CLOSING_ACTIONS = new Set([
  'quality',
  'theme',
  'resize',
  'fit',
  'download',
  'replies-speed',
  'caption-mode',
  'clip-like',
  'clip-bookmark',
  'clip-copy',
  'history-remove',
]);

/** Structural checks: nodes in the Picture-in-Picture window belong to another realm. */
const isElement = (value: unknown): value is Element =>
  typeof value === 'object' && value !== null && 'closest' in value && typeof value.closest === 'function';
const isFocusable = (value: unknown): value is HTMLElement =>
  isElement(value) && 'focus' in value && typeof value.focus === 'function';

function isButtonAction(actions: PlayerActions, name: string | undefined): name is ButtonAction {
  return (
    typeof name === 'string' &&
    Object.hasOwn(actions, name) &&
    !['setVolume', 'seek', 'scrub', 'scroll', 'split', 'speedPreview', 'search'].includes(name)
  );
}

export function createPlayerView(
  actions: PlayerActions,
  { about, replyActions, translator, clipActions }: PlayerServices = {},
): PlayerView {
  const host = document.createElement('div');
  host.id = 'scrollkit-player';
  host.hidden = true;
  const shadow = host.attachShadow({ mode: 'open' });
  shadow.innerHTML = `<style>${tokens}\n${styles}</style>${playerMarkup({ markDark: brandMark, markLight: brandMarkBlue })}`;
  host.lang = language();
  localizeMarkup(shadow);

  function get<T extends HTMLElement = HTMLElement>(selector: string): T {
    const element = shadow.querySelector<T>(selector);
    if (!element) throw new Error(`Player markup is missing ${selector}.`);
    return element;
  }
  const control = (name: string) => get<HTMLButtonElement>(`button[data-action="${name}"]`);
  const track = get('.track');
  const seek = get<HTMLInputElement>('.seek');
  const volume = get<HTMLInputElement>('.volume');
  const timeCurrent = get('.time-current');
  const timeTotal = get('.time-total');
  const layout = get('.layout');
  const split = get('.split');
  const thread = get('.thread');
  const answersButton = control('replies');
  const historyButton = control('history');
  const upNextButton = control('up-next');
  const upNextPanel = get('.up-next');

  const tabList = get('.tab-list');
  const collapseButton = control('collapse-panel');
  const controlsAll = (name: string) => shadow.querySelectorAll<HTMLButtonElement>(`button[data-action="${name}"]`);
  const historyPanel = get('.history');
  const notice = get('.notice');
  const controls = get('.controls');
  const shell = get('.shell');
  const fullscreenComment = get('.fullscreen-comment');
  const fullscreenCommentPausedLabel = get('.fullscreen-comment-paused');
  const fullscreenPostCaption = get('.fullscreen-post-caption');
  const fullscreenPostImage = get<HTMLImageElement>('.fullscreen-post-avatar img');
  const fullscreenPostInitial = get('.fullscreen-post-avatar span');
  const fullscreenPostAuthor = get('.fullscreen-post-author');
  const fullscreenPostHandle = get('.fullscreen-post-handle');
  const fullscreenPostTime = get<HTMLTimeElement>('.fullscreen-post-caption time');
  const fullscreenPostText = get('.fullscreen-post-text');
  const fullscreenCommentPauseButton = control('fullscreen-comments-pause');
  const fullscreenCommentImage = get<HTMLImageElement>('.fullscreen-comment-avatar img');
  const fullscreenCommentInitial = get('.fullscreen-comment-avatar span');
  const fullscreenCommentName = get('.fullscreen-comment-identity strong');
  const fullscreenCommentHandle = get('.fullscreen-comment-handle');
  const fullscreenCommentTime = get<HTMLTimeElement>('.fullscreen-comment time');
  const fullscreenCommentText = get('.fullscreen-comment > p');
  const fullscreenCommentButton = control('fullscreen-comments');
  const stats = (prefix: string) =>
    (['like', 'repost', 'bookmark'] as const).map(kind => ({
      element: get(`.${prefix}-stat[data-stat="${kind}"]`),
      count: get(`.${prefix}-stat[data-stat="${kind}"] [data-count]`),
      key: `${kind}Count` as const,
    }));
  const fullscreenPostStats = stats('fullscreen-post');
  const fullscreenCommentStats = stats('fullscreen-comment');
  fullscreenCommentButton.hidden = true;
  fullscreenCommentImage.addEventListener('error', () => {
    fullscreenCommentImage.hidden = true;
    fullscreenCommentImage.removeAttribute('src');
  });
  const speedControls = createSpeedControls(shadow, value => actions.speed(String(value)), actions.speedPreview);
  const menuTrigger = (name: string) => shadow.querySelector<HTMLElement>(`[data-menu="${name}"]`);
  let noticeTimer: ReturnType<typeof setTimeout> | undefined;
  let commentExitTimer: ReturnType<typeof setTimeout> | undefined;
  let qualityMarkup: string | undefined;
  let fullscreenActive = false;
  /**
   * The post card over the video is for a presentation (fullscreen started from the phone, shown on a TV or another
   * screen): in the reader's own fullscreen the post is one Escape away, so the picture stays clear.
   */
  const postCardShown = () => fullscreenActive && host.hasAttribute('data-presentation');

  const fullscreenIdle = createFullscreenIdle({
    onActivity() {
      host.removeAttribute('data-fullscreen-idle');
      controls.inert = false;
      fullscreenPostCaption.classList.remove('is-idle');
      fullscreenPostCaption.removeAttribute('aria-hidden');
      fullscreenPostCaption.inert = false;
      fullscreenPostCaption.hidden = !postCardShown() || !fullscreenPostText.textContent;
    },
    onControlsIdle() {
      if (controls.contains(shadow.activeElement)) {
        fullscreenIdle.activity();
        return;
      }
      dismissMenu();
      host.setAttribute('data-fullscreen-idle', '');
      controls.inert = true;
    },
    onPostIdle() {
      fullscreenPostCaption.classList.add('is-idle');
      fullscreenPostCaption.setAttribute('aria-hidden', 'true');
      fullscreenPostCaption.inert = true;
    },
  });

  const renderStats = (
    targets: ReturnType<typeof stats>,
    values: Partial<Record<'likeCount' | 'repostCount' | 'bookmarkCount', number | undefined>> | undefined,
  ) => {
    for (const { element, count, key } of targets) {
      const value = values?.[key];
      const valid = value !== undefined && Number.isSafeInteger(value) && value >= 0;
      element.hidden = !valid;
      count.textContent = valid ? countLabel(value) : '';
    }
  };
  fullscreenPostImage.addEventListener('error', () => {
    fullscreenPostImage.hidden = true;
    fullscreenPostImage.removeAttribute('src');
  });
  for (const type of ['pointermove', 'pointerdown'] as const) {
    host.addEventListener(type, () => fullscreenIdle.activity(), { passive: true });
  }
  host.addEventListener('focusin', () => fullscreenIdle.activity());
  const overlays = createOverlays(shadow, menuTrigger);
  const profileCard = createProfileCard(host, overlays, about);
  const replies = createRepliesView(host, overlays, profileCard, actions.more, { about, actions: replyActions, translator });
  createAmbient(host, track, get<HTMLCanvasElement>('.ambient-fill'));
  const tools = createPlayerTools({ host, shadow, stage: get('.stage'), overlays, notify: message => view.message(message) });
  /** Author of the post on screen, completed by its conversation when the replies load. */
  const authors = new Map<string, AccountIdentity>();
  let postAccount: AccountIdentity | undefined;
  let postId: string | undefined;
  const postOrigin = get('.post-origin');
  const postAvatar = get<HTMLButtonElement>('.post-avatar');
  profileCard.bind(postAvatar, () => postAccount);
  const { show: showMenu, dismiss: dismissMenu, place: placeMenu, current: opened } = overlays;
  const setPressed = (name: string, value: unknown) => {
    for (const button of shadow.querySelectorAll<HTMLElement>(`[data-action="${name}"][aria-pressed]`)) {
      button.setAttribute('aria-pressed', String(button.dataset.value === String(value)));
    }
  };
  setPressed('language', language());
  const setControl = (name: string, glyph: IconName, title: string) => {
    const element = control(name);
    const svg = element.querySelector('svg');
    if (svg && element.title !== translate(title)) svg.outerHTML = icon(glyph);
    attribute(element, 'title', title);
    attribute(element, 'aria-label', title);
  };
  const syncLinks = (id: string | undefined) => {
    for (const link of shadow.querySelectorAll<HTMLAnchorElement>('.author, .external, .thread-link, .thread-open')) {
      if (id) link.href = postURL(id);
      else link.removeAttribute('href');
    }
  };
  const formatDate = (element: HTMLTimeElement, value: string | undefined) => {
    const timestamp = value ? Date.parse(value) : Number.NaN;
    element.hidden = !Number.isFinite(timestamp);
    if (Number.isFinite(timestamp)) {
      const date = new Date(timestamp);
      element.dateTime = date.toISOString();
      // Bound so a language change re-formats the date of the video already shown.
      text(element, () => new Intl.DateTimeFormat(language(), { dateStyle: 'medium', timeStyle: 'short' }).format(date));
    } else {
      element.removeAttribute('datetime');
      text(element, () => '');
    }
  };
  const initial = (name: string | undefined, handle: string | undefined) => (name || handle || 'X').slice(0, 1).toUpperCase();
  /** Author row of the post: profile card, verified mark and where the account is based. */
  function showPostAccount(video: Clip | undefined): void {
    const known = video?.postId ? authors.get(video.postId) : undefined;
    postAccount = video?.user
      ? {
          bio: '',
          ...(known?.handle.toLowerCase() === video.user.toLowerCase() && known),
          handle: video.user,
          name: video.name || known?.name || '',
          avatar: video.avatar || known?.avatar || '',
        }
      : undefined;
    postAvatar.disabled = !postAccount;
    verifiedMark(get('.post-verified'), postAccount);
    if (opened()?.name === 'profile' && postAvatar.contains(opened()?.anchor ?? null)) dismissMenu();
    const handle = video?.user;
    const cached = handle && about ? about.peek(handle) : undefined;
    renderOrigin(postOrigin, cached);
    if (!handle || !about || cached !== undefined) return;
    void about.load(handle, { urgent: true }).then(details => {
      if (postAccount?.handle === handle) renderOrigin(postOrigin, details);
    });
  }

  for (const element of [...controlsAll('down'), control('up'), control('download'), answersButton]) element.disabled = true;
  shadow.addEventListener('click', event => {
    const origin = event.target;
    if (!isElement(origin)) return;
    const trigger = origin.closest<HTMLElement>('[data-menu]');
    if (trigger) {
      const name = trigger.dataset.menu ?? '';
      if (opened()?.name === name) dismissMenu(true);
      else {
        const anchor =
          name === 'appearance' ||
          name === 'speed' ||
          name === 'replies-speed' ||
          name === 'remote' ||
          name === 'captions' ||
          name === 'tools' ||
          name === 'draw-style'
            ? trigger
            : (menuTrigger('appearance') ?? trigger);
        showMenu(name, anchor);
      }
      return;
    }
    const button = origin.closest<HTMLElement>('[data-action]');
    const { action, value = '' } = button?.dataset ?? {};
    if (!isButtonAction(actions, action)) return;
    if (MENU_CLOSING_ACTIONS.has(action)) dismissMenu(true);
    actions[action](value);
  });
  seek.addEventListener('input', () => {
    const max = Number(seek.max);
    if (max > 0) seek.style.setProperty('--progress', String(Math.min(1, seek.valueAsNumber / max)));
    actions.seek(seek.valueAsNumber);
  });
  volume.addEventListener('input', () => actions.setVolume(Number(volume.value)));
  track.addEventListener('scrollend', () => actions.scroll(), { passive: true });
  track.addEventListener(
    'wheel',
    event => {
      if (event.ctrlKey || Math.abs(event.deltaX) <= Math.abs(event.deltaY)) return;
      event.preventDefault();
      actions.scrub(event.deltaX / 20);
    },
    { passive: false },
  );

  const updateSplit = (value: number, commit: boolean) => {
    const percent = Math.min(72, Math.max(24, Math.round(value)));
    layout.style.setProperty('--video-share', `${percent}%`);
    split.setAttribute('aria-valuenow', String(percent));
    actions.split(percent, commit);
  };
  split.addEventListener('pointerdown', event => {
    if (event.button === 0) split.setPointerCapture(event.pointerId);
  });
  split.addEventListener('pointermove', event => {
    if (!split.hasPointerCapture(event.pointerId)) return;
    const rect = layout.getBoundingClientRect();
    updateSplit(((event.clientY - rect.top) / rect.height) * 100, false);
  });
  split.addEventListener('lostpointercapture', () => actions.split(Number(split.getAttribute('aria-valuenow')), true));
  split.addEventListener('keydown', event => {
    const direction = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0;
    if (!direction) return;
    event.preventDefault();
    updateSplit(Number(split.getAttribute('aria-valuenow')) + direction * 5, true);
  });

  const repliesSpeedChoices = () => shadow.querySelectorAll<HTMLElement>('[data-action="replies-speed"][data-value] span');
  const labelRepliesSpeeds = () => {
    for (const label of repliesSpeedChoices()) {
      const value = label.parentElement?.dataset.value;
      if (value && (REPLIES_SPEEDS as readonly string[]).includes(value)) label.textContent = rateLabel(Number(value));
    }
  };
  labelRepliesSpeeds();
  let repliesSpeedValue = 1;

  // "Replies 12" tab: the count next to the label. Like the other tabs, its name says what it is, not what a press
  // does (selecting a tab never closes it).
  let replyCount: number | undefined;
  const repliesCount = get('.replies-count');
  const labelRepliesButton = () => {
    repliesCount.hidden = replyCount === undefined;
    text(repliesCount, () => (replyCount === undefined ? '' : countLabel(replyCount)));
    const title = () =>
      replyCount === undefined ? translate('Replies (R)') : `${translate('Replies (R)')} · ${countLabel(replyCount)}`;
    attribute(answersButton, 'aria-label', title);
    attribute(answersButton, 'title', title);
  };
  const showReplyCount = (count?: number) => {
    replyCount = count;
    labelRepliesButton();
  };
  // One panel at a time. `null`: nothing chosen, so wide windows show "Up next" and narrow ones collapse
  // the panel area under the post.
  let panel: PanelName | null = null;
  /** The panel actually on screen (wide windows show "Up next" when none was chosen). */
  /** Section of each side panel (the replies panel is `#thread`). */
  const panelSection = (name: PanelName) => shadow.querySelector<HTMLElement>(name === 'replies' ? '#thread' : `#${name}`);
  const visiblePanel = (): PanelName | null => {
    for (const name of [panel, 'up-next', 'replies', 'history', 'x-feed'] as const) {
      const section = name ? panelSection(name) : null;
      if (name && section?.checkVisibility() && section.getBoundingClientRect().height > 40) return name;
    }
    return null;
  };
  const feedButton = control('x-feed');
  const feedPanel = get('.x-feed');
  const tabs = [
    [upNextButton, upNextPanel, 'up-next'],
    [answersButton, thread, 'replies'],
    [historyButton, historyPanel, 'history'],
    [feedButton, feedPanel, 'x-feed'],
  ] as const;
  /** `aria-selected` follows what is on screen: a collapsed panel area (narrow layouts) selects no tab. */
  const syncSelection = () => {
    const collapsed = panel === null && !upNextPanel.checkVisibility();
    for (const [trigger, section] of tabs) trigger.setAttribute('aria-selected', String(!collapsed && !section.hidden));
  };
  const syncPanels = () => {
    const shown = panel ?? 'up-next';
    layout.classList.toggle('show-thread', panel !== null);
    layout.classList.toggle('show-history', panel === 'history');
    for (const [trigger, section, name] of tabs) {
      const selected = name === shown;
      section.hidden = !selected;
      // Roving focus: the tab of the panel that opens stays in the Tab sequence, even when the area is collapsed.
      trigger.tabIndex = selected ? 0 : -1;
    }
    collapseButton.setAttribute('aria-expanded', String(panel !== null));
    syncSelection();
  };
  // The layout (wide or stacked) depends on the window: selection is checked again when the tabs get the focus.
  tabList.addEventListener('focusin', syncSelection);
  // Tabs follow the ARIA pattern: arrows, Home and End move between them and show the panel.
  tabList.addEventListener('keydown', event => {
    const order = tabs.map(([trigger]) => trigger);
    const current = tabs.findIndex(([trigger]) => trigger === event.target);
    if (current < 0) return;
    const next =
      event.key === 'ArrowRight'
        ? (current + 1) % order.length
        : event.key === 'ArrowLeft'
          ? (current + order.length - 1) % order.length
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? order.length - 1
              : -1;
    const target = order[next];
    if (!target) return;
    event.preventDefault();
    target.focus();
    if (!target.disabled) target.click();
  });
  syncPanels();

  // The post description is clamped; "Show more" appears only when the text does not fit.
  const captionText = get('.caption');
  const captionMore = get<HTMLButtonElement>('.caption-more');
  const postCard = get('.post');
  let captionExpanded = false;
  /**
   * Links of a clamped caption leave the Tab sequence until "Show more" expands it: focusing a link past the visible
   * lines would scroll the clamped box and make the title jump.
   */
  const captionLinks = (tabbable: boolean) => {
    for (const link of captionText.querySelectorAll<HTMLAnchorElement>('a')) link.tabIndex = tabbable ? 0 : -1;
  };
  const postTextCard = get('.post-text');
  /**
   * "Show more" opens the whole description in a panel over the side column (YouTube's description panel): the
   * video and its controls stay in view and never resize. The panel mirrors the caption (translated or not) and
   * borrows its translation row while open.
   */
  const sheet = get('.description-sheet');
  const sheetScroll = get('.description-scroll');
  const sheetText = get('.description-text');
  const sheetAuthor = get('.description-author');
  const translateRow = get('.caption-translate');
  const fillSheet = () => {
    sheetText.replaceChildren(...[...captionText.childNodes].map(node => node.cloneNode(true)));
    for (const link of sheetText.querySelectorAll<HTMLAnchorElement>('a')) link.tabIndex = 0;
    const avatar = host.ownerDocument.createElement('span');
    avatar.className = 'post-avatar description-avatar';
    avatar.setAttribute('aria-hidden', 'true');
    for (const child of get('.post-avatar').childNodes) avatar.append(child.cloneNode(true));
    sheetAuthor.replaceChildren(avatar, get('.post-identity').cloneNode(true));
  };
  const showSheet = (open: boolean) => {
    if (sheet.hidden === !open) return;
    sheet.hidden = !open;
    if (open) {
      sheetScroll.scrollTop = 0;
      sheetScroll.append(translateRow);
    } else postTextCard.append(translateRow);
  };
  new MutationObserver(() => {
    if (captionExpanded) fillSheet();
  }).observe(captionText, { childList: true, characterData: true, subtree: true });
  const collapseCaption = (focus: boolean) => {
    if (!captionExpanded) return;
    captionExpanded = false;
    measureCaption();
    if (focus) captionMore.focus({ preventScroll: true });
  };
  const measureCaption = () => {
    postCard.classList.toggle('expanded', captionExpanded);
    showSheet(captionExpanded);
    if (captionExpanded) fillSheet();
    captionMore.setAttribute('aria-expanded', String(captionExpanded));
    text(captionMore, captionExpanded ? 'Show less' : 'Show more');
    if (captionExpanded) {
      captionMore.hidden = false;
      captionLinks(true);
      return;
    }
    captionMore.hidden = true;
    host.ownerDocument.defaultView?.requestAnimationFrame(checkClamp);
  };
  function checkClamp(): void {
    if (captionExpanded) return;
    const clamped = !captionText.hidden && captionText.scrollHeight > captionText.clientHeight + 1;
    captionMore.hidden = !clamped;
    captionLinks(!clamped);
  }
  /** The window changed size: the clamp and the visible panel may have changed with the layout. */
  let relayoutFrame = false;
  const relayout = () => {
    const owner = host.ownerDocument.defaultView;
    if (relayoutFrame || !owner) return;
    relayoutFrame = true;
    owner.requestAnimationFrame(() => {
      relayoutFrame = false;
      checkClamp();
      syncSelection();
    });
  };
  const openSheet = () => {
    captionExpanded = true;
    measureCaption();
    sheetScroll.focus({ preventScroll: true });
  };
  captionMore.addEventListener('click', event => {
    event.stopPropagation();
    if (captionExpanded) collapseCaption(false);
    else openSheet();
  });
  // The panel closes with its button, "Show less" or Escape (dismissLayer, from the shortcuts).
  get('.description-close').addEventListener('click', () => collapseCaption(true));
  // The whole description card expands a clamped text (links and selections keep their own behavior).
  get('.post-text').addEventListener('click', event => {
    const target = event.target;
    if (captionExpanded || captionMore.hidden || (isElement(target) && target.closest('a, button'))) return;
    if (host.ownerDocument.getSelection()?.toString()) return;
    openSheet();
  });

  // Captions menu: off, the original language, or translated into the reader's translation language.
  let captionsEnabled = false;
  let captionDetails: CaptionDetails | undefined;
  const captionTarget = get<HTMLSelectElement>('.caption-target');
  const captionNote = get('.caption-note');
  /** Each language named in its own language ("Español", "日本語"), as readers look for their own. */
  const ownName = (code: string) => {
    try {
      const name = new Intl.DisplayNames([code], { type: 'language' }).of(code) ?? code;
      return name.charAt(0).toLocaleUpperCase(code) + name.slice(1);
    } catch {
      return code;
    }
  };
  for (const code of TRANSLATION_LANGUAGES) {
    const option = host.ownerDocument.createElement('option');
    option.value = code;
    option.textContent = ownName(code);
    captionTarget.append(option);
  }
  captionTarget.addEventListener('change', () => actions['caption-target'](captionTarget.value));
  function renderCaptionMenu(): void {
    const details = captionDetails;
    const mode = !captionsEnabled ? 'off' : details?.translated ? 'translated' : 'original';
    setPressed('caption-mode', mode);
    const original = shadow.querySelector('[data-action="caption-mode"][data-value="original"] span');
    if (original) {
      text(original, () =>
        details?.original
          ? translate('{language} (original)', { language: languageName(details.original) })
          : translate('Original subtitles'),
      );
    }
    // Translation needs a translator and the captions' language.
    const row = get('.caption-translate-row');
    row.hidden = !translator?.available || !details?.original;
    captionTarget.value = translationTarget();
    captionNote.hidden = !details?.failed;
    if (details?.failed) {
      text(captionNote, () =>
        translate('Your browser can’t translate {language}: original subtitles shown.', {
          language: languageName(details.original),
        }),
      );
    }
  }

  let cinemaActive = false;
  // "Up next" and "History" share one row design and one row menu.
  const mediaMenu = createMediaMenu(get('#menu-media'), overlays);
  const menuOptions = (history: boolean): MediaMenuOptions => ({
    like: clipActions?.like ? 'clip-like' : undefined,
    bookmark: clipActions?.bookmark ? 'clip-bookmark' : undefined,
    copy: clipActions?.share ? 'clip-copy' : undefined,
    remove: history ? 'history-remove' : undefined,
  });
  const upNextList = createMediaList(get<HTMLOListElement>('.up-next-list'), {
    action: 'up-next-item',
    menu: (item, anchor) => mediaMenu.open(item, anchor, menuOptions(false)),
  });
  const historyList = createMediaList(get<HTMLOListElement>('.history-list'), {
    action: 'history-item',
    menu: (item, anchor) => mediaMenu.open(item, anchor, menuOptions(true)),
  });
  // A preview ends when its list leaves the screen (another tab, the mini player, the player closed).
  const stopPreviews = () => {
    upNextList.stopPreview();
    historyList.stopPreview();
  };
  const previewWatch = new MutationObserver(stopPreviews);
  previewWatch.observe(host, { attributes: true, attributeFilter: ['hidden', 'data-floating'] });
  for (const section of [get('.up-next'), get('.history')]) {
    previewWatch.observe(section, { attributes: true, attributeFilter: ['hidden'] });
  }

  const homeFeed = createHomeFeed(get<HTMLOListElement>('.feed-list'), get('.feed-status'), get('.feed-retry'), {
    translator,
    profile: profileCard,
    error: 'X couldn’t load your feed.',
    end: () => 'You’re all caught up.',
  });
  // A post of the feed with its replies, over the feed (which keeps its scroll position underneath).
  const feedSection = get('.x-feed');
  const threadScroll = get('.feed-thread-scroll');
  const threadFeed = createHomeFeed(
    get<HTMLOListElement>('.feed-thread-list'),
    get('.feed-thread-status'),
    get('.feed-thread-retry'),
    {
      translator,
      profile: profileCard,
      error: 'Couldn’t load replies from X.',
      end: posts => (posts.length > 1 ? undefined : 'No replies to show.'),
    },
  );
  /** Where the feed was scrolled when a post opened over it (a hidden box may lose its scroll position). */
  let feedScrollTop = 0;
  let threadLoading = false;
  let threadEnded = false;
  threadScroll.addEventListener(
    'scroll',
    () => {
      if (threadLoading || threadEnded) return;
      if (threadScroll.scrollHeight - threadScroll.scrollTop - threadScroll.clientHeight < 600) {
        threadLoading = true;
        actions['feed-thread-more']();
      }
    },
    { passive: true },
  );
  // Endless scrolling: the next page loads before the reader reaches the end.
  let feedLoading = false;
  let feedEnded = false;
  const feedScroll = get('.x-feed .thread-scroll');
  feedScroll.addEventListener(
    'scroll',
    () => {
      if (feedLoading || feedEnded) return;
      if (feedScroll.scrollHeight - feedScroll.scrollTop - feedScroll.clientHeight < 800) {
        feedLoading = true;
        actions['feed-more']();
      }
    },
    { passive: true },
  );
  const searchForm = get<HTMLFormElement>('.search');
  const searchBar = createSearch(searchForm, {
    search: topic => actions.search(topic),
    leave: () => get('.stage').focus({ preventScroll: true }),
  });

  const view: PlayerView = {
    host,
    shadow,
    track,
    replies,
    tools,
    stage: get('.stage'),
    float: control('float'),
    dismissMenu,
    dismissLayer() {
      // The description sheet first, then the tools (capture, drawing, zoom).
      if (!captionExpanded) return tools.dismiss();
      const root = host.getRootNode() as Document | ShadowRoot;
      const active = shadow.activeElement ?? root.activeElement;
      const inside = sheet.contains(active) || postTextCard.contains(active);
      collapseCaption(inside);
      return true;
    },
    placeMenu: () => {
      placeMenu();
      relayout();
    },
    empty(message, retry = '', values) {
      // Without a retry the feed is still loading: the stage, its bar and the post row show their skeleton.
      host.toggleAttribute('data-pending', !retry);
      text(get('.empty span'), message, values);
      control('retry').hidden = !retry;
      if (retry) text(control('retry'), retry);
    },
    language(locale) {
      host.lang = locale;
      setPressed('language', locale);
      refreshLanguage(shadow);
      labelRepliesSpeeds();
      view.repliesSpeed(repliesSpeedValue);
      placeMenu();
    },
    focus: () => {
      // The player was hidden or moved to another window: the tab selection follows the layout now on screen.
      syncSelection();
      const full = shadow.fullscreenElement;
      (isFocusable(full) ? full : shell).focus({ preventScroll: true });
    },
    activity: () => fullscreenIdle.activity(),
    help: () => {
      if (opened()?.name === 'help') dismissMenu(true);
      else showMenu('help', menuTrigger(shadow.fullscreenElement ? 'speed' : 'appearance') ?? undefined);
    },
    menuFocusables: () => overlays.focusables(),
    appearance(theme, effective) {
      host.dataset.theme = effective;
      setPressed('theme', theme);
    },
    quality(options, selected, label) {
      const choices = get('.quality-options');
      const markup = options.map(([key, name]) => choice('quality', key, name)).join('');
      if (qualityMarkup !== markup) {
        // Labels are validated variant labels (`720p`, `Original`) or catalog phrases.
        choices.innerHTML = markup;
        localizeMarkup(choices);
        qualityMarkup = markup;
        placeMenu();
      }
      setPressed('quality', selected);
      text(get('.quality-label'), label);
    },
    speed(rate) {
      const trigger = menuTrigger('speed')?.querySelector('span');
      if (trigger) text(trigger, () => rateLabel(rate));
      setPressed('speed', rate);
      speedControls.setTarget(rate);
    },
    actualSpeed: speedControls.setActual,
    searchBar(available, topic) {
      searchForm.hidden = !available;
      searchBar.topic(topic);
    },
    focusSearch() {
      if (!searchForm.hidden && searchForm.checkVisibility()) searchBar.focus();
    },
    ambient(enabled) {
      host.toggleAttribute('data-ambient-light', enabled);
      for (const element of controlsAll('ambient')) element.setAttribute('aria-pressed', String(enabled));
    },
    autoNext(enabled) {
      for (const element of controlsAll('auto-next')) element.setAttribute('aria-pressed', String(enabled));
    },
    captions(available, enabled) {
      const trigger = menuTrigger('captions');
      if (!trigger) return;
      trigger.hidden = !available;
      trigger.setAttribute('aria-pressed', String(enabled));
      captionsEnabled = enabled;
      renderCaptionMenu();
    },
    captionDetails(details) {
      captionDetails = details;
      renderCaptionMenu();
    },
    loop(loop: LoopRange | undefined, duration: number) {
      const values = [loop?.start, loop?.end];
      const marks = shadow.querySelectorAll<HTMLElement>('.loop-mark');
      for (const [index, key] of (['loop-start', 'loop-end'] as const).entries()) {
        const mark = marks[index];
        const value = values[index];
        if (mark) {
          mark.hidden = value === undefined || !duration;
          if (value !== undefined && duration) mark.style.left = `${(value / duration) * 100}%`;
        }
        const caption = control(key).lastElementChild;
        if (caption) {
          text(
            caption,
            value === undefined ? (index ? 'Set end' : 'Set start') : `${clock(value)}.${Math.floor(value * 10) % 10}`,
          );
        }
      }
      control('loop-start').disabled = !duration;
      control('loop-end').disabled = !duration || loop?.start === undefined;
      control('loop-clear').disabled = loop?.start === undefined;
    },
    windowSettings(size: MiniPlayerSize, fit: VideoFit, splitValue?: number) {
      setPressed('resize', size);
      setPressed('fit', fit);
      host.dataset.fit = fit;
      tools.layout();
      const framing = control('framing');
      const fill = fit === 'fill';
      framing.setAttribute('aria-pressed', String(fill));
      attribute(framing, 'title', fill ? 'Fill: the video is cropped to the frame (V)' : 'Fit: the whole video is visible (V)');
      const caption = framing.querySelector('span');
      if (caption) text(caption, fill ? 'Fill' : 'Fit');
      if (splitValue !== undefined) {
        layout.style.setProperty('--video-share', `${splitValue}%`);
        split.setAttribute('aria-valuenow', String(splitValue));
      }
    },
    post(video?: Clip) {
      tools.clip(video);
      get('.post-bar').hidden = !video;
      get('.stage-nav').hidden = !video;
      controls.hidden = !video;
      get('.empty').hidden = Boolean(video);
      if (video) host.removeAttribute('data-pending');
      answersButton.disabled = !video?.postId;
      control('download').disabled = !video;
      get('.engagement').hidden = !video?.postId;
      const handle = video?.user ? `@${video.user}` : '';
      const avatar = postAvatar;
      const letter = initial(video?.name, video?.user);
      avatar.replaceChildren(letter);
      if (video?.avatar) {
        const photo = host.ownerDocument.createElement('img');
        photo.alt = '';
        photo.addEventListener(
          'error',
          () => {
            if (avatar.firstElementChild === photo) avatar.replaceChildren(letter);
          },
          { once: true },
        );
        photo.src = video.avatar;
        avatar.replaceChildren(photo);
      }
      text(get('.author'), () => video?.name || handle || translate('Post on X'));
      get('.post-handle').textContent = video?.name ? handle : '';
      postId = video?.postId;
      showPostAccount(video);
      formatDate(get<HTMLTimeElement>('.post-date'), video?.date);
      replies.author(video?.user);
      get('.caption').replaceChildren(richText(host.ownerDocument, video?.text ?? ''));
      get('.caption').hidden = !video?.text;
      const toggle = translateToggle(host.ownerDocument, translator, { text: video?.text ?? '', lang: video?.lang }, value => {
        captionText.replaceChildren(richText(host.ownerDocument, value));
        measureCaption();
      });
      get('.caption-translate').replaceChildren(...(toggle ? [toggle] : []));
      fullscreenPostAuthor.textContent = video?.name || (video?.user ? `@${video.user}` : translate('Post on X'));
      fullscreenPostHandle.textContent = video?.name && video.user ? `@${video.user}` : '';
      fullscreenPostInitial.textContent = letter;
      fullscreenPostImage.hidden = !video?.avatar;
      if (video?.avatar && fullscreenPostImage.src !== video.avatar) fullscreenPostImage.src = video.avatar;
      else if (!video?.avatar) fullscreenPostImage.removeAttribute('src');
      formatDate(fullscreenPostTime, video?.date);
      fullscreenPostText.replaceChildren(richText(host.ownerDocument, video?.text ?? '', { links: false }));
      renderStats(fullscreenPostStats, video?.stats);
      fullscreenPostCaption.hidden = !postCardShown() || !video?.text;
      if (fullscreenActive && video?.text) fullscreenIdle.activity();
      showReplyCount(video?.replyCount);
      captionExpanded = false;
      measureCaption();
      syncLinks(video?.postId);
    },
    playback(video, muted = video.muted) {
      tools.video(video);
      const duration = Number.isFinite(video.duration) ? video.duration : 0;
      const silent = muted || video.volume === 0;
      seek.max = String(duration);
      seek.value = String(video.currentTime || 0);
      seek.disabled = !duration;
      // From the value the input kept (snapped to its step), so the played part ends under the thumb.
      seek.style.setProperty('--progress', String(duration ? Math.min(1, seek.valueAsNumber / duration) : 0));
      const current = clock(video.currentTime);
      const total = ` / ${clock(duration)}`;
      if (timeCurrent.textContent !== current) timeCurrent.textContent = current;
      if (timeTotal.textContent !== total) timeTotal.textContent = total;
      attribute(seek, 'aria-valuetext', '{time} of {duration}', { time: clock(video.currentTime), duration: clock(duration) });
      volume.value = String(silent ? 0 : (video.volume ?? 1));
      setControl('play', video.paused ? 'play' : 'pause', video.paused ? 'Play (Space)' : 'Pause (Space)');
      setControl('volume', silent ? 'mute' : 'volume', silent ? 'Unmute (M)' : 'Mute (M)');
    },
    floating(active, supported) {
      dismissMenu();
      measureCaption();
      replies.resetWindow();
      host.toggleAttribute('data-floating', active);
      relayout();
      tools.moved();
      shell.setAttribute('aria-modal', String(!active));
      control('float').hidden = !supported;
      control('fullscreen').hidden = active;
      host.toggleAttribute('data-cinema', !active && cinemaActive);
      control('cinema').hidden = active;
      const size = menuTrigger('size');
      if (size) size.hidden = !active;
      setControl('float', active ? 'restore' : 'float', active ? 'Return player to tab (P)' : 'Mini player (P)');
    },
    full(active) {
      fullscreenActive = active;
      fullscreenIdle.setActive(active);
      fullscreenCommentButton.hidden = !active;
      fullscreenCommentPauseButton.hidden = !active || fullscreenCommentButton.getAttribute('aria-pressed') !== 'true';
      if (!active) {
        host.removeAttribute('data-fullscreen-idle');
        controls.inert = false;
        fullscreenPostCaption.classList.remove('is-idle');
        fullscreenPostCaption.setAttribute('aria-hidden', 'true');
        fullscreenPostCaption.inert = true;
      }
      fullscreenPostCaption.hidden = !postCardShown() || !fullscreenPostText.textContent;
      setControl('fullscreen', active ? 'shrink' : 'fullscreen', active ? 'Exit fullscreen (F)' : 'Fullscreen (F)');
    },
    fullscreenComments(enabled) {
      fullscreenCommentButton.setAttribute('aria-pressed', String(enabled));
      fullscreenCommentPauseButton.hidden = !fullscreenActive || !enabled;
      setControl('fullscreen-comments', 'fullscreen-comments', enabled ? 'Hide on-screen comments' : 'Show on-screen comments');
    },
    fullscreenCommentPaused(paused) {
      fullscreenCommentPauseButton.setAttribute('aria-pressed', String(paused));
      fullscreenCommentPausedLabel.hidden = !paused;
      const title = paused ? 'Resume on-screen comments' : 'Pause on-screen comments';
      setControl('fullscreen-comments-pause', paused ? 'play' : 'pause', title);
      const caption = fullscreenCommentPauseButton.querySelector('span');
      if (caption) text(caption, paused ? 'Resume comments' : 'Pause comments');
    },
    fullscreenCommentStyle(size, transparency) {
      fullscreenComment.style.setProperty('--comment-scale', String(size / 100));
      // Transparency applies to both cards over the video: the comment and the post caption.
      for (const card of [fullscreenComment, fullscreenPostCaption])
        card.style.setProperty('--comment-opacity', String(1 - transparency / 100));
    },
    fullscreenComment(reply?: ConversationReply) {
      clearTimeout(commentExitTimer);
      if (!reply) {
        if (fullscreenComment.hidden) return;
        fullscreenComment.classList.remove('is-entering');
        fullscreenComment.classList.add('is-leaving');
        commentExitTimer = setTimeout(() => {
          fullscreenComment.hidden = true;
          fullscreenComment.classList.remove('is-leaving');
        }, 320);
        return;
      }
      fullscreenComment.classList.remove('is-leaving', 'is-entering');
      fullscreenComment.hidden = false;
      // Restart the entrance animation for consecutive comments.
      void fullscreenComment.offsetWidth;
      fullscreenComment.classList.add('is-entering');
      fullscreenCommentName.textContent = reply.name || (reply.handle ? `@${reply.handle}` : translate('X user'));
      fullscreenCommentHandle.textContent = reply.name && reply.handle ? `@${reply.handle}` : '';
      fullscreenCommentInitial.textContent = initial(reply.name, reply.handle);
      fullscreenCommentImage.hidden = !reply.avatar;
      if (reply.avatar && fullscreenCommentImage.src !== reply.avatar) fullscreenCommentImage.src = reply.avatar;
      else if (!reply.avatar) fullscreenCommentImage.removeAttribute('src');
      fullscreenCommentText.replaceChildren(richText(host.ownerDocument, reply.text || '', { links: false }));
      formatDate(fullscreenCommentTime, reply.date);
      renderStats(fullscreenCommentStats, reply);
    },
    presentation(enabled) {
      host.toggleAttribute('data-presentation', enabled);
      view.full(enabled);
    },
    navigate(previous, next) {
      control('up').disabled = !previous;
      for (const element of controlsAll('down')) element.disabled = !next;
    },
    downloading(active, hasVideo = true) {
      control('download').disabled = active || !hasVideo;
      control('download').setAttribute('aria-busy', String(active));
    },
    message(message) {
      clearTimeout(noticeTimer);
      text(notice, message);
      notice.hidden = !message;
      if (message) {
        noticeTimer = setTimeout(() => {
          notice.hidden = true;
        }, 2600);
      }
    },
    toggleReplies(active, focus) {
      if (active) panel = 'replies';
      else if (panel === 'replies') panel = null;
      syncPanels();
      if (!active && opened()?.name === 'profile' && !postAvatar.contains(opened()?.anchor ?? null)) dismissMenu();
      measureCaption();
      if (active) replies.refreshOrigins();
      if (focus) answersButton.focus();
    },
    repliesSpeed(value) {
      repliesSpeedValue = value;
      setPressed('replies-speed', value);
      const label = shadow.querySelector('.replies-speed-label');
      if (label) label.textContent = rateLabel(value);
      replies.scrollSpeed(value);
    },
    engagement(record) {
      renderStats(fullscreenPostStats, record?.stats);
      const count = record?.stats.replyCount;
      // The post row shows counts next to the icons; the action stays in the title.
      if (count !== undefined && count !== replyCount) showReplyCount(count);
      for (const [kind, verb, inverse] of POST_ACTION_LABELS) {
        const button = control(kind);
        const pressed = record?.stats[kind] === true;
        const count = record?.stats[`${kind}Count`];
        const busy = Boolean(record?.pending.has(kind));
        button.disabled = !record || busy;
        button.setAttribute('aria-pressed', String(pressed));
        button.setAttribute('aria-busy', String(busy));
        const title = pressed ? inverse : verb;
        attribute(button, 'aria-label', title);
        attribute(button, 'title', title);
        const caption = button.querySelector('span');
        if (!caption) continue;
        // Counts next to the icons; the label stays in the title and for assistive technology.
        text(caption, () => (count !== undefined && count > 0 ? countLabel(count) : ''));
      }
    },
    history(items) {
      historyList.render(items);
      const count = get('.history-count');
      count.hidden = !items.length;
      text(count, () => (items.length ? countLabel(items.length) : ''));
      get('.history-empty').hidden = items.length > 0;
    },
    toggleHistory(active, focus) {
      if (active) panel = 'history';
      else if (panel === 'history') panel = null;
      syncPanels();
      measureCaption();
      if (focus) historyButton.focus();
    },
    toggleFeed(active, focus) {
      if (active) panel = 'x-feed';
      else if (panel === 'x-feed') panel = null;
      syncPanels();
      measureCaption();
      if (focus) feedButton.focus();
    },
    feedThread(posts, status, top = false) {
      const opening = posts !== null && !feedSection.hasAttribute('data-thread');
      if (!posts) {
        if (!feedSection.hasAttribute('data-thread')) return;
        feedSection.removeAttribute('data-thread');
        feedScroll.scrollTop = feedScrollTop;
        threadFeed.render([], 'idle');
        if (panel === 'x-feed') feedScroll.focus({ preventScroll: true });
        return;
      }
      if (opening) feedScrollTop = feedScroll.scrollTop;
      feedSection.setAttribute('data-thread', '');
      threadFeed.render(posts, status);
      if (top || opening) threadScroll.scrollTop = 0;
      threadLoading = status === 'loading';
      threadEnded = status === 'end' || status === 'error';
      if (opening) get('.feed-thread-back').focus({ preventScroll: true });
    },
    homeFeed(posts, status, top = false) {
      homeFeed.render(posts, status);
      if (top) feedScroll.scrollTop = 0;
      feedLoading = status === 'loading';
      feedEnded = status === 'end' || status === 'error';
    },
    toggleUpNext(active, focus) {
      if (active) panel = 'up-next';
      else if (panel === 'up-next') panel = null;
      syncPanels();
      measureCaption();
      if (focus) upNextButton.focus();
    },
    panelCollapsible: () => collapseButton.checkVisibility(),
    panel: () => panel,
    visiblePanel,
    scrollPanel(delta) {
      const name = visiblePanel();
      if (!name) return false;
      if (name === 'replies') {
        replies.scrollBy(delta);
        return true;
      }
      const section = panelSection(name);
      const scroller = [...(section?.querySelectorAll<HTMLElement>('.thread-scroll') ?? [])].find(element =>
        element.checkVisibility(),
      );
      if (!scroller) return false;
      scroller.scrollBy({ top: scroller.clientHeight * delta, behavior: 'instant' });
      return true;
    },
    cinemaAvailable: () => control('cinema').checkVisibility(),
    upNext(items, origin, values, status = 'idle') {
      text(get('.up-next-origin'), origin, values);
      upNextList.render(items, status);
      // Under the rows: why there are no more of them, and what to do about it.
      const message = get('.up-next-empty');
      const retry = get<HTMLButtonElement>('.up-next-retry');
      const empty = !items.length;
      message.hidden = status === 'loading' || (status === 'idle' && !empty);
      retry.hidden = status !== 'error' && status !== 'end';
      text(
        message,
        status === 'error'
          ? 'X couldn’t load more videos.'
          : status === 'end'
            ? 'No more videos in this feed for now.'
            : 'The next videos of this feed appear here.',
      );
      text(retry, status === 'error' ? 'Retry' : 'Find more');
    },
    cinema(active, available) {
      cinemaActive = active;
      host.toggleAttribute('data-cinema', active && !host.hasAttribute('data-floating'));
      const button = control('cinema');
      button.hidden = !available || host.hasAttribute('data-floating');
      button.setAttribute('aria-pressed', String(active));
      setControl('cinema', 'cinema', active ? 'Default view (C)' : 'Cinema mode (C)');
      placeMenu();
    },
    postAuthor(id, account) {
      authors.delete(id);
      authors.set(id, account);
      if (authors.size > 48) {
        const oldest = authors.keys().next();
        if (!oldest.done) authors.delete(oldest.value);
      }
      if (id !== postId || !postAccount || account.handle.toLowerCase() !== postAccount.handle.toLowerCase()) return;
      postAccount = { ...postAccount, ...account, avatar: account.avatar || postAccount.avatar };
      verifiedMark(get('.post-verified'), account);
      profileCard.refresh(postAccount);
    },
    remote({ link, screen }) {
      for (const dot of shadow.querySelectorAll<HTMLElement>('.remote-dot')) dot.dataset.state = link;
      const line = get('.remote-line');
      text(line, link === 'online' ? 'Connected' : link === 'offline' ? 'Remote not running' : 'Off');
      text(get('.remote-screen'), screen ? 'Connected' : 'None');
      get('.screen-dot').dataset.state = screen ? 'online' : 'off';
      get('.remote-screen-chip').hidden = !screen;
      const trigger = menuTrigger('remote');
      if (trigger) {
        const phone =
          link === 'online'
            ? 'Phone remote · connected'
            : link === 'offline'
              ? 'Phone remote · not running'
              : 'Phone remote · off';
        const title = () => (screen ? `${translate(phone)} · ${translate('External screen connected')}` : translate(phone));
        attribute(trigger, 'title', title);
        attribute(trigger, 'aria-label', title);
      }
    },
  };
  return view;
}
