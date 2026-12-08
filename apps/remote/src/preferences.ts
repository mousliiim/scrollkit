/**
 * Preferences of this phone, kept in the relay origin's localStorage under one key (`scrollkit-remote`): the theme
 * and the control mode last used. The language keeps its shared key (see language.ts).
 */
import { useSyncExternalStore } from 'react';

export const PREFERENCES_KEY = 'scrollkit-remote';
export type ThemeChoice = 'system' | 'dark' | 'light';
export type ControlMode = 'buttons' | 'pad';

export interface Preferences {
  theme: ThemeChoice;
  mode: ControlMode;
}

const DEFAULTS: Preferences = { theme: 'system', mode: 'buttons' };

function read(): Preferences {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(PREFERENCES_KEY) ?? '{}');
    const input = value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
    return {
      theme: input.theme === 'dark' || input.theme === 'light' ? input.theme : 'system',
      mode: input.mode === 'pad' ? 'pad' : 'buttons',
    };
  } catch {
    return { ...DEFAULTS };
  }
}

let current = read();
const listeners = new Set<() => void>();
const system = typeof matchMedia === 'function' ? matchMedia('(prefers-color-scheme: light)') : undefined;

/** Applies the theme to the page: `data-theme` on the root and the browser bar color. */
function applyTheme(): void {
  const light = current.theme === 'light' || (current.theme === 'system' && system?.matches === true);
  const root = document.documentElement;
  root.dataset.theme = light ? 'light' : 'dark';
  root.style.colorScheme = light ? 'light' : 'dark';
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', light ? '#ffffff' : '#0f0f0f');
}

export function initializePreferences(): void {
  applyTheme();
  system?.addEventListener?.('change', () => {
    applyTheme();
    for (const listener of listeners) listener();
  });
  window.addEventListener('storage', event => {
    if (event.key !== PREFERENCES_KEY) return;
    current = read();
    applyTheme();
    for (const listener of listeners) listener();
  });
}

export function setPreference<K extends keyof Preferences>(key: K, value: Preferences[K]): void {
  current = { ...current, [key]: value };
  try {
    localStorage.setItem(PREFERENCES_KEY, JSON.stringify(current));
  } catch {
    // Private browsing: the choice still applies to this page.
  }
  applyTheme();
  for (const listener of listeners) listener();
}

export function usePreferences(): Preferences {
  return useSyncExternalStore(
    listener => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => current,
    () => current,
  );
}
