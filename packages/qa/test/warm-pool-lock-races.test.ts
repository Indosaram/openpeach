import { describe, expect, test } from 'bun:test';
import {
  WarmSimulatorPool,
  type ProcessRunOptions,
  type ProcessRunResult,
  type ProcessRunner,
} from '../src/native-ios-backend.ts';

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function makeSimListJson(state: 'Booted' | 'Shutdown'): string {
  return JSON.stringify({
    devices: {
      'com.apple.CoreSimulator.SimRuntime.iOS-18-0': [
        {
          udid: 'UDID-IPHONE-17',
          name: 'iPhone 17 Pro',
          state,
          isAvailable: true,
        },
      ],
    },
  });
}

function okResult(stdout = ''): ProcessRunResult {
  return {
    exitCode: 0,
    stdout,
    stderr: '',
    timedOut: false,
    aborted: false,
    durationMs: 1,
  };
}

describe('WarmSimulatorPool lock & abort invariants', () => {
  test('acquire() rejects instead of granting a lease when signal aborts after selectDevice on a free booted simulator', async () => {
    const controller = new AbortController();
    const runner: ProcessRunner = {
      async run(_cmd: string, args: string[], _opts?: ProcessRunOptions): Promise<ProcessRunResult> {
        if (args[1] === 'list') {
          // Simulate signal aborting right as selectDevice finishes
          controller.abort();
          return okResult(makeSimListJson('Booted'));
        }
        return okResult();
      },
    };

    const pool = new WarmSimulatorPool(runner);
    await expect(pool.acquire('iPhone 17 Pro', { signal: controller.signal })).rejects.toThrow(
      /abort/i,
    );
  });

  test('concurrent stale selectDevice() must not evict warmBootedUdids for a UDID currently locked and booted', async () => {
    let listCallCount = 0;
    let bootCallCount = 0;
    const callerBListHold = createDeferred<void>();
    const callerBListStarted = createDeferred<void>();
    const callerABooted = createDeferred<void>();

    const runner: ProcessRunner = {
      async run(_cmd: string, args: string[]): Promise<ProcessRunResult> {
        if (args[1] === 'list') {
          listCallCount++;
          if (listCallCount === 1) {
            return okResult(makeSimListJson('Shutdown'));
          }
          // Caller B's list started while simulator was Shutdown, finishes AFTER Caller A booted it
          callerBListStarted.resolve();
          await callerBListHold.promise;
          return okResult(makeSimListJson('Shutdown'));
        }
        if (args[1] === 'boot') {
          bootCallCount++;
          return okResult();
        }
        if (args[1] === 'bootstatus') {
          return okResult();
        }
        return okResult();
      },
    };

    const pool = new WarmSimulatorPool(runner);

    // Caller A acquires and boots the simulator
    const leaseA = await pool.acquire('iPhone 17 Pro');
    expect(bootCallCount).toBe(1);
    callerABooted.resolve();

    // Caller B starts selectDevice (which returns stale Shutdown) while Caller A holds the lock
    const leaseBPromise = pool.acquire('iPhone 17 Pro');
    await callerBListStarted.promise;
    callerBListHold.resolve();
    // Let Caller B's selectDevice() finish and queue behind Caller A's lock before release
    await new Promise((resolve) => setTimeout(resolve, 0));

    // Release Caller A so Caller B acquires the lock
    await leaseA.release();
    const leaseB = await leaseBPromise;

    // Caller B must reuse the warm booted simulator instead of booting a second time
    expect(leaseB.reusedWarm).toBe(true);
    expect(bootCallCount).toBe(1);
    await leaseB.release();
  });
});
