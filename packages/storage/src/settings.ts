/**
 * Player preferences stored in the x.com origin's localStorage under `scrollkit:<name>` (strings). The site's
 * storage outlives the extension id, so preferences survive reinstalling the extension.
 */

export const SETTINGS_PREFIX = 'scrollkit:';

export type SettingName =
  | 'quality'
  | 'auto-next'
  | 'captions'
  | 'captions-translate'
  | 'translate-to'
  | 'pip-size'
  | 'video-fit'
  | 'split'
  | 'theme'
  | 'auto-replies'
  | 'replies-speed'
  | 'fullscreen-comments'
  | 'fullscreen-comment-size'
  | 'fullscreen-comment-transparency'
  | 'fullscreen-comment-speed'
  | 'cinema'
  | 'ambient'
  | 'searches'
  | `watched${string}`;

/** The subset of the Web Storage API the settings need (injectable for tests). */
export type SettingsBackend = Pick<Storage, 'getItem' | 'setItem' | 'key' | 'length'>;

function defaultBackend(): SettingsBackend | undefined {
  try {
    return globalThis.localStorage;
  } catch {
    // Accessing localStorage throws when the browser blocks storage for the site.
    return undefined;
  }
}

export function readSetting(name: SettingName, fallback: string, backend = defaultBackend()): string {
  try {
    return backend?.getItem(SETTINGS_PREFIX + name) ?? fallback;
  } catch {
    return fallback;
  }
}

export function saveSetting(name: SettingName, value: string | number | boolean, backend = defaultBackend()): void {
  try {
    backend?.setItem(SETTINGS_PREFIX + name, String(value));
  } catch {
    // Storage can be full or blocked; the in-memory value keeps working for this page.
  }
}

/** Reads a boolean written as `'true'`/`'false'`. */
export const readFlag = (name: SettingName, fallback = false, backend = defaultBackend()): boolean =>
  readSetting(name, String(fallback), backend) === 'true';
