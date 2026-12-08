/**
 * Video rows of the side column ("Up next" and "History"): one row design, one action menu.
 *
 * A row is a play button (thumbnail, post text, author, details) next to a "More actions" button. Rows are keyed by
 * clip: a new render updates rows in place, keeps loaded thumbnails and gives the focus back to the same row (or to
 * the row now at its place when it left the list), so playing a video from the list never drops the keyboard focus.
 *
 * Resting the mouse on a thumbnail plays a short muted preview in it, like YouTube: one shared video element, loaded
 * (lowest quality) only after the pointer stays, and emptied as soon as it leaves.
 *
 * Platform-free: links, labels and the actions offered come from the caller.
 */
import { language, translate } from '@scrollkit/i18n';
import { attribute, text } from '@scrollkit/i18n/dom';
import type { Overlays } from '@scrollkit/ui';
import { type IconName, icon } from '@scrollkit/ui';
import { clock, relativeTime } from './markup';

export interface MediaItem {
  key: string;
  name: string;
  handle: string;
  text: string;
  poster: string;
  /** Seconds, when the platform sent it with the post. */
  duration?: number | undefined;
  /** Post date as the platform sent it (shown as an age in "Up next"). */
  date?: string | undefined;
  /** When it was watched (shown in the history). */
  watchedAt?: number | undefined;
  /** `current`: on screen now. `elsewhere`: from an earlier feed (playing it starts a new one around it). */
  state?: 'current' | 'elsewhere' | undefined;
  /** The reader's own actions on the post, when known. */
  like?: boolean | undefined;
  repost?: boolean | undefined;
  bookmark?: boolean | undefined;
  /** Small video file for the hover preview (the platform's lowest quality). */
  preview?: string | undefined;
  /** Post and author pages, opened from the menu. */
  url?: string | undefined;
  profileURL?: string | undefined;
}

/** Feed state shown after the rows of "Up next". */
export type MediaListStatus = 'idle' | 'loading' | 'error' | 'end';

/** Menu entries the caller can offer; each one maps to a real action (`data-action`, the row key as value). */
export interface MediaMenuOptions {
  like?: string | undefined;
  bookmark?: string | undefined;
  copy?: string | undefined;
  remove?: string | undefined;
}

const STATE_ICONS = [
  ['like', 'Liked'],
  ['repost', 'Reposted'],
  ['bookmark', 'Saved'],
] as const;

/** Structural check: nodes in the Picture-in-Picture window belong to another realm. */
const isHTMLElement = (value: unknown): value is HTMLElement =>
  typeof value === 'object' && value !== null && 'focus' in value && 'closest' in value;

/** How long the pointer rests on a thumbnail before its preview loads: quick, yet a pointer passing by loads nothing. */
const PREVIEW_DELAY_MS = 350;

const initial = (item: MediaItem) => (item.name || item.handle || 'X').slice(0, 1).toUpperCase();

/** X posts have no title: the post text leads, the author follows. */
const titleOf = (item: MediaItem) =>
  item.text || translate('Video by {name}', { name: item.name || (item.handle ? `@${item.handle}` : translate('Post on X')) });

/** Orientation of a poster, so vertical and square videos are shown whole, on black, like on the stage. */
function shapeOf(image: HTMLImageElement): 'portrait' | 'square' | 'landscape' {
  const ratio = image.naturalWidth / Math.max(1, image.naturalHeight);
  return ratio < 0.9 ? 'portrait' : ratio > 1.15 ? 'landscape' : 'square';
}

export interface MediaList {
  render(items: readonly MediaItem[], status?: MediaListStatus): void;
  item(key: string): MediaItem | undefined;
  /** Ends a hover preview (the list was hidden, or the player closed). */
  stopPreview(): void;
}

export function createMediaList(
  list: HTMLOListElement,
  {
    action,
    menu,
  }: {
    /** Action of the play button (`up-next-item`, `history-item`). */
    action: string;
    /** Opens the action menu of a row. */
    menu: (item: MediaItem, anchor: HTMLElement) => void;
  },
): MediaList {
  const doc = list.ownerDocument;
  const items = new Map<string, MediaItem>();
  /** What a row shows, so an unchanged row is not touched again. */
  const drawn = new WeakMap<HTMLLIElement, string>();

  function thumbnail(item: MediaItem): HTMLElement {
    const thumb = doc.createElement('span');
    thumb.className = 'media-thumb';
    const fallback = () => {
      thumb.dataset.shape = 'none';
      const letter = doc.createElement('span');
      letter.className = 'media-initial';
      letter.textContent = initial(item);
      thumb.querySelector('img')?.remove();
      thumb.prepend(letter);
    };
    if (item.poster) {
      const image = doc.createElement('img');
      image.alt = '';
      image.loading = 'lazy';
      image.decoding = 'async';
      image.addEventListener(
        'load',
        () => {
          thumb.dataset.shape = shapeOf(image);
        },
        { once: true },
      );
      image.addEventListener('error', fallback, { once: true });
      image.src = item.poster;
      thumb.append(image);
    } else fallback();
    return thumb;
  }

  /** Parts of a row that change with its state: drawn again only when they differ. */
  function signature(item: MediaItem): string {
    return JSON.stringify([
      item.text,
      item.name,
      item.handle,
      item.duration,
      item.date,
      item.watchedAt,
      item.state,
      item.like,
      item.repost,
      item.bookmark,
    ]);
  }

  function fill(row: HTMLLIElement, item: MediaItem): void {
    const main = row.querySelector<HTMLButtonElement>('.media-main');
    const thumb = row.querySelector<HTMLElement>('.media-thumb');
    if (!main || !thumb) return;
    // The current video stays focusable (a disabled button would drop the focus): a press does nothing.
    main.setAttribute('aria-disabled', String(item.state === 'current'));
    if (item.state === 'current') main.setAttribute('aria-current', 'true');
    else main.removeAttribute('aria-current');
    // Bound (not removed) so a language change never brings back the hint of an earlier state.
    attribute(main, 'title', () => (item.state === 'elsewhere' ? translate('Play this video and related videos') : ''));
    row.dataset.state = item.state ?? '';

    for (const extra of thumb.querySelectorAll('.media-duration, .media-now')) extra.remove();
    if (item.duration) {
      const duration = doc.createElement('span');
      duration.className = 'media-duration';
      duration.textContent = clock(item.duration);
      thumb.append(duration);
    }
    if (item.state === 'current') {
      const now = doc.createElement('span');
      now.className = 'media-now';
      now.innerHTML = icon('play');
      const label = doc.createElement('span');
      text(label, 'Now playing');
      now.append(label);
      thumb.append(now);
    }

    const body = doc.createElement('span');
    body.className = 'media-body';
    const title = doc.createElement('strong');
    title.className = 'media-title';
    title.dir = 'auto';
    text(title, () => titleOf(item));
    const author = doc.createElement('span');
    author.className = 'media-author';
    author.dir = 'auto';
    author.textContent = item.name || (item.handle ? `@${item.handle}` : '');
    const meta = doc.createElement('span');
    meta.className = 'media-meta';
    const details: HTMLElement[] = [];
    if (item.watchedAt !== undefined) {
      const time = doc.createElement('time');
      const date = new Date(item.watchedAt);
      time.dateTime = date.toISOString();
      text(time, () =>
        translate('Watched at {time}', { time: new Intl.DateTimeFormat(language(), { timeStyle: 'short' }).format(date) }),
      );
      attribute(time, 'title', () =>
        new Intl.DateTimeFormat(language(), { dateStyle: 'medium', timeStyle: 'short' }).format(date),
      );
      details.push(time);
    } else if (item.date) {
      const posted = Date.parse(item.date);
      if (Number.isFinite(posted)) {
        const time = doc.createElement('time');
        const date = new Date(posted);
        time.dateTime = date.toISOString();
        text(time, () => relativeTime(date));
        attribute(time, 'title', () =>
          new Intl.DateTimeFormat(language(), { dateStyle: 'medium', timeStyle: 'short' }).format(date),
        );
        details.push(time);
      }
    }
    if (item.state === 'elsewhere') {
      const earlier = doc.createElement('span');
      earlier.className = 'media-earlier';
      text(earlier, 'Earlier feed');
      details.push(earlier);
    }
    for (const [index, detail] of details.entries()) {
      if (index) {
        const dot = doc.createElement('span');
        dot.className = 'media-dot';
        dot.setAttribute('aria-hidden', 'true');
        dot.textContent = '·';
        meta.append(dot);
      }
      meta.append(detail);
    }
    for (const [kind, label] of STATE_ICONS) {
      if (item[kind] !== true) continue;
      const mark = doc.createElement('span');
      mark.className = 'media-state';
      mark.dataset.kind = kind;
      mark.setAttribute('role', 'img');
      attribute(mark, 'aria-label', label);
      attribute(mark, 'title', label);
      mark.innerHTML = icon(kind as IconName);
      meta.append(mark);
    }
    body.append(title, author);
    if (meta.childElementCount) body.append(meta);
    main.querySelector('.media-body')?.remove();
    main.append(body);
  }

  function create(item: MediaItem): HTMLLIElement {
    const row = doc.createElement('li');
    row.className = 'media-row';
    row.dataset.key = item.key;
    const main = doc.createElement('button');
    main.type = 'button';
    // `up-next-item` / `history-item`: the row's own class, kept for its action and tests.
    main.className = `media-main ${action}`;
    main.dataset.action = action;
    main.dataset.value = item.key;
    main.append(thumbnail(item));
    const more = doc.createElement('button');
    more.type = 'button';
    more.className = 'media-more';
    more.setAttribute('aria-haspopup', 'menu');
    more.setAttribute('aria-expanded', 'false');
    attribute(more, 'title', 'More actions');
    attribute(more, 'aria-label', 'More actions');
    more.innerHTML = icon('more');
    row.append(main, more);
    return row;
  }

  function placeholder(): HTMLLIElement {
    const row = doc.createElement('li');
    row.className = 'media-row is-placeholder';
    row.setAttribute('aria-hidden', 'true');
    row.innerHTML =
      '<span class="media-main"><span class="media-thumb"></span><span class="media-body"><span class="media-line"></span><span class="media-line short"></span></span></span>';
    return row;
  }

  // Hover preview: a mouse resting on a thumbnail (not touch, not the video on screen, not with reduced motion).
  let preview: { thumb: HTMLElement; video: HTMLVideoElement } | undefined;
  let previewTimer: { owner: Window; id: number } | undefined;
  const clearPreviewTimer = () => {
    if (previewTimer) previewTimer.owner.clearTimeout(previewTimer.id);
    previewTimer = undefined;
  };
  function stopPreview(): void {
    clearPreviewTimer();
    if (!preview) return;
    const { thumb, video } = preview;
    preview = undefined;
    thumb.removeAttribute('data-previewing');
    video.pause();
    // Emptying the source stops the download at once.
    video.removeAttribute('src');
    video.load();
    video.remove();
  }
  function startPreview(thumb: HTMLElement, source: string): void {
    stopPreview();
    const owner = list.ownerDocument;
    const video = owner.createElement('video');
    video.className = 'media-preview';
    video.muted = true;
    video.defaultMuted = true;
    video.loop = true;
    video.playsInline = true;
    video.preload = 'auto';
    video.disablePictureInPicture = true;
    video.setAttribute('aria-hidden', 'true');
    const bar = owner.createElement('span');
    bar.className = 'media-preview-bar';
    video.addEventListener('playing', () => thumb.setAttribute('data-previewing', ''));
    video.addEventListener('timeupdate', () => {
      if (video.duration > 0) thumb.style.setProperty('--preview', String(video.currentTime / video.duration));
    });
    video.addEventListener('error', stopPreview);
    thumb.querySelector('.media-preview-bar')?.remove();
    thumb.append(video, bar);
    preview = { thumb, video };
    video.src = source;
    void video.play().catch(() => {});
  }
  list.addEventListener('pointerover', event => {
    const target = event.target;
    if (event.pointerType !== 'mouse' || !isHTMLElement(target)) return;
    const thumb = target.closest<HTMLElement>('.media-thumb');
    if (!thumb || thumb === preview?.thumb) return;
    stopPreview();
    const row = thumb.closest<HTMLElement>('.media-row');
    const item = row?.dataset.key ? items.get(row.dataset.key) : undefined;
    const owner = list.ownerDocument.defaultView;
    if (!item?.preview || item.state === 'current' || !owner) return;
    if (owner.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const source = item.preview;
    previewTimer = { owner, id: owner.setTimeout(() => startPreview(thumb, source), PREVIEW_DELAY_MS) };
  });
  list.addEventListener('pointerout', event => {
    const thumb = isHTMLElement(event.target) ? event.target.closest('.media-thumb') : null;
    const into = isHTMLElement(event.relatedTarget) ? event.relatedTarget.closest('.media-thumb') : null;
    if (thumb && thumb !== into) stopPreview();
  });
  list.addEventListener('scroll', stopPreview, { capture: true, passive: true });
  list.addEventListener('pointerdown', stopPreview);

  list.addEventListener('click', event => {
    const target = event.target;
    const more = isHTMLElement(target) ? target.closest<HTMLElement>('.media-more') : null;
    const key = more?.closest<HTMLElement>('.media-row')?.dataset.key;
    const item = key ? items.get(key) : undefined;
    if (!more || !item) return;
    event.stopPropagation();
    menu(item, more);
  });
  // Right click, the Menu key and Shift+F10 open the row's own menu (the browser's has nothing for a button).
  list.addEventListener('contextmenu', event => {
    const target = event.target;
    const row = isHTMLElement(target) ? target.closest<HTMLElement>('.media-row:not(.is-placeholder)') : null;
    const more = row?.querySelector<HTMLElement>('.media-more');
    const item = row?.dataset.key ? items.get(row.dataset.key) : undefined;
    if (!more || !item) return;
    event.preventDefault();
    menu(item, more);
  });
  // Up and down move between rows, on the same kind of button; Home and End go to the first and last row.
  list.addEventListener('keydown', event => {
    const target = event.target;
    if (!isHTMLElement(target) || !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    const kind = target.classList.contains('media-more') ? '.media-more' : '.media-main';
    const buttons = [...list.querySelectorAll<HTMLElement>(`.media-row:not(.is-placeholder) > ${kind}`)];
    const index = buttons.indexOf(target);
    if (index < 0) return;
    const next =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? buttons.length - 1
          : Math.max(0, Math.min(buttons.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1)));
    event.preventDefault();
    buttons[next]?.focus();
  });

  return {
    item: key => items.get(key),
    stopPreview,
    render(next, status = 'idle') {
      const rows = new Map<string, HTMLLIElement>();
      for (const row of list.querySelectorAll<HTMLLIElement>(':scope > .media-row:not(.is-placeholder)')) {
        if (row.dataset.key) rows.set(row.dataset.key, row);
      }
      // Where the focus was, so it can come back to the same row, or to the row now at its place.
      const root = list.getRootNode() as Document | ShadowRoot;
      const focused = root.activeElement;
      const focusedRow = isHTMLElement(focused) ? focused.closest<HTMLLIElement>('.media-row') : null;
      const focusedIndex = focusedRow ? [...rows.values()].indexOf(focusedRow) : -1;
      const focusedKind = isHTMLElement(focused) && focused.classList.contains('media-more') ? '.media-more' : '.media-main';

      items.clear();
      const children = next.map(item => {
        items.set(item.key, item);
        const row = rows.get(item.key) ?? create(item);
        const sign = signature(item);
        if (drawn.get(row) !== sign) {
          drawn.set(row, sign);
          fill(row, item);
        }
        return row;
      });
      // A feed still empty shows a full column of placeholders; a longer one, two more rows on the way.
      if (status === 'loading') children.push(...Array.from({ length: next.length ? 2 : 6 }, placeholder));
      list.replaceChildren(...children);
      // Moving a row pauses its preview; a row that left the list or became the video on screen ends it.
      if (preview) {
        const key = preview.thumb.closest<HTMLElement>('.media-row')?.dataset.key;
        const item = key ? items.get(key) : undefined;
        if (!preview.thumb.isConnected || !item || item.state === 'current') stopPreview();
        else void preview.video.play().catch(() => {});
      }
      list.setAttribute('aria-busy', String(status === 'loading'));

      if (!focusedRow) return;
      if (focusedRow.isConnected && isHTMLElement(focused)) {
        if (root.activeElement !== focused) focused.focus({ preventScroll: true });
        return;
      }
      const rowsNow = [...list.querySelectorAll<HTMLElement>(`.media-row:not(.is-placeholder) > ${focusedKind}`)];
      const replacement = rowsNow[Math.min(focusedIndex, rowsNow.length - 1)];
      (replacement ?? list.closest<HTMLElement>('[tabindex="0"]'))?.focus({ preventScroll: true });
    },
  };
}

/**
 * The action menu of a row, filled for the row it opens from: the reader's actions on the post (with their current
 * state), its link, the post and the author on the platform, and removal from the history.
 */
export function createMediaMenu(panel: HTMLElement, overlays: Overlays) {
  const doc = panel.ownerDocument;
  const entry = (glyph: IconName, label: string, actionName?: string, value?: string) => {
    const element = doc.createElement('button');
    element.type = 'button';
    element.className = 'choice menu-item';
    element.setAttribute('role', 'menuitem');
    if (actionName) element.dataset.action = actionName;
    if (value !== undefined) element.dataset.value = value;
    element.innerHTML = icon(glyph);
    const caption = doc.createElement('span');
    text(caption, label);
    element.append(caption);
    return element;
  };
  const link = (glyph: IconName, label: string, href: string) => {
    const element = doc.createElement('a');
    element.className = 'choice menu-item';
    element.setAttribute('role', 'menuitem');
    element.href = href;
    element.target = '_blank';
    element.rel = 'noopener';
    element.innerHTML = icon(glyph);
    const caption = doc.createElement('span');
    text(caption, label);
    element.append(caption);
    return element;
  };
  const separator = () => {
    const line = doc.createElement('hr');
    line.className = 'menu-separator';
    return line;
  };
  // A link leaves for another tab: the menu closes behind it.
  panel.addEventListener('click', event => {
    const target = event.target;
    if (isHTMLElement(target) && target.closest('a[href]')) overlays.dismiss();
  });

  return {
    open(item: MediaItem, anchor: HTMLElement, options: MediaMenuOptions) {
      if (overlays.current()?.name === 'media' && overlays.current()?.anchor === anchor) {
        overlays.dismiss(true);
        return;
      }
      const groups: HTMLElement[][] = [[], [], []];
      if (options.like) groups[0]?.push(entry('like', item.like ? 'Unlike' : 'Like', options.like, item.key));
      if (options.bookmark) {
        groups[0]?.push(entry('bookmark', item.bookmark ? 'Remove bookmark' : 'Bookmark', options.bookmark, item.key));
      }
      if (options.copy) groups[1]?.push(entry('share', 'Copy link', options.copy, item.key));
      if (item.url) groups[1]?.push(link('external', 'Open on X', item.url));
      if (item.profileURL && item.handle) {
        const profile = link('profile', 'View profile', item.profileURL);
        const caption = profile.querySelector('span');
        if (caption) text(caption, () => translate('View @{handle}', { handle: item.handle }));
        groups[1]?.push(profile);
      }
      if (options.remove) groups[2]?.push(entry('trash', 'Remove from history', options.remove, item.key));
      const filled = groups.filter(group => group.length);
      panel.replaceChildren(...filled.flatMap((group, index) => (index ? [separator(), ...group] : group)));
      if (!filled.length) return;
      overlays.show('media', anchor);
    },
  };
}
