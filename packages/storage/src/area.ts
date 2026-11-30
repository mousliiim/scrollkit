/**
 * The subset of `chrome.storage.StorageArea` used by ScrollKit, so packages do not depend on extension globals
 * and tests can provide an in-memory implementation.
 */
export interface StorageArea {
  get(keys: string | string[]): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(keys: string | string[]): Promise<void>;
}

export interface StorageChange {
  oldValue?: unknown;
  newValue?: unknown;
}

export type StorageChangeListener = (changes: Record<string, StorageChange>, areaName: string) => void;

/** The subset of `chrome.storage` used by ScrollKit. */
export interface ExtensionStorage {
  local: StorageArea;
  onChanged: {
    addListener(listener: StorageChangeListener): void;
    removeListener(listener: StorageChangeListener): void;
  };
}

/** An in-memory {@link ExtensionStorage} for tests and for contexts without extension storage. */
export function createMemoryStorage(initial: Record<string, unknown> = {}): ExtensionStorage {
  const values = new Map(Object.entries(initial));
  const listeners = new Set<StorageChangeListener>();
  const pick = (keys: string | string[]) =>
    Object.fromEntries((Array.isArray(keys) ? keys : [keys]).flatMap(key => (values.has(key) ? [[key, values.get(key)]] : [])));
  const notify = (changes: Record<string, StorageChange>) => {
    for (const listener of listeners) listener(changes, 'local');
  };
  return {
    local: {
      async get(keys) {
        return pick(keys);
      },
      async set(items) {
        const changes: Record<string, StorageChange> = {};
        for (const [key, newValue] of Object.entries(items)) {
          changes[key] = { oldValue: values.get(key), newValue };
          values.set(key, newValue);
        }
        notify(changes);
      },
      async remove(keys) {
        const changes: Record<string, StorageChange> = {};
        for (const key of Array.isArray(keys) ? keys : [keys]) {
          if (!values.has(key)) continue;
          changes[key] = { oldValue: values.get(key) };
          values.delete(key);
        }
        notify(changes);
      },
    },
    onChanged: {
      addListener: listener => listeners.add(listener),
      removeListener: listener => listeners.delete(listener),
    },
  };
}
