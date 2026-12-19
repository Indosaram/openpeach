import { describe, expect, test } from 'bun:test';
import {
  DaemonClient,
  type DaemonFetchLike,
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

function makeHealth(): DaemonHealthResponse {
  return {
    ok: true,
    version: 1,
    platform: 'darwin',
    arch: 'arm64',
    pid: 1234,
    activeProjectId: 'proj-1',
    capabilities: {
      localXcode: true,
      xenociBox: false,
      remoteWorkerConfigured: false,
    },
  };
}

function makeReport(passed: boolean): NativeVerifyReport {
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
    artifacts: {},
    timestamp: '2026-12-19T00:00:00.000Z',
  };
}

function makeNdjsonResponse(events: NativeVerifyProgressEvent[]): Response {
  const payload = events.map((e) => JSON.stringify(e)).join('\n') + (events.length > 0 ? '\n' : '');
  return new Response(payload, {
    status: 200,
    headers: { 'content-type': 'application/x-ndjson' },
  });
}

describe('Cross-module DaemonClient <-> NativeBuildController invariants', () => {
  test('disconnect() during in-flight checkHealth() must not let stale health response mark client connected', async () => {
    const healthGate = createDeferred<Response>();
    const fetchImpl: DaemonFetchLike = async (input) => {
      const url = String(input);
      if (url.endsWith('/api/daemon/health')) {
        return healthGate.promise;
      }
      return new Response(JSON.stringify({ projects: [], activeProjectId: null }), { status: 200 });
    };

    const client = new DaemonClient({
      env: { daemonBootstrap: { baseUrl: 'http://127.0.0.1:4788', token: 'secret-token-123456' } },
      fetchImpl,
    });

    const checkPromise = client.checkHealth();
    client.disconnect();
    expect(client.getState().status).toBe('offline');
    expect(client.getState().hasToken).toBe(false);

    healthGate.resolve(new Response(JSON.stringify(makeHealth()), { status: 200 }));
    await checkPromise;

    expect(client.getState().status).toBe('offline');
    expect(client.getState().hasToken).toBe(false);
    expect(client.getState().health).toBeNull();
  });

  test('disconnect() during in-flight listProjects() must not repopulate projects after disconnect', async () => {
    const projectsRequested = createDeferred<void>();
    const projectsGate = createDeferred<Response>();
    const fetchImpl: DaemonFetchLike = async (input) => {
      const url = String(input);
      if (url.endsWith('/api/daemon/health')) {
        return new Response(JSON.stringify(makeHealth()), { status: 200 });
      }
      if (url.endsWith('/api/daemon/projects')) {
        projectsRequested.resolve();
        return projectsGate.promise;
      }
      return new Response('not found', { status: 404 });
    };

    const client = new DaemonClient({
      env: { daemonBootstrap: { baseUrl: 'http://127.0.0.1:4788', token: 'secret-token-123456' } },
      fetchImpl,
    });

    const connectPromise = client.connect();
    await projectsRequested.promise;

    client.disconnect();
    projectsGate.resolve(
      new Response(
        JSON.stringify({
          activeProjectId: 'proj-1',
          projects: [
            {
              id: 'proj-1',
              name: 'Demo',
              rootPath: '/tmp/demo',
              framework: 'react-native',
              lastOpenedAt: '2026-12-19T00:00:00.000Z',
            },
          ],
        }),
        { status: 200 }
      )
    );
    await connectPromise;

    expect(client.getState().status).toBe('offline');
    expect(client.getState().projects).toHaveLength(0);
    expect(client.getState().activeProjectId).toBeNull();
  });

  test('stale cancelBuild() awaiting cancelNativeVerify(job-1) must not clobber a newly started job-2', async () => {
    const cancelJob1Gate = createDeferred<Response>();
    const job1StreamStarted = createDeferred<void>();
    const job2StreamGate = createDeferred<Response>();
    let jobCounter = 0;

    const fetchImpl: DaemonFetchLike = async (input, init) => {
      const url = String(input);
      if (url.endsWith('/api/daemon/health')) {
        return new Response(JSON.stringify(makeHealth()), { status: 200 });
      }
      if (url.endsWith('/api/daemon/projects')) {
        return new Response(JSON.stringify({ projects: [], activeProjectId: null }), { status: 200 });
      }
      if (url.endsWith('/api/daemon/native-verify') && init?.method === 'POST') {
        jobCounter += 1;
        return new Response(
          JSON.stringify({ jobId: `job-${jobCounter}`, resolvedBackend: 'local' }),
          { status: 200 }
        );
      }
      if (url.includes('/api/daemon/native-verify/job-1/stream')) {
        job1StreamStarted.resolve();
        // Stay pending until aborted
        return new Promise<Response>((_res, rej) => {
          init?.signal?.addEventListener('abort', () => {
            rej(new DOMException('Aborted', 'AbortError'));
          });
        });
      }
      if (url.endsWith('/api/daemon/native-verify/job-1') && init?.method === 'DELETE') {
        return cancelJob1Gate.promise;
      }
      if (url.includes('/api/daemon/native-verify/job-2/stream')) {
        return job2StreamGate.promise;
      }
      return new Response('ok', { status: 200 });
    };

    const daemon = new DaemonClient({
      env: { daemonBootstrap: { baseUrl: 'http://127.0.0.1:4788', token: 'secret-token-123456' } },
      fetchImpl,
    });
    await daemon.connect();

    const controller = new NativeBuildController(daemon);
    const build1Promise = controller.runBuild();
    await job1StreamStarted.promise;

    // Cancel job-1: aborts job-1 immediately, but DELETE /job-1 stays in flight
    const cancel1Promise = controller.cancelBuild();
    await build1Promise;
    expect(controller.getState().runStatus).toBe('cancelled');

    // Start job-2 while job-1's DELETE request is still in flight
    const build2Promise = controller.runBuild();
    expect(controller.getState().runStatus).toBe('running');

    // Now stale DELETE /job-1 finishes
    cancelJob1Gate.resolve(new Response(null, { status: 204 }));
    await cancel1Promise;

    // job-2 must STILL be running (not clobbered to 'cancelled' by job-1's cancelBuild!)
    expect(controller.getState().runStatus).toBe('running');

    // Cleanly finish job-2
    job2StreamGate.resolve(
      makeNdjsonResponse([
        { type: 'complete', phase: 'grade', message: 'done', timestampMs: 10, report: makeReport(true) },
      ])
    );
    await build2Promise;
    expect(controller.getState().runStatus).toBe('passed');
    controller.dispose();
  });
});
