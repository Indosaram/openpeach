import { afterEach, describe, expect, test } from 'bun:test';
import { STORAGE_LIMIT_BYTES, WebViewStorage, type StorageArea } from '../src/web-view-storage.ts';

type KeyTuple = [string, StorageArea, string, string];

/** Minimal in-memory IndexedDB stub implementing the exact surface WebViewStorage uses. */
function installMockIndexedDB() {
  const stores = new Map<string, Map<string, { key: KeyTuple; value: string }>>();
  const keyId = (tuple: KeyTuple) => JSON.stringify(tuple);
  const makeRequest = <T>(result: T): IDBRequest<T> => {
    const req = { result, error: null, onsuccess: null as (() => void) | null, onerror: null as (() => void) | null };
    queueMicrotask(() => req.onsuccess?.());
    return req as unknown as IDBRequest<T>;
  };

  interface BoundRange {
    lower: [string, StorageArea, string];
  }

  const savedIDB = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
  const savedRange = Object.getOwnPropertyDescriptor(globalThis, 'IDBKeyRange');

  const matchesRange = (tuple: KeyTuple, range: BoundRange) =>
    tuple[0] === range.lower[0] && tuple[1] === range.lower[1] && tuple[2] === range.lower[2];

  const getStore = (name: string) => {
    let store = stores.get(name);
    if (!store) {
      store = new Map();
      stores.set(name, store);
    }
    return store;
  };

  const mockIndexedDB = {
    open(dbName: string) {
      const req: {
        result: unknown;
        error: null;
        onupgradeneeded: (() => void) | null;
        onsuccess: (() => void) | null;
        onerror: (() => void) | null;
      } = {
        result: null,
        error: null,
        onupgradeneeded: null,
        onsuccess: null,
        onerror: null,
      };
      const db = {
        createObjectStore(storeName: string) {
          getStore(`${dbName}:${storeName}`);
          return {};
        },
        transaction(storeName: string) {
          const table = getStore(`${dbName}:${storeName}`);
          return {
            objectStore() {
              return {
                getAllKeys(range: BoundRange) {
                  const keys = [...table.values()].filter((e) => matchesRange(e.key, range)).map((e) => e.key);
                  return makeRequest(keys);
                },
                getAll(range: BoundRange) {
                  const values = [...table.values()].filter((e) => matchesRange(e.key, range)).map((e) => e.value);
                  return makeRequest(values);
                },
                put(value: string, key: KeyTuple) {
                  table.set(keyId(key), { key, value });
                  return makeRequest(key);
                },
                delete(key: KeyTuple) {
                  table.delete(keyId(key));
                  return makeRequest(undefined);
                },
              };
            },
          };
        },
      };
      req.result = db;
      queueMicrotask(() => {
        if (!stores.has(`${dbName}:items`)) req.onupgradeneeded?.();
        req.onsuccess?.();
      });
      return req;
    },
  };

  Object.defineProperty(globalThis, 'indexedDB', { configurable: true, writable: true, value: mockIndexedDB });
  Object.defineProperty(globalThis, 'IDBKeyRange', {
    configurable: true,
    writable: true,
    value: {
      bound(lower: [string, StorageArea, string]) {
        return { lower };
      },
    },
  });

  return () => {
    if (savedIDB) Object.defineProperty(globalThis, 'indexedDB', savedIDB);
    else Reflect.deleteProperty(globalThis, 'indexedDB');
    if (savedRange) Object.defineProperty(globalThis, 'IDBKeyRange', savedRange);
    else Reflect.deleteProperty(globalThis, 'IDBKeyRange');
  };
}

let restoreIDB: (() => void) | null = null;
afterEach(() => {
  restoreIDB?.();
  restoreIDB = null;
});

describe('WebViewStorage O(1) incremental quota accounting', () => {
  const origin = 'https://example.test';

  test('enforces exact quota boundary and leaves state intact on rejected writes', async () => {
    const storage = new WebViewStorage('app');

    // Fill to exact STORAGE_LIMIT_BYTES: key 'a' (1 B) + value (LIMIT - 1 B)
    const exactValue = 'x'.repeat(STORAGE_LIMIT_BYTES - 1);
    expect(await storage.set('local', origin, false, 'a', exactValue)).toBe(true);

    // Any additional byte (even 1-byte key with empty value) must fail without corrupting state
    expect(await storage.set('local', origin, false, 'b', '')).toBe(false);
    expect(await storage.set('local', origin, false, 'a', `${exactValue}y`)).toBe(false);

    const items = await storage.items('local', origin, false);
    expect(items.size).toBe(1);
    expect(items.get('a')).toBe(exactValue);
    expect(items.has('b')).toBe(false);

    // Overwriting with 1 fewer byte frees exactly 1 byte
    expect(await storage.set('local', origin, false, 'a', 'x'.repeat(STORAGE_LIMIT_BYTES - 2))).toBe(true);
    expect(await storage.set('local', origin, false, 'b', '1')).toBe(false); // 2 B > 1 B remaining
    expect(await storage.set('local', origin, false, 'b', '')).toBe(true); // 1 B == 1 B remaining
  });

  test('handles overwrite shrinking, growing, delete, non-existent delete, re-insert, and clear', async () => {
    const storage = new WebViewStorage('app');

    // Deleting a non-existent key is a safe no-op
    expect(await storage.set('local', origin, false, 'missing', null)).toBe(true);

    // Insert 4 MB, then reject a 2 MB second key, then shrink first key to 1 MB and retry
    const fourMB = 'a'.repeat(4 * 1024 * 1024 - 2); // + key 'k1' (2 B) = 4 MB
    const twoMB = 'b'.repeat(2 * 1024 * 1024 - 2); // + key 'k2' (2 B) = 2 MB
    expect(await storage.set('local', origin, false, 'k1', fourMB)).toBe(true);
    expect(await storage.set('local', origin, false, 'k2', twoMB)).toBe(false);

    const oneMB = 'a'.repeat(1 * 1024 * 1024 - 2);
    expect(await storage.set('local', origin, false, 'k1', oneMB)).toBe(true);
    expect(await storage.set('local', origin, false, 'k2', twoMB)).toBe(true);

    // Grow k1 to 2 MB (total = 4 MB) -> ok; grow k1 to 3 MB + 1 B (total = 5 MB + 1 B) -> rejected
    expect(await storage.set('local', origin, false, 'k1', 'c'.repeat(2 * 1024 * 1024 - 2))).toBe(true);
    expect(await storage.set('local', origin, false, 'k1', 'd'.repeat(3 * 1024 * 1024 - 1))).toBe(false);
    expect((await storage.items('local', origin, false)).get('k1')?.[0]).toBe('c');

    // Delete k1 and k2 (clear), then verify full STORAGE_LIMIT_BYTES is available again
    expect(await storage.set('local', origin, false, 'k1', null)).toBe(true);
    expect(await storage.set('local', origin, false, 'k2', null)).toBe(true);
    expect((await storage.items('local', origin, false)).size).toBe(0);

    // Re-insert exact STORAGE_LIMIT_BYTES
    expect(await storage.set('local', origin, false, 'k1', 'z'.repeat(STORAGE_LIMIT_BYTES - 2))).toBe(true);
  });

  test('matches WebKit 1x Latin-1 and 2x non-Latin-1/CJK/emoji UTF-16 byte sizing', async () => {
    const storage = new WebViewStorage('app');

    // Latin-1 max (\u00ff) counts as 1 byte per code unit
    const latin1Key = 'k\u00ff'; // 2 bytes
    const latin1Val = '\u00ff'.repeat(10); // 10 bytes
    expect(await storage.set('local', origin, false, latin1Key, latin1Val)).toBe(true);

    // Non-Latin-1 (\u0100), CJK ('한글'), and emoji surrogate pair ('😀', length 2) count as 2x code units
    // '한글' (length 2 -> 4 B) + '😀' (length 2 -> 4 B) = 8 B
    expect(await storage.set('local', origin, false, '한글', '😀')).toBe(true);

    // Mixed ASCII + single non-Latin-1 char makes the entire string 2x length
    // key 'm' (1 B) + value ('a'.repeat(9) + '\u0100') (length 10 -> 20 B) = 21 B
    expect(await storage.set('local', origin, false, 'm', `${'a'.repeat(9)}\u0100`)).toBe(true);

    // Total so far: 12 + 8 + 21 = 41 bytes. Remaining: STORAGE_LIMIT_BYTES - 41.
    const remaining = STORAGE_LIMIT_BYTES - 41;
    // Key 'r' (1 B) + value (remaining - 1 B) = exact limit
    expect(await storage.set('local', origin, false, 'r', 'q'.repeat(remaining))).toBe(false); // 1 byte over
    expect(await storage.set('local', origin, false, 'r', 'q'.repeat(remaining - 1))).toBe(true); // exact fit
  });

  test('isolates quota accounting across origins and storage areas', async () => {
    const storage = new WebViewStorage('app');
    const full = 'x'.repeat(STORAGE_LIMIT_BYTES - 1);

    expect(await storage.set('local', 'https://a.test', false, 'k', full)).toBe(true);
    expect(await storage.set('local', 'https://a.test', false, 'extra', '1')).toBe(false);

    // Same origin, different area
    expect(await storage.set('session', 'https://a.test', false, 'k', full)).toBe(true);
    expect(await storage.set('cookie', 'https://a.test', false, 'k', full)).toBe(true);

    // Different origin, same area
    expect(await storage.set('local', 'https://b.test', false, 'k', full)).toBe(true);
  });

  test('handles bad-condition bursts: 4,000 keys x 512 B and 500 keys x 8 KB', async () => {
    const storage = new WebViewStorage('burst');

    // Burst 1: 4,000 keys x 512 B
    const val512 = 'v'.repeat(512);
    let expectedBytes1 = 0;
    for (let i = 0; i < 4000; i += 1) {
      const key = `k${i}`;
      expectedBytes1 += key.length + val512.length;
      expect(await storage.set('local', 'https://burst1.test', false, key, val512)).toBe(true);
    }
    expect((await storage.items('local', 'https://burst1.test', false)).size).toBe(4000);
    // Verify exact remaining quota after 4,000 inserts
    const rem1 = STORAGE_LIMIT_BYTES - expectedBytes1;
    expect(await storage.set('local', 'https://burst1.test', false, 'z', 'a'.repeat(rem1))).toBe(false);
    expect(await storage.set('local', 'https://burst1.test', false, 'z', 'a'.repeat(rem1 - 1))).toBe(true);

    // Burst 2: 500 keys x 8 KB
    const val8k = 'w'.repeat(8192);
    let expectedBytes2 = 0;
    for (let i = 0; i < 500; i += 1) {
      const key = `big_${i}`;
      expectedBytes2 += key.length + val8k.length;
      expect(await storage.set('local', 'https://burst2.test', false, key, val8k)).toBe(true);
    }
    expect((await storage.items('local', 'https://burst2.test', false)).size).toBe(500);
    const rem2 = STORAGE_LIMIT_BYTES - expectedBytes2;
    expect(await storage.set('local', 'https://burst2.test', false, 'z', 'a'.repeat(rem2))).toBe(false);
    expect(await storage.set('local', 'https://burst2.test', false, 'z', 'a'.repeat(rem2 - 1))).toBe(true);
  });

  test('preserves exact quota parity across mixed delete/overwrite churn and IndexedDB reload', async () => {
    restoreIDB = installMockIndexedDB();
    const first = new WebViewStorage('persist-app');
    const sizeOfRef = (text: string) => (/[^\0-\xff]/.test(text) ? 2 : 1) * text.length;
    const expected = new Map<string, string>();

    // Mixed inserts, overwrites (growing/shrinking/UTF-16), and deletes
    for (let i = 0; i < 200; i += 1) {
      const key = `item_${i}`;
      const val = i % 3 === 0 ? `한글_${'a'.repeat(100)}_${i}` : 'x'.repeat(200 + (i % 50));
      expect(await first.set('local', origin, true, key, val)).toBe(true);
      expected.set(key, val);
    }
    for (let i = 0; i < 200; i += 2) {
      const key = `item_${i}`;
      const val = i % 4 === 0 ? null : `😀_${'y'.repeat(50)}`;
      expect(await first.set('local', origin, true, key, val)).toBe(true);
      if (val === null) expected.delete(key);
      else expected.set(key, val);
    }

    // Reload from IndexedDB with a fresh WebViewStorage instance
    const reloaded = new WebViewStorage('persist-app');
    const hydrated = await reloaded.items('local', origin, true);
    expect(hydrated).toEqual(expected);

    // Compute exact expected bytes from scratch and verify hydrated quota matches to the single byte
    let exactTotal = 0;
    for (const [k, v] of expected) exactTotal += sizeOfRef(k) + sizeOfRef(v);
    const remaining = STORAGE_LIMIT_BYTES - exactTotal;

    expect(await reloaded.set('local', origin, true, 'p', 'q'.repeat(remaining))).toBe(false);
    expect(await reloaded.set('local', origin, true, 'p', 'q'.repeat(remaining - 1))).toBe(true);
  });
});
