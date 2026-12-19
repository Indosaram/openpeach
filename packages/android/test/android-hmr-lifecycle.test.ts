import { describe, expect, test } from 'bun:test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { AndroidHmrWatcher } from '../src/hmr-watcher.ts';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

interface AndroidWatcherInternals {
  worker: {
    compileAndReload: () => Promise<unknown>;
    dispatchInput: (payload: unknown) => Promise<unknown>;
    render: () => Promise<unknown>;
    isRunning: () => boolean;
    stop: () => Promise<void>;
  };
  watcher: fs.FSWatcher | null;
  running: boolean;
  currentLayoutNode: unknown;
}

describe('AndroidHmrWatcher lifecycle stop-race invariants', () => {
  test('stop() during in-flight start() must not leak fs.watch or mutate state', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-android-hmr-race-'));
    try {
      const watcher = new AndroidHmrWatcher({
        projectDir: tmpDir,
        watch: true,
      });
      const internal = watcher as unknown as AndroidWatcherInternals;
      const gate = deferred<{
        ok: true;
        scene: { type: 'View'; style: { width: number; height: number }; children: [] };
        scan: { screens: [] };
        stateSnapshot: Record<string, unknown>;
      }>();

      internal.worker = {
        compileAndReload: () => gate.promise,
        dispatchInput: async () => ({ ok: false, error: 'unused' }),
        render: async () => ({ ok: false, error: 'unused' }),
        isRunning: () => false,
        stop: async () => {},
      };

      const startPromise = watcher.start();
      await watcher.stop();

      gate.resolve({
        ok: true,
        scene: { type: 'View', style: { width: 412, height: 915 }, children: [] },
        scan: { screens: [] },
        stateSnapshot: {},
      });

      const initialPacket = await startPromise;
      expect(initialPacket).toBeNull();
      expect(internal.running).toBe(false);
      expect(internal.watcher).toBeNull();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
