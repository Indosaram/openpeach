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
});
