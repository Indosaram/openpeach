/**
 * @openpeach/react-native — Production `expo-sqlite` Runtime (Backed by `bun:sqlite`)
 *
 * Replaces the legacy regex Map stub with a real SQLite engine (`bun:sqlite` `Database`)
 * supporting full SQL DDL/DML (`CREATE TABLE`, `INSERT`, `SELECT ... WHERE/JOIN`,
 * `UPDATE`, `DELETE`, parameterized positional and named bindings, prepared statements,
 * transactions with rollback, and React `SQLiteProvider` / `useSQLiteContext`).
 */

import { Database, type Statement } from 'bun:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import React, { createContext, useContext, useMemo, type ReactNode } from 'react';

export interface SQLiteRunResult {
  changes: number;
  lastInsertRowId: number;
}

export type SQLiteBindValue = string | number | null | boolean | Uint8Array;
export type SQLiteBindParams =
  | Record<string, SQLiteBindValue>
  | ReadonlyArray<SQLiteBindValue>;

export interface SQLiteOpenOptions {
  enableChangeListener?: boolean;
  enableCRSQLite?: boolean;
  finalizeUnusedStatementsBeforeClosing?: boolean;
  useNewConnection?: boolean;
}

function normalizeBindParams(
  params: unknown[],
): { mode: 'none' } | { mode: 'named'; value: Record<string, SQLiteBindValue> } | { mode: 'positional'; values: SQLiteBindValue[] } {
  if (params.length === 0) {
    return { mode: 'none' };
  }
  if (params.length === 1) {
    const first = params[0];
    if (first === undefined) return { mode: 'none' };
    if (Array.isArray(first)) {
      return { mode: 'positional', values: first as SQLiteBindValue[] };
    }
    if (
      first !== null &&
      typeof first === 'object' &&
      !(first instanceof Uint8Array)
    ) {
      return { mode: 'named', value: first as Record<string, SQLiteBindValue> };
    }
  }
  return { mode: 'positional', values: params as SQLiteBindValue[] };
}

function resolveDatabaseLocation(name: string): string {
  const trimmed = (name || 'default.db').trim();
  if (trimmed === ':memory:' || trimmed === '') {
    return ':memory:';
  }
  if (trimmed.startsWith('file://')) {
    const fsPath = trimmed.slice('file://'.length);
    fs.mkdirSync(path.dirname(fsPath), { recursive: true });
    return fsPath;
  }
  if (path.isAbsolute(trimmed) || trimmed.startsWith('./') || trimmed.startsWith('../')) {
    const resolved = path.resolve(trimmed);
    fs.mkdirSync(path.dirname(resolved), { recursive: true });
    return resolved;
  }
  // Named logical DBs (e.g. 'app.db') use an isolated in-memory bun:sqlite Database cached by name
  return ':memory:';
}

export interface SQLiteExecuteSyncResult<T = Record<string, unknown>> {
  readonly changes: number;
  readonly lastInsertRowId: number;
  getAllSync(): T[];
  getFirstSync(): T | null;
  [Symbol.iterator](): IterableIterator<T>;
  resetSync(): void;
}

export interface SQLiteExecuteAsyncResult<T = Record<string, unknown>> {
  readonly changes: number;
  readonly lastInsertRowId: number;
  getAllAsync(): Promise<T[]>;
  getFirstAsync(): Promise<T | null>;
  [Symbol.asyncIterator](): AsyncIterableIterator<T>;
  resetAsync(): Promise<void>;
}

export class SQLiteStatement {
  readonly source: string;
  private readonly stmt: Statement;
  private finalized = false;

  constructor(db: Database, source: string) {
    this.source = source;
    this.stmt = db.query(source);
  }

  private ensureOpen(): void {
    if (this.finalized) {
      throw new Error(`SQLiteStatement has already been finalized: ${this.source}`);
    }
  }

  private runStatement(params: unknown[]): { rows: unknown[]; changes: number; lastInsertRowId: number } {
    this.ensureOpen();
    const normalized = normalizeBindParams(params);
    const trimmed = this.source.trim().toUpperCase();
    const returnsRows =
      trimmed.startsWith('SELECT') ||
      trimmed.startsWith('PRAGMA') ||
      trimmed.startsWith('WITH') ||
      trimmed.startsWith('EXPLAIN') ||
      /\bRETURNING\b/i.test(this.source);

    if (returnsRows) {
      const rows =
        normalized.mode === 'none'
          ? this.stmt.all()
          : normalized.mode === 'named'
            ? this.stmt.all(normalized.value as never)
            : this.stmt.all(...(normalized.values as never[]));
      return { rows, changes: 0, lastInsertRowId: 0 };
    }

    const res =
      normalized.mode === 'none'
        ? this.stmt.run()
        : normalized.mode === 'named'
          ? this.stmt.run(normalized.value as never)
          : this.stmt.run(...(normalized.values as never[]));
    return {
      rows: [],
      changes: Number(res.changes ?? 0),
      lastInsertRowId: Number(res.lastInsertRowid ?? 0),
    };
  }

  executeSync<T = Record<string, unknown>>(...params: unknown[]): SQLiteExecuteSyncResult<T> {
    const { rows, changes, lastInsertRowId } = this.runStatement(params);
    const typedRows = rows as T[];
    return {
      changes,
      lastInsertRowId,
      getAllSync: () => [...typedRows],
      getFirstSync: () => (typedRows.length > 0 ? typedRows[0]! : null),
      [Symbol.iterator]: function* () {
        for (const r of typedRows) yield r;
      },
      resetSync: () => {},
    };
  }

  async executeAsync<T = Record<string, unknown>>(
    ...params: unknown[]
  ): Promise<SQLiteExecuteAsyncResult<T>> {
    const { rows, changes, lastInsertRowId } = this.runStatement(params);
    const typedRows = rows as T[];
    return {
      changes,
      lastInsertRowId,
      getAllAsync: async () => [...typedRows],
      getFirstAsync: async () => (typedRows.length > 0 ? typedRows[0]! : null),
      [Symbol.asyncIterator]: async function* () {
        for (const r of typedRows) yield r;
      },
      resetAsync: async () => {},
    };
  }

  getColumnNamesSync(): string[] {
    this.ensureOpen();
    return [...(this.stmt.columnNames ?? [])];
  }

  async getColumnNamesAsync(): Promise<string[]> {
    return this.getColumnNamesSync();
  }

  finalizeSync(): void {
    if (this.finalized) return;
    this.finalized = true;
    this.stmt.finalize();
  }

  async finalizeAsync(): Promise<void> {
    this.finalizeSync();
  }
}

export class SQLiteDatabase {
  readonly databaseName: string;
  readonly nativeDatabase: Database;
  private closed = false;
  private txDepth = 0;

  constructor(databaseName: string, location?: string) {
    this.databaseName = databaseName;
    this.nativeDatabase = new Database(location ?? resolveDatabaseLocation(databaseName));
  }

  private ensureOpen(): void {
    if (this.closed) {
      throw new Error(`SQLiteDatabase "${this.databaseName}" is closed.`);
    }
  }

  execSync(source: string): void {
    this.ensureOpen();
    this.nativeDatabase.exec(source);
  }

  async execAsync(source: string): Promise<void> {
    this.execSync(source);
  }

  runSync(source: string, ...params: unknown[]): SQLiteRunResult {
    this.ensureOpen();
    const stmt = this.nativeDatabase.query(source);
    const normalized = normalizeBindParams(params);
    const res =
      normalized.mode === 'none'
        ? stmt.run()
        : normalized.mode === 'named'
          ? stmt.run(normalized.value as never)
          : stmt.run(...(normalized.values as never[]));
    return {
      changes: Number(res.changes ?? 0),
      lastInsertRowId: Number(res.lastInsertRowid ?? 0),
    };
  }

  async runAsync(source: string, ...params: unknown[]): Promise<SQLiteRunResult> {
    return this.runSync(source, ...params);
  }

  getAllSync<T = Record<string, unknown>>(source: string, ...params: unknown[]): T[] {
    this.ensureOpen();
    const stmt = this.nativeDatabase.query(source);
    const normalized = normalizeBindParams(params);
    const rows =
      normalized.mode === 'none'
        ? stmt.all()
        : normalized.mode === 'named'
          ? stmt.all(normalized.value as never)
          : stmt.all(...(normalized.values as never[]));
    return rows as T[];
  }

  async getAllAsync<T = Record<string, unknown>>(
    source: string,
    ...params: unknown[]
  ): Promise<T[]> {
    return this.getAllSync<T>(source, ...params);
  }

  getFirstSync<T = Record<string, unknown>>(source: string, ...params: unknown[]): T | null {
    this.ensureOpen();
    const stmt = this.nativeDatabase.query(source);
    const normalized = normalizeBindParams(params);
    const row =
      normalized.mode === 'none'
        ? stmt.get()
        : normalized.mode === 'named'
          ? stmt.get(normalized.value as never)
          : stmt.get(...(normalized.values as never[]));
    return (row ?? null) as T | null;
  }

  async getFirstAsync<T = Record<string, unknown>>(
    source: string,
    ...params: unknown[]
  ): Promise<T | null> {
    return this.getFirstSync<T>(source, ...params);
  }

  *getEachSync<T = Record<string, unknown>>(
    source: string,
    ...params: unknown[]
  ): IterableIterator<T> {
    const rows = this.getAllSync<T>(source, ...params);
    for (const row of rows) {
      yield row;
    }
  }

  async *getEachAsync<T = Record<string, unknown>>(
    source: string,
    ...params: unknown[]
  ): AsyncIterableIterator<T> {
    const rows = this.getAllSync<T>(source, ...params);
    for (const row of rows) {
      yield row;
    }
  }

  prepareSync(source: string): SQLiteStatement {
    this.ensureOpen();
    return new SQLiteStatement(this.nativeDatabase, source);
  }

  async prepareAsync(source: string): Promise<SQLiteStatement> {
    return this.prepareSync(source);
  }

  isInTransactionSync(): boolean {
    return this.txDepth > 0;
  }

  async isInTransactionAsync(): Promise<boolean> {
    return this.isInTransactionSync();
  }

  withTransactionSync(task: () => void): void {
    this.ensureOpen();
    const savepointName = this.txDepth > 0 ? `sp_${this.txDepth}` : null;
    this.txDepth += 1;
    try {
      if (savepointName) {
        this.nativeDatabase.exec(`SAVEPOINT ${savepointName}`);
      } else {
        this.nativeDatabase.exec('BEGIN TRANSACTION');
      }
      task();
      if (savepointName) {
        this.nativeDatabase.exec(`RELEASE SAVEPOINT ${savepointName}`);
      } else {
        this.nativeDatabase.exec('COMMIT');
      }
    } catch (err) {
      try {
        if (savepointName) {
          this.nativeDatabase.exec(`ROLLBACK TO SAVEPOINT ${savepointName}`);
          this.nativeDatabase.exec(`RELEASE SAVEPOINT ${savepointName}`);
        } else {
          this.nativeDatabase.exec('ROLLBACK');
        }
      } catch {
        // ignore rollback error when statement already aborted transaction
      }
      throw err;
    } finally {
      this.txDepth = Math.max(0, this.txDepth - 1);
    }
  }

  async withTransactionAsync(task: () => Promise<void>): Promise<void> {
    this.ensureOpen();
    const savepointName = this.txDepth > 0 ? `sp_${this.txDepth}` : null;
    this.txDepth += 1;
    try {
      if (savepointName) {
        this.nativeDatabase.exec(`SAVEPOINT ${savepointName}`);
      } else {
        this.nativeDatabase.exec('BEGIN TRANSACTION');
      }
      await task();
      if (savepointName) {
        this.nativeDatabase.exec(`RELEASE SAVEPOINT ${savepointName}`);
      } else {
        this.nativeDatabase.exec('COMMIT');
      }
    } catch (err) {
      try {
        if (savepointName) {
          this.nativeDatabase.exec(`ROLLBACK TO SAVEPOINT ${savepointName}`);
          this.nativeDatabase.exec(`RELEASE SAVEPOINT ${savepointName}`);
        } else {
          this.nativeDatabase.exec('ROLLBACK');
        }
      } catch {
        // ignore rollback error
      }
      throw err;
    } finally {
      this.txDepth = Math.max(0, this.txDepth - 1);
    }
  }

  async withExclusiveTransactionAsync(task: (txn: SQLiteDatabase) => Promise<void>): Promise<void> {
    await this.withTransactionAsync(() => task(this));
  }

  closeSync(): void {
    if (this.closed) return;
    this.closed = true;
    this.nativeDatabase.close();
  }

  async closeAsync(): Promise<void> {
    this.closeSync();
  }
}

const openDatabases = new Map<string, SQLiteDatabase>();

export function openDatabaseSync(
  databaseName: string,
  options?: SQLiteOpenOptions,
  directory?: string,
): SQLiteDatabase {
  const key = directory ? path.join(directory, databaseName) : databaseName || 'default.db';
  if (!options?.useNewConnection && key !== ':memory:' && openDatabases.has(key)) {
    const existing = openDatabases.get(key)!;
    try {
      existing.getFirstSync('SELECT 1');
      return existing;
    } catch {
      openDatabases.delete(key);
    }
  }
  const location = directory
    ? path.resolve(directory, databaseName)
    : resolveDatabaseLocation(databaseName);
  if (location !== ':memory:') {
    fs.mkdirSync(path.dirname(location), { recursive: true });
  }
  const db = new SQLiteDatabase(databaseName || 'default.db', location);
  if (key !== ':memory:') {
    openDatabases.set(key, db);
  }
  return db;
}

export async function openDatabaseAsync(
  databaseName: string,
  options?: SQLiteOpenOptions,
  directory?: string,
): Promise<SQLiteDatabase> {
  return openDatabaseSync(databaseName, options, directory);
}

export function deleteDatabaseSync(databaseName: string, directory?: string): void {
  const key = directory ? path.join(directory, databaseName) : databaseName || 'default.db';
  const existing = openDatabases.get(key);
  if (existing) {
    existing.closeSync();
    openDatabases.delete(key);
  }
  const location = directory
    ? path.resolve(directory, databaseName)
    : resolveDatabaseLocation(databaseName);
  if (location !== ':memory:' && fs.existsSync(location)) {
    fs.rmSync(location, { force: true });
  }
}

export async function deleteDatabaseAsync(databaseName: string, directory?: string): Promise<void> {
  deleteDatabaseSync(databaseName, directory);
}

export function resetSQLiteDatabases(): void {
  for (const db of openDatabases.values()) {
    try {
      db.closeSync();
    } catch {
      // ignore
    }
  }
  openDatabases.clear();
}

const SQLiteContext = createContext<SQLiteDatabase | null>(null);

export interface SQLiteProviderProps {
  databaseName: string;
  options?: SQLiteOpenOptions;
  directory?: string;
  onInit?: (db: SQLiteDatabase) => Promise<void> | void;
  onError?: (error: Error) => void;
  children?: ReactNode;
}

export function SQLiteProvider(props: SQLiteProviderProps): React.ReactElement {
  const db = useMemo(
    () => openDatabaseSync(props.databaseName || 'default.db', props.options, props.directory),
    [props.databaseName, props.directory],
  );

  const initializedRef = React.useRef<SQLiteDatabase | null>(null);
  if (props.onInit && initializedRef.current !== db) {
    initializedRef.current = db;
    try {
      const maybePromise = props.onInit(db);
      if (maybePromise && typeof (maybePromise as Promise<void>).catch === 'function') {
        (maybePromise as Promise<void>).catch((err) => {
          props.onError?.(err instanceof Error ? err : new Error(String(err)));
        });
      }
    } catch (err) {
      props.onError?.(err instanceof Error ? err : new Error(String(err)));
    }
  }

  return React.createElement(SQLiteContext.Provider, { value: db }, props.children);
}

export function useSQLiteContext(): SQLiteDatabase {
  const ctx = useContext(SQLiteContext);
  if (ctx) return ctx;
  return openDatabaseSync('default.db');
}

export const ExpoSQLite = {
  SQLiteDatabase,
  SQLiteStatement,
  openDatabaseSync,
  openDatabaseAsync,
  deleteDatabaseSync,
  deleteDatabaseAsync,
  SQLiteProvider,
  useSQLiteContext,
  resetSQLiteDatabases,
};

export default ExpoSQLite;
