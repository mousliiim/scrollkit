/**
 * Static markup helpers of the player. Every argument is a constant from this codebase (action names,
 * catalog phrases, icon names); dynamic content is always written with `textContent`.
 */
import { language } from '@scrollkit/i18n';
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
  ['Auto-scroll replies', 'A'],
  ['Mini player / return', 'P'],
  ['Change mini player size', 'Z'],
  ['Light / dark mode', 'T'],
  ['Fullscreen in tab', 'F'],
  ['Fit / fill the video frame', 'V'],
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
