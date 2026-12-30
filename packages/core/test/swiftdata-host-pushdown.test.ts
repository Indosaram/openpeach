import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Database } from 'bun:sqlite';
import { afterAll, describe, expect, test } from 'bun:test';
import {
  createSwiftDataHostStore,
  type SwiftDataQueryRequest,
  type SwiftDataRow,
} from '../src/swiftdata-host.ts';

const tempDirs: string[] = [];

function makeTempSqlitePath(name: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'op-swiftdata-pushdown-'));
  tempDirs.push(dir);
  return path.join(dir, name);
}

afterAll(() => {
  for (const dir of tempDirs) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/** Reference default-order pagination using a full unfiltered query as ground truth. */
function referencePage(allRows: SwiftDataRow[], offset?: number, limit?: number): SwiftDataRow[] {
  const sorted = allRows
    .slice()
    .sort((a, b) => (a.updatedAt ?? 0) - (b.updatedAt ?? 0) || a.id.localeCompare(b.id));
  const off = typeof offset === 'number' && Number.isFinite(offset) && offset > 0 ? Math.floor(offset) : 0;
  let out = off > 0 ? sorted.slice(off) : sorted;
  if (typeof limit === 'number' && Number.isFinite(limit) && limit >= 0) {
    out = out.slice(0, Math.floor(limit));
  }
  return out;
}

/** Counting IndexedDB mock that tracks readwrite transaction count and persisted records. */
function createCountingIndexedDB(initialRecords: Array<Record<string, unknown>> = []) {
  const records = new Map<string, Record<string, unknown>>();
  for (const rec of initialRecords) {
    records.set(String(rec.rowKey), structuredClone(rec));
  }
  let readwriteTxCount = 0;

  const db = {
    objectStoreNames: { contains: () => true },
    createObjectStore: () => ({}),
    transaction(_storeName: string, mode: IDBTransactionMode) {
      if (mode === 'readwrite') readwriteTxCount += 1;
      const tx = {
        error: null as Error | null,
        oncomplete: null as (() => void) | null,
        onerror: null as (() => void) | null,
        onabort: null as (() => void) | null,
        objectStore: () => ({
          getAll() {
            const req: any = { result: Array.from(records.values()).map((v) => structuredClone(v)), error: null, onsuccess: null, onerror: null };
            queueMicrotask(() => req.onsuccess?.());
            return req;
          },
          put(rec: Record<string, unknown>) {
            records.set(String(rec.rowKey), structuredClone(rec));
            return {};
          },
          delete(key: string) {
            records.delete(key);
            return {};
          },
          clear() {
            records.clear();
            return {};
          },
        }),
      };
      if (mode === 'readwrite') {
        queueMicrotask(() => tx.oncomplete?.());
      }
      return tx;
    },
    close() {},
  };

  const factory = {
    open() {
      const req: any = { result: db, error: null, onsuccess: null, onerror: null, onupgradeneeded: null };
      queueMicrotask(() => req.onsuccess?.());
      return req;
    },
  };

  return {
    factory: factory as unknown as IDBFactory,
    records,
    getReadwriteTxCount: () => readwriteTxCount,
    resetReadwriteTxCount: () => {
      readwriteTxCount = 0;
    },
  };
}

describe('SwiftDataHostStore SQLite index, pushdown, per-entity mirror, and batched IDB clear', () => {
  test('SQLite creates idx_swiftdata_entity_updated and uses index for PK & paginated queries', async () => {
    const sqlitePath = makeTempSqlitePath('index-plan.sqlite');
    const store = await createSwiftDataHostStore({ previewId: 'idx-plan', backend: 'sqlite', sqlitePath });
    store.exec({ op: 'upsert', entity: 'Book', id: 'b1', properties: { title: 'Dune' } });
    store.close();

    const inspectDb = new Database(sqlitePath);
    try {
      const indexes = inspectDb
        .query("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'swiftdata_models'")
        .all() as Array<{ name: string }>;
      expect(indexes.map((r) => r.name)).toContain('idx_swiftdata_entity_updated');

      const pkPlan = inspectDb
        .query(
          "EXPLAIN QUERY PLAN SELECT id, entity, properties_json, updated_at FROM swiftdata_models WHERE entity = ? AND id = ?"
        )
        .all('Book', 'b1') as Array<{ detail: string }>;
      expect(pkPlan.some((r) => /SEARCH swiftdata_models USING (PRIMARY KEY|INDEX sqlite_autoindex)/i.test(r.detail))).toBe(true);

      const pagePlan = inspectDb
        .query(
          "EXPLAIN QUERY PLAN SELECT id, entity, properties_json, updated_at FROM swiftdata_models WHERE entity = ? ORDER BY updated_at ASC, id ASC LIMIT ? OFFSET ?"
        )
        .all('Book', 20, 0) as Array<{ detail: string }>;
      expect(pagePlan.some((r) => r.detail.includes('idx_swiftdata_entity_updated'))).toBe(true);
      expect(pagePlan.some((r) => /USE TEMP B-TREE FOR ORDER BY/i.test(r.detail))).toBe(false);
    } finally {
      inspectDb.close();
    }
  });

  test('PK lookup pushdown parity across all filter forms, extra clauses, and pagination edge cases', async () => {
    const sqlitePath = makeTempSqlitePath('pk-parity.sqlite');
    const sqliteStore = await createSwiftDataHostStore({ previewId: 'pk-sql', backend: 'sqlite', sqlitePath });
    const memStore = await createSwiftDataHostStore({ previewId: 'pk-mem', backend: 'memory' });

    const rows = [
      { id: 'b1', props: { title: 'Dune', rating: 5 } },
      { id: 'b2', props: { title: 'Foundation', rating: 4 } },
      { id: 'b3', props: { title: 'Neuromancer', rating: 5 } },
    ];
    for (const r of rows) {
      sqliteStore.exec({ op: 'upsert', entity: 'Book', id: r.id, properties: r.props });
      memStore.exec({ op: 'upsert', entity: 'Book', id: r.id, properties: r.props });
    }

    const queries: SwiftDataQueryRequest[] = [
      { entity: 'Book', filter: { field: 'id', op: 'eq', value: 'b2' } },
      { entity: 'Book', filter: { id: 'b2' } },
      { entity: 'Book', rawFilterJSON: JSON.stringify({ id: 'b1', rating: { gte: 5 } }) },
      { entity: 'Book', filter: { clauses: [{ field: 'id', op: 'eq', value: 'b1' }, { field: 'rating', op: 'lt', value: 5 }] } },
      { entity: 'Book', filter: { clauses: [{ field: 'id', op: 'eq', value: 'b1' }, { field: 'id', op: 'eq', value: 'b2' }] } },
      { entity: 'Book', filter: { field: 'id', op: 'eq', value: 123 } },
      { entity: 'Book', filter: { field: 'id', op: 'eq', value: 'missing' } },
      { entity: 'Book', filter: { id: 'b1' }, offset: 1, limit: 10 },
      { entity: 'Book', filter: { id: 'b1' }, offset: 0, limit: 0 },
      { entity: 'Book', filter: { id: 'b1' }, offset: -5, limit: -1 },
      { entity: 'EmptyEntity', filter: { id: 'b1' } },
    ];

    for (const q of queries) {
      const sqlRes = sqliteStore.query(q);
      const memRes = memStore.query(q);
      expect(sqlRes.ok).toBe(true);
      expect(memRes.ok).toBe(true);
      expect(sqlRes.rows?.map((r) => [r.id, r.properties])).toEqual(
        memRes.rows?.map((r) => [r.id, r.properties])
      );
    }

    // Verify specific expected outcomes
    expect(sqliteStore.query(queries[0]!).rows?.map((r) => r.id)).toEqual(['b2']);
    expect(sqliteStore.query(queries[2]!).rows?.map((r) => r.id)).toEqual(['b1']);
    expect(sqliteStore.query(queries[3]!).rows).toEqual([]);
    expect(sqliteStore.query(queries[4]!).rows).toEqual([]);
    expect(sqliteStore.query(queries[5]!).rows).toEqual([]);
    expect(sqliteStore.query(queries[7]!).rows).toEqual([]);
    expect(sqliteStore.query(queries[8]!).rows).toEqual([]);
    expect(sqliteStore.query(queries[9]!).rows?.map((r) => r.id)).toEqual(['b1']);

    sqliteStore.close();
    memStore.close();
  });

  test('default-order paginated pushdown matches full-scan localeCompare semantics with updated_at ties and non-ASCII/mixed-case IDs', async () => {
    const sqlitePath = makeTempSqlitePath('ties-parity.sqlite');
    const store = await createSwiftDataHostStore({ previewId: 'ties', backend: 'sqlite', sqlitePath });

    // Seed rows with controlled timestamps including mixed-case & non-ASCII IDs that sort differently
    // under SQLite BINARY collation vs JS String.prototype.localeCompare.
    const seedDb = new Database(sqlitePath);
    const ins = seedDb.prepare(
      'INSERT INTO swiftdata_models (entity, id, properties_json, updated_at) VALUES (?, ?, ?, ?)'
    );
    const seeded: Array<[string, number]> = [
      // Bucket T=100 (5 tied rows with mixed-case and non-ASCII IDs)
      ['Zebra', 100],
      ['alpha', 100],
      ['Beta', 100],
      ['élan', 100],
      ['fable', 100],
      // Bucket T=200 (1 unique row)
      ['solo-200', 200],
      // Bucket T=300 (3 tied rows)
      ['Éclair', 300],
      ['apple', 300],
      ['Banana', 300],
      // Bucket T=400 (4 tied rows with Hangul & ASCII)
      ['나', 400],
      ['가', 400],
      ['a', 400],
      ['A', 400],
    ];
    for (const [id, ts] of seeded) {
      ins.run('Item', id, JSON.stringify({ tag: id, ts }), ts);
    }
    seedDb.close();

    const fullRes = store.query({ entity: 'Item' });
    expect(fullRes.ok).toBe(true);
    const allRows = fullRes.rows!;
    expect(allRows.length).toBe(seeded.length);

    // Exhaustively test every (offset, limit) window across bucket boundaries, inside single buckets,
    // and edge cases (limit=0, offset>count, negative, undefined, fractional).
    const offsets = [undefined, -3, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 12, 13, 50, 2.9];
    const limits = [undefined, -2, 0, 1, 2, 3, 4, 5, 7, 13, 100, 3.7];

    for (const offset of offsets) {
      for (const limit of limits) {
        const res = store.query({ entity: 'Item', offset, limit });
        expect(res.ok).toBe(true);
        const expected = referencePage(allRows, offset, limit);
        expect(res.rows?.map((r) => r.id)).toEqual(expected.map((r) => r.id));
      }
    }

    // Empty entity edge cases
    expect(store.query({ entity: 'NoSuchEntity', limit: 10, offset: 0 }).rows).toEqual([]);
    expect(store.query({ entity: 'NoSuchEntity', limit: 0, offset: 5 }).rows).toEqual([]);
    expect(store.query({ entity: 'NoSuchEntity', offset: 10 }).rows).toEqual([]);

    store.close();
  });

  test('bad condition: 20,000-row SQLite PK lookup and paginated queries return exact results quickly', async () => {
    const sqlitePath = makeTempSqlitePath('huge-20k.sqlite');
    const store = await createSwiftDataHostStore({ previewId: 'huge-20k', backend: 'sqlite', sqlitePath });

    const seedDb = new Database(sqlitePath);
    const ins = seedDb.prepare(
      'INSERT INTO swiftdata_models (entity, id, properties_json, updated_at) VALUES (?, ?, ?, ?)'
    );
    seedDb.transaction(() => {
      for (let i = 0; i < 20_000; i++) {
        const id = `item-${String(i).padStart(5, '0')}`;
        ins.run('Item', id, JSON.stringify({ idx: i, title: `Item ${i}` }), 1_700_000_000_000 + i);
      }
    })();
    seedDb.close();

    const pkRes = store.query({ entity: 'Item', filter: { field: 'id', op: 'eq', value: 'item-12345' } });
    expect(pkRes.ok).toBe(true);
    expect(pkRes.rows?.length).toBe(1);
    expect(pkRes.rows?.[0]?.id).toBe('item-12345');
    expect(pkRes.rows?.[0]?.properties.idx).toBe(12345);

    const pageRes = store.query({ entity: 'Item', offset: 19_980, limit: 20 });
    expect(pageRes.ok).toBe(true);
    expect(pageRes.rows?.length).toBe(20);
    expect(pageRes.rows?.[0]?.id).toBe('item-19980');
    expect(pageRes.rows?.[19]?.id).toBe('item-19999');

    const pastEnd = store.query({ entity: 'Item', offset: 20_000, limit: 20 });
    expect(pastEnd.ok).toBe(true);
    expect(pastEnd.rows).toEqual([]);

    store.close();
    // Closed store refuses further operations cleanly
    expect(store.query({ entity: 'Item', limit: 1 })).toMatchObject({ ok: false, code: 'STORE_CLOSED' });
    expect(store.exec({ op: 'clear', entity: 'Item' })).toMatchObject({ ok: false, code: 'STORE_CLOSED' });
  });

  test('per-entity mirror isolation, delete cleanup, and 5,000-row batched IDB clear in 1 transaction', async () => {
    const fake = createCountingIndexedDB();
    const store = await createSwiftDataHostStore({
      previewId: 'idb-batch-clear',
      backend: 'indexeddb',
      indexedDB: fake.factory,
    });

    // Seed 5,000 rows in EntityA and 50 rows in EntityB
    for (let i = 0; i < 5_000; i++) {
      store.exec({ op: 'upsert', entity: 'EntityA', id: `a-${i}`, properties: { idx: i } });
    }
    for (let i = 0; i < 50; i++) {
      store.exec({ op: 'upsert', entity: 'EntityB', id: `b-${i}`, properties: { idx: i } });
    }
    await store.flush();

    // O(1) PK lookup & entity isolation
    expect(store.query({ entity: 'EntityA', filter: { id: 'a-4242' } }).rows?.map((r) => r.id)).toEqual(['a-4242']);
    expect(store.query({ entity: 'EntityB', filter: { id: 'a-4242' } }).rows).toEqual([]);
    expect(store.query({ entity: 'EntityB' }).rows?.length).toBe(50);

    // Clear 5,000 rows of EntityA -> must execute in EXACTLY 1 readwrite transaction
    fake.resetReadwriteTxCount();
    const clearRes = store.exec({ op: 'clear', entity: 'EntityA' });
    await store.flush();
    expect(clearRes).toEqual({ ok: true, affected: 5_000 });
    expect(fake.getReadwriteTxCount()).toBe(1);

    // EntityA is gone from both mirror and IDB; EntityB is untouched
    expect(store.query({ entity: 'EntityA' }).rows).toEqual([]);
    expect(store.query({ entity: 'EntityB' }).rows?.length).toBe(50);
    expect(fake.records.size).toBe(50);

    // Clearing an already-empty entity spawns 0 transactions
    fake.resetReadwriteTxCount();
    expect(store.exec({ op: 'clear', entity: 'EntityA' })).toEqual({ ok: true, affected: 0 });
    await store.flush();
    expect(fake.getReadwriteTxCount()).toBe(0);

    // Delete single row in EntityB and verify re-hydration into a fresh store
    expect(store.exec({ op: 'delete', entity: 'EntityB', id: 'b-0' })).toEqual({ ok: true, affected: 1 });
    await store.flush();
    store.close();

    const store2 = await createSwiftDataHostStore({
      previewId: 'idb-batch-clear',
      backend: 'indexeddb',
      indexedDB: fake.factory,
    });
    expect(store2.query({ entity: 'EntityA' }).rows).toEqual([]);
    expect(store2.query({ entity: 'EntityB' }).rows?.length).toBe(49);
    expect(store2.query({ entity: 'EntityB', filter: { id: 'b-1' } }).rows?.map((r) => r.id)).toEqual(['b-1']);
    expect(store2.exec({ op: 'clear' })).toEqual({ ok: true, affected: 49 });
    await store2.flush();
    expect(fake.records.size).toBe(0);
    store2.close();
  });
});
