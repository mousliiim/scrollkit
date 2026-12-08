/** Keyboard handling of the player: shortcuts, focus trap and menu escape. */

const SCROLL_KEYS = new Set(['ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown', ' ']);
const REPEATABLE = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'j', 'k']);
const TAB_KEYS = new Set(['ArrowLeft', 'ArrowRight', 'Home', 'End']);
const FOCUSABLE = 'button, input, a[href], [tabindex="0"]';

export type ShortcutCommands = Record<string, (event: KeyboardEvent) => void>;

/** What keyboard handling needs from the player view. */
export interface KeyboardView {
  shadow: ShadowRoot;
  activity(): void;
  dismissMenu(restore?: boolean): boolean;
  /** Closes a layer open over the player (the expanded post description); true when there was one. */
  dismissLayer(): boolean;
  menuFocusables(): HTMLElement[] | undefined;
}

const isElement = (value: EventTarget | undefined): value is Element =>
  typeof value === 'object' && value !== null && 'closest' in value && 'matches' in value;

/**
 * Reached by Tab in the browser's own order: shown, enabled, not inert and not taken out of the sequence (roving
 * tabs keep `tabindex="-1"` on the tabs that are not selected). The trap's edges must be the native sequence's
 * edges, or Tab leaves the dialog from its real last element.
 */
const isTabbable = (element: HTMLElement): boolean =>
  element.tabIndex >= 0 &&
  !('disabled' in element && element.disabled === true) &&
  !element.closest('[inert]') &&
  element.checkVisibility({ visibilityProperty: true });

export function handlePlayerKeys(
  event: KeyboardEvent,
  { view, commands, floating }: { view: KeyboardView; commands: ShortcutCommands; floating: boolean },
): void {
  if ((floating && event.currentTarget === window) || event.metaKey || event.ctrlKey || event.altKey) return;
  view.activity();
  const origin = event.composedPath()[0];
  const target = isElement(origin) ? origin : undefined;
  if (event.key === 'Escape' && (view.dismissMenu(true) || view.dismissLayer())) {
    event.preventDefault();
    event.stopImmediatePropagation();
    return;
  }
  const menu = view.menuFocusables();
  if (event.key === 'Tab' && (menu || (!floating && !view.shadow.fullscreenElement))) {
    const focusable = menu ?? [...view.shadow.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(isTabbable);
    const edge = event.shiftKey ? focusable[0] : focusable.at(-1);
    if (!focusable.some(element => element === target) || target === edge) {
      event.preventDefault();
      (event.shiftKey ? focusable.at(-1) : focusable[0])?.focus();
    }
    return;
  }
  if (event.key !== 'Escape' && target?.closest('.flyout')) return;
  // A region that handles its own keys (the capture workshop: arrows move the selection, Enter copies).
  if (event.key !== 'Escape' && target?.closest('[data-own-keys]')) return;
  if (SCROLL_KEYS.has(event.key) && target?.closest('.thread-scroll, .split')) return;
  // Arrows, Home and End move between tabs (ARIA tabs pattern) instead of seeking or changing video.
  if (TAB_KEYS.has(event.key) && target?.closest('[role="tablist"]')) return;
  // The search field handles its own Escape (close the suggestions, clear, leave the field).
  if (event.key === 'Escape' && target?.closest('[role="search"]')) return;
  if (
    event.key !== 'Escape' &&
    (target?.matches('input, textarea, [contenteditable]') || (event.key === ' ' && target?.matches('button, a')))
  ) {
    return;
  }
  const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
  const command = Object.hasOwn(commands, key) ? commands[key] : undefined;
  if (!command) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  if (!event.repeat || REPEATABLE.has(key)) command(event);
}
