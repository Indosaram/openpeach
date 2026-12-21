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

import { useCallback, useEffect, useState } from 'react';

export type StorageNamespace = 'asyncStorage' | 'secureStore';

export type StorageBackendMode = 'auto' | 'memory' | 'localStorage' | 'indexedDB';

export interface StorageBridgeConfig {
  /** Backend selection mode. Defaults to `'auto'` (IndexedDB -> localStorage -> memory). */
  mode?: StorageBackendMode;
  /** Optional file path for Bun JSON persistence across simulated reloads. */
  persistPath?: string;
  /** Optional preview identifier used to isolate localStorage keys & IndexedDB databases. */
  previewId?: string;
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
export const DEFAULT_PREVIEW_ID = 'default';
const DEFAULT_DB_NAME_PREFIX = 'openpeach-db';
const DEFAULT_DB_NAME = `${DEFAULT_DB_NAME_PREFIX}-${DEFAULT_PREVIEW_ID}`;
const DEFAULT_PREFIX = 'openpeach';
const MAX_PREVIEW_ID_LENGTH = 64;

/**
 * Sanitizes an arbitrary preview identifier into a safe alphanumeric slug
 * (`[A-Za-z0-9_-]+`, max 64 chars) or `'default'` when empty/invalid.
 * Prevents path-traversal sequences (`..`, `/`, `\`) and key-delimiter injection (`:`).
 */
export function sanitizePreviewId(raw: unknown): string {
  if (typeof raw !== 'string') return DEFAULT_PREVIEW_ID;
  const cleaned = raw
    .trim()
    .replace(/[^A-Za-z0-9_-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[-_]+|[-_]+$/g, '')
    .slice(0, MAX_PREVIEW_ID_LENGTH)
    .replace(/^[-_]+|[-_]+$/g, '');
  return cleaned.length > 0 ? cleaned : DEFAULT_PREVIEW_ID;
}

/**
 * Resolves the active sanitized `previewId` with precedence:
 *   1. Explicit option (`explicitPreviewId`)
 *   2. `globalThis.__OPENPEACH_PREVIEW_ID__`
 *   3. Browser URL query `?previewId=...`
 *   4. `'default'`
 */
export function resolvePreviewId(explicitPreviewId?: string): string {
  if (explicitPreviewId !== undefined) {
    return sanitizePreviewId(explicitPreviewId);
  }
  const g = globalThis as {
    __OPENPEACH_PREVIEW_ID__?: unknown;
    location?: { search?: unknown };
  };
  if (g.__OPENPEACH_PREVIEW_ID__ !== undefined && g.__OPENPEACH_PREVIEW_ID__ !== null) {
    const rawGlobal = String(g.__OPENPEACH_PREVIEW_ID__).trim();
    if (rawGlobal.length > 0) {
      return sanitizePreviewId(rawGlobal);
    }
  }
  const search = g.location?.search;
  if (typeof search === 'string' && search.length > 0) {
    try {
      const params = new URLSearchParams(search);
      const fromQuery = params.get('previewId');
      if (fromQuery !== null && fromQuery.trim().length > 0) {
        return sanitizePreviewId(fromQuery);
      }
    } catch {
      // Ignore malformed location.search
    }
  }
  return DEFAULT_PREVIEW_ID;
}

/** Returns the namespaced localStorage prefix (`openpeach:<previewId>`). */
export function getStoragePrefix(previewId?: string, basePrefix: string = DEFAULT_PREFIX): string {
  const safeId = resolvePreviewId(previewId);
  return `${basePrefix}:${safeId}`;
}

/** Returns the namespaced IndexedDB database name (`openpeach-db-<previewId>`). */
export function getStorageDbName(previewId?: string): string {
  const safeId = resolvePreviewId(previewId);
  return `${DEFAULT_DB_NAME_PREFIX}-${safeId}`;
}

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
  private hydrationPromise: Promise<void> | null = null;
  private hydrationGeneration = 0;
  private flushChain: Promise<void> = Promise.resolve();
  private persistPath?: string;

  constructor(persistPath?: string) {
    this.persistPath = persistPath;
  }

  setPersistPath(persistPath?: string): void {
    this.persistPath = persistPath;
    this.hydrated = false;
    this.hydrationPromise = null;
    this.hydrationGeneration++;
  }

  private ensureHydrated(): Promise<void> {
    if (this.hydrated) return Promise.resolve();
    if (this.hydrationPromise) return this.hydrationPromise;

    const persistPath = this.persistPath;
    if (!persistPath) {
      this.hydrated = true;
      return Promise.resolve();
    }

    const generation = this.hydrationGeneration;
    const promise = (async () => {
      try {
        const bunRuntime = (globalThis as { Bun?: typeof Bun }).Bun;
        if (bunRuntime) {
          const file = bunRuntime.file(persistPath);
          if (await file.exists()) {
            const raw = await file.text();
            if (generation !== this.hydrationGeneration) {
              return;
            }
            if (raw.trim().length > 0) {
              const parsed = JSON.parse(raw) as Partial<PersistedStorageSnapshot>;
              this.stores.asyncStorage = new Map(Object.entries(parsed.asyncStorage ?? {}));
              this.stores.secureStore = new Map(Object.entries(parsed.secureStore ?? {}));
            }
          }
        }
      } catch {
        // Ignore missing/unreadable snapshot and start clean
      } finally {
        if (generation === this.hydrationGeneration) {
          this.hydrated = true;
          this.hydrationPromise = null;
        }
      }
    })();

    this.hydrationPromise = promise;
    return promise;
  }

  private async flush(): Promise<void> {
    const persistPath = this.persistPath;
    if (!persistPath) return;
    const bunRuntime = (globalThis as { Bun?: typeof Bun }).Bun;
    if (!bunRuntime) return;

    const next = this.flushChain.then(async () => {
      if (this.persistPath !== persistPath) return;
      const snapshot: PersistedStorageSnapshot = {
        asyncStorage: Object.fromEntries(this.stores.asyncStorage.entries()),
        secureStore: Object.fromEntries(this.stores.secureStore.entries()),
      };
      await bunRuntime.write(persistPath, JSON.stringify(snapshot, null, 2));
    });
    this.flushChain = next.catch(() => {});
    await next;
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
    this.hydrationGeneration++;
    this.hydrationPromise = null;
    this.stores.asyncStorage.clear();
    this.stores.secureStore.clear();
    this.hydrated = true;
    if (this.persistPath) {
      await this.flush();
    }
  }

  async reload(): Promise<void> {
    this.hydrationGeneration++;
    this.hydrationPromise = null;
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
  private generation = 0;

  constructor(dbName: string = DEFAULT_DB_NAME, prefix: string = DEFAULT_PREFIX) {
    this.dbName = dbName;
    this.fallback = new LocalStorageDriver(prefix);
  }

  private closeDbQuietly(db: IDBDatabase | null): void {
    if (db && typeof db.close === 'function') {
      try {
        db.close();
      } catch {
        // Ignore close errors
      }
    }
  }

  private openDB(): Promise<IDBDatabase | null> {
    if (this.dbPromise) return this.dbPromise;
    const idb = (globalThis as { indexedDB?: IDBFactory }).indexedDB;
    if (!idb) {
      return Promise.resolve(null);
    }

    const gen = this.generation;
    let openPromise: Promise<IDBDatabase | null> | null = null;
    openPromise = new Promise<IDBDatabase | null>((resolve) => {
      const fail = () => {
        if (this.dbPromise === openPromise) {
          this.dbPromise = null;
        }
        resolve(null);
      };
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
        req.onsuccess = () => {
          const db = req.result;
          if (gen !== this.generation) {
            this.closeDbQuietly(db);
            resolve(null);
            return;
          }
          resolve(db);
        };
        req.onerror = fail;
      } catch {
        fail();
      }
    });
    this.dbPromise = openPromise;
    return openPromise;
  }

  private async runTx<T>(
    ns: StorageNamespace,
    mode: IDBTransactionMode,
    op: (store: IDBObjectStore) => IDBRequest<T>
  ): Promise<{ ok: true; value: T } | { ok: false }> {
    const generation = this.generation;
    const db = await this.openDB();
    if (generation !== this.generation) return this.runTx(ns, mode, op);
    if (!db) return { ok: false };
    return new Promise((resolve) => {
      let settled = false;
      const finish = (outcome: { ok: true; value: T } | { ok: false }) => {
        if (settled) return;
        settled = true;
        resolve(outcome);
      };
      try {
        const tx = db.transaction(ns, mode);
        const supportsTxLifecycle = 'oncomplete' in tx;
        const store = tx.objectStore(ns);
        const req = op(store);
        let hasResult = false;
        let resultValue!: T;

        req.onsuccess = () => {
          hasResult = true;
          resultValue = req.result;
          if (!supportsTxLifecycle) {
            finish({ ok: true, value: resultValue });
          }
        };
        req.onerror = () => finish({ ok: false });

        if (supportsTxLifecycle) {
          tx.oncomplete = () => {
            if (hasResult) {
              finish({ ok: true, value: resultValue });
            } else {
              finish({ ok: false });
            }
          };
          tx.onabort = () => finish({ ok: false });
          tx.onerror = () => finish({ ok: false });
        }
      } catch {
        finish({ ok: false });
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
    this.generation++;
    const prev = this.dbPromise;
    this.dbPromise = null;
    if (prev) {
      const db = await prev;
      this.closeDbQuietly(db);
    }
  }
}

// ============================================================================
// Driver Resolution & Bridge Factory
// ============================================================================

interface ResolvedStorageDriver {
  driver: StorageDriver;
  previewId: string;
  prefix: string;
  dbName: string;
}

function resolveDriver(config: StorageBridgeConfig = {}): ResolvedStorageDriver {
  const mode = config.mode ?? 'auto';
  const previewId = resolvePreviewId(config.previewId);
  const prefix = config.prefix ?? getStoragePrefix(previewId);
  const dbName = config.dbName ?? getStorageDbName(previewId);

  if (mode === 'memory') {
    return { driver: new MemoryFileDriver(config.persistPath), previewId, prefix, dbName };
  }
  if (mode === 'localStorage') {
    return { driver: new LocalStorageDriver(prefix), previewId, prefix, dbName };
  }
  if (mode === 'indexedDB') {
    return { driver: new IndexedDBDriver(dbName, prefix), previewId, prefix, dbName };
  }

  // Auto mode: explicit persistPath prefers MemoryFileDriver (Bun host / tests)
  if (config.persistPath) {
    return { driver: new MemoryFileDriver(config.persistPath), previewId, prefix, dbName };
  }

  const g = globalThis as { indexedDB?: IDBFactory; localStorage?: Storage };
  if (typeof g.indexedDB !== 'undefined') {
    return { driver: new IndexedDBDriver(dbName, prefix), previewId, prefix, dbName };
  }
  if (typeof g.localStorage !== 'undefined') {
    return { driver: new LocalStorageDriver(prefix), previewId, prefix, dbName };
  }

  return { driver: new MemoryFileDriver(config.persistPath), previewId, prefix, dbName };
}

function formatSecureStoreKey(key: string, options?: SecureStoreOptions): string {
  const service = options?.keychainService?.trim();
  return service ? `${service}::${key}` : `default::${key}`;
}

export interface StorageBridgeInstance {
  readonly previewId: string;
  readonly prefix: string;
  readonly dbName: string;
  AsyncStorage: AsyncStorageStatic;
  SecureStore: SecureStoreStatic;
  reload(): Promise<void>;
  reset(): Promise<void>;
}

export function createStorageBridges(config: StorageBridgeConfig = {}): StorageBridgeInstance {
  let resolved = resolveDriver(config);
  let driver = resolved.driver;

  // The native module runs every AsyncStorage request on one serial executor, so each call
  // completes before the next one starts, in call order. Compound operations here await the driver
  // several times (mergeItem reads then writes; multi* loop over keys), so they run through this
  // queue to keep other calls from interleaving with them.
  let pending: Promise<unknown> = Promise.resolve();
  const serial = <T>(operation: () => Promise<T>): Promise<T> => {
    const run = pending.then(operation);
    pending = run.catch(() => undefined);
    return run;
  };

  // Native multiSet/multiMerge run in one transaction: every pair is validated and merged before
  // anything is written, so a bad pair leaves storage untouched.
  const stageMerges = async (
    method: string,
    keyValuePairs: readonly [string, string][]
  ): Promise<Map<string, string>> => {
    const staged = new Map<string, string>();
    for (const [rawKey, value] of keyValuePairs) {
      const key = String(rawKey);
      if (typeof value !== 'string') {
        throw new TypeError(`AsyncStorage.${method}: value for key "${key}" must be a string`);
      }
      const existingRaw = staged.get(key) ?? (await driver.get('asyncStorage', key));
      let nextValue = value;
      if (existingRaw !== null) {
        const existingParsed = JSON.parse(existingRaw) as unknown;
        const incomingParsed = JSON.parse(value) as unknown;
        if (isPlainObject(existingParsed) && isPlainObject(incomingParsed)) {
          nextValue = JSON.stringify(deepMergeObjects(existingParsed, incomingParsed));
        }
      }
      staged.set(key, nextValue);
    }
    return staged;
  };

  const writeStaged = async (staged: Map<string, string>): Promise<void> => {
    for (const [key, value] of staged) {
      await driver.set('asyncStorage', key, value);
    }
  };

  const asyncStorage: AsyncStorageStatic = {
    async getItem(key: string, callback?: AsyncStorageCallback<string | null>): Promise<string | null> {
      try {
        const value = await serial(() => driver.get('asyncStorage', String(key)));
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
        await serial(() => driver.set('asyncStorage', String(key), value));
        callback?.(null);
      } catch (err) {
        const error = err instanceof Error ? err : new Error(String(err));
        callback?.(error);
        throw error;
      }
    },

    async removeItem(key: string, callback?: AsyncStorageCallback): Promise<void> {
      try {
        await serial(() => driver.remove('asyncStorage', String(key)));
        callback?.(null);
      } catch (err) {
        const error = err instanceof Error ? err : new Error(String(err));
        callback?.(error);
        throw error;
      }
    },

    async mergeItem(key: string, value: string, callback?: AsyncStorageCallback): Promise<void> {
      try {
        await serial(async () => writeStaged(await stageMerges('mergeItem', [[key, value]])));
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
        const results = await serial(async () => {
          const pairs: [string, string | null][] = [];
          for (const key of keys) {
            const k = String(key);
            pairs.push([k, await driver.get('asyncStorage', k)]);
          }
          return pairs;
        });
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
        await serial(async () => {
          const staged = new Map<string, string>();
          for (const [key, value] of keyValuePairs) {
            if (typeof value !== 'string') {
              throw new TypeError(`AsyncStorage.multiSet: value for key "${key}" must be a string`);
            }
            staged.set(String(key), value);
          }
          await writeStaged(staged);
        });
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
        await serial(async () => {
          for (const key of keys) {
            await driver.remove('asyncStorage', String(key));
          }
        });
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
        await serial(async () => writeStaged(await stageMerges('multiMerge', keyValuePairs)));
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
        const keys = await serial(() => driver.keys('asyncStorage'));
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
        await serial(() => driver.clear('asyncStorage'));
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
    get previewId(): string {
      return resolved.previewId;
    },
    get prefix(): string {
      return resolved.prefix;
    },
    get dbName(): string {
      return resolved.dbName;
    },
    AsyncStorage: asyncStorage,
    SecureStore: secureStore,
    async reload(): Promise<void> {
      await driver.reload();
    },
    async reset(): Promise<void> {
      await serial(async () => {
        await driver.clearAll();
        resolved = resolveDriver(config);
        driver = resolved.driver;
      });
    },
  };
}

// ============================================================================
// Default Singleton Bridge Instance (Preview-Isolated)
// ============================================================================

let activeConfig: StorageBridgeConfig = {};
let activeInstance: StorageBridgeInstance = createStorageBridges(activeConfig);
const previewInstances = new Map<string, StorageBridgeInstance>([
  [activeInstance.previewId, activeInstance],
]);

function getActiveInstance(): StorageBridgeInstance {
  if (
    activeConfig.previewId === undefined &&
    activeConfig.prefix === undefined &&
    activeConfig.dbName === undefined
  ) {
    const currentPreviewId = resolvePreviewId();
    if (currentPreviewId !== activeInstance.previewId) {
      let cached = previewInstances.get(currentPreviewId);
      if (!cached) {
        cached = createStorageBridges({ ...activeConfig, previewId: currentPreviewId });
        previewInstances.set(currentPreviewId, cached);
      }
      activeInstance = cached;
    }
  }
  return activeInstance;
}

export async function configureStorageBridges(config: StorageBridgeConfig): Promise<void> {
  activeConfig = { ...config };
  activeInstance = createStorageBridges(activeConfig);
  previewInstances.clear();
  previewInstances.set(activeInstance.previewId, activeInstance);
}

export async function reloadStorageBridges(): Promise<void> {
  await getActiveInstance().reload();
}

export async function resetStorageBridges(options: ResetStorageOptions = {}): Promise<void> {
  const seen = new Set<StorageBridgeInstance>([activeInstance, ...previewInstances.values()]);
  for (const instance of seen) {
    await instance.reset();
  }
  previewInstances.clear();
  if (!options.keepConfig) {
    activeConfig = {};
  }
  activeInstance = createStorageBridges(activeConfig);
  previewInstances.set(activeInstance.previewId, activeInstance);
}

// ============================================================================
// `@react-native-async-storage/async-storage` Exports (Named + Default)
// ============================================================================

export function getItem(
  key: string,
  callback?: AsyncStorageCallback<string | null>
): Promise<string | null> {
  return getActiveInstance().AsyncStorage.getItem(key, callback);
}

export function setItem(
  key: string,
  value: string,
  callback?: AsyncStorageCallback
): Promise<void> {
  return getActiveInstance().AsyncStorage.setItem(key, value, callback);
}

export function removeItem(key: string, callback?: AsyncStorageCallback): Promise<void> {
  return getActiveInstance().AsyncStorage.removeItem(key, callback);
}

export function mergeItem(
  key: string,
  value: string,
  callback?: AsyncStorageCallback
): Promise<void> {
  return getActiveInstance().AsyncStorage.mergeItem(key, value, callback);
}

export function multiGet(
  keys: readonly string[],
  callback?: AsyncStorageMultiCallback<readonly [string, string | null][]>
): Promise<readonly [string, string | null][]> {
  return getActiveInstance().AsyncStorage.multiGet(keys, callback);
}

export function multiSet(
  keyValuePairs: readonly [string, string][],
  callback?: AsyncStorageMultiCallback
): Promise<void> {
  return getActiveInstance().AsyncStorage.multiSet(keyValuePairs, callback);
}

export function multiRemove(
  keys: readonly string[],
  callback?: AsyncStorageMultiCallback
): Promise<void> {
  return getActiveInstance().AsyncStorage.multiRemove(keys, callback);
}

export function multiMerge(
  keyValuePairs: readonly [string, string][],
  callback?: AsyncStorageMultiCallback
): Promise<void> {
  return getActiveInstance().AsyncStorage.multiMerge(keyValuePairs, callback);
}

export function getAllKeys(
  callback?: AsyncStorageCallback<readonly string[]>
): Promise<readonly string[]> {
  return getActiveInstance().AsyncStorage.getAllKeys(callback);
}

export function clear(callback?: AsyncStorageCallback): Promise<void> {
  return getActiveInstance().AsyncStorage.clear(callback);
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
  return getActiveInstance().SecureStore.isAvailableAsync();
}

export function getItemAsync(key: string, options?: SecureStoreOptions): Promise<string | null> {
  return getActiveInstance().SecureStore.getItemAsync(key, options);
}

export function setItemAsync(
  key: string,
  value: string,
  options?: SecureStoreOptions
): Promise<void> {
  return getActiveInstance().SecureStore.setItemAsync(key, value, options);
}

export function deleteItemAsync(key: string, options?: SecureStoreOptions): Promise<void> {
  return getActiveInstance().SecureStore.deleteItemAsync(key, options);
}

export const SecureStore: SecureStoreStatic = {
  isAvailableAsync,
  getItemAsync,
  setItemAsync,
  deleteItemAsync,
};

// ============================================================================
// `react-native-mmkv` Exports (In-Memory Sync KV Store + React Hooks)
// ============================================================================

export const Mode = {
  SINGLE_PROCESS: 1,
  MULTI_PROCESS: 2,
} as const;

const mmkvInstances = new Map<string, MMKV>();

export class MMKV {
  readonly id: string;
  private readonly store = new Map<string, string | number | boolean | Uint8Array>();
  private readonly listeners = new Set<(key: string) => void>();
  private readonly keyVersions = new Map<string, number>();

  constructor(config?: { id?: string; path?: string; encryptionKey?: string; mode?: number }) {
    this.id = config?.id ?? 'mmkv.default';
  }

  private notify(key: string): void {
    this.keyVersions.set(key, (this.keyVersions.get(key) ?? 0) + 1);
    for (const listener of Array.from(this.listeners)) {
      listener(key);
    }
  }

  getKeyVersion(key: string): number {
    return this.keyVersions.get(key) ?? 0;
  }

  set(key: string, value: boolean | string | number | ArrayBuffer | Uint8Array): void {
    if (value instanceof ArrayBuffer) {
      this.store.set(key, new Uint8Array(value));
    } else {
      this.store.set(key, value);
    }
    this.notify(key);
  }

  getBoolean(key: string): boolean | undefined {
    const val = this.store.get(key);
    return typeof val === 'boolean' ? val : undefined;
  }

  getString(key: string): string | undefined {
    const val = this.store.get(key);
    return typeof val === 'string' ? val : undefined;
  }

  getNumber(key: string): number | undefined {
    const val = this.store.get(key);
    return typeof val === 'number' ? val : undefined;
  }

  getBuffer(key: string): Uint8Array | undefined {
    const val = this.store.get(key);
    return val instanceof Uint8Array ? val : undefined;
  }

  contains(key: string): boolean {
    return this.store.has(key);
  }

  delete(key: string): void {
    if (this.store.delete(key)) {
      this.notify(key);
    }
  }

  remove(key: string): boolean {
    const existed = this.store.delete(key);
    if (existed) this.notify(key);
    return existed;
  }

  getAllKeys(): string[] {
    return Array.from(this.store.keys());
  }

  clearAll(): void {
    const keys = Array.from(this.store.keys());
    this.store.clear();
    for (const key of keys) this.notify(key);
  }

  recrypt(_key: string | undefined): void {}
  trim(): void {}
  get size(): number {
    return this.store.size;
  }

  addOnValueChangedListener(onValueChanged: (key: string) => void): { remove: () => void } {
    this.listeners.add(onValueChanged);
    return {
      remove: () => {
        this.listeners.delete(onValueChanged);
      },
    };
  }
}

export function createMMKV(config?: { id?: string; path?: string; encryptionKey?: string; mode?: number }): MMKV {
  const id = config?.id ?? 'mmkv.default';
  let inst = mmkvInstances.get(id);
  if (!inst) {
    inst = new MMKV(config);
    mmkvInstances.set(id, inst);
  }
  return inst;
}

function getDefaultMMKV(instance?: MMKV): MMKV {
  return instance ?? createMMKV();
}

export function useMMKV(config?: { id?: string; path?: string; encryptionKey?: string; mode?: number }): MMKV {
  return createMMKV(config);
}

function readMMKVString(mmkv: MMKV, key: string): string | undefined {
  return mmkv.getString(key);
}
function writeMMKVString(mmkv: MMKV, key: string, value: string): void {
  mmkv.set(key, value);
}

function readMMKVNumber(mmkv: MMKV, key: string): number | undefined {
  return mmkv.getNumber(key);
}
function writeMMKVNumber(mmkv: MMKV, key: string, value: number): void {
  mmkv.set(key, value);
}

function readMMKVBoolean(mmkv: MMKV, key: string): boolean | undefined {
  return mmkv.getBoolean(key);
}
function writeMMKVBoolean(mmkv: MMKV, key: string, value: boolean): void {
  mmkv.set(key, value);
}

function readMMKVObject<T>(mmkv: MMKV, key: string): T | undefined {
  const raw = mmkv.getString(key);
  if (raw === undefined) return undefined;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return undefined;
  }
}
function writeMMKVObject<T>(mmkv: MMKV, key: string, value: T): void {
  mmkv.set(key, JSON.stringify(value));
}

function readMMKVBuffer(mmkv: MMKV, key: string): Uint8Array | undefined {
  return mmkv.getBuffer(key);
}
function writeMMKVBuffer(mmkv: MMKV, key: string, value: Uint8Array): void {
  mmkv.set(key, value);
}

function useMMKVValue<T>(
  key: string,
  instance: MMKV | undefined,
  read: (mmkv: MMKV, k: string) => T | undefined,
  write: (mmkv: MMKV, k: string, v: T) => void,
): [T | undefined, (value: T | ((current: T | undefined) => T | undefined) | undefined) => void] {
  const mmkv = getDefaultMMKV(instance);
  const renderedVersion = mmkv.getKeyVersion(key);
  const [, setVersion] = useState(renderedVersion);

  useEffect(() => {
    const latest = mmkv.getKeyVersion(key);
    if (latest !== renderedVersion) {
      setVersion(latest);
    }
    const sub = mmkv.addOnValueChangedListener((changedKey) => {
      if (changedKey === key) {
        setVersion(mmkv.getKeyVersion(key));
      }
    });
    return () => sub.remove();
  }, [mmkv, key, renderedVersion]);

  const current = read(mmkv, key);
  const setValue = useCallback(
    (next: T | ((curr: T | undefined) => T | undefined) | undefined) => {
      const resolved =
        typeof next === 'function'
          ? (next as (curr: T | undefined) => T | undefined)(read(mmkv, key))
          : next;
      if (resolved === undefined) mmkv.delete(key);
      else write(mmkv, key, resolved);
    },
    [mmkv, key, read, write],
  );
  return [current, setValue];
}

export function useMMKVString(
  key: string,
  instance?: MMKV,
): [string | undefined, (value: string | ((current: string | undefined) => string | undefined) | undefined) => void] {
  return useMMKVValue(key, instance, readMMKVString, writeMMKVString);
}

export function useMMKVNumber(
  key: string,
  instance?: MMKV,
): [number | undefined, (value: number | ((current: number | undefined) => number | undefined) | undefined) => void] {
  return useMMKVValue(key, instance, readMMKVNumber, writeMMKVNumber);
}

export function useMMKVBoolean(
  key: string,
  instance?: MMKV,
): [boolean | undefined, (value: boolean | ((current: boolean | undefined) => boolean | undefined) | undefined) => void] {
  return useMMKVValue(key, instance, readMMKVBoolean, writeMMKVBoolean);
}

export function useMMKVObject<T = unknown>(
  key: string,
  instance?: MMKV,
): [T | undefined, (value: T | ((current: T | undefined) => T | undefined) | undefined) => void] {
  return useMMKVValue<T>(key, instance, readMMKVObject, writeMMKVObject);
}

export function useMMKVBuffer(
  key: string,
  instance?: MMKV,
): [Uint8Array | undefined, (value: Uint8Array | undefined) => void] {
  const [val, setVal] = useMMKVValue(key, instance, readMMKVBuffer, writeMMKVBuffer);
  return [val, setVal as (value: Uint8Array | undefined) => void];
}

export default AsyncStorage;
