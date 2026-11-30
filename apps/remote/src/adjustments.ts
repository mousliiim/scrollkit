/**
 * Paced sending of continuous adjustments (speed, volume, comment card settings). While one request is
 * in flight, newer values replace older ones of the same kind, so dragging a slider never floods the
 * relay and the player always ends on the latest value.
 */
export type Adjustment = 'speed' | 'speed-preview' | 'volume' | 'comment-size' | 'comment-transparency' | 'comment-speed';

const MIN_SPACING_MS = 100;

export function createAdjustments(
  send: (command: Adjustment, options: Record<string, number | null>) => Promise<void>,
  canSend: () => boolean,
) {
  const pending = new Map<Adjustment, number | null>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let inFlight = false;
  let nextAt = 0;

  function schedule(): void {
    if (timer || inFlight || !pending.size) return;
    timer = setTimeout(
      async () => {
        timer = undefined;
        if (!canSend()) {
          pending.clear();
          return;
        }
        const next = pending.entries().next();
        if (next.done) return;
        const [command, value] = next.value;
        pending.delete(command);
        inFlight = true;
        nextAt = performance.now() + MIN_SPACING_MS;
        const key = command === 'volume' ? 'volume' : command.startsWith('comment-') ? 'value' : 'rate';
        const options: Record<string, number | null> = { [key]: value };
        try {
          await send(command, options);
        } finally {
          inFlight = false;
          schedule();
        }
      },
      Math.max(0, nextAt - performance.now()),
    );
  }

  return {
    queue(command: Adjustment, value: number | null): void {
      pending.set(command, value);
      schedule();
    },
  };
}
