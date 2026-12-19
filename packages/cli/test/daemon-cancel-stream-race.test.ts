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
import {
  startDaemonServer,
  type DaemonServerHandle,
} from '../src/commands/daemon.ts';

const TEST_TOKEN = 'test-daemon-cancel-stream-token-0123456789';
const activeServers: DaemonServerHandle[] = [];
const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeFakeReport(outDir: string): NativeVerifyReport {
  return {
    schemaVersion: 1,
    passed: true,
    platform: 'ios',
    executionMode: 'xenoci',
    device: {
      name: 'iPhone 16 Pro',
      udid: 'SIM-UDID-9999',
      runtime: 'iOS-18-2',
    },
    build: {
      success: true,
      durationMs: 100,
      cacheHit: false,
      appBundlePath: path.join(outDir, 'App.app'),
      bundleId: 'dev.openpeach.demo',
      derivedDataPath: path.join(outDir, 'DerivedData'),
      scheme: 'DemoApp',
      command: 'box xcodebuild',
    },
    launch: {
      launched: true,
      coldLaunchMs: 50,
      pid: 1234,
    },
    logs: {
      crashCount: 0,
      errorCount: 0,
      crashes: [],
      logExcerpt: [],
    },
    artifacts: {},
    totalDurationMs: 150,
    timestamp: new Date().toISOString(),
  };
}

function parseNdjson(raw: string): NativeVerifyProgressEvent[] {
  return raw
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as NativeVerifyProgressEvent);
}

afterEach(async () => {
  for (const srv of activeServers.splice(0)) {
    await srv.stop();
  }
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('Daemon native-verify DELETE vs /stream and completion invariants', () => {
  test('GET /stream immediately after DELETE must replay terminal cancellation event rather than premature EOF', async () => {
    const stateDir = makeTempDir('openpeach-daemon-cancel-state-');
    const projectDir = makeTempDir('openpeach-daemon-cancel-proj-');

    let releaseVerify!: () => void;
    const verifyGate = new Promise<void>((resolve) => {
      releaseVerify = resolve;
    });
    let verifyStarted!: () => void;
    const verifyEntered = new Promise<void>((resolve) => {
      verifyStarted = resolve;
    });

    const slowBackend: NativeVerifyBackend = {
      platform: 'ios',
      async isAvailable() {
        return { ok: true };
      },
      async verify(req: NativeVerifyRequest) {
        verifyStarted();
        await verifyGate;
        return makeFakeReport(req.outDir);
      },
    };

    const daemon = await startDaemonServer({
      port: 0,
      stateDir,
      token: TEST_TOKEN,
      resolveBackend: async () => ({ mode: 'xenoci', backend: slowBackend, reason: 'test' }),
    });
    activeServers.push(daemon);

    const authHeaders = {
      Authorization: `Bearer ${TEST_TOKEN}`,
      'Content-Type': 'application/json',
    };

    const regRes = await fetch(`${daemon.baseUrl}/api/daemon/projects`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ rootPath: projectDir, name: 'Cancel Stream Test' }),
    });
    expect(regRes.status).toBe(201);

    const startRes = await fetch(`${daemon.baseUrl}/api/daemon/native-verify`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ backend: 'xenoci' }),
    });
    expect(startRes.status).toBe(202);
    const { jobId } = (await startRes.json()) as { jobId: string };
    await verifyEntered;

    // Cancel while backend.verify() is still unwinding.
    const delRes = await fetch(`${daemon.baseUrl}/api/daemon/native-verify/${jobId}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${TEST_TOKEN}` },
    });
    expect(delRes.status).toBe(200);

    // Connect to /stream BEFORE backend.verify() settles.
    const streamRes = await fetch(`${daemon.baseUrl}/api/daemon/native-verify/${jobId}/stream`, {
      headers: { Authorization: `Bearer ${TEST_TOKEN}` },
    });
    expect(streamRes.status).toBe(200);
    const events = parseNdjson(await streamRes.text());

    releaseVerify();

    const terminalEvents = events.filter((e) => e.type === 'error' || e.type === 'complete');
    expect(terminalEvents.length).toBe(1);
    expect(terminalEvents[0]?.type).toBe('error');
  });

  test('DELETE racing after onProgress(complete) must not emit duplicate contradictory terminal events', async () => {
    const stateDir = makeTempDir('openpeach-daemon-dup-state-');
    const projectDir = makeTempDir('openpeach-daemon-dup-proj-');

    let completeEmitted!: () => void;
    const onCompleteEmitted = new Promise<void>((resolve) => {
      completeEmitted = resolve;
    });
    let releaseReturn!: () => void;
    const returnGate = new Promise<void>((resolve) => {
      releaseReturn = resolve;
    });

    const racingBackend: NativeVerifyBackend = {
      platform: 'ios',
      async isAvailable() {
        return { ok: true };
      },
      async verify(req: NativeVerifyRequest, onProgress?: (evt: NativeVerifyProgressEvent) => void) {
        const report = makeFakeReport(req.outDir);
        onProgress?.({
          type: 'complete',
          message: 'Native verification passed',
          timestampMs: Date.now(),
          report,
        });
        completeEmitted();
        await returnGate;
        return report;
      },
    };

    const daemon = await startDaemonServer({
      port: 0,
      stateDir,
      token: TEST_TOKEN,
      resolveBackend: async () => ({ mode: 'xenoci', backend: racingBackend, reason: 'test' }),
    });
    activeServers.push(daemon);

    const authHeaders = {
      Authorization: `Bearer ${TEST_TOKEN}`,
      'Content-Type': 'application/json',
    };
    const regRes = await fetch(`${daemon.baseUrl}/api/daemon/projects`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ rootPath: projectDir, name: 'Dup Terminal Test' }),
    });
    expect(regRes.status).toBe(201);

    const startRes = await fetch(`${daemon.baseUrl}/api/daemon/native-verify`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ backend: 'xenoci' }),
    });
    expect(startRes.status).toBe(202);
    const { jobId } = (await startRes.json()) as { jobId: string };

    await onCompleteEmitted;

    // DELETE arrives after complete was already emitted via onProgress, before verify() returns.
    const delRes = await fetch(`${daemon.baseUrl}/api/daemon/native-verify/${jobId}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${TEST_TOKEN}` },
    });
    expect(delRes.status).toBe(200);

    releaseReturn();
    // Wait for stream to drain to completion.
    const streamRes = await fetch(`${daemon.baseUrl}/api/daemon/native-verify/${jobId}/stream`, {
      headers: { Authorization: `Bearer ${TEST_TOKEN}` },
    });
    expect(streamRes.status).toBe(200);
    const events = parseNdjson(await streamRes.text());

    const terminalEvents = events.filter((e) => e.type === 'error' || e.type === 'complete');
    expect(terminalEvents.length).toBe(1);
  });
});
