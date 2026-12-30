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

  test('Hardening: failed flush rolls back uncommitted memory, blocks concurrent dirty reads, and recovers cleanly', async () => {
    const dir = makeTempDir();
    const persistPath = path.join(dir, 'rollback-recovery.json');

    const bridge = createStorageBridges({ mode: 'memory', persistPath });
    await bridge.AsyncStorage.multiSet([
      ['keep_a', 'stable_1'],
      ['keep_b', 'stable_2'],
    ]);

    const origBunWrite = Bun.write;
    let failWrites = true;
    (Bun as unknown as { write: typeof Bun.write }).write = (async (
      dest: Parameters<typeof Bun.write>[0],
      data: Parameters<typeof Bun.write>[1]
    ) => {
      if (failWrites && typeof dest === 'string' && dest.endsWith('.tmp')) {
        await origBunWrite(dest, '{"truncated":');
        await new Promise((r) => setTimeout(r, 10));
        throw new Error('ENOSPC: no space left on device');
      }
      return origBunWrite(dest, data);
    }) as typeof Bun.write;

    try {
      // Fire coalesced writes + concurrent reads while the failing flush is in-flight
      const pSetNew = bridge.AsyncStorage.setItem('new_key', 'uncommitted');
      const pOverwrite = bridge.AsyncStorage.setItem('keep_a', 'corrupted');
      const pRemove = bridge.AsyncStorage.removeItem('keep_b');
      const pConcurrentGetNew = bridge.AsyncStorage.getItem('new_key');
      const pConcurrentGetA = bridge.AsyncStorage.getItem('keep_a');
      const pConcurrentGetB = bridge.AsyncStorage.getItem('keep_b');

      const [rSetNew, rOverwrite, rRemove] = await Promise.allSettled([
        pSetNew,
        pOverwrite,
        pRemove,
      ]);
      expect(rSetNew.status).toBe('rejected');
      expect(rOverwrite.status).toBe('rejected');
      expect(rRemove.status).toBe('rejected');
      expect(String((rSetNew as PromiseRejectedResult).reason)).toMatch(/ENOSPC/);
      expect(String((rOverwrite as PromiseRejectedResult).reason)).toMatch(/ENOSPC/);
      expect(String((rRemove as PromiseRejectedResult).reason)).toMatch(/ENOSPC/);

      // Concurrent reads must NEVER observe uncommitted values from the failed flush
      expect(await pConcurrentGetNew).toBeNull();
      expect(await pConcurrentGetA).toBe('stable_1');
      expect(await pConcurrentGetB).toBe('stable_2');

      // Temp file cleaned up
      expect(fs.readdirSync(dir)).toEqual(['rollback-recovery.json']);

      // Subsequent write after disk recovers must succeed without wedging or persisting rolled-back keys
      failWrites = false;
      await bridge.AsyncStorage.setItem('recovered', 'ok');
      expect(await bridge.AsyncStorage.multiGet(['keep_a', 'keep_b', 'new_key', 'recovered'])).toEqual([
        ['keep_a', 'stable_1'],
        ['keep_b', 'stable_2'],
        ['new_key', null],
        ['recovered', 'ok'],
      ]);

      const reloaded = createStorageBridges({ mode: 'memory', persistPath });
      expect(await reloaded.AsyncStorage.multiGet(['keep_a', 'keep_b', 'new_key', 'recovered'])).toEqual([
        ['keep_a', 'stable_1'],
        ['keep_b', 'stable_2'],
        ['new_key', null],
        ['recovered', 'ok'],
      ]);
    } finally {
      (Bun as unknown as { write: typeof Bun.write }).write = origBunWrite;
    }
  });

  test('Hardening: failed in-flight flush rolls back only its batch while preserving newer queued write', async () => {
    const dir = makeTempDir();
    const persistPath = path.join(dir, 'inflight-partial-fail.json');

    const bridge = createStorageBridges({ mode: 'memory', persistPath });
    await bridge.AsyncStorage.setItem('base', 'v0');

    const origBunWrite = Bun.write;
    let writeAttempt = 0;
    let releaseFirstWrite!: () => void;
    let markFirstWriteStarted!: () => void;
    const firstWriteStarted = new Promise<void>((r) => {
      markFirstWriteStarted = r;
    });
    const firstWriteGate = new Promise<void>((r) => {
      releaseFirstWrite = r;
    });

    (Bun as unknown as { write: typeof Bun.write }).write = (async (
      dest: Parameters<typeof Bun.write>[0],
      data: Parameters<typeof Bun.write>[1]
    ) => {
      if (typeof dest === 'string' && dest.endsWith('.tmp')) {
        writeAttempt++;
        if (writeAttempt === 1) {
          markFirstWriteStarted();
          await firstWriteGate;
          throw new Error('ENOSPC: first flush failed');
        }
      }
      return origBunWrite(dest, data);
    }) as typeof Bun.write;

    try {
      const pWriteA = bridge.AsyncStorage.setItem('a_failed', 'bad');
      await firstWriteStarted;

      // Queue Write B while Write A's flush is in-flight
      const pWriteB = bridge.AsyncStorage.setItem('b_succeeded', 'good');
      releaseFirstWrite();

      await expect(pWriteA).rejects.toThrow(/first flush failed/);
      await pWriteB;

      expect(await bridge.AsyncStorage.multiGet(['base', 'a_failed', 'b_succeeded'])).toEqual([
        ['base', 'v0'],
        ['a_failed', null],
        ['b_succeeded', 'good'],
      ]);

      const reloaded = createStorageBridges({ mode: 'memory', persistPath });
      expect(await reloaded.AsyncStorage.multiGet(['base', 'a_failed', 'b_succeeded'])).toEqual([
        ['base', 'v0'],
        ['a_failed', null],
        ['b_succeeded', 'good'],
      ]);
    } finally {
      (Bun as unknown as { write: typeof Bun.write }).write = origBunWrite;
    }
  });

  test('Hardening: read-only directory (EACCES) fails deterministically, rolls back, and recovers after chmod', async () => {
    const dir = makeTempDir();
    const persistPath = path.join(dir, 'eacces.json');

    const bridge = createStorageBridges({ mode: 'memory', persistPath });
    await bridge.AsyncStorage.setItem('initial', 'ok');

    // Skip chmod assertion if running as root (uid 0 ignores 0o555)
    if (typeof process.getuid === 'function' && process.getuid() === 0) {
      return;
    }

    fs.chmodSync(dir, 0o555);
    try {
      await expect(bridge.AsyncStorage.setItem('blocked', 'nope')).rejects.toThrow();
      expect(await bridge.AsyncStorage.getItem('blocked')).toBeNull();
      expect(await bridge.AsyncStorage.getItem('initial')).toBe('ok');
    } finally {
      fs.chmodSync(dir, 0o755);
    }

    await bridge.AsyncStorage.setItem('after_chmod', 'yes');
    const reloaded = createStorageBridges({ mode: 'memory', persistPath });
    expect(await reloaded.AsyncStorage.multiGet(['initial', 'blocked', 'after_chmod'])).toEqual([
      ['initial', 'ok'],
      ['blocked', null],
      ['after_chmod', 'yes'],
    ]);
  });

  test('Hardening: clear() racing 50 concurrent setItems never resurrects stale keys on disk or in memory', async () => {
    const dir = makeTempDir();
    const persistPath = path.join(dir, 'clear-race-50.json');

    const bridge = createStorageBridges({ mode: 'memory', persistPath });
    await bridge.SecureStore.setItemAsync('keep_secret', 's1');

    const origBunWrite = Bun.write;
    (Bun as unknown as { write: typeof Bun.write }).write = (async (
      dest: Parameters<typeof Bun.write>[0],
      data: Parameters<typeof Bun.write>[1]
    ) => {
      if (typeof dest === 'string' && dest.endsWith('.tmp')) {
        await new Promise((r) => setTimeout(r, 5));
      }
      return origBunWrite(dest, data);
    }) as typeof Bun.write;

    try {
      const writes = Array.from({ length: 50 }, (_, i) =>
        bridge.AsyncStorage.setItem(`race_${i}`, `val_${i}`)
      );
      const clearPromise = bridge.AsyncStorage.clear();
      await Promise.all([...writes, clearPromise]);

      expect(await bridge.AsyncStorage.getAllKeys()).toEqual([]);
      expect(await bridge.SecureStore.getItemAsync('keep_secret')).toBe('s1');

      const reloaded = createStorageBridges({ mode: 'memory', persistPath });
      expect(await reloaded.AsyncStorage.getAllKeys()).toEqual([]);
      expect(await reloaded.SecureStore.getItemAsync('keep_secret')).toBe('s1');
    } finally {
      (Bun as unknown as { write: typeof Bun.write }).write = origBunWrite;
    }
  });

  test('Hardening: reset() racing in-flight AsyncStorage + SecureStore writes leaves no stale keys', async () => {
    const dir = makeTempDir();
    const persistPath = path.join(dir, 'reset-race.json');

    const bridge = createStorageBridges({ mode: 'memory', persistPath });
    const origBunWrite = Bun.write;
    (Bun as unknown as { write: typeof Bun.write }).write = (async (
      dest: Parameters<typeof Bun.write>[0],
      data: Parameters<typeof Bun.write>[1]
    ) => {
      if (typeof dest === 'string' && dest.endsWith('.tmp')) {
        await new Promise((r) => setTimeout(r, 5));
      }
      return origBunWrite(dest, data);
    }) as typeof Bun.write;

    try {
      const p1 = bridge.AsyncStorage.setItem('stale_a', '1');
      const p2 = bridge.SecureStore.setItemAsync('stale_s', 'secret');
      const pReset = bridge.reset();
      const pAfter = bridge.AsyncStorage.setItem('fresh', 'ok');
      await Promise.all([p1, p2, pReset, pAfter]);

      expect(await bridge.AsyncStorage.getAllKeys()).toEqual(['fresh']);
      expect(await bridge.SecureStore.getItemAsync('stale_s')).toBeNull();

      const reloaded = createStorageBridges({ mode: 'memory', persistPath });
      expect(await reloaded.AsyncStorage.getAllKeys()).toEqual(['fresh']);
      expect(await reloaded.SecureStore.getItemAsync('stale_s')).toBeNull();
    } finally {
      (Bun as unknown as { write: typeof Bun.write }).write = origBunWrite;
    }
  });

  test('Hardening: reload() racing coalesced multiSet drains flush first and observes all committed keys', async () => {
    const dir = makeTempDir();
    const persistPath = path.join(dir, 'reload-race.json');

    const bridge = createStorageBridges({ mode: 'memory', persistPath });
    await bridge.AsyncStorage.setItem('preexisting', 'v0');

    const origBunWrite = Bun.write;
    (Bun as unknown as { write: typeof Bun.write }).write = (async (
      dest: Parameters<typeof Bun.write>[0],
      data: Parameters<typeof Bun.write>[1]
    ) => {
      if (typeof dest === 'string' && dest.endsWith('.tmp')) {
        await new Promise((r) => setTimeout(r, 8));
      }
      return origBunWrite(dest, data);
    }) as typeof Bun.write;

    try {
      const batch: [string, string][] = Array.from({ length: 50 }, (_, i) => [
        `m_${i}`,
        `mv_${i}`,
      ]);
      const pMulti = bridge.AsyncStorage.multiSet(batch);
      const pReload = bridge.reload();
      await Promise.all([pMulti, pReload]);

      const keys = await bridge.AsyncStorage.getAllKeys();
      expect(keys.length).toBe(51);
      expect(await bridge.AsyncStorage.getItem('preexisting')).toBe('v0');
      expect(await bridge.AsyncStorage.getItem('m_0')).toBe('mv_0');
      expect(await bridge.AsyncStorage.getItem('m_49')).toBe('mv_49');
    } finally {
      (Bun as unknown as { write: typeof Bun.write }).write = origBunWrite;
    }
  });

  test('Hardening: IDB partial/aborted multiSet & multiRemove (QuotaExceededError & InvalidStateError) preserve atomicity and namespace isolation', async () => {
    const ls = createMemoryLocalStorage();
    const idbStores: Record<Ns, Map<string, string>> = {
      asyncStorage: new Map(),
      secureStore: new Map([['default::sec', 'untouched']]),
    };

    let abortCalls = 0;
    let openCalls = 0;
    let failMode: 'none' | 'quota_mid_put' | 'quota_mid_delete' | 'invalid_state_mid_tx' = 'none';

    const factory = {
      open(_name: string, _version?: number) {
        openCalls++;
        const req: Record<string, unknown> = {
          onsuccess: null,
          onerror: null,
          onupgradeneeded: null,
        };
        queueMicrotask(() => {
          const db = {
            objectStoreNames: {
              contains: (n: string) => n === 'asyncStorage' || n === 'secureStore',
            },
            createObjectStore: () => ({}),
            onclose: null,
            onversionchange: null,
            close() {},
            transaction(ns: Ns, _mode: IDBTransactionMode) {
              const targetMap = idbStores[ns];
              const staged = new Map(targetMap);
              let aborted = false;
              const tx: Record<string, unknown> = {
                error: null,
                oncomplete: null,
                onabort: null,
                onerror: null,
                abort() {
                  aborted = true;
                  abortCalls++;
                },
              };
              const pendingReqs: Array<() => void> = [];
              let scheduled = false;
              let opIndex = 0;

              const schedule = () => {
                if (scheduled) return;
                scheduled = true;
                queueMicrotask(() => {
                  for (const fn of pendingReqs) {
                    if (aborted) break;
                    fn();
                  }
                  queueMicrotask(() => {
                    if (aborted) {
                      (tx.onabort as (() => void) | null)?.();
                    } else {
                      targetMap.clear();
                      for (const [k, v] of staged.entries()) targetMap.set(k, v);
                      (tx.oncomplete as (() => void) | null)?.();
                    }
                  });
                });
              };

              tx.objectStore = () => ({
                get(key: string) {
                  const r: Record<string, unknown> = { result: undefined, onsuccess: null, onerror: null };
                  pendingReqs.push(() => {
                    r.result = staged.get(key);
                    (r.onsuccess as (() => void) | null)?.();
                  });
                  schedule();
                  return r;
                },
                put(val: string, key: string) {
                  const idx = opIndex++;
                  if (failMode === 'quota_mid_put' && idx === 2) {
                    const err = new Error('QuotaExceededError: storage quota exceeded');
                    err.name = 'QuotaExceededError';
                    throw err;
                  }
                  const r: Record<string, unknown> = { result: undefined, error: null, onsuccess: null, onerror: null };
                  pendingReqs.push(() => {
                    if (failMode === 'invalid_state_mid_tx' && idx === 2) {
                      const err = new Error('InvalidStateError: database closing');
                      err.name = 'InvalidStateError';
                      r.error = err;
                      tx.error = err;
                      aborted = true;
                      failMode = 'none'; // Succeed after reopen retry
                      (r.onerror as (() => void) | null)?.();
                      return;
                    }
                    staged.set(key, val);
                    r.result = key;
                    (r.onsuccess as (() => void) | null)?.();
                  });
                  schedule();
                  return r;
                },
                delete(key: string) {
                  const idx = opIndex++;
                  const r: Record<string, unknown> = { result: undefined, error: null, onsuccess: null, onerror: null };
                  pendingReqs.push(() => {
                    if (failMode === 'quota_mid_delete' && idx === 1) {
                      const err = new Error('QuotaExceededError: tx aborted');
                      err.name = 'QuotaExceededError';
                      r.error = err;
                      tx.error = err;
                      aborted = true;
                      (r.onerror as (() => void) | null)?.();
                      return;
                    }
                    staged.delete(key);
                    (r.onsuccess as (() => void) | null)?.();
                  });
                  schedule();
                  return r;
                },
                getAllKeys() {
                  const r: Record<string, unknown> = { result: undefined, onsuccess: null, onerror: null };
                  pendingReqs.push(() => {
                    r.result = Array.from(staged.keys());
                    (r.onsuccess as (() => void) | null)?.();
                  });
                  schedule();
                  return r;
                },
                clear() {
                  const r: Record<string, unknown> = { result: undefined, onsuccess: null, onerror: null };
                  pendingReqs.push(() => {
                    staged.clear();
                    (r.onsuccess as (() => void) | null)?.();
                  });
                  schedule();
                  return r;
                },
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

    (globalThis as { indexedDB?: IDBFactory }).indexedDB = factory as unknown as IDBFactory;
    (globalThis as { localStorage?: Storage }).localStorage = ls;

    const bridge = createStorageBridges({ mode: 'indexedDB', previewId: 'idb-abort-safety' });

    // 1. Synchronous QuotaExceededError mid-multiSet: tx.abort() rolls back IDB, fallback writes all entries in namespace
    failMode = 'quota_mid_put';
    await bridge.AsyncStorage.multiSet([
      ['q1', 'v1'],
      ['q2', 'v2'],
      ['q3', 'v3'],
      ['q4', 'v4'],
    ]);
    expect(abortCalls).toBe(1);
    expect(idbStores.asyncStorage.size).toBe(0);
    expect(idbStores.secureStore.get('default::sec')).toBe('untouched');
    expect(ls.getItem('openpeach:idb-abort-safety:asyncStorage:q1')).toBe('v1');
    expect(ls.getItem('openpeach:idb-abort-safety:asyncStorage:q4')).toBe('v4');

    // 2. Async req.onerror QuotaExceededError mid-multiRemove: tx.abort() prevents partial IDB delete, fallback removes from localStorage
    failMode = 'quota_mid_delete';
    await bridge.AsyncStorage.multiRemove(['q1', 'q2', 'q3']);
    expect(abortCalls).toBe(2);
    expect(ls.getItem('openpeach:idb-abort-safety:asyncStorage:q1')).toBeNull();
    expect(ls.getItem('openpeach:idb-abort-safety:asyncStorage:q2')).toBeNull();
    expect(ls.getItem('openpeach:idb-abort-safety:asyncStorage:q3')).toBeNull();
    expect(ls.getItem('openpeach:idb-abort-safety:asyncStorage:q4')).toBe('v4');
    expect(idbStores.secureStore.get('default::sec')).toBe('untouched');

    // 3. InvalidStateError mid-transaction: aborts cleanly, reopens DB, retries once, commits all entries to IDB
    failMode = 'invalid_state_mid_tx';
    const opensBefore = openCalls;
    await bridge.AsyncStorage.multiSet([
      ['r1', 'ok1'],
      ['r2', 'ok2'],
      ['r3', 'ok3'],
    ]);
    expect(openCalls).toBe(opensBefore + 1);
    expect(idbStores.asyncStorage.get('r1')).toBe('ok1');
    expect(idbStores.asyncStorage.get('r2')).toBe('ok2');
    expect(idbStores.asyncStorage.get('r3')).toBe('ok3');
    expect(ls.getItem('openpeach:idb-abort-safety:asyncStorage:r1')).toBeNull();
    expect(idbStores.secureStore.get('default::sec')).toBe('untouched');
  });
});
