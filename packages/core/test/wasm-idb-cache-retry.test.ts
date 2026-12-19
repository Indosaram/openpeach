import { afterEach, describe, expect, test } from 'bun:test';
import { IndexedDBWasmByteCache } from '../src/swiftwasm-runtime.ts';

const origIndexedDB = (globalThis as { indexedDB?: IDBFactory }).indexedDB;

afterEach(() => {
  (globalThis as { indexedDB?: IDBFactory }).indexedDB = origIndexedDB;
});

describe('IndexedDBWasmByteCache openDb retry invariants', () => {
  test('transient indexedDB.open() error does not permanently disable the Wasm byte cache', async () => {
    let openCalls = 0;
    const records = new Map<string, unknown>();

    const mockFactory = {
      open(_name: string, _version?: number) {
        openCalls++;
        const req: Record<string, unknown> = {};
        queueMicrotask(() => {
          if (openCalls === 1) {
            (req.onerror as (() => void) | undefined)?.();
            return;
          }
          const db = {
            objectStoreNames: { contains: () => true },
            transaction(_storeName: string, _mode: IDBTransactionMode) {
              const tx: Record<string, unknown> = {
                objectStore() {
                  return {
                    get(key: string) {
                      const r: Record<string, unknown> = { result: records.get(key) };
                      queueMicrotask(() => (r.onsuccess as (() => void) | undefined)?.());
                      return r;
                    },
                    put(record: { url: string }) {
                      const r: Record<string, unknown> = {};
                      records.set(record.url, record);
                      queueMicrotask(() => {
                        (r.onsuccess as (() => void) | undefined)?.();
                        (tx.oncomplete as (() => void) | undefined)?.();
                      });
                      return r;
                    },
                  };
                },
              };
              return tx;
            },
          };
          req.result = db;
          (req.onsuccess as (() => void) | undefined)?.();
        });
        return req;
      },
    };

    (globalThis as { indexedDB?: IDBFactory }).indexedDB = mockFactory as unknown as IDBFactory;

    const cache = new IndexedDBWasmByteCache('test-wasm-retry-db');

    // First call hits transient open error -> returns null
    expect(await cache.getByUrl('https://cdn.example/app.wasm')).toBeNull();
    expect(openCalls).toBe(1);

    // Subsequent put/get must retry openDb() and succeed
    const bytes = new Uint8Array([0x00, 0x61, 0x73, 0x6d]);
    await cache.put({
      cacheKey: 'k1',
      url: 'https://cdn.example/app.wasm',
      etag: '"v1"',
      sha256: 'abc',
      bytes,
      byteLength: bytes.byteLength,
      storedAt: Date.now(),
    });
    expect(openCalls).toBe(2);

    const hit = await cache.getByUrl('https://cdn.example/app.wasm');
    expect(hit).not.toBeNull();
    expect(hit?.byteLength).toBe(4);
  });
});
