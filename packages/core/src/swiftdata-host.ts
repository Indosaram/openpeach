/**
 * OpenPeach SwiftData Host Persistence Engine (Universal: Bun SQLite + Browser IndexedDB)
 *
 * Implements the `openpeach_host.db_exec` and `openpeach_host.db_query` WASI/host
 * bridge for `swift/OpenPeachSDK/Sources/SwiftData/`:
 *   - Under Bun (headless/CLI): backed by `bun:sqlite`, scoped strictly per `previewId`
 *     at `<storageDir>/openpeach-swiftdata-<previewId>.sqlite` (or `:memory:`).
 *   - Under Browser (or injected mock `IDBFactory`): backed by `IndexedDB` database
 *     `openpeach-swiftdata-<previewId>` with synchronous write-through memory mirror
 *     so synchronous Wasm host calls execute deterministically without blocking.
 *
 * Browser-safe: zero static `node:*` or `bun:*` top-level imports.
 */

import { sanitizePreviewId, type OpenPeachHostImports } from './swiftwasm-runtime.ts';

export const SWIFTDATA_DB_PREFIX = 'openpeach-swiftdata';
export const SWIFTDATA_IDB_STORE_NAME = 'models';

export type SwiftDataBackendKind = 'sqlite' | 'indexeddb' | 'memory';

export interface SwiftDataRow {
  id: string;
  entity: string;
  properties: Record<string, unknown>;
  updatedAt?: number;
}

export interface SwiftDataSortSpec {
  property: string;
  order?: 'asc' | 'desc';
}

export interface SwiftDataExecRequest {
  op: 'init_schema' | 'schema' | 'upsert' | 'delete' | 'clear';
  entity?: string;
  id?: string;
  properties?: Record<string, unknown>;
  columns?: Array<{ name: string; typeName: string; isOptional?: boolean }>;
}

export interface SwiftDataExecResponse {
  ok: boolean;
  affected?: number;
  code?: string;
  error?: string;
}

export interface SwiftDataQueryRequest {
  entity: string;
  filter?: Record<string, unknown>;
  rawFilterJSON?: string;
  sort?: SwiftDataSortSpec[];
  limit?: number;
  offset?: number;
}

export interface SwiftDataQueryResponse {
  ok: boolean;
  rows?: SwiftDataRow[];
  code?: string;
  error?: string;
}

export interface CreateSwiftDataHostOptions {
  /** Preview session identifier used to isolate SQLite files & IndexedDB databases. */
  previewId?: string | null;
  /** Force a specific backend ('sqlite' | 'indexeddb' | 'memory'); auto-detects when omitted. */
  backend?: SwiftDataBackendKind;
  /** Directory for SQLite `.sqlite` files under Bun (defaults to OS temp dir / `.openpeach-swiftdata`). */
  storageDir?: string;
  /** Explicit SQLite file path override (Bun only). */
  sqlitePath?: string;
  /** Store SQLite in `:memory:` instead of on disk (Bun only). */
  inMemory?: boolean;
  /** Optional custom IndexedDB factory (e.g. browser `globalThis.indexedDB` or test mock). */
  indexedDB?: IDBFactory;
}

export function buildSwiftDataDbName(previewId?: string | null): string {
  const sanitized = previewId ? sanitizePreviewId(previewId) : '';
  return sanitized.length > 0
    ? `${SWIFTDATA_DB_PREFIX}-${sanitized}`
    : `${SWIFTDATA_DB_PREFIX}-default`;
}

function isBunRuntime(): boolean {
  return typeof (globalThis as { Bun?: unknown }).Bun !== 'undefined';
}

function dynamicImport(specifier: string): Promise<any> {
  // Indirect dynamic import keeps `--target=browser` bundlers from resolving Bun/Node built-ins.
  return new Function('s', 'return import(s);')(specifier);
}

const VALID_FILTER_OPS = new Set(['eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'contains', 'in']);

interface ParsedFilterClause {
  field: string;
  op: 'eq' | 'ne' | 'gt' | 'gte' | 'lt' | 'lte' | 'contains' | 'in';
  value: unknown;
}

function parseAndValidateFilter(
  rawFilterJSON: string | undefined,
  filterObj: Record<string, unknown> | undefined
): { ok: true; clauses: ParsedFilterClause[] } | { ok: false; error: string } {
  let obj: Record<string, unknown> | undefined = filterObj;

  if (rawFilterJSON !== undefined && rawFilterJSON.length > 0) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawFilterJSON);
    } catch (err) {
      return {
        ok: false,
        error: `Corrupted filter JSON: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, error: 'Filter payload must be a JSON object.' };
    }
    obj = parsed as Record<string, unknown>;
  }

  if (!obj) {
    return { ok: true, clauses: [] };
  }

  const clauses: ParsedFilterClause[] = [];

  // Form 1: { field: "rating", op: "gte", value: 4 }
  if ('field' in obj || 'op' in obj) {
    const field = obj.field;
    const op = obj.op;
    if (typeof field !== 'string' || field.trim().length === 0) {
      return { ok: false, error: 'Filter clause missing non-empty string "field".' };
    }
    if (typeof op !== 'string' || !VALID_FILTER_OPS.has(op)) {
      return { ok: false, error: `Unsupported filter operator "${String(op)}".` };
    }
    if (!('value' in obj)) {
      return { ok: false, error: 'Filter clause missing "value".' };
    }
    clauses.push({
      field,
      op: op as ParsedFilterClause['op'],
      value: obj.value,
    });
    return { ok: true, clauses };
  }

  // Form 2: { clauses: [ { field, op, value }, ... ] }
  if ('clauses' in obj) {
    if (!Array.isArray(obj.clauses)) {
      return { ok: false, error: '"clauses" must be an array.' };
    }
    for (const rawClause of obj.clauses) {
      if (!rawClause || typeof rawClause !== 'object' || Array.isArray(rawClause)) {
        return { ok: false, error: 'Each filter clause must be an object.' };
      }
      const c = rawClause as Record<string, unknown>;
      if (typeof c.field !== 'string' || c.field.trim().length === 0) {
        return { ok: false, error: 'Filter clause missing non-empty string "field".' };
      }
      if (typeof c.op !== 'string' || !VALID_FILTER_OPS.has(c.op)) {
        return { ok: false, error: `Unsupported filter operator "${String(c.op)}".` };
      }
      clauses.push({
        field: c.field,
        op: c.op as ParsedFilterClause['op'],
        value: c.value,
      });
    }
    return { ok: true, clauses };
  }

  // Form 3: { rating: { gte: 4 }, title: "Dune" }
  for (const [field, condition] of Object.entries(obj)) {
    if (condition && typeof condition === 'object' && !Array.isArray(condition)) {
      const condEntries = Object.entries(condition as Record<string, unknown>);
      if (condEntries.length === 0) {
        return { ok: false, error: `Empty operator object for field "${field}".` };
      }
      for (const [op, val] of condEntries) {
        if (!VALID_FILTER_OPS.has(op)) {
          return { ok: false, error: `Unsupported filter operator "${op}" for field "${field}".` };
        }
        clauses.push({ field, op: op as ParsedFilterClause['op'], value: val });
      }
    } else {
      clauses.push({ field, op: 'eq', value: condition });
    }
  }

  return { ok: true, clauses };
}

function matchesClause(row: SwiftDataRow, clause: ParsedFilterClause): boolean {
  const actual = clause.field === 'id' ? row.id : row.properties[clause.field];
  const expected = clause.value;

  switch (clause.op) {
    case 'eq':
      return actual === expected;
    case 'ne':
      return actual !== expected;
    case 'gt':
      return typeof actual === 'number' && typeof expected === 'number'
        ? actual > expected
        : String(actual ?? '') > String(expected ?? '');
    case 'gte':
      return typeof actual === 'number' && typeof expected === 'number'
        ? actual >= expected
        : String(actual ?? '') >= String(expected ?? '');
    case 'lt':
      return typeof actual === 'number' && typeof expected === 'number'
        ? actual < expected
        : String(actual ?? '') < String(expected ?? '');
    case 'lte':
      return typeof actual === 'number' && typeof expected === 'number'
        ? actual <= expected
        : String(actual ?? '') <= String(expected ?? '');
    case 'contains':
      return typeof actual === 'string' && typeof expected === 'string'
        ? actual.includes(expected)
        : false;
    case 'in':
      return Array.isArray(expected) ? expected.includes(actual) : false;
  }
}

function compareValues(a: unknown, b: unknown): number {
  if (a === b) return 0;
  if (a === undefined || a === null) return -1;
  if (b === undefined || b === null) return 1;
  if (typeof a === 'number' && typeof b === 'number') {
    return a - b;
  }
  return String(a).localeCompare(String(b));
}

function applyQueryModifiers(rows: SwiftDataRow[], req: SwiftDataQueryRequest, clauses: ParsedFilterClause[]): SwiftDataRow[] {
  let result = clauses.length > 0 ? rows.filter((r) => clauses.every((c) => matchesClause(r, c))) : rows.slice();

  if (Array.isArray(req.sort) && req.sort.length > 0) {
    result.sort((a, b) => {
      for (const spec of req.sort!) {
        const av = spec.property === 'id' ? a.id : a.properties[spec.property];
        const bv = spec.property === 'id' ? b.id : b.properties[spec.property];
        const cmp = compareValues(av, bv);
        if (cmp !== 0) {
          return spec.order === 'desc' ? -cmp : cmp;
        }
      }
      return a.id.localeCompare(b.id);
    });
  } else {
    result.sort((a, b) => (a.updatedAt ?? 0) - (b.updatedAt ?? 0) || a.id.localeCompare(b.id));
  }

  const offset = typeof req.offset === 'number' && Number.isFinite(req.offset) && req.offset > 0
    ? Math.floor(req.offset)
    : 0;
  if (offset > 0) {
    result = result.slice(offset);
  }

  if (typeof req.limit === 'number' && Number.isFinite(req.limit) && req.limit >= 0) {
    result = result.slice(0, Math.floor(req.limit));
  }

  return result;
}

interface StoredIdbRecord {
  rowKey: string;
  entity: string;
  id: string;
  properties: Record<string, unknown>;
  updatedAt: number;
}

interface SqliteRawRow {
  id: string;
  entity: string;
  properties_json: string;
  updated_at: number;
}

interface SqlitePreparedStatements {
  upsert: any;
  delete: any;
  clearEntity: any;
  clearAll: any;
  selectByPk: any;
  selectEntity: any;
  selectPage: any;
  selectByUpdatedAt: any;
  countBeforeUpdatedAt: any;
}

const MAX_SAFE_SQLITE_INDEX = Number.MAX_SAFE_INTEGER - 2;

function decodeSqliteRow(r: SqliteRawRow): SwiftDataRow {
  let props: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(r.properties_json);
    if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
      props = parsed as Record<string, unknown>;
    }
  } catch {
    props = {};
  }
  return {
    id: r.id,
    entity: r.entity,
    properties: props,
    updatedAt: r.updated_at,
  };
}

function findExactPkClause(
  clauses: ParsedFilterClause[]
): { found: true; id: string | null } | { found: false } {
  for (const clause of clauses) {
    if (clause.field === 'id' && clause.op === 'eq') {
      return { found: true, id: typeof clause.value === 'string' ? clause.value : null };
    }
  }
  return { found: false };
}

/**
 * Preview-scoped SwiftData persistence host supporting both `bun:sqlite` and `IndexedDB`.
 */
export class SwiftDataHostStore {
  readonly previewId: string;
  readonly dbName: string;
  readonly backend: SwiftDataBackendKind;
  readonly sqlitePath: string | null;

  private sqliteDb: any = null;
  private sqliteStmts: SqlitePreparedStatements | null = null;
  private idbFactory: IDBFactory | null = null;
  private idbDb: IDBDatabase | null = null;
  private readonly mirror = new Map<string, Map<string, SwiftDataRow>>();
  private readonly pendingWrites = new Set<Promise<void>>();
  private writeFailure: Error | null = null;
  private initPromise: Promise<void>;
  private closed = false;

  constructor(options: CreateSwiftDataHostOptions = {}) {
    this.previewId = options.previewId ? sanitizePreviewId(options.previewId) || 'default' : 'default';
    this.dbName = buildSwiftDataDbName(this.previewId);

    const requestedBackend = options.backend;
    if (requestedBackend) {
      this.backend = requestedBackend;
    } else if (options.indexedDB) {
      this.backend = 'indexeddb';
    } else if (isBunRuntime()) {
      this.backend = 'sqlite';
    } else if (typeof globalThis.indexedDB !== 'undefined') {
      this.backend = 'indexeddb';
    } else {
      this.backend = 'memory';
    }

    this.idbFactory = options.indexedDB ?? (typeof globalThis.indexedDB !== 'undefined' ? globalThis.indexedDB : null);

    if (this.backend === 'sqlite') {
      if (options.inMemory) {
        this.sqlitePath = ':memory:';
      } else if (options.sqlitePath) {
        this.sqlitePath = options.sqlitePath;
      } else if (options.storageDir) {
        this.sqlitePath = `${options.storageDir.replace(/[\\/]+$/, '')}/${this.dbName}.sqlite`;
      } else {
        this.sqlitePath = null;
      }
      this.initPromise = this.initSqlite(options);
    } else if (this.backend === 'indexeddb') {
      this.sqlitePath = null;
      this.initPromise = this.initIndexedDb();
    } else {
      this.sqlitePath = null;
      this.initPromise = Promise.resolve();
    }
  }

  private async initSqlite(options: CreateSwiftDataHostOptions): Promise<void> {
    const [{ Database }, fsMod, osMod, pathMod] = await Promise.all([
      dynamicImport('bun:sqlite'),
      dynamicImport('node:fs'),
      dynamicImport('node:os'),
      dynamicImport('node:path'),
    ]);
    // close() may run while the modules load; a closed store must not create or open the file.
    if (this.closed) return;

    let targetPath = this.sqlitePath;
    if (!targetPath) {
      const baseDir = options.storageDir ?? pathMod.join(osMod.tmpdir(), 'openpeach-swiftdata');
      fsMod.mkdirSync(baseDir, { recursive: true });
      targetPath = pathMod.join(baseDir, `${this.dbName}.sqlite`);
      (this as { sqlitePath: string | null }).sqlitePath = targetPath;
    } else if (targetPath !== ':memory:') {
      fsMod.mkdirSync(pathMod.dirname(targetPath), { recursive: true });
    }

    const db = new Database(targetPath, { create: true });
    const prepared: any[] = [];
    const prepare = (sql: string): any => {
      const stmt = db.prepare(sql);
      prepared.push(stmt);
      return stmt;
    };
    try {
      db.run('PRAGMA journal_mode = WAL;');
      db.run('PRAGMA busy_timeout = 5000;');
      db.run(`
        CREATE TABLE IF NOT EXISTS swiftdata_models (
          entity TEXT NOT NULL,
          id TEXT NOT NULL,
          properties_json TEXT NOT NULL,
          updated_at INTEGER NOT NULL,
          PRIMARY KEY (entity, id)
        );
      `);
      db.run(`
        CREATE INDEX IF NOT EXISTS idx_swiftdata_entity_updated
          ON swiftdata_models(entity, updated_at, id);
      `);
      const stmts: SqlitePreparedStatements = {
        upsert: prepare(
          'INSERT OR REPLACE INTO swiftdata_models (entity, id, properties_json, updated_at) VALUES (?, ?, ?, ?)'
        ),
        delete: prepare('DELETE FROM swiftdata_models WHERE entity = ? AND id = ?'),
        clearEntity: prepare('DELETE FROM swiftdata_models WHERE entity = ?'),
        clearAll: prepare('DELETE FROM swiftdata_models'),
        selectByPk: prepare(
          'SELECT id, entity, properties_json, updated_at FROM swiftdata_models WHERE entity = ? AND id = ?'
        ),
        selectEntity: prepare(
          'SELECT id, entity, properties_json, updated_at FROM swiftdata_models WHERE entity = ?'
        ),
        selectPage: prepare(
          'SELECT id, entity, properties_json, updated_at FROM swiftdata_models WHERE entity = ? ORDER BY updated_at ASC, id ASC LIMIT ? OFFSET ?'
        ),
        selectByUpdatedAt: prepare(
          'SELECT id, entity, properties_json, updated_at FROM swiftdata_models WHERE entity = ? AND updated_at = ?'
        ),
        countBeforeUpdatedAt: prepare(
          'SELECT COUNT(*) AS cnt FROM swiftdata_models WHERE entity = ? AND updated_at < ?'
        ),
      };
      this.sqliteDb = db;
      this.sqliteStmts = stmts;
    } catch (err) {
      for (const stmt of prepared) {
        try {
          stmt.finalize?.();
        } catch {
          // ignore finalize errors during init rollback
        }
      }
      try {
        db.close();
      } catch {
        // ignore close errors during init rollback
      }
      this.sqliteStmts = null;
      this.sqliteDb = null;
      throw err;
    }
  }

  private async initIndexedDb(): Promise<void> {
    if (!this.idbFactory) return;

    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = this.idbFactory!.open(this.dbName, 1);
      req.onupgradeneeded = () => {
        const database = req.result;
        if (!database.objectStoreNames.contains(SWIFTDATA_IDB_STORE_NAME)) {
          database.createObjectStore(SWIFTDATA_IDB_STORE_NAME, { keyPath: 'rowKey' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error ?? new Error(`Failed to open IndexedDB ${this.dbName}`));
    });

    if (this.closed) {
      db.close();
      return;
    }
    this.idbDb = db;

    // Hydrate mirror from persisted IndexedDB records
    const persisted = await new Promise<StoredIdbRecord[]>((resolve, reject) => {
      const tx = db.transaction(SWIFTDATA_IDB_STORE_NAME, 'readonly');
      const store = tx.objectStore(SWIFTDATA_IDB_STORE_NAME);
      const getAllReq = store.getAll();
      getAllReq.onsuccess = () => resolve((getAllReq.result as StoredIdbRecord[]) ?? []);
      getAllReq.onerror = () => reject(getAllReq.error ?? new Error('IndexedDB getAll failed'));
    });

    if (this.closed) return;

    this.mirror.clear();
    for (const rec of persisted) {
      if (rec && typeof rec.entity === 'string' && typeof rec.id === 'string') {
        let entityMap = this.mirror.get(rec.entity);
        if (!entityMap) {
          entityMap = new Map<string, SwiftDataRow>();
          this.mirror.set(rec.entity, entityMap);
        }
        entityMap.set(rec.id, {
          id: rec.id,
          entity: rec.entity,
          properties: rec.properties ?? {},
          updatedAt: rec.updatedAt ?? 0,
        });
      }
    }
  }

  private rowKey(entity: string, id: string): string {
    return `${entity}::${id}`;
  }

  /** Wait until the backing SQLite or IndexedDB store is initialized and hydrated. */
  async ready(): Promise<void> {
    await this.initPromise;
  }

  /**
   * Wait for all queued asynchronous IndexedDB write-through transactions to commit.
   * Rejects with the first write-through failure: once a write is lost, the mirror no longer
   * matches the durable store, so no later flush can claim durability.
   */
  async flush(): Promise<void> {
    await this.initPromise;
    await Promise.allSettled(Array.from(this.pendingWrites));
    if (this.writeFailure) throw this.writeFailure;
  }

  private enqueueIdbWrite(fn: (store: IDBObjectStore) => void): void {
    if (!this.idbDb || this.closed) return;
    const db = this.idbDb;
    const p = new Promise<void>((resolve, reject) => {
      try {
        const tx = db.transaction(SWIFTDATA_IDB_STORE_NAME, 'readwrite');
        const store = tx.objectStore(SWIFTDATA_IDB_STORE_NAME);
        fn(store);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
        tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
      } catch (err) {
        reject(err);
      }
    });
    this.pendingWrites.add(p);
    p.then(
      () => {
        this.pendingWrites.delete(p);
      },
      (err: unknown) => {
        this.pendingWrites.delete(p);
        this.writeFailure ??= err instanceof Error ? err : new Error(String(err));
      }
    );
  }

  /** Synchronous exec handler for `openpeach_host.db_exec`. */
  exec(req: SwiftDataExecRequest): SwiftDataExecResponse {
    if (this.closed) {
      return { ok: false, code: 'STORE_CLOSED', error: 'SwiftDataHostStore is closed.' };
    }
    if (!req || typeof req !== 'object' || typeof req.op !== 'string') {
      return { ok: false, code: 'INVALID_REQUEST', error: 'db_exec payload must include string "op".' };
    }

    try {
      switch (req.op) {
        case 'init_schema':
        case 'schema':
          return { ok: true, affected: 0 };

        case 'upsert': {
          if (typeof req.entity !== 'string' || !req.entity || typeof req.id !== 'string' || !req.id) {
            return { ok: false, code: 'INVALID_UPSERT', error: 'upsert requires non-empty entity and id.' };
          }
          const props = req.properties && typeof req.properties === 'object' ? req.properties : {};
          const now = Date.now();

          if (this.backend === 'sqlite' && this.sqliteDb && this.sqliteStmts) {
            this.sqliteStmts.upsert.run(req.entity, req.id, JSON.stringify(props), now);
            return { ok: true, affected: 1 };
          }

          let entityMap = this.mirror.get(req.entity);
          if (!entityMap) {
            entityMap = new Map<string, SwiftDataRow>();
            this.mirror.set(req.entity, entityMap);
          }
          entityMap.set(req.id, {
            id: req.id,
            entity: req.entity,
            properties: { ...props },
            updatedAt: now,
          });
          if (this.backend === 'indexeddb') {
            const key = this.rowKey(req.entity, req.id);
            const record: StoredIdbRecord = {
              rowKey: key,
              entity: req.entity,
              id: req.id,
              properties: { ...props },
              updatedAt: now,
            };
            this.enqueueIdbWrite((store) => {
              store.put(record);
            });
          }
          return { ok: true, affected: 1 };
        }

        case 'delete': {
          if (typeof req.entity !== 'string' || !req.entity || typeof req.id !== 'string' || !req.id) {
            return { ok: true, affected: 0 };
          }

          if (this.backend === 'sqlite' && this.sqliteDb && this.sqliteStmts) {
            const info = this.sqliteStmts.delete.run(req.entity, req.id);
            const affected = typeof info?.changes === 'number' ? info.changes : 0;
            return { ok: true, affected };
          }

          const entityMap = this.mirror.get(req.entity);
          const existed = entityMap ? entityMap.delete(req.id) : false;
          if (entityMap && entityMap.size === 0) {
            this.mirror.delete(req.entity);
          }
          if (this.backend === 'indexeddb') {
            const key = this.rowKey(req.entity, req.id);
            this.enqueueIdbWrite((store) => {
              store.delete(key);
            });
          }
          return { ok: true, affected: existed ? 1 : 0 };
        }

        case 'clear': {
          if (this.backend === 'sqlite' && this.sqliteDb && this.sqliteStmts) {
            if (req.entity) {
              const info = this.sqliteStmts.clearEntity.run(req.entity);
              return { ok: true, affected: typeof info?.changes === 'number' ? info.changes : 0 };
            }
            const info = this.sqliteStmts.clearAll.run();
            return { ok: true, affected: typeof info?.changes === 'number' ? info.changes : 0 };
          }

          let removed = 0;
          if (req.entity) {
            const entityMap = this.mirror.get(req.entity);
            if (entityMap) {
              removed = entityMap.size;
              const keysToDelete =
                this.backend === 'indexeddb'
                  ? Array.from(entityMap.keys(), (id) => this.rowKey(req.entity!, id))
                  : null;
              this.mirror.delete(req.entity);
              if (keysToDelete && keysToDelete.length > 0) {
                this.enqueueIdbWrite((store) => {
                  for (const key of keysToDelete) {
                    store.delete(key);
                  }
                });
              }
            }
          } else {
            for (const entityMap of this.mirror.values()) {
              removed += entityMap.size;
            }
            this.mirror.clear();
            if (this.backend === 'indexeddb') {
              this.enqueueIdbWrite((store) => {
                store.clear();
              });
            }
          }
          return { ok: true, affected: removed };
        }

        default:
          return { ok: false, code: 'UNKNOWN_OP', error: `Unknown db_exec op: ${String((req as any).op)}` };
      }
    } catch (err) {
      return {
        ok: false,
        code: 'EXEC_ERROR',
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  /**
   * Index-backed default-order pagination for SQLite (`ORDER BY updated_at ASC, id ASC`).
   * Guards `updated_at` ties across page boundaries with `localeCompare` tie-breaking so
   * results remain 100% identical to `applyQueryModifiers` even for mixed-case or non-ASCII IDs.
   */
  private querySqliteDefaultPage(entity: string, offset: number, limit: number | null): SwiftDataRow[] {
    if (offset > MAX_SAFE_SQLITE_INDEX) {
      return [];
    }
    const effectiveLimit = limit !== null && limit <= MAX_SAFE_SQLITE_INDEX ? limit : null;
    const stmts = this.sqliteStmts!;
    const hasPrev = offset > 0;
    const fetchOffset = hasPrev ? offset - 1 : 0;
    const fetchLimit = effectiveLimit !== null ? effectiveLimit + (hasPrev ? 1 : 0) + 1 : -1;

    const windowRows = stmts.selectPage.all(entity, fetchLimit, fetchOffset) as SqliteRawRow[];
    const startIdx = hasPrev ? 1 : 0;
    const prevRow = hasPrev ? windowRows[0] : undefined;
    const pageRows =
      effectiveLimit !== null
        ? windowRows.slice(startIdx, startIdx + effectiveLimit)
        : windowRows.slice(startIdx);
    const nextRow =
      effectiveLimit !== null && windowRows.length > startIdx + effectiveLimit
        ? windowRows[startIdx + effectiveLimit]
        : undefined;

    if (pageRows.length === 0) {
      return [];
    }

    const minT = pageRows[0]!.updated_at;
    const maxT = pageRows[pageRows.length - 1]!.updated_at;
    const leftTie = prevRow !== undefined && prevRow.updated_at === minT;
    const rightTie = nextRow !== undefined && nextRow.updated_at === maxT;

    if (!leftTie && !rightTie) {
      let hasInternalTie = false;
      for (let i = 1; i < pageRows.length; i++) {
        if (pageRows[i]!.updated_at === pageRows[i - 1]!.updated_at) {
          hasInternalTie = true;
          break;
        }
      }
      if (hasInternalTie) {
        pageRows.sort((a, b) => a.updated_at - b.updated_at || a.id.localeCompare(b.id));
      }
      return pageRows.map(decodeSqliteRow);
    }

    if (minT === maxT) {
      const tieRows = stmts.selectByUpdatedAt.all(entity, minT) as SqliteRawRow[];
      tieRows.sort((a, b) => a.id.localeCompare(b.id));
      const beforeCount = hasPrev
        ? ((stmts.countBeforeUpdatedAt.get(entity, minT) as { cnt: number } | null)?.cnt ?? 0)
        : 0;
      const localStart = Math.max(0, offset - beforeCount);
      const sliced =
        effectiveLimit !== null
          ? tieRows.slice(localStart, localStart + effectiveLimit)
          : tieRows.slice(localStart);
      return sliced.map(decodeSqliteRow);
    }

    const orderedRaw: SqliteRawRow[] = [];

    if (leftTie) {
      const tieRows = stmts.selectByUpdatedAt.all(entity, minT) as SqliteRawRow[];
      tieRows.sort((a, b) => a.id.localeCompare(b.id));
      const beforeCount =
        (stmts.countBeforeUpdatedAt.get(entity, minT) as { cnt: number } | null)?.cnt ?? 0;
      const localStart = Math.max(0, offset - beforeCount);
      for (let i = localStart; i < tieRows.length; i++) {
        orderedRaw.push(tieRows[i]!);
      }
    } else {
      const leftRows = pageRows.filter((r) => r.updated_at === minT);
      if (leftRows.length > 1) {
        leftRows.sort((a, b) => a.id.localeCompare(b.id));
      }
      for (const r of leftRows) orderedRaw.push(r);
    }

    const middleRows = pageRows.filter((r) => r.updated_at > minT && r.updated_at < maxT);
    if (middleRows.length > 1) {
      let hasMiddleTie = false;
      for (let i = 1; i < middleRows.length; i++) {
        if (middleRows[i]!.updated_at === middleRows[i - 1]!.updated_at) {
          hasMiddleTie = true;
          break;
        }
      }
      if (hasMiddleTie) {
        middleRows.sort((a, b) => a.updated_at - b.updated_at || a.id.localeCompare(b.id));
      }
    }
    for (const r of middleRows) orderedRaw.push(r);

    if (rightTie) {
      const remaining = effectiveLimit !== null ? effectiveLimit - orderedRaw.length : -1;
      if (remaining > 0) {
        const tieRows = stmts.selectByUpdatedAt.all(entity, maxT) as SqliteRawRow[];
        tieRows.sort((a, b) => a.id.localeCompare(b.id));
        const take = Math.min(remaining, tieRows.length);
        for (let i = 0; i < take; i++) {
          orderedRaw.push(tieRows[i]!);
        }
      }
    } else {
      const rightRows = pageRows.filter((r) => r.updated_at === maxT);
      if (rightRows.length > 1) {
        rightRows.sort((a, b) => a.id.localeCompare(b.id));
      }
      for (const r of rightRows) orderedRaw.push(r);
    }

    return orderedRaw.map(decodeSqliteRow);
  }

  /** Synchronous query handler for `openpeach_host.db_query`. */
  query(req: SwiftDataQueryRequest): SwiftDataQueryResponse {
    if (this.closed) {
      return { ok: false, code: 'STORE_CLOSED', error: 'SwiftDataHostStore is closed.' };
    }
    if (!req || typeof req !== 'object' || typeof req.entity !== 'string' || !req.entity) {
      return { ok: false, code: 'INVALID_QUERY', error: 'db_query requires non-empty string "entity".' };
    }

    const parsedFilter = parseAndValidateFilter(req.rawFilterJSON, req.filter);
    if (!parsedFilter.ok) {
      return { ok: false, code: 'INVALID_FILTER', error: parsedFilter.error };
    }

    const hasLimit = typeof req.limit === 'number' && Number.isFinite(req.limit) && req.limit >= 0;
    const limit = hasLimit ? Math.floor(req.limit!) : null;
    if (limit === 0) {
      return { ok: true, rows: [] };
    }

    const offset =
      typeof req.offset === 'number' && Number.isFinite(req.offset) && req.offset > 0
        ? Math.floor(req.offset)
        : 0;

    try {
      const pkClause = findExactPkClause(parsedFilter.clauses);
      if (pkClause.found) {
        if (pkClause.id === null) {
          return { ok: true, rows: [] };
        }
        let candidateRows: SwiftDataRow[] = [];
        if (this.backend === 'sqlite' && this.sqliteDb && this.sqliteStmts) {
          const dbRow = this.sqliteStmts.selectByPk.get(req.entity, pkClause.id) as
            | SqliteRawRow
            | null
            | undefined;
          if (dbRow) {
            candidateRows = [decodeSqliteRow(dbRow)];
          }
        } else {
          const row = this.mirror.get(req.entity)?.get(pkClause.id);
          if (row) {
            candidateRows = [
              {
                id: row.id,
                entity: row.entity,
                properties: { ...row.properties },
                updatedAt: row.updatedAt,
              },
            ];
          }
        }
        if (candidateRows.length === 0) {
          return { ok: true, rows: [] };
        }
        const filtered = applyQueryModifiers(candidateRows, req, parsedFilter.clauses);
        return { ok: true, rows: filtered };
      }

      if (this.backend === 'sqlite' && this.sqliteDb && this.sqliteStmts) {
        const hasCustomSort = Array.isArray(req.sort) && req.sort.length > 0;
        if (parsedFilter.clauses.length === 0 && !hasCustomSort && (hasLimit || offset > 0)) {
          return { ok: true, rows: this.querySqliteDefaultPage(req.entity, offset, limit) };
        }

        const dbRows = this.sqliteStmts.selectEntity.all(req.entity) as SqliteRawRow[];
        const allEntityRows: SwiftDataRow[] = new Array(dbRows.length);
        for (let i = 0; i < dbRows.length; i++) {
          allEntityRows[i] = decodeSqliteRow(dbRows[i]!);
        }
        const filtered = applyQueryModifiers(allEntityRows, req, parsedFilter.clauses);
        return { ok: true, rows: filtered };
      }

      const entityMap = this.mirror.get(req.entity);
      if (!entityMap || entityMap.size === 0) {
        return { ok: true, rows: [] };
      }
      const allEntityRows: SwiftDataRow[] = [];
      for (const row of entityMap.values()) {
        allEntityRows.push({
          id: row.id,
          entity: row.entity,
          properties: { ...row.properties },
          updatedAt: row.updatedAt,
        });
      }

      const filtered = applyQueryModifiers(allEntityRows, req, parsedFilter.clauses);
      return { ok: true, rows: filtered };
    } catch (err) {
      return {
        ok: false,
        code: 'QUERY_ERROR',
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  /**
   * Builds `openpeach_host.db_exec` and `openpeach_host.db_query` Wasm imports
   * bound to the active Wasm instance's linear memory view.
   */
  createWasmHostImports(
    getMemoryU8: () => Uint8Array
  ): Pick<OpenPeachHostImports, 'db_exec' | 'db_query'> {
    const encoder = new TextEncoder();
    const decoder = new TextDecoder();

    const invoke = (
      isQuery: boolean,
      reqPtr: number,
      reqLen: number,
      outPtr: number,
      outCap: number
    ): number => {
      try {
        const u8 = getMemoryU8();
        const reqStr = decoder.decode(u8.subarray(reqPtr, reqPtr + reqLen));
        let reqObj: any;
        try {
          reqObj = JSON.parse(reqStr);
        } catch (err) {
          const errBytes = encoder.encode(
            JSON.stringify({
              ok: false,
              code: 'MALFORMED_JSON',
              error: `Malformed request JSON: ${err instanceof Error ? err.message : String(err)}`,
            })
          );
          if (errBytes.length > outCap) return -errBytes.length;
          u8.set(errBytes, outPtr);
          return errBytes.length;
        }

        const resp = isQuery ? this.query(reqObj) : this.exec(reqObj);
        const respBytes = encoder.encode(JSON.stringify(resp));
        if (respBytes.length > outCap) {
          // Signal required buffer size so Swift can allocate and retry cleanly
          return -respBytes.length;
        }
        u8.set(respBytes, outPtr);
        return respBytes.length;
      } catch {
        return -1;
      }
    };

    return {
      db_exec: (reqPtr: number, reqLen: number, outPtr: number, outCap: number) =>
        invoke(false, reqPtr, reqLen, outPtr, outCap),
      db_query: (reqPtr: number, reqLen: number, outPtr: number, outCap: number) =>
        invoke(true, reqPtr, reqLen, outPtr, outCap),
    };
  }

  /** Close SQLite or IndexedDB handles cleanly without leaking locks. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    const stmts = this.sqliteStmts;
    this.sqliteStmts = null;
    if (stmts) {
      for (const stmt of Object.values(stmts)) {
        try {
          stmt.finalize?.();
        } catch {
          // ignore finalize errors
        }
      }
    }
    const db = this.sqliteDb;
    this.sqliteDb = null;
    if (db) {
      try {
        db.close();
      } catch {
        // ignore close errors
      }
    }
    const idb = this.idbDb;
    this.idbDb = null;
    if (idb) {
      try {
        idb.close();
      } catch {
        // ignore close errors
      }
    }
    this.mirror.clear();
  }
}

export async function createSwiftDataHostStore(
  options: CreateSwiftDataHostOptions = {}
): Promise<SwiftDataHostStore> {
  const store = new SwiftDataHostStore(options);
  await store.ready();
  return store;
}
