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
import os from 'node:os';
import path from 'node:path';
import React, { createContext, useContext, useMemo, type ReactNode } from 'react';

let defaultSqliteSandboxRoot: string | null = null;
let customSqliteSandboxRoot: string | null = null;

function normalizeSystemTmpPrefix(absPath: string): string {
  const rawTmp = path.resolve(os.tmpdir());
  let realTmp = rawTmp;
  try {
    realTmp = fs.realpathSync(rawTmp);
  } catch {
    // ignore if os.tmpdir() cannot be realpathed
  }
  if (rawTmp !== realTmp) {
    if (absPath === rawTmp) return realTmp;
    const rawPrefix = rawTmp.endsWith(path.sep) ? rawTmp : `${rawTmp}${path.sep}`;
    if (absPath.startsWith(rawPrefix)) {
      return path.join(realTmp, absPath.slice(rawPrefix.length));
    }
  }
  if (process.platform === 'darwin') {
    if (absPath === '/tmp' || absPath.startsWith('/tmp/')) {
      return `/private${absPath}`;
    }
    if (absPath === '/var' || absPath.startsWith('/var/')) {
      return `/private${absPath}`;
    }
  }
  return absPath;
}

function assertSandboxRootSafe(rootPath: string): string {
  const normalized = normalizeSystemTmpPrefix(path.resolve(rootPath));
  const parsed = path.parse(normalized);
  const rel = normalized.slice(parsed.root.length);
  const segments = rel.split(path.sep).filter(Boolean);
  let cursor = parsed.root;
  for (const seg of segments) {
    cursor = path.join(cursor, seg);
    try {
      const st = fs.lstatSync(cursor);
      if (st.isSymbolicLink()) {
        throw new Error(
          `expo-sqlite: sandbox root "${rootPath}" must not contain symlinked path components ("${cursor}").`,
        );
      }
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === 'ENOENT' || code === 'ENOTDIR') {
        break;
      }
      throw err;
    }
  }
  return normalized;
}

function getOrCreateDefaultSandboxRoot(): string {
  if (defaultSqliteSandboxRoot !== null) {
    return defaultSqliteSandboxRoot;
  }
  let baseTmp = path.resolve(os.tmpdir());
  try {
    baseTmp = fs.realpathSync(baseTmp);
  } catch {
    // fallback to resolved tmpdir
  }
  const dir = fs.mkdtempSync(path.join(baseTmp, 'openpeach-sqlite-sandbox-'));
  try {
    fs.chmodSync(dir, 0o700);
  } catch {
    // ignore on platforms without POSIX chmod
  }
  defaultSqliteSandboxRoot = dir;
  return dir;
}

export function getSQLiteSandboxRoot(): string {
  return customSqliteSandboxRoot ?? getOrCreateDefaultSandboxRoot();
}

export function setSQLiteSandboxRoot(rootDir: string | null | undefined): void {
  if (!rootDir || !rootDir.trim()) {
    customSqliteSandboxRoot = null;
    return;
  }
  if (rootDir.includes('\0')) {
    throw new Error('expo-sqlite: sandbox root must not contain null bytes.');
  }
  const safeRoot = assertSandboxRootSafe(rootDir);
  customSqliteSandboxRoot = safeRoot;
}

function isAbsoluteOrDrivePath(value: string): boolean {
  return (
    path.isAbsolute(value) ||
    value.startsWith('/') ||
    value.startsWith('\\') ||
    /^[A-Za-z]:/.test(value)
  );
}

function hasTraversalSegment(value: string): boolean {
  return value.split(/[\\/]+/).some((seg) => seg === '..');
}

function resolveRealPathPreservingMissing(targetPath: string, depth = 0): string {
  if (depth > 16) {
    throw new Error(`expo-sqlite: too many symlink levels resolving "${targetPath}".`);
  }
  const abs = path.resolve(targetPath);
  const trailing: string[] = [];
  let cursor = abs;

  while (true) {
    try {
      const st = fs.lstatSync(cursor);
      if (st.isSymbolicLink()) {
        const linkTarget = fs.readlinkSync(cursor);
        const resolvedLink = path.resolve(path.dirname(cursor), linkTarget);
        const nextPath = trailing.length > 0 ? path.join(resolvedLink, ...trailing) : resolvedLink;
        return resolveRealPathPreservingMissing(nextPath, depth + 1);
      }
      const realBase = fs.realpathSync(cursor);
      return trailing.length > 0 ? path.join(realBase, ...trailing) : realBase;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code !== 'ENOENT' && code !== 'ENOTDIR') {
        throw err;
      }
      const parent = path.dirname(cursor);
      if (parent === cursor) {
        return abs;
      }
      trailing.unshift(path.basename(cursor));
      cursor = parent;
    }
  }
}

function assertPathInsideSandboxRoot(candidatePath: string, label: string): string {
  const activeRoot = getSQLiteSandboxRoot();
  const safeRoot = assertSandboxRootSafe(activeRoot);
  const rootReal = resolveRealPathPreservingMissing(safeRoot);
  const candidateReal = resolveRealPathPreservingMissing(candidatePath);
  const rel = path.relative(rootReal, candidateReal);
  if (rel === '' || rel === '.' || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    throw new Error(
      `expo-sqlite: ${label} resolves outside the SQLite sandbox root ("${activeRoot}").`,
    );
  }
  return candidateReal;
}

function assertSafeSqlStatement(source: string): void {
  const sql = String(source);
  const len = sql.length;
  let i = 0;
  let sawVacuumInStmt = false;

  while (i < len) {
    const ch = sql[i]!;

    // Single-quoted string literal ('...'), with '' escapes
    if (ch === "'") {
      i += 1;
      while (i < len) {
        if (sql[i] === "'") {
          if (i + 1 < len && sql[i + 1] === "'") {
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }

    // Double-quoted identifier ("..."), with "" escapes
    if (ch === '"') {
      i += 1;
      while (i < len) {
        if (sql[i] === '"') {
          if (i + 1 < len && sql[i + 1] === '"') {
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }

    // Backtick-quoted identifier (`...`), with `` escapes
    if (ch === '`') {
      i += 1;
      while (i < len) {
        if (sql[i] === '`') {
          if (i + 1 < len && sql[i + 1] === '`') {
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }

    // Bracketed identifier ([...])
    if (ch === '[') {
      i += 1;
      while (i < len && sql[i] !== ']') {
        i += 1;
      }
      if (i < len && sql[i] === ']') {
        i += 1;
      }
      continue;
    }

    // Line comment (-- ... \n)
    if (ch === '-' && i + 1 < len && sql[i + 1] === '-') {
      i += 2;
      while (i < len && sql[i] !== '\n') {
        i += 1;
      }
      if (i < len && sql[i] === '\n') {
        i += 1;
      }
      continue;
    }

    // Block comment (/* ... */) — reject unterminated block comments as unsafe
    if (ch === '/' && i + 1 < len && sql[i + 1] === '*') {
      i += 2;
      let closed = false;
      while (i + 1 < len) {
        if (sql[i] === '*' && sql[i + 1] === '/') {
          i += 2;
          closed = true;
          break;
        }
        i += 1;
      }
      if (!closed) {
        throw new Error('expo-sqlite: unterminated SQL block comment is blocked for security reasons.');
      }
      continue;
    }

    // Statement separator
    if (ch === ';') {
      sawVacuumInStmt = false;
      i += 1;
      continue;
    }

    // Unquoted SQL keyword / identifier: [A-Za-z_][A-Za-z0-9_$]*
    const code = ch.charCodeAt(0);
    const isIdentStart =
      (code >= 65 && code <= 90) ||
      (code >= 97 && code <= 122) ||
      code === 95;
    if (isIdentStart) {
      const start = i;
      i += 1;
      while (i < len) {
        const c = sql.charCodeAt(i);
        const isIdentCont =
          (c >= 65 && c <= 90) ||
          (c >= 97 && c <= 122) ||
          (c >= 48 && c <= 57) ||
          c === 95 ||
          c === 36;
        if (!isIdentCont) break;
        i += 1;
      }
      const token = sql.slice(start, i).toUpperCase();
      if (token === 'ATTACH') {
        throw new Error('expo-sqlite: SQL ATTACH statements are blocked for security reasons.');
      }
      if (token === 'VACUUM') {
        sawVacuumInStmt = true;
      } else if (token === 'INTO' && sawVacuumInStmt) {
        throw new Error('expo-sqlite: SQL VACUUM INTO statements are blocked for security reasons.');
      }
      continue;
    }

    i += 1;
  }
}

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

function resolveDatabaseLocation(databaseName: string, directory?: string): string {
  if (typeof databaseName === 'string' && databaseName.includes('\0')) {
    throw new Error('expo-sqlite: database name must not contain null bytes.');
  }
  if (typeof directory === 'string' && directory.includes('\0')) {
    throw new Error('expo-sqlite: database directory must not contain null bytes.');
  }

  const trimmedName = (databaseName ?? '').trim();
  const dirTrimmed = directory !== undefined ? directory.trim() : '';

  if (dirTrimmed.length > 0) {
    if (/^file:/i.test(dirTrimmed)) {
      throw new Error(`expo-sqlite: file:// URLs are not allowed in directory ("${directory}").`);
    }
    if (isAbsoluteOrDrivePath(dirTrimmed)) {
      throw new Error(`expo-sqlite: absolute directory paths are not allowed ("${directory}").`);
    }
    if (hasTraversalSegment(dirTrimmed)) {
      throw new Error(`expo-sqlite: path traversal ("..") is not allowed in directory ("${directory}").`);
    }
  }

  if (trimmedName === ':memory:') {
    return ':memory:';
  }

  const effectiveName = trimmedName === '' ? 'default.db' : trimmedName;

  if (/^file:/i.test(effectiveName)) {
    throw new Error(`expo-sqlite: file:// URLs are not allowed ("${databaseName}").`);
  }
  if (isAbsoluteOrDrivePath(effectiveName)) {
    throw new Error(`expo-sqlite: absolute database paths are not allowed ("${databaseName}").`);
  }
  if (hasTraversalSegment(effectiveName)) {
    throw new Error(`expo-sqlite: path traversal ("..") is not allowed ("${databaseName}").`);
  }

  const safeRoot = assertSandboxRootSafe(getSQLiteSandboxRoot());
  const rootReal = resolveRealPathPreservingMissing(safeRoot);
  const candidateResolved = dirTrimmed
    ? path.resolve(rootReal, dirTrimmed, effectiveName)
    : path.resolve(rootReal, effectiveName);
  return assertPathInsideSandboxRoot(candidateResolved, `database "${databaseName}"`);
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
  readonly #stmt: Statement;
  #finalized = false;

  constructor(db: Database, source: string) {
    assertSafeSqlStatement(source);
    this.source = source;
    this.#stmt = db.query(source);
  }

  private ensureOpen(): void {
    if (this.#finalized) {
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
          ? this.#stmt.all()
          : normalized.mode === 'named'
            ? this.#stmt.all(normalized.value as never)
            : this.#stmt.all(...(normalized.values as never[]));
      return { rows, changes: 0, lastInsertRowId: 0 };
    }

    const res =
      normalized.mode === 'none'
        ? this.#stmt.run()
        : normalized.mode === 'named'
          ? this.#stmt.run(normalized.value as never)
          : this.#stmt.run(...(normalized.values as never[]));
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
    return [...(this.#stmt.columnNames ?? [])];
  }

  async getColumnNamesAsync(): Promise<string[]> {
    return this.getColumnNamesSync();
  }

  finalizeSync(): void {
    if (this.#finalized) return;
    this.#finalized = true;
    this.#stmt.finalize();
  }

  async finalizeAsync(): Promise<void> {
    this.finalizeSync();
  }
}

export class SQLiteDatabase {
  readonly databaseName: string;
  readonly #nativeDatabase: Database;
  #closed = false;
  #txDepth = 0;

  constructor(databaseName: string, location?: string) {
    this.databaseName = databaseName;
    const resolvedLocation =
      location === undefined
        ? resolveDatabaseLocation(databaseName)
        : location === ':memory:'
          ? ':memory:'
          : assertPathInsideSandboxRoot(location, `database "${databaseName}"`);
    if (resolvedLocation !== ':memory:') {
      fs.mkdirSync(path.dirname(resolvedLocation), { recursive: true });
      assertPathInsideSandboxRoot(resolvedLocation, `database "${databaseName}"`);
    }
    this.#nativeDatabase = new Database(resolvedLocation);
    this.#nativeDatabase.exec('PRAGMA trusted_schema = OFF;');
  }

  private ensureOpen(): void {
    if (this.#closed) {
      throw new Error(`SQLiteDatabase "${this.databaseName}" is closed.`);
    }
  }

  execSync(source: string): void {
    this.ensureOpen();
    assertSafeSqlStatement(source);
    this.#nativeDatabase.exec(source);
  }

  async execAsync(source: string): Promise<void> {
    this.execSync(source);
  }

  runSync(source: string, ...params: unknown[]): SQLiteRunResult {
    this.ensureOpen();
    assertSafeSqlStatement(source);
    const stmt = this.#nativeDatabase.query(source);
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
    assertSafeSqlStatement(source);
    const stmt = this.#nativeDatabase.query(source);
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
    assertSafeSqlStatement(source);
    const stmt = this.#nativeDatabase.query(source);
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
    assertSafeSqlStatement(source);
    return new SQLiteStatement(this.#nativeDatabase, source);
  }

  async prepareAsync(source: string): Promise<SQLiteStatement> {
    return this.prepareSync(source);
  }

  isInTransactionSync(): boolean {
    return this.#txDepth > 0;
  }

  async isInTransactionAsync(): Promise<boolean> {
    return this.isInTransactionSync();
  }

  withTransactionSync(task: () => void): void {
    this.ensureOpen();
    const savepointName = this.#txDepth > 0 ? `sp_${this.#txDepth}` : null;
    this.#txDepth += 1;
    try {
      if (savepointName) {
        this.#nativeDatabase.exec(`SAVEPOINT ${savepointName}`);
      } else {
        this.#nativeDatabase.exec('BEGIN TRANSACTION');
      }
      task();
      if (savepointName) {
        this.#nativeDatabase.exec(`RELEASE SAVEPOINT ${savepointName}`);
      } else {
        this.#nativeDatabase.exec('COMMIT');
      }
    } catch (err) {
      try {
        if (savepointName) {
          this.#nativeDatabase.exec(`ROLLBACK TO SAVEPOINT ${savepointName}`);
          this.#nativeDatabase.exec(`RELEASE SAVEPOINT ${savepointName}`);
        } else {
          this.#nativeDatabase.exec('ROLLBACK');
        }
      } catch {
        // ignore rollback error when statement already aborted transaction
      }
      throw err;
    } finally {
      this.#txDepth = Math.max(0, this.#txDepth - 1);
    }
  }

  async withTransactionAsync(task: () => Promise<void>): Promise<void> {
    this.ensureOpen();
    const savepointName = this.#txDepth > 0 ? `sp_${this.#txDepth}` : null;
    this.#txDepth += 1;
    try {
      if (savepointName) {
        this.#nativeDatabase.exec(`SAVEPOINT ${savepointName}`);
      } else {
        this.#nativeDatabase.exec('BEGIN TRANSACTION');
      }
      await task();
      if (savepointName) {
        this.#nativeDatabase.exec(`RELEASE SAVEPOINT ${savepointName}`);
      } else {
        this.#nativeDatabase.exec('COMMIT');
      }
    } catch (err) {
      try {
        if (savepointName) {
          this.#nativeDatabase.exec(`ROLLBACK TO SAVEPOINT ${savepointName}`);
          this.#nativeDatabase.exec(`RELEASE SAVEPOINT ${savepointName}`);
        } else {
          this.#nativeDatabase.exec('ROLLBACK');
        }
      } catch {
        // ignore rollback error
      }
      throw err;
    } finally {
      this.#txDepth = Math.max(0, this.#txDepth - 1);
    }
  }

  async withExclusiveTransactionAsync(task: (txn: SQLiteDatabase) => Promise<void>): Promise<void> {
    await this.withTransactionAsync(() => task(this));
  }

  closeSync(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#nativeDatabase.close();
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
  const location = resolveDatabaseLocation(databaseName, directory);
  const key = location === ':memory:' ? ':memory:' : location;
  if (!options?.useNewConnection && key !== ':memory:' && openDatabases.has(key)) {
    const existing = openDatabases.get(key)!;
    try {
      existing.getFirstSync('SELECT 1');
      return existing;
    } catch {
      openDatabases.delete(key);
    }
  }
  if (location !== ':memory:') {
    fs.mkdirSync(path.dirname(location), { recursive: true });
    assertPathInsideSandboxRoot(location, `database "${databaseName}"`);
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
  const location = resolveDatabaseLocation(databaseName, directory);
  const key = location === ':memory:' ? ':memory:' : location;
  const existing = key !== ':memory:' ? openDatabases.get(key) : undefined;
  if (existing) {
    existing.closeSync();
    openDatabases.delete(key);
  }
  if (location !== ':memory:' && fs.existsSync(location)) {
    assertPathInsideSandboxRoot(location, `database "${databaseName}"`);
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
};

export default ExpoSQLite;
