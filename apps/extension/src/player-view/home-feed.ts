/**
 * "X feed" panel: the posts of the reader's home timeline next to the video, text and photos included, like a
 * narrow X column. Videos play in the player (`feed-play`), likes and bookmarks are real actions (`feed-like`,
 * `feed-bookmark`), the reply count opens the post with its replies (`feed-thread`), everything else opens on X. The
 * same list draws that post view: the post itself (`focus`, never clamped) then its replies.
 *
 * Rows are keyed by post: a new render updates them in place, so loaded pictures and the scroll position stay.
 * Platform-free: URLs and labels come from the caller.
 */
import type { AccountIdentity } from '@scrollkit/core';
import { translate } from '@scrollkit/i18n';
import { attribute, text } from '@scrollkit/i18n/dom';
import { type IconName, icon } from '@scrollkit/ui';
import { countLabel, relativeTime, richText } from './markup';
import type { ProfileCard } from './profile';
import { type TextTranslator, translateToggle } from './translate';

export interface FeedMedia {
  kind: 'photo' | 'video' | 'gif';
  image: string;
  width?: number | undefined;
  height?: number | undefined;
}

export interface FeedPost {
  id: string;
  name: string;
  handle: string;
  avatar: string;
  verified: boolean;
  verifiedType?: 'business' | 'government' | undefined;
  /** The author's profile for the profile card (avatar hover or click), as complete as the platform sent it. */
  account?: AccountIdentity | undefined;
  text: string;
  /** Language the platform detected for the text (posts in another language get "Translate"). */
  lang?: string | undefined;
  date: string;
  url: string;
  profileURL?: string | undefined;
  repostedBy?: string | undefined;
  media: FeedMedia[];
  /** A video of the post can play in the player. */
  playable: boolean;
  quote?: { name: string; handle: string; text: string; url: string } | undefined;
  like?: boolean | undefined;
  bookmark?: boolean | undefined;
  likeCount?: number | undefined;
  repostCount?: number | undefined;
  replyCount?: number | undefined;
  /** The post of an open post view: its whole text, above its replies. */
  focus?: boolean | undefined;
  /** A reply of the post view: its reply count opens it on X. */
  reply?: boolean | undefined;
  /** A reply to another reply (indented under the post view). */
  nested?: boolean | undefined;
}

export type FeedStatus = 'idle' | 'loading' | 'error' | 'end';

export interface HomeFeed {
  render(posts: readonly FeedPost[], status: FeedStatus): void;
}

const link = (doc: Document, href: string, className: string) => {
  const anchor = doc.createElement('a');
  anchor.className = className;
  anchor.href = href;
  anchor.target = '_blank';
  anchor.rel = 'noopener';
  return anchor;
};

export interface HomeFeedOptions {
  translator?: TextTranslator | undefined;
  /** Status line after a failed page. */
  error: string;
  /** Status line once everything is loaded (none when it returns undefined). */
  end: (posts: readonly FeedPost[]) => string | undefined;
  /** The author's profile card on the avatar, like in the replies. */
  profile?: ProfileCard | undefined;
}

export function createHomeFeed(
  list: HTMLOListElement,
  status: HTMLElement,
  retry: HTMLElement,
  { translator, error, end, profile }: HomeFeedOptions,
): HomeFeed {
  const doc = list.ownerDocument;
  /** What a row shows: its content, and its actions (a like redraws the actions only, so a translation stays). */
  const drawn = new WeakMap<HTMLLIElement, { content: string; actions: string }>();

  function stat(element: HTMLElement, name: IconName, label: string, value: number | undefined): HTMLElement {
    element.classList.add('feed-stat');
    element.innerHTML = icon(name);
    attribute(element, 'title', label);
    attribute(element, 'aria-label', () =>
      value === undefined ? translate(label) : `${translate(label)} · ${countLabel(value)}`,
    );
    if (value !== undefined && value > 0) {
      const count = doc.createElement('span');
      text(count, () => countLabel(value));
      element.append(count);
    }
    return element;
  }

  function media(post: FeedPost): HTMLElement | undefined {
    if (!post.media.length) return undefined;
    const box = doc.createElement('div');
    box.className = 'feed-media';
    box.dataset.count = String(Math.min(4, post.media.length));
    for (const item of post.media.slice(0, 4)) {
      const video = item.kind !== 'photo' && post.playable;
      let cell: HTMLElement;
      if (video) {
        cell = doc.createElement('button');
        cell.setAttribute('type', 'button');
        cell.dataset.action = 'feed-play';
        cell.dataset.value = post.id;
        attribute(cell, 'aria-label', 'Play in ScrollKit');
        attribute(cell, 'title', 'Play in ScrollKit');
      } else cell = link(doc, post.url, '');
      cell.classList.add('feed-cell');
      const image = doc.createElement('img');
      image.alt = '';
      image.loading = 'lazy';
      image.decoding = 'async';
      image.src = item.image;
      // A single picture keeps its own proportions (within bounds), like on X.
      if (post.media.length === 1 && item.width && item.height) {
        cell.style.aspectRatio = String(Math.max(0.75, Math.min(1.9, item.width / item.height)));
      }
      cell.append(image);
      if (video) {
        const play = doc.createElement('span');
        play.className = 'feed-play-badge';
        play.innerHTML = icon('play');
        if (item.kind === 'gif') {
          const gif = doc.createElement('span');
          gif.className = 'feed-gif';
          gif.textContent = 'GIF';
          cell.append(gif);
        }
        cell.append(play);
      }
      box.append(cell);
    }
    return box;
  }

  function fill(row: HTMLLIElement, post: FeedPost): void {
    row.replaceChildren();
    row.classList.toggle('is-focus', post.focus === true);
    row.toggleAttribute('data-nested', post.nested === true);
    if (post.repostedBy) {
      const repost = doc.createElement('p');
      repost.className = 'feed-repost';
      repost.innerHTML = icon('repost');
      const label = doc.createElement('span');
      text(label, '{name} reposted', { name: post.repostedBy });
      repost.append(label);
      row.append(repost);
    }
    const avatarLink = link(doc, post.profileURL ?? post.url, 'feed-avatar-link');
    avatarLink.tabIndex = -1;
    avatarLink.setAttribute('aria-hidden', 'true');
    let avatar: HTMLElement;
    if (post.avatar) {
      const image = doc.createElement('img');
      image.src = post.avatar;
      image.alt = '';
      image.loading = 'lazy';
      avatar = image;
    } else {
      avatar = doc.createElement('span');
      avatar.textContent = (post.name || post.handle).slice(0, 1).toUpperCase();
    }
    avatar.className = 'reply-avatar feed-avatar';
    // The avatar previews the author's profile (hover, or a click that pins it), as in the replies.
    const account = post.account;
    let lead: HTMLElement = avatarLink;
    if (profile && account && /^[a-z0-9_]{1,15}$/i.test(account.handle)) {
      const preview = doc.createElement('button');
      preview.type = 'button';
      preview.className = 'avatar-trigger feed-avatar-trigger';
      attribute(preview, 'aria-label', 'Preview @{handle}', { handle: account.handle });
      preview.setAttribute('aria-controls', 'menu-profile');
      preview.setAttribute('aria-expanded', 'false');
      preview.append(avatar);
      profile.bind(
        preview,
        () => account,
        () => preview.getClientRects().length > 0,
      );
      lead = preview;
    } else avatarLink.append(avatar);

    const body = doc.createElement('div');
    body.className = 'feed-body';
    const head = doc.createElement('div');
    head.className = 'feed-head';
    const author = link(doc, post.profileURL ?? post.url, 'reply-author feed-author');
    const name = doc.createElement('strong');
    name.textContent = post.name || `@${post.handle}`;
    author.append(name);
    if (post.verified) {
      const mark = doc.createElement('span');
      mark.className = 'verified-mark';
      if (post.verifiedType) mark.dataset.kind = post.verifiedType;
      mark.innerHTML = icon('verified');
      attribute(mark, 'aria-label', 'Verified account');
      mark.setAttribute('role', 'img');
      author.append(mark);
    }
    if (post.name && post.handle) {
      const handle = doc.createElement('span');
      handle.className = 'reply-handle';
      handle.textContent = `@${post.handle}`;
      author.append(handle);
    }
    const time = link(doc, post.url, 'feed-time');
    const posted = Date.parse(post.date);
    if (Number.isFinite(posted)) {
      const date = new Date(posted);
      text(time, () => relativeTime(date));
      time.title = date.toLocaleString();
    }
    head.append(author, time);
    body.append(head);

    if (post.text) {
      const paragraph = doc.createElement('p');
      paragraph.className = 'feed-text';
      paragraph.dir = 'auto';
      paragraph.append(richText(doc, post.text));
      body.append(paragraph);
      // "Translate" under a post in another language, like under the replies.
      const toggle = translateToggle(doc, translator, { text: post.text, lang: post.lang }, value => {
        paragraph.replaceChildren(richText(doc, value));
      });
      if (toggle) body.append(toggle);
    }
    const pictures = media(post);
    if (pictures) body.append(pictures);
    if (post.quote) {
      const quote = link(doc, post.quote.url, 'feed-quote');
      const who = doc.createElement('span');
      who.className = 'feed-quote-author';
      const quoteName = doc.createElement('strong');
      quoteName.textContent = post.quote.name || `@${post.quote.handle}`;
      const quoteHandle = doc.createElement('span');
      quoteHandle.textContent = `@${post.quote.handle}`;
      who.append(quoteName, quoteHandle);
      const quoteText = doc.createElement('span');
      quoteText.className = 'feed-quote-text';
      quoteText.dir = 'auto';
      quoteText.textContent = post.quote.text;
      quote.append(who, quoteText);
      body.append(quote);
    }

    body.append(actionsOf(post));
    row.append(lead, body);
  }

  /** Replies, reposts, like, bookmark and "Open on X", with the reader's state. */
  function actionsOf(post: FeedPost): HTMLElement {
    const actions = doc.createElement('div');
    actions.className = 'feed-actions';
    // The reply count opens a feed post with its replies; the post view shows the count, a reply opens on X.
    const reply = post.focus
      ? stat(doc.createElement('span'), 'replies', 'Replies', post.replyCount)
      : post.reply
        ? stat(link(doc, post.url, ''), 'replies', 'Replies', post.replyCount)
        : stat(doc.createElement('button'), 'replies', 'Show replies', post.replyCount);
    if (!post.focus && !post.reply) {
      reply.setAttribute('type', 'button');
      reply.dataset.action = 'feed-thread';
      reply.dataset.value = post.id;
    }
    const repost = stat(doc.createElement('span'), 'repost', 'Reposts', post.repostCount);
    const like = stat(doc.createElement('button'), 'like', post.like ? 'Unlike' : 'Like', post.likeCount);
    like.setAttribute('type', 'button');
    like.dataset.action = 'feed-like';
    like.dataset.value = post.id;
    like.dataset.kind = 'like';
    like.setAttribute('aria-pressed', String(post.like === true));
    const bookmark = stat(doc.createElement('button'), 'bookmark', post.bookmark ? 'Remove bookmark' : 'Bookmark', undefined);
    bookmark.setAttribute('type', 'button');
    bookmark.dataset.action = 'feed-bookmark';
    bookmark.dataset.value = post.id;
    bookmark.dataset.kind = 'bookmark';
    bookmark.setAttribute('aria-pressed', String(post.bookmark === true));
    const open = stat(link(doc, post.url, ''), 'external', 'Open on X', undefined);
    actions.append(reply, repost, like, bookmark, open);
    return actions;
  }

  /** A post being loaded; every other one shows a picture, like a real feed. */
  function placeholder(index: number): HTMLLIElement {
    const row = doc.createElement('li');
    row.className = 'feed-post is-placeholder';
    row.setAttribute('aria-hidden', 'true');
    row.innerHTML = `<span class="reply-avatar feed-avatar"></span><span class="feed-body"><span class="media-line short"></span><span class="media-line"></span><span class="media-line"></span>${index % 2 ? '' : '<span class="media-line feed-media-placeholder"></span>'}</span>`;
    return row;
  }

  return {
    render(posts, state) {
      const rows = new Map<string, HTMLLIElement>();
      for (const row of list.querySelectorAll<HTMLLIElement>(':scope > .feed-post:not(.is-placeholder)')) {
        if (row.dataset.id) rows.set(row.dataset.id, row);
      }
      const children = posts.map(post => {
        let row = rows.get(post.id);
        if (!row) {
          row = doc.createElement('li');
          row.className = 'feed-post';
          row.dataset.id = post.id;
        }
        const { like, bookmark, likeCount, repostCount, replyCount, ...content } = post;
        const sign = {
          content: JSON.stringify(content),
          actions: JSON.stringify([like, bookmark, likeCount, repostCount, replyCount]),
        };
        const before = drawn.get(row);
        if (before?.content !== sign.content) fill(row, post);
        else if (before.actions !== sign.actions) row.querySelector('.feed-actions')?.replaceWith(actionsOf(post));
        drawn.set(row, sign);
        return row;
      });
      if (state === 'loading') children.push(placeholder(0), placeholder(1), placeholder(2));
      list.replaceChildren(...children);
      list.setAttribute('aria-busy', String(state === 'loading'));
      const message = state === 'error' ? error : state === 'end' ? end(posts) : undefined;
      status.hidden = message === undefined;
      if (message !== undefined) text(status, message);
      retry.hidden = state !== 'error';
    },
  };
}
