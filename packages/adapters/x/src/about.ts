/**
 * "About this account" on X: the country or region X places an account in, whether X trusts that location, and
 * how the account connects. Read on demand with `AboutAccountQuery`, one account at a time, and kept two weeks.
 *
 * X serves this panel one profile at a time and limits how often it may be asked, so lookups go through a small
 * paced queue that never spends X's whole allowance:
 * - urgent requests (a profile card the user opened, the author of the video) jump ahead and may use the last few
 *   requests X allows; replies on screen stop short of them, and keep to a budget when X does not say;
 * - when X rate limits anyway, lookups wait until X's window resets (or back off), then resume on their own;
 * - answers are saved (see {@link AboutStore}), so an account is asked about once per two weeks, not per page.
 */
import { boundedText, counter, isHandle } from '@scrollkit/protocol';
import type { XClient } from './client';
import { isXRequestError } from './client';
import { at, objects } from './json';
import { ABOUT_OPERATION } from './operations';

export interface AccountAbout {
  /** Country or region X places the account in, in English as X sends it ('' when X does not say). */
  basedIn: string;
  /** ISO 3166 region code of `basedIn` when it names a country; undefined for wider regions. */
  region: string | undefined;
  /** False when X notes the location may be inaccurate (VPN, proxy); undefined when not stated. */
  accurate: boolean | undefined;
  /** "Connected via": app store or platform ('' when unknown). */
  source: string;
  /** Account creation date as sent by X ('' when unknown). */
  joined: string;
  /** Number of username changes, when X reports it. */
  usernameChanges: number | undefined;
}

let regionCodes: Map<string, string> | undefined;

/**
 * ISO region code of an English country name, from the platform's own region names (no table is shipped).
 * Returns undefined for continents and wider regions ("North America", "West Asia").
 */
export function regionCode(name: string): string | undefined {
  const key = name.trim().toLowerCase();
  if (!key) return undefined;
  if (!regionCodes) {
    regionCodes = new Map();
    try {
      const names = new Intl.DisplayNames('en', { type: 'region', fallback: 'none' });
      for (let first = 65; first <= 90; first++) {
        for (let second = 65; second <= 90; second++) {
          const code = String.fromCharCode(first, second);
          const english = names.of(code);
          // Legacy codes (FX, DD, CS…) share names with current ones: only canonical codes are kept.
          if (!english || english === code || Intl.getCanonicalLocales(`und-${code}`)[0] !== `und-${code}`) continue;
          regionCodes.set(english.toLowerCase(), code);
        }
      }
    } catch {
      // Without Intl.DisplayNames, places stay in X's own words.
    }
    // Short forms X and others use for a few countries.
    for (const [alias, code] of [
      ['united states of america', 'US'],
      ['usa', 'US'],
      ['uk', 'GB'],
      ['russian federation', 'RU'],
      ['south korea', 'KR'],
      ['korea', 'KR'],
      ['czech republic', 'CZ'],
      ['turkey', 'TR'],
      ['türkiye', 'TR'],
      ['ivory coast', 'CI'],
      ["cote d'ivoire", 'CI'],
      ['palestine', 'PS'],
      ['hong kong', 'HK'],
      ['macau', 'MO'],
      ['vatican city', 'VA'],
      ['congo', 'CG'],
      ['democratic republic of the congo', 'CD'],
      ['myanmar', 'MM'],
      ['burma', 'MM'],
    ] as const) {
      if (!regionCodes.has(alias)) regionCodes.set(alias, code);
    }
  }
  return regionCodes.get(key);
}

/** Reads the "About this account" fields of an `AboutAccountQuery` payload; undefined for other payloads. */
export function parseAbout(payload: unknown): AccountAbout | undefined {
  for (const node of objects(at(payload, 'data'))) {
    const profile = node.about_profile;
    if (!profile || typeof profile !== 'object') continue;
    const basedIn = boundedText(at(profile, 'account_based_in'), 80).trim();
    const accurate = at(profile, 'location_accurate');
    const changes = at(profile, 'username_changes', 'count');
    return {
      basedIn,
      region: regionCode(basedIn),
      accurate: typeof accurate === 'boolean' ? accurate : undefined,
      source: boundedText(at(profile, 'source'), 80).trim(),
      joined: boundedText(at(node, 'core', 'created_at') || at(node, 'legacy', 'created_at'), 80),
      usernameChanges: counter(typeof changes === 'string' && /^\d{1,6}$/.test(changes) ? Number(changes) : changes),
    };
  }
  return undefined;
}

export interface AboutSource {
  /** The cached answer: the details, null when X has none, undefined when not known yet. */
  peek(handle: string): AccountAbout | null | undefined;
  /**
   * Looks an account up (once, then from the cache). `urgent` requests go first and may use the last requests X
   * allows. While X limits the lookups they wait, then run on their own. Resolves null when X has no details, or
   * when the lookup is dropped (the queue is full, or X keeps failing).
   */
  load(handle: string, options?: { urgent?: boolean }): Promise<AccountAbout | null>;
}

/** One saved answer: the details (null when X has none) and when they were read (ms since the epoch). */
export interface StoredAbout {
  about: AccountAbout | null;
  at: number;
}

/** Keeps answers between pages, so an account is only asked about again after a while. */
export interface AboutStore {
  read(): Promise<unknown>;
  write(entries: Record<string, StoredAbout>): Promise<void> | void;
}

export interface AboutSourceOptions {
  /** Minimum time between two requests. */
  interval?: number;
  /** Lookups not asked by the user (replies on screen) allowed per {@link BUDGET_WINDOW_MS}, when X does not say. */
  budget?: number;
  /** Requests X allows that are kept for urgent lookups (profile cards, the post's author). */
  reserve?: number;
  /** Longest queue of non-urgent lookups; older ones are dropped first. */
  queue?: number;
  store?: AboutStore | undefined;
  now?: () => number;
  wait?: (milliseconds: number) => Promise<void>;
}

const CACHE_LIMIT = 2000;
/** Saved details stay valid two weeks; "X has none" for a day. */
const KEEP_MS = 14 * 86_400_000;
const KEEP_EMPTY_MS = 86_400_000;
const BUDGET_WINDOW_MS = 15 * 60_000;
/** First pause after a rate limit X gave no reset time for; doubles up to {@link MAX_BACKOFF_MS}. */
const FIRST_BACKOFF_MS = 60_000;
const MAX_BACKOFF_MS = 15 * 60_000;
/** Pause when X refuses the query (signed out, or a query id X no longer knows). */
const REFUSED_MS = 5 * 60_000;
const FAILED_MS = 10_000;
const ATTEMPTS = 3;
const SAVE_DELAY_MS = 2000;

/** Reads one saved entry, dropping anything malformed or too old. */
function storedEntry(value: unknown, now: number): StoredAbout | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const { about, at: time } = value as { about?: unknown; at?: unknown };
  if (typeof time !== 'number' || !Number.isFinite(time) || time > now + 60_000) return undefined;
  if (about === null) return now - time < KEEP_EMPTY_MS ? { about: null, at: time } : undefined;
  if (!about || typeof about !== 'object' || now - time >= KEEP_MS) return undefined;
  const item = about as Record<string, unknown>;
  const basedIn = boundedText(item.basedIn, 80).trim();
  return {
    at: time,
    about: {
      basedIn,
      region: regionCode(basedIn),
      accurate: typeof item.accurate === 'boolean' ? item.accurate : undefined,
      source: boundedText(item.source, 80).trim(),
      joined: boundedText(item.joined, 80),
      usernameChanges: counter(item.usernameChanges),
    },
  };
}

interface Job {
  key: string;
  handle: string;
  urgent: boolean;
  attempts: number;
  settle: (value: AccountAbout | null) => void;
}

export function createAboutSource(
  client: Pick<XClient, 'read'> & Partial<Pick<XClient, 'rate'>>,
  { interval = 500, budget = 40, reserve = 4, queue: queueLimit = 24, store, now = Date.now, wait }: AboutSourceOptions = {},
): AboutSource {
  const cache = new Map<string, StoredAbout>();
  const pending = new Map<string, Promise<AccountAbout | null>>();
  const queue: Job[] = [];
  /** Times of the recent lookups nobody asked for, to keep within {@link budget}. */
  const background: number[] = [];
  let blockedUntil = 0;
  let backoff = FIRST_BACKOFF_MS;
  let lastRequest = 0;
  let running = false;
  let wake: (() => void) | undefined;
  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  const sleep = wait ?? ((milliseconds: number) => new Promise<void>(resolve => setTimeout(resolve, milliseconds)));

  const fresh = (entry: StoredAbout | undefined) =>
    entry && now() - entry.at < (entry.about ? KEEP_MS : KEEP_EMPTY_MS) ? entry : undefined;

  const remember = (key: string, entry: StoredAbout) => {
    cache.delete(key);
    cache.set(key, entry);
    if (cache.size > CACHE_LIMIT) {
      const oldest = cache.keys().next();
      if (!oldest.done) cache.delete(oldest.value);
    }
  };

  const save = () => {
    if (!store || saveTimer) return;
    saveTimer = setTimeout(() => {
      saveTimer = undefined;
      void Promise.resolve(store.write(Object.fromEntries(cache))).catch(() => {});
    }, SAVE_DELAY_MS);
  };

  const ready = (async () => {
    if (!store) return;
    try {
      const saved = await store.read();
      if (!saved || typeof saved !== 'object') return;
      const entries = Object.entries(saved as Record<string, unknown>)
        .slice(-CACHE_LIMIT)
        .flatMap(([key, value]) => {
          const entry = isHandle(key) ? storedEntry(value, now()) : undefined;
          return entry ? [[key.toLowerCase(), entry] as const] : [];
        })
        .sort((a, b) => a[1].at - b[1].at);
      for (const [key, entry] of entries) if (!cache.has(key)) remember(key, entry);
    } catch {
      // A store that cannot be read only costs a few lookups.
    }
  })();

  /** How long the next job must wait before X may be asked (0 when it can go now). */
  function delay(job: Job): number {
    const time = now();
    let until = Math.max(blockedUntil, lastRequest + interval);
    const window = client.rate?.(ABOUT_OPERATION);
    if (window && window.remaining <= (job.urgent ? 0 : reserve)) until = Math.max(until, window.resetAt);
    if (!job.urgent && !window) {
      while (background.length && (background[0] ?? 0) <= time - BUDGET_WINDOW_MS) background.shift();
      if (background.length >= budget) until = Math.max(until, (background[0] ?? time) + BUDGET_WINDOW_MS);
    }
    return Math.max(0, until - time);
  }

  /** Waits, but wakes up early when an urgent lookup arrives. */
  function pause(milliseconds: number): Promise<void> {
    return Promise.race([sleep(milliseconds), new Promise<void>(resolve => (wake = resolve))]).finally(() => {
      wake = undefined;
    });
  }

  async function drain(): Promise<void> {
    if (running) return;
    running = true;
    try {
      await ready;
      while (queue.length) {
        const job = queue[0] as Job;
        const waiting = delay(job);
        if (waiting > 0) {
          await pause(waiting);
          continue;
        }
        queue.shift();
        lastRequest = now();
        if (!job.urgent) background.push(lastRequest);
        try {
          const about = parseAbout(await client.read(ABOUT_OPERATION, { screenName: job.handle })) ?? null;
          backoff = FIRST_BACKOFF_MS;
          remember(job.key, { about, at: now() });
          save();
          job.settle(about);
        } catch (error) {
          const code = isXRequestError(error) ? error.code : 'server';
          if (code === 'limited') {
            // Wait for X's window to reset (or back off when X does not say), then carry on from this account.
            blockedUntil = Math.max(blockedUntil, (isXRequestError(error) ? error.retryAt : undefined) ?? now() + backoff);
            backoff = Math.min(backoff * 2, MAX_BACKOFF_MS);
          } else {
            blockedUntil = Math.max(blockedUntil, now() + (code === 'server' ? FAILED_MS : REFUSED_MS));
          }
          if (++job.attempts < ATTEMPTS) queue.unshift(job);
          else job.settle(null);
        }
      }
    } finally {
      running = false;
    }
  }

  return {
    peek(handle) {
      return fresh(cache.get(handle.toLowerCase()))?.about;
    },
    load(handle, { urgent = false } = {}) {
      if (!isHandle(handle)) return Promise.resolve(null);
      const key = handle.toLowerCase();
      const current = pending.get(key);
      if (current) {
        if (urgent) {
          // Already queued: move it to the front.
          const index = queue.findIndex(job => job.key === key);
          const [job] = index > 0 ? queue.splice(index, 1) : [];
          if (job) queue.unshift({ ...job, urgent: true });
          wake?.();
        }
        return current;
      }
      const lookup = async (): Promise<AccountAbout | null> => {
        await ready;
        const known = fresh(cache.get(key));
        if (known) return known.about;
        return new Promise(resolve => {
          const job: Job = { key, handle, urgent, attempts: 0, settle: resolve };
          if (urgent) {
            queue.unshift(job);
            wake?.();
          } else queue.push(job);
          // Drop the oldest requests that are not urgent: the reader has scrolled past them.
          while (queue.filter(item => !item.urgent).length > queueLimit) {
            queue
              .splice(
                queue.findIndex(item => !item.urgent),
                1,
              )[0]
              ?.settle(null);
          }
          void drain();
        });
      };
      const promise = lookup().finally(() => pending.delete(key));
      pending.set(key, promise);
      return promise;
    },
  };
}
