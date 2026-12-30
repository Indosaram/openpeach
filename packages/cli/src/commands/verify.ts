/**
 * @openpeach/cli — On-Demand Native Simulator Verification (`openpeach verify --native`)
 *
 * Runs real native iOS builds (`xcodebuild`), warm simulator launch (`xcrun simctl`),
 * optional `.oprec` native replay, OS event injection, screenshot pixel-diff grading,
 * and `xcrun xctrace` performance budget verification — either locally on macOS or
 * delegated to a BYO Remote Mac worker (`--remote <url> --token <secret>`).
 *
 * Exit codes:
 *   0 — verification passed (or `--help`)
 *   1 — verification failed (build error, crash, visual regression, budget violation, or runtime error)
 *   2 — usage, configuration, or unavailable backend error
 */

import fs from 'node:fs';
import path from 'node:path';
import type {
  NativeBackendProvider,
  NativeOsEventSpec,
  NativePlatform,
  NativeVerifyBackend,
  NativeVerifyProgressEvent,
  NativeVerifyReport,
  NativeVerifyRequest,
  PerformanceBudgets,
  XenoCiBackendOptions,
} from '../../../qa/src/native-verify-types.ts';
import {
  NativeRouterUnavailableError,
  resolveNativeVerifyBackend,
  type ResolveNativeBackendOptions,
} from '../../../qa/src/native-router.ts';
import { formatNativeVerifyMarkdown, redactSecret } from '../../../qa/src/pr-comment.ts';
import { RemoteMacClientError } from '../../../qa/src/remote-mac-client.ts';

const DEFAULT_XCTRACE_TEMPLATE = 'Time Profiler';

const VALID_NATIVE_BACKENDS: readonly NativeBackendProvider[] = [
  'auto',
  'local',
  'remote',
  'xenoci',
];

export const VERIFY_USAGE = `Usage:
  openpeach verify [project-dir] --native [options]

Options:
  --native                         Required: run verification on a real native simulator
  --backend <auto|local|remote|xenoci>
                                   Native execution backend (default: auto, or OPENPEACH_NATIVE_BACKEND)
  --platform <ios>                 Target native platform (default: ios)
  --device <name|udid>             Target simulator name or UDID
  --scheme <name>                  Xcode scheme name (auto-detected if omitted)
  --device-build                   Build for physical iOS device via XenoCI (default: simulator build)
  --allow-npx                      Allow \`npx -y @xenoci/box\` fallback when \`box\` is not installed (default: false)
  --remote <url>                   BYO Remote Mac worker URL (or OPENPEACH_REMOTE_URL)
  --token <secret>                 Remote worker Bearer token (or OPENPEACH_WORKER_TOKEN)
  --profile [template]             Enable xctrace profiling (default template: "${DEFAULT_XCTRACE_TEMPLATE}")
  --xctrace-template <name>        Instruments template name (implies --profile)
  --profile-duration <sec>         Profiling capture duration in seconds
  --replay <file.oprec>            Replay an .oprec session on the native simulator (alias: --oprec)
  --replay-speed <num>             Replay speed multiplier (default: 1.0)
  --os-event <spec>                Inject OS event (repeatable; JSON or shorthand e.g. openurl:myapp://home)
  --baseline <dir>                 Baseline PNG directory for visual oracle grading (alias: --baseline-dir)
  --out <dir>                      Output directory for report & artifacts (default: <project-dir>/.openpeach-verify)
  --budget-cold-launch-ms <n>      Max cold launch time in ms (alias: --max-launch-ms)
  --budget-memory-mb <n>           Max peak memory in MB (alias: --max-memory-mb)
  --budget-min-fps <n>             Minimum average FPS (alias: --min-fps)
  --budget-max-hitch-pct <n>       Max animation hitch ratio % (alias: --max-hitch-ratio)
  --budget-max-build-ms <n>        Max native build duration in ms (alias: --max-build-ms)
  --pr-comment <path>              Write PR comment Markdown summary to <path> (alias: --markdown-out)
  --timeout-ms <n>                 Overall verification timeout in milliseconds
  --json                           Print machine-readable JSON report to stdout (quiet progress)
  -h, --help                       Show this help message`;

export class VerifyCommandError extends Error {
  readonly exitCode: number;

  constructor(message: string, exitCode = 2) {
    super(message);
    this.name = 'VerifyCommandError';
    this.exitCode = exitCode;
  }
}

export interface ParsedVerifyArgs {
  help: boolean;
  native: boolean;
  backend: NativeBackendProvider;
  deviceBuild: boolean;
  allowNpx: boolean;
  projectDir: string;
  platform: NativePlatform;
  device?: string;
  scheme?: string;
  remoteUrl?: string;
  token?: string;
  profile: boolean;
  xctraceTemplate?: string;
  profileDurationSec?: number;
  oprecPath?: string;
  replaySpeed?: number;
  osEvents: NativeOsEventSpec[];
  baselineDir?: string;
  outDir: string;
  budgets?: PerformanceBudgets;
  json: boolean;
  prCommentPath?: string;
  timeoutMs?: number;
}

export interface VerifyCommandDeps {
  env?: Record<string, string | undefined>;
  cwd?: string;
  platform?: NodeJS.Platform;
  stdout?: (line: string) => void;
  stderr?: (line: string) => void;
  createLocalBackend?: (opts: { platform: NativePlatform }) => NativeVerifyBackend;
  createRemoteBackend?: (opts: { remoteUrl: string; token: string }) => NativeVerifyBackend;
  createXenoCiBackend?: (opts: XenoCiBackendOptions) => NativeVerifyBackend;
  backends?: ResolveNativeBackendOptions['backends'];
  resolveBackend?: typeof resolveNativeVerifyBackend;
}

const KNOWN_XCTRACE_TEMPLATES = new Set([
  'Time Profiler',
  'Allocations',
  'Animation Hitches',
  'App Launch',
  'Leaks',
  'System Trace',
  'Core Animation',
]);

function sanitizeOutput(text: string, secrets?: string | readonly string[]): string {
  let sanitized = text;
  const list =
    typeof secrets === 'string'
      ? secrets
        ? [secrets]
        : []
      : secrets
        ? Array.from(new Set(secrets.filter((s) => typeof s === 'string' && s.length > 0))).sort(
            (a, b) => b.length - a.length,
          )
        : [];
  for (const secret of list) {
    sanitized = redactSecret(sanitized, secret);
  }
  sanitized = sanitized
    .replace(/(Bearer\s+)[^\s"'`]+/gi, '$1[REDACTED]')
    .replace(/(--token(?:=|\s+))[^\s"'`]+/gi, '$1[REDACTED]')
    .replace(/(OPENPEACH_WORKER_TOKEN=)[^\s"'`]+/g, '$1[REDACTED]')
    .replace(/(XENOCI_TOKEN=)[^\s"'`]+/g, '$1[REDACTED]')
    .replace(/(XENOCI_API_KEY=)[^\s"'`]+/g, '$1[REDACTED]');
  return sanitized;
}

function isRemoteAuthError(err: unknown): boolean {
  if (err instanceof RemoteMacClientError) {
    return (
      err.code === 'AUTH_FAILED' ||
      err.statusCode === 401 ||
      err.statusCode === 403
    );
  }
  if (typeof err === 'object' && err !== null) {
    const rec = err as { code?: unknown; statusCode?: unknown; status?: unknown };
    if (rec.code === 'AUTH_FAILED') return true;
    if (rec.statusCode === 401 || rec.statusCode === 403) return true;
    if (rec.status === 401 || rec.status === 403) return true;
  }
  return false;
}

function parsePositiveNumber(flagName: string, raw: string): number {
  const num = Number(raw);
  if (!Number.isFinite(num) || num <= 0) {
    throw new VerifyCommandError(`Invalid ${flagName} value: "${raw}" (expected positive number)`, 2);
  }
  return num;
}

function parseNonNegativeNumber(flagName: string, raw: string): number {
  const num = Number(raw);
  if (!Number.isFinite(num) || num < 0) {
    throw new VerifyCommandError(`Invalid ${flagName} value: "${raw}" (expected non-negative number)`, 2);
  }
  return num;
}

/**
 * Parses a single `--os-event` value into a validated `NativeOsEventSpec`.
 * Accepts either JSON (e.g. `{"kind":"openurl","url":"myapp://home"}`) or
 * compact shorthand (`openurl:<url>`, `location:<lat>,<lon>`,
 * `privacy:<grant|revoke>:<service>`, `push:<json>`).
 */
export function parseOsEventSpec(raw: string): NativeOsEventSpec {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new VerifyCommandError('Empty --os-event value', 2);
  }

  if (trimmed.startsWith('{')) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch (err) {
      throw new VerifyCommandError(
        `Invalid --os-event JSON: ${err instanceof Error ? err.message : String(err)}`,
        2,
      );
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      throw new VerifyCommandError('Invalid --os-event JSON: expected an object', 2);
    }
    const obj = parsed as Record<string, unknown>;
    switch (obj.kind) {
      case 'openurl':
        if (typeof obj.url !== 'string' || obj.url.trim().length === 0) {
          throw new VerifyCommandError('Invalid --os-event openurl: missing string "url"', 2);
        }
        return { kind: 'openurl', url: obj.url };
      case 'location':
        if (
          typeof obj.lat !== 'number' ||
          !Number.isFinite(obj.lat) ||
          typeof obj.lon !== 'number' ||
          !Number.isFinite(obj.lon)
        ) {
          throw new VerifyCommandError(
            'Invalid --os-event location: expected finite numeric "lat" and "lon"',
            2,
          );
        }
        return { kind: 'location', lat: obj.lat, lon: obj.lon };
      case 'privacy':
        if (
          (obj.action !== 'grant' && obj.action !== 'revoke') ||
          typeof obj.service !== 'string' ||
          obj.service.trim().length === 0
        ) {
          throw new VerifyCommandError(
            'Invalid --os-event privacy: expected action "grant"|"revoke" and non-empty string "service"',
            2,
          );
        }
        return { kind: 'privacy', action: obj.action, service: obj.service };
      case 'push':
        if (typeof obj.payload !== 'object' || obj.payload === null || Array.isArray(obj.payload)) {
          throw new VerifyCommandError('Invalid --os-event push: expected object "payload"', 2);
        }
        return { kind: 'push', payload: obj.payload as Record<string, unknown> };
      default:
        throw new VerifyCommandError(
          `Unsupported --os-event kind "${String(obj.kind)}". Expected openurl, location, privacy, or push.`,
          2,
        );
    }
  }

  const colonIdx = trimmed.indexOf(':');
  if (colonIdx <= 0) {
    throw new VerifyCommandError(
      `Invalid --os-event "${trimmed}". Expected JSON or shorthand (openurl:<url>, location:<lat>,<lon>, privacy:<grant|revoke>:<service>, push:<json>).`,
      2,
    );
  }

  const kind = trimmed.slice(0, colonIdx).toLowerCase();
  const rest = trimmed.slice(colonIdx + 1).trim();

  if (kind === 'openurl') {
    if (!rest) {
      throw new VerifyCommandError('Invalid --os-event openurl: missing URL', 2);
    }
    return { kind: 'openurl', url: rest };
  }

  if (kind === 'location') {
    const parts = rest.split(',').map((p) => p.trim());
    if (parts.length !== 2) {
      throw new VerifyCommandError('Invalid --os-event location: expected location:<lat>,<lon>', 2);
    }
    const lat = Number(parts[0]);
    const lon = Number(parts[1]);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
      throw new VerifyCommandError('Invalid --os-event location: lat and lon must be finite numbers', 2);
    }
    return { kind: 'location', lat, lon };
  }

  if (kind === 'privacy') {
    const parts = rest.split(':').map((p) => p.trim());
    const action = parts[0];
    const service = parts[1];
    if (parts.length !== 2 || (action !== 'grant' && action !== 'revoke') || !service) {
      throw new VerifyCommandError(
        'Invalid --os-event privacy: expected privacy:<grant|revoke>:<service>',
        2,
      );
    }
    return { kind: 'privacy', action, service };
  }

  if (kind === 'push') {
    try {
      const payload = JSON.parse(rest);
      if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
        throw new Error('payload must be a JSON object');
      }
      return { kind: 'push', payload: payload as Record<string, unknown> };
    } catch (err) {
      throw new VerifyCommandError(
        `Invalid --os-event push payload: ${err instanceof Error ? err.message : String(err)}`,
        2,
      );
    }
  }

  throw new VerifyCommandError(
    `Unsupported --os-event kind "${kind}". Expected openurl, location, privacy, or push.`,
    2,
  );
}

function parseBackendProvider(raw: string, sourceLabel: string): NativeBackendProvider {
  const normalized = raw.trim().toLowerCase();
  if ((VALID_NATIVE_BACKENDS as readonly string[]).includes(normalized)) {
    return normalized as NativeBackendProvider;
  }
  throw new VerifyCommandError(
    `Invalid ${sourceLabel} "${raw}". Expected one of: ${VALID_NATIVE_BACKENDS.join(', ')}.\n\n${VERIFY_USAGE}`,
    2,
  );
}

/**
 * Parses `openpeach verify` CLI arguments.
 */
export function parseVerifyArgs(
  cliArgs: string[],
  env: Record<string, string | undefined> = process.env,
  cwd: string = process.cwd(),
): ParsedVerifyArgs {
  let help = false;
  let native = false;
  let backendArg: NativeBackendProvider | undefined;
  let deviceBuild = false;
  let allowNpx = false;
  let positionalProjectDir: string | undefined;
  let platform: NativePlatform = 'ios';
  let device: string | undefined;
  let scheme: string | undefined;
  let remoteUrl: string | undefined;
  let token: string | undefined;
  let profile = false;
  let xctraceTemplate: string | undefined;
  let profileDurationSec: number | undefined;
  let oprecPath: string | undefined;
  let replaySpeed: number | undefined;
  const osEvents: NativeOsEventSpec[] = [];
  let baselineDir: string | undefined;
  let outDirArg: string | undefined;
  const budgets: PerformanceBudgets = {};
  let hasBudget = false;
  let json = false;
  let prCommentPath: string | undefined;
  let timeoutMs: number | undefined;

  const valueFlags = new Set([
    '--backend',
    '--platform',
    '--device',
    '--scheme',
    '--remote',
    '--token',
    '--xctrace-template',
    '--profile-duration',
    '--replay',
    '--oprec',
    '--replay-speed',
    '--os-event',
    '--baseline',
    '--baseline-dir',
    '--out',
    '--budget-cold-launch-ms',
    '--max-launch-ms',
    '--budget-memory-mb',
    '--max-memory-mb',
    '--budget-min-fps',
    '--min-fps',
    '--budget-max-hitch-pct',
    '--max-hitch-ratio',
    '--budget-max-build-ms',
    '--max-build-ms',
    '--pr-comment',
    '--markdown-out',
    '--timeout-ms',
  ]);

  const applyValueFlag = (flag: string, value: string): void => {
    switch (flag) {
      case '--backend':
        backendArg = parseBackendProvider(value, '--backend');
        break;
      case '--platform': {
        const lower = value.trim().toLowerCase();
        if (lower === 'ios') {
          platform = 'ios';
        } else if (lower === 'android') {
          throw new VerifyCommandError(
            'Platform "android" is not yet supported for native verification. Currently supported: --platform ios.',
            2,
          );
        } else {
          throw new VerifyCommandError(
            `Unsupported --platform "${value}". Currently supported: ios.`,
            2,
          );
        }
        break;
      }
      case '--device':
        device = value;
        break;
      case '--scheme':
        scheme = value;
        break;
      case '--remote':
        remoteUrl = value.trim();
        break;
      case '--token':
        token = value.trim();
        break;
      case '--xctrace-template':
        profile = true;
        xctraceTemplate = value.trim();
        break;
      case '--profile-duration':
        profile = true;
        profileDurationSec = parsePositiveNumber(flag, value);
        break;
      case '--replay':
      case '--oprec':
        oprecPath = path.resolve(cwd, value);
        break;
      case '--replay-speed':
        replaySpeed = parsePositiveNumber(flag, value);
        break;
      case '--os-event':
        osEvents.push(parseOsEventSpec(value));
        break;
      case '--baseline':
      case '--baseline-dir':
        baselineDir = path.resolve(cwd, value);
        break;
      case '--out':
        outDirArg = value;
        break;
      case '--budget-cold-launch-ms':
      case '--max-launch-ms':
        budgets.maxColdLaunchMs = parsePositiveNumber(flag, value);
        hasBudget = true;
        break;
      case '--budget-memory-mb':
      case '--max-memory-mb':
        budgets.maxPeakMemoryMb = parsePositiveNumber(flag, value);
        hasBudget = true;
        break;
      case '--budget-min-fps':
      case '--min-fps':
        budgets.minAvgFps = parsePositiveNumber(flag, value);
        hasBudget = true;
        break;
      case '--budget-max-hitch-pct':
      case '--max-hitch-ratio':
        budgets.maxHitchRatioPercent = parseNonNegativeNumber(flag, value);
        hasBudget = true;
        break;
      case '--budget-max-build-ms':
      case '--max-build-ms':
        budgets.maxBuildMs = parsePositiveNumber(flag, value);
        hasBudget = true;
        break;
      case '--pr-comment':
      case '--markdown-out':
        prCommentPath = path.resolve(cwd, value);
        break;
      case '--timeout-ms':
        timeoutMs = Math.trunc(parsePositiveNumber(flag, value));
        break;
    }
  };

  for (let i = 0; i < cliArgs.length; i++) {
    const arg = cliArgs[i]!;
    if (arg === '-h' || arg === '--help') {
      help = true;
      continue;
    }
    if (arg === '--native') {
      native = true;
      continue;
    }
    if (arg === '--device-build') {
      deviceBuild = true;
      continue;
    }
    if (arg === '--allow-npx') {
      allowNpx = true;
      continue;
    }
    if (arg === '--json') {
      json = true;
      continue;
    }
    if (arg === '--profile') {
      profile = true;
      const next = cliArgs[i + 1];
      if (
        next &&
        !next.startsWith('-') &&
        (KNOWN_XCTRACE_TEMPLATES.has(next) ||
          (positionalProjectDir !== undefined && !next.startsWith('.') && !next.includes('/')))
      ) {
        xctraceTemplate = next;
        i += 1;
      }
      continue;
    }
    if (arg.startsWith('--profile=')) {
      const val = arg.slice('--profile='.length).trim();
      if (!val) {
        throw new VerifyCommandError('Missing value for flag --profile=', 2);
      }
      profile = true;
      xctraceTemplate = val;
      continue;
    }

    const eqIdx = arg.indexOf('=');
    if (arg.startsWith('--') && eqIdx > 0) {
      const flag = arg.slice(0, eqIdx);
      const val = arg.slice(eqIdx + 1);
      if (valueFlags.has(flag)) {
        if (!val) {
          throw new VerifyCommandError(`Missing value for flag ${flag}`, 2);
        }
        applyValueFlag(flag, val);
        continue;
      }
    }

    if (valueFlags.has(arg)) {
      const next = cliArgs[i + 1];
      if (!next || next.startsWith('--')) {
        throw new VerifyCommandError(`Missing value for flag ${arg}`, 2);
      }
      applyValueFlag(arg, next);
      i += 1;
      continue;
    }

    if (arg.startsWith('-')) {
      throw new VerifyCommandError(`Unknown option "${arg}".\n\n${VERIFY_USAGE}`, 2);
    }

    if (positionalProjectDir === undefined) {
      positionalProjectDir = arg;
    } else {
      throw new VerifyCommandError(
        `Unexpected positional argument "${arg}". Only one project directory may be specified.\n\n${VERIFY_USAGE}`,
        2,
      );
    }
  }

  const projectDir = path.resolve(cwd, positionalProjectDir ?? '.');
  const outDir = outDirArg
    ? path.resolve(cwd, outDirArg)
    : path.join(projectDir, '.openpeach-verify');

  const resolvedRemoteUrl = remoteUrl || env.OPENPEACH_REMOTE_URL?.trim() || undefined;
  const resolvedToken = token || env.OPENPEACH_WORKER_TOKEN?.trim() || undefined;
  const backend: NativeBackendProvider =
    backendArg ??
    (env.OPENPEACH_NATIVE_BACKEND?.trim()
      ? parseBackendProvider(env.OPENPEACH_NATIVE_BACKEND, 'OPENPEACH_NATIVE_BACKEND')
      : 'auto');

  if (help) {
    return {
      help: true,
      native,
      backend,
      deviceBuild,
      allowNpx,
      projectDir,
      platform,
      device,
      scheme,
      remoteUrl: resolvedRemoteUrl,
      token: resolvedToken,
      profile,
      xctraceTemplate,
      profileDurationSec,
      oprecPath,
      replaySpeed,
      osEvents,
      baselineDir,
      outDir,
      budgets: hasBudget ? budgets : undefined,
      json,
      prCommentPath,
      timeoutMs,
    };
  }

  if (!native) {
    throw new VerifyCommandError(
      `Missing required --native flag. Pass --native to run on-demand native simulator verification.\n\n${VERIFY_USAGE}`,
      2,
    );
  }

  if (resolvedRemoteUrl) {
    let parsedRemote: URL;
    try {
      parsedRemote = new URL(resolvedRemoteUrl);
    } catch {
      throw new VerifyCommandError(
        `Invalid --remote URL "${resolvedRemoteUrl}": expected a valid http:// or https:// URL.`,
        2,
      );
    }
    if (parsedRemote.protocol !== 'http:' && parsedRemote.protocol !== 'https:') {
      throw new VerifyCommandError(
        `Invalid --remote URL "${resolvedRemoteUrl}": unsupported protocol "${parsedRemote.protocol}" (expected http: or https:).`,
        2,
      );
    }
  }

  if ((resolvedRemoteUrl || backend === 'remote') && !resolvedToken) {
    throw new VerifyCommandError(
      'Remote verification requires an auth token. Pass --token <secret> or set OPENPEACH_WORKER_TOKEN.',
      2,
    );
  }

  return {
    help: false,
    native,
    backend,
    deviceBuild,
    allowNpx,
    projectDir,
    platform,
    device,
    scheme,
    remoteUrl: resolvedRemoteUrl,
    token: resolvedToken,
    profile,
    xctraceTemplate,
    profileDurationSec,
    oprecPath,
    replaySpeed,
    osEvents,
    baselineDir,
    outDir,
    budgets: hasBudget ? budgets : undefined,
    json,
    prCommentPath,
    timeoutMs,
  };
}

/**
 * Formats a concise human-readable CLI summary for a completed `NativeVerifyReport`.
 */
export function formatVerifySummary(
  report: NativeVerifyReport,
  reportPath: string,
  prCommentPath?: string,
): string {
  const statusLabel = report.passed ? 'PASS' : 'FAIL';
  const perf = report.performance;
  const coldLaunch = perf?.metrics.coldLaunchMs ?? report.launch.coldLaunchMs;

  const lines: string[] = [
    `OpenPeach Native Verify: ${statusLabel} (${report.platform}, ${report.executionMode})`,
    `  Device:       ${report.device.name} (${report.device.runtime})`,
    `  Build:        ${report.build.success ? 'PASS' : 'FAIL'} in ${Math.round(report.build.durationMs)} ms (${report.build.cacheHit ? 'cache hit' : 'fresh'}, scheme=${report.build.scheme})`,
    `  Cold Launch:  ${coldLaunch !== null ? `${Math.round(coldLaunch)} ms` : 'n/a'} (launched=${report.launch.launched})`,
    `  Crashes:      ${report.logs.crashCount} crash(es), ${report.logs.errorCount} error(s)`,
  ];

  if (perf) {
    const parts: string[] = [];
    if (perf.metrics.peakMemoryMb !== null) {
      parts.push(`mem=${perf.metrics.peakMemoryMb.toFixed(1)} MB`);
    }
    if (perf.metrics.avgFps !== null) {
      parts.push(`fps=${perf.metrics.avgFps.toFixed(1)}`);
    }
    if (perf.metrics.hitchRatioPercent !== null) {
      parts.push(`hitch=${perf.metrics.hitchRatioPercent.toFixed(2)}%`);
    }
    if (perf.metrics.cpuPeakPercent !== null) {
      parts.push(`cpu=${perf.metrics.cpuPeakPercent.toFixed(1)}%`);
    }
    lines.push(
      `  Performance:  ${perf.budget.passed ? 'PASS' : 'FAIL'}${parts.length > 0 ? ` (${parts.join(', ')})` : ''}`,
    );
    for (const v of perf.budget.violations) {
      lines.push(`    - violation: ${v.metric} observed=${v.observed}${v.unit} limit=${v.limit}${v.unit}`);
    }
  }

  if (report.visual) {
    const matchPct = Math.max(0, 100 - report.visual.averageDiffPercent);
    lines.push(
      `  Visual:       ${report.visual.allPassed ? 'PASS' : 'FAIL'} (${matchPct.toFixed(2)}% match, max diff ${report.visual.maxObservedDiffPercent.toFixed(2)}%)`,
    );
  }

  if (report.replay) {
    lines.push(
      `  Replay:       ${report.replay.executedActions}/${report.replay.totalInputs} actions (${report.replay.skippedActions} skipped), ${report.replay.checkpointsCaptured} checkpoint(s)`,
    );
  }

  lines.push(`  Total Time:   ${Math.round(report.totalDurationMs)} ms`);
  lines.push(`  Report:       ${reportPath}`);
  if (prCommentPath) {
    lines.push(`  PR Comment:   ${prCommentPath}`);
  }

  return lines.join('\n');
}

/**
 * Executes `openpeach verify` and returns a process exit code:
 *   0 — pass (or `--help`)
 *   1 — verification/budget/crash/runtime failure
 *   2 — usage/config/unavailable error
 */
export async function runVerifyCommand(
  cliArgs: string[],
  deps: VerifyCommandDeps = {},
): Promise<number> {
  const env = deps.env ?? process.env;
  const cwd = deps.cwd ?? process.cwd();
  const stdout = deps.stdout ?? ((line: string) => console.log(line));
  const stderr = deps.stderr ?? ((line: string) => console.error(line));

  const secretsForRedaction: string[] = [];
  for (const key of ['OPENPEACH_WORKER_TOKEN', 'XENOCI_TOKEN', 'XENOCI_API_KEY'] as const) {
    const val = env[key]?.trim();
    if (val && !secretsForRedaction.includes(val)) {
      secretsForRedaction.push(val);
    }
  }

  try {
    const parsed = parseVerifyArgs(cliArgs, env, cwd);
    if (parsed.token && !secretsForRedaction.includes(parsed.token)) {
      secretsForRedaction.push(parsed.token);
    }

    if (parsed.help) {
      stdout(VERIFY_USAGE);
      return 0;
    }

    const hostPlatform = deps.platform ?? process.platform;
    const hasPathKey =
      deps.env !== undefined &&
      Object.keys(deps.env).some((k) => k.toLowerCase() === 'path');
    const xenociEnv: Record<string, string | undefined> =
      deps.env !== undefined && !hasPathKey
        ? { ...deps.env, PATH: '' }
        : env;
    const xenociOptions: XenoCiBackendOptions = {
      allowNpx: parsed.allowNpx,
      deviceBuild: parsed.deviceBuild,
      timeoutMs: parsed.timeoutMs,
      env: xenociEnv,
    };

    const injectedBackends: NonNullable<ResolveNativeBackendOptions['backends']> = {};
    if (deps.backends?.local) {
      injectedBackends.local = deps.backends.local;
    } else if (deps.createLocalBackend) {
      let cachedLocal: NativeVerifyBackend | undefined;
      Object.defineProperty(injectedBackends, 'local', {
        enumerable: true,
        get() {
          cachedLocal ??= deps.createLocalBackend!({ platform: parsed.platform });
          return cachedLocal;
        },
      });
    }

    if (deps.backends?.remote) {
      injectedBackends.remote = deps.backends.remote;
    } else if (deps.createRemoteBackend && parsed.remoteUrl && parsed.token) {
      let cachedRemote: NativeVerifyBackend | undefined;
      Object.defineProperty(injectedBackends, 'remote', {
        enumerable: true,
        get() {
          cachedRemote ??= deps.createRemoteBackend!({
            remoteUrl: parsed.remoteUrl!,
            token: parsed.token!,
          });
          return cachedRemote;
        },
      });
    }

    if (deps.backends?.xenoci) {
      injectedBackends.xenoci = deps.backends.xenoci;
    } else if (deps.createXenoCiBackend) {
      let cachedXenoCi: NativeVerifyBackend | undefined;
      Object.defineProperty(injectedBackends, 'xenoci', {
        enumerable: true,
        get() {
          cachedXenoCi ??= deps.createXenoCiBackend!(xenociOptions);
          return cachedXenoCi;
        },
      });
    }

    let localOptions: ResolveNativeBackendOptions['localOptions'];
    const mayUseDefaultLocal =
      !deps.backends?.local &&
      !deps.createLocalBackend &&
      hostPlatform === 'darwin' &&
      (parsed.backend === 'local' || (parsed.backend === 'auto' && !parsed.remoteUrl));
    if (mayUseDefaultLocal) {
      const [{ XctraceProfiler }, { OprecNativeReplayer }] = await Promise.all([
        import('../../../qa/src/xctrace-profiler.ts'),
        import('../../../qa/src/oprec-native-replay.ts'),
      ]);
      localOptions = {
        platform: hostPlatform,
        profiler: new XctraceProfiler(),
        replayer: new OprecNativeReplayer(),
      };
    }

    const resolver = deps.resolveBackend ?? resolveNativeVerifyBackend;
    const resolved = await resolver({
      backend: parsed.backend,
      platform: parsed.platform,
      hostPlatform,
      remoteUrl: parsed.remoteUrl,
      remoteToken: parsed.token,
      localOptions,
      xenociOptions,
      backends: injectedBackends,
    });

    const backend = resolved.backend;

    // `resolveNativeVerifyBackend` checks `isAvailable()` for `local` and `xenoci`,
    // while `remote` defers reachability checks until verification/health check.
    if (resolved.mode === 'remote') {
      const availability = await backend.isAvailable();
      if (!availability.ok) {
        let reason = availability.reason ?? 'Remote native verification backend is unavailable.';
        if (!reason.includes('--backend xenoci') && !reason.includes('--remote')) {
          reason +=
            ' Use --backend xenoci (managed Mac sponsor) or --remote <url> --token <secret> (BYO Mac worker).';
        }
        stderr(`Error: ${sanitizeOutput(reason, secretsForRedaction)}`);
        return 2;
      }
    }

    fs.mkdirSync(parsed.outDir, { recursive: true });

    const request: NativeVerifyRequest = {
      projectDir: parsed.projectDir,
      platform: parsed.platform,
      scheme: parsed.scheme,
      device: parsed.device,
      oprecPath: parsed.oprecPath,
      replaySpeed: parsed.replaySpeed,
      baselineDir: parsed.baselineDir,
      profile: parsed.profile,
      xctraceTemplate: parsed.xctraceTemplate,
      profileDurationSec: parsed.profileDurationSec,
      budgets: parsed.budgets,
      osEvents: parsed.osEvents.length > 0 ? parsed.osEvents : undefined,
      outDir: parsed.outDir,
      timeoutMs: parsed.timeoutMs,
    };

    const onProgress = (evt: NativeVerifyProgressEvent): void => {
      if (parsed.json) return;
      const tag = evt.phase ?? evt.type;
      stderr(`[verify:${tag}] ${sanitizeOutput(evt.message, secretsForRedaction)}`);
    };

    const report = await backend.verify(request, onProgress);

    const reportPath = path.join(parsed.outDir, 'native-verify-report.json');
    const serializedReport = sanitizeOutput(
      `${JSON.stringify(report, null, 2)}\n`,
      secretsForRedaction,
    );
    fs.writeFileSync(reportPath, serializedReport, 'utf8');

    if (parsed.prCommentPath) {
      const prDir = path.dirname(parsed.prCommentPath);
      if (prDir) {
        fs.mkdirSync(prDir, { recursive: true });
      }
      const markdown = formatNativeVerifyMarkdown(report, {
        redactSecrets: secretsForRedaction.length > 0 ? secretsForRedaction : undefined,
      });
      const sanitizedMarkdown = sanitizeOutput(`${markdown}\n`, secretsForRedaction);
      fs.writeFileSync(parsed.prCommentPath, sanitizedMarkdown, 'utf8');
    }

    if (parsed.json) {
      stdout(sanitizeOutput(JSON.stringify(report, null, 2), secretsForRedaction));
    } else {
      stdout(
        sanitizeOutput(
          formatVerifySummary(report, reportPath, parsed.prCommentPath),
          secretsForRedaction,
        ),
      );
    }

    return report.passed ? 0 : 1;
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    stderr(`Error: ${sanitizeOutput(rawMsg, secretsForRedaction)}`);
    if (err instanceof VerifyCommandError) {
      return err.exitCode;
    }
    if (err instanceof NativeRouterUnavailableError) {
      return 2;
    }
    if (isRemoteAuthError(err)) {
      return 2;
    }
    return 1;
  }
}
