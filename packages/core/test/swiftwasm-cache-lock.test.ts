import { afterEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  acquireBuildLock,
  buildSwiftWasmProject,
  computeProjectSwiftWasmContentHash,
  computeSwiftWasmContentHash,
  DEFAULT_SWIFTWASM_COMPILER_FLAGS,
  resolveSharedSwiftWasmCacheDir,
  SHARED_SWIFTWASM_CACHE_ENV,
  withBuildLock,
} from '../src/swiftwasm-builder.ts';

const REPO_ROOT = path.resolve(import.meta.dir, '../../..');
const VALID_WASM_HEADER = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);
const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function createFixtureSwiftUIApp(rootDir: string, greeting = 'Hello Cache'): void {
  fs.mkdirSync(rootDir, { recursive: true });
  fs.writeFileSync(
    path.join(rootDir, 'DemoApp.swift'),
    `import SwiftUI

@main
struct DemoApp: App {
    var body: some Scene {
        WindowGroup {
            ContentView()
        }
    }
}

struct ContentView: View {
    var body: some View {
        Text("${greeting}")
    }
}
`,
    'utf8'
  );
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('SwiftWasm content-hashed shared cache & cross-process build lock', () => {
  test('computeSwiftWasmContentHash is deterministic and sensitive to sources, Package.swift, SDK, and compiler flags', () => {
    const baseInput = {
      swiftSources: {
        'Sources/B.swift': 'struct B {}',
        'Sources/A.swift': 'struct A {}',
      },
      packageSwift: '// swift-tools-version: 6.0\nimport PackageDescription\nlet package = Package(name: "App")',
      swiftSdk: 'swift-6.4.3-RELEASE_wasm',
      compilerFlags: [...DEFAULT_SWIFTWASM_COMPILER_FLAGS],
      toolchainHash: 'toolchain-abc',
    };

    // Identical inputs with different key insertion order produce identical SHA-256
    const h1 = computeSwiftWasmContentHash(baseInput);
    const h2 = computeSwiftWasmContentHash({
      ...baseInput,
      swiftSources: {
        'Sources/A.swift': 'struct A {}',
        'Sources/B.swift': 'struct B {}',
      },
    });
    expect(h1).toMatch(/^[0-9a-f]{64}$/);
    expect(h1).toBe(h2);

    // Changing Swift source changes the hash
    const hSourceChanged = computeSwiftWasmContentHash({
      ...baseInput,
      swiftSources: {
        'Sources/A.swift': 'struct A { let x = 1 }',
        'Sources/B.swift': 'struct B {}',
      },
    });
    expect(hSourceChanged).not.toBe(h1);

    // Changing Package.swift changes the hash
    const hManifestChanged = computeSwiftWasmContentHash({
      ...baseInput,
      packageSwift: baseInput.packageSwift + '\n// extra dep',
    });
    expect(hManifestChanged).not.toBe(h1);

    // Changing compiler flags changes the hash
    const hFlagsChanged = computeSwiftWasmContentHash({
      ...baseInput,
      compilerFlags: [...DEFAULT_SWIFTWASM_COMPILER_FLAGS, '-Xswiftc', '-DDEBUG'],
    });
    expect(hFlagsChanged).not.toBe(h1);

    // Changing Swift SDK changes the hash
    const hSdkChanged = computeSwiftWasmContentHash({
      ...baseInput,
      swiftSdk: 'swift-6.5.0-RELEASE_wasm',
    });
    expect(hSdkChanged).not.toBe(h1);
  });

  test('resolveSharedSwiftWasmCacheDir defaults to <repo>/.openpeach-cache/swiftwasm and respects OPENPEACH_SWIFTWASM_CACHE_DIR', () => {
    const saved = process.env[SHARED_SWIFTWASM_CACHE_ENV];
    try {
      delete process.env[SHARED_SWIFTWASM_CACHE_ENV];
      expect(resolveSharedSwiftWasmCacheDir(REPO_ROOT)).toBe(
        path.join(REPO_ROOT, '.openpeach-cache', 'swiftwasm')
      );

      const envDir = path.join(os.tmpdir(), 'custom-env-swiftwasm-cache');
      process.env[SHARED_SWIFTWASM_CACHE_ENV] = envDir;
      expect(resolveSharedSwiftWasmCacheDir(REPO_ROOT)).toBe(path.resolve(envDir));

      const explicitDir = path.join(os.tmpdir(), 'explicit-swiftwasm-cache');
      expect(resolveSharedSwiftWasmCacheDir(REPO_ROOT, explicitDir)).toBe(
        path.resolve(explicitDir)
      );
    } finally {
      if (saved === undefined) {
        delete process.env[SHARED_SWIFTWASM_CACHE_ENV];
      } else {
        process.env[SHARED_SWIFTWASM_CACHE_ENV] = saved;
      }
    }
  });

  test('shared disk cache hit bypasses swift build in < 50ms and honors OPENPEACH_SWIFTWASM_CACHE_DIR', () => {
    const projectDir = makeTempDir('openpeach-swift-cache-app-');
    const sharedCacheDir = makeTempDir('openpeach-swift-shared-cache-');
    const perProjectCacheRoot = makeTempDir('openpeach-swift-build-root-');
    createFixtureSwiftUIApp(projectDir, 'Fast Shared Cache Hit');

    const savedEnv = process.env[SHARED_SWIFTWASM_CACHE_ENV];
    process.env[SHARED_SWIFTWASM_CACHE_ENV] = sharedCacheDir;

    try {
      const plan = computeProjectSwiftWasmContentHash(projectDir, {
        workspaceRoot: REPO_ROOT,
      });
      expect(plan.sharedCacheDir).toBe(path.resolve(sharedCacheDir));
      expect(plan.contentHash).toMatch(/^[0-9a-f]{64}$/);

      // Pre-populate the shared content-hashed cache with a valid Wasm binary
      const seededWasm = new Uint8Array(256);
      seededWasm.set(VALID_WASM_HEADER, 0);
      fs.writeFileSync(plan.sharedCachePath, seededWasm);

      const started = performance.now();
      const result = buildSwiftWasmProject(projectDir, {
        workspaceRoot: REPO_ROOT,
        cacheRoot: perProjectCacheRoot,
      });
      const elapsedMs = performance.now() - started;

      expect(result.cacheHit).toBe(true);
      expect(result.contentHash).toBe(plan.contentHash);
      expect(result.sharedCachePath).toBe(plan.sharedCachePath);
      expect(result.wasmBytesSize).toBe(256);
      expect(result.durationMs).toBeLessThan(50);
      expect(elapsedMs).toBeLessThan(50);
      // Verify per-project ephemeral build dir was not even created on shared cache hit
      expect(fs.existsSync(path.join(result.cacheDir, 'Package.swift'))).toBe(false);
    } finally {
      if (savedEnv === undefined) {
        delete process.env[SHARED_SWIFTWASM_CACHE_ENV];
      } else {
        process.env[SHARED_SWIFTWASM_CACHE_ENV] = savedEnv;
      }
    }
  });

  test('concurrent cross-process builds serialize cleanly via atomic .build.lock and share a single build', async () => {
    const sharedCacheDir = makeTempDir('openpeach-swift-lock-race-');
    const lockPath = path.join(sharedCacheDir, '.build.lock');
    const artifactPath = path.join(sharedCacheDir, 'shared.wasm');
    const logPath = path.join(sharedCacheDir, 'events.ndjson');
    const workerPath = path.join(sharedCacheDir, 'worker.ts');

    const builderModuleUrl = new URL('../src/swiftwasm-builder.ts', import.meta.url).href;
    fs.writeFileSync(
      workerPath,
      `import fs from 'node:fs';
import { withBuildLock } from ${JSON.stringify(builderModuleUrl)};

const workerId = process.argv[2]!;
const lockPath = process.argv[3]!;
const artifactPath = process.argv[4]!;
const logPath = process.argv[5]!;

const result = withBuildLock(
  lockPath,
  () => {
    const enteredAt = Date.now();
    fs.appendFileSync(logPath, JSON.stringify({ workerId, event: 'enter', at: enteredAt }) + '\\n');
    let built = false;
    if (!fs.existsSync(artifactPath)) {
      Bun.sleepSync(120);
      fs.writeFileSync(artifactPath, new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]));
      built = true;
    }
    const exitedAt = Date.now();
    fs.appendFileSync(logPath, JSON.stringify({ workerId, event: 'exit', at: exitedAt, built }) + '\\n');
    return built ? 'built' : 'reused';
  },
  { timeoutMs: 10_000, pollIntervalMs: 10, staleMs: 60_000, buildKey: 'concurrent-test' }
);
console.log(workerId + ':' + result);
`,
      'utf8'
    );

    const procs = ['w1', 'w2', 'w3'].map((id) =>
      Bun.spawn([process.execPath, workerPath, id, lockPath, artifactPath, logPath], {
        stdout: 'pipe',
        stderr: 'pipe',
      })
    );

    const outputs = await Promise.all(
      procs.map(async (p) => {
        const code = await p.exited;
        const stdout = await new Response(p.stdout).text();
        const stderr = await new Response(p.stderr).text();
        return { code, stdout: stdout.trim(), stderr: stderr.trim() };
      })
    );

    for (const out of outputs) {
      expect(out.code).toBe(0);
      expect(out.stderr).toBe('');
    }

    // Exactly 1 worker built the artifact; the other 2 hit the shared cache inside double-checked lock
    const builtCount = outputs.filter((o) => o.stdout.endsWith(':built')).length;
    const reusedCount = outputs.filter((o) => o.stdout.endsWith(':reused')).length;
    expect(builtCount).toBe(1);
    expect(reusedCount).toBe(2);

    // Verify critical sections never overlapped (enter/exit strictly interleaved)
    const events = fs
      .readFileSync(logPath, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { workerId: string; event: 'enter' | 'exit'; at: number });
    expect(events.length).toBe(6);
    let activeHolder: string | null = null;
    for (const ev of events) {
      if (ev.event === 'enter') {
        expect(activeHolder).toBeNull();
        activeHolder = ev.workerId;
      } else {
        expect(activeHolder).toBe(ev.workerId);
        activeHolder = null;
      }
    }
    // Lock file must be cleaned up after all workers finish
    expect(fs.existsSync(lockPath)).toBe(false);
  });

  test('acquireBuildLock recovers stale locks from dead PIDs and expired TTL timestamps', () => {
    const dir = makeTempDir('openpeach-swift-stale-lock-');
    const lockPath = path.join(dir, '.build.lock');

    // Case 1: Dead PID lock file
    fs.writeFileSync(
      lockPath,
      JSON.stringify({ pid: 999_999_999, createdAt: Date.now(), buildKey: 'dead-pid' }),
      'utf8'
    );
    const deadHandle = acquireBuildLock(lockPath, { timeoutMs: 2_000, pollIntervalMs: 10 });
    expect(deadHandle.recoveredStaleLock).toBe(true);
    expect(deadHandle.pid).toBe(process.pid);
    deadHandle.release();
    expect(fs.existsSync(lockPath)).toBe(false);

    // Case 2: Expired TTL lock file even if PID is alive
    fs.writeFileSync(
      lockPath,
      JSON.stringify({
        pid: process.pid,
        createdAt: Date.now() - 60_000,
        buildKey: 'expired-ttl',
      }),
      'utf8'
    );
    const expiredHandle = acquireBuildLock(lockPath, {
      timeoutMs: 2_000,
      staleMs: 500,
      pollIntervalMs: 10,
    });
    expect(expiredHandle.recoveredStaleLock).toBe(true);
    expiredHandle.release();
    expect(fs.existsSync(lockPath)).toBe(false);
  });
});
