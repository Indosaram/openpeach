import { describe, expect, test } from 'bun:test';
import {
  DaemonClient,
  type DaemonHealthResponse,
  type NativeVerifyProgressEvent,
  type NativeVerifyReport,
} from '../src/daemon-client.ts';
import { NativeBuildController } from '../src/native-build-controller.ts';

function createDeferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (err: unknown) => void;
} {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeReport(passed: boolean, artifactName: string): NativeVerifyReport {
  return {
    schemaVersion: 1,
    passed,
    platform: 'ios',
    executionMode: 'local',
    device: { name: 'iPhone 16 Pro', udid: 'test-udid', runtime: 'iOS-18-0' },
    build: {
      success: passed,
      durationMs: 100,
      cacheHit: false,
      appBundlePath: '/tmp/Test.app',
      bundleId: 'com.openpeach.test',
      derivedDataPath: '/tmp/dd',
      scheme: 'TestApp',
      command: 'xcodebuild',
    },
    launch: { launched: passed, pid: passed ? 42 : null, coldLaunchMs: passed ? 20 : null },
    logs: { crashCount: 0, errorCount: 0, crashes: [], logExcerpt: [] },
    totalDurationMs: 120,
    artifacts: { [artifactName]: artifactName },
    timestamp: '2026-12-19T00:00:00.000Z',
  };
}

function makeHealth(): DaemonHealthResponse {
  return {
    ok: true,
    version: 1,
    platform: 'darwin',
    arch: 'arm64',
    pid: 1234,
    activeProjectId: null,
    capabilities: {
      localXcode: true,
      xenociBox: false,
      remoteWorkerConfigured: false,
    },
  };
}

function makeNdjsonResponse(events: NativeVerifyProgressEvent[]): Response {
  const payload = events.map((e) => JSON.stringify(e)).join('\n') + (events.length > 0 ? '\n' : '');
  return new Response(payload, {
    status: 200,
    headers: { 'content-type': 'application/x-ndjson' },
  });
}

describe('NativeBuildController state-machine invariants', () => {
  test('premature stream EOF without report must fail rather than mark runStatus passed', async () => {
    const fetchImpl: typeof fetch = (async (input) => {
      const url = String(input);
      if (url.endsWith('/api/daemon/health')) {
        return new Response(JSON.stringify(makeHealth()), { status: 200 });
      }
      if (url.endsWith('/api/daemon/projects')) {
        return new Response(JSON.stringify({ projects: [], activeProjectId: null }), { status: 200 });
      }
      if (url.endsWith('/api/daemon/native-verify')) {
        return new Response(JSON.stringify({ jobId: 'job-eof', resolvedBackend: 'local' }), {
          status: 200,
        });
      }
      if (url.includes('/api/daemon/native-verify/job-eof/stream')) {
        // Stream terminates with only a progress log and NO complete report
        return makeNdjsonResponse([
          { type: 'phase', phase: 'build', message: 'Compiling...', timestampMs: 10 },
        ]);
      }
      return new Response('not found', { status: 404 });
    }) as typeof fetch;

    const daemon = new DaemonClient({
      env: { daemonBootstrap: { baseUrl: 'http://127.0.0.1:4788', token: 'test-token-1234567890' } },
      fetchImpl,
    });
    await daemon.connect();

    const controller = new NativeBuildController(daemon);
    await controller.runBuild();

    expect(controller.getState().runStatus).toBe('failed');
    controller.dispose();
  });

  test('stale screenshot artifact from an earlier job must not overwrite a later job screenshot', async () => {
    const job1ShotGate = createDeferred<Response>();
    let jobCounter = 0;

    const fetchImpl: typeof fetch = (async (input) => {
      const url = String(input);
      if (url.endsWith('/api/daemon/health')) {
        return new Response(JSON.stringify(makeHealth()), { status: 200 });
      }
      if (url.endsWith('/api/daemon/projects')) {
        return new Response(JSON.stringify({ projects: [], activeProjectId: null }), { status: 200 });
      }
      if (url.endsWith('/api/daemon/native-verify')) {
        jobCounter += 1;
        return new Response(
          JSON.stringify({ jobId: `job-${jobCounter}`, resolvedBackend: 'local' }),
          { status: 200 }
        );
      }
      if (url.includes('/api/daemon/native-verify/job-1/stream')) {
        return makeNdjsonResponse([
          {
            type: 'artifact',
            phase: 'grade',
            artifactName: 'job1-shot.png',
            message: 'shot 1',
            timestampMs: 10,
          },
          {
            type: 'complete',
            phase: 'grade',
            message: 'done 1',
            timestampMs: 20,
            report: makeReport(true, 'job1-shot.png'),
          },
        ]);
      }
      if (url.includes('/api/daemon/native-verify/job-2/stream')) {
        return makeNdjsonResponse([
          {
            type: 'artifact',
            phase: 'grade',
            artifactName: 'job2-shot.png',
            message: 'shot 2',
            timestampMs: 30,
          },
          {
            type: 'complete',
            phase: 'grade',
            message: 'done 2',
            timestampMs: 40,
            report: makeReport(true, 'job2-shot.png'),
          },
        ]);
      }
      if (url.includes('/artifacts/job1-shot.png')) {
        return job1ShotGate.promise;
      }
      if (url.includes('/artifacts/job2-shot.png')) {
        return new Response(new Uint8Array([137, 80, 78, 71]), {
          status: 200,
          headers: { 'content-type': 'image/png' },
        });
      }
      return new Response('not found', { status: 404 });
    }) as typeof fetch;

    let urlIdx = 0;
    const job2BlobCreated = createDeferred<void>();
    const job1BlobCreated = createDeferred<void>();
    const daemon = new DaemonClient({
      env: { daemonBootstrap: { baseUrl: 'http://127.0.0.1:4788', token: 'test-token-1234567890' } },
      fetchImpl,
      createObjectURL: () => {
        const idx = ++urlIdx;
        if (idx === 1) job2BlobCreated.resolve();
        if (idx === 2) job1BlobCreated.resolve();
        return `blob:test-${idx}`;
      },
    });
    await daemon.connect();

    const controller = new NativeBuildController(daemon);
    await controller.runBuild(); // job-1 completes while job1-shot.png is still in flight
    await controller.runBuild(); // job-2 completes and loads job2-shot.png

    await job2BlobCreated.promise;
    await Promise.resolve();
    expect(controller.getState().activeJobId).toBe('job-2');
    expect(controller.getState().screenshotName).toBe('job2-shot.png');

    // Now stale job-1 screenshot resolves late
    job1ShotGate.resolve(
      new Response(new Uint8Array([137, 80, 78, 71]), {
        status: 200,
        headers: { 'content-type': 'image/png' },
      })
    );
    await job1BlobCreated.promise;
    await Promise.resolve();

    expect(controller.getState().screenshotName).toBe('job2-shot.png');
    controller.dispose();
  });

  test('cancelBuild when no build is running must not clobber a passed terminal status', async () => {
    const fetchImpl: typeof fetch = (async (input) => {
      const url = String(input);
      if (url.endsWith('/api/daemon/health')) {
        return new Response(JSON.stringify(makeHealth()), { status: 200 });
      }
      if (url.endsWith('/api/daemon/projects')) {
        return new Response(JSON.stringify({ projects: [], activeProjectId: null }), { status: 200 });
      }
      if (url.endsWith('/api/daemon/native-verify')) {
        return new Response(JSON.stringify({ jobId: 'job-done', resolvedBackend: 'local' }), {
          status: 200,
        });
      }
      if (url.includes('/api/daemon/native-verify/job-done/stream')) {
        return makeNdjsonResponse([
          {
            type: 'complete',
            phase: 'grade',
            message: 'done',
            timestampMs: 20,
            report: makeReport(true, 'done.png'),
          },
        ]);
      }
      if (url.includes('/artifacts/done.png')) {
        return new Response(new Uint8Array([137, 80, 78, 71]), { status: 200 });
      }
      return new Response('ok', { status: 200 });
    }) as typeof fetch;

    const daemon = new DaemonClient({
      env: { daemonBootstrap: { baseUrl: 'http://127.0.0.1:4788', token: 'test-token-1234567890' } },
      fetchImpl,
      createObjectURL: () => 'blob:done',
    });
    await daemon.connect();

    const controller = new NativeBuildController(daemon);
    await controller.runBuild();
    expect(controller.getState().runStatus).toBe('passed');

    await controller.cancelBuild();
    expect(controller.getState().runStatus).toBe('passed');
    controller.dispose();
  });
});
