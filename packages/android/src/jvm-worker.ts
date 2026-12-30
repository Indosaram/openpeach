import { spawn, type ChildProcessByStdio } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { resolvePackageRoot } from '../../core/src/package-paths.ts';
import {
  AndroidProjectScanError,
  resolveKotlinRuntimeDir,
  resolveKotlinRuntimeSources,
  scanAndroidProject,
  writeResourceStub,
  type AndroidEntryPoint,
  type AndroidProjectScan,
} from './project-scanner.ts';

export interface KotlincDiagnostic {
  file: string;
  line: number;
  column: number;
  severity: 'error' | 'warning';
  message: string;
  phase: 'compile';
}

export interface AndroidJvmWorkerOptions {
  projectDir: string;
  /** Root directory for build caches (defaults to `<packageRoot>/.omo/build-cache/android`). Must be outside `projectDir`. */
  cacheRoot?: string;
  /** Timeout for `kotlinc` compilation in milliseconds (default: 60_000). */
  compileTimeoutMs?: number;
  /** Per-request NDJSON RPC timeout in milliseconds (default: 15_000). */
  rpcTimeoutMs?: number;
  /** Graceful shutdown timeout before SIGTERM/SIGKILL escalation in milliseconds (default: 2_000). */
  shutdownTimeoutMs?: number;
  /** Custom `kotlinc` binary path/name (default: `'kotlinc'`). */
  kotlincBin?: string;
  /** Custom `java` binary path/name (default: `'java'`). */
  javaBin?: string;
}

export interface AndroidWorkerError {
  ok: false;
  phase: 'resolve' | 'compile' | 'evaluate' | 'render';
  error: string;
  diagnostics?: KotlincDiagnostic[];
  file?: string;
  line?: number;
  column?: number;
  compileMs?: number;
  evalMs?: number;
  changedFile?: string;
  rawOutput?: string;
}

export interface AndroidCompileAndReloadSuccess {
  ok: true;
  scene: Record<string, unknown>;
  stateSnapshot: Record<string, unknown>;
  statePreserved: boolean;
  compileMs: number;
  evalMs: number;
  version: number;
  classLoaderId?: number;
  classesDir: string;
  scan: AndroidProjectScan;
  changedFile?: string;
}

export type AndroidCompileAndReloadResult = AndroidCompileAndReloadSuccess | AndroidWorkerError;

export interface AndroidInputPayload {
  type: 'tap' | 'click' | 'press' | 'text' | 'input' | 'scroll';
  targetId?: string;
  nodePath?: string;
  text?: string;
  deltaY?: number;
}

export interface AndroidInputSuccess {
  ok: true;
  scene: Record<string, unknown>;
  stateSnapshot: Record<string, unknown>;
  statePreserved: boolean;
  handled: boolean;
  evalMs: number;
}

export type AndroidInputResult = AndroidInputSuccess | AndroidWorkerError;

export interface AndroidRenderSuccess {
  ok: true;
  scene: Record<string, unknown>;
  stateSnapshot: Record<string, unknown>;
  statePreserved: boolean;
  evalMs: number;
}

export type AndroidRenderResult = AndroidRenderSuccess | AndroidWorkerError;

interface SpawnOutput {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

interface PendingRpc {
  id: number;
  resolve: (value: Record<string, unknown>) => void;
  reject: (reason: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

const DEFAULT_COMPILE_TIMEOUT_MS = 60_000;
const DEFAULT_RPC_TIMEOUT_MS = 15_000;
/** How often a process group is looked at, which nothing tells the end of. */
const GROUP_LOOK_MS = 10;
const DEFAULT_SHUTDOWN_TIMEOUT_MS = 2_000;
const MAX_STDERR_LINES = 60;

/**
 * Returns the default Android build cache root under `<packageRoot>/.omo/build-cache/android`.
 */
export function resolveDefaultAndroidCacheRoot(): string {
  return path.join(resolvePackageRoot(), '.omo', 'build-cache', 'android');
}

/**
 * Computes a stable short hash for a user project directory to namespace its scratch cache.
 */
export function computeProjectHash(projectDir: string): string {
  return crypto.createHash('sha256').update(path.resolve(projectDir)).digest('hex').slice(0, 16);
}

/**
 * Computes a deterministic SHA-256 hash over all Kotlin runtime host and shim sources
 * under `kotlin/OpenPeachCompose/src`.
 */
export function computeKotlinRuntimeHash(runtimeSources: string[] = resolveKotlinRuntimeSources()): string {
  const runtimeDir = resolveKotlinRuntimeDir();
  const hash = crypto.createHash('sha256');
  const sorted = [...runtimeSources].sort((a, b) => a.localeCompare(b));
  for (const filePath of sorted) {
    const rel = path.relative(runtimeDir, filePath).replace(/\\/g, '/');
    hash.update(rel);
    hash.update('\0');
    hash.update(fs.readFileSync(filePath));
    hash.update('\0');
  }
  return hash.digest('hex').slice(0, 16);
}

/**
 * Parses `kotlinc` stderr/stdout output into structured compile diagnostics.
 * Supports standard `file:line:col: error: message`, `file:line: error: message`,
 * and top-level `error: message` lines.
 */
export function parseKotlincDiagnostics(rawOutput: string): KotlincDiagnostic[] {
  const diagnostics: KotlincDiagnostic[] = [];
  const lines = rawOutput.split(/\r?\n/);

  // Matches: /path/to/File.kt:12:5: error: unresolved reference: foo
  const fileLineColRe = /^(.+?):(\d+):(\d+):\s*(error|warning):\s*(.+)$/;
  // Matches: /path/to/File.kt:12: error: message
  const fileLineRe = /^(.+?):(\d+):\s*(error|warning):\s*(.+)$/;
  // Matches: error: some compiler error
  const topLevelErrorRe = /^(error|warning):\s*(.+)$/;

  for (const rawLine of lines) {
    const line = rawLine.trimEnd();
    if (!line) continue;

    const m1 = line.match(fileLineColRe);
    if (m1) {
      diagnostics.push({
        file: m1[1]!.trim(),
        line: Number.parseInt(m1[2]!, 10),
        column: Number.parseInt(m1[3]!, 10),
        severity: m1[4] as 'error' | 'warning',
        message: m1[5]!.trim(),
        phase: 'compile',
      });
      continue;
    }

    const m2 = line.match(fileLineRe);
    if (m2) {
      diagnostics.push({
        file: m2[1]!.trim(),
        line: Number.parseInt(m2[2]!, 10),
        column: 1,
        severity: m2[3] as 'error' | 'warning',
        message: m2[4]!.trim(),
        phase: 'compile',
      });
      continue;
    }

    const m3 = line.match(topLevelErrorRe);
    if (m3) {
      diagnostics.push({
        file: '',
        line: 0,
        column: 0,
        severity: m3[1] as 'error' | 'warning',
        message: m3[2]!.trim(),
        phase: 'compile',
      });
    }
  }

  return diagnostics;
}

/**
 * Ensures a cache path is strictly outside the user's project directory (Guardrail #1).
 */
function assertOutsideProjectDir(targetDir: string, projectDir: string): void {
  const resolvedTarget = path.resolve(targetDir);
  const resolvedProject = path.resolve(projectDir);
  const rel = path.relative(resolvedProject, resolvedTarget);
  if (rel === '' || (!rel.startsWith('..' + path.sep) && rel !== '..' && !path.isAbsolute(rel))) {
    throw new Error(
      `Refusing to write Android build cache inside user project directory: ${resolvedTarget}`
    );
  }
}

/**
 * Terminates a child process and its POSIX process group cleanly (`SIGTERM` -> `SIGKILL`).
 */
export async function terminateProcessGroup(
  child: { pid?: number; exitCode: number | null; kill: (signal?: NodeJS.Signals) => boolean; once: (event: 'exit', cb: () => void) => void },
  graceMs = DEFAULT_SHUTDOWN_TIMEOUT_MS
): Promise<void> {
  if (child.exitCode !== null) return;
  const pid = child.pid;

  const waitForExit = (timeoutMs: number): Promise<boolean> =>
    new Promise((resolve) => {
      if (child.exitCode !== null) {
        resolve(true);
        return;
      }
      let settled = false;
      const onExit = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(true);
      };
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        resolve(child.exitCode !== null);
      }, timeoutMs);
      child.once('exit', onExit);
    });

  const signalGroup = (signal: NodeJS.Signals) => {
    if (pid !== undefined && process.platform === 'win32') {
      // On Windows, `child.kill('SIGTERM')` hard-kills ONLY the root process (`cmd.exe`) via
      // TerminateProcess, leaving child `java.exe` orphaned before SIGKILL is ever reached.
      // Terminate the entire process tree immediately via `taskkill /t /f`.
      try {
        const res = Bun.spawnSync(['taskkill', '/pid', String(pid), '/t', '/f'], {
          stdout: 'ignore',
          stderr: 'ignore',
        });
        if (res.exitCode === 0) return;
      } catch {
        // Fall through to child.kill
      }
    } else if (pid !== undefined) {
      try {
        process.kill(-pid, signal);
        return;
      } catch {
        // Fall through to direct child.kill if process group already gone
      }
    }
    try {
      child.kill(signal);
    } catch {
      // Ignore ESRCH
    }
  };

  const groupLives = (): boolean => {
    if (pid === undefined || process.platform === 'win32') return false;
    try {
      process.kill(-pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  // The child can be gone before the processes it started are.
  const waitForGroup = async (timeoutMs: number): Promise<boolean> => {
    const until = Date.now() + timeoutMs;
    if (!(await waitForExit(timeoutMs))) return false;
    while (groupLives()) {
      if (Date.now() >= until) return false;
      await new Promise((resolve) => setTimeout(resolve, GROUP_LOOK_MS));
    }
    return true;
  };

  signalGroup('SIGTERM');
  if (await waitForGroup(graceMs)) return;
  signalGroup('SIGKILL');
  await waitForGroup(Math.min(graceMs, 1_500));
}

function quoteWinCmdArg(arg: string): string {
  if (/[\0\r\n]/.test(arg)) {
    throw new Error('Invalid control character in command argument');
  }
  if (arg.length === 0) return '""';
  if (!/[\s"&|<>()^;=%]/.test(arg)) return arg;
  return `"${arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"`;
}

function resolveWindowsBatchSpawn(
  bin: string,
  args: string[]
): { bin: string; args: string[]; windowsVerbatimArguments?: boolean } {
  if (process.platform !== 'win32') {
    return { bin, args };
  }
  const resolved =
    (typeof Bun !== 'undefined' ? Bun.which(bin) : null) ??
    (typeof Bun !== 'undefined' && !/\.(?:exe|bat|cmd)$/i.test(bin)
      ? Bun.which(`${bin}.bat`) ?? Bun.which(`${bin}.cmd`)
      : null);
  const target = resolved ?? bin;
  if (/\.(?:bat|cmd)$/i.test(target)) {
    const cmdLine = `"${[quoteWinCmdArg(target), ...args.map(quoteWinCmdArg)].join(' ')}"`;
    return {
      bin: process.env.ComSpec || 'cmd.exe',
      args: ['/d', '/s', '/c', cmdLine],
      windowsVerbatimArguments: true,
    };
  }
  return { bin: target, args };
}

/**
 * Spawns a short-lived command (such as `kotlinc`) in its own POSIX process group
 * with bounded timeout and clean group termination on timeout.
 */
export async function runCommandAsync(
  bin: string,
  args: string[],
  timeoutMs: number,
  options: { cwd?: string; env?: NodeJS.ProcessEnv; signal?: AbortSignal } = {}
): Promise<SpawnOutput> {
  const { signal, ...where } = options;
  signal?.throwIfAborted();
  return new Promise<SpawnOutput>((resolve, reject) => {
    const resolvedCmd = resolveWindowsBatchSpawn(bin, args);
    const child = spawn(resolvedCmd.bin, resolvedCmd.args, {
      ...where,
      detached: process.platform !== 'win32',
      windowsHide: true,
      ...(resolvedCmd.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;
    let ending: Promise<void> | null = null;

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk;
    });

    const timer = setTimeout(() => {
      timedOut = true;
      ending ??= terminateProcessGroup(child, 500);
    }, timeoutMs);
    // The whole group goes, so a build tool's own compilers end with it.
    const abort = () => {
      ending ??= terminateProcessGroup(child, 500);
    };
    signal?.addEventListener('abort', abort, { once: true });

    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      reject(err);
    });

    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      const output = { exitCode: code, stdout, stderr, timedOut };
      void (ending ?? Promise.resolve()).then(() => resolve(output));
    });
  });
}

export interface EnsureRuntimeHostJarOptions {
  cacheRoot?: string;
  kotlincBin?: string;
  compileTimeoutMs?: number;
}

export interface RuntimeHostJarResult {
  jarPath: string;
  hash: string;
  cached: boolean;
  compileMs: number;
}

/**
 * Precompiles `kotlin/OpenPeachCompose/src/*.kt` into a content-hashed runtime host JAR
 * under `<cacheRoot>/runtime-host-<sha256>.jar` using atomic rename.
 */
export async function ensureRuntimeHostJar(
  options: EnsureRuntimeHostJarOptions = {}
): Promise<RuntimeHostJarResult> {
  const cacheRoot = path.resolve(options.cacheRoot ?? resolveDefaultAndroidCacheRoot());
  const kotlincBin = options.kotlincBin ?? 'kotlinc';
  const compileTimeoutMs = options.compileTimeoutMs ?? DEFAULT_COMPILE_TIMEOUT_MS;

  const sources = resolveKotlinRuntimeSources();
  if (sources.length === 0) {
    throw new Error(
      `No Kotlin runtime sources found under ${resolveKotlinRuntimeDir()}`
    );
  }

  const hash = computeKotlinRuntimeHash(sources);
  const jarPath = path.join(cacheRoot, `runtime-host-${hash}.jar`);

  if (fs.existsSync(jarPath) && fs.statSync(jarPath).size > 0) {
    return { jarPath, hash, cached: true, compileMs: 0 };
  }

  fs.mkdirSync(cacheRoot, { recursive: true });
  const tmpJar = path.join(
    cacheRoot,
    `runtime-host-${hash}.${process.pid}.${Date.now()}.tmp.jar`
  );

  const startedAt = performance.now();
  try {
    const res = await runCommandAsync(
      kotlincBin,
      [...sources, '-include-runtime', '-d', tmpJar],
      compileTimeoutMs
    );
    const compileMs = Math.round(performance.now() - startedAt);
    if (res.timedOut) {
      throw new Error(`Timed out compiling OpenPeach Kotlin runtime host after ${compileTimeoutMs}ms`);
    }
    if (res.exitCode !== 0) {
      const output = [res.stderr, res.stdout].filter(Boolean).join('\n').trim();
      throw new Error(`Failed to compile OpenPeach Kotlin runtime host (exit ${res.exitCode}):\n${output}`);
    }
    try {
      fs.renameSync(tmpJar, jarPath);
    } catch (renameErr) {
      const code = (renameErr as NodeJS.ErrnoException)?.code;
      if (
        process.platform === 'win32' &&
        (code === 'EPERM' || code === 'EACCES' || code === 'EEXIST') &&
        fs.existsSync(jarPath) &&
        fs.statSync(jarPath).size > 0
      ) {
        try {
          fs.unlinkSync(tmpJar);
        } catch {
          // ignore
        }
      } else {
        throw renameErr;
      }
    }
    return { jarPath, hash, cached: false, compileMs };
  } catch (err) {
    try {
      if (fs.existsSync(tmpJar)) fs.unlinkSync(tmpJar);
    } catch {
      // Ignore cleanup failure
    }
    throw err;
  }
}

/**
 * Persistent JVM worker & incremental `kotlinc` compiler bridge for Android / Jetpack Compose.
 *
 * - Precompiles and caches `runtime-host-<sha256>.jar` under `.omo/build-cache/android/`.
 * - Compiles user `.kt` sources + generated `R.kt` into per-reload versioned directories
 *   `.omo/build-cache/android/<project-hash>/v<N>/classes/` (never mutating the user project).
 * - Maintains one long-lived `java -cp <hostJar> openpeach.compose.OpenPeachRuntimeHostKt`
 *   child process in its own POSIX process group, with user `classesDir` strictly excluded
 *   from the parent JVM classpath.
 * - Preserves `remember` state across hot reloads, keeps last-known-good classes/state alive
 *   on compile errors, recovers automatically from unexpected JVM crashes, and cleanly
 *   terminates the process group on `stop()`.
 */
export class AndroidJvmWorker {
  readonly projectDir: string;
  readonly cacheRoot: string;
  readonly projectCacheDir: string;

  private readonly compileTimeoutMs: number;
  private readonly rpcTimeoutMs: number;
  private readonly shutdownTimeoutMs: number;
  private readonly kotlincBin: string;
  private readonly javaBin: string;

  private hostJarPath: string | null = null;
  private child: ChildProcessByStdio<Writable, Readable, Readable> | null = null;
  private lineBuffer = '';
  private stderrLines: string[] = [];
  private nextRpcId = 1;
  private pendingRpcs = new Map<number, PendingRpc>();
  private rpcQueue: Promise<unknown> = Promise.resolve();
  private stopping = false;

  private versionCounter = 0;
  private lastGoodVersion: number | null = null;
  private lastGoodClassesDir: string | null = null;
  private lastGoodEntryPoint: AndroidEntryPoint | null = null;
  private lastScan: AndroidProjectScan | null = null;
  private lastScene: Record<string, unknown> | null = null;
  private lastStateSnapshot: Record<string, unknown> | null = null;

  constructor(options: AndroidJvmWorkerOptions) {
    this.projectDir = path.resolve(options.projectDir);
    this.cacheRoot = path.resolve(options.cacheRoot ?? resolveDefaultAndroidCacheRoot());
    assertOutsideProjectDir(this.cacheRoot, this.projectDir);

    this.projectCacheDir = path.join(this.cacheRoot, computeProjectHash(this.projectDir));
    this.compileTimeoutMs = options.compileTimeoutMs ?? DEFAULT_COMPILE_TIMEOUT_MS;
    this.rpcTimeoutMs = options.rpcTimeoutMs ?? DEFAULT_RPC_TIMEOUT_MS;
    this.shutdownTimeoutMs = options.shutdownTimeoutMs ?? DEFAULT_SHUTDOWN_TIMEOUT_MS;
    this.kotlincBin = options.kotlincBin ?? 'kotlinc';
    this.javaBin = options.javaBin ?? 'java';
  }

  getHostJarPath(): string | null {
    return this.hostJarPath;
  }

  getProjectCacheDir(): string {
    return this.projectCacheDir;
  }

  getWorkerPid(): number | null {
    return this.child?.pid ?? null;
  }

  isRunning(): boolean {
    return this.child !== null && this.child.exitCode === null;
  }

  getLastScene(): Record<string, unknown> | null {
    return this.lastScene;
  }

  getLastStateSnapshot(): Record<string, unknown> | null {
    return this.lastStateSnapshot;
  }

  getLastScan(): AndroidProjectScan | null {
    return this.lastScan;
  }

  /**
   * Ensures the precompiled runtime host JAR exists and the persistent JVM worker is running.
   */
  async ensureReady(): Promise<string> {
    if (this.stopping) {
      throw new Error('Android JVM worker stopped');
    }

    if (!this.hostJarPath || !fs.existsSync(this.hostJarPath)) {
      const jarRes = await ensureRuntimeHostJar({
        cacheRoot: this.cacheRoot,
        kotlincBin: this.kotlincBin,
        compileTimeoutMs: this.compileTimeoutMs,
      });
      this.hostJarPath = jarRes.jarPath;
    }

    if (this.stopping) {
      throw new Error('Android JVM worker stopped');
    }

    if (!this.isRunning()) {
      this.spawnJvmProcess(this.hostJarPath);
    }

    return this.hostJarPath;
  }

  private spawnJvmProcess(hostJar: string): void {
    if (this.stopping) {
      throw new Error('Android JVM worker stopped');
    }
    this.lineBuffer = '';
    this.stderrLines = [];

    // User classesDir is strictly excluded from parent JVM classpath;
    // OpenPeachRuntimeHost loads user classes via isolated child URLClassLoader.
    const child = spawn(this.javaBin, ['-cp', hostJar, 'openpeach.compose.OpenPeachRuntimeHostKt'], {
      detached: process.platform !== 'win32',
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    this.child = child;
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');

    child.stdout.on('data', (chunk: string) => {
      this.handleStdoutChunk(chunk);
    });

    child.stderr.on('data', (chunk: string) => {
      for (const line of chunk.split(/\r?\n/)) {
        if (!line.trim()) continue;
        this.stderrLines.push(line);
        if (this.stderrLines.length > MAX_STDERR_LINES) {
          this.stderrLines.shift();
        }
      }
    });

    child.on('exit', (code, signal) => {
      if (this.child === child) {
        this.child = null;
      }
      const reason = this.stopping
        ? 'Android JVM worker stopped'
        : `Android JVM worker exited unexpectedly (code=${code}, signal=${signal})${
            this.stderrLines.length > 0 ? `: ${this.stderrLines.slice(-5).join(' | ')}` : ''
          }`;
      this.rejectAllPending(new Error(reason));
    });

    child.on('error', (err) => {
      if (this.child === child) {
        this.child = null;
      }
      this.rejectAllPending(err);
    });
  }

  private handleStdoutChunk(chunk: string): void {
    this.lineBuffer += chunk;
    let newlineIdx: number;
    while ((newlineIdx = this.lineBuffer.indexOf('\n')) !== -1) {
      const line = this.lineBuffer.slice(0, newlineIdx).trim();
      this.lineBuffer = this.lineBuffer.slice(newlineIdx + 1);
      if (!line) continue;

      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(line) as Record<string, unknown>;
      } catch {
        // Ignore non-JSON noise if any slipped through
        continue;
      }

      const id = typeof parsed['id'] === 'number' ? parsed['id'] : null;
      if (id !== null && this.pendingRpcs.has(id)) {
        const pending = this.pendingRpcs.get(id)!;
        this.pendingRpcs.delete(id);
        clearTimeout(pending.timer);
        pending.resolve(parsed);
      } else if (this.pendingRpcs.size === 1) {
        // Fallback for responses where id was omitted (e.g. malformed request error)
        const firstEntry = this.pendingRpcs.entries().next().value;
        if (firstEntry) {
          const [pendingId, pending] = firstEntry;
          this.pendingRpcs.delete(pendingId);
          clearTimeout(pending.timer);
          pending.resolve(parsed);
        }
      }
    }
  }

  private rejectAllPending(err: Error): void {
    for (const [id, pending] of this.pendingRpcs.entries()) {
      clearTimeout(pending.timer);
      this.pendingRpcs.delete(id);
      pending.reject(err);
    }
  }

  private sendRpcRaw(
    payload: Record<string, unknown>,
    timeoutMs: number = this.rpcTimeoutMs
  ): Promise<Record<string, unknown>> {
    const child = this.child;
    if (!child || child.exitCode !== null || child.stdin.destroyed) {
      return Promise.reject(new Error('Android JVM worker is not running'));
    }

    const id = this.nextRpcId++;
    const message = { ...payload, id };

    return new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingRpcs.delete(id);
        reject(new Error(`Android JVM worker RPC '${String(payload['cmd'])}' timed out after ${timeoutMs}ms`));
      }, timeoutMs);

      this.pendingRpcs.set(id, { id, resolve, reject, timer });

      try {
        child.stdin.write(JSON.stringify(message) + '\n', 'utf8');
      } catch (err) {
        clearTimeout(timer);
        this.pendingRpcs.delete(id);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  /**
   * Serializes RPC operations against the single-threaded stdio protocol loop.
   */
  private enqueueRpc<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.rpcQueue.then(fn, fn);
    this.rpcQueue = next.then(
      () => undefined,
      () => undefined
    );
    return next;
  }

  /**
   * Ensures the JVM worker is alive and, if it had crashed after a prior successful load,
   * automatically restores the last-known-good classes and state snapshot.
   */
  private async ensureWorkerLoadedForRecovery(): Promise<void> {
    const wasRunning = this.isRunning();
    await this.ensureReady();

    if (!wasRunning && this.lastGoodClassesDir && this.lastGoodEntryPoint && fs.existsSync(this.lastGoodClassesDir)) {
      const loadPayload: Record<string, unknown> = {
        cmd: 'load',
        classesDir: this.lastGoodClassesDir,
        entryClass: this.lastGoodEntryPoint.className,
        entryFunction: this.lastGoodEntryPoint.functionName,
      };
      if (this.lastStateSnapshot) {
        loadPayload['stateSnapshot'] = this.lastStateSnapshot;
      }
      const res = await this.sendRpcRaw(loadPayload);
      if (res['ok'] === true && res['scene'] && typeof res['scene'] === 'object') {
        this.lastScene = res['scene'] as Record<string, unknown>;
        if (res['stateSnapshot'] && typeof res['stateSnapshot'] === 'object') {
          this.lastStateSnapshot = res['stateSnapshot'] as Record<string, unknown>;
        }
      }
    }
  }

  /**
   * Scans the Android project, compiles user `.kt` + generated `R.kt` into a fresh
   * versioned `classesDir` (`v<N>/classes`), and hot-swaps the JVM worker's `URLClassLoader`
   * while preserving `remember` state.
   *
   * On compile failure, returns a structured `phase: 'compile'` error with diagnostics
   * while keeping the persistent JVM worker and last-known-good state/classes intact.
   */
  async compileAndReload(changedFile?: string): Promise<AndroidCompileAndReloadResult> {
    return this.enqueueRpc(async () => {
      // 1. Scan project
      let scan: AndroidProjectScan | null;
      try {
        scan = scanAndroidProject(this.projectDir, { requireEntryPoint: true });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return {
          ok: false,
          phase: err instanceof AndroidProjectScanError ? err.phase : 'resolve',
          error: message,
          changedFile,
        };
      }

      if (!scan || !scan.entryPoint) {
        return {
          ok: false,
          phase: 'resolve',
          error: `No Android / Kotlin Compose project or entry Composable found in ${this.projectDir}`,
          changedFile,
        };
      }

      // 2. Ensure runtime host JAR & JVM process are ready
      let hostJar: string;
      try {
        hostJar = await this.ensureReady();
      } catch (err) {
        return {
          ok: false,
          phase: 'compile',
          error: err instanceof Error ? err.message : String(err),
          changedFile,
        };
      }

      // 3. Prepare versioned scratch directories strictly inside projectCacheDir
      const version = ++this.versionCounter;
      const versionDir = path.join(this.projectCacheDir, `v${version}`);
      const genDir = path.join(versionDir, 'gen');
      const classesDir = path.join(versionDir, 'classes');
      assertOutsideProjectDir(versionDir, this.projectDir);
      fs.mkdirSync(classesDir, { recursive: true });

      const rKtPath = writeResourceStub(scan, genDir);

      // 4. Incremental kotlinc compilation into v<N>/classes
      const compileStart = performance.now();
      let compileOut: SpawnOutput;
      try {
        compileOut = await runCommandAsync(
          this.kotlincBin,
          ['-cp', hostJar, ...scan.kotlinFiles, rKtPath, '-d', classesDir],
          this.compileTimeoutMs
        );
      } catch (err) {
        const compileMs = Math.round(performance.now() - compileStart);
        this.safeRemoveDir(versionDir);
        return {
          ok: false,
          phase: 'compile',
          error: `Failed to execute ${this.kotlincBin}: ${err instanceof Error ? err.message : String(err)}`,
          compileMs,
          changedFile,
        };
      }
      const compileMs = Math.round(performance.now() - compileStart);

      if (compileOut.timedOut) {
        this.safeRemoveDir(versionDir);
        return {
          ok: false,
          phase: 'compile',
          error: `kotlinc compilation timed out after ${this.compileTimeoutMs}ms`,
          compileMs,
          changedFile,
        };
      }

      if (compileOut.exitCode !== 0) {
        const rawOutput = [compileOut.stderr, compileOut.stdout].filter(Boolean).join('\n').trim();
        const diagnostics = parseKotlincDiagnostics(rawOutput);
        const primary =
          diagnostics.find((d) => d.severity === 'error') ?? diagnostics[0];
        this.safeRemoveDir(versionDir);
        return {
          ok: false,
          phase: 'compile',
          error: primary
            ? `${primary.file ? `${primary.file}:${primary.line}:${primary.column}: ` : ''}${primary.message}`
            : rawOutput || `kotlinc exited with code ${compileOut.exitCode}`,
          diagnostics,
          file: primary?.file || changedFile,
          line: primary?.line,
          column: primary?.column,
          compileMs,
          changedFile,
          rawOutput,
        };
      }

      // 5. Hot-swap URLClassLoader inside persistent JVM worker
      if (this.stopping) {
        this.safeRemoveDir(versionDir);
        return {
          ok: false,
          phase: 'evaluate',
          error: 'Android JVM worker stopped',
          compileMs,
          evalMs: 0,
          changedFile,
        };
      }
      const evalStart = performance.now();
      let rpcRes: Record<string, unknown>;
      try {
        // Ensure worker is still alive (auto-respawn if it crashed during compile)
        if (!this.isRunning()) {
          this.spawnJvmProcess(hostJar);
        }
        const loadPayload: Record<string, unknown> = {
          cmd: 'load',
          classesDir,
          entryClass: scan.entryPoint.className,
          entryFunction: scan.entryPoint.functionName,
        };
        if (this.lastStateSnapshot) {
          loadPayload['stateSnapshot'] = this.lastStateSnapshot;
        }
        rpcRes = await this.sendRpcRaw(loadPayload);
      } catch (err) {
        // Automatic single retry on unexpected JVM crash during load
        if (!this.stopping) {
          try {
            this.spawnJvmProcess(hostJar);
            const retryPayload: Record<string, unknown> = {
              cmd: 'load',
              classesDir,
              entryClass: scan.entryPoint.className,
              entryFunction: scan.entryPoint.functionName,
            };
            if (this.lastStateSnapshot) {
              retryPayload['stateSnapshot'] = this.lastStateSnapshot;
            }
            rpcRes = await this.sendRpcRaw(retryPayload);
          } catch (retryErr) {
            const evalMs = Math.round(performance.now() - evalStart);
            return {
              ok: false,
              phase: 'evaluate',
              error: retryErr instanceof Error ? retryErr.message : String(retryErr),
              compileMs,
              evalMs,
              changedFile,
            };
          }
        } else {
          const evalMs = Math.round(performance.now() - evalStart);
          return {
            ok: false,
            phase: 'evaluate',
            error: err instanceof Error ? err.message : String(err),
            compileMs,
            evalMs,
            changedFile,
          };
        }
      }
      const evalMs = Math.round(performance.now() - evalStart);

      if (rpcRes['ok'] !== true) {
        const phase =
          rpcRes['phase'] === 'render' || rpcRes['phase'] === 'evaluate'
            ? (rpcRes['phase'] as 'evaluate' | 'render')
            : 'evaluate';
        this.safeRemoveDir(versionDir);
        return {
          ok: false,
          phase,
          error: typeof rpcRes['error'] === 'string' ? rpcRes['error'] : 'Unknown JVM runtime error',
          compileMs,
          evalMs,
          changedFile,
        };
      }

      const scene = (rpcRes['scene'] ?? {}) as Record<string, unknown>;
      const stateSnapshot = (rpcRes['stateSnapshot'] ?? {}) as Record<string, unknown>;
      const statePreserved = Boolean(rpcRes['statePreserved']);
      const classLoaderId =
        typeof rpcRes['classLoaderId'] === 'number' ? rpcRes['classLoaderId'] : undefined;

      this.lastGoodVersion = version;
      this.lastGoodClassesDir = classesDir;
      this.lastGoodEntryPoint = scan.entryPoint;
      this.lastScan = scan;
      this.lastScene = scene;
      this.lastStateSnapshot = stateSnapshot;

      this.pruneOldVersionDirs(version);

      return {
        ok: true,
        scene,
        stateSnapshot,
        statePreserved,
        compileMs,
        evalMs,
        version,
        classLoaderId,
        classesDir,
        scan,
        changedFile,
      };
    });
  }

  /**
   * Re-renders the currently loaded Composable inside the persistent JVM worker.
   */
  async render(): Promise<AndroidRenderResult> {
    return this.enqueueRpc(async () => {
      const startedAt = performance.now();
      try {
        await this.ensureWorkerLoadedForRecovery();
        const rpcRes = await this.sendRpcRaw({ cmd: 'render' });
        const evalMs = Math.round(performance.now() - startedAt);
        if (rpcRes['ok'] !== true) {
          return {
            ok: false,
            phase: rpcRes['phase'] === 'render' ? 'render' : 'evaluate',
            error: typeof rpcRes['error'] === 'string' ? rpcRes['error'] : 'Render failed',
            evalMs,
          };
        }
        const scene = (rpcRes['scene'] ?? {}) as Record<string, unknown>;
        const stateSnapshot = (rpcRes['stateSnapshot'] ?? {}) as Record<string, unknown>;
        this.lastScene = scene;
        this.lastStateSnapshot = stateSnapshot;
        return {
          ok: true,
          scene,
          stateSnapshot,
          statePreserved: Boolean(rpcRes['statePreserved']),
          evalMs,
        };
      } catch (err) {
        const evalMs = Math.round(performance.now() - startedAt);
        return {
          ok: false,
          phase: 'render',
          error: err instanceof Error ? err.message : String(err),
          evalMs,
        };
      }
    });
  }

  /**
   * Dispatches an interactive input event (`tap`, `text`, `scroll`) to the live JVM worker
   * and returns the updated Scene IR and state snapshot.
   */
  async dispatchInput(input: AndroidInputPayload): Promise<AndroidInputResult> {
    return this.enqueueRpc(async () => {
      const startedAt = performance.now();
      const payload: Record<string, unknown> = {
        cmd: 'input',
        type: input.type,
      };
      if (input.targetId !== undefined) payload['targetId'] = input.targetId;
      if (input.nodePath !== undefined) payload['nodePath'] = input.nodePath;
      if (input.text !== undefined) payload['text'] = input.text;
      if (input.deltaY !== undefined) payload['deltaY'] = input.deltaY;

      const execute = async (): Promise<Record<string, unknown>> => {
        await this.ensureWorkerLoadedForRecovery();
        return this.sendRpcRaw(payload);
      };

      try {
        let rpcRes: Record<string, unknown>;
        try {
          rpcRes = await execute();
        } catch (firstErr) {
          if (this.stopping || !this.lastGoodClassesDir) {
            throw firstErr;
          }
          // Retry once after automatic JVM respawn + last-known-good reload
          rpcRes = await execute();
        }
        const evalMs = Math.round(performance.now() - startedAt);
        if (rpcRes['ok'] !== true) {
          return {
            ok: false,
            phase: rpcRes['phase'] === 'render' ? 'render' : 'evaluate',
            error: typeof rpcRes['error'] === 'string' ? rpcRes['error'] : 'Input dispatch failed',
            evalMs,
          };
        }
        const scene = (rpcRes['scene'] ?? {}) as Record<string, unknown>;
        const stateSnapshot = (rpcRes['stateSnapshot'] ?? {}) as Record<string, unknown>;
        this.lastScene = scene;
        this.lastStateSnapshot = stateSnapshot;
        return {
          ok: true,
          scene,
          stateSnapshot,
          statePreserved: Boolean(rpcRes['statePreserved']),
          handled: Boolean(rpcRes['handled']),
          evalMs,
        };
      } catch (err) {
        const evalMs = Math.round(performance.now() - startedAt);
        return {
          ok: false,
          phase: 'render',
          error: err instanceof Error ? err.message : String(err),
          evalMs,
        };
      }
    });
  }

  /**
   * Prunes version directories older than `v<N-2>` while always retaining `lastGoodVersion`.
   */
  private pruneOldVersionDirs(currentVersion: number): void {
    if (!fs.existsSync(this.projectCacheDir)) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(this.projectCacheDir, { withFileTypes: true });
    } catch {
      return;
    }
    const minKeep = currentVersion - 1; // keep currentVersion and currentVersion - 1; prune <= currentVersion - 2
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const match = entry.name.match(/^v(\d+)$/);
      if (!match) continue;
      const ver = Number.parseInt(match[1]!, 10);
      if (ver < minKeep && ver !== this.lastGoodVersion) {
        this.safeRemoveDir(path.join(this.projectCacheDir, entry.name));
      }
    }
  }

  private safeRemoveDir(dirPath: string): void {
    try {
      fs.rmSync(dirPath, { recursive: true, force: true });
    } catch {
      // Best-effort cleanup
    }
  }

  /**
   * Gracefully shuts down the persistent JVM worker (`shutdown` NDJSON command),
   * then terminates its POSIX process group (`SIGTERM` -> `SIGKILL` fallback)
   * so zero `java` child processes are ever leaked.
   */
  async stop(): Promise<void> {
    this.stopping = true;
    const child = this.child;
    if (!child) {
      this.rejectAllPending(new Error('Android JVM worker stopped'));
      return;
    }

    if (child.exitCode === null) {
      try {
        await this.sendRpcRaw({ cmd: 'shutdown' }, Math.min(this.shutdownTimeoutMs, 1_500));
      } catch {
        // Proceed to process-group termination
      }
      try {
        if (!child.stdin.destroyed) {
          child.stdin.end();
        }
      } catch {
        // Ignore
      }
      await terminateProcessGroup(child, this.shutdownTimeoutMs);
    }

    if (this.child === child) {
      this.child = null;
    }
    this.rejectAllPending(new Error('Android JVM worker stopped'));
  }
}
