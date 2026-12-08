/** Replies panel: list rendering, profile previews, "based in" labels and frame-based auto-scroll. */

import { type PostRecord, postURL } from '@scrollkit/adapter-x';
import type { ConversationReply, ConversationView } from '@scrollkit/core';
import { language, translate } from '@scrollkit/i18n';
import { attribute, text as label } from '@scrollkit/i18n/dom';
import { icon, type Overlays } from '@scrollkit/ui';
import { relativeTime, richText } from './markup';
import { type AboutLookup, type ProfileCard, renderOrigin, verifiedMark } from './profile';
import { type TextTranslator, translateToggle } from './translate';

type ScheduledFrame = { owner: Window; id: number } | null;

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
/** "Based in" labels are looked up for replies on screen, checked at most this often while the list moves. */
const ORIGIN_SCAN_MS = 400;
/** Replies of each post whose author's country is looked up without being asked. */
const AUTO_ORIGINS = 6;
/** How long the pointer rests on a reply before its author's country is looked up. */
const ORIGIN_DWELL_MS = 350;

export type RepliesView = ConversationView['replies'] & {
  resetWindow(): void;
  /** Multiplies the default auto-scroll pace (0.5–2). */
  scrollSpeed(factor: number): void;
  /** Handle of the post author, to mark their replies. */
  author(handle: string | undefined): void;
  /** Looks up the "based in" labels of the replies on screen (after the panel is shown or resized). */
  refreshOrigins(): void;
  /** Redraws the actions of a reply after its state changed on X. */
  redraw(id: string): void;
  /** Scrolls by a fraction of the list's height (phone touch pad); pauses auto-scroll like a manual scroll. */
  scrollBy(delta: number): void;
};

/** Like, repost and bookmark on replies, through the same post actions as the video's post. */
export interface ReplyActions {
  read(id: string): PostRecord | null;
  toggle(id: string, kind: ReplyAction): void;
}
export type ReplyAction = 'like' | 'repost' | 'bookmark';

const REPLY_ACTIONS: readonly (readonly [ReplyAction, 'like' | 'repost' | 'bookmark', string, string])[] = [
  ['like', 'like', 'Like', 'Unlike'],
  ['repost', 'repost', 'Repost', 'Undo repost'],
  ['bookmark', 'bookmark', 'Bookmark', 'Remove bookmark'],
];

export function createRepliesView(
  host: HTMLElement,
  overlays: Overlays,
  profile: ProfileCard,
  onMore: () => void,
  {
    about,
    actions,
    translator,
  }: { about?: AboutLookup | undefined; actions?: ReplyActions | undefined; translator?: TextTranslator | undefined } = {},
): RepliesView {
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
  /** Placeholder replies while a page loads: a full column first, two rows under loaded replies. */
  const skeleton = inThread('.reply-skeleton');
  const skeletonRow =
    '<div class="reply-skeleton-row"><i class="avatar"></i><span><i class="line short"></i><i class="line"></i><i class="line mid"></i></span></div>';
  const more = inThread<HTMLButtonElement>('[data-action="more"]');
  const control = (name: string) => inThread(`[data-action="${name}"]`);
  const view = (): Window => {
    const owner = host.ownerDocument.defaultView;
    if (!owner) throw new Error('The player is detached from its window.');
    return owner;
  };
  let scrollRunning = false;
  let scrollFrame: ScheduledFrame = null;
  let lastTick: number | undefined;
  let remainder = 0;
  let bottomSince: number | undefined;
  let pauseUntil = 0;
  let speedFactor = 1;
  let postAuthor = '';
  /** Action bars of the replies on screen, by reply id. */
  const bars = new Map<string, HTMLElement>();

  const drawActions = (id: string, fallback?: ConversationReply) => {
    const bar = bars.get(id);
    if (!bar || !actions) return;
    const state = actions.read(id);
    for (const [kind, , verb, inverse] of REPLY_ACTIONS) {
      const button = bar.querySelector<HTMLButtonElement>(`[data-kind="${kind}"]`);
      if (!button) continue;
      const pressed = state?.stats[kind] === true;
      const busy = Boolean(state?.pending.has(kind));
      const count = state?.stats[`${kind}Count`] ?? fallback?.[`${kind}Count`];
      button.setAttribute('aria-pressed', String(pressed));
      button.setAttribute('aria-busy', String(busy));
      button.disabled = busy;
      const title = pressed ? inverse : verb;
      attribute(button, 'title', title);
      attribute(button, 'aria-label', () =>
        count !== undefined && count > 0 ? `${translate(title)} · ${formats[language()].count.format(count)}` : translate(title),
      );
      const value = button.querySelector('span');
      if (value) label(value, () => (count !== undefined && count > 0 ? formats[language()].count.format(count) : ''));
    }
  };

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

  for (const type of ['wheel', 'pointerdown', 'keydown'] as const) {
    answerScroll.addEventListener(type, pauseScroll, { passive: true });
  }
  /**
   * "Based in" labels. X allows few of these lookups, so only the first replies of a post are looked up on their own
   * (`data-origin="pending"`, once they are on screen); the others (`"on-demand"`) wait until the reader shows
   * interest: the pointer rests on the reply, the keyboard reaches it, or its profile card opens. Auto-scroll alone
   * never asks X. Accounts already known show at once.
   */
  let originScan: ScheduledFrame = null;
  let lastOriginScan = 0;
  /** Replies of the current post whose label was set up, to tell the first ones from the rest. */
  let originSlots = 0;
  const fillOrigins = (handle: string, details: Parameters<typeof renderOrigin>[1]) => {
    for (const element of answerList.querySelectorAll<HTMLElement>('.account-origin[data-handle]')) {
      if (element.dataset.handle?.toLowerCase() !== handle.toLowerCase()) continue;
      element.dataset.origin = 'done';
      renderOrigin(element, details);
    }
  };
  const loadOrigin = (element: HTMLElement, urgent: boolean) => {
    const state = element.dataset.origin;
    if (!about || (state !== 'pending' && state !== 'on-demand')) return;
    const handle = element.dataset.handle ?? '';
    element.dataset.origin = 'loading';
    void about.load(handle, { urgent }).then(details => {
      if (details === null && about.peek(handle) === undefined) {
        // Dropped from a busy queue: asked again the next time.
        element.dataset.origin = state;
        return;
      }
      fillOrigins(handle, details);
    });
  };
  const scanOrigins = () => {
    originScan = null;
    if (!about || thread.hidden || !answerScroll.clientHeight) return;
    const now = performance.now();
    if (now - lastOriginScan < ORIGIN_SCAN_MS) {
      scheduleOrigins();
      return;
    }
    lastOriginScan = now;
    const box = answerScroll.getBoundingClientRect();
    for (const element of answerList.querySelectorAll<HTMLElement>('.account-origin[data-origin="pending"]')) {
      // The label is hidden until known: its reply row tells whether it is on screen.
      const place = (element.closest('li') ?? element).getBoundingClientRect();
      if (place.bottom < box.top - 40 || place.top > box.bottom + 40) continue;
      loadOrigin(element, false);
    }
  };
  /**
   * The reader shows interest in a reply: the pointer moved onto it and rests there (replies scrolling under a still
   * pointer do not count), the keyboard reached it, or it was pressed. Its author is then looked up first.
   */
  let dwell: { owner: Window; id: number; item: Element } | null = null;
  const stopDwell = () => {
    if (dwell) dwell.owner.clearTimeout(dwell.id);
    dwell = null;
  };
  const interest = (target: EventTarget | null, delay: number) => {
    const item = target instanceof Element ? target.closest('.reply-list li') : null;
    if (delay && item && dwell?.item === item) return;
    stopDwell();
    const element = item?.querySelector<HTMLElement>('.account-origin');
    if (!item || !element) return;
    if (!delay) {
      loadOrigin(element, true);
      return;
    }
    const owner = view();
    dwell = {
      owner,
      item,
      id: owner.setTimeout(() => {
        dwell = null;
        if (item.matches(':hover')) loadOrigin(element, true);
      }, delay),
    };
  };
  answerList.addEventListener('pointermove', event => {
    if (event.pointerType !== 'touch') interest(event.target, ORIGIN_DWELL_MS);
  });
  answerList.addEventListener('pointerleave', stopDwell);
  answerList.addEventListener('focusin', event => interest(event.target, 0));
  answerList.addEventListener('pointerdown', event => interest(event.target, 0));
  const scheduleOrigins = () => {
    if (!about || originScan) return;
    const owner = view();
    originScan = { owner, id: owner.requestAnimationFrame(scanOrigins) };
  };

  answerScroll.addEventListener(
    'scroll',
    () => {
      scheduleOrigins();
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
    if (reply.verified) {
      const mark = doc.createElement('span');
      mark.className = 'verified-mark';
      mark.setAttribute('role', 'img');
      mark.innerHTML = icon('verified');
      verifiedMark(mark, reply);
      author.append(mark);
    }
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
    // Where the account is based, then the date, on the right of the name.
    const meta = doc.createElement('span');
    meta.className = 'reply-meta';
    if (about && /^[a-z0-9_]{1,15}$/i.test(reply.handle)) {
      const origin = doc.createElement('span');
      origin.className = 'account-origin';
      origin.dataset.handle = reply.handle;
      const known = about.peek(reply.handle);
      origin.dataset.origin = known !== undefined ? 'done' : originSlots < AUTO_ORIGINS ? 'pending' : 'on-demand';
      originSlots++;
      renderOrigin(origin, known);
      meta.append(origin);
    }
    if (reply.date && Number.isFinite(Date.parse(reply.date))) {
      const time = doc.createElement('time');
      time.className = 'reply-time';
      const date = new Date(reply.date);
      time.dateTime = date.toISOString();
      label(time, () => relativeTime(date));
      attribute(time, 'title', () => formats[language()].full.format(date));
      meta.append(time);
    }
    if (meta.childElementCount) body.append(meta);
    const paragraph = doc.createElement('p');
    paragraph.dir = 'auto';
    if (reply.text) paragraph.append(richText(doc, reply.text));
    else label(paragraph, 'View this reply on X');
    body.append(paragraph);
    const toggle = translateToggle(doc, translator, { text: reply.text, lang: reply.lang }, value => {
      paragraph.replaceChildren(richText(doc, value));
    });
    if (toggle) body.append(toggle);
    if (actions && /^\d{1,25}$/.test(reply.id)) {
      // Like, repost and bookmark the reply on X, with its counts; replying opens X's composer.
      const bar = doc.createElement('div');
      bar.className = 'reply-actions';
      for (const [kind, glyph] of REPLY_ACTIONS) {
        const button = doc.createElement('button');
        button.type = 'button';
        button.className = 'reply-action';
        button.dataset.kind = kind;
        button.innerHTML = icon(glyph);
        button.append(doc.createElement('span'));
        button.addEventListener('click', event => {
          event.stopPropagation();
          actions.toggle(reply.id, kind);
        });
        bar.append(button);
      }
      const answer = doc.createElement('a');
      answer.className = 'reply-action';
      answer.dataset.kind = 'reply';
      answer.href = `https://x.com/intent/post?in_reply_to=${encodeURIComponent(reply.id)}`;
      answer.target = '_blank';
      answer.rel = 'noopener';
      answer.innerHTML = icon('replies');
      attribute(answer, 'title', 'Reply on X');
      attribute(answer, 'aria-label', 'Reply on X');
      bar.append(answer);
      body.append(bar);
      bars.set(reply.id, bar);
      drawActions(reply.id, reply);
    } else if (reply.likeCount !== undefined && Number.isSafeInteger(reply.likeCount) && reply.likeCount > 0) {
      // Read-only count: liking a reply happens on X.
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
      profile.bind(
        preview,
        () => reply,
        () => !thread.hidden,
      );
      item.append(preview, body);
    } else item.append(avatar, body);
    return item;
  }

  return {
    resetWindow() {
      profile.cancel();
      resetScrollFrame();
      if (originScan) originScan.owner.cancelAnimationFrame(originScan.id);
      originScan = null;
      scheduleOrigins();
    },
    refreshOrigins() {
      scheduleOrigins();
    },
    redraw(id) {
      drawActions(id);
    },
    author(handle) {
      postAuthor = handle?.toLowerCase() ?? '';
    },
    scrollSpeed(factor) {
      speedFactor = Number.isFinite(factor) ? Math.min(2, Math.max(0.5, factor)) : 1;
    },
    scrollBy(delta) {
      pauseScroll();
      const atBottom = answerScroll.scrollTop >= answerScroll.scrollHeight - answerScroll.clientHeight - 2;
      if (delta > 0 && atBottom && more.dataset.nextPage === 'true') onMore();
      answerScroll.scrollBy({ top: answerScroll.clientHeight * delta, behavior: 'instant' });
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
      profile.cancel();
      if (overlays.current()?.name === 'profile') overlays.dismiss();
      answerList.replaceChildren();
      bars.clear();
      originSlots = 0;
      answerScroll.scrollTop = 0;
      pauseUntil = 0;
      bottomSince = undefined;
      remainder = 0;
    },
    appendReplies(replies) {
      answerList.append(...replies.map(replyItem));
      scheduleOrigins();
    },
    replyStatus(status, next = '', pending = false, hasNext = false) {
      label(answerStatus, status);
      answerStatus.hidden = !status;
      // While replies load, placeholders stand in for them (the status stays for screen readers only).
      const loading = status === 'Loading replies…';
      answerStatus.classList.toggle('visually-hidden', loading);
      const rows = loading ? (answerList.childElementCount ? 2 : 6) : 0;
      if (skeleton.childElementCount !== rows) skeleton.innerHTML = skeletonRow.repeat(rows);
      skeleton.hidden = !rows;
      more.hidden = !next;
      more.disabled = pending;
      label(more, next || '');
      more.dataset.nextPage = String(hasNext);
    },
  };
}
