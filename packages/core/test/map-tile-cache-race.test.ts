import { describe, expect, test } from 'bun:test';
import { MapTileCache } from '../src/map-tile-cache.ts';

function createDeferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (err: unknown) => void;
} {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeTileBytes(fill: number, len = 128): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(new ArrayBuffer(len));
  bytes.fill(fill);
  return bytes;
}

function asFetch(fn: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>): typeof fetch {
  return Object.assign(fn, { preconnect: () => {} });
}

describe('MapTileCache concurrency & lifecycle invariants', () => {
  test('in-flight fetchTile started before clear() must not resurrect stale tile into memory cache', async () => {
    const staleTile = makeTileBytes(1);
    const gate = createDeferred<Response>();

    const fetchImpl = asFetch(async () => gate.promise);
    const cache = new MapTileCache({ indexedDB: null, fetchImpl });

    const pending = cache.fetchTile(12, 34, 56, 'standard');
    await cache.clear();

    gate.resolve(new Response(staleTile, { status: 200 }));
    await pending;

    expect(cache.memoryStats.entries).toBe(0);
    expect(await cache.get(12, 34, 56, 'standard')).toBeNull();
  });

  test('close() called while openDb() is pending closes the IDBDatabase when open completes', async () => {
    let closeCalls = 0;
    let triggerOpenSuccess: (() => void) | null = null;

    const fakeDb = {
      objectStoreNames: { contains: () => true },
      createObjectStore: () => ({}),
      transaction: () => {
        throw new Error('transaction should not be called on closed db');
      },
      close: () => {
        closeCalls += 1;
      },
    } as unknown as IDBDatabase;

    const fakeIndexedDB = {
      open: () => {
        const req: {
          result?: IDBDatabase;
          onsuccess?: (() => void) | null;
          onerror?: (() => void) | null;
          onupgradeneeded?: (() => void) | null;
        } = {};
        triggerOpenSuccess = () => {
          req.result = fakeDb;
          req.onsuccess?.();
        };
        return req as unknown as IDBOpenDBRequest;
      },
    } as unknown as IDBFactory;

    const cache = new MapTileCache({
      indexedDB: fakeIndexedDB,
      fetchImpl: asFetch(async () => new Response(makeTileBytes(2), { status: 200 })),
    });

    // Kick off get() -> openDb() stays pending
    const getPromise = cache.get(1, 2, 3);
    // Close while openDb() is still pending
    cache.close();
    // Now IndexedDB open finishes
    expect(triggerOpenSuccess).not.toBeNull();
    triggerOpenSuccess!();

    const result = await getPromise;
    expect(result).toBeNull();
    expect(closeCalls).toBe(1);
  });

  test('put() called while clear() IDB store.clear() is pending must not be wiped from IndexedDB', async () => {
    const idbStore = new Map<string, unknown>();
    let releaseClearTx: (() => void) | null = null;
    const clearStarted = createDeferred<void>();

    const fakeDb = {
      objectStoreNames: { contains: () => true },
      createObjectStore: () => ({}),
      close: () => {},
      transaction: (_storeName: string, _mode: string) => {
        const tx: {
          oncomplete?: (() => void) | null;
          onerror?: (() => void) | null;
          objectStore: () => {
            clear: () => { onerror?: (() => void) | null };
            put: (record: { key: string }) => { onerror?: (() => void) | null };
            get: (key: string) => { result?: unknown; onsuccess?: (() => void) | null; onerror?: (() => void) | null };
          };
        } = {
          objectStore: () => ({
            clear: () => {
              clearStarted.resolve();
              releaseClearTx = () => {
                idbStore.clear();
                tx.oncomplete?.();
              };
              return {};
            },
            put: (record: { key: string }) => {
              idbStore.set(record.key, record);
              queueMicrotask(() => tx.oncomplete?.());
              return {};
            },
            get: (key: string) => {
              const req: { result?: unknown; onsuccess?: (() => void) | null; onerror?: (() => void) | null } = {
                result: idbStore.get(key),
              };
              queueMicrotask(() => req.onsuccess?.());
              return req;
            },
          }),
        };
        return tx;
      },
    } as unknown as IDBDatabase;

    const fakeIndexedDB = {
      open: () => {
        const req: {
          result?: IDBDatabase;
          onsuccess?: (() => void) | null;
          onerror?: (() => void) | null;
          onupgradeneeded?: (() => void) | null;
        } = {};
        queueMicrotask(() => {
          req.result = fakeDb;
          req.onsuccess?.();
        });
        return req as unknown as IDBOpenDBRequest;
      },
    } as unknown as IDBFactory;

    const cache = new MapTileCache({
      indexedDB: fakeIndexedDB,
      fetchImpl: asFetch(async () => new Response(makeTileBytes(1), { status: 200 })),
    });

    // Seed old tile
    await cache.put(1, 2, 3, makeTileBytes(1));
    expect(idbStore.size).toBe(1);

    // Start clear() — memory clears immediately, IDB clear transaction is gated
    const clearPromise = cache.clear();
    await clearStarted.promise;

    // Insert a brand-new post-clear tile while clear()'s IDB transaction is still in flight
    const putPromise = cache.put(9, 8, 7, makeTileBytes(9));
    // Flush microtasks so an unserialized put() runs before clear()'s transaction finishes
    await Promise.resolve();
    await Promise.resolve();

    // Allow clear()'s IDB transaction to finish
    releaseClearTx!();
    await Promise.all([clearPromise, putPromise]);

    // Post-clear tile MUST survive in IndexedDB (not wiped by the earlier clear!)
    expect(idbStore.has(MapTileCache.makeKey(9, 8, 7, 'standard'))).toBe(true);
    cache.close();
  });
});
