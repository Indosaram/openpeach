/**
 * OpenPeach Browser IndexedDB Tile Cache Helper (`MapTileCache`)
 *
 * Caches PNG map tiles fetched through `/api/map-tiles/:z/:x/:y.png` (CORS-free)
 * in both an in-memory Map and browser IndexedDB so repeat pan/zoom frames load
 * instantaneously with 0 network fetches.
 */

export interface MapTileCacheOptions {
  /** IndexedDB database name (defaults to `'openpeach-map-tiles'`). */
  dbName?: string;
  /** IndexedDB object store name (defaults to `'tiles'`). */
  storeName?: string;
  /** Base URL of the OpenPeach tile proxy (defaults to `'/api/map-tiles'`). */
  proxyBaseUrl?: string;
  /** Maximum cached tile age in milliseconds (defaults to 7 days). */
  maxAgeMs?: number;
  /** Optional IndexedDB factory override (defaults to `globalThis.indexedDB`). */
  indexedDB?: IDBFactory | null;
  /** Optional fetch implementation override (defaults to `globalThis.fetch`). */
  fetchImpl?: typeof fetch;
}

export interface MapTileFetchResult {
  bytes: Uint8Array;
  source: 'memory' | 'indexeddb' | 'network';
}

interface StoredTileRecord {
  key: string;
  bytes: Uint8Array;
  timestamp: number;
}

const DEFAULT_DB_NAME = 'openpeach-map-tiles';
const DEFAULT_STORE_NAME = 'tiles';
const DEFAULT_PROXY_BASE_URL = '/api/map-tiles';
const DEFAULT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

export class MapTileCache {
  private readonly dbName: string;
  private readonly storeName: string;
  private readonly proxyBaseUrl: string;
  private readonly maxAgeMs: number;
  private readonly idbFactory: IDBFactory | null;
  private readonly fetchImpl: typeof fetch;
  private readonly memory = new Map<string, StoredTileRecord>();
  private dbPromise: Promise<IDBDatabase | null> | null = null;
  private dbInstance: IDBDatabase | null = null;

  constructor(options: MapTileCacheOptions = {}) {
    this.dbName = options.dbName ?? DEFAULT_DB_NAME;
    this.storeName = options.storeName ?? DEFAULT_STORE_NAME;
    this.proxyBaseUrl = (options.proxyBaseUrl ?? DEFAULT_PROXY_BASE_URL).replace(/\/+$/, '');
    this.maxAgeMs = options.maxAgeMs ?? DEFAULT_MAX_AGE_MS;
    this.idbFactory =
      options.indexedDB !== undefined
        ? options.indexedDB
        : typeof globalThis !== 'undefined' && 'indexedDB' in globalThis
          ? ((globalThis as { indexedDB?: IDBFactory }).indexedDB ?? null)
          : null;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  static makeKey(z: number, x: number, y: number, style = 'standard'): string {
    return `${style}/${z}/${x}/${y}`;
  }

  private openDb(): Promise<IDBDatabase | null> {
    if (!this.idbFactory) return Promise.resolve(null);
    if (this.dbPromise) return this.dbPromise;

    this.dbPromise = new Promise<IDBDatabase | null>((resolve) => {
      try {
        const req = this.idbFactory!.open(this.dbName, 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(this.storeName)) {
            db.createObjectStore(this.storeName, { keyPath: 'key' });
          }
        };
        req.onsuccess = () => {
          this.dbInstance = req.result;
          resolve(req.result);
        };
        req.onerror = () => {
          resolve(null);
        };
      } catch {
        resolve(null);
      }
    });

    return this.dbPromise;
  }

  private isFresh(record: StoredTileRecord | undefined): record is StoredTileRecord {
    if (!record || !(record.bytes instanceof Uint8Array) || record.bytes.byteLength <= 64) {
      return false;
    }
    return Date.now() - record.timestamp <= this.maxAgeMs;
  }

  async get(z: number, x: number, y: number, style = 'standard'): Promise<Uint8Array | null> {
    const key = MapTileCache.makeKey(z, x, y, style);
    const mem = this.memory.get(key);
    if (this.isFresh(mem)) {
      return mem.bytes;
    }

    const db = await this.openDb();
    if (!db) return null;

    return new Promise<Uint8Array | null>((resolve) => {
      try {
        const tx = db.transaction(this.storeName, 'readonly');
        const store = tx.objectStore(this.storeName);
        const req = store.get(key);
        req.onsuccess = () => {
          const record = req.result as StoredTileRecord | undefined;
          if (this.isFresh(record)) {
            this.memory.set(key, record);
            resolve(record.bytes);
          } else {
            resolve(null);
          }
        };
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  }

  async put(
    z: number,
    x: number,
    y: number,
    bytes: Uint8Array,
    style = 'standard'
  ): Promise<void> {
    const key = MapTileCache.makeKey(z, x, y, style);
    const record: StoredTileRecord = {
      key,
      bytes: new Uint8Array(bytes),
      timestamp: Date.now(),
    };
    this.memory.set(key, record);

    const db = await this.openDb();
    if (!db) return;

    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(this.storeName, 'readwrite');
        const store = tx.objectStore(this.storeName);
        const req = store.put(record);
        tx.oncomplete = () => resolve();
        req.onerror = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
  }

  async fetchTile(
    z: number,
    x: number,
    y: number,
    style = 'standard'
  ): Promise<MapTileFetchResult> {
    const key = MapTileCache.makeKey(z, x, y, style);
    const mem = this.memory.get(key);
    if (this.isFresh(mem)) {
      return { bytes: mem.bytes, source: 'memory' };
    }

    const db = await this.openDb();
    if (db) {
      const fromIdb = await this.get(z, x, y, style);
      if (fromIdb) {
        return { bytes: fromIdb, source: 'indexeddb' };
      }
    }

    const url = `${this.proxyBaseUrl}/${z}/${x}/${y}.png?style=${encodeURIComponent(style)}`;
    const resp = await this.fetchImpl(url, {
      headers: { Accept: 'image/png,image/*;q=0.8' },
    });
    if (!resp.ok) {
      throw new Error(`Tile proxy fetch failed (${resp.status}) for ${url}`);
    }
    const bytes = new Uint8Array(await resp.arrayBuffer());
    await this.put(z, x, y, bytes, style);
    return { bytes, source: 'network' };
  }

  async clear(): Promise<void> {
    this.memory.clear();
    const db = await this.openDb();
    if (!db) return;

    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(this.storeName, 'readwrite');
        const store = tx.objectStore(this.storeName);
        const req = store.clear();
        tx.oncomplete = () => resolve();
        req.onerror = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
  }

  close(): void {
    if (this.dbInstance) {
      try {
        this.dbInstance.close();
      } catch {
        // ignore close errors
      }
      this.dbInstance = null;
    }
    this.dbPromise = null;
  }
}
