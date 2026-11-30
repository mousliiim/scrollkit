/**
 * Minimal promise-based key/value store on IndexedDB.
 *
 * Preferences and the watch history stay in `chrome.storage`/localStorage, which fit their size.
 * This store is the boundary for future large local data (captures, notes, collections) so those
 * features do not reach for IndexedDB directly. It has no dependency and works in extension pages,
 * content scripts (x.com origin) and the remote web apps.
 */
export interface KeyValueStore<T> {
  get(key: string): Promise<T | undefined>;
  set(key: string, value: T): Promise<void>;
  delete(key: string): Promise<void>;
  keys(): Promise<string[]>;
  close(): void;
}

export interface IndexedDbStoreOptions {
  /** Database name. Prefix it with `scrollkit-` to avoid collisions with the host page. */
  database: string;
  store: string;
  version?: number;
  factory?: IDBFactory;
}

const promised = <T>(request: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    request.addEventListener('success', () => resolve(request.result));
    request.addEventListener('error', () => reject(request.error ?? new Error('IndexedDB request failed')));
  });

export async function openKeyValueStore<T>({
  database,
  store,
  version = 1,
  factory = globalThis.indexedDB,
}: IndexedDbStoreOptions): Promise<KeyValueStore<T>> {
  const request = factory.open(database, version);
  request.addEventListener('upgradeneeded', () => {
    if (!request.result.objectStoreNames.contains(store)) request.result.createObjectStore(store);
  });
  const db = await promised(request);

  const run = <R>(mode: IDBTransactionMode, operation: (objects: IDBObjectStore) => IDBRequest<R>) =>
    promised(operation(db.transaction(store, mode).objectStore(store)));

  return {
    // IndexedDB returns structured clones typed as `any`; values were written by `set` with type T.
    get: key => run('readonly', objects => objects.get(key) as IDBRequest<T | undefined>),
    set: async (key, value) => {
      await run('readwrite', objects => objects.put(value, key));
    },
    delete: async key => {
      await run('readwrite', objects => objects.delete(key));
    },
    keys: async () => (await run('readonly', objects => objects.getAllKeys())).map(String),
    close: () => db.close(),
  };
}
