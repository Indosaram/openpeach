import { describe, expect, test } from 'bun:test';
import { ReanimatedWorkletRuntime } from '../src/reanimated-worklet-runtime.ts';

interface RuntimeInternals {
  worker: Worker | null;
  pending: Map<number, { resolve: (val: unknown) => void; reject: (err: Error) => void }>;
}

describe('ReanimatedWorkletRuntime RPC & error-lifecycle invariants', () => {
  test('worker.onerror rejects all pending RPC promises instead of hanging forever', async () => {
    const runtime = new ReanimatedWorkletRuntime(32);
    let restorePostMessage: (() => void) | null = null;
    try {
      await runtime.ready();

      const internal = runtime as unknown as RuntimeInternals;
      const worker = internal.worker;
      expect(worker).not.toBeNull();

      // Intercept postMessage so the request stays in-flight when onerror fires
      const origPostMessage = worker!.postMessage.bind(worker);
      let postMessageCalled!: () => void;
      const postMessageSent = new Promise<void>((resolve) => {
        postMessageCalled = resolve;
      });
      worker!.postMessage = () => {
        postMessageCalled();
      };
      restorePostMessage = () => {
        worker!.postMessage = origPostMessage;
      };

      const pingPromise = runtime.ping();
      // Attach a noop handler so an early assertion failure before await does not leak unhandled rejection
      pingPromise.catch(() => {});
      await postMessageSent;
      expect(internal.pending.size).toBe(1);

      // Simulate worker crash via onerror
      worker!.onerror?.({ message: 'Simulated worker crash' } as ErrorEvent);

      // Pending map must be drained synchronously so callers do not hang forever
      expect(internal.pending.size).toBe(0);
      await expect(pingPromise).rejects.toThrow(/Simulated worker crash/);
    } finally {
      restorePostMessage?.();
      await runtime.dispose();
    }
  });

  test('synchronous postMessage throw cleans up the pending entry instead of leaking it', async () => {
    const runtime = new ReanimatedWorkletRuntime(32);
    let restorePostMessage: (() => void) | null = null;
    try {
      await runtime.ready();

      const internal = runtime as unknown as RuntimeInternals;
      const worker = internal.worker!;
      const origPostMessage = worker.postMessage.bind(worker);
      worker.postMessage = () => {
        throw new Error('DataCloneError: non-cloneable payload');
      };
      restorePostMessage = () => {
        worker.postMessage = origPostMessage;
      };

      await expect(runtime.ping()).rejects.toThrow(/DataCloneError/);
      expect(internal.pending.size).toBe(0);
    } finally {
      restorePostMessage?.();
      await runtime.dispose();
    }
  });
});
