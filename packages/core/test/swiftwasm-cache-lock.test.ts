import { afterEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  acquireBuildLock,
  acquireBuildLockAsync,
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

  test('the content hash of a project changes with the code that is added to every app', () => {
    const projectDir = makeTempDir('openpeach-added-code-');
    createFixtureSwiftUIApp(projectDir);
    const hashWith = (comment: string) => {
      const script = `
        const start = 'export const SWIFT_TASK_EXECUTOR = \`';
        Bun.plugin({ setup: (build) => build.onLoad({ filter: /swift-task-executor\\.ts$/ }, async ({ path }) => ({
          loader: 'ts', contents: (await Bun.file(path).text()).replace(start, start + '// ${comment}\\n'),
        })) });
        const { computeProjectSwiftWasmContentHash } = await import(${JSON.stringify(path.join(REPO_ROOT, 'packages/core/src/swiftwasm-builder.ts'))});
        console.log(computeProjectSwiftWasmContentHash(${JSON.stringify(projectDir)}, { pipeline: 'framework' }).contentHash);
      `;
      const { stdout, stderr } = Bun.spawnSync([process.execPath, '-e', script]);
      expect(stderr.toString()).toBe('');
      return stdout.toString().trim();
    };
    const hash = hashWith('one');
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hashWith('one')).toBe(hash);
    expect(hashWith('two')).not.toBe(hash);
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

  test('acquireBuildLock recovers stale locks from dead PIDs and expired remote heartbeats', () => {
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

    // Case 2: Expired heartbeat of a holder on another host (its PID cannot be probed from here)
    fs.writeFileSync(
      lockPath,
      JSON.stringify({
        pid: process.pid,
        host: 'some-other-build-host.invalid',
        createdAt: Date.now() - 60_000,
        buildKey: 'expired-ttl',
      }),
      'utf8'
    );
    const oldMtime = new Date(Date.now() - 60_000);
    fs.utimesSync(lockPath, oldMtime, oldMtime);
    const expiredHandle = acquireBuildLock(lockPath, {
      timeoutMs: 2_000,
      staleMs: 500,
      pollIntervalMs: 10,
    });
    expect(expiredHandle.recoveredStaleLock).toBe(true);
    expiredHandle.release();
    expect(fs.existsSync(lockPath)).toBe(false);
  });
  test('acquireBuildLock never takes a lock from a live holder on this host, however old the lock is', () => {
    const dir = makeTempDir('openpeach-swift-live-lock-');
    const lockPath = path.join(dir, '.build.lock');
    const oldMtime = new Date(Date.now() - 600_000);

    // With and without the host field (lock files written before hosts were recorded)
    for (const host of [os.hostname(), undefined]) {
      const content = JSON.stringify({
        pid: process.pid,
        host,
        token: 'live-holder',
        createdAt: Date.now() - 600_000,
        buildKey: 'long-build',
      });
      fs.writeFileSync(lockPath, content, 'utf8');
      fs.utimesSync(lockPath, oldMtime, oldMtime);

      expect(() =>
        acquireBuildLock(lockPath, { timeoutMs: 200, staleMs: 500, pollIntervalMs: 10 })
      ).toThrow(/Timed out after 200ms/);
      expect(fs.readFileSync(lockPath, 'utf8')).toBe(content);
    }
  });

  test('stale lock takeover is serialized by the O_EXCL takeover guard', () => {
    const dir = makeTempDir('openpeach-swift-takeover-guard-');
    const lockPath = path.join(dir, '.build.lock');
    const guardPath = `${lockPath}.takeover`;
    const staleContent = JSON.stringify({ pid: 999_999_999, createdAt: Date.now(), buildKey: 'dead' });
    fs.writeFileSync(lockPath, staleContent, 'utf8');
    // A live contender is mid-takeover: nobody else may replace or delete the lock meanwhile
    fs.writeFileSync(guardPath, JSON.stringify({ pid: process.pid, host: os.hostname() }), 'utf8');

    expect(() => acquireBuildLock(lockPath, { timeoutMs: 200, pollIntervalMs: 10 })).toThrow(
      /Timed out after 200ms/
    );
    expect(fs.readFileSync(lockPath, 'utf8')).toBe(staleContent);

    // Once the contender's guard is gone, the stale lock is replaced (not deleted) atomically
    fs.rmSync(guardPath);
    const handle = acquireBuildLock(lockPath, { timeoutMs: 2_000, pollIntervalMs: 10 });
    expect(handle.recoveredStaleLock).toBe(true);
    expect(JSON.parse(fs.readFileSync(lockPath, 'utf8')).pid).toBe(process.pid);
    expect(fs.existsSync(guardPath)).toBe(false);
    handle.release();
    expect(fs.existsSync(lockPath)).toBe(false);
  });

  test('BuildLockHandle.refresh() renews the lock heartbeat (mtime) of the held lock only', () => {
    const dir = makeTempDir('openpeach-swift-lock-heartbeat-');
    const lockPath = path.join(dir, '.build.lock');
    const handle = acquireBuildLock(lockPath, { timeoutMs: 2_000 });
    try {
      const oldMtime = new Date(Date.now() - 600_000);
      fs.utimesSync(lockPath, oldMtime, oldMtime);
      handle.refresh();
      expect(Date.now() - fs.statSync(lockPath).mtimeMs).toBeLessThan(60_000);
    } finally {
      handle.release();
    }
    expect(fs.existsSync(lockPath)).toBe(false);
  });

  test('acquireBuildLockAsync waits for a busy lock without blocking the event loop', async () => {
    const dir = makeTempDir('openpeach-swift-async-lock-');
    const lockPath = path.join(dir, '.build.lock');
    fs.writeFileSync(
      lockPath,
      JSON.stringify({ pid: process.pid, host: os.hostname(), token: 'busy', createdAt: Date.now() }),
      'utf8'
    );

    const order: string[] = [];
    setTimeout(() => order.push('timer'), 0);
    const waited = acquireBuildLockAsync(lockPath, { timeoutMs: 200, pollIntervalMs: 20 }).then(
      () => order.push('acquired'),
      (err: Error) => order.push(`rejected:${err.message.includes('Timed out')}`)
    );
    await waited;
    expect(order).toEqual(['timer', 'rejected:true']);

    fs.rmSync(lockPath);
    const handle = await acquireBuildLockAsync(lockPath, { timeoutMs: 2_000 });
    expect(handle.pid).toBe(process.pid);
    handle.release();
    expect(fs.existsSync(lockPath)).toBe(false);
  });

  test('concurrent processes racing to recover one stale lock: exactly one takes it over, sections never overlap', async () => {
    const dir = makeTempDir('openpeach-swift-stale-race-');
    const lockPath = path.join(dir, '.build.lock');
    const logPath = path.join(dir, 'events.ndjson');
    const workerPath = path.join(dir, 'worker.ts');
    const builderModuleUrl = new URL('../src/swiftwasm-builder.ts', import.meta.url).href;
    fs.writeFileSync(
      workerPath,
      `import fs from 'node:fs';
import { withBuildLock } from ${JSON.stringify(builderModuleUrl)};
const [workerId, lockPath, logPath] = process.argv.slice(2) as [string, string, string];
withBuildLock(
  lockPath,
  (lock) => {
    fs.appendFileSync(logPath, JSON.stringify({ workerId, event: 'enter', recovered: lock.recoveredStaleLock }) + '\\n');
    Bun.sleepSync(30);
    fs.appendFileSync(logPath, JSON.stringify({ workerId, event: 'exit' }) + '\\n');
  },
  { timeoutMs: 20_000, pollIntervalMs: 5 }
);
`,
      'utf8'
    );
    fs.writeFileSync(
      lockPath,
      JSON.stringify({ pid: 999_999_999, createdAt: Date.now() - 600_000, buildKey: 'crashed' }),
      'utf8'
    );

    const procs = ['w1', 'w2', 'w3', 'w4'].map((id) =>
      Bun.spawn([process.execPath, workerPath, id, lockPath, logPath], {
        stdout: 'pipe',
        stderr: 'pipe',
      })
    );
    const outputs = await Promise.all(
      procs.map(async (p) => ({
        code: await p.exited,
        stderr: (await new Response(p.stderr).text()).trim(),
      }))
    );
    for (const out of outputs) {
      expect(out.stderr).toBe('');
      expect(out.code).toBe(0);
    }

    const events = fs
      .readFileSync(logPath, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { workerId: string; event: string; recovered?: boolean });
    expect(events.length).toBe(8);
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
    expect(events.filter((ev) => ev.recovered === true).length).toBe(1);
    expect(fs.existsSync(lockPath)).toBe(false);
    expect(fs.existsSync(`${lockPath}.takeover`)).toBe(false);
  });
});
