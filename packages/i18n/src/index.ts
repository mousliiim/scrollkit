import { PHRASES } from './catalog';

export { PHRASES } from './catalog';

/** Storage key shared by chrome.storage.local (extension) and localStorage (remote, screen). */
export const LANGUAGE_KEY = 'scrollkit-language';
/** Reads the saved language of a page (relay origin localStorage). Never throws: blocked storage reads as none. */
export function storedLanguage(store: Pick<Storage, 'getItem'> | undefined): string | null {
  try {
    return store?.getItem(LANGUAGE_KEY) ?? null;
  } catch {
    return null;
  }
}

export const LANGUAGES = ['en', 'fr'] as const;
export type Language = (typeof LANGUAGES)[number];

export type MessageValues = Readonly<Record<string, string | number | undefined>>;

const translations: Record<Language, ReadonlyMap<string, string>> = {
  en: new Map(PHRASES.map(([english, french]) => [french, english])),
  fr: new Map(PHRASES),
};

let current: Language = 'en';
const listeners = new Set<(language: Language) => void>();

export function normalizeLanguage(value: unknown): Language {
  return typeof value === 'string' && /^fr(?:-|$)/i.test(value) ? 'fr' : 'en';
}

export const language = (): Language => current;

export function setLanguage(value: unknown): void {
  const next = normalizeLanguage(value);
  if (next === current) return;
  current = next;
  for (const listener of listeners) listener(current);
}

/** Subscribes to language changes. Returns an unsubscribe function. */
export function onLanguageChange(listener: (language: Language) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** True when the phrase is part of the catalog in either language. */
export function isKnownPhrase(value: unknown): value is string {
  return typeof value === 'string' && (translations.en.has(value) || translations.fr.has(value));
}

export function translate(source: string | undefined, values?: MessageValues, locale: unknown = current): string {
  const text = translations[normalizeLanguage(locale)].get(source ?? '') ?? source ?? '';
  if (!values) return text;
  return text.replace(/\{(\w+)\}/g, (match, key: string) => (Object.hasOwn(values, key) ? String(values[key]) : match));
}
