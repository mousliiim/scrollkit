import { type Language, language, type MessageValues, onLanguageChange, translate } from '@scrollkit/i18n';
import { useCallback, useSyncExternalStore } from 'react';

/** Current language and a translator bound to it; components re-render when the language changes. */
export function useLanguage(): { language: Language; t: (source: string, values?: MessageValues) => string } {
  const current = useSyncExternalStore(onLanguageChange, language, language);
  const t = useCallback((source: string, values?: MessageValues) => translate(source, values, current), [current]);
  return { language: current, t };
}
