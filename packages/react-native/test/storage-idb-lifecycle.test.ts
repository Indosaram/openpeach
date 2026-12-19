import { afterEach, describe, expect, test } from 'bun:test';
import { createStorageBridges } from '../src/runtime/storage.ts';

const origIndexedDB = (globalThis as { indexedDB?: IDBFactory }).indexedDB;
const origLocalStorage = (globalThis as { localStorage?: Storage }).localStorage;

function createMemoryLocalStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(k: string) {
      return map.has(k) ? map.get(k)! : null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(k: string) {
      map.delete(k);
    },
    setItem(k: string, v: string) {
      map.set(k, v);
    },
  };
}

function createMockIndexedDB(opts: {
  failFirstOpen?: boolean;
  abortReadwriteTx?: boolean;
  onClose?: () => void;
}) {
  let openCalls = 0;
  const stores: Record<string, Map<string, string>> = {
    asyncStorage: new Map(),
    secureStore: new Map(),
  };

  const factory = {
    open(_name: string, _version?: number) {
      openCalls++;
      const req: Record<string, unknown> = {};
      queueMicrotask(() => {
        if (opts.failFirstOpen && openCalls === 1) {
          (req.onerror as (() => void) | undefined)?.();
          return;
        }
        const db = {
          objectStoreNames: {
            contains: (n: string) => n === 'asyncStorage' || n === 'secureStore',
          },
          close() {
            opts.onClose?.();
          },
          transaction(ns: string, mode: IDBTransactionMode) {
            const tx: Record<string, unknown> = {
              oncomplete: null,
              onabort: null,
              onerror: null,
              objectStore() {
                const map = stores[ns]!;
                return {
                  get(key: string) {
                    const r: Record<string, unknown> = { result: map.get(key) };
                    queueMicrotask(() => {
                      (r.onsuccess as (() => void) | undefined)?.();
                      (tx.oncomplete as (() => void) | undefined)?.();
                    });
                    return r;
                  },
                  put(val: string, key: string) {
                    const r: Record<string, unknown> = { result: key };
                    queueMicrotask(() => {
                      if (opts.abortReadwriteTx && mode === 'readwrite') {
                        // Fire req.onsuccess first, then abort transaction before commit
                        (r.onsuccess as (() => void) | undefined)?.();
                        queueMicrotask(() => {
                          (tx.onabort as (() => void) | undefined)?.();
                        });
                        return;
                      }
                      map.set(key, val);
                      (r.onsuccess as (() => void) | undefined)?.();
                      queueMicrotask(() => {
                        (tx.oncomplete as (() => void) | undefined)?.();
                      });
                    });
                    return r;
                  },
                  delete(key: string) {
                    const r: Record<string, unknown> = {};
                    queueMicrotask(() => {
                      map.delete(key);
                      (r.onsuccess as (() => void) | undefined)?.();
                      (tx.oncomplete as (() => void) | undefined)?.();
                    });
                    return r;
                  },
                  getAllKeys() {
                    const r: Record<string, unknown> = { result: Array.from(map.keys()) };
                    queueMicrotask(() => {
                      (r.onsuccess as (() => void) | undefined)?.();
                      (tx.oncomplete as (() => void) | undefined)?.();
                    });
                    return r;
                  },
                  clear() {
                    const r: Record<string, unknown> = {};
                    queueMicrotask(() => {
                      map.clear();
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

  return {
    factory: factory as unknown as IDBFactory,
    getOpenCalls: () => openCalls,
    stores,
  };
}

afterEach(() => {
  (globalThis as { indexedDB?: IDBFactory }).indexedDB = origIndexedDB;
  (globalThis as { localStorage?: Storage }).localStorage = origLocalStorage;
});

describe('IndexedDBDriver lifecycle & transaction invariants', () => {
  test('transient indexedDB.open() failure is not permanently cached across subsequent operations', async () => {
    const mock = createMockIndexedDB({ failFirstOpen: true });
    (globalThis as { indexedDB?: IDBFactory }).indexedDB = mock.factory;
    (globalThis as { localStorage?: Storage }).localStorage = createMemoryLocalStorage();

    const bridges = createStorageBridges({ mode: 'indexedDB', previewId: 'retry-test' });

    // First op fails open -> falls back to localStorage
    await bridges.AsyncStorage.setItem('k1', 'v1');
    expect(mock.getOpenCalls()).toBe(1);

    // Second op must retry indexedDB.open() and succeed on IndexedDB
    await bridges.AsyncStorage.setItem('k2', 'v2');
    expect(mock.getOpenCalls()).toBe(2);
    expect(mock.stores.asyncStorage.get('k2')).toBe('v2');
  });

  test('reload() closes the previously opened IDBDatabase handle', async () => {
    let closeCount = 0;
    const mock = createMockIndexedDB({ onClose: () => closeCount++ });
    (globalThis as { indexedDB?: IDBFactory }).indexedDB = mock.factory;

    const bridges = createStorageBridges({ mode: 'indexedDB', previewId: 'close-test' });
    await bridges.AsyncStorage.setItem('a', '1');
    expect(closeCount).toBe(0);

    await bridges.reload();
    expect(closeCount).toBe(1);
  });

  test('aborted readwrite transaction after req.onsuccess falls back to localStorage instead of silently losing write', async () => {
    const mock = createMockIndexedDB({ abortReadwriteTx: true });
    const ls = createMemoryLocalStorage();
    (globalThis as { indexedDB?: IDBFactory }).indexedDB = mock.factory;
    (globalThis as { localStorage?: Storage }).localStorage = ls;

    const bridges = createStorageBridges({ mode: 'indexedDB', previewId: 'abort-tx-test' });
    await bridges.AsyncStorage.setItem('critical', 'saved');

    // Because IndexedDB tx aborted, fallback localStorage must hold the value
    expect(ls.getItem('openpeach:abort-tx-test:asyncStorage:critical')).toBe('saved');
  });
});
