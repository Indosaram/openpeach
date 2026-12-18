import { afterEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type {
  NativeVerifyBackend,
  NativeVerifyProgressEvent,
  NativeVerifyReport,
  NativeVerifyRequest,
} from '../../qa/src/native-verify-types.ts';
import {
  DAEMON_USAGE,
  DaemonCommandError,
  parseDaemonArgs,
  runDaemonCommand,
  startDaemonServer,
  type RunningDaemonServer,
} from '../src/commands/daemon.ts';
import {
  DAEMON_PROTOCOL_VERSION,
  DAEMON_ROUTES,
  DAEMON_STREAM_CONTENT_TYPE,
  DEFAULT_DAEMON_HOST,
  WS_TOKEN_SUBPROTOCOL_PREFIX,
  type DaemonHealthResponse,
  type DaemonNativeVerifyStartResponse,
  type DaemonProjectListResponse,
} from '../src/daemon/protocol.ts';

const TEST_TOKEN = 'test-daemon-secret-token-1234567890abcdef';
const tempDirs: string[] = [];
const activeDaemons: RunningDaemonServer[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeFakeReport(
  artifacts: Record<string, string> = {},
  executionMode: 'local' | 'remote' | 'xenoci' = 'xenoci',
): NativeVerifyReport {
  return {
    schemaVersion: 1,
    passed: true,
    platform: 'ios',
    executionMode,
    provider: {
      name: executionMode,
      sponsor: executionMode === 'xenoci' ? 'XenoCI (Mac mini M4)' : undefined,
    },
    device: {
      name: 'iPhone 17 Pro',
      udid: 'SIM-UDID-0001',
      runtime: 'iOS 19.0',
    },
    build: {
      success: true,
      durationMs: 1200,
      cacheHit: false,
      appBundlePath: '/tmp/App.app',
      bundleId: 'com.openpeach.demo',
      derivedDataPath: '/tmp/DerivedData',
      scheme: 'DemoApp',
      command: 'box build --platform ios',
    },
    launch: {
      launched: true,
      pid: 4242,
      coldLaunchMs: 310,
    },
    logs: {
      crashCount: 0,
      errorCount: 0,
      crashes: [],
      logExcerpt: [],
    },
    artifacts,
    totalDurationMs: 1850,
    timestamp: new Date().toISOString(),
  };
}

async function readNdjsonStream(res: Response): Promise<NativeVerifyProgressEvent[]> {
  const text = await res.text();
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as NativeVerifyProgressEvent);
}

afterEach(async () => {
  while (activeDaemons.length > 0) {
    const daemon = activeDaemons.pop()!;
    try {
      await daemon.stop();
    } catch {
      // Ignore cleanup errors
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 1. CLI Argument Parsing & Subcommands
// ---------------------------------------------------------------------------

describe('parseDaemonArgs & runDaemonCommand', () => {
  test('parses start, stop, status, install, uninstall flags accurately', () => {
    const startArgs = parseDaemonArgs(
      [
        'start',
        '--port',
        '4810',
        '--foreground',
        '--token',
        TEST_TOKEN,
        '--allow-origin',
        'https://studio.example.com',
        '--allow-origin=https://preview.example.com/',
        '--open',
      ],
      {},
    );
    expect(startArgs.help).toBe(false);
    expect(startArgs.subcommand).toBe('start');
    expect(startArgs.port).toBe(4810);
    expect(startArgs.host).toBe(DEFAULT_DAEMON_HOST);
    expect(startArgs.foreground).toBe(true);
    expect(startArgs.token).toBe(TEST_TOKEN);
    expect(startArgs.allowOrigins).toEqual([
      'https://studio.example.com',
      'https://preview.example.com',
    ]);
    expect(startArgs.open).toBe(true);

    const statusArgs = parseDaemonArgs(['status', '--json'], {});
    expect(statusArgs.subcommand).toBe('status');
    expect(statusArgs.json).toBe(true);

    const installArgs = parseDaemonArgs(['install', '--dry-run', '--port', '4795'], {});
    expect(installArgs.subcommand).toBe('install');
    expect(installArgs.dryRun).toBe(true);
    expect(installArgs.port).toBe(4795);
  });

  test('rejects non-loopback --host with exit code 2', async () => {
    expect(() => parseDaemonArgs(['start', '--host', '0.0.0.0'], {})).toThrow(DaemonCommandError);
    try {
      parseDaemonArgs(['start', '--host', '0.0.0.0'], {});
    } catch (err) {
      expect(err).toBeInstanceOf(DaemonCommandError);
      expect((err as DaemonCommandError).exitCode).toBe(2);
    }

    const errs: string[] = [];
    const code = await runDaemonCommand(['start', '--host', '192.168.1.50'], {
      stderr: (line) => errs.push(line),
    });
    expect(code).toBe(2);
    expect(errs.join('\n')).toContain('127.0.0.1');
  });

  test('rejects short --token with exit code 2 and never leaks token in stderr', async () => {
    const shortSecret = 'short-secret-12';
    const errs: string[] = [];
    const code = await runDaemonCommand(['start', '--token', shortSecret], {
      stderr: (line) => errs.push(line),
    });
    expect(code).toBe(2);
    expect(errs.join('\n')).not.toContain(shortSecret);
  });

  test('prints DAEMON_USAGE on --help and returns 0', async () => {
    const out: string[] = [];
    const code = await runDaemonCommand(['--help'], {
      stdout: (line) => out.push(line),
    });
    expect(code).toBe(0);
    expect(out.join('\n')).toBe(DAEMON_USAGE);
  });

  test('supports install --dry-run and uninstall via injectable autostart helpers', async () => {
    const out: string[] = [];
    let installCalled = false;
    let uninstallCalled = false;

    const installCode = await runDaemonCommand(['install', '--dry-run', '--port', '4792'], {
      hostPlatform: 'darwin',
      stdout: (line) => out.push(line),
      installAutostart: async (opts) => {
        installCalled = true;
        expect(opts.dryRun).toBe(true);
        expect(opts.port).toBe(4792);
        return {
          ok: true,
          dryRun: true,
          platform: 'darwin',
          serviceName: 'dev.openpeach.daemon',
          targetPath: '/tmp/dev.openpeach.daemon.plist',
          content: '<plist/>',
          commandsExecuted: [],
          plannedCommands: [],
        };
      },
    });
    expect(installCode).toBe(0);
    expect(installCalled).toBe(true);
    expect(out.join('\n')).toContain('[dry-run]');

    const uninstallCode = await runDaemonCommand(['uninstall'], {
      hostPlatform: 'darwin',
      stdout: (line) => out.push(line),
      uninstallAutostart: async () => {
        uninstallCalled = true;
        return {
          ok: true,
          dryRun: false,
          platform: 'darwin',
          serviceName: 'dev.openpeach.daemon',
          targetPath: '/tmp/dev.openpeach.daemon.plist',
          removedFile: true,
          commandsExecuted: [],
          plannedCommands: [],
        };
      },
    });
    expect(uninstallCode).toBe(0);
    expect(uninstallCalled).toBe(true);
  });

  test('status --json masks pairing token and stop sends SIGTERM to persisted PID', async () => {
    const stateDir = makeTempDir('openpeach-daemon-cli-');
    const statePath = path.join(stateDir, 'daemon-state.json');
    fs.writeFileSync(
      statePath,
      JSON.stringify({
        version: DAEMON_PROTOCOL_VERSION,
        token: TEST_TOKEN,
        host: DEFAULT_DAEMON_HOST,
        port: 4791,
        pid: 98765,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      }),
      'utf8',
    );

    let alive = true;
    const statusOut: string[] = [];
    const statusCode = await runDaemonCommand(['status', '--json', '--state-dir', stateDir], {
      stdout: (line) => statusOut.push(line),
      isProcessAlive: (pid) => pid === 98765 && alive,
      probeCapabilities: () => ({
        localXcode: false,
        xenociBox: true,
        remoteWorkerConfigured: false,
      }),
    });
    expect(statusCode).toBe(0);
    const rawJson = statusOut.join('\n');
    expect(rawJson).not.toContain(TEST_TOKEN);
    const parsed = JSON.parse(rawJson);
    expect(parsed.running).toBe(true);
    expect(parsed.pid).toBe(98765);
    expect(parsed.capabilities.xenociBox).toBe(true);
    expect(parsed.maskedPairingUrl).toContain('[REDACTED]');

    const signalsSent: Array<{ pid: number; signal: string }> = [];
    const stopOut: string[] = [];
    const stopCode = await runDaemonCommand(['stop', '--state-dir', stateDir], {
      stdout: (line) => stopOut.push(line),
      isProcessAlive: (pid) => pid === 98765 && alive,
      killProcess: (pid, signal) => {
        signalsSent.push({ pid, signal });
        alive = false;
      },
    });
    expect(stopCode).toBe(0);
    expect(signalsSent).toEqual([{ pid: 98765, signal: 'SIGTERM' }]);
    const updatedState = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    expect(updatedState.pid).toBeUndefined();
    expect(updatedState.token).toBe(TEST_TOKEN);
  });
});

// ---------------------------------------------------------------------------
// 2. Security: Loopback Host DNS-Rebinding, PNA Preflight & Scoped Token Auth
// ---------------------------------------------------------------------------

describe('daemon HTTP/WS security invariants', () => {
  test('rejects DNS-rebound Host header with 403 on GET / and /api/daemon/health, and injects bootstrap config only after Host check', async () => {
    const stateDir = makeTempDir('openpeach-daemon-host-');
    const webDir = makeTempDir('openpeach-daemon-web-');
    fs.writeFileSync(
      path.join(webDir, 'index.html'),
      '<!doctype html><html><head><title>Studio</title></head><body>OK</body></html>',
      'utf8',
    );

    const daemon = startDaemonServer({
      port: 0,
      token: TEST_TOKEN,
      stateDir,
      webPublicDir: webDir,
    });
    activeDaemons.push(daemon);

    // DNS-rebound Host on GET /
    const badHome = await fetch(`${daemon.url}/`, {
      headers: { Host: `evil.rebind.test:${daemon.port}` },
    });
    expect(badHome.status).toBe(403);
    const badHomeText = await badHome.text();
    expect(badHomeText).not.toContain(TEST_TOKEN);
    expect(badHomeText).not.toContain('__OPENPEACH_DAEMON__');

    // DNS-rebound Host on /api/daemon/health
    const badApi = await fetch(`${daemon.url}${DAEMON_ROUTES.HEALTH}`, {
      headers: {
        Host: `attacker.local:${daemon.port}`,
        Authorization: `Bearer ${TEST_TOKEN}`,
      },
    });
    expect(badApi.status).toBe(403);

    // Valid loopback Host on GET / injects same-origin bootstrap config
    const okHome = await fetch(`${daemon.url}/`);
    expect(okHome.status).toBe(200);
    const html = await okHome.text();
    expect(html).toContain('window.__OPENPEACH_DAEMON__=');
    expect(html).toContain(`http://127.0.0.1:${daemon.port}`);
    expect(html).toContain(TEST_TOKEN);
  });

  test('enforces Origin allowlist and PNA preflight pass/fail', async () => {
    const stateDir = makeTempDir('openpeach-daemon-pna-');
    const daemon = startDaemonServer({
      port: 0,
      token: TEST_TOKEN,
      stateDir,
      allowOrigins: ['https://custom-studio.example'],
    });
    activeDaemons.push(daemon);

    // Allowlisted default hosted origin PNA preflight -> 204 + PNA header
    const allowedPna = await fetch(`${daemon.url}${DAEMON_ROUTES.HEALTH}`, {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://indosaram.github.io',
        'Access-Control-Request-Private-Network': 'true',
      },
    });
    expect(allowedPna.status).toBe(204);
    expect(allowedPna.headers.get('access-control-allow-origin')).toBe(
      'https://indosaram.github.io',
    );
    expect(allowedPna.headers.get('access-control-allow-private-network')).toBe('true');
    expect(allowedPna.headers.get('vary')).toContain('Origin');

    // Custom --allow-origin PNA preflight -> 204 + PNA header
    const customPna = await fetch(`${daemon.url}${DAEMON_ROUTES.HEALTH}`, {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://custom-studio.example',
        'Access-Control-Request-Private-Network': 'true',
      },
    });
    expect(customPna.status).toBe(204);
    expect(customPna.headers.get('access-control-allow-private-network')).toBe('true');

    // Disallowed origin preflight -> 403 without CORS/PNA headers
    const deniedPna = await fetch(`${daemon.url}${DAEMON_ROUTES.HEALTH}`, {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://attacker.test',
        'Access-Control-Request-Private-Network': 'true',
      },
    });
    expect(deniedPna.status).toBe(403);
    expect(deniedPna.headers.get('access-control-allow-origin')).toBeNull();
    expect(deniedPna.headers.get('access-control-allow-private-network')).toBeNull();

    // Disallowed origin GET with valid Bearer token -> still 403
    const deniedGet = await fetch(`${daemon.url}${DAEMON_ROUTES.HEALTH}`, {
      headers: {
        Origin: 'https://attacker.test',
        Authorization: `Bearer ${TEST_TOKEN}`,
      },
    });
    expect(deniedGet.status).toBe(403);
  });

  test('enforces scoped HTTP Bearer-only auth (rejects ?token= with 401 and bad Bearer with 403)', async () => {
    const stateDir = makeTempDir('openpeach-daemon-auth-');
    const daemon = startDaemonServer({
      port: 0,
      token: TEST_TOKEN,
      stateDir,
      probeCapabilities: () => ({
        localXcode: true,
        xenociBox: false,
        remoteWorkerConfigured: true,
      }),
    });
    activeDaemons.push(daemon);

    // Missing Authorization header -> 401
    const missingRes = await fetch(`${daemon.url}${DAEMON_ROUTES.HEALTH}`);
    expect(missingRes.status).toBe(401);

    // ?token= query param on HTTP REST route -> 401 (never accepted on HTTP REST)
    const queryRes = await fetch(
      `${daemon.url}${DAEMON_ROUTES.HEALTH}?token=${encodeURIComponent(TEST_TOKEN)}`,
    );
    expect(queryRes.status).toBe(401);

    // Wrong-length Bearer token -> 403 (no RangeError)
    const wrongRes = await fetch(`${daemon.url}${DAEMON_ROUTES.HEALTH}`, {
      headers: { Authorization: 'Bearer wrong' },
    });
    expect(wrongRes.status).toBe(403);

    // Valid Bearer token -> 200
    const okRes = await fetch(`${daemon.url}${DAEMON_ROUTES.HEALTH}`, {
      headers: { Authorization: `Bearer ${TEST_TOKEN}` },
    });
    expect(okRes.status).toBe(200);
    const body = (await okRes.json()) as DaemonHealthResponse;
    expect(body.ok).toBe(true);
    expect(body.version).toBe(DAEMON_PROTOCOL_VERSION);
    expect(body.capabilities).toEqual({
      localXcode: true,
      xenociBox: false,
      remoteWorkerConfigured: true,
    });
  });

  test('enforces scoped WebSocket auth (rejects unauthenticated/bad-origin, accepts subprotocol and ?token=)', async () => {
    const stateDir = makeTempDir('openpeach-daemon-ws-');
    const daemon = startDaemonServer({
      port: 0,
      token: TEST_TOKEN,
      stateDir,
    });
    activeDaemons.push(daemon);

    // Unauthenticated upgrade request -> 401
    const noAuth = await fetch(`${daemon.url}${DAEMON_ROUTES.WS}`);
    expect(noAuth.status).toBe(401);

    // Disallowed Origin -> 403
    const badOrigin = await fetch(`${daemon.url}${DAEMON_ROUTES.WS}?token=${TEST_TOKEN}`, {
      headers: { Origin: 'https://evil.example' },
    });
    expect(badOrigin.status).toBe(403);

    // Valid Sec-WebSocket-Protocol: openpeach-token.<token>
    const protoWs = new WebSocket(daemon.wsUrl, `${WS_TOKEN_SUBPROTOCOL_PREFIX}${TEST_TOKEN}`);
    const helloMsg = await new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('WS hello timeout')), 3000);
      protoWs.addEventListener('message', (evt) => {
        clearTimeout(timer);
        resolve(JSON.parse(String(evt.data)) as Record<string, unknown>);
      });
      protoWs.addEventListener('error', () => {
        clearTimeout(timer);
        reject(new Error('WS error'));
      });
    });
    expect(helloMsg.type).toBe('daemon_hello');
    expect(helloMsg.version).toBe(DAEMON_PROTOCOL_VERSION);
    expect(protoWs.protocol).toBe(`${WS_TOKEN_SUBPROTOCOL_PREFIX}${TEST_TOKEN}`);

    // Ping/pong over WS
    const pongPromise = new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('WS pong timeout')), 3000);
      protoWs.addEventListener('message', (evt) => {
        const parsed = JSON.parse(String(evt.data)) as Record<string, unknown>;
        if (parsed.type === 'pong') {
          clearTimeout(timer);
          resolve(parsed);
        }
      });
    });
    protoWs.send(JSON.stringify({ type: 'ping' }));
    const pong = await pongPromise;
    expect(pong.type).toBe('pong');
    protoWs.close();

    // Valid ?token= query param on WS
    const queryWs = new WebSocket(`${daemon.wsUrl}?token=${encodeURIComponent(TEST_TOKEN)}`);
    const queryHello = await new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('WS query hello timeout')), 3000);
      queryWs.addEventListener('message', (evt) => {
        clearTimeout(timer);
        resolve(JSON.parse(String(evt.data)) as Record<string, unknown>);
      });
      queryWs.addEventListener('error', () => {
        clearTimeout(timer);
        reject(new Error('WS query error'));
      });
    });
    expect(queryHello.type).toBe('daemon_hello');
    queryWs.close();
  });
});

// ---------------------------------------------------------------------------
// 3. Multi-Project Registry CRUD, Validation & Lazy Activation
// ---------------------------------------------------------------------------

describe('daemon multi-project registry & lazy activation', () => {
  test('validates directories, persists projects.json, switches active project with teardown, and deletes cleanly', async () => {
    const stateDir = makeTempDir('openpeach-daemon-proj-state-');
    const proj1Dir = makeTempDir('openpeach-proj-rn-');
    const proj2Dir = makeTempDir('openpeach-proj-swift-');
    const regularFile = path.join(proj1Dir, 'not-a-dir.txt');
    fs.writeFileSync(regularFile, 'hello', 'utf8');
    fs.writeFileSync(
      path.join(proj1Dir, 'package.json'),
      JSON.stringify({ name: 'rn-demo', dependencies: { 'react-native': '0.76.0' } }),
      'utf8',
    );
    fs.writeFileSync(path.join(proj2Dir, 'Package.swift'), '// swift-tools-version: 5.9\n', 'utf8');

    const activatedIds: string[] = [];
    const stoppedIds: string[] = [];

    const daemon = startDaemonServer({
      port: 0,
      token: TEST_TOKEN,
      stateDir,
      projectActivator: (project) => {
        activatedIds.push(project.id);
        return {
          project,
          stop: () => {
            stoppedIds.push(project.id);
          },
        };
      },
    });
    activeDaemons.push(daemon);

    const authHeaders = {
      Authorization: `Bearer ${TEST_TOKEN}`,
      'Content-Type': 'application/json',
    };

    // Missing path -> 400
    const missingRes = await fetch(`${daemon.url}${DAEMON_ROUTES.PROJECTS}`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ rootPath: path.join(stateDir, 'does-not-exist') }),
    });
    expect(missingRes.status).toBe(400);

    // Regular file instead of directory -> 400
    const fileRes = await fetch(`${daemon.url}${DAEMON_ROUTES.PROJECTS}`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ rootPath: regularFile }),
    });
    expect(fileRes.status).toBe(400);

    // Register project 1 & project 2
    const reg1 = await fetch(`${daemon.url}${DAEMON_ROUTES.PROJECTS}`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ rootPath: proj1Dir, name: 'RN Demo' }),
    });
    expect(reg1.status).toBe(201);
    const reg1Json = (await reg1.json()) as { project: { id: string; framework: string } };
    expect(reg1Json.project.framework).toBe('react-native');

    const reg2 = await fetch(`${daemon.url}${DAEMON_ROUTES.PROJECTS}`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ rootPath: proj2Dir, name: 'SwiftUI Demo' }),
    });
    expect(reg2.status).toBe(201);
    const reg2Json = (await reg2.json()) as { project: { id: string; framework: string } };
    expect(reg2Json.project.framework).toBe('swiftui');

    // Persisted in projects.json
    expect(fs.existsSync(daemon.projectsPath)).toBe(true);
    const listRes = await fetch(`${daemon.url}${DAEMON_ROUTES.PROJECTS}`, {
      headers: { Authorization: `Bearer ${TEST_TOKEN}` },
    });
    const listBody = (await listRes.json()) as DaemonProjectListResponse;
    expect(listBody.projects.length).toBe(2);
    expect(listBody.activeProjectId).toBeNull();

    // Activate project 1
    const act1 = await fetch(
      `${daemon.url}/api/daemon/projects/${reg1Json.project.id}/activate`,
      { method: 'POST', headers: { Authorization: `Bearer ${TEST_TOKEN}` } },
    );
    expect(act1.status).toBe(200);
    expect(activatedIds).toEqual([reg1Json.project.id]);
    expect(stoppedIds).toEqual([]);

    // Switch to project 2 -> tears down project 1 lazily
    const act2 = await fetch(
      `${daemon.url}/api/daemon/projects/${reg2Json.project.id}/activate`,
      { method: 'POST', headers: { Authorization: `Bearer ${TEST_TOKEN}` } },
    );
    expect(act2.status).toBe(200);
    expect(activatedIds).toEqual([reg1Json.project.id, reg2Json.project.id]);
    expect(stoppedIds).toEqual([reg1Json.project.id]);

    // Health reflects activeProjectId === project 2
    const healthRes = await fetch(`${daemon.url}${DAEMON_ROUTES.HEALTH}`, {
      headers: { Authorization: `Bearer ${TEST_TOKEN}` },
    });
    const health = (await healthRes.json()) as DaemonHealthResponse;
    expect(health.activeProjectId).toBe(reg2Json.project.id);

    // Delete active project 2 -> tears down session and clears activeProjectId
    const del2 = await fetch(`${daemon.url}/api/daemon/projects/${reg2Json.project.id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${TEST_TOKEN}` },
    });
    expect(del2.status).toBe(200);
    expect(stoppedIds).toEqual([reg1Json.project.id, reg2Json.project.id]);

    const healthAfterDel = (await (
      await fetch(`${daemon.url}${DAEMON_ROUTES.HEALTH}`, {
        headers: { Authorization: `Bearer ${TEST_TOKEN}` },
      })
    ).json()) as DaemonHealthResponse;
    expect(healthAfterDel.activeProjectId).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// 4. Native Verify NDJSON Streaming, Artifact Confinement & DELETE Cancel
// ---------------------------------------------------------------------------

describe('daemon native verify NDJSON streaming, artifacts & cancellation', () => {
  test('streams NDJSON events with secret redaction, serves confined artifacts, and rejects path traversal with 400', async () => {
    const stateDir = makeTempDir('openpeach-daemon-nv-state-');
    const projDir = makeTempDir('openpeach-daemon-nv-proj-');
    const outsideSecretFile = path.join(stateDir, 'outside-secret.txt');
    fs.writeFileSync(outsideSecretFile, 'TOP-SECRET-DATA', 'utf8');

    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const leakedXenoToken = 'xenoci_live_super_secret_token_99999';

    const mockXenoCiBackend: NativeVerifyBackend = {
      platform: 'ios',
      async isAvailable() {
        return { ok: true };
      },
      async verify(req: NativeVerifyRequest, onProgress) {
        expect(req.signal).toBeDefined();
        onProgress?.({
          type: 'phase',
          phase: 'upload',
          message: `Uploading workspace with token ${leakedXenoToken} and ${TEST_TOKEN}`,
          timestampMs: Date.now(),
        });
        onProgress?.({
          type: 'phase',
          phase: 'build',
          message: 'Building iOS app on XenoCI Mac mini M4',
          timestampMs: Date.now(),
        });

        const shotPath = path.join(req.outDir, 'launch.png');
        fs.writeFileSync(shotPath, pngBytes);
        // Create an escaping symlink inside artifactsDir to test realpath confinement
        fs.symlinkSync(outsideSecretFile, path.join(req.outDir, 'escape-link.txt'));

        onProgress?.({
          type: 'artifact',
          phase: 'grade',
          message: 'Captured launch screenshot',
          artifactName: 'launch.png',
          timestampMs: Date.now(),
        });
        return makeFakeReport({ screenshot: shotPath }, 'xenoci');
      },
    };

    const daemon = startDaemonServer({
      port: 0,
      token: TEST_TOKEN,
      stateDir,
      env: { XENOCI_TOKEN: leakedXenoToken },
      backends: { xenoci: mockXenoCiBackend },
      projectActivator: (project) => ({ project, stop: () => {} }),
    });
    activeDaemons.push(daemon);

    const authHeaders = {
      Authorization: `Bearer ${TEST_TOKEN}`,
      'Content-Type': 'application/json',
    };

    // Register & activate project
    const reg = (await (
      await fetch(`${daemon.url}${DAEMON_ROUTES.PROJECTS}`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ rootPath: projDir, name: 'Verify App' }),
      })
    ).json()) as { project: { id: string } };
    await fetch(`${daemon.url}/api/daemon/projects/${reg.project.id}/activate`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${TEST_TOKEN}` },
    });

    // Start native verify job
    const startRes = await fetch(`${daemon.url}${DAEMON_ROUTES.NATIVE_VERIFY}`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ backend: 'xenoci', scheme: 'VerifyApp' }),
    });
    expect(startRes.status).toBe(202);
    const { jobId, resolvedBackend } = (await startRes.json()) as DaemonNativeVerifyStartResponse;
    expect(resolvedBackend).toBe('xenoci');
    expect(jobId.startsWith('nv-')).toBe(true);

    // Consume NDJSON stream
    const streamRes = await fetch(
      `${daemon.url}/api/daemon/native-verify/${jobId}/stream`,
      { headers: { Authorization: `Bearer ${TEST_TOKEN}` } },
    );
    expect(streamRes.status).toBe(200);
    expect(streamRes.headers.get('content-type')).toBe(DAEMON_STREAM_CONTENT_TYPE);
    const events = await readNdjsonStream(streamRes);
    const rawStreamJson = JSON.stringify(events);
    expect(rawStreamJson).not.toContain(leakedXenoToken);
    expect(rawStreamJson).not.toContain(TEST_TOKEN);
    expect(rawStreamJson).toContain('[REDACTED]');

    expect(events.some((e) => e.type === 'phase' && e.phase === 'upload')).toBe(true);
    expect(events.some((e) => e.type === 'phase' && e.phase === 'build')).toBe(true);
    const completeEvt = events.find((e) => e.type === 'complete');
    expect(completeEvt).toBeDefined();
    expect(completeEvt?.report?.passed).toBe(true);
    expect(completeEvt?.report?.executionMode).toBe('xenoci');
    expect(completeEvt?.report?.artifacts?.screenshot).toBe('launch.png');

    // Download valid artifact
    const artRes = await fetch(
      `${daemon.url}/api/daemon/native-verify/${jobId}/artifacts/launch.png`,
      { headers: { Authorization: `Bearer ${TEST_TOKEN}` } },
    );
    expect(artRes.status).toBe(200);
    expect(artRes.headers.get('content-type')).toBe('image/png');
    const downloaded = new Uint8Array(await artRes.arrayBuffer());
    expect(downloaded).toEqual(pngBytes);

    // Path traversal via URL-encoded ../ -> 400
    const traversal1 = await fetch(
      `${daemon.url}/api/daemon/native-verify/${jobId}/artifacts/..%2Foutside-secret.txt`,
      { headers: { Authorization: `Bearer ${TEST_TOKEN}` } },
    );
    expect(traversal1.status).toBe(400);

    // Path traversal via nested slash -> 400
    const traversal2 = await fetch(
      `${daemon.url}/api/daemon/native-verify/${jobId}/artifacts/sub%2Ffile.png`,
      { headers: { Authorization: `Bearer ${TEST_TOKEN}` } },
    );
    expect(traversal2.status).toBe(400);

    // Symlink escape inside artifactsDir -> 400
    const symlinkEscape = await fetch(
      `${daemon.url}/api/daemon/native-verify/${jobId}/artifacts/escape-link.txt`,
      { headers: { Authorization: `Bearer ${TEST_TOKEN}` } },
    );
    expect(symlinkEscape.status).toBe(400);
  });

  test('cancels in-flight native verify job via DELETE and aborts backend signal', async () => {
    const stateDir = makeTempDir('openpeach-daemon-cancel-state-');
    const projDir = makeTempDir('openpeach-daemon-cancel-proj-');

    let signalAborted = false;
    let notifyVerifyStarted!: () => void;
    const verifyStarted = new Promise<void>((resolve) => {
      notifyVerifyStarted = resolve;
    });

    const slowBackend: NativeVerifyBackend = {
      platform: 'ios',
      async isAvailable() {
        return { ok: true };
      },
      async verify(req: NativeVerifyRequest, onProgress) {
        onProgress?.({
          type: 'phase',
          phase: 'build',
          message: 'Long-running build started',
          timestampMs: Date.now(),
        });
        notifyVerifyStarted();
        return await new Promise<NativeVerifyReport>((_resolve, reject) => {
          req.signal?.addEventListener(
            'abort',
            () => {
              signalAborted = true;
              reject(new Error('Aborted by daemon'));
            },
            { once: true },
          );
        });
      },
    };

    const daemon = startDaemonServer({
      port: 0,
      token: TEST_TOKEN,
      stateDir,
      backends: { xenoci: slowBackend },
      projectActivator: (project) => ({ project, stop: () => {} }),
    });
    activeDaemons.push(daemon);

    const authHeaders = {
      Authorization: `Bearer ${TEST_TOKEN}`,
      'Content-Type': 'application/json',
    };

    const reg = (await (
      await fetch(`${daemon.url}${DAEMON_ROUTES.PROJECTS}`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ rootPath: projDir }),
      })
    ).json()) as { project: { id: string } };

    const startRes = await fetch(`${daemon.url}${DAEMON_ROUTES.NATIVE_VERIFY}`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ projectId: reg.project.id, backend: 'xenoci' }),
    });
    expect(startRes.status).toBe(202);
    const { jobId } = (await startRes.json()) as DaemonNativeVerifyStartResponse;

    await verifyStarted;

    // Attach to stream concurrently, then cancel via DELETE
    const streamPromise = fetch(`${daemon.url}/api/daemon/native-verify/${jobId}/stream`, {
      headers: { Authorization: `Bearer ${TEST_TOKEN}` },
    }).then((res) => readNdjsonStream(res));

    const cancelRes = await fetch(`${daemon.url}/api/daemon/native-verify/${jobId}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${TEST_TOKEN}` },
    });
    expect(cancelRes.status).toBe(200);
    const cancelBody = (await cancelRes.json()) as { ok: boolean; status: string };
    expect(cancelBody.ok).toBe(true);
    expect(cancelBody.status).toBe('cancelled');

    const events = await streamPromise;
    expect(signalAborted).toBe(true);
    const errorEvt = events.find((e) => e.type === 'error');
    expect(errorEvt).toBeDefined();
    expect(errorEvt?.message).toContain('cancelled');
  });

  test('stop() cleans up active project session, clears persisted PID, and closes server', async () => {
    const stateDir = makeTempDir('openpeach-daemon-stop-');
    const projDir = makeTempDir('openpeach-daemon-stop-proj-');
    let sessionStopped = false;

    const daemon = startDaemonServer({
      port: 0,
      token: TEST_TOKEN,
      stateDir,
      projectActivator: (project) => ({
        project,
        stop: () => {
          sessionStopped = true;
        },
      }),
    });

    const authHeaders = {
      Authorization: `Bearer ${TEST_TOKEN}`,
      'Content-Type': 'application/json',
    };

    const reg = (await (
      await fetch(`${daemon.url}${DAEMON_ROUTES.PROJECTS}`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ rootPath: projDir }),
      })
    ).json()) as { project: { id: string } };

    await fetch(`${daemon.url}/api/daemon/projects/${reg.project.id}/activate`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${TEST_TOKEN}` },
    });

    const runningState = JSON.parse(fs.readFileSync(daemon.statePath, 'utf8'));
    expect(runningState.pid).toBe(process.pid);

    await daemon.stop();
    expect(sessionStopped).toBe(true);

    const stoppedState = JSON.parse(fs.readFileSync(daemon.statePath, 'utf8'));
    expect(stoppedState.pid).toBeUndefined();
    expect(stoppedState.token).toBe(TEST_TOKEN);

    if (process.platform !== 'win32') {
      const mode = fs.statSync(daemon.statePath).mode & 0o777;
      expect(mode).toBe(0o600);
    }

    // Calling stop() a second time is idempotent
    await daemon.stop();
  });
});
