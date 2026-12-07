/**
 * Translation of a post's description, its replies and its captions, with the browser's own on-device translator
 * (Chrome's Translator API): the text never leaves the computer. Text is translated into the reader's translation
 * language (chosen in the captions menu; the browser's language by default, whatever the player's language). X
 * tells the language of every post, so the "Translate" button only appears on text written in another language, and
 * only when the browser has a translator. Chrome downloads a language model on its first use (the button shows the
 * progress); translations are kept for the page.
 */
import { language, translate } from '@scrollkit/i18n';
import { attribute, text as label } from '@scrollkit/i18n/dom';
import { readSetting, saveSetting } from '@scrollkit/storage';
import { icon } from '@scrollkit/ui';

/** The part of Chrome's Translator API the player uses. */
interface TranslatorAPI {
  availability(options: { sourceLanguage: string; targetLanguage: string }): Promise<string>;
  create(options: {
    sourceLanguage: string;
    targetLanguage: string;
    monitor?: (monitor: EventTarget) => void;
  }): Promise<{ translate(text: string): Promise<string> }>;
}

/** X's legacy codes, and regional variants the translator reads by their language. */
const SOURCE_ALIASES: Readonly<Record<string, string>> = { in: 'id', iw: 'he', ji: 'yi', 'zh-cn': 'zh', 'zh-tw': 'zh-Hant' };
const CACHE_LIMIT = 200;

/** Languages Chrome's translator handles, offered as translation languages. */
export const TRANSLATION_LANGUAGES = [
  'ar',
  'bg',
  'bn',
  'cs',
  'da',
  'de',
  'el',
  'en',
  'es',
  'fi',
  'fr',
  'he',
  'hi',
  'hr',
  'hu',
  'id',
  'it',
  'ja',
  'kn',
  'ko',
  'lt',
  'mr',
  'nl',
  'no',
  'pl',
  'pt',
  'ro',
  'ru',
  'sk',
  'sl',
  'sv',
  'ta',
  'te',
  'th',
  'tr',
  'uk',
  'vi',
  'zh',
  'zh-Hant',
] as const;

const isTranslationLanguage = (value: string) => (TRANSLATION_LANGUAGES as readonly string[]).includes(value);

/** A browser language tag as a translation language ('' when the translator does not handle it). */
function translationCode(tag: string): string {
  const lower = tag.toLowerCase();
  const code = /^zh-(?:tw|hk|mo|hant)/.test(lower)
    ? 'zh-Hant'
    : (SOURCE_ALIASES[lower.split('-')[0] ?? ''] ?? lower.split('-')[0] ?? '');
  return isTranslationLanguage(code) ? code : '';
}

/**
 * The reader's translation language: their choice; else the player's language when the reader's browser lists it
 * (someone who set the player to French reads French, even with an English browser); else the browser's first
 * language the translator handles; else the player's.
 */
export function translationTarget(): string {
  const chosen = readSetting('translate-to', '');
  if (isTranslationLanguage(chosen)) return chosen;
  const browser = (globalThis.navigator?.languages ?? []).map(translationCode).filter(Boolean);
  if (browser.includes(language())) return language();
  return browser[0] ?? language();
}

export function setTranslationTarget(value: string): void {
  if (isTranslationLanguage(value)) saveSetting('translate-to', value);
}

/** Same language, ignoring regions and scripts ("pt-br" and "pt", "zh" and "zh-Hant" stay apart). */
const sameLanguage = (source: string, target: string) =>
  source === target || (source.split('-')[0] === target && source !== 'zh-Hant' && target !== 'zh-Hant');

export interface TextTranslator {
  /** Whether the browser has a translator at all. */
  readonly available: boolean;
  /** Whether text in `lang` gets a "Translate" button (another language than the player's, a translator exists). */
  offers(lang: string | undefined): boolean;
  /** Starts getting the translator from `lang` ready: call it from a click, so Chrome may download the model. */
  prepare(lang: string): void;
  /**
   * Translates `text` from `lang` into the reader's translation language. Call it straight from the click: Chrome only downloads
   * a language model during a user gesture. `progress` receives the download (0 to 1). Rejects with a
   * {@link TranslationError}.
   */
  translate(text: string, lang: string, progress?: (loaded: number) => void): Promise<string>;
}

/** Why a translation failed: the browser has no model for the language, or it failed this time (download, busy…). */
export class TranslationError extends Error {
  constructor(readonly unsupported: boolean) {
    super(unsupported ? 'The browser cannot translate this language.' : 'The translation failed.');
  }
}

const sourceLanguage = (lang: string) => SOURCE_ALIASES[lang] ?? lang.split('-')[0] ?? lang;
const RETRY_MS = 700;

export function createTranslator(
  api: TranslatorAPI | undefined = (globalThis as { Translator?: TranslatorAPI }).Translator,
  {
    wait = (milliseconds: number) => new Promise<void>(resolve => setTimeout(resolve, milliseconds)),
    target: targetLanguage = translationTarget,
  }: { wait?: (milliseconds: number) => Promise<void>; target?: () => string } = {},
): TextTranslator {
  const translators = new Map<string, ReturnType<TranslatorAPI['create']>>();
  const done = new Map<string, string>();
  /** Language pairs the browser said it cannot translate. */
  const unsupported = new Set<string>();

  /** The translator of a pair, created at once (inside the click's user gesture) and shared afterwards. */
  function translatorFor(source: string, target: string, progress?: (loaded: number) => void) {
    const pair = `${source}>${target}`;
    let translator = translators.get(pair);
    if (!translator) {
      translator = (api as TranslatorAPI).create({
        sourceLanguage: source,
        targetLanguage: target,
        monitor(monitor) {
          monitor.addEventListener('downloadprogress', event => {
            const loaded = (event as Event & { loaded?: number }).loaded;
            if (typeof loaded === 'number') progress?.(loaded);
          });
        },
      });
      translators.set(pair, translator);
      // A failed setup (no network for the model, gesture expired…) may succeed on the next attempt.
      translator.catch(() => translators.delete(pair));
    }
    return translator;
  }

  return {
    available: Boolean(api),
    offers(lang) {
      if (!api || !lang) return false;
      const source = sourceLanguage(lang);
      const target = targetLanguage();
      return !sameLanguage(source, target) && !unsupported.has(`${source}>${target}`);
    },
    prepare(lang) {
      if (!api) return;
      translatorFor(sourceLanguage(lang), targetLanguage()).catch(() => {});
    },
    async translate(text, lang, progress) {
      if (!api) throw new TranslationError(true);
      const source = sourceLanguage(lang);
      const target = targetLanguage();
      const pair = `${source}>${target}`;
      const key = `${pair}\n${text}`;
      const known = done.get(key);
      if (known !== undefined) return known;
      let result: string | undefined;
      for (let attempt = 0; result === undefined; attempt++) {
        try {
          result = await (await translatorFor(source, target, progress)).translate(text);
        } catch {
          // Only the browser's own answer marks a language as unsupported; anything else is tried once more.
          const state = await api.availability({ sourceLanguage: source, targetLanguage: target }).catch(() => '');
          if (state === 'unavailable') {
            unsupported.add(pair);
            throw new TranslationError(true);
          }
          if (attempt >= 1) throw new TranslationError(false);
          await wait(RETRY_MS);
        }
      }
      done.set(key, result);
      if (done.size > CACHE_LIMIT) {
        const oldest = done.keys().next();
        if (!oldest.done) done.delete(oldest.value);
      }
      return result;
    },
  };
}

const languageNames = new Map<string, Intl.DisplayNames>();
/** "Japanese" / "japonais": the name of a language in the player's language. */
export function languageName(lang: string): string {
  const locale = language();
  try {
    let names = languageNames.get(locale);
    if (!names) {
      names = new Intl.DisplayNames(locale, { type: 'language' });
      languageNames.set(locale, names);
    }
    return names.of(sourceLanguage(lang)) ?? lang;
  } catch {
    return lang;
  }
}

/**
 * The "Translate" toggle under a text. `show` renders the text it is given (the original or the translation).
 * Returns null when the text needs no translation.
 */
export function translateToggle(
  doc: Document,
  translator: TextTranslator | undefined,
  source: { text: string; lang: string | undefined },
  show: (text: string) => void,
): HTMLElement | null {
  const { text, lang } = source;
  if (!translator?.available || !text.trim() || !lang) return null;
  const button = doc.createElement('button');
  button.type = 'button';
  button.className = 'translate-toggle';
  button.innerHTML = icon('translate');
  const caption = doc.createElement('span');
  button.append(caption);
  let translated: string | undefined;
  let showing = false;
  /** Last resort when the browser cannot translate: the text in Google Translate, in a new tab, on request. */
  const fallback = doc.createElement('a');
  fallback.className = 'translate-fallback';
  fallback.target = '_blank';
  fallback.rel = 'noopener noreferrer';
  fallback.hidden = true;
  label(fallback, 'Google Translate');
  const name = () => languageName(lang);
  const state = (value: 'idle' | 'busy' | 'shown' | 'failed' | 'unsupported', loaded?: number) => {
    button.dataset.state = value;
    button.setAttribute('aria-busy', String(value === 'busy'));
    button.setAttribute('aria-pressed', String(value === 'shown'));
    fallback.hidden = value !== 'failed' && value !== 'unsupported';
    if (!fallback.hidden) {
      fallback.href = `https://translate.google.com/?sl=auto&tl=${translationTarget()}&op=translate&text=${encodeURIComponent(text.slice(0, 4000))}`;
    }
    if (value === 'busy') {
      label(caption, () =>
        loaded !== undefined && loaded < 1
          ? translate('Downloading the translator… {percent}%', { percent: Math.round(loaded * 100) })
          : translate('Translating…'),
      );
    } else if (value === 'shown') {
      label(caption, () => translate('Translated from {language} · Show original', { language: name() }));
    } else if (value === 'unsupported') {
      label(caption, () => translate('Your browser can’t translate {language}', { language: name() }));
    } else if (value === 'failed') {
      label(caption, 'Translation failed · Try again');
    } else label(caption, 'Translate');
    attribute(button, 'title', () => translate('Translate from {language} with your browser', { language: name() }));
  };
  state('idle');
  button.addEventListener('click', async event => {
    event.stopPropagation();
    if (button.dataset.state === 'busy') return;
    if (showing) {
      showing = false;
      show(text);
      state('idle');
      return;
    }
    if (translated === undefined) {
      // No await before this call: the click's user gesture lets Chrome download the language model.
      const pending = translator.translate(text, lang, loaded => state('busy', loaded));
      state('busy');
      try {
        translated = await pending;
      } catch (error) {
        const unsupported = error instanceof TranslationError && error.unsupported;
        state(unsupported ? 'unsupported' : 'failed');
        button.disabled = unsupported;
        return;
      }
    }
    showing = true;
    show(translated);
    state('shown');
  });
  fallback.addEventListener('click', event => event.stopPropagation());
  const wrapper = doc.createElement('span');
  wrapper.className = 'translate';
  wrapper.append(button, fallback);
  // Shown only for text in another language than the player's, which follows the language setting: a language
  // change also brings the original text back (the translation was into the previous language).
  let shownIn = translationTarget();
  attribute(wrapper, 'data-language', () => {
    const current = translationTarget();
    if (current !== shownIn) {
      shownIn = current;
      translated = undefined;
      button.disabled = false;
      if (showing) {
        showing = false;
        show(text);
      }
      state('idle');
    }
    wrapper.hidden = !translator.offers(lang);
    return current;
  });
  return wrapper;
}
