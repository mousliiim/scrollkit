/**
 * Static markup helpers of the player. Every argument is a constant from this codebase (action names,
 * catalog phrases, icon names); dynamic content is always written with `textContent`.
 */
import { language, translate } from '@scrollkit/i18n';
import { type IconName, icon, isIconName } from '@scrollkit/ui';

const glyph = (name: string) => (isIconName(name) ? icon(name) : '');

export const button = (name: string, title: string, label = '') =>
  `<button type="button" class="button" data-action="${name}" title="${title}" aria-label="${title}">${glyph(name)}${label ? `<span>${label}</span>` : ''}</button>`;

export const menuButton = (name: string, title: string, content: string) =>
  `<button type="button" class="button" data-menu="${name}" aria-controls="menu-${name}" aria-expanded="false" title="${title}" aria-label="${title}">${content}</button>`;

export const choice = (name: string, value: string, label: string, iconName?: IconName) =>
  `<button type="button" class="choice" data-action="${name}" data-value="${value}" aria-pressed="false">${iconName ? icon(iconName) : ''}<span>${label}</span>${icon('check')}</button>`;

export const menu = (name: string, title: string, content: string) =>
  `<section class="flyout" id="menu-${name}" aria-label="${title}" hidden><p class="flyout-heading">${title}</p>${content}</section>`;

const rateFormats = {
  en: new Intl.NumberFormat('en', { maximumFractionDigits: 2 }),
  fr: new Intl.NumberFormat('fr', { maximumFractionDigits: 2 }),
};
export const rateLabel = (value: number) => `${rateFormats[language()].format(value)}×`;

export const SHORTCUTS: readonly (readonly [task: string, keys: string])[] = [
  ['Play / pause', 'Space'],
  ['Previous / next video', '↑ / ↓ · K / J'],
  ['Seek 5 seconds', '← / →'],
  ['Slower / faster', 'Shift + ← / →'],
  ['Reset playback speed', '0'],
  ['Mute / unmute', 'M'],
  ['Replies', 'R'],
  ['History', 'H'],
  ['X feed', 'X'],
  ['Search', '/'],
  ['Cinema mode', 'C'],
  ['Auto-scroll replies', 'A'],
  ['Mini player / return', 'P'],
  ['Change mini player size', 'Z'],
  ['Light / dark mode', 'T'],
  ['Fullscreen in tab', 'F'],
  ['Fit / fill the video frame', 'V'],
  ['Zoom in / out', '+ / -'],
  ['Capture image', 'S'],
  ['Draw on the video', 'D'],
  ['Close menu / panel', 'Esc'],
];

/** `m:ss` or `h:mm:ss`. */
export function clock(time: number | undefined): string {
  if (time === undefined || !Number.isFinite(time)) return '0:00';
  const seconds = String(Math.floor(time % 60)).padStart(2, '0');
  const minutes = Math.floor(time / 60) % 60;
  return time < 3600 ? `${minutes}:${seconds}` : `${Math.floor(time / 3600)}:${String(minutes).padStart(2, '0')}:${seconds}`;
}

/** Compact count (`1.2K`, `1,2 k`) in the current language. */
const counters = {
  en: new Intl.NumberFormat('en', { notation: 'compact' }),
  fr: new Intl.NumberFormat('fr', { notation: 'compact' }),
};
export const countLabel = (value: number) => counters[language()].format(value);

/** "3 h ago" for recent dates, a short date beyond a week, in the current language. */
const relativeFormats = {
  en: new Intl.RelativeTimeFormat('en', { numeric: 'auto', style: 'short' }),
  fr: new Intl.RelativeTimeFormat('fr', { numeric: 'auto', style: 'short' }),
};
const shortDates = {
  en: new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric' }),
  fr: new Intl.DateTimeFormat('fr', { month: 'short', day: 'numeric' }),
};
const RELATIVE_STEPS: readonly (readonly [Intl.RelativeTimeFormatUnit, number])[] = [
  ['minute', 60],
  ['hour', 3600],
  ['day', 86_400],
];
export function relativeTime(date: Date, now = Date.now()): string {
  const seconds = Math.round((date.getTime() - now) / 1000);
  const elapsed = Math.abs(seconds);
  if (elapsed >= 7 * 86_400) return shortDates[language()].format(date);
  if (elapsed < 60) return translate('Just now');
  let unit: Intl.RelativeTimeFormatUnit = 'minute';
  let size = 60;
  for (const [name, length] of RELATIVE_STEPS) {
    if (elapsed >= length) [unit, size] = [name, length];
  }
  return relativeFormats[language()].format(Math.trunc(seconds / size), unit);
}

/**
 * Post or reply text with its @mentions, #hashtags and web links as real links to X (or to the link itself).
 * Everything else stays plain text nodes: nothing from the text is parsed as markup. The external screen marks the
 * same tokens with ES5 rules (`apps/screen/src/runtime/overlays.ts`); `tests/support/rich-text-cases.ts` keeps them
 * in step.
 */
const RICH_TEXT =
  /(https?:\/\/[^\s<>"]+[^\s<>".,;:!?)\]'’]|(?<![\p{L}\p{N}_@])@[A-Za-z0-9_]{1,15}(?![\p{L}\p{N}_])|(?<![\p{L}\p{N}_&])#[\p{L}\p{N}_]*\p{L}[\p{L}\p{N}_]*)/gu;
export function richText(doc: Document, value: string, { links = true } = {}): DocumentFragment {
  const fragment = doc.createDocumentFragment();
  let last = 0;
  for (const match of value.matchAll(RICH_TEXT)) {
    const [token] = match;
    const index = match.index ?? 0;
    if (index > last) fragment.append(value.slice(last, index));
    if (!links) {
      const mark = doc.createElement('span');
      mark.className = token.startsWith('@') || token.startsWith('#') ? 'mention' : 'text-link';
      mark.textContent = token;
      fragment.append(mark);
      last = index + token.length;
      continue;
    }
    const link = doc.createElement('a');
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.textContent = token;
    if (token.startsWith('@')) {
      link.className = 'mention';
      link.href = `https://x.com/${encodeURIComponent(token.slice(1))}`;
    } else if (token.startsWith('#')) {
      link.className = 'mention';
      link.href = `https://x.com/hashtag/${encodeURIComponent(token.slice(1))}`;
    } else {
      link.className = 'text-link';
      link.href = token;
    }
    fragment.append(link);
    last = index + token.length;
  }
  if (last < value.length) fragment.append(value.slice(last));
  return fragment;
}
