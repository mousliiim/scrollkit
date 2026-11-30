/** Extension language preference, stored in chrome.storage.local and shared by the popup and every tab. */
import { LANGUAGE_KEY, type Language, language, normalizeLanguage, setLanguage } from '@scrollkit/i18n';
import { browser } from 'wxt/browser';

/** Applies the saved language (or the browser UI language) and follows later changes. */
export async function extensionLanguage(onChange: (language: Language) => void): Promise<void> {
  const system = browser.i18n.getUILanguage();
  const change = (value: unknown) => {
    setLanguage(typeof value === 'string' && value ? value : system);
    onChange(language());
  };
  browser.storage.onChanged.addListener((changes, area) => {
    const update = changes[LANGUAGE_KEY];
    if (area === 'local' && update) change(update.newValue);
  });
  const saved = await browser.storage.local.get(LANGUAGE_KEY).catch(() => ({}) as Record<string, unknown>);
  change(saved[LANGUAGE_KEY]);
}

export function saveLanguage(value: string): Promise<void> {
  return browser.storage.local.set({ [LANGUAGE_KEY]: normalizeLanguage(value) });
}
