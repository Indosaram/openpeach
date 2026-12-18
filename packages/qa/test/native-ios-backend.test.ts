import { afterEach, describe, expect, test } from 'bun:test';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  BUILD_STAMP_FILENAME,
  DEFAULT_LOG_MAX_LINES,
  DEFAULT_XCODEBUILD_MAX_OUTPUT_BYTES,
  DefaultProcessRunner,
  IosNativeVerifyBackend,
  WarmSimulatorPool,
  captureBoundedLogsAndCrashes,
  computeLockfileHash,
  computeLogicalDerivedDataKey,
  computeProjectSourceHash,
  detectIosBuildTarget,
  injectOsEvent,
  resolveIosScheme,
  scanCrashReports,
  writeBuildStamp,
  type OpenPeachBuildStamp,
  type ProcessRunOptions,
  type ProcessRunResult,
  type ProcessRunner,
} from '../src/native-ios-backend';
import type {
  NativeOprecReplayer,
  NativeProfiler,
  NativeVerifyProgressEvent,
} from '../src/native-verify-types';
import type { OracleGradeReport } from '../src/simctl-oracle';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

interface RecordedInvocation {
  cmd: string;
  args: string[];
  opts?: ProcessRunOptions;
}

function makeMockRunner(
  handler: (
    cmd: string,
    args: string[],
    opts?: ProcessRunOptions,
  ) => Partial<ProcessRunResult> | Promise<Partial<ProcessRunResult>>,
): { runner: ProcessRunner; calls: RecordedInvocation[] } {
  const calls: RecordedInvocation[] = [];
  const runner: ProcessRunner = {
    async run(cmd, args, opts) {
      calls.push({ cmd, args: [...args], opts });
      const res = await handler(cmd, args, opts);
      return {
        exitCode: res.exitCode ?? 0,
        stdout: res.stdout ?? '',
        stderr: res.stderr ?? '',
        timedOut: res.timedOut ?? false,
        aborted: res.aborted ?? false,
        truncated: res.truncated,
        durationMs: res.durationMs ?? 5,
      };
    },
  };
  return { runner, calls };
}

const SAMPLE_SIMCTL_DEVICES_JSON = JSON.stringify({
  devices: {
    'com.apple.CoreSimulator.SimRuntime.iOS-18-2': [
      {
        udid: 'UDID-SHUTDOWN-16',
        name: 'iPhone 16',
        state: 'Shutdown',
        isAvailable: true,
        deviceTypeIdentifier: 'com.apple.CoreSimulator.SimDeviceType.iPhone-16',
      },
      {
        udid: 'UDID-BOOTED-16PRO',
        name: 'iPhone 16 Pro',
        state: 'Booted',
        isAvailable: true,
        deviceTypeIdentifier: 'com.apple.CoreSimulator.SimDeviceType.iPhone-16-Pro',
      },
    ],
  },
});

const SAMPLE_SHUTDOWN_ONLY_JSON = JSON.stringify({
  devices: {
    'com.apple.CoreSimulator.SimRuntime.iOS-18-2': [
      {
        udid: 'UDID-SHUTDOWN-ONLY',
        name: 'iPhone 16',
        state: 'Shutdown',
        isAvailable: true,
        deviceTypeIdentifier: 'com.apple.CoreSimulator.SimDeviceType.iPhone-16',
      },
    ],
  },
});

function createFakeIosProject(rootDir: string, opts?: { useWorkspace?: boolean; reactNative?: boolean }): void {
  const base = opts?.reactNative ? path.join(rootDir, 'ios') : rootDir;
  mkdirSync(base, { recursive: true });
  mkdirSync(path.join(base, 'MyApp.xcodeproj'), { recursive: true });
  writeFileSync(path.join(base, 'MyApp.xcodeproj', 'project.pbxproj'), '// fake pbxproj\n');
  if (opts?.useWorkspace) {
    mkdirSync(path.join(base, 'MyApp.xcworkspace'), { recursive: true });
    writeFileSync(path.join(base, 'MyApp.xcworkspace', 'contents.xcworkspacedata'), '<Workspace/>');
  }
  writeFileSync(path.join(rootDir, 'App.swift'), 'import SwiftUI\nstruct AppView {}\n');
  writeFileSync(path.join(rootDir, 'Podfile.lock'), 'PODS:\n  - Yoga (1.0.0)\n');
}

// ---------------------------------------------------------------------------
// 1. Project Auto-Detection & Scheme Resolution
// ---------------------------------------------------------------------------

describe('detectIosBuildTarget & resolveIosScheme', () => {
  test('prefers .xcworkspace over .xcodeproj in project root', () => {
    const dir = makeTempDir('ios-detect-ws-');
    createFakeIosProject(dir, { useWorkspace: true });

    const target = detectIosBuildTarget(dir);
    expect(target.kind).toBe('workspace');
    expect(target.xcodebuildFlag).toBe('-workspace');
    expect(target.projectFileName).toBe('MyApp.xcworkspace');
    expect(target.path).toBe(path.join(dir, 'MyApp.xcworkspace'));
  });

  test('detects .xcodeproj when no .xcworkspace is present and skips Pods.xcodeproj', () => {
    const dir = makeTempDir('ios-detect-proj-');
    mkdirSync(path.join(dir, 'Pods.xcodeproj'), { recursive: true });
    mkdirSync(path.join(dir, 'Landmarks.xcodeproj'), { recursive: true });

    const target = detectIosBuildTarget(dir);
    expect(target.kind).toBe('project');
    expect(target.xcodebuildFlag).toBe('-project');
    expect(target.projectFileName).toBe('Landmarks.xcodeproj');
  });

  test('detects React Native / Expo project inside <projectDir>/ios', () => {
    const dir = makeTempDir('ios-detect-rn-');
    writeFileSync(path.join(dir, 'package.json'), '{"name":"rn-app"}');
    createFakeIosProject(dir, { reactNative: true, useWorkspace: true });

    const target = detectIosBuildTarget(dir);
    expect(target.kind).toBe('workspace');
    expect(target.buildRootDir).toBe(path.join(dir, 'ios'));
    expect(target.projectFileName).toBe('MyApp.xcworkspace');
  });

  test('fails fast with actionable error for bare Package.swift libraries', () => {
    const dir = makeTempDir('ios-detect-spm-');
    writeFileSync(path.join(dir, 'Package.swift'), '// swift-tools-version:5.9\n');

    expect(() => detectIosBuildTarget(dir)).toThrow(/Package\.swift.*iOS app target/i);
  });

  test('resolveIosScheme parses xcodebuild -list -json even with leading warnings', async () => {
    const dir = makeTempDir('ios-scheme-');
    createFakeIosProject(dir);
    const target = detectIosBuildTarget(dir);

    const { runner, calls } = makeMockRunner(() => ({
      stdout: `2026-12-18 warning: something\n${JSON.stringify({
        project: { name: 'MyApp', schemes: ['MyAppTests', 'MyApp'] },
      })}`,
    }));

    const scheme = await resolveIosScheme(target, runner);
    expect(scheme).toBe('MyApp');
    expect(calls.length).toBe(1);
    expect(calls[0]!.args).toEqual(['-project', target.path, '-list', '-json']);
  });
});

// ---------------------------------------------------------------------------
// 2. Logical DerivedData Key Stability Across Workspace Paths
// ---------------------------------------------------------------------------

describe('computeLogicalDerivedDataKey & source hashing', () => {
  test('produces identical logical DerivedData key across different workspace paths', () => {
    const dirA = makeTempDir('ios-ws-a-');
    const dirB = makeTempDir('ios-ws-b-');
    createFakeIosProject(dirA);
    createFakeIosProject(dirB);

    const targetA = detectIosBuildTarget(dirA);
    const targetB = detectIosBuildTarget(dirB);

    const keyA = computeLogicalDerivedDataKey(
      targetA.projectFileName,
      'MyApp',
      computeLockfileHash(dirA, targetA),
    );
    const keyB = computeLogicalDerivedDataKey(
      targetB.projectFileName,
      'MyApp',
      computeLockfileHash(dirB, targetB),
    );

    expect(keyA).toBe(keyB);
    expect(computeProjectSourceHash(dirA)).toBe(computeProjectSourceHash(dirB));

    // Modifying lockfile changes logical DerivedData key
    writeFileSync(path.join(dirB, 'Podfile.lock'), 'PODS:\n  - Yoga (2.0.0)\n');
    const keyBUpdated = computeLogicalDerivedDataKey(
      targetB.projectFileName,
      'MyApp',
      computeLockfileHash(dirB, targetB),
    );
    expect(keyBUpdated).not.toBe(keyA);
  });

  test('computeProjectSourceHash ignores excluded directories (.git, node_modules, DerivedData)', () => {
    const dirA = makeTempDir('ios-hash-a-');
    const dirB = makeTempDir('ios-hash-b-');
    createFakeIosProject(dirA);
    createFakeIosProject(dirB);

    mkdirSync(path.join(dirB, 'node_modules', 'pkg'), { recursive: true });
    writeFileSync(path.join(dirB, 'node_modules', 'pkg', 'index.js'), 'export default 1;');
    mkdirSync(path.join(dirB, '.git'), { recursive: true });
    writeFileSync(path.join(dirB, '.git', 'HEAD'), 'ref: refs/heads/main\n');

    expect(computeProjectSourceHash(dirA)).toBe(computeProjectSourceHash(dirB));
  });
});

// ---------------------------------------------------------------------------
// 3. WarmSimulatorPool (Reuse, Boot, Serialization & Release on Error)
// ---------------------------------------------------------------------------

describe('WarmSimulatorPool', () => {
  test('reuses already-booted simulator without calling simctl boot', async () => {
    const { runner, calls } = makeMockRunner((cmd, args) => {
      if (cmd === 'xcrun' && args[1] === 'list') {
        return { stdout: SAMPLE_SIMCTL_DEVICES_JSON };
      }
      return { exitCode: 0 };
    });

    const pool = new WarmSimulatorPool(runner);
    const lease = await pool.acquire();
    expect(lease.device.udid).toBe('UDID-BOOTED-16PRO');
    expect(lease.reusedWarm).toBe(true);
    expect(calls.some((c) => c.args[1] === 'boot')).toBe(false);

    lease.setTargetBundleId('com.example.MyApp');
    await lease.release();

    expect(
      calls.some(
        (c) =>
          c.cmd === 'xcrun' &&
          c.args.join(' ') === 'simctl status_bar UDID-BOOTED-16PRO clear',
      ),
    ).toBe(true);
    expect(
      calls.some(
        (c) =>
          c.cmd === 'xcrun' &&
          c.args.join(' ') === 'simctl terminate UDID-BOOTED-16PRO com.example.MyApp',
      ),
    ).toBe(true);
  });

  test('boots shutdown simulator once and reuses warm on second acquire', async () => {
    let booted = false;
    const { runner, calls } = makeMockRunner((cmd, args) => {
      if (cmd === 'xcrun' && args[1] === 'list') {
        return {
          stdout: JSON.stringify({
            devices: {
              'com.apple.CoreSimulator.SimRuntime.iOS-18-2': [
                {
                  udid: 'UDID-SHUTDOWN-ONLY',
                  name: 'iPhone 16',
                  state: booted ? 'Booted' : 'Shutdown',
                  isAvailable: true,
                  deviceTypeIdentifier: 'com.apple.CoreSimulator.SimDeviceType.iPhone-16',
                },
              ],
            },
          }),
        };
      }
      if (cmd === 'xcrun' && args[1] === 'boot') {
        booted = true;
      }
      return { exitCode: 0 };
    });

    const pool = new WarmSimulatorPool(runner);
    const lease1 = await pool.acquire();
    expect(lease1.reusedWarm).toBe(false);
    expect(calls.filter((c) => c.args[1] === 'boot').length).toBe(1);
    expect(calls.filter((c) => c.args[1] === 'bootstatus').length).toBe(1);
    await lease1.release();

    const lease2 = await pool.acquire();
    expect(lease2.reusedWarm).toBe(true);
    expect(calls.filter((c) => c.args[1] === 'boot').length).toBe(1);
    await lease2.release();
  });

  test('reboots simulator when externally shut down after prior warm acquire (no stale warmBootedUdids)', async () => {
    let booted = false;
    const { runner, calls } = makeMockRunner((cmd, args) => {
      if (cmd === 'xcrun' && args[1] === 'list') {
        return {
          stdout: JSON.stringify({
            devices: {
              'com.apple.CoreSimulator.SimRuntime.iOS-18-2': [
                {
                  udid: 'UDID-SHUTDOWN-ONLY',
                  name: 'iPhone 16',
                  state: booted ? 'Booted' : 'Shutdown',
                  isAvailable: true,
                  deviceTypeIdentifier: 'com.apple.CoreSimulator.SimDeviceType.iPhone-16',
                },
              ],
            },
          }),
        };
      }
      if (cmd === 'xcrun' && args[1] === 'boot') {
        booted = true;
      }
      return { exitCode: 0 };
    });

    const pool = new WarmSimulatorPool(runner);
    const lease1 = await pool.acquire();
    expect(lease1.reusedWarm).toBe(false);
    expect(calls.filter((c) => c.args[1] === 'boot').length).toBe(1);
    await lease1.release();

    // Simulate external `xcrun simctl shutdown`
    booted = false;

    const lease2 = await pool.acquire();
    expect(lease2.reusedWarm).toBe(false);
    expect(lease2.device.state).toBe('Booted');
    expect(calls.filter((c) => c.args[1] === 'boot').length).toBe(2);
    await lease2.release();
  });

  test('contended waiter reuses simulator just booted by first caller without double-booting', async () => {
    let booted = false;
    const { runner, calls } = makeMockRunner(async (cmd, args) => {
      if (cmd === 'xcrun' && args[1] === 'list') {
        return {
          stdout: JSON.stringify({
            devices: {
              'com.apple.CoreSimulator.SimRuntime.iOS-18-2': [
                {
                  udid: 'UDID-CONTENDED',
                  name: 'iPhone 16',
                  state: booted ? 'Booted' : 'Shutdown',
                  isAvailable: true,
                  deviceTypeIdentifier: 'com.apple.CoreSimulator.SimDeviceType.iPhone-16',
                },
              ],
            },
          }),
        };
      }
      if (cmd === 'xcrun' && args[1] === 'boot') {
        await new Promise((r) => setTimeout(r, 40));
        booted = true;
      }
      return { exitCode: 0 };
    });

    const pool = new WarmSimulatorPool(runner);
    const p1 = pool.acquire().then(async (lease) => {
      expect(lease.reusedWarm).toBe(false);
      await lease.release();
    });
    // Start second acquire while first is still booting so both selectDevice() see 'Shutdown'
    await new Promise((r) => setTimeout(r, 10));
    const p2 = pool.acquire().then(async (lease) => {
      expect(lease.reusedWarm).toBe(true);
      expect(lease.device.state).toBe('Booted');
      await lease.release();
    });

    await Promise.all([p1, p2]);
    expect(calls.filter((c) => c.args[1] === 'boot').length).toBe(1);
  });

  test('serializes concurrent leases on the same UDID and releases cleanly on error', async () => {
    const { runner } = makeMockRunner((cmd, args) => {
      if (cmd === 'xcrun' && args[1] === 'list') {
        return { stdout: SAMPLE_SIMCTL_DEVICES_JSON };
      }
      return { exitCode: 0 };
    });

    const pool = new WarmSimulatorPool(runner);
    const events: string[] = [];

    const task1 = (async () => {
      const lease = await pool.acquire();
      events.push('task1:acquired');
      try {
        await new Promise((r) => setTimeout(r, 40));
        events.push('task1:throwing');
        throw new Error('simulated failure');
      } finally {
        await lease.release({ bundleId: 'com.example.App1' });
        events.push('task1:released');
      }
    })();

    // Give task1 a microtask tick to acquire first
    await new Promise((r) => setTimeout(r, 5));

    const task2 = (async () => {
      const lease = await pool.acquire();
      events.push('task2:acquired');
      await lease.release({ bundleId: 'com.example.App2' });
      events.push('task2:released');
    })();

    await expect(task1).rejects.toThrow('simulated failure');
    await task2;

    expect(events).toEqual([
      'task1:acquired',
      'task1:throwing',
      'task1:released',
      'task2:acquired',
      'task2:released',
    ]);
  });
});

// ---------------------------------------------------------------------------
// 4. OS Event Injection
// ---------------------------------------------------------------------------

describe('injectOsEvent', () => {
  test('dispatches openurl, location, privacy, and push (cleaning temp JSON file)', async () => {
    let observedPushPath = '';
    let observedPushPayload = '';

    const { runner, calls } = makeMockRunner((cmd, args) => {
      if (cmd === 'xcrun' && args[1] === 'push') {
        observedPushPath = args[4]!;
        observedPushPayload = readFileSync(observedPushPath, 'utf8');
      }
      return { exitCode: 0 };
    });

    await injectOsEvent('UDID-1', 'com.example.App', { kind: 'openurl', url: 'myapp://home' }, runner);
    await injectOsEvent('UDID-1', 'com.example.App', { kind: 'location', lat: 37.3318, lon: -122.0312 }, runner);
    await injectOsEvent(
      'UDID-1',
      'com.example.App',
      { kind: 'privacy', action: 'grant', service: 'photos' },
      runner,
    );
    await injectOsEvent(
      'UDID-1',
      'com.example.App',
      { kind: 'push', payload: { aps: { alert: 'Hello' } } },
      runner,
    );

    expect(calls[0]!.args).toEqual(['simctl', 'openurl', 'UDID-1', 'myapp://home']);
    expect(calls[1]!.args).toEqual(['simctl', 'location', 'UDID-1', 'set', '37.3318,-122.0312']);
    expect(calls[2]!.args).toEqual(['simctl', 'privacy', 'UDID-1', 'grant', 'photos', 'com.example.App']);
    expect(calls[3]!.args.slice(0, 4)).toEqual(['simctl', 'push', 'UDID-1', 'com.example.App']);
    expect(JSON.parse(observedPushPayload)).toEqual({ aps: { alert: 'Hello' } });
    expect(existsSync(observedPushPath)).toBe(false);
  });

  test('cleans up temp push JSON even when simctl push fails', async () => {
    let observedPushPath = '';
    const { runner } = makeMockRunner((_cmd, args) => {
      observedPushPath = args[4]!;
      return { exitCode: 1, stderr: 'push failed' };
    });

    await expect(
      injectOsEvent('UDID-1', 'com.example.App', { kind: 'push', payload: { aps: {} } }, runner),
    ).rejects.toThrow(/injectOsEvent\(push\) failed/);

    expect(observedPushPath.length).toBeGreaterThan(0);
    expect(existsSync(observedPushPath)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// 5. Bounded Log & Crash Capture
// ---------------------------------------------------------------------------

describe('captureBoundedLogsAndCrashes & scanCrashReports', () => {
  test('caps log lines at 200 and matches .crash/.ips reports by filename and IPS JSON header', async () => {
    const diagDir = makeTempDir('ios-diag-');
    const launchStartMs = Date.now() - 5_000;

    // 1. Matching .crash by executable name (newer than launchStartMs)
    const crashByName = path.join(diagDir, 'MyApp-2026-12-18-133000.crash');
    writeFileSync(crashByName, 'Process: MyApp [1234]\n');

    // 2. Matching .ips by bundleID in JSON header (different filename)
    const crashByIpsHeader = path.join(diagDir, 'WorkerProcess-2026-12-18-133001.ips');
    writeFileSync(
      crashByIpsHeader,
      `${JSON.stringify({ app_name: 'OtherName', bundleID: 'com.example.MyApp' })}\n{"payload":true}\n`,
    );

    // 3. Old crash (mtime older than launchStartMs) — must be ignored
    const oldCrash = path.join(diagDir, 'MyApp-2026-01-01-000000.ips');
    writeFileSync(oldCrash, `${JSON.stringify({ bundleID: 'com.example.MyApp' })}\n`);
    const oldDate = new Date(launchStartMs - 60_000);
    utimesSync(oldCrash, oldDate, oldDate);

    // 4. Unrelated app crash — must be ignored
    const unrelated = path.join(diagDir, 'Safari-2026-12-18-133002.ips');
    writeFileSync(unrelated, `${JSON.stringify({ bundleID: 'com.apple.mobilesafari' })}\n`);

    const manyLines = Array.from({ length: 350 }, (_, i) =>
      i % 50 === 0
        ? `2026-12-18 13:30:00.000 E MyApp[1234:5678] Error line ${i}`
        : `2026-12-18 13:30:00.000 Df MyApp[1234:5678] Info line ${i}`,
    ).join('\n');

    const { runner, calls } = makeMockRunner(() => ({ stdout: manyLines }));

    const summary = await captureBoundedLogsAndCrashes({
      udid: 'UDID-1',
      executableName: 'MyApp',
      bundleId: 'com.example.MyApp',
      launchStartMs,
      diagnosticReportsDir: diagDir,
      runner,
    });

    expect(calls[0]!.args).toEqual([
      'simctl',
      'spawn',
      'UDID-1',
      'log',
      'show',
      '--last',
      '2m',
      '--predicate',
      'process == "MyApp"',
      '--style',
      'compact',
    ]);
    expect(calls[0]!.opts?.timeoutMs).toBe(10_000);
    expect(calls[0]!.opts?.maxOutputBytes).toBe(64 * 1024);

    expect(summary.logExcerpt.length).toBe(DEFAULT_LOG_MAX_LINES);
    expect(summary.errorCount).toBe(4); // lines 0, 50, 100, 150 within first 200 lines
    expect(summary.crashCount).toBe(2);
    expect(summary.crashes).toContain(crashByName);
    expect(summary.crashes).toContain(crashByIpsHeader);
    expect(summary.crashes).not.toContain(oldCrash);
    expect(summary.crashes).not.toContain(unrelated);
  });

  test('scanCrashReports returns empty array when diagnosticReportsDir does not exist', () => {
    const res = scanCrashReports({
      diagnosticReportsDir: path.join(tmpdir(), 'nonexistent-diag-dir-xyz'),
      launchStartMs: Date.now(),
      executableName: 'MyApp',
      bundleId: 'com.example.MyApp',
    });
    expect(res).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// 6. IosNativeVerifyBackend End-to-End Flow, Cache Hit & Failure Modes
// ---------------------------------------------------------------------------

describe('IosNativeVerifyBackend', () => {
  test('non-macOS isAvailable() returns actionable --remote reason and verify() fails fast', async () => {
    const { runner } = makeMockRunner(() => ({ exitCode: 0 }));
    const backend = new IosNativeVerifyBackend({ runner, platform: 'linux' });

    const avail = await backend.isAvailable();
    expect(avail.ok).toBe(false);
    expect(avail.reason).toContain('--remote');

    const dir = makeTempDir('ios-non-darwin-');
    await expect(
      backend.verify({
        projectDir: dir,
        platform: 'ios',
        profile: false,
        outDir: path.join(dir, 'out'),
      }),
    ).rejects.toThrow(/--remote/);
  });

  test('happy path builds with -destination id=<udid>, runs OS events/replayer/profiler/grader, and hits cache from another path', async () => {
    const projA = makeTempDir('ios-happy-a-');
    const projB = makeTempDir('ios-happy-b-');
    const cacheRoot = makeTempDir('ios-cache-');
    const diagDir = makeTempDir('ios-diag-empty-');
    const baselineDir = makeTempDir('ios-baseline-');
    const outA = makeTempDir('ios-out-a-');
    const outB = makeTempDir('ios-out-b-');

    createFakeIosProject(projA, { useWorkspace: true });
    createFakeIosProject(projB, { useWorkspace: true });
    writeFileSync(path.join(baselineDir, 'screenshot.png'), 'fake-png');

    let xcodebuildInvocations = 0;

    const { runner, calls } = makeMockRunner((cmd, args) => {
      if (cmd === 'xcodebuild' && args.includes('-list')) {
        return {
          stdout: JSON.stringify({ workspace: { name: 'MyApp', schemes: ['MyApp'] } }),
        };
      }
      if (cmd === 'xcrun' && args[1] === 'list') {
        return { stdout: SAMPLE_SIMCTL_DEVICES_JSON };
      }
      if (cmd === 'xcodebuild' && args.includes('-derivedDataPath')) {
        xcodebuildInvocations++;
        const ddIdx = args.indexOf('-derivedDataPath');
        const ddPath = args[ddIdx + 1]!;
        const appDir = path.join(ddPath, 'Build', 'Products', 'Debug-iphonesimulator', 'MyApp.app');
        mkdirSync(appDir, { recursive: true });
        writeFileSync(path.join(appDir, 'Info.plist'), '<plist/>');
        return { exitCode: 0, durationMs: 1200 };
      }
      if (cmd === 'plutil') {
        if (args.includes('CFBundleIdentifier')) return { stdout: 'com.example.MyApp\n' };
        if (args.includes('CFBundleExecutable')) return { stdout: 'MyApp\n' };
      }
      if (cmd === 'xcrun' && args[1] === 'launch') {
        return { stdout: 'com.example.MyApp: 4242\n' };
      }
      if (cmd === 'xcrun' && args[1] === 'io' && args[3] === 'screenshot') {
        writeFileSync(args[4]!, 'fake-png');
        return { exitCode: 0 };
      }
      return { exitCode: 0 };
    });

    const profilerCalls: string[] = [];
    const mockProfiler: NativeProfiler = {
      async isAvailable() {
        return true;
      },
      async profileSession(opts) {
        profilerCalls.push(`${opts.template}:${opts.udid}:${opts.pid}`);
        writeFileSync(opts.outTracePath, 'fake-trace');
        return {
          coldLaunchMs: opts.coldLaunchMs ?? 450,
          peakMemoryMb: 120,
          avgFps: 59.5,
          hitchRatioPercent: 0.4,
          cpuPeakPercent: 28,
          tracePath: opts.outTracePath,
          templateUsed: opts.template,
        };
      },
    };

    const replayerCalls: string[] = [];
    const mockReplayer: NativeOprecReplayer = {
      async replayFile(opts) {
        replayerCalls.push(opts.oprecPath);
        await opts.injectOsEvent({ kind: 'openurl', url: 'myapp://replayed' });
        const cpPath = path.join(opts.outDir, 'checkpoint-001-step1.png');
        await opts.captureCheckpoint('step1', cpPath);
        return {
          oprecPath: opts.oprecPath,
          totalInputs: 1,
          executedActions: 1,
          skippedActions: 0,
          checkpointsCaptured: 1,
          checkpointPaths: [cpPath],
          durationMs: 50,
        };
      },
    };

    const mockVisualGrader = async (params: {
      screenName: string;
      diffHeatmapOutPath: string;
    }): Promise<OracleGradeReport> => {
      writeFileSync(params.diffHeatmapOutPath, 'fake-heatmap');
      return {
        screenName: params.screenName,
        width: 390,
        height: 844,
        diffPixels: 0,
        totalPixels: 390 * 844,
        gradedPixels: 390 * 844,
        diffPercent: 0,
        maxDiffPercent: 2,
        threshold: 5,
        passed: true,
        usedNative: false,
        diffHeatmapOutPath: params.diffHeatmapOutPath,
        timestamp: new Date().toISOString(),
      };
    };

    const backend = new IosNativeVerifyBackend({
      cacheRoot,
      runner,
      profiler: mockProfiler,
      replayer: mockReplayer,
      diagnosticReportsDir: diagDir,
      platform: 'darwin',
      visualGrader: mockVisualGrader as typeof import('../src/simctl-oracle').gradeAgainstSimulator,
      stabilizeDelayMs: 0,
    });

    const progressEvents: NativeVerifyProgressEvent[] = [];
    const report1 = await backend.verify(
      {
        projectDir: projA,
        platform: 'ios',
        profile: true,
        xctraceTemplate: 'Time Profiler',
        oprecPath: '/tmp/sample.oprec',
        baselineDir,
        osEvents: [{ kind: 'location', lat: 37.7749, lon: -122.4194 }],
        outDir: outA,
      },
      (evt) => progressEvents.push(evt),
    );

    expect(report1.passed).toBe(true);
    expect(report1.executionMode).toBe('local');
    expect(report1.build.cacheHit).toBe(false);
    expect(report1.build.bundleId).toBe('com.example.MyApp');
    expect(report1.launch.launched).toBe(true);
    expect(report1.launch.pid).toBe(4242);
    expect(report1.launch.coldLaunchMs).not.toBeNull();
    expect(report1.replay?.executedActions).toBe(1);
    expect(report1.performance?.budget.passed).toBe(true);
    expect(report1.visual?.allPassed).toBe(true);
    expect(report1.artifacts['screenshot.png']).toBe(path.join(outA, 'screenshot.png'));
    expect(report1.artifacts['profile.trace']).toBe(path.join(outA, 'profile.trace'));
    expect(report1.artifacts['checkpoint-001-step1.png']).toBeDefined();
    expect(profilerCalls).toEqual(['Time Profiler:UDID-BOOTED-16PRO:4242']);
    expect(replayerCalls).toEqual(['/tmp/sample.oprec']);
    expect(progressEvents.some((e) => e.type === 'complete')).toBe(true);

    // Verify xcodebuild flags: -destination "id=<udid>", CODE_SIGNING_ALLOWED=NO, ONLY_ACTIVE_ARCH=YES
    const buildCall = calls.find((c) => c.cmd === 'xcodebuild' && c.args.includes('-derivedDataPath'));
    expect(buildCall).toBeDefined();
    const destIdx = buildCall!.args.indexOf('-destination');
    expect(buildCall!.args[destIdx + 1]).toBe('id=UDID-BOOTED-16PRO');
    expect(buildCall!.args).toContain('CODE_SIGNING_ALLOWED=NO');
    expect(buildCall!.args).toContain('ONLY_ACTIVE_ARCH=YES');
    expect(buildCall!.opts?.maxOutputBytes).toBe(DEFAULT_XCODEBUILD_MAX_OUTPUT_BYTES);
    expect(buildCall!.opts?.outputCapMode).toBe('tail');

    // Verify .openpeach-build-stamp.json was written
    const stampPath = path.join(report1.build.derivedDataPath, BUILD_STAMP_FILENAME);
    expect(existsSync(stampPath)).toBe(true);
    const stamp = JSON.parse(readFileSync(stampPath, 'utf8')) as OpenPeachBuildStamp;
    expect(stamp.bundleId).toBe('com.example.MyApp');
    expect(stamp.executableName).toBe('MyApp');
    expect(xcodebuildInvocations).toBe(1);

    // Second run from a DIFFERENT directory with identical sources -> build stamp cache HIT!
    const report2 = await backend.verify({
      projectDir: projB,
      platform: 'ios',
      profile: false,
      outDir: outB,
    });
    expect(report2.passed).toBe(true);
    expect(report2.build.cacheHit).toBe(true);
    expect(report2.build.derivedDataPath).toBe(report1.build.derivedDataPath);
    expect(xcodebuildInvocations).toBe(1); // xcodebuild was NOT invoked a second time!
  });

  test('xcodebuild exit 65 returns passed: false with stderrSnippet and releases warm simulator lease', async () => {
    const proj = makeTempDir('ios-build-fail-');
    const cacheRoot = makeTempDir('ios-cache-fail-');
    const outDir = makeTempDir('ios-out-fail-');
    createFakeIosProject(proj);

    const { runner, calls } = makeMockRunner((cmd, args) => {
      if (cmd === 'xcrun' && args[1] === 'list') {
        return { stdout: SAMPLE_SIMCTL_DEVICES_JSON };
      }
      if (cmd === 'xcodebuild' && args.includes('-derivedDataPath')) {
        return { exitCode: 65, stderr: 'error: Compilation failed in ContentView.swift:42' };
      }
      return { exitCode: 0 };
    });

    const backend = new IosNativeVerifyBackend({
      cacheRoot,
      runner,
      platform: 'darwin',
      stabilizeDelayMs: 0,
    });

    const report = await backend.verify({
      projectDir: proj,
      platform: 'ios',
      scheme: 'MyApp',
      profile: false,
      outDir,
    });

    expect(report.passed).toBe(false);
    expect(report.build.success).toBe(false);
    expect(report.build.stderrSnippet).toContain('Compilation failed');
    expect(report.launch.launched).toBe(false);
    // Warm simulator lease was released in finally (status_bar clear called)
    expect(calls.some((c) => c.args.join(' ') === 'simctl status_bar UDID-BOOTED-16PRO clear')).toBe(
      true,
    );
  });

  test('matched .ips crash report or performance budget violation fails verification', async () => {
    const proj = makeTempDir('ios-crash-fail-');
    const cacheRoot = makeTempDir('ios-cache-crash-');
    const diagDir = makeTempDir('ios-diag-crash-');
    const outDir = makeTempDir('ios-out-crash-');
    createFakeIosProject(proj);

    const { runner } = makeMockRunner((cmd, args) => {
      if (cmd === 'xcrun' && args[1] === 'list') {
        return { stdout: SAMPLE_SIMCTL_DEVICES_JSON };
      }
      if (cmd === 'xcodebuild' && args.includes('-derivedDataPath')) {
        const ddPath = args[args.indexOf('-derivedDataPath') + 1]!;
        const appDir = path.join(ddPath, 'Build', 'Products', 'Debug-iphonesimulator', 'MyApp.app');
        mkdirSync(appDir, { recursive: true });
        writeFileSync(path.join(appDir, 'Info.plist'), '<plist/>');
        return { exitCode: 0 };
      }
      if (cmd === 'plutil') {
        if (args.includes('CFBundleIdentifier')) return { stdout: 'com.example.MyApp\n' };
        if (args.includes('CFBundleExecutable')) return { stdout: 'MyApp\n' };
      }
      if (cmd === 'xcrun' && args[1] === 'launch') {
        // Simulate an app crash report written during launch
        writeFileSync(
          path.join(diagDir, 'MyApp-2026-12-18-133500.ips'),
          `${JSON.stringify({ bundleID: 'com.example.MyApp', app_name: 'MyApp' })}\n`,
        );
        return { stdout: 'com.example.MyApp: 9001\n' };
      }
      return { exitCode: 0 };
    });

    const overBudgetProfiler: NativeProfiler = {
      async isAvailable() {
        return true;
      },
      async profileSession(opts) {
        return {
          coldLaunchMs: 4500,
          peakMemoryMb: 700,
          avgFps: 30,
          hitchRatioPercent: 12,
          cpuPeakPercent: 95,
          templateUsed: opts.template,
        };
      },
    };

    const backend = new IosNativeVerifyBackend({
      cacheRoot,
      runner,
      profiler: overBudgetProfiler,
      diagnosticReportsDir: diagDir,
      platform: 'darwin',
      stabilizeDelayMs: 0,
    });

    const report = await backend.verify({
      projectDir: proj,
      platform: 'ios',
      scheme: 'MyApp',
      profile: true,
      budgets: { maxPeakMemoryMb: 256, minAvgFps: 50 },
      outDir,
    });

    expect(report.passed).toBe(false);
    expect(report.logs.crashCount).toBe(1);
    expect(report.performance?.budget.passed).toBe(false);
    expect(report.performance?.budget.violations.map((v) => v.metric)).toEqual([
      'peakMemoryMb',
      'avgFps',
    ]);
  });

  test('writeBuildStamp writes atomically without leaving .tmp files behind', () => {
    const ddDir = makeTempDir('ios-atomic-stamp-');
    const stamp1: OpenPeachBuildStamp = {
      sourceHash: 'hash-1',
      scheme: 'MyApp',
      appBundlePath: '/tmp/MyApp.app',
      bundleId: 'com.example.MyApp',
      executableName: 'MyApp',
      builtAt: '2026-12-18T00:00:00.000Z',
    };
    writeBuildStamp(ddDir, stamp1);
    const stamp2: OpenPeachBuildStamp = { ...stamp1, sourceHash: 'hash-2' };
    writeBuildStamp(ddDir, stamp2);

    const files = readdirSync(ddDir);
    expect(files).toEqual([BUILD_STAMP_FILENAME]);
    const parsed = JSON.parse(
      readFileSync(path.join(ddDir, BUILD_STAMP_FILENAME), 'utf8'),
    ) as OpenPeachBuildStamp;
    expect(parsed.sourceHash).toBe('hash-2');
  });

  test('serializes concurrent builds sharing a derivedKey across different simulator UDIDs', async () => {
    const proj = makeTempDir('ios-concurrent-proj-');
    const cacheRoot = makeTempDir('ios-concurrent-cache-');
    const diagDir = makeTempDir('ios-concurrent-diag-');
    const out1 = makeTempDir('ios-concurrent-out1-');
    const out2 = makeTempDir('ios-concurrent-out2-');
    createFakeIosProject(proj);

    const twoBootedDevicesJson = JSON.stringify({
      devices: {
        'com.apple.CoreSimulator.SimRuntime.iOS-18-2': [
          {
            udid: 'UDID-A',
            name: 'iPhone 16 A',
            state: 'Booted',
            isAvailable: true,
            deviceTypeIdentifier: 'com.apple.CoreSimulator.SimDeviceType.iPhone-16',
          },
          {
            udid: 'UDID-B',
            name: 'iPhone 16 B',
            state: 'Booted',
            isAvailable: true,
            deviceTypeIdentifier: 'com.apple.CoreSimulator.SimDeviceType.iPhone-16',
          },
        ],
      },
    });

    let activeBuilds = 0;
    let maxConcurrentBuilds = 0;
    let totalBuilds = 0;

    const { runner } = makeMockRunner(async (cmd, args) => {
      if (cmd === 'xcrun' && args[1] === 'list') {
        return { stdout: twoBootedDevicesJson };
      }
      if (cmd === 'xcodebuild' && args.includes('-derivedDataPath')) {
        activeBuilds += 1;
        totalBuilds += 1;
        maxConcurrentBuilds = Math.max(maxConcurrentBuilds, activeBuilds);
        try {
          await new Promise((r) => setTimeout(r, 50));
          const ddPath = args[args.indexOf('-derivedDataPath') + 1]!;
          const appDir = path.join(ddPath, 'Build', 'Products', 'Debug-iphonesimulator', 'MyApp.app');
          mkdirSync(appDir, { recursive: true });
          writeFileSync(path.join(appDir, 'Info.plist'), '<plist/>');
          return { exitCode: 0, durationMs: 50 };
        } finally {
          activeBuilds -= 1;
        }
      }
      if (cmd === 'plutil') {
        if (args.includes('CFBundleIdentifier')) return { stdout: 'com.example.MyApp\n' };
        if (args.includes('CFBundleExecutable')) return { stdout: 'MyApp\n' };
      }
      if (cmd === 'xcrun' && args[1] === 'launch') {
        return { stdout: 'com.example.MyApp: 1234\n' };
      }
      return { exitCode: 0 };
    });

    const backend = new IosNativeVerifyBackend({
      cacheRoot,
      runner,
      diagnosticReportsDir: diagDir,
      platform: 'darwin',
      stabilizeDelayMs: 0,
    });

    const [repA, repB] = await Promise.all([
      backend.verify({
        projectDir: proj,
        platform: 'ios',
        scheme: 'MyApp',
        device: 'UDID-A',
        profile: false,
        outDir: out1,
      }),
      backend.verify({
        projectDir: proj,
        platform: 'ios',
        scheme: 'MyApp',
        device: 'UDID-B',
        profile: false,
        outDir: out2,
      }),
    ]);

    expect(repA.passed).toBe(true);
    expect(repB.passed).toBe(true);
    expect(maxConcurrentBuilds).toBe(1);
    expect(totalBuilds).toBe(1);
    expect([repA.build.cacheHit, repB.build.cacheHit].sort()).toEqual([false, true]);
  });

  test('evaluates req.budgets when req.profile is true but profiler.isAvailable() is false', async () => {
    const proj = makeTempDir('ios-budget-fallback-');
    const cacheRoot = makeTempDir('ios-budget-cache-');
    const diagDir = makeTempDir('ios-budget-diag-');
    const outDir = makeTempDir('ios-budget-out-');
    createFakeIosProject(proj);

    const { runner } = makeMockRunner((cmd, args) => {
      if (cmd === 'xcrun' && args[1] === 'list') {
        return { stdout: SAMPLE_SIMCTL_DEVICES_JSON };
      }
      if (cmd === 'xcodebuild' && args.includes('-derivedDataPath')) {
        const ddPath = args[args.indexOf('-derivedDataPath') + 1]!;
        const appDir = path.join(ddPath, 'Build', 'Products', 'Debug-iphonesimulator', 'MyApp.app');
        mkdirSync(appDir, { recursive: true });
        writeFileSync(path.join(appDir, 'Info.plist'), '<plist/>');
        return { exitCode: 0, durationMs: 2_500 };
      }
      if (cmd === 'plutil') {
        if (args.includes('CFBundleIdentifier')) return { stdout: 'com.example.MyApp\n' };
        if (args.includes('CFBundleExecutable')) return { stdout: 'MyApp\n' };
      }
      if (cmd === 'xcrun' && args[1] === 'launch') {
        return { stdout: 'com.example.MyApp: 7777\n' };
      }
      return { exitCode: 0 };
    });

    const unavailableProfiler: NativeProfiler = {
      async isAvailable() {
        return false;
      },
      async profileSession() {
        throw new Error('should not be called when unavailable');
      },
    };

    const backend = new IosNativeVerifyBackend({
      cacheRoot,
      runner,
      profiler: unavailableProfiler,
      diagnosticReportsDir: diagDir,
      platform: 'darwin',
      stabilizeDelayMs: 0,
    });

    const report = await backend.verify({
      projectDir: proj,
      platform: 'ios',
      scheme: 'MyApp',
      profile: true,
      budgets: { maxBuildMs: 500 },
      outDir,
    });

    expect(report.performance).toBeDefined();
    expect(report.performance?.budget.passed).toBe(false);
    expect(report.performance?.budget.violations.map((v) => v.metric)).toEqual(['buildDurationMs']);
    expect(report.passed).toBe(false);
  });

  test('sanitizes checkpoint artifactKey via path.basename(outPath) and terminates bundleId before App Launch profiling', async () => {
    const proj = makeTempDir('ios-sanitize-proj-');
    const cacheRoot = makeTempDir('ios-sanitize-cache-');
    const diagDir = makeTempDir('ios-sanitize-diag-');
    const outDir = makeTempDir('ios-sanitize-out-');
    createFakeIosProject(proj);

    const callOrder: string[] = [];
    const { runner } = makeMockRunner((cmd, args) => {
      if (cmd === 'xcrun' && args[1] === 'list') {
        return { stdout: SAMPLE_SIMCTL_DEVICES_JSON };
      }
      if (cmd === 'xcodebuild' && args.includes('-derivedDataPath')) {
        const ddPath = args[args.indexOf('-derivedDataPath') + 1]!;
        const appDir = path.join(ddPath, 'Build', 'Products', 'Debug-iphonesimulator', 'MyApp.app');
        mkdirSync(appDir, { recursive: true });
        writeFileSync(path.join(appDir, 'Info.plist'), '<plist/>');
        return { exitCode: 0, durationMs: 100 };
      }
      if (cmd === 'plutil') {
        if (args.includes('CFBundleIdentifier')) return { stdout: 'com.example.MyApp\n' };
        if (args.includes('CFBundleExecutable')) return { stdout: 'MyApp\n' };
      }
      if (cmd === 'xcrun' && args[1] === 'terminate') {
        callOrder.push(`terminate:${args[3]}`);
      }
      if (cmd === 'xcrun' && args[1] === 'launch') {
        callOrder.push('launch');
        return { stdout: 'com.example.MyApp: 4242\n' };
      }
      if (cmd === 'xcrun' && args[1] === 'io' && args[3] === 'screenshot') {
        writeFileSync(args[4]!, 'png');
        return { exitCode: 0 };
      }
      return { exitCode: 0 };
    });

    const mockProfiler: NativeProfiler = {
      async isAvailable() {
        return true;
      },
      async profileSession(opts) {
        callOrder.push(`profile:${opts.template}`);
        return {
          coldLaunchMs: 320,
          peakMemoryMb: null,
          avgFps: null,
          hitchRatioPercent: null,
          cpuPeakPercent: null,
          templateUsed: opts.template,
        };
      },
    };

    const mockReplayer: NativeOprecReplayer = {
      async replayFile(opts) {
        const safePath = path.join(opts.outDir, 'checkpoint-001-etc-passwd.png');
        await opts.captureCheckpoint('../../etc/passwd', safePath);
        return {
          oprecPath: opts.oprecPath,
          totalInputs: 0,
          executedActions: 0,
          skippedActions: 0,
          checkpointsCaptured: 1,
          checkpointPaths: [safePath],
          durationMs: 10,
        };
      },
    };

    const backend = new IosNativeVerifyBackend({
      cacheRoot,
      runner,
      profiler: mockProfiler,
      replayer: mockReplayer,
      diagnosticReportsDir: diagDir,
      platform: 'darwin',
      stabilizeDelayMs: 0,
    });

    const report = await backend.verify({
      projectDir: proj,
      platform: 'ios',
      scheme: 'MyApp',
      oprecPath: '/tmp/evil-label.oprec',
      profile: true,
      xctraceTemplate: 'app launch',
      outDir,
    });

    expect(report.passed).toBe(true);
    expect(report.artifacts['checkpoint-001-etc-passwd.png']).toBeDefined();
    expect(Object.keys(report.artifacts).some((k) => k.includes('..'))).toBe(false);
    // Terminate was called before launch AND again right before App Launch profileSession
    const profileIdx = callOrder.indexOf('profile:app launch');
    expect(profileIdx).toBeGreaterThan(1);
    expect(callOrder[profileIdx - 1]).toBe('terminate:com.example.MyApp');
  });
});

// ---------------------------------------------------------------------------
// 7. DefaultProcessRunner POSIX Process-Group Timeout / Abort
// ---------------------------------------------------------------------------

describe('DefaultProcessRunner', () => {
  test('terminates timed-out subprocess cleanly via POSIX process group', async () => {
    const runner = new DefaultProcessRunner();
    const res = await runner.run('sleep', ['10'], { timeoutMs: 120 });
    expect(res.timedOut).toBe(true);
    expect(res.durationMs).toBeLessThan(3_000);
  });

  test('honors AbortSignal immediately', async () => {
    const runner = new DefaultProcessRunner();
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 80);
    const res = await runner.run('sleep', ['10'], { signal: controller.signal });
    expect(res.aborted).toBe(true);
    expect(res.durationMs).toBeLessThan(3_000);
  });

  test('preserves tail output when outputCapMode is tail', async () => {
    const runner = new DefaultProcessRunner();
    const script =
      'process.stderr.write("HEADER_" + "x".repeat(500) + "_TAIL_ERROR");';
    const res = await runner.run(process.execPath, ['-e', script], {
      maxOutputBytes: 64,
      outputCapMode: 'tail',
    });
    expect(res.truncated).toBe(true);
    expect(res.stderr).toContain('_TAIL_ERROR');
    expect(res.stderr).not.toContain('HEADER_');
    expect(Buffer.byteLength(res.stderr, 'utf8')).toBeLessThanOrEqual(64);
  });
});
