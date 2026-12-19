/**
 * @openpeach/cli — Localhost Daemon Security Utilities
 *
 * Enforces strict localhost-only binding, DNS-rebinding Host header validation,
 * Private Network Access (PNA) + Origin allowlist CORS evaluation, scoped
 * HTTP/WS constant-time token verification (SHA-256 + timingSafeEqual),
 * secret redaction, and atomic 0o600 pairing-state persistence.
 */

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { redactSecret } from '../../../qa/src/pr-comment.ts';
import {
  DAEMON_PROTOCOL_VERSION,
  MIN_DAEMON_TOKEN_LENGTH,
  WS_TOKEN_SUBPROTOCOL_PREFIX,
  type DaemonStateFile,
} from './protocol.ts';

// ---------------------------------------------------------------------------
// Loopback & DNS-Rebinding Defense
// ---------------------------------------------------------------------------

const LOOPBACK_HOSTS = new Set(['127.0.0.1', '::1', 'localhost']);

/**
 * Returns true strictly for loopback bind hosts (`127.0.0.1`, `::1`, `localhost`).
 */
export function isLoopbackHost(host: string): boolean {
  const normalized = host.trim().toLowerCase();
  return LOOPBACK_HOSTS.has(normalized);
}

/**
 * Validates the HTTP `Host` header against `127.0.0.1:<port>` or `localhost:<port>`
 * to prevent DNS-rebinding attacks against the localhost daemon.
 */
export function isAllowedLoopbackHostHeader(
  hostHeader: string | null,
  daemonPort: number,
): boolean {
  if (!hostHeader) {
    return false;
  }
  if (!Number.isInteger(daemonPort) || daemonPort < 1 || daemonPort > 65535) {
    return false;
  }
  const normalized = hostHeader.trim().toLowerCase();
  return (
    normalized === `127.0.0.1:${daemonPort}` ||
    normalized === `localhost:${daemonPort}`
  );
}

// ---------------------------------------------------------------------------
// Constant-Time Token Auth (HTTP Bearer-Only & Scoped WS Upgrade)
// ---------------------------------------------------------------------------

/**
 * Constant-time token comparison via SHA-256 digests so mismatched lengths
 * never throw RangeError or leak token length via timing side channels.
 */
export function constantTimeTokenEquals(provided: string, expected: string): boolean {
  if (!provided || !expected) {
    return false;
  }
  const providedDigest = createHash('sha256').update(provided, 'utf8').digest();
  const expectedDigest = createHash('sha256').update(expected, 'utf8').digest();
  return timingSafeEqual(providedDigest, expectedDigest);
}

export type HttpBearerAuthResult =
  | { ok: true }
  | { ok: false; status: 401 | 403; error: string };

export type WsAuthResult =
  | { ok: true; matchedSubprotocol?: string }
  | { ok: false; status: 401 | 403; error: string };

/**
 * Verifies `Authorization: Bearer <token>` on HTTP REST `/api/daemon/*` routes.
 * Query-string `?token=` is intentionally rejected with `401`.
 * Missing/malformed headers return `401`; mismatched tokens return `403`.
 */
export function verifyHttpBearerToken(
  req: Request,
  expectedToken: string,
): HttpBearerAuthResult {
  const authHeader = req.headers.get('authorization');
  if (!authHeader) {
    return {
      ok: false,
      status: 401,
      error: 'Unauthorized: missing Authorization Bearer header',
    };
  }

  const trimmed = authHeader.trim();
  const match = /^Bearer\s+(\S+)$/i.exec(trimmed);
  if (!match || !match[1]) {
    return {
      ok: false,
      status: 401,
      error: 'Unauthorized: malformed Authorization Bearer header',
    };
  }

  const providedToken = match[1];
  if (!constantTimeTokenEquals(providedToken, expectedToken)) {
    return {
      ok: false,
      status: 403,
      error: 'Forbidden: invalid Bearer token',
    };
  }

  return { ok: true };
}

/**
 * Verifies authentication for WebSocket `/ws` upgrade requests.
 * Accepts:
 *  1. `Authorization: Bearer <token>`
 *  2. `Sec-WebSocket-Protocol: openpeach-token.<token>`
 *  3. `?token=<token>` query parameter
 */
export function verifyWsAuthToken(
  req: Request,
  expectedToken: string,
): WsAuthResult {
  // 1. Authorization: Bearer <token>
  const authHeader = req.headers.get('authorization');
  if (authHeader !== null) {
    const res = verifyHttpBearerToken(req, expectedToken);
    if (!res.ok) {
      return res;
    }
    return { ok: true };
  }

  // 2. Sec-WebSocket-Protocol: openpeach-token.<token>
  const wsProtoHeader = req.headers.get('sec-websocket-protocol');
  if (wsProtoHeader !== null) {
    const protocols = wsProtoHeader
      .split(',')
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0);

    const tokenProto = protocols.find((entry) =>
      entry.startsWith(WS_TOKEN_SUBPROTOCOL_PREFIX),
    );
    if (tokenProto !== undefined) {
      const providedToken = tokenProto.slice(WS_TOKEN_SUBPROTOCOL_PREFIX.length);
      if (!providedToken) {
        return {
          ok: false,
          status: 401,
          error: 'Unauthorized: empty WebSocket token subprotocol',
        };
      }
      if (!constantTimeTokenEquals(providedToken, expectedToken)) {
        return {
          ok: false,
          status: 403,
          error: 'Forbidden: invalid WebSocket subprotocol token',
        };
      }
      return { ok: true, matchedSubprotocol: tokenProto };
    }
  }

  // 3. ?token=<token> query parameter
  try {
    const url = new URL(req.url);
    if (url.searchParams.has('token')) {
      const queryToken = url.searchParams.get('token') ?? '';
      if (!queryToken) {
        return {
          ok: false,
          status: 401,
          error: 'Unauthorized: empty WebSocket query token',
        };
      }
      if (!constantTimeTokenEquals(queryToken, expectedToken)) {
        return {
          ok: false,
          status: 403,
          error: 'Forbidden: invalid WebSocket query token',
        };
      }
      return { ok: true };
    }
  } catch {
    return {
      ok: false,
      status: 401,
      error: 'Unauthorized: invalid request URL',
    };
  }

  return {
    ok: false,
    status: 401,
    error: 'Unauthorized: missing WebSocket authentication token',
  };
}

// ---------------------------------------------------------------------------
// Origin Allowlist & Private Network Access (PNA) Preflight Evaluation
// ---------------------------------------------------------------------------

export interface OriginPnaEvaluation {
  allowed: boolean;
  headers: Record<string, string>;
}

const VARY_HEADER_VALUE = 'Origin, Access-Control-Request-Private-Network';
const CORS_ALLOW_HEADERS = 'Authorization, Content-Type';
const CORS_ALLOW_METHODS = 'GET, POST, DELETE, OPTIONS';

function normalizeOrigin(origin: string): string {
  return origin.trim().replace(/\/+$/, '');
}

/**
 * Evaluates the HTTP `Origin` header against same-origin loopback origins
 * (`http://127.0.0.1:<port>`, `http://localhost:<port>`) plus `allowedOrigins`,
 * and returns CORS + Private Network Access headers.
 *
 * `Access-Control-Allow-Private-Network: true` is included ONLY when
 * `Access-Control-Request-Private-Network: true` is present on an allowlisted
 * `OPTIONS` preflight request.
 */
export function evaluateOriginAndPna(
  req: Request,
  allowedOrigins: readonly string[],
  daemonPort: number,
  allowedMethods: string = CORS_ALLOW_METHODS,
): OriginPnaEvaluation {
  const baseHeaders: Record<string, string> = {
    Vary: VARY_HEADER_VALUE,
  };

  const rawOrigin = req.headers.get('origin');
  if (rawOrigin === null) {
    return { allowed: true, headers: baseHeaders };
  }

  const origin = normalizeOrigin(rawOrigin);
  if (!origin || origin === 'null') {
    return { allowed: false, headers: baseHeaders };
  }

  const effectiveAllowed = new Set<string>([
    `http://127.0.0.1:${daemonPort}`,
    `http://localhost:${daemonPort}`,
  ]);
  for (const entry of allowedOrigins) {
    const normalized = normalizeOrigin(entry);
    if (normalized && normalized !== 'null') {
      effectiveAllowed.add(normalized);
    }
  }

  if (!effectiveAllowed.has(origin)) {
    return { allowed: false, headers: baseHeaders };
  }

  const effectiveAllowMethods = allowedMethods.trim() || CORS_ALLOW_METHODS;

  const headers: Record<string, string> = {
    Vary: VARY_HEADER_VALUE,
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Headers': CORS_ALLOW_HEADERS,
    'Access-Control-Allow-Methods': effectiveAllowMethods,
  };

  const isPreflight = req.method.toUpperCase() === 'OPTIONS';
  const requestsPna =
    req.headers.get('access-control-request-private-network')?.trim().toLowerCase() ===
    'true';

  if (isPreflight && requestsPna) {
    headers['Access-Control-Allow-Private-Network'] = 'true';
  }

  return { allowed: true, headers };
}

// ---------------------------------------------------------------------------
// Secret Redaction Helper
// ---------------------------------------------------------------------------

/**
 * Redacts all provided secret tokens (and any `?token=` query value or
 * `openpeach-token.<token>` subprotocol value) from logs or error strings.
 */
export function redactDaemonSecrets(
  text: string,
  secrets: readonly (string | undefined)[] = [],
): string {
  let out = text;
  for (const secret of secrets) {
    if (secret && secret.length > 0) {
      out = redactSecret(out, secret);
    }
  }
  out = out.replace(/([?&]token=)[^&\s#]+/gi, '$1[REDACTED]');
  out = out.replace(/(openpeach-token\.)[^\s,;]+/gi, '$1[REDACTED]');
  return out;
}

// ---------------------------------------------------------------------------
// Pairing Token Generation & Atomic 0o600 State Persistence
// ---------------------------------------------------------------------------

/**
 * Generates a 32-byte cryptographically secure random hex pairing token (64 hex chars).
 */
export function generatePairingToken(): string {
  return randomBytes(32).toString('hex');
}

function isValidPersistedState(value: unknown): value is DaemonStateFile {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const obj = value as Record<string, unknown>;
  return (
    obj.version === DAEMON_PROTOCOL_VERSION &&
    typeof obj.token === 'string' &&
    obj.token.length >= MIN_DAEMON_TOKEN_LENGTH &&
    typeof obj.createdAt === 'string' &&
    typeof obj.updatedAt === 'string'
  );
}

/**
 * Loads an existing daemon pairing state file or atomically creates a new one
 * with strict `0o600` file permissions.
 */
export function loadOrCreateDaemonState(statePath: string): DaemonStateFile {
  const dir = path.dirname(statePath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });

  if (fs.existsSync(statePath)) {
    try {
      const raw = fs.readFileSync(statePath, 'utf8');
      const parsed: unknown = JSON.parse(raw);
      if (isValidPersistedState(parsed)) {
        if (process.platform !== 'win32') {
          fs.chmodSync(statePath, 0o600);
        }
        return parsed;
      }
    } catch {
      // Corrupt or unreadable JSON falls through to atomic regeneration.
    }
  }

  const now = new Date().toISOString();
  const state: DaemonStateFile = {
    version: DAEMON_PROTOCOL_VERSION,
    token: generatePairingToken(),
    createdAt: now,
    updatedAt: now,
  };

  const tmpPath = `${statePath}.tmp.${process.pid}.${randomBytes(6).toString('hex')}`;
  try {
    fs.writeFileSync(tmpPath, `${JSON.stringify(state, null, 2)}\n`, {
      encoding: 'utf8',
      mode: 0o600,
    });
    if (process.platform !== 'win32') {
      fs.chmodSync(tmpPath, 0o600);
    }
    fs.renameSync(tmpPath, statePath);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) {
        fs.unlinkSync(tmpPath);
      }
    } catch {
      // Best-effort temp cleanup.
    }
    throw err;
  }

  return state;
}
