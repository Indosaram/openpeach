import { afterEach, describe, expect, test } from 'bun:test';
import { createIndexedDBWasmByteCache } from '../src/swiftwasm-runtime';

interface FakeRequest {
  result: unknown;
  error: Error | null;
  onsuccess: (() => void) | null;
  onerror: (() => void) | null;
  onupgradeneeded: (() => void) | null;
}

function createFakeIndexedDB(failuresBeforeSuccess: number) {
  const records = new Map<string, unknown>();
  const stores = new Set<string>();
  let openCalls = 0;

  const db = {
    objectStoreNames: { contains: (name: string) => stores.has(name) },
    createObjectStore: (name: string) => {
      stores.add(name);
    },
    transaction: () => {
      const tx = {
        oncomplete: null as (() => void) | null,
        onerror: null as (() => void) | null,
        onabort: null as (() => void) | null,
        objectStore: () => ({
          get: (url: string) => {
            const req: FakeRequest = {
              result: undefined,
              error: null,
              onsuccess: null,
              onerror: null,
              onupgradeneeded: null,
            };
            queueMicrotask(() => {
              req.result = records.get(url);
              req.onsuccess?.();
            });
            return req;
          },
          put: (record: { url: string }) => {
            records.set(record.url, record);
            queueMicrotask(() => tx.oncomplete?.());
          },
        }),
      };
      return tx;
    },
  };

  const factory = {
    open: () => {
      openCalls += 1;
      const fail = openCalls <= failuresBeforeSuccess;
      const req: FakeRequest = {
        result: null,
        error: null,
        onsuccess: null,
        onerror: null,
        onupgradeneeded: null,
      };
      queueMicrotask(() => {
        if (fail) {
          req.error = new Error('UnknownError: transient open failure');
          req.onerror?.();
          return;
        }
        req.result = db;
        req.onupgradeneeded?.();
        req.onsuccess?.();
      });
      return req;
    },
  };

  return { factory, openCount: () => openCalls };
}

const WASM_BYTES = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);

describe('IndexedDBWasmByteCache open failure recovery', () => {
  afterEach(() => {
    Reflect.deleteProperty(globalThis, 'indexedDB');
  });

  test('retries indexedDB.open after a transient failure instead of caching null', async () => {
    const fake = createFakeIndexedDB(1);
    Object.defineProperty(globalThis, 'indexedDB', { value: fake.factory, configurable: true });
    const cache = createIndexedDBWasmByteCache({ dbName: 'op-idb-retry-test' });
    const url = 'https://example.test/app.wasm';

    expect(await cache.getByUrl(url)).toBeNull();
    expect(fake.openCount()).toBe(1);

    await cache.put({
      cacheKey: 'k1',
      url,
      etag: '"e1"',
      sha256: null,
      bytes: WASM_BYTES,
      byteLength: WASM_BYTES.byteLength,
      storedAt: 1,
    });
    expect(fake.openCount()).toBe(2);

    const hit = await cache.getByUrl(url);
    expect(hit?.byteLength).toBe(WASM_BYTES.byteLength);
    expect(fake.openCount()).toBe(2);
  });
});
