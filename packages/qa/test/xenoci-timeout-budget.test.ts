import { afterEach, describe, expect, setSystemTime, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  XenoCiVerifyBackend,
  type CommandRunOptions,
  type CommandRunResult,
  type CommandRunner,
} from '../src/xenoci-backend';

// `openpeach verify --timeout-ms <n>` is documented as the "Overall verification
// timeout" (packages/cli/src/commands/verify.ts) and is forwarded as req.timeoutMs.
// XenoCiVerifyBackend must therefore bound build + test + screenshot together,
// not grant the full budget to every box command.

const tempDirs: string[] = [];

afterEach(() => {
  setSystemTime();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

interface RecordedRun {
  subcommand: string;
  timeoutMs: number | undefined;
}

function createVirtualClockRunner(startMs: number, buildMs: number) {
  let nowMs = startMs;
  setSystemTime(new Date(nowMs));
  const runs: RecordedRun[] = [];
  const advance = (ms: number): void => {
    nowMs += ms;
    setSystemTime(new Date(nowMs));
  };
  const runner: CommandRunner = {
    async run(_cmd: string, args: string[], opts?: CommandRunOptions): Promise<CommandRunResult> {
      const subcommand = args[0] ?? '';
      runs.push({ subcommand, timeoutMs: opts?.timeoutMs });
      if (subcommand === '--version') {
        return { exitCode: 0, stdout: 'box 1.0.0', stderr: '', timedOut: false, aborted: false, durationMs: 0 };
      }
      if (subcommand === 'build') {
        advance(buildMs);
        return { exitCode: 0, stdout: 'job_id: box_abcd1234', stderr: '', timedOut: false, aborted: false, durationMs: buildMs };
      }
      const granted = opts?.timeoutMs ?? 0;
      advance(granted);
      return { exitCode: 128, stdout: '', stderr: '', timedOut: true, aborted: false, durationMs: granted };
    },
  };
  return { runner, runs };
}

describe('XenoCiVerifyBackend overall timeout budget', () => {
  test('req.timeoutMs bounds the whole verification, not each box command', async () => {
    const outDir = mkdtempSync(path.join(tmpdir(), 'xenoci-budget-'));
    tempDirs.push(outDir);
    const startMs = Date.UTC(2026, 0, 1);
    const { runner, runs } = createVirtualClockRunner(startMs, 250);
    const backend = new XenoCiVerifyBackend({ runner, runTests: true });

    const report = await backend.verify({
      projectDir: '/tmp/fake-ios-project',
      platform: 'ios',
      profile: false,
      outDir,
      timeoutMs: 300,
    });

    const testRun = runs.find((r) => r.subcommand === 'test');
    expect(testRun).toBeDefined();
    expect(testRun?.timeoutMs).toBeLessThanOrEqual(50);
    expect(report.passed).toBe(false);
    expect(report.totalDurationMs).toBeLessThanOrEqual(300);
  });

  test('a timeoutMs of 0 keeps meaning no timeout for every box command', async () => {
    const outDir = mkdtempSync(path.join(tmpdir(), 'xenoci-budget-'));
    tempDirs.push(outDir);
    const runs: RecordedRun[] = [];
    const runner: CommandRunner = {
      async run(_cmd: string, args: string[], opts?: CommandRunOptions): Promise<CommandRunResult> {
        runs.push({ subcommand: args[0] ?? '', timeoutMs: opts?.timeoutMs });
        const stdout = args[0] === 'build' ? 'job_id: box_abcd1234' : '';
        return { exitCode: 0, stdout, stderr: '', timedOut: false, aborted: false, durationMs: 0 };
      },
    };
    const backend = new XenoCiVerifyBackend({ runner, runTests: true });

    await backend.verify({
      projectDir: '/tmp/fake-ios-project',
      platform: 'ios',
      profile: false,
      outDir,
      timeoutMs: 0,
    });

    const steps = runs.filter((r) => r.subcommand !== '--version');
    expect(steps.map((r) => r.subcommand)).toEqual(['build', 'test', 'screenshot']);
    for (const step of steps) expect(step.timeoutMs ?? 0).toBe(0);
  });
});
