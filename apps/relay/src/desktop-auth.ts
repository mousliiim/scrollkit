/**
 * Authentication of the desktop (the ScrollKit extension) to the relay.
 *
 * Loopback, the `X-ScrollKit-Desktop` header and a `chrome-extension://` Origin only prove that the request does not
 * come from a web page: any local program (another account on a shared computer, the Windows side of WSL…) can send
 * them. So the desktop also presents a random key (`X-ScrollKit-Desktop-Key`), created by the relay:
 *
 * - the first extension that asks gets a key when the relay knows none yet (trust on first use, on loopback only);
 * - afterwards, a new key requires an approval code that the relay prints in its own window (explicit consent of
 *   the person sitting at the computer), and failed codes are rate limited;
 * - only SHA-256 hashes of keys are stored (persisted with the relay state), compared in constant time.
 *
 * Limits: a program running as the same user can read the extension's storage or the relay's state; that is
 * outside what a local relay can defend against (see docs/SECURITY-AUDIT.md).
 */
import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { createPairingLimiter } from './pairing-limiter';
import type { RelayStore } from './store';

export const DESKTOP_KEY_HEADER = 'x-scrollkit-desktop-key';
const KEY = /^[A-Za-z0-9_-]{43}$/;
const APPROVAL_FOR = 5 * 60 * 1000;
const MAX_KEYS = 8;

const hash = (value: string) => createHash('sha256').update(value).digest('hex');

export type ClaimResult =
  | { ok: true; key: string }
  | { ok: false; reason: 'approval-required' | 'approval-invalid' | 'rate-limited' };

export interface DesktopAuth {
  verify(key: unknown): boolean;
  claim(approval: unknown): ClaimResult;
  /** True when no extension was ever bound (the next claim is accepted without a code). */
  unbound(): boolean;
}

export function createDesktopAuth({
  store,
  onApprovalCode,
  now = Date.now,
}: {
  store: RelayStore;
  /** Shows the approval code to the person at the computer (the relay prints it in its window). */
  onApprovalCode(code: string): void;
  now?: () => number;
}): DesktopAuth {
  let approval: { code: string; expires: number } | undefined;
  const limiter = createPairingLimiter({ perAddress: 5, overall: 10, now });

  function issue(): string {
    const key = randomBytes(32).toString('base64url');
    const state = store.read();
    state.desktopKeys = [...state.desktopKeys, { hash: hash(key), createdAt: now() }].slice(-MAX_KEYS);
    store.write(state);
    approval = undefined;
    return key;
  }

  return {
    verify(key) {
      if (typeof key !== 'string' || !KEY.test(key)) return false;
      const candidate = Buffer.from(hash(key), 'hex');
      let match = false;
      for (const stored of store.read().desktopKeys) {
        if (timingSafeEqual(candidate, Buffer.from(stored.hash, 'hex'))) match = true;
      }
      return match;
    },
    unbound: () => store.read().desktopKeys.length === 0,
    claim(code) {
      if (store.read().desktopKeys.length === 0) return { ok: true, key: issue() };
      if (limiter.blocked('desktop')) return { ok: false, reason: 'rate-limited' };
      if (typeof code === 'string' && /^\d{6}$/.test(code)) {
        if (approval && approval.expires > now() && timingSafeEqual(Buffer.from(code), Buffer.from(approval.code))) {
          limiter.succeed('desktop');
          return { ok: true, key: issue() };
        }
        limiter.fail('desktop');
        return { ok: false, reason: 'approval-invalid' };
      }
      if (!approval || approval.expires <= now()) {
        approval = { code: String(randomInt(100000, 1000000)), expires: now() + APPROVAL_FOR };
        onApprovalCode(approval.code);
      }
      return { ok: false, reason: 'approval-required' };
    },
  };
}
