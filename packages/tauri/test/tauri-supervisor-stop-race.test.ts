import { describe, expect, test } from 'bun:test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { TauriDevSupervisor } from '../src/dev-supervisor.ts';

interface SupervisorInternals {
  server: { stop: (close?: boolean) => void } | null;
  stopped: boolean;
}

describe('TauriDevSupervisor stop-during-start invariants', () => {
  test('stop() called while start() is awaiting devUrl probe must not bind and leak Bun.serve()', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-tauri-stop-race-'));
    const origFetch = globalThis.fetch;
    let releaseProbe!: () => void;
    const probeGate = new Promise<void>((resolve) => {
      releaseProbe = resolve;
    });

    globalThis.fetch = (async () => {
      await probeGate;
      return new Response('ok', { status: 200 });
    }) as unknown as typeof fetch;

    const supervisor = new TauriDevSupervisor({
      projectDir: tmpDir,
      devUrl: 'http://127.0.0.1:41999',
    });

    try {
      const startPromise = supervisor.start();
      await Promise.resolve();
      await supervisor.stop();
      releaseProbe();

      await expect(startPromise).rejects.toThrow(/stopped/i);
      const internal = supervisor as unknown as SupervisorInternals;
      expect(internal.server).toBeNull();
      expect(internal.stopped).toBe(true);
    } finally {
      globalThis.fetch = origFetch;
      await supervisor.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
