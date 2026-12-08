/**
 * Paced senders for continuous touch input. One request at a time per sender, at most every `spacing` ms, so a
 * finger moving at 120 Hz never floods the relay (which accepts 40 requests per second per device) and the
 * computer always ends on the latest intent.
 */

type Send<T> = (value: T) => Promise<void>;

/** Keeps only the latest value: absolute states such as a seek position or a zoom. */
export function createLatest<T>(send: Send<T>, spacing = 90) {
  let pending: { value: T } | undefined;
  let busy = false;
  let nextAt = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function pump(): void {
    if (busy || timer || !pending) return;
    timer = setTimeout(
      async () => {
        timer = undefined;
        const next = pending;
        pending = undefined;
        if (!next) return;
        busy = true;
        nextAt = Date.now() + spacing;
        try {
          await send(next.value);
        } catch {
          // The sender reports its own errors.
        } finally {
          busy = false;
          pump();
        }
      },
      Math.max(0, nextAt - Date.now()),
    );
  }

  return {
    push(value: T): void {
      pending = { value };
      pump();
    },
    /** Forgets a value not sent yet. */
    clear(): void {
      pending = undefined;
    },
  };
}

/** Adds up relative movements (scrolling) and sends their sum, so no movement is lost between two requests. */
export function createAccumulator(send: Send<number>, { spacing = 70, limit = 3 } = {}) {
  let total = 0;
  let busy = false;
  let nextAt = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function pump(): void {
    if (busy || timer || Math.abs(total) < 0.001) return;
    timer = setTimeout(
      async () => {
        timer = undefined;
        const amount = Math.max(-limit, Math.min(limit, total));
        total -= amount;
        if (Math.abs(amount) < 0.001) return;
        busy = true;
        nextAt = Date.now() + spacing;
        try {
          await send(amount);
        } catch {
          total = 0;
        } finally {
          busy = false;
          pump();
        }
      },
      Math.max(0, nextAt - Date.now()),
    );
  }

  return {
    add(amount: number): void {
      if (!Number.isFinite(amount)) return;
      total += amount;
      pump();
    },
  };
}
