/**
 * Press-and-hold buttons (temporary ½× / 2× speed). Works with mouse, touch, pen and keyboard
 * (Space/Enter), and always releases on pointer cancel, blur or when the page is hidden.
 */
export function bindHold(buttons: Iterable<HTMLElement>, start: (button: HTMLElement) => void, end: () => void): () => void {
  let active: { button: HTMLElement; input: number | string; listeners: AbortController } | undefined;

  function release(): void {
    if (!active) return;
    const { button, listeners } = active;
    active = undefined;
    listeners.abort();
    delete button.dataset.held;
    end();
  }

  function hold(button: HTMLElement, input: number | string): void {
    release();
    const listeners = new AbortController();
    const doc = button.ownerDocument;
    active = { button, input, listeners };
    button.dataset.held = '';
    doc.defaultView?.addEventListener('blur', release, { signal: listeners.signal });
    doc.addEventListener(
      'visibilitychange',
      () => {
        if (doc.hidden) release();
      },
      { signal: listeners.signal },
    );
    start(button);
  }

  const disabled = (button: HTMLElement) => 'disabled' in button && button.disabled === true;

  for (const button of buttons) {
    const finish = (input: number | string) => {
      if (active?.button === button && active.input === input) release();
    };
    button.addEventListener('contextmenu', event => event.preventDefault());
    button.addEventListener('pointerdown', event => {
      if (disabled(button) || !event.isPrimary || event.button !== 0) return;
      if (event.pointerType !== 'mouse') event.preventDefault();
      button.setPointerCapture(event.pointerId);
      hold(button, event.pointerId);
    });
    for (const name of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) {
      button.addEventListener(name, event => finish(event.pointerId));
    }
    button.addEventListener('keydown', event => {
      if (event.key !== ' ' && event.key !== 'Enter') return;
      event.preventDefault();
      if (!event.repeat && !disabled(button)) hold(button, event.key);
    });
    button.addEventListener('keyup', event => finish(event.key));
    button.addEventListener('blur', () => {
      if (active?.button === button) release();
    });
  }

  return release;
}
