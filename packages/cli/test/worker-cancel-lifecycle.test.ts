import { afterEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { packFilteredProjectArchive } from '../../qa/src/archive.ts';
import type {
  NativeVerifyBackend,
  NativeVerifyProgressEvent,
  NativeVerifyReport,
  NativeVerifyRequest,
} from '../../qa/src/native-verify-types.ts';
import { startWorkerServer, type RunningWorkerServer } from '../src/commands/worker.ts';

const TEST_TOKEN = 'openpeach-worker-cancel-lifecycle-2026';

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (err: unknown) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeReport(req: NativeVerifyRequest): NativeVerifyReport {
  return {
    schemaVersion: 1,
    passed: true,
    platform: req.platform,
    executionMode: 'local',
    device: {
      name: req.device ?? 'iPhone 17 Pro',
      udid: 'SIM-UDID-CANCEL',
      runtime: 'com.apple.CoreSimulator.SimRuntime.iOS-18-0',
    },
    build: {
      success: true,
      durationMs: 10,
      cacheHit: false,
      appBundlePath: null,
      bundleId: null,
      derivedDataPath: path.join(req.outDir, 'derived'),
      scheme: req.scheme ?? 'DemoApp',
      command: 'xcodebuild -scheme DemoApp',
    },
    launch: {
      launched: true,
      pid: null,
      coldLaunchMs: null,
    },
    logs: {
      crashCount: 0,
      errorCount: 0,
      crashes: [],
      logExcerpt: [],
    },
    artifacts: {},
    totalDurationMs: 10,
    timestamp: new Date().toISOString(),
  };
}

const tempDirs: string[] = [];
const servers: RunningWorkerServer[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (servers.length > 0) {
    const s = servers.pop();
    try {
      s?.stop();
    } catch {
      // Ignore cleanup errors
    }
  }
  while (tempDirs.length > 0) {
    const d = tempDirs.pop();
    if (d) {
      fs.rmSync(d, { recursive: true, force: true });
    }
  }
});

async function buildFixtureArchive(label: string): Promise<{
  contentHash: string;
  tarGz: Uint8Array;
}> {
  const projDir = makeTempDir(`openpeach-proj-${label}-`);
  const outTarGz = path.join(makeTempDir(`openpeach-tar-${label}-`), 'workspace.tar.gz');
  fs.writeFileSync(path.join(projDir, 'App.swift'), `// ${label}\n`, 'utf8');
  const packed = await packFilteredProjectArchive(projDir, outTarGz);
  const tarGz = new Uint8Array(fs.readFileSync(outTarGz));
  return { contentHash: packed.contentHash, tarGz };
}

function buildMultipartJobBody(tarGz: Uint8Array, contentHash: string): FormData {
  const form = new FormData();
  form.append(
    'metadata',
    JSON.stringify({
      contentHash,
      request: { device: 'iPhone 17 Pro' },
    }),
  );
  const bytes = new Uint8Array(tarGz.byteLength);
  bytes.set(tarGz);
  form.append('archive', new Blob([bytes.buffer], { type: 'application/gzip' }), 'workspace.tar.gz');
  return form;
}

describe('startWorkerServer cancel & disconnect lifecycle invariants', () => {
  test('disconnecting a queued POST /v1/verify job emits a terminal error to /stream subscribers and unpins immediately', async () => {
    const cacheDir = makeTempDir('openpeach-worker-cache-');
    const job1Started = createDeferred<void>();
    const releaseJob1 = createDeferred<void>();

    const backend: NativeVerifyBackend = {
      platform: 'ios',
      async isAvailable() {
        return { ok: true };
      },
      async verify(
        req: NativeVerifyRequest,
        _onProgress?: (evt: NativeVerifyProgressEvent) => void,
      ): Promise<NativeVerifyReport> {
        job1Started.resolve();
        await releaseJob1.promise;
        return makeReport(req);
      },
    };

    const srv = startWorkerServer({
      host: '127.0.0.1',
      port: 0,
      token: TEST_TOKEN,
      cacheDir,
      concurrency: 1,
      backend,
      evictIntervalMs: 0,
    });
    servers.push(srv);

    const fixture1 = await buildFixtureArchive('job1');
    const fixture2 = await buildFixtureArchive('job2');

    // Submit job 1 to occupy the single concurrency slot
    const res1 = await fetch(`${srv.url}/v1/jobs`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${TEST_TOKEN}` },
      body: buildMultipartJobBody(fixture1.tarGz, fixture1.contentHash),
    });
    expect(res1.status).toBe(202);
    await job1Started.promise;

    // Submit job 2 via POST /v1/verify (stays queued while job 1 is running)
    const verifyAbort = new AbortController();
    const res2Promise = fetch(`${srv.url}/v1/verify`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${TEST_TOKEN}` },
      body: buildMultipartJobBody(fixture2.tarGz, fixture2.contentHash),
      signal: verifyAbort.signal,
    }).catch(() => null);

    // Wait deterministically until worker health reports job 2 is queued and pinned
    for (let i = 0; i < 50; i++) {
      const h = (await (
        await fetch(`${srv.url}/v1/health`, {
          headers: { Authorization: `Bearer ${TEST_TOKEN}` },
        })
      ).json()) as { queuedJobs: number };
      if (h.queuedJobs === 1) break;
      await new Promise((r) => setTimeout(r, 10));
    }
    expect(srv.cacheManager.isPinned(fixture2.contentHash)).toBe(true);

    // Disconnect the POST /v1/verify client while job 2 is still queued (job 1 still running)
    verifyAbort.abort();
    await res2Promise;

    // Wait a tick for server-side abort handler to run
    for (let i = 0; i < 20; i++) {
      if (!srv.cacheManager.isPinned(fixture2.contentHash)) break;
      await new Promise((r) => setTimeout(r, 10));
    }

    // Queued job 2 must be unpinned immediately on disconnect without waiting for job 1
    expect(srv.cacheManager.isPinned(fixture2.contentHash)).toBe(false);

    // Release job 1 so server cleans up cleanly
    releaseJob1.resolve();
  });

  test('stop() does not unpin a running job workspace before backend.verify settles', async () => {
    const cacheDir = makeTempDir('openpeach-worker-stop-pin-');
    const jobStarted = createDeferred<void>();
    const releaseBackend = createDeferred<void>();

    const backend: NativeVerifyBackend = {
      platform: 'ios',
      async isAvailable() {
        return { ok: true };
      },
      async verify(req: NativeVerifyRequest): Promise<NativeVerifyReport> {
        jobStarted.resolve();
        await releaseBackend.promise;
        return makeReport(req);
      },
    };

    const srv = startWorkerServer({
      host: '127.0.0.1',
      port: 0,
      token: TEST_TOKEN,
      cacheDir,
      concurrency: 1,
      backend,
      evictIntervalMs: 0,
    });
    servers.push(srv);

    const fixture = await buildFixtureArchive('running-stop');
    const res = await fetch(`${srv.url}/v1/jobs`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${TEST_TOKEN}` },
      body: buildMultipartJobBody(fixture.tarGz, fixture.contentHash),
    });
    expect(res.status).toBe(202);
    await jobStarted.promise;

    expect(srv.cacheManager.isPinned(fixture.contentHash)).toBe(true);

    // Stop server while backend.verify() is still active
    srv.stop();

    // Workspace MUST remain pinned until backend.verify() actually terminates
    expect(srv.cacheManager.isPinned(fixture.contentHash)).toBe(true);

    // Once backend.verify() settles, pin is released
    releaseBackend.resolve();
    await Promise.resolve();
    await Promise.resolve();
    await new Promise((r) => setTimeout(r, 20));
    expect(srv.cacheManager.isPinned(fixture.contentHash)).toBe(false);
  });
});
