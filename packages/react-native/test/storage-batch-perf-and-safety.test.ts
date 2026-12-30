import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, test } from 'bun:test';
import { createStorageBridges } from '../src/runtime/storage.ts';

type Ns = 'asyncStorage' | 'secureStore';

const tempDirs: string[] = [];
const origIndexedDB = (globalThis as { indexedDB?: IDBFactory }).indexedDB;
const origLocalStorage = (globalThis as { localStorage?: Storage }).localStorage;

function makeTempDir(prefix = 'openpeach-storage-batch-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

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

interface BatchMockIDB {
  factory: IDBFactory;
  stores: Record<Ns, Map<string, string>>;
  getTxCount: () => number;
  resetTxCount: () => void;
  getOpenCount: () => number;
  dropActiveConnection: (opts?: { fireOnClose?: boolean }) => void;
}

/**
 * Spec-faithful multi-request mock IndexedDB:
 * - Tracks exact `db.transaction()` calls (`txCount`)
 * - Executes all queued requests in a transaction before firing `tx.oncomplete` once
 * - Supports simulating dropped/closed connections (`InvalidStateError` + `db.onclose`)
 */
function createBatchMockIDB(): BatchMockIDB {
  const stores: Record<Ns, Map<string, string>> = {
    asyncStorage: new Map(),
    secureStore: new Map(),
  };
  let txCount = 0;
  let openCount = 0;
  let activeConn: { closed: boolean; onclose: (() => void) | null } | null = null;

  const factory = {
    open(_name: string, _version?: number) {
      openCount++;
      const conn = { closed: false, onclose: null as (() => void) | null };
      activeConn = conn;
      const req: Record<string, unknown> = {
        onsuccess: null,
        onerror: null,
        onupgradeneeded: null,
      };
      queueMicrotask(() => {
        const db: Record<string, unknown> = {
          objectStoreNames: {
            contains: (n: string) => n === 'asyncStorage' || n === 'secureStore',
          },
          createObjectStore: () => ({}),
          get onclose() {
            return conn.onclose;
          },
          set onclose(fn: (() => void) | null) {
            conn.onclose = fn;
          },
          onversionchange: null,
          close() {
            conn.closed = true;
          },
          transaction(ns: Ns, _mode: IDBTransactionMode) {
            if (conn.closed) {
              throw new Error('InvalidStateError: The database connection is closing.');
            }
            txCount++;
            const map = stores[ns];
            const tx: Record<string, unknown> = {
              oncomplete: null,
              onabort: null,
              onerror: null,
            };
            const pendingReqs: Array<() => void> = [];
            let completionScheduled = false;

            const scheduleFinish = () => {
              if (completionScheduled) return;
              completionScheduled = true;
              queueMicrotask(() => {
                for (const run of pendingReqs) run();
                queueMicrotask(() => {
                  (tx.oncomplete as (() => void) | null)?.();
                });
              });
            };

            const enqueue = <T>(exec: () => T) => {
              const r: Record<string, unknown> = {
                result: undefined,
                onsuccess: null,
                onerror: null,
              };
              pendingReqs.push(() => {
                r.result = exec();
                (r.onsuccess as (() => void) | null)?.();
              });
              scheduleFinish();
              return r;
            };

            tx.objectStore = () => ({
              get: (key: string) => enqueue(() => map.get(key)),
              put: (val: string, key: string) =>
                enqueue(() => {
                  map.set(key, val);
                  return key;
                }),
              delete: (key: string) =>
                enqueue(() => {
                  map.delete(key);
                  return undefined;
                }),
              getAllKeys: () => enqueue(() => Array.from(map.keys())),
              clear: () =>
                enqueue(() => {
                  map.clear();
                  return undefined;
                }),
            });

            return tx;
          },
        };
        req.result = db;
        (req.onsuccess as (() => void) | null)?.();
      });
      return req;
    },
  };

  return {
    factory: factory as unknown as IDBFactory,
    stores,
    getTxCount: () => txCount,
    resetTxCount: () => {
      txCount = 0;
    },
    getOpenCount: () => openCount,
    dropActiveConnection: (opts = {}) => {
      if (!activeConn) return;
      activeConn.closed = true;
      if (opts.fireOnClose) {
        activeConn.onclose?.();
      }
    },
  };
}

afterEach(() => {
  (globalThis as { indexedDB?: IDBFactory }).indexedDB = origIndexedDB;
  (globalThis as { localStorage?: Storage }).localStorage = origLocalStorage;
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('Storage batching, coalesced atomic compact flush, and single-tx IDB', () => {
  test('API, callback, and error semantics parity for multi*, getAllKeys, clear, SecureStore, and legacy pretty JSON reads', async () => {
    const dir = makeTempDir();
    const persistPath = path.join(dir, 'legacy-pretty.json');

    // Seed with legacy pretty-printed JSON to verify backwards-compatible hydration
    fs.writeFileSync(
      persistPath,
      JSON.stringify(
        {
          asyncStorage: { legacy: 'hello', obj: JSON.stringify({ a: 1, nested: { x: 1 } }) },
          secureStore: { 'default::tok': 'secret-1' },
        },
        null,
        2
      ),
      'utf8'
    );

    const bridge = createStorageBridges({ mode: 'memory', persistPath });
    expect(await bridge.AsyncStorage.getItem('legacy')).toBe('hello');
    expect(await bridge.SecureStore.getItemAsync('tok')).toBe('secret-1');

    // Empty batches succeed and invoke callbacks with null errors
    let cbErrors: readonly (Error | null)[] | null | undefined = [new Error('unset')];
    let cbResult: readonly [string, string | null][] | undefined;
    const emptyGet = await bridge.AsyncStorage.multiGet([], (errs, res) => {
      cbErrors = errs;
      cbResult = res;
    });
    expect(emptyGet).toEqual([]);
    expect(cbErrors).toBeNull();
    expect(cbResult).toEqual([]);

    cbErrors = [new Error('unset')];
    await bridge.AsyncStorage.multiSet([], (errs) => {
      cbErrors = errs;
    });
    expect(cbErrors).toBeNull();

    cbErrors = [new Error('unset')];
    await bridge.AsyncStorage.multiRemove([], (errs) => {
      cbErrors = errs;
    });
    expect(cbErrors).toBeNull();

    cbErrors = [new Error('unset')];
    await bridge.AsyncStorage.multiMerge([], (errs) => {
      cbErrors = errs;
    });
    expect(cbErrors).toBeNull();

    // multiSet with duplicate keys applies last value; error callback receives [Error]
    await bridge.AsyncStorage.multiSet([
      ['dup', 'first'],
      ['dup', 'second'],
      ['k1', 'v1'],
    ]);
    expect(await bridge.AsyncStorage.multiGet(['dup', 'k1', 'missing'])).toEqual([
      ['dup', 'second'],
      ['k1', 'v1'],
      ['missing', null],
    ]);

    let capturedMultiErr: readonly (Error | null)[] | null | undefined;
    const badPairs: [string, string][] = [['ok', '1'], ['bad', 'x']];
    Reflect.set(badPairs[1], 1, 123);
    await expect(
      bridge.AsyncStorage.multiSet(badPairs, (errs) => {
        capturedMultiErr = errs;
      })
    ).rejects.toThrow(TypeError);
    expect(Array.isArray(capturedMultiErr)).toBe(true);
    expect(capturedMultiErr?.[0]).toBeInstanceOf(TypeError);
    expect(await bridge.AsyncStorage.getItem('ok')).toBeNull();

    // multiMerge deep-merges nested objects and persists compact JSON (no pretty-print newlines)
    await bridge.AsyncStorage.multiMerge([
      ['obj', JSON.stringify({ b: 2, nested: { y: 2 } })],
      ['obj', JSON.stringify({ c: 3 })],
    ]);
    expect(JSON.parse((await bridge.AsyncStorage.getItem('obj')) ?? '{}')).toEqual({
      a: 1,
      b: 2,
      c: 3,
      nested: { x: 1, y: 2 },
    });

    const rawOnDisk = fs.readFileSync(persistPath, 'utf8');
    expect(rawOnDisk.includes('\n')).toBe(false);
    expect(JSON.parse(rawOnDisk).asyncStorage.dup).toBe('second');

    // multiRemove + getAllKeys + clear do not touch SecureStore
    await bridge.AsyncStorage.multiRemove(['dup', 'k1']);
    expect([...(await bridge.AsyncStorage.getAllKeys())].sort()).toEqual(['legacy', 'obj']);
    await bridge.AsyncStorage.clear();
    expect(await bridge.AsyncStorage.getAllKeys()).toEqual([]);
    expect(await bridge.SecureStore.getItemAsync('tok')).toBe('secret-1');
  });

  test('Bad condition: 10,000-key store + multiSet(100) persists in a single flush and reloads cleanly', async () => {
    const dir = makeTempDir();
    const persistPath = path.join(dir, 'huge-store.json');

    const initial: Record<string, string> = {};
    for (let i = 0; i < 10_000; i++) {
      initial[`existing_${i}`] = `value_${i}_payload_0123456789`;
    }
    fs.writeFileSync(
      persistPath,
      JSON.stringify({ asyncStorage: initial, secureStore: {} }),
      'utf8'
    );

    const origBunWrite = Bun.write;
    let writeCalls = 0;
    (Bun as unknown as { write: typeof Bun.write }).write = ((...args: Parameters<typeof Bun.write>) => {
      writeCalls++;
      return origBunWrite(...args);
    }) as typeof Bun.write;

    try {
      const bridge = createStorageBridges({ mode: 'memory', persistPath });
      const batch: [string, string][] = Array.from({ length: 100 }, (_, i) => [
        `batch_${i}`,
        `val_${i}`,
      ]);
      await bridge.AsyncStorage.multiSet(batch);
      expect(writeCalls).toBe(1);

      const got = await bridge.AsyncStorage.multiGet(['existing_0', 'existing_9999', 'batch_0', 'batch_99']);
      expect(got).toEqual([
        ['existing_0', 'value_0_payload_0123456789'],
        ['existing_9999', 'value_9999_payload_0123456789'],
        ['batch_0', 'val_0'],
        ['batch_99', 'val_99'],
      ]);

      // Verify full persistence on fresh instance reload
      const reloaded = createStorageBridges({ mode: 'memory', persistPath });
      expect((await reloaded.AsyncStorage.getAllKeys()).length).toBe(10_100);
      expect(await reloaded.AsyncStorage.getItem('batch_50')).toBe('val_50');
    } finally {
      (Bun as unknown as { write: typeof Bun.write }).write = origBunWrite;
    }
  });

  test('Bad condition: 50 concurrent setItem calls coalesce to <= 2 flushes with strict post-await reload durability', async () => {
    const dir = makeTempDir();
    const persistPath = path.join(dir, 'concurrent-50.json');

    const origBunWrite = Bun.write;
    let writeCalls = 0;
    (Bun as unknown as { write: typeof Bun.write }).write = ((...args: Parameters<typeof Bun.write>) => {
      writeCalls++;
      return origBunWrite(...args);
    }) as typeof Bun.write;

    try {
      const bridge = createStorageBridges({ mode: 'memory', persistPath });
      await Promise.all(
        Array.from({ length: 50 }, (_, i) => bridge.AsyncStorage.setItem(`c_${i}`, `v_${i}`))
      );

      expect(writeCalls).toBeGreaterThanOrEqual(1);
      expect(writeCalls).toBeLessThanOrEqual(2);

      // Strict durability: immediately after Promise.all resolves, a fresh reload MUST see all 50 keys
      const reloaded = createStorageBridges({ mode: 'memory', persistPath });
      const pairs = await reloaded.AsyncStorage.multiGet(
        Array.from({ length: 50 }, (_, i) => `c_${i}`)
      );
      for (let i = 0; i < 50; i++) {
        expect(pairs[i]).toEqual([`c_${i}`, `v_${i}`]);
      }
    } finally {
      (Bun as unknown as { write: typeof Bun.write }).write = origBunWrite;
    }
  });

  test('Bad condition: interrupted/failed temp write leaves prior persistPath intact and cleans up temp file', async () => {
    const dir = makeTempDir();
    const persistPath = path.join(dir, 'atomic-safety.json');

    const bridge = createStorageBridges({ mode: 'memory', persistPath });
    await bridge.AsyncStorage.multiSet([
      ['keep_a', 'stable_1'],
      ['keep_b', 'stable_2'],
    ]);
    const beforeContent = fs.readFileSync(persistPath, 'utf8');

    const origBunWrite = Bun.write;
    (Bun as unknown as { write: typeof Bun.write }).write = (async (
      dest: Parameters<typeof Bun.write>[0],
      data: Parameters<typeof Bun.write>[1]
    ) => {
      if (typeof dest === 'string' && dest.endsWith('.tmp')) {
        // Simulate partial/truncated write followed by crash/ENOSPC error
        await origBunWrite(dest, '{"asyncStorage":{"truncated":');
        throw new Error('ENOSPC: simulated disk full during temp write');
      }
      return origBunWrite(dest, data);
    }) as typeof Bun.write;

    try {
      await expect(bridge.AsyncStorage.setItem('new_key', 'boom')).rejects.toThrow(
        /ENOSPC: simulated disk full/
      );

      // Prior persistPath must be byte-for-byte untouched and still reloadable
      expect(fs.readFileSync(persistPath, 'utf8')).toBe(beforeContent);
      const filesInDir = fs.readdirSync(dir);
      expect(filesInDir).toEqual(['atomic-safety.json']);

      const reloaded = createStorageBridges({ mode: 'memory', persistPath });
      expect(await reloaded.AsyncStorage.multiGet(['keep_a', 'keep_b', 'new_key'])).toEqual([
        ['keep_a', 'stable_1'],
        ['keep_b', 'stable_2'],
        ['new_key', null],
      ]);
    } finally {
      (Bun as unknown as { write: typeof Bun.write }).write = origBunWrite;
    }
  });

  test('Bad condition: 200-key IDB multiSet/multiGet/multiRemove each execute in txCount === 1', async () => {
    const mock = createBatchMockIDB();
    (globalThis as { indexedDB?: IDBFactory }).indexedDB = mock.factory;
    (globalThis as { localStorage?: Storage }).localStorage = createMemoryLocalStorage();

    const bridge = createStorageBridges({ mode: 'indexedDB', previewId: 'idb-batch-200' });
    const entries: [string, string][] = Array.from({ length: 200 }, (_, i) => [
      `idb_k_${i}`,
      `idb_v_${i}`,
    ]);
    const keys = entries.map(([k]) => k);

    // 1. multiSet(200) -> 1 transaction
    mock.resetTxCount();
    await bridge.AsyncStorage.multiSet(entries);
    expect(mock.getTxCount()).toBe(1);
    expect(mock.stores.asyncStorage.size).toBe(200);

    // 2. multiGet(200) -> 1 transaction
    mock.resetTxCount();
    const fetched = await bridge.AsyncStorage.multiGet(keys);
    expect(mock.getTxCount()).toBe(1);
    expect(fetched.length).toBe(200);
    expect(fetched[0]).toEqual(['idb_k_0', 'idb_v_0']);
    expect(fetched[199]).toEqual(['idb_k_199', 'idb_v_199']);

    // 3. multiRemove(200) -> 1 transaction
    mock.resetTxCount();
    await bridge.AsyncStorage.multiRemove(keys);
    expect(mock.getTxCount()).toBe(1);
    expect(mock.stores.asyncStorage.size).toBe(0);

    // 4. multiMerge(50) -> 2 transactions (1 readonly multiGet + 1 readwrite multiSet)
    const mergeSeed: [string, string][] = Array.from({ length: 50 }, (_, i) => [
      `m_${i}`,
      JSON.stringify({ a: i }),
    ]);
    await bridge.AsyncStorage.multiSet(mergeSeed);
    mock.resetTxCount();
    await bridge.AsyncStorage.multiMerge(
      Array.from({ length: 50 }, (_, i) => [`m_${i}`, JSON.stringify({ b: i * 2 })])
    );
    expect(mock.getTxCount()).toBe(2);
    expect(JSON.parse((await bridge.AsyncStorage.getItem('m_10')) ?? '{}')).toEqual({
      a: 10,
      b: 20,
    });
  });

  test('Bad condition: dropped/closed IDB connection automatically reopens and commits batch ops to IndexedDB', async () => {
    const mock = createBatchMockIDB();
    const ls = createMemoryLocalStorage();
    (globalThis as { indexedDB?: IDBFactory }).indexedDB = mock.factory;
    (globalThis as { localStorage?: Storage }).localStorage = ls;

    const bridge = createStorageBridges({ mode: 'indexedDB', previewId: 'idb-reopen' });
    await bridge.AsyncStorage.setItem('seed', '1');
    expect(mock.getOpenCount()).toBe(1);

    // Case A: connection drops silently (without firing onclose) -> db.transaction throws InvalidStateError
    mock.dropActiveConnection({ fireOnClose: false });
    await bridge.AsyncStorage.multiSet([
      ['recovered_1', 'a'],
      ['recovered_2', 'b'],
    ]);
    expect(mock.getOpenCount()).toBe(2);
    expect(mock.stores.asyncStorage.get('recovered_1')).toBe('a');
    expect(mock.stores.asyncStorage.get('recovered_2')).toBe('b');
    expect(ls.length).toBe(0);

    // Case B: browser fires db.onclose -> next multiGet reopens cleanly
    mock.dropActiveConnection({ fireOnClose: true });
    const got = await bridge.AsyncStorage.multiGet(['seed', 'recovered_1', 'recovered_2']);
    expect(mock.getOpenCount()).toBe(3);
    expect(got).toEqual([
      ['seed', '1'],
      ['recovered_1', 'a'],
      ['recovered_2', 'b'],
    ]);
  });
});
