import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Database } from 'bun:sqlite';
import { afterAll, describe, expect, test } from 'bun:test';
import { SwiftDataHostStore } from '../src/swiftdata-host.ts';

interface FakeOpenRequest {
  result: unknown;
  error: Error | null;
  onsuccess: (() => void) | null;
  onerror: (() => void) | null;
  onupgradeneeded: (() => void) | null;
}

/** IndexedDB fake whose open request succeeds only when the test says so. */
function createControlledIndexedDB() {
  const pendingOpens: Array<() => void> = [];
  let connectionsOpened = 0;
  let connectionsClosed = 0;
  let transactionsStarted = 0;

  const factory = {
    open() {
      const req: FakeOpenRequest = { result: null, error: null, onsuccess: null, onerror: null, onupgradeneeded: null };
      pendingOpens.push(() => {
        connectionsOpened += 1;
        req.result = {
          objectStoreNames: { contains: () => true },
          createObjectStore: () => ({}),
          transaction: () => {
            transactionsStarted += 1;
            return {
              objectStore: () => ({
                getAll() {
                  const getAllReq: FakeOpenRequest = { result: [], error: null, onsuccess: null, onerror: null, onupgradeneeded: null };
                  queueMicrotask(() => getAllReq.onsuccess?.());
                  return getAllReq;
                },
              }),
            };
          },
          close() {
            connectionsClosed += 1;
          },
        };
        req.onsuccess?.();
      });
      return req;
    },
  };

  return {
    factory: factory as unknown as IDBFactory,
    succeedOpen: () => pendingOpens.shift()?.(),
    openConnections: () => connectionsOpened - connectionsClosed,
    transactionsStarted: () => transactionsStarted,
  };
}

const tempDirs: string[] = [];
afterAll(() => {
  for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true });
});

describe('SwiftDataHostStore close() during init', () => {
  test('close() before the IndexedDB open succeeds closes the connection and skips hydration', async () => {
    const fake = createControlledIndexedDB();
    const store = new SwiftDataHostStore({ previewId: 'close-early', backend: 'indexeddb', indexedDB: fake.factory });
    store.close();
    fake.succeedOpen();
    await store.ready();
    expect(fake.openConnections()).toBe(0);
    expect(fake.transactionsStarted()).toBe(0);
  });

  test('close() before SQLite init completes never opens or creates the database file', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'op-swiftdata-close-'));
    tempDirs.push(dir);
    const sqlitePath = path.join(dir, 'nested', 'early-close.sqlite');
    const store = new SwiftDataHostStore({ previewId: 'close-early', backend: 'sqlite', sqlitePath });
    store.close();
    await store.ready();
    expect(fs.existsSync(sqlitePath)).toBe(false);
  });

  test('close() before SQLite init completes leaves an existing database unlocked', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'op-swiftdata-close-'));
    tempDirs.push(dir);
    const sqlitePath = path.join(dir, 'existing.sqlite');
    new Database(sqlitePath, { create: true }).close();

    const store = new SwiftDataHostStore({ previewId: 'close-early', backend: 'sqlite', sqlitePath });
    store.close();
    await store.ready();
    // Leaving WAL mode needs exclusive access, so it is refused while any other connection is open.
    const probe = new Database(sqlitePath);
    try {
      expect(probe.query('PRAGMA journal_mode = DELETE').get()).toEqual({ journal_mode: 'delete' });
    } finally {
      probe.close();
    }
  });
});
