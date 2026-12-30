import { afterAll, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MapTileCache, resolveMapTile } from '../src/map-renderer.ts';

const tileBytes = (seed: number) => new Uint8Array(200).fill(seed);

function countingFetch() {
  const calls: string[] = [];
  const fetchImpl = (async (url: string) => {
    calls.push(String(url));
    const seed = calls.length;
    return new Response(tileBytes(seed), { status: 200 });
  }) as unknown as typeof fetch;
  return { calls, fetchImpl };
}

describe('MapTileCache memory bound and request dedupe', () => {
  test('concurrent requests for the same tile share one network fetch', async () => {
    const { calls, fetchImpl } = countingFetch();
    const cache = new MapTileCache({ indexedDB: null, fetchImpl });
    const [a, b, c] = await Promise.all([
      cache.fetchTile(12, 3492, 1587),
      cache.fetchTile(12, 3492, 1587),
      cache.fetchTile(12, 3492, 1587),
    ]);
    expect(calls.length).toBe(1);
    expect(a.bytes).toEqual(b.bytes);
    expect(c.source).toBe('network');
    expect((await cache.fetchTile(12, 3492, 1587)).source).toBe('memory');
    expect(calls.length).toBe(1);
  });

  test('evicts least-recently-used tiles past the entry and byte limits', async () => {
    const { calls, fetchImpl } = countingFetch();
    const cache = new MapTileCache({ indexedDB: null, fetchImpl, maxMemoryEntries: 2 });
    await cache.fetchTile(1, 0, 0);
    await cache.fetchTile(1, 0, 1);
    expect((await cache.fetchTile(1, 0, 0)).source).toBe('memory'); // 0/0 is now most recent
    await cache.fetchTile(1, 1, 0); // evicts 0/1
    expect(cache.memoryStats).toEqual({ entries: 2, bytes: 400 });
    expect((await cache.fetchTile(1, 0, 0)).source).toBe('memory');
    expect((await cache.fetchTile(1, 0, 1)).source).toBe('network');
    expect(calls.length).toBe(4);

    const byteBound = new MapTileCache({ indexedDB: null, fetchImpl, maxMemoryBytes: 450 });
    for (let x = 0; x < 5; x++) await byteBound.fetchTile(2, x, 0);
    expect(byteBound.memoryStats).toEqual({ entries: 2, bytes: 400 });
  });
});

interface MockIdbControl {
  indexedDB: IDBFactory;
  store: Map<string, { key: string; bytes: Uint8Array; timestamp: number }>;
  getReadwriteTxCount: () => number;
  getPutOpCount: () => number;
  setFailNextWriteTx: (fail: boolean) => void;
}

function createLatencyMockIndexedDB(commitDelayMs = 15): MockIdbControl {
  const store = new Map<string, { key: string; bytes: Uint8Array; timestamp: number }>();
  let readwriteTxCount = 0;
  let putOpCount = 0;
  let failNextWriteTx = false;

  const indexedDB = {
    open(_name: string) {
      const openReq: Record<string, unknown> = {
        result: null,
        error: null,
        onsuccess: null,
        onerror: null,
        onupgradeneeded: null,
      };
      queueMicrotask(() => {
        const db = {
          objectStoreNames: { contains: () => true },
          createObjectStore: () => ({}),
          close: () => {},
          transaction: (_storeName: string, mode: IDBTransactionMode = 'readonly') => {
            const tx: {
              oncomplete?: (() => void) | null;
              onerror?: (() => void) | null;
              onabort?: (() => void) | null;
              objectStore: () => unknown;
            } = {
              oncomplete: null,
              onerror: null,
              onabort: null,
              objectStore: () => ({
                get: (key: string) => {
                  const req: {
                    result?: unknown;
                    onsuccess?: (() => void) | null;
                    onerror?: (() => void) | null;
                  } = { result: store.get(key) };
                  queueMicrotask(() => req.onsuccess?.());
                  return req;
                },
                put: (record: { key: string; bytes: Uint8Array; timestamp: number }) => {
                  putOpCount += 1;
                  stagedOps.push(() => store.set(record.key, record));
                  return { onerror: null };
                },
                delete: (key: string) => {
                  stagedOps.push(() => store.delete(key));
                  return { onerror: null };
                },
                clear: () => {
                  stagedOps.push(() => store.clear());
                  return { onerror: null };
                },
              }),
            };

            const stagedOps: Array<() => void> = [];
            if (mode === 'readwrite') {
              readwriteTxCount += 1;
              const shouldFail = failNextWriteTx;
              if (shouldFail) failNextWriteTx = false;
              const commit = () => {
                if (shouldFail) {
                  tx.onerror?.();
                  tx.onabort?.();
                  return;
                }
                for (const op of stagedOps) op();
                tx.oncomplete?.();
              };
              if (commitDelayMs > 0) {
                setTimeout(commit, commitDelayMs);
              } else {
                queueMicrotask(commit);
              }
            }
            return tx;
          },
        };
        openReq.result = db;
        (openReq.onsuccess as (() => void) | null)?.();
      });
      return openReq as unknown as IDBOpenDBRequest;
    },
  } as unknown as IDBFactory;

  return {
    indexedDB,
    store,
    getReadwriteTxCount: () => readwriteTxCount,
    getPutOpCount: () => putOpCount,
    setFailNextWriteTx: (fail: boolean) => {
      failNextWriteTx = fail;
    },
  };
}

describe('MapTileCache non-blocking RAM return & micro-batched IDB persistence', () => {
  test('64 concurrent loadTile misses return right after network RTT and persist in 1-2 batched IDB tx', async () => {
    const idb = createLatencyMockIndexedDB(15);
    const networkRttMs = 40;
    let networkCalls = 0;
    const fetchImpl = (async (url: string) => {
      networkCalls += 1;
      await Bun.sleep(networkRttMs);
      const seed = (networkCalls % 250) + 1;
      return new Response(tileBytes(seed), { status: 200, headers: { 'x-url': String(url) } });
    }) as unknown as typeof fetch;

    const cache = new MapTileCache({
      indexedDB: idb.indexedDB,
      fetchImpl,
      idbBatchFlushMs: 10,
      idbBatchMaxSize: 64,
    });

    const t0 = performance.now();
    const results = await Promise.all(
      Array.from({ length: 64 }, (_, i) => cache.fetchTile(14, 1000 + i, 2000))
    );
    const elapsedMs = performance.now() - t0;

    expect(results.length).toBe(64);
    expect(results.every((r) => r.source === 'network')).toBe(true);
    expect(networkCalls).toBe(64);
    // Unblocked return: ~40ms RTT instead of 40ms + 64*15ms (~1000ms) serialized IDB commits
    expect(elapsedMs).toBeLessThan(300);

    // Immediate RAM hits available synchronously after network return
    expect((await cache.fetchTile(14, 1000, 2000)).source).toBe('memory');
    expect(networkCalls).toBe(64);

    // Wait for background micro-batch to persist
    await cache.flush();
    expect(idb.store.size).toBe(64);
    expect(idb.getPutOpCount()).toBe(64);
    expect(idb.getReadwriteTxCount()).toBeGreaterThanOrEqual(1);
    expect(idb.getReadwriteTxCount()).toBeLessThanOrEqual(2);
    cache.close();

    // Cold instance reads all 64 tiles from IndexedDB with 0 network calls
    const coldCache = new MapTileCache({ indexedDB: idb.indexedDB, fetchImpl });
    const coldResults = await Promise.all(
      Array.from({ length: 64 }, (_, i) => coldCache.fetchTile(14, 1000 + i, 2000))
    );
    expect(coldResults.every((r) => r.source === 'indexeddb')).toBe(true);
    expect(networkCalls).toBe(64);
    coldCache.close();
  });

  test('clear() and delete() racing pending micro-batched writes never resurrect deleted tiles', async () => {
    const idb = createLatencyMockIndexedDB(5);
    const { fetchImpl } = countingFetch();
    const cache = new MapTileCache({
      indexedDB: idb.indexedDB,
      fetchImpl,
      idbBatchFlushMs: 50,
      idbBatchMaxSize: 64,
    });

    // Populate pending micro-batch without flushing
    await Promise.all([
      cache.fetchTile(10, 1, 1),
      cache.fetchTile(10, 2, 2),
      cache.fetchTile(10, 3, 3),
    ]);
    expect(idb.store.size).toBe(0);

    // delete() removes one pending tile before batch flushes
    await cache.delete(10, 2, 2);
    await cache.flush();
    expect(idb.store.has(MapTileCache.makeKey(10, 2, 2))).toBe(false);
    expect(idb.store.has(MapTileCache.makeKey(10, 1, 1))).toBe(true);
    expect(idb.store.has(MapTileCache.makeKey(10, 3, 3))).toBe(true);

    // Queue more tiles, then race clear() before batch timer fires
    await Promise.all([cache.fetchTile(10, 4, 4), cache.fetchTile(10, 5, 5)]);
    await cache.clear();

    // Wait past the batch flush interval to verify no stale buffered writes resurrect
    await Bun.sleep(70);
    await cache.flush();
    expect(idb.store.size).toBe(0);
    expect(cache.memoryStats.entries).toBe(0);
    expect(await cache.get(10, 4, 4)).toBeNull();
    cache.close();
  });

  test('errored IDB transaction during background batch causes zero unhandled rejections and preserves RAM LRU', async () => {
    const idb = createLatencyMockIndexedDB(5);
    const { fetchImpl } = countingFetch();
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);

    const cache = new MapTileCache({
      indexedDB: idb.indexedDB,
      fetchImpl,
      idbBatchFlushMs: 5,
      idbBatchMaxSize: 64,
    });

    try {
      idb.setFailNextWriteTx(true);
      await Promise.all([cache.fetchTile(11, 1, 1), cache.fetchTile(11, 1, 2)]);
      await cache.flush();
      await Bun.sleep(15);

      expect(unhandled.length).toBe(0);
      // Failed IDB tx did not commit to store, but RAM LRU hits remain intact
      expect(idb.store.size).toBe(0);
      expect((await cache.fetchTile(11, 1, 1)).source).toBe('memory');
      expect((await cache.fetchTile(11, 1, 2)).source).toBe('memory');

      // Subsequent batch succeeds cleanly
      await cache.fetchTile(11, 1, 3);
      await cache.flush();
      expect(idb.store.has(MapTileCache.makeKey(11, 1, 3))).toBe(true);
      expect(unhandled.length).toBe(0);
    } finally {
      process.off('unhandledRejection', onUnhandled);
      cache.close();
    }
  });

  test('slow network + offline/dropped fetch fallback preserves cached tiles and rejects uncached cleanly', async () => {
    const idb = createLatencyMockIndexedDB(5);
    let offline = false;
    let calls = 0;
    const fetchImpl = (async () => {
      calls += 1;
      await Bun.sleep(20);
      if (offline) {
        throw new TypeError('Failed to fetch: offline');
      }
      return new Response(tileBytes(42), { status: 200 });
    }) as unknown as typeof fetch;

    const cache = new MapTileCache({
      indexedDB: idb.indexedDB,
      fetchImpl,
      idbBatchFlushMs: 5,
    });

    const first = await cache.fetchTile(8, 10, 20);
    expect(first.source).toBe('network');
    await cache.flush();
    cache.close();

    // Go offline: cold cache still serves persisted tile from IndexedDB, while uncached tile rejects cleanly
    offline = true;
    const offlineCache = new MapTileCache({ indexedDB: idb.indexedDB, fetchImpl });
    const cached = await offlineCache.fetchTile(8, 10, 20);
    expect(cached.source).toBe('indexeddb');
    expect(cached.bytes).toEqual(tileBytes(42));
    expect(calls).toBe(1);

    await expect(offlineCache.fetchTile(8, 99, 99)).rejects.toThrow('Failed to fetch: offline');
    // Failed fetch does not poison inFlight or memory
    expect(offlineCache.memoryStats.entries).toBe(1);
    offlineCache.close();
  });
});

describe('resolveMapTile request dedupe', () => {
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-map-dedupe-'));
  let hits = 0;
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch() {
      hits += 1;
      return new Response(tileBytes(7), { headers: { 'Content-Type': 'image/png' } });
    },
  });
  afterAll(() => {
    server.stop(true);
    fs.rmSync(cacheDir, { recursive: true, force: true });
  });

  test('concurrent resolves of one uncached tile hit the upstream server once', async () => {
    const opts = {
      z: 5,
      x: 10,
      y: 12,
      cacheDir,
      tileUrlTemplate: `http://127.0.0.1:${server.port}/{z}/{x}/{y}.png`,
    };
    const results = await Promise.all([resolveMapTile(opts), resolveMapTile(opts), resolveMapTile(opts)]);
    expect(hits).toBe(1);
    expect(results.every((r) => r.source === 'network')).toBe(true);
    expect((await resolveMapTile(opts)).source).toBe('cache');
    expect(hits).toBe(1);
  });
});
