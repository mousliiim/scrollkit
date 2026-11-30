/**
 * Secure Media Registry. Receivers never see platform URLs: the relay registers each media of the desktop session
 * under an unpredictable id, gives each rendition an unpredictable source id, and maps them back to the real URL
 * only for receivers that were granted that media. An id alone is never an authorization:
 *
 * - every lookup names the receiver, which must hold a grant for the media;
 * - grants and ids belong to one desktop session epoch and disappear with it (stop, disconnect, revocation);
 * - unused entries expire; the registry is bounded.
 */
import { randomBytes } from 'node:crypto';
import type { MediaDescriptor, MediaVariant, PlatformDelivery } from '@scrollkit/platform-sdk';

export interface RegisteredSource {
  /** Opaque id shown to receivers. */
  id: string;
  variant: MediaVariant;
  /** Normalized upstream URL (validated by the platform policy). Never leaves the relay. */
  url: string;
  /** Cache key of the bytes: one per epoch and URL, shared by every receiver of this session. */
  cacheKey: string;
}

export interface RegisteredMedia {
  id: string;
  key: string;
  epoch: number;
  descriptor: MediaDescriptor;
  sources: RegisteredSource[];
  grants: Set<string>;
  usedAt: number;
}

export type Resolution =
  | { ok: true; media: RegisteredMedia; source: RegisteredSource }
  | { ok: false; status: 403 | 404 | 410; reason: 'forbidden' | 'unknown' | 'expired' };

export interface MediaRegistry {
  /**
   * Registers (or refreshes) a descriptor for the current epoch. URLs refused by the platform's delivery policy are
   * dropped; returns null when the platform is unknown or no variant survives.
   */
  register(descriptor: MediaDescriptor, epoch: number): RegisteredMedia | null;
  get(mediaId: string): RegisteredMedia | undefined;
  byKey(key: string, epoch: number): RegisteredMedia | undefined;
  grant(mediaId: string, receiverId: string): void;
  resolve(mediaId: string, sourceId: string, receiverId: string): Resolution;
  /** Removes every grant of a receiver (revocation). */
  revokeReceiver(receiverId: string): void;
  /** Ends an epoch: every media of older epochs disappears. Returns the removed media. */
  endEpoch(epoch: number): RegisteredMedia[];
  /** Expires entries unused for `ttl`; returns removed media. */
  prune(): RegisteredMedia[];
  size(): number;
}

const opaque = (bytes: number) => randomBytes(bytes).toString('base64url');

export function createMediaRegistry({
  platforms,
  ttlMs = 30 * 60 * 1000,
  maxMedia = 96,
  now = Date.now,
}: {
  platforms: readonly PlatformDelivery[];
  ttlMs?: number;
  maxMedia?: number;
  now?: () => number;
}): MediaRegistry {
  const policies = new Map(platforms.map(platform => [platform.platformId, platform]));
  const media = new Map<string, RegisteredMedia>();
  const keys = new Map<string, string>();
  const keyOf = (key: string, epoch: number) => `${epoch}\u0000${key}`;

  function remove(entry: RegisteredMedia): void {
    media.delete(entry.id);
    if (keys.get(keyOf(entry.key, entry.epoch)) === entry.id) keys.delete(keyOf(entry.key, entry.epoch));
  }

  return {
    register(descriptor, epoch) {
      const policy = policies.get(descriptor.platformId);
      if (!policy || descriptor.restrictions.external !== 'allowed') return null;
      const variants = descriptor.variants.flatMap(variant => {
        if (!policy.deliveries.includes(variant.delivery)) return [];
        const url = policy.source(variant.url, variant.delivery);
        return url ? [{ variant: { ...variant, url }, url }] : [];
      });
      if (!variants.length) return null;
      const existingId = keys.get(keyOf(descriptor.key, epoch));
      const existing = existingId ? media.get(existingId) : undefined;
      if (existing) {
        // Keep the ids of renditions that did not change so receivers keep their place.
        const byURL = new Map(existing.sources.map(source => [source.url, source]));
        existing.sources = variants.map(
          ({ variant, url }) =>
            byURL.get(url) ?? { id: opaque(8), variant, url, cacheKey: `${epoch}:${descriptor.platformId}:${url}` },
        );
        for (const source of existing.sources) {
          const fresh = variants.find(item => item.url === source.url);
          if (fresh) source.variant = fresh.variant;
        }
        existing.descriptor = descriptor;
        existing.usedAt = now();
        return existing;
      }
      const entry: RegisteredMedia = {
        id: opaque(12),
        key: descriptor.key,
        epoch,
        descriptor,
        sources: variants.map(({ variant, url }) => ({
          id: opaque(8),
          variant,
          url,
          cacheKey: `${epoch}:${descriptor.platformId}:${url}`,
        })),
        grants: new Set(),
        usedAt: now(),
      };
      media.set(entry.id, entry);
      keys.set(keyOf(entry.key, epoch), entry.id);
      while (media.size > maxMedia) {
        const oldest = [...media.values()].sort((a, b) => a.usedAt - b.usedAt)[0];
        if (!oldest) break;
        remove(oldest);
      }
      return entry;
    },
    get: id => media.get(id),
    byKey(key, epoch) {
      const id = keys.get(keyOf(key, epoch));
      return id ? media.get(id) : undefined;
    },
    grant(mediaId, receiverId) {
      media.get(mediaId)?.grants.add(receiverId);
    },
    resolve(mediaId, sourceId, receiverId) {
      const entry = media.get(mediaId);
      if (!entry) return { ok: false, status: 404, reason: 'unknown' };
      if (now() - entry.usedAt > ttlMs) {
        remove(entry);
        return { ok: false, status: 410, reason: 'expired' };
      }
      if (!entry.grants.has(receiverId)) return { ok: false, status: 403, reason: 'forbidden' };
      const source = entry.sources.find(item => item.id === sourceId);
      if (!source) return { ok: false, status: 404, reason: 'unknown' };
      const expires = source.variant.expiresAt;
      if (expires && expires <= now()) return { ok: false, status: 410, reason: 'expired' };
      entry.usedAt = now();
      return { ok: true, media: entry, source };
    },
    revokeReceiver(receiverId) {
      for (const entry of media.values()) entry.grants.delete(receiverId);
    },
    endEpoch(epoch) {
      const removed = [...media.values()].filter(entry => entry.epoch <= epoch);
      for (const entry of removed) remove(entry);
      return removed;
    },
    prune() {
      const removed = [...media.values()].filter(entry => now() - entry.usedAt > ttlMs);
      for (const entry of removed) remove(entry);
      return removed;
    },
    size: () => media.size,
  };
}
