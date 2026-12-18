/**
 * @openpeach/cli — Persistent Localhost Multi-Project Bridge Daemon (`openpeach daemon`)
 *
 * Serves the Hybrid Browser Studio UI directly on `127.0.0.1:<port>` AND
 * accepts Private Network Access (PNA) cross-origin connections from allowlisted
 * hosted Studio origins (`https://indosaram.github.io`, `https://app.openpeach.dev`,
 * plus configurable `--allow-origin`).
 *
 * Security invariants:
 * - Binds strictly to `127.0.0.1` (non-loopback `--host` rejected with exit code 2).
 * - Enforces `isAllowedLoopbackHostHeader` on EVERY HTTP and WS route (`403` on
 *   DNS-rebinding `Host` headers, including `GET /` before injecting bootstrap config).
 * - Enforces `evaluateOriginAndPna` + `verifyHttpBearerToken` (Bearer-only, SHA-256 +
 *   `timingSafeEqual`) on `/api/daemon/*`.
 * - Enforces `evaluateOriginAndPna` + `verifyWsAuthToken` (Bearer, redacted `?token=`,
 *   or `Sec-WebSocket-Protocol: openpeach-token.<token>`) on `/ws`.
 * - Redacts all tokens via `redactDaemonSecrets` / `redactSecret` in logs, NDJSON
 *   events, status output, and JSON error responses.
 * - Confines project registration strictly to `fs.realpathSync`-validated directories
 *   (`400` on missing/non-directory paths) and confines native verify artifact downloads
 *   strictly inside each job's canonicalized artifact directory (`400` on traversal).
 */

import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Server, ServerWebSocket } from 'bun';
import {
  resolveBundledFontsDir,
  resolveCanvasKitPaths,
  resolveDefaultFontPath,
  resolveWebPublicDir,
} from '../../../core/src/index.ts';
import {
  NativeRouterUnavailableError,
  resolveNativeVerifyBackend,
  type ResolveNativeBackendOptions,
  type ResolvedNativeBackend,
} from '../../../qa/src/native-router.ts';
import {
  type NativeBackendProvider,
  type NativeExecutionMode,
  type NativeVerifyBackend,
  type NativeVerifyProgressEvent,
  type NativeVerifyReport,
  type NativeVerifyRequest,
} from '../../../qa/src/native-verify-types.ts';
import { redactSecret } from '../../../qa/src/pr-comment.ts';
import {
  AutostartError,
  installDaemonAutostart,
  uninstallDaemonAutostart,
  type AutostartInstallOptions,
  type AutostartInstallResult,
  type AutostartUninstallResult,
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
  type DaemonHealthResponse,
  type DaemonNativeVerifyStartRequest,
  type DaemonNativeVerifyStartResponse,
  type DaemonProjectEntry,
  type DaemonProjectListResponse,
  type DaemonRegisterProjectRequest,
  type DaemonStateFile,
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
// Constants & Usage
// ---------------------------------------------------------------------------

const JOB_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;
const PROJECT_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;
const VALID_NATIVE_BACKENDS = new Set<NativeBackendProvider>([
  'auto',
  'local',
  'remote',
  'xenoci',
]);
const DAEMON_WS_TOPIC = 'openpeach-daemon';
const DEFAULT_STOP_TIMEOUT_MS = 5_000;

export const DAEMON_USAGE = `Usage:
  openpeach daemon <subcommand> [options]

Subcommands:
  start       Start the persistent localhost multi-project bridge daemon
  stop        Stop the running daemon gracefully (SIGTERM)
  status      Inspect daemon status, port, registered projects, and host capabilities
  install     Register user-level OS autostart service (launchd / systemd / Task Scheduler)
  uninstall   Remove user-level OS autostart service

Start Options:
  --port <n>               Loopback port to listen on (default: ${DEFAULT_DAEMON_PORT})
  --host <addr>            Loopback bind host (must be 127.0.0.1 / localhost; default: ${DEFAULT_DAEMON_HOST})
  --foreground             Run in the foreground instead of spawning a background process
  --token <secret>         Override pairing token (or OPENPEACH_DAEMON_TOKEN, min ${MIN_DAEMON_TOKEN_LENGTH} chars)
  --allow-origin <origin>  Additional allowlisted hosted Studio origin (repeatable)
  --state-dir <dir>        Daemon state directory (default: ~/.config/openpeach)
  --open                   Open Browser Studio in the default browser after starting

Status / Stop / Install Options:
  --json                   Output status as machine-readable JSON (status)
  --dry-run                Preview autostart service file & commands without applying (install/uninstall)
  --state-dir <dir>        Daemon state directory (default: ~/.config/openpeach)
  -h, --help               Show this help message`;

// ---------------------------------------------------------------------------
// Error & CLI Parsing Types
// ---------------------------------------------------------------------------

export type DaemonSubcommand = 'start' | 'stop' | 'status' | 'install' | 'uninstall';

export class DaemonCommandError extends Error {
  readonly exitCode: number;

  constructor(message: string, exitCode = 2) {
    super(message);
    this.name = 'DaemonCommandError';
    this.exitCode = exitCode;
  }
}

export interface ParsedDaemonArgs {
  help: boolean;
  subcommand: DaemonSubcommand | null;
  port: number;
  host: string;
  foreground: boolean;
  token?: string;
  allowOrigins: string[];
  open: boolean;
  json: boolean;
  dryRun: boolean;
  stateDir: string;
  stopTimeoutMs: number;
}

const VALUE_FLAGS = new Set([
  '--port',
  '--host',
  '--token',
  '--allow-origin',
  '--state-dir',
  '--timeout-ms',
]);

function defaultStateDir(env: Record<string, string | undefined>): string {
  const fromEnv = env.OPENPEACH_DAEMON_STATE_DIR?.trim();
  if (fromEnv) {
    return path.resolve(fromEnv);
  }
  return path.join(os.homedir(), '.config', 'openpeach');
}

function validateAllowedOrigin(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed || trimmed === '*' || trimmed === 'null') {
    throw new DaemonCommandError(
      `Invalid --allow-origin "${raw}": expected an explicit http(s) origin (e.g. https://studio.example.com).`,
      2,
    );
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new DaemonCommandError(
      `Invalid --allow-origin "${raw}": must be a valid URL origin.`,
      2,
    );
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new DaemonCommandError(
      `Invalid --allow-origin "${raw}": protocol must be http: or https:.`,
      2,
    );
  }
  return parsed.origin;
}

/**
 * Parses `openpeach daemon <subcommand> [options]` arguments.
 * Rejects non-loopback `--host`, invalid ports, short tokens, invalid origins,
 * and unknown flags with `DaemonCommandError(..., 2)`.
 */
export function parseDaemonArgs(
  cliArgs: string[],
  env: Record<string, string | undefined> = process.env,
): ParsedDaemonArgs {
  let help = false;
  let subcommand: DaemonSubcommand | null = null;
  let port = DEFAULT_DAEMON_PORT;
  let portProvided = false;
  let host = DEFAULT_DAEMON_HOST;
  let foreground = false;
  let token = env.OPENPEACH_DAEMON_TOKEN?.trim() || undefined;
  const allowOrigins: string[] = [];
  let open = false;
  let json = false;
  let dryRun = false;
  let stateDir = defaultStateDir(env);
  let stopTimeoutMs = DEFAULT_STOP_TIMEOUT_MS;

  for (let i = 0; i < cliArgs.length; i++) {
    const arg = cliArgs[i]!;
    if (arg === '-h' || arg === '--help') {
      help = true;
      continue;
    }

    if (!arg.startsWith('-') && subcommand === null) {
      if (
        arg === 'start' ||
        arg === 'stop' ||
        arg === 'status' ||
        arg === 'install' ||
        arg === 'uninstall'
      ) {
        subcommand = arg;
        continue;
      }
      throw new DaemonCommandError(
        `Unknown daemon subcommand "${arg}".\n${DAEMON_USAGE}`,
        2,
      );
    }

    if (arg === '--foreground') {
      foreground = true;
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

    let flagName = arg;
    let flagValue: string | undefined;
    const eqIdx = arg.indexOf('=');
    if (arg.startsWith('--') && eqIdx > 0) {
      flagName = arg.slice(0, eqIdx);
      flagValue = arg.slice(eqIdx + 1);
    } else if (VALUE_FLAGS.has(arg)) {
      const next = cliArgs[i + 1];
      if (next === undefined || next.startsWith('-')) {
        throw new DaemonCommandError(`Missing value for ${arg}.\n${DAEMON_USAGE}`, 2);
      }
      flagValue = next;
      i++;
    } else {
      throw new DaemonCommandError(`Unknown option "${arg}".\n${DAEMON_USAGE}`, 2);
    }

    if (!VALUE_FLAGS.has(flagName)) {
      throw new DaemonCommandError(`Unknown option "${flagName}".\n${DAEMON_USAGE}`, 2);
    }

    if (flagValue === undefined || flagValue.length === 0) {
      throw new DaemonCommandError(`Missing value for ${flagName}.\n${DAEMON_USAGE}`, 2);
    }

    switch (flagName) {
      case '--port': {
        const parsedPort = Number(flagValue);
        if (!Number.isInteger(parsedPort) || parsedPort < 0 || parsedPort > 65535) {
          throw new DaemonCommandError(
            `Invalid --port "${flagValue}": expected an integer between 0 and 65535.`,
            2,
          );
        }
        port = parsedPort;
        portProvided = true;
        break;
      }
      case '--host': {
        if (!isLoopbackHost(flagValue)) {
          throw new DaemonCommandError(
            `Security error: openpeach daemon must bind to loopback (127.0.0.1) only; non-loopback --host "${flagValue}" is forbidden.`,
            2,
          );
        }
        host = DEFAULT_DAEMON_HOST;
        break;
      }
      case '--token': {
        token = flagValue.trim();
        break;
      }
      case '--allow-origin': {
        for (const piece of flagValue.split(',')) {
          if (piece.trim().length > 0) {
            allowOrigins.push(validateAllowedOrigin(piece));
          }
        }
        break;
      }
      case '--state-dir': {
        stateDir = path.resolve(flagValue);
        break;
      }
      case '--timeout-ms': {
        const parsedTimeout = Number(flagValue);
        if (!Number.isFinite(parsedTimeout) || parsedTimeout <= 0) {
          throw new DaemonCommandError(
            `Invalid --timeout-ms "${flagValue}": expected a positive number.`,
            2,
          );
        }
        stopTimeoutMs = Math.trunc(parsedTimeout);
        break;
      }
    }
  }

  if (help) {
    return {
      help: true,
      subcommand,
      port,
      host,
      foreground,
      token,
      allowOrigins,
      open,
      json,
      dryRun,
      stateDir,
      stopTimeoutMs,
    };
  }

  if (subcommand === null) {
    throw new DaemonCommandError(`Missing daemon subcommand.\n${DAEMON_USAGE}`, 2);
  }

  if (token !== undefined && token.length < MIN_DAEMON_TOKEN_LENGTH) {
    throw new DaemonCommandError(
      `Daemon pairing token must be at least ${MIN_DAEMON_TOKEN_LENGTH} characters long (received ${token.length} characters).`,
      2,
    );
  }

  if (subcommand === 'install' && portProvided && port === 0) {
    throw new DaemonCommandError(
      'Invalid --port "0" for install: autostart requires a fixed port between 1 and 65535.',
      2,
    );
  }

  return {
    help: false,
    subcommand,
    port,
    host,
    foreground,
    token,
    allowOrigins,
    open,
    json,
    dryRun,
    stateDir,
    stopTimeoutMs,
  };
}

// ---------------------------------------------------------------------------
// Persisted Daemon State & Project Registry Helpers
// ---------------------------------------------------------------------------

interface PersistedProjectsFile {
  version: typeof DAEMON_PROTOCOL_VERSION;
  activeProjectId: string | null;
  projects: DaemonProjectEntry[];
}

function writeJsonAtomic(filePath: string, payload: unknown, mode = 0o600): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmpPath = `${filePath}.tmp.${process.pid}.${randomBytes(6).toString('hex')}`;
  try {
    fs.writeFileSync(tmpPath, `${JSON.stringify(payload, null, 2)}\n`, {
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
      // Best-effort temp cleanup
    }
    throw err;
  }
}

function readDaemonStateIfExists(statePath: string): DaemonStateFile | null {
  if (!fs.existsSync(statePath)) {
    return null;
  }
  try {
    const raw = fs.readFileSync(statePath, 'utf8');
    const parsed = JSON.parse(raw) as Partial<DaemonStateFile>;
    if (
      parsed &&
      parsed.version === DAEMON_PROTOCOL_VERSION &&
      typeof parsed.token === 'string' &&
      parsed.token.length >= MIN_DAEMON_TOKEN_LENGTH
    ) {
      return parsed as DaemonStateFile;
    }
  } catch {
    // Ignore unreadable/corrupt state
  }
  return null;
}

export function detectProjectFramework(rootPath: string): string {
  try {
    const pkgPath = path.join(rootPath, 'package.json');
    if (fs.existsSync(pkgPath)) {
      const raw = fs.readFileSync(pkgPath, 'utf8');
      const pkg = JSON.parse(raw) as {
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
      };
      const deps = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) };
      if ('expo' in deps) return 'expo';
      if ('react-native' in deps) return 'react-native';
      if ('@tauri-apps/api' in deps || '@tauri-apps/cli' in deps) return 'tauri';
      return 'web';
    }
  } catch {
    // Fall through to filesystem markers
  }

  try {
    const entries = fs.readdirSync(rootPath);
    if (
      entries.some((e) => e.endsWith('.xcodeproj') || e.endsWith('.xcworkspace')) ||
      entries.includes('Package.swift')
    ) {
      return 'swiftui';
    }
    if (
      entries.includes('build.gradle') ||
      entries.includes('build.gradle.kts') ||
      entries.includes('settings.gradle') ||
      entries.includes('settings.gradle.kts')
    ) {
      return 'android';
    }
  } catch {
    // Ignore unreadable directory entries
  }

  return 'unknown';
}

export function validateProjectDirectory(rawRootPath: string): string {
  if (typeof rawRootPath !== 'string' || rawRootPath.trim().length === 0) {
    throw new DaemonCommandError('Bad Request: rootPath must be a non-empty directory path.', 400);
  }
  if (rawRootPath.includes('\0')) {
    throw new DaemonCommandError('Bad Request: rootPath contains invalid null byte.', 400);
  }

  let realPath: string;
  try {
    realPath = fs.realpathSync(rawRootPath.trim());
  } catch {
    throw new DaemonCommandError(
      `Bad Request: project path does not exist or is not accessible: ${rawRootPath}`,
      400,
    );
  }

  let stat: fs.Stats;
  try {
    stat = fs.statSync(realPath);
  } catch {
    throw new DaemonCommandError(
      `Bad Request: unable to stat project path: ${rawRootPath}`,
      400,
    );
  }

  if (!stat.isDirectory()) {
    throw new DaemonCommandError(
      `Bad Request: project path must be a directory: ${rawRootPath}`,
      400,
    );
  }

  return realPath;
}

export class ProjectRegistry {
  readonly projectsFilePath: string;
  private activeProjectId: string | null = null;
  private projects: DaemonProjectEntry[] = [];

  constructor(projectsFilePath: string) {
    this.projectsFilePath = projectsFilePath;
    this.load();
  }

  private load(): void {
    if (!fs.existsSync(this.projectsFilePath)) {
      return;
    }
    try {
      const raw = fs.readFileSync(this.projectsFilePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<PersistedProjectsFile>;
      if (parsed && Array.isArray(parsed.projects)) {
        this.projects = parsed.projects.filter(
          (entry): entry is DaemonProjectEntry =>
            typeof entry === 'object' &&
            entry !== null &&
            typeof entry.id === 'string' &&
            typeof entry.name === 'string' &&
            typeof entry.rootPath === 'string' &&
            typeof entry.framework === 'string' &&
            typeof entry.lastOpenedAt === 'string',
        );
        const active =
          typeof parsed.activeProjectId === 'string' &&
          this.projects.some((p) => p.id === parsed.activeProjectId)
            ? parsed.activeProjectId
            : null;
        this.activeProjectId = active;
      }
    } catch {
      this.projects = [];
      this.activeProjectId = null;
    }
  }

  private persist(): void {
    const payload: PersistedProjectsFile = {
      version: DAEMON_PROTOCOL_VERSION,
      activeProjectId: this.activeProjectId,
      projects: this.projects,
    };
    writeJsonAtomic(this.projectsFilePath, payload, 0o600);
  }

  list(): DaemonProjectListResponse {
    return {
      activeProjectId: this.activeProjectId,
      projects: this.projects.map((p) => ({ ...p })),
    };
  }

  getActiveProjectId(): string | null {
    return this.activeProjectId;
  }

  getById(id: string): DaemonProjectEntry | undefined {
    const found = this.projects.find((p) => p.id === id);
    return found ? { ...found } : undefined;
  }

  register(req: DaemonRegisterProjectRequest): { entry: DaemonProjectEntry; created: boolean } {
    const realPath = validateProjectDirectory(req.rootPath);
    const now = new Date().toISOString();
    const framework = detectProjectFramework(realPath);
    const derivedName =
      typeof req.name === 'string' && req.name.trim().length > 0
        ? req.name.trim()
        : path.basename(realPath) || 'project';

    const existing = this.projects.find((p) => p.rootPath === realPath);
    if (existing) {
      if (typeof req.name === 'string' && req.name.trim().length > 0) {
        existing.name = req.name.trim();
      }
      existing.framework = framework;
      existing.lastOpenedAt = now;
      this.persist();
      return { entry: { ...existing }, created: false };
    }

    const entry: DaemonProjectEntry = {
      id: `proj_${randomBytes(6).toString('hex')}`,
      name: derivedName,
      rootPath: realPath,
      framework,
      lastOpenedAt: now,
    };
    this.projects.push(entry);
    this.persist();
    return { entry: { ...entry }, created: true };
  }

  setActive(id: string): DaemonProjectEntry | null {
    const entry = this.projects.find((p) => p.id === id);
    if (!entry) {
      return null;
    }
    validateProjectDirectory(entry.rootPath);
    entry.framework = detectProjectFramework(entry.rootPath);
    entry.lastOpenedAt = new Date().toISOString();
    this.activeProjectId = entry.id;
    this.persist();
    return { ...entry };
  }

  remove(id: string): { removed: boolean; wasActive: boolean } {
    const idx = this.projects.findIndex((p) => p.id === id);
    if (idx === -1) {
      return { removed: false, wasActive: false };
    }
    this.projects.splice(idx, 1);
    const wasActive = this.activeProjectId === id;
    if (wasActive) {
      this.activeProjectId = null;
    }
    this.persist();
    return { removed: true, wasActive };
  }
}

// ---------------------------------------------------------------------------
// Artifact Path Confinement & MIME Helpers
// ---------------------------------------------------------------------------

function isSafeArtifactName(name: string): boolean {
  if (!name || name === '.' || name === '..') return false;
  if (name.includes('/') || name.includes('\\') || name.includes('\0')) return false;
  if (name.includes('..')) return false;
  return true;
}

function getArtifactMimeType(fileName: string): string {
  const ext = path.extname(fileName).toLowerCase();
  switch (ext) {
    case '.png':
      return 'image/png';
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg';
    case '.webp':
      return 'image/webp';
    case '.svg':
      return 'image/svg+xml';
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

function getStaticMimeType(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  switch (ext) {
    case '.html':
      return 'text/html; charset=utf-8';
    case '.js':
    case '.mjs':
      return 'application/javascript; charset=utf-8';
    case '.css':
      return 'text/css; charset=utf-8';
    case '.json':
    case '.webmanifest':
      return 'application/json; charset=utf-8';
    case '.wasm':
      return 'application/wasm';
    case '.svg':
      return 'image/svg+xml';
    case '.png':
      return 'image/png';
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg';
    case '.ico':
      return 'image/x-icon';
    case '.ttf':
      return 'font/ttf';
    case '.otf':
      return 'font/otf';
    case '.woff2':
      return 'font/woff2';
    default:
      return 'application/octet-stream';
  }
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
    if (entry.isFile() && isSafeArtifactName(entry.name)) {
      files.push(entry.name);
    }
  }
  return files.sort();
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
    if (!rawPath) continue;
    try {
      const candidate = path.isAbsolute(rawPath)
        ? rawPath
        : path.resolve(realArtifactsDir, rawPath);
      if (fs.existsSync(candidate)) {
        const realCandidate = fs.realpathSync(candidate);
        if (realCandidate.startsWith(`${realArtifactsDir}${path.sep}`)) {
          const relName = path.basename(realCandidate);
          if (isSafeArtifactName(relName)) {
            sanitizedArtifacts[key] = relName;
            artifactSet.add(relName);
            continue;
          }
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
      artifacts: sanitizedArtifacts,
    },
    artifactNames: Array.from(artifactSet).sort(),
  };
}

// ---------------------------------------------------------------------------
// Daemon Server Types & Options
// ---------------------------------------------------------------------------

export interface DaemonActivatedProject {
  project: DaemonProjectEntry;
  stop: () => Promise<void> | void;
}

export type DaemonProjectActivator = (
  project: DaemonProjectEntry,
  emitWsEvent: (payload: Record<string, unknown>) => void,
) => Promise<DaemonActivatedProject> | DaemonActivatedProject;

export type DaemonCapabilitiesProbe = () => Promise<DaemonCapabilities> | DaemonCapabilities;

export type NativeVerifyResolver = (
  opts?: ResolveNativeBackendOptions,
) => Promise<ResolvedNativeBackend>;

export interface DaemonServerOptions {
  /** Must be loopback (`127.0.0.1` / `localhost`); server always binds to `127.0.0.1`. */
  host?: string;
  /** Port to listen on (`0` for ephemeral OS port in tests). Defaults to `4791`. */
  port?: number;
  /** Explicit pairing token (min 16 chars). If omitted, loaded or generated in `stateDir`. */
  token?: string;
  /** Additional allowlisted hosted Studio origins beyond `DEFAULT_ALLOWED_ORIGINS`. */
  allowOrigins?: readonly string[];
  /** Directory storing `daemon-state.json`, `projects.json`, and `jobs/`. */
  stateDir?: string;
  /** Override `packages/web/public` directory for serving Browser Studio UI. */
  webPublicDir?: string;
  /** Override host platform for deterministic testing. */
  hostPlatform?: NodeJS.Platform;
  /** Environment variables (defaults to `process.env`). */
  env?: Record<string, string | undefined>;
  /** Injectable host capabilities probe for `GET /api/daemon/health`. */
  probeCapabilities?: DaemonCapabilitiesProbe;
  /** Injectable project lazy-activator (HMR watcher / bundler hook). */
  projectActivator?: DaemonProjectActivator;
  /** Injectable native verify backend router (defaults to `resolveNativeVerifyBackend`). */
  resolveBackend?: NativeVerifyResolver;
  /** Injectable native verify backend instances forwarded to `resolveNativeVerifyBackend`. */
  backends?: ResolveNativeBackendOptions['backends'];
  /** Optional log sink (all messages are redacted before writing). */
  onLog?: (line: string) => void;
}

export interface RunningDaemonServer {
  readonly server: Server<DaemonWsClientData>;
  readonly host: typeof DEFAULT_DAEMON_HOST;
  readonly port: number;
  readonly url: string;
  readonly wsUrl: string;
  readonly token: string;
  readonly stateDir: string;
  readonly statePath: string;
  readonly projectsPath: string;
  readonly allowedOrigins: readonly string[];
  readonly registry: ProjectRegistry;
  stop: () => Promise<void>;
}

interface DaemonWsClientData {
  clientId: string;
}

type DaemonJobStatus = 'running' | 'completed' | 'failed' | 'cancelled';

interface DaemonNativeVerifyJob {
  jobId: string;
  projectId: string;
  resolvedBackend: NativeExecutionMode;
  artifactsDir: string;
  status: DaemonJobStatus;
  abortController: AbortController;
  events: NativeVerifyProgressEvent[];
  subscribers: Set<(evt: NativeVerifyProgressEvent) => void>;
  report?: NativeVerifyReport;
  error?: string;
  secrets: string[];
}

// ---------------------------------------------------------------------------
// Default Capabilities Probe & Lazy Project Activator
// ---------------------------------------------------------------------------

function defaultProbeCapabilities(
  hostPlatform: NodeJS.Platform,
  env: Record<string, string | undefined>,
): DaemonCapabilities {
  const hasWhich = typeof Bun !== 'undefined' && typeof Bun.which === 'function';
  const localXcode = hostPlatform === 'darwin' && hasWhich ? Boolean(Bun.which('xcodebuild')) : false;
  const xenociBox = hasWhich ? Boolean(Bun.which('box')) : false;
  const remoteWorkerConfigured = Boolean(
    env.OPENPEACH_REMOTE_URL?.trim() && env.OPENPEACH_WORKER_TOKEN?.trim(),
  );
  return {
    localXcode,
    xenociBox,
    remoteWorkerConfigured,
  };
}

async function defaultProjectActivator(
  project: DaemonProjectEntry,
  emitWsEvent: (payload: Record<string, unknown>) => void,
): Promise<DaemonActivatedProject> {
  // Lazily activate HmrWatcher only for React Native / Expo projects; other
  // project types remain lightweight managed sessions without forcing an RN bundle.
  if (project.framework === 'react-native' || project.framework === 'expo') {
    try {
      const { HmrWatcher } = await import('../hmr-watcher.ts');
      const watcher = new HmrWatcher({
        projectDir: project.rootPath,
        watch: true,
        onMessage: (msg) => {
          emitWsEvent({
            type: 'hmr',
            projectId: project.id,
            payload: msg,
          });
        },
      });
      await watcher.start();
      return {
        project,
        stop: async () => {
          await watcher.stop();
        },
      };
    } catch {
      // Fall back to lightweight session if the directory isn't a runnable RN bundle yet
    }
  }

  return {
    project,
    stop: () => {
      // Lightweight managed session has no background handles to release
    },
  };
}

// ---------------------------------------------------------------------------
// HTML Bootstrap Injection (Only After Host Validation!)
// ---------------------------------------------------------------------------

function injectSameOriginBootstrapHtml(
  html: string,
  port: number,
  token: string,
): string {
  const bootstrapConfig = {
    protocolVersion: DAEMON_PROTOCOL_VERSION,
    baseUrl: `http://${DEFAULT_DAEMON_HOST}:${port}`,
    wsUrl: `ws://${DEFAULT_DAEMON_HOST}:${port}${DAEMON_ROUTES.WS}`,
    token,
  };
  const serialized = JSON.stringify(bootstrapConfig).replace(/</g, '\\u003c');
  const scriptTag = `<script>window.__OPENPEACH_DAEMON__=${serialized};</script>`;
  if (html.includes('</head>')) {
    return html.replace('</head>', `  ${scriptTag}\n</head>`);
  }
  return `${scriptTag}\n${html}`;
}

function extractRawPathname(rawUrl: string): string {
  const schemeIdx = rawUrl.indexOf('://');
  const afterAuthority =
    schemeIdx >= 0 ? rawUrl.indexOf('/', schemeIdx + 3) : rawUrl.indexOf('/');
  if (afterAuthority < 0) {
    return '/';
  }
  const qIdx = rawUrl.indexOf('?', afterAuthority);
  const hIdx = rawUrl.indexOf('#', afterAuthority);
  let end = rawUrl.length;
  if (qIdx >= 0 && qIdx < end) end = qIdx;
  if (hIdx >= 0 && hIdx < end) end = hIdx;
  return rawUrl.slice(afterAuthority, end);
}

// ---------------------------------------------------------------------------
// Persistent Multi-Project Bridge Daemon Server (`startDaemonServer`)
// ---------------------------------------------------------------------------

export function startDaemonServer(options: DaemonServerOptions = {}): RunningDaemonServer {
  const env = options.env ?? process.env;
  const hostPlatform = options.hostPlatform ?? process.platform;

  if (options.host !== undefined && !isLoopbackHost(options.host)) {
    throw new DaemonCommandError(
      `Security error: openpeach daemon must bind to loopback (127.0.0.1) only; non-loopback host "${options.host}" is forbidden.`,
      2,
    );
  }

  const requestedPort = options.port ?? DEFAULT_DAEMON_PORT;
  if (!Number.isInteger(requestedPort) || requestedPort < 0 || requestedPort > 65535) {
    throw new DaemonCommandError(
      `Invalid daemon port "${String(requestedPort)}": expected an integer between 0 and 65535.`,
      2,
    );
  }

  const stateDir = path.resolve(options.stateDir ?? defaultStateDir(env));
  fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  const statePath = path.join(stateDir, 'daemon-state.json');
  const projectsPath = path.join(stateDir, 'projects.json');
  const jobsRootDir = path.join(stateDir, 'jobs');
  fs.mkdirSync(jobsRootDir, { recursive: true, mode: 0o700 });

  const persistedState = loadOrCreateDaemonState(statePath);
  const explicitToken = options.token?.trim();
  if (explicitToken !== undefined && explicitToken.length < MIN_DAEMON_TOKEN_LENGTH) {
    throw new DaemonCommandError(
      `Daemon pairing token must be at least ${MIN_DAEMON_TOKEN_LENGTH} characters long.`,
      2,
    );
  }
  const daemonToken = explicitToken || persistedState.token;

  const allowedOriginsSet = new Set<string>(DEFAULT_ALLOWED_ORIGINS);
  for (const origin of options.allowOrigins ?? []) {
    allowedOriginsSet.add(validateAllowedOrigin(origin));
  }
  const allowedOrigins = Array.from(allowedOriginsSet);

  const webPublicDir = path.resolve(options.webPublicDir ?? resolveWebPublicDir());
  const registry = new ProjectRegistry(projectsPath);
  const activator = options.projectActivator ?? defaultProjectActivator;
  const resolveBackend = options.resolveBackend ?? resolveNativeVerifyBackend;
  const probeCapabilities =
    options.probeCapabilities ?? (() => defaultProbeCapabilities(hostPlatform, env));

  let activeSession: DaemonActivatedProject | null = null;
  let nextClientNum = 1;
  let stopped = false;
  const jobs = new Map<string, DaemonNativeVerifyJob>();

  const baseSecrets = (): (string | undefined)[] => [
    daemonToken,
    env.OPENPEACH_DAEMON_TOKEN,
    env.OPENPEACH_WORKER_TOKEN,
    env.XENOCI_TOKEN,
  ];

  const logSafe = (message: string, extraSecrets: readonly (string | undefined)[] = []): void => {
    if (!options.onLog) return;
    options.onLog(redactDaemonSecrets(message, [...baseSecrets(), ...extraSecrets]));
  };

  const jsonResponse = (
    payload: unknown,
    status = 200,
    extraHeaders: Record<string, string> = {},
    extraSecrets: readonly (string | undefined)[] = [],
  ): Response => {
    const raw = JSON.stringify(payload);
    const safeBody = redactDaemonSecrets(raw, [...baseSecrets(), ...extraSecrets]);
    return new Response(safeBody, {
      status,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        ...extraHeaders,
      },
    });
  };

  let server!: Server<DaemonWsClientData>;

  const emitWsEvent = (payload: Record<string, unknown>, extraSecrets: string[] = []): void => {
    if (stopped || !server) return;
    const safeJson = redactDaemonSecrets(JSON.stringify(payload), [
      ...baseSecrets(),
      ...extraSecrets,
    ]);
    try {
      server.publish(DAEMON_WS_TOPIC, safeJson);
    } catch {
      // Ignore publish errors during shutdown
    }
  };

  const isTerminalJobStatus = (status: DaemonJobStatus): boolean =>
    status === 'completed' || status === 'failed' || status === 'cancelled';

  const emitJobEvent = (job: DaemonNativeVerifyJob, rawEvt: NativeVerifyProgressEvent): void => {
    const evt: NativeVerifyProgressEvent = {
      ...rawEvt,
      message: redactDaemonSecrets(rawEvt.message, [...baseSecrets(), ...job.secrets]),
    };
    job.events.push(evt);
    for (const subscriber of Array.from(job.subscribers)) {
      try {
        subscriber(evt);
      } catch {
        job.subscribers.delete(subscriber);
      }
    }
    emitWsEvent(
      {
        type: 'native_verify_event',
        jobId: job.jobId,
        event: evt,
      },
      job.secrets,
    );
  };

  const createNdjsonStreamResponse = (
    job: DaemonNativeVerifyJob,
    corsHeaders: Record<string, string>,
  ): Response => {
    const encoder = new TextEncoder();
    let listener: ((evt: NativeVerifyProgressEvent) => void) | null = null;
    let closed = false;

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const enqueueEvent = (evt: NativeVerifyProgressEvent): void => {
          if (closed) return;
          try {
            const safeLine = redactDaemonSecrets(JSON.stringify(evt), [
              ...baseSecrets(),
              ...job.secrets,
            ]);
            controller.enqueue(encoder.encode(`${safeLine}\n`));
          } catch {
            closed = true;
            if (listener) {
              job.subscribers.delete(listener);
              listener = null;
            }
            return;
          }

          if (evt.type === 'complete' || evt.type === 'error') {
            closed = true;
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

        for (const existing of job.events) {
          enqueueEvent(existing);
          if (closed) return;
        }

        if (isTerminalJobStatus(job.status)) {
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
                    message: job.error ?? `Job ${job.status}`,
                    timestampMs: Date.now(),
                  },
            );
          }
          return;
        }

        listener = enqueueEvent;
        job.subscribers.add(listener);
      },
      cancel() {
        closed = true;
        if (listener) {
          job.subscribers.delete(listener);
          listener = null;
        }
      },
    });

    return new Response(stream, {
      status: 200,
      headers: {
        'Content-Type': DAEMON_STREAM_CONTENT_TYPE,
        'Cache-Control': 'no-cache',
        'X-Content-Type-Options': 'nosniff',
        'X-OpenPeach-Job-Id': job.jobId,
        ...corsHeaders,
      },
    });
  };

  const runNativeVerifyJob = (
    job: DaemonNativeVerifyJob,
    backend: NativeVerifyBackend,
    verifyReq: NativeVerifyRequest,
  ): void => {
    void (async () => {
      try {
        fs.mkdirSync(job.artifactsDir, { recursive: true });

        const abortPromise = new Promise<never>((_, reject) => {
          if (job.abortController.signal.aborted) {
            reject(new Error('Job cancelled'));
            return;
          }
          job.abortController.signal.addEventListener(
            'abort',
            () => reject(new Error('Job cancelled')),
            { once: true },
          );
        });
        abortPromise.catch(() => {
          // Prevent unhandled rejection when verify completes before abort
        });

        const verifyPromise = backend.verify(verifyReq, (evt) => {
          if (isTerminalJobStatus(job.status) || job.abortController.signal.aborted) {
            return;
          }
          // Hold terminal events until artifacts are sanitized and job state is finalized
          if (evt.type === 'complete' || evt.type === 'error') {
            return;
          }
          emitJobEvent(job, evt);
        });

        const rawReport = await Promise.race([verifyPromise, abortPromise]);

        if (job.abortController.signal.aborted || job.status === 'cancelled') {
          if (job.status !== 'cancelled') {
            job.status = 'cancelled';
            job.error = 'Job cancelled';
            emitJobEvent(job, {
              type: 'error',
              message: 'Job cancelled',
              timestampMs: Date.now(),
            });
          }
          return;
        }

        const { sanitizedReport } = sanitizeReportArtifacts(rawReport, job.artifactsDir);
        job.report = sanitizedReport;
        job.status = 'completed';
        emitJobEvent(job, {
          type: 'complete',
          message: sanitizedReport.passed
            ? 'Native verification passed'
            : 'Native verification completed with failures',
          timestampMs: Date.now(),
          report: sanitizedReport,
        });
      } catch (err) {
        if (isTerminalJobStatus(job.status)) {
          return;
        }
        const rawMsg = err instanceof Error ? err.message : String(err);
        const safeMsg = redactDaemonSecrets(rawMsg, [...baseSecrets(), ...job.secrets]);
        if (job.abortController.signal.aborted) {
          job.status = 'cancelled';
          job.error = safeMsg || 'Job cancelled';
        } else {
          job.status = 'failed';
          job.error = safeMsg || 'Native verification failed';
        }
        emitJobEvent(job, {
          type: 'error',
          message: job.error,
          timestampMs: Date.now(),
        });
      }
    })();
  };

  const handleArtifactDownload = (
    jobId: string,
    rawName: string,
    corsHeaders: Record<string, string>,
  ): Response => {
    if (!JOB_ID_RE.test(jobId)) {
      return jsonResponse({ ok: false, error: 'Bad Request: invalid jobId' }, 400, corsHeaders);
    }

    let name: string;
    try {
      name = decodeURIComponent(rawName);
    } catch {
      return jsonResponse(
        { ok: false, error: 'Bad Request: invalid artifact name encoding' },
        400,
        corsHeaders,
      );
    }

    if (!isSafeArtifactName(name)) {
      return jsonResponse(
        { ok: false, error: 'Bad Request: invalid artifact name (path traversal rejected)' },
        400,
        corsHeaders,
      );
    }

    const job = jobs.get(jobId);
    if (!job) {
      return jsonResponse({ ok: false, error: 'Not Found: job does not exist' }, 404, corsHeaders);
    }

    if (!fs.existsSync(job.artifactsDir)) {
      return jsonResponse(
        { ok: false, error: 'Not Found: artifact does not exist' },
        404,
        corsHeaders,
      );
    }

    const realArtifactsDir = fs.realpathSync(job.artifactsDir);
    let candidatePath = path.resolve(realArtifactsDir, name);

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
      return jsonResponse(
        { ok: false, error: 'Bad Request: path traversal detected' },
        400,
        corsHeaders,
      );
    }

    if (!fs.existsSync(candidatePath)) {
      return jsonResponse(
        { ok: false, error: 'Not Found: artifact does not exist' },
        404,
        corsHeaders,
      );
    }

    let realFilePath: string;
    try {
      realFilePath = fs.realpathSync(candidatePath);
    } catch {
      return jsonResponse(
        { ok: false, error: 'Not Found: artifact does not exist' },
        404,
        corsHeaders,
      );
    }

    if (!realFilePath.startsWith(`${realArtifactsDir}${path.sep}`)) {
      return jsonResponse(
        { ok: false, error: 'Bad Request: artifact escapes job directory' },
        400,
        corsHeaders,
      );
    }

    const stat = fs.statSync(realFilePath);
    if (!stat.isFile()) {
      return jsonResponse(
        { ok: false, error: 'Bad Request: artifact is not a regular file' },
        400,
        corsHeaders,
      );
    }

    return new Response(Bun.file(realFilePath), {
      status: 200,
      headers: {
        'Content-Type': getArtifactMimeType(realFilePath),
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        ...corsHeaders,
      },
    });
  };

  server = Bun.serve<DaemonWsClientData>({
    hostname: DEFAULT_DAEMON_HOST,
    port: requestedPort,
    async fetch(req, srv) {
      const actualPort = srv.port ?? requestedPort;

      // 1. Strict DNS-rebinding defense: enforce loopback Host header on EVERY route
      if (!isAllowedLoopbackHostHeader(req.headers.get('host'), actualPort)) {
        return jsonResponse(
          { ok: false, error: 'Forbidden: non-loopback or mismatched Host header' },
          403,
        );
      }

      const rawPathname = extractRawPathname(req.url);
      let pathname: string;
      try {
        pathname = new URL(req.url).pathname;
      } catch {
        return jsonResponse({ ok: false, error: 'Bad Request: malformed URL' }, 400);
      }

      // 2. WebSocket upgrade `/ws` (Origin + PNA + Scoped WS token auth)
      if (pathname === DAEMON_ROUTES.WS) {
        const originEval = evaluateOriginAndPna(req, allowedOrigins, actualPort);
        if (!originEval.allowed) {
          return jsonResponse(
            { ok: false, error: 'Forbidden: origin not allowlisted for WebSocket' },
            403,
            originEval.headers,
          );
        }

        const wsAuth = verifyWsAuthToken(req, daemonToken);
        if (!wsAuth.ok) {
          return jsonResponse(
            { ok: false, error: wsAuth.error },
            wsAuth.status,
            originEval.headers,
          );
        }

        const clientId = `daemon-ws-${nextClientNum++}`;
        const upgraded = wsAuth.matchedSubprotocol
          ? srv.upgrade(req, {
              headers: { 'Sec-WebSocket-Protocol': wsAuth.matchedSubprotocol },
              data: { clientId },
            })
          : srv.upgrade(req, {
              data: { clientId },
            });
        if (upgraded) {
          return undefined;
        }
        return jsonResponse(
          { ok: false, error: 'Bad Request: WebSocket upgrade failed' },
          400,
          originEval.headers,
        );
      }

      // 3. Daemon REST API `/api/daemon/*` (Origin + PNA + Bearer-only auth)
      const isDaemonApi =
        pathname.startsWith('/api/daemon/') ||
        rawPathname.startsWith('/api/daemon/');

      if (isDaemonApi) {
        const originEval = evaluateOriginAndPna(req, allowedOrigins, actualPort);
        if (!originEval.allowed) {
          return jsonResponse(
            { ok: false, error: 'Forbidden: origin not allowlisted' },
            403,
            originEval.headers,
          );
        }

        if (req.method === 'OPTIONS') {
          return new Response(null, {
            status: 204,
            headers: originEval.headers,
          });
        }

        const bearerAuth = verifyHttpBearerToken(req, daemonToken);
        if (!bearerAuth.ok) {
          return jsonResponse(
            { ok: false, error: bearerAuth.error },
            bearerAuth.status,
            originEval.headers,
          );
        }

        // Catch raw path-traversal attempts on `/api/daemon/native-verify/:jobId/artifacts/...`
        // BEFORE URL normalization collapses `..` segments.
        const rawArtifactMatch = /^\/api\/daemon\/native-verify\/([^/]+)\/artifacts\/(.+)$/.exec(
          rawPathname,
        );
        if (rawArtifactMatch && req.method === 'GET') {
          const [, rawJobId, rawArtifactTail] = rawArtifactMatch;
          return handleArtifactDownload(rawJobId!, rawArtifactTail!, originEval.headers);
        }

        // GET /api/daemon/health
        if (pathname === DAEMON_ROUTES.HEALTH && req.method === 'GET') {
          const capabilities = await probeCapabilities();
          const health: DaemonHealthResponse = {
            ok: true,
            version: DAEMON_PROTOCOL_VERSION,
            platform: hostPlatform,
            arch: process.arch,
            pid: process.pid,
            activeProjectId: registry.getActiveProjectId(),
            capabilities,
          };
          return jsonResponse(health, 200, originEval.headers);
        }

        // GET /api/daemon/projects
        if (pathname === DAEMON_ROUTES.PROJECTS && req.method === 'GET') {
          return jsonResponse(registry.list(), 200, originEval.headers);
        }

        // POST /api/daemon/projects
        if (pathname === DAEMON_ROUTES.PROJECTS && req.method === 'POST') {
          let body: Partial<DaemonRegisterProjectRequest>;
          try {
            body = (await req.json()) as Partial<DaemonRegisterProjectRequest>;
          } catch {
            return jsonResponse(
              { ok: false, error: 'Bad Request: invalid JSON body' },
              400,
              originEval.headers,
            );
          }

          if (typeof body?.rootPath !== 'string' || body.rootPath.trim().length === 0) {
            return jsonResponse(
              { ok: false, error: 'Bad Request: rootPath is required' },
              400,
              originEval.headers,
            );
          }

          try {
            const { entry, created } = registry.register({
              rootPath: body.rootPath,
              name: typeof body.name === 'string' ? body.name : undefined,
            });
            logSafe(`Registered project ${entry.id} (${entry.name})`);
            return jsonResponse(
              {
                ok: true,
                project: entry,
                activeProjectId: registry.getActiveProjectId(),
              },
              created ? 201 : 200,
              originEval.headers,
            );
          } catch (err) {
            const status = err instanceof DaemonCommandError && err.exitCode >= 400 ? err.exitCode : 400;
            return jsonResponse(
              { ok: false, error: err instanceof Error ? err.message : String(err) },
              status,
              originEval.headers,
            );
          }
        }

        // POST /api/daemon/projects/:id/activate
        const activateMatch = /^\/api\/daemon\/projects\/([^/]+)\/activate$/.exec(pathname);
        if (activateMatch && req.method === 'POST') {
          const projectId = activateMatch[1]!;
          if (!PROJECT_ID_RE.test(projectId)) {
            return jsonResponse(
              { ok: false, error: 'Bad Request: invalid project id' },
              400,
              originEval.headers,
            );
          }
          const existing = registry.getById(projectId);
          if (!existing) {
            return jsonResponse(
              { ok: false, error: `Not Found: project "${projectId}" does not exist` },
              404,
              originEval.headers,
            );
          }

          let updated: DaemonProjectEntry | null;
          try {
            updated = registry.setActive(projectId);
          } catch (err) {
            return jsonResponse(
              { ok: false, error: err instanceof Error ? err.message : String(err) },
              400,
              originEval.headers,
            );
          }

          if (!updated) {
            return jsonResponse(
              { ok: false, error: `Not Found: project "${projectId}" does not exist` },
              404,
              originEval.headers,
            );
          }

          if (activeSession && activeSession.project.id !== updated.id) {
            try {
              await activeSession.stop();
            } catch {
              // Best-effort teardown of previous project session
            }
            activeSession = null;
          }

          if (!activeSession || activeSession.project.id !== updated.id) {
            activeSession = await activator(updated, (payload) => emitWsEvent(payload));
          }

          emitWsEvent({
            type: 'project_activated',
            project: updated,
          });
          logSafe(`Activated project ${updated.id} (${updated.name})`);

          return jsonResponse(
            {
              ok: true,
              activeProjectId: updated.id,
              project: updated,
            },
            200,
            originEval.headers,
          );
        }

        // DELETE /api/daemon/projects/:id
        const deleteProjectMatch = /^\/api\/daemon\/projects\/([^/]+)$/.exec(pathname);
        if (deleteProjectMatch && req.method === 'DELETE') {
          const projectId = deleteProjectMatch[1]!;
          if (!PROJECT_ID_RE.test(projectId)) {
            return jsonResponse(
              { ok: false, error: 'Bad Request: invalid project id' },
              400,
              originEval.headers,
            );
          }

          const { removed, wasActive } = registry.remove(projectId);
          if (!removed) {
            return jsonResponse(
              { ok: false, error: `Not Found: project "${projectId}" does not exist` },
              404,
              originEval.headers,
            );
          }

          if (wasActive && activeSession) {
            try {
              await activeSession.stop();
            } catch {
              // Best-effort teardown
            }
            activeSession = null;
          }

          emitWsEvent({
            type: 'project_removed',
            projectId,
          });

          return jsonResponse(
            {
              ok: true,
              removedId: projectId,
              activeProjectId: registry.getActiveProjectId(),
            },
            200,
            originEval.headers,
          );
        }

        // POST /api/daemon/native-verify
        if (pathname === DAEMON_ROUTES.NATIVE_VERIFY && req.method === 'POST') {
          let body: Partial<DaemonNativeVerifyStartRequest>;
          try {
            body = (await req.json()) as Partial<DaemonNativeVerifyStartRequest>;
          } catch {
            return jsonResponse(
              { ok: false, error: 'Bad Request: invalid JSON body' },
              400,
              originEval.headers,
            );
          }

          const requestedBackend = (body.backend ?? 'auto') as NativeBackendProvider;
          if (!VALID_NATIVE_BACKENDS.has(requestedBackend)) {
            return jsonResponse(
              {
                ok: false,
                error: `Bad Request: invalid backend "${String(body.backend)}". Expected auto, local, remote, or xenoci.`,
              },
              400,
              originEval.headers,
            );
          }

          const targetProjectId = body.projectId ?? registry.getActiveProjectId();
          if (!targetProjectId) {
            return jsonResponse(
              {
                ok: false,
                error: 'Bad Request: no active project selected; pass projectId or activate a project first.',
              },
              400,
              originEval.headers,
            );
          }

          const project = registry.getById(targetProjectId);
          if (!project) {
            return jsonResponse(
              {
                ok: false,
                error: `Not Found: project "${targetProjectId}" is not registered.`,
              },
              404,
              originEval.headers,
            );
          }

          const jobSecrets: string[] = [];
          if (typeof body.remoteToken === 'string' && body.remoteToken.trim().length > 0) {
            jobSecrets.push(body.remoteToken.trim());
          }

          let resolved: ResolvedNativeBackend;
          try {
            resolved = await resolveBackend({
              backend: requestedBackend,
              platform: 'ios',
              hostPlatform,
              remoteUrl: body.remoteUrl ?? env.OPENPEACH_REMOTE_URL,
              remoteToken: body.remoteToken ?? env.OPENPEACH_WORKER_TOKEN,
              xenociOptions: {
                allowNpx: body.allowNpx === true,
                deviceBuild: body.deviceBuild === true,
                env,
              },
              backends: options.backends,
            });
          } catch (err) {
            const rawErr = err instanceof Error ? err.message : String(err);
            const code =
              err instanceof NativeRouterUnavailableError ? err.code : 'BACKEND_RESOLVE_FAILED';
            const status =
              err instanceof NativeRouterUnavailableError &&
              (err.code === 'REMOTE_URL_MISSING' || err.code === 'REMOTE_TOKEN_MISSING')
                ? 400
                : 503;
            return jsonResponse(
              {
                ok: false,
                error: redactDaemonSecrets(rawErr, [...baseSecrets(), ...jobSecrets]),
                code,
              },
              status,
              originEval.headers,
              jobSecrets,
            );
          }

          const jobId = `nv-${randomBytes(8).toString('hex')}`;
          const artifactsDir = path.join(jobsRootDir, jobId, 'artifacts');
          fs.mkdirSync(artifactsDir, { recursive: true });

          const abortController = new AbortController();
          const job: DaemonNativeVerifyJob = {
            jobId,
            projectId: project.id,
            resolvedBackend: resolved.mode,
            artifactsDir,
            status: 'running',
            abortController,
            events: [],
            subscribers: new Set(),
            secrets: jobSecrets,
          };
          jobs.set(jobId, job);

          const verifyReq: NativeVerifyRequest = {
            projectDir: project.rootPath,
            platform: 'ios',
            scheme: body.scheme,
            device: body.device,
            profile: body.profile === true,
            outDir: artifactsDir,
            signal: abortController.signal,
          };

          runNativeVerifyJob(job, resolved.backend, verifyReq);

          const responsePayload: DaemonNativeVerifyStartResponse = {
            jobId,
            resolvedBackend: resolved.mode,
          };
          return jsonResponse(responsePayload, 202, originEval.headers, jobSecrets);
        }

        // GET /api/daemon/native-verify/:jobId/stream
        const streamMatch = /^\/api\/daemon\/native-verify\/([^/]+)\/stream$/.exec(pathname);
        if (streamMatch && req.method === 'GET') {
          const jobId = streamMatch[1]!;
          if (!JOB_ID_RE.test(jobId)) {
            return jsonResponse(
              { ok: false, error: 'Bad Request: invalid jobId' },
              400,
              originEval.headers,
            );
          }
          const job = jobs.get(jobId);
          if (!job) {
            return jsonResponse(
              { ok: false, error: `Not Found: job "${jobId}" does not exist` },
              404,
              originEval.headers,
            );
          }
          return createNdjsonStreamResponse(job, originEval.headers);
        }

        // GET /api/daemon/native-verify/:jobId/artifacts/:name (fallback if not matched above)
        const artifactMatch = /^\/api\/daemon\/native-verify\/([^/]+)\/artifacts\/(.+)$/.exec(
          pathname,
        );
        if (artifactMatch && req.method === 'GET') {
          return handleArtifactDownload(artifactMatch[1]!, artifactMatch[2]!, originEval.headers);
        }

        // DELETE /api/daemon/native-verify/:jobId
        const cancelMatch = /^\/api\/daemon\/native-verify\/([^/]+)$/.exec(pathname);
        if (cancelMatch && req.method === 'DELETE') {
          const jobId = cancelMatch[1]!;
          if (!JOB_ID_RE.test(jobId)) {
            return jsonResponse(
              { ok: false, error: 'Bad Request: invalid jobId' },
              400,
              originEval.headers,
            );
          }
          const job = jobs.get(jobId);
          if (!job) {
            return jsonResponse(
              { ok: false, error: `Not Found: job "${jobId}" does not exist` },
              404,
              originEval.headers,
            );
          }

          if (!isTerminalJobStatus(job.status)) {
            job.status = 'cancelled';
            job.error = 'Job cancelled';
            job.abortController.abort(new Error('Job cancelled'));
            emitJobEvent(job, {
              type: 'error',
              message: 'Job cancelled',
              timestampMs: Date.now(),
            });
          }

          return jsonResponse(
            {
              ok: true,
              jobId: job.jobId,
              status: job.status,
            },
            200,
            originEval.headers,
          );
        }

        return jsonResponse(
          { ok: false, error: `Not Found: ${req.method} ${pathname}` },
          404,
          originEval.headers,
        );
      }

      // 4. Direct Same-Origin Browser Studio UI (`GET /`) — Host already validated above
      if ((pathname === '/' || pathname === '/index.html') && (req.method === 'GET' || req.method === 'HEAD')) {
        const indexPath = path.join(webPublicDir, 'index.html');
        const rawHtml = fs.existsSync(indexPath)
          ? fs.readFileSync(indexPath, 'utf8')
          : '<!doctype html><html><head><title>OpenPeach Studio</title></head><body><div id="app">OpenPeach Studio</div></body></html>';
        const injectedHtml = injectSameOriginBootstrapHtml(rawHtml, actualPort, daemonToken);
        return new Response(req.method === 'HEAD' ? null : injectedHtml, {
          status: 200,
          headers: {
            'Content-Type': 'text/html; charset=utf-8',
            'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff',
          },
        });
      }

      // 5. Static Studio Assets (CanvasKit, bundled fonts, packages/web/public)
      if (pathname === '/canvaskit/canvaskit.js' && (req.method === 'GET' || req.method === 'HEAD')) {
        const { jsPath } = resolveCanvasKitPaths();
        if (jsPath && fs.existsSync(jsPath)) {
          return new Response(req.method === 'HEAD' ? null : Bun.file(jsPath), {
            headers: {
              'Content-Type': 'application/javascript; charset=utf-8',
              'Cache-Control': 'public, max-age=86400',
            },
          });
        }
        return new Response('CanvasKit JS not found', { status: 404 });
      }

      if (pathname === '/canvaskit/canvaskit.wasm' && (req.method === 'GET' || req.method === 'HEAD')) {
        const { wasmPath } = resolveCanvasKitPaths();
        if (wasmPath && fs.existsSync(wasmPath)) {
          return new Response(req.method === 'HEAD' ? null : Bun.file(wasmPath), {
            headers: {
              'Content-Type': 'application/wasm',
              'Cache-Control': 'public, max-age=86400',
            },
          });
        }
        return new Response('CanvasKit WASM not found', { status: 404 });
      }

      if (pathname.startsWith('/fonts/') && (req.method === 'GET' || req.method === 'HEAD')) {
        const requestedFile = path.basename(pathname);
        let fontPath: string | null = null;
        if (requestedFile === 'SFNS.ttf') {
          fontPath = resolveDefaultFontPath('sans');
        } else if (requestedFile === 'SFNSMono.ttf') {
          fontPath = resolveDefaultFontPath('mono');
        } else if (requestedFile === 'SFNSRounded.ttf') {
          fontPath = resolveDefaultFontPath('rounded');
        } else if (requestedFile.endsWith('.ttf') || requestedFile.endsWith('.otf')) {
          const bundledFontsDir = resolveBundledFontsDir();
          const candidate = path.resolve(bundledFontsDir, requestedFile);
          if (candidate.startsWith(`${bundledFontsDir}${path.sep}`) && fs.existsSync(candidate)) {
            fontPath = candidate;
          }
        }
        if (fontPath && fs.existsSync(fontPath)) {
          return new Response(req.method === 'HEAD' ? null : Bun.file(fontPath), {
            headers: {
              'Content-Type': fontPath.endsWith('.otf') ? 'font/otf' : 'font/ttf',
              'Cache-Control': 'public, max-age=86400',
            },
          });
        }
        return new Response('Font not found', { status: 404 });
      }

      if (req.method === 'GET' || req.method === 'HEAD') {
        const relPath = pathname.replace(/^\/+/, '');
        if (relPath && !relPath.includes('\0') && !relPath.includes('..')) {
          const absPath = path.resolve(webPublicDir, relPath);
          if (absPath.startsWith(`${webPublicDir}${path.sep}`) && fs.existsSync(absPath)) {
            const stat = fs.statSync(absPath);
            if (stat.isFile()) {
              return new Response(req.method === 'HEAD' ? null : Bun.file(absPath), {
                headers: {
                  'Content-Type': getStaticMimeType(absPath),
                  'Cache-Control': 'no-cache',
                },
              });
            }
          }
        }
      }

      return jsonResponse({ ok: false, error: 'Not Found' }, 404);
    },
    websocket: {
      open(ws: ServerWebSocket<DaemonWsClientData>) {
        ws.subscribe(DAEMON_WS_TOPIC);
        ws.send(
          JSON.stringify({
            type: 'daemon_hello',
            version: DAEMON_PROTOCOL_VERSION,
            activeProjectId: registry.getActiveProjectId(),
          }),
        );
      },
      message(ws: ServerWebSocket<DaemonWsClientData>, message: string | Buffer) {
        const raw = typeof message === 'string' ? message : message.toString('utf8');
        try {
          const parsed = JSON.parse(raw) as { type?: string };
          if (parsed?.type === 'ping') {
            ws.send(JSON.stringify({ type: 'pong', timestampMs: Date.now() }));
          }
        } catch {
          // Ignore malformed WS control messages
        }
      },
      close(ws: ServerWebSocket<DaemonWsClientData>) {
        try {
          ws.unsubscribe(DAEMON_WS_TOPIC);
        } catch {
          // Ignore
        }
      },
    },
  });

  const actualPort = server.port ?? requestedPort;
  const now = new Date().toISOString();
  const updatedState: DaemonStateFile = {
    version: DAEMON_PROTOCOL_VERSION,
    token: daemonToken,
    host: DEFAULT_DAEMON_HOST,
    port: actualPort,
    pid: process.pid,
    createdAt: persistedState.createdAt,
    updatedAt: now,
  };
  writeJsonAtomic(statePath, updatedState, 0o600);

  const stop = async (): Promise<void> => {
    if (stopped) return;
    stopped = true;

    // Abort all in-flight native verify jobs cooperatively
    for (const job of jobs.values()) {
      if (!isTerminalJobStatus(job.status)) {
        job.status = 'cancelled';
        job.error = 'Daemon shutting down';
        job.abortController.abort(new Error('Daemon shutting down'));
        emitJobEvent(job, {
          type: 'error',
          message: 'Daemon shutting down',
          timestampMs: Date.now(),
        });
      }
      job.subscribers.clear();
    }

    if (activeSession) {
      try {
        await activeSession.stop();
      } catch {
        // Best-effort teardown
      }
      activeSession = null;
    }

    server.stop(true);

    // Clear active pid from daemon-state.json while keeping pairing token intact
    const current = readDaemonStateIfExists(statePath);
    if (current && current.pid === process.pid) {
      const cleaned: DaemonStateFile = {
        version: DAEMON_PROTOCOL_VERSION,
        token: current.token,
        host: DEFAULT_DAEMON_HOST,
        port: actualPort,
        createdAt: current.createdAt,
        updatedAt: new Date().toISOString(),
      };
      writeJsonAtomic(statePath, cleaned, 0o600);
    }
  };

  return {
    server,
    host: DEFAULT_DAEMON_HOST,
    port: actualPort,
    url: `http://${DEFAULT_DAEMON_HOST}:${actualPort}`,
    wsUrl: `ws://${DEFAULT_DAEMON_HOST}:${actualPort}${DAEMON_ROUTES.WS}`,
    token: daemonToken,
    stateDir,
    statePath,
    projectsPath,
    allowedOrigins,
    registry,
    stop,
  };
}

// ---------------------------------------------------------------------------
// CLI Command Entrypoint (`runDaemonCommand`)
// ---------------------------------------------------------------------------

export interface DaemonCommandDeps {
  env?: Record<string, string | undefined>;
  stdout?: (line: string) => void;
  stderr?: (line: string) => void;
  hostPlatform?: NodeJS.Platform;
  /** Injectable server starter for `daemon start --foreground`. */
  startServer?: (options: DaemonServerOptions) => RunningDaemonServer;
  /** Waiter used in foreground mode (defaults to waiting for SIGINT/SIGTERM). */
  waitForShutdownSignal?: (running: RunningDaemonServer) => Promise<void>;
  /** Injectable detached spawner for background `daemon start` (without `--foreground`). */
  spawnBackground?: (args: ParsedDaemonArgs) => Promise<{ pid: number; port: number }>;
  /** Injectable browser opener for `--open`. */
  openBrowser?: (url: string) => Promise<void> | void;
  /** Injectable process liveness check for `status` and `stop`. */
  isProcessAlive?: (pid: number) => boolean;
  /** Injectable process signal sender for `stop`. */
  killProcess?: (pid: number, signal: NodeJS.Signals) => void;
  /** Injectable capabilities probe for `status`. */
  probeCapabilities?: DaemonCapabilitiesProbe;
  /** Injectable autostart installer/uninstaller. */
  installAutostart?: (opts: AutostartInstallOptions) => Promise<AutostartInstallResult>;
  uninstallAutostart?: (opts: AutostartInstallOptions) => Promise<AutostartUninstallResult>;
  /** Injectable native backend resolver / mocks forwarded to `startDaemonServer`. */
  resolveBackend?: NativeVerifyResolver;
  backends?: ResolveNativeBackendOptions['backends'];
  projectActivator?: DaemonProjectActivator;
}

function defaultIsProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function defaultOpenBrowser(url: string, platform: NodeJS.Platform): void {
  const cmd =
    platform === 'darwin' ? 'open' : platform === 'win32' ? 'cmd' : 'xdg-open';
  const args = platform === 'win32' ? ['/c', 'start', '', url] : [url];
  try {
    const child = spawn(cmd, args, { detached: true, stdio: 'ignore' });
    child.unref();
  } catch {
    // Best-effort browser open
  }
}

function maskPairingUrl(port: number, token: string): string {
  const masked = redactSecret(token, token);
  return `http://${DEFAULT_DAEMON_HOST}:${port}/?token=${masked}`;
}

async function defaultSpawnBackground(
  parsed: ParsedDaemonArgs,
  env: Record<string, string | undefined>,
): Promise<{ pid: number; port: number }> {
  const cliEntry = path.resolve(import.meta.dir, '..', 'cli.ts');
  const childArgs = [
    cliEntry,
    'daemon',
    'start',
    '--foreground',
    '--port',
    String(parsed.port),
    '--state-dir',
    parsed.stateDir,
  ];
  for (const origin of parsed.allowOrigins) {
    childArgs.push('--allow-origin', origin);
  }

  const childEnv: Record<string, string | undefined> = { ...env };
  if (parsed.token) {
    childEnv.OPENPEACH_DAEMON_TOKEN = parsed.token;
  }

  const child = spawn(process.execPath, childArgs, {
    detached: true,
    stdio: 'ignore',
    env: childEnv as NodeJS.ProcessEnv,
  });
  child.unref();

  if (!child.pid) {
    throw new DaemonCommandError('Failed to spawn background daemon process.', 1);
  }
  return { pid: child.pid, port: parsed.port };
}

/**
 * Executes `openpeach daemon <start|stop|status|install|uninstall>` and returns
 * a process exit code:
 *   0 — success or `--help`
 *   1 — runtime failure
 *   2 — usage, config, or security validation failure
 */
export async function runDaemonCommand(
  cliArgs: string[],
  deps: DaemonCommandDeps = {},
): Promise<number> {
  const env = deps.env ?? process.env;
  const stdout = deps.stdout ?? ((line: string) => console.log(line));
  const stderr = deps.stderr ?? ((line: string) => console.error(line));
  const hostPlatform = deps.hostPlatform ?? process.platform;
  const isAlive = deps.isProcessAlive ?? defaultIsProcessAlive;
  const killFn =
    deps.killProcess ?? ((pid: number, signal: NodeJS.Signals) => process.kill(pid, signal));

  const secretsToRedact: (string | undefined)[] = [
    env.OPENPEACH_DAEMON_TOKEN,
    env.OPENPEACH_WORKER_TOKEN,
    env.XENOCI_TOKEN,
  ];

  try {
    const parsed = parseDaemonArgs(cliArgs, env);
    if (parsed.token) {
      secretsToRedact.push(parsed.token);
    }

    if (parsed.help) {
      stdout(DAEMON_USAGE);
      return 0;
    }

    const statePath = path.join(parsed.stateDir, 'daemon-state.json');
    const projectsPath = path.join(parsed.stateDir, 'projects.json');

    // -----------------------------------------------------------------------
    // install / uninstall
    // -----------------------------------------------------------------------
    if (parsed.subcommand === 'install') {
      const installer = deps.installAutostart ?? installDaemonAutostart;
      const result = await installer({
        platform: hostPlatform,
        port: parsed.port,
        dryRun: parsed.dryRun,
        env,
      });
      if (result.dryRun) {
        stdout(
          `[dry-run] Would write ${result.platform} autostart service (${result.serviceName}) to:\n` +
            `  ${result.targetPath}\n\n` +
            result.content,
        );
      } else {
        stdout(
          `Installed OpenPeach daemon autostart service (${result.serviceName}):\n` +
            `  File: ${result.targetPath}\n` +
            `  Port: ${parsed.port} (${DEFAULT_DAEMON_HOST})`,
        );
      }
      return 0;
    }

    if (parsed.subcommand === 'uninstall') {
      const uninstaller = deps.uninstallAutostart ?? uninstallDaemonAutostart;
      const result = await uninstaller({
        platform: hostPlatform,
        dryRun: parsed.dryRun,
        env,
      });
      if (result.dryRun) {
        stdout(
          `[dry-run] Would remove ${result.platform} autostart service (${result.serviceName}) at:\n` +
            `  ${result.targetPath}`,
        );
      } else {
        stdout(
          `Uninstalled OpenPeach daemon autostart service (${result.serviceName}).` +
            (result.removedFile ? ` Removed ${result.targetPath}.` : ''),
        );
      }
      return 0;
    }

    // -----------------------------------------------------------------------
    // status
    // -----------------------------------------------------------------------
    if (parsed.subcommand === 'status') {
      const state = readDaemonStateIfExists(statePath);
      const registry = new ProjectRegistry(projectsPath);
      const projectList = registry.list();
      const pid = state?.pid ?? null;
      const running = pid !== null && isAlive(pid);
      const port = state?.port ?? DEFAULT_DAEMON_PORT;
      const capabilities = deps.probeCapabilities
        ? await deps.probeCapabilities()
        : defaultProbeCapabilities(hostPlatform, env);
      const maskedPairingUrl = state ? maskPairingUrl(port, state.token) : null;

      const statusPayload = {
        running,
        pid: running ? pid : null,
        host: DEFAULT_DAEMON_HOST,
        port,
        url: running ? `http://${DEFAULT_DAEMON_HOST}:${port}` : null,
        maskedPairingUrl,
        activeProjectId: projectList.activeProjectId,
        projects: projectList.projects,
        capabilities,
      };

      if (parsed.json) {
        stdout(JSON.stringify(statusPayload, null, 2));
      } else {
        stdout(
          `OpenPeach Daemon Status:\n` +
            `  Running:      ${running ? 'yes' : 'no'}\n` +
            `  PID:          ${running && pid ? pid : '-'}\n` +
            `  Bind:         ${DEFAULT_DAEMON_HOST}:${port}\n` +
            `  Pairing URL:  ${maskedPairingUrl ?? 'not initialized'}\n` +
            `  Projects:     ${projectList.projects.length} registered (active: ${projectList.activeProjectId ?? 'none'})\n` +
            `  Capabilities: localXcode=${capabilities.localXcode}, xenociBox=${capabilities.xenociBox}, remoteWorkerConfigured=${capabilities.remoteWorkerConfigured}`,
        );
      }
      return 0;
    }

    // -----------------------------------------------------------------------
    // stop
    // -----------------------------------------------------------------------
    if (parsed.subcommand === 'stop') {
      const state = readDaemonStateIfExists(statePath);
      if (!state?.pid) {
        stdout('OpenPeach daemon is not running.');
        return 0;
      }

      const targetPid = state.pid;
      if (!isAlive(targetPid)) {
        const cleaned: DaemonStateFile = {
          version: DAEMON_PROTOCOL_VERSION,
          token: state.token,
          host: state.host ?? DEFAULT_DAEMON_HOST,
          port: state.port ?? DEFAULT_DAEMON_PORT,
          createdAt: state.createdAt,
          updatedAt: new Date().toISOString(),
        };
        writeJsonAtomic(statePath, cleaned, 0o600);
        stdout(`OpenPeach daemon (stale PID ${targetPid}) was not running; cleaned up state.`);
        return 0;
      }

      killFn(targetPid, 'SIGTERM');
      const deadline = Date.now() + parsed.stopTimeoutMs;
      while (Date.now() < deadline && isAlive(targetPid)) {
        await new Promise((r) => setTimeout(r, 25));
      }

      if (isAlive(targetPid)) {
        stderr(
          `Error: OpenPeach daemon (PID ${targetPid}) did not exit within ${parsed.stopTimeoutMs}ms after SIGTERM.`,
        );
        return 1;
      }

      const cleaned: DaemonStateFile = {
        version: DAEMON_PROTOCOL_VERSION,
        token: state.token,
        host: state.host ?? DEFAULT_DAEMON_HOST,
        port: state.port ?? DEFAULT_DAEMON_PORT,
        createdAt: state.createdAt,
        updatedAt: new Date().toISOString(),
      };
      writeJsonAtomic(statePath, cleaned, 0o600);
      stdout(`Stopped OpenPeach daemon (PID ${targetPid}).`);
      return 0;
    }

    // -----------------------------------------------------------------------
    // start
    // -----------------------------------------------------------------------
    if (parsed.subcommand === 'start') {
      if (!parsed.foreground) {
        const spawner = deps.spawnBackground ?? ((a) => defaultSpawnBackground(a, env));
        const spawned = await spawner(parsed);
        const url = `http://${DEFAULT_DAEMON_HOST}:${spawned.port}`;
        stdout(
          `OpenPeach daemon started in background:\n` +
            `  PID: ${spawned.pid}\n` +
            `  URL: ${url}`,
        );
        if (parsed.open) {
          const opener = deps.openBrowser ?? ((u) => defaultOpenBrowser(u, hostPlatform));
          await opener(url);
        }
        return 0;
      }

      const startServerFn = deps.startServer ?? startDaemonServer;
      const running = startServerFn({
        host: parsed.host,
        port: parsed.port,
        token: parsed.token,
        allowOrigins: parsed.allowOrigins,
        stateDir: parsed.stateDir,
        hostPlatform,
        env,
        probeCapabilities: deps.probeCapabilities,
        resolveBackend: deps.resolveBackend,
        backends: deps.backends,
        projectActivator: deps.projectActivator,
      });
      secretsToRedact.push(running.token);

      stdout(
        `OpenPeach daemon listening:\n` +
          `  URL:          ${running.url}\n` +
          `  WebSocket:    ${running.wsUrl}\n` +
          `  Bind:         ${running.host}:${running.port} (loopback only)\n` +
          `  Pairing URL:  ${maskPairingUrl(running.port, running.token)}\n` +
          `  State Dir:    ${running.stateDir}`,
      );

      if (parsed.open) {
        const opener = deps.openBrowser ?? ((u) => defaultOpenBrowser(u, hostPlatform));
        await opener(running.url);
      }

      if (deps.waitForShutdownSignal) {
        await deps.waitForShutdownSignal(running);
        await running.stop();
        return 0;
      }

      await new Promise<void>((resolve) => {
        const shutdown = (signal: string): void => {
          stdout(`\nReceived ${signal}, shutting down OpenPeach daemon gracefully...`);
          process.off('SIGINT', onSigint);
          process.off('SIGTERM', onSigterm);
          void running.stop().finally(() => resolve());
        };
        const onSigint = () => shutdown('SIGINT');
        const onSigterm = () => shutdown('SIGTERM');
        process.on('SIGINT', onSigint);
        process.on('SIGTERM', onSigterm);
      });
      return 0;
    }

    return 2;
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    const safeMsg = redactDaemonSecrets(rawMsg, secretsToRedact);
    stderr(`Error: ${safeMsg}`);
    if (err instanceof DaemonCommandError) {
      return err.exitCode;
    }
    if (err instanceof AutostartError) {
      return 1;
    }
    return 1;
  }
}
