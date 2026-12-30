import { afterEach, describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  NativeVerifyBackend,
  NativeVerifyReport,
  NativeVerifyRequest,
} from '../../qa/src/native-verify-types.ts';
import {
  startWorkerServer,
  WorkspaceCacheManager,
  type RunningWorkerServer,
} from '../src/commands/worker.ts';

const TEST_TOKEN = 'openpeach-worker-cache-stats-token-2026';

const tempDirs: string[] = [];
const servers: RunningWorkerServer[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function trackServer(server: RunningWorkerServer): RunningWorkerServer {
  servers.push(server);
  return server;
}

function sha256(input: string): string {
  return createHash('sha256').update(input).digest('hex');
}

function writeWorkspace(
  mgr: WorkspaceCacheManager,
  hash: string,
  files: Record<string, number>,
  ts: number,
): void {
  const dir = mgr.getWorkspacePath(hash);
  fs.mkdirSync(dir, { recursive: true });
  for (const [rel, size] of Object.entries(files)) {
    const full = path.join(dir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, Buffer.alloc(size, 0x41));
  }
  mgr.markWorkspaceReady(hash, ts);
}

afterEach(() => {
  while (servers.length > 0) {
    const server = servers.pop()!;
    try {
      server.stop();
    } catch {
      // Ignore already stopped servers
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // Best-effort cleanup
    }
  }
});

describe('WorkspaceCacheManager cached size metadata', () => {
  test('matches fresh scan totalBytes, counts, and LRU eviction order exactly', () => {
    let fakeNow = 10_000_000;
    const cacheDir = makeTempDir('openpeach-cache-parity-');
    const mgr = new WorkspaceCacheManager({
      cacheDir,
      maxCacheBytes: 3_000,
      ttlMs: 60_000,
      now: () => fakeNow,
    });

    const hashA = sha256('ws-parity-A');
    const hashB = sha256('ws-parity-B');
    const hashC = sha256('ws-parity-C');

    writeWorkspace(mgr, hashA, { 'a.bin': 1_200, 'nested/b.bin': 300 }, fakeNow - 30_000);
    writeWorkspace(mgr, hashB, { 'b.bin': 1_100 }, fakeNow - 20_000);
    writeWorkspace(mgr, hashC, { 'c.bin': 1_000 }, fakeNow - 10_000);

    const ddDir = path.join(mgr.derivedDataDir, 'ios-app-dd');
    fs.mkdirSync(ddDir, { recursive: true });
    fs.writeFileSync(path.join(ddDir, 'obj.o'), Buffer.alloc(500, 0x42));
    mgr.touch('ios-app-dd', fakeNow - 5_000);

    const cachedStats = mgr.getStats();
    const freshMgr = new WorkspaceCacheManager({
      cacheDir,
      maxCacheBytes: 3_000,
      ttlMs: 60_000,
      now: () => fakeNow,
    });
    const freshStats = freshMgr.getStats();

    expect(cachedStats.workspaceCount).toBe(3);
    expect(cachedStats.derivedDataCount).toBe(1);
    expect(cachedStats.totalBytes).toBe(freshStats.totalBytes);

    // LRU eviction must evict oldest (hashA, then hashB) until <= 3000B
    const evictRes = mgr.evict();
    expect(evictRes.evicted).toEqual([hashA]);
    expect(evictRes.totalBytesAfter).toBeLessThanOrEqual(3_000);

    const postEvictFresh = new WorkspaceCacheManager({
      cacheDir,
      maxCacheBytes: 3_000,
      ttlMs: 60_000,
      now: () => fakeNow,
    }).getStats();
    expect(mgr.getStats().totalBytes).toBe(postEvictFresh.totalBytes);
    expect(mgr.getStats().workspaceCount).toBe(2);
    expect(mgr.getStats().derivedDataCount).toBe(1);
  });

  test('detects external manual deletion cleanly (ENOENT-safe) and updates stats to remaining bytes', () => {
    const fakeNow = 20_000_000;
    const cacheDir = makeTempDir('openpeach-cache-ext-del-');
    const mgr = new WorkspaceCacheManager({
      cacheDir,
      maxCacheBytes: 100_000,
      ttlMs: 60_000,
      now: () => fakeNow,
    });

    const hashA = sha256('ws-ext-del-A');
    const hashB = sha256('ws-ext-del-B');
    writeWorkspace(mgr, hashA, { 'file.bin': 2_000 }, fakeNow - 2_000);
    writeWorkspace(mgr, hashB, { 'file.bin': 1_500 }, fakeNow - 1_000);

    const ddDir = path.join(mgr.derivedDataDir, 'ext-del-dd');
    fs.mkdirSync(ddDir, { recursive: true });
    fs.writeFileSync(path.join(ddDir, 'cache.bin'), Buffer.alloc(800, 0x43));

    const before = mgr.getStats();
    expect(before.workspaceCount).toBe(2);
    expect(before.derivedDataCount).toBe(1);

    // Externally delete one workspace and the derived-data directory
    fs.rmSync(mgr.getWorkspacePath(hashA), { recursive: true, force: true });
    fs.rmSync(ddDir, { recursive: true, force: true });

    const after = mgr.getStats();
    const freshAfter = new WorkspaceCacheManager({
      cacheDir,
      maxCacheBytes: 100_000,
      ttlMs: 60_000,
      now: () => fakeNow,
    }).getStats();

    expect(after.workspaceCount).toBe(1);
    expect(after.derivedDataCount).toBe(0);
    expect(after.totalBytes).toBe(freshAfter.totalBytes);
    expect(after.totalBytes).toBeLessThan(before.totalBytes);

    // Subsequent evict() remains ENOENT-safe
    const evictRes = mgr.evict();
    expect(evictRes.totalBytesAfter).toBe(freshAfter.totalBytes);
  });

  test('invalidates mutable derived-data size after build job growth so eviction enforces byte caps', async () => {
    let fakeNow = 30_000_000;
    const cacheDir = makeTempDir('openpeach-cache-dd-growth-');
    const wsHash = sha256('ws-dd-growth-project');
    const staleHash = sha256('ws-dd-stale-evictable');
    const ddKey = 'ios-DemoApp-growth';

    let derivedDataDirPath = '';

    const backend: NativeVerifyBackend = {
      platform: 'ios',
      async isAvailable() {
        return { ok: true };
      },
      async verify(req: NativeVerifyRequest): Promise<NativeVerifyReport> {
        // Simulate Xcode build growing the mutable derived-data directory past maxCacheBytes
        fs.mkdirSync(derivedDataDirPath, { recursive: true });
        fs.writeFileSync(path.join(derivedDataDirPath, 'build-huge.o'), Buffer.alloc(4_000, 0x44));
        return {
          schemaVersion: 1,
          passed: true,
          platform: req.platform,
          executionMode: 'local',
          device: {
            name: req.device ?? 'iPhone 17 Pro',
            udid: 'SIM-UDID-GROWTH',
            runtime: 'com.apple.CoreSimulator.SimRuntime.iOS-18-0',
          },
          build: {
            success: true,
            durationMs: 5,
            cacheHit: false,
            appBundlePath: null,
            bundleId: null,
            derivedDataPath: derivedDataDirPath,
            scheme: 'DemoApp',
            command: 'xcodebuild -scheme DemoApp',
          },
          launch: { launched: true, pid: null, coldLaunchMs: null },
          logs: { crashCount: 0, errorCount: 0, crashes: [], logExcerpt: [] },
          artifacts: {},
          totalDurationMs: 5,
          timestamp: new Date().toISOString(),
        };
      },
    };

    const server = trackServer(
      startWorkerServer({
        token: TEST_TOKEN,
        port: 0,
        cacheDir,
        maxCacheBytes: 5_000,
        cacheTtlMs: 600_000,
        evictIntervalMs: 0,
        now: () => fakeNow,
        backend,
      }),
    );

    derivedDataDirPath = path.join(server.cacheManager.derivedDataDir, ddKey);

    // Seed two workspaces (~1000B each) and a small initial derived-data dir (200B)
    writeWorkspace(server.cacheManager, staleHash, { 'old.bin': 1_200 }, fakeNow - 20_000);
    writeWorkspace(server.cacheManager, wsHash, { 'app.swift': 1_000 }, fakeNow - 5_000);
    fs.mkdirSync(derivedDataDirPath, { recursive: true });
    fs.writeFileSync(path.join(derivedDataDirPath, 'init.o'), Buffer.alloc(200, 0x41));
    server.cacheManager.touch(ddKey, fakeNow - 1_000);

    // Warm the size cache before the build job runs
    const statsBefore = server.cacheManager.getStats();
    expect(statsBefore.totalBytes).toBeLessThan(5_000);
    expect(fs.existsSync(server.cacheManager.getWorkspacePath(staleHash))).toBe(true);

    // Run a job using the cached workspace; backend grows derived-data by 4,000B -> total > 5,000B
    fakeNow += 1_000;
    const res = await fetch(`${server.url}/v1/verify`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${TEST_TOKEN}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        contentHash: wsHash,
        request: { platform: 'ios', scheme: 'DemoApp' },
      }),
    });
    expect(res.status).toBe(200);
    // Drain NDJSON stream so job finishes and post-job evict() runs
    await res.text();

    // Post-job eviction should have seen the grown derived-data size and evicted staleHash
    const statsAfter = server.cacheManager.getStats();
    const freshStatsAfter = new WorkspaceCacheManager({
      cacheDir,
      maxCacheBytes: 5_000,
      ttlMs: 600_000,
      now: () => fakeNow,
    }).getStats();

    expect(fs.existsSync(server.cacheManager.getWorkspacePath(staleHash))).toBe(false);
    expect(statsAfter.totalBytes).toBe(freshStatsAfter.totalBytes);
    expect(statsAfter.totalBytes).toBeGreaterThan(4_000);
  });

  test('20,000 cached files: warm GET /v1/health responds in <5ms without blocking concurrent requests', async () => {
    const cacheDir = makeTempDir('openpeach-cache-20k-');
    const backend: NativeVerifyBackend = {
      platform: 'ios',
      async isAvailable() {
        return { ok: true };
      },
      async verify(): Promise<NativeVerifyReport> {
        throw new Error('not called');
      },
    };

    const server = trackServer(
      startWorkerServer({
        token: TEST_TOKEN,
        port: 0,
        cacheDir,
        maxCacheBytes: 1024 * 1024 * 1024,
        cacheTtlMs: 24 * 60 * 60 * 1000,
        evictIntervalMs: 0,
        backend,
      }),
    );

    // Populate 20,000 files across 20 workspaces (1,000 files each)
    const numWorkspaces = 20;
    const filesPerWorkspace = 1_000;
    const payload = Buffer.alloc(64, 0x61);
    const now = Date.now();
    for (let w = 0; w < numWorkspaces; w++) {
      const hash = sha256(`ws-20k-${w}`);
      const wsDir = server.cacheManager.getWorkspacePath(hash);
      for (let sub = 0; sub < 10; sub++) {
        const subDir = path.join(wsDir, `dir_${sub}`);
        fs.mkdirSync(subDir, { recursive: true });
        for (let f = 0; f < filesPerWorkspace / 10; f++) {
          fs.writeFileSync(path.join(subDir, `f_${f}.txt`), payload);
        }
      }
      server.cacheManager.markWorkspaceReady(hash, now - w * 1_000);
    }

    // Warm one request (also primes HTTP/keep-alive)
    const warmRes = await fetch(`${server.url}/v1/health`, {
      headers: { authorization: `Bearer ${TEST_TOKEN}` },
    });
    expect(warmRes.status).toBe(200);
    const warmBody = (await warmRes.json()) as {
      ok: boolean;
      cache: { workspaceCount: number; totalBytes: number };
    };
    expect(warmBody.ok).toBe(true);
    expect(warmBody.cache.workspaceCount).toBe(numWorkspaces);
    expect(warmBody.cache.totalBytes).toBeGreaterThan(numWorkspaces * filesPerWorkspace * 64);

    // Measure 20 warm GET /v1/health calls concurrently with /healthz
    const iterations = 20;
    const latenciesMs: number[] = [];
    for (let i = 0; i < iterations; i++) {
      const t0 = performance.now();
      const [h1, h2] = await Promise.all([
        fetch(`${server.url}/v1/health`, {
          headers: { authorization: `Bearer ${TEST_TOKEN}` },
        }),
        fetch(`${server.url}/healthz`),
      ]);
      await Promise.all([h1.text(), h2.text()]);
      latenciesMs.push(performance.now() - t0);
      expect(h1.status).toBe(200);
      expect(h2.status).toBe(200);
    }

    const avgMs = latenciesMs.reduce((a, b) => a + b, 0) / latenciesMs.length;
    expect(avgMs).toBeLessThan(5);
  }, 30_000);
});
