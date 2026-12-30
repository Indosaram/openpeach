/**
 * @openpeach/cli — BYO Remote Mac Worker Daemon (`openpeach worker`)
 *
 * Serves an authenticated HTTP + `application/x-ndjson` remote verification API
 * for delegating native iOS simulator verification from Linux, Windows, or CI
 * to a warm-booted macOS host.
 *
 * Security & operational invariants:
 * - Binds to `127.0.0.1` by default (explicit `--host 0.0.0.0` required for LAN/VPN).
 * - Requires a Bearer token (`--token` or `OPENPEACH_WORKER_TOKEN`, >= 16 chars);
 *   fails fast on startup if missing or too short.
 * - Verifies `Authorization: Bearer <token>` on every `/v1/*` endpoint via
 *   SHA-256 digest + `crypto.timingSafeEqual` (401 missing, 403 invalid).
 * - Redacts the worker token from all logs, streams, and error responses via `redactSecret`.
 * - Enforces compressed upload limits (`413`) and pure-TS USTAR archive security
 *   via `extractSafeTarGz` (`400` on traversal, symlinks, malformed tar, or gzip bombs).
 * - Pins active job hashes and DerivedData keys in `WorkspaceCacheManager` so
 *   LRU/TTL eviction never deletes files belonging to queued or in-flight jobs.
 * - Confines artifact downloads strictly inside each job's canonicalized artifact directory.
 */

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  ArchiveSecurityError,
  extractSafeTarGz,
} from '../../../qa/src/archive.ts';
import {
  REMOTE_STREAM_CONTENT_TYPE,
  type NativeVerifyBackend,
  type NativeVerifyProgressEvent,
  type NativeVerifyReport,
  type NativeVerifyRequest,
  type RemoteJobCreateJsonBody,
  type RemoteJobCreateResponse,
  type RemoteJobStatus,
  type RemoteJobStatusResponse,
  type XenoCiBackendOptions,
} from '../../../qa/src/native-verify-types.ts';
import { redactSecret } from '../../../qa/src/pr-comment.ts';
import { evaluateOriginAndPna } from '../daemon/security.ts';

// ---------------------------------------------------------------------------
// Constants & Defaults
// ---------------------------------------------------------------------------

export const WORKER_PROTOCOL_VERSION = 1 as const;
export const WORKER_CORS_ALLOW_METHODS = 'GET, POST, HEAD, DELETE, OPTIONS';
export const DEFAULT_WORKER_HOST = '127.0.0.1';
export const DEFAULT_WORKER_PORT = 4789;
export const MIN_WORKER_TOKEN_LENGTH = 16;
export const DEFAULT_MAX_CACHE_GB = 20;
export const DEFAULT_CACHE_TTL_HOURS = 24;
export const DEFAULT_MAX_UPLOAD_MB = 100;
export const DEFAULT_JOB_TIMEOUT_MS = 600_000;
export const DEFAULT_WORKER_CONCURRENCY = 1;
export const WORKSPACE_READY_MARKER = '.ready';
export const DERIVED_DATA_WILDCARD_PIN = '*:derived-data' as const;

const SHA256_HEX_RE = /^[a-f0-9]{64}$/;
const JOB_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;

export type WorkerBackendMode = 'auto' | 'local' | 'xenoci';
export const DEFAULT_WORKER_BACKEND: WorkerBackendMode = 'auto';
const VALID_WORKER_BACKENDS = new Set<WorkerBackendMode>(['auto', 'local', 'xenoci']);

export const WORKER_USAGE = `Usage:
  openpeach worker --token <secret> [options]

Options:
  --port <n>               Port to listen on (default: ${DEFAULT_WORKER_PORT})
  --host <addr>            Bind address (default: ${DEFAULT_WORKER_HOST})
  --token <secret>         Bearer auth token (or OPENPEACH_WORKER_TOKEN, min ${MIN_WORKER_TOKEN_LENGTH} chars)
  --backend <mode>         Execution backend: auto | local | xenoci (default: ${DEFAULT_WORKER_BACKEND}, or OPENPEACH_WORKER_BACKEND)
  --allow-npx              Allow npx fallback for @xenoci/box when --backend xenoci is used
  --cache-dir <path>       Cache root directory (default: ~/.cache/openpeach-worker)
  --max-cache-gb <n>       Maximum cache size in GB (default: ${DEFAULT_MAX_CACHE_GB})
  --cache-ttl-hours <n>    Cache entry TTL in hours (default: ${DEFAULT_CACHE_TTL_HOURS})
  --max-upload-mb <n>      Maximum compressed upload size in MB (default: ${DEFAULT_MAX_UPLOAD_MB})
  --job-timeout-ms <n>     Per-job timeout in milliseconds (default: ${DEFAULT_JOB_TIMEOUT_MS})
  --concurrency <n>        Maximum concurrent verification jobs (default: ${DEFAULT_WORKER_CONCURRENCY})
  --warm-device <name>     Optional iOS simulator name/UDID to pre-warm on startup (local backend)
  --allow-origin <origin>  Allowed browser CORS/PNA origin (repeatable, or OPENPEACH_WORKER_ALLOWED_ORIGINS)
  -h, --help               Show this help message`;

// ---------------------------------------------------------------------------
// Error Types
// ---------------------------------------------------------------------------

export class WorkerCommandError extends Error {
  readonly exitCode: number;

  constructor(message: string, exitCode = 1) {
    super(message);
    this.name = 'WorkerCommandError';
    this.exitCode = exitCode;
  }
}

// ---------------------------------------------------------------------------
// Auth Helpers (SHA-256 + timingSafeEqual)
// ---------------------------------------------------------------------------

/**
 * Validates that a worker Bearer token is present and at least 16 characters long.
 * Never includes the raw token value in the thrown error message.
 */
export function assertValidWorkerToken(token: string | undefined): string {
  const trimmed = token?.trim() ?? '';
  if (trimmed.length === 0) {
    throw new WorkerCommandError(
      `Worker auth token is required. Pass --token <secret> or set OPENPEACH_WORKER_TOKEN (minimum ${MIN_WORKER_TOKEN_LENGTH} characters).`,
    );
  }
  if (trimmed.length < MIN_WORKER_TOKEN_LENGTH) {
    throw new WorkerCommandError(
      `Worker auth token must be at least ${MIN_WORKER_TOKEN_LENGTH} characters long (received ${trimmed.length} characters).`,
    );
  }
  return trimmed;
}

/**
 * Constant-time token comparison using SHA-256 digests so mismatched lengths
 * never throw RangeError or leak token length via timing.
 */
export function constantTimeTokenEquals(provided: string, expected: string): boolean {
  const providedDigest = createHash('sha256').update(provided, 'utf8').digest();
  const expectedDigest = createHash('sha256').update(expected, 'utf8').digest();
  return timingSafeEqual(providedDigest, expectedDigest);
}

export type BearerAuthCheckResult =
  | { ok: true }
  | { ok: false; status: 401 | 403; error: string };

/**
 * Verifies an HTTP `Authorization: Bearer <token>` header value.
 * Returns `401` when missing/malformed and `403` when the token does not match.
 */
export function verifyBearerAuthHeader(
  authHeader: string | null,
  expectedToken: string,
): BearerAuthCheckResult {
  if (!authHeader) {
    return { ok: false, status: 401, error: 'Unauthorized: missing Authorization header' };
  }
  const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  if (!match || !match[1]) {
    return { ok: false, status: 401, error: 'Unauthorized: expected Bearer token' };
  }
  const providedToken = match[1].trim();
  if (!providedToken) {
    return { ok: false, status: 401, error: 'Unauthorized: empty Bearer token' };
  }
  if (!constantTimeTokenEquals(providedToken, expectedToken)) {
    return { ok: false, status: 403, error: 'Forbidden: invalid Bearer token' };
  }
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Active-Job-Pinned LRU/TTL Cache Manager
// ---------------------------------------------------------------------------

export interface WorkspaceCacheManagerOptions {
  cacheDir: string;
  maxCacheBytes: number;
  ttlMs: number;
  now?: () => number;
}

export interface CacheEvictionResult {
  evicted: string[];
  freedBytes: number;
  totalBytesAfter: number;
  skippedPinned: string[];
}

export interface CacheStats {
  cacheDir: string;
  workspaceCount: number;
  derivedDataCount: number;
  pinnedCount: number;
  totalBytes: number;
  maxCacheBytes: number;
  ttlMs: number;
}

interface ScannedCacheEntry {
  kind: 'workspace' | 'derived-data';
  key: string;
  dirPath: string;
  sizeBytes: number;
  lastAccessedMs: number;
}

function computeDirectorySizeBytes(dirPath: string): number {
  let total = 0;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dirPath, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const entry of entries) {
    const full = path.join(dirPath, entry.name);
    try {
      const stat = fs.lstatSync(full);
      if (stat.isSymbolicLink()) continue;
      if (stat.isDirectory()) {
        total += computeDirectorySizeBytes(full);
      } else if (stat.isFile()) {
        total += stat.size;
      }
    } catch {
      // Ignore concurrently removed files
    }
  }
  return total;
}

/**
 * Manages content-hashed workspaces and DerivedData directories under `cacheDir`
 * with active-job reference-counted pinning plus TTL and LRU size eviction.
 */
export class WorkspaceCacheManager {
  readonly cacheDir: string;
  readonly workspacesDir: string;
  readonly derivedDataDir: string;
  readonly jobsDir: string;
  readonly stagingDir: string;
  readonly maxCacheBytes: number;
  readonly ttlMs: number;

  private readonly now: () => number;
  private readonly pins = new Map<string, number>();
  private readonly accessTimes = new Map<string, number>();
  private readonly sizeCache = new Map<string, number>();

  constructor(opts: WorkspaceCacheManagerOptions) {
    this.cacheDir = path.resolve(opts.cacheDir);
    this.workspacesDir = path.join(this.cacheDir, 'workspaces');
    this.derivedDataDir = path.join(this.cacheDir, 'derived-data');
    this.jobsDir = path.join(this.cacheDir, 'jobs');
    this.stagingDir = path.join(this.cacheDir, 'staging');
    this.maxCacheBytes = opts.maxCacheBytes;
    this.ttlMs = opts.ttlMs;
    this.now = opts.now ?? (() => Date.now());

    fs.mkdirSync(this.workspacesDir, { recursive: true });
    fs.mkdirSync(this.derivedDataDir, { recursive: true });
    fs.mkdirSync(this.jobsDir, { recursive: true });
    fs.mkdirSync(this.stagingDir, { recursive: true });
  }

  private sizeCacheKey(kind: 'workspace' | 'derived-data', key: string): string {
    return `${kind}:${key}`;
  }

  invalidateSize(key: string, kind?: 'workspace' | 'derived-data'): void {
    if (kind) {
      this.sizeCache.delete(this.sizeCacheKey(kind, key));
      return;
    }
    this.sizeCache.delete(this.sizeCacheKey('workspace', key));
    this.sizeCache.delete(this.sizeCacheKey('derived-data', key));
  }

  invalidateAllDerivedDataSizes(): void {
    for (const cacheKey of this.sizeCache.keys()) {
      if (cacheKey.startsWith('derived-data:')) {
        this.sizeCache.delete(cacheKey);
      }
    }
  }

  pin(key: string): void {
    const current = this.pins.get(key) ?? 0;
    this.pins.set(key, current + 1);
  }

  unpin(key: string): void {
    const current = this.pins.get(key) ?? 0;
    if (current <= 1) {
      this.pins.delete(key);
    } else {
      this.pins.set(key, current - 1);
    }
    // DerivedData directories are mutable during active jobs; invalidate their
    // cached size on release so subsequent eviction and stats reflect growth.
    if (key === DERIVED_DATA_WILDCARD_PIN) {
      this.invalidateAllDerivedDataSizes();
    } else {
      this.sizeCache.delete(this.sizeCacheKey('derived-data', key));
    }
  }

  isPinned(key: string): boolean {
    return (this.pins.get(key) ?? 0) > 0;
  }

  getPinCount(key: string): number {
    return this.pins.get(key) ?? 0;
  }

  getWorkspacePath(hash: string): string {
    if (!SHA256_HEX_RE.test(hash)) {
      throw new Error(`Invalid workspace hash: ${hash}`);
    }
    return path.join(this.workspacesDir, hash);
  }

  getReadyMarkerPath(hash: string): string {
    return path.join(this.getWorkspacePath(hash), WORKSPACE_READY_MARKER);
  }

  touch(key: string, timestampMs?: number): void {
    const ts = timestampMs ?? this.now();
    this.accessTimes.set(key, ts);

    if (SHA256_HEX_RE.test(key)) {
      const marker = path.join(this.workspacesDir, key, WORKSPACE_READY_MARKER);
      if (fs.existsSync(marker)) {
        const dt = new Date(ts);
        try {
          fs.utimesSync(marker, dt, dt);
        } catch {
          // Best-effort mtime touch
        }
      }
    }

    const derivedPath = path.join(this.derivedDataDir, key);
    if (fs.existsSync(derivedPath)) {
      this.sizeCache.delete(this.sizeCacheKey('derived-data', key));
      const dt = new Date(ts);
      try {
        fs.utimesSync(derivedPath, dt, dt);
      } catch {
        // Best-effort mtime touch
      }
    }
  }

  hasWorkspace(hash: string): boolean {
    if (!SHA256_HEX_RE.test(hash)) return false;
    const marker = this.getReadyMarkerPath(hash);
    if (!fs.existsSync(marker)) return false;
    this.touch(hash);
    return true;
  }

  markWorkspaceReady(hash: string, timestampMs?: number): void {
    const workspaceDir = this.getWorkspacePath(hash);
    fs.mkdirSync(workspaceDir, { recursive: true });
    const marker = this.getReadyMarkerPath(hash);
    const ts = timestampMs ?? this.now();
    fs.writeFileSync(marker, `${ts}\n`, 'utf8');
    const dt = new Date(ts);
    try {
      fs.utimesSync(marker, dt, dt);
    } catch {
      // Best-effort
    }
    this.accessTimes.set(hash, ts);
    this.sizeCache.set(
      this.sizeCacheKey('workspace', hash),
      computeDirectorySizeBytes(workspaceDir),
    );
  }

  private getEntrySizeBytes(
    kind: 'workspace' | 'derived-data',
    key: string,
    dirPath: string,
  ): number {
    const cacheKey = this.sizeCacheKey(kind, key);
    const cached = this.sizeCache.get(cacheKey);
    if (cached !== undefined) return cached;
    const sizeBytes = computeDirectorySizeBytes(dirPath);
    this.sizeCache.set(cacheKey, sizeBytes);
    return sizeBytes;
  }

  private readEntryLastAccessedMs(entryDir: string, key: string, kind: 'workspace' | 'derived-data'): number {
    const tracked = this.accessTimes.get(key);
    if (tracked !== undefined) return tracked;
    const probePath =
      kind === 'workspace' ? path.join(entryDir, WORKSPACE_READY_MARKER) : entryDir;
    try {
      const stat = fs.statSync(probePath);
      return stat.mtimeMs;
    } catch {
      try {
        return fs.statSync(entryDir).mtimeMs;
      } catch {
        return 0;
      }
    }
  }

  private scanEntries(includeLastAccessed = true): ScannedCacheEntry[] {
    const results: ScannedCacheEntry[] = [];
    const seenCacheKeys = new Set<string>();

    const scanRoot = (rootDir: string, kind: 'workspace' | 'derived-data'): void => {
      if (!fs.existsSync(rootDir)) return;
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(rootDir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const dirPath = path.join(rootDir, entry.name);
        const cacheKey = this.sizeCacheKey(kind, entry.name);
        seenCacheKeys.add(cacheKey);
        const sizeBytes = this.getEntrySizeBytes(kind, entry.name, dirPath);
        const lastAccessedMs = includeLastAccessed
          ? this.readEntryLastAccessedMs(dirPath, entry.name, kind)
          : 0;
        results.push({
          kind,
          key: entry.name,
          dirPath,
          sizeBytes,
          lastAccessedMs,
        });
      }
    };

    scanRoot(this.workspacesDir, 'workspace');
    scanRoot(this.derivedDataDir, 'derived-data');

    // Prune stale cached sizes for directories deleted externally on disk
    for (const cacheKey of this.sizeCache.keys()) {
      if (!seenCacheKeys.has(cacheKey)) {
        this.sizeCache.delete(cacheKey);
      }
    }

    return results;
  }

  private isEntryPinned(entry: ScannedCacheEntry): boolean {
    if (this.isPinned(entry.key)) return true;
    if (entry.kind === 'derived-data' && this.isPinned(DERIVED_DATA_WILDCARD_PIN)) {
      return true;
    }
    return false;
  }

  /**
   * Runs TTL eviction followed by oldest-first LRU eviction until total disk usage
   * is within `maxCacheBytes`. Never evicts any pinned key (or any `derived-data/`
   * entry while `DERIVED_DATA_WILDCARD_PIN` is active).
   */
  evict(): CacheEvictionResult {
    const currentNow = this.now();
    const entries = this.scanEntries(true);
    const evicted: string[] = [];
    const skippedPinned: string[] = [];
    let freedBytes = 0;

    const surviving: ScannedCacheEntry[] = [];

    // Phase 1: TTL eviction
    for (const entry of entries) {
      const ageMs = currentNow - entry.lastAccessedMs;
      if (this.ttlMs >= 0 && ageMs > this.ttlMs) {
        if (this.isEntryPinned(entry)) {
          skippedPinned.push(entry.key);
          surviving.push(entry);
        } else {
          fs.rmSync(entry.dirPath, { recursive: true, force: true });
          this.accessTimes.delete(entry.key);
          this.sizeCache.delete(this.sizeCacheKey(entry.kind, entry.key));
          evicted.push(entry.key);
          freedBytes += entry.sizeBytes;
        }
      } else {
        surviving.push(entry);
      }
    }

    // Phase 2: LRU size eviction (oldest unpinned entries first)
    let totalBytes = surviving.reduce((sum, e) => sum + e.sizeBytes, 0);
    if (totalBytes > this.maxCacheBytes) {
      const candidates = surviving
        .filter((e) => !this.isEntryPinned(e))
        .sort((a, b) => {
          if (a.lastAccessedMs !== b.lastAccessedMs) {
            return a.lastAccessedMs - b.lastAccessedMs;
          }
          return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
        });

      for (const entry of candidates) {
        if (totalBytes <= this.maxCacheBytes) break;
        fs.rmSync(entry.dirPath, { recursive: true, force: true });
        this.accessTimes.delete(entry.key);
        this.sizeCache.delete(this.sizeCacheKey(entry.kind, entry.key));
        evicted.push(entry.key);
        freedBytes += entry.sizeBytes;
        totalBytes = Math.max(0, totalBytes - entry.sizeBytes);
      }

      // Record any pinned entries that remain when still over budget
      if (totalBytes > this.maxCacheBytes) {
        for (const entry of surviving) {
          if (this.isEntryPinned(entry) && !skippedPinned.includes(entry.key)) {
            skippedPinned.push(entry.key);
          }
        }
      }
    }

    return {
      evicted,
      freedBytes,
      totalBytesAfter: totalBytes,
      skippedPinned,
    };
  }

  getStats(): CacheStats {
    const entries = this.scanEntries(false);
    let workspaceCount = 0;
    let derivedDataCount = 0;
    let totalBytes = 0;
    for (const entry of entries) {
      if (entry.kind === 'workspace') workspaceCount++;
      else derivedDataCount++;
      totalBytes += entry.sizeBytes;
    }
    return {
      cacheDir: this.cacheDir,
      workspaceCount,
      derivedDataCount,
      pinnedCount: this.pins.size,
      totalBytes,
      maxCacheBytes: this.maxCacheBytes,
      ttlMs: this.ttlMs,
    };
  }
}

// ---------------------------------------------------------------------------
// Path Safety & MIME Helpers
// ---------------------------------------------------------------------------

function extractRawPathname(urlString: string): string {
  // Extract raw pathname before `new URL()` normalizes `..` segments.
  const schemeIdx = urlString.indexOf('://');
  const pathStart = schemeIdx >= 0 ? urlString.indexOf('/', schemeIdx + 3) : 0;
  if (pathStart < 0) return '/';
  const queryIdx = urlString.indexOf('?', pathStart);
  const hashIdx = urlString.indexOf('#', pathStart);
  let end = urlString.length;
  if (queryIdx >= 0 && queryIdx < end) end = queryIdx;
  if (hashIdx >= 0 && hashIdx < end) end = hashIdx;
  return urlString.slice(pathStart, end);
}

function hasRawTraversal(rawPath: string): boolean {
  if (rawPath.includes('\0') || rawPath.includes('\\')) return true;
  const lower = rawPath.toLowerCase();
  if (lower.includes('%2e%2e') || lower.includes('%2f') || lower.includes('%5c') || lower.includes('%00')) {
    return true;
  }
  const segments = rawPath.split('/');
  for (const seg of segments) {
    if (seg === '..') return true;
    let decoded: string;
    try {
      decoded = decodeURIComponent(seg);
    } catch {
      return true;
    }
    if (decoded === '..' || decoded.includes('/') || decoded.includes('\\') || decoded.includes('\0')) {
      return true;
    }
  }
  return false;
}

function isSafeArtifactName(name: string): boolean {
  if (!name || name === '.' || name === '..') return false;
  if (name.includes('/') || name.includes('\\') || name.includes('\0')) return false;
  if (name.includes('..')) return false;
  return true;
}

function resolveConfinedWorkspaceSubpath(
  workspaceDir: string,
  subpath: string,
  fieldName: string,
): string {
  if (!subpath || subpath.includes('\0') || path.isAbsolute(subpath)) {
    throw new WorkerCommandError(`Invalid ${fieldName}: must be a relative path inside the workspace`);
  }
  const realWorkspace = fs.realpathSync(workspaceDir);
  const resolved = path.resolve(realWorkspace, subpath);
  if (resolved !== realWorkspace && !resolved.startsWith(`${realWorkspace}${path.sep}`)) {
    throw new WorkerCommandError(`Invalid ${fieldName}: path escapes workspace directory`);
  }
  return resolved;
}

function getArtifactMimeType(fileName: string): string {
  const ext = path.extname(fileName).toLowerCase();
  switch (ext) {
    case '.png':
      return 'image/png';
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg';
    case '.json':
      return 'application/json; charset=utf-8';
    case '.txt':
    case '.log':
      return 'text/plain; charset=utf-8';
    case '.xml':
      return 'application/xml; charset=utf-8';
    case '.md':
      return 'text/markdown; charset=utf-8';
    case '.gz':
    case '.tgz':
      return 'application/gzip';
    default:
      return 'application/octet-stream';
  }
}

// ---------------------------------------------------------------------------
// Worker Server Options & Types
// ---------------------------------------------------------------------------

export type WorkerBackendFactory =
  | NativeVerifyBackend
  | (() => NativeVerifyBackend | Promise<NativeVerifyBackend>);

export interface WorkerServerOptions {
  token: string;
  host?: string;
  port?: number;
  cacheDir?: string;
  maxCacheGb?: number;
  maxCacheBytes?: number;
  cacheTtlHours?: number;
  cacheTtlMs?: number;
  maxUploadMb?: number;
  maxUploadBytes?: number;
  maxUncompressedBytes?: number;
  jobTimeoutMs?: number;
  concurrency?: number;
  warmDevice?: string;
  allowedOrigins?: Iterable<string>;
  backendMode?: WorkerBackendMode;
  allowNpx?: boolean;
  xenociOptions?: XenoCiBackendOptions;
  backend?: WorkerBackendFactory;
  now?: () => number;
  evictIntervalMs?: number;
  jobRetentionMs?: number;
}

export interface RunningWorkerServer {
  server: ReturnType<typeof Bun.serve>;
  host: string;
  port: number;
  url: string;
  cacheManager: WorkspaceCacheManager;
  stop: () => void;
}

interface WorkerJobRecord {
  jobId: string;
  contentHash: string;
  workspaceDir: string;
  artifactsDir: string;
  request: Omit<NativeVerifyRequest, 'projectDir' | 'outDir'>;
  cacheHit: boolean;
  status: RemoteJobStatus;
  events: NativeVerifyProgressEvent[];
  subscribers: Set<(evt: NativeVerifyProgressEvent) => void>;
  abortController: AbortController;
  report?: NativeVerifyReport;
  error?: string;
  artifacts: string[];
  pinnedDerivedKey?: string;
  unpinned: boolean;
  completedAtMs?: number;
  terminalEventEmitted: boolean;
}

function redactDeep<T>(value: T, redactFn: (s: string) => string): T {
  if (typeof value === 'string') {
    return redactFn(value) as T;
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactDeep(item, redactFn)) as T;
  }
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = redactDeep(v, redactFn);
    }
    return out as T;
  }
  return value;
}

// ---------------------------------------------------------------------------
// Worker Server Implementation
// ---------------------------------------------------------------------------

function jsonResponse(body: unknown, status = 200, extraHeaders?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...extraHeaders,
    },
  });
}

function listArtifactFiles(artifactsDir: string): string[] {
  if (!fs.existsSync(artifactsDir)) return [];
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(artifactsDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const files: string[] = [];
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    if (entry.name.startsWith('.')) continue;
    files.push(entry.name);
  }
  files.sort();
  return files;
}

function sanitizeReportArtifacts(
  report: NativeVerifyReport,
  artifactsDir: string,
): { sanitizedReport: NativeVerifyReport; artifactNames: string[] } {
  const realArtifactsDir = fs.existsSync(artifactsDir)
    ? fs.realpathSync(artifactsDir)
    : path.resolve(artifactsDir);

  const sanitizedArtifacts: Record<string, string> = {};
  const artifactSet = new Set<string>(listArtifactFiles(artifactsDir));

  for (const [key, rawPath] of Object.entries(report.artifacts ?? {})) {
    if (typeof rawPath !== 'string' || !rawPath) continue;
    try {
      const candidate = path.isAbsolute(rawPath)
        ? rawPath
        : path.resolve(realArtifactsDir, rawPath);
      if (fs.existsSync(candidate)) {
        const realCandidate = fs.realpathSync(candidate);
        if (realCandidate.startsWith(`${realArtifactsDir}${path.sep}`)) {
          const relName = path.basename(realCandidate);
          sanitizedArtifacts[key] = relName;
          artifactSet.add(relName);
          continue;
        }
      }
    } catch {
      // Ignore inaccessible artifact paths
    }
    const base = path.basename(rawPath);
    if (isSafeArtifactName(base) && artifactSet.has(base)) {
      sanitizedArtifacts[key] = base;
    }
  }

  return {
    sanitizedReport: {
      ...report,
      executionMode: 'remote',
      artifacts: sanitizedArtifacts,
    },
    artifactNames: Array.from(artifactSet).sort(),
  };
}

function normalizeJobCreateBody(raw: unknown): {
  jobId?: string;
  contentHash: string;
  request: Omit<NativeVerifyRequest, 'projectDir' | 'outDir'>;
} {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new WorkerCommandError('Request body must be a JSON object');
  }
  const obj = raw as Record<string, unknown>;
  let clientJobId: string | undefined;
  if (obj.jobId !== undefined) {
    if (typeof obj.jobId !== 'string' || !JOB_ID_RE.test(obj.jobId)) {
      throw new WorkerCommandError(
        'Invalid jobId: must be 1-128 characters matching /^[a-zA-Z0-9_-]+$/',
      );
    }
    clientJobId = obj.jobId;
  }
  const rawHash =
    typeof obj.contentHash === 'string'
      ? obj.contentHash
      : typeof obj.workspaceHash === 'string'
        ? obj.workspaceHash
        : '';

  if (!SHA256_HEX_RE.test(rawHash)) {
    throw new WorkerCommandError(
      'Invalid contentHash: must be a 64-character lowercase hex SHA-256 digest',
    );
  }

  const rawReq = (obj.request ?? {}) as Record<string, unknown>;
  if (typeof rawReq !== 'object' || rawReq === null || Array.isArray(rawReq)) {
    throw new WorkerCommandError('Invalid request field: must be an object');
  }

  const rawApple =
    rawReq.appleSigning && typeof rawReq.appleSigning === 'object' && !Array.isArray(rawReq.appleSigning)
      ? (rawReq.appleSigning as Record<string, unknown>)
      : null;
  const appleSigning =
    rawApple &&
    typeof rawApple.issuerId === 'string' &&
    typeof rawApple.keyId === 'string' &&
    typeof rawApple.privateKeyPem === 'string'
      ? {
          issuerId: rawApple.issuerId,
          keyId: rawApple.keyId,
          privateKeyPem: rawApple.privateKeyPem,
          ...(typeof rawApple.teamId === 'string' ? { teamId: rawApple.teamId } : {}),
        }
      : undefined;

  const platform = rawReq.platform === 'android' ? 'android' : 'ios';
  const request: Omit<NativeVerifyRequest, 'projectDir' | 'outDir'> = {
    platform,
    profile: Boolean(rawReq.profile),
    deviceBuild: typeof rawReq.deviceBuild === 'boolean' ? rawReq.deviceBuild : undefined,
    shipToTestFlight:
      typeof rawReq.shipToTestFlight === 'boolean' ? rawReq.shipToTestFlight : undefined,
    appleSigning,
    scheme: typeof rawReq.scheme === 'string' ? rawReq.scheme : undefined,
    device: typeof rawReq.device === 'string' ? rawReq.device : undefined,
    oprecPath: typeof rawReq.oprecPath === 'string' ? rawReq.oprecPath : undefined,
    replaySpeed: typeof rawReq.replaySpeed === 'number' ? rawReq.replaySpeed : undefined,
    baselineDir: typeof rawReq.baselineDir === 'string' ? rawReq.baselineDir : undefined,
    xctraceTemplate:
      typeof rawReq.xctraceTemplate === 'string' ? rawReq.xctraceTemplate : undefined,
    profileDurationSec:
      typeof rawReq.profileDurationSec === 'number' ? rawReq.profileDurationSec : undefined,
    budgets:
      rawReq.budgets && typeof rawReq.budgets === 'object' && !Array.isArray(rawReq.budgets)
        ? (rawReq.budgets as NativeVerifyRequest['budgets'])
        : undefined,
    osEvents: Array.isArray(rawReq.osEvents)
      ? (rawReq.osEvents as NativeVerifyRequest['osEvents'])
      : undefined,
    timeoutMs: typeof rawReq.timeoutMs === 'number' ? rawReq.timeoutMs : undefined,
  };

  return {
    ...(clientJobId !== undefined ? { jobId: clientJobId } : {}),
    contentHash: rawHash,
    request,
  };
}

const LOCKFILE_CANDIDATES = [
  'Package.resolved',
  'Podfile.lock',
  'bun.lock',
  'package-lock.json',
  'yarn.lock',
  'pnpm-lock.yaml',
  'Cartfile.resolved',
] as const;

interface DetectedXcodeTarget {
  kind: 'workspace' | 'project';
  path: string;
  buildRootDir: string;
  projectFileName: string;
}

function findXcodeTargetInDir(dir: string): DetectedXcodeTarget | null {
  if (!fs.existsSync(dir)) return null;
  let entries: string[];
  try {
    entries = fs
      .readdirSync(dir, { withFileTypes: true })
      .map((e) => e.name)
      .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  } catch {
    return null;
  }

  const workspaces = entries.filter(
    (name) => name.endsWith('.xcworkspace') && !name.startsWith('.'),
  );
  if (workspaces.length > 0) {
    const chosen = workspaces[0]!;
    return {
      kind: 'workspace',
      path: path.join(dir, chosen),
      buildRootDir: dir,
      projectFileName: chosen,
    };
  }

  const projects = entries.filter(
    (name) => name.endsWith('.xcodeproj') && !name.startsWith('.'),
  );
  if (projects.length > 0) {
    const nonPods = projects.filter((name) => name.toLowerCase() !== 'pods.xcodeproj');
    const chosen = (nonPods[0] ?? projects[0])!;
    return {
      kind: 'project',
      path: path.join(dir, chosen),
      buildRootDir: dir,
      projectFileName: chosen,
    };
  }

  return null;
}

/**
 * Resolves the logical DerivedData cache key for an iOS job when both an Xcode
 * target (`.xcworkspace` / `.xcodeproj`) and an explicit scheme are available.
 * Uses the exact same SHA-256 identity formula as `IosNativeVerifyBackend`
 * without eagerly importing `native-ios-backend.ts` (keeping the worker daemon
 * free of optional heavy transitive deps at startup).
 * Returns `null` when the scheme will be auto-detected at build time or no Xcode
 * target exists in the workspace, allowing the worker to fall back to
 * `DERIVED_DATA_WILDCARD_PIN`.
 */
export function resolveJobDerivedDataKey(
  workspaceDir: string,
  request: Pick<NativeVerifyRequest, 'platform' | 'scheme'>,
): string | null {
  if (request.platform !== 'ios') return null;
  const scheme = request.scheme?.trim();
  if (!scheme) return null;

  const absDir = path.resolve(workspaceDir);
  const target =
    findXcodeTargetInDir(absDir) ?? findXcodeTargetInDir(path.join(absDir, 'ios'));
  if (!target) return null;

  const hash = createHash('sha256');
  let foundAny = false;
  const candidatePaths: Array<{ label: string; absPath: string }> = [];

  for (const name of LOCKFILE_CANDIDATES) {
    candidatePaths.push({ label: name, absPath: path.join(absDir, name) });
  }
  if (path.resolve(target.buildRootDir) !== absDir) {
    for (const name of LOCKFILE_CANDIDATES) {
      candidatePaths.push({
        label: `ios/${name}`,
        absPath: path.join(target.buildRootDir, name),
      });
    }
  }
  const spmResolved =
    target.kind === 'workspace'
      ? path.join(target.path, 'xcshareddata', 'swiftpm', 'Package.resolved')
      : path.join(
          target.path,
          'project.xcworkspace',
          'xcshareddata',
          'swiftpm',
          'Package.resolved',
        );
  candidatePaths.push({ label: 'swiftpm/Package.resolved', absPath: spmResolved });

  for (const item of candidatePaths) {
    if (!fs.existsSync(item.absPath)) continue;
    try {
      const stat = fs.lstatSync(item.absPath);
      if (!stat.isFile()) continue;
      hash.update(item.label);
      hash.update('\0');
      hash.update(fs.readFileSync(item.absPath));
      hash.update('\0');
      foundAny = true;
    } catch {
      // Ignore unreadable candidate lockfile
    }
  }

  if (!foundAny) {
    hash.update('no-lockfile');
  }

  const lockfileHash = hash.digest('hex');
  return createHash('sha256')
    .update(`${target.projectFileName}:${scheme}:iphonesimulator:${lockfileHash}`)
    .digest('hex');
}

function normalizeOriginEntry(origin: string): string {
  return origin.trim().replace(/\/+$/, '');
}

export function normalizeAllowedOrigins(origins?: Iterable<string>): Set<string> {
  const allowed = new Set<string>();
  if (!origins) return allowed;
  for (const entry of origins) {
    const normalized = normalizeOriginEntry(entry);
    if (normalized && normalized !== 'null') {
      allowed.add(normalized);
    }
  }
  return allowed;
}

export function startWorkerServer(options: WorkerServerOptions): RunningWorkerServer {
  const token = assertValidWorkerToken(options.token);
  const host = options.host ?? DEFAULT_WORKER_HOST;
  const port = options.port ?? DEFAULT_WORKER_PORT;
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new WorkerCommandError(`Invalid --port value: ${port} (expected integer 0-65535)`);
  }
  const allowedOriginsSet = normalizeAllowedOrigins(options.allowedOrigins);
  const allowedOriginsList = Array.from(allowedOriginsSet);

  const cacheDir = path.resolve(
    options.cacheDir ?? path.join(os.homedir(), '.cache', 'openpeach-worker'),
  );
  const maxCacheBytes =
    options.maxCacheBytes ??
    Math.round((options.maxCacheGb ?? DEFAULT_MAX_CACHE_GB) * 1024 * 1024 * 1024);
  const ttlMs =
    options.cacheTtlMs ??
    Math.round((options.cacheTtlHours ?? DEFAULT_CACHE_TTL_HOURS) * 60 * 60 * 1000);
  const maxUploadBytes =
    options.maxUploadBytes ??
    Math.round((options.maxUploadMb ?? DEFAULT_MAX_UPLOAD_MB) * 1024 * 1024);
  const maxUncompressedBytes = options.maxUncompressedBytes ?? maxUploadBytes * 5;
  const jobTimeoutMs = options.jobTimeoutMs ?? DEFAULT_JOB_TIMEOUT_MS;
  const maxConcurrency = Math.max(1, Math.trunc(options.concurrency ?? DEFAULT_WORKER_CONCURRENCY));
  const nowFn = options.now ?? (() => Date.now());
  const jobRetentionMs = options.jobRetentionMs ?? Math.min(ttlMs, 30 * 60_000);

  const cacheManager = new WorkspaceCacheManager({
    cacheDir,
    maxCacheBytes,
    ttlMs,
    now: options.now,
  });

  const requestedBackendMode: WorkerBackendMode = options.backendMode ?? DEFAULT_WORKER_BACKEND;
  const resolvedBackendMode: 'local' | 'xenoci' =
    requestedBackendMode === 'xenoci'
      ? 'xenoci'
      : requestedBackendMode === 'local'
        ? 'local'
        : process.platform === 'darwin' && typeof Bun !== 'undefined' && Bun.which('xcodebuild') !== null
          ? 'local'
          : 'xenoci';

  let defaultBackendPromise: Promise<NativeVerifyBackend> | null = null;
  const resolveBackend = async (): Promise<NativeVerifyBackend> => {
    if (options.backend) {
      return typeof options.backend === 'function' ? options.backend() : options.backend;
    }
    if (!defaultBackendPromise) {
      defaultBackendPromise = (async () => {
        if (resolvedBackendMode === 'xenoci') {
          const { XenoCiVerifyBackend } = await import('../../../qa/src/xenoci-backend.ts');
          return new XenoCiVerifyBackend({
            allowNpx: options.allowNpx ?? false,
            timeoutMs: jobTimeoutMs,
            ...(options.xenociOptions ?? {}),
          });
        }
        const [{ IosNativeVerifyBackend, WarmSimulatorPool }, { XctraceProfiler }, { OprecNativeReplayer }] =
          await Promise.all([
            import('../../../qa/src/native-ios-backend.ts'),
            import('../../../qa/src/xctrace-profiler.ts'),
            import('../../../qa/src/oprec-native-replay.ts'),
          ]);
        const warmPool = new WarmSimulatorPool();
        if (options.warmDevice && process.platform === 'darwin') {
          warmPool.acquire(options.warmDevice).then(
            (lease) => lease.release(),
            () => {
              // Ignore warm-up errors; job execution reports availability clearly
            },
          );
        }
        return new IosNativeVerifyBackend({
          cacheRoot: cacheDir,
          warmPool,
          profiler: new XctraceProfiler(),
          replayer: new OprecNativeReplayer(),
        });
      })();
    }
    return defaultBackendPromise;
  };

  if (options.warmDevice && !options.backend && resolvedBackendMode === 'local' && process.platform === 'darwin') {
    void resolveBackend().catch(() => {
      // Best-effort startup warm-up
    });
  }

  const jobs = new Map<string, WorkerJobRecord>();
  const cancelledJobTombstones = new Map<string, number>();
  const MAX_CANCELLED_TOMBSTONES = 4096;
  const pendingQueue: WorkerJobRecord[] = [];
  let activeJobs = 0;
  let stopped = false;

  const pruneCancelledTombstones = (currentNow: number): void => {
    const tombstoneTtlMs = Math.max(jobRetentionMs, 60_000);
    for (const [id, recordedAt] of cancelledJobTombstones.entries()) {
      if (currentNow - recordedAt > tombstoneTtlMs) {
        cancelledJobTombstones.delete(id);
      }
    }
  };

  const recordCancelledTombstone = (id: string): void => {
    const currentNow = nowFn();
    pruneCancelledTombstones(currentNow);
    if (
      !cancelledJobTombstones.has(id) &&
      cancelledJobTombstones.size >= MAX_CANCELLED_TOMBSTONES
    ) {
      const oldest = cancelledJobTombstones.keys().next().value;
      if (oldest !== undefined) {
        cancelledJobTombstones.delete(oldest);
      }
    }
    cancelledJobTombstones.set(id, currentNow);
  };

  const safeRedact = (msg: string): string => {
    let out = redactSecret(msg, token);
    const boxKey = process.env.BOX_API_KEY?.trim();
    if (boxKey) out = redactSecret(out, boxKey);
    const xenoKey = process.env.XENOCI_API_KEY?.trim();
    if (xenoKey) out = redactSecret(out, xenoKey);
    return out;
  };

  const emitJobEvent = (job: WorkerJobRecord, evt: NativeVerifyProgressEvent): void => {
    const isTerminalEvent = evt.type === 'complete' || evt.type === 'error';
    if (isTerminalEvent) {
      if (job.terminalEventEmitted) return;
      job.terminalEventEmitted = true;
    }
    const sanitized: NativeVerifyProgressEvent = {
      ...evt,
      message: safeRedact(evt.message),
    };
    job.events.push(sanitized);
    for (const listener of job.subscribers) {
      try {
        listener(sanitized);
      } catch {
        // Ignore broken stream listeners
      }
    }
  };

  const unpinJob = (job: WorkerJobRecord): void => {
    if (job.unpinned) return;
    job.unpinned = true;
    cacheManager.unpin(job.contentHash);
    if (job.pinnedDerivedKey) {
      cacheManager.unpin(job.pinnedDerivedKey);
    }
  };

  const isTerminalStatus = (status: RemoteJobStatus): boolean =>
    status === 'completed' || status === 'failed' || status === 'cancelled';

  const cancelJob = (job: WorkerJobRecord, reason: string): void => {
    if (isTerminalStatus(job.status)) return;
    const prevStatus = job.status;
    job.status = 'cancelled';
    job.error = reason;
    job.completedAtMs = job.completedAtMs ?? nowFn();
    job.abortController.abort(new Error(reason));
    emitJobEvent(job, {
      type: 'error',
      message: job.error,
      timestampMs: Date.now(),
    });
    // Only unpin queued jobs immediately; for running jobs, let executeJob()'s
    // finally block release pins after backend / child processes terminate.
    if (prevStatus === 'queued') {
      unpinJob(job);
    }
  };

  const pruneExpiredJobs = (): void => {
    const currentNow = nowFn();
    pruneCancelledTombstones(currentNow);
    for (const [jobId, job] of jobs.entries()) {
      if (
        isTerminalStatus(job.status) &&
        job.completedAtMs !== undefined &&
        job.subscribers.size === 0 &&
        jobRetentionMs >= 0 &&
        currentNow - job.completedAtMs > jobRetentionMs
      ) {
        jobs.delete(jobId);
        try {
          fs.rmSync(path.join(cacheManager.jobsDir, jobId), { recursive: true, force: true });
        } catch {
          // Best-effort cleanup of expired job directory
        }
      }
    }
  };

  const toJobStatusResponse = (job: WorkerJobRecord): RemoteJobStatusResponse => ({
    jobId: job.jobId,
    status: job.status,
    ...(job.report ? { report: job.report } : {}),
    ...(job.error ? { error: safeRedact(job.error) } : {}),
    artifacts: job.artifacts,
  });

  const pumpQueue = (): void => {
    if (stopped) return;
    while (activeJobs < maxConcurrency && pendingQueue.length > 0) {
      const nextJob = pendingQueue.shift()!;
      if (nextJob.status === 'cancelled') {
        unpinJob(nextJob);
        continue;
      }
      activeJobs++;
      void executeJob(nextJob).finally(() => {
        activeJobs = Math.max(0, activeJobs - 1);
        try {
          cacheManager.evict();
          pruneExpiredJobs();
        } catch {
          // Best-effort background eviction
        }
        pumpQueue();
      });
    }
  };

  const executeJob = async (job: WorkerJobRecord): Promise<void> => {
    if (job.abortController.signal.aborted || job.status === 'cancelled') {
      job.status = 'cancelled';
      job.error = job.error ?? 'Job cancelled';
      job.completedAtMs = job.completedAtMs ?? nowFn();
      emitJobEvent(job, {
        type: 'error',
        message: job.error,
        timestampMs: Date.now(),
      });
      unpinJob(job);
      return;
    }

    job.status = 'running';
    cacheManager.touch(job.contentHash);
    if (job.pinnedDerivedKey && job.pinnedDerivedKey !== DERIVED_DATA_WILDCARD_PIN) {
      cacheManager.touch(job.pinnedDerivedKey);
    }
    fs.mkdirSync(job.artifactsDir, { recursive: true });

    const effectiveTimeoutMs = Math.min(
      job.request.timeoutMs !== undefined && Number.isFinite(job.request.timeoutMs) && job.request.timeoutMs > 0
        ? job.request.timeoutMs
        : jobTimeoutMs,
      jobTimeoutMs,
    );

    let timedOut = false;
    const timeoutHandle = setTimeout(() => {
      timedOut = true;
      job.abortController.abort(new Error(`Job timed out after ${effectiveTimeoutMs}ms`));
    }, effectiveTimeoutMs);
    timeoutHandle.unref?.();

    const verifyReq: NativeVerifyRequest = {
      ...job.request,
      projectDir: job.workspaceDir,
      outDir: job.artifactsDir,
      timeoutMs: effectiveTimeoutMs,
      signal: job.abortController.signal,
    };

    let verifyPromise: Promise<NativeVerifyReport> | null = null;
    let verifySettled = false;

    try {
      const backend = await resolveBackend();

      if (job.abortController.signal.aborted) {
        throw new Error(timedOut ? `Job timed out after ${effectiveTimeoutMs}ms` : 'Job cancelled');
      }

      const abortPromise = new Promise<never>((_, reject) => {
        if (job.abortController.signal.aborted) {
          reject(new Error(timedOut ? `Job timed out after ${effectiveTimeoutMs}ms` : 'Job cancelled'));
          return;
        }
        job.abortController.signal.addEventListener(
          'abort',
          () => {
            reject(
              new Error(timedOut ? `Job timed out after ${effectiveTimeoutMs}ms` : 'Job cancelled'),
            );
          },
          { once: true },
        );
      });
      abortPromise.catch(() => {
        // Prevent unhandled rejection if abort fires after Promise.race settles
      });

      const verifyFn = backend.verify.bind(backend) as (
        req: NativeVerifyRequest,
        onProgress?: (evt: NativeVerifyProgressEvent) => void,
        signal?: AbortSignal,
      ) => Promise<NativeVerifyReport>;

      verifyPromise = verifyFn(
        verifyReq,
        (evt) => {
          if (isTerminalStatus(job.status)) return;
          // Hold terminal complete/error events until we sanitize artifacts & finalize job state
          if (evt.type === 'complete' || evt.type === 'error') return;
          emitJobEvent(job, evt);
        },
        job.abortController.signal,
      );
      verifyPromise.then(
        () => {
          verifySettled = true;
        },
        () => {
          verifySettled = true;
        },
      );

      const rawReport = await Promise.race([verifyPromise, abortPromise]);

      if (job.abortController.signal.aborted) {
        throw new Error(timedOut ? `Job timed out after ${effectiveTimeoutMs}ms` : 'Job cancelled');
      }

      if (rawReport.build?.derivedDataPath) {
        const derivedKey = path.basename(rawReport.build.derivedDataPath);
        if (derivedKey) {
          cacheManager.touch(derivedKey);
        }
      }

      const { sanitizedReport, artifactNames } = sanitizeReportArtifacts(
        rawReport,
        job.artifactsDir,
      );
      const redactedReport = redactDeep(sanitizedReport, safeRedact);
      job.report = redactedReport;
      job.artifacts = artifactNames;
      job.status = 'completed';
      job.completedAtMs = nowFn();

      emitJobEvent(job, {
        type: 'complete',
        message: redactedReport.passed
          ? 'Native verification passed'
          : 'Native verification completed with failures',
        timestampMs: Date.now(),
        report: redactedReport,
      });
    } catch (err) {
      const rawMessage = err instanceof Error ? err.message : String(err);
      const message = safeRedact(rawMessage);
      job.artifacts = listArtifactFiles(job.artifactsDir);
      if (timedOut) {
        job.status = 'failed';
        job.error = message;
      } else if (
        job.abortController.signal.aborted ||
        (job.status as RemoteJobStatus) === 'cancelled'
      ) {
        job.status = 'cancelled';
        job.error = message || 'Job cancelled';
      } else {
        job.status = 'failed';
        job.error = message;
      }
      job.completedAtMs = job.completedAtMs ?? nowFn();
      emitJobEvent(job, {
        type: 'error',
        message: job.error,
        timestampMs: Date.now(),
      });
    } finally {
      clearTimeout(timeoutHandle);
      if (verifyPromise && !verifySettled) {
        const releaseAfterTermination = (): void => {
          unpinJob(job);
          try {
            cacheManager.evict();
            pruneExpiredJobs();
          } catch {
            // Best-effort post-termination cleanup
          }
        };
        void verifyPromise.then(releaseAfterTermination, releaseAfterTermination);
      } else {
        unpinJob(job);
      }
    }
  };

  const createNdjsonStreamResponse = (
    job: WorkerJobRecord,
    cancelOnDisconnectSignal?: AbortSignal,
  ): Response => {
    const encoder = new TextEncoder();
    let listener: ((evt: NativeVerifyProgressEvent) => void) | null = null;
    let onClientAbort: (() => void) | null = null;
    let closed = false;

    const cleanupClientAbort = (): void => {
      if (cancelOnDisconnectSignal && onClientAbort) {
        cancelOnDisconnectSignal.removeEventListener('abort', onClientAbort);
        onClientAbort = null;
      }
    };

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const enqueueEvent = (evt: NativeVerifyProgressEvent): void => {
          if (closed) return;
          try {
            controller.enqueue(encoder.encode(`${JSON.stringify(evt)}\n`));
          } catch {
            closed = true;
            cleanupClientAbort();
            return;
          }
          if (evt.type === 'complete' || evt.type === 'error') {
            closed = true;
            cleanupClientAbort();
            if (listener) {
              job.subscribers.delete(listener);
              listener = null;
            }
            try {
              controller.close();
            } catch {
              // Already closed
            }
          }
        };

        // Replay buffered events first so subscribers never miss early frames
        for (const existing of job.events) {
          enqueueEvent(existing);
          if (closed) return;
        }

        if (isTerminalStatus(job.status)) {
          if (!closed) {
            enqueueEvent(
              job.status === 'completed' && job.report
                ? {
                    type: 'complete',
                    message: 'Native verification complete',
                    timestampMs: Date.now(),
                    report: job.report,
                  }
                : {
                    type: 'error',
                    message: safeRedact(job.error ?? `Job ${job.status}`),
                    timestampMs: Date.now(),
                  },
            );
          }
          return;
        }

        listener = enqueueEvent;
        job.subscribers.add(listener);

        if (cancelOnDisconnectSignal) {
          onClientAbort = (): void => {
            cleanupClientAbort();
            if (listener) {
              job.subscribers.delete(listener);
              listener = null;
            }
            cancelJob(job, 'Client disconnected');
            if (!closed) {
              closed = true;
              try {
                controller.close();
              } catch {
                // Ignore
              }
            }
          };

          if (cancelOnDisconnectSignal.aborted) {
            onClientAbort();
          } else {
            cancelOnDisconnectSignal.addEventListener('abort', onClientAbort, { once: true });
          }
        }
      },
      cancel() {
        closed = true;
        cleanupClientAbort();
        if (listener) {
          job.subscribers.delete(listener);
          listener = null;
        }
        if (cancelOnDisconnectSignal) {
          cancelJob(job, 'Client disconnected');
        }
      },
    });

    return new Response(stream, {
      status: 200,
      headers: {
        'Content-Type': REMOTE_STREAM_CONTENT_TYPE,
        'Cache-Control': 'no-cache',
        'X-Content-Type-Options': 'nosniff',
        'X-OpenPeach-Job-Id': job.jobId,
      },
    });
  };

  const ingestAndEnqueueJob = async (
    req: Request,
  ): Promise<{ ok: true; job: WorkerJobRecord } | { ok: false; response: Response }> => {
    const contentLengthHeader = req.headers.get('content-length');
    if (contentLengthHeader) {
      const contentLength = Number(contentLengthHeader);
      if (Number.isFinite(contentLength) && contentLength > maxUploadBytes + 1024 * 1024) {
        return {
          ok: false,
          response: jsonResponse(
            { error: `Payload Too Large: request exceeds ${maxUploadBytes} byte limit` },
            413,
          ),
        };
      }
    }

    const contentType = (req.headers.get('content-type') ?? '').toLowerCase();
    let requestedJobId: string | undefined;
    let contentHash = '';
    let requestSpec: Omit<NativeVerifyRequest, 'projectDir' | 'outDir'>;
    let cacheHit = false;

    if (contentType.includes('application/json')) {
      let rawBody: unknown;
      try {
        rawBody = await req.json();
      } catch {
        return {
          ok: false,
          response: jsonResponse({ error: 'Invalid JSON request body' }, 400),
        };
      }

      try {
        const parsed = normalizeJobCreateBody(rawBody);
        requestedJobId = parsed.jobId;
        contentHash = parsed.contentHash;
        requestSpec = parsed.request;
      } catch (err) {
        return {
          ok: false,
          response: jsonResponse(
            { error: safeRedact(err instanceof Error ? err.message : String(err)) },
            400,
          ),
        };
      }

      // Pin BEFORE checking/using so concurrent eviction cannot delete it
      cacheManager.pin(contentHash);
      if (!cacheManager.hasWorkspace(contentHash)) {
        cacheManager.unpin(contentHash);
        return {
          ok: false,
          response: jsonResponse(
            {
              error: `Workspace cache miss for contentHash ${contentHash}. Upload archive via multipart/form-data.`,
              code: 'CACHE_MISS',
            },
            404,
          ),
        };
      }
      cacheHit = true;
    } else if (contentType.includes('multipart/form-data')) {
      let form: FormData;
      try {
        form = await req.formData();
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (/too large|body size|limit/i.test(msg)) {
          return {
            ok: false,
            response: jsonResponse({ error: 'Payload Too Large: upload exceeds limit' }, 413),
          };
        }
        return {
          ok: false,
          response: jsonResponse({ error: `Invalid multipart/form-data body: ${safeRedact(msg)}` }, 400),
        };
      }

      const metadataField = form.get('metadata');
      const archiveField = form.get('archive');

      if (typeof metadataField !== 'string' || !metadataField.trim()) {
        return {
          ok: false,
          response: jsonResponse({ error: 'Missing required multipart field "metadata"' }, 400),
        };
      }

      let rawMeta: unknown;
      try {
        rawMeta = JSON.parse(metadataField);
      } catch {
        return {
          ok: false,
          response: jsonResponse({ error: 'Multipart field "metadata" is not valid JSON' }, 400),
        };
      }

      try {
        const parsed = normalizeJobCreateBody(rawMeta);
        requestedJobId = parsed.jobId;
        contentHash = parsed.contentHash;
        requestSpec = parsed.request;
      } catch (err) {
        return {
          ok: false,
          response: jsonResponse(
            { error: safeRedact(err instanceof Error ? err.message : String(err)) },
            400,
          ),
        };
      }

      if (!(archiveField instanceof Blob)) {
        return {
          ok: false,
          response: jsonResponse({ error: 'Missing required multipart binary field "archive"' }, 400),
        };
      }

      if (archiveField.size > maxUploadBytes) {
        return {
          ok: false,
          response: jsonResponse(
            {
              error: `Payload Too Large: archive size (${archiveField.size} bytes) exceeds limit (${maxUploadBytes} bytes)`,
            },
            413,
          ),
        };
      }

      const archiveBytes = new Uint8Array(await archiveField.arrayBuffer());
      if (archiveBytes.byteLength > maxUploadBytes) {
        return {
          ok: false,
          response: jsonResponse(
            {
              error: `Payload Too Large: archive size (${archiveBytes.byteLength} bytes) exceeds limit (${maxUploadBytes} bytes)`,
            },
            413,
          ),
        };
      }

      cacheManager.pin(contentHash);
      if (cacheManager.hasWorkspace(contentHash)) {
        cacheHit = true;
      } else {
        const stageDir = path.join(
          cacheManager.stagingDir,
          `stage-${Date.now()}-${randomBytes(6).toString('hex')}`,
        );
        fs.mkdirSync(stageDir, { recursive: true });
        try {
          const extractResult = await extractSafeTarGz(archiveBytes, stageDir, {
            maxUncompressedBytes,
          });

          if (contentHash && extractResult.contentHash !== contentHash) {
            fs.rmSync(stageDir, { recursive: true, force: true });
            cacheManager.unpin(contentHash);
            return {
              ok: false,
              response: jsonResponse(
                {
                  error:
                    'Bad Request: uploaded archive contentHash does not match declared contentHash',
                  code: 'HASH_MISMATCH',
                },
                400,
              ),
            };
          }

          const targetWorkspaceDir = cacheManager.getWorkspacePath(contentHash);
          if (cacheManager.hasWorkspace(contentHash)) {
            fs.rmSync(stageDir, { recursive: true, force: true });
            cacheHit = true;
          } else {
            if (fs.existsSync(targetWorkspaceDir)) {
              fs.rmSync(targetWorkspaceDir, { recursive: true, force: true });
            }
            try {
              fs.renameSync(stageDir, targetWorkspaceDir);
            } catch (renameErr) {
              const code = (renameErr as NodeJS.ErrnoException)?.code;
              if (process.platform === 'win32' && (code === 'EPERM' || code === 'EBUSY' || code === 'EXDEV')) {
                fs.cpSync(stageDir, targetWorkspaceDir, { recursive: true, force: true });
                fs.rmSync(stageDir, { recursive: true, force: true });
              } else {
                throw renameErr;
              }
            }
            cacheManager.markWorkspaceReady(contentHash);
            cacheHit = false;
          }
        } catch (err) {
          fs.rmSync(stageDir, { recursive: true, force: true });
          cacheManager.unpin(contentHash);
          if (err instanceof ArchiveSecurityError) {
            return {
              ok: false,
              response: jsonResponse(
                { error: safeRedact(err.message), code: err.code },
                400,
              ),
            };
          }
          return {
            ok: false,
            response: jsonResponse(
              { error: `Failed to extract archive: ${safeRedact(err instanceof Error ? err.message : String(err))}` },
              400,
            ),
          };
        }
      }
    } else {
      return {
        ok: false,
        response: jsonResponse(
          {
            error:
              'Unsupported Content-Type: expected application/json or multipart/form-data',
          },
          415,
        ),
      };
    }

    const workspaceDir = cacheManager.getWorkspacePath(contentHash);

    // Confine any optional workspace-relative paths (oprecPath, baselineDir) strictly inside workspaceDir
    try {
      if (requestSpec.oprecPath) {
        requestSpec = {
          ...requestSpec,
          oprecPath: resolveConfinedWorkspaceSubpath(
            workspaceDir,
            requestSpec.oprecPath,
            'oprecPath',
          ),
        };
      }
      if (requestSpec.baselineDir) {
        requestSpec = {
          ...requestSpec,
          baselineDir: resolveConfinedWorkspaceSubpath(
            workspaceDir,
            requestSpec.baselineDir,
            'baselineDir',
          ),
        };
      }
    } catch (err) {
      cacheManager.unpin(contentHash);
      return {
        ok: false,
        response: jsonResponse(
          { error: safeRedact(err instanceof Error ? err.message : String(err)) },
          400,
        ),
      };
    }

    if (requestedJobId !== undefined) {
      if (cancelledJobTombstones.has(requestedJobId)) {
        cancelledJobTombstones.delete(requestedJobId);
        cacheManager.unpin(contentHash);
        return {
          ok: false,
          response: jsonResponse(
            {
              error: 'Conflict: job was already cancelled by client',
              code: 'JOB_CANCELLED',
            },
            409,
          ),
        };
      }
      if (jobs.has(requestedJobId)) {
        cacheManager.unpin(contentHash);
        return {
          ok: false,
          response: jsonResponse(
            {
              error: 'Conflict: jobId already exists',
              code: 'DUPLICATE_JOB_ID',
            },
            409,
          ),
        };
      }
    }

    const jobId =
      requestedJobId ?? `job_${Date.now().toString(36)}_${randomBytes(6).toString('hex')}`;
    const artifactsDir = path.join(cacheManager.jobsDir, jobId, 'artifacts');
    fs.mkdirSync(artifactsDir, { recursive: true });

    const pinnedDerivedKey =
      resolveJobDerivedDataKey(workspaceDir, requestSpec) ?? DERIVED_DATA_WILDCARD_PIN;
    cacheManager.pin(pinnedDerivedKey);
    if (pinnedDerivedKey !== DERIVED_DATA_WILDCARD_PIN) {
      cacheManager.touch(pinnedDerivedKey);
    }

    const job: WorkerJobRecord = {
      jobId,
      contentHash,
      workspaceDir,
      artifactsDir,
      request: requestSpec,
      cacheHit,
      status: activeJobs < maxConcurrency ? 'running' : 'queued',
      events: [],
      subscribers: new Set(),
      abortController: new AbortController(),
      artifacts: [],
      pinnedDerivedKey,
      unpinned: false,
      terminalEventEmitted: false,
    };

    jobs.set(jobId, job);
    pendingQueue.push(job);
    pumpQueue();

    return { ok: true, job };
  };

  const handleArtifactDownload = (jobId: string, rawName: string): Response => {
    if (!JOB_ID_RE.test(jobId)) {
      return jsonResponse({ error: 'Bad Request: invalid jobId' }, 400);
    }
    let name: string;
    try {
      name = decodeURIComponent(rawName);
    } catch {
      return jsonResponse({ error: 'Bad Request: invalid artifact name encoding' }, 400);
    }
    if (!isSafeArtifactName(name)) {
      return jsonResponse({ error: 'Bad Request: invalid artifact name' }, 400);
    }

    const job = jobs.get(jobId);
    if (!job) {
      return jsonResponse({ error: 'Not Found: job does not exist' }, 404);
    }

    if (!fs.existsSync(job.artifactsDir)) {
      return jsonResponse({ error: 'Not Found: artifact does not exist' }, 404);
    }

    const realArtifactsDir = fs.realpathSync(job.artifactsDir);
    let candidatePath = path.resolve(realArtifactsDir, name);

    // Also allow lookup by logical artifact key in report.artifacts
    if (!fs.existsSync(candidatePath) && job.report?.artifacts?.[name]) {
      const mapped = job.report.artifacts[name]!;
      if (isSafeArtifactName(mapped)) {
        candidatePath = path.resolve(realArtifactsDir, mapped);
      }
    }

    if (
      candidatePath !== realArtifactsDir &&
      !candidatePath.startsWith(`${realArtifactsDir}${path.sep}`)
    ) {
      return jsonResponse({ error: 'Forbidden: path traversal detected' }, 403);
    }

    if (!fs.existsSync(candidatePath)) {
      return jsonResponse({ error: 'Not Found: artifact does not exist' }, 404);
    }

    let realFilePath: string;
    try {
      realFilePath = fs.realpathSync(candidatePath);
    } catch {
      return jsonResponse({ error: 'Not Found: artifact does not exist' }, 404);
    }

    if (!realFilePath.startsWith(`${realArtifactsDir}${path.sep}`)) {
      return jsonResponse({ error: 'Forbidden: artifact escapes job directory' }, 403);
    }

    const stat = fs.statSync(realFilePath);
    if (!stat.isFile()) {
      return jsonResponse({ error: 'Not Found: artifact is not a file' }, 404);
    }

    return new Response(Bun.file(realFilePath), {
      status: 200,
      headers: {
        'Content-Type': getArtifactMimeType(name),
        'Content-Length': String(stat.size),
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  };

  const evictIntervalMs = options.evictIntervalMs ?? 5 * 60 * 1000;
  const evictTimer =
    evictIntervalMs > 0
      ? setInterval(() => {
          try {
            cacheManager.evict();
            pruneExpiredJobs();
          } catch {
            // Best-effort periodic cleanup
          }
        }, evictIntervalMs)
      : null;
  evictTimer?.unref?.();

  const handleRoute = async (
    req: Request,
    pathname: string,
    method: string,
  ): Promise<Response> => {
    // Unauthenticated liveness probe
    if (method === 'GET' && pathname === '/healthz') {
      return jsonResponse({
        ok: true,
        version: WORKER_PROTOCOL_VERSION,
        protocolVersion: WORKER_PROTOCOL_VERSION,
        platform: process.platform,
        arch: process.arch,
      });
    }

    // Every /v1/* endpoint requires constant-time Bearer token auth
    if (pathname.startsWith('/v1/')) {
      const auth = verifyBearerAuthHeader(req.headers.get('authorization'), token);
      if (!auth.ok) {
        return jsonResponse({ error: auth.error }, auth.status);
      }
    }

    // GET /v1/health
    if (method === 'GET' && pathname === '/v1/health') {
      let backendStatus: { ok: boolean; reason?: string };
      try {
        const backend = await resolveBackend();
        backendStatus = await backend.isAvailable();
      } catch (err) {
        backendStatus = {
          ok: false,
          reason: safeRedact(err instanceof Error ? err.message : String(err)),
        };
      }
      return jsonResponse({
        ok: true,
        version: WORKER_PROTOCOL_VERSION,
        protocolVersion: WORKER_PROTOCOL_VERSION,
        platform: process.platform,
        arch: process.arch,
        backendMode: resolvedBackendMode,
        backend: backendStatus,
        activeJobs,
        queuedJobs: pendingQueue.length,
        maxConcurrency,
        cache: cacheManager.getStats(),
      });
    }

    // HEAD /v1/cache/:hash
    const cacheMatch = /^\/v1\/cache\/([^/]+)$/.exec(pathname);
    if (cacheMatch && (method === 'HEAD' || method === 'GET')) {
      const hash = cacheMatch[1]!;
      if (!SHA256_HEX_RE.test(hash)) {
        return new Response(null, { status: 400 });
      }
      const hit = cacheManager.hasWorkspace(hash);
      if (method === 'HEAD') {
        return new Response(null, { status: hit ? 200 : 404 });
      }
      return jsonResponse({ contentHash: hash, cached: hit }, hit ? 200 : 404);
    }

    // POST /v1/jobs (frozen multi-step wire protocol)
    if (method === 'POST' && pathname === '/v1/jobs') {
      const created = await ingestAndEnqueueJob(req);
      if (!created.ok) return created.response;
      const body: RemoteJobCreateResponse = {
        jobId: created.job.jobId,
        status: created.job.status === 'running' ? 'running' : 'queued',
        cacheHit: created.job.cacheHit,
      };
      return jsonResponse(body, 202);
    }

    // POST /v1/verify (single-shot NDJSON streaming endpoint)
    if (method === 'POST' && pathname === '/v1/verify') {
      const created = await ingestAndEnqueueJob(req);
      if (!created.ok) return created.response;
      return createNdjsonStreamResponse(created.job, req.signal);
    }

    // GET /v1/jobs/:id/stream
    const streamMatch = /^\/v1\/jobs\/([^/]+)\/stream$/.exec(pathname);
    if (method === 'GET' && streamMatch) {
      const jobId = streamMatch[1]!;
      if (!JOB_ID_RE.test(jobId)) {
        return jsonResponse({ error: 'Bad Request: invalid jobId' }, 400);
      }
      const job = jobs.get(jobId);
      if (!job) {
        return jsonResponse({ error: 'Not Found: job does not exist' }, 404);
      }
      return createNdjsonStreamResponse(job);
    }

    // GET /v1/jobs/:id/artifacts/:name
    const jobArtifactMatch = /^\/v1\/jobs\/([^/]+)\/artifacts\/([^/]+)$/.exec(pathname);
    if (method === 'GET' && jobArtifactMatch) {
      return handleArtifactDownload(jobArtifactMatch[1]!, jobArtifactMatch[2]!);
    }

    // GET /v1/artifacts/:jobId/:name (direct artifact alias)
    const directArtifactMatch = /^\/v1\/artifacts\/([^/]+)\/([^/]+)$/.exec(pathname);
    if (method === 'GET' && directArtifactMatch) {
      return handleArtifactDownload(directArtifactMatch[1]!, directArtifactMatch[2]!);
    }

    // GET /v1/jobs/:id and DELETE /v1/jobs/:id
    const jobMatch = /^\/v1\/jobs\/([^/]+)$/.exec(pathname);
    if (jobMatch) {
      const jobId = jobMatch[1]!;
      if (!JOB_ID_RE.test(jobId)) {
        return jsonResponse({ error: 'Bad Request: invalid jobId' }, 400);
      }
      const job = jobs.get(jobId);
      if (!job) {
        if (method === 'DELETE') {
          recordCancelledTombstone(jobId);
        }
        return jsonResponse({ error: 'Not Found: job does not exist' }, 404);
      }

      if (method === 'GET') {
        return jsonResponse(toJobStatusResponse(job), 200);
      }

      if (method === 'DELETE') {
        cancelJob(job, 'Job cancelled by client');
        return jsonResponse(toJobStatusResponse(job), 200);
      }
    }

    return jsonResponse({ error: 'Not Found' }, 404);
  };

  let actualPort = port;
  const server = Bun.serve({
    hostname: host,
    port,
    idleTimeout: 0,
    maxRequestBodySize: maxUploadBytes + 1024 * 1024,
    async fetch(req: Request, srv): Promise<Response> {
      const effectivePort = srv?.port ?? actualPort;
      const originEval = evaluateOriginAndPna(
        req,
        allowedOriginsList,
        effectivePort,
        WORKER_CORS_ALLOW_METHODS,
      );
      const withCors = (response: Response): Response => {
        for (const [key, value] of Object.entries(originEval.headers)) {
          response.headers.set(key, value);
        }
        return response;
      };

      const rawPathname = extractRawPathname(req.url);

      if (hasRawTraversal(rawPathname)) {
        return withCors(
          jsonResponse({ error: 'Bad Request: path traversal is not allowed' }, 400),
        );
      }

      const method = req.method.toUpperCase();

      // Reject disallowed Origin headers uniformly BEFORE OPTIONS handling or Bearer auth
      if (!originEval.allowed) {
        return withCors(jsonResponse({ error: 'Forbidden: disallowed Origin' }, 403));
      }

      // Handle CORS/PNA preflight uniformly across all worker routes
      if (method === 'OPTIONS') {
        return new Response(null, {
          status: 204,
          headers: originEval.headers,
        });
      }

      const response = await handleRoute(req, rawPathname, method);
      return withCors(response);
    },
  });

  actualPort = server.port ?? port;
  const displayHost = host === '0.0.0.0' ? '127.0.0.1' : host;
  const urlHost =
    displayHost.includes(':') && !displayHost.startsWith('[')
      ? `[${displayHost}]`
      : displayHost;
  const url = `http://${urlHost}:${actualPort}`;

  const stop = (): void => {
    if (stopped) return;
    stopped = true;
    if (evictTimer) {
      clearInterval(evictTimer);
    }
    for (const job of jobs.values()) {
      cancelJob(job, 'Worker shutting down');
    }
    pendingQueue.length = 0;
    server.stop(true);
  };

  return {
    server,
    host,
    port: actualPort,
    url,
    cacheManager,
    stop,
  };
}

// ---------------------------------------------------------------------------
// CLI Argument Parsing & Entrypoint (`openpeach worker`)
// ---------------------------------------------------------------------------

export interface ParsedWorkerArgs {
  help: boolean;
  host: string;
  port: number;
  token: string;
  backendMode: WorkerBackendMode;
  allowNpx: boolean;
  cacheDir: string;
  maxCacheGb: number;
  cacheTtlHours: number;
  maxUploadMb: number;
  jobTimeoutMs: number;
  concurrency: number;
  warmDevice?: string;
  allowedOrigins: string[];
}

const WORKER_VALUE_FLAGS = new Set([
  '--port',
  '--host',
  '--token',
  '--backend',
  '--cache-dir',
  '--max-cache-gb',
  '--cache-ttl-hours',
  '--max-upload-mb',
  '--job-timeout-ms',
  '--concurrency',
  '--warm-device',
]);

function parsePositiveNumberFlag(name: string, raw: string): number {
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) {
    throw new WorkerCommandError(`Invalid value for ${name}: "${raw}" (expected positive number)`);
  }
  return value;
}

export function parseWorkerArgs(
  cliArgs: string[],
  env: Record<string, string | undefined> = process.env,
): ParsedWorkerArgs {
  const flagValues = new Map<string, string>();
  const cliAllowedOrigins: string[] = [];
  let help = false;
  let allowNpx = false;

  for (let i = 0; i < cliArgs.length; i++) {
    const arg = cliArgs[i]!;
    if (arg === '-h' || arg === '--help') {
      help = true;
      continue;
    }

    if (arg === '--allow-npx') {
      allowNpx = true;
      continue;
    }

    if (arg === '--allow-origin') {
      const next = cliArgs[i + 1];
      if (next === undefined || next.startsWith('-')) {
        throw new WorkerCommandError(`Missing value for --allow-origin.\n${WORKER_USAGE}`);
      }
      cliAllowedOrigins.push(next);
      i++;
      continue;
    }

    if (WORKER_VALUE_FLAGS.has(arg)) {
      const next = cliArgs[i + 1];
      const missing =
        arg === '--token'
          ? next === undefined || next === '--help' || next === '-h'
          : next === undefined || next.startsWith('-');
      if (missing) {
        throw new WorkerCommandError(`Missing value for ${arg}.\n${WORKER_USAGE}`);
      }
      flagValues.set(arg, next!);
      i++;
      continue;
    }

    const eqIdx = arg.indexOf('=');
    if (arg.startsWith('--') && eqIdx > 0) {
      const flagName = arg.slice(0, eqIdx);
      if (flagName === '--allow-origin') {
        const value = arg.slice(eqIdx + 1);
        if (!value) {
          throw new WorkerCommandError(`Missing value for --allow-origin.\n${WORKER_USAGE}`);
        }
        cliAllowedOrigins.push(value);
        continue;
      }
      if (WORKER_VALUE_FLAGS.has(flagName)) {
        const value = arg.slice(eqIdx + 1);
        if (!value) {
          throw new WorkerCommandError(`Missing value for ${flagName}.\n${WORKER_USAGE}`);
        }
        flagValues.set(flagName, value);
        continue;
      }
    }

    throw new WorkerCommandError(`Unknown option "${arg}".\n${WORKER_USAGE}`);
  }

  if (help) {
    return {
      help: true,
      host: DEFAULT_WORKER_HOST,
      port: DEFAULT_WORKER_PORT,
      token: '',
      backendMode: DEFAULT_WORKER_BACKEND,
      allowNpx: false,
      cacheDir: path.join(os.homedir(), '.cache', 'openpeach-worker'),
      maxCacheGb: DEFAULT_MAX_CACHE_GB,
      cacheTtlHours: DEFAULT_CACHE_TTL_HOURS,
      maxUploadMb: DEFAULT_MAX_UPLOAD_MB,
      jobTimeoutMs: DEFAULT_JOB_TIMEOUT_MS,
      concurrency: DEFAULT_WORKER_CONCURRENCY,
      allowedOrigins: [],
    };
  }

  const rawBackend = (
    flagValues.get('--backend') ??
    env.OPENPEACH_WORKER_BACKEND ??
    DEFAULT_WORKER_BACKEND
  )
    .trim()
    .toLowerCase();
  if (!VALID_WORKER_BACKENDS.has(rawBackend as WorkerBackendMode)) {
    throw new WorkerCommandError(
      `Invalid --backend value: "${rawBackend}" (expected auto, local, or xenoci)`,
    );
  }
  const backendMode = rawBackend as WorkerBackendMode;

  const host = flagValues.get('--host') ?? DEFAULT_WORKER_HOST;
  const rawPort = flagValues.get('--port');
  const port = rawPort !== undefined ? Number(rawPort) : DEFAULT_WORKER_PORT;
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new WorkerCommandError(`Invalid --port value: "${rawPort}" (expected integer 0-65535)`);
  }

  const rawToken = flagValues.get('--token') ?? env.OPENPEACH_WORKER_TOKEN;
  const token = assertValidWorkerToken(rawToken);

  const cacheDir = path.resolve(
    flagValues.get('--cache-dir') ?? path.join(os.homedir(), '.cache', 'openpeach-worker'),
  );
  const maxCacheGb = flagValues.has('--max-cache-gb')
    ? parsePositiveNumberFlag('--max-cache-gb', flagValues.get('--max-cache-gb')!)
    : DEFAULT_MAX_CACHE_GB;
  const cacheTtlHours = flagValues.has('--cache-ttl-hours')
    ? parsePositiveNumberFlag('--cache-ttl-hours', flagValues.get('--cache-ttl-hours')!)
    : DEFAULT_CACHE_TTL_HOURS;
  const maxUploadMb = flagValues.has('--max-upload-mb')
    ? parsePositiveNumberFlag('--max-upload-mb', flagValues.get('--max-upload-mb')!)
    : DEFAULT_MAX_UPLOAD_MB;
  const jobTimeoutMs = flagValues.has('--job-timeout-ms')
    ? Math.trunc(parsePositiveNumberFlag('--job-timeout-ms', flagValues.get('--job-timeout-ms')!))
    : DEFAULT_JOB_TIMEOUT_MS;
  const concurrency = flagValues.has('--concurrency')
    ? Math.trunc(parsePositiveNumberFlag('--concurrency', flagValues.get('--concurrency')!))
    : DEFAULT_WORKER_CONCURRENCY;
  const warmDevice = flagValues.get('--warm-device');

  const envAllowedOrigins = (env.OPENPEACH_WORKER_ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
  const allowedOrigins = Array.from(
    normalizeAllowedOrigins([...envAllowedOrigins, ...cliAllowedOrigins]),
  );

  return {
    help: false,
    host,
    port,
    token,
    backendMode,
    allowNpx,
    cacheDir,
    maxCacheGb,
    cacheTtlHours,
    maxUploadMb,
    jobTimeoutMs,
    concurrency,
    warmDevice,
    allowedOrigins,
  };
}

export async function runWorkerCommand(cliArgs: string[]): Promise<void> {
  let rawTokenForRedaction: string | undefined = process.env.OPENPEACH_WORKER_TOKEN;
  try {
    const parsed = parseWorkerArgs(cliArgs);
    if (parsed.help) {
      console.log(WORKER_USAGE);
      return;
    }

    rawTokenForRedaction = parsed.token;
    const running = startWorkerServer({
      host: parsed.host,
      port: parsed.port,
      token: parsed.token,
      backendMode: parsed.backendMode,
      allowNpx: parsed.allowNpx,
      cacheDir: parsed.cacheDir,
      maxCacheGb: parsed.maxCacheGb,
      cacheTtlHours: parsed.cacheTtlHours,
      maxUploadMb: parsed.maxUploadMb,
      jobTimeoutMs: parsed.jobTimeoutMs,
      concurrency: parsed.concurrency,
      warmDevice: parsed.warmDevice,
      allowedOrigins: parsed.allowedOrigins,
    });

    console.log(
      `OpenPeach Native Build Worker listening (${parsed.backendMode}):\n` +
        `  URL:          ${running.url}\n` +
        `  Bind:         ${running.host}:${running.port}\n` +
        `  Cache Dir:    ${running.cacheManager.cacheDir}\n` +
        `  Max Cache:    ${parsed.maxCacheGb} GB (TTL ${parsed.cacheTtlHours}h)\n` +
        `  Max Upload:   ${parsed.maxUploadMb} MB\n` +
        `  Concurrency:  ${parsed.concurrency}\n` +
        `  Auth:         Bearer token configured (${parsed.token.length} chars, [REDACTED])` +
        (parsed.allowedOrigins.length > 0
          ? `\n  CORS Origins: ${parsed.allowedOrigins.join(', ')}`
          : ''),
    );

    if (running.host !== '127.0.0.1' && running.host !== 'localhost' && running.host !== '::1') {
      console.log(
        `  Security:     Bound to non-loopback address (${running.host}); use Tailscale/VPN or TLS reverse proxy.`,
      );
    }

    await new Promise<void>((resolve) => {
      const shutdown = (signal: string): void => {
        console.log(`\nReceived ${signal}, shutting down OpenPeach worker gracefully...`);
        running.stop();
        process.off('SIGINT', onSigint);
        process.off('SIGTERM', onSigterm);
        resolve();
      };
      const onSigint = () => shutdown('SIGINT');
      const onSigterm = () => shutdown('SIGTERM');
      process.on('SIGINT', onSigint);
      process.on('SIGTERM', onSigterm);
    });
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    const safeMsg = redactSecret(rawMsg, rawTokenForRedaction);
    console.error(`Error: ${safeMsg}`);
    process.exit(err instanceof WorkerCommandError ? err.exitCode : 1);
  }
}
