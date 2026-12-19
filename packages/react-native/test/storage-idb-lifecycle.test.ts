import { afterEach, describe, expect, test } from 'bun:test';
import { createStorageBridges } from '../src/runtime/storage.ts';

type Ns = 'asyncStorage' | 'secureStore';

interface FakeRequest {
  result: unknown;
  onsuccess: (() => void) | null;
  onerror: (() => void) | null;
}

interface FakeOpenRequest extends FakeRequest {
  onupgradeneeded: (() => void) | null;
}

class FakeIDB {
  readonly committed: Record<Ns, Map<string, string>> = { asyncStorage: new Map(), secureStore: new Map() };
  readonly connections: { closed: boolean }[] = [];
  readonly pendingOpens: FakeOpenRequest[] = [];
  abortCommits = false;
  autoOpen = true;
  private openWaiters: (() => void)[] = [];

  nextOpen(): Promise<void> {
    if (this.pendingOpens.length > 0) return Promise.resolve();
    return new Promise((resolve) => this.openWaiters.push(resolve));
  }

  finishOpen(): void {
    const req = this.pendingOpens.shift();
    req?.onsuccess?.();
  }

  factory(): IDBFactory {
    const fake = { open: () => this.open() };
    return fake as unknown as IDBFactory;
  }

  private open(): FakeOpenRequest {
    const connection = { closed: false };
    this.connections.push(connection);
    const req: FakeOpenRequest = {
      result: this.database(connection),
      onsuccess: null,
      onerror: null,
      onupgradeneeded: null,
    };
    if (this.autoOpen) {
      queueMicrotask(() => req.onsuccess?.());
    } else {
      this.pendingOpens.push(req);
      for (const wake of this.openWaiters.splice(0)) wake();
    }
    return req;
  }

  private database(connection: { closed: boolean }) {
    return {
      objectStoreNames: { contains: () => true },
      createObjectStore: () => ({}),
      close: () => {
        connection.closed = true;
      },
      transaction: (ns: Ns) => {
        if (connection.closed) throw new Error('InvalidStateError: The database connection is closing.');
        const map = this.committed[ns];
        const writes: (() => void)[] = [];
        const tx: { oncomplete: (() => void) | null; onabort: (() => void) | null; onerror: (() => void) | null } = {
          oncomplete: null,
          onabort: null,
          onerror: null,
        };
        const request = (result: unknown, write?: () => void): FakeRequest => {
          if (write) writes.push(write);
          const req: FakeRequest = { result, onsuccess: null, onerror: null };
          queueMicrotask(() => {
            req.onsuccess?.();
            queueMicrotask(() => {
              if (this.abortCommits && writes.length > 0) {
                tx.onabort?.();
                return;
              }
              for (const apply of writes) apply();
              tx.oncomplete?.();
            });
          });
          return req;
        };
        return Object.assign(tx, {
          objectStore: () => ({
            get: (key: string) => request(map.get(key)),
            put: (value: string, key: string) => request(key, () => map.set(key, value)),
            delete: (key: string) => request(undefined, () => map.delete(key)),
            getAllKeys: () => request(Array.from(map.keys())),
            clear: () => request(undefined, () => map.clear()),
          }),
        });
      },
    };
  }
}

const g = globalThis as { indexedDB?: IDBFactory; localStorage?: Storage };
const previous = { indexedDB: g.indexedDB, localStorage: g.localStorage };

function install(fake: FakeIDB): Map<string, string> {
  const local = new Map<string, string>();
  g.indexedDB = fake.factory();
  const storage = {
    get length() {
      return local.size;
    },
    key: (i: number) => Array.from(local.keys())[i] ?? null,
    getItem: (k: string) => local.get(k) ?? null,
    setItem: (k: string, v: string) => void local.set(k, v),
    removeItem: (k: string) => void local.delete(k),
    clear: () => local.clear(),
  };
  g.localStorage = storage as unknown as Storage;
  return local;
}

afterEach(() => {
  g.indexedDB = previous.indexedDB;
  g.localStorage = previous.localStorage;
});

describe('IndexedDBDriver connection lifecycle', () => {
  test('reload() closes the connection it opened and the next call opens a fresh one', async () => {
    const fake = new FakeIDB();
    install(fake);
    const bridges = createStorageBridges({ mode: 'indexedDB', dbName: 'idb-reload', prefix: 'p' });
    await bridges.AsyncStorage.setItem('k', 'v');
    await bridges.reload();
    expect(fake.connections.map((c) => c.closed)).toEqual([true]);
    expect(await bridges.AsyncStorage.getItem('k')).toBe('v');
    expect(fake.connections.map((c) => c.closed)).toEqual([true, false]);
  });

  test('reload() during an in-flight open closes that connection and the waiting call uses a fresh one', async () => {
    const fake = new FakeIDB();
    const local = install(fake);
    fake.autoOpen = false;
    fake.committed.asyncStorage.set('k', 'from-idb');
    const bridges = createStorageBridges({ mode: 'indexedDB', dbName: 'idb-inflight', prefix: 'p' });
    const read = bridges.AsyncStorage.getItem('k');
    await fake.nextOpen();
    const reloaded = bridges.reload();
    fake.finishOpen();
    await fake.nextOpen();
    fake.finishOpen();
    expect(await read).toBe('from-idb');
    await reloaded;
    expect(fake.connections.map((c) => c.closed)).toEqual([true, false]);
    expect(local.size).toBe(0);
  });

  test('a write whose transaction aborts at commit is not reported as stored in IndexedDB', async () => {
    const fake = new FakeIDB();
    const local = install(fake);
    fake.abortCommits = true;
    const bridges = createStorageBridges({ mode: 'indexedDB', dbName: 'idb-abort', prefix: 'p' });
    await bridges.AsyncStorage.setItem('k', 'v');
    expect(fake.committed.asyncStorage.has('k')).toBe(false);
    expect(local.get('p:asyncStorage:k')).toBe('v');
  });
});
