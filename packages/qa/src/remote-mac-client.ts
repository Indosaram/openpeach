/**
 * OpenPeach QA — Remote Mac Transport Client (`RemoteMacVerifyBackend`)
 *
 * Implements `NativeVerifyBackend` over the frozen HTTP + `application/x-ndjson`
 * wire protocol defined in `native-verify-types.ts`:
 *   - `GET  /healthz`                     — health & protocol version check
 *   - `HEAD /v1/cache/:hash`              — workspace content-hash cache probe
 *   - `POST /v1/jobs`                     — JSON fast path (cache hit) or multipart `.tar.gz` (cache miss)
 *   - `GET  /v1/jobs/:id/stream`          — chunked `application/x-ndjson` progress stream
 *   - `GET  /v1/jobs/:id`                 — status polling fallback on premature stream EOF
 *   - `GET  /v1/jobs/:id/artifacts/:name` — path-confined artifact download into `req.outDir`
 *   - `DELETE /v1/jobs/:id`               — cooperative cancellation on AbortSignal / timeout / SIGINT
 *
 * Zero-VM safe: uses only standard `fetch`, `node:fs`, `node:os`, `node:path`,
 * and pure-TS `packFilteredProjectArchive` / `redactSecret`.
 */

import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { packFilteredProjectArchive } from './archive';
import {
  type NativePlatform,
  type NativeVerifyBackend,
  type NativeVerifyProgressEvent,
  type NativeVerifyReport,
  type NativeVerifyRequest,
  type RemoteJobCreateJsonBody,
  type RemoteJobCreateResponse,
  type RemoteJobStatusResponse,
} from './native-verify-types';
import { redactSecret } from './pr-comment';

export const REMOTE_PROTOCOL_VERSION = 1 as const;
export const DEFAULT_REMOTE_TIMEOUT_MS = 600_000;
export const DEFAULT_HEALTH_TIMEOUT_MS = 5_000;
export const DEFAULT_POLL_INTERVAL_MS = 500;
const CANCEL_REQUEST_TIMEOUT_MS = 5_000;
const MAX_ERROR_SNIPPET_CHARS = 512;
const MAX_NDJSON_LINE_BYTES = 16 * 1024 * 1024; // 16 MB

export type RemoteMacClientErrorCode =
  | 'AUTH_FAILED'
  | 'PAYLOAD_TOO_LARGE'
  | 'BAD_REQUEST'
  | 'HTTP_ERROR'
  | 'STREAM_ERROR'
  | 'STREAM_TRUNCATED'
  | 'ABORTED'
  | 'TIMEOUT'
  | 'ARTIFACT_SECURITY'
  | 'NETWORK_ERROR'
  | 'INVALID_RESPONSE';

export class RemoteMacClientError extends Error {
  readonly code: RemoteMacClientErrorCode;
  readonly statusCode?: number;

  constructor(
    code: RemoteMacClientErrorCode,
    message: string,
    opts?: { statusCode?: number; cause?: unknown },
  ) {
    super(message, opts?.cause !== undefined ? { cause: opts.cause } : undefined);
    this.name = 'RemoteMacClientError';
    this.code = code;
    this.statusCode = opts?.statusCode;
  }
}

export interface RemoteMacVerifyBackendOptions {
  remoteUrl: string;
  token: string;
  platform?: NativePlatform;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  healthTimeoutMs?: number;
  pollIntervalMs?: number;
  redactSecrets?: readonly string[];
  signal?: AbortSignal;
  registerSigint?: boolean;
}

export type RemoteNativeVerifyRequest = NativeVerifyRequest & {
  signal?: AbortSignal;
};

interface HealthResponseBody {
  ok?: unknown;
  platform?: unknown;
  version?: unknown;
  error?: unknown;
}

interface RemoteStreamOutcome {
  report: NativeVerifyReport | null;
  deferredEvents: NativeVerifyProgressEvent[];
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Converts an optional workspace path (`oprecPath` or `baselineDir`) into a
 * POSIX workspace-relative subpath when it resolves inside `projectDir`.
 * Escaping or traversal paths are left untouched so the remote worker's
 * confinement check rejects them cleanly with HTTP 400.
 */
export function toRemoteWorkspaceSubpath(projectDir: string, rawPath: string): string {
  const resolvedProjectDir = path.resolve(projectDir);
  const resolvedTarget = path.resolve(resolvedProjectDir, rawPath);
  const rel = path.relative(resolvedProjectDir, resolvedTarget).replaceAll('\\', '/');
  if (rel !== '..' && !rel.startsWith('../') && !path.isAbsolute(rel)) {
    return rel || '.';
  }
  try {
    const realProjectDir = realpathSync(resolvedProjectDir);
    const realTarget = realpathSync(resolvedTarget);
    const realRel = path.relative(realProjectDir, realTarget).replaceAll('\\', '/');
    if (realRel !== '..' && !realRel.startsWith('../') && !path.isAbsolute(realRel)) {
      return realRel || '.';
    }
  } catch {
    // Non-existent path; preserve rawPath so worker confinement validates/rejects it.
  }
  return rawPath.replaceAll('\\', '/');
}

/**
 * Validates that a remote artifact name is a strictly safe single-segment
 * basename so a malicious or buggy worker can never write files outside `outDir`.
 */
export function validateSafeArtifactFilename(rawName: string): string {
  if (typeof rawName !== 'string' || rawName.length === 0) {
    throw new RemoteMacClientError(
      'ARTIFACT_SECURITY',
      'Unsafe remote artifact filename: empty name',
    );
  }

  if (rawName === '.' || rawName === '..') {
    throw new RemoteMacClientError(
      'ARTIFACT_SECURITY',
      `Unsafe remote artifact filename: "${rawName}"`,
    );
  }

  if (
    rawName.includes('\0') ||
    rawName.includes('/') ||
    rawName.includes('\\') ||
    rawName.includes('..') ||
    /^[A-Za-z]:/.test(rawName) ||
    /[\x00-\x1f\x7f]/.test(rawName)
  ) {
    throw new RemoteMacClientError(
      'ARTIFACT_SECURITY',
      `Unsafe remote artifact filename (path traversal or forbidden characters): "${rawName}"`,
    );
  }

  if (path.basename(rawName) !== rawName) {
    throw new RemoteMacClientError(
      'ARTIFACT_SECURITY',
      `Unsafe remote artifact filename (not a plain basename): "${rawName}"`,
    );
  }

  return rawName;
}

function normalizeRemoteUrl(rawUrl: string): string {
  if (typeof rawUrl !== 'string' || rawUrl.trim().length === 0) {
    throw new Error('RemoteMacVerifyBackend requires a non-empty remoteUrl');
  }
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error(`Invalid remoteUrl: "${rawUrl}"`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(
      `Unsupported remoteUrl protocol "${parsed.protocol}": expected http: or https:`,
    );
  }
  return parsed.toString().replace(/\/+$/, '');
}

function sleepAbortable(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) {
    return Promise.reject(new Error('Aborted'));
  }
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error('Aborted'));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

async function readBoundedErrorSnippet(res: Response): Promise<string> {
  try {
    const text = await res.text();
    const trimmed = text.trim();
    if (!trimmed) return '';
    try {
      const parsed = JSON.parse(trimmed);
      if (isPlainObject(parsed) && typeof parsed.error === 'string' && parsed.error.trim()) {
        return parsed.error.trim().slice(0, MAX_ERROR_SNIPPET_CHARS);
      }
      if (isPlainObject(parsed) && typeof parsed.message === 'string' && parsed.message.trim()) {
        return parsed.message.trim().slice(0, MAX_ERROR_SNIPPET_CHARS);
      }
    } catch {
      // Plain text error body
    }
    return trimmed.slice(0, MAX_ERROR_SNIPPET_CHARS);
  } catch {
    return '';
  }
}

export class RemoteMacVerifyBackend implements NativeVerifyBackend {
  readonly platform: NativePlatform;
  readonly remoteUrl: string;

  private readonly token: string;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly healthTimeoutMs: number;
  private readonly pollIntervalMs: number;
  private readonly secretsToRedact: readonly string[];
  private readonly defaultSignal?: AbortSignal;
  private readonly registerSigint: boolean;

  constructor(options: RemoteMacVerifyBackendOptions) {
    this.remoteUrl = normalizeRemoteUrl(options.remoteUrl);

    if (typeof options.token !== 'string' || options.token.trim().length === 0) {
      throw new Error('RemoteMacVerifyBackend requires a non-empty authentication token');
    }
    this.token = options.token;

    this.platform = options.platform ?? 'ios';
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;

    const timeoutMs = options.timeoutMs ?? DEFAULT_REMOTE_TIMEOUT_MS;
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
      throw new Error(`Invalid timeoutMs: ${timeoutMs}`);
    }
    this.timeoutMs = timeoutMs;

    const healthTimeoutMs = options.healthTimeoutMs ?? DEFAULT_HEALTH_TIMEOUT_MS;
    if (!Number.isFinite(healthTimeoutMs) || healthTimeoutMs <= 0) {
      throw new Error(`Invalid healthTimeoutMs: ${healthTimeoutMs}`);
    }
    this.healthTimeoutMs = healthTimeoutMs;

    const pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
    if (!Number.isFinite(pollIntervalMs) || pollIntervalMs <= 0) {
      throw new Error(`Invalid pollIntervalMs: ${pollIntervalMs}`);
    }
    this.pollIntervalMs = pollIntervalMs;

    const secretSet = new Set<string>();
    secretSet.add(this.token);
    const encodedToken = encodeURIComponent(this.token);
    if (encodedToken !== this.token) {
      secretSet.add(encodedToken);
    }
    if (options.redactSecrets) {
      for (const secret of options.redactSecrets) {
        if (typeof secret === 'string' && secret.length > 0) {
          secretSet.add(secret);
        }
      }
    }
    // Redact longest secrets first to prevent partial-substring leaks
    this.secretsToRedact = Array.from(secretSet).sort((a, b) => b.length - a.length);
    this.defaultSignal = options.signal;
    this.registerSigint = options.registerSigint ?? true;
  }

  private redact(text: string): string {
    let out = text;
    for (const secret of this.secretsToRedact) {
      out = redactSecret(out, secret);
    }
    return out;
  }

  private authHeaders(extra?: Record<string, string>): Record<string, string> {
    return {
      Authorization: `Bearer ${this.token}`,
      ...extra,
    };
  }

  private errorMessageFromUnknown(err: unknown): string {
    if (err instanceof Error) {
      return this.redact(err.message);
    }
    return this.redact(String(err));
  }

  /**
   * Probes `GET <remoteUrl>/healthz` with Bearer authentication and a short
   * timeout. Never throws; returns `{ ok: false, reason }` with secrets
   * redacted on network errors, 401/403 auth errors, or protocol mismatches.
   */
  async isAvailable(): Promise<{ ok: boolean; reason?: string }> {
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, this.healthTimeoutMs);

    const onDefaultAbort = () => controller.abort();
    if (this.defaultSignal) {
      if (this.defaultSignal.aborted) {
        clearTimeout(timer);
        return { ok: false, reason: 'Health check aborted' };
      }
      this.defaultSignal.addEventListener('abort', onDefaultAbort, { once: true });
    }

    try {
      const res = await this.fetchImpl(`${this.remoteUrl}/healthz`, {
        method: 'GET',
        headers: this.authHeaders({ Accept: 'application/json' }),
        signal: controller.signal,
      });

      if (res.status === 401 || res.status === 403) {
        const snippet = await readBoundedErrorSnippet(res);
        return {
          ok: false,
          reason: this.redact(
            `Remote worker authentication failed (HTTP ${res.status})${snippet ? `: ${snippet}` : ''}`,
          ),
        };
      }

      if (!res.ok) {
        const snippet = await readBoundedErrorSnippet(res);
        return {
          ok: false,
          reason: this.redact(
            `Remote worker health check failed (HTTP ${res.status})${snippet ? `: ${snippet}` : ''}`,
          ),
        };
      }

      let body: HealthResponseBody;
      try {
        const parsed = await res.json();
        if (!isPlainObject(parsed)) {
          return {
            ok: false,
            reason: 'Remote worker health check returned invalid JSON object',
          };
        }
        body = parsed;
      } catch (parseErr) {
        return {
          ok: false,
          reason: this.redact(
            `Remote worker health check returned malformed JSON: ${this.errorMessageFromUnknown(parseErr)}`,
          ),
        };
      }

      if (body.ok !== true) {
        const errDetail = typeof body.error === 'string' ? `: ${body.error}` : '';
        return {
          ok: false,
          reason: this.redact(`Remote worker reported unhealthy status${errDetail}`),
        };
      }

      if (body.version !== undefined && body.version !== REMOTE_PROTOCOL_VERSION) {
        return {
          ok: false,
          reason: this.redact(
            `Remote worker protocol version mismatch: expected v${REMOTE_PROTOCOL_VERSION}, got ${String(body.version)}`,
          ),
        };
      }

      return { ok: true };
    } catch (err) {
      if (timedOut) {
        return {
          ok: false,
          reason: this.redact(
            `Remote worker health check timed out after ${this.healthTimeoutMs}ms`,
          ),
        };
      }
      return {
        ok: false,
        reason: this.redact(
          `Remote worker unreachable at ${this.remoteUrl}: ${this.errorMessageFromUnknown(err)}`,
        ),
      };
    } finally {
      clearTimeout(timer);
      if (this.defaultSignal) {
        this.defaultSignal.removeEventListener('abort', onDefaultAbort);
      }
    }
  }

  private async sendBestEffortCancel(jobId: string): Promise<void> {
    const cancelController = new AbortController();
    const timer = setTimeout(() => cancelController.abort(), CANCEL_REQUEST_TIMEOUT_MS);
    try {
      await this.fetchImpl(
        `${this.remoteUrl}/v1/jobs/${encodeURIComponent(jobId)}`,
        {
          method: 'DELETE',
          headers: this.authHeaders(),
          signal: cancelController.signal,
        },
      );
    } catch {
      // Best-effort cancellation; do not mask original abort/timeout error.
    } finally {
      clearTimeout(timer);
    }
  }

  private async consumeNdjsonStream(
    res: Response,
    onProgress?: (evt: NativeVerifyProgressEvent) => void,
  ): Promise<RemoteStreamOutcome> {
    // 'artifact' and 'complete' frames name files that exist only on the worker until
    // downloadArtifacts() copies them into req.outDir, so verify() re-emits them afterwards.
    const deferredEvents: NativeVerifyProgressEvent[] = [];
    if (!res.body) {
      return { report: null, deferredEvents };
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';
    let terminalReport: NativeVerifyReport | null = null;

    const processLine = (rawLine: string): boolean => {
      const trimmed = rawLine.replace(/\r$/, '').trim();
      if (trimmed.length === 0) {
        return false;
      }

      let parsed: unknown;
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        // Ignore malformed JSON lines cleanly so a single corrupt frame does not
        // break an active stream; if no terminal frame arrives, EOF handling catches it.
        return false;
      }

      if (!isPlainObject(parsed) || typeof parsed.type !== 'string') {
        return false;
      }

      const evt = parsed as unknown as NativeVerifyProgressEvent;
      if (typeof evt.message === 'string') {
        evt.message = this.redact(evt.message);
      }

      if (evt.type === 'artifact' || evt.type === 'complete') {
        deferredEvents.push(evt);
      } else {
        onProgress?.(evt);
      }

      if (evt.type === 'error') {
        throw new RemoteMacClientError(
          'STREAM_ERROR',
          this.redact(evt.message || 'Remote verification failed'),
        );
      }

      if (evt.type === 'complete' && evt.report) {
        terminalReport = evt.report;
        return true;
      }

      return false;
    };

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) {
          break;
        }

        buffer += decoder.decode(value, { stream: true });
        if (buffer.length > MAX_NDJSON_LINE_BYTES) {
          throw new RemoteMacClientError(
            'STREAM_ERROR',
            `NDJSON stream line buffer exceeded maximum limit (${MAX_NDJSON_LINE_BYTES} bytes)`,
          );
        }

        let newlineIdx = buffer.indexOf('\n');
        while (newlineIdx !== -1) {
          const line = buffer.slice(0, newlineIdx);
          buffer = buffer.slice(newlineIdx + 1);
          if (processLine(line)) {
            await reader.cancel().catch(() => {});
            return { report: terminalReport, deferredEvents };
          }
          newlineIdx = buffer.indexOf('\n');
        }
      }

      // Flush decoder and handle any final line without a trailing newline
      buffer += decoder.decode();
      if (buffer.length > MAX_NDJSON_LINE_BYTES) {
        throw new RemoteMacClientError(
          'STREAM_ERROR',
          `NDJSON stream line buffer exceeded maximum limit (${MAX_NDJSON_LINE_BYTES} bytes)`,
        );
      }
      if (buffer.length > 0) {
        processLine(buffer);
      }

      return { report: terminalReport, deferredEvents };
    } catch (err) {
      await reader.cancel().catch(() => {});
      throw err;
    } finally {
      reader.releaseLock();
    }
  }

  private async pollJobUntilTerminal(
    jobId: string,
    signal: AbortSignal,
  ): Promise<NativeVerifyReport> {
    const statusUrl = `${this.remoteUrl}/v1/jobs/${encodeURIComponent(jobId)}`;

    while (!signal.aborted) {
      const res = await this.fetchImpl(statusUrl, {
        method: 'GET',
        headers: this.authHeaders({ Accept: 'application/json' }),
        signal,
      });

      if (res.status === 401 || res.status === 403) {
        const snippet = await readBoundedErrorSnippet(res);
        throw new RemoteMacClientError(
          'AUTH_FAILED',
          this.redact(
            `Remote worker authentication failed while polling job (HTTP ${res.status})${snippet ? `: ${snippet}` : ''}`,
          ),
          { statusCode: res.status },
        );
      }

      if (!res.ok) {
        const snippet = await readBoundedErrorSnippet(res);
        throw new RemoteMacClientError(
          'STREAM_TRUNCATED',
          this.redact(
            `Remote verification stream ended without a terminal frame and status poll failed (HTTP ${res.status})${snippet ? `: ${snippet}` : ''}`,
          ),
          { statusCode: res.status },
        );
      }

      let body: RemoteJobStatusResponse;
      try {
        const parsed = await res.json();
        if (!isPlainObject(parsed) || typeof parsed.status !== 'string') {
          throw new Error('Malformed job status response');
        }
        body = parsed as unknown as RemoteJobStatusResponse;
      } catch (err) {
        throw new RemoteMacClientError(
          'INVALID_RESPONSE',
          this.redact(
            `Invalid job status JSON from remote worker: ${this.errorMessageFromUnknown(err)}`,
          ),
        );
      }

      if (body.status === 'completed') {
        if (!body.report) {
          throw new RemoteMacClientError(
            'INVALID_RESPONSE',
            'Remote verification job completed without a report payload',
          );
        }
        return body.report;
      }

      if (body.status === 'failed') {
        throw new RemoteMacClientError(
          'STREAM_ERROR',
          this.redact(body.error || 'Remote verification job failed'),
        );
      }

      if (body.status === 'cancelled') {
        throw new RemoteMacClientError(
          'ABORTED',
          'Remote verification job was cancelled on the worker',
        );
      }

      if (body.status === 'queued' || body.status === 'running') {
        await sleepAbortable(this.pollIntervalMs, signal);
        continue;
      }

      throw new RemoteMacClientError(
        'STREAM_TRUNCATED',
        this.redact(`Unexpected remote job status: ${String(body.status)}`),
      );
    }

    throw new RemoteMacClientError('ABORTED', 'Remote verification aborted while polling job status');
  }

  private async downloadArtifacts(
    jobId: string,
    report: NativeVerifyReport,
    outDir: string,
    signal: AbortSignal,
  ): Promise<Record<string, string>> {
    const entries = Object.entries(report.artifacts ?? {});
    if (entries.length === 0) {
      return {};
    }

    // Validate ALL artifact names before creating directories or downloading anything
    const validatedNames = entries.map(([artifactName]) =>
      validateSafeArtifactFilename(artifactName),
    );

    const resolvedOutDir = path.resolve(outDir);
    mkdirSync(resolvedOutDir, { recursive: true });
    const realOutDir = realpathSync(resolvedOutDir);

    const localArtifacts: Record<string, string> = {};

    for (const safeName of validatedNames) {
      const targetPath = path.resolve(realOutDir, safeName);
      const rel = path.relative(realOutDir, targetPath);
      const parentRel = path.relative(realOutDir, path.dirname(targetPath));
      if (
        !rel ||
        rel === '..' ||
        rel.startsWith('..' + path.sep) ||
        path.isAbsolute(rel) ||
        parentRel !== ''
      ) {
        throw new RemoteMacClientError(
          'ARTIFACT_SECURITY',
          `Remote artifact "${safeName}" escapes output directory`,
        );
      }

      const artifactUrl = `${this.remoteUrl}/v1/jobs/${encodeURIComponent(jobId)}/artifacts/${encodeURIComponent(safeName)}`;
      const res = await this.fetchImpl(artifactUrl, {
        method: 'GET',
        headers: this.authHeaders(),
        signal,
      });

      if (res.status === 401 || res.status === 403) {
        const snippet = await readBoundedErrorSnippet(res);
        throw new RemoteMacClientError(
          'AUTH_FAILED',
          this.redact(
            `Authentication failed downloading artifact "${safeName}" (HTTP ${res.status})${snippet ? `: ${snippet}` : ''}`,
          ),
          { statusCode: res.status },
        );
      }

      if (!res.ok) {
        const snippet = await readBoundedErrorSnippet(res);
        throw new RemoteMacClientError(
          'HTTP_ERROR',
          this.redact(
            `Failed to download remote artifact "${safeName}" (HTTP ${res.status})${snippet ? `: ${snippet}` : ''}`,
          ),
          { statusCode: res.status },
        );
      }

      const bytes = new Uint8Array(await res.arrayBuffer());
      try {
        const existingStat = lstatSync(targetPath);
        if (existingStat.isSymbolicLink()) {
          throw new RemoteMacClientError(
            'ARTIFACT_SECURITY',
            `Refusing to overwrite existing symlink at artifact path "${safeName}"`,
          );
        }
        if (!existingStat.isFile()) {
          throw new RemoteMacClientError(
            'ARTIFACT_SECURITY',
            `Refusing to overwrite existing non-regular file at artifact path "${safeName}"`,
          );
        }
      } catch (statErr) {
        if (statErr instanceof RemoteMacClientError) throw statErr;
        if ((statErr as NodeJS.ErrnoException | null)?.code !== 'ENOENT') {
          throw statErr;
        }
      }
      writeFileSync(targetPath, bytes);
      localArtifacts[safeName] = targetPath;
    }

    return localArtifacts;
  }

  /**
   * Executes native verification on the remote Mac worker:
   *  1. Packs a deterministic filtered USTAR `.tar.gz` archive + SHA-256 `contentHash`
   *  2. Probes `HEAD /v1/cache/:hash` (skipping tarball upload on `200`)
   *  3. Submits `POST /v1/jobs` (`application/json` on hit, `multipart/form-data` on miss)
   *  4. Streams `GET /v1/jobs/:id/stream` (`application/x-ndjson`), falling back to `GET /v1/jobs/:id`
   *  5. Downloads all reported artifacts safely into `req.outDir`
   *  6. Cancels via `DELETE /v1/jobs/:id` on abort, timeout, or `SIGINT`
   */
  async verify(
    req: RemoteNativeVerifyRequest,
    onProgress?: (evt: NativeVerifyProgressEvent) => void,
  ): Promise<NativeVerifyReport> {
    const effectiveTimeoutMs = req.timeoutMs ?? this.timeoutMs;
    if (!Number.isFinite(effectiveTimeoutMs) || effectiveTimeoutMs <= 0) {
      throw new RemoteMacClientError(
        'BAD_REQUEST',
        `Invalid verification timeoutMs: ${effectiveTimeoutMs}`,
      );
    }

    const jobAbort = new AbortController();
    let abortReason: 'timeout' | 'signal' | 'sigint' | null = null;
    let activeJobId: string | null = null;
    let cancelPromise: Promise<void> | null = null;
    let tmpDir: string | null = null;

    const triggerCancelIfActive = () => {
      if (activeJobId && !cancelPromise) {
        cancelPromise = this.sendBestEffortCancel(activeJobId);
      }
    };

    const timeoutHandle = setTimeout(() => {
      if (!jobAbort.signal.aborted) {
        abortReason = 'timeout';
        jobAbort.abort();
        triggerCancelIfActive();
      }
    }, effectiveTimeoutMs);

    const externalSignals: AbortSignal[] = [];
    if (req.signal) externalSignals.push(req.signal);
    if (this.defaultSignal && this.defaultSignal !== req.signal) {
      externalSignals.push(this.defaultSignal);
    }

    const onExternalAbort = () => {
      if (!jobAbort.signal.aborted) {
        abortReason = 'signal';
        jobAbort.abort();
        triggerCancelIfActive();
      }
    };

    for (const sig of externalSignals) {
      if (sig.aborted) {
        onExternalAbort();
        break;
      }
      sig.addEventListener('abort', onExternalAbort, { once: true });
    }

    const onSigint = () => {
      if (!jobAbort.signal.aborted) {
        abortReason = 'sigint';
        jobAbort.abort();
        triggerCancelIfActive();
      }
    };

    if (this.registerSigint) {
      process.once('SIGINT', onSigint);
    }

    const throwIfAborted = () => {
      if (!jobAbort.signal.aborted) return;
      if (abortReason === 'timeout') {
        throw new RemoteMacClientError(
          'TIMEOUT',
          `Remote verification timed out after ${effectiveTimeoutMs}ms`,
        );
      }
      throw new RemoteMacClientError(
        'ABORTED',
        abortReason === 'sigint'
          ? 'Remote verification cancelled by SIGINT'
          : 'Remote verification cancelled by AbortSignal',
      );
    };

    try {
      throwIfAborted();

      // 1. Pack deterministic filtered workspace archive & compute contentHash
      tmpDir = mkdtempSync(path.join(os.tmpdir(), 'openpeach-remote-mac-'));
      const tmpTarGz = path.join(tmpDir, 'workspace.tar.gz');
      const packed = await packFilteredProjectArchive(req.projectDir, tmpTarGz);

      throwIfAborted();

      onProgress?.({
        type: 'phase',
        phase: 'upload',
        message: `Prepared workspace archive (${packed.fileCount} files, ${packed.compressedBytes} bytes, hash ${packed.contentHash.slice(0, 12)})`,
        timestampMs: Date.now(),
      });

      // 2. Probe remote workspace cache via HEAD /v1/cache/:hash
      const cacheUrl = `${this.remoteUrl}/v1/cache/${encodeURIComponent(packed.contentHash)}`;
      const headRes = await this.fetchImpl(cacheUrl, {
        method: 'HEAD',
        headers: this.authHeaders(),
        signal: jobAbort.signal,
      });

      if (headRes.status === 401 || headRes.status === 403) {
        const snippet = await readBoundedErrorSnippet(headRes);
        throw new RemoteMacClientError(
          'AUTH_FAILED',
          this.redact(
            `Remote worker authentication failed during cache probe (HTTP ${headRes.status})${snippet ? `: ${snippet}` : ''}`,
          ),
          { statusCode: headRes.status },
        );
      }

      let cacheHit: boolean;
      if (headRes.status === 200) {
        cacheHit = true;
      } else if (headRes.status === 404) {
        cacheHit = false;
      } else {
        const snippet = await readBoundedErrorSnippet(headRes);
        throw new RemoteMacClientError(
          'HTTP_ERROR',
          this.redact(
            `Unexpected status during remote cache probe (HTTP ${headRes.status})${snippet ? `: ${snippet}` : ''}`,
          ),
          { statusCode: headRes.status },
        );
      }

      throwIfAborted();

      // 3. Submit job via POST /v1/jobs (JSON on cache hit, multipart on cache miss)
      const remoteOprecPath =
        req.oprecPath !== undefined
          ? toRemoteWorkspaceSubpath(req.projectDir, req.oprecPath)
          : undefined;
      const remoteBaselineDir =
        req.baselineDir !== undefined
          ? toRemoteWorkspaceSubpath(req.projectDir, req.baselineDir)
          : undefined;

      const cleanRequest: Omit<NativeVerifyRequest, 'projectDir' | 'outDir'> = {
        platform: req.platform,
        profile: req.profile,
        ...(req.scheme !== undefined ? { scheme: req.scheme } : {}),
        ...(req.device !== undefined ? { device: req.device } : {}),
        ...(remoteOprecPath !== undefined ? { oprecPath: remoteOprecPath } : {}),
        ...(req.replaySpeed !== undefined ? { replaySpeed: req.replaySpeed } : {}),
        ...(remoteBaselineDir !== undefined ? { baselineDir: remoteBaselineDir } : {}),
        ...(req.xctraceTemplate !== undefined ? { xctraceTemplate: req.xctraceTemplate } : {}),
        ...(req.profileDurationSec !== undefined
          ? { profileDurationSec: req.profileDurationSec }
          : {}),
        ...(req.budgets !== undefined ? { budgets: req.budgets } : {}),
        ...(req.osEvents !== undefined ? { osEvents: req.osEvents } : {}),
        ...(req.timeoutMs !== undefined ? { timeoutMs: req.timeoutMs } : {}),
      };

      const clientJobId = `job_${Date.now().toString(36)}_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
      activeJobId = clientJobId;

      const metadata: RemoteJobCreateJsonBody = {
        jobId: clientJobId,
        contentHash: packed.contentHash,
        request: cleanRequest,
      };

      const uploadMultipartJob = async (progressMessage: string): Promise<Response> => {
        onProgress?.({
          type: 'phase',
          phase: 'upload',
          message: progressMessage,
          timestampMs: Date.now(),
        });

        const rawBuf = readFileSync(packed.archivePath);
        const arrayBuf = rawBuf.buffer.slice(
          rawBuf.byteOffset,
          rawBuf.byteOffset + rawBuf.byteLength,
        ) as ArrayBuffer;
        const formData = new FormData();
        formData.append('metadata', JSON.stringify(metadata));
        formData.append(
          'archive',
          new Blob([arrayBuf], { type: 'application/gzip' }),
          'workspace.tar.gz',
        );

        return this.fetchImpl(`${this.remoteUrl}/v1/jobs`, {
          method: 'POST',
          headers: this.authHeaders({ Accept: 'application/json' }),
          body: formData,
          signal: jobAbort.signal,
        });
      };

      let submitRes: Response;
      if (cacheHit) {
        onProgress?.({
          type: 'phase',
          phase: 'upload',
          message: `Remote workspace cache hit (${packed.contentHash.slice(0, 12)}); skipping archive upload`,
          timestampMs: Date.now(),
        });

        submitRes = await this.fetchImpl(`${this.remoteUrl}/v1/jobs`, {
          method: 'POST',
          headers: this.authHeaders({
            'Content-Type': 'application/json',
            Accept: 'application/json',
          }),
          body: JSON.stringify(metadata),
          signal: jobAbort.signal,
        });

        // Handle TOCTOU race where cache was evicted between HEAD 200 and POST /v1/jobs
        if (submitRes.status === 404) {
          throwIfAborted();
          submitRes = await uploadMultipartJob(
            `Remote workspace cache evicted before job creation; uploading ${packed.compressedBytes} bytes`,
          );
        }
      } else {
        submitRes = await uploadMultipartJob(
          `Remote workspace cache miss; uploading ${packed.compressedBytes} bytes`,
        );
      }

      if (submitRes.status === 401 || submitRes.status === 403) {
        const snippet = await readBoundedErrorSnippet(submitRes);
        throw new RemoteMacClientError(
          'AUTH_FAILED',
          this.redact(
            `Remote worker authentication failed submitting job (HTTP ${submitRes.status})${snippet ? `: ${snippet}` : ''}`,
          ),
          { statusCode: submitRes.status },
        );
      }

      if (submitRes.status === 413) {
        const snippet = await readBoundedErrorSnippet(submitRes);
        throw new RemoteMacClientError(
          'PAYLOAD_TOO_LARGE',
          this.redact(
            `Workspace archive exceeds remote worker upload limit (HTTP 413)${snippet ? `: ${snippet}` : ''}`,
          ),
          { statusCode: 413 },
        );
      }

      if (submitRes.status === 400) {
        const snippet = await readBoundedErrorSnippet(submitRes);
        throw new RemoteMacClientError(
          'BAD_REQUEST',
          this.redact(
            `Remote worker rejected verification job (HTTP 400)${snippet ? `: ${snippet}` : ''}`,
          ),
          { statusCode: 400 },
        );
      }

      if (!submitRes.ok) {
        const snippet = await readBoundedErrorSnippet(submitRes);
        throw new RemoteMacClientError(
          'HTTP_ERROR',
          this.redact(
            `Remote worker failed to create job (HTTP ${submitRes.status})${snippet ? `: ${snippet}` : ''}`,
          ),
          { statusCode: submitRes.status },
        );
      }

      let created: RemoteJobCreateResponse;
      try {
        const parsed = await submitRes.json();
        if (!isPlainObject(parsed) || typeof parsed.jobId !== 'string' || !parsed.jobId.trim()) {
          throw new Error('Missing jobId in response');
        }
        created = parsed as unknown as RemoteJobCreateResponse;
      } catch (err) {
        throw new RemoteMacClientError(
          'INVALID_RESPONSE',
          this.redact(
            `Invalid job creation JSON from remote worker: ${this.errorMessageFromUnknown(err)}`,
          ),
        );
      }

      if (created.jobId !== activeJobId) {
        activeJobId = created.jobId;
        cancelPromise = null;
      }
      throwIfAborted();

      // 4. Stream NDJSON progress via GET /v1/jobs/:id/stream
      const streamUrl = `${this.remoteUrl}/v1/jobs/${encodeURIComponent(activeJobId)}/stream`;
      const streamRes = await this.fetchImpl(streamUrl, {
        method: 'GET',
        headers: this.authHeaders({ Accept: 'application/x-ndjson' }),
        signal: jobAbort.signal,
      });

      if (streamRes.status === 401 || streamRes.status === 403) {
        const snippet = await readBoundedErrorSnippet(streamRes);
        throw new RemoteMacClientError(
          'AUTH_FAILED',
          this.redact(
            `Remote worker authentication failed opening progress stream (HTTP ${streamRes.status})${snippet ? `: ${snippet}` : ''}`,
          ),
          { statusCode: streamRes.status },
        );
      }

      if (!streamRes.ok) {
        const snippet = await readBoundedErrorSnippet(streamRes);
        throw new RemoteMacClientError(
          'HTTP_ERROR',
          this.redact(
            `Failed to open remote verification stream (HTTP ${streamRes.status})${snippet ? `: ${snippet}` : ''}`,
          ),
          { statusCode: streamRes.status },
        );
      }

      const streamOutcome = await this.consumeNdjsonStream(streamRes, onProgress);
      let report = streamOutcome.report;

      // Fallback to polling GET /v1/jobs/:id if stream closed prematurely
      if (!report) {
        throwIfAborted();
        report = await this.pollJobUntilTerminal(activeJobId, jobAbort.signal);
      }

      throwIfAborted();

      // 5. Download remote artifacts safely into req.outDir
      const localArtifacts = await this.downloadArtifacts(
        activeJobId,
        report,
        req.outDir,
        jobAbort.signal,
      );

      const finalReport: NativeVerifyReport = {
        ...report,
        executionMode: 'remote',
        artifacts: localArtifacts,
        ...(report.performance
          ? {
              performance: {
                ...report.performance,
                metrics: {
                  ...report.performance.metrics,
                  ...(localArtifacts['profile.trace']
                    ? { tracePath: localArtifacts['profile.trace'] }
                    : {}),
                },
              },
            }
          : {}),
      };

      for (const evt of streamOutcome.deferredEvents) {
        if (evt.type === 'complete') {
          onProgress?.({ ...evt, report: finalReport });
        } else if (evt.artifactName !== undefined && evt.artifactName in localArtifacts) {
          onProgress?.(evt);
        }
      }

      // Job finished cleanly; clear activeJobId so no late DELETE is sent
      activeJobId = null;
      return finalReport;
    } catch (err) {
      if (jobAbort.signal.aborted) {
        triggerCancelIfActive();
        if (cancelPromise) {
          await cancelPromise;
        }
        if (err instanceof RemoteMacClientError && (err.code === 'ABORTED' || err.code === 'TIMEOUT')) {
          throw err;
        }
        if (abortReason === 'timeout') {
          throw new RemoteMacClientError(
            'TIMEOUT',
            `Remote verification timed out after ${effectiveTimeoutMs}ms`,
          );
        }
        throw new RemoteMacClientError(
          'ABORTED',
          abortReason === 'sigint'
            ? 'Remote verification cancelled by SIGINT'
            : 'Remote verification cancelled by AbortSignal',
        );
      }

      if (err instanceof RemoteMacClientError) {
        // Ensure message is always redacted
        const redactedMsg = this.redact(err.message);
        if (redactedMsg !== err.message) {
          throw new RemoteMacClientError(err.code, redactedMsg, {
            statusCode: err.statusCode,
          });
        }
        throw err;
      }

      throw new RemoteMacClientError(
        'NETWORK_ERROR',
        this.redact(`Remote verification failed: ${this.errorMessageFromUnknown(err)}`),
      );
    } finally {
      clearTimeout(timeoutHandle);
      for (const sig of externalSignals) {
        sig.removeEventListener('abort', onExternalAbort);
      }
      if (this.registerSigint) {
        process.off('SIGINT', onSigint);
      }
      if (tmpDir) {
        try {
          rmSync(tmpDir, { recursive: true, force: true });
        } catch {
          // Best-effort temp cleanup
        }
      }
    }
  }
}
