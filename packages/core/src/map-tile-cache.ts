/**
 * OpenPeach Browser IndexedDB Tile Cache Helper (`MapTileCache`)
 *
 * Caches PNG map tiles fetched through `/api/map-tiles/:z/:x/:y.png` (CORS-free)
 * in both a bounded in-memory LRU and browser IndexedDB so repeat pan/zoom frames
 * load instantaneously with 0 network fetches. Concurrent requests for the same
 * tile share one in-flight fetch.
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
  /** Maximum tiles kept in the in-memory LRU (defaults to 512). */
  maxMemoryEntries?: number;
  /** Maximum total tile bytes kept in the in-memory LRU (defaults to 32 MiB). */
  maxMemoryBytes?: number;
  /** Micro-batch flush interval in milliseconds for background IndexedDB writes (defaults to 10). */
  idbBatchFlushMs?: number;
  /** Maximum tiles coalesced per background IndexedDB transaction (defaults to 64). */
  idbBatchMaxSize?: number;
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
const DEFAULT_MAX_MEMORY_ENTRIES = 512;
const DEFAULT_MAX_MEMORY_BYTES = 32 * 1024 * 1024;
const DEFAULT_IDB_BATCH_FLUSH_MS = 10;
const DEFAULT_IDB_BATCH_MAX_SIZE = 64;

export class MapTileCache {
  private readonly dbName: string;
  private readonly storeName: string;
  private readonly proxyBaseUrl: string;
  private readonly maxAgeMs: number;
  private readonly idbFactory: IDBFactory | null;
  private readonly fetchImpl: typeof fetch;
  private readonly maxMemoryEntries: number;
  private readonly maxMemoryBytes: number;
  private readonly idbBatchFlushMs: number;
  private readonly idbBatchMaxSize: number;
  /** LRU: Map iteration order is least- to most-recently used. */
  private readonly memory = new Map<string, StoredTileRecord>();
  private memoryBytes = 0;
  private readonly inFlight = new Map<string, Promise<MapTileFetchResult>>();
  private readonly pendingIdbWrites = new Map<string, StoredTileRecord>();
  private batchTimer: ReturnType<typeof setTimeout> | null = null;
  private clearEpoch = 0;
  private dbGeneration = 0;
  private idbWriteChain: Promise<void> = Promise.resolve();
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
    this.maxMemoryEntries = Math.max(1, options.maxMemoryEntries ?? DEFAULT_MAX_MEMORY_ENTRIES);
    this.maxMemoryBytes = Math.max(0, options.maxMemoryBytes ?? DEFAULT_MAX_MEMORY_BYTES);
    this.idbBatchFlushMs = Math.max(0, options.idbBatchFlushMs ?? DEFAULT_IDB_BATCH_FLUSH_MS);
    this.idbBatchMaxSize = Math.max(1, options.idbBatchMaxSize ?? DEFAULT_IDB_BATCH_MAX_SIZE);
  }

  /** Number of tiles and total bytes currently held in the in-memory LRU. */
  get memoryStats(): { entries: number; bytes: number } {
    return { entries: this.memory.size, bytes: this.memoryBytes };
  }

  private memoryGet(key: string): StoredTileRecord | undefined {
    const record = this.memory.get(key);
    if (record) {
      this.memory.delete(key);
      this.memory.set(key, record);
    }
    return record;
  }

  private memorySet(record: StoredTileRecord): void {
    const existing = this.memory.get(record.key);
    if (existing) {
      this.memory.delete(record.key);
      this.memoryBytes -= existing.bytes.byteLength;
    }
    if (record.bytes.byteLength > this.maxMemoryBytes) return;
    this.memory.set(record.key, record);
    this.memoryBytes += record.bytes.byteLength;
    for (const [key, oldest] of this.memory) {
      if (this.memory.size <= this.maxMemoryEntries && this.memoryBytes <= this.maxMemoryBytes) break;
      this.memory.delete(key);
      this.memoryBytes -= oldest.bytes.byteLength;
    }
  }

  static makeKey(z: number, x: number, y: number, style = 'standard'): string {
    return `${style}/${z}/${x}/${y}`;
  }

  private openDb(): Promise<IDBDatabase | null> {
    if (!this.idbFactory) return Promise.resolve(null);
    if (this.dbPromise) return this.dbPromise;

    const generation = this.dbGeneration;
    const pendingOpen = new Promise<IDBDatabase | null>((resolve) => {
      try {
        const req = this.idbFactory!.open(this.dbName, 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(this.storeName)) {
            db.createObjectStore(this.storeName, { keyPath: 'key' });
          }
        };
        req.onsuccess = () => {
          if (generation !== this.dbGeneration) {
            try {
              req.result.close();
            } catch {
              // ignore close errors on stale handle
            }
            resolve(null);
            return;
          }
          this.dbInstance = req.result;
          resolve(req.result);
        };
        req.onerror = () => {
          if (this.dbPromise === pendingOpen) {
            this.dbPromise = null;
          }
          resolve(null);
        };
      } catch {
        if (this.dbPromise === pendingOpen) {
          this.dbPromise = null;
        }
        resolve(null);
      }
    });

    this.dbPromise = pendingOpen;
    return pendingOpen;
  }

  private isFresh(record: StoredTileRecord | undefined): record is StoredTileRecord {
    if (!record || !(record.bytes instanceof Uint8Array) || record.bytes.byteLength <= 64) {
      return false;
    }
    return Date.now() - record.timestamp <= this.maxAgeMs;
  }

  async get(z: number, x: number, y: number, style = 'standard'): Promise<Uint8Array | null> {
    const key = MapTileCache.makeKey(z, x, y, style);
    const mem = this.memoryGet(key);
    if (this.isFresh(mem)) {
      return mem.bytes;
    }

    const pendingWrite = this.pendingIdbWrites.get(key);
    if (this.isFresh(pendingWrite)) {
      this.memorySet(pendingWrite);
      return pendingWrite.bytes;
    }

    const epoch = this.clearEpoch;
    const db = await this.openDb();
    if (!db || epoch !== this.clearEpoch) return null;

    return new Promise<Uint8Array | null>((resolve) => {
      try {
        const tx = db.transaction(this.storeName, 'readonly');
        const store = tx.objectStore(this.storeName);
        const req = store.get(key);
        req.onsuccess = () => {
          if (epoch !== this.clearEpoch) {
            resolve(null);
            return;
          }
          const record = req.result as StoredTileRecord | undefined;
          if (this.isFresh(record)) {
            this.memorySet(record);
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

  private clearBatchTimer(): void {
    if (this.batchTimer !== null) {
      clearTimeout(this.batchTimer);
      this.batchTimer = null;
    }
  }

  private enqueueIdbWrite(op: () => Promise<void>): Promise<void> {
    const next = this.idbWriteChain.then(op, op).catch(() => {});
    this.idbWriteChain = next;
    return next;
  }

  private writeBatchToIdb(db: IDBDatabase, batch: StoredTileRecord[]): Promise<void> {
    if (batch.length === 0) return Promise.resolve();
    return new Promise<void>((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        resolve();
      };
      try {
        const tx = db.transaction(this.storeName, 'readwrite');
        const store = tx.objectStore(this.storeName);
        tx.oncomplete = finish;
        tx.onerror = finish;
        tx.onabort = finish;
        for (const record of batch) {
          const req = store.put(record);
          if (req) {
            req.onerror = finish;
          }
        }
      } catch {
        finish();
      }
    });
  }

  private scheduleIdbWrite(record: StoredTileRecord): void {
    if (!this.idbFactory) return;
    this.pendingIdbWrites.set(record.key, record);
    if (this.pendingIdbWrites.size >= this.idbBatchMaxSize) {
      this.clearBatchTimer();
      void this.drainPendingIdbWrites();
      return;
    }
    if (this.batchTimer === null) {
      this.batchTimer = setTimeout(() => {
        this.batchTimer = null;
        void this.drainPendingIdbWrites();
      }, this.idbBatchFlushMs);
    }
  }

  private drainPendingIdbWrites(): Promise<void> {
    this.clearBatchTimer();
    if (this.pendingIdbWrites.size === 0) {
      return this.idbWriteChain;
    }
    const epoch = this.clearEpoch;
    const generation = this.dbGeneration;
    const batch = Array.from(this.pendingIdbWrites.values());
    this.pendingIdbWrites.clear();

    return this.enqueueIdbWrite(async () => {
      if (epoch !== this.clearEpoch || generation !== this.dbGeneration) return;
      const db = await this.openDb();
      if (!db || epoch !== this.clearEpoch || generation !== this.dbGeneration) return;
      await this.writeBatchToIdb(db, batch);
    });
  }

  /** Flushes all buffered background IndexedDB writes and waits for active IDB writes to settle. */
  async flush(): Promise<void> {
    while (this.pendingIdbWrites.size > 0 || this.batchTimer !== null) {
      await this.drainPendingIdbWrites();
    }
    await this.idbWriteChain;
  }

  async put(
    z: number,
    x: number,
    y: number,
    bytes: Uint8Array,
    style = 'standard'
  ): Promise<void> {
    const epoch = this.clearEpoch;
    const generation = this.dbGeneration;
    const key = MapTileCache.makeKey(z, x, y, style);
    const record: StoredTileRecord = {
      key,
      bytes: new Uint8Array(bytes),
      timestamp: Date.now(),
    };
    this.memorySet(record);
    if (!this.idbFactory) return;

    this.pendingIdbWrites.delete(key);

    await this.enqueueIdbWrite(async () => {
      if (epoch !== this.clearEpoch || generation !== this.dbGeneration) return;
      const db = await this.openDb();
      if (!db || epoch !== this.clearEpoch || generation !== this.dbGeneration) return;
      await this.writeBatchToIdb(db, [record]);
    });
  }

  async delete(z: number, x: number, y: number, style = 'standard'): Promise<void> {
    const epoch = this.clearEpoch;
    const generation = this.dbGeneration;
    const key = MapTileCache.makeKey(z, x, y, style);
    this.pendingIdbWrites.delete(key);
    const existing = this.memory.get(key);
    if (existing) {
      this.memory.delete(key);
      this.memoryBytes -= existing.bytes.byteLength;
    }
    if (!this.idbFactory) return;

    await this.enqueueIdbWrite(async () => {
      if (epoch !== this.clearEpoch || generation !== this.dbGeneration) return;
      const db = await this.openDb();
      if (!db || epoch !== this.clearEpoch || generation !== this.dbGeneration) return;

      await new Promise<void>((resolve) => {
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          resolve();
        };
        try {
          const tx = db.transaction(this.storeName, 'readwrite');
          const store = tx.objectStore(this.storeName);
          tx.oncomplete = finish;
          tx.onerror = finish;
          tx.onabort = finish;
          const req = store.delete(key);
          if (req) {
            req.onerror = finish;
          }
        } catch {
          finish();
        }
      });
    });
  }

  async fetchTile(
    z: number,
    x: number,
    y: number,
    style = 'standard'
  ): Promise<MapTileFetchResult> {
    const key = MapTileCache.makeKey(z, x, y, style);
    const mem = this.memoryGet(key);
    if (this.isFresh(mem)) {
      return { bytes: mem.bytes, source: 'memory' };
    }

    const pending = this.inFlight.get(key);
    if (pending) return pending;
    const epoch = this.clearEpoch;
    const request = this.loadTile(z, x, y, style, epoch).finally(() => {
      if (this.inFlight.get(key) === request) {
        this.inFlight.delete(key);
      }
    });
    this.inFlight.set(key, request);
    return request;
  }

  private async loadTile(
    z: number,
    x: number,
    y: number,
    style: string,
    epoch: number
  ): Promise<MapTileFetchResult> {
    const db = await this.openDb();
    if (db && epoch === this.clearEpoch) {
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
    if (epoch === this.clearEpoch) {
      const record: StoredTileRecord = {
        key: MapTileCache.makeKey(z, x, y, style),
        bytes: new Uint8Array(bytes),
        timestamp: Date.now(),
      };
      this.memorySet(record);
      this.scheduleIdbWrite(record);
    }
    return { bytes, source: 'network' };
  }

  async clear(): Promise<void> {
    this.clearEpoch += 1;
    this.clearBatchTimer();
    this.pendingIdbWrites.clear();
    this.inFlight.clear();
    this.memory.clear();
    this.memoryBytes = 0;
    const generation = this.dbGeneration;
    await this.enqueueIdbWrite(async () => {
      if (generation !== this.dbGeneration) return;
      const db = await this.openDb();
      if (!db || generation !== this.dbGeneration) return;

      await new Promise<void>((resolve) => {
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          resolve();
        };
        try {
          const tx = db.transaction(this.storeName, 'readwrite');
          const store = tx.objectStore(this.storeName);
          tx.oncomplete = finish;
          tx.onerror = finish;
          tx.onabort = finish;
          const req = store.clear();
          if (req) {
            req.onerror = finish;
          }
        } catch {
          finish();
        }
      });
    });
  }

  close(): void {
    this.clearBatchTimer();
    const pendingBatch =
      this.pendingIdbWrites.size > 0 ? Array.from(this.pendingIdbWrites.values()) : null;
    this.pendingIdbWrites.clear();

    this.dbGeneration += 1;
    const db = this.dbInstance;
    this.dbInstance = null;
    this.dbPromise = null;

    if (db) {
      if (pendingBatch) {
        try {
          const tx = db.transaction(this.storeName, 'readwrite');
          const store = tx.objectStore(this.storeName);
          tx.onerror = () => {};
          tx.onabort = () => {};
          for (const record of pendingBatch) {
            const req = store.put(record);
            if (req) {
              req.onerror = () => {};
            }
          }
        } catch {
          // ignore errors if db is already closing/closed
        }
      }
      try {
        db.close();
      } catch {
        // ignore close errors
      }
    }
  }
}
