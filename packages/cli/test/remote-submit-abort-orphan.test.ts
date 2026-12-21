import { afterEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { packFilteredProjectArchive } from '../../qa/src/archive.ts';
import type {
  NativeVerifyBackend,
  NativeVerifyReport,
  NativeVerifyRequest,
} from '../../qa/src/native-verify-types.ts';
import { RemoteMacClientError, RemoteMacVerifyBackend } from '../../qa/src/remote-mac-client.ts';
import { startWorkerServer, type RunningWorkerServer } from '../src/commands/worker.ts';

const WORKER_TOKEN = 'test-orphan-submit-abort-token-0123456789';

const workers: RunningWorkerServer[] = [];
const tempDirs: string[] = [];

afterEach(() => {
  for (const w of workers.splice(0)) w.stop();
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function createFixtureProject(): string {
  const dir = makeTempDir('op-orphan-proj-');
  fs.mkdirSync(path.join(dir, 'App.xcodeproj'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'App.xcodeproj', 'project.pbxproj'), '// !$*UTF8*$!\\n{}\\n');
  fs.writeFileSync(path.join(dir, 'Main.swift'), 'import SwiftUI\\n');
  return dir;
}

function makeReport(outDir: string): NativeVerifyReport {
  return {
    schemaVersion: 1,
    passed: true,
    platform: 'ios',
    executionMode: 'local',
    device: { name: 'iPhone 16 Pro', udid: 'SIM-1', runtime: 'iOS-18-2' },
    build: {
      success: true,
      durationMs: 5,
      cacheHit: false,
      appBundlePath: path.join(outDir, 'App.app'),
      bundleId: 'dev.openpeach.demo',
      derivedDataPath: path.join(outDir, 'DerivedData'),
      scheme: 'App',
      command: 'xcodebuild',
    },
    launch: { launched: true, coldLaunchMs: 5, pid: 10 },
    logs: { crashCount: 0, errorCount: 0, crashes: [], logExcerpt: [] },
    artifacts: {},
    totalDurationMs: 10,
    timestamp: new Date(0).toISOString(),
  };
}

describe('RemoteMacVerifyBackend <-> worker abort-during-submit cancellation', () => {
  test('aborting while POST /v1/jobs response is in flight still cancels the started worker job', async () => {
    const backendEntered = Promise.withResolvers<void>();
    const releaseBackend = Promise.withResolvers<void>();
    let observedBackendSignal: AbortSignal | undefined;

    const backend: NativeVerifyBackend = {
      platform: 'ios',
      async isAvailable() {
        return { ok: true };
      },
      async verify(req: NativeVerifyRequest): Promise<NativeVerifyReport> {
        observedBackendSignal = req.signal;
        backendEntered.resolve();
        await releaseBackend.promise;
        return makeReport(req.outDir);
      },
    };

    const worker = startWorkerServer({
      host: '127.0.0.1',
      port: 0,
      token: WORKER_TOKEN,
      cacheDir: makeTempDir('op-orphan-cache-'),
      backend,
      evictIntervalMs: 0,
    });
    workers.push(worker);

    const releasePostResponse = Promise.withResolvers<void>();
    const wrappedFetch = Object.assign(
      async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        const method = (init?.method ?? 'GET').toUpperCase();
        if (method === 'POST' && url.endsWith('/v1/jobs')) {
          // Forward the POST to the real worker without aborting the server-side socket,
          // then pause before delivering the 202 response to the client so an abort can land
          // in the window after job creation and before response parsing.
          const { signal: clientSignal, ...restInit } = init ?? {};
          const realRes = await globalThis.fetch(input, restInit);
          await releasePostResponse.promise;
          if (clientSignal?.aborted) {
            throw new DOMException('Aborted', 'AbortError');
          }
          return realRes;
        }
        return globalThis.fetch(input, init);
      },
      { preconnect: globalThis.fetch.preconnect },
    );

    const client = new RemoteMacVerifyBackend({
      remoteUrl: worker.url,
      token: WORKER_TOKEN,
      fetchImpl: wrappedFetch,
      registerSigint: false,
    });

    const controller = new AbortController();
    const projectDir = createFixtureProject();
    const outDir = makeTempDir('op-orphan-out-');

    const verifyPromise = client.verify({
      projectDir,
      platform: 'ios',
      profile: false,
      outDir,
      signal: controller.signal,
    });

    // Worker has created the job and entered backend.verify(), while the client has not read 202.
    await backendEntered.promise;
    controller.abort();
    releasePostResponse.resolve();

    let caught: unknown;
    try {
      await verifyPromise;
    } catch (err) {
      caught = err;
    } finally {
      releaseBackend.resolve();
    }

    expect(caught).toBeInstanceOf(RemoteMacClientError);
    if (caught instanceof RemoteMacClientError) {
      expect(caught.code).toBe('ABORTED');
    }
    expect(observedBackendSignal?.aborted).toBe(true);
  });

  test('preemptive DELETE arriving before POST /v1/jobs finishes prevents starting the job', async () => {
    let verifyCalled = false;
    const backend: NativeVerifyBackend = {
      platform: 'ios',
      async isAvailable() {
        return { ok: true };
      },
      async verify(req: NativeVerifyRequest): Promise<NativeVerifyReport> {
        verifyCalled = true;
        return makeReport(req.outDir);
      },
    };

    const worker = startWorkerServer({
      host: '127.0.0.1',
      port: 0,
      token: WORKER_TOKEN,
      cacheDir: makeTempDir('op-orphan-preempt-cache-'),
      backend,
      evictIntervalMs: 0,
    });
    workers.push(worker);

    const projectDir = createFixtureProject();
    const archivePath = path.join(makeTempDir('op-orphan-tar-'), 'ws.tar.gz');
    const packed = await packFilteredProjectArchive(projectDir, archivePath);
    const clientJobId = 'job_preempt_test_0001';

    // DELETE arrives before the POST finishes ingestion
    const delRes = await fetch(`${worker.url}/v1/jobs/${clientJobId}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${WORKER_TOKEN}` },
    });
    expect(delRes.status).toBe(404);

    // Now the in-flight POST carrying the same clientJobId reaches the worker
    const form = new FormData();
    form.append(
      'metadata',
      JSON.stringify({
        jobId: clientJobId,
        contentHash: packed.contentHash,
        request: { platform: 'ios', profile: false },
      }),
    );
    const raw = fs.readFileSync(archivePath);
    form.append(
      'archive',
      new Blob([raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength)], {
        type: 'application/gzip',
      }),
      'workspace.tar.gz',
    );

    const postRes = await fetch(`${worker.url}/v1/jobs`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${WORKER_TOKEN}` },
      body: form,
    });
    expect(postRes.status).toBe(409);
    expect(verifyCalled).toBe(false);
  });

  test('legacy POST /v1/jobs without jobId still works and duplicate active jobId returns 409', async () => {
    const backendEntered = Promise.withResolvers<void>();
    const releaseBackend = Promise.withResolvers<void>();

    const backend: NativeVerifyBackend = {
      platform: 'ios',
      async isAvailable() {
        return { ok: true };
      },
      async verify(req: NativeVerifyRequest): Promise<NativeVerifyReport> {
        backendEntered.resolve();
        await releaseBackend.promise;
        return makeReport(req.outDir);
      },
    };

    const worker = startWorkerServer({
      host: '127.0.0.1',
      port: 0,
      token: WORKER_TOKEN,
      cacheDir: makeTempDir('op-orphan-compat-cache-'),
      backend,
      evictIntervalMs: 0,
    });
    workers.push(worker);

    const projectDir = createFixtureProject();
    const archivePath = path.join(makeTempDir('op-orphan-compat-tar-'), 'ws.tar.gz');
    const packed = await packFilteredProjectArchive(projectDir, archivePath);
    const raw = fs.readFileSync(archivePath);
    const makeForm = (jobId?: string) => {
      const form = new FormData();
      form.append(
        'metadata',
        JSON.stringify({
          ...(jobId ? { jobId } : {}),
          contentHash: packed.contentHash,
          request: { platform: 'ios', profile: false },
        }),
      );
      form.append(
        'archive',
        new Blob([raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength)], {
          type: 'application/gzip',
        }),
        'workspace.tar.gz',
      );
      return form;
    };

    try {
      // Legacy request with no jobId succeeds with server-generated id
      const legacyRes = await fetch(`${worker.url}/v1/jobs`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${WORKER_TOKEN}` },
        body: makeForm(),
      });
      expect(legacyRes.status).toBe(202);
      const legacyBody: unknown = await legacyRes.json();
      expect(
        typeof legacyBody === 'object' &&
          legacyBody !== null &&
          'jobId' in legacyBody &&
          typeof legacyBody.jobId === 'string' &&
          /^job_/.test(legacyBody.jobId),
      ).toBe(true);
      await backendEntered.promise;

      // Explicit client jobId accepted, duplicate rejected with 409
      const firstRes = await fetch(`${worker.url}/v1/jobs`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${WORKER_TOKEN}` },
        body: makeForm('job_explicit_dup_001'),
      });
      expect(firstRes.status).toBe(202);
      const firstBody: unknown = await firstRes.json();
      expect(
        typeof firstBody === 'object' &&
          firstBody !== null &&
          'jobId' in firstBody &&
          firstBody.jobId === 'job_explicit_dup_001',
      ).toBe(true);

      const dupRes = await fetch(`${worker.url}/v1/jobs`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${WORKER_TOKEN}` },
        body: makeForm('job_explicit_dup_001'),
      });
      expect(dupRes.status).toBe(409);
    } finally {
      releaseBackend.resolve();
    }
  });
});
