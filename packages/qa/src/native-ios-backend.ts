/**
 * OpenPeach QA — Performance-First iOS Native Verification Backend
 *
 * Implements `NativeVerifyBackend` for macOS + Xcode (`xcodebuild` + `xcrun simctl`)
 * with:
 * - POSIX process-group lifecycle management (`node:child_process.spawn(..., { detached: true })`
 *   with `process.kill(-pid, 'SIGTERM')` + 5s `SIGKILL` fallback)
 * - Auto-detection of `.xcworkspace` / `.xcodeproj` (including React Native/Expo `/ios`)
 *   with fail-fast error for bare `Package.swift` libraries
 * - Logical-identity DerivedData cache key (independent of ephemeral workspace paths)
 *   plus `.openpeach-build-stamp.json` warm build skip
 * - `WarmSimulatorPool` reusing already-booted simulators with per-UDID exclusive async leases
 * - OS event injection (`openurl`, `location`, `privacy`, `push`)
 * - Bounded simulator log capture (200 lines / 64 KB / 10s timeout) and `.ips`/`.crash` detection
 * - Constructor-injected `NativeProfiler` and `NativeOprecReplayer` (Zero-VM safe on non-macOS)
 */

import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import {
  ARCHIVE_EXCLUDE_PATTERNS,
  DEFAULT_PERFORMANCE_BUDGETS,
  evaluatePerformanceBudgets,
  type BudgetEvaluation,
  type NativeBuildResult,
  type NativeCrashLogSummary,
  type NativeOprecReplayer,
  type NativeOsEventSpec,
  type NativeProfiler,
  type NativeReplaySummary,
  type NativeVerifyBackend,
  type NativeVerifyProgressEvent,
  type NativeVerifyReport,
  type NativeVerifyRequest,
  type PerformanceMetrics,
} from './native-verify-types';
import {
  gradeAgainstSimulator,
  type MultiScreenOracleReport,
  type OracleGradeReport,
  type SimDevice,
} from './simctl-oracle';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

export const DEFAULT_LOG_MAX_LINES = 200;
export const DEFAULT_LOG_MAX_BYTES = 64 * 1024; // 64 KB
export const DEFAULT_LOG_TIMEOUT_MS = 10_000;
export const DEFAULT_XCODEBUILD_MAX_OUTPUT_BYTES = 4 * 1024 * 1024; // 4 MiB
export const BUILD_STAMP_FILENAME = '.openpeach-build-stamp.json';
const SIGKILL_FALLBACK_DELAY_MS = 5_000;

// ---------------------------------------------------------------------------
// Injectable ProcessRunner with POSIX Process-Group Termination
// ---------------------------------------------------------------------------

export interface ProcessRunOptions {
  cwd?: string;
  env?: Record<string, string | undefined>;
  timeoutMs?: number;
  signal?: AbortSignal;
  maxOutputBytes?: number;
  /** Whether `maxOutputBytes` preserves the head (default) or tail of stdout/stderr. */
  outputCapMode?: 'head' | 'tail';
}

export interface ProcessRunResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  aborted: boolean;
  truncated?: boolean;
  durationMs: number;
}

export interface ProcessRunner {
  run(
    cmd: string,
    args: string[],
    opts?: ProcessRunOptions,
  ): Promise<ProcessRunResult>;
}

function killProcessGroup(pid: number | undefined, signal: NodeJS.Signals): void {
  if (!pid || pid <= 0) return;
  try {
    if (process.platform === 'win32') {
      process.kill(pid, signal);
    } else {
      // Negative PID signals the entire POSIX process group created by detached: true.
      process.kill(-pid, signal);
    }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    if (code !== 'ESRCH') {
      // Best-effort fallback to direct PID if process group kill fails with EPERM/etc.
      try {
        process.kill(pid, signal);
      } catch {
        // Ignore ESRCH or already-exited child.
      }
    }
  }
}

/**
 * Default `ProcessRunner` backed by `node:child_process.spawn(..., { detached: true })`
 * so timeout or `AbortSignal` termination cleanly kills the entire POSIX process group
 * (`SIGTERM` followed by a 5-second `SIGKILL` fallback).
 */
export class DefaultProcessRunner implements ProcessRunner {
  async run(
    cmd: string,
    args: string[],
    opts: ProcessRunOptions = {},
  ): Promise<ProcessRunResult> {
    const startMs = Date.now();
    if (opts.signal?.aborted) {
      return {
        exitCode: -1,
        stdout: '',
        stderr: 'Process aborted before launch',
        timedOut: false,
        aborted: true,
        durationMs: 0,
      };
    }

    const maxBytes =
      opts.maxOutputBytes !== undefined && opts.maxOutputBytes > 0
        ? opts.maxOutputBytes
        : Number.POSITIVE_INFINITY;
    const capMode: 'head' | 'tail' = opts.outputCapMode ?? 'head';

    const mergedEnv: NodeJS.ProcessEnv | undefined = opts.env
      ? { ...process.env, ...opts.env }
      : undefined;

    return new Promise<ProcessRunResult>((resolve) => {
      const child = spawn(cmd, args, {
        cwd: opts.cwd,
        env: mergedEnv,
        detached: process.platform !== 'win32',
        stdio: ['ignore', 'pipe', 'pipe'],
      });

      const stdoutChunks: Buffer[] = [];
      const stderrChunks: Buffer[] = [];
      let stdoutBytes = 0;
      let stderrBytes = 0;
      let truncated = false;
      let timedOut = false;
      let aborted = false;
      let settled = false;
      let timeoutTimer: ReturnType<typeof setTimeout> | null = null;
      let terminating = false;

      const terminateGroup = (): void => {
        if (terminating || settled) return;
        terminating = true;
        killProcessGroup(child.pid, 'SIGTERM');
        // Never cleared on close: detached process-group members that ignore SIGTERM
        // can outlive the leader, so the SIGKILL fallback must still reach the group.
        const killTimer = setTimeout(() => {
          killProcessGroup(child.pid, 'SIGKILL');
        }, SIGKILL_FALLBACK_DELAY_MS);
        killTimer.unref?.();
      };

      const onAbort = (): void => {
        aborted = true;
        terminateGroup();
      };

      const cleanup = (): void => {
        if (timeoutTimer) {
          clearTimeout(timeoutTimer);
          timeoutTimer = null;
        }
        if (opts.signal) {
          opts.signal.removeEventListener('abort', onAbort);
        }
      };

      const finish = (exitCode: number, extraStderr?: string): void => {
        if (settled) return;
        settled = true;
        cleanup();
        const stdout = Buffer.concat(stdoutChunks).toString('utf8');
        let stderr = Buffer.concat(stderrChunks).toString('utf8');
        if (extraStderr) {
          stderr = stderr ? `${stderr}\n${extraStderr}` : extraStderr;
        }
        resolve({
          exitCode,
          stdout,
          stderr,
          timedOut,
          aborted,
          truncated: truncated || undefined,
          durationMs: Math.max(0, Date.now() - startMs),
        });
      };

      if (opts.signal) {
        if (opts.signal.aborted) {
          onAbort();
        } else {
          opts.signal.addEventListener('abort', onAbort, { once: true });
        }
      }

      if (opts.timeoutMs !== undefined && Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0) {
        timeoutTimer = setTimeout(() => {
          timedOut = true;
          terminateGroup();
        }, opts.timeoutMs);
        timeoutTimer.unref?.();
      }

      const appendOutputChunk = (
        chunks: Buffer[],
        currentBytes: number,
        chunk: Buffer,
      ): number => {
        if (maxBytes === Number.POSITIVE_INFINITY) {
          chunks.push(chunk);
          return currentBytes + chunk.byteLength;
        }
        if (capMode === 'tail') {
          if (chunk.byteLength >= maxBytes) {
            chunks.length = 0;
            chunks.push(chunk.subarray(chunk.byteLength - maxBytes));
            truncated = true;
            return maxBytes;
          }
          chunks.push(chunk);
          let total = currentBytes + chunk.byteLength;
          if (total > maxBytes) {
            truncated = true;
            let excess = total - maxBytes;
            while (excess > 0 && chunks.length > 0) {
              const first = chunks[0]!;
              if (first.byteLength <= excess) {
                chunks.shift();
                excess -= first.byteLength;
                total -= first.byteLength;
              } else {
                chunks[0] = first.subarray(excess);
                total -= excess;
                excess = 0;
              }
            }
          }
          return total;
        }
        if (currentBytes < maxBytes) {
          const remaining = maxBytes - currentBytes;
          if (chunk.byteLength <= remaining) {
            chunks.push(chunk);
            return currentBytes + chunk.byteLength;
          }
          chunks.push(chunk.subarray(0, remaining));
          truncated = true;
          return currentBytes + remaining;
        }
        truncated = true;
        return currentBytes;
      };

      child.stdout?.on('data', (chunk: Buffer) => {
        stdoutBytes = appendOutputChunk(stdoutChunks, stdoutBytes, chunk);
      });

      child.stderr?.on('data', (chunk: Buffer) => {
        stderrBytes = appendOutputChunk(stderrChunks, stderrBytes, chunk);
      });

      child.on('error', (err) => {
        finish(-1, err.message);
      });

      child.on('close', (code) => {
        finish(code ?? -1);
      });
    });
  }
}

export const defaultProcessRunner = new DefaultProcessRunner();

// ---------------------------------------------------------------------------
// Project Auto-Detection & Scheme Resolution
// ---------------------------------------------------------------------------

export interface IosBuildTarget {
  kind: 'workspace' | 'project';
  /** Absolute path to the `.xcworkspace` or `.xcodeproj` bundle. */
  path: string;
  /** Directory containing the workspace/project (`<projectDir>` or `<projectDir>/ios`). */
  buildRootDir: string;
  /** Basename of the workspace/project (e.g. `MyApp.xcworkspace` or `Landmarks.xcodeproj`). */
  projectFileName: string;
  /** `xcodebuild` selector flag (`-workspace` or `-project`). */
  xcodebuildFlag: '-workspace' | '-project';
}

function compareCodePoint(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function findXcodeTargetInDir(dir: string): IosBuildTarget | null {
  if (!existsSync(dir)) return null;
  let stat;
  try {
    stat = statSync(dir);
  } catch {
    return null;
  }
  if (!stat.isDirectory()) return null;

  const entries = readdirSync(dir, { withFileTypes: true })
    .map((e) => e.name)
    .sort(compareCodePoint);

  const workspaces = entries.filter((name) => name.endsWith('.xcworkspace') && !name.startsWith('.'));
  if (workspaces.length > 0) {
    const chosen = workspaces[0]!;
    return {
      kind: 'workspace',
      path: path.join(dir, chosen),
      buildRootDir: dir,
      projectFileName: chosen,
      xcodebuildFlag: '-workspace',
    };
  }

  const projects = entries.filter((name) => name.endsWith('.xcodeproj') && !name.startsWith('.'));
  if (projects.length > 0) {
    const nonPods = projects.filter((name) => name.toLowerCase() !== 'pods.xcodeproj');
    const chosen = (nonPods[0] ?? projects[0])!;
    return {
      kind: 'project',
      path: path.join(dir, chosen),
      buildRootDir: dir,
      projectFileName: chosen,
      xcodebuildFlag: '-project',
    };
  }

  return null;
}

/**
 * Scans `<projectDir>` and `<projectDir>/ios` (for React Native / Expo projects)
 * for an `.xcworkspace` (preferred) or `.xcodeproj`. Fails fast with an actionable
 * error for bare `Package.swift` libraries lacking an iOS `.app` target.
 */
export function detectIosBuildTarget(projectDir: string): IosBuildTarget {
  const absDir = path.resolve(projectDir);
  if (!existsSync(absDir)) {
    throw new Error(`detectIosBuildTarget: project directory does not exist: ${absDir}`);
  }
  if (!statSync(absDir).isDirectory()) {
    throw new Error(`detectIosBuildTarget: path is not a directory: ${absDir}`);
  }

  const rootTarget = findXcodeTargetInDir(absDir);
  if (rootTarget) return rootTarget;

  const iosSubdir = path.join(absDir, 'ios');
  const iosTarget = findXcodeTargetInDir(iosSubdir);
  if (iosTarget) return iosTarget;

  const hasPackageSwift =
    existsSync(path.join(absDir, 'Package.swift')) ||
    existsSync(path.join(iosSubdir, 'Package.swift'));

  if (hasPackageSwift) {
    throw new Error(
      `Bare Swift Package (Package.swift) detected at "${absDir}" without an .xcworkspace or .xcodeproj iOS app target. ` +
        `Native iOS verification requires an Xcode app project (.xcworkspace or .xcodeproj) that builds an iOS .app bundle.`,
    );
  }

  throw new Error(
    `No .xcworkspace or .xcodeproj found in "${absDir}" or "${iosSubdir}". ` +
      `Ensure this is an iOS Xcode or React Native/Expo project (run "npx expo prebuild" if needed).`,
  );
}

interface XcodebuildListJson {
  workspace?: { name?: string; schemes?: string[] };
  project?: { name?: string; schemes?: string[]; targets?: string[] };
}

/**
 * Resolves the Xcode scheme to build. Returns `requestedScheme` when provided;
 * otherwise inspects `xcodebuild -workspace|-project <path> -list -json`.
 */
export async function resolveIosScheme(
  target: IosBuildTarget,
  runner: ProcessRunner = defaultProcessRunner,
  requestedScheme?: string,
  opts: { signal?: AbortSignal; timeoutMs?: number } = {},
): Promise<string> {
  if (requestedScheme && requestedScheme.trim().length > 0) {
    return requestedScheme.trim();
  }

  const res = await runner.run(
    'xcodebuild',
    [target.xcodebuildFlag, target.path, '-list', '-json'],
    {
      cwd: target.buildRootDir,
      timeoutMs: opts.timeoutMs ?? 30_000,
      signal: opts.signal,
    },
  );

  if (res.exitCode !== 0) {
    throw new Error(
      `Failed to list Xcode schemes for ${target.projectFileName} (exit ${res.exitCode}): ${res.stderr.trim() || res.stdout.trim()}`,
    );
  }

  // xcodebuild occasionally emits non-JSON warnings before the JSON object; slice from first '{'.
  const jsonStart = res.stdout.indexOf('{');
  if (jsonStart === -1) {
    throw new Error(
      `xcodebuild -list -json returned non-JSON output for ${target.projectFileName}: ${res.stdout.slice(0, 300)}`,
    );
  }

  let parsed: XcodebuildListJson;
  try {
    parsed = JSON.parse(res.stdout.slice(jsonStart)) as XcodebuildListJson;
  } catch (err) {
    throw new Error(
      `Failed to parse xcodebuild -list -json output for ${target.projectFileName}: ${(err as Error).message}`,
    );
  }

  const schemes =
    target.kind === 'workspace'
      ? (parsed.workspace?.schemes ?? parsed.project?.schemes ?? [])
      : (parsed.project?.schemes ?? parsed.workspace?.schemes ?? []);

  const cleaned = schemes.map((s) => s.trim()).filter((s) => s.length > 0);
  if (cleaned.length === 0) {
    throw new Error(
      `No buildable schemes found in ${target.projectFileName}. Pass --scheme <name> explicitly.`,
    );
  }

  const baseName = target.projectFileName.replace(/\.(xcworkspace|xcodeproj)$/i, '');
  const exactMatch = cleaned.find((s) => s.toLowerCase() === baseName.toLowerCase());
  if (exactMatch) return exactMatch;

  const nonTestNonPods = cleaned.find(
    (s) => !/tests?$/i.test(s) && !/^pods-/i.test(s) && s.toLowerCase() !== 'pods',
  );
  return nonTestNonPods ?? cleaned[0]!;
}

// ---------------------------------------------------------------------------
// Logical-Identity DerivedData Key, Lockfile Hash & Source Hash
// ---------------------------------------------------------------------------

/**
 * Computes a logical DerivedData cache key independent of ephemeral workspace paths
 * so remote Mac workers reuse incremental Xcode build products across uploads.
 */
export function computeLogicalDerivedDataKey(
  projectFileName: string,
  scheme: string,
  lockfileHash: string,
): string {
  return createHash('sha256')
    .update(`${projectFileName}:${scheme}:iphonesimulator:${lockfileHash}`)
    .digest('hex');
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

export function computeLockfileHash(projectDir: string, target?: IosBuildTarget): string {
  const absDir = path.resolve(projectDir);
  const hash = createHash('sha256');
  let foundAny = false;

  const candidatePaths: Array<{ label: string; absPath: string }> = [];

  for (const name of LOCKFILE_CANDIDATES) {
    candidatePaths.push({ label: name, absPath: path.join(absDir, name) });
  }

  if (target && path.resolve(target.buildRootDir) !== absDir) {
    for (const name of LOCKFILE_CANDIDATES) {
      candidatePaths.push({ label: `ios/${name}`, absPath: path.join(target.buildRootDir, name) });
    }
  }

  if (target) {
    const spmResolved =
      target.kind === 'workspace'
        ? path.join(target.path, 'xcshareddata', 'swiftpm', 'Package.resolved')
        : path.join(target.path, 'project.xcworkspace', 'xcshareddata', 'swiftpm', 'Package.resolved');
    candidatePaths.push({ label: 'swiftpm/Package.resolved', absPath: spmResolved });
  }

  for (const item of candidatePaths) {
    if (!existsSync(item.absPath)) continue;
    try {
      const stat = lstatSync(item.absPath);
      if (!stat.isFile()) continue;
      hash.update(item.label);
      hash.update('\0');
      hash.update(readFileSync(item.absPath));
      hash.update('\0');
      foundAny = true;
    } catch {
      // Ignore unreadable candidate lockfile.
    }
  }

  if (!foundAny) {
    hash.update('no-lockfile');
  }

  return hash.digest('hex');
}

function globToRegex(pattern: string): RegExp {
  let out = '^';
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i]!;
    if (ch === '*') {
      out += '[^/]*';
    } else if (ch === '?') {
      out += '[^/]';
    } else if (/[.+^${}()|[\]\\]/.test(ch)) {
      out += `\\${ch}`;
    } else {
      out += ch;
    }
  }
  out += '$';
  return new RegExp(out);
}

const EXCLUDE_REGEXES = ARCHIVE_EXCLUDE_PATTERNS.map((pat) => globToRegex(pat));

function isExcludedName(name: string): boolean {
  for (const re of EXCLUDE_REGEXES) {
    if (re.test(name)) return true;
  }
  return false;
}

/**
 * Computes a deterministic SHA-256 content hash over all non-excluded project files,
 * independent of the root directory's absolute path.
 */
export function computeProjectSourceHash(projectDir: string): string {
  const absRoot = path.resolve(projectDir);
  const files: Array<{ relPosix: string; absPath: string }> = [];

  function walk(dir: string, relPrefix: string): void {
    const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
      compareCodePoint(a.name, b.name),
    );
    for (const entry of entries) {
      if (isExcludedName(entry.name)) continue;
      const fullPath = path.join(dir, entry.name);
      const relPosix = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      let stat;
      try {
        stat = lstatSync(fullPath);
      } catch {
        continue;
      }
      if (stat.isSymbolicLink()) continue;
      if (stat.isDirectory()) {
        walk(fullPath, relPosix);
      } else if (stat.isFile()) {
        files.push({ relPosix, absPath: fullPath });
      }
    }
  }

  walk(absRoot, '');
  files.sort((a, b) => compareCodePoint(a.relPosix, b.relPosix));

  const hash = createHash('sha256');
  for (const file of files) {
    hash.update(file.relPosix);
    hash.update('\0');
    hash.update(readFileSync(file.absPath));
    hash.update('\0');
  }
  return hash.digest('hex');
}

// ---------------------------------------------------------------------------
// Build Stamp
// ---------------------------------------------------------------------------

export interface OpenPeachBuildStamp {
  sourceHash: string;
  scheme: string;
  appBundlePath: string;
  bundleId: string;
  executableName: string;
  builtAt: string;
}

function readBuildStamp(derivedDataPath: string): OpenPeachBuildStamp | null {
  const stampPath = path.join(derivedDataPath, BUILD_STAMP_FILENAME);
  if (!existsSync(stampPath)) return null;
  try {
    const parsed = JSON.parse(readFileSync(stampPath, 'utf8')) as Partial<OpenPeachBuildStamp>;
    if (
      typeof parsed.sourceHash === 'string' &&
      typeof parsed.scheme === 'string' &&
      typeof parsed.appBundlePath === 'string' &&
      typeof parsed.bundleId === 'string' &&
      typeof parsed.executableName === 'string' &&
      typeof parsed.builtAt === 'string'
    ) {
      return parsed as OpenPeachBuildStamp;
    }
  } catch {
    // Corrupt build stamp is treated as a cache miss.
  }
  return null;
}

export function writeBuildStamp(derivedDataPath: string, stamp: OpenPeachBuildStamp): void {
  mkdirSync(derivedDataPath, { recursive: true });
  const stampPath = path.join(derivedDataPath, BUILD_STAMP_FILENAME);
  const tmpPath = `${stampPath}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    writeFileSync(tmpPath, `${JSON.stringify(stamp, null, 2)}\n`, 'utf8');
    renameSync(tmpPath, stampPath);
  } catch (err) {
    rmSync(tmpPath, { force: true });
    throw err;
  }
}

interface AsyncLockState {
  locked: boolean;
  waiters: Array<() => void>;
}

const derivedKeyBuildLocks = new Map<string, AsyncLockState>();

function acquireDerivedKeyLock(lockKey: string, signal?: AbortSignal): Promise<void> {
  let state = derivedKeyBuildLocks.get(lockKey);
  if (!state) {
    state = { locked: false, waiters: [] };
    derivedKeyBuildLocks.set(lockKey, state);
  }

  if (!state.locked) {
    if (signal?.aborted) {
      return Promise.reject(new Error(`Aborted while acquiring build lock (${lockKey})`));
    }
    state.locked = true;
    return Promise.resolve();
  }

  if (signal?.aborted) {
    return Promise.reject(new Error(`Aborted while waiting for build lock (${lockKey})`));
  }

  return new Promise<void>((resolve, reject) => {
    const onGrant = (): void => {
      if (signal) {
        signal.removeEventListener('abort', onAbort);
      }
      resolve();
    };

    const onAbort = (): void => {
      const idx = state!.waiters.indexOf(onGrant);
      if (idx !== -1) {
        state!.waiters.splice(idx, 1);
      }
      reject(new Error(`Aborted while waiting for build lock (${lockKey})`));
    };

    state!.waiters.push(onGrant);
    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
    }
  });
}

function releaseDerivedKeyLock(lockKey: string): void {
  const state = derivedKeyBuildLocks.get(lockKey);
  if (!state) return;
  const next = state.waiters.shift();
  if (next) {
    next();
  } else {
    state.locked = false;
    derivedKeyBuildLocks.delete(lockKey);
  }
}

// ---------------------------------------------------------------------------
// Warm Simulator Pool (Device Reuse + Exclusive Per-UDID Async Leases)
// ---------------------------------------------------------------------------

interface RawSimDevice {
  udid: string;
  name: string;
  state: string;
  isAvailable?: boolean;
  availability?: string;
  deviceTypeIdentifier?: string;
  dataPath?: string;
}

interface RawSimctlDeviceList {
  devices?: Record<string, RawSimDevice[]>;
}

function parseIosRuntimeVersion(runtime: string): number[] {
  const match = runtime.match(/iOS[-.](\d+)(?:[-.](\d+))?(?:[-.](\d+))?/i);
  if (!match) return [0, 0, 0];
  return [
    Number.parseInt(match[1] ?? '0', 10),
    Number.parseInt(match[2] ?? '0', 10),
    Number.parseInt(match[3] ?? '0', 10),
  ];
}

function compareVersionsDesc(a: number[], b: number[]): number {
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i++) {
    const diff = (b[i] ?? 0) - (a[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

function isIosRuntime(runtime: string): boolean {
  return /SimRuntime\.iOS-/i.test(runtime) || /\biOS\b/i.test(runtime);
}

function isIphoneDevice(device: SimDevice): boolean {
  return (
    /iPhone/i.test(device.name) ||
    (device.deviceTypeIdentifier !== undefined && /iPhone/i.test(device.deviceTypeIdentifier))
  );
}

interface UdidLockState {
  locked: boolean;
  waiters: Array<() => void>;
}

export interface SimulatorLease {
  device: SimDevice;
  reusedWarm: boolean;
  setTargetBundleId(bundleId: string | null): void;
  release(cleanup?: { bundleId?: string | null }): Promise<void>;
}

/**
 * Maintains warm-booted iOS Simulators and serializes concurrent verification runs
 * per simulator UDID via exclusive async leases.
 */
export class WarmSimulatorPool {
  private readonly runner: ProcessRunner;
  private readonly locks = new Map<string, UdidLockState>();
  private readonly warmBootedUdids = new Set<string>();
  private readonly warmBootedGen = new Map<string, number>();
  private bootGeneration = 0;

  constructor(runner: ProcessRunner = defaultProcessRunner) {
    this.runner = runner;
  }

  /**
   * Lists available simulators via `xcrun simctl list devices -j` and selects the
   * best matching iOS simulator (preferring already-booted devices).
   */
  async selectDevice(
    preferredNameOrUdid?: string,
    opts: { signal?: AbortSignal; timeoutMs?: number } = {},
  ): Promise<SimDevice> {
    const listStartGen = this.bootGeneration;
    const listed = await this.runner.run('xcrun', ['simctl', 'list', 'devices', '-j'], {
      timeoutMs: opts.timeoutMs ?? 15_000,
      signal: opts.signal,
    });
    if (listed.exitCode !== 0) {
      throw new Error(
        `WarmSimulatorPool: "xcrun simctl list devices -j" failed (exit ${listed.exitCode}): ${listed.stderr.trim()}`,
      );
    }

    let parsed: RawSimctlDeviceList;
    try {
      parsed = JSON.parse(listed.stdout) as RawSimctlDeviceList;
    } catch (err) {
      throw new Error(
        `WarmSimulatorPool: failed to parse simctl device list JSON: ${(err as Error).message}`,
      );
    }

    const devicesByRuntime = parsed.devices ?? {};
    const availableDevices: SimDevice[] = [];

    for (const [runtime, rawList] of Object.entries(devicesByRuntime)) {
      for (const raw of rawList) {
        const isAvailable =
          raw.isAvailable === true ||
          (raw.isAvailable === undefined && raw.availability === '(available)');
        if (!isAvailable) continue;
        availableDevices.push({
          udid: raw.udid,
          name: raw.name,
          state: raw.state,
          runtime,
          isAvailable: true,
          deviceTypeIdentifier: raw.deviceTypeIdentifier,
          dataPath: raw.dataPath,
        });
      }
    }

    if (availableDevices.length === 0) {
      throw new Error('WarmSimulatorPool: no available iOS simulators found via xcrun simctl');
    }

    const sortCandidates = (list: SimDevice[]): SimDevice[] =>
      [...list].sort((a, b) => {
        const bootedDiff = (b.state === 'Booted' ? 1 : 0) - (a.state === 'Booted' ? 1 : 0);
        if (bootedDiff !== 0) return bootedDiff;
        const versionDiff = compareVersionsDesc(
          parseIosRuntimeVersion(a.runtime),
          parseIosRuntimeVersion(b.runtime),
        );
        if (versionDiff !== 0) return versionDiff;
        return b.name < a.name ? -1 : b.name > a.name ? 1 : 0;
      });

    let selected: SimDevice | undefined;
    if (preferredNameOrUdid) {
      const matches = availableDevices.filter(
        (d) => d.udid === preferredNameOrUdid || d.name === preferredNameOrUdid,
      );
      if (matches.length === 0) {
        const sample = availableDevices
          .slice(0, 8)
          .map((d) => `${d.name} (${d.udid}, ${d.state})`)
          .join(', ');
        throw new Error(
          `WarmSimulatorPool: no available simulator matched "${preferredNameOrUdid}". Available: ${sample}`,
        );
      }
      selected = sortCandidates(matches)[0];
    } else {
      const iosIphones = availableDevices.filter(
        (d) => isIosRuntime(d.runtime) && isIphoneDevice(d),
      );
      const bootedIphones = iosIphones.filter((d) => d.state === 'Booted');
      if (bootedIphones.length > 0) {
        selected = sortCandidates(bootedIphones)[0];
      } else if (iosIphones.length > 0) {
        selected = sortCandidates(iosIphones)[0];
      } else {
        const iosDevices = availableDevices.filter((d) => isIosRuntime(d.runtime));
        selected = sortCandidates(iosDevices.length > 0 ? iosDevices : availableDevices)[0];
      }
    }

    if (!selected) {
      throw new Error('WarmSimulatorPool: failed to select an iOS simulator');
    }
    for (const candidate of availableDevices) {
      const bootedGen = this.warmBootedGen.get(candidate.udid) ?? 0;
      if (
        candidate.state !== 'Booted' &&
        !this.locks.get(candidate.udid)?.locked &&
        bootedGen <= listStartGen
      ) {
        this.warmBootedUdids.delete(candidate.udid);
        this.warmBootedGen.delete(candidate.udid);
      }
    }
    return selected;
  }

  private acquireUdidLock(udid: string, signal?: AbortSignal): Promise<boolean> {
    if (signal?.aborted) {
      return Promise.reject(new Error(`Aborted while waiting for simulator lease (${udid})`));
    }

    let state = this.locks.get(udid);
    if (!state) {
      state = { locked: false, waiters: [] };
      this.locks.set(udid, state);
    }

    if (!state.locked) {
      state.locked = true;
      return Promise.resolve(false);
    }

    return new Promise<boolean>((resolve, reject) => {
      const onGrant = (): void => {
        if (signal) {
          signal.removeEventListener('abort', onAbort);
        }
        resolve(true);
      };

      const onAbort = (): void => {
        const idx = state!.waiters.indexOf(onGrant);
        if (idx !== -1) {
          state!.waiters.splice(idx, 1);
        }
        reject(new Error(`Aborted while waiting for simulator lease (${udid})`));
      };

      state!.waiters.push(onGrant);
      if (signal) {
        signal.addEventListener('abort', onAbort, { once: true });
      }
    });
  }

  private releaseUdidLock(udid: string): void {
    const state = this.locks.get(udid);
    if (!state) return;
    const next = state.waiters.shift();
    if (next) {
      next();
    } else {
      state.locked = false;
      this.locks.delete(udid);
    }
  }

  /**
   * Acquires an exclusive async lease on a matching iOS Simulator, reusing an
   * already-booted device when possible or booting it once and keeping it warm.
   */
  async acquire(
    preferredNameOrUdid?: string,
    opts: { signal?: AbortSignal; timeoutMs?: number } = {},
  ): Promise<SimulatorLease> {
    const selectStartGen = this.bootGeneration;
    const selected = await this.selectDevice(preferredNameOrUdid, opts);
    const waitedOnLock = await this.acquireUdidLock(selected.udid, opts.signal);

    let device = selected;
    const bootedAfterSelectStart = (this.warmBootedGen.get(device.udid) ?? 0) > selectStartGen;
    const reusedWarm =
      device.state === 'Booted' ||
      ((waitedOnLock || bootedAfterSelectStart) && this.warmBootedUdids.has(device.udid));
    if (reusedWarm && device.state !== 'Booted') {
      device = { ...device, state: 'Booted' };
    }

    try {
      if (!reusedWarm) {
        const bootRes = await this.runner.run('xcrun', ['simctl', 'boot', device.udid], {
          timeoutMs: opts.timeoutMs ?? 60_000,
          signal: opts.signal,
        });
        if (
          bootRes.exitCode !== 0 &&
          !/Unable to boot device in current state:\s*Booted/i.test(bootRes.stderr)
        ) {
          throw new Error(
            `WarmSimulatorPool: failed to boot ${device.name} (${device.udid}): ${bootRes.stderr.trim()}`,
          );
        }

        const statusRes = await this.runner.run(
          'xcrun',
          ['simctl', 'bootstatus', device.udid, '-b'],
          {
            timeoutMs: opts.timeoutMs ?? 90_000,
            signal: opts.signal,
          },
        );
        if (statusRes.exitCode !== 0) {
          throw new Error(
            `WarmSimulatorPool: bootstatus failed for ${device.name} (${device.udid}): ${statusRes.stderr.trim()}`,
          );
        }
        device = { ...device, state: 'Booted' };
      }
      this.warmBootedUdids.add(device.udid);
      this.bootGeneration += 1;
      this.warmBootedGen.set(device.udid, this.bootGeneration);
    } catch (err) {
      this.releaseUdidLock(selected.udid);
      throw err;
    }

    let released = false;
    let trackedBundleId: string | null = null;

    return {
      device,
      reusedWarm,
      setTargetBundleId: (bundleId: string | null) => {
        trackedBundleId = bundleId;
      },
      release: async (cleanup?: { bundleId?: string | null }) => {
        if (released) return;
        released = true;
        const bundleToTerminate = cleanup?.bundleId ?? trackedBundleId;
        try {
          // Best-effort clear status bar override.
          await this.runner
            .run('xcrun', ['simctl', 'status_bar', device.udid, 'clear'], {
              timeoutMs: 10_000,
            })
            .catch(() => {});

          if (bundleToTerminate) {
            await this.runner
              .run('xcrun', ['simctl', 'terminate', device.udid, bundleToTerminate], {
                timeoutMs: 10_000,
              })
              .catch(() => {});
          }
        } finally {
          this.releaseUdidLock(device.udid);
        }
      },
    };
  }
}

// ---------------------------------------------------------------------------
// OS Event Injection
// ---------------------------------------------------------------------------

/**
 * Dispatches an OS-level simulator event (`openurl`, `location`, `privacy`, `push`)
 * via `xcrun simctl`. Temporary JSON files created for `push` are always cleaned up.
 */
export async function injectOsEvent(
  udid: string,
  bundleId: string,
  ev: NativeOsEventSpec,
  runner: ProcessRunner = defaultProcessRunner,
  opts: { signal?: AbortSignal; timeoutMs?: number } = {},
): Promise<void> {
  const timeoutMs = opts.timeoutMs ?? 15_000;

  switch (ev.kind) {
    case 'openurl': {
      const res = await runner.run('xcrun', ['simctl', 'openurl', udid, ev.url], {
        timeoutMs,
        signal: opts.signal,
      });
      if (res.exitCode !== 0) {
        throw new Error(
          `injectOsEvent(openurl) failed for ${udid} (${ev.url}): ${res.stderr.trim() || `exit ${res.exitCode}`}`,
        );
      }
      return;
    }

    case 'location': {
      const coords = `${ev.lat},${ev.lon}`;
      const res = await runner.run('xcrun', ['simctl', 'location', udid, 'set', coords], {
        timeoutMs,
        signal: opts.signal,
      });
      if (res.exitCode !== 0) {
        throw new Error(
          `injectOsEvent(location) failed for ${udid} (${coords}): ${res.stderr.trim() || `exit ${res.exitCode}`}`,
        );
      }
      return;
    }

    case 'privacy': {
      const res = await runner.run(
        'xcrun',
        ['simctl', 'privacy', udid, ev.action, ev.service, bundleId],
        {
          timeoutMs,
          signal: opts.signal,
        },
      );
      if (res.exitCode !== 0) {
        throw new Error(
          `injectOsEvent(privacy) failed for ${udid} (${ev.action} ${ev.service} ${bundleId}): ${res.stderr.trim() || `exit ${res.exitCode}`}`,
        );
      }
      return;
    }

    case 'push': {
      const tmpPushPath = path.join(
        tmpdir(),
        `openpeach-push-${Date.now()}-${randomBytes(6).toString('hex')}.json`,
      );
      writeFileSync(tmpPushPath, JSON.stringify(ev.payload), 'utf8');
      try {
        const res = await runner.run('xcrun', ['simctl', 'push', udid, bundleId, tmpPushPath], {
          timeoutMs,
          signal: opts.signal,
        });
        if (res.exitCode !== 0) {
          throw new Error(
            `injectOsEvent(push) failed for ${udid} (${bundleId}): ${res.stderr.trim() || `exit ${res.exitCode}`}`,
          );
        }
      } finally {
        rmSync(tmpPushPath, { force: true });
      }
      return;
    }
  }
}

// ---------------------------------------------------------------------------
// Bounded Simulator Log & Crash Report Capture
// ---------------------------------------------------------------------------

function sanitizePredicateValue(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function capLogOutput(raw: string, maxLines: number, maxBytes: number): string[] {
  let bounded = raw;
  const rawBuf = Buffer.from(bounded, 'utf8');
  if (rawBuf.byteLength > maxBytes) {
    bounded = rawBuf.subarray(0, maxBytes).toString('utf8');
  }
  const lines = bounded
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .filter((line) => line.length > 0);
  return lines.slice(0, maxLines);
}

function countLogErrors(lines: readonly string[]): number {
  let count = 0;
  for (const line of lines) {
    if (
      /\s[EF]\s/.test(line) ||
      /\b(error|fault|fatal|exception|assertion failed|crash)\b/i.test(line)
    ) {
      count++;
    }
  }
  return count;
}

function matchesIpsHeader(
  filePath: string,
  executableName: string,
  bundleId: string,
): boolean {
  try {
    const content = readFileSync(filePath, 'utf8');
    const firstNewline = content.indexOf('\n');
    const firstLine = (firstNewline === -1 ? content : content.slice(0, firstNewline)).trim();
    if (!firstLine.startsWith('{')) return false;

    const header = JSON.parse(firstLine) as Record<string, unknown>;
    const headerBundleId =
      typeof header.bundleID === 'string'
        ? header.bundleID
        : typeof header.bundle_id === 'string'
          ? header.bundle_id
          : typeof header.CFBundleIdentifier === 'string'
            ? header.CFBundleIdentifier
            : undefined;
    if (headerBundleId && bundleId && headerBundleId.toLowerCase() === bundleId.toLowerCase()) {
      return true;
    }

    const headerApp =
      typeof header.app_name === 'string'
        ? header.app_name
        : typeof header.procName === 'string'
          ? header.procName
          : undefined;
    if (headerApp && executableName && headerApp.toLowerCase() === executableName.toLowerCase()) {
      return true;
    }
  } catch {
    // Malformed .ips JSON header — ignore safely.
  }
  return false;
}

/**
 * Scans `diagnosticReportsDir` (default `~/Library/Logs/DiagnosticReports`) for
 * `.ips`/`.crash` files modified at or after `launchStartMs` that match either
 * `<executableName>` in their filename or `bundleId`/`executableName` in the `.ips`
 * JSON header.
 */
export function scanCrashReports(opts: {
  diagnosticReportsDir: string;
  launchStartMs: number;
  executableName: string;
  bundleId: string;
}): string[] {
  const { diagnosticReportsDir, launchStartMs, executableName, bundleId } = opts;
  if (!existsSync(diagnosticReportsDir)) return [];

  let entries: string[];
  try {
    entries = readdirSync(diagnosticReportsDir).sort(compareCodePoint);
  } catch {
    return [];
  }

  const execLower = executableName.toLowerCase();
  const matched: string[] = [];

  for (const name of entries) {
    const lower = name.toLowerCase();
    if (!lower.endsWith('.ips') && !lower.endsWith('.crash')) continue;

    const fullPath = path.join(diagnosticReportsDir, name);
    let stat;
    try {
      stat = statSync(fullPath);
    } catch {
      continue;
    }
    if (!stat.isFile()) continue;
    if (stat.mtimeMs < launchStartMs) continue;

    const filenameMatches = execLower.length > 0 && lower.includes(execLower);
    if (filenameMatches || (lower.endsWith('.ips') && matchesIpsHeader(fullPath, executableName, bundleId))) {
      matched.push(fullPath);
    }
  }

  return matched;
}

export async function captureBoundedLogsAndCrashes(opts: {
  udid: string;
  executableName: string;
  bundleId: string;
  launchStartMs: number;
  diagnosticReportsDir: string;
  runner?: ProcessRunner;
  signal?: AbortSignal;
}): Promise<NativeCrashLogSummary> {
  const runner = opts.runner ?? defaultProcessRunner;
  const predicate = `process == "${sanitizePredicateValue(opts.executableName)}"`;

  let logExcerpt: string[] = [];
  try {
    const res = await runner.run(
      'xcrun',
      ['simctl', 'spawn', opts.udid, 'log', 'show', '--last', '2m', '--predicate', predicate, '--style', 'compact'],
      {
        timeoutMs: DEFAULT_LOG_TIMEOUT_MS,
        maxOutputBytes: DEFAULT_LOG_MAX_BYTES,
        signal: opts.signal,
      },
    );
    if (res.stdout) {
      logExcerpt = capLogOutput(res.stdout, DEFAULT_LOG_MAX_LINES, DEFAULT_LOG_MAX_BYTES);
    }
  } catch {
    // Log capture is best-effort; never fail the run on log command error.
  }

  const crashes = scanCrashReports({
    diagnosticReportsDir: opts.diagnosticReportsDir,
    launchStartMs: opts.launchStartMs,
    executableName: opts.executableName,
    bundleId: opts.bundleId,
  });

  return {
    crashCount: crashes.length,
    errorCount: countLogErrors(logExcerpt),
    crashes,
    logExcerpt,
  };
}

// ---------------------------------------------------------------------------
// App Bundle & Info.plist Inspection Helpers
// ---------------------------------------------------------------------------

function locateBuiltAppBundle(derivedDataPath: string, scheme: string): string | null {
  const productsRoot = path.join(derivedDataPath, 'Build', 'Products');
  const preferredDir = path.join(productsRoot, 'Debug-iphonesimulator');

  const candidateDirs: string[] = [];
  if (existsSync(preferredDir)) {
    candidateDirs.push(preferredDir);
  }
  if (existsSync(productsRoot)) {
    try {
      const dirs = readdirSync(productsRoot, { withFileTypes: true })
        .filter((d) => d.isDirectory() && d.name.endsWith('-iphonesimulator'))
        .map((d) => path.join(productsRoot, d.name))
        .sort(compareCodePoint);
      for (const dir of dirs) {
        if (!candidateDirs.includes(dir)) candidateDirs.push(dir);
      }
    } catch {
      // Ignore unreadable products directory.
    }
  }

  for (const dir of candidateDirs) {
    let entries: string[];
    try {
      entries = readdirSync(dir).sort(compareCodePoint);
    } catch {
      continue;
    }
    const apps = entries.filter((name) => name.endsWith('.app'));
    if (apps.length === 0) continue;

    const exact = apps.find((a) => a.toLowerCase() === `${scheme.toLowerCase()}.app`);
    return path.join(dir, (exact ?? apps[0])!);
  }

  return null;
}

async function extractPlistString(
  infoPlistPath: string,
  key: string,
  runner: ProcessRunner,
  signal?: AbortSignal,
): Promise<string | null> {
  const res = await runner.run('plutil', ['-extract', key, 'raw', '-o', '-', infoPlistPath], {
    timeoutMs: 10_000,
    signal,
  });
  if (res.exitCode !== 0) return null;
  const val = res.stdout.trim();
  return val.length > 0 ? val : null;
}

function makeStderrSnippet(stderr: string, stdout: string, maxChars = 2000): string {
  const raw = stderr.trim() || stdout.trim();
  if (raw.length <= maxChars) return raw;
  return raw.slice(raw.length - maxChars);
}

// ---------------------------------------------------------------------------
// IosNativeVerifyBackend
// ---------------------------------------------------------------------------

export interface IosNativeVerifyBackendOptions {
  cacheRoot?: string;
  runner?: ProcessRunner;
  profiler?: NativeProfiler;
  replayer?: NativeOprecReplayer;
  warmPool?: WarmSimulatorPool;
  diagnosticReportsDir?: string;
  platform?: NodeJS.Platform;
  visualGrader?: typeof gradeAgainstSimulator;
  stabilizeDelayMs?: number;
}

export class IosNativeVerifyBackend implements NativeVerifyBackend {
  readonly platform = 'ios' as const;

  private readonly cacheRoot: string;
  private readonly runner: ProcessRunner;
  private readonly profiler?: NativeProfiler;
  private readonly replayer?: NativeOprecReplayer;
  private readonly warmPool: WarmSimulatorPool;
  private readonly diagnosticReportsDir: string;
  private readonly hostPlatform: NodeJS.Platform;
  private readonly visualGrader: typeof gradeAgainstSimulator;
  private readonly stabilizeDelayMs: number;

  constructor(opts: IosNativeVerifyBackendOptions = {}) {
    this.cacheRoot = opts.cacheRoot ?? path.join(homedir(), '.cache', 'openpeach-native-verify');
    this.runner = opts.runner ?? defaultProcessRunner;
    this.profiler = opts.profiler;
    this.replayer = opts.replayer;
    this.warmPool = opts.warmPool ?? new WarmSimulatorPool(this.runner);
    this.diagnosticReportsDir =
      opts.diagnosticReportsDir ?? path.join(homedir(), 'Library', 'Logs', 'DiagnosticReports');
    this.hostPlatform = opts.platform ?? process.platform;
    this.visualGrader = opts.visualGrader ?? gradeAgainstSimulator;
    this.stabilizeDelayMs = opts.stabilizeDelayMs ?? 250;
  }

  async isAvailable(): Promise<{ ok: boolean; reason?: string }> {
    if (this.hostPlatform !== 'darwin') {
      return {
        ok: false,
        reason:
          'Local iOS native verification requires macOS with Xcode. Use --remote <url> --token <token> to delegate to a BYO Remote Mac worker.',
      };
    }

    const xcodeRes = await this.runner.run('xcodebuild', ['-version'], { timeoutMs: 10_000 });
    if (xcodeRes.exitCode !== 0) {
      return {
        ok: false,
        reason: `xcodebuild is not available: ${xcodeRes.stderr.trim() || `exit ${xcodeRes.exitCode}`}. Install Xcode from the App Store.`,
      };
    }

    const simctlRes = await this.runner.run('xcrun', ['simctl', 'list', 'devices', '-j'], {
      timeoutMs: 10_000,
    });
    if (simctlRes.exitCode !== 0) {
      return {
        ok: false,
        reason: `xcrun simctl is not available: ${simctlRes.stderr.trim() || `exit ${simctlRes.exitCode}`}. Ensure Xcode Command Line Tools and iOS Simulator runtimes are installed.`,
      };
    }

    return { ok: true };
  }

  private async captureScreenshot(
    udid: string,
    outPngPath: string,
    signal?: AbortSignal,
  ): Promise<boolean> {
    mkdirSync(path.dirname(outPngPath), { recursive: true });
    const res = await this.runner.run('xcrun', ['simctl', 'io', udid, 'screenshot', outPngPath], {
      timeoutMs: 15_000,
      signal,
    });
    return res.exitCode === 0;
  }

  private async gradeScreenshotsAgainstBaseline(
    baselineDir: string,
    captured: Array<{ screenName: string; actualPngPath: string }>,
    outDir: string,
  ): Promise<MultiScreenOracleReport | undefined> {
    if (!existsSync(baselineDir)) return undefined;
    let baselineEntries: string[];
    try {
      baselineEntries = readdirSync(baselineDir)
        .filter((f) => f.toLowerCase().endsWith('.png'))
        .sort(compareCodePoint);
    } catch {
      return undefined;
    }
    if (baselineEntries.length === 0) return undefined;

    const results: OracleGradeReport[] = [];
    for (const item of captured) {
      if (!existsSync(item.actualPngPath)) continue;
      const actualBase = path.basename(item.actualPngPath);
      const exactBaseline = baselineEntries.find((b) => b === actualBase);
      const screenBaseline = baselineEntries.find((b) => b === `${item.screenName}.png`);
      const chosenBaseline =
        exactBaseline ??
        screenBaseline ??
        (item.screenName === 'initial' ? baselineEntries[0] : undefined);
      if (!chosenBaseline) continue;

      const expectedPngPath = path.join(baselineDir, chosenBaseline);
      const diffHeatmapOutPath = path.join(outDir, `diff-${item.screenName}.png`);
      const reportOutPath = path.join(outDir, `grade-${item.screenName}.json`);

      const grade = await this.visualGrader({
        screenName: item.screenName,
        expectedPngPath,
        actualPngPath: item.actualPngPath,
        diffHeatmapOutPath,
        reportOutPath,
      });
      results.push(grade);
    }

    if (results.length === 0) return undefined;
    const allPassed = results.every((r) => r.passed);
    const averageDiffPercent =
      results.reduce((sum, r) => sum + r.diffPercent, 0) / results.length;
    const maxObservedDiffPercent = Math.max(...results.map((r) => r.diffPercent));

    return {
      allPassed,
      averageDiffPercent,
      maxObservedDiffPercent,
      results,
    };
  }

  async verify(
    req: NativeVerifyRequest,
    onProgress?: (evt: NativeVerifyProgressEvent) => void,
  ): Promise<NativeVerifyReport> {
    const totalStartMs = Date.now();
    const emit = (evt: Omit<NativeVerifyProgressEvent, 'timestampMs'>): void => {
      onProgress?.({ ...evt, timestampMs: Date.now() });
    };

    if (this.hostPlatform !== 'darwin') {
      throw new Error(
        'Local iOS native verification requires macOS with Xcode. Use --remote <url> --token <token> to delegate to a BYO Remote Mac worker.',
      );
    }

    const abortController = new AbortController();
    let globalTimer: ReturnType<typeof setTimeout> | null = null;
    if (req.timeoutMs !== undefined && Number.isFinite(req.timeoutMs) && req.timeoutMs > 0) {
      globalTimer = setTimeout(() => {
        abortController.abort(new Error(`Native verification timed out after ${req.timeoutMs}ms`));
      }, req.timeoutMs);
      globalTimer.unref?.();
    }

    const signal = abortController.signal;
    const artifacts: Record<string, string> = {};
    mkdirSync(req.outDir, { recursive: true });

    try {
      // 1. Detect project & resolve scheme
      emit({
        type: 'phase',
        phase: 'build',
        message: 'Detecting iOS Xcode project and scheme...',
      });
      const target = detectIosBuildTarget(req.projectDir);
      const scheme = await resolveIosScheme(target, this.runner, req.scheme, { signal });

      // 2. Acquire warm simulator lease
      emit({
        type: 'phase',
        phase: 'boot',
        message: `Acquiring warm iOS simulator${req.device ? ` (${req.device})` : ''}...`,
      });
      const lease = await this.warmPool.acquire(req.device, { signal });
      const { device } = lease;

      try {
        // 3. Incremental xcodebuild with logical DerivedData key & build stamp
        const lockfileHash = computeLockfileHash(req.projectDir, target);
        const derivedKey = computeLogicalDerivedDataKey(target.projectFileName, scheme, lockfileHash);
        const derivedDataPath = path.join(this.cacheRoot, 'derived-data', derivedKey);
        const sourceHash = computeProjectSourceHash(req.projectDir);

        let buildResult: NativeBuildResult;
        let executableName: string | null = null;

        const buildLockKey = path.resolve(derivedDataPath);
        await acquireDerivedKeyLock(buildLockKey, signal);
        try {
          const buildStartMs = Date.now();
          const existingStamp = readBuildStamp(derivedDataPath);
          if (
            existingStamp &&
            existingStamp.sourceHash === sourceHash &&
            existingStamp.scheme === scheme &&
            existsSync(existingStamp.appBundlePath)
          ) {
            executableName = existingStamp.executableName;
            buildResult = {
              success: true,
              durationMs: Math.max(0, Date.now() - buildStartMs),
              cacheHit: true,
              appBundlePath: existingStamp.appBundlePath,
              bundleId: existingStamp.bundleId,
              derivedDataPath,
              scheme,
              command: `xcodebuild (cache hit: ${derivedKey.slice(0, 12)})`,
            };
            emit({
              type: 'log',
              phase: 'build',
              message: `Build stamp cache hit for scheme "${scheme}" — skipping xcodebuild`,
            });
          } else {
            const xcodebuildArgs = [
              target.xcodebuildFlag,
              target.path,
              '-scheme',
              scheme,
              '-sdk',
              'iphonesimulator',
              '-destination',
              `id=${device.udid}`,
              '-configuration',
              'Debug',
              '-derivedDataPath',
              derivedDataPath,
              'CODE_SIGNING_ALLOWED=NO',
              'ONLY_ACTIVE_ARCH=YES',
            ];
            const commandStr = `xcodebuild ${xcodebuildArgs.join(' ')}`;
            emit({
              type: 'log',
              phase: 'build',
              message: `Building scheme "${scheme}" for simulator ${device.name} (${device.udid})...`,
            });

            const buildProc = await this.runner.run('xcodebuild', xcodebuildArgs, {
              cwd: target.buildRootDir,
              timeoutMs: req.timeoutMs,
              signal,
              maxOutputBytes: DEFAULT_XCODEBUILD_MAX_OUTPUT_BYTES,
              outputCapMode: 'tail',
            });

            if (buildProc.exitCode !== 0) {
              buildResult = {
                success: false,
                durationMs: buildProc.durationMs,
                cacheHit: false,
                appBundlePath: null,
                bundleId: null,
                derivedDataPath,
                scheme,
                command: commandStr,
                stderrSnippet: makeStderrSnippet(buildProc.stderr, buildProc.stdout),
              };
            } else {
              const appBundlePath = locateBuiltAppBundle(derivedDataPath, scheme);
              if (!appBundlePath) {
                buildResult = {
                  success: false,
                  durationMs: buildProc.durationMs,
                  cacheHit: false,
                  appBundlePath: null,
                  bundleId: null,
                  derivedDataPath,
                  scheme,
                  command: commandStr,
                  stderrSnippet: `xcodebuild succeeded but no .app bundle was found under ${path.join(derivedDataPath, 'Build', 'Products')}`,
                };
              } else {
                const infoPlistPath = path.join(appBundlePath, 'Info.plist');
                const bundleId = await extractPlistString(
                  infoPlistPath,
                  'CFBundleIdentifier',
                  this.runner,
                  signal,
                );
                const plistExec = await extractPlistString(
                  infoPlistPath,
                  'CFBundleExecutable',
                  this.runner,
                  signal,
                );
                executableName = plistExec ?? path.basename(appBundlePath, '.app');

                if (!bundleId) {
                  buildResult = {
                    success: false,
                    durationMs: buildProc.durationMs,
                    cacheHit: false,
                    appBundlePath,
                    bundleId: null,
                    derivedDataPath,
                    scheme,
                    command: commandStr,
                    stderrSnippet: `Failed to extract CFBundleIdentifier from ${infoPlistPath}`,
                  };
                } else {
                  writeBuildStamp(derivedDataPath, {
                    sourceHash,
                    scheme,
                    appBundlePath,
                    bundleId,
                    executableName,
                    builtAt: new Date().toISOString(),
                  });
                  buildResult = {
                    success: true,
                    durationMs: buildProc.durationMs,
                    cacheHit: false,
                    appBundlePath,
                    bundleId,
                    derivedDataPath,
                    scheme,
                    command: commandStr,
                  };
                }
              }
            }
          }
        } finally {
          releaseDerivedKeyLock(buildLockKey);
        }

        if (!buildResult.success || !buildResult.appBundlePath || !buildResult.bundleId) {
          const failedReport: NativeVerifyReport = {
            schemaVersion: 1,
            passed: false,
            platform: 'ios',
            executionMode: 'local',
            device: { name: device.name, udid: device.udid, runtime: device.runtime },
            build: buildResult,
            launch: { launched: false, pid: null, coldLaunchMs: null },
            logs: { crashCount: 0, errorCount: 0, crashes: [], logExcerpt: [] },
            artifacts,
            totalDurationMs: Math.max(0, Date.now() - totalStartMs),
            timestamp: new Date().toISOString(),
          };
          emit({
            type: 'complete',
            phase: 'build',
            message: 'iOS native build failed',
            report: failedReport,
          });
          return failedReport;
        }

        const bundleId = buildResult.bundleId;
        const appExecName = executableName ?? path.basename(buildResult.appBundlePath, '.app');
        lease.setTargetBundleId(bundleId);

        // 4. Install app on warm simulator
        emit({
          type: 'phase',
          phase: 'install',
          message: `Installing ${bundleId} on ${device.name}...`,
        });
        const installRes = await this.runner.run(
          'xcrun',
          ['simctl', 'install', device.udid, buildResult.appBundlePath],
          { timeoutMs: 60_000, signal },
        );
        if (installRes.exitCode !== 0) {
          throw new Error(
            `simctl install failed for ${bundleId} on ${device.udid}: ${installRes.stderr.trim() || `exit ${installRes.exitCode}`}`,
          );
        }

        // Best-effort deterministic status bar override.
        await this.runner
          .run(
            'xcrun',
            [
              'simctl',
              'status_bar',
              device.udid,
              'override',
              '--time',
              '9:41',
              '--dataNetwork',
              'wifi',
              '--wifiMode',
              'active',
              '--wifiBars',
              '3',
              '--cellularMode',
              'active',
              '--cellularBars',
              '4',
              '--batteryState',
              'charged',
              '--batteryLevel',
              '100',
            ],
            { timeoutMs: 10_000, signal },
          )
          .catch(() => {});

        // Ensure clean cold launch by terminating any prior instance first.
        await this.runner
          .run('xcrun', ['simctl', 'terminate', device.udid, bundleId], {
            timeoutMs: 10_000,
            signal,
          })
          .catch(() => {});

        // 5. Launch app and measure coldLaunchMs
        emit({
          type: 'phase',
          phase: 'launch',
          message: `Launching ${bundleId}...`,
        });
        const launchStartMs = Date.now();
        const launchRes = await this.runner.run(
          'xcrun',
          ['simctl', 'launch', device.udid, bundleId],
          { timeoutMs: 30_000, signal },
        );
        const coldLaunchMs =
          launchRes.exitCode === 0 ? Math.max(0, Date.now() - launchStartMs) : null;
        const pidMatch =
          launchRes.stdout.match(/:\s*(\d+)\s*$/m) ?? launchRes.stdout.match(/\b(\d+)\b/);
        const pid =
          launchRes.exitCode === 0 && pidMatch ? Number.parseInt(pidMatch[1]!, 10) : null;
        const launched = launchRes.exitCode === 0;

        if (launched && this.stabilizeDelayMs > 0) {
          await new Promise<void>((r) => setTimeout(r, this.stabilizeDelayMs));
        }

        // 6. OS Events
        if (launched && req.osEvents && req.osEvents.length > 0) {
          for (const ev of req.osEvents) {
            await injectOsEvent(device.udid, bundleId, ev, this.runner, { signal });
          }
        }

        // 7. Optional .oprec Replay
        let replaySummary: NativeReplaySummary | undefined;
        const capturedForGrading: Array<{ screenName: string; actualPngPath: string }> = [];

        if (launched && req.oprecPath && this.replayer) {
          emit({
            type: 'phase',
            phase: 'replay',
            message: `Replaying ${path.basename(req.oprecPath)}...`,
          });
          const checkpointsDir = path.join(req.outDir, 'checkpoints');
          mkdirSync(checkpointsDir, { recursive: true });
          replaySummary = await this.replayer.replayFile({
            oprecPath: req.oprecPath,
            udid: device.udid,
            bundleId,
            deviceSize: { width: 390, height: 844 },
            outDir: checkpointsDir,
            speedMultiplier: req.replaySpeed,
            injectOsEvent: async (ev) => {
              await injectOsEvent(device.udid, bundleId, ev, this.runner, { signal });
            },
            captureCheckpoint: async (label, outPath) => {
              const ok = await this.captureScreenshot(device.udid, outPath, signal);
              if (ok) {
                const artifactKey = path.basename(outPath);
                artifacts[artifactKey] = outPath;
                capturedForGrading.push({ screenName: label, actualPngPath: outPath });
                emit({
                  type: 'artifact',
                  phase: 'replay',
                  message: `Captured replay checkpoint "${label}"`,
                  artifactName: artifactKey,
                });
              }
              return ok as unknown as void;
            },
          });
        }

        // 8. Optional xctrace Profiling & Performance Budget Grading
        let performance: { metrics: PerformanceMetrics; budget: BudgetEvaluation } | undefined;
        if (launched && req.profile && this.profiler) {
          const profilerAvailable = await this.profiler.isAvailable();
          if (profilerAvailable) {
            const template = req.xctraceTemplate ?? 'Time Profiler';
            emit({
              type: 'phase',
              phase: 'profile',
              message: `Profiling with Instruments (${template})...`,
            });
            if (template.toLowerCase() === 'app launch') {
              await this.runner
                .run('xcrun', ['simctl', 'terminate', device.udid, bundleId], {
                  timeoutMs: 10_000,
                  signal,
                })
                .catch(() => {});
            }
            const outTracePath = path.join(req.outDir, 'profile.trace');
            const metrics = await this.profiler.profileSession({
              udid: device.udid,
              pid,
              bundleId,
              template,
              durationSec: req.profileDurationSec ?? 10,
              outTracePath,
              coldLaunchMs,
              signal,
            });
            if (metrics.tracePath && existsSync(metrics.tracePath)) {
              artifacts['profile.trace'] = metrics.tracePath;
              emit({
                type: 'artifact',
                phase: 'profile',
                message: 'Saved Instruments trace artifact',
                artifactName: 'profile.trace',
              });
            }
            const budgets = req.budgets ?? DEFAULT_PERFORMANCE_BUDGETS;
            const budget = evaluatePerformanceBudgets(metrics, budgets, buildResult.durationMs);
            performance = { metrics, budget };
          }
        }
        if (launched && !performance && req.budgets) {
          const metrics: PerformanceMetrics = {
            coldLaunchMs,
            peakMemoryMb: null,
            avgFps: null,
            hitchRatioPercent: null,
            cpuPeakPercent: null,
          };
          const budget = evaluatePerformanceBudgets(metrics, req.budgets, buildResult.durationMs);
          performance = { metrics, budget };
        }

        // 9. Capture Screenshot & Optional Visual Oracle Grading
        let visual: MultiScreenOracleReport | undefined;
        if (launched) {
          emit({
            type: 'phase',
            phase: 'grade',
            message: 'Capturing simulator screenshot...',
          });
          const screenshotPath = path.join(req.outDir, 'screenshot.png');
          const shotOk = await this.captureScreenshot(device.udid, screenshotPath, signal);
          if (shotOk) {
            artifacts['screenshot.png'] = screenshotPath;
            capturedForGrading.unshift({ screenName: 'initial', actualPngPath: screenshotPath });
            emit({
              type: 'artifact',
              phase: 'grade',
              message: 'Captured simulator screenshot',
              artifactName: 'screenshot.png',
            });
          }

          if (req.baselineDir && capturedForGrading.length > 0) {
            visual = await this.gradeScreenshotsAgainstBaseline(
              req.baselineDir,
              capturedForGrading,
              req.outDir,
            );
            if (visual) {
              for (const grade of visual.results) {
                if (existsSync(grade.diffHeatmapOutPath)) {
                  artifacts[path.basename(grade.diffHeatmapOutPath)] = grade.diffHeatmapOutPath;
                }
              }
            }
          }
        }

        // 10. Bounded Log & Crash Capture
        const logs = await captureBoundedLogsAndCrashes({
          udid: device.udid,
          executableName: appExecName,
          bundleId,
          launchStartMs,
          diagnosticReportsDir: this.diagnosticReportsDir,
          runner: this.runner,
          signal,
        });

        const passed =
          buildResult.success &&
          launched &&
          logs.crashCount === 0 &&
          (visual === undefined || visual.allPassed) &&
          (performance === undefined || performance.budget.passed);

        const report: NativeVerifyReport = {
          schemaVersion: 1,
          passed,
          platform: 'ios',
          executionMode: 'local',
          device: { name: device.name, udid: device.udid, runtime: device.runtime },
          build: buildResult,
          launch: { launched, pid, coldLaunchMs },
          logs,
          ...(replaySummary ? { replay: replaySummary } : {}),
          ...(visual ? { visual } : {}),
          ...(performance ? { performance } : {}),
          artifacts,
          totalDurationMs: Math.max(0, Date.now() - totalStartMs),
          timestamp: new Date().toISOString(),
        };

        emit({
          type: 'complete',
          phase: 'grade',
          message: passed ? 'iOS native verification passed' : 'iOS native verification failed',
          report,
        });

        return report;
      } finally {
        await lease.release();
      }
    } finally {
      if (globalTimer) {
        clearTimeout(globalTimer);
      }
    }
  }
}
