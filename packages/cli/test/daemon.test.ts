import { afterEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type {
  NativeVerifyBackend,
  NativeVerifyReport,
  NativeVerifyRequest,
} from '../../qa/src/native-verify-types.ts';
import {
  DAEMON_USAGE,
  parseDaemonArgs,
  runDaemonCommand,
  startDaemonServer,
  type DaemonServerHandle,
} from '../src/commands/daemon.ts';
import {
  DAEMON_PROTOCOL_VERSION,
  DAEMON_STREAM_CONTENT_TYPE,
  WS_TOKEN_SUBPROTOCOL_PREFIX,
} from '../src/daemon/protocol.ts';

const TEST_TOKEN = 'test-daemon-secret-token-0123456789abcdef';
const REMOTE_SECRET = 'remote-worker-super-secret-9876543210';

const activeServers: DaemonServerHandle[] = [];
const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function rawHttpRequest(opts: {
  port: number;
  method?: string;
  path: string;
  headers?: Record<string, string>;
}): Promise<{ statusCode: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port: opts.port,
        method: opts.method ?? 'GET',
        path: opts.path,
        headers: opts.headers,
      },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          body += chunk;
        });
        res.on('end', () => {
          resolve({
            statusCode: res.statusCode ?? 0,
            headers: res.headers,
            body,
          });
        });
      },
    );
    req.on('error', reject);
    req.end();
  });
}

function makeFakeReport(outDir: string): NativeVerifyReport {
  return {
    schemaVersion: 1,
    passed: true,
    platform: 'ios',
    executionMode: 'xenoci',
    device: {
      name: 'iPhone 16 Pro',
      udid: 'SIM-UDID-1234',
      runtime: 'iOS-18-2',
    },
    build: {
      success: true,
      durationMs: 1200,
      cacheHit: false,
      appBundlePath: path.join(outDir, 'App.app'),
      bundleId: 'dev.openpeach.demo',
      derivedDataPath: path.join(outDir, 'DerivedData'),
      scheme: 'DemoApp',
      command: 'box xcodebuild',
    },
    launch: {
      launched: true,
      pid: 4242,
      coldLaunchMs: 410,
    },
    logs: {
      crashCount: 0,
      errorCount: 0,
      crashes: [],
      logExcerpt: [],
    },
    artifacts: {
      'screen.png': path.join(outDir, 'screen.png'),
    },
    totalDurationMs: 1850,
    timestamp: new Date().toISOString(),
  };
}

afterEach(async () => {
  while (activeServers.length > 0) {
    const srv = activeServers.pop()!;
    await srv.stop();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // Best-effort cleanup.
    }
  }
});

describe('openpeach daemon CLI arg parsing & subcommands', () => {
  test('rejects non-loopback --host with exit code 2', async () => {
    const stderrLines: string[] = [];
    const code = await runDaemonCommand(['start', '--host', '0.0.0.0'], {
      stderr: (s) => stderrLines.push(s),
    });
    expect(code).toBe(2);
    expect(stderrLines.join('\n')).toContain('non-loopback');
  });

  test('parseDaemonArgs parses start flags and repeatable --allow-origin', () => {
    const parsed = parseDaemonArgs([
      'start',
      '--port',
      '4800',
      '--foreground',
      '--token',
      TEST_TOKEN,
      '--allow-origin',
      'https://studio.example.com',
      '--allow-origin',
      'https://preview.example.com',
      '--open',
    ]);
    expect(parsed.subcommand).toBe('start');
    expect(parsed.port).toBe(4800);
    expect(parsed.foreground).toBe(true);
    expect(parsed.token).toBe(TEST_TOKEN);
    expect(parsed.allowOrigins).toEqual([
      'https://studio.example.com',
      'https://preview.example.com',
    ]);
    expect(parsed.open).toBe(true);
  });

  test('supports --help, status --json, and install --dry-run', async () => {
    const helpOut: string[] = [];
    expect(await runDaemonCommand(['--help'], { stdout: (s) => helpOut.push(s) })).toBe(0);
    expect(helpOut.join('\n')).toContain(DAEMON_USAGE.slice(0, 30));

    const stateDir = makeTempDir('op-daemon-cli-');
    const statusOut: string[] = [];
    expect(
      await runDaemonCommand(['status', '--json', '--state-dir', stateDir], {
        stdout: (s) => statusOut.push(s),
      }),
    ).toBe(0);
    const statusJson = JSON.parse(statusOut.join('\n')) as { running: boolean; host: string };
    expect(statusJson.running).toBe(false);
    expect(statusJson.host).toBe('127.0.0.1');

    const installOut: string[] = [];
    expect(
      await runDaemonCommand(['install', '--dry-run'], {
        stdout: (s) => installOut.push(s),
        autostartOptions: {
          platform: 'darwin',
          homeDir: stateDir,
          bunPath: '/usr/local/bin/bun',
        },
      }),
    ).toBe(0);
    const installJson = JSON.parse(installOut.join('\n')) as { dryRun: boolean; platform: string };
    expect(installJson.dryRun).toBe(true);
    expect(installJson.platform).toBe('darwin');
  });
});

describe('openpeach daemon HTTP/WS security, PNA, projects, and native-verify', () => {
  test('enforces Host DNS-rebinding 403 on every route', async () => {
    const stateDir = makeTempDir('op-daemon-host-');
    const handle = await startDaemonServer({
      port: 0,
      token: TEST_TOKEN,
      stateDir,
    });
    activeServers.push(handle);

    const rootRes = await rawHttpRequest({
      port: handle.port,
      path: '/',
      headers: { Host: `evil.attacker.com:${handle.port}` },
    });
    expect(rootRes.statusCode).toBe(403);

    const apiRes = await rawHttpRequest({
      port: handle.port,
      path: '/api/daemon/health',
      headers: {
        Host: `rebind.attacker.test:${handle.port}`,
        Authorization: `Bearer ${TEST_TOKEN}`,
      },
    });
    expect(apiRes.statusCode).toBe(403);

    const optRes = await rawHttpRequest({
      port: handle.port,
      method: 'OPTIONS',
      path: '/api/daemon/health',
      headers: {
        Host: `rebind.attacker.test:${handle.port}`,
        Origin: 'https://indosaram.github.io',
        'Access-Control-Request-Private-Network': 'true',
      },
    });
    expect(optRes.statusCode).toBe(403);

    const wsRes = await rawHttpRequest({
      port: handle.port,
      path: `/ws?token=${TEST_TOKEN}`,
      headers: {
        Host: `evil.local:${handle.port}`,
        Upgrade: 'websocket',
        Connection: 'Upgrade',
      },
    });
    expect(wsRes.statusCode).toBe(403);
  });

  test('serves GET / with injected window.__OPENPEACH_DAEMON__ and static assets', async () => {
    const stateDir = makeTempDir('op-daemon-ui-');
    const handle = await startDaemonServer({
      port: 0,
      token: TEST_TOKEN,
      stateDir,
    });
    activeServers.push(handle);

    const res = await fetch(`${handle.baseUrl}/`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/html');
    const html = await res.text();
    const expectedScript = `<script>window.__OPENPEACH_DAEMON__ = ${JSON.stringify({
      baseUrl: handle.baseUrl,
      token: TEST_TOKEN,
      version: DAEMON_PROTOCOL_VERSION,
    })};</script>`;
    expect(html).toContain(expectedScript);
    expect(html.indexOf(expectedScript)).toBeLessThan(html.toLowerCase().indexOf('</head>'));

    const staticRes = await fetch(`${handle.baseUrl}/compositor-worker.js`);
    expect(staticRes.status).toBe(200);
    expect(staticRes.headers.get('content-type')).toContain('javascript');
  });

  test('evaluates PNA preflight pass and fail correctly', async () => {
    const stateDir = makeTempDir('op-daemon-pna-');
    const handle = await startDaemonServer({
      port: 0,
      token: TEST_TOKEN,
      stateDir,
      allowedOrigins: ['https://custom.studio.test'],
    });
    activeServers.push(handle);

    // Allowed default origin with PNA request
    const passRes = await fetch(`${handle.baseUrl}/api/daemon/health`, {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://indosaram.github.io',
        'Access-Control-Request-Private-Network': 'true',
      },
    });
    expect(passRes.status).toBe(204);
    expect(passRes.headers.get('access-control-allow-origin')).toBe('https://indosaram.github.io');
    expect(passRes.headers.get('access-control-allow-private-network')).toBe('true');
    expect(passRes.headers.get('vary')).toContain('Access-Control-Request-Private-Network');

    // Allowed custom origin with PNA request
    const customPass = await fetch(`${handle.baseUrl}/api/daemon/projects`, {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://custom.studio.test',
        'Access-Control-Request-Private-Network': 'true',
      },
    });
    expect(customPass.status).toBe(204);
    expect(customPass.headers.get('access-control-allow-origin')).toBe('https://custom.studio.test');
    expect(customPass.headers.get('access-control-allow-private-network')).toBe('true');

    // Disallowed origin fails with 403 and no allow headers
    const failRes = await fetch(`${handle.baseUrl}/api/daemon/health`, {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://malicious.example.org',
        'Access-Control-Request-Private-Network': 'true',
      },
    });
    expect(failRes.status).toBe(403);
    expect(failRes.headers.get('access-control-allow-origin')).toBeNull();
    expect(failRes.headers.get('access-control-allow-private-network')).toBeNull();
  });

  test('enforces scoped HTTP Bearer-only auth and WS token auth modes', async () => {
    const stateDir = makeTempDir('op-daemon-auth-');
    const handle = await startDaemonServer({
      port: 0,
      token: TEST_TOKEN,
      stateDir,
    });
    activeServers.push(handle);

    // HTTP: missing Bearer -> 401
    expect((await fetch(`${handle.baseUrl}/api/daemon/health`)).status).toBe(401);

    // HTTP: ?token= query param alone is rejected -> 401
    expect(
      (await fetch(`${handle.baseUrl}/api/daemon/health?token=${TEST_TOKEN}`)).status,
    ).toBe(401);

    // HTTP: wrong Bearer -> 403
    expect(
      (
        await fetch(`${handle.baseUrl}/api/daemon/health`, {
          headers: { Authorization: 'Bearer wrong-token-value-123456' },
        })
      ).status,
    ).toBe(403);

    // HTTP: valid Bearer -> 200
    const okRes = await fetch(`${handle.baseUrl}/api/daemon/health`, {
      headers: { Authorization: `Bearer ${TEST_TOKEN}` },
    });
    expect(okRes.status).toBe(200);
    const health = (await okRes.json()) as { ok: boolean; version: number };
    expect(health.ok).toBe(true);
    expect(health.version).toBe(DAEMON_PROTOCOL_VERSION);

    // WS: missing token -> 401 HTTP response before upgrade
    const unauthWs = await rawHttpRequest({
      port: handle.port,
      path: '/ws',
      headers: {
        Host: `127.0.0.1:${handle.port}`,
        Upgrade: 'websocket',
        Connection: 'Upgrade',
      },
    });
    expect(unauthWs.statusCode).toBe(401);

    // WS: ?token= query param connects and receives connected + pong
    const wsQuery = new WebSocket(`ws://127.0.0.1:${handle.port}/ws?token=${TEST_TOKEN}`);
    const queryMessages: Array<{ type: string }> = [];
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('WS query timeout')), 5000);
      wsQuery.addEventListener('message', (ev) => {
        const msg = JSON.parse(String(ev.data)) as { type: string };
        queryMessages.push(msg);
        if (msg.type === 'connected') {
          wsQuery.send(JSON.stringify({ type: 'ping' }));
        } else if (msg.type === 'pong') {
          clearTimeout(timer);
          resolve();
        }
      });
      wsQuery.addEventListener('error', () => {
        clearTimeout(timer);
        reject(new Error('WS query error'));
      });
    });
    expect(queryMessages.map((m) => m.type)).toEqual(['connected', 'pong']);
    wsQuery.close();

    // WS: Sec-WebSocket-Protocol: openpeach-token.<token>
    const subproto = `${WS_TOKEN_SUBPROTOCOL_PREFIX}${TEST_TOKEN}`;
    const wsSub = new WebSocket(`ws://127.0.0.1:${handle.port}/ws`, [subproto]);
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('WS subprotocol timeout')), 5000);
      wsSub.addEventListener('message', (ev) => {
        const msg = JSON.parse(String(ev.data)) as { type: string };
        if (msg.type === 'connected') {
          clearTimeout(timer);
          resolve();
        }
      });
      wsSub.addEventListener('error', () => {
        clearTimeout(timer);
        reject(new Error('WS subprotocol error'));
      });
    });
    expect(wsSub.protocol).toBe(subproto);
    wsSub.close();
  });

  test('supports project CRUD, realpath dir validation, activate, and persistence', async () => {
    const stateDir = makeTempDir('op-daemon-proj-');
    const projDirA = makeTempDir('op-proj-a-');
    const projDirB = makeTempDir('op-proj-b-');
    fs.writeFileSync(path.join(projDirA, 'Package.swift'), '// swift-tools-version: 5.9\n');
    const notADirFile = path.join(projDirA, 'file.txt');
    fs.writeFileSync(notADirFile, 'hello');

    const handle = await startDaemonServer({
      port: 0,
      token: TEST_TOKEN,
      stateDir,
    });
    activeServers.push(handle);

    const authHeaders = {
      Authorization: `Bearer ${TEST_TOKEN}`,
      'Content-Type': 'application/json',
    };

    // Nonexistent path -> 400
    const missingRes = await fetch(`${handle.baseUrl}/api/daemon/projects`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ rootPath: path.join(stateDir, 'does-not-exist') }),
    });
    expect(missingRes.status).toBe(400);

    // Non-directory file -> 400
    const fileRes = await fetch(`${handle.baseUrl}/api/daemon/projects`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ rootPath: notADirFile }),
    });
    expect(fileRes.status).toBe(400);

    // Register Project A
    const regA = await fetch(`${handle.baseUrl}/api/daemon/projects`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ rootPath: projDirA, name: 'App Alpha' }),
    });
    expect(regA.status).toBe(201);
    const bodyA = (await regA.json()) as {
      id: string;
      name: string;
      rootPath: string;
      framework: string;
      activeProjectId: string;
    };
    expect(bodyA.name).toBe('App Alpha');
    expect(bodyA.rootPath).toBe(fs.realpathSync(projDirA));
    expect(bodyA.framework).toBe('swiftui');
    expect(bodyA.activeProjectId).toBe(bodyA.id);

    // Register Project B
    const regB = await fetch(`${handle.baseUrl}/api/daemon/projects`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ rootPath: projDirB, name: 'App Beta' }),
    });
    expect(regB.status).toBe(201);
    const bodyB = (await regB.json()) as { id: string };

    // Activate Project B
    const actB = await fetch(`${handle.baseUrl}/api/daemon/projects/${bodyB.id}/activate`, {
      method: 'POST',
      headers: authHeaders,
    });
    expect(actB.status).toBe(200);
    const actBody = (await actB.json()) as { activeProjectId: string };
    expect(actBody.activeProjectId).toBe(bodyB.id);

    // Verify persistence in <stateDir>/projects.json
    const persisted = JSON.parse(fs.readFileSync(handle.projectsPath, 'utf8')) as {
      activeProjectId: string;
      projects: Array<{ id: string }>;
    };
    expect(persisted.activeProjectId).toBe(bodyB.id);
    expect(persisted.projects.map((p) => p.id)).toEqual([bodyA.id, bodyB.id]);

    // Delete Project B -> active falls back to Project A
    const delB = await fetch(`${handle.baseUrl}/api/daemon/projects/${bodyB.id}`, {
      method: 'DELETE',
      headers: authHeaders,
    });
    expect(delB.status).toBe(200);
    const delBody = (await delB.json()) as { activeProjectId: string };
    expect(delBody.activeProjectId).toBe(bodyA.id);

    const listRes = await fetch(`${handle.baseUrl}/api/daemon/projects`, {
      headers: { Authorization: `Bearer ${TEST_TOKEN}` },
    });
    const listBody = (await listRes.json()) as {
      activeProjectId: string;
      projects: Array<{ id: string }>;
    };
    expect(listBody.activeProjectId).toBe(bodyA.id);
    expect(listBody.projects.map((p) => p.id)).toEqual([bodyA.id]);
  });

  test('streams NDJSON native-verify, redacts secrets, serves artifacts, blocks traversal 400, and cancels via DELETE', async () => {
    const stateDir = makeTempDir('op-daemon-nv-');
    const projDir = makeTempDir('op-nv-proj-');

    let cancelSignalObserved: AbortSignal | undefined;
    let cancelResolve: (() => void) | undefined;

    const handle = await startDaemonServer({
      port: 0,
      token: TEST_TOKEN,
      stateDir,
      resolveBackend: async (opts) => {
        if (opts.backend === 'local') {
          // Long-running cancellable job for DELETE test
          const cancellableBackend: NativeVerifyBackend = {
            platform: 'ios',
            isAvailable: async () => ({ ok: true }),
            verify: async (req: NativeVerifyRequest, onProgress) => {
              cancelSignalObserved = req.signal;
              onProgress?.({
                type: 'phase',
                phase: 'build',
                message: 'Building cancellable job...',
                timestampMs: Date.now(),
              });
              await new Promise<void>((resolve) => {
                cancelResolve = resolve;
                req.signal?.addEventListener('abort', () => resolve(), { once: true });
              });
              return makeFakeReport(req.outDir);
            },
          };
          return { mode: 'local', backend: cancellableBackend, reason: 'mock local' };
        }

        const fastBackend: NativeVerifyBackend = {
          platform: 'ios',
          isAvailable: async () => ({ ok: true }),
          verify: async (req: NativeVerifyRequest, onProgress) => {
            onProgress?.({
              type: 'phase',
              phase: 'build',
              message: `Starting build with token=${TEST_TOKEN} and remote=${REMOTE_SECRET}`,
              timestampMs: Date.now(),
            });
            fs.writeFileSync(path.join(req.outDir, 'screen.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
            onProgress?.({
              type: 'artifact',
              artifactName: 'screen.png',
              message: 'Captured screen.png',
              timestampMs: Date.now(),
            });
            return makeFakeReport(req.outDir);
          },
        };
        return { mode: 'xenoci', backend: fastBackend, reason: 'mock xenoci' };
      },
    });
    activeServers.push(handle);

    const authHeaders = {
      Authorization: `Bearer ${TEST_TOKEN}`,
      'Content-Type': 'application/json',
    };

    // Register active project
    const regRes = await fetch(`${handle.baseUrl}/api/daemon/projects`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ rootPath: projDir, name: 'NV Project' }),
    });
    expect(regRes.status).toBe(201);

    // 1. Start fast native-verify job
    const startRes = await fetch(`${handle.baseUrl}/api/daemon/native-verify`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ backend: 'xenoci', remoteToken: REMOTE_SECRET }),
    });
    expect(startRes.status).toBe(202);
    const { jobId, resolvedBackend } = (await startRes.json()) as {
      jobId: string;
      resolvedBackend: string;
    };
    expect(jobId).toBeTruthy();
    expect(resolvedBackend).toBe('xenoci');

    // 2. Stream NDJSON
    const streamRes = await fetch(`${handle.baseUrl}/api/daemon/native-verify/${jobId}/stream`, {
      headers: { Authorization: `Bearer ${TEST_TOKEN}` },
    });
    expect(streamRes.status).toBe(200);
    expect(streamRes.headers.get('content-type')).toBe(DAEMON_STREAM_CONTENT_TYPE);
    const ndjsonText = await streamRes.text();
    expect(ndjsonText).not.toContain(TEST_TOKEN);
    expect(ndjsonText).not.toContain(REMOTE_SECRET);
    expect(ndjsonText).toContain('[REDACTED]');

    const events = ndjsonText
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { type: string; report?: NativeVerifyReport });
    expect(events.some((e) => e.type === 'phase')).toBe(true);
    expect(events.some((e) => e.type === 'artifact')).toBe(true);
    const completeEvt = events.find((e) => e.type === 'complete');
    expect(completeEvt?.report?.passed).toBe(true);

    // 3. Download valid artifact
    const artRes = await fetch(
      `${handle.baseUrl}/api/daemon/native-verify/${jobId}/artifacts/screen.png`,
      { headers: { Authorization: `Bearer ${TEST_TOKEN}` } },
    );
    expect(artRes.status).toBe(200);
    expect(artRes.headers.get('content-type')).toBe('image/png');
    const bytes = new Uint8Array(await artRes.arrayBuffer());
    expect(Array.from(bytes)).toEqual([0x89, 0x50, 0x4e, 0x47]);

    // 4. Path traversal attempts -> 400 on encoded traversal, 400 or 404 (never 200 / leak) on raw unencoded `..`
    const encodedTraversalDouble = await fetch(
      `${handle.baseUrl}/api/daemon/native-verify/${jobId}/artifacts/%2e%2e%2f%2e%2e%2fdaemon.json`,
      { headers: { Authorization: `Bearer ${TEST_TOKEN}` } },
    );
    expect(encodedTraversalDouble.status).toBe(400);

    const encodedTraversalDotSlash = await fetch(
      `${handle.baseUrl}/api/daemon/native-verify/${jobId}/artifacts/..%2fdaemon.json`,
      { headers: { Authorization: `Bearer ${TEST_TOKEN}` } },
    );
    expect(encodedTraversalDotSlash.status).toBe(400);

    const rawTraversal = await rawHttpRequest({
      port: handle.port,
      path: `/api/daemon/native-verify/${jobId}/artifacts/../../daemon.json`,
      headers: {
        Host: `127.0.0.1:${handle.port}`,
        Authorization: `Bearer ${TEST_TOKEN}`,
      },
    });
    expect([400, 404]).toContain(rawTraversal.statusCode);
    expect(rawTraversal.statusCode).not.toBe(200);
    expect(rawTraversal.body).not.toContain(TEST_TOKEN);
    expect(rawTraversal.body).not.toContain('"createdAt"');

    // 5. Start cancellable job and cancel via DELETE
    const startCancelRes = await fetch(`${handle.baseUrl}/api/daemon/native-verify`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ backend: 'local' }),
    });
    expect(startCancelRes.status).toBe(202);
    const { jobId: cancelJobId } = (await startCancelRes.json()) as { jobId: string };

    const delRes = await fetch(`${handle.baseUrl}/api/daemon/native-verify/${cancelJobId}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${TEST_TOKEN}` },
    });
    expect(delRes.status).toBe(200);
    expect(cancelSignalObserved?.aborted).toBe(true);
    cancelResolve?.();

    const cancelStream = await fetch(
      `${handle.baseUrl}/api/daemon/native-verify/${cancelJobId}/stream`,
      { headers: { Authorization: `Bearer ${TEST_TOKEN}` } },
    );
    const cancelText = await cancelStream.text();
    expect(cancelText).toContain('cancelled');

    // 6. Clean stop() closes server and clears PID in daemon.json
    await handle.stop();
    const stateAfterStop = JSON.parse(fs.readFileSync(handle.statePath, 'utf8')) as {
      pid?: number;
      token: string;
    };
    expect(stateAfterStop.pid).toBeUndefined();
    expect(stateAfterStop.token).toBe(TEST_TOKEN);

    let connectionFailed = false;
    try {
      await fetch(`${handle.baseUrl}/api/daemon/health`, {
        headers: { Authorization: `Bearer ${TEST_TOKEN}` },
      });
    } catch {
      connectionFailed = true;
    }
    expect(connectionFailed).toBe(true);
  });
});
