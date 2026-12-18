import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  VERIFY_USAGE,
  VerifyCommandError,
  parseOsEventSpec,
  parseVerifyArgs,
  runVerifyCommand,
} from '../src/commands/verify.ts';
import type {
  NativeVerifyBackend,
  NativeVerifyProgressEvent,
  NativeVerifyReport,
  NativeVerifyRequest,
} from '../../qa/src/native-verify-types.ts';
import {
  OPENPEACH_NATIVE_VERIFY_MARKER,
  formatNativeVerifyMarkdown,
  formatNativeVerifyPrComment,
  formatVisualRegressionMarkdown,
  type NormalizedVisualRegressionReport,
} from '../../qa/src/pr-comment.ts';

const CLI_ENTRYPOINT = path.resolve(import.meta.dir, '../src/cli.ts');

function makeReport(overrides: Partial<NativeVerifyReport> = {}): NativeVerifyReport {
  return {
    schemaVersion: 1,
    passed: true,
    platform: 'ios',
    executionMode: 'local',
    device: {
      name: 'iPhone 16 Pro',
      udid: '11111111-2222-3333-4444-555555555555',
      runtime: 'iOS 18.2',
    },
    build: {
      success: true,
      durationMs: 4_250,
      cacheHit: true,
      appBundlePath: '/tmp/DerivedData/MyApp.app',
      bundleId: 'com.openpeach.myapp',
      derivedDataPath: '/tmp/DerivedData',
      scheme: 'MyApp',
      command: 'xcodebuild -scheme MyApp',
    },
    launch: {
      launched: true,
      pid: 4242,
      coldLaunchMs: 810,
    },
    logs: {
      crashCount: 0,
      errorCount: 0,
      crashes: [],
      logExcerpt: [],
    },
    performance: {
      metrics: {
        coldLaunchMs: 810,
        peakMemoryMb: 128.4,
        avgFps: 59.6,
        hitchRatioPercent: 0.45,
        cpuPeakPercent: 24.2,
        templateUsed: 'Time Profiler',
      },
      budget: {
        passed: true,
        violations: [],
      },
    },
    visual: {
      allPassed: true,
      averageDiffPercent: 0.35,
      maxObservedDiffPercent: 0.62,
      results: [],
    },
    artifacts: {
      'launch.png': '/tmp/out/launch.png',
    },
    totalDurationMs: 6_120,
    timestamp: '2026-12-18T00:00:00.000Z',
    ...overrides,
  };
}

function makeMockBackend(opts: {
  available?: { ok: boolean; reason?: string };
  report?: NativeVerifyReport;
  throwError?: Error;
  progressEvents?: NativeVerifyProgressEvent[];
  onVerify?: (req: NativeVerifyRequest) => void;
}): NativeVerifyBackend {
  return {
    platform: 'ios',
    async isAvailable() {
      return opts.available ?? { ok: true };
    },
    async verify(req, onProgress) {
      opts.onVerify?.(req);
      for (const evt of opts.progressEvents ?? []) {
        onProgress?.(evt);
      }
      if (opts.throwError) {
        throw opts.throwError;
      }
      return opts.report ?? makeReport();
    },
  };
}

let tmpDir = '';

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-verify-cmd-test-'));
});

afterEach(() => {
  if (tmpDir && fs.existsSync(tmpDir)) {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

describe('parseVerifyArgs & parseOsEventSpec', () => {
  test('parses full flag set including budgets, profile template, replay, and repeatable os-events', () => {
    const parsed = parseVerifyArgs(
      [
        './my-ios-app',
        '--native',
        '--platform',
        'ios',
        '--device',
        'iPhone 16 Pro',
        '--scheme',
        'MyAppScheme',
        '--remote',
        'http://127.0.0.1:4789',
        '--token',
        'super-secret-token-1234',
        '--profile',
        'Animation Hitches',
        '--profile-duration',
        '12',
        '--replay',
        './flow.oprec',
        '--replay-speed',
        '2',
        '--os-event',
        '{"kind":"openurl","url":"myapp://detail/42"}',
        '--os-event',
        'location:37.7749,-122.4194',
        '--os-event',
        'privacy:grant:photos',
        '--os-event',
        'push:{"aps":{"alert":"Hello"}}',
        '--baseline',
        './baselines',
        '--out',
        './verify-out',
        '--budget-cold-launch-ms',
        '2500',
        '--budget-memory-mb',
        '300',
        '--budget-min-fps',
        '55',
        '--budget-max-hitch-pct',
        '2.5',
        '--budget-max-build-ms',
        '120000',
        '--pr-comment',
        './pr.md',
        '--timeout-ms',
        '180000',
        '--json',
      ],
      {},
      tmpDir,
    );

    expect(parsed.help).toBe(false);
    expect(parsed.native).toBe(true);
    expect(parsed.projectDir).toBe(path.resolve(tmpDir, './my-ios-app'));
    expect(parsed.platform).toBe('ios');
    expect(parsed.device).toBe('iPhone 16 Pro');
    expect(parsed.scheme).toBe('MyAppScheme');
    expect(parsed.remoteUrl).toBe('http://127.0.0.1:4789');
    expect(parsed.token).toBe('super-secret-token-1234');
    expect(parsed.profile).toBe(true);
    expect(parsed.xctraceTemplate).toBe('Animation Hitches');
    expect(parsed.profileDurationSec).toBe(12);
    expect(parsed.oprecPath).toBe(path.resolve(tmpDir, './flow.oprec'));
    expect(parsed.replaySpeed).toBe(2);
    expect(parsed.osEvents).toEqual([
      { kind: 'openurl', url: 'myapp://detail/42' },
      { kind: 'location', lat: 37.7749, lon: -122.4194 },
      { kind: 'privacy', action: 'grant', service: 'photos' },
      { kind: 'push', payload: { aps: { alert: 'Hello' } } },
    ]);
    expect(parsed.baselineDir).toBe(path.resolve(tmpDir, './baselines'));
    expect(parsed.outDir).toBe(path.resolve(tmpDir, './verify-out'));
    expect(parsed.budgets).toEqual({
      maxColdLaunchMs: 2500,
      maxPeakMemoryMb: 300,
      minAvgFps: 55,
      maxHitchRatioPercent: 2.5,
      maxBuildMs: 120000,
    });
    expect(parsed.prCommentPath).toBe(path.resolve(tmpDir, './pr.md'));
    expect(parsed.timeoutMs).toBe(180000);
    expect(parsed.json).toBe(true);
  });

  test('supports plan alias flags and OPENPEACH_WORKER_TOKEN / OPENPEACH_REMOTE_URL env fallback', () => {
    const parsed = parseVerifyArgs(
      [
        '--native',
        '--xctrace-template',
        'Allocations',
        '--oprec',
        './session.oprec',
        '--baseline-dir',
        './goldens',
        '--max-launch-ms',
        '1500',
        '--max-memory-mb',
        '256',
        '--min-fps',
        '58',
        '--max-hitch-ratio',
        '1.5',
        '--max-build-ms',
        '90000',
        '--markdown-out',
        './summary.md',
      ],
      {
        OPENPEACH_REMOTE_URL: 'https://mac.internal:4789',
        OPENPEACH_WORKER_TOKEN: 'env-worker-secret-token-9999',
      },
      tmpDir,
    );

    expect(parsed.remoteUrl).toBe('https://mac.internal:4789');
    expect(parsed.token).toBe('env-worker-secret-token-9999');
    expect(parsed.profile).toBe(true);
    expect(parsed.xctraceTemplate).toBe('Allocations');
    expect(parsed.oprecPath).toBe(path.resolve(tmpDir, './session.oprec'));
    expect(parsed.baselineDir).toBe(path.resolve(tmpDir, './goldens'));
    expect(parsed.prCommentPath).toBe(path.resolve(tmpDir, './summary.md'));
    expect(parsed.budgets).toEqual({
      maxColdLaunchMs: 1500,
      maxPeakMemoryMb: 256,
      minAvgFps: 58,
      maxHitchRatioPercent: 1.5,
      maxBuildMs: 90000,
    });
  });

  test('handles boolean --profile before positional projectDir without swallowing path', () => {
    const parsed = parseVerifyArgs(['--native', '--profile', './my-app'], {}, tmpDir);
    expect(parsed.profile).toBe(true);
    expect(parsed.xctraceTemplate).toBeUndefined();
    expect(parsed.projectDir).toBe(path.resolve(tmpDir, './my-app'));
  });

  test('rejects missing --native with exitCode 2', () => {
    let caught: unknown;
    try {
      parseVerifyArgs(['./my-app'], {}, tmpDir);
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(VerifyCommandError);
    expect((caught as VerifyCommandError).exitCode).toBe(2);
    expect((caught as VerifyCommandError).message).toContain('--native');
  });

  test('rejects --remote without --token or OPENPEACH_WORKER_TOKEN with exitCode 2', () => {
    let caught: unknown;
    try {
      parseVerifyArgs(['./my-app', '--native', '--remote', 'http://127.0.0.1:4789'], {}, tmpDir);
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(VerifyCommandError);
    expect((caught as VerifyCommandError).exitCode).toBe(2);
    expect((caught as VerifyCommandError).message).toContain('OPENPEACH_WORKER_TOKEN');
  });

  test('rejects invalid --os-event specs', () => {
    expect(() => parseOsEventSpec('invalid-no-colon')).toThrow(VerifyCommandError);
    expect(() => parseOsEventSpec('{"kind":"unknown"}')).toThrow(VerifyCommandError);
    expect(() => parseOsEventSpec('location:notanumber,12')).toThrow(VerifyCommandError);
  });
});

describe('runVerifyCommand', () => {
  test('--help prints usage and returns exit code 0', async () => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await runVerifyCommand(['--help'], {
      stdout: (s) => out.push(s),
      stderr: (s) => err.push(s),
    });

    expect(code).toBe(0);
    expect(out.join('\n')).toBe(VERIFY_USAGE);
    expect(err).toHaveLength(0);
  });

  test('selects local backend when --remote is omitted, streams progress to stderr, writes report & PR comment, returns 0', async () => {
    const out: string[] = [];
    const err: string[] = [];
    const selectedModes: Array<'local' | 'remote'> = [];
    let capturedReq: NativeVerifyRequest | undefined;

    const outDir = path.join(tmpDir, 'out');
    const prPath = path.join(tmpDir, 'pr-comment.md');

    const code = await runVerifyCommand(
      [tmpDir, '--native', '--out', outDir, '--pr-comment', prPath],
      {
        cwd: tmpDir,
        env: {},
        stdout: (s) => out.push(s),
        stderr: (s) => err.push(s),
        createLocalBackend: () => {
          selectedModes.push('local');
          return makeMockBackend({
            progressEvents: [
              { type: 'phase', phase: 'build', message: 'Building MyApp', timestampMs: 100 },
              { type: 'phase', phase: 'launch', message: 'Launching simulator', timestampMs: 200 },
            ],
            onVerify: (req) => {
              capturedReq = req;
            },
          });
        },
        createRemoteBackend: () => {
          selectedModes.push('remote');
          return makeMockBackend({});
        },
      },
    );

    expect(code).toBe(0);
    expect(selectedModes).toEqual(['local']);
    expect(capturedReq?.projectDir).toBe(tmpDir);
    expect(err.join('\n')).toContain('[verify:build] Building MyApp');
    expect(out.join('\n')).toContain('OpenPeach Native Verify: PASS');
    expect(fs.existsSync(path.join(outDir, 'native-verify-report.json'))).toBe(true);
    expect(fs.existsSync(prPath)).toBe(true);
    expect(fs.readFileSync(prPath, 'utf8')).toContain(OPENPEACH_NATIVE_VERIFY_MARKER);
  });

  test('selects remote backend when --remote and --token are provided, emits --json cleanly without stderr progress', async () => {
    const out: string[] = [];
    const err: string[] = [];
    let remoteInit: { remoteUrl: string; token: string } | undefined;

    const outDir = path.join(tmpDir, 'remote-out');
    const remoteReport = makeReport({ executionMode: 'remote' });

    const code = await runVerifyCommand(
      [
        tmpDir,
        '--native',
        '--remote',
        'http://127.0.0.1:4789',
        '--token',
        'my-remote-secret-token-8888',
        '--out',
        outDir,
        '--json',
      ],
      {
        cwd: tmpDir,
        env: {},
        stdout: (s) => out.push(s),
        stderr: (s) => err.push(s),
        createRemoteBackend: (opts) => {
          remoteInit = opts;
          return makeMockBackend({
            report: remoteReport,
            progressEvents: [
              { type: 'phase', phase: 'upload', message: 'Uploading archive', timestampMs: 10 },
            ],
          });
        },
      },
    );

    expect(code).toBe(0);
    expect(remoteInit).toEqual({
      remoteUrl: 'http://127.0.0.1:4789',
      token: 'my-remote-secret-token-8888',
    });
    expect(err).toHaveLength(0);
    const parsedJson = JSON.parse(out.join('\n')) as NativeVerifyReport;
    expect(parsedJson.executionMode).toBe('remote');
    expect(parsedJson.passed).toBe(true);
  });

  test('returns exit code 2 with actionable --remote guidance when local backend is unavailable (non-macOS)', async () => {
    const out: string[] = [];
    const err: string[] = [];

    const code = await runVerifyCommand([tmpDir, '--native'], {
      cwd: tmpDir,
      env: {},
      platform: 'linux',
      stdout: (s) => out.push(s),
      stderr: (s) => err.push(s),
    });

    expect(code).toBe(2);
    expect(out).toHaveLength(0);
    const errText = err.join('\n');
    expect(errText).toContain('--remote');
    expect(errText).toContain('--token');
  });

  test('returns exit code 2 with --remote guidance when backend.isAvailable() returns false', async () => {
    const out: string[] = [];
    const err: string[] = [];

    const code = await runVerifyCommand([tmpDir, '--native'], {
      cwd: tmpDir,
      env: {},
      platform: 'darwin',
      stdout: (s) => out.push(s),
      stderr: (s) => err.push(s),
      createLocalBackend: () =>
        makeMockBackend({
          available: { ok: false, reason: 'xcodebuild is not installed' },
        }),
    });

    expect(code).toBe(2);
    expect(out).toHaveLength(0);
    const errText = err.join('\n');
    expect(errText).toContain('xcodebuild is not installed');
    expect(errText).toContain('--remote');
  });

  test('returns exit code 1 when verification fails (budget violation or crash)', async () => {
    const out: string[] = [];
    const err: string[] = [];
    const outDir = path.join(tmpDir, 'fail-out');

    const failedReport = makeReport({
      passed: false,
      logs: {
        crashCount: 1,
        errorCount: 3,
        crashes: ['MyApp-2026-12-18.ips'],
        logExcerpt: ['EXC_BAD_ACCESS'],
      },
      performance: {
        metrics: {
          coldLaunchMs: 4_500,
          peakMemoryMb: 620,
          avgFps: 41.2,
          hitchRatioPercent: 9.8,
          cpuPeakPercent: 85.0,
          templateUsed: 'Animation Hitches',
        },
        budget: {
          passed: false,
          violations: [
            { metric: 'peakMemoryMb', observed: 620, limit: 512, unit: 'MB' },
            { metric: 'avgFps', observed: 41.2, limit: 50, unit: 'fps' },
          ],
        },
      },
    });

    const code = await runVerifyCommand([tmpDir, '--native', '--out', outDir], {
      cwd: tmpDir,
      env: {},
      stdout: (s) => out.push(s),
      stderr: (s) => err.push(s),
      createLocalBackend: () => makeMockBackend({ report: failedReport }),
    });

    expect(code).toBe(1);
    const output = out.join('\n');
    expect(output).toContain('OpenPeach Native Verify: FAIL');
    expect(output).toContain('peakMemoryMb');
    expect(output).toContain('1 crash(es)');
  });

  test('redacts remote Bearer token from thrown errors', async () => {
    const secret = 'ultra-secret-remote-token-99999';
    const err: string[] = [];

    const code = await runVerifyCommand(
      [tmpDir, '--native', '--remote', 'http://127.0.0.1:4789', '--token', secret],
      {
        cwd: tmpDir,
        env: {},
        stdout: () => {},
        stderr: (s) => err.push(s),
        createRemoteBackend: () =>
          makeMockBackend({
            throwError: new Error(`Request failed with Authorization: Bearer ${secret}`),
          }),
      },
    );

    expect(code).toBe(1);
    const errText = err.join('\n');
    expect(errText).not.toContain(secret);
    expect(errText).toContain('[REDACTED]');
  });

  test('rejects invalid --remote URL with exitCode 2', async () => {
    expect(() =>
      parseVerifyArgs(['--native', '--remote', 'not-a-valid-url', '--token', 'secret-token-123456'], {}, tmpDir),
    ).toThrow(VerifyCommandError);

    expect(() =>
      parseVerifyArgs(['--native', '--remote', 'ftp://worker.local:4789', '--token', 'secret-token-123456'], {}, tmpDir),
    ).toThrow(VerifyCommandError);

    const err: string[] = [];
    const code = await runVerifyCommand(
      [tmpDir, '--native', '--remote', 'ftp://worker.local:4789', '--token', 'secret-token-123456'],
      {
        cwd: tmpDir,
        env: {},
        stdout: () => {},
        stderr: (s) => err.push(s),
      },
    );
    expect(code).toBe(2);
    expect(err.join('\n')).toContain('Invalid --remote URL');
  });

  test('retains both OPENPEACH_WORKER_TOKEN and --token for redaction including PR comment output', async () => {
    const envSecret = 'env-worker-secret-token-aaaa1111';
    const cliSecret = 'cli-worker-secret-token-bbbb2222';
    const prCommentPath = path.join(tmpDir, 'pr-comment.md');
    const out: string[] = [];
    const err: string[] = [];

    const code = await runVerifyCommand(
      [
        tmpDir,
        '--native',
        '--remote',
        'http://127.0.0.1:4789',
        '--token',
        cliSecret,
        '--pr-comment',
        prCommentPath,
      ],
      {
        cwd: tmpDir,
        env: { OPENPEACH_WORKER_TOKEN: envSecret },
        stdout: (s) => out.push(s),
        stderr: (s) => err.push(s),
        createRemoteBackend: () =>
          makeMockBackend({
            report: makeReport({
              build: {
                success: true,
                durationMs: 500,
                cacheHit: true,
                appBundlePath: '/tmp/App.app',
                bundleId: 'com.openpeach.app',
                derivedDataPath: '/tmp/dd',
                scheme: 'App',
                command: 'xcodebuild',
                stderrSnippet: `leaked env=${envSecret} cli=${cliSecret}`,
              },
            }),
          }),
      },
    );

    expect(code).toBe(0);
    const md = fs.readFileSync(prCommentPath, 'utf8');
    expect(md).not.toContain(envSecret);
    expect(md).not.toContain(cliSecret);
    const reportJson = fs.readFileSync(
      path.join(tmpDir, '.openpeach-verify', 'native-verify-report.json'),
      'utf8',
    );
    expect(reportJson).not.toContain(envSecret);
    expect(reportJson).not.toContain(cliSecret);
  });
});

describe('formatNativeVerifyMarkdown & pr-comment integration', () => {
  test('renders metrics, budget violations, visual match %, crash count, and redacts secrets', () => {
    const secret = 'top-secret-ci-token-abcdef1234';
    const report = makeReport({
      passed: false,
      build: {
        success: false,
        durationMs: 12_340,
        cacheHit: false,
        appBundlePath: null,
        bundleId: null,
        derivedDataPath: '/tmp/dd',
        scheme: 'Landmarks',
        command: 'xcodebuild',
        stderrSnippet: `xcodebuild failed: Authorization: Bearer ${secret} --token=${secret}`,
      },
      logs: {
        crashCount: 2,
        errorCount: 5,
        crashes: [`CrashReport-${secret}.ips`],
        logExcerpt: [],
      },
      performance: {
        metrics: {
          coldLaunchMs: 3_400,
          peakMemoryMb: 540.5,
          avgFps: 44.0,
          hitchRatioPercent: 7.25,
          cpuPeakPercent: 72.1,
          templateUsed: 'Animation Hitches',
        },
        budget: {
          passed: false,
          violations: [
            { metric: 'coldLaunchMs', observed: 3400, limit: 3000, unit: 'ms' },
            { metric: 'peakMemoryMb', observed: 540.5, limit: 512, unit: 'MB' },
          ],
        },
      },
    });

    expect(formatNativeVerifyPrComment).toBe(formatNativeVerifyMarkdown);
    const md = formatNativeVerifyMarkdown(report, { redactSecrets: [secret] });

    expect(md).toContain(OPENPEACH_NATIVE_VERIFY_MARKER);
    expect(md).toContain('## OpenPeach Native Verification (FAIL)');
    expect(md).toContain('fresh build');
    expect(md).toContain('3400 ms');
    expect(md).toContain('540.5 MB');
    expect(md).toContain('44.0 fps');
    expect(md).toContain('7.25%');
    expect(md).toContain('99.65%');
    expect(md).toContain('2 crash(es)');
    expect(md).toContain('### Performance Budgets (FAIL)');
    expect(md).toContain('| coldLaunchMs | 3400 ms | 3000 ms | FAIL |');
    expect(md).toContain('### Error Summary');
    expect(md).not.toContain(secret);
    expect(md).toContain('[REDACTED]');
  });

  test('formatVisualRegressionMarkdown stays backward compatible and appends nativeVerify when provided', () => {
    const baseReport: NormalizedVisualRegressionReport = {
      entries: [
        {
          id: 'landmarks',
          name: 'Landmarks',
          platform: 'swiftui',
          tier: 'core',
          diffPercent: 0.25,
          threshold: 1.0,
          passed: true,
        },
      ],
      threshold: 1.0,
      allPassed: true,
      passedCount: 1,
      failedCount: 0,
      averageDiffPercent: 0.25,
      maxObservedDiffPercent: 0.25,
    };

    const withoutNative = formatVisualRegressionMarkdown(baseReport);
    expect(withoutNative).not.toContain('OpenPeach Native Verification');

    const withNative = formatVisualRegressionMarkdown({
      ...baseReport,
      nativeVerify: makeReport(),
    });
    expect(withNative).toContain('## OpenPeach Visual Regression Report (PASS)');
    expect(withNative).toContain('## OpenPeach Native Verification (PASS)');
    expect(withNative).not.toContain(OPENPEACH_NATIVE_VERIFY_MARKER);
  });
});

describe('CLI dispatch smoke (openpeach verify & openpeach worker)', () => {
  test('openpeach verify --help exits 0 and prints verify usage', () => {
    const proc = Bun.spawnSync(['bun', CLI_ENTRYPOINT, 'verify', '--help'], {
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const stdout = Buffer.from(proc.stdout).toString('utf8');
    expect(proc.exitCode).toBe(0);
    expect(stdout).toContain('openpeach verify [project-dir] --native');
    expect(stdout).toContain('--remote <url>');
  });

  test('openpeach worker --help exits 0 and prints worker usage', () => {
    const proc = Bun.spawnSync(['bun', CLI_ENTRYPOINT, 'worker', '--help'], {
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const stdout = Buffer.from(proc.stdout).toString('utf8');
    expect(proc.exitCode).toBe(0);
    expect(stdout).toContain('openpeach worker --token <secret>');
    expect(stdout).toContain('--host <addr>');
  });

  test('openpeach --help lists both verify and worker commands', () => {
    const proc = Bun.spawnSync(['bun', CLI_ENTRYPOINT, '--help'], {
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const stdout = Buffer.from(proc.stdout).toString('utf8');
    expect(proc.exitCode).toBe(0);
    expect(stdout).toContain('openpeach verify');
    expect(stdout).toContain('openpeach worker');
  });
});
