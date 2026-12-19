import { describe, expect, test } from 'bun:test';
import { createSwiftDataHostStore, type SwiftDataHostStore } from '../src/swiftdata-host.ts';

interface FakeRequest {
  result: unknown;
  error: Error | null;
  onsuccess: (() => void) | null;
  onerror: (() => void) | null;
  onupgradeneeded: (() => void) | null;
}

interface FakeReadwriteTx {
  complete(): void;
  abort(error: Error): void;
}

/** IndexedDB fake whose readwrite transactions settle only when the test settles them. */
function createControlledIndexedDB() {
  const readwriteTxs: FakeReadwriteTx[] = [];

  const db = {
    objectStoreNames: { contains: () => true },
    createObjectStore: () => ({}),
    transaction(_storeName: string, mode: IDBTransactionMode) {
      const tx = {
        error: null as Error | null,
        oncomplete: null as (() => void) | null,
        onerror: null as (() => void) | null,
        onabort: null as (() => void) | null,
        objectStore: () => ({
          getAll() {
            const req: FakeRequest = { result: [], error: null, onsuccess: null, onerror: null, onupgradeneeded: null };
            queueMicrotask(() => req.onsuccess?.());
            return req;
          },
          put: () => ({}),
          delete: () => ({}),
          clear: () => ({}),
        }),
      };
      if (mode === 'readwrite') {
        readwriteTxs.push({
          complete: () => tx.oncomplete?.(),
          abort: (error: Error) => {
            tx.error = error;
            tx.onabort?.();
          },
        });
      }
      return tx;
    },
    close() {},
  };

  const factory = {
    open() {
      const req: FakeRequest = { result: db, error: null, onsuccess: null, onerror: null, onupgradeneeded: null };
      queueMicrotask(() => req.onsuccess?.());
      return req;
    },
  };

  return { factory: factory as unknown as IDBFactory, readwriteTxs };
}

function openStore(factory: IDBFactory): Promise<SwiftDataHostStore> {
  return createSwiftDataHostStore({ previewId: 'flush', backend: 'indexeddb', indexedDB: factory });
}

/** Resolves once every queued microtask has run (one macrotask turn), not after a wall-clock delay. */
function afterMicrotasksDrain(): Promise<'pending'> {
  return new Promise((resolve) => setImmediate(() => resolve('pending')));
}

describe('SwiftDataHostStore.flush() write-through durability', () => {
  test('a second concurrent flush() does not resolve before the queued IndexedDB write commits', async () => {
    const fake = createControlledIndexedDB();
    const store = await openStore(fake.factory);
    expect(store.exec({ op: 'upsert', entity: 'Book', id: 'b1', properties: { title: 'Dune' } }).ok).toBe(true);
    expect(fake.readwriteTxs.length).toBe(1);

    const first = store.flush();
    const second = store.flush();
    const outcome = await Promise.race([
      first.then(() => 'first-resolved' as const),
      second.then(() => 'second-resolved' as const),
      afterMicrotasksDrain(),
    ]);
    expect(outcome).toBe('pending');

    fake.readwriteTxs[0]?.complete();
    await Promise.all([first, second]);
    store.close();
  });

  test('flush() rejects when a queued IndexedDB write-through transaction aborts', async () => {
    const fake = createControlledIndexedDB();
    const store = await openStore(fake.factory);
    store.exec({ op: 'upsert', entity: 'Book', id: 'b1', properties: { title: 'Dune' } });

    const flushed = store.flush();
    fake.readwriteTxs[0]?.abort(new Error('QuotaExceededError'));
    await expect(flushed).rejects.toThrow('QuotaExceededError');

    // A lost write leaves the mirror ahead of the durable store, so later flushes keep failing.
    await expect(store.flush()).rejects.toThrow('QuotaExceededError');
    store.close();
  });

  test('a write that fails while no flush() is waiting raises no unhandled rejection and fails the next flush()', async () => {
    const fake = createControlledIndexedDB();
    const store = await openStore(fake.factory);
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);
    try {
      store.exec({ op: 'delete', entity: 'Book', id: 'b1' });
      fake.readwriteTxs[0]?.abort(new Error('TransactionInactiveError'));
      await afterMicrotasksDrain();
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }

    await expect(store.flush()).rejects.toThrow('TransactionInactiveError');
    store.close();
  });
});
