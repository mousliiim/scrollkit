/** Replies panel: list rendering, profile preview card and frame-based auto-scroll. */

import { postURL } from '@scrollkit/adapter-x';
import type { ConversationReply, ConversationView } from '@scrollkit/core';
import { language, translate } from '@scrollkit/i18n';
import { attribute, text as label } from '@scrollkit/i18n/dom';
import { icon, type Overlays } from '@scrollkit/ui';
import { relativeTime, richText } from './markup';

type ScheduledFrame = { owner: Window; id: number } | null;
type ScheduledTimer = { owner: Window; id: number } | null;

const formats = {
  en: createFormats('en'),
  fr: createFormats('fr'),
};

function createFormats(locale: string) {
  return {
    count: new Intl.NumberFormat(locale, { notation: 'compact' }),
    full: new Intl.DateTimeFormat(locale, { dateStyle: 'full', timeStyle: 'long' }),
  };
}

/** Auto-scroll speed in pixels per millisecond. */
const SCROLL_SPEED = 0.022;
/** Manual interaction pauses auto-scroll for this long. */
const MANUAL_PAUSE_MS = 4500;

export type RepliesView = ConversationView['replies'] & {
  resetWindow(): void;
  /** Multiplies the default auto-scroll pace (0.5–2). */
  scrollSpeed(factor: number): void;
  /** Handle of the post author, to mark their replies. */
  author(handle: string | undefined): void;
};

export function createRepliesView(host: HTMLElement, overlays: Overlays, onMore: () => void): RepliesView {
  const root = host.shadowRoot;
  if (!root) throw new Error('The player host has no shadow root.');
  const find = <T extends HTMLElement = HTMLElement>(scope: ParentNode, selector: string): T => {
    const element = scope.querySelector<T>(selector);
    if (!element) throw new Error(`Player markup is missing ${selector}.`);
    return element;
  };
  // The profile card is a root-level flyout; everything else belongs to the replies panel. Other panels of the
  // column reuse the same classes (`.thread-scroll`, `.thread-status`), so lookups stay inside `#thread`.
  const get = <T extends HTMLElement = HTMLElement>(selector: string): T => find<T>(root, selector);
  const thread = get('#thread');
  const inThread = <T extends HTMLElement = HTMLElement>(selector: string): T => find<T>(thread, selector);
  const answerList = inThread('.reply-list');
  const answerScroll = inThread('.thread-scroll');
  const answerStatus = inThread('.thread-status');
  const profile = get('.profile-card');
  const more = inThread<HTMLButtonElement>('[data-action="more"]');
  const control = (name: string) => inThread(`[data-action="${name}"]`);
  const view = (): Window => {
    const owner = host.ownerDocument.defaultView;
    if (!owner) throw new Error('The player is detached from its window.');
    return owner;
  };
  let profilePinned = false;
  let profileTimer: ScheduledTimer = null;
  let scrollRunning = false;
  let scrollFrame: ScheduledFrame = null;
  let lastTick: number | undefined;
  let remainder = 0;
  let bottomSince: number | undefined;
  let pauseUntil = 0;
  let speedFactor = 1;
  let postAuthor = '';

  const pauseScroll = () => {
    pauseUntil = performance.now() + MANUAL_PAUSE_MS;
    bottomSince = undefined;
  };
  const scheduleScroll = () => {
    if (!scrollRunning || scrollFrame) return;
    // The frame is requested from the window that currently shows the player (tab or mini player).
    const owner = view();
    scrollFrame = { owner, id: owner.requestAnimationFrame(scrollReplies) };
  };
  const scrollReplies = (now: number) => {
    scrollFrame = null;
    const elapsed = lastTick === undefined ? 0 : Math.min(now - lastTick, 60);
    lastTick = now;
    // A list without a box (cinema, collapsed panel area) neither scrolls nor loads further pages in the background.
    if (performance.now() >= pauseUntil && !overlays.current() && answerList.childElementCount && answerScroll.clientHeight) {
      const bottom = answerScroll.scrollHeight - answerScroll.clientHeight;
      if (answerScroll.scrollTop < bottom - 1) {
        bottomSince = undefined;
        remainder += elapsed * SCROLL_SPEED * speedFactor;
        const pixels = Math.floor(remainder);
        remainder -= pixels;
        if (pixels) answerScroll.scrollTop += pixels;
      } else if (more.dataset.nextPage === 'true') {
        bottomSince ??= now;
        if (now - bottomSince > 1200) {
          bottomSince = undefined;
          onMore();
        }
      }
    }
    scheduleScroll();
  };
  const resetScrollFrame = () => {
    if (scrollFrame) scrollFrame.owner.cancelAnimationFrame(scrollFrame.id);
    scrollFrame = null;
    lastTick = bottomSince = undefined;
    remainder = 0;
  };

  const clearProfileTimer = () => {
    if (profileTimer) profileTimer.owner.clearTimeout(profileTimer.id);
    profileTimer = null;
  };
  const deferProfile = (callback: () => void, delay: number) => {
    clearProfileTimer();
    const owner = view();
    profileTimer = { owner, id: owner.setTimeout(callback, delay) };
  };

  const hideProfile = () => {
    clearProfileTimer();
    if (!profilePinned && overlays.current()?.name === 'profile') overlays.dismiss();
  };
  const showProfile = (avatar: HTMLElement, reply: ConversationReply, pinned = false) => {
    const current = overlays.current();
    if (!avatar.isConnected || thread.hidden || (current && current.name !== 'profile' && !pinned)) return;
    if (pinned && profilePinned && current?.anchor === avatar) {
      overlays.dismiss(true);
      return;
    }
    profilePinned = pinned;
    const photo = get('.profile-photo');
    photo.textContent = (reply.name || reply.handle).slice(0, 1).toUpperCase();
    if (reply.avatar) {
      const image = host.ownerDocument.createElement('img');
      image.alt = '';
      image.addEventListener(
        'error',
        () => {
          image.src = reply.avatar;
        },
        { once: true },
      );
      image.src = reply.avatar.replace(/_(?:normal|bigger|mini)(\.[a-z]+)(?=[?#]|$)/i, '_400x400$1');
      photo.replaceChildren(image);
    }
    get('.profile-name').textContent = reply.name || `@${reply.handle}`;
    get('.profile-handle').textContent = `@${reply.handle}`;
    const bio = get('.profile-bio');
    bio.textContent = reply.bio || '';
    bio.hidden = !reply.bio;
    const count = get('.profile-followers');
    label(count, () =>
      reply.followers !== undefined && Number.isFinite(reply.followers)
        ? translate('{count} followers', { count: formats[language()].count.format(reply.followers) })
        : '',
    );
    count.hidden = !count.textContent;
    get<HTMLAnchorElement>('.profile-card a').href = `https://x.com/${encodeURIComponent(reply.handle)}`;
    overlays.show('profile', avatar, pinned);
  };
  profile.addEventListener('pointerenter', clearProfileTimer);
  profile.addEventListener('pointerleave', () => deferProfile(hideProfile, 180));

  for (const type of ['wheel', 'pointerdown', 'keydown'] as const) {
    answerScroll.addEventListener(type, pauseScroll, { passive: true });
  }
  answerScroll.addEventListener(
    'scroll',
    () => {
      const current = overlays.current();
      if (current?.name !== 'profile') return;
      const anchor = current.anchor.getBoundingClientRect();
      const list = answerScroll.getBoundingClientRect();
      if (anchor.bottom <= list.top || anchor.top >= list.bottom) overlays.dismiss();
      else overlays.place();
    },
    { passive: true },
  );

  function replyItem(reply: ConversationReply): HTMLLIElement {
    const doc = host.ownerDocument;
    const item = doc.createElement('li');
    if (reply.nested) item.className = 'nested';
    let avatar: HTMLElement;
    if (reply.avatar) {
      const image = doc.createElement('img');
      image.src = reply.avatar;
      image.alt = '';
      image.loading = 'lazy';
      avatar = image;
    } else {
      avatar = doc.createElement('span');
      avatar.textContent = (reply.name || reply.handle || 'X').slice(0, 1).toUpperCase();
      avatar.setAttribute('aria-hidden', 'true');
    }
    avatar.className = 'reply-avatar';
    const body = doc.createElement('div');
    body.className = 'reply-body';
    const author = doc.createElement('a');
    author.className = 'reply-author';
    author.href = postURL(reply.id);
    author.target = '_blank';
    author.rel = 'noopener';
    const name = doc.createElement('strong');
    label(name, () => reply.name || (reply.handle ? `@${reply.handle}` : translate('X user')));
    author.append(name);
    if (postAuthor && reply.handle.toLowerCase() === postAuthor) {
      const badge = doc.createElement('span');
      badge.className = 'reply-badge';
      label(badge, 'Author');
      author.append(badge);
    }
    if (reply.handle && reply.name) {
      const handle = doc.createElement('span');
      handle.className = 'reply-handle';
      handle.textContent = `@${reply.handle}`;
      author.append(handle);
    }
    body.append(author);
    if (reply.date && Number.isFinite(Date.parse(reply.date))) {
      const time = doc.createElement('time');
      time.className = 'reply-time';
      const date = new Date(reply.date);
      time.dateTime = date.toISOString();
      label(time, () => relativeTime(date));
      attribute(time, 'title', () => formats[language()].full.format(date));
      body.append(time);
    }
    const paragraph = doc.createElement('p');
    paragraph.dir = 'auto';
    if (reply.text) paragraph.append(richText(doc, reply.text));
    else label(paragraph, 'View this reply on X');
    body.append(paragraph);
    // Read-only count: liking a reply happens on X.
    if (reply.likeCount !== undefined && Number.isSafeInteger(reply.likeCount) && reply.likeCount > 0) {
      const likes = doc.createElement('span');
      likes.className = 'reply-likes';
      likes.setAttribute('role', 'img');
      const count = reply.likeCount;
      attribute(likes, 'aria-label', () => translate('{count} likes', { count: formats[language()].count.format(count) }));
      likes.innerHTML = icon('like');
      const value = doc.createElement('span');
      label(value, () => formats[language()].count.format(count));
      likes.append(value);
      body.append(likes);
    }
    if (/^[a-z0-9_]{1,15}$/i.test(reply.handle)) {
      const preview = doc.createElement('button');
      preview.className = 'avatar-trigger';
      preview.type = 'button';
      attribute(preview, 'aria-label', 'Preview @{handle}', { handle: reply.handle });
      preview.setAttribute('aria-controls', 'menu-profile');
      preview.setAttribute('aria-expanded', 'false');
      preview.append(avatar);
      preview.addEventListener('pointerenter', () => deferProfile(() => showProfile(preview, reply), 160));
      preview.addEventListener('pointerleave', () => deferProfile(hideProfile, 200));
      preview.addEventListener('click', () => {
        clearProfileTimer();
        showProfile(preview, reply, true);
      });
      item.append(preview, body);
    } else item.append(avatar, body);
    return item;
  }

  return {
    resetWindow() {
      clearProfileTimer();
      resetScrollFrame();
    },
    author(handle) {
      postAuthor = handle?.toLowerCase() ?? '';
    },
    scrollSpeed(factor) {
      speedFactor = Number.isFinite(factor) ? Math.min(2, Math.max(0.5, factor)) : 1;
    },
    step(direction) {
      pauseScroll();
      const atBottom = answerScroll.scrollTop >= answerScroll.scrollHeight - answerScroll.clientHeight - 2;
      if (direction > 0 && atBottom && more.dataset.nextPage === 'true') onMore();
      answerScroll.scrollBy({
        top: Math.max(80, answerScroll.clientHeight * 0.65) * direction,
        behavior: view().matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
      });
    },
    autoScroll(enabled, running) {
      control('auto').setAttribute('aria-pressed', String(enabled));
      if (scrollRunning !== running) {
        scrollRunning = running;
        resetScrollFrame();
      }
      scheduleScroll();
    },
    clearReplies() {
      clearProfileTimer();
      if (overlays.current()?.name === 'profile') overlays.dismiss();
      answerList.replaceChildren();
      answerScroll.scrollTop = 0;
      pauseUntil = 0;
      bottomSince = undefined;
      remainder = 0;
    },
    appendReplies(replies) {
      answerList.append(...replies.map(replyItem));
    },
    replyStatus(status, next = '', pending = false, hasNext = false) {
      label(answerStatus, status);
      answerStatus.hidden = !status;
      more.hidden = !next;
      more.disabled = pending;
      label(more, next || '');
      more.dataset.nextPage = String(hasNext);
    },
  };
}
