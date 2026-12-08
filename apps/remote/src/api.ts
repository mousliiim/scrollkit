/** HTTP client of the phone remote. Every response is validated by the protocol parsers. */
import { type PhoneRevisions, type PhoneStatus, phoneStatus, relayError } from '@scrollkit/protocol';

export class RelayError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'RelayError';
    this.status = status;
  }
}

/** A request that gets no answer within this long fails, so a dropped Wi-Fi shows up quickly. */
const TIMEOUT_MS = 8000;

export async function call(action: string, data?: unknown): Promise<unknown> {
  const controller = typeof AbortController === 'function' ? new AbortController() : undefined;
  const timer = controller ? setTimeout(() => controller.abort(), TIMEOUT_MS) : undefined;
  try {
    const response = await fetch(
      `/api/${action}`,
      data === undefined
        ? { cache: 'no-store', ...(controller && { signal: controller.signal }) }
        : {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(data),
            ...(controller && { signal: controller.signal }),
          },
    );
    const result: unknown = await response.json().catch(() => null);
    if (!response.ok) throw new RelayError(relayError(result, 'Relais indisponible'), response.status);
    return result;
  } finally {
    clearTimeout(timer);
  }
}

/** Player state. `held`: revisions of the parts this phone holds; the relay leaves them out while they did not change. */
export async function fetchStatus(held: Partial<PhoneRevisions> = {}): Promise<PhoneStatus> {
  const query = new URLSearchParams();
  if (held.lists) query.set('lists', held.lists);
  if (held.comments) query.set('comments', held.comments);
  const suffix = query.toString();
  return phoneStatus(await call(suffix ? `status?${suffix}` : 'status'));
}
export const pair = async (code: string): Promise<PhoneStatus> => phoneStatus(await call('pair', { code }));

/** The request id the relay assigns to discovery and post actions. */
export function receivedId(result: unknown): string | undefined {
  const id = result && typeof result === 'object' && 'id' in result ? result.id : undefined;
  return typeof id === 'string' ? id : undefined;
}

/** Sends a command when the page is being closed (no response expected). */
export function beacon(path: string, body: unknown): void {
  navigator.sendBeacon?.(path, new Blob([JSON.stringify(body)], { type: 'application/json' }));
}
