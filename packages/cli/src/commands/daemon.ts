/**
 * @openpeach/cli — Localhost Multi-Project Bridge Daemon (`openpeach daemon`)
 *
 * Strictly loopback-bound (`127.0.0.1`) HTTP + WebSocket bridge that:
 *  - Serves the Browser Studio UI (`packages/web/public/index.html`) with
 *    injected `window.__OPENPEACH_DAEMON__` bootstrap config and static assets
 *  - Enforces DNS-rebinding `Host` header checks on every route
 *  - Enforces Origin allowlist + Private Network Access (PNA) preflight headers
 *  - Enforces scoped constant-time auth (Bearer-only HTTP REST; Bearer /
 *    `Sec-WebSocket-Protocol: openpeach-token.<token>` / `?token=` for `/ws`)
 *  - Manages a persistent multi-project registry (`<stateDir>/projects.json`)
 *  - Orchestrates cancellable native verification jobs with NDJSON streaming
 *    and path-confined artifact downloads
 *  - Integrates cross-OS user autostart (`install` / `uninstall`)
 */

import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Server, ServerWebSocket } from 'bun';
import {
  resolveNativeVerifyBackend,
  NativeRouterUnavailableError,
  type ResolveNativeBackendOptions,
  type ResolvedNativeBackend,
} from '../../../qa/src/native-router.ts';
import { redactSecret } from '../../../qa/src/pr-comment.ts';
import {
  installDaemonAutostart,
  uninstallDaemonAutostart,
  AutostartError,
  type AutostartInstallOptions,
} from '../daemon/autostart.ts';
import {
  DAEMON_PROTOCOL_VERSION,
  DAEMON_ROUTES,
  DAEMON_STREAM_CONTENT_TYPE,
  DEFAULT_ALLOWED_ORIGINS,
  DEFAULT_DAEMON_HOST,
  DEFAULT_DAEMON_PORT,
  MIN_DAEMON_TOKEN_LENGTH,
  type DaemonCapabilities,
  type DaemonErrorResponse,
  type DaemonHealthResponse,
  type DaemonNativeVerifyStartRequest,
  type DaemonNativeVerifyStartResponse,
  type DaemonProjectEntry,
  type DaemonProjectListResponse,
  type DaemonRegisterProjectRequest,
  type DaemonRemoteProfileListResponse,
  type DaemonRemoteProfileSummary,
  type DaemonRemoteProfileUpsertRequest,
  type DaemonRemoteTestRequest,
  type DaemonRemoteTestResponse,
  type DaemonStateFile,
  type NativeBackendProvider,
  type NativeExecutionMode,
  type NativeVerifyProgressEvent,
  type NativeVerifyReport,
} from '../daemon/protocol.ts';
import {
  evaluateOriginAndPna,
  isAllowedLoopbackHostHeader,
  isLoopbackHost,
  loadOrCreateDaemonState,
  redactDaemonSecrets,
  verifyHttpBearerToken,
  verifyWsAuthToken,
} from '../daemon/security.ts';

// ---------------------------------------------------------------------------
// Usage & CLI Types
// ---------------------------------------------------------------------------

export const DAEMON_USAGE = `Usage: openpeach daemon <subcommand> [options]

Subcommands:
  start       Start the localhost OpenPeach bridge daemon (127.0.0.1 only)
  stop        Stop a running OpenPeach bridge daemon
  status      Show daemon status and connection details
  install     Install user-level OS login autostart service (no sudo)
  uninstall   Remove user-level OS login autostart service

Options (start):
  --port <port>           TCP port to bind on 127.0.0.1 (default: ${DEFAULT_DAEMON_PORT})
  --host <host>           Loopback bind host (must be 127.0.0.1/localhost/::1)
  --foreground            Run in foreground instead of detaching
  --token <secret>        Explicit pairing token (>= ${MIN_DAEMON_TOKEN_LENGTH} chars)
  --allow-origin <origin> Additional allowed CORS/PNA origin (repeatable)
  --open                  Open Browser Studio in default browser after start
  --state-dir <dir>       Override daemon state directory

Options (status):
  --json                  Output machine-readable JSON status
  --state-dir <dir>       Override daemon state directory

Options (install / uninstall):
  --dry-run               Print target path, service file, and commands without executing
  --port <port>           Port baked into autostart service (default: ${DEFAULT_DAEMON_PORT})
`;

export type DaemonSubcommand =
  | 'start'
  | 'stop'
  | 'status'
  | 'install'
  | 'uninstall'
  | 'help';

export interface ParsedDaemonArgs {
  subcommand: DaemonSubcommand;
  port: number;
  host: string;
  foreground: boolean;
  token?: string;
  allowOrigins: string[];
  open: boolean;
  json: boolean;
  dryRun: boolean;
  stateDir?: string;
}

export class DaemonCliError extends Error {
  readonly exitCode: number;

  constructor(message: string, exitCode = 2) {
    super(message);
    this.name = 'DaemonCliError';
    this.exitCode = exitCode;
  }
}

// ---------------------------------------------------------------------------
// Argument Parser
// ---------------------------------------------------------------------------

export function parseDaemonArgs(args: readonly string[]): ParsedDaemonArgs {
  let subcommand: DaemonSubcommand | null = null;
  let port = DEFAULT_DAEMON_PORT;
  let host = DEFAULT_DAEMON_HOST;
  let foreground = false;
  let token: string | undefined;
  const allowOrigins: string[] = [];
  let open = false;
  let json = false;
  let dryRun = false;
  let stateDir: string | undefined;

  const requireValue = (flag: string, index: number): string => {
    const val = args[index + 1];
    if (val === undefined || val.startsWith('--')) {
      throw new DaemonCliError(`Missing value for ${flag}`, 2);
    }
    return val;
  };

  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;

    if (arg === '--help' || arg === '-h') {
      return {
        subcommand: 'help',
        port,
        host,
        foreground,
        token,
        allowOrigins,
        open,
        json,
        dryRun,
        stateDir,
      };
    }

    if (!arg.startsWith('-') && subcommand === null) {
      if (
        arg === 'start' ||
        arg === 'stop' ||
        arg === 'status' ||
        arg === 'install' ||
        arg === 'uninstall' ||
        arg === 'help'
      ) {
        subcommand = arg;
        continue;
      }
      throw new DaemonCliError(`Unknown daemon subcommand: "${arg}"`, 2);
    }

    if (arg === '--port') {
      const raw = requireValue('--port', i);
      i++;
      const parsed = Number(raw);
      if (!Number.isInteger(parsed) || parsed < 0 || parsed > 65535) {
        throw new DaemonCliError(
          `Invalid --port "${raw}". Must be an integer between 0 and 65535.`,
          2,
        );
      }
      port = parsed;
      continue;
    }

    if (arg === '--host') {
      const raw = requireValue('--host', i);
      i++;
      if (!isLoopbackHost(raw)) {
        throw new DaemonCliError(
          `Refusing to bind daemon to non-loopback host "${raw}". Only loopback (127.0.0.1) is permitted.`,
          2,
        );
      }
      host = raw.trim();
      continue;
    }

    if (arg === '--foreground') {
      foreground = true;
      continue;
    }

    if (arg === '--token') {
      const raw = requireValue('--token', i);
      i++;
      if (raw.length < MIN_DAEMON_TOKEN_LENGTH) {
        throw new DaemonCliError(
          `--token must be at least ${MIN_DAEMON_TOKEN_LENGTH} characters long.`,
          2,
        );
      }
      token = raw;
      continue;
    }

    if (arg === '--allow-origin') {
      const raw = requireValue('--allow-origin', i);
      i++;
      allowOrigins.push(raw.trim());
      continue;
    }

    if (arg === '--open') {
      open = true;
      continue;
    }

    if (arg === '--json') {
      json = true;
      continue;
    }

    if (arg === '--dry-run') {
      dryRun = true;
      continue;
    }

    if (arg === '--state-dir') {
      stateDir = requireValue('--state-dir', i);
      i++;
      continue;
    }

    throw new DaemonCliError(`Unknown option for openpeach daemon: "${arg}"`, 2);
  }

  return {
    subcommand: subcommand ?? 'help',
    port,
    host,
    foreground,
    token,
    allowOrigins,
    open,
    json,
    dryRun,
    stateDir,
  };
}

// ---------------------------------------------------------------------------
// State Directory & Project Registry Persistence
// ---------------------------------------------------------------------------

export function resolveDefaultDaemonStateDir(
  env: Record<string, string | undefined> = process.env,
): string {
  if (env.OPENPEACH_DAEMON_STATE_DIR?.trim()) {
    return path.resolve(env.OPENPEACH_DAEMON_STATE_DIR.trim());
  }
  return path.join(os.homedir(), '.openpeach', 'daemon');
}

interface PersistedProjectsFile {
  version: typeof DAEMON_PROTOCOL_VERSION;
  activeProjectId: string | null;
  projects: DaemonProjectEntry[];
}

interface PersistedRemoteWorkerProfile {
  id: string;
  name: string;
  url: string;
  token: string;
  updatedAt: string;
}

interface PersistedRemoteWorkersFile {
  version: typeof DAEMON_PROTOCOL_VERSION;
  profiles: PersistedRemoteWorkerProfile[];
}

const REMOTE_TEST_TIMEOUT_MS = 5_000;
const REMOTE_TEST_MAX_BODY_BYTES = 65_536;
const CAPABILITIES_CACHE_TTL_MS = 30_000;

const BLOCKED_METADATA_HOSTS = new Set([
  '169.254.169.254',
  '169.254.170.2',
  'fd00:ec2::254',
  'metadata.google.internal',
  'metadata.goog',
  '::ffff:169.254.169.254',
  '::ffff:a9fe:a9fe',
  '::ffff:169.254.170.2',
  '::ffff:a9fe:aa02',
  '0:0:0:0:0:ffff:a9fe:a9fe',
  '0:0:0:0:0:ffff:a9fe:aa02',
]);

function normalizeHostForSsrfCheck(rawHostname: string): string {
  return rawHostname
    .trim()
    .toLowerCase()
    .replace(/^\[(.*)\]$/, '$1')
    .replace(/\.+$/, '');
}

function isBlockedMetadataHost(hostname: string): boolean {
  const normalized = normalizeHostForSsrfCheck(hostname);
  if (!normalized) {
    return true;
  }
  if (BLOCKED_METADATA_HOSTS.has(normalized)) {
    return true;
  }
  if (
    normalized.endsWith('.metadata.google.internal') ||
    normalized.endsWith('.metadata.goog')
  ) {
    return true;
  }
  return false;
}

export function validateRemoteWorkerUrl(
  rawUrl: unknown,
): { ok: true; normalizedUrl: string } | { ok: false; error: string } {
  if (typeof rawUrl !== 'string' || rawUrl.trim().length === 0) {
    return {
      ok: false,
      error: 'Remote worker URL must be a non-empty http:// or https:// URL',
    };
  }
  const trimmed = rawUrl.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'Invalid remote worker URL' };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return {
      ok: false,
      error: `Unsupported remote worker URL scheme "${parsed.protocol}". Only http: and https: are allowed.`,
    };
  }

  if (parsed.username.length > 0 || parsed.password.length > 0) {
    return {
      ok: false,
      error: 'Remote worker URL must not contain embedded username or password credentials',
    };
  }

  const authorityMatch = /^https?:\/\/([^/?#]*)/i.exec(trimmed);
  if (authorityMatch?.[1]?.includes('@')) {
    return {
      ok: false,
      error: 'Remote worker URL must not contain embedded username or password credentials',
    };
  }

  if (isBlockedMetadataHost(parsed.hostname)) {
    return {
      ok: false,
      error: 'Remote worker URL points to a blocked cloud metadata host',
    };
  }

  const cleanPath = parsed.pathname.replace(/\/+$/, '');
  return { ok: true, normalizedUrl: `${parsed.origin}${cleanPath}` };
}

function loadRemoteWorkersFile(remoteWorkersPath: string): PersistedRemoteWorkersFile {
  if (!fs.existsSync(remoteWorkersPath)) {
    return {
      version: DAEMON_PROTOCOL_VERSION,
      profiles: [],
    };
  }
  try {
    const raw = fs.readFileSync(remoteWorkersPath, 'utf8');
    const parsed = JSON.parse(raw) as Partial<PersistedRemoteWorkersFile>;
    const profiles = Array.isArray(parsed.profiles)
      ? parsed.profiles.filter(
          (p): p is PersistedRemoteWorkerProfile =>
            typeof p === 'object' &&
            p !== null &&
            typeof p.id === 'string' &&
            p.id.length > 0 &&
            typeof p.name === 'string' &&
            typeof p.url === 'string' &&
            typeof p.token === 'string' &&
            typeof p.updatedAt === 'string',
        )
      : [];
    return {
      version: DAEMON_PROTOCOL_VERSION,
      profiles,
    };
  } catch {
    return {
      version: DAEMON_PROTOCOL_VERSION,
      profiles: [],
    };
  }
}

function toRemoteProfileSummary(
  profile: PersistedRemoteWorkerProfile,
): DaemonRemoteProfileSummary {
  return {
    id: profile.id,
    name: profile.name,
    url: profile.url,
    hasToken: Boolean(profile.token),
    updatedAt: profile.updatedAt,
  };
}

async function readResponseBodyCapped(
  res: Response,
  maxBytes = REMOTE_TEST_MAX_BODY_BYTES,
): Promise<{ ok: true; text: string } | { ok: false; error: string }> {
  const contentLengthHeader = res.headers.get('content-length');
  if (contentLengthHeader) {
    const declared = Number(contentLengthHeader);
    if (Number.isFinite(declared) && declared > maxBytes) {
      try {
        await res.body?.cancel();
      } catch {
        // Best-effort cancel.
      }
      return {
        ok: false,
        error: `Remote worker health response exceeded ${maxBytes} byte limit`,
      };
    }
  }

  if (!res.body) {
    return { ok: true, text: '' };
  }

  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      if (!value) {
        continue;
      }
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        try {
          await reader.cancel();
        } catch {
          // Best-effort cancel.
        }
        return {
          ok: false,
          error: `Remote worker health response exceeded ${maxBytes} byte limit`,
        };
      }
      chunks.push(value);
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // Already released.
    }
  }

  const merged = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { ok: true, text: new TextDecoder().decode(merged) };
}

function atomicWriteJson(filePath: string, data: unknown, mode = 0o600): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmpPath = `${filePath}.tmp.${process.pid}.${randomBytes(6).toString('hex')}`;
  try {
    fs.writeFileSync(tmpPath, `${JSON.stringify(data, null, 2)}\n`, {
      encoding: 'utf8',
      mode,
    });
    if (process.platform !== 'win32') {
      fs.chmodSync(tmpPath, mode);
    }
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) {
        fs.unlinkSync(tmpPath);
      }
    } catch {
      // Best-effort cleanup.
    }
    throw err;
  }
}

function loadProjectsFile(projectsPath: string): PersistedProjectsFile {
  if (!fs.existsSync(projectsPath)) {
    return {
      version: DAEMON_PROTOCOL_VERSION,
      activeProjectId: null,
      projects: [],
    };
  }
  try {
    const raw = fs.readFileSync(projectsPath, 'utf8');
    const parsed = JSON.parse(raw) as Partial<PersistedProjectsFile>;
    const projects = Array.isArray(parsed.projects)
      ? parsed.projects.filter(
          (p): p is DaemonProjectEntry =>
            typeof p === 'object' &&
            p !== null &&
            typeof p.id === 'string' &&
            typeof p.name === 'string' &&
            typeof p.rootPath === 'string' &&
            typeof p.framework === 'string' &&
            typeof p.lastOpenedAt === 'string',
        )
      : [];
    const activeProjectId =
      typeof parsed.activeProjectId === 'string' &&
      projects.some((p) => p.id === parsed.activeProjectId)
        ? parsed.activeProjectId
        : projects[0]?.id ?? null;
    return {
      version: DAEMON_PROTOCOL_VERSION,
      activeProjectId,
      projects,
    };
  } catch {
    return {
      version: DAEMON_PROTOCOL_VERSION,
      activeProjectId: null,
      projects: [],
    };
  }
}

function detectProjectFramework(rootPath: string): string {
  try {
    const entries = fs.readdirSync(rootPath);
    if (
      entries.includes('Package.swift') ||
      entries.some((e) => e.endsWith('.xcodeproj') || e.endsWith('.xcworkspace'))
    ) {
      return 'swiftui';
    }
    if (entries.includes('package.json')) {
      try {
        const pkg = JSON.parse(
          fs.readFileSync(path.join(rootPath, 'package.json'), 'utf8'),
        ) as {
          dependencies?: Record<string, string>;
          devDependencies?: Record<string, string>;
        };
        const deps = { ...pkg.dependencies, ...pkg.devDependencies };
        if (deps['react-native'] || deps['expo']) {
          return 'react-native';
        }
      } catch {
        // Ignore malformed package.json.
      }
    }
    if (
      entries.includes('build.gradle') ||
      entries.includes('build.gradle.kts') ||
      entries.includes('settings.gradle') ||
      entries.includes('settings.gradle.kts')
    ) {
      return 'android';
    }
    if (entries.includes('src-tauri')) {
      return 'tauri';
    }
  } catch {
    // Ignore read errors.
  }
  return 'unknown';
}

// ---------------------------------------------------------------------------
// Static Asset & HTML Bootstrap Helpers
// ---------------------------------------------------------------------------

const STATIC_MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
  '.log': 'text/plain; charset=utf-8',
  '.trace': 'application/octet-stream',
  '.map': 'application/json; charset=utf-8',
};

function getMimeType(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  return STATIC_MIME_TYPES[ext] ?? 'application/octet-stream';
}

function resolveDefaultWebPublicDir(): string {
  return path.resolve(import.meta.dir, '../../../web/public');
}

function injectDaemonBootstrapHtml(
  html: string,
  bootstrap: { baseUrl: string; token: string; version: typeof DAEMON_PROTOCOL_VERSION },
): string {
  const serialized = JSON.stringify(bootstrap).replace(/</g, '\\u003c');
  const scriptTag = `<script>window.__OPENPEACH_DAEMON__ = ${serialized};</script>`;
  const headCloseIdx = html.toLowerCase().indexOf('</head>');
  if (headCloseIdx !== -1) {
    return `${html.slice(0, headCloseIdx)}${scriptTag}\n${html.slice(headCloseIdx)}`;
  }
  return `${scriptTag}\n${html}`;
}

function extractRawPathname(rawUrl: string): string {
  // Extract raw pathname without letting `new URL()` collapse `..` segments.
  const withoutScheme = rawUrl.replace(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^/?#]*/, '');
  const queryIdx = withoutScheme.search(/[?#]/);
  return queryIdx === -1 ? withoutScheme : withoutScheme.slice(0, queryIdx);
}

function isSafeSingleFilename(rawSegment: string): { ok: true; decoded: string } | { ok: false } {
  const lowerRaw = rawSegment.toLowerCase();
  if (
    !rawSegment ||
    rawSegment.includes('..') ||
    rawSegment.includes('/') ||
    rawSegment.includes('\\') ||
    lowerRaw.includes('%2e%2e') ||
    lowerRaw.includes('%2f') ||
    lowerRaw.includes('%5c')
  ) {
    return { ok: false };
  }
  let decoded: string;
  try {
    decoded = decodeURIComponent(rawSegment);
  } catch {
    return { ok: false };
  }
  if (
    !decoded ||
    decoded === '.' ||
    decoded === '..' ||
    decoded.includes('..') ||
    decoded.includes('/') ||
    decoded.includes('\\') ||
    decoded.includes('\0') ||
    path.basename(decoded) !== decoded
  ) {
    return { ok: false };
  }
  return { ok: true, decoded };
}

function resolveConfinedPath(baseDir: string, relativePath: string): string | null {
  if (!relativePath || relativePath.includes('\0') || relativePath.includes('\\')) {
    return null;
  }
  const realBase = fs.existsSync(baseDir) ? fs.realpathSync(baseDir) : path.resolve(baseDir);
  const candidate = path.resolve(realBase, relativePath);
  if (candidate !== realBase && !candidate.startsWith(`${realBase}${path.sep}`)) {
    return null;
  }
  if (fs.existsSync(candidate)) {
    const realCandidate = fs.realpathSync(candidate);
    if (realCandidate !== realBase && !realCandidate.startsWith(`${realBase}${path.sep}`)) {
      return null;
    }
    return realCandidate;
  }
  return candidate;
}

// ---------------------------------------------------------------------------
// Native Verify Job State
// ---------------------------------------------------------------------------

type NativeVerifyJobStatus = 'running' | 'completed' | 'failed' | 'cancelled';

interface DaemonNativeVerifyJob {
  jobId: string;
  projectId: string;
  projectDir: string;
  resolvedBackend: NativeExecutionMode;
  outDir: string;
  abortController: AbortController;
  status: NativeVerifyJobStatus;
  terminalEventEmitted: boolean;
  events: NativeVerifyProgressEvent[];
  subscribers: Set<(evt: NativeVerifyProgressEvent | null) => void>;
  report?: NativeVerifyReport;
  secrets: string[];
}

// ---------------------------------------------------------------------------
// Daemon Server Options & Handle
// ---------------------------------------------------------------------------

export type DaemonBackendResolver = (
  opts: ResolveNativeBackendOptions,
) => Promise<ResolvedNativeBackend>;

export interface StartDaemonServerOptions {
  port?: number;
  host?: string;
  token?: string;
  allowedOrigins?: readonly string[];
  stateDir?: string;
  webPublicDir?: string;
  hostPlatform?: NodeJS.Platform;
  env?: Record<string, string | undefined>;
  /** Injectable native backend resolver for tests (alias: `resolveNativeVerifyBackend`). */
  resolveBackend?: DaemonBackendResolver;
  /** Alias for `resolveBackend`. */
  resolveNativeVerifyBackend?: DaemonBackendResolver;
  /** Injectable capabilities detector for `/api/daemon/health`. */
  getCapabilities?: () => Promise<DaemonCapabilities> | DaemonCapabilities;
  /** Optional logger callback (secrets are always redacted before emission). */
  onLog?: (message: string) => void;
}

export interface DaemonServerHandle {
  server: Server<DaemonWsData>;
  host: string;
  port: number;
  baseUrl: string;
  token: string;
  stateDir: string;
  statePath: string;
  projectsPath: string;
  remoteWorkersPath: string;
  stopped: Promise<void>;
  stop: () => Promise<void>;
}

interface DaemonWsData {
  connectedAt: number;
}

const VALID_BACKENDS = new Set<NativeBackendProvider>(['auto', 'local', 'remote', 'xenoci']);

function sanitizeEvent(
  evt: NativeVerifyProgressEvent,
  secrets: readonly (string | undefined)[],
): NativeVerifyProgressEvent {
  const sanitizedMessage = redactDaemonSecrets(evt.message, secrets);
  if (!evt.report) {
    return { ...evt, message: sanitizedMessage };
  }
  return {
    ...evt,
    message: sanitizedMessage,
    report: evt.report,
  };
}

function computeXenociAuthHint(
  env: Record<string, string | undefined>,
  xenociBox: boolean,
): 'env-token' | 'cli-installed' | 'missing' {
  if (env.BOX_API_KEY?.trim() || env.XENOCI_TOKEN?.trim() || env.XENOCI_API_KEY?.trim()) {
    return 'env-token';
  }
  if (xenociBox) {
    return 'cli-installed';
  }
  return 'missing';
}

function defaultDetectCapabilities(
  hostPlatform: NodeJS.Platform,
  env: Record<string, string | undefined>,
  hasRemoteProfiles = false,
): DaemonCapabilities {
  const which = (bin: string): boolean => {
    if (typeof Bun !== 'undefined' && typeof Bun.which === 'function') {
      const envPathKey = Object.keys(env).find((k) => k.toLowerCase() === 'path');
      const envPath = envPathKey ? env[envPathKey] : undefined;
      if (typeof envPath === 'string') {
        return Bun.which(bin, { PATH: envPath }) !== null;
      }
      return Bun.which(bin) !== null;
    }
    return false;
  };
  const xenociBox = which('box');
  return {
    localXcode: hostPlatform === 'darwin' && which('xcodebuild'),
    xenociBox,
    remoteWorkerConfigured: Boolean(env.OPENPEACH_REMOTE_URL?.trim()) || hasRemoteProfiles,
    xenociAuthHint: computeXenociAuthHint(env, xenociBox),
  };
}

// ---------------------------------------------------------------------------
// Core Daemon Server Implementation
// ---------------------------------------------------------------------------

export async function startDaemonServer(
  options: StartDaemonServerOptions = {},
): Promise<DaemonServerHandle> {
  const requestedHost = options.host ?? DEFAULT_DAEMON_HOST;
  if (!isLoopbackHost(requestedHost)) {
    throw new DaemonCliError(
      `Refusing to bind daemon to non-loopback host "${requestedHost}". Only 127.0.0.1 is allowed.`,
      2,
    );
  }

  const bindHost = DEFAULT_DAEMON_HOST;
  const requestedPort = options.port ?? DEFAULT_DAEMON_PORT;
  if (!Number.isInteger(requestedPort) || requestedPort < 0 || requestedPort > 65535) {
    throw new DaemonCliError(
      `Invalid daemon port "${String(requestedPort)}". Must be an integer between 0 and 65535.`,
      2,
    );
  }

  const env = options.env ?? process.env;
  const hostPlatform = options.hostPlatform ?? process.platform;
  const stateDir = path.resolve(options.stateDir ?? resolveDefaultDaemonStateDir(env));
  const statePath = path.join(stateDir, 'daemon.json');
  const projectsPath = path.join(stateDir, 'projects.json');
  const remoteWorkersPath = path.join(stateDir, 'remote-workers.json');
  const webPublicDir = path.resolve(options.webPublicDir ?? resolveDefaultWebPublicDir());

  fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });

  // Load or create pairing token state (0o600 atomic write).
  const persistedState = loadOrCreateDaemonState(statePath);
  const token = options.token ?? persistedState.token;
  if (token.length < MIN_DAEMON_TOKEN_LENGTH) {
    throw new DaemonCliError(
      `Daemon token must be at least ${MIN_DAEMON_TOKEN_LENGTH} characters long.`,
      2,
    );
  }

  const allowedOrigins: string[] = [
    ...DEFAULT_ALLOWED_ORIGINS,
    ...(options.allowedOrigins ?? []),
  ];

  const resolveBackendFn: DaemonBackendResolver =
    options.resolveBackend ??
    options.resolveNativeVerifyBackend ??
    resolveNativeVerifyBackend;

  const projectsState = loadProjectsFile(projectsPath);
  const remoteWorkersState = loadRemoteWorkersFile(remoteWorkersPath);
  const jobs = new Map<string, DaemonNativeVerifyJob>();
  const wsClients = new Set<ServerWebSocket<DaemonWsData>>();

  let cachedCapabilities: { value: DaemonCapabilities; detectedAt: number } | null = null;

  const getAllSecrets = (extraSecrets: readonly (string | undefined)[] = []): string[] => {
    const out: string[] = [token];
    for (const profile of remoteWorkersState.profiles) {
      if (profile.token) {
        out.push(profile.token);
      }
    }
    for (const secret of extraSecrets) {
      if (secret) {
        out.push(secret);
      }
    }
    return out;
  };

  const getCapabilities = async (forceRefresh: boolean): Promise<DaemonCapabilities> => {
    const now = Date.now();
    if (
      !forceRefresh &&
      cachedCapabilities !== null &&
      now - cachedCapabilities.detectedAt < CAPABILITIES_CACHE_TTL_MS
    ) {
      return cachedCapabilities.value;
    }
    const raw = options.getCapabilities
      ? await options.getCapabilities()
      : defaultDetectCapabilities(hostPlatform, env, remoteWorkersState.profiles.length > 0);
    const enriched: DaemonCapabilities = {
      ...raw,
      xenociAuthHint: raw.xenociAuthHint ?? computeXenociAuthHint(env, raw.xenociBox),
    };
    cachedCapabilities = { value: enriched, detectedAt: now };
    return enriched;
  };

  const logSafe = (msg: string, extraSecrets: readonly (string | undefined)[] = []): void => {
    if (!options.onLog) {
      return;
    }
    const redacted = redactDaemonSecrets(
      redactSecret(msg, token),
      getAllSecrets(extraSecrets),
    );
    options.onLog(redacted);
  };

  const broadcastWs = (payload: Record<string, unknown>, extraSecrets: string[] = []): void => {
    const raw = JSON.stringify(payload);
    const safe = redactDaemonSecrets(redactSecret(raw, token), getAllSecrets(extraSecrets));
    for (const ws of wsClients) {
      try {
        ws.send(safe);
      } catch {
        // Ignore broken client sockets; close handler cleans them up.
      }
    }
  };

  const persistProjects = (): void => {
    atomicWriteJson(projectsPath, projectsState, 0o600);
  };

  const persistRemoteWorkers = (): void => {
    atomicWriteJson(remoteWorkersPath, remoteWorkersState, 0o600);
    cachedCapabilities = null;
  };

  const jsonResponse = (
    body: unknown,
    status = 200,
    extraHeaders: Record<string, string> = {},
  ): Response =>
    new Response(JSON.stringify(body), {
      status,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        ...extraHeaders,
      },
    });

  const errorResponse = (
    status: number,
    message: string,
    extraHeaders: Record<string, string> = {},
    code?: string,
    extraSecrets: readonly (string | undefined)[] = [],
  ): Response => {
    const safeError = redactDaemonSecrets(
      redactSecret(message, token),
      getAllSecrets(extraSecrets),
    );
    const payload: DaemonErrorResponse = code
      ? { ok: false, error: safeError, code }
      : { ok: false, error: safeError };
    return jsonResponse(payload, status, extraHeaders);
  };

  let actualPort = requestedPort;
  let baseUrl = `http://${bindHost}:${actualPort}`;

  const pushJobEvent = (job: DaemonNativeVerifyJob, evt: NativeVerifyProgressEvent): void => {
    if (job.terminalEventEmitted) {
      return;
    }
    if (evt.type === 'complete' || evt.type === 'error') {
      job.terminalEventEmitted = true;
    }
    const safeEvt = sanitizeEvent(evt, getAllSecrets(job.secrets));
    job.events.push(safeEvt);
    for (const sub of job.subscribers) {
      try {
        sub(safeEvt);
      } catch {
        // Ignore subscriber errors.
      }
    }
    broadcastWs(
      {
        type: 'native-verify:event',
        jobId: job.jobId,
        event: safeEvt,
      },
      job.secrets,
    );
  };

  const finishJobSubscribers = (job: DaemonNativeVerifyJob): void => {
    for (const sub of job.subscribers) {
      try {
        sub(null);
      } catch {
        // Ignore subscriber errors.
      }
    }
    job.subscribers.clear();
  };

  const server = Bun.serve<DaemonWsData>({
    hostname: bindHost,
    port: requestedPort,
    websocket: {
      open(ws) {
        wsClients.add(ws);
        try {
          ws.send(
            JSON.stringify({
              type: 'connected',
              version: DAEMON_PROTOCOL_VERSION,
              activeProjectId: projectsState.activeProjectId,
            }),
          );
        } catch {
          // Ignore send error on immediate close.
        }
      },
      message(ws, message) {
        try {
          const text =
            typeof message === 'string'
              ? message
              : new TextDecoder().decode(message);
          const parsed = JSON.parse(text) as { type?: string };
          if (parsed.type === 'ping') {
            ws.send(JSON.stringify({ type: 'pong', timestampMs: Date.now() }));
          }
        } catch {
          // Ignore non-JSON frames.
        }
      },
      close(ws) {
        wsClients.delete(ws);
      },
    },
    async fetch(req, srv) {
      // 1. Strict DNS-rebinding Host header check on EVERY route.
      if (!isAllowedLoopbackHostHeader(req.headers.get('host'), actualPort)) {
        return errorResponse(403, 'Forbidden: invalid Host header');
      }

      const method = req.method.toUpperCase();
      const rawPathname = extractRawPathname(req.url);
      let url: URL;
      try {
        url = new URL(req.url);
      } catch {
        return errorResponse(400, 'Bad Request: invalid URL');
      }
      const pathname = url.pathname;

      // 2. WebSocket upgrade `/ws`
      if (pathname === DAEMON_ROUTES.WS) {
        const originEval = evaluateOriginAndPna(req, allowedOrigins, actualPort);
        if (!originEval.allowed) {
          return errorResponse(403, 'Forbidden: disallowed Origin', originEval.headers);
        }
        const wsAuth = verifyWsAuthToken(req, token);
        if (!wsAuth.ok) {
          return errorResponse(wsAuth.status, wsAuth.error, originEval.headers);
        }
        const upgradeHeaders = wsAuth.matchedSubprotocol
          ? { 'Sec-WebSocket-Protocol': wsAuth.matchedSubprotocol }
          : undefined;
        const upgraded = srv.upgrade(
          req,
          upgradeHeaders
            ? { headers: upgradeHeaders, data: { connectedAt: Date.now() } }
            : { data: { connectedAt: Date.now() } },
        );
        if (upgraded) {
          return undefined as unknown as Response;
        }
        return errorResponse(400, 'WebSocket upgrade failed', originEval.headers);
      }

      // 3. `/api/daemon/*` routes
      if (pathname.startsWith('/api/daemon/') || rawPathname.startsWith('/api/daemon/')) {
        const originEval = evaluateOriginAndPna(req, allowedOrigins, actualPort);

        // 3a. Preflight OPTIONS (no Bearer token required on CORS/PNA preflight)
        if (method === 'OPTIONS') {
          if (!originEval.allowed) {
            return errorResponse(403, 'Forbidden: disallowed Origin', originEval.headers);
          }
          return new Response(null, {
            status: 204,
            headers: originEval.headers,
          });
        }

        // 3b. Enforce Origin allowlist on non-OPTIONS requests
        if (!originEval.allowed) {
          return errorResponse(403, 'Forbidden: disallowed Origin', originEval.headers);
        }

        // 3c. Enforce Bearer-only HTTP token auth on all `/api/daemon/*`
        const auth = verifyHttpBearerToken(req, token);
        if (!auth.ok) {
          return errorResponse(auth.status, auth.error, originEval.headers);
        }

        // 3d. Early raw-pathname traversal check for artifact downloads
        // (`new URL()` normalizes `/artifacts/../foo` before we see `url.pathname`,
        // so check `rawPathname` first!)
        const rawArtifactMatch = /^\/api\/daemon\/native-verify\/([^/]+)\/artifacts\/(.+)$/.exec(
          rawPathname,
        );
        if (method === 'GET' && rawArtifactMatch) {
          const jobId = decodeURIComponent(rawArtifactMatch[1]!);
          const rawArtifactTail = rawArtifactMatch[2]!;
          const job = jobs.get(jobId);
          if (!job) {
            return errorResponse(404, `Native verification job not found: ${jobId}`, originEval.headers);
          }
          const safeName = isSafeSingleFilename(rawArtifactTail);
          if (!safeName.ok) {
            return errorResponse(400, 'Invalid artifact path: path traversal is not allowed', originEval.headers);
          }
          const resolvedArtifact = resolveConfinedPath(job.outDir, safeName.decoded);
          if (!resolvedArtifact) {
            return errorResponse(400, 'Invalid artifact path: escapes job output directory', originEval.headers);
          }
          if (!fs.existsSync(resolvedArtifact) || !fs.statSync(resolvedArtifact).isFile()) {
            return errorResponse(404, `Artifact not found: ${safeName.decoded}`, originEval.headers);
          }
          const fileData = fs.readFileSync(resolvedArtifact);
          return new Response(fileData, {
            status: 200,
            headers: {
              'Content-Type': getMimeType(resolvedArtifact),
              'Cache-Control': 'no-store',
              ...originEval.headers,
            },
          });
        }

        // Also catch raw traversal under `/api/daemon/native-verify/<id>/artifacts` that collapsed out of `/artifacts/`
        if (
          method === 'GET' &&
          rawPathname.includes('/api/daemon/native-verify/') &&
          rawPathname.includes('/artifacts/')
        ) {
          return errorResponse(400, 'Invalid artifact path: path traversal is not allowed', originEval.headers);
        }

        // 3e. GET /api/daemon/health
        if (method === 'GET' && pathname === DAEMON_ROUTES.HEALTH) {
          const refreshParam = url.searchParams.get('refresh');
          const forceRefresh = refreshParam === '1' || refreshParam === 'true';
          const capabilities = await getCapabilities(forceRefresh);
          const health: DaemonHealthResponse = {
            ok: true,
            version: DAEMON_PROTOCOL_VERSION,
            platform: hostPlatform,
            arch: process.arch,
            pid: process.pid,
            activeProjectId: projectsState.activeProjectId,
            capabilities,
          };
          return jsonResponse(health, 200, originEval.headers);
        }

        // 3e-0. POST /api/daemon/shutdown (graceful shutdown — especially needed on Windows where SIGTERM hard-kills)
        if (method === 'POST' && pathname === '/api/daemon/shutdown') {
          // Run job cancellation, WS close, and state-file cleanup immediately, then stop HTTP
          // listener after a short 25ms flush window so the 200 response completes cleanly.
          beginGracefulCleanup();
          const timer = setTimeout(() => {
            void stop();
          }, 25);
          timer.unref?.();
          return jsonResponse({ ok: true, stopping: true }, 200, originEval.headers);
        }

        // 3e-1. GET /api/daemon/remote/profiles
        if (method === 'GET' && pathname === DAEMON_ROUTES.REMOTE_PROFILES) {
          const payload: DaemonRemoteProfileListResponse = {
            profiles: remoteWorkersState.profiles.map(toRemoteProfileSummary),
          };
          return jsonResponse(payload, 200, originEval.headers);
        }

        // 3e-2. POST /api/daemon/remote/profiles
        if (method === 'POST' && pathname === DAEMON_ROUTES.REMOTE_PROFILES) {
          let body: Partial<DaemonRemoteProfileUpsertRequest>;
          try {
            body = (await req.json()) as Partial<DaemonRemoteProfileUpsertRequest>;
          } catch {
            return errorResponse(400, 'Invalid JSON request body', originEval.headers);
          }

          if (typeof body.name !== 'string') {
            return errorResponse(400, 'Profile name must be a non-empty string (1-64 characters)', originEval.headers);
          }
          const trimmedName = body.name.trim();
          if (trimmedName.length < 1 || trimmedName.length > 64) {
            return errorResponse(400, 'Profile name must be between 1 and 64 characters', originEval.headers);
          }

          const urlValidation = validateRemoteWorkerUrl(body.url);
          if (!urlValidation.ok) {
            return errorResponse(400, urlValidation.error, originEval.headers, 'INVALID_REMOTE_URL');
          }

          if (body.token !== undefined && typeof body.token !== 'string') {
            return errorResponse(400, 'Profile token must be a string when provided', originEval.headers);
          }

          const now = new Date().toISOString();
          const requestedId =
            typeof body.id === 'string' && body.id.trim().length > 0
              ? body.id.trim()
              : undefined;

          if (requestedId) {
            const existing = remoteWorkersState.profiles.find((p) => p.id === requestedId);
            if (existing) {
              existing.name = trimmedName;
              existing.url = urlValidation.normalizedUrl;
              if (body.token !== undefined) {
                existing.token = body.token.trim();
              }
              existing.updatedAt = now;
              persistRemoteWorkers();
              return jsonResponse(toRemoteProfileSummary(existing), 200, originEval.headers);
            }
          }

          const created: PersistedRemoteWorkerProfile = {
            id: requestedId ?? `rwp-${randomBytes(6).toString('hex')}`,
            name: trimmedName,
            url: urlValidation.normalizedUrl,
            token: typeof body.token === 'string' ? body.token.trim() : '',
            updatedAt: now,
          };
          remoteWorkersState.profiles.push(created);
          persistRemoteWorkers();
          return jsonResponse(toRemoteProfileSummary(created), 201, originEval.headers);
        }

        // 3e-3. DELETE /api/daemon/remote/profiles/:id
        const deleteRemoteProfileMatch = /^\/api\/daemon\/remote\/profiles\/([^/]+)$/.exec(pathname);
        if (method === 'DELETE' && deleteRemoteProfileMatch) {
          const profileId = decodeURIComponent(deleteRemoteProfileMatch[1]!);
          const idx = remoteWorkersState.profiles.findIndex((p) => p.id === profileId);
          if (idx === -1) {
            return errorResponse(
              404,
              `Remote worker profile not found: ${profileId}`,
              originEval.headers,
            );
          }
          remoteWorkersState.profiles.splice(idx, 1);
          persistRemoteWorkers();
          return jsonResponse(
            {
              ok: true,
              deletedId: profileId,
            },
            200,
            originEval.headers,
          );
        }

        // 3e-4. POST /api/daemon/remote/test
        if (method === 'POST' && pathname === DAEMON_ROUTES.REMOTE_TEST) {
          let body: Partial<DaemonRemoteTestRequest>;
          try {
            body = (await req.json()) as Partial<DaemonRemoteTestRequest>;
          } catch {
            return errorResponse(400, 'Invalid JSON request body', originEval.headers);
          }

          let matchedProfile: PersistedRemoteWorkerProfile | undefined;
          if (typeof body.profileId === 'string' && body.profileId.trim().length > 0) {
            const profileId = body.profileId.trim();
            matchedProfile = remoteWorkersState.profiles.find((p) => p.id === profileId);
            if (!matchedProfile) {
              return errorResponse(
                404,
                `Remote worker profile not found: ${profileId}`,
                originEval.headers,
              );
            }
          }

          const rawRemoteUrl = body.remoteUrl?.trim() || matchedProfile?.url || '';
          const urlValidation = validateRemoteWorkerUrl(rawRemoteUrl);
          if (!urlValidation.ok) {
            return errorResponse(400, urlValidation.error, originEval.headers, 'INVALID_REMOTE_URL');
          }

          const remoteToken = body.remoteToken?.trim() || matchedProfile?.token || undefined;
          const allSecrets = getAllSecrets([remoteToken]);
          const probeUrl = `${urlValidation.normalizedUrl}/v1/health`;

          const probeHeaders: Record<string, string> = {
            Accept: 'application/json',
          };
          if (remoteToken) {
            probeHeaders.Authorization = `Bearer ${remoteToken}`;
          }

          const startedAt = Date.now();
          let probeRes: Response;
          try {
            probeRes = await fetch(probeUrl, {
              method: 'GET',
              headers: probeHeaders,
              redirect: 'manual',
              signal: AbortSignal.timeout(REMOTE_TEST_TIMEOUT_MS),
            });
          } catch (err) {
            const latencyMs = Math.max(0, Date.now() - startedAt);
            const rawMsg = err instanceof Error ? err.message : String(err);
            const isTimeout =
              err instanceof Error &&
              (err.name === 'TimeoutError' || err.name === 'AbortError');
            const safeErr = redactDaemonSecrets(
              isTimeout
                ? `Remote worker health check timed out after ${REMOTE_TEST_TIMEOUT_MS}ms`
                : `Remote worker unreachable: ${rawMsg}`,
              allSecrets,
            );
            const payload: DaemonRemoteTestResponse = {
              ok: false,
              latencyMs,
              error: safeErr,
            };
            return jsonResponse(payload, 200, originEval.headers);
          }

          const latencyMs = Math.max(0, Date.now() - startedAt);

          if (probeRes.status >= 300 && probeRes.status < 400) {
            try {
              await probeRes.body?.cancel();
            } catch {
              // Best-effort cancel.
            }
            const payload: DaemonRemoteTestResponse = {
              ok: false,
              statusCode: probeRes.status,
              latencyMs,
              error: 'Redirect blocked',
            };
            return jsonResponse(payload, 200, originEval.headers);
          }

          const bodyRead = await readResponseBodyCapped(probeRes, REMOTE_TEST_MAX_BODY_BYTES);
          if (!bodyRead.ok) {
            const payload: DaemonRemoteTestResponse = {
              ok: false,
              statusCode: probeRes.status,
              latencyMs,
              error: redactDaemonSecrets(bodyRead.error, allSecrets),
            };
            return jsonResponse(payload, 200, originEval.headers);
          }

          if (!probeRes.ok) {
            const errorMsg =
              probeRes.status === 401 || probeRes.status === 403
                ? `Remote worker authentication failed (HTTP ${probeRes.status})`
                : `Remote worker health check failed (HTTP ${probeRes.status})`;
            const payload: DaemonRemoteTestResponse = {
              ok: false,
              statusCode: probeRes.status,
              latencyMs,
              error: redactDaemonSecrets(errorMsg, allSecrets),
            };
            return jsonResponse(payload, 200, originEval.headers);
          }

          let parsedHealth: Record<string, unknown>;
          try {
            const decoded: unknown = JSON.parse(bodyRead.text);
            if (typeof decoded !== 'object' || decoded === null || Array.isArray(decoded)) {
              throw new Error('non-object');
            }
            parsedHealth = decoded as Record<string, unknown>;
          } catch {
            const payload: DaemonRemoteTestResponse = {
              ok: false,
              statusCode: probeRes.status,
              latencyMs,
              error: 'Remote worker returned invalid JSON from /v1/health',
            };
            return jsonResponse(payload, 200, originEval.headers);
          }

          const protocolVersion =
            typeof parsedHealth.protocolVersion === 'number'
              ? parsedHealth.protocolVersion
              : typeof parsedHealth.version === 'number'
                ? parsedHealth.version
                : undefined;
          const platform =
            typeof parsedHealth.platform === 'string'
              ? redactDaemonSecrets(parsedHealth.platform.slice(0, 64), allSecrets)
              : undefined;
          const isHealthy = parsedHealth.ok !== false;

          const payload: DaemonRemoteTestResponse = {
            ok: isHealthy,
            statusCode: probeRes.status,
            ...(protocolVersion !== undefined ? { protocolVersion } : {}),
            ...(platform !== undefined ? { platform } : {}),
            latencyMs,
            ...(!isHealthy ? { error: 'Remote worker reported unhealthy status' } : {}),
          };
          return jsonResponse(payload, 200, originEval.headers);
        }

        // 3f. GET /api/daemon/projects
        if (method === 'GET' && pathname === DAEMON_ROUTES.PROJECTS) {
          const payload: DaemonProjectListResponse = {
            activeProjectId: projectsState.activeProjectId,
            projects: projectsState.projects,
          };
          return jsonResponse(payload, 200, originEval.headers);
        }

        // 3g. POST /api/daemon/projects
        if (method === 'POST' && pathname === DAEMON_ROUTES.PROJECTS) {
          let body: Partial<DaemonRegisterProjectRequest>;
          try {
            body = (await req.json()) as Partial<DaemonRegisterProjectRequest>;
          } catch {
            return errorResponse(400, 'Invalid JSON request body', originEval.headers);
          }

          if (typeof body.rootPath !== 'string' || body.rootPath.trim().length === 0) {
            return errorResponse(400, 'rootPath must be a non-empty directory path', originEval.headers);
          }

          let realRoot: string;
          try {
            realRoot = fs.realpathSync(body.rootPath.trim());
            const stat = fs.statSync(realRoot);
            if (!stat.isDirectory()) {
              return errorResponse(400, 'rootPath must point to an existing directory', originEval.headers);
            }
          } catch {
            return errorResponse(400, 'rootPath does not exist or is not accessible', originEval.headers);
          }

          const now = new Date().toISOString();
          const existing = projectsState.projects.find((p) => p.rootPath === realRoot);
          if (existing) {
            existing.lastOpenedAt = now;
            if (typeof body.name === 'string' && body.name.trim().length > 0) {
              existing.name = body.name.trim();
            }
            if (!projectsState.activeProjectId) {
              projectsState.activeProjectId = existing.id;
            }
            persistProjects();
            broadcastWs({
              type: 'projects:updated',
              activeProjectId: projectsState.activeProjectId,
              projects: projectsState.projects,
            });
            return jsonResponse(
              {
                ...existing,
                project: existing,
                activeProjectId: projectsState.activeProjectId,
              },
              200,
              originEval.headers,
            );
          }

          const entry: DaemonProjectEntry = {
            id: `proj-${randomBytes(6).toString('hex')}`,
            name:
              typeof body.name === 'string' && body.name.trim().length > 0
                ? body.name.trim()
                : path.basename(realRoot),
            rootPath: realRoot,
            framework: detectProjectFramework(realRoot),
            lastOpenedAt: now,
          };
          projectsState.projects.push(entry);
          if (!projectsState.activeProjectId) {
            projectsState.activeProjectId = entry.id;
          }
          persistProjects();
          broadcastWs({
            type: 'projects:updated',
            activeProjectId: projectsState.activeProjectId,
            projects: projectsState.projects,
          });
          return jsonResponse(
            {
              ...entry,
              project: entry,
              activeProjectId: projectsState.activeProjectId,
            },
            201,
            originEval.headers,
          );
        }

        // 3h. POST /api/daemon/projects/:id/activate
        const activateMatch = /^\/api\/daemon\/projects\/([^/]+)\/activate$/.exec(pathname);
        if (method === 'POST' && activateMatch) {
          const projectId = decodeURIComponent(activateMatch[1]!);
          const found = projectsState.projects.find((p) => p.id === projectId);
          if (!found) {
            return errorResponse(404, `Project not found: ${projectId}`, originEval.headers);
          }
          projectsState.activeProjectId = found.id;
          found.lastOpenedAt = new Date().toISOString();
          persistProjects();
          broadcastWs({
            type: 'projects:activated',
            activeProjectId: found.id,
            project: found,
          });
          return jsonResponse(
            {
              ok: true,
              activeProjectId: found.id,
              project: found,
            },
            200,
            originEval.headers,
          );
        }

        // 3i. DELETE /api/daemon/projects/:id
        const deleteProjectMatch = /^\/api\/daemon\/projects\/([^/]+)$/.exec(pathname);
        if (method === 'DELETE' && deleteProjectMatch) {
          const projectId = decodeURIComponent(deleteProjectMatch[1]!);
          const idx = projectsState.projects.findIndex((p) => p.id === projectId);
          if (idx === -1) {
            return errorResponse(404, `Project not found: ${projectId}`, originEval.headers);
          }
          projectsState.projects.splice(idx, 1);
          if (projectsState.activeProjectId === projectId) {
            projectsState.activeProjectId = projectsState.projects[0]?.id ?? null;
          }
          persistProjects();
          broadcastWs({
            type: 'projects:updated',
            activeProjectId: projectsState.activeProjectId,
            projects: projectsState.projects,
          });
          return jsonResponse(
            {
              ok: true,
              deletedId: projectId,
              activeProjectId: projectsState.activeProjectId,
            },
            200,
            originEval.headers,
          );
        }

        // 3j. POST /api/daemon/native-verify
        if (method === 'POST' && pathname === DAEMON_ROUTES.NATIVE_VERIFY) {
          let body: Partial<DaemonNativeVerifyStartRequest>;
          try {
            body = (await req.json()) as Partial<DaemonNativeVerifyStartRequest>;
          } catch {
            return errorResponse(400, 'Invalid JSON request body', originEval.headers);
          }

          const backendProvider: NativeBackendProvider = body.backend ?? 'auto';
          if (!VALID_BACKENDS.has(backendProvider)) {
            return errorResponse(
              400,
              `Invalid backend "${String(backendProvider)}". Expected auto, local, remote, or xenoci.`,
              originEval.headers,
            );
          }

          const targetProjectId = body.projectId ?? projectsState.activeProjectId;
          if (!targetProjectId) {
            return errorResponse(
              400,
              'No projectId specified and no active project is registered',
              originEval.headers,
            );
          }
          const project = projectsState.projects.find((p) => p.id === targetProjectId);
          if (!project) {
            return errorResponse(404, `Project not found: ${targetProjectId}`, originEval.headers);
          }

          let profileRemoteUrl: string | undefined;
          let profileRemoteToken: string | undefined;
          if (typeof body.remoteProfileId === 'string' && body.remoteProfileId.trim().length > 0) {
            const profileId = body.remoteProfileId.trim();
            const profile = remoteWorkersState.profiles.find((p) => p.id === profileId);
            if (!profile) {
              return errorResponse(
                404,
                `Remote worker profile not found: ${profileId}`,
                originEval.headers,
              );
            }
            profileRemoteUrl = profile.url;
            profileRemoteToken = profile.token || undefined;
          }

          const remoteUrl =
            body.remoteUrl?.trim() ||
            profileRemoteUrl ||
            env.OPENPEACH_REMOTE_URL?.trim() ||
            undefined;
          const remoteToken =
            body.remoteToken?.trim() ||
            profileRemoteToken ||
            env.OPENPEACH_WORKER_TOKEN?.trim() ||
            undefined;
          const jobSecrets = getAllSecrets([remoteToken]);

          let resolved: ResolvedNativeBackend;
          try {
            resolved = await resolveBackendFn({
              backend: backendProvider,
              platform: 'ios',
              hostPlatform,
              remoteUrl,
              remoteToken,
              xenociOptions: {
                allowNpx: body.allowNpx,
                deviceBuild: body.deviceBuild,
              },
            });
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            const code =
              err instanceof NativeRouterUnavailableError ? err.code : 'BACKEND_RESOLUTION_FAILED';
            const status =
              code === 'REMOTE_URL_MISSING' || code === 'REMOTE_TOKEN_MISSING' ? 400 : 503;
            return errorResponse(status, msg, originEval.headers, code, jobSecrets);
          }

          const jobId = `nv-${randomBytes(8).toString('hex')}`;
          const outDir = path.join(stateDir, 'jobs', jobId);
          fs.mkdirSync(outDir, { recursive: true, mode: 0o700 });

          const abortController = new AbortController();
          const job: DaemonNativeVerifyJob = {
            jobId,
            projectId: project.id,
            projectDir: project.rootPath,
            resolvedBackend: resolved.mode,
            outDir,
            abortController,
            status: 'running',
            terminalEventEmitted: false,
            events: [],
            subscribers: new Set(),
            secrets: jobSecrets,
          };
          jobs.set(jobId, job);

          logSafe(`Started native-verify job ${jobId} (${resolved.mode})`, jobSecrets);

          // Execute verification asynchronously so POST returns immediately with jobId.
          void (async () => {
            try {
              const report = await resolved.backend.verify(
                {
                  projectDir: project.rootPath,
                  platform: 'ios',
                  scheme: body.scheme,
                  device: body.device,
                  profile: Boolean(body.profile),
                  outDir,
                  signal: abortController.signal,
                },
                (evt) => {
                  if (job.status !== 'running' || job.terminalEventEmitted) {
                    return;
                  }
                  if (evt.type === 'complete' && evt.report) {
                    job.report = evt.report;
                    job.status = 'completed';
                  }
                  pushJobEvent(job, evt);
                },
              );

              if (job.status === 'running') {
                if (abortController.signal.aborted) {
                  job.status = 'cancelled';
                  pushJobEvent(job, {
                    type: 'error',
                    message: 'Native verification job cancelled',
                    timestampMs: Date.now(),
                  });
                } else {
                  job.report = report;
                  job.status = 'completed';
                  pushJobEvent(job, {
                    type: 'complete',
                    message: report.passed
                      ? 'Native verification passed'
                      : 'Native verification failed',
                    timestampMs: Date.now(),
                    report,
                  });
                }
              }
            } catch (err) {
              const rawMsg = err instanceof Error ? err.message : String(err);
              const isCancelled =
                abortController.signal.aborted ||
                (err instanceof Error && err.name === 'AbortError');
              if (job.status === 'running') {
                job.status = isCancelled ? 'cancelled' : 'failed';
              }
              pushJobEvent(job, {
                type: 'error',
                message: isCancelled
                  ? 'Native verification job cancelled'
                  : redactDaemonSecrets(redactSecret(rawMsg, token), getAllSecrets(job.secrets)),
                timestampMs: Date.now(),
              });
            } finally {
              finishJobSubscribers(job);
            }
          })();

          const startResponse: DaemonNativeVerifyStartResponse = {
            jobId,
            resolvedBackend: resolved.mode,
          };
          return jsonResponse(startResponse, 202, originEval.headers);
        }

        // 3k. GET /api/daemon/native-verify/:jobId/stream
        const streamMatch = /^\/api\/daemon\/native-verify\/([^/]+)\/stream$/.exec(pathname);
        if (method === 'GET' && streamMatch) {
          const jobId = decodeURIComponent(streamMatch[1]!);
          const job = jobs.get(jobId);
          if (!job) {
            return errorResponse(404, `Native verification job not found: ${jobId}`, originEval.headers);
          }

          const encoder = new TextEncoder();
          let listener: ((evt: NativeVerifyProgressEvent | null) => void) | null = null;

          const stream = new ReadableStream<Uint8Array>({
            start(controller) {
              // Replay buffered events first.
              for (const evt of job.events) {
                controller.enqueue(encoder.encode(`${JSON.stringify(evt)}\n`));
              }
              if (job.status !== 'running') {
                controller.close();
                return;
              }
              listener = (evt) => {
                if (evt === null) {
                  try {
                    controller.close();
                  } catch {
                    // Already closed.
                  }
                  return;
                }
                try {
                  controller.enqueue(encoder.encode(`${JSON.stringify(evt)}\n`));
                } catch {
                  if (listener) {
                    job.subscribers.delete(listener);
                  }
                }
              };
              job.subscribers.add(listener);
            },
            cancel() {
              if (listener) {
                job.subscribers.delete(listener);
              }
            },
          });

          return new Response(stream, {
            status: 200,
            headers: {
              'Content-Type': DAEMON_STREAM_CONTENT_TYPE,
              'Cache-Control': 'no-cache',
              ...originEval.headers,
            },
          });
        }

        // 3l. DELETE /api/daemon/native-verify/:jobId
        const deleteJobMatch = /^\/api\/daemon\/native-verify\/([^/]+)$/.exec(pathname);
        if (method === 'DELETE' && deleteJobMatch) {
          const jobId = decodeURIComponent(deleteJobMatch[1]!);
          const job = jobs.get(jobId);
          if (!job) {
            return errorResponse(404, `Native verification job not found: ${jobId}`, originEval.headers);
          }
          if (job.status === 'running' && !job.terminalEventEmitted) {
            job.status = 'cancelled';
            pushJobEvent(job, {
              type: 'error',
              message: 'Native verification job cancelled',
              timestampMs: Date.now(),
            });
            finishJobSubscribers(job);
            job.abortController.abort();
          }
          return jsonResponse(
            {
              ok: true,
              jobId,
              status: job.status,
            },
            200,
            originEval.headers,
          );
        }

        return errorResponse(404, `Unknown daemon API route: ${method} ${pathname}`, originEval.headers);
      }

      // 4. GET / or /index.html -> Browser Studio UI with injected window.__OPENPEACH_DAEMON__
      if ((method === 'GET' || method === 'HEAD') && (pathname === '/' || pathname === '/index.html')) {
        const indexPath = path.join(webPublicDir, 'index.html');
        if (!fs.existsSync(indexPath)) {
          return errorResponse(404, 'Browser Studio index.html not found');
        }
        const rawHtml = fs.readFileSync(indexPath, 'utf8');
        const injected = injectDaemonBootstrapHtml(rawHtml, {
          baseUrl,
          token,
          version: DAEMON_PROTOCOL_VERSION,
        });
        return new Response(method === 'HEAD' ? null : injected, {
          status: 200,
          headers: {
            'Content-Type': 'text/html; charset=utf-8',
            'Cache-Control': 'no-store',
          },
        });
      }

      // 5. Static assets from packages/web/public (path-confined)
      if (method === 'GET' || method === 'HEAD') {
        if (rawPathname.includes('..') || rawPathname.toLowerCase().includes('%2e%2e')) {
          return errorResponse(400, 'Invalid static asset path');
        }
        let decodedRel: string;
        try {
          decodedRel = decodeURIComponent(pathname.replace(/^\/+/, ''));
        } catch {
          return errorResponse(400, 'Invalid URL encoding');
        }
        const resolvedStatic = resolveConfinedPath(webPublicDir, decodedRel);
        if (!resolvedStatic) {
          return errorResponse(400, 'Invalid static asset path');
        }
        if (fs.existsSync(resolvedStatic) && fs.statSync(resolvedStatic).isFile()) {
          const data = method === 'HEAD' ? null : fs.readFileSync(resolvedStatic);
          return new Response(data, {
            status: 200,
            headers: {
              'Content-Type': getMimeType(resolvedStatic),
              'Cache-Control': 'no-cache',
            },
          });
        }
      }

      return errorResponse(404, `Not found: ${pathname}`);
    },
  });

  actualPort = server.port ?? requestedPort;
  baseUrl = `http://${bindHost}:${actualPort}`;

  // Persist active port, host, pid, and token into daemon.json (0o600).
  const updatedState: DaemonStateFile = {
    version: DAEMON_PROTOCOL_VERSION,
    token,
    port: actualPort,
    host: bindHost,
    pid: process.pid,
    createdAt: persistedState.createdAt,
    updatedAt: new Date().toISOString(),
  };
  atomicWriteJson(statePath, updatedState, 0o600);

  let cleanedUp = false;
  const beginGracefulCleanup = (): void => {
    if (cleanedUp) {
      return;
    }
    cleanedUp = true;

    for (const job of jobs.values()) {
      if (job.status === 'running') {
        job.status = 'cancelled';
        job.abortController.abort();
      }
      finishJobSubscribers(job);
    }

    for (const ws of wsClients) {
      try {
        ws.close(1001, 'Daemon shutting down');
      } catch {
        // Ignore close errors.
      }
    }
    wsClients.clear();

    // Clear active PID in state file while preserving pairing token.
    try {
      if (fs.existsSync(statePath)) {
        const nextState: DaemonStateFile = {
          version: DAEMON_PROTOCOL_VERSION,
          token,
          port: actualPort,
          host: bindHost,
          createdAt: updatedState.createdAt,
          updatedAt: new Date().toISOString(),
        };
        atomicWriteJson(statePath, nextState, 0o600);
      }
    } catch {
      // Best-effort state cleanup on shutdown.
    }
  };

  let resolveStopped: (() => void) | null = null;
  const stoppedPromise = new Promise<void>((resolve) => {
    resolveStopped = resolve;
  });

  let stopped = false;
  const stop = async (): Promise<void> => {
    if (stopped) {
      return;
    }
    stopped = true;
    beginGracefulCleanup();

    try {
      server.stop(true);
    } catch {
      // Ignore already-stopped errors.
    }

    resolveStopped?.();
  };

  return {
    server,
    host: bindHost,
    port: actualPort,
    baseUrl,
    token,
    stateDir,
    statePath,
    projectsPath,
    remoteWorkersPath,
    stopped: stoppedPromise,
    stop,
  };
}

// ---------------------------------------------------------------------------
// CLI Command Runner (`openpeach daemon ...`)
// ---------------------------------------------------------------------------

export interface RunDaemonCommandDeps {
  stdout?: (text: string) => void;
  stderr?: (text: string) => void;
  env?: Record<string, string | undefined>;
  autostartOptions?: AutostartInstallOptions;
  startServer?: typeof startDaemonServer;
  openBrowser?: (url: string) => void;
}

function defaultOpenBrowser(url: string): void {
  if (process.platform === 'win32') {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return;
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return;
    }
    if (/["\r\n\0]/.test(parsed.href)) {
      return;
    }
    try {
      const child = spawn(
        process.env.ComSpec || 'cmd.exe',
        ['/d', '/c', 'start', '""', `"${parsed.href}"`],
        {
          detached: true,
          stdio: 'ignore',
          windowsHide: true,
          windowsVerbatimArguments: true,
        },
      );
      child.on('error', () => {
        // Ignore asynchronous launch failures.
      });
      child.unref();
    } catch {
      // Best-effort browser launch.
    }
    return;
  }

  const cmd = process.platform === 'darwin' ? 'open' : 'xdg-open';
  if (process.platform === 'linux' && typeof Bun !== 'undefined' && Bun.which(cmd) === null) {
    return;
  }
  try {
    const child = spawn(cmd, [url], {
      detached: true,
      stdio: 'ignore',
    });
    child.on('error', () => {
      // Ignore asynchronous ENOENT/launch failures (e.g. headless Linux without xdg-open).
    });
    child.unref();
  } catch {
    // Best-effort browser launch.
  }
}

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    return code === 'EPERM';
  }
}

function readDaemonStateIfExists(statePath: string): DaemonStateFile | null {
  if (!fs.existsSync(statePath)) {
    return null;
  }
  try {
    return JSON.parse(fs.readFileSync(statePath, 'utf8')) as DaemonStateFile;
  } catch {
    return null;
  }
}

export async function runDaemonCommand(
  args: readonly string[],
  deps: RunDaemonCommandDeps = {},
): Promise<number> {
  const stdout = deps.stdout ?? ((line: string) => console.log(line));
  const stderr = deps.stderr ?? ((line: string) => console.error(line));
  const env = deps.env ?? process.env;

  let parsed: ParsedDaemonArgs;
  try {
    parsed = parseDaemonArgs(args);
  } catch (err) {
    const exitCode = err instanceof DaemonCliError ? err.exitCode : 2;
    const msg = err instanceof Error ? err.message : String(err);
    stderr(redactDaemonSecrets(msg));
    return exitCode;
  }

  if (parsed.subcommand === 'help') {
    stdout(DAEMON_USAGE);
    return 0;
  }

  const stateDir = path.resolve(parsed.stateDir ?? resolveDefaultDaemonStateDir(env));
  const statePath = path.join(stateDir, 'daemon.json');

  if (parsed.subcommand === 'install') {
    try {
      const result = await installDaemonAutostart({
        ...deps.autostartOptions,
        port: parsed.port,
        dryRun: parsed.dryRun,
        env,
      });
      if (parsed.dryRun) {
        stdout(
          JSON.stringify(
            {
              ok: true,
              dryRun: true,
              platform: result.platform,
              serviceName: result.serviceName,
              targetPath: result.targetPath,
              plannedCommands: result.plannedCommands,
              content: result.content,
            },
            null,
            2,
          ),
        );
      } else {
        stdout(`Installed ${result.serviceName} at ${result.targetPath}`);
      }
      return 0;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      stderr(redactDaemonSecrets(msg));
      return err instanceof AutostartError ? 1 : 1;
    }
  }

  if (parsed.subcommand === 'uninstall') {
    try {
      const result = await uninstallDaemonAutostart({
        ...deps.autostartOptions,
        dryRun: parsed.dryRun,
        env,
      });
      if (parsed.dryRun) {
        stdout(
          JSON.stringify(
            {
              ok: true,
              dryRun: true,
              platform: result.platform,
              serviceName: result.serviceName,
              targetPath: result.targetPath,
              plannedCommands: result.plannedCommands,
            },
            null,
            2,
          ),
        );
      } else {
        stdout(`Uninstalled ${result.serviceName} (${result.targetPath})`);
      }
      return 0;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      stderr(redactDaemonSecrets(msg));
      return 1;
    }
  }

  if (parsed.subcommand === 'status') {
    const state = readDaemonStateIfExists(statePath);
    const running = Boolean(state?.pid && isPidAlive(state.pid));
    const statusPayload = {
      running,
      version: DAEMON_PROTOCOL_VERSION,
      host: state?.host ?? DEFAULT_DAEMON_HOST,
      port: state?.port ?? DEFAULT_DAEMON_PORT,
      pid: running ? state?.pid ?? null : null,
      baseUrl: running
        ? `http://${state?.host ?? DEFAULT_DAEMON_HOST}:${state?.port ?? DEFAULT_DAEMON_PORT}`
        : null,
      statePath,
      tokenConfigured: Boolean(state?.token),
    };
    if (parsed.json) {
      stdout(JSON.stringify(statusPayload, null, 2));
    } else if (running) {
      stdout(
        `OpenPeach daemon is running at ${statusPayload.baseUrl} (pid ${statusPayload.pid})`,
      );
    } else {
      stdout('OpenPeach daemon is not running.');
    }
    return 0;
  }

  if (parsed.subcommand === 'stop') {
    const state = readDaemonStateIfExists(statePath);
    if (!state?.pid || !isPidAlive(state.pid)) {
      stdout('OpenPeach daemon is not running.');
      return 0;
    }
    // On Windows, `process.kill(pid, 'SIGTERM')` hard-kills via TerminateProcess, skipping
    // graceful cleanup. Request graceful HTTP shutdown first when loopback state is available.
    let gracefulRequested = false;
    if (process.platform === 'win32' && state.host && state.port && state.token) {
      try {
        const res = await fetch(`http://${state.host}:${state.port}/api/daemon/shutdown`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${state.token}` },
          signal: AbortSignal.timeout(1500),
        });
        gracefulRequested = res.ok;
      } catch {
        gracefulRequested = false;
      }
    }
    if (!gracefulRequested && isPidAlive(state.pid)) {
      try {
        process.kill(state.pid, 'SIGTERM');
      } catch (err) {
        const code = (err as NodeJS.ErrnoException)?.code;
        if (code !== 'ESRCH') {
          const msg = err instanceof Error ? err.message : String(err);
          stderr(`Failed to stop daemon pid ${state.pid}: ${redactDaemonSecrets(msg)}`);
          return 1;
        }
      }
    }
    // When graceful HTTP shutdown succeeded, the daemon has already atomically cleared its PID
    // in daemon.json before replying 200; skip duplicate concurrent writes on Windows.
    if (!gracefulRequested) {
      const nextState: DaemonStateFile = {
        version: DAEMON_PROTOCOL_VERSION,
        token: state.token,
        port: state.port,
        host: state.host,
        createdAt: state.createdAt,
        updatedAt: new Date().toISOString(),
      };
      atomicWriteJson(statePath, nextState, 0o600);
    }
    stdout(`Stopped OpenPeach daemon (pid ${state.pid}).`);
    return 0;
  }

  // `start` subcommand
  const startServerFn = deps.startServer ?? startDaemonServer;
  const secrets = parsed.token ? [parsed.token] : [];

  if (!parsed.foreground && !deps.startServer) {
    // Spawn detached background foreground worker so CLI returns immediately.
    const cliEntry = path.resolve(import.meta.dir, '../cli.ts');
    const childArgs = [
      cliEntry,
      'daemon',
      'start',
      '--foreground',
      '--port',
      String(parsed.port),
      '--state-dir',
      stateDir,
    ];
    if (parsed.token) {
      childArgs.push('--token', parsed.token);
    }
    for (const origin of parsed.allowOrigins) {
      childArgs.push('--allow-origin', origin);
    }
    const child = spawn(process.execPath, childArgs, {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      env,
    });
    child.on('error', () => {
      // Prevent unhandled ChildProcess error event on spawn failure.
    });
    child.unref();
    const url = `http://${DEFAULT_DAEMON_HOST}:${parsed.port}`;
    stdout(`Started OpenPeach daemon in background at ${url} (pid ${child.pid ?? 'unknown'})`);
    if (parsed.open) {
      (deps.openBrowser ?? defaultOpenBrowser)(url);
    }
    return 0;
  }

  let handle: DaemonServerHandle;
  try {
    handle = await startServerFn({
      port: parsed.port,
      host: parsed.host,
      token: parsed.token,
      allowedOrigins: parsed.allowOrigins,
      stateDir,
      env,
      onLog: (msg) => stdout(msg),
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    stderr(redactDaemonSecrets(msg, secrets));
    return err instanceof DaemonCliError ? err.exitCode : 1;
  }

  stdout(`OpenPeach daemon listening on ${handle.baseUrl} (state: ${handle.statePath})`);
  if (parsed.open) {
    (deps.openBrowser ?? defaultOpenBrowser)(handle.baseUrl);
  }

  // If custom startServer was injected (e.g., unit tests), return immediately.
  if (deps.startServer) {
    return 0;
  }

  // Keep foreground process alive until SIGINT / SIGTERM or HTTP `/api/daemon/shutdown`.
  await new Promise<void>((resolve) => {
    let finished = false;
    const done = () => {
      if (finished) return;
      finished = true;
      process.off('SIGINT', shutdown);
      process.off('SIGTERM', shutdown);
      resolve();
    };
    const shutdown = () => {
      void handle.stop().finally(done);
    };
    process.once('SIGINT', shutdown);
    process.once('SIGTERM', shutdown);
    void handle.stopped.then(done);
  });

  return 0;
}
