import { afterEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  NativeVerifyBackend,
  NativeVerifyProgressEvent,
  NativeVerifyReport,
  NativeVerifyRequest,
} from '../../qa/src/native-verify-types.ts';
import { RemoteMacVerifyBackend } from '../../qa/src/remote-mac-client.ts';
import { startDaemonServer, type DaemonServerHandle } from '../src/commands/daemon.ts';
import { startWorkerServer, type RunningWorkerServer } from '../src/commands/worker.ts';

// End-to-end contract: daemon -> RemoteMacVerifyBackend -> worker. Only the native
// Xcode/simulator boundary (worker backend) and, where stated, the network (fetchImpl)
// are controlled.

const DAEMON_TOKEN = 'test-daemon-remote-contract-token-0123456789';
const WORKER_TOKEN = 'test-worker-remote-contract-token-0123456789';
const SCREENSHOT = 'screenshot.png';
const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const daemons: DaemonServerHandle[] = [];
const workers: RunningWorkerServer[] = [];
const tempDirs: string[] = [];

afterEach(async () => {
  for (const daemon of daemons.splice(0)) await daemon.stop();
  for (const worker of workers.splice(0)) worker.stop();
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function createProject(): string {
  const projectDir = makeTempDir('op-remote-contract-proj-');
  fs.mkdirSync(path.join(projectDir, 'MyApp.xcodeproj'), { recursive: true });
  fs.writeFileSync(
    path.join(projectDir, 'MyApp.xcodeproj', 'project.pbxproj'),
    '// !$*UTF8*$!\n{ archiveVersion = 1; }\n',
  );
  fs.writeFileSync(path.join(projectDir, 'App.swift'), 'import SwiftUI\n');
  return projectDir;
}

function makeReport(outDir: string): NativeVerifyReport {
  return {
    schemaVersion: 1,
    passed: true,
    platform: 'ios',
    executionMode: 'local',
    device: { name: 'iPhone 16 Pro', udid: 'SIM-UDID-1', runtime: 'iOS-18-2' },
    build: {
      success: true,
      durationMs: 10,
      cacheHit: false,
      appBundlePath: path.join(outDir, 'App.app'),
      bundleId: 'dev.openpeach.demo',
      derivedDataPath: path.join(outDir, 'DerivedData'),
      scheme: 'MyApp',
      command: 'xcodebuild',
    },
    launch: { launched: true, coldLaunchMs: 5, pid: 42 },
    logs: { crashCount: 0, errorCount: 0, crashes: [], logExcerpt: [] },
    artifacts: { [SCREENSHOT]: path.join(outDir, SCREENSHOT) },
    totalDurationMs: 20,
    timestamp: new Date(0).toISOString(),
  };
}

function createSimulatorBackend(afterArtifact?: Promise<void>): NativeVerifyBackend {
  return {
    platform: 'ios',
    async isAvailable() {
      return { ok: true };
    },
    async verify(req: NativeVerifyRequest, onProgress?: (evt: NativeVerifyProgressEvent) => void) {
      fs.writeFileSync(path.join(req.outDir, SCREENSHOT), PNG_BYTES);
      onProgress?.({
        type: 'artifact',
        phase: 'grade',
        message: 'Captured simulator screenshot',
        artifactName: SCREENSHOT,
        timestampMs: Date.now(),
      });
      onProgress?.({
        type: 'log',
        phase: 'grade',
        message: 'post-artifact-marker',
        timestampMs: Date.now(),
      });
      if (afterArtifact) await afterArtifact;
      return makeReport(req.outDir);
    },
  };
}

async function startStack(
  workerBackend: NativeVerifyBackend,
  fetchImpl: typeof fetch,
): Promise<{ daemon: DaemonServerHandle; jobId: string }> {
  const worker = startWorkerServer({
    host: '127.0.0.1',
    port: 0,
    token: WORKER_TOKEN,
    cacheDir: makeTempDir('op-remote-contract-cache-'),
    backend: workerBackend,
  });
  workers.push(worker);

  const daemon = await startDaemonServer({
    port: 0,
    token: DAEMON_TOKEN,
    stateDir: makeTempDir('op-remote-contract-state-'),
    resolveBackend: async () => ({
      mode: 'remote',
      backend: new RemoteMacVerifyBackend({
        remoteUrl: worker.url,
        token: WORKER_TOKEN,
        fetchImpl,
        registerSigint: false,
      }),
      reason: 'test',
    }),
  });
  daemons.push(daemon);

  const headers = { Authorization: `Bearer ${DAEMON_TOKEN}`, 'Content-Type': 'application/json' };
  const projectDir = createProject();
  const regRes = await fetch(`${daemon.baseUrl}/api/daemon/projects`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ rootPath: projectDir, name: 'Remote Contract' }),
  });
  expect(regRes.status).toBe(201);
  const startRes = await fetch(`${daemon.baseUrl}/api/daemon/native-verify`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ backend: 'remote' }),
  });
  expect(startRes.status).toBe(202);
  const { jobId } = (await startRes.json()) as { jobId: string };
  return { daemon, jobId };
}

async function consumeDaemonStream(
  daemon: DaemonServerHandle,
  jobId: string,
  onEvent: (evt: NativeVerifyProgressEvent) => Promise<void>,
): Promise<NativeVerifyProgressEvent[]> {
  const res = await fetch(`${daemon.baseUrl}/api/daemon/native-verify/${jobId}/stream`, {
    headers: { Authorization: `Bearer ${DAEMON_TOKEN}` },
  });
  expect(res.status).toBe(200);
  if (!res.body) throw new Error('daemon stream has no body');
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  const events: NativeVerifyProgressEvent[] = [];
  let buffer = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let idx = buffer.indexOf('\n');
    while (idx !== -1) {
      const line = buffer.slice(0, idx).trim();
      buffer = buffer.slice(idx + 1);
      if (line) {
        const evt = JSON.parse(line) as NativeVerifyProgressEvent;
        events.push(evt);
        await onEvent(evt);
      }
      idx = buffer.indexOf('\n');
    }
  }
  return events;
}

describe('daemon <-> RemoteMacVerifyBackend <-> worker job contract', () => {
  test('artifact download failure after the worker completes ends the daemon job with an error, not complete', async () => {
    // Network boundary: artifact downloads fail; every other request reaches the real worker.
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url.includes('/artifacts/')) {
        return new Response('artifact store unavailable', { status: 503 });
      }
      return fetch(input, init);
    }) as typeof fetch;

    const { daemon, jobId } = await startStack(createSimulatorBackend(), fetchImpl);
    const events = await consumeDaemonStream(daemon, jobId, async () => {});

    const terminal = events.filter((e) => e.type === 'complete' || e.type === 'error');
    expect(terminal.map((e) => e.type)).toEqual(['error']);
    expect(terminal[0]?.message).toContain('Failed to download remote artifact');
  });

  test('every artifact event streamed by the daemon names an artifact the daemon can serve', async () => {
    const { promise: workerJobGate, resolve: releaseWorkerJob } = Promise.withResolvers<void>();

    const { daemon, jobId } = await startStack(createSimulatorBackend(workerJobGate), fetch);

    const artifactStatuses: number[] = [];
    const events = await consumeDaemonStream(daemon, jobId, async (evt) => {
      if (evt.type === 'artifact' && evt.artifactName) {
        // Same request NativeBuildController.loadScreenshotArtifact() issues on this event.
        const res = await fetch(
          `${daemon.baseUrl}/api/daemon/native-verify/${jobId}/artifacts/${evt.artifactName}`,
          { headers: { Authorization: `Bearer ${DAEMON_TOKEN}` } },
        );
        await res.arrayBuffer();
        artifactStatuses.push(res.status);
      }
      if (evt.message === 'post-artifact-marker') {
        releaseWorkerJob();
      }
    });

    expect(events.some((e) => e.type === 'complete')).toBe(true);
    expect(artifactStatuses).toEqual([200]);
  });
});
