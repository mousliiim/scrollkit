/**
 * Request budget per network address (token bucket). Protects the relay from floods by one device without
 * affecting normal use: a remote polls about once a second, a screen holds one event stream and a few media ranges.
 */
export interface RateLimiter {
  /** Takes one token; false when the address is over its budget. */
  take(address: string): boolean;
}

export function createRateLimiter({
  ratePerSecond = 40,
  burst = 160,
  maxAddresses = 256,
  now = Date.now,
}: {
  ratePerSecond?: number;
  burst?: number;
  maxAddresses?: number;
  now?: () => number;
} = {}): RateLimiter {
  const buckets = new Map<string, { tokens: number; at: number }>();
  return {
    take(address) {
      const time = now();
      const bucket = buckets.get(address) ?? { tokens: burst, at: time };
      bucket.tokens = Math.min(burst, bucket.tokens + ((time - bucket.at) / 1000) * ratePerSecond);
      bucket.at = time;
      buckets.delete(address);
      buckets.set(address, bucket);
      if (buckets.size > maxAddresses) {
        const oldest = buckets.keys().next();
        if (!oldest.done) buckets.delete(oldest.value);
      }
      if (bucket.tokens < 1) return false;
      bucket.tokens -= 1;
      return true;
    },
  };
}
