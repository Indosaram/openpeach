import { describe, expect, test } from 'bun:test';
import type { ChildProcess, SpawnOptions } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { createDefaultXctraceProcessRunner } from '../src/xctrace-profiler.ts';

describe('createDefaultXctraceProcessRunner detached process-group SIGKILL escalation', () => {
  test('keeps SIGKILL fallback armed after leader closes on flushSignal so detached grandchildren are killed', async () => {
    const killLog: Array<{ pid: number; signal: NodeJS.Signals | number | undefined }> = [];

    class FakeChild extends EventEmitter {
      pid = 65432;
      stdout = new EventEmitter();
      stderr = new EventEmitter();
    }
    const fakeChild = new FakeChild();

    const runner = createDefaultXctraceProcessRunner({
      platform: 'darwin',
      spawnImpl: ((_cmd: string, _args: readonly string[], _opts?: SpawnOptions) => {
        return fakeChild as unknown as ChildProcess;
      }) as typeof import('node:child_process').spawn,
      killImpl: (pid, signal) => {
        killLog.push({ pid, signal });
        if (signal === 'SIGINT') {
          // Leader exits immediately on SIGINT while a detached grandchild may still be alive
          queueMicrotask(() => fakeChild.emit('close', 0));
        }
        return true;
      },
    });

    const controller = new AbortController();
    const runPromise = runner.run('xcrun', ['xctrace', 'record'], {
      signal: controller.signal,
      flushSignal: 'SIGINT',
      killGraceMs: 40,
    });

    controller.abort();
    const result = await runPromise;

    expect(result.aborted).toBe(true);
    expect(result.signalSent).toBe('SIGINT');

    // Wait past killGraceMs so the SIGKILL fallback timer fires for any surviving group members
    await new Promise((r) => setTimeout(r, 100));

    expect(killLog).toEqual([
      { pid: -65432, signal: 'SIGINT' },
      { pid: -65432, signal: 'SIGKILL' },
    ]);
  });
});
