import { afterEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { HmrErrorMessage, TauriReloadMessage } from '../../streaming/src/protocol.ts';
import { TauriRustProxy } from '../src/rust-proxy.ts';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function createMinimalTauriProject(root: string): void {
  const tauriDir = path.join(root, 'src-tauri');
  const srcDir = path.join(tauriDir, 'src');
  fs.mkdirSync(srcDir, { recursive: true });
  fs.writeFileSync(
    path.join(tauriDir, 'Cargo.toml'),
    ['[package]', 'name = "demo"', 'version = "0.1.0"', 'edition = "2021"'].join('\n'),
    'utf8',
  );
  fs.writeFileSync(
    path.join(tauriDir, 'tauri.conf.json'),
    JSON.stringify({ productName: 'Demo', build: { frontendDist: '../dist' } }),
    'utf8',
  );
  fs.writeFileSync(
    path.join(srcDir, 'lib.rs'),
    ['#[tauri::command]', 'fn greet() -> String { "hi".to_string() }'].join('\n'),
    'utf8',
  );
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('TauriRustProxy stop() lifecycle invariants', () => {
  test('stop() during an in-flight rebuild() must not emit spurious hmr_error or set lastError', async () => {
    const projectDir = makeTempDir('openpeach-tauri-stop-proj-');
    const cacheBaseDir = makeTempDir('openpeach-tauri-stop-cache-');
    createMinimalTauriProject(projectDir);

    const events: Array<TauriReloadMessage | HmrErrorMessage> = [];
    const proxy = new TauriRustProxy({
      projectDir,
      cacheBaseDir,
      watch: false,
      onEvent: (msg) => {
        events.push(msg);
      },
    });

    let enteredBuild!: () => void;
    const buildEntered = new Promise<void>((resolve) => {
      enteredBuild = resolve;
    });
    let releaseBuild!: (binaryPath: string) => void;
    const buildGate = new Promise<string>((resolve) => {
      releaseBuild = resolve;
    });

    // Suspend inside runCargoBuild so real compileAndSwap(), RebuildScheduler, onError, and stop() execute.
    const proxyInternal = proxy as unknown as {
      runCargoBuild: () => Promise<string>;
    };
    proxyInternal.runCargoBuild = () => {
      enteredBuild();
      return buildGate;
    };

    const rebuildPromise = proxy.rebuild('src-tauri/src/lib.rs', 'rust');
    await buildEntered;

    // Stop while rebuild is in flight.
    await proxy.stop();

    // Release cargo build so compileAndSwap observes this.stopped === true and throws.
    releaseBuild(path.join(cacheBaseDir, 'unused-bin'));
    await rebuildPromise;

    expect(events).toEqual([]);
    expect(proxy.getLastError()).toBeNull();
  });
});
