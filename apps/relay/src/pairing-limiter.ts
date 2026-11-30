/**
 * Brute-force protection of the 6-digit pairing code: a per-address budget (5 failures per minute,
 * as in previous releases) and a global budget (30 per minute) so many addresses cannot share the work.
 */
export interface PairingLimiter {
  blocked(address: string): boolean;
  fail(address: string): void;
  succeed(address: string): void;
}

export function createPairingLimiter({
  perAddress = 5,
  overall = 30,
  window = 60000,
  maxAddresses = 128,
  now = Date.now,
}: {
  perAddress?: number;
  overall?: number;
  window?: number;
  maxAddresses?: number;
  now?: () => number;
} = {}): PairingLimiter {
  const failures = new Map<string, number[]>();
  let global: number[] = [];
  const recent = (times: number[] | undefined) => (times ?? []).filter(time => now() - time < window);

  return {
    blocked(address) {
      global = recent(global);
      return recent(failures.get(address)).length >= perAddress || global.length >= overall;
    },
    fail(address) {
      const times = recent(failures.get(address));
      failures.delete(address);
      failures.set(address, [...times, now()]);
      global.push(now());
      if (failures.size > maxAddresses) {
        const oldest = failures.keys().next();
        if (!oldest.done) failures.delete(oldest.value);
      }
    },
    succeed(address) {
      failures.delete(address);
    },
  };
}
