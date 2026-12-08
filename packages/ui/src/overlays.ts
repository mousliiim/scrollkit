/**
 * Flyout menus of the player (popover API + Floating UI positioning). One menu is open at a time;
 * it follows its anchor while open and restores focus to it when dismissed with the keyboard.
 */
import { autoUpdate, computePosition, flip, offset, shift } from '@floating-ui/dom';

interface OpenMenu {
  name: string;
  anchor: HTMLElement;
  panel: HTMLElement;
  dispose?: () => void;
}

export interface Overlays {
  show(name: string, anchor?: HTMLElement, focus?: boolean): void;
  dismiss(restore?: boolean): boolean;
  place(entry?: OpenMenu): void;
  current(): OpenMenu | undefined;
  focusables(): HTMLElement[] | undefined;
}

const MENU_KEYS = new Set(['ArrowDown', 'ArrowUp', 'Home', 'End']);

/** Structural check: nodes of the Picture-in-Picture window come from another realm than `Node`. */
const isNode = (value: unknown): value is Node => typeof value === 'object' && value !== null && 'nodeType' in value;

export function createOverlays(root: ShadowRoot | Document, trigger: (name: string) => HTMLElement | null): Overlays {
  let active: OpenMenu | undefined;

  function dismiss(restore = false): boolean {
    if (!active) return false;
    const { anchor, panel, dispose } = active;
    active = undefined;
    dispose?.();
    anchor.setAttribute('aria-expanded', 'false');
    panel.hidePopover();
    panel.hidden = true;
    delete panel.dataset.positioned;
    if (restore) anchor.focus({ preventScroll: true });
    return true;
  }

  function place(entry = active): void {
    if (!entry) return;
    computePosition(entry.anchor, entry.panel, {
      strategy: 'fixed',
      // The video's context menu opens at the pointer, like a native one.
      placement:
        entry.name === 'speed' ? 'top-end' : entry.name === 'profile' || entry.name === 'video' ? 'bottom-start' : 'bottom-end',
      middleware: [offset(entry.name === 'video' ? 2 : 8), flip({ padding: 8 }), shift({ padding: 8 })],
    })
      .then(({ x, y }) => {
        if (entry !== active) return;
        Object.assign(entry.panel.style, { left: `${x}px`, top: `${y}px` });
        entry.panel.dataset.positioned = '';
      })
      .catch(() => {});
  }

  function show(name: string, anchor = trigger(name) ?? undefined, focus = true): void {
    dismiss();
    const panel = root.querySelector<HTMLElement>(`#menu-${name}`);
    if (!panel || !anchor) return;
    const entry: OpenMenu = { name, anchor, panel };
    active = entry;
    anchor.setAttribute('aria-expanded', 'true');
    panel.hidden = false;
    panel.showPopover();
    entry.dispose = autoUpdate(anchor, panel, () => place(entry));
    if (focus) {
      const first =
        panel.querySelector<HTMLElement>('[autofocus]') ??
        panel.querySelector<HTMLElement>('[aria-pressed="true"], input, button, a[href]') ??
        panel;
      first.focus({ preventScroll: true });
    }
  }

  for (const panel of root.querySelectorAll<HTMLElement>('.flyout')) {
    panel.tabIndex = -1;
    panel.setAttribute('popover', 'auto');
    // Up, down, Home and End move between the rows of a menu (sliders and selects keep their own arrows).
    panel.addEventListener('keydown', event => {
      const target = event.target;
      if (!MENU_KEYS.has(event.key) || !isNode(target) || !(target as Element).matches?.('button, a[href]')) return;
      const rows = [...panel.querySelectorAll<HTMLElement>('button, a[href]')].filter(
        row => !('disabled' in row && row.disabled === true) && row.checkVisibility(),
      );
      const index = rows.indexOf(target as HTMLElement);
      if (index < 0) return;
      const next =
        event.key === 'Home'
          ? 0
          : event.key === 'End'
            ? rows.length - 1
            : (index + (event.key === 'ArrowDown' ? 1 : rows.length - 1)) % rows.length;
      event.preventDefault();
      rows[next]?.focus();
    });
    panel.addEventListener('toggle', event => {
      if (event.newState === 'closed' && active?.panel === panel && !panel.matches(':popover-open')) dismiss();
    });
  }
  root.addEventListener('pointerdown', event => {
    const target = event.target;
    if (active && isNode(target) && !active.panel.contains(target) && !active.anchor.contains(target)) dismiss();
  });

  return {
    show,
    dismiss,
    place,
    current: () => active,
    focusables: () =>
      active &&
      [...active.panel.querySelectorAll<HTMLElement>('button, input, a[href]')].filter(
        element => !('disabled' in element && element.disabled === true),
      ),
  };
}
