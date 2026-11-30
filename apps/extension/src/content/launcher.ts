/**
 * Entry points on x.com: a fixed "ScrollKit" launcher and a small button on every native video player.
 * Both use the official mark; the styles are scoped by id/class prefixes so X's own layout is untouched.
 * New players are found with one MutationObserver whose additions are processed once per frame.
 */

import { type Feed, postReference } from '@scrollkit/adapter-x';
import { attribute } from '@scrollkit/i18n/dom';
import { imageURL, type Seed, videoURL } from '@scrollkit/protocol';
import { brandLogo, brandMark } from '@scrollkit/ui';

const STYLE = `
  html:has(#scrollkit-player:not([hidden])) { scrollbar-width: none; }
  #scrollkit-launcher, .scrollkit-on-video {
    box-sizing: border-box;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    margin: 0;
    border: 1px solid #2d2d2d;
    background: #131313;
    color: #ededeb;
    font: 600 13px/1 Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    cursor: pointer;
    transition: background-color 140ms ease, border-color 140ms ease, opacity 140ms ease;
  }
  #scrollkit-launcher img, .scrollkit-on-video img { display: block; pointer-events: none; }
  #scrollkit-launcher {
    position: fixed;
    top: 12px;
    right: 16px;
    z-index: 2147483645;
    height: 40px;
    padding: 0 12px 0 9px;
    border-radius: 12px;
    box-shadow: 0 4px 14px rgba(0, 0, 0, .28);
  }
  #scrollkit-launcher .launcher-logo { width: 98px; height: 29px; }
  #scrollkit-launcher .launcher-mark { display: none; width: 26px; height: 26px; }
  #scrollkit-launcher:hover, .scrollkit-on-video:hover { background: #1d1d1d; border-color: #3e3e3e; }
  #scrollkit-launcher:focus-visible, .scrollkit-on-video:focus-visible { outline: 2px solid #ededeb; outline-offset: 2px; }
  .scrollkit-on-video {
    position: absolute;
    z-index: 5;
    top: 8px;
    right: 8px;
    width: 34px;
    height: 34px;
    padding: 0;
    border-color: rgba(255, 255, 255, .14);
    border-radius: 9px;
    background: rgba(11, 11, 11, .78);
    backdrop-filter: blur(6px);
  }
  .scrollkit-on-video img { width: 24px; height: 24px; }
  .scrollkit-on-video::after {
    content: attr(data-tooltip);
    position: absolute;
    top: 50%;
    right: calc(100% + 6px);
    transform: translateY(-50%);
    padding: 5px 8px;
    border: 1px solid #2d2d2d;
    border-radius: 6px;
    background: #131313;
    color: #ededeb;
    font: 500 12px/1.2 Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    white-space: nowrap;
    opacity: 0;
    visibility: hidden;
    pointer-events: none;
    transition: opacity 120ms ease, visibility 0s linear 120ms;
  }
  .scrollkit-on-video:hover::after, .scrollkit-on-video:focus-visible::after {
    opacity: 1;
    visibility: visible;
    transition-delay: 250ms, 250ms;
  }
  @media (max-width: 1090px) {
    #scrollkit-launcher { width: 40px; padding: 0; }
    #scrollkit-launcher .launcher-logo { display: none; }
    #scrollkit-launcher .launcher-mark { display: block; }
  }
  @media (max-width: 650px) { #scrollkit-launcher { top: 8px; right: 8px; } }
  @media (prefers-reduced-motion: reduce) {
    #scrollkit-launcher, .scrollkit-on-video, .scrollkit-on-video::after { transition: none; }
  }
`;

const VIDEO_PLAYER = '[data-testid="videoComponent"]';

function image(source: string, className: string): HTMLImageElement {
  const element = document.createElement('img');
  element.src = source;
  element.className = className;
  element.alt = '';
  element.decoding = 'async';
  return element;
}

function logoButton(name: string, full = false): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  attribute(button, 'aria-label', name);
  if (full) {
    attribute(button, 'title', name);
    button.append(image(brandLogo.dark, 'launcher-logo'), image(brandMark, 'launcher-mark'));
  } else {
    attribute(button, 'data-tooltip', name);
    button.append(image(brandMark, 'launcher-mark'));
  }
  return button;
}

/** The video of the post the current URL points to, if any. */
export function postSeed(feed: Pick<Feed, 'seedFor'>): Seed | null {
  return feed.seedFor(postReference(location.pathname));
}

export type StartPlayer = (seed: Seed | null, source?: HTMLElement) => void;

function selectionFor(player: Element, feed: Pick<Feed, 'seedFor'>): Seed | null {
  const video = player.querySelector('video');
  const quote = player.closest('[data-testid="quoteTweet"]');
  const scope = quote ?? player.closest('article');
  const url =
    player.closest<HTMLAnchorElement>('a[href*="/status/"]')?.pathname ||
    scope?.querySelector('a[href*="/status/"] time')?.closest<HTMLAnchorElement>('a')?.pathname ||
    (quote ? scope?.querySelector<HTMLAnchorElement>('a[href*="/status/"]')?.pathname : undefined);
  const reference = postReference(url || location.pathname);
  const poster = imageURL(video?.poster);
  const source = videoURL(video?.currentSrc) || videoURL(video?.src);
  return feed.seedFor({ ...reference, poster, source });
}

/** Mounts the launchers. Returns the fixed launcher (focus returns to it when the player closes). */
export function mountLaunchers(feed: Pick<Feed, 'seedFor'>, start: StartPlayer): HTMLButtonElement {
  const css = document.createElement('style');
  css.textContent = STYLE;
  const launcher = logoButton('Open ScrollKit', true);
  launcher.id = 'scrollkit-launcher';
  launcher.addEventListener('click', () => start(postSeed(feed), launcher));
  document.body.append(css, launcher);

  function prepare(player: Element): void {
    if (player.querySelector(':scope > .scrollkit-on-video')) return;
    const button = logoButton('Play this video in ScrollKit');
    button.className = 'scrollkit-on-video';
    button.addEventListener('click', event => {
      event.preventDefault();
      event.stopPropagation();
      const seed = selectionFor(player, feed);
      if (seed) start(seed, button);
    });
    player.append(button);
  }
  for (const player of document.querySelectorAll(VIDEO_PLAYER)) prepare(player);
  const pending = new Set<Element>();
  let frame: number | undefined;
  new MutationObserver(records => {
    for (const record of records) {
      for (const node of record.addedNodes) {
        if (node.nodeType !== Node.ELEMENT_NODE || !(node instanceof Element) || node.classList.contains('scrollkit-on-video'))
          continue;
        if (node.matches(VIDEO_PLAYER)) pending.add(node);
        else for (const player of node.querySelectorAll(VIDEO_PLAYER)) pending.add(player);
      }
    }
    if (pending.size && frame === undefined) {
      frame = requestAnimationFrame(() => {
        frame = undefined;
        for (const player of pending) if (player.isConnected) prepare(player);
        pending.clear();
      });
    }
  }).observe(document.body, { childList: true, subtree: true });
  return launcher;
}
