/**
 * Account details of the player: the profile card (a root-level popover shared by the post author and every reply
 * author) and the "based in" label shown next to dates. Country lookups go through the adapter's `about` source,
 * which paces and caches them; the view only asks for accounts the reader can see.
 */

import type { AccountAbout } from '@scrollkit/adapter-x';
import type { AccountIdentity } from '@scrollkit/core';
import { language, translate } from '@scrollkit/i18n';
import { attribute, text as label } from '@scrollkit/i18n/dom';
import { icon, type Overlays } from '@scrollkit/ui';

/** What the view needs from the platform's account details (see `createAboutSource`). */
export interface AboutLookup {
  peek(handle: string): AccountAbout | null | undefined;
  load(handle: string, options?: { urgent?: boolean }): Promise<AccountAbout | null>;
}

const counts = {
  en: new Intl.NumberFormat('en', { notation: 'compact' }),
  fr: new Intl.NumberFormat('fr', { notation: 'compact' }),
};
const months = {
  en: new Intl.DateTimeFormat('en', { month: 'long', year: 'numeric' }),
  fr: new Intl.DateTimeFormat('fr', { month: 'long', year: 'numeric' }),
};
const regions: Partial<Record<'en' | 'fr', Intl.DisplayNames>> = {};

/** The place X names, in the current language: the country name when it is one, X's words otherwise. */
export function placeName(about: AccountAbout): string {
  const locale = language();
  if (about.region) {
    try {
      regions[locale] ??= new Intl.DisplayNames(locale, { type: 'region' });
      const name = regions[locale].of(about.region);
      if (name) return name;
    } catch {
      // Fall back to X's own words.
    }
  }
  return translate(about.basedIn);
}

/** "October 2020"-style month of an account creation date, '' when unknown. */
export function joinedMonth(value: string | undefined): string {
  const time = value ? Date.parse(value) : Number.NaN;
  return Number.isFinite(time) ? months[language()].format(new Date(time)) : '';
}

/**
 * Fills a "based in" label (globe icon, place, and a warning mark when X doubts the location). Empty and hidden
 * while the place is unknown.
 */
export function renderOrigin(element: HTMLElement, about: AccountAbout | null | undefined, { long = false } = {}): void {
  const known = Boolean(about?.basedIn);
  element.hidden = !known;
  element.dataset.accurate = String(about?.accurate !== false);
  if (!about || !known) {
    element.replaceChildren();
    element.removeAttribute('title');
    element.removeAttribute('aria-label');
    return;
  }
  const place = element.ownerDocument.createElement('span');
  label(place, () => (long ? translate('Based in {place}', { place: placeName(about) }) : placeName(about)));
  element.innerHTML = icon('origin');
  element.append(place);
  if (about.accurate === false) element.insertAdjacentHTML('beforeend', icon('accuracy'));
  const describe = () =>
    about.accurate === false
      ? translate('Account based in {place}. X notes this location may not be accurate.', { place: placeName(about) })
      : translate('Account based in {place}', { place: placeName(about) });
  attribute(element, 'title', describe);
  attribute(element, 'aria-label', describe);
}

export interface ProfileCard {
  /** Shows the card next to `anchor`. A pinned card (click) stays until dismissed; a second click closes it. */
  show(anchor: HTMLElement, account: AccountIdentity, pinned?: boolean): void;
  /** Hover helpers: open after a short delay, close shortly after the pointer leaves. */
  bind(trigger: HTMLElement, account: () => AccountIdentity | undefined, enabled?: () => boolean): void;
  hide(): void;
  cancel(): void;
  /** Profile details found later (e.g. the post author's bio from the conversation) for the card on screen. */
  refresh(account: AccountIdentity): void;
}

type ScheduledTimer = { owner: Window; id: number } | null;

/** X's check mark beside a name: blue for people, gold for organizations, grey for governments. */
export function verifiedMark(
  element: HTMLElement,
  account: Pick<AccountIdentity, 'verified' | 'verifiedType'> | undefined,
): void {
  element.hidden = account?.verified !== true;
  if (account?.verifiedType) element.dataset.kind = account.verifiedType;
  else delete element.dataset.kind;
  const title =
    account?.verifiedType === 'business'
      ? 'Verified organization'
      : account?.verifiedType === 'government'
        ? 'Government account'
        : 'Verified account';
  attribute(element, 'title', title);
  attribute(element, 'aria-label', title);
}

export function createProfileCard(host: HTMLElement, overlays: Overlays, about?: AboutLookup): ProfileCard {
  const root = host.shadowRoot;
  if (!root) throw new Error('The player host has no shadow root.');
  const get = <T extends HTMLElement = HTMLElement>(selector: string): T => {
    const element = root.querySelector<T>(selector);
    if (!element) throw new Error(`Player markup is missing ${selector}.`);
    return element;
  };
  const card = get('.profile-card');
  const banner = get('.profile-banner');
  const photo = get('.profile-photo');
  const name = get('.profile-name');
  const verified = get('.profile-verified');
  const handle = get('.profile-handle');
  const bio = get('.profile-bio');
  const facts = get('.profile-facts');
  const origin = get('.profile-origin');
  const source = get('.profile-source');
  const location = get('.profile-location');
  const joined = get('.profile-joined');
  const stats = get('.profile-stats');
  const following = get('.profile-following');
  const followers = get('.profile-followers');
  const link = get<HTMLAnchorElement>('.profile-open');
  const view = (): Window => {
    const owner = host.ownerDocument.defaultView;
    if (!owner) throw new Error('The player is detached from its window.');
    return owner;
  };
  let pinned = false;
  let timer: ScheduledTimer = null;
  let shown: AccountIdentity | undefined;

  const cancel = () => {
    if (timer) timer.owner.clearTimeout(timer.id);
    timer = null;
  };
  const defer = (callback: () => void, delay: number) => {
    cancel();
    const owner = view();
    timer = { owner, id: owner.setTimeout(callback, delay) };
  };
  const hide = () => {
    cancel();
    if (!pinned && overlays.current()?.name === 'profile') overlays.dismiss();
  };

  const fact = (element: HTMLElement, value: string | (() => string)) => {
    const span = element.querySelector('span');
    if (span) label(span, value);
    element.hidden = !(typeof value === 'function' ? value() : value);
  };
  const count = (element: HTMLElement, value: number | undefined, phrase: string) => {
    element.hidden = value === undefined || !Number.isFinite(value);
    const strong = element.querySelector('strong');
    const words = element.querySelector('span');
    if (!strong || !words || value === undefined) return;
    label(strong, () => counts[language()].format(value));
    label(words, phrase);
  };

  function renderAbout(account: AccountIdentity, details: AccountAbout | null | undefined): void {
    renderOrigin(origin, details, { long: true });
    fact(source, details?.source ? () => translate('Connected via {source}', { source: details.source }) : '');
    const date = account.joined || details?.joined;
    fact(joined, date ? () => translate('Joined {date}', { date: joinedMonth(date) }) : '');
    facts.hidden = [origin, source, location, joined].every(item => item.hidden);
  }

  function render(account: AccountIdentity): void {
    shown = account;
    banner.replaceChildren();
    // Without a banner, the profile photo washed into color stands in for it (as X's own placeholder would be flat).
    const cover = account.banner || account.avatar;
    banner.dataset.source = account.banner ? 'banner' : account.avatar ? 'photo' : 'none';
    if (cover) {
      const image = host.ownerDocument.createElement('img');
      image.alt = '';
      image.addEventListener('error', () => image.remove(), { once: true });
      image.src = cover;
      banner.append(image);
    }
    photo.textContent = (account.name || account.handle).slice(0, 1).toUpperCase();
    if (account.avatar) {
      const image = host.ownerDocument.createElement('img');
      image.alt = '';
      image.addEventListener(
        'error',
        () => {
          image.src = account.avatar;
        },
        { once: true },
      );
      image.src = account.avatar.replace(/_(?:normal|bigger|mini)(\.[a-z]+)(?=[?#]|$)/i, '_400x400$1');
      photo.replaceChildren(image);
    }
    name.textContent = account.name || `@${account.handle}`;
    verifiedMark(verified, account);
    handle.textContent = `@${account.handle}`;
    bio.textContent = account.bio || '';
    bio.hidden = !account.bio;
    fact(location, account.location ?? '');
    count(following, account.following, 'Following');
    count(followers, account.followers, 'Followers');
    stats.hidden = following.hidden && followers.hidden;
    link.href = `https://x.com/${encodeURIComponent(account.handle)}`;
    renderAbout(account, about?.peek(account.handle));
  }

  card.addEventListener('pointerenter', cancel);
  card.addEventListener('pointerleave', () => defer(hide, 180));

  const api: ProfileCard = {
    show(anchor, account, pin = false) {
      const current = overlays.current();
      if (!anchor.isConnected || (current && current.name !== 'profile' && !pin)) return;
      if (pin && pinned && current?.anchor === anchor) {
        overlays.dismiss(true);
        return;
      }
      pinned = pin;
      render(account);
      overlays.show('profile', anchor, pin);
      if (about && about.peek(account.handle) === undefined) {
        void about.load(account.handle, { urgent: true }).then(details => {
          if (shown === account && overlays.current()?.name === 'profile') {
            renderAbout(account, details);
            overlays.place();
          }
        });
      }
    },
    bind(trigger, account, enabled = () => true) {
      trigger.addEventListener('pointerenter', () =>
        defer(() => {
          const value = account();
          if (value && enabled()) api.show(trigger, value);
        }, 160),
      );
      trigger.addEventListener('pointerleave', () => defer(hide, 200));
      trigger.addEventListener('click', event => {
        const value = account();
        if (!value || !enabled()) return;
        event.preventDefault();
        cancel();
        api.show(trigger, value, true);
      });
    },
    hide,
    cancel,
    refresh(account) {
      if (shown?.handle.toLowerCase() !== account.handle.toLowerCase() || overlays.current()?.name !== 'profile') return;
      render(account);
      overlays.place();
    },
  };
  return api;
}
