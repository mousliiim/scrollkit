/** HTTP client of the phone remote. Every response is validated by the protocol parsers. */
import { type PhoneStatus, phoneStatus, relayError } from '@scrollkit/protocol';

export class RelayError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'RelayError';
    this.status = status;
  }
}

export async function call(action: string, data?: unknown): Promise<unknown> {
  const response = await fetch(
    `/api/${action}`,
    data === undefined
      ? { cache: 'no-store' }
      : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) },
  );
  const result: unknown = await response.json().catch(() => null);
  if (!response.ok) throw new RelayError(relayError(result, 'Relais indisponible'), response.status);
  return result;
}

export const fetchStatus = async (): Promise<PhoneStatus> => phoneStatus(await call('status'));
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
