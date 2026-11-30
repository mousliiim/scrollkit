/**
 * Device registry: paired phones (remote controllers) and screens (receivers), each with a random session token
 * (only its SHA-256 hash is kept), an explicit lifetime, a name, a status and its own playback state.
 *
 * Screens pair with a short code shown on the screen (3 minutes, single use) that a paired phone or the desktop
 * approves. A screen may be remembered: its token then lasts 30 days and survives relay restarts (hash persisted),
 * until it is revoked. A device name is a label only; it never grants anything.
 */
import { createHash, randomBytes, randomInt } from 'node:crypto';
import {
  createQualityController,
  createThroughputEstimator,
  type QualityController,
  type ThroughputEstimator,
} from '@scrollkit/core/media';
import {
  type CapabilityState,
  type MediaProbe,
  type QualityMode,
  type ReceiverCapabilities,
  type ReceiverReport,
  UNKNOWN_RECEIVER,
} from '@scrollkit/protocol';
import type { RelayStore, StoredDevice } from './store';

export type DeviceRole = 'phone' | 'screen';

export const PHONE_SESSION = 4 * 60 * 60 * 1000;
export const SCREEN_SESSION = 4 * 60 * 60 * 1000;
export const REMEMBERED_SESSION = 30 * 24 * 60 * 60 * 1000;
const PAIR_FOR = 3 * 60 * 1000;
/** A device not heard from for this long is shown offline (its session stays valid until it expires). */
export const ONLINE_FOR = 15000;
const MAX_PENDING = 24;
const MAX_PHONES = 32;
const MAX_SCREENS = 8;

export interface ScreenState {
  capabilities: ReceiverCapabilities;
  television: boolean;
  /** Probe results learned from playback (confirmed / failed). */
  learned: Partial<Record<MediaProbe, CapabilityState>>;
  /** Sources that failed, per media id. */
  failures: Map<string, Set<string>>;
  report: ReceiverReport | null;
  reportedAt: number;
  quality: QualityMode;
  controller: QualityController;
  throughput: ThroughputEstimator;
  /** Bits per second measured by the screen's own probe of the relay link (0 = not measured). */
  linkBitsPerSecond: number;
  /** The person asked for sound on this screen. */
  audioWanted: boolean;
  streams: number;
  connection: 'sse' | 'poll' | 'none';
  /** Last media and source actually started, for diagnostics. */
  current: { media: string; source: string; label: string; codec: string; container: string; reason: string } | null;
  lastError: string;
  fallbacks: number;
  cacheHits: number;
  cacheMisses: number;
  probedAt: number;
}

export interface Device {
  id: string;
  role: DeviceRole;
  number: number;
  name: string;
  tokenHash: string;
  createdAt: number;
  lastSeen: number;
  expiresAt: number;
  remembered: boolean;
  /** Approximate browser family, for people to recognize their devices. */
  browser: string;
  screen?: ScreenState;
}

export interface DeviceRegistry {
  requestScreen(token: string | undefined): { token: string; code: string };
  pendingCode(token: string | undefined): string | undefined;
  /** Approves a pending screen code; the pending token becomes the screen's session token. */
  approveScreen(code: unknown, options?: { remember?: boolean }): Device | null;
  pairPhone(browser?: string): { token: string; device: Device };
  /** The device holding this token and role, if its session is valid (refreshes `lastSeen` when `touch`). */
  authenticate(token: string | undefined, role: DeviceRole, touch?: boolean): Device | undefined;
  get(id: string): Device | undefined;
  list(role?: DeviceRole): Device[];
  online(device: Device): boolean;
  rename(id: string, name: string): boolean;
  remember(id: string, remember: boolean): boolean;
  revoke(id: string): Device | undefined;
  revokeAll(role?: DeviceRole): Device[];
  prune(): Device[];
}

const hash = (token: string) => createHash('sha256').update(token).digest('hex');
const newToken = () => randomBytes(24).toString('hex');
const newId = () => randomBytes(9).toString('base64url');

function screenState(): ScreenState {
  return {
    capabilities: UNKNOWN_RECEIVER,
    television: false,
    learned: {},
    failures: new Map(),
    report: null,
    reportedAt: 0,
    quality: 'auto',
    controller: createQualityController(),
    throughput: createThroughputEstimator(),
    linkBitsPerSecond: 0,
    audioWanted: false,
    streams: 0,
    connection: 'none',
    current: null,
    lastError: '',
    fallbacks: 0,
    cacheHits: 0,
    cacheMisses: 0,
    probedAt: 0,
  };
}

/** A device name typed by a person: printable, collapsed whitespace, at most 40 characters. */
export function deviceName(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what this removes.
  const printable = value.replace(/[\u0000-\u001f\u007f<>]/g, '');
  const name = printable.replace(/\s+/g, ' ').trim();
  return name.length <= 40 ? name : null;
}

export function createDeviceRegistry({ store, now = Date.now }: { store: RelayStore; now?: () => number }): DeviceRegistry {
  const pending = new Map<string, { code: string; expires: number; tokenHash: string }>();
  const devices = new Map<string, Device>();
  const byToken = new Map<string, string>();
  let counter = { phone: 0, screen: 0 };

  function persist(): void {
    const state = store.read();
    state.devices = [...devices.values()]
      .filter(device => device.role === 'screen' && device.remembered && device.expiresAt > now())
      .map(
        (device): StoredDevice => ({
          id: device.id,
          role: 'screen',
          number: device.number,
          name: device.name,
          tokenHash: device.tokenHash,
          createdAt: device.createdAt,
          expiresAt: device.expiresAt,
        }),
      );
    store.write(state);
  }

  // Remembered screens come back after a relay restart (offline until they reconnect).
  for (const stored of store.read().devices) {
    if (stored.expiresAt <= now()) continue;
    devices.set(stored.id, {
      ...stored,
      lastSeen: 0,
      remembered: true,
      browser: '',
      screen: screenState(),
    });
    byToken.set(stored.tokenHash, stored.id);
    counter = { ...counter, screen: Math.max(counter.screen, stored.number) };
  }

  function add(role: DeviceRole, tokenHash: string, lifetime: number, remembered: boolean, browser = ''): Device {
    counter = { ...counter, [role]: counter[role] + 1 };
    const device: Device = {
      id: newId(),
      role,
      number: counter[role],
      name: '',
      tokenHash,
      createdAt: now(),
      lastSeen: now(),
      expiresAt: now() + lifetime,
      remembered,
      browser,
      ...(role === 'screen' && { screen: screenState() }),
    };
    devices.set(device.id, device);
    byToken.set(tokenHash, device.id);
    // Bounded: the least recently seen device of the same role makes room.
    const limit = role === 'phone' ? MAX_PHONES : MAX_SCREENS;
    const same = [...devices.values()].filter(item => item.role === role);
    if (same.length > limit) {
      const oldest = same.filter(item => item !== device).sort((a, b) => a.lastSeen - b.lastSeen)[0];
      if (oldest) remove(oldest);
    }
    return device;
  }

  function remove(device: Device): void {
    devices.delete(device.id);
    byToken.delete(device.tokenHash);
    if (device.remembered) persist();
  }

  function prunePending(): void {
    for (const [key, entry] of pending) if (entry.expires <= now()) pending.delete(key);
  }

  return {
    requestScreen(token) {
      prunePending();
      const prior = token ? pending.get(hash(token)) : undefined;
      if (token && prior) return { token, code: prior.code };
      const codes = new Set([...pending.values()].map(entry => entry.code));
      let code: string;
      do code = String(randomInt(100000, 1000000));
      while (codes.has(code));
      const next = newToken();
      const tokenHash = hash(next);
      pending.set(tokenHash, { code, expires: now() + PAIR_FOR, tokenHash });
      if (pending.size > MAX_PENDING) {
        const oldest = pending.keys().next();
        if (!oldest.done) pending.delete(oldest.value);
      }
      return { token: next, code };
    },
    pendingCode(token) {
      prunePending();
      return token ? pending.get(hash(token))?.code : undefined;
    },
    approveScreen(code, { remember = false } = {}) {
      if (typeof code !== 'string' || !/^\d{6}$/.test(code)) return null;
      prunePending();
      for (const [key, entry] of pending) {
        if (entry.code !== code) continue;
        pending.delete(key);
        const device = add('screen', entry.tokenHash, remember ? REMEMBERED_SESSION : SCREEN_SESSION, remember);
        if (remember) persist();
        return device;
      }
      return null;
    },
    pairPhone(browser = '') {
      const token = newToken();
      return { token, device: add('phone', hash(token), PHONE_SESSION, false, browser) };
    },
    authenticate(token, role, touch = true) {
      if (!token) return undefined;
      const id = byToken.get(hash(token));
      const device = id ? devices.get(id) : undefined;
      if (!device || device.role !== role) return undefined;
      if (device.expiresAt <= now()) {
        remove(device);
        return undefined;
      }
      if (touch) device.lastSeen = now();
      return device;
    },
    get: id => devices.get(id),
    list: role => [...devices.values()].filter(device => !role || device.role === role),
    online(device) {
      return Boolean(device.screen?.streams) || now() - device.lastSeen < ONLINE_FOR;
    },
    rename(id, name) {
      const device = devices.get(id);
      const clean = deviceName(name);
      if (!device || clean === null) return false;
      device.name = clean;
      if (device.remembered) persist();
      return true;
    },
    remember(id, value) {
      const device = devices.get(id);
      if (device?.role !== 'screen') return false;
      device.remembered = value;
      device.expiresAt = device.createdAt + (value ? REMEMBERED_SESSION : SCREEN_SESSION);
      if (device.expiresAt <= now()) device.expiresAt = now() + SCREEN_SESSION;
      persist();
      return true;
    },
    revoke(id) {
      const device = devices.get(id);
      if (device) remove(device);
      return device;
    },
    revokeAll(role) {
      const removed = [...devices.values()].filter(device => !role || device.role === role);
      for (const device of removed) {
        devices.delete(device.id);
        byToken.delete(device.tokenHash);
      }
      if (!role || role === 'screen') pending.clear();
      persist();
      return removed;
    },
    prune() {
      prunePending();
      const expired = [...devices.values()].filter(device => device.expiresAt <= now());
      for (const device of expired) remove(device);
      return expired;
    },
  };
}
