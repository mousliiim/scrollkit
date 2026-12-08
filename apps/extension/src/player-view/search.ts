/**
 * Search bar of the player header: finds videos on the platform about a topic, like the phone remote's search.
 *
 * A combobox (ARIA 1.2 pattern) over the reader's recent searches: typing filters them, ↑/↓ move through them, Enter
 * searches, Shift+Delete forgets one, Escape closes the list, then clears, then leaves the field. `/` focuses it.
 * Wide windows show the field in the middle of the header; narrow ones a search button that opens it over the header.
 * Recent searches stay in the site's storage, like the other player settings.
 */
import { translate } from '@scrollkit/i18n';
import { attribute, text } from '@scrollkit/i18n/dom';
import { MAX_TOPIC_LENGTH, remoteTopic } from '@scrollkit/protocol';
import { readSetting, saveSetting } from '@scrollkit/storage';
import { icon } from '@scrollkit/ui';

const RECENT_LIMIT = 8;

/** Same normalization as the protocol's topics (one line, single spaces), cut to the topic limit. */
const normalizeTopic = (value: string) => remoteTopic(value.slice(0, MAX_TOPIC_LENGTH));

function readRecent(): string[] {
  try {
    const value: unknown = JSON.parse(readSetting('searches', '[]'));
    if (!Array.isArray(value)) return [];
    return value
      .filter((entry): entry is string => typeof entry === 'string')
      .map(normalizeTopic)
      .filter(Boolean)
      .slice(0, RECENT_LIMIT);
  } catch {
    return [];
  }
}

export interface SearchBar {
  /** Focuses the field (the `/` shortcut); narrow windows open it first. */
  focus(): void;
  /** The topic of the feed on screen ('' for any other feed), shown in the field while the reader is not typing. */
  topic(value: string): void;
}

export function createSearch(
  form: HTMLFormElement,
  { search, leave }: { search: (topic: string) => void; leave: () => void },
): SearchBar {
  const required = <T extends Element>(element: T | null): T => {
    if (!element) throw new Error('Search bar markup is missing');
    return element;
  };
  const top = required(form.closest<HTMLElement>('.top'));
  const input = required(form.querySelector<HTMLInputElement>('.search-input'));
  const list = required(form.querySelector<HTMLElement>('.search-suggestions'));
  const clear = required(form.querySelector<HTMLButtonElement>('.search-clear'));
  const doc = form.ownerDocument;
  let recent = readRecent();
  let shown: string[] = [];
  let active = -1;
  let current = '';

  const focused = () => (input.getRootNode() as Document | ShadowRoot).activeElement === input;
  const save = () => saveSetting('searches', JSON.stringify(recent));
  const syncClear = () => {
    clear.hidden = !input.value;
  };

  function setActive(index: number): void {
    active = index;
    const options = [...list.querySelectorAll<HTMLElement>('[role="option"]')];
    for (const [position, option] of options.entries()) option.setAttribute('aria-selected', String(position === index));
    const option = options[index];
    option?.scrollIntoView({ block: 'nearest' });
    if (option) input.setAttribute('aria-activedescendant', option.id);
    else input.removeAttribute('aria-activedescendant');
  }

  function close(): void {
    list.hidden = true;
    input.setAttribute('aria-expanded', 'false');
    setActive(-1);
  }

  function open(): void {
    const typed = normalizeTopic(input.value).toLocaleLowerCase();
    shown = recent.filter(entry => entry.toLocaleLowerCase().includes(typed) && entry.toLocaleLowerCase() !== typed);
    if (!shown.length) {
      close();
      return;
    }
    const heading = doc.createElement('p');
    heading.className = 'search-heading';
    heading.setAttribute('aria-hidden', 'true');
    text(heading, 'Recent searches');
    const options = shown.map((entry, index) => {
      const option = doc.createElement('div');
      option.className = 'search-option';
      option.id = `search-option-${index}`;
      option.setAttribute('role', 'option');
      option.setAttribute('aria-selected', 'false');
      option.dataset.topic = entry;
      const label = doc.createElement('span');
      label.className = 'search-option-text';
      label.dir = 'auto';
      label.textContent = entry;
      const forget = doc.createElement('button');
      forget.type = 'button';
      forget.className = 'search-forget';
      forget.tabIndex = -1;
      forget.innerHTML = icon('close');
      attribute(forget, 'aria-label', () => translate('Remove “{topic}” from recent searches', { topic: entry }));
      attribute(forget, 'title', 'Remove from recent searches');
      option.insertAdjacentHTML('afterbegin', icon('history'));
      option.append(label, forget);
      return option;
    });
    list.replaceChildren(heading, ...options);
    list.hidden = false;
    input.setAttribute('aria-expanded', 'true');
    setActive(-1);
  }

  function forget(topic: string): void {
    recent = recent.filter(entry => entry !== topic);
    save();
    open();
  }

  function submit(value: string): void {
    const topic = normalizeTopic(value);
    if (!topic) {
      input.focus();
      return;
    }
    recent = [topic, ...recent.filter(entry => entry.toLocaleLowerCase() !== topic.toLocaleLowerCase())].slice(0, RECENT_LIMIT);
    save();
    input.value = topic;
    current = topic;
    syncClear();
    close();
    top.removeAttribute('data-searching');
    search(topic);
    leave();
  }

  function collapse(): void {
    close();
    if (!top.hasAttribute('data-searching')) return;
    top.removeAttribute('data-searching');
    input.value = current;
    syncClear();
    form.querySelector<HTMLElement>('.search-open')?.focus({ preventScroll: true });
  }

  form.addEventListener('submit', event => {
    event.preventDefault();
    const option = active >= 0 ? shown[active] : undefined;
    submit(option ?? input.value);
  });
  input.addEventListener('focus', open);
  input.addEventListener('input', () => {
    syncClear();
    open();
  });
  input.addEventListener('keydown', event => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (list.hidden) open();
      if (!shown.length) return;
      const step = event.key === 'ArrowDown' ? 1 : -1;
      const next = active + step;
      setActive(next < -1 ? shown.length - 1 : next >= shown.length ? -1 : next);
    } else if (event.key === 'Delete' && event.shiftKey && active >= 0) {
      event.preventDefault();
      const topic = shown[active];
      if (topic) forget(topic);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      if (!list.hidden) close();
      else if (input.value && input.value !== current) {
        input.value = current;
        syncClear();
      } else if (top.hasAttribute('data-searching')) collapse();
      else leave();
    }
  });
  // Leaving the bar (Tab, a press elsewhere) closes the list; a narrow bar folds back.
  form.addEventListener('focusout', event => {
    const next = event.relatedTarget;
    if (next instanceof Node && form.contains(next)) return;
    close();
    if (top.hasAttribute('data-searching')) {
      top.removeAttribute('data-searching');
      input.value = current;
      syncClear();
    }
  });
  list.addEventListener('pointerdown', event => event.preventDefault());
  list.addEventListener('click', event => {
    const target = event.target instanceof Element ? event.target : null;
    const option = target?.closest<HTMLElement>('[role="option"]');
    const topic = option?.dataset.topic;
    if (!topic) return;
    if (target?.closest('.search-forget')) {
      forget(topic);
      input.focus();
    } else submit(topic);
  });
  clear.addEventListener('click', () => {
    input.value = '';
    syncClear();
    input.focus();
    open();
  });
  form.querySelector('.search-open')?.addEventListener('click', () => {
    top.setAttribute('data-searching', '');
    input.focus();
  });
  form.querySelector('.search-back')?.addEventListener('click', collapse);

  return {
    focus() {
      if (form.querySelector<HTMLElement>('.search-open')?.checkVisibility()) top.setAttribute('data-searching', '');
      input.focus();
      input.select();
    },
    topic(value) {
      current = value;
      if (focused()) return;
      input.value = value;
      syncClear();
    },
  };
}
