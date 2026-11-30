/**
 * Bounded history of watched videos, used to skip clips already seen in new sessions.
 *
 * Entries are `[alias, timestamp]` pairs, kept 14 days, at most 1600, under one key per X account.
 * They are written to two places:
 * - x.com localStorage `scrollkit:watched[:<account>]` (synchronous, survives extension reloads),
 * - extension storage `history:watched[:<account>]` (survives site data clearing).
 */
import type { ExtensionStorage, StorageChangeListener } from './area';
import { readSetting, type SettingName, saveSetting } from './settings';

export const HISTORY_RETENTION_MS = 14 * 24 * 60 * 60 * 1000;
export const HISTORY_LIMIT = 1600;

export type HistoryEntry = [alias: string, time: number];

export interface WatchHistory {
  /** Aliases watched during the retention window for the current account. */
  snapshot(): Set<string>;
  /** Records a clip (all its aliases) as watched now. */
  mark(clip: unknown): void;
  /** Stops listening to extension storage changes. */
  dispose(): void;
}

export interface WatchHistoryOptions {
  /** Aliases identifying the same video (media key, canonical CDN path…). */
  identities?: (clip: unknown) => string[];
  /** Current X account id, when known. */
  account?: () => string | undefined;
  load?: (key: SettingName) => string;
  save?: (key: SettingName, value: string) => void;
  now?: () => number;
  storage?: ExtensionStorage | undefined;
}

const defaultIdentities = (clip: unknown): string[] => {
  const key = clip && typeof clip === 'object' && 'key' in clip ? clip.key : undefined;
  return typeof key === 'string' && key.length <= 500 ? [key] : [];
};

export function createWatchHistory({
  identities = defaultIdentities,
  account = () => undefined,
  load = key => readSetting(key, '[]'),
  save = saveSetting,
  now = Date.now,
  storage,
}: WatchHistoryOptions = {}): WatchHistory {
  const memory = new Map<string, HistoryEntry[]>();
  const saved = new Map<string, HistoryEntry[]>();
  const namespace = (key: string) => `history:${key}`;
  let activeKey: string | undefined;

  const storageKey = (): SettingName => {
    const id = account();
    return id ? `watched:${id}` : 'watched';
  };

  function validEntries(values: unknown): HistoryEntry[] {
    if (!Array.isArray(values)) return [];
    const cutoff = now() - HISTORY_RETENTION_MS;
    return values
      .filter(
        (value): value is HistoryEntry =>
          Array.isArray(value) &&
          typeof value[0] === 'string' &&
          value[0].length <= 500 &&
          Number.isFinite(value[1]) &&
          value[1] >= cutoff,
      )
      .slice(-HISTORY_LIMIT);
  }

  function useKey(key: string): void {
    if (activeKey === key) return;
    activeKey = key;
    storage?.local
      .get(namespace(key))
      .then(result => saved.set(key, validEntries(result[namespace(key)])))
      .catch(() => {});
  }

  const onChanged: StorageChangeListener = (changes, area) => {
    const key = activeKey && namespace(activeKey);
    const change = key ? changes[key] : undefined;
    if (area === 'local' && activeKey && change) saved.set(activeKey, validEntries(change.newValue));
  };
  storage?.onChanged.addListener(onChanged);
  useKey(storageKey());

  function storedEntries(key: SettingName): HistoryEntry[] {
    try {
      return validEntries(JSON.parse(load(key)));
    } catch {
      return [];
    }
  }

  function recent(key: SettingName): Map<string, number> {
    const cutoff = now() - HISTORY_RETENTION_MS;
    const merged = new Map<string, number>();
    for (const [alias, time] of [...storedEntries(key), ...(saved.get(key) ?? []), ...(memory.get(key) ?? [])]) {
      if (time >= cutoff && time > (merged.get(alias) ?? 0)) {
        merged.delete(alias);
        merged.set(alias, time);
      }
    }
    return merged;
  }

  return {
    snapshot() {
      const key = storageKey();
      useKey(key);
      return new Set(recent(key).keys());
    },
    mark(clip) {
      const aliases = identities(clip);
      if (!aliases.length) return;
      const key = storageKey();
      useKey(key);
      const watched = recent(key);
      for (const alias of aliases) {
        watched.delete(alias);
        watched.set(alias, now());
      }
      const entries: HistoryEntry[] = [...watched].slice(-HISTORY_LIMIT);
      memory.set(key, entries);
      storage?.local.set({ [namespace(key)]: entries }).catch(() => {});
      try {
        save(key, JSON.stringify(entries));
      } catch {
        // Keep the in-tab copy when localStorage rejects the write.
      }
    },
    dispose() {
      storage?.onChanged.removeListener(onChanged);
    },
  };
}
