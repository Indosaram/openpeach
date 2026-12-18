import { afterAll, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  NativeVerifyReport,
  XenoCiBackendOptions,
} from '../../qa/src/native-verify-types.ts';
import {
  formatNativeVerifyMarkdown,
  OPENPEACH_NATIVE_VERIFY_MARKER,
} from '../../qa/src/pr-comment.ts';
import {
  XenoCiVerifyBackend,
  XENOCI_PROVIDER_INFO,
  type CommandRunResult,
  type CommandRunner,
} from '../../qa/src/xenoci-backend.ts';
import {
  parseVerifyArgs,
  runVerifyCommand,
  VerifyCommandError,
  VERIFY_USAGE,
} from '../src/commands/verify.ts';

const CLI_ENTRYPOINT = path.resolve(import.meta.dir, '../src/cli.ts');

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterAll(() => {
  for (const dir of tempDirs) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup errors
    }
  }
});

function makeBaseReport(overrides: Partial<NativeVerifyReport> = {}): NativeVerifyReport {
  return {
    schemaVersion: 1,
    passed: true,
    platform: 'ios',
    executionMode: 'local',
    device: {
      name: 'iPhone 16 Pro',
      udid: 'TEST-UDID-0001',
      runtime: 'iOS 18.2',
    },
    build: {
      success: true,
      durationMs: 1_500,
      cacheHit: false,
      appBundlePath: '/tmp/App.app',
      bundleId: 'com.openpeach.app',
      derivedDataPath: '/tmp/dd',
      scheme: 'App',
      command: 'xcodebuild',
    },
    launch: {
      launched: true,
      pid: 1234,
      coldLaunchMs: 420,
    },
    logs: {
      crashCount: 0,
      errorCount: 0,
      crashes: [],
      logExcerpt: [],
    },
    artifacts: {},
    totalDurationMs: 2_100,
    timestamp: '2026-12-18T12:00:00.000Z',
    ...overrides,
  };
}

function createMockXenoCiRunner(): {
  runner: CommandRunner;
  calls: Array<{ cmd: string; args: string[] }>;
} {
  const calls: Array<{ cmd: string; args: string[] }> = [];
  const runner: CommandRunner = {
    async run(cmd, args, opts): Promise<CommandRunResult> {
      calls.push({ cmd, args });
      if (args.includes('--version')) {
        return {
          exitCode: 0,
          stdout: '@xenoci/box 1.4.0\n',
          stderr: '',
          timedOut: false,
          aborted: false,
          durationMs: 12,
        };
      }
      if (args[0] === 'build') {
        opts?.onStdoutLine?.('Uploading workspace to XenoCI Mac mini M4...');
        opts?.onStdoutLine?.('Compiling MyApp (ios)...');
        opts?.onStdoutLine?.('Build succeeded (job_id=xci_job_98765)');
        return {
          exitCode: 0,
          stdout: 'Build succeeded (job_id=xci_job_98765)\n',
          stderr: '',
          timedOut: false,
          aborted: false,
          durationMs: 1_850,
        };
      }
      return {
        exitCode: 0,
        stdout: 'ok\n',
        stderr: '',
        timedOut: false,
        aborted: false,
        durationMs: 50,
      };
    },
  };
  return { runner, calls };
}

describe('parseVerifyArgs — native backend routing flags', () => {
  test('defaults to backend=auto, deviceBuild=false, allowNpx=false', () => {
    const tmpDir = makeTempDir('openpeach-parse-defaults-');
    const parsed = parseVerifyArgs(['./app', '--native'], {}, tmpDir);

    expect(parsed.backend).toBe('auto');
    expect(parsed.deviceBuild).toBe(false);
    expect(parsed.allowNpx).toBe(false);
    expect(parsed.projectDir).toBe(path.resolve(tmpDir, './app'));
  });

  test('parses --backend, --device-build, and --allow-npx flags', () => {
    const tmpDir = makeTempDir('openpeach-parse-flags-');
    const parsed = parseVerifyArgs(
      ['./app', '--native', '--backend', 'xenoci', '--device-build', '--allow-npx'],
      {},
      tmpDir,
    );

    expect(parsed.backend).toBe('xenoci');
    expect(parsed.deviceBuild).toBe(true);
    expect(parsed.allowNpx).toBe(true);
  });

  test('reads OPENPEACH_NATIVE_BACKEND from env and allows CLI --backend to override it', () => {
    const tmpDir = makeTempDir('openpeach-parse-env-');

    const fromEnv = parseVerifyArgs(
      ['./app', '--native'],
      { OPENPEACH_NATIVE_BACKEND: 'xenoci' },
      tmpDir,
    );
    expect(fromEnv.backend).toBe('xenoci');

    const overridden = parseVerifyArgs(
      ['./app', '--native', '--backend=local'],
      { OPENPEACH_NATIVE_BACKEND: 'xenoci' },
      tmpDir,
    );
    expect(overridden.backend).toBe('local');
  });

  test('rejects invalid --backend bogus with VerifyCommandError(exitCode=2)', () => {
    const tmpDir = makeTempDir('openpeach-parse-bogus-');

    let caught: unknown;
    try {
      parseVerifyArgs(['./app', '--native', '--backend', 'bogus'], {}, tmpDir);
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(VerifyCommandError);
    expect((caught as VerifyCommandError).exitCode).toBe(2);
    expect((caught as VerifyCommandError).message).toContain('Invalid --backend "bogus"');
    expect((caught as VerifyCommandError).message).toContain('auto, local, remote, xenoci');
  });

  test('rejects invalid OPENPEACH_NATIVE_BACKEND env with VerifyCommandError(exitCode=2)', () => {
    const tmpDir = makeTempDir('openpeach-parse-bogus-env-');

    let caught: unknown;
    try {
      parseVerifyArgs(['./app', '--native'], { OPENPEACH_NATIVE_BACKEND: 'bogus' }, tmpDir);
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(VerifyCommandError);
    expect((caught as VerifyCommandError).exitCode).toBe(2);
    expect((caught as VerifyCommandError).message).toContain('OPENPEACH_NATIVE_BACKEND');
  });

  test('rejects missing --token when --backend remote with VerifyCommandError(exitCode=2)', () => {
    const tmpDir = makeTempDir('openpeach-parse-remote-notoken-');

    let caught: unknown;
    try {
      parseVerifyArgs(
        ['./app', '--native', '--backend', 'remote', '--remote', 'http://127.0.0.1:4789'],
        {},
        tmpDir,
      );
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(VerifyCommandError);
    expect((caught as VerifyCommandError).exitCode).toBe(2);
    expect((caught as VerifyCommandError).message).toContain('--token');

    // Also when --remote is omitted altogether with --backend remote and no token
    let caughtNoUrl: unknown;
    try {
      parseVerifyArgs(['./app', '--native', '--backend', 'remote'], {}, tmpDir);
    } catch (err) {
      caughtNoUrl = err;
    }

    expect(caughtNoUrl).toBeInstanceOf(VerifyCommandError);
    expect((caughtNoUrl as VerifyCommandError).exitCode).toBe(2);
  });
});

describe('runVerifyCommand — backend routing & XenoCI integration', () => {
  test('routes --backend xenoci through resolveNativeVerifyBackend with mocked XenoCiVerifyBackend and writes report JSON + PR markdown', async () => {
    const workspaceDir = makeTempDir('openpeach-xenoci-route-');
    const appDir = path.join(workspaceDir, 'app');
    fs.mkdirSync(appDir, { recursive: true });

    const outDir = path.join(workspaceDir, 'out');
    const prPath = path.join(workspaceDir, 'pr-comment.md');
    const stdout: string[] = [];
    const stderr: string[] = [];
    const { runner, calls } = createMockXenoCiRunner();
    let capturedXenoCiOpts: XenoCiBackendOptions | undefined;

    const exitCode = await runVerifyCommand(
      ['./app', '--native', '--backend', 'xenoci', '--out', outDir, '--pr-comment', prPath],
      {
        cwd: workspaceDir,
        env: {},
        platform: 'linux',
        stdout: (line) => stdout.push(line),
        stderr: (line) => stderr.push(line),
        createXenoCiBackend: (opts) => {
          capturedXenoCiOpts = opts;
          return new XenoCiVerifyBackend({
            ...opts,
            runner,
          });
        },
      },
    );

    expect(exitCode).toBe(0);
    expect(capturedXenoCiOpts?.allowNpx).toBe(false);
    expect(capturedXenoCiOpts?.deviceBuild).toBe(false);
    expect(calls.some((c) => c.args.includes('--version'))).toBe(true);
    expect(calls.some((c) => c.args[0] === 'build')).toBe(true);

    const reportPath = path.join(outDir, 'native-verify-report.json');
    expect(fs.existsSync(reportPath)).toBe(true);
    const report = JSON.parse(fs.readFileSync(reportPath, 'utf8')) as NativeVerifyReport;
    expect(report.passed).toBe(true);
    expect(report.executionMode).toBe('xenoci');
    expect(report.provider?.name).toBe('xenoci');
    expect(report.provider?.sponsor).toBe(XENOCI_PROVIDER_INFO.sponsor);

    expect(fs.existsSync(prPath)).toBe(true);
    const prMarkdown = fs.readFileSync(prPath, 'utf8');
    expect(prMarkdown).toContain(OPENPEACH_NATIVE_VERIFY_MARKER);
    expect(prMarkdown).toContain('Execution Backend: XenoCI (Mac mini M4)');
    expect(stdout.join('\n')).toContain('OpenPeach Native Verify: PASS (ios, xenoci)');
  });

  test('forwards --device-build and --allow-npx to XenoCiVerifyBackend', async () => {
    const workspaceDir = makeTempDir('openpeach-xenoci-opts-');
    fs.mkdirSync(path.join(workspaceDir, 'app'), { recursive: true });
    const { runner, calls } = createMockXenoCiRunner();
    let capturedOpts: XenoCiBackendOptions | undefined;

    const exitCode = await runVerifyCommand(
      ['./app', '--native', '--backend', 'xenoci', '--device-build', '--allow-npx'],
      {
        cwd: workspaceDir,
        env: {},
        platform: 'linux',
        stdout: () => {},
        stderr: () => {},
        createXenoCiBackend: (opts) => {
          capturedOpts = opts;
          return new XenoCiVerifyBackend({
            ...opts,
            runner,
          });
        },
      },
    );

    expect(exitCode).toBe(0);
    expect(capturedOpts?.deviceBuild).toBe(true);
    expect(capturedOpts?.allowNpx).toBe(true);
    const buildCall = calls.find((c) => c.args[0] === 'build');
    expect(buildCall?.args).toContain('--device-build');
  });

  test('exits with code 2 on invalid --backend bogus and missing --token for --backend remote', async () => {
    const tmpDir = makeTempDir('openpeach-verify-exit2-');

    const bogusErr: string[] = [];
    const bogusCode = await runVerifyCommand(['./app', '--native', '--backend', 'bogus'], {
      cwd: tmpDir,
      env: {},
      stdout: () => {},
      stderr: (line) => bogusErr.push(line),
    });
    expect(bogusCode).toBe(2);
    expect(bogusErr.join('\n')).toContain('Invalid --backend "bogus"');

    const remoteErr: string[] = [];
    const remoteCode = await runVerifyCommand(
      ['./app', '--native', '--backend', 'remote', '--remote', 'http://127.0.0.1:4789'],
      {
        cwd: tmpDir,
        env: {},
        stdout: () => {},
        stderr: (line) => remoteErr.push(line),
      },
    );
    expect(remoteCode).toBe(2);
    expect(remoteErr.join('\n')).toContain('--token');
  });

  test('non-macOS unavailable error cleanly mentions both --backend xenoci and --remote', async () => {
    const tmpDir = makeTempDir('openpeach-verify-nonmacos-');
    const errLines: string[] = [];

    const code = await runVerifyCommand(['./app', '--native', '--backend', 'local'], {
      cwd: tmpDir,
      env: {},
      platform: 'linux',
      stdout: () => {},
      stderr: (line) => errLines.push(line),
    });

    expect(code).toBe(2);
    const errText = errLines.join('\n');
    expect(errText).toContain('--backend xenoci');
    expect(errText).toContain('--remote <url>');
  });
});

describe('formatNativeVerifyMarkdown — Execution Backend attribution', () => {
  test('renders Execution Backend for Local Mac, BYO Remote Mac, and XenoCI (Mac mini M4)', () => {
    const localMd = formatNativeVerifyMarkdown(
      makeBaseReport({ executionMode: 'local', provider: { name: 'local' } }),
    );
    expect(localMd).toContain('Execution Backend: Local Mac');

    const remoteMd = formatNativeVerifyMarkdown(
      makeBaseReport({ executionMode: 'remote', provider: { name: 'remote' } }),
    );
    expect(remoteMd).toContain('Execution Backend: BYO Remote Mac');

    const xenociMd = formatNativeVerifyMarkdown(
      makeBaseReport({
        executionMode: 'xenoci',
        provider: {
          name: 'xenoci',
          sponsor: 'XenoCI (Mac mini M4)',
          creditsUrl: 'https://docs.xenoci.com/setup',
        },
      }),
    );
    expect(xenociMd).toContain('Execution Backend: XenoCI (Mac mini M4)');
  });

  test('falls back cleanly for legacy reports without report.provider', () => {
    expect(
      formatNativeVerifyMarkdown(makeBaseReport({ executionMode: 'local', provider: undefined })),
    ).toContain('Execution Backend: Local Mac');
    expect(
      formatNativeVerifyMarkdown(makeBaseReport({ executionMode: 'remote', provider: undefined })),
    ).toContain('Execution Backend: BYO Remote Mac');
    expect(
      formatNativeVerifyMarkdown(makeBaseReport({ executionMode: 'xenoci', provider: undefined })),
    ).toContain('Execution Backend: XenoCI (Mac mini M4)');
  });
});

describe('CLI subcommand wiring & --help outputs', () => {
  test('openpeach --help exits 0 and documents daemon, init-ci, and verify --backend', () => {
    const proc = Bun.spawnSync(['bun', CLI_ENTRYPOINT, '--help'], {
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const stdout = Buffer.from(proc.stdout).toString('utf8');
    expect(proc.exitCode).toBe(0);
    expect(stdout).toContain('openpeach daemon');
    expect(stdout).toContain('openpeach init-ci');
    expect(stdout).toContain('--backend auto|local|remote|xenoci');
  });

  test('openpeach daemon --help exits 0 with complete usage text', () => {
    const proc = Bun.spawnSync(['bun', CLI_ENTRYPOINT, 'daemon', '--help'], {
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const stdout = Buffer.from(proc.stdout).toString('utf8');
    expect(proc.exitCode).toBe(0);
    expect(stdout).toContain('Usage: openpeach daemon <subcommand>');
    expect(stdout).toContain('install');
    expect(stdout).toContain('uninstall');
  });

  test('openpeach init-ci --help exits 0 with complete usage text', () => {
    const proc = Bun.spawnSync(['bun', CLI_ENTRYPOINT, 'init-ci', '--help'], {
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const stdout = Buffer.from(proc.stdout).toString('utf8');
    expect(proc.exitCode).toBe(0);
    expect(stdout).toContain('openpeach init-ci [options]');
    expect(stdout).toContain('--provider <xenoci|byo|github-macos>');
    expect(stdout).toContain('--release-ipa');
  });

  test('openpeach verify --help exits 0 with --backend, --device-build, and --allow-npx', () => {
    const proc = Bun.spawnSync(['bun', CLI_ENTRYPOINT, 'verify', '--help'], {
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const stdout = Buffer.from(proc.stdout).toString('utf8');
    expect(proc.exitCode).toBe(0);
    expect(stdout).toContain('--backend <auto|local|remote|xenoci>');
    expect(stdout).toContain('--device-build');
    expect(stdout).toContain('--allow-npx');
    expect(VERIFY_USAGE).toContain('--backend <auto|local|remote|xenoci>');
  });
});
