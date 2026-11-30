import { isKnownPhrase, LANGUAGE_KEY, language, type MessageValues, setLanguage, storedLanguage, translate } from './index';

/** A translatable message: a catalog phrase, or a function evaluated at every language refresh. */
export type MessageSource = string | (() => string);

type Binding = () => void;

const bindings = new WeakMap<Node, Map<string, Binding>>();
const TRANSLATED_ATTRIBUTES = ['title', 'aria-label', 'placeholder', 'alt'] as const;
// NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, written as a number so this module loads outside a DOM.
const SHOW_ELEMENTS_AND_TEXT = 5;

function bind(node: Node, property: string, apply: Binding): void {
  const nodeBindings = bindings.get(node) ?? new Map<string, Binding>();
  nodeBindings.set(property, apply);
  bindings.set(node, nodeBindings);
  apply();
}

const resolve = (source: MessageSource, values?: MessageValues): string =>
  typeof source === 'function' ? source() : translate(source, values);

/** Sets the node text and re-applies it whenever {@link refreshLanguage} runs on an ancestor. */
export function text(node: Node, source: MessageSource, values?: MessageValues): void {
  bind(node, 'text', () => {
    const message = resolve(source, values);
    if (node.textContent !== message) node.textContent = message;
  });
}

/** Sets an attribute and re-applies it whenever {@link refreshLanguage} runs on an ancestor. */
export function attribute(node: Element, name: string, source: MessageSource, values?: MessageValues): void {
  bind(node, name, () => {
    const message = resolve(source, values);
    if (node.getAttribute(name) !== message) node.setAttribute(name, message);
  });
}

function walk(root: Node, visit: (node: Node) => void): void {
  const document = root.ownerDocument ?? (root as Document);
  const walker = document.createTreeWalker(root, SHOW_ELEMENTS_AND_TEXT);
  for (let node: Node | null = root; node; node = walker.nextNode()) visit(node);
}

/** Binds every static catalog phrase found in text nodes and translated attributes below `root`. */
export function localizeMarkup(root: Node): void {
  walk(root, node => {
    if (node.nodeType === 3) {
      const textNode = node as Text;
      const phrase = textNode.data.trim();
      if (!isKnownPhrase(phrase)) return;
      const original = textNode.data;
      bind(textNode, 'data', () => {
        textNode.data = original.replace(phrase, translate(phrase));
      });
    } else if (node.nodeType === 1) {
      const element = node as Element;
      for (const name of TRANSLATED_ATTRIBUTES) {
        const value = element.getAttribute(name);
        if (isKnownPhrase(value)) attribute(element, name, value);
      }
    }
  });
}

/** Re-applies every binding below `root` for the current language. */
export function refreshLanguage(root: Node): void {
  walk(root, node => {
    for (const apply of bindings.get(node)?.values() ?? []) apply();
  });
}

function readStoredLanguage(): string | null {
  try {
    return storedLanguage(localStorage);
  } catch {
    return null;
  }
}

/**
 * Localizes a standalone page (phone remote, external screen) and wires its `.language-select` controls.
 * The choice is kept in the page origin's localStorage and synchronized across tabs.
 */
export function pageLanguage(): void {
  const controls = [...document.querySelectorAll<HTMLSelectElement>('.language-select')];
  const change = (value: string | null) => {
    setLanguage(value || navigator.language);
    document.documentElement.lang = language();
    const title = document.body.dataset.pageTitle;
    if (title) document.title = translate(title);
    for (const control of controls) control.value = language();
    refreshLanguage(document.body);
  };
  localizeMarkup(document.body);
  change(readStoredLanguage());
  for (const control of controls) {
    control.addEventListener('change', () => {
      try {
        localStorage.setItem(LANGUAGE_KEY, control.value);
      } catch {
        // Private browsing can block storage; the choice still applies to this page.
      }
      change(control.value);
    });
  }
  window.addEventListener('storage', event => {
    if (event.key === LANGUAGE_KEY) change(event.newValue);
  });
}
