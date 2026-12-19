import { describe, expect, test } from 'bun:test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { resolveDevicePreset } from '../../core/src/device-presets.ts';
import { AndroidProjectAdapter } from '../src/adapter.ts';

describe('AndroidProjectAdapter restart/stop invariants', () => {
  test('stop() while a restarting start() awaits the previous watcher stop must not resurrect a watcher', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-android-adapter-restart-'));
    const adapter = new AndroidProjectAdapter(tmpDir);
    const startOptions = {
      projectDir: tmpDir,
      device: resolveDevicePreset('pixel-9'),
      hmr: false,
      openpeachPort: 0,
    };
    try {
      await adapter.start(startOptions);
      const first = adapter.getWatcher();
      expect(first).not.toBeNull();

      // Restart: start() first awaits stop() of the running watcher.
      const restart = adapter.start(startOptions);
      // The user stops the adapter before the restart finishes.
      await adapter.stop();
      await restart;

      expect(adapter.getWatcher()).toBeNull();
    } finally {
      await adapter.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test('two overlapping restarts keep the latest start() watcher instead of overwriting it with a stale one', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-android-adapter-double-'));
    const adapter = new AndroidProjectAdapter(tmpDir);
    const startOptions = {
      projectDir: tmpDir,
      device: resolveDevicePreset('pixel-9'),
      hmr: false,
      openpeachPort: 0,
    };
    try {
      await adapter.start(startOptions);
      const first = adapter.start(startOptions);
      const second = adapter.start(startOptions);
      const secondWatcher = adapter.getWatcher();
      await Promise.all([first, second]);

      expect(adapter.getWatcher()).toBe(secondWatcher);
    } finally {
      await adapter.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
