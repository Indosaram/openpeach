import { spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export class TauriSecurityError extends Error {
  readonly status: number;

  constructor(message: string, status = 403) {
    super(message);
    this.name = 'TauriSecurityError';
    this.status = status;
  }
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

/**
 * Returns true if and only if the hostname is strictly loopback (127.0.0.1, localhost, or ::1).
 */
export function isLoopbackHost(hostname: string): boolean {
  const normalized = hostname.trim().toLowerCase();
  return LOOPBACK_HOSTS.has(normalized);
}

/**
 * Validates that a URL uses http(s)/ws(s) and points strictly to a loopback host (SSRF defense).
 */
export function assertLoopbackUrl(
  rawUrl: string,
  allowedProtocols: ReadonlySet<string> = new Set(['http:', 'https:'])
): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new TauriSecurityError(`Invalid Tauri devUrl: "${rawUrl}"`, 400);
  }

  if (!allowedProtocols.has(parsed.protocol)) {
    throw new TauriSecurityError(
      `Unsupported protocol "${parsed.protocol}" in Tauri devUrl "${rawUrl}"`,
      403
    );
  }

  if (!isLoopbackHost(parsed.hostname)) {
    throw new TauriSecurityError(
      `Rejected non-loopback Tauri target host "${parsed.hostname}" (only 127.0.0.1, localhost, or [::1] allowed)`,
      403
    );
  }

  return parsed;
}

/**
 * Validates an HTTP `Host` header against loopback hosts and (optionally) an exact expected port.
 * Defends against DNS rebinding attacks.
 */
export function validateLoopbackHostHeader(
  hostHeader: string | null,
  expectedPort?: number
): boolean {
  if (!hostHeader) return false;
  const trimmed = hostHeader.trim().toLowerCase();
  if (!trimmed || trimmed.includes('/') || trimmed.includes('@') || trimmed.includes(' ')) {
    return false;
  }

  let hostname: string;
  let portStr: string | null = null;

  if (trimmed.startsWith('[')) {
    const closeIdx = trimmed.indexOf(']');
    if (closeIdx === -1) return false;
    hostname = trimmed.slice(0, closeIdx + 1);
    const rest = trimmed.slice(closeIdx + 1);
    if (rest.length > 0) {
      if (!rest.startsWith(':')) return false;
      portStr = rest.slice(1);
    }
  } else {
    const colonIdx = trimmed.lastIndexOf(':');
    if (colonIdx !== -1) {
      hostname = trimmed.slice(0, colonIdx);
      portStr = trimmed.slice(colonIdx + 1);
    } else {
      hostname = trimmed;
    }
  }

  if (!isLoopbackHost(hostname)) {
    return false;
  }

  if (expectedPort !== undefined) {
    if (portStr === null) return false;
    const parsedPort = Number(portStr);
    if (!Number.isInteger(parsedPort) || parsedPort !== expectedPort) {
      return false;
    }
  } else if (portStr !== null) {
    const parsedPort = Number(portStr);
    if (!Number.isInteger(parsedPort) || parsedPort <= 0 || parsedPort > 65535) {
      return false;
    }
  }

  return true;
}

function timingSafeStringEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export interface ValidateTauriIpcRequestOptions {
  openpeachPort: number;
  proxyOrigin: string;
  sessionToken: string;
  requireToken?: boolean;
}

export type ValidateTauriIpcRequestResult =
  | { ok: true; corsHeaders: Record<string, string> }
  | { ok: false; status: 403; error: string };

/**
 * Validates `Host`, `Origin`, and `X-OpenPeach-Tauri-Token` on `/api/tauri/invoke` requests.
 * Sets explicit `Access-Control-Allow-Origin: http://127.0.0.1:<proxyPort>` (never `*`).
 */
export function validateTauriIpcRequest(
  req: Request,
  opts: ValidateTauriIpcRequestOptions
): ValidateTauriIpcRequestResult {
  const hostHeader = req.headers.get('host');
  if (!validateLoopbackHostHeader(hostHeader, opts.openpeachPort)) {
    return {
      ok: false,
      status: 403,
      error: `Forbidden: invalid Host header "${hostHeader ?? ''}" (expected loopback port ${opts.openpeachPort})`,
    };
  }

  const originHeader = req.headers.get('origin');
  if (!originHeader || originHeader !== opts.proxyOrigin) {
    return {
      ok: false,
      status: 403,
      error: `Forbidden: invalid Origin header "${originHeader ?? ''}" (expected "${opts.proxyOrigin}")`,
    };
  }

  const requireToken = opts.requireToken !== false;
  if (requireToken) {
    const tokenHeader = req.headers.get('x-openpeach-tauri-token');
    if (!tokenHeader || !timingSafeStringEqual(tokenHeader, opts.sessionToken)) {
      return {
        ok: false,
        status: 403,
        error: 'Forbidden: missing or invalid X-OpenPeach-Tauri-Token header',
      };
    }
  }

  return {
    ok: true,
    corsHeaders: {
      'Access-Control-Allow-Origin': opts.proxyOrigin,
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, X-OpenPeach-Tauri-Token',
      Vary: 'Origin',
    },
  };
}

export type ConfinedAssetPathResult =
  | { ok: true; realPath: string }
  | { ok: false; status: 403 | 404; error: string };

/**
 * Resolves and confines a requested asset path strictly within `projectRoot` using `fs.realpathSync`.
 * Rejects `..` escapes, null bytes, and symlinks pointing outside the project root with HTTP 403.
 */
export function resolveConfinedProjectAssetPath(
  projectRoot: string,
  requestedPath: string
): ConfinedAssetPathResult {
  if (!requestedPath || requestedPath.includes('\0')) {
    return { ok: false, status: 403, error: 'Forbidden: invalid asset path' };
  }

  let decoded: string;
  try {
    decoded = decodeURIComponent(requestedPath);
  } catch {
    return { ok: false, status: 403, error: 'Forbidden: malformed URI encoding in asset path' };
  }

  if (decoded.includes('\0')) {
    return { ok: false, status: 403, error: 'Forbidden: null byte in asset path' };
  }

  let realRoot: string;
  try {
    realRoot = fs.realpathSync(projectRoot);
  } catch {
    return { ok: false, status: 403, error: 'Forbidden: project root does not exist' };
  }

  const normalizedRel = decoded.replace(/^\/+/, '');
  const candidatePath = path.isAbsolute(decoded)
    ? path.resolve(decoded)
    : path.resolve(realRoot, normalizedRel);

  // Lexical confinement check first so non-existent traversal paths (`../../etc/passwd`) return 403, not 404.
  const relLexical = path.relative(realRoot, candidatePath);
  if (relLexical.startsWith('..') || path.isAbsolute(relLexical)) {
    return {
      ok: false,
      status: 403,
      error: `Forbidden: asset path "${requestedPath}" escapes project root`,
    };
  }

  if (!fs.existsSync(candidatePath)) {
    return { ok: false, status: 404, error: `Asset not found: "${requestedPath}"` };
  }

  let realCandidate: string;
  try {
    realCandidate = fs.realpathSync(candidatePath);
  } catch {
    return { ok: false, status: 403, error: 'Forbidden: unable to resolve asset realpath' };
  }

  const relReal = path.relative(realRoot, realCandidate);
  if (relReal.startsWith('..') || path.isAbsolute(relReal)) {
    return {
      ok: false,
      status: 403,
      error: `Forbidden: symlinked asset path "${requestedPath}" escapes project root`,
    };
  }

  try {
    if (!fs.statSync(realCandidate).isFile()) {
      return { ok: false, status: 403, error: `Forbidden: "${requestedPath}" is not a regular file` };
    }
  } catch {
    return { ok: false, status: 404, error: `Asset not found: "${requestedPath}"` };
  }

  return { ok: true, realPath: realCandidate };
}

/**
 * Serves a confined project asset for `/api/tauri/asset`, enforcing loopback Host validation
 * and `fs.realpathSync` project-root confinement.
 */
export function serveTauriAssetRequest(
  req: Request,
  projectRoot: string,
  requestedPath: string,
  openpeachPort?: number
): Response {
  const hostHeader = req.headers.get('host');
  if (!validateLoopbackHostHeader(hostHeader, openpeachPort)) {
    return new Response(JSON.stringify({ error: 'Forbidden: invalid Host header' }), {
      status: 403,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const resolved = resolveConfinedProjectAssetPath(projectRoot, requestedPath);
  if (!resolved.ok) {
    return new Response(JSON.stringify({ error: resolved.error }), {
      status: resolved.status,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const file = Bun.file(resolved.realPath);
  return new Response(file, {
    status: 200,
    headers: {
      'Content-Type': file.type || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    },
  });
}

export interface SpawnProcessGroupOptions {
  cwd: string;
  env?: Record<string, string | undefined>;
  stdio?: 'pipe' | 'ignore';
  windowsVerbatimArguments?: boolean;
}

/**
 * Spawns a command in its own POSIX process group (`detached: true`) so grandchildren
 * (Vite, esbuild, cargo, rustc, sh) can be cleanly terminated via `process.kill(-pid, ...)`.
 */
export function spawnProcessGroup(
  command: string,
  args: string[],
  opts: SpawnProcessGroupOptions
): ChildProcess {
  const stdioMode = opts.stdio ?? 'pipe';
  const child = spawn(command, args, {
    cwd: opts.cwd,
    env: opts.env ? ({ ...process.env, ...opts.env } as NodeJS.ProcessEnv) : process.env,
    detached: process.platform !== 'win32',
    windowsHide: true,
    ...(opts.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
    stdio: stdioMode === 'pipe' ? ['ignore', 'pipe', 'pipe'] : 'ignore',
  });
  return child;
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    return code === 'EPERM';
  }
}

function signalProcessGroup(pid: number, signal: NodeJS.Signals): void {
  if (process.platform === 'win32') {
    // On Windows, `process.kill(pid, 'SIGTERM')` only terminates the root `cmd.exe` process via
    // TerminateProcess and orphans child dev servers (Vite/Node/esbuild). Always kill the full
    // process tree immediately via `taskkill /t /f`.
    try {
      const res = Bun.spawnSync(['taskkill', '/pid', String(pid), '/t', '/f'], {
        stdout: 'ignore',
        stderr: 'ignore',
      });
      if (res.exitCode === 0) return;
    } catch {
      // Fall through to process.kill
    }
  } else {
    try {
      process.kill(-pid, signal);
      return;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === 'ESRCH') {
        // Process group may already be gone; fall through to direct pid signal just in case.
      }
    }
  }
  try {
    process.kill(pid, signal);
  } catch {
    // Already exited
  }
}

/**
 * Terminates a child process and its entire POSIX process group via SIGTERM -> bounded SIGKILL.
 */
export async function killProcessGroup(
  childOrPid: ChildProcess | number | null | undefined,
  opts?: { sigtermTimeoutMs?: number }
): Promise<void> {
  if (childOrPid == null) return;
  const pid = typeof childOrPid === 'number' ? childOrPid : childOrPid.pid;
  if (!pid || pid <= 0) return;

  const child = typeof childOrPid === 'number' ? null : childOrPid;
  const timeoutMs = opts?.sigtermTimeoutMs ?? 1500;

  if (child && (child.exitCode !== null || child.signalCode !== null)) {
    // Still send SIGTERM/SIGKILL to the process group in case grandchildren survived.
    signalProcessGroup(pid, 'SIGTERM');
    return;
  }

  const exitPromise = child
    ? new Promise<void>((resolve) => {
        if (child.exitCode !== null || child.signalCode !== null) {
          resolve();
          return;
        }
        const onDone = () => resolve();
        child.once('exit', onDone);
        child.once('close', onDone);
      })
    : null;

  signalProcessGroup(pid, 'SIGTERM');

  const deadline = Date.now() + timeoutMs;
  if (exitPromise) {
    await Promise.race([
      exitPromise,
      new Promise<void>((resolve) => setTimeout(resolve, timeoutMs)),
    ]);
  } else {
    while (Date.now() < deadline && isPidAlive(pid)) {
      await new Promise<void>((resolve) => setTimeout(resolve, 40));
    }
  }

  const stillRunning =
    (child ? child.exitCode === null && child.signalCode === null : false) || isPidAlive(pid);
  if (stillRunning) {
    signalProcessGroup(pid, 'SIGKILL');
    if (exitPromise) {
      await Promise.race([
        exitPromise,
        new Promise<void>((resolve) => setTimeout(resolve, 500)),
      ]);
    } else {
      const killDeadline = Date.now() + 500;
      while (Date.now() < killDeadline && isPidAlive(pid)) {
        await new Promise<void>((resolve) => setTimeout(resolve, 25));
      }
    }
  }
}

/**
 * Injects a `<script>` tag at the very top of `<head>` in an HTML document.
 * If `scriptOrTag` is raw JS code (not wrapped in `<script>`), wraps it automatically.
 */
export function injectHeadScript(html: string, scriptOrTag: string): string {
  const trimmed = scriptOrTag.trim();
  if (!trimmed) return html;

  const tag = /^<script\b/i.test(trimmed) ? trimmed : `<script>${trimmed}</script>`;

  const headOpenMatch = /<head\b[^>]*>/i.exec(html);
  if (headOpenMatch) {
    const insertAt = headOpenMatch.index + headOpenMatch[0].length;
    return `${html.slice(0, insertAt)}\n${tag}\n${html.slice(insertAt)}`;
  }

  const htmlOpenMatch = /<html\b[^>]*>/i.exec(html);
  if (htmlOpenMatch) {
    const insertAt = htmlOpenMatch.index + htmlOpenMatch[0].length;
    return `${html.slice(0, insertAt)}\n<head>\n${tag}\n</head>\n${html.slice(insertAt)}`;
  }

  const doctypeMatch = /<!doctype\b[^>]*>/i.exec(html);
  if (doctypeMatch) {
    const insertAt = doctypeMatch.index + doctypeMatch[0].length;
    return `${html.slice(0, insertAt)}\n${tag}\n${html.slice(insertAt)}`;
  }

  return `${tag}\n${html}`;
}

interface ProxyWsData {
  upstreamUrl: string;
  protocols: string[];
  upstream: WebSocket | null;
  pendingMessages: Array<string | Uint8Array>;
}

export interface TauriDevSupervisorOptions {
  projectDir: string;
  tauriDir?: string;
  devUrl?: string | null;
  beforeDevCommand?: string | null;
  beforeDevCommandCwd?: string | null;
  frontendDist?: string | null;
  injectScript?: string | (() => string);
  proxyPort?: number;
  readyTimeoutMs?: number;
  pollIntervalMs?: number;
  onLog?: (source: 'stdout' | 'stderr', line: string) => void;
}

const HOP_BY_HOP_HEADERS = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);

async function isUrlReachable(url: string, timeoutMs = 1000): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: 'GET',
      signal: controller.signal,
      redirect: 'manual',
    });
    // Drain body to avoid leaking sockets
    try {
      await res.arrayBuffer();
    } catch {
      // Ignore body read error
    }
    return true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

export class TauriDevSupervisor {
  private readonly options: TauriDevSupervisorOptions;
  private server: ReturnType<typeof Bun.serve<ProxyWsData>> | null = null;
  private devChild: ChildProcess | null = null;
  private upstreamDevUrl: URL | null = null;
  private staticRootDir: string | null = null;
  private attachedToExisting = false;
  private injectScriptProvider: string | (() => string);
  private stopped = false;
  private startGeneration = 0;

  constructor(options: TauriDevSupervisorOptions) {
    this.options = options;
    this.injectScriptProvider = options.injectScript ?? '';
  }

  get proxyPort(): number {
    if (!this.server || typeof this.server.port !== 'number') {
      throw new Error('TauriDevSupervisor has not been started');
    }
    return this.server.port;
  }

  get proxyOrigin(): string {
    return `http://127.0.0.1:${this.proxyPort}`;
  }

  get proxyUrl(): string {
    return `${this.proxyOrigin}/`;
  }

  get isAttachedToExistingDevServer(): boolean {
    return this.attachedToExisting;
  }

  get spawnedDevPid(): number | null {
    return this.devChild?.pid ?? null;
  }

  setInjectScript(script: string | (() => string)): void {
    this.injectScriptProvider = script;
  }

  private getInjectedScript(): string {
    return typeof this.injectScriptProvider === 'function'
      ? this.injectScriptProvider()
      : this.injectScriptProvider;
  }

  private resolveStaticRoot(): string {
    const { projectDir, tauriDir, frontendDist } = this.options;
    if (frontendDist) {
      const base = tauriDir ?? path.join(projectDir, 'src-tauri');
      const fromTauri = path.resolve(base, frontendDist);
      if (fs.existsSync(fromTauri) && fs.statSync(fromTauri).isDirectory()) {
        return fromTauri;
      }
      const fromProject = path.resolve(projectDir, frontendDist);
      if (fs.existsSync(fromProject) && fs.statSync(fromProject).isDirectory()) {
        return fromProject;
      }
    }
    return path.resolve(projectDir);
  }

  async start(): Promise<{ proxyUrl: string; proxyOrigin: string; proxyPort: number }> {
    const generation = ++this.startGeneration;
    this.stopped = false;

    if (this.options.devUrl) {
      // Strictly validate loopback-only upstream URL (SSRF prevention)
      this.upstreamDevUrl = assertLoopbackUrl(this.options.devUrl);
      const devUrlStr = this.upstreamDevUrl.toString();

      if (await isUrlReachable(devUrlStr, 800)) {
        if (this.stopped || generation !== this.startGeneration) {
          throw new Error('TauriDevSupervisor stopped during start');
        }
        this.attachedToExisting = true;
      } else if (this.options.beforeDevCommand) {
        if (this.stopped || generation !== this.startGeneration) {
          throw new Error('TauriDevSupervisor stopped during start');
        }
        this.attachedToExisting = false;
        await this.spawnAndAwaitDevServer(this.options.beforeDevCommand, devUrlStr, generation);
      } else {
        this.attachedToExisting = false;
      }
    } else {
      this.upstreamDevUrl = null;
      this.staticRootDir = this.resolveStaticRoot();
    }

    if (this.stopped || generation !== this.startGeneration) {
      throw new Error('TauriDevSupervisor stopped during start');
    }

    this.server = Bun.serve<ProxyWsData>({
      hostname: '127.0.0.1',
      port: this.options.proxyPort ?? 0,
      fetch: (req, srv) => this.handleProxyRequest(req, srv),
      websocket: {
        open: (ws) => {
          const { upstreamUrl, protocols } = ws.data;
          let upstream: WebSocket;
          try {
            upstream =
              protocols.length > 0 ? new WebSocket(upstreamUrl, protocols) : new WebSocket(upstreamUrl);
          } catch {
            try {
              ws.close(1011, 'Failed to connect to upstream WebSocket');
            } catch {
              // Ignore
            }
            return;
          }

          upstream.binaryType = 'arraybuffer';
          ws.data.upstream = upstream;

          upstream.addEventListener('open', () => {
            const queued = ws.data.pendingMessages.splice(0);
            for (const msg of queued) {
              try {
                upstream.send(msg);
              } catch {
                // Ignore
              }
            }
          });

          upstream.addEventListener('message', (event) => {
            try {
              if (typeof event.data === 'string') {
                ws.send(event.data);
              } else if (event.data instanceof ArrayBuffer) {
                ws.send(new Uint8Array(event.data));
              } else if (ArrayBuffer.isView(event.data)) {
                ws.send(
                  new Uint8Array(event.data.buffer, event.data.byteOffset, event.data.byteLength)
                );
              }
            } catch {
              // Client socket closed
            }
          });

          upstream.addEventListener('close', (event) => {
            try {
              const code =
                event.code >= 1000 && event.code <= 4999 && event.code !== 1005 && event.code !== 1006
                  ? event.code
                  : 1000;
              ws.close(code, event.reason || '');
            } catch {
              // Already closed
            }
          });

          upstream.addEventListener('error', () => {
            try {
              ws.close(1011, 'Upstream WebSocket error');
            } catch {
              // Already closed
            }
          });
        },
        message: (ws, message) => {
          const upstream = ws.data.upstream;
          const payload: string | Uint8Array =
            typeof message === 'string' ? message : new Uint8Array(message);
          if (upstream && upstream.readyState === WebSocket.OPEN) {
            try {
              upstream.send(payload);
            } catch {
              // Ignore
            }
          } else if (upstream && upstream.readyState === WebSocket.CONNECTING) {
            ws.data.pendingMessages.push(payload);
          }
        },
        close: (ws, code, reason) => {
          const upstream = ws.data.upstream;
          ws.data.upstream = null;
          ws.data.pendingMessages.length = 0;
          if (
            upstream &&
            (upstream.readyState === WebSocket.OPEN || upstream.readyState === WebSocket.CONNECTING)
          ) {
            try {
              const safeCode =
                code >= 1000 && code <= 4999 && code !== 1005 && code !== 1006 ? code : 1000;
              upstream.close(safeCode, reason || '');
            } catch {
              // Ignore
            }
          }
        },
      },
    });

    return {
      proxyUrl: this.proxyUrl,
      proxyOrigin: this.proxyOrigin,
      proxyPort: this.proxyPort,
    };
  }

  private async spawnAndAwaitDevServer(
    command: string,
    devUrl: string,
    generation: number
  ): Promise<void> {
    const cwd = this.options.beforeDevCommandCwd
      ? path.resolve(this.options.projectDir, this.options.beforeDevCommandCwd)
      : path.resolve(this.options.projectDir);

    const isWin = process.platform === 'win32';
    const shellCmd = isWin ? process.env.ComSpec || 'cmd.exe' : '/bin/sh';
    const shellArgs = isWin ? ['/d', '/s', '/c', `"${command}"`] : ['-c', command];

    const child = spawnProcessGroup(shellCmd, shellArgs, {
      cwd,
      stdio: 'pipe',
      windowsVerbatimArguments: isWin,
    });
    this.devChild = child;

    let stderrTail = '';
    const forwardLines = (source: 'stdout' | 'stderr', chunk: Buffer) => {
      const text = chunk.toString('utf8');
      if (source === 'stderr') {
        stderrTail = (stderrTail + text).slice(-2000);
      }
      if (this.options.onLog) {
        for (const line of text.split(/\r?\n/)) {
          if (line.length > 0) this.options.onLog(source, line);
        }
      }
    };

    child.stdout?.on('data', (chunk: Buffer) => forwardLines('stdout', chunk));
    child.stderr?.on('data', (chunk: Buffer) => forwardLines('stderr', chunk));

    const exitState: { exited: { code: number | null; signal: NodeJS.Signals | null } | null } = {
      exited: null,
    };
    child.once('exit', (code, signal) => {
      exitState.exited = { code, signal };
    });

    const readyTimeoutMs = this.options.readyTimeoutMs ?? 30_000;
    const pollIntervalMs = this.options.pollIntervalMs ?? 150;
    const deadline = Date.now() + readyTimeoutMs;

    while (Date.now() < deadline) {
      if (this.stopped || generation !== this.startGeneration) {
        await killProcessGroup(child);
        if (this.devChild === child) {
          this.devChild = null;
        }
        return;
      }
      if (await isUrlReachable(devUrl, 750)) {
        if (this.stopped || generation !== this.startGeneration) {
          await killProcessGroup(child);
          if (this.devChild === child) {
            this.devChild = null;
          }
        }
        return;
      }
      if (exitState.exited) {
        const { code, signal } = exitState.exited;
        await killProcessGroup(child);
        this.devChild = null;
        throw new Error(
          `Tauri beforeDevCommand "${command}" exited prematurely (code=${code}, signal=${signal}) before ${devUrl} became ready.${stderrTail ? `\n${stderrTail}` : ''}`
        );
      }
      await new Promise<void>((resolve) => setTimeout(resolve, pollIntervalMs));
    }

    await killProcessGroup(child);
    this.devChild = null;
    throw new Error(
      `Timed out after ${readyTimeoutMs}ms waiting for Tauri dev server at ${devUrl} (command: "${command}")`
    );
  }

  private async handleProxyRequest(
    req: Request,
    srv: ReturnType<typeof Bun.serve<ProxyWsData>>
  ): Promise<Response | undefined> {
    const reqUrl = new URL(req.url);

    // Handle WebSocket upgrade passthrough for Vite/Bun HMR
    if (req.headers.get('upgrade')?.toLowerCase() === 'websocket') {
      if (!this.upstreamDevUrl) {
        return new Response('WebSocket upgrade unavailable in static fallback mode', {
          status: 400,
        });
      }

      const wsProtocol = this.upstreamDevUrl.protocol === 'https:' ? 'wss:' : 'ws:';
      const upstreamWsUrl = `${wsProtocol}//${this.upstreamDevUrl.host}${reqUrl.pathname}${reqUrl.search}`;
      const rawProtoHeader = req.headers.get('sec-websocket-protocol');
      const protocols = rawProtoHeader
        ? rawProtoHeader
            .split(',')
            .map((p) => p.trim())
            .filter(Boolean)
        : [];

      const upgradeHeaders: Record<string, string> = {};
      if (protocols.length > 0) {
        upgradeHeaders['Sec-WebSocket-Protocol'] = protocols[0]!;
      }

      const upgraded = srv.upgrade(req, {
        data: {
          upstreamUrl: upstreamWsUrl,
          protocols,
          upstream: null,
          pendingMessages: [],
        },
        headers: upgradeHeaders,
      });

      if (upgraded) {
        return undefined;
      }
      return new Response('WebSocket upgrade failed', { status: 500 });
    }

    // Static fallback when no devUrl is configured
    if (!this.upstreamDevUrl) {
      return this.handleStaticFallback(reqUrl);
    }

    // Reverse proxy HTTP request to upstream loopback devUrl
    const targetUrl = new URL(`${reqUrl.pathname}${reqUrl.search}`, this.upstreamDevUrl);
    const upstreamHeaders = new Headers();
    req.headers.forEach((value, key) => {
      const lower = key.toLowerCase();
      if (HOP_BY_HOP_HEADERS.has(lower) || lower === 'host' || lower === 'accept-encoding') {
        return;
      }
      upstreamHeaders.set(key, value);
    });
    upstreamHeaders.set('host', this.upstreamDevUrl.host);
    // Request uncompressed response so HTML <head> shim injection is reliable
    upstreamHeaders.set('accept-encoding', 'identity');

    const hasBody = req.method !== 'GET' && req.method !== 'HEAD';
    let upstreamRes: Response;
    try {
      upstreamRes = await fetch(targetUrl.toString(), {
        method: req.method,
        headers: upstreamHeaders,
        body: hasBody ? await req.arrayBuffer() : undefined,
        redirect: 'manual',
      });
    } catch (err) {
      return new Response(
        `OpenPeach Tauri proxy failed to reach upstream dev server (${targetUrl.toString()}): ${err instanceof Error ? err.message : String(err)}`,
        { status: 502, headers: { 'Content-Type': 'text/plain; charset=utf-8' } }
      );
    }

    const resHeaders = new Headers();
    upstreamRes.headers.forEach((value, key) => {
      const lower = key.toLowerCase();
      if (HOP_BY_HOP_HEADERS.has(lower) || lower === 'content-encoding') {
        return;
      }
      resHeaders.set(key, value);
    });

    const contentType = upstreamRes.headers.get('content-type') ?? '';
    if (contentType.toLowerCase().includes('text/html')) {
      const html = await upstreamRes.text();
      const injected = injectHeadScript(html, this.getInjectedScript());
      resHeaders.delete('content-length');
      return new Response(injected, {
        status: upstreamRes.status,
        statusText: upstreamRes.statusText,
        headers: resHeaders,
      });
    }

    resHeaders.delete('content-length');
    return new Response(upstreamRes.body, {
      status: upstreamRes.status,
      statusText: upstreamRes.statusText,
      headers: resHeaders,
    });
  }

  private async handleStaticFallback(reqUrl: URL): Promise<Response> {
    const staticRoot = this.staticRootDir ?? path.resolve(this.options.projectDir);
    let relPath = reqUrl.pathname;
    if (relPath === '/' || relPath === '') {
      relPath = 'index.html';
    } else if (relPath.endsWith('/')) {
      relPath = `${relPath.replace(/^\/+/, '')}index.html`;
    } else {
      relPath = relPath.replace(/^\/+/, '');
    }

    const resolved = resolveConfinedProjectAssetPath(staticRoot, relPath);
    if (!resolved.ok) {
      return new Response(resolved.error, {
        status: resolved.status,
        headers: { 'Content-Type': 'text/plain; charset=utf-8' },
      });
    }

    const file = Bun.file(resolved.realPath);
    const ext = path.extname(resolved.realPath).toLowerCase();
    if (ext === '.html' || ext === '.htm') {
      const html = await file.text();
      const injected = injectHeadScript(html, this.getInjectedScript());
      return new Response(injected, {
        status: 200,
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-cache',
        },
      });
    }

    return new Response(file, {
      status: 200,
      headers: {
        'Content-Type': file.type || 'application/octet-stream',
        'Cache-Control': 'no-cache',
      },
    });
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.startGeneration += 1;
    const srv = this.server;
    this.server = null;
    if (srv) {
      try {
        srv.stop(true);
      } catch {
        // Ignore
      }
    }

    const child = this.devChild;
    this.devChild = null;
    if (child) {
      await killProcessGroup(child);
    }
  }
}
