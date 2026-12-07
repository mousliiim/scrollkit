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
import type { Clip, PostAction, PostStats } from '@scrollkit/protocol';
import { brandMark, brandMarkOnLight, createOverlays, type IconName, icon } from '@scrollkit/ui';
import tokens from '@scrollkit/ui/tokens.css?inline';
import { createAmbient } from './ambient';
import type { CaptionDetails } from './caption-translate';
import { choice, clock, countLabel, rateLabel, richText } from './markup';
import styles from './player.css?inline';
import { type AboutLookup, createProfileCard, renderOrigin, verifiedMark } from './profile';
import { createRepliesView, type RepliesView, type ReplyActions } from './replies';
import { createSpeedControls } from './speed-controls';
import { playerMarkup, REPLIES_SPEEDS } from './template';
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
  /** Collapses the panel area on narrow windows (the mini player keeps a bigger video). */
  'collapse-panel'(): void;
  split(value: number, commit: boolean): void;
  replies(): void;
  /** Opens or closes the history panel. */
  history(): void;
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

export interface PlayerView extends DeckView, ConversationView, WindowView, KeyboardView {
  host: HTMLElement;
  shadow: ShadowRoot;
  track: HTMLElement;
  replies: RepliesView;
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
  history(items: readonly HistoryItem[]): void;
  toggleHistory(active: boolean, focus?: boolean): void;
  /** Next videos of the current feed and where they come from. */
  upNext(items: readonly UpNextItem[], origin: string, values?: Record<string, string | undefined>): void;
  toggleUpNext(active: boolean, focus?: boolean): void;
  /** True when the panel area can collapse (narrow windows, mini player). */
  panelCollapsible(): boolean;
  /** The panel chosen in the side column; `null` when none was (wide: "Up next", narrow: collapsed). */
  panel(): 'up-next' | 'replies' | 'history' | null;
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
}

export interface HistoryItem {
  key: string;
  /** Still reachable in the current feed (otherwise shown but not playable). */
  available: boolean;
  current: boolean;
  name: string;
  handle: string;
  text: string;
  poster: string;
  at: number;
  stats: PostStats | undefined;
}

export interface UpNextItem {
  key: string;
  name: string;
  handle: string;
  text: string;
  poster: string;
}

export interface RemoteIndicator {
  link: 'off' | 'online' | 'offline';
  screen: boolean;
}

const POST_ACTION_LABELS: readonly (readonly [PostAction, string, string, string])[] = [
  ['like', 'Like', 'Unlike', 'Like'],
  ['repost', 'Repost', 'Undo repost', 'Repost'],
  ['bookmark', 'Bookmark', 'Remove bookmark', 'Save'],
];
const HISTORY_ACTION_LABELS = [
  ['like', 'Liked'],
  ['repost', 'Reposted'],
  ['bookmark', 'Saved'],
] as const;

/** Button actions dismiss their menu first when they change a setting shown inside it. */
const MENU_CLOSING_ACTIONS = new Set(['quality', 'theme', 'resize', 'fit', 'download', 'replies-speed', 'caption-mode']);

/** Structural checks: nodes in the Picture-in-Picture window belong to another realm. */
const isElement = (value: unknown): value is Element =>
  typeof value === 'object' && value !== null && 'closest' in value && typeof value.closest === 'function';
const isFocusable = (value: unknown): value is HTMLElement =>
  isElement(value) && 'focus' in value && typeof value.focus === 'function';

function isButtonAction(actions: PlayerActions, name: string | undefined): name is ButtonAction {
  return (
    typeof name === 'string' &&
    Object.hasOwn(actions, name) &&
    !['setVolume', 'seek', 'scrub', 'scroll', 'split', 'speedPreview'].includes(name)
  );
}

export function createPlayerView(actions: PlayerActions, { about, replyActions, translator }: PlayerServices = {}): PlayerView {
  const host = document.createElement('div');
  host.id = 'scrollkit-player';
  host.hidden = true;
  const shadow = host.attachShadow({ mode: 'open' });
  shadow.innerHTML = `<style>${tokens}\n${styles}</style>${playerMarkup({ markDark: brandMark, markLight: brandMarkOnLight })}`;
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
  const upNextList = get('.up-next-list');
  const tabList = get('.tab-list');
  const collapseButton = control('collapse-panel');
  const controlsAll = (name: string) => shadow.querySelectorAll<HTMLButtonElement>(`button[data-action="${name}"]`);
  const historyPanel = get('.history');
  const historyList = get('.history-list');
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

  const fullscreenIdle = createFullscreenIdle({
    onActivity() {
      host.removeAttribute('data-fullscreen-idle');
      controls.inert = false;
      fullscreenPostCaption.classList.remove('is-idle');
      fullscreenPostCaption.removeAttribute('aria-hidden');
      fullscreenPostCaption.inert = false;
      fullscreenPostCaption.hidden = !fullscreenActive || !fullscreenPostText.textContent;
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
          name === 'appearance' || name === 'speed' || name === 'replies-speed' || name === 'remote' || name === 'captions'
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
  let panel: 'up-next' | 'replies' | 'history' | null = null;
  const tabs = [
    [upNextButton, upNextPanel, 'up-next'],
    [answersButton, thread, 'replies'],
    [historyButton, historyPanel, 'history'],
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
  const measureCaption = () => {
    postCard.classList.toggle('expanded', captionExpanded);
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
  captionMore.addEventListener('click', event => {
    event.stopPropagation();
    captionExpanded = !captionExpanded;
    measureCaption();
  });
  // The whole description card expands a clamped text (links and selections keep their own behavior).
  get('.post-text').addEventListener('click', event => {
    const target = event.target;
    if (captionExpanded || captionMore.hidden || (isElement(target) && target.closest('a, button'))) return;
    if (host.ownerDocument.getSelection()?.toString()) return;
    captionExpanded = true;
    measureCaption();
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
  function upNextEntry(item: UpNextItem): HTMLLIElement {
    const doc = host.ownerDocument;
    const entry = doc.createElement('li');
    const button = doc.createElement('button');
    button.type = 'button';
    button.className = 'up-next-item';
    button.dataset.action = 'up-next-item';
    button.dataset.value = item.key;
    const thumb = doc.createElement('span');
    thumb.className = 'up-next-thumb';
    const letter = initial(item.name, item.handle);
    if (item.poster) {
      const image = doc.createElement('img');
      image.alt = '';
      image.loading = 'lazy';
      image.decoding = 'async';
      image.addEventListener('error', () => thumb.replaceChildren(letter), { once: true });
      image.src = item.poster;
      thumb.append(image);
    } else thumb.textContent = letter;
    const body = doc.createElement('span');
    body.className = 'up-next-body';
    const title = doc.createElement('strong');
    const who = item.name || (item.handle ? `@${item.handle}` : '');
    // X posts have no title: the post text leads, the author follows.
    text(title, () => item.text || translate('Video by {name}', { name: who || translate('Post on X') }));
    const author = doc.createElement('span');
    author.className = 'up-next-author';
    author.textContent = who;
    body.append(title, author);
    button.append(thumb, body);
    entry.append(button);
    return entry;
  }

  const view: PlayerView = {
    host,
    shadow,
    track,
    replies,
    stage: get('.stage'),
    float: control('float'),
    dismissMenu,
    placeMenu: () => {
      placeMenu();
      relayout();
    },
    empty(message, retry = '', values) {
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
      get('.post-bar').hidden = !video;
      get('.stage-nav').hidden = !video;
      controls.hidden = !video;
      get('.empty').hidden = Boolean(video);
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
      fullscreenPostCaption.hidden = !fullscreenActive || !video?.text;
      if (fullscreenActive && video?.text) fullscreenIdle.activity();
      showReplyCount(video?.replyCount);
      captionExpanded = false;
      measureCaption();
      syncLinks(video?.postId);
    },
    playback(video, muted = video.muted) {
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
      fullscreenPostCaption.hidden = !active || !fullscreenPostText.textContent;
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
      const doc = host.ownerDocument;
      historyList.replaceChildren(
        ...items.map(item => {
          const entry = doc.createElement('li');
          const button = doc.createElement('button');
          button.type = 'button';
          button.className = 'history-item';
          button.dataset.action = 'history-item';
          button.dataset.value = item.key;
          button.disabled = !item.available || item.current;
          if (item.current) button.setAttribute('aria-current', 'true');
          const thumb = doc.createElement('span');
          thumb.className = 'history-thumb';
          const letter = initial(item.name, item.handle);
          if (item.poster) {
            const image = doc.createElement('img');
            image.alt = '';
            image.loading = 'lazy';
            image.addEventListener('error', () => thumb.replaceChildren(letter), { once: true });
            image.src = item.poster;
            thumb.append(image);
          } else thumb.textContent = letter;
          const body = doc.createElement('span');
          body.className = 'history-body';
          const who = doc.createElement('strong');
          text(who, () => item.name || (item.handle ? `@${item.handle}` : translate('Post on X')));
          const heading = doc.createElement('span');
          heading.className = 'history-item-heading';
          const time = doc.createElement('time');
          time.className = 'history-time';
          const date = new Date(item.at);
          time.dateTime = date.toISOString();
          text(time, () => new Intl.DateTimeFormat(language(), { timeStyle: 'short' }).format(date));
          attribute(time, 'title', () =>
            new Intl.DateTimeFormat(language(), { dateStyle: 'medium', timeStyle: 'short' }).format(date),
          );
          heading.append(who, time);
          const what = doc.createElement('span');
          what.className = 'history-text';
          what.textContent = item.text;
          body.append(heading, what);
          const meta = doc.createElement('span');
          meta.className = 'history-meta';
          if (item.current) {
            const badge = doc.createElement('span');
            badge.className = 'history-badge';
            text(badge, 'Now playing');
            meta.append(badge);
          } else if (!item.available) {
            const badge = doc.createElement('span');
            badge.className = 'history-badge muted';
            text(badge, 'Not in this feed');
            meta.append(badge);
          }
          for (const [kind, label] of HISTORY_ACTION_LABELS) {
            if (item.stats?.[kind] !== true) continue;
            const action = doc.createElement('span');
            action.className = 'history-action';
            action.dataset.kind = kind;
            action.setAttribute('role', 'img');
            attribute(action, 'aria-label', label);
            attribute(action, 'title', label);
            action.innerHTML = icon(kind);
            meta.append(action);
          }
          if (meta.childElementCount) body.append(meta);
          button.append(thumb, body);
          entry.append(button);
          return entry;
        }),
      );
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
    toggleUpNext(active, focus) {
      if (active) panel = 'up-next';
      else if (panel === 'up-next') panel = null;
      syncPanels();
      measureCaption();
      if (focus) upNextButton.focus();
    },
    panelCollapsible: () => collapseButton.checkVisibility(),
    panel: () => panel,
    cinemaAvailable: () => control('cinema').checkVisibility(),
    upNext(items, origin, values) {
      text(get('.up-next-origin'), origin, values);
      const keys = items.map(item => item.key).join('\n');
      if (upNextList.dataset.keys !== keys) {
        upNextList.dataset.keys = keys;
        // The list shifts by one at every video: rows already shown are kept, with their loaded thumbnail.
        const rows = new Map<string, HTMLLIElement>();
        for (const row of upNextList.querySelectorAll<HTMLLIElement>(':scope > li')) {
          const key = row.firstElementChild?.getAttribute('data-value');
          if (key) rows.set(key, row);
        }
        // Moving a row detaches it for a moment: a row that had the focus gets it back.
        const focused = shadow.activeElement;
        upNextList.replaceChildren(...items.map(item => rows.get(item.key) ?? upNextEntry(item)));
        if (isFocusable(focused) && focused.isConnected && shadow.activeElement !== focused)
          focused.focus({ preventScroll: true });
      }
      get('.up-next-empty').hidden = items.length > 0;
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
