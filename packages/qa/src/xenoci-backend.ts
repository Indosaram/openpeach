/**
 * OpenPeach QA — XenoCI Box Native Verification Backend (`XenoCiVerifyBackend`)
 *
 * Implements `NativeVerifyBackend` for `platform: 'ios'` by wrapping the
 * user-installed `@xenoci/box` CLI (`box`) through an injectable `CommandRunner`
 * DI interface.
 *
 * Zero-VM & zero-redistribution safe:
 * - Never bundles `@xenoci/box` binaries or Apple SDK artifacts.
 * - Uses `npx -y @xenoci/box` ONLY when explicitly opted in via `allowNpx: true`.
 * - Default runner uses `node:child_process.spawn(..., { detached: true })` with
 *   POSIX process-group `SIGTERM` + 5s `SIGKILL` fallback on timeout or `req.signal` abort.
 * - Redacts all known tokens/secrets via `redactSecret` in every log line,
 *   NDJSON progress event, error snippet, and report field.
 */

import { spawn } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  evaluatePerformanceBudgets,
  type NativeVerifyBackend,
  type NativeVerifyPhase,
  type NativeVerifyProgressEvent,
  type NativeVerifyProviderInfo,
  type NativeVerifyReport,
  type NativeVerifyRequest,
  type XenoCiBackendOptions,
} from './native-verify-types';
import { redactSecret } from './pr-comment';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

export const DEFAULT_XENOCI_TIMEOUT_MS = 600_000;
export const DEFAULT_XENOCI_VERSION_TIMEOUT_MS = 10_000;
export const DEFAULT_XENOCI_SCREENSHOT_TIMEOUT_MS = 60_000;
export const XENOCI_MAX_OUTPUT_BYTES = 4 * 1024 * 1024; // 4 MiB
const SIGKILL_FALLBACK_DELAY_MS = 5_000;
const MAX_LOG_EXCERPT_LINES = 200;

export const XENOCI_PROVIDER_INFO: Readonly<NativeVerifyProviderInfo> = {
  name: 'xenoci',
  sponsor: 'XenoCI (Mac mini M4)',
  creditsUrl: 'https://docs.xenoci.com/setup',
};

export const XENOCI_UNAVAILABLE_REASON =
  'XenoCI Box CLI (`box`) not found. Install via `npm i -g @xenoci/box && box login` (first GitHub sign-in includes $10 free credit) or use `--backend remote` with your own BYO Mac worker.';

const SENSITIVE_ENV_KEYS = [
  'BOX_API_KEY',
  'XENOCI_TOKEN',
  'XENOCI_API_KEY',
  'OPENPEACH_WORKER_TOKEN',
  'OPENPEACH_DAEMON_TOKEN',
  'GITHUB_TOKEN',
  'GH_TOKEN',
  'APPLE_CERT_P12_BASE64',
  'APPLE_PROVISIONING_PROFILE_BASE64',
] as const;

function findDeviceBuildArchive(projectDir: string, jobId?: string): string | null {
  if (jobId) {
    const exact = path.join(projectDir, '.box', 'out', jobId, 'device-build.zip');
    if (existsSync(exact)) return exact;
  }
  const boxOutDir = path.join(projectDir, '.box', 'out');
  if (existsSync(boxOutDir)) {
    let newestPath: string | null = null;
    let newestMtime = -1;
    try {
      for (const entry of readdirSync(boxOutDir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const candidate = path.join(boxOutDir, entry.name, 'device-build.zip');
        if (!existsSync(candidate)) continue;
        const mtime = statSync(candidate).mtimeMs;
        if (mtime > newestMtime) {
          newestMtime = mtime;
          newestPath = candidate;
        }
      }
    } catch {
      // Ignore unreadable .box/out directory
    }
    if (newestPath) return newestPath;
  }
  const rootCandidate = path.join(projectDir, 'device-build.zip');
  if (existsSync(rootCandidate)) return rootCandidate;
  return null;
}

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

export class XenoCiAbortError extends Error {
  readonly code = 'ABORTED' as const;

  constructor(message = 'XenoCI native verification aborted') {
    super(message);
    this.name = 'XenoCiAbortError';
  }
}

// ---------------------------------------------------------------------------
// Injectable CommandRunner with POSIX Process-Group Termination
// ---------------------------------------------------------------------------

export interface CommandRunOptions {
  cwd?: string;
  env?: Record<string, string | undefined>;
  timeoutMs?: number;
  signal?: AbortSignal;
  maxOutputBytes?: number;
  onStdoutLine?: (line: string) => void;
  onStderrLine?: (line: string) => void;
}

export interface CommandRunResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  aborted: boolean;
  durationMs: number;
}

export interface CommandRunner {
  run(cmd: string, args: string[], opts?: CommandRunOptions): Promise<CommandRunResult>;
}

function quoteWinCmdArg(arg: string): string {
  if (/[\0\r\n]/.test(arg)) {
    throw new Error('Invalid control character in command argument');
  }
  if (arg.length === 0) return '""';
  if (!/[\s"&|<>()^;=%]/.test(arg)) return arg;
  return `"${arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"`;
}

function mergeEnvCrossPlatform(
  base: NodeJS.ProcessEnv,
  overrides: Record<string, string | undefined>,
): NodeJS.ProcessEnv {
  const merged: NodeJS.ProcessEnv = { ...base };
  if (process.platform === 'win32') {
    for (const [k, v] of Object.entries(overrides)) {
      const lower = k.toLowerCase();
      for (const existingKey of Object.keys(merged)) {
        if (existingKey.toLowerCase() === lower && existingKey !== k) {
          delete merged[existingKey];
        }
      }
      if (v === undefined) {
        delete merged[k];
      } else {
        merged[k] = v;
      }
    }
    return merged;
  }
  return { ...base, ...overrides };
}

function killProcessGroup(pid: number | undefined, signal: NodeJS.Signals): void {
  if (!pid || pid <= 0) return;
  try {
    if (process.platform === 'win32') {
      // On Windows, `process.kill(pid, 'SIGTERM')` immediately terminates only `cmd.exe`,
      // orphaning child processes before SIGKILL is reached. Always kill the full tree via taskkill.
      try {
        const res = Bun.spawnSync(['taskkill', '/pid', String(pid), '/t', '/f'], {
          stdout: 'ignore',
          stderr: 'ignore',
        });
        if (res.exitCode === 0) return;
      } catch {
        // Fall through to process.kill
      }
      process.kill(pid, signal);
    } else {
      // Negative PID signals the entire POSIX process group created by detached: true.
      process.kill(-pid, signal);
    }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    if (code !== 'ESRCH') {
      try {
        process.kill(pid, signal);
      } catch {
        // Ignore ESRCH or already-exited child.
      }
    }
  }
}

/**
 * Default `CommandRunner` backed by `node:child_process.spawn(..., { detached: true })`
 * so timeout or `AbortSignal` termination cleanly kills the entire POSIX process group
 * (`SIGTERM` followed by a 5-second `SIGKILL` fallback).
 */
export class DefaultCommandRunner implements CommandRunner {
  async run(
    cmd: string,
    args: string[],
    opts: CommandRunOptions = {},
  ): Promise<CommandRunResult> {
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
        : XENOCI_MAX_OUTPUT_BYTES;

    const mergedEnv: NodeJS.ProcessEnv | undefined = opts.env
      ? mergeEnvCrossPlatform(process.env, opts.env)
      : undefined;

    return new Promise<CommandRunResult>((resolve) => {
      let spawnCmd = cmd;
      let spawnArgs = args;
      let windowsVerbatimArguments = false;
      if (process.platform === 'win32') {
        const lookupEnv = mergedEnv ?? process.env;
        const pathKey = Object.keys(lookupEnv).find((k) => k.toLowerCase() === 'path');
        const customPath = pathKey ? lookupEnv[pathKey] : undefined;
        const whichOpts = typeof customPath === 'string' ? { PATH: customPath } : undefined;
        const resolved =
          (typeof Bun !== 'undefined' ? Bun.which(cmd, whichOpts) : null) ??
          (typeof Bun !== 'undefined' && !/\.(?:exe|bat|cmd)$/i.test(cmd)
            ? Bun.which(`${cmd}.cmd`, whichOpts) ?? Bun.which(`${cmd}.bat`, whichOpts)
            : null);
        const target = resolved ?? cmd;
        if (/\.(?:cmd|bat)$/i.test(target)) {
          spawnCmd = process.env.ComSpec || 'cmd.exe';
          const cmdLine = `"${[quoteWinCmdArg(target), ...args.map(quoteWinCmdArg)].join(' ')}"`;
          spawnArgs = ['/d', '/s', '/c', cmdLine];
          windowsVerbatimArguments = true;
        } else {
          spawnCmd = target;
        }
      }
      const child = spawn(spawnCmd, spawnArgs, {
        cwd: opts.cwd,
        env: mergedEnv,
        detached: process.platform !== 'win32',
        windowsHide: true,
        ...(windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
        stdio: ['ignore', 'pipe', 'pipe'],
      });

      const stdoutChunks: Buffer[] = [];
      const stderrChunks: Buffer[] = [];
      let stdoutBytes = 0;
      let stderrBytes = 0;
      let stdoutRemainder = '';
      let stderrRemainder = '';
      let timedOut = false;
      let aborted = false;
      let settled = false;
      let terminating = false;
      let timeoutTimer: ReturnType<typeof setTimeout> | null = null;

      const terminateGroup = (): void => {
        if (terminating || settled) return;
        terminating = true;
        killProcessGroup(child.pid, 'SIGTERM');
        // On Windows, `taskkill /t /f` already forcefully killed the tree; skip delayed killTimer
        // to avoid signaling a recycled PID 5 seconds later.
        if (process.platform === 'win32') return;
        // Never cleared on close: group members that ignore SIGTERM can outlive the
        // leader, so the SIGKILL fallback must still reach the group.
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

        if (stdoutRemainder.length > 0) {
          opts.onStdoutLine?.(stdoutRemainder);
          stdoutRemainder = '';
        }
        if (stderrRemainder.length > 0) {
          opts.onStderrLine?.(stderrRemainder);
          stderrRemainder = '';
        }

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

      if (
        opts.timeoutMs !== undefined &&
        Number.isFinite(opts.timeoutMs) &&
        opts.timeoutMs > 0
      ) {
        timeoutTimer = setTimeout(() => {
          timedOut = true;
          terminateGroup();
        }, opts.timeoutMs);
        timeoutTimer.unref?.();
      }

      const appendTailBounded = (
        chunks: Buffer[],
        currentBytes: number,
        chunk: Buffer,
      ): number => {
        if (chunk.byteLength >= maxBytes) {
          chunks.length = 0;
          chunks.push(chunk.subarray(chunk.byteLength - maxBytes));
          return maxBytes;
        }
        chunks.push(chunk);
        let total = currentBytes + chunk.byteLength;
        while (total > maxBytes && chunks.length > 0) {
          const first = chunks[0];
          const excess = total - maxBytes;
          if (first.byteLength <= excess) {
            chunks.shift();
            total -= first.byteLength;
          } else {
            chunks[0] = first.subarray(excess);
            total = maxBytes;
          }
        }
        return total;
      };

      child.stdout?.on('data', (raw: Buffer | string) => {
        const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw, 'utf8');
        stdoutBytes = appendTailBounded(stdoutChunks, stdoutBytes, buf);
        if (opts.onStdoutLine) {
          const text = stdoutRemainder + buf.toString('utf8');
          const lines = text.split(/\r?\n/);
          stdoutRemainder = lines.pop() ?? '';
          for (const line of lines) {
            if (line.length > 0) opts.onStdoutLine(line);
          }
        }
      });

      child.stderr?.on('data', (raw: Buffer | string) => {
        const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw, 'utf8');
        stderrBytes = appendTailBounded(stderrChunks, stderrBytes, buf);
        if (opts.onStderrLine) {
          const text = stderrRemainder + buf.toString('utf8');
          const lines = text.split(/\r?\n/);
          stderrRemainder = lines.pop() ?? '';
          for (const line of lines) {
            if (line.length > 0) opts.onStderrLine(line);
          }
        }
      });

      child.on('error', (err: NodeJS.ErrnoException) => {
        const exitCode = err.code === 'ENOENT' ? 127 : -1;
        finish(exitCode, err.message);
      });

      child.on('close', (code, signal) => {
        const exitCode =
          typeof code === 'number' ? code : signal ? 128 : -1;
        finish(exitCode);
      });
    });
  }
}

export const defaultCommandRunner: CommandRunner = new DefaultCommandRunner();

// ---------------------------------------------------------------------------
// Pure Helpers: Compile Error Parsing & Secret Redaction
// ---------------------------------------------------------------------------

export interface ParsedCompileError {
  file: string;
  line: number;
  column?: number;
  message: string;
  raw: string;
}

const COMPILE_ERROR_LINE_RE =
  /^\s*([^\s:][^:\r\n]*?\.[A-Za-z0-9_+]+):(\d+)(?::(\d+))?:\s*(?:fatal\s+)?error:\s*(.+?)\s*$/i;

/**
 * Extracts `file:line` compiler errors (Swift, Objective-C, C/C++, TS, etc.)
 * from build stdout/stderr output.
 */
export function parseCompileErrors(output: string): ParsedCompileError[] {
  if (!output) return [];
  const errors: ParsedCompileError[] = [];
  const seen = new Set<string>();

  for (const rawLine of output.split(/\r?\n/)) {
    const match = COMPILE_ERROR_LINE_RE.exec(rawLine);
    if (!match) continue;
    const file = match[1];
    const line = Number.parseInt(match[2], 10);
    const column = match[3] ? Number.parseInt(match[3], 10) : undefined;
    const message = match[4].trim();
    const key = `${file}:${line}:${column ?? ''}:${message}`;
    if (seen.has(key)) continue;
    seen.add(key);
    errors.push({
      file,
      line,
      column,
      message,
      raw: rawLine.trim(),
    });
  }

  return errors;
}

function parseJobId(output: string): string | undefined {
  const match =
    /(?:job(?:\s+id|_id)?\s*[:=]\s*|\b)(box_[A-Za-z0-9_-]{4,}|job_[A-Za-z0-9_-]{4,})/i.exec(
      output,
    );
  return match?.[1];
}

function parseMachineLabel(output: string): string | undefined {
  const match = /(?:machine|runner)\s*[:=]\s*([^\r\n]+)/i.exec(output);
  const label = match?.[1]?.trim();
  return label && label.length > 0 ? label : undefined;
}

/**
 * Redacts explicit secrets via `redactSecret` and also masks common inline
 * credential patterns (`Bearer ...`, `XENOCI_TOKEN=...`, `--token ...`).
 */
export function sanitizeXenoCiOutput(
  text: string,
  secrets: readonly string[],
): string {
  if (!text) return text;
  let result = text;
  for (const secret of secrets) {
    if (secret && secret.length > 0) {
      result = redactSecret(result, secret);
    }
  }
  // Mask inline Bearer tokens
  result = result.replace(/(Bearer\s+)[^\s'",;]+/gi, '$1[REDACTED]');
  // Mask inline KEY=VALUE for well-known token/secret env vars
  result = result.replace(
    /\b((?:XENOCI|OPENPEACH_WORKER|OPENPEACH_DAEMON|GITHUB|GH)_[A-Z0-9_]*(?:TOKEN|SECRET|KEY)\s*=\s*)([^\s'",;]+)/gi,
    '$1[REDACTED]',
  );
  // Mask --token <value> or --token=<value>
  result = result.replace(/(--token(?:\s+|=))([^\s'",;]+)/gi, '$1[REDACTED]');
  return result;
}

function collectSecrets(
  explicitSecrets?: readonly string[],
  env?: Record<string, string | undefined>,
): string[] {
  const collected = new Set<string>();
  if (explicitSecrets) {
    for (const s of explicitSecrets) {
      if (s && s.length > 0) collected.add(s);
    }
  }

  for (const key of SENSITIVE_ENV_KEYS) {
    const fromOpt = env?.[key];
    if (fromOpt && fromOpt.length > 0) collected.add(fromOpt);
    const fromProc = process.env[key];
    if (fromProc && fromProc.length > 0) collected.add(fromProc);
  }

  if (env) {
    for (const [key, val] of Object.entries(env)) {
      if (val && val.length > 0 && /token|secret|key|password|auth/i.test(key)) {
        collected.add(val);
      }
    }
  }

  return Array.from(collected);
}

// ---------------------------------------------------------------------------
// XenoCiVerifyBackend
// ---------------------------------------------------------------------------

export interface XenoCiVerifyBackendOptions extends XenoCiBackendOptions {
  runner?: CommandRunner;
  redactSecrets?: readonly string[];
  runTests?: boolean;
  captureScreenshot?: boolean;
}

interface ResolvedBoxInvocation {
  cmd: string;
  prefixArgs: string[];
}

export class XenoCiVerifyBackend implements NativeVerifyBackend {
  readonly platform = 'ios' as const;

  private readonly boxBin: string;
  private readonly allowNpx: boolean;
  private readonly deviceBuild: boolean;
  private readonly shipToTestFlight: boolean;
  private readonly timeoutMs: number;
  private readonly env?: Record<string, string | undefined>;
  private readonly runner: CommandRunner;
  private readonly explicitSecrets?: readonly string[];
  private readonly runTests: boolean;
  private readonly captureScreenshot: boolean;
  private resolvedInvocation: ResolvedBoxInvocation | null = null;

  constructor(opts: XenoCiVerifyBackendOptions = {}) {
    this.boxBin = opts.boxBin ?? 'box';
    this.allowNpx = opts.allowNpx ?? false;
    this.deviceBuild = opts.deviceBuild ?? false;
    this.shipToTestFlight = opts.shipToTestFlight ?? false;
    this.timeoutMs = opts.timeoutMs ?? DEFAULT_XENOCI_TIMEOUT_MS;
    this.env = opts.env;
    this.runner = opts.runner ?? defaultCommandRunner;
    this.explicitSecrets = opts.redactSecrets;
    this.runTests = opts.runTests ?? false;
    this.captureScreenshot = opts.captureScreenshot ?? true;
  }

  private redact(text: string): string {
    return sanitizeXenoCiOutput(text, collectSecrets(this.explicitSecrets, this.env));
  }

  private async resolveBoxInvocation(
    signal?: AbortSignal,
  ): Promise<ResolvedBoxInvocation | null> {
    if (this.resolvedInvocation) {
      return this.resolvedInvocation;
    }

    const directRes = await this.runner.run(this.boxBin, ['--version'], {
      timeoutMs: DEFAULT_XENOCI_VERSION_TIMEOUT_MS,
      env: this.env,
      signal,
    });

    if (directRes.exitCode === 0 && !directRes.timedOut && !directRes.aborted) {
      this.resolvedInvocation = { cmd: this.boxBin, prefixArgs: [] };
      return this.resolvedInvocation;
    }

    if (this.allowNpx && !signal?.aborted) {
      const npxRes = await this.runner.run(
        'npx',
        ['-y', '@xenoci/box', '--version'],
        {
          timeoutMs: DEFAULT_XENOCI_VERSION_TIMEOUT_MS,
          env: this.env,
          signal,
        },
      );
      if (npxRes.exitCode === 0 && !npxRes.timedOut && !npxRes.aborted) {
        this.resolvedInvocation = {
          cmd: 'npx',
          prefixArgs: ['-y', '@xenoci/box'],
        };
        return this.resolvedInvocation;
      }
    }

    return null;
  }

  async isAvailable(): Promise<{ ok: boolean; reason?: string }> {
    const invocation = await this.resolveBoxInvocation();
    if (!invocation) {
      return {
        ok: false,
        reason: XENOCI_UNAVAILABLE_REASON,
      };
    }
    return { ok: true };
  }

  async verify(
    req: NativeVerifyRequest,
    onProgress?: (evt: NativeVerifyProgressEvent) => void,
  ): Promise<NativeVerifyReport> {
    const totalStartMs = Date.now();
    const effectiveTimeoutMs = req.timeoutMs ?? this.timeoutMs;
    const deadlineMs = totalStartMs + effectiveTimeoutMs;
    const runWithinBudget = (
      cmd: string,
      args: string[],
      opts: CommandRunOptions,
      stepCapMs = Number.POSITIVE_INFINITY,
    ): Promise<CommandRunResult> => {
      if (!(effectiveTimeoutMs > 0)) {
        return this.runner.run(cmd, args, { ...opts, timeoutMs: effectiveTimeoutMs });
      }
      const remainingMs = Math.min(stepCapMs, deadlineMs - Date.now());
      if (remainingMs <= 0) {
        return Promise.resolve({
          exitCode: -1,
          stdout: '',
          stderr: '',
          timedOut: true,
          aborted: false,
          durationMs: 0,
        });
      }
      return this.runner.run(cmd, args, { ...opts, timeoutMs: remainingMs });
    };
    const emit = (evt: NativeVerifyProgressEvent): void => {
      onProgress?.({
        ...evt,
        message: this.redact(evt.message),
      });
    };

    const throwIfAborted = (phase: NativeVerifyPhase): void => {
      if (req.signal?.aborted) {
        emit({
          type: 'error',
          phase,
          message: `XenoCI native verification aborted during ${phase}`,
          timestampMs: Date.now(),
        });
        throw new XenoCiAbortError(
          `XenoCI native verification aborted during ${phase}`,
        );
      }
    };

    throwIfAborted('upload');
    mkdirSync(req.outDir, { recursive: true });

    const invocation = await this.resolveBoxInvocation(req.signal);
    throwIfAborted('upload');

    if (!invocation) {
      emit({
        type: 'error',
        phase: 'upload',
        message: XENOCI_UNAVAILABLE_REASON,
        timestampMs: Date.now(),
      });
      const failedReport = this.buildReport({
        req,
        passed: false,
        buildSuccess: false,
        buildDurationMs: 0,
        buildCommand: `${this.boxBin} build --platform ios`,
        stderrSnippet: XENOCI_UNAVAILABLE_REASON,
        launched: false,
        errorCount: 1,
        logExcerpt: [XENOCI_UNAVAILABLE_REASON],
        artifacts: {},
        totalDurationMs: Math.max(0, Date.now() - totalStartMs),
      });
      return failedReport;
    }

    // Phase 1: upload
    emit({
      type: 'phase',
      phase: 'upload',
      message: `Uploading project workspace to XenoCI (Mac mini M4)`,
      timestampMs: Date.now(),
    });

    throwIfAborted('build');

    // Phase 2: build (or ship to TestFlight)
    const effectiveShip = req.shipToTestFlight ?? this.shipToTestFlight;
    const effectiveDeviceBuild = effectiveShip ? true : (req.deviceBuild ?? this.deviceBuild);

    const buildArgs = effectiveShip
      ? [...invocation.prefixArgs, 'ship', '--platform', 'ios']
      : [...invocation.prefixArgs, 'build', '--platform', 'ios'];
    if (!effectiveShip && effectiveDeviceBuild) {
      buildArgs.push('--device-build');
    }
    if (req.scheme) {
      buildArgs.push('--scheme', req.scheme);
    }
    if (!effectiveShip && req.device) {
      buildArgs.push('--device', req.device);
    }

    const buildCommandDisplay = this.redact(
      `${invocation.cmd} ${buildArgs.join(' ')}`,
    );

    emit({
      type: 'phase',
      phase: 'build',
      message: effectiveShip
        ? 'Archiving, signing, and uploading iOS build to TestFlight via XenoCI'
        : effectiveDeviceBuild
          ? 'Running XenoCI iOS device build'
          : 'Running XenoCI iOS simulator build',
      timestampMs: Date.now(),
    });

    const streamedLines: string[] = [];
    const perReqSecrets: string[] = [];
    if (req.appleSigning?.privateKeyPem) {
      perReqSecrets.push(req.appleSigning.privateKeyPem);
      for (const pemLine of req.appleSigning.privateKeyPem.split(/\r?\n/)) {
        const trimmed = pemLine.trim();
        if (trimmed.length >= 8 && !trimmed.startsWith('-----')) {
          perReqSecrets.push(trimmed);
        }
      }
    }
    const redactLine = (text: string): string => {
      let out = this.redact(text);
      for (const secret of perReqSecrets) {
        out = redactSecret(out, secret);
      }
      return out;
    };
    const pushLogLine = (phase: NativeVerifyPhase, line: string): void => {
      const sanitized = redactLine(line);
      if (sanitized.length === 0) return;
      if (streamedLines.length < MAX_LOG_EXCERPT_LINES) {
        streamedLines.push(sanitized);
      }
      emit({
        type: 'log',
        phase,
        message: sanitized,
        timestampMs: Date.now(),
      });
    };

    // Materialize ephemeral 0o600 Apple .p8 key only for this invocation and always wipe in finally
    let ephemeralSigningDir: string | null = null;
    const runEnv: Record<string, string | undefined> = { ...(this.env ?? {}) };
    if (effectiveShip && req.appleSigning) {
      ephemeralSigningDir = mkdtempSync(path.join(os.tmpdir(), 'openpeach-asc-key-'));
      const keyFilePath = path.join(ephemeralSigningDir, `AuthKey_${req.appleSigning.keyId}.p8`);
      writeFileSync(keyFilePath, req.appleSigning.privateKeyPem, { encoding: 'utf8', mode: 0o600 });
      runEnv.APP_STORE_CONNECT_ISSUER_ID = req.appleSigning.issuerId;
      runEnv.APP_STORE_CONNECT_KEY_ID = req.appleSigning.keyId;
      runEnv.APP_STORE_CONNECT_PRIVATE_KEY_PATH = keyFilePath;
      if (req.appleSigning.teamId) {
        runEnv.APPLE_TEAM_ID = req.appleSigning.teamId;
      }
    }

    let buildRes: CommandRunResult;
    try {
      buildRes = await runWithinBudget(invocation.cmd, buildArgs, {
        cwd: req.projectDir,
        env: runEnv,
        signal: req.signal,
        onStdoutLine: (line) => pushLogLine('build', line),
        onStderrLine: (line) => pushLogLine('build', line),
      });
    } finally {
      if (ephemeralSigningDir) {
        rmSync(ephemeralSigningDir, { recursive: true, force: true });
      }
    }

    if (buildRes.aborted || req.signal?.aborted) {
      emit({
        type: 'error',
        phase: 'build',
        message: 'XenoCI native build aborted',
        timestampMs: Date.now(),
      });
      throw new XenoCiAbortError('XenoCI native verification aborted during build');
    }

    const redactedBuildStdout = this.redact(buildRes.stdout);
    const redactedBuildStderr = this.redact(buildRes.stderr);
    const combinedBuildOutput = [redactedBuildStdout, redactedBuildStderr]
      .filter(Boolean)
      .join('\n');

    const compileErrors = parseCompileErrors(combinedBuildOutput);
    const jobId = parseJobId(combinedBuildOutput);
    const machine = parseMachineLabel(combinedBuildOutput);

    // Populate log excerpt from build output if the mock runner didn't use line callbacks
    if (streamedLines.length === 0 && combinedBuildOutput.length > 0) {
      for (const line of combinedBuildOutput.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (trimmed.length > 0 && streamedLines.length < MAX_LOG_EXCERPT_LINES) {
          streamedLines.push(trimmed);
        }
      }
    }

    if (buildRes.exitCode !== 0 || buildRes.timedOut) {
      const stderrSnippet = buildRes.timedOut
        ? `XenoCI build timed out after ${effectiveTimeoutMs}ms`
        : compileErrors.length > 0
          ? compileErrors.map((e) => e.raw).join('\n')
          : (redactedBuildStderr || redactedBuildStdout || `XenoCI build failed with exit code ${buildRes.exitCode}`)
              .trim()
              .slice(0, 1024);

      emit({
        type: 'error',
        phase: 'build',
        message: stderrSnippet,
        timestampMs: Date.now(),
      });

      const failedReport = this.buildReport({
        req,
        passed: false,
        buildSuccess: false,
        buildDurationMs: buildRes.durationMs,
        buildCommand: buildCommandDisplay,
        stderrSnippet,
        launched: false,
        errorCount: Math.max(1, compileErrors.length),
        logExcerpt: streamedLines.slice(-MAX_LOG_EXCERPT_LINES),
        artifacts: {},
        totalDurationMs: Math.max(0, Date.now() - totalStartMs),
        jobId,
        machine,
      });

      this.writeReportArtifact(req.outDir, failedReport);
      return failedReport;
    }

    throwIfAborted('launch');

    // Phase 3: launch (optional box test + box screenshot, or collect device-build.zip)
    emit({
      type: 'phase',
      phase: 'launch',
      message: effectiveShip
        ? 'Finalizing TestFlight upload on XenoCI'
        : effectiveDeviceBuild
          ? 'Finalizing iOS device build output'
          : 'Launching app and capturing artifacts on XenoCI simulator',
      timestampMs: Date.now(),
    });

    const artifacts: Record<string, string> = {};
    if (effectiveDeviceBuild && !effectiveShip) {
      const deviceZipSrc = findDeviceBuildArchive(req.projectDir, jobId);
      if (deviceZipSrc) {
        const deviceZipDst = path.join(req.outDir, 'device-build.zip');
        copyFileSync(deviceZipSrc, deviceZipDst);
        artifacts['device-build.zip'] = deviceZipDst;
        emit({
          type: 'artifact',
          phase: 'launch',
          artifactName: 'device-build.zip',
          message: `Collected iOS device build archive: ${deviceZipDst}`,
          timestampMs: Date.now(),
        });
      }
    }
    let testFailed = false;
    let testFailureSnippet: string | undefined;

    if (this.runTests) {
      const testArgs = [...invocation.prefixArgs, 'test', '--platform', 'ios'];
      if (req.scheme) {
        testArgs.push('--scheme', req.scheme);
      }
      const testRes = await runWithinBudget(invocation.cmd, testArgs, {
        cwd: req.projectDir,
        env: this.env,
        signal: req.signal,
        onStdoutLine: (line) => pushLogLine('launch', line),
        onStderrLine: (line) => pushLogLine('launch', line),
      });

      if (testRes.aborted || req.signal?.aborted) {
        emit({
          type: 'error',
          phase: 'launch',
          message: 'XenoCI test run aborted',
          timestampMs: Date.now(),
        });
        throw new XenoCiAbortError('XenoCI native verification aborted during launch');
      }

      if (testRes.exitCode !== 0 || testRes.timedOut) {
        testFailed = true;
        const redactedTestOut = this.redact(
          [testRes.stderr, testRes.stdout].filter(Boolean).join('\n'),
        ).trim();
        testFailureSnippet = testRes.timedOut
          ? `XenoCI test timed out after ${effectiveTimeoutMs}ms`
          : redactedTestOut.slice(0, 1024) ||
            `XenoCI test failed with exit code ${testRes.exitCode}`;
        emit({
          type: 'error',
          phase: 'launch',
          message: testFailureSnippet,
          timestampMs: Date.now(),
        });
      }
    }

    if (this.captureScreenshot && !effectiveDeviceBuild && !testFailed) {
      throwIfAborted('launch');
      const screenshotPath = path.join(req.outDir, 'screenshot.png');
      const screenshotArgs = [
        ...invocation.prefixArgs,
        'screenshot',
        '--platform',
        'ios',
        screenshotPath,
      ];

      const screenshotRes = await runWithinBudget(
        invocation.cmd,
        screenshotArgs,
        {
          cwd: req.projectDir,
          env: this.env,
          signal: req.signal,
          onStdoutLine: (line) => pushLogLine('launch', line),
          onStderrLine: (line) => pushLogLine('launch', line),
        },
        DEFAULT_XENOCI_SCREENSHOT_TIMEOUT_MS,
      );

      if (screenshotRes.aborted || req.signal?.aborted) {
        emit({
          type: 'error',
          phase: 'launch',
          message: 'XenoCI screenshot capture aborted',
          timestampMs: Date.now(),
        });
        throw new XenoCiAbortError(
          'XenoCI native verification aborted during screenshot capture',
        );
      }

      if (screenshotRes.exitCode === 0 && !screenshotRes.timedOut) {
        artifacts['screenshot.png'] = screenshotPath;
        emit({
          type: 'artifact',
          phase: 'launch',
          artifactName: 'screenshot.png',
          message: `Captured screenshot: ${screenshotPath}`,
          timestampMs: Date.now(),
        });
      }
    }

    throwIfAborted('grade');

    // Phase 4: grade
    emit({
      type: 'phase',
      phase: 'grade',
      message: 'Grading XenoCI native verification results',
      timestampMs: Date.now(),
    });

    let budgetPassed = true;
    let performanceSection: NativeVerifyReport['performance'];
    if (req.budgets) {
      const metrics = {
        coldLaunchMs: null,
        peakMemoryMb: null,
        avgFps: null,
        hitchRatioPercent: null,
        cpuPeakPercent: null,
      };
      const budget = evaluatePerformanceBudgets(
        metrics,
        req.budgets,
        buildRes.durationMs,
      );
      budgetPassed = budget.passed;
      performanceSection = { metrics, budget };
    }

    const passed = !testFailed && budgetPassed;
    const report = this.buildReport({
      req,
      passed,
      buildSuccess: true,
      buildDurationMs: buildRes.durationMs,
      buildCommand: buildCommandDisplay,
      stderrSnippet: testFailureSnippet,
      launched: !effectiveDeviceBuild,
      errorCount: testFailed ? 1 : 0,
      logExcerpt: streamedLines.slice(-MAX_LOG_EXCERPT_LINES),
      artifacts,
      performance: performanceSection,
      totalDurationMs: Math.max(0, Date.now() - totalStartMs),
      jobId,
      machine,
    });

    this.writeReportArtifact(req.outDir, report);

    emit({
      type: 'complete',
      phase: 'grade',
      message: passed
        ? 'XenoCI native iOS verification passed'
        : 'XenoCI native iOS verification failed',
      timestampMs: Date.now(),
      report,
    });

    return report;
  }

  private buildReport(params: {
    req: NativeVerifyRequest;
    passed: boolean;
    buildSuccess: boolean;
    buildDurationMs: number;
    buildCommand: string;
    stderrSnippet?: string;
    launched: boolean;
    errorCount: number;
    logExcerpt: string[];
    artifacts: Record<string, string>;
    performance?: NativeVerifyReport['performance'];
    totalDurationMs: number;
    jobId?: string;
    machine?: string;
  }): NativeVerifyReport {
    const provider: NativeVerifyProviderInfo = {
      name: 'xenoci',
      sponsor: XENOCI_PROVIDER_INFO.sponsor,
      creditsUrl: XENOCI_PROVIDER_INFO.creditsUrl,
      ...(params.machine ? { machine: params.machine } : {}),
    };

    return {
      schemaVersion: 1,
      passed: params.passed,
      platform: 'ios',
      executionMode: 'xenoci',
      provider,
      device: {
        name:
          params.req.device ??
          (params.req.shipToTestFlight || this.shipToTestFlight
            ? 'iOS TestFlight'
            : params.req.deviceBuild || this.deviceBuild
              ? 'iOS Device Build'
              : 'XenoCI iOS Simulator'),
        udid: params.jobId ?? 'xenoci-remote',
        runtime: 'iOS (XenoCI)',
      },
      build: {
        success: params.buildSuccess,
        durationMs: params.buildDurationMs,
        cacheHit: false,
        appBundlePath: null,
        bundleId: null,
        derivedDataPath: 'xenoci-cloud',
        scheme: params.req.scheme ?? 'default',
        command: params.buildCommand,
        ...(params.stderrSnippet
          ? { stderrSnippet: this.redact(params.stderrSnippet) }
          : {}),
      },
      launch: {
        launched: params.launched,
        pid: null,
        coldLaunchMs: null,
      },
      logs: {
        crashCount: 0,
        errorCount: params.errorCount,
        crashes: [],
        logExcerpt: params.logExcerpt.map((line) => this.redact(line)),
      },
      ...(params.performance ? { performance: params.performance } : {}),
      artifacts: { ...params.artifacts },
      totalDurationMs: params.totalDurationMs,
      timestamp: new Date().toISOString(),
    };
  }

  private writeReportArtifact(outDir: string, report: NativeVerifyReport): void {
    const reportPath = path.join(outDir, 'native-verify-report.json');
    report.artifacts['native-verify-report.json'] = reportPath;
    writeFileSync(reportPath, JSON.stringify(report, null, 2), 'utf8');
  }
}
