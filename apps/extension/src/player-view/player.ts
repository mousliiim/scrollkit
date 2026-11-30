/**
 * The player view: an isolated Shadow DOM overlay on x.com that can move into a Document
 * Picture-in-Picture window. It renders state pushed by the media deck, the conversation and the window
 * controller, and forwards user intents to {@link PlayerActions}. It never owns playback state.
 */

import type { PostRecord } from '@scrollkit/adapter-x';
import { postURL } from '@scrollkit/adapter-x';
import {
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
import { choice, clock, countLabel, rateLabel } from './markup';
import styles from './player.css?inline';
import { createRepliesView, type RepliesView } from './replies';
import { createSpeedControls } from './speed-controls';
import { playerMarkup, REPLIES_SPEEDS } from './template';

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
  split(value: number, commit: boolean): void;
  replies(): void;
  'hide-replies'(): void;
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
  close(): void;
}

/** Actions reachable from `data-action` buttons (they receive the button's `data-value`). */
type ButtonAction = Exclude<keyof PlayerActions, 'setVolume' | 'seek' | 'scrub' | 'scroll' | 'split' | 'speedPreview'>;

export interface PlayerView extends DeckView, ConversationView, WindowView, KeyboardView {
  host: HTMLElement;
  shadow: ShadowRoot;
  track: HTMLElement;
  replies: RepliesView;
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
  /** Phone remote link and external screen state, for the header indicator. */
  remote(state: RemoteIndicator): void;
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
const MENU_CLOSING_ACTIONS = new Set(['quality', 'theme', 'resize', 'fit', 'download', 'replies-speed']);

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

export function createPlayerView(actions: PlayerActions): PlayerView {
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
  const layout = get('.layout');
  const split = get('.split');
  const thread = get('.thread');
  const answersButton = control('replies');
  const historyButton = shadow.querySelector<HTMLButtonElement>('.panel-tab[data-action="history"]');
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
  answersButton.setAttribute('aria-expanded', 'false');
  answersButton.setAttribute('aria-controls', 'thread');
  const overlays = createOverlays(shadow, menuTrigger);
  const replies = createRepliesView(host, overlays, actions.more);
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
      element.textContent = new Intl.DateTimeFormat(language(), { dateStyle: 'medium', timeStyle: 'short' }).format(date);
    } else {
      element.removeAttribute('datetime');
      element.textContent = '';
    }
  };
  const initial = (name: string | undefined, handle: string | undefined) => (name || handle || 'X').slice(0, 1).toUpperCase();

  for (const element of [control('down'), control('up'), control('download'), answersButton]) element.disabled = true;
  shadow.addEventListener('click', event => {
    const origin = event.target;
    if (!isElement(origin)) return;
    const trigger = origin.closest<HTMLElement>('[data-menu]');
    if (trigger) {
      const name = trigger.dataset.menu ?? '';
      if (opened()?.name === name) dismissMenu(true);
      else {
        const anchor =
          name === 'appearance' || name === 'speed' || name === 'replies-speed' || name === 'remote'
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

  // "Replies 12" tab: the count next to the label; the title says what a press does.
  let replyCount: number | undefined;
  const repliesLabel = get('.replies-label');
  const repliesCount = get('.replies-count');
  const labelRepliesButton = () => {
    const open = answersButton.getAttribute('aria-expanded') === 'true';
    const label = open ? 'Hide replies (R)' : 'Show replies (R)';
    text(repliesLabel, 'Replies');
    repliesCount.hidden = replyCount === undefined;
    text(repliesCount, () => (replyCount === undefined ? '' : countLabel(replyCount)));
    const title = () => (replyCount === undefined ? translate(label) : `${translate(label)} · ${countLabel(replyCount)}`);
    attribute(answersButton, 'aria-label', title);
    attribute(answersButton, 'title', title);
  };
  const threadCount = get('.thread .thread-count');
  const showReplyCount = (count?: number) => {
    replyCount = count;
    threadCount.hidden = count === undefined;
    text(threadCount, () => (count === undefined ? '' : countLabel(count)));
    labelRepliesButton();
  };
  let repliesOpen = false;
  let historyOpen = false;
  const syncPanels = () => {
    layout.classList.toggle('show-thread', repliesOpen || historyOpen);
    layout.classList.toggle('show-history', historyOpen);
    thread.hidden = !repliesOpen;
    historyPanel.hidden = !historyOpen;
    historyButton?.setAttribute('aria-expanded', String(historyOpen));
    historyButton?.setAttribute('aria-pressed', String(historyOpen));
  };

  // The post description is clamped; "Show more" appears only when the text does not fit.
  const captionText = get('.caption');
  const captionMore = get<HTMLButtonElement>('.caption-more');
  const postCard = get('.post');
  let captionExpanded = false;
  const measureCaption = () => {
    postCard.classList.toggle('expanded', captionExpanded);
    captionMore.setAttribute('aria-expanded', String(captionExpanded));
    text(captionMore, captionExpanded ? 'Show less' : 'Show more');
    if (captionExpanded) {
      captionMore.hidden = false;
      return;
    }
    captionMore.hidden = true;
    host.ownerDocument.defaultView?.requestAnimationFrame(() => {
      captionMore.hidden = captionText.hidden || captionText.scrollHeight <= captionText.clientHeight + 1;
    });
  };
  captionMore.addEventListener('click', () => {
    captionExpanded = !captionExpanded;
    measureCaption();
  });

  const view: PlayerView = {
    host,
    shadow,
    track,
    replies,
    stage: get('.stage'),
    float: control('float'),
    dismissMenu,
    placeMenu: () => placeMenu(),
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
      control('auto-next').setAttribute('aria-pressed', String(enabled));
    },
    captions(available, enabled) {
      control('captions').hidden = !available;
      control('captions').setAttribute('aria-pressed', String(enabled));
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
      attribute(framing, 'title', fill ? 'Fill · Cropped to frame (V)' : 'Fit · Whole image (V)');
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
      const avatar = get('.post-avatar');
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
      formatDate(get<HTMLTimeElement>('.post-date'), video?.date);
      get('.thread-author').textContent = video?.user ? handle : '';
      get('.caption').textContent = video?.text ?? '';
      get('.caption').hidden = !video?.text;
      fullscreenPostAuthor.textContent = video?.name || (video?.user ? `@${video.user}` : translate('Post on X'));
      fullscreenPostHandle.textContent = video?.name && video.user ? `@${video.user}` : '';
      fullscreenPostInitial.textContent = letter;
      fullscreenPostImage.hidden = !video?.avatar;
      if (video?.avatar && fullscreenPostImage.src !== video.avatar) fullscreenPostImage.src = video.avatar;
      else if (!video?.avatar) fullscreenPostImage.removeAttribute('src');
      formatDate(fullscreenPostTime, video?.date);
      fullscreenPostText.textContent = video?.text ?? '';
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
      get('.time').textContent = `${clock(video.currentTime)} / ${clock(duration)}`;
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
      shell.setAttribute('aria-modal', String(!active));
      control('float').hidden = !supported;
      control('fullscreen').hidden = active;
      const size = menuTrigger('size');
      if (size) size.hidden = !active;
      setControl('float', active ? 'restore' : 'float', active ? 'Return player to tab' : 'Open floating player');
      const caption = control('float').querySelector('span');
      if (caption) text(caption, active ? 'Return to tab' : 'Mini player');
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
      setControl('fullscreen', active ? 'shrink' : 'fullscreen', active ? 'Exit fullscreen' : 'Fullscreen');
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
      fullscreenCommentText.textContent = reply.text || '';
      formatDate(fullscreenCommentTime, reply.date);
      renderStats(fullscreenCommentStats, reply);
    },
    presentation(enabled) {
      host.toggleAttribute('data-presentation', enabled);
      view.full(enabled);
    },
    navigate(previous, next) {
      control('up').disabled = !previous;
      control('down').disabled = !next;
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
      repliesOpen = active;
      if (active) historyOpen = false;
      syncPanels();
      if (!active && opened()?.name === 'profile') dismissMenu();
      answersButton.setAttribute('aria-expanded', String(active));
      labelRepliesButton();
      measureCaption();
      if (focus) (active ? control('hide-replies') : answersButton).focus();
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
        text(caption, () => (kind !== 'bookmark' && count !== undefined && count > 0 ? countLabel(count) : ''));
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
      historyOpen = active;
      if (active) repliesOpen = false;
      answersButton.setAttribute('aria-expanded', String(repliesOpen));
      labelRepliesButton();
      syncPanels();
      measureCaption();
      if (focus) (active ? get<HTMLButtonElement>('.history [data-action="history"]') : historyButton)?.focus();
    },
    remote({ link, screen }) {
      for (const dot of shadow.querySelectorAll<HTMLElement>('.remote-dot')) dot.dataset.state = link;
      const line = get('.remote-line');
      text(line, link === 'online' ? 'Connected' : link === 'offline' ? 'Remote not running' : 'Off');
      get('.remote-screen').hidden = !screen;
      const trigger = menuTrigger('remote');
      if (trigger) {
        const title =
          link === 'online'
            ? 'Phone remote · connected'
            : link === 'offline'
              ? 'Phone remote · not running'
              : 'Phone remote · off';
        attribute(trigger, 'title', title);
        attribute(trigger, 'aria-label', title);
      }
    },
  };
  return view;
}
