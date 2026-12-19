import { describe, expect, test } from 'bun:test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { resolveDevicePreset } from '../../core/src/device-presets.ts';
import { TauriProjectAdapter } from '../src/tauri-adapter.ts';

describe('TauriProjectAdapter stop-during-start invariants', () => {
  test('stop() while start() awaits the dev supervisor must not leave a live supervisor or proxy', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-tauri-adapter-stop-race-'));
    // Partial config only (no Cargo.toml): no Rust proxy, the dev supervisor probes devUrl.
    fs.writeFileSync(
      path.join(tmpDir, 'tauri.conf.json'),
      JSON.stringify({ productName: 'StopRace', build: { devUrl: 'http://127.0.0.1:41998' } })
    );

    const origFetch = globalThis.fetch;
    let releaseProbe!: () => void;
    const probeGate = new Promise<void>((resolve) => {
      releaseProbe = resolve;
    });
    let probeStarted!: () => void;
    const probeSeen = new Promise<void>((resolve) => {
      probeStarted = resolve;
    });
    // Network boundary: the devUrl reachability probe hangs until released.
    globalThis.fetch = Object.assign(
      async (): Promise<Response> => {
        probeStarted();
        await probeGate;
        return new Response('ok', { status: 200 });
      },
      { preconnect: origFetch.preconnect }
    );

    const adapter = new TauriProjectAdapter(tmpDir);
    try {
      const startPromise = adapter.start({
        projectDir: tmpDir,
        device: resolveDevicePreset('macos-desktop'),
        hmr: false,
        openpeachPort: 0,
      });
      const startOutcome = startPromise.then(
        () => 'resolved' as const,
        () => 'rejected' as const
      );
      await probeSeen;
      await adapter.stop();
      releaseProbe();
      await startOutcome;

      expect(adapter.getDevSupervisor()).toBeNull();
      expect(adapter.getRunConfig().tauriProxyUrl).toBeNull();
    } finally {
      globalThis.fetch = origFetch;
      await adapter.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test('stop() while a restarting start() tears down the previous supervisor must not resurrect one', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-tauri-adapter-restart-'));
    // No devUrl: the supervisor serves the project directory statically.
    fs.writeFileSync(path.join(tmpDir, 'index.html'), '<!doctype html><title>restart</title>');
    const adapter = new TauriProjectAdapter(tmpDir);
    const startOptions = {
      projectDir: tmpDir,
      device: resolveDevicePreset('macos-desktop'),
      hmr: false,
      openpeachPort: 0,
    };
    try {
      await adapter.start(startOptions);
      expect(adapter.getDevSupervisor()).not.toBeNull();

      const restart = adapter.start(startOptions);
      await adapter.stop();
      await restart;

      expect(adapter.getDevSupervisor()).toBeNull();
      expect(adapter.getRunConfig().tauriProxyUrl).toBeNull();
    } finally {
      await adapter.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
