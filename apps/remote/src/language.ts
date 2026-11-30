/** Language of the standalone remote page, remembered in the relay origin's localStorage. */
import { LANGUAGE_KEY, language, setLanguage, storedLanguage, translate } from '@scrollkit/i18n';

function stored(): string | null {
  try {
    return storedLanguage(localStorage);
  } catch {
    return null;
  }
}

export function applyLanguage(value: string | null): void {
  setLanguage(value || navigator.language);
  document.documentElement.lang = language();
  const title = document.body.dataset.pageTitle;
  if (title) document.title = translate(title);
}

export function chooseLanguage(value: string): void {
  try {
    localStorage.setItem(LANGUAGE_KEY, value);
  } catch {
    // Private browsing: the choice still applies to this page.
  }
  applyLanguage(value);
}

/** Applies the saved language and follows changes made in other tabs (for example the screen page). */
export function initializeLanguage(): void {
  applyLanguage(stored());
  window.addEventListener('storage', event => {
    if (event.key === LANGUAGE_KEY) applyLanguage(event.newValue);
  });
}
