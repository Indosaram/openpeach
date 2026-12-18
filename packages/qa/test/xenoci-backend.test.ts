import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type {
  NativeVerifyProgressEvent,
  NativeVerifyRequest,
} from '../src/native-verify-types';
import {
  DefaultCommandRunner,
  parseCompileErrors,
  XENOCI_PROVIDER_INFO,
  XENOCI_UNAVAILABLE_REASON,
  XenoCiAbortError,
  XenoCiVerifyBackend,
  type CommandRunOptions,
  type CommandRunResult,
  type CommandRunner,
} from '../src/xenoci-backend';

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

interface MockCall {
  cmd: string;
  args: string[];
  opts?: CommandRunOptions;
}

function createMockRunner(
  handler: (
    cmd: string,
    args: string[],
    opts?: CommandRunOptions,
  ) => Promise<CommandRunResult> | CommandRunResult,
): { runner: CommandRunner; calls: MockCall[] } {
  const calls: MockCall[] = [];
  const runner: CommandRunner = {
    async run(cmd, args, opts) {
      calls.push({ cmd, args: [...args], opts });
      return handler(cmd, args, opts);
    },
  };
  return { runner, calls };
}

function makeRequest(outDir: string, overrides: Partial<NativeVerifyRequest> = {}): NativeVerifyRequest {
  return {
    projectDir: '/tmp/fake-ios-project',
    platform: 'ios',
    profile: false,
    outDir,
    ...overrides,
  };
}

describe('XenoCiVerifyBackend', () => {
  test('happy path: box build + box screenshot streams ordered phases and writes normalized report', async () => {
    const outDir = makeTempDir('openpeach-xenoci-happy-');
    const events: NativeVerifyProgressEvent[] = [];

    const { runner, calls } = createMockRunner((cmd, args, opts) => {
      if (cmd === 'box' && args[0] === '--version') {
        return {
          exitCode: 0,
          stdout: 'box 1.4.0\n',
          stderr: '',
          timedOut: false,
          aborted: false,
          durationMs: 12,
        };
      }
      if (cmd === 'box' && args[0] === 'build') {
        opts?.onStdoutLine?.('Job ID: box_abc12345');
        opts?.onStdoutLine?.('Machine: Mac mini M4 Pro');
        opts?.onStdoutLine?.('Build Succeeded');
        return {
          exitCode: 0,
          stdout: 'Job ID: box_abc12345\nMachine: Mac mini M4 Pro\nBuild Succeeded\n',
          stderr: '',
          timedOut: false,
          aborted: false,
          durationMs: 4200,
        };
      }
      if (cmd === 'box' && args[0] === 'screenshot') {
        const outPath = args[args.length - 1];
        writeFileSync(outPath, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
        return {
          exitCode: 0,
          stdout: `Saved screenshot to ${outPath}\n`,
          stderr: '',
          timedOut: false,
          aborted: false,
          durationMs: 350,
        };
      }
      throw new Error(`Unexpected command: ${cmd} ${args.join(' ')}`);
    });

    const backend = new XenoCiVerifyBackend({ runner });
    expect(backend.platform).toBe('ios');
    expect(await backend.isAvailable()).toEqual({ ok: true });

    const report = await backend.verify(
      makeRequest(outDir, { scheme: 'DemoApp', device: 'iPhone 16 Pro' }),
      (evt) => events.push(evt),
    );

    expect(report.passed).toBe(true);
    expect(report.executionMode).toBe('xenoci');
    expect(report.provider).toEqual({
      name: 'xenoci',
      sponsor: XENOCI_PROVIDER_INFO.sponsor,
      creditsUrl: XENOCI_PROVIDER_INFO.creditsUrl,
      machine: 'Mac mini M4 Pro',
    });
    expect(report.device.name).toBe('iPhone 16 Pro');
    expect(report.device.udid).toBe('box_abc12345');
    expect(report.build.success).toBe(true);
    expect(report.build.durationMs).toBe(4200);
    expect(report.build.scheme).toBe('DemoApp');
    expect(report.launch.launched).toBe(true);
    expect(report.artifacts['screenshot.png']).toBe(path.join(outDir, 'screenshot.png'));
    expect(existsSync(report.artifacts['screenshot.png'])).toBe(true);
    expect(existsSync(report.artifacts['native-verify-report.json'])).toBe(true);

    // Verify phase ordering: upload -> build -> launch -> grade
    const phaseEvents = events
      .filter((e) => e.type === 'phase')
      .map((e) => e.phase);
    expect(phaseEvents).toEqual(['upload', 'build', 'launch', 'grade']);

    const artifactEvents = events.filter((e) => e.type === 'artifact');
    expect(artifactEvents).toHaveLength(1);
    expect(artifactEvents[0].artifactName).toBe('screenshot.png');

    const completeEvent = events.find((e) => e.type === 'complete');
    expect(completeEvent?.report?.passed).toBe(true);

    // Verify exact CLI args
    const buildCall = calls.find((c) => c.args[0] === 'build');
    expect(buildCall?.args).toEqual([
      'build',
      '--platform',
      'ios',
      '--scheme',
      'DemoApp',
      '--device',
      'iPhone 16 Pro',
    ]);
  });

  test('deviceBuild: true passes --device-build and skips simulator screenshot', async () => {
    const outDir = makeTempDir('openpeach-xenoci-device-');
    const { runner, calls } = createMockRunner((_cmd, args) => {
      if (args[0] === '--version') {
        return { exitCode: 0, stdout: 'box 1.4.0\n', stderr: '', timedOut: false, aborted: false, durationMs: 5 };
      }
      if (args[0] === 'build') {
        return { exitCode: 0, stdout: 'Device build complete\n', stderr: '', timedOut: false, aborted: false, durationMs: 1200 };
      }
      throw new Error(`Unexpected args: ${args.join(' ')}`);
    });

    const backend = new XenoCiVerifyBackend({ runner, deviceBuild: true });
    const report = await backend.verify(makeRequest(outDir));

    expect(report.passed).toBe(true);
    expect(report.launch.launched).toBe(false);
    expect(report.artifacts['screenshot.png']).toBeUndefined();
    const buildCall = calls.find((c) => c.args[0] === 'build');
    expect(buildCall?.args).toContain('--device-build');
    expect(calls.some((c) => c.args[0] === 'screenshot')).toBe(false);
  });

  test('allowNpx defaults to false (never invokes npx) and opts in only when allowNpx: true', async () => {
    const { runner: noNpxRunner, calls: noNpxCalls } = createMockRunner(() => ({
      exitCode: 127,
      stdout: '',
      stderr: 'spawn box ENOENT',
      timedOut: false,
      aborted: false,
      durationMs: 3,
    }));

    const defaultBackend = new XenoCiVerifyBackend({ runner: noNpxRunner });
    const availDefault = await defaultBackend.isAvailable();
    expect(availDefault.ok).toBe(false);
    expect(availDefault.reason).toBe(XENOCI_UNAVAILABLE_REASON);
    expect(noNpxCalls).toHaveLength(1);
    expect(noNpxCalls[0].cmd).toBe('box');
    expect(noNpxCalls.some((c) => c.cmd === 'npx')).toBe(false);

    // Now test with allowNpx: true
    const outDir = makeTempDir('openpeach-xenoci-npx-');
    const { runner: npxRunner, calls: npxCalls } = createMockRunner((cmd, args) => {
      if (cmd === 'box') {
        return { exitCode: 127, stdout: '', stderr: 'ENOENT', timedOut: false, aborted: false, durationMs: 2 };
      }
      if (cmd === 'npx' && args.includes('--version')) {
        return { exitCode: 0, stdout: '1.4.0\n', stderr: '', timedOut: false, aborted: false, durationMs: 40 };
      }
      if (cmd === 'npx' && args.includes('build')) {
        return { exitCode: 0, stdout: 'OK\n', stderr: '', timedOut: false, aborted: false, durationMs: 300 };
      }
      return { exitCode: 0, stdout: '', stderr: '', timedOut: false, aborted: false, durationMs: 20 };
    });

    const npxBackend = new XenoCiVerifyBackend({
      runner: npxRunner,
      allowNpx: true,
      captureScreenshot: false,
    });
    expect(await npxBackend.isAvailable()).toEqual({ ok: true });
    const report = await npxBackend.verify(makeRequest(outDir));
    expect(report.passed).toBe(true);
    const buildCall = npxCalls.find((c) => c.cmd === 'npx' && c.args.includes('build'));
    expect(buildCall?.args).toEqual(['-y', '@xenoci/box', 'build', '--platform', 'ios']);
  });

  test('parses file:line compile errors and returns passed: false with snippet', async () => {
    const outDir = makeTempDir('openpeach-xenoci-compile-err-');
    const compilerStderr = [
      'Compiling DemoApp...',
      'Sources/ContentView.swift:42:13: error: cannot find \'unknownSymbol\' in scope',
      'Sources/AppDelegate.m:18: fatal error: \'MissingHeader.h\' file not found',
      '** BUILD FAILED **',
    ].join('\n');

    const parsed = parseCompileErrors(compilerStderr);
    expect(parsed).toHaveLength(2);
    expect(parsed[0]).toMatchObject({
      file: 'Sources/ContentView.swift',
      line: 42,
      column: 13,
      message: "cannot find 'unknownSymbol' in scope",
    });
    expect(parsed[1]).toMatchObject({
      file: 'Sources/AppDelegate.m',
      line: 18,
      message: "'MissingHeader.h' file not found",
    });

    const { runner } = createMockRunner((_cmd, args) => {
      if (args[0] === '--version') {
        return { exitCode: 0, stdout: 'box 1.4.0\n', stderr: '', timedOut: false, aborted: false, durationMs: 5 };
      }
      return {
        exitCode: 65,
        stdout: '',
        stderr: compilerStderr,
        timedOut: false,
        aborted: false,
        durationMs: 900,
      };
    });

    const events: NativeVerifyProgressEvent[] = [];
    const backend = new XenoCiVerifyBackend({ runner });
    const report = await backend.verify(makeRequest(outDir), (e) => events.push(e));

    expect(report.passed).toBe(false);
    expect(report.build.success).toBe(false);
    expect(report.build.stderrSnippet).toContain('Sources/ContentView.swift:42:13');
    expect(report.build.stderrSnippet).toContain('Sources/AppDelegate.m:18');
    expect(report.logs.errorCount).toBe(2);
    expect(events.some((e) => e.type === 'error' && e.message.includes('ContentView.swift:42'))).toBe(true);
  });

  test('redacts secrets across progress events, stderrSnippet, logs, and saved report JSON', async () => {
    const outDir = makeTempDir('openpeach-xenoci-redact-');
    const secretToken = 'xeno_super_secret_token_987654321';
    const workerToken = 'opw_worker_secret_abcdef';
    const events: NativeVerifyProgressEvent[] = [];

    const { runner } = createMockRunner((_cmd, args, opts) => {
      if (args[0] === '--version') {
        return { exitCode: 0, stdout: 'box 1.4.0\n', stderr: '', timedOut: false, aborted: false, durationMs: 5 };
      }
      const leakyLine = `Auth failed: Authorization: Bearer ${secretToken} XENOCI_TOKEN=${secretToken} worker=${workerToken}`;
      opts?.onStderrLine?.(leakyLine);
      return {
        exitCode: 1,
        stdout: '',
        stderr: leakyLine,
        timedOut: false,
        aborted: false,
        durationMs: 100,
      };
    });

    const backend = new XenoCiVerifyBackend({
      runner,
      env: { XENOCI_TOKEN: secretToken },
      redactSecrets: [workerToken],
    });

    const report = await backend.verify(makeRequest(outDir), (e) => events.push(e));
    expect(report.passed).toBe(false);

    const serializedReport = JSON.stringify(report);
    expect(serializedReport).not.toContain(secretToken);
    expect(serializedReport).not.toContain(workerToken);
    expect(serializedReport).toContain('[REDACTED]');

    for (const evt of events) {
      expect(evt.message).not.toContain(secretToken);
      expect(evt.message).not.toContain(workerToken);
    }

    const savedJson = readFileSync(report.artifacts['native-verify-report.json'], 'utf8');
    expect(savedJson).not.toContain(secretToken);
    expect(savedJson).not.toContain(workerToken);
  });

  test('req.signal abort cancels pre-aborted and in-flight builds cleanly', async () => {
    const outDir = makeTempDir('openpeach-xenoci-abort-');

    // 1. Pre-aborted signal
    const preAborted = new AbortController();
    preAborted.abort();
    const { runner: unusedRunner, calls: unusedCalls } = createMockRunner(() => ({
      exitCode: 0,
      stdout: '',
      stderr: '',
      timedOut: false,
      aborted: false,
      durationMs: 1,
    }));
    const preBackend = new XenoCiVerifyBackend({ runner: unusedRunner });
    await expect(
      preBackend.verify(makeRequest(outDir, { signal: preAborted.signal })),
    ).rejects.toBeInstanceOf(XenoCiAbortError);
    expect(unusedCalls).toHaveLength(0);

    // 2. Mid-build abort
    const midAbort = new AbortController();
    const events: NativeVerifyProgressEvent[] = [];
    const { runner: midRunner } = createMockRunner((_cmd, args, opts) => {
      if (args[0] === '--version') {
        return { exitCode: 0, stdout: 'box 1.4.0\n', stderr: '', timedOut: false, aborted: false, durationMs: 5 };
      }
      return new Promise<CommandRunResult>((resolve) => {
        opts?.signal?.addEventListener(
          'abort',
          () => {
            resolve({
              exitCode: -1,
              stdout: '',
              stderr: 'Terminated by signal',
              timedOut: false,
              aborted: true,
              durationMs: 25,
            });
          },
          { once: true },
        );
        setTimeout(() => midAbort.abort(), 15);
      });
    });

    const midBackend = new XenoCiVerifyBackend({ runner: midRunner });
    await expect(
      midBackend.verify(makeRequest(outDir, { signal: midAbort.signal }), (e) => events.push(e)),
    ).rejects.toBeInstanceOf(XenoCiAbortError);
    expect(events.some((e) => e.type === 'error' && e.phase === 'build')).toBe(true);
  });

  test('DefaultCommandRunner terminates detached process group cleanly on AbortSignal', async () => {
    if (process.platform === 'win32') return;
    const runner = new DefaultCommandRunner();
    const controller = new AbortController();
    const startMs = Date.now();

    const timer = setTimeout(() => controller.abort(), 60);
    const result = await runner.run('sh', ['-c', 'sleep 30'], {
      signal: controller.signal,
      timeoutMs: 5_000,
    });
    clearTimeout(timer);

    expect(result.aborted).toBe(true);
    expect(result.timedOut).toBe(false);
    expect(Date.now() - startMs).toBeLessThan(3_000);
  });
});
