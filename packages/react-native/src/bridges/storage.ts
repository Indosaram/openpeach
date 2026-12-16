/**
 * @openpeach/react-native — Storage Bridges
 *
 * Implements clean-room Web & Bun bridges for:
 *   - `@react-native-async-storage/async-storage`
 *   - `expo-secure-store`
 *
 * Backends:
 *   - Browser (`packages/web`): IndexedDB (`openpeach-storage-bridges`) with
 *     automatic fallback to `localStorage` using isolated namespace prefixes.
 *   - Bun host / tests: Isolated in-memory maps with optional temp-file JSON
 *     persistence (`persistPath`) for deterministic cross-reload simulation.
 */

export type StorageNamespace = 'asyncStorage' | 'secureStore';

export type StorageBackendMode = 'auto' | 'memory' | 'localStorage' | 'indexedDB';

export interface StorageBridgeConfig {
  /** Backend selection mode. Defaults to `'auto'` (IndexedDB -> localStorage -> memory). */
  mode?: StorageBackendMode;
  /** Optional file path for Bun JSON persistence across simulated reloads. */
  persistPath?: string;
  /** Optional IndexedDB database name override. */
  dbName?: string;
  /** Optional localStorage prefix override. */
  prefix?: string;
}

export interface ResetStorageOptions {
  /** When true, preserves the configured `persistPath` after clearing stored entries. */
  keepConfig?: boolean;
}

export type AsyncStorageCallback<T = void> = (
  error?: Error | null,
  result?: T
) => void;

export type AsyncStorageMultiCallback<T = void> = (
  errors?: readonly (Error | null)[] | null,
  result?: T
) => void;

export interface AsyncStorageStatic {
  getItem(key: string, callback?: AsyncStorageCallback<string | null>): Promise<string | null>;
  setItem(key: string, value: string, callback?: AsyncStorageCallback): Promise<void>;
  removeItem(key: string, callback?: AsyncStorageCallback): Promise<void>;
  mergeItem(key: string, value: string, callback?: AsyncStorageCallback): Promise<void>;
  multiGet(
    keys: readonly string[],
    callback?: AsyncStorageMultiCallback<readonly [string, string | null][]>
  ): Promise<readonly [string, string | null][]>;
  multiSet(
    keyValuePairs: readonly [string, string][],
    callback?: AsyncStorageMultiCallback
  ): Promise<void>;
  multiRemove(keys: readonly string[], callback?: AsyncStorageMultiCallback): Promise<void>;
  multiMerge(
    keyValuePairs: readonly [string, string][],
    callback?: AsyncStorageMultiCallback
  ): Promise<void>;
  getAllKeys(callback?: AsyncStorageCallback<readonly string[]>): Promise<readonly string[]>;
  clear(callback?: AsyncStorageCallback): Promise<void>;
}

export interface SecureStoreOptions {
  keychainService?: string;
  keychainAccessible?: number;
  requireAuthentication?: boolean;
  authenticationPrompt?: string;
}

export interface SecureStoreStatic {
  isAvailableAsync(): Promise<boolean>;
  getItemAsync(key: string, options?: SecureStoreOptions): Promise<string | null>;
  setItemAsync(key: string, value: string, options?: SecureStoreOptions): Promise<void>;
  deleteItemAsync(key: string, options?: SecureStoreOptions): Promise<void>;
}

export const SECURE_STORE_INVALID_KEY_MESSAGE =
  'Invalid key provided to SecureStore. Keys must not be empty and contain only alphanumeric characters, ".", "-", and "_".';

const SECURE_STORE_KEY_REGEX = /^[A-Za-z0-9._-]+$/;
const DEFAULT_DB_NAME = 'openpeach-storage-bridges';
const DEFAULT_PREFIX = 'openpeach';

export class SecureStoreInvalidKeyError extends Error {
  readonly code = 'ERR_SECURE_STORE_INVALID_KEY';

  constructor(message: string = SECURE_STORE_INVALID_KEY_MESSAGE) {
    super(message);
    this.name = 'SecureStoreInvalidKeyError';
  }
}

export function validateSecureStoreKey(key: unknown): asserts key is string {
  if (typeof key !== 'string' || key.length === 0 || !SECURE_STORE_KEY_REGEX.test(key)) {
    throw new SecureStoreInvalidKeyError(SECURE_STORE_INVALID_KEY_MESSAGE);
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function deepMergeObjects(
  target: Record<string, unknown>,
  source: Record<string, unknown>
): Record<string, unknown> {
  const result: Record<string, unknown> = { ...target };
  for (const [key, value] of Object.entries(source)) {
    const existing = result[key];
    if (isPlainObject(existing) && isPlainObject(value)) {
      result[key] = deepMergeObjects(existing, value);
    } else {
      result[key] = value;
    }
  }
  return result;
}

interface PersistedStorageSnapshot {
  asyncStorage: Record<string, string>;
  secureStore: Record<string, string>;
}

interface StorageDriver {
  get(ns: StorageNamespace, key: string): Promise<string | null>;
  set(ns: StorageNamespace, key: string, value: string): Promise<void>;
  remove(ns: StorageNamespace, key: string): Promise<void>;
  keys(ns: StorageNamespace): Promise<string[]>;
  clear(ns: StorageNamespace): Promise<void>;
  clearAll(): Promise<void>;
  reload(): Promise<void>;
}

// ============================================================================
// Bun In-Memory + Optional Temp-File Persistence Driver
// ============================================================================

class MemoryFileDriver implements StorageDriver {
  private stores: Record<StorageNamespace, Map<string, string>> = {
    asyncStorage: new Map(),
    secureStore: new Map(),
  };
  private hydrated = false;
  private persistPath?: string;

  constructor(persistPath?: string) {
    this.persistPath = persistPath;
  }

  setPersistPath(persistPath?: string): void {
    this.persistPath = persistPath;
    this.hydrated = false;
  }

  private async ensureHydrated(): Promise<void> {
    if (this.hydrated) return;
    this.hydrated = true;
    if (!this.persistPath) return;

    try {
      const bunRuntime = (globalThis as { Bun?: typeof Bun }).Bun;
      if (bunRuntime) {
        const file = bunRuntime.file(this.persistPath);
        if (await file.exists()) {
          const raw = await file.text();
          if (raw.trim().length > 0) {
            const parsed = JSON.parse(raw) as Partial<PersistedStorageSnapshot>;
            this.stores.asyncStorage = new Map(Object.entries(parsed.asyncStorage ?? {}));
            this.stores.secureStore = new Map(Object.entries(parsed.secureStore ?? {}));
          }
        }
      }
    } catch {
      // Ignore missing/unreadable snapshot and start clean
    }
  }

  private async flush(): Promise<void> {
    if (!this.persistPath) return;
    const bunRuntime = (globalThis as { Bun?: typeof Bun }).Bun;
    if (!bunRuntime) return;

    const snapshot: PersistedStorageSnapshot = {
      asyncStorage: Object.fromEntries(this.stores.asyncStorage.entries()),
      secureStore: Object.fromEntries(this.stores.secureStore.entries()),
    };
    await bunRuntime.write(this.persistPath, JSON.stringify(snapshot, null, 2));
  }

  async get(ns: StorageNamespace, key: string): Promise<string | null> {
    await this.ensureHydrated();
    const val = this.stores[ns].get(key);
    return val === undefined ? null : val;
  }

  async set(ns: StorageNamespace, key: string, value: string): Promise<void> {
    await this.ensureHydrated();
    this.stores[ns].set(key, value);
    await this.flush();
  }

  async remove(ns: StorageNamespace, key: string): Promise<void> {
    await this.ensureHydrated();
    this.stores[ns].delete(key);
    await this.flush();
  }

  async keys(ns: StorageNamespace): Promise<string[]> {
    await this.ensureHydrated();
    return Array.from(this.stores[ns].keys());
  }

  async clear(ns: StorageNamespace): Promise<void> {
    await this.ensureHydrated();
    this.stores[ns].clear();
    await this.flush();
  }

  async clearAll(): Promise<void> {
    this.stores.asyncStorage.clear();
    this.stores.secureStore.clear();
    this.hydrated = true;
    if (this.persistPath) {
      await this.flush();
    }
  }

  async reload(): Promise<void> {
    this.stores.asyncStorage.clear();
    this.stores.secureStore.clear();
    this.hydrated = false;
    await this.ensureHydrated();
  }
}

// ============================================================================
// Browser localStorage Driver
// ============================================================================

class LocalStorageDriver implements StorageDriver {
  private readonly prefix: string;

  constructor(prefix: string = DEFAULT_PREFIX) {
    this.prefix = prefix;
  }

  private nsPrefix(ns: StorageNamespace): string {
    return `${this.prefix}:${ns}:`;
  }

  private getStorage(): Storage | null {
    try {
      const s = (globalThis as { localStorage?: Storage }).localStorage;
      return s ?? null;
    } catch {
      return null;
    }
  }

  async get(ns: StorageNamespace, key: string): Promise<string | null> {
    const s = this.getStorage();
    if (!s) return null;
    return s.getItem(this.nsPrefix(ns) + key);
  }

  async set(ns: StorageNamespace, key: string, value: string): Promise<void> {
    const s = this.getStorage();
    if (!s) return;
    s.setItem(this.nsPrefix(ns) + key, value);
  }

  async remove(ns: StorageNamespace, key: string): Promise<void> {
    const s = this.getStorage();
    if (!s) return;
    s.removeItem(this.nsPrefix(ns) + key);
  }

  async keys(ns: StorageNamespace): Promise<string[]> {
    const s = this.getStorage();
    if (!s) return [];
    const p = this.nsPrefix(ns);
    const out: string[] = [];
    for (let i = 0; i < s.length; i++) {
      const k = s.key(i);
      if (k !== null && k.startsWith(p)) {
        out.push(k.slice(p.length));
      }
    }
    return out;
  }

  async clear(ns: StorageNamespace): Promise<void> {
    const s = this.getStorage();
    if (!s) return;
    const p = this.nsPrefix(ns);
    const toRemove: string[] = [];
    for (let i = 0; i < s.length; i++) {
      const k = s.key(i);
      if (k !== null && k.startsWith(p)) {
        toRemove.push(k);
      }
    }
    for (const k of toRemove) {
      s.removeItem(k);
    }
  }

  async clearAll(): Promise<void> {
    await this.clear('asyncStorage');
    await this.clear('secureStore');
  }

  async reload(): Promise<void> {
    // localStorage reads directly on every call
  }
}

// ============================================================================
// Browser IndexedDB Driver (with automatic localStorage fallback)
// ============================================================================

class IndexedDBDriver implements StorageDriver {
  private readonly dbName: string;
  private readonly fallback: LocalStorageDriver;
  private dbPromise: Promise<IDBDatabase | null> | null = null;

  constructor(dbName: string = DEFAULT_DB_NAME, prefix: string = DEFAULT_PREFIX) {
    this.dbName = dbName;
    this.fallback = new LocalStorageDriver(prefix);
  }

  private openDB(): Promise<IDBDatabase | null> {
    if (this.dbPromise) return this.dbPromise;
    const idb = (globalThis as { indexedDB?: IDBFactory }).indexedDB;
    if (!idb) {
      this.dbPromise = Promise.resolve(null);
      return this.dbPromise;
    }

    this.dbPromise = new Promise<IDBDatabase | null>((resolve) => {
      try {
        const req = idb.open(this.dbName, 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains('asyncStorage')) {
            db.createObjectStore('asyncStorage');
          }
          if (!db.objectStoreNames.contains('secureStore')) {
            db.createObjectStore('secureStore');
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
    return this.dbPromise;
  }

  private async runTx<T>(
    ns: StorageNamespace,
    mode: IDBTransactionMode,
    op: (store: IDBObjectStore) => IDBRequest<T>
  ): Promise<{ ok: true; value: T } | { ok: false }> {
    const db = await this.openDB();
    if (!db) return { ok: false };
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(ns, mode);
        const store = tx.objectStore(ns);
        const req = op(store);
        req.onsuccess = () => resolve({ ok: true, value: req.result });
        req.onerror = () => resolve({ ok: false });
      } catch {
        resolve({ ok: false });
      }
    });
  }

  async get(ns: StorageNamespace, key: string): Promise<string | null> {
    const res = await this.runTx<string | undefined>(ns, 'readonly', (s) => s.get(key));
    if (!res.ok) return this.fallback.get(ns, key);
    return res.value === undefined ? null : String(res.value);
  }

  async set(ns: StorageNamespace, key: string, value: string): Promise<void> {
    const res = await this.runTx(ns, 'readwrite', (s) => s.put(value, key));
    if (!res.ok) await this.fallback.set(ns, key, value);
  }

  async remove(ns: StorageNamespace, key: string): Promise<void> {
    const res = await this.runTx(ns, 'readwrite', (s) => s.delete(key));
    if (!res.ok) await this.fallback.remove(ns, key);
  }

  async keys(ns: StorageNamespace): Promise<string[]> {
    const res = await this.runTx<IDBValidKey[]>(ns, 'readonly', (s) => s.getAllKeys());
    if (!res.ok) return this.fallback.keys(ns);
    return res.value.map((k) => String(k));
  }

  async clear(ns: StorageNamespace): Promise<void> {
    const res = await this.runTx(ns, 'readwrite', (s) => s.clear());
    if (!res.ok) await this.fallback.clear(ns);
  }

  async clearAll(): Promise<void> {
    await this.clear('asyncStorage');
    await this.clear('secureStore');
  }

  async reload(): Promise<void> {
    this.dbPromise = null;
  }
}

// ============================================================================
// Driver Resolution & Bridge Factory
// ============================================================================

function resolveDriver(config: StorageBridgeConfig = {}): StorageDriver {
  const mode = config.mode ?? 'auto';
  const prefix = config.prefix ?? DEFAULT_PREFIX;
  const dbName = config.dbName ?? DEFAULT_DB_NAME;

  if (mode === 'memory') {
    return new MemoryFileDriver(config.persistPath);
  }
  if (mode === 'localStorage') {
    return new LocalStorageDriver(prefix);
  }
  if (mode === 'indexedDB') {
    return new IndexedDBDriver(dbName, prefix);
  }

  // Auto mode: explicit persistPath prefers MemoryFileDriver (Bun host / tests)
  if (config.persistPath) {
    return new MemoryFileDriver(config.persistPath);
  }

  const g = globalThis as { indexedDB?: IDBFactory; localStorage?: Storage };
  if (typeof g.indexedDB !== 'undefined') {
    return new IndexedDBDriver(dbName, prefix);
  }
  if (typeof g.localStorage !== 'undefined') {
    return new LocalStorageDriver(prefix);
  }

  return new MemoryFileDriver(config.persistPath);
}

function formatSecureStoreKey(key: string, options?: SecureStoreOptions): string {
  const service = options?.keychainService?.trim();
  return service ? `${service}::${key}` : `default::${key}`;
}

export interface StorageBridgeInstance {
  AsyncStorage: AsyncStorageStatic;
  SecureStore: SecureStoreStatic;
  reload(): Promise<void>;
  reset(): Promise<void>;
}

export function createStorageBridges(config: StorageBridgeConfig = {}): StorageBridgeInstance {
  let driver = resolveDriver(config);

  const asyncStorage: AsyncStorageStatic = {
    async getItem(key: string, callback?: AsyncStorageCallback<string | null>): Promise<string | null> {
      try {
        const value = await driver.get('asyncStorage', String(key));
        callback?.(null, value);
        return value;
      } catch (err) {
        const error = err instanceof Error ? err : new Error(String(err));
        callback?.(error);
        throw error;
      }
    },

    async setItem(key: string, value: string, callback?: AsyncStorageCallback): Promise<void> {
      try {
        if (typeof value !== 'string') {
          throw new TypeError(`AsyncStorage.setItem: value for key "${key}" must be a string`);
        }
        await driver.set('asyncStorage', String(key), value);
        callback?.(null);
      } catch (err) {
        const error = err instanceof Error ? err : new Error(String(err));
        callback?.(error);
        throw error;
      }
    },

    async removeItem(key: string, callback?: AsyncStorageCallback): Promise<void> {
      try {
        await driver.remove('asyncStorage', String(key));
        callback?.(null);
      } catch (err) {
        const error = err instanceof Error ? err : new Error(String(err));
        callback?.(error);
        throw error;
      }
    },

    async mergeItem(key: string, value: string, callback?: AsyncStorageCallback): Promise<void> {
      try {
        const existingRaw = await driver.get('asyncStorage', String(key));
        let nextValue = value;
        if (existingRaw !== null) {
          const existingParsed = JSON.parse(existingRaw) as unknown;
          const incomingParsed = JSON.parse(value) as unknown;
          if (isPlainObject(existingParsed) && isPlainObject(incomingParsed)) {
            nextValue = JSON.stringify(deepMergeObjects(existingParsed, incomingParsed));
          }
        }
        await driver.set('asyncStorage', String(key), nextValue);
        callback?.(null);
      } catch (err) {
        const error = err instanceof Error ? err : new Error(String(err));
        callback?.(error);
        throw error;
      }
    },

    async multiGet(
      keys: readonly string[],
      callback?: AsyncStorageMultiCallback<readonly [string, string | null][]>
    ): Promise<readonly [string, string | null][]> {
      try {
        const results: [string, string | null][] = [];
        for (const key of keys) {
          const k = String(key);
          const v = await driver.get('asyncStorage', k);
          results.push([k, v]);
        }
        callback?.(null, results);
        return results;
      } catch (err) {
        const error = err instanceof Error ? err : new Error(String(err));
        callback?.([error]);
        throw error;
      }
    },

    async multiSet(
      keyValuePairs: readonly [string, string][],
      callback?: AsyncStorageMultiCallback
    ): Promise<void> {
      try {
        for (const [key, value] of keyValuePairs) {
          if (typeof value !== 'string') {
            throw new TypeError(`AsyncStorage.multiSet: value for key "${key}" must be a string`);
          }
          await driver.set('asyncStorage', String(key), value);
        }
        callback?.(null);
      } catch (err) {
        const error = err instanceof Error ? err : new Error(String(err));
        callback?.([error]);
        throw error;
      }
    },

    async multiRemove(
      keys: readonly string[],
      callback?: AsyncStorageMultiCallback
    ): Promise<void> {
      try {
        for (const key of keys) {
          await driver.remove('asyncStorage', String(key));
        }
        callback?.(null);
      } catch (err) {
        const error = err instanceof Error ? err : new Error(String(err));
        callback?.([error]);
        throw error;
      }
    },

    async multiMerge(
      keyValuePairs: readonly [string, string][],
      callback?: AsyncStorageMultiCallback
    ): Promise<void> {
      try {
        for (const [key, value] of keyValuePairs) {
          await asyncStorage.mergeItem(key, value);
        }
        callback?.(null);
      } catch (err) {
        const error = err instanceof Error ? err : new Error(String(err));
        callback?.([error]);
        throw error;
      }
    },

    async getAllKeys(
      callback?: AsyncStorageCallback<readonly string[]>
    ): Promise<readonly string[]> {
      try {
        const keys = await driver.keys('asyncStorage');
        callback?.(null, keys);
        return keys;
      } catch (err) {
        const error = err instanceof Error ? err : new Error(String(err));
        callback?.(error);
        throw error;
      }
    },

    async clear(callback?: AsyncStorageCallback): Promise<void> {
      try {
        await driver.clear('asyncStorage');
        callback?.(null);
      } catch (err) {
        const error = err instanceof Error ? err : new Error(String(err));
        callback?.(error);
        throw error;
      }
    },
  };

  const secureStore: SecureStoreStatic = {
    async isAvailableAsync(): Promise<boolean> {
      return true;
    },

    async getItemAsync(key: string, options?: SecureStoreOptions): Promise<string | null> {
      validateSecureStoreKey(key);
      return driver.get('secureStore', formatSecureStoreKey(key, options));
    },

    async setItemAsync(
      key: string,
      value: string,
      options?: SecureStoreOptions
    ): Promise<void> {
      validateSecureStoreKey(key);
      if (typeof value !== 'string') {
        throw new TypeError(
          `Invalid value provided to SecureStore. Values must be strings; consider JSON-encoding your values if they are serializable.`
        );
      }
      await driver.set('secureStore', formatSecureStoreKey(key, options), value);
    },

    async deleteItemAsync(key: string, options?: SecureStoreOptions): Promise<void> {
      validateSecureStoreKey(key);
      await driver.remove('secureStore', formatSecureStoreKey(key, options));
    },
  };

  return {
    AsyncStorage: asyncStorage,
    SecureStore: secureStore,
    async reload(): Promise<void> {
      await driver.reload();
    },
    async reset(): Promise<void> {
      await driver.clearAll();
      driver = resolveDriver(config);
    },
  };
}

// ============================================================================
// Default Singleton Bridge Instance
// ============================================================================

let activeConfig: StorageBridgeConfig = {};
let activeInstance: StorageBridgeInstance = createStorageBridges(activeConfig);

export async function configureStorageBridges(config: StorageBridgeConfig): Promise<void> {
  activeConfig = { ...config };
  activeInstance = createStorageBridges(activeConfig);
}

export async function reloadStorageBridges(): Promise<void> {
  await activeInstance.reload();
}

export async function resetStorageBridges(options: ResetStorageOptions = {}): Promise<void> {
  await activeInstance.reset();
  if (!options.keepConfig) {
    activeConfig = {};
    activeInstance = createStorageBridges(activeConfig);
  }
}

// ============================================================================
// `@react-native-async-storage/async-storage` Exports (Named + Default)
// ============================================================================

export function getItem(
  key: string,
  callback?: AsyncStorageCallback<string | null>
): Promise<string | null> {
  return activeInstance.AsyncStorage.getItem(key, callback);
}

export function setItem(
  key: string,
  value: string,
  callback?: AsyncStorageCallback
): Promise<void> {
  return activeInstance.AsyncStorage.setItem(key, value, callback);
}

export function removeItem(key: string, callback?: AsyncStorageCallback): Promise<void> {
  return activeInstance.AsyncStorage.removeItem(key, callback);
}

export function mergeItem(
  key: string,
  value: string,
  callback?: AsyncStorageCallback
): Promise<void> {
  return activeInstance.AsyncStorage.mergeItem(key, value, callback);
}

export function multiGet(
  keys: readonly string[],
  callback?: AsyncStorageMultiCallback<readonly [string, string | null][]>
): Promise<readonly [string, string | null][]> {
  return activeInstance.AsyncStorage.multiGet(keys, callback);
}

export function multiSet(
  keyValuePairs: readonly [string, string][],
  callback?: AsyncStorageMultiCallback
): Promise<void> {
  return activeInstance.AsyncStorage.multiSet(keyValuePairs, callback);
}

export function multiRemove(
  keys: readonly string[],
  callback?: AsyncStorageMultiCallback
): Promise<void> {
  return activeInstance.AsyncStorage.multiRemove(keys, callback);
}

export function multiMerge(
  keyValuePairs: readonly [string, string][],
  callback?: AsyncStorageMultiCallback
): Promise<void> {
  return activeInstance.AsyncStorage.multiMerge(keyValuePairs, callback);
}

export function getAllKeys(
  callback?: AsyncStorageCallback<readonly string[]>
): Promise<readonly string[]> {
  return activeInstance.AsyncStorage.getAllKeys(callback);
}

export function clear(callback?: AsyncStorageCallback): Promise<void> {
  return activeInstance.AsyncStorage.clear(callback);
}

export const AsyncStorage: AsyncStorageStatic = {
  getItem,
  setItem,
  removeItem,
  mergeItem,
  multiGet,
  multiSet,
  multiRemove,
  multiMerge,
  getAllKeys,
  clear,
};

// ============================================================================
// `expo-secure-store` Exports
// ============================================================================

export function isAvailableAsync(): Promise<boolean> {
  return activeInstance.SecureStore.isAvailableAsync();
}

export function getItemAsync(key: string, options?: SecureStoreOptions): Promise<string | null> {
  return activeInstance.SecureStore.getItemAsync(key, options);
}

export function setItemAsync(
  key: string,
  value: string,
  options?: SecureStoreOptions
): Promise<void> {
  return activeInstance.SecureStore.setItemAsync(key, value, options);
}

export function deleteItemAsync(key: string, options?: SecureStoreOptions): Promise<void> {
  return activeInstance.SecureStore.deleteItemAsync(key, options);
}

export const SecureStore: SecureStoreStatic = {
  isAvailableAsync,
  getItemAsync,
  setItemAsync,
  deleteItemAsync,
};

export default AsyncStorage;
