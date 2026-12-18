import { afterAll, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  evaluatePerformanceBudgets,
  REMOTE_STREAM_CONTENT_TYPE,
  type NativeOsEventSpec,
  type NativeVerifyBackend,
  type NativeVerifyProgressEvent,
  type NativeVerifyReport,
  type NativeVerifyRequest,
  type PerformanceMetrics,
} from '../../qa/src/native-verify-types.ts';
import { OPENPEACH_NATIVE_VERIFY_MARKER } from '../../qa/src/pr-comment.ts';
import {
  RemoteMacClientError,
  RemoteMacVerifyBackend,
} from '../../qa/src/remote-mac-client.ts';
import { runVerifyCommand } from '../src/commands/verify.ts';
import {
  startWorkerServer,
  type RunningWorkerServer,
} from '../src/commands/worker.ts';

const WORKER_SECRET = 'openpeach-e2e-loopback-secret-2026-xyz';
const WRONG_SECRET = 'wrong-loopback-secret-token-9999-abc';

// Minimal valid 1x1 PNG header + bytes for artifact fidelity checks
const FAKE_PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
  0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89, 0x00, 0x00, 0x00,
  0x0a, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
  0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00, 0x00, 0x00, 0x00, 0x49,
  0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
]);

const tempDirs: string[] = [];
const activeServers: RunningWorkerServer[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function trackServer(server: RunningWorkerServer): RunningWorkerServer {
  activeServers.push(server);
  return server;
}

afterAll(() => {
  for (const s of activeServers) {
    try {
      s.stop();
    } catch {
      // Ignore shutdown errors
    }
  }
  for (const dir of tempDirs) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup errors
    }
  }
});

interface RecordedHttpCall {
  method: string;
  pathname: string;
  requestContentType: string | null;
  status: number;
  responseContentType: string | null;
  responseJson?: unknown;
}

function createSpyFetch(): {
  fetchImpl: typeof fetch;
  calls: RecordedHttpCall[];
} {
  const calls: RecordedHttpCall[] = [];
  const fetchImpl = (async (
    input: RequestInfo | URL,
    init?: RequestInit,
  ): Promise<Response> => {
    const urlStr =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    const parsedUrl = new URL(urlStr);
    const method = (
      init?.method ??
      (input instanceof Request ? input.method : 'GET')
    ).toUpperCase();

    let requestContentType: string | null = null;
    if (init?.body instanceof FormData) {
      requestContentType = 'multipart/form-data';
    } else if (init?.headers) {
      const headers = new Headers(init.headers);
      requestContentType = headers.get('content-type');
    }

    const res = await globalThis.fetch(input, init);
    const responseContentType = res.headers.get('content-type');

    const record: RecordedHttpCall = {
      method,
      pathname: parsedUrl.pathname,
      requestContentType,
      status: res.status,
      responseContentType,
    };

    if (
      responseContentType?.includes('application/json') &&
      method !== 'HEAD'
    ) {
      try {
        record.responseJson = await res.clone().json();
      } catch {
        // Ignore non-JSON bodies
      }
    }

    calls.push(record);
    return res;
  }) as typeof fetch;

  return { fetchImpl, calls };
}

function createFixtureProject(): string {
  const projectDir = makeTempDir('openpeach-e2e-proj-');

  const files: Record<string, string> = {
    'MyApp.xcodeproj/project.pbxproj': '// !$*UTF8*$!\n{ archiveVersion = 1; }\n',
    'Sources/App.swift': 'import SwiftUI\n@main struct MyApp: App { var body: some Scene { WindowGroup { Text("Hello") } } }\n',
    'flows/demo.oprec': [
      JSON.stringify({ kind: 'header', version: 1, app: 'MyApp' }),
      JSON.stringify({
        kind: 'os_event',
        seq: 1,
        timestampMs: 100,
        event: { kind: 'openurl', url: 'myapp://home' },
      }),
      JSON.stringify({ kind: 'commit', seq: 2, timestampMs: 250 }),
    ].join('\n'),
    // Ignored directories that MUST be excluded from the uploaded USTAR archive
    'node_modules/fake-dep/index.js': 'module.exports = "should-not-be-uploaded";\n',
    'DerivedData/Build/Intermediates/stale.o': 'stale-binary-artifact',
    '.git/HEAD': 'ref: refs/heads/main\n',
  };

  for (const [relPath, content] of Object.entries(files)) {
    const fullPath = path.join(projectDir, relPath);
    fs.mkdirSync(path.dirname(fullPath), { recursive: true });
    fs.writeFileSync(fullPath, content, 'utf8');
  }

  return projectDir;
}

interface MockBackendInvocation {
  req: NativeVerifyRequest;
  workspaceFiles: string[];
  hasNodeModules: boolean;
  hasDerivedData: boolean;
  hasGitDir: boolean;
  aborted: boolean;
}

function listRelativeFiles(rootDir: string): string[] {
  const results: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === '.ready') continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile()) {
        results.push(path.relative(rootDir, full).split(path.sep).join('/'));
      }
    }
  };
  if (fs.existsSync(rootDir)) {
    walk(rootDir);
  }
  return results.sort();
}

function createDeterministicE2eBackend(opts?: {
  performanceMetrics?: PerformanceMetrics;
  onStart?: (ctx: {
    req: NativeVerifyRequest;
    signal?: AbortSignal;
    markAborted: () => void;
  }) => Promise<void>;
}): {
  backend: NativeVerifyBackend;
  invocations: MockBackendInvocation[];
} {
  const invocations: MockBackendInvocation[] = [];

  const backend: NativeVerifyBackend = {
    platform: 'ios',
    async isAvailable() {
      return { ok: true };
    },
    async verify(
      req: NativeVerifyRequest,
      onProgress?: (evt: NativeVerifyProgressEvent) => void,
      signal?: AbortSignal,
    ): Promise<NativeVerifyReport> {
      const invocation: MockBackendInvocation = {
        req,
        workspaceFiles: listRelativeFiles(req.projectDir),
        hasNodeModules: fs.existsSync(path.join(req.projectDir, 'node_modules')),
        hasDerivedData: fs.existsSync(path.join(req.projectDir, 'DerivedData')),
        hasGitDir: fs.existsSync(path.join(req.projectDir, '.git')),
        aborted: false,
      };
      invocations.push(invocation);

      onProgress?.({
        type: 'phase',
        phase: 'build',
        message: 'Building MyApp (Debug, iphonesimulator)',
        timestampMs: Date.now(),
      });

      if (opts?.onStart) {
        await opts.onStart({
          req,
          signal,
          markAborted: () => {
            invocation.aborted = true;
          },
        });
      }

      onProgress?.({
        type: 'phase',
        phase: 'boot',
        message: 'Reusing warm iPhone 16 Pro simulator',
        timestampMs: Date.now(),
      });
      onProgress?.({
        type: 'phase',
        phase: 'launch',
        message: 'Launched com.openpeach.myapp (pid=4242)',
        timestampMs: Date.now(),
      });

      fs.mkdirSync(req.outDir, { recursive: true });
      const screenshotPath = path.join(req.outDir, 'launch.png');
      const logPath = path.join(req.outDir, 'device.log');
      fs.writeFileSync(screenshotPath, FAKE_PNG_BYTES);
      fs.writeFileSync(
        logPath,
        `[info] Launched MyApp on iPhone 16 Pro\n[info] osEvents=${req.osEvents?.length ?? 0}\n`,
        'utf8',
      );

      onProgress?.({
        type: 'artifact',
        phase: 'grade',
        message: 'Captured launch.png and device.log',
        artifactName: 'launch.png',
        timestampMs: Date.now(),
      });

      const metrics: PerformanceMetrics = opts?.performanceMetrics ?? {
        coldLaunchMs: 640,
        peakMemoryMb: 124.5,
        avgFps: 59.4,
        hitchRatioPercent: 0.4,
        cpuPeakPercent: 22.1,
        templateUsed: req.xctraceTemplate ?? 'Time Profiler',
      };

      const budget = req.budgets
        ? evaluatePerformanceBudgets(metrics, req.budgets, 1_250)
        : { passed: true, violations: [] };

      const passed = budget.passed;

      return {
        schemaVersion: 1,
        passed,
        platform: req.platform,
        executionMode: 'local',
        device: {
          name: req.device ?? 'iPhone 16 Pro',
          udid: 'E2E-SIM-UDID-0001',
          runtime: 'iOS 18.2',
        },
        build: {
          success: true,
          durationMs: 1_250,
          cacheHit: invocations.length > 1,
          appBundlePath: '/tmp/DerivedData/MyApp.app',
          bundleId: 'com.openpeach.myapp',
          derivedDataPath: path.join(req.outDir, 'derived'),
          scheme: req.scheme ?? 'MyApp',
          command: 'xcodebuild -project MyApp.xcodeproj -scheme MyApp',
        },
        launch: {
          launched: true,
          pid: 4242,
          coldLaunchMs: metrics.coldLaunchMs,
        },
        logs: {
          crashCount: 0,
          errorCount: 0,
          crashes: [],
          logExcerpt: ['Launched MyApp cleanly'],
        },
        ...(req.oprecPath
          ? {
              replay: {
                oprecPath: req.oprecPath,
                totalInputs: 2,
                executedActions: 2,
                skippedActions: 0,
                checkpointsCaptured: 1,
                checkpointPaths: [screenshotPath],
                durationMs: 180,
              },
            }
          : {}),
        ...(req.profile || req.budgets
          ? {
              performance: {
                metrics,
                budget,
              },
            }
          : {}),
        artifacts: {
          'launch.png': screenshotPath,
          'device.log': logPath,
        },
        totalDurationMs: 1_890,
        timestamp: new Date().toISOString(),
      };
    },
  };

  return { backend, invocations };
}

describe('Loopback E2E: openpeach verify --native + worker daemon', () => {
  test('cold run (cache miss) uploads filtered USTAR tar.gz, streams NDJSON, downloads artifacts, writes PR comment, then warm repeat hits cache', async () => {
    const projectDir = createFixtureProject();
    const cacheDir = makeTempDir('openpeach-e2e-cache-');
    const { backend, invocations } = createDeterministicE2eBackend();

    const worker = trackServer(
      startWorkerServer({
        host: '127.0.0.1',
        port: 0,
        token: WORKER_SECRET,
        cacheDir,
        backend,
      }),
    );

    // --- 1. Cold remote run (cache miss) ---
    const coldOutDir = path.join(makeTempDir('openpeach-e2e-out-cold-'), 'out');
    const coldPrPath = path.join(makeTempDir('openpeach-e2e-pr-cold-'), 'pr-comment.md');
    const coldStdout: string[] = [];
    const coldStderr: string[] = [];
    const coldSpy = createSpyFetch();

    const coldExitCode = await runVerifyCommand(
      [
        '--native',
        '--remote',
        worker.url,
        '--token',
        WORKER_SECRET,
        '--out',
        coldOutDir,
        '--pr-comment',
        coldPrPath,
        '--json',
        projectDir,
      ],
      {
        cwd: projectDir,
        env: {},
        stdout: (line) => coldStdout.push(line),
        stderr: (line) => coldStderr.push(line),
        createRemoteBackend: ({ remoteUrl, token }) =>
          new RemoteMacVerifyBackend({
            remoteUrl,
            token,
            fetchImpl: coldSpy.fetchImpl,
            registerSigint: false,
          }),
      },
    );

    expect(coldExitCode).toBe(0);
    expect(coldStderr).toHaveLength(0);

    // Verify HTTP wire sequence: healthz -> HEAD cache miss (404) -> multipart POST -> NDJSON stream -> artifact GETs
    const coldHead = coldSpy.calls.find(
      (c) => c.method === 'HEAD' && c.pathname.startsWith('/v1/cache/'),
    );
    expect(coldHead?.status).toBe(404);

    const coldPost = coldSpy.calls.find(
      (c) => c.method === 'POST' && c.pathname === '/v1/jobs',
    );
    expect(coldPost?.status).toBe(202);
    expect(coldPost?.requestContentType).toBe('multipart/form-data');
    expect((coldPost?.responseJson as { cacheHit?: boolean })?.cacheHit).toBe(false);

    const coldStream = coldSpy.calls.find(
      (c) => c.method === 'GET' && /^\/v1\/jobs\/[^/]+\/stream$/.test(c.pathname),
    );
    expect(coldStream?.status).toBe(200);
    expect(coldStream?.responseContentType).toBe(REMOTE_STREAM_CONTENT_TYPE);

    const coldArtifactGets = coldSpy.calls.filter(
      (c) => c.method === 'GET' && /\/artifacts\//.test(c.pathname),
    );
    expect(coldArtifactGets.length).toBe(2);
    expect(coldArtifactGets.every((c) => c.status === 200)).toBe(true);

    // Verify extracted workspace excluded node_modules, DerivedData, .git
    expect(invocations).toHaveLength(1);
    expect(invocations[0]!.hasNodeModules).toBe(false);
    expect(invocations[0]!.hasDerivedData).toBe(false);
    expect(invocations[0]!.hasGitDir).toBe(false);
    expect(invocations[0]!.workspaceFiles).toEqual([
      'MyApp.xcodeproj/project.pbxproj',
      'Sources/App.swift',
      'flows/demo.oprec',
    ]);

    // Verify downloaded artifacts exist with exact content
    const downloadedPngPath = path.join(coldOutDir, 'launch.png');
    const downloadedLogPath = path.join(coldOutDir, 'device.log');
    expect(fs.existsSync(downloadedPngPath)).toBe(true);
    expect(fs.existsSync(downloadedLogPath)).toBe(true);
    expect(new Uint8Array(fs.readFileSync(downloadedPngPath))).toEqual(FAKE_PNG_BYTES);
    expect(fs.readFileSync(downloadedLogPath, 'utf8')).toContain('Launched MyApp');

    // Verify JSON report & PR comment written and secret never leaked anywhere
    const coldReportPath = path.join(coldOutDir, 'native-verify-report.json');
    expect(fs.existsSync(coldReportPath)).toBe(true);
    expect(fs.existsSync(coldPrPath)).toBe(true);

    const coldStdoutText = coldStdout.join('\n');
    const coldStderrText = coldStderr.join('\n');
    const coldReportText = fs.readFileSync(coldReportPath, 'utf8');
    const coldPrText = fs.readFileSync(coldPrPath, 'utf8');

    const parsedColdReport = JSON.parse(coldStdoutText) as NativeVerifyReport;
    expect(parsedColdReport.passed).toBe(true);
    expect(parsedColdReport.executionMode).toBe('remote');
    expect(parsedColdReport.artifacts['launch.png']).toBe(fs.realpathSync(downloadedPngPath));
    expect(parsedColdReport.artifacts['device.log']).toBe(fs.realpathSync(downloadedLogPath));
    expect(coldPrText).toContain(OPENPEACH_NATIVE_VERIFY_MARKER);

    expect(coldStdoutText).not.toContain(WORKER_SECRET);
    expect(coldStderrText).not.toContain(WORKER_SECRET);
    expect(coldReportText).not.toContain(WORKER_SECRET);
    expect(coldPrText).not.toContain(WORKER_SECRET);

    // --- 2. Warm repeat remote run (cache hit) ---
    const warmOutDir = path.join(makeTempDir('openpeach-e2e-out-warm-'), 'out');
    const warmStdout: string[] = [];
    const warmStderr: string[] = [];
    const warmSpy = createSpyFetch();

    const warmExitCode = await runVerifyCommand(
      [
        '--native',
        '--remote',
        worker.url,
        '--token',
        WORKER_SECRET,
        '--out',
        warmOutDir,
        projectDir,
      ],
      {
        cwd: projectDir,
        env: {},
        stdout: (line) => warmStdout.push(line),
        stderr: (line) => warmStderr.push(line),
        createRemoteBackend: ({ remoteUrl, token }) =>
          new RemoteMacVerifyBackend({
            remoteUrl,
            token,
            fetchImpl: warmSpy.fetchImpl,
            registerSigint: false,
          }),
      },
    );

    expect(warmExitCode).toBe(0);

    // Verify HEAD /v1/cache/:hash hit (200) and POST /v1/jobs used application/json (no tarball upload!)
    const warmHead = warmSpy.calls.find(
      (c) => c.method === 'HEAD' && c.pathname.startsWith('/v1/cache/'),
    );
    expect(warmHead?.status).toBe(200);

    const warmPost = warmSpy.calls.find(
      (c) => c.method === 'POST' && c.pathname === '/v1/jobs',
    );
    expect(warmPost?.status).toBe(202);
    expect(warmPost?.requestContentType).toContain('application/json');
    expect((warmPost?.responseJson as { cacheHit?: boolean })?.cacheHit).toBe(true);

    // Verify exact same cached workspace directory was reused on the worker
    expect(invocations).toHaveLength(2);
    expect(invocations[1]!.req.projectDir).toBe(invocations[0]!.req.projectDir);

    // Non-JSON mode streams progress events to stderr and prints human summary to stdout
    const warmStderrText = warmStderr.join('\n');
    const warmStdoutText = warmStdout.join('\n');
    expect(warmStderrText).toContain('cache hit');
    expect(warmStderrText).toContain('[verify:build]');
    expect(warmStdoutText).toContain('OpenPeach Native Verify: PASS (ios, remote)');
    expect(warmStdoutText).not.toContain(WORKER_SECRET);
    expect(warmStderrText).not.toContain(WORKER_SECRET);
  });

  test('auth failure: rejects wrong token and missing token with zero secret leak', async () => {
    const projectDir = createFixtureProject();
    const cacheDir = makeTempDir('openpeach-e2e-auth-cache-');
    const { backend, invocations } = createDeterministicE2eBackend();

    const worker = trackServer(
      startWorkerServer({
        host: '127.0.0.1',
        port: 0,
        token: WORKER_SECRET,
        cacheDir,
        backend,
      }),
    );

    // 1. Direct /v1/health auth enforcement (401 missing, 403 invalid)
    const missingAuthRes = await fetch(`${worker.url}/v1/health`);
    expect(missingAuthRes.status).toBe(401);

    const wrongAuthRes = await fetch(`${worker.url}/v1/health`, {
      headers: { Authorization: `Bearer ${WRONG_SECRET}` },
    });
    expect(wrongAuthRes.status).toBe(403);

    // 2. CLI run with missing --token exits 2
    const missingStdout: string[] = [];
    const missingStderr: string[] = [];
    const missingCode = await runVerifyCommand(
      ['--native', '--remote', worker.url, projectDir],
      {
        cwd: projectDir,
        env: {},
        stdout: (line) => missingStdout.push(line),
        stderr: (line) => missingStderr.push(line),
      },
    );
    expect(missingCode).toBe(2);
    expect(missingStderr.join('\n')).toContain('OPENPEACH_WORKER_TOKEN');

    // 3. CLI run with wrong --token fails against real loopback worker and never leaks token
    const wrongOutDir = path.join(makeTempDir('openpeach-e2e-auth-out-'), 'out');
    const wrongStdout: string[] = [];
    const wrongStderr: string[] = [];
    const wrongSpy = createSpyFetch();

    const wrongCode = await runVerifyCommand(
      [
        '--native',
        '--remote',
        worker.url,
        '--token',
        WRONG_SECRET,
        '--out',
        wrongOutDir,
        projectDir,
      ],
      {
        cwd: projectDir,
        env: {},
        stdout: (line) => wrongStdout.push(line),
        stderr: (line) => wrongStderr.push(line),
        createRemoteBackend: ({ remoteUrl, token }) =>
          new RemoteMacVerifyBackend({
            remoteUrl,
            token,
            fetchImpl: wrongSpy.fetchImpl,
            registerSigint: false,
          }),
      },
    );

    expect(wrongCode).toBe(2);
    expect(invocations).toHaveLength(0);

    const headCall = wrongSpy.calls.find(
      (c) => c.method === 'HEAD' && c.pathname.startsWith('/v1/cache/'),
    );
    expect(headCall?.status).toBe(403);

    const combinedOut = `${wrongStdout.join('\n')}\n${wrongStderr.join('\n')}`;
    expect(combinedOut).toContain('403');
    expect(combinedOut).not.toContain(WRONG_SECRET);
    expect(combinedOut).not.toContain(WORKER_SECRET);
  });

  test('performance budget failure: exits 1, sets passed=false, and renders violations in --pr-comment markdown', async () => {
    const projectDir = createFixtureProject();
    const cacheDir = makeTempDir('openpeach-e2e-budget-cache-');
    const { backend } = createDeterministicE2eBackend({
      performanceMetrics: {
        coldLaunchMs: 920,
        peakMemoryMb: 384.5,
        avgFps: 41.2,
        hitchRatioPercent: 1.2,
        cpuPeakPercent: 54.0,
        templateUsed: 'Allocations',
      },
    });

    const worker = trackServer(
      startWorkerServer({
        host: '127.0.0.1',
        port: 0,
        token: WORKER_SECRET,
        cacheDir,
        backend,
      }),
    );

    const outDir = path.join(makeTempDir('openpeach-e2e-budget-out-'), 'out');
    const prPath = path.join(makeTempDir('openpeach-e2e-budget-pr-'), 'pr.md');
    const stdout: string[] = [];
    const stderr: string[] = [];

    const exitCode = await runVerifyCommand(
      [
        '--native',
        '--remote',
        worker.url,
        '--token',
        WORKER_SECRET,
        '--profile',
        'Allocations',
        '--budget-memory-mb',
        '256',
        '--budget-min-fps',
        '55',
        '--out',
        outDir,
        '--pr-comment',
        prPath,
        '--json',
        projectDir,
      ],
      {
        cwd: projectDir,
        env: {},
        stdout: (line) => stdout.push(line),
        stderr: (line) => stderr.push(line),
      },
    );

    expect(exitCode).toBe(1);

    const report = JSON.parse(stdout.join('\n')) as NativeVerifyReport;
    expect(report.passed).toBe(false);
    expect(report.executionMode).toBe('remote');
    expect(report.performance?.budget.passed).toBe(false);
    expect(report.performance?.budget.violations).toEqual([
      { metric: 'peakMemoryMb', observed: 384.5, limit: 256, unit: 'MB' },
      { metric: 'avgFps', observed: 41.2, limit: 55, unit: 'fps' },
    ]);

    const prMarkdown = fs.readFileSync(prPath, 'utf8');
    expect(prMarkdown).toContain(OPENPEACH_NATIVE_VERIFY_MARKER);
    expect(prMarkdown).toContain('peakMemoryMb');
    expect(prMarkdown).toContain('avgFps');
    expect(prMarkdown).toContain('384.5');
    expect(prMarkdown).toContain('41.2');
    expect(prMarkdown).not.toContain(WORKER_SECRET);
  });

  test('OS events & .oprec replay pass-through propagate end-to-end from CLI / RemoteMacVerifyBackend -> Worker -> Backend', async () => {
    const projectDir = createFixtureProject();
    const cacheDir = makeTempDir('openpeach-e2e-events-cache-');
    const { backend, invocations } = createDeterministicE2eBackend();

    const worker = trackServer(
      startWorkerServer({
        host: '127.0.0.1',
        port: 0,
        token: WORKER_SECRET,
        cacheDir,
        backend,
      }),
    );

    const expectedOsEvents: NativeOsEventSpec[] = [
      { kind: 'openurl', url: 'myapp://detail/42' },
      { kind: 'location', lat: 37.7749, lon: -122.4194 },
      { kind: 'privacy', action: 'grant', service: 'photos' },
      { kind: 'push', payload: { aps: { alert: 'Hello E2E' } } },
    ];

    // 1. CLI -> RemoteMacVerifyBackend -> Worker -> Backend for --replay, --os-event, and --replay-speed
    const cliOutDir = path.join(makeTempDir('openpeach-e2e-events-out-'), 'out');
    const cliStdout: string[] = [];
    const cliStderr: string[] = [];
    const oprecPath = path.join(projectDir, 'flows', 'demo.oprec');

    const cliExitCode = await runVerifyCommand(
      [
        '--native',
        '--remote',
        worker.url,
        '--token',
        WORKER_SECRET,
        '--replay',
        oprecPath,
        '--os-event',
        'openurl:myapp://detail/42',
        '--os-event',
        'location:37.7749,-122.4194',
        '--os-event',
        'privacy:grant:photos',
        '--os-event',
        'push:{"aps":{"alert":"Hello E2E"}}',
        '--replay-speed',
        '2',
        '--out',
        cliOutDir,
        '--json',
        projectDir,
      ],
      {
        cwd: projectDir,
        env: {},
        stdout: (line) => cliStdout.push(line),
        stderr: (line) => cliStderr.push(line),
      },
    );

    expect(cliExitCode).toBe(0);
    expect(cliStderr).toHaveLength(0);
    expect(invocations).toHaveLength(1);
    const firstReq = invocations[0]!.req;
    expect(firstReq.osEvents).toEqual(expectedOsEvents);
    expect(firstReq.replaySpeed).toBe(2);
    expect(firstReq.oprecPath).toBe(
      path.join(fs.realpathSync(firstReq.projectDir), 'flows', 'demo.oprec'),
    );
    expect(fs.existsSync(firstReq.oprecPath!)).toBe(true);
    expect(fs.readFileSync(firstReq.oprecPath!, 'utf8')).toContain('myapp://home');

    const cliReport = JSON.parse(cliStdout.join('\n')) as NativeVerifyReport;
    expect(cliReport.passed).toBe(true);
    expect(cliReport.replay?.executedActions).toBe(2);

    // 2. RemoteMacVerifyBackend -> Worker -> Backend with workspace-relative oprecPath
    //    Worker resolves & confines oprecPath inside the extracted workspace so backend can read it
    const replayOutDir = path.join(makeTempDir('openpeach-e2e-replay-out-'), 'out');
    const remoteClient = new RemoteMacVerifyBackend({
      remoteUrl: worker.url,
      token: WORKER_SECRET,
      registerSigint: false,
    });

    const replayReport = await remoteClient.verify({
      projectDir,
      platform: 'ios',
      profile: false,
      oprecPath: 'flows/demo.oprec',
      replaySpeed: 1.5,
      osEvents: expectedOsEvents,
      outDir: replayOutDir,
    });

    expect(replayReport.passed).toBe(true);
    expect(replayReport.replay?.executedActions).toBe(2);
    expect(invocations).toHaveLength(2);

    const secondReq = invocations[1]!.req;
    expect(secondReq.osEvents).toEqual(expectedOsEvents);
    expect(secondReq.replaySpeed).toBe(1.5);
    expect(secondReq.oprecPath).toBe(
      path.join(fs.realpathSync(secondReq.projectDir), 'flows', 'demo.oprec'),
    );
    expect(fs.existsSync(secondReq.oprecPath!)).toBe(true);
    expect(fs.readFileSync(secondReq.oprecPath!, 'utf8')).toContain('myapp://home');

    // 3. Path-traversal oprecPath is rejected by worker confinement with HTTP 400
    let traversalErr: unknown;
    try {
      await remoteClient.verify({
        projectDir,
        platform: 'ios',
        profile: false,
        oprecPath: '../escape.oprec',
        outDir: replayOutDir,
      });
    } catch (err) {
      traversalErr = err;
    }
    expect(traversalErr).toBeInstanceOf(RemoteMacClientError);
    expect((traversalErr as RemoteMacClientError).code).toBe('BAD_REQUEST');
    expect((traversalErr as RemoteMacClientError).statusCode).toBe(400);
  });

  test('cancellation: aborting in-flight remote job sends DELETE /v1/jobs/:id, aborts backend, and unpins cache', async () => {
    const projectDir = createFixtureProject();
    const cacheDir = makeTempDir('openpeach-e2e-cancel-cache-');

    let resolveBackendStarted!: () => void;
    const backendStarted = new Promise<void>((resolve) => {
      resolveBackendStarted = resolve;
    });

    let resolveBackendAborted!: () => void;
    const backendAborted = new Promise<void>((resolve) => {
      resolveBackendAborted = resolve;
    });

    const { backend, invocations } = createDeterministicE2eBackend({
      onStart: async ({ signal, markAborted }) => {
        resolveBackendStarted();
        await new Promise<void>((_resolve, reject) => {
          const onAbort = () => {
            markAborted();
            resolveBackendAborted();
            reject(new Error('Cancelled by test'));
          };
          if (signal?.aborted) {
            onAbort();
            return;
          }
          signal?.addEventListener('abort', onAbort, { once: true });
        });
      },
    });

    const worker = trackServer(
      startWorkerServer({
        host: '127.0.0.1',
        port: 0,
        token: WORKER_SECRET,
        cacheDir,
        backend,
      }),
    );

    const spy = createSpyFetch();
    const remoteClient = new RemoteMacVerifyBackend({
      remoteUrl: worker.url,
      token: WORKER_SECRET,
      fetchImpl: spy.fetchImpl,
      registerSigint: false,
    });

    let resolveStreamActive!: () => void;
    const streamActive = new Promise<void>((resolve) => {
      resolveStreamActive = resolve;
    });

    const controller = new AbortController();
    const outDir = path.join(makeTempDir('openpeach-e2e-cancel-out-'), 'out');

    const verifyPromise = remoteClient.verify(
      {
        projectDir,
        platform: 'ios',
        profile: false,
        outDir,
        signal: controller.signal,
      },
      (evt) => {
        if (evt.phase === 'build') {
          resolveStreamActive();
        }
      },
    );

    // Wait until the worker has started the backend AND the client has received jobId + first NDJSON frame
    await Promise.all([backendStarted, streamActive]);

    // While in-flight, the workspace hash and DerivedData key MUST be pinned
    const statsWhileRunning = worker.cacheManager.getStats();
    expect(statsWhileRunning.pinnedCount).toBeGreaterThanOrEqual(1);

    // Abort from the client side
    controller.abort();

    let caughtError: unknown;
    try {
      await verifyPromise;
    } catch (err) {
      caughtError = err;
    }

    expect(caughtError).toBeInstanceOf(RemoteMacClientError);
    expect((caughtError as RemoteMacClientError).code).toBe('ABORTED');

    // Wait for worker-side abort handler to observe cancellation
    await backendAborted;
    expect(invocations).toHaveLength(1);
    expect(invocations[0]!.aborted).toBe(true);

    // Verify DELETE /v1/jobs/:id was issued and returned cancelled status
    const deleteCall = spy.calls.find(
      (c) => c.method === 'DELETE' && /^\/v1\/jobs\/[^/]+$/.test(c.pathname),
    );
    expect(deleteCall?.status).toBe(200);
    expect((deleteCall?.responseJson as { status?: string })?.status).toBe('cancelled');

    // Verify worker unpinned all cache keys cleanly
    const statsAfterCancel = worker.cacheManager.getStats();
    expect(statsAfterCancel.pinnedCount).toBe(0);
  });
});
