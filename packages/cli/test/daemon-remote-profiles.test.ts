import { afterEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Server } from 'bun';
import type {
  NativeVerifyBackend,
  NativeVerifyReport,
  NativeVerifyRequest,
} from '../../qa/src/native-verify-types.ts';
import {
  startDaemonServer,
  type DaemonServerHandle,
} from '../src/commands/daemon.ts';
import {
  DAEMON_ROUTES,
  type DaemonCapabilities,
  type DaemonHealthResponse,
  type DaemonRemoteProfileListResponse,
  type DaemonRemoteProfileSummary,
  type DaemonRemoteTestResponse,
} from '../src/daemon/protocol.ts';

const TEST_DAEMON_TOKEN = 'test-daemon-profile-secret-token-0123456789';
const WORKER_SECRET_ALPHA = 'worker-secret-alpha-9876543210abcdef';
const WORKER_SECRET_BETA = 'worker-secret-beta-fedcba0123456789';

const activeDaemons: DaemonServerHandle[] = [];
const activeMockServers: Server<unknown>[] = [];
const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function authHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return {
    Authorization: `Bearer ${TEST_DAEMON_TOKEN}`,
    'Content-Type': 'application/json',
    ...extra,
  };
}

function makeFakeReport(outDir: string): NativeVerifyReport {
  return {
    schemaVersion: 1,
    passed: true,
    platform: 'ios',
    executionMode: 'remote',
    device: {
      name: 'iPhone 16 Pro',
      udid: 'SIM-UDID-REMOTE-1',
      runtime: 'iOS-18-2',
    },
    build: {
      success: true,
      durationMs: 500,
      cacheHit: true,
      appBundlePath: path.join(outDir, 'App.app'),
      bundleId: 'dev.openpeach.remote',
      derivedDataPath: path.join(outDir, 'DerivedData'),
      scheme: 'DemoApp',
      command: 'xcodebuild',
    },
    launch: {
      launched: true,
      pid: 1001,
      coldLaunchMs: 250,
    },
    logs: {
      crashCount: 0,
      errorCount: 0,
      crashes: [],
      logExcerpt: [],
    },
    artifacts: {},
    totalDurationMs: 750,
    timestamp: new Date().toISOString(),
  };
}

afterEach(async () => {
  while (activeDaemons.length > 0) {
    const srv = activeDaemons.pop()!;
    await srv.stop();
  }
  while (activeMockServers.length > 0) {
    const mock = activeMockServers.pop()!;
    try {
      mock.stop(true);
    } catch {
      // Ignore already stopped mock servers.
    }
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

describe('daemon remote worker profiles (0o600 persistence & CRUD)', () => {
  test('upserts, lists without raw token, preserves token on omitted update, enforces 0o600, and deletes', async () => {
    const stateDir = makeTempDir('openpeach-daemon-rwp-');
    const daemon = await startDaemonServer({
      port: 0,
      token: TEST_DAEMON_TOKEN,
      stateDir,
    });
    activeDaemons.push(daemon);

    // 1. Create profile
    const createRes = await fetch(`${daemon.baseUrl}${DAEMON_ROUTES.REMOTE_PROFILES}`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({
        name: 'Mac Studio Lab',
        url: 'http://127.0.0.1:4789/',
        token: WORKER_SECRET_ALPHA,
      }),
    });
    expect(createRes.status).toBe(201);
    const createdText = await createRes.text();
    expect(createdText).not.toContain(WORKER_SECRET_ALPHA);
    const created = JSON.parse(createdText) as DaemonRemoteProfileSummary & { token?: string };
    expect(created.id).toBeTruthy();
    expect(created.name).toBe('Mac Studio Lab');
    expect(created.url).toBe('http://127.0.0.1:4789');
    expect(created.hasToken).toBe(true);
    expect(created.token).toBeUndefined();
    expect(created.updatedAt).toBeTruthy();

    // 2. Verify 0o600 permissions on remote-workers.json
    expect(fs.existsSync(daemon.remoteWorkersPath)).toBe(true);
    if (process.platform !== 'win32') {
      const mode = fs.statSync(daemon.remoteWorkersPath).mode & 0o777;
      expect(mode).toBe(0o600);
    }

    // 3. GET /api/daemon/remote/profiles never leaks raw token
    const listRes = await fetch(`${daemon.baseUrl}${DAEMON_ROUTES.REMOTE_PROFILES}`, {
      headers: authHeaders(),
    });
    expect(listRes.status).toBe(200);
    const listText = await listRes.text();
    expect(listText).not.toContain(WORKER_SECRET_ALPHA);
    const listBody = JSON.parse(listText) as DaemonRemoteProfileListResponse;
    expect(listBody.profiles).toHaveLength(1);
    expect(listBody.profiles[0]).toMatchObject({
      id: created.id,
      name: 'Mac Studio Lab',
      url: 'http://127.0.0.1:4789',
      hasToken: true,
    });

    // 4. Update profile by id with token omitted -> preserves existing stored token
    const updateRes = await fetch(`${daemon.baseUrl}${DAEMON_ROUTES.REMOTE_PROFILES}`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({
        id: created.id,
        name: 'Mac Studio M4',
        url: 'http://127.0.0.1:4790',
      }),
    });
    expect(updateRes.status).toBe(200);
    const updated = (await updateRes.json()) as DaemonRemoteProfileSummary;
    expect(updated.id).toBe(created.id);
    expect(updated.name).toBe('Mac Studio M4');
    expect(updated.url).toBe('http://127.0.0.1:4790');
    expect(updated.hasToken).toBe(true);

    // Verify disk file preserved WORKER_SECRET_ALPHA
    const persisted = JSON.parse(fs.readFileSync(daemon.remoteWorkersPath, 'utf8')) as {
      version: number;
      profiles: Array<{ id: string; token: string }>;
    };
    expect(persisted.version).toBe(1);
    expect(persisted.profiles[0]?.token).toBe(WORKER_SECRET_ALPHA);

    // 5. Delete profile -> 200, second delete -> 404
    const delRes = await fetch(
      `${daemon.baseUrl}${DAEMON_ROUTES.REMOTE_PROFILES}/${encodeURIComponent(created.id)}`,
      {
        method: 'DELETE',
        headers: authHeaders(),
      },
    );
    expect(delRes.status).toBe(200);

    const delAgainRes = await fetch(
      `${daemon.baseUrl}${DAEMON_ROUTES.REMOTE_PROFILES}/${encodeURIComponent(created.id)}`,
      {
        method: 'DELETE',
        headers: authHeaders(),
      },
    );
    expect(delAgainRes.status).toBe(404);

    const listAfterDel = (await (
      await fetch(`${daemon.baseUrl}${DAEMON_ROUTES.REMOTE_PROFILES}`, {
        headers: authHeaders(),
      })
    ).json()) as DaemonRemoteProfileListResponse;
    expect(listAfterDel.profiles).toHaveLength(0);
  });

  test('validates profile name length and rejects unsafe URLs on upsert', async () => {
    const stateDir = makeTempDir('openpeach-daemon-rwp-val-');
    const daemon = await startDaemonServer({
      port: 0,
      token: TEST_DAEMON_TOKEN,
      stateDir,
    });
    activeDaemons.push(daemon);

    const badPayloads = [
      { name: '   ', url: 'http://127.0.0.1:4789' },
      { name: 'x'.repeat(65), url: 'http://127.0.0.1:4789' },
      { name: 'Bad Scheme', url: 'file:///etc/passwd' },
      { name: 'Bad Creds', url: 'http://user:pass@127.0.0.1:4789' },
      { name: 'AWS Metadata', url: 'http://169.254.169.254/' },
      { name: 'GCP Metadata', url: 'http://metadata.google.internal/' },
    ];

    for (const payload of badPayloads) {
      const res = await fetch(`${daemon.baseUrl}${DAEMON_ROUTES.REMOTE_PROFILES}`, {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify(payload),
      });
      expect(res.status).toBe(400);
    }
  });
});

describe('POST /api/daemon/remote/test (authenticated /v1/health probe & SSRF defenses)', () => {
  test('probes authenticated GET /v1/health (happy path, profileId resolution, and 403 wrong token)', async () => {
    const seenPaths: string[] = [];
    const seenAuthHeaders: Array<string | null> = [];

    const mockWorker = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch(req) {
        const u = new URL(req.url);
        seenPaths.push(u.pathname);
        const auth = req.headers.get('authorization');
        seenAuthHeaders.push(auth);

        if (u.pathname !== '/v1/health') {
          return new Response('Not Found', { status: 404 });
        }
        if (auth !== `Bearer ${WORKER_SECRET_ALPHA}`) {
          return new Response(
            JSON.stringify({
              error: `Forbidden for token ${WORKER_SECRET_BETA} and raw-upstream-secret-body`,
            }),
            { status: 403, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response(
          JSON.stringify({
            ok: true,
            protocolVersion: 1,
            platform: 'darwin',
            internalDebugSecret: 'should-never-be-reflected',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      },
    });
    activeMockServers.push(mockWorker);
    const workerUrl = `http://127.0.0.1:${mockWorker.port}`;

    const stateDir = makeTempDir('openpeach-daemon-test-ok-');
    const daemon = await startDaemonServer({
      port: 0,
      token: TEST_DAEMON_TOKEN,
      stateDir,
    });
    activeDaemons.push(daemon);

    // 1. Happy path with explicit remoteUrl + remoteToken
    const okRes = await fetch(`${daemon.baseUrl}${DAEMON_ROUTES.REMOTE_TEST}`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({
        remoteUrl: workerUrl,
        remoteToken: WORKER_SECRET_ALPHA,
      }),
    });
    expect(okRes.status).toBe(200);
    const okRaw = await okRes.text();
    expect(okRaw).not.toContain('should-never-be-reflected');
    expect(okRaw).not.toContain(WORKER_SECRET_ALPHA);
    const okBody = JSON.parse(okRaw) as DaemonRemoteTestResponse;
    expect(okBody.ok).toBe(true);
    expect(okBody.statusCode).toBe(200);
    expect(okBody.protocolVersion).toBe(1);
    expect(okBody.platform).toBe('darwin');
    expect(typeof okBody.latencyMs).toBe('number');
    expect(seenPaths[0]).toBe('/v1/health');
    expect(seenAuthHeaders[0]).toBe(`Bearer ${WORKER_SECRET_ALPHA}`);

    // 2. Save profile and test via profileId (omitting remoteToken)
    const savedProfile = (await (
      await fetch(`${daemon.baseUrl}${DAEMON_ROUTES.REMOTE_PROFILES}`, {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({
          name: 'Saved Worker',
          url: workerUrl,
          token: WORKER_SECRET_ALPHA,
        }),
      })
    ).json()) as DaemonRemoteProfileSummary;

    const viaProfileRes = await fetch(`${daemon.baseUrl}${DAEMON_ROUTES.REMOTE_TEST}`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({
        remoteUrl: workerUrl,
        profileId: savedProfile.id,
      }),
    });
    expect(viaProfileRes.status).toBe(200);
    const viaProfileBody = (await viaProfileRes.json()) as DaemonRemoteTestResponse;
    expect(viaProfileBody.ok).toBe(true);
    expect(viaProfileBody.statusCode).toBe(200);
    expect(viaProfileBody.protocolVersion).toBe(1);
    expect(viaProfileBody.platform).toBe('darwin');

    // 3. Wrong token -> { ok: false, statusCode: 403 } with zero raw upstream reflection
    const badTokenRes = await fetch(`${daemon.baseUrl}${DAEMON_ROUTES.REMOTE_TEST}`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({
        remoteUrl: workerUrl,
        remoteToken: WORKER_SECRET_BETA,
      }),
    });
    expect(badTokenRes.status).toBe(200);
    const badTokenRaw = await badTokenRes.text();
    expect(badTokenRaw).not.toContain('raw-upstream-secret-body');
    expect(badTokenRaw).not.toContain(WORKER_SECRET_BETA);
    const badTokenBody = JSON.parse(badTokenRaw) as DaemonRemoteTestResponse;
    expect(badTokenBody.ok).toBe(false);
    expect(badTokenBody.statusCode).toBe(403);
    expect(badTokenBody.error).toBeTruthy();
  });

  test('rejects SSRF schemes, cloud metadata hosts, and embedded credentials with HTTP 400', async () => {
    const stateDir = makeTempDir('openpeach-daemon-ssrf-');
    const daemon = await startDaemonServer({
      port: 0,
      token: TEST_DAEMON_TOKEN,
      stateDir,
    });
    activeDaemons.push(daemon);

    const blockedUrls = [
      'file:///etc/passwd',
      'http://169.254.169.254/',
      'http://169.254.170.2/',
      'http://metadata.google.internal/',
      'http://METADATA.GOOGLE.INTERNAL/computeMetadata/v1/',
      'http://metadata.goog/',
      'http://[fd00:ec2::254]/',
      'http://[FD00:EC2::254]/latest/meta-data',
      'http://user:pass@localhost:4789',
      'http://user@localhost:4789',
    ];

    for (const remoteUrl of blockedUrls) {
      const res = await fetch(`${daemon.baseUrl}${DAEMON_ROUTES.REMOTE_TEST}`, {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({ remoteUrl }),
      });
      expect(res.status).toBe(400);
    }
  });

  test('blocks 302 redirects and caps upstream health response bodies at 64 KB', async () => {
    const mockWorker = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch(req) {
        const u = new URL(req.url);
        if (u.pathname === '/redir/v1/health') {
          return new Response(null, {
            status: 302,
            headers: { Location: 'http://169.254.169.254/latest/meta-data/' },
          });
        }
        if (u.pathname === '/huge/v1/health') {
          const bigPayload = JSON.stringify({
            ok: true,
            protocolVersion: 1,
            platform: 'darwin',
            padding: 'A'.repeat(80_000),
          });
          return new Response(bigPayload, {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (u.pathname === '/huge-chunked/v1/health') {
          const stream = new ReadableStream<Uint8Array>({
            start(controller) {
              const chunk = new Uint8Array(16_384).fill(65);
              for (let i = 0; i < 6; i++) {
                controller.enqueue(chunk);
              }
              controller.close();
            },
          });
          return new Response(stream, {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response('Not Found', { status: 404 });
      },
    });
    activeMockServers.push(mockWorker);
    const base = `http://127.0.0.1:${mockWorker.port}`;

    const stateDir = makeTempDir('openpeach-daemon-redir-cap-');
    const daemon = await startDaemonServer({
      port: 0,
      token: TEST_DAEMON_TOKEN,
      stateDir,
    });
    activeDaemons.push(daemon);

    // 1. 302 redirect blocked
    const redirRes = await fetch(`${daemon.baseUrl}${DAEMON_ROUTES.REMOTE_TEST}`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ remoteUrl: `${base}/redir` }),
    });
    expect(redirRes.status).toBe(200);
    const redirBody = (await redirRes.json()) as DaemonRemoteTestResponse;
    expect(redirBody.ok).toBe(false);
    expect(redirBody.statusCode).toBe(302);
    expect(redirBody.error).toBe('Redirect blocked');

    // 2. >64KB response with Content-Length
    const hugeRes = await fetch(`${daemon.baseUrl}${DAEMON_ROUTES.REMOTE_TEST}`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ remoteUrl: `${base}/huge` }),
    });
    expect(hugeRes.status).toBe(200);
    const hugeBody = (await hugeRes.json()) as DaemonRemoteTestResponse;
    expect(hugeBody.ok).toBe(false);
    expect(hugeBody.error).toContain('65536');

    // 3. >64KB chunked response without Content-Length
    const chunkedRes = await fetch(`${daemon.baseUrl}${DAEMON_ROUTES.REMOTE_TEST}`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ remoteUrl: `${base}/huge-chunked` }),
    });
    expect(chunkedRes.status).toBe(200);
    const chunkedBody = (await chunkedRes.json()) as DaemonRemoteTestResponse;
    expect(chunkedBody.ok).toBe(false);
    expect(chunkedBody.error).toContain('65536');
  });
});

describe('POST /api/daemon/native-verify with remoteProfileId & secret redaction', () => {
  test('resolves remoteUrl and remoteToken from remoteProfileId, returns 404 for unknown profile, and redacts persisted tokens in streams and logs', async () => {
    const stateDir = makeTempDir('openpeach-daemon-nv-rwp-');
    const projectDir = makeTempDir('openpeach-proj-rwp-');
    fs.writeFileSync(path.join(projectDir, 'Package.swift'), '// swift-tools-version:5.9\n');

    const capturedLogs: string[] = [];
    const capturedOpts: Array<{ remoteUrl?: string; remoteToken?: string }> = [];

    const daemon = await startDaemonServer({
      port: 0,
      token: TEST_DAEMON_TOKEN,
      stateDir,
      onLog: (msg) => capturedLogs.push(msg),
      resolveBackend: async (opts) => {
        capturedOpts.push({ remoteUrl: opts.remoteUrl, remoteToken: opts.remoteToken });
        const fakeBackend: NativeVerifyBackend = {
          platform: 'ios',
          async isAvailable() {
            return { ok: true };
          },
          async verify(req: NativeVerifyRequest, onProgress) {
            onProgress?.({
              type: 'log',
              message: `Connecting with token=${WORKER_SECRET_ALPHA} and secondary=${WORKER_SECRET_BETA}`,
              timestampMs: Date.now(),
            });
            return makeFakeReport(req.outDir);
          },
        };
        return { mode: 'remote', backend: fakeBackend, reason: 'mock remote profile' };
      },
    });
    activeDaemons.push(daemon);

    // Register project
    const projRes = await fetch(`${daemon.baseUrl}${DAEMON_ROUTES.PROJECTS}`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ rootPath: projectDir, name: 'RemoteDemo' }),
    });
    expect(projRes.status).toBe(201);

    // Save two profiles so BOTH tokens are in daemon's redaction list
    const profAlpha = (await (
      await fetch(`${daemon.baseUrl}${DAEMON_ROUTES.REMOTE_PROFILES}`, {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({
          name: 'Alpha Worker',
          url: 'http://127.0.0.1:4789',
          token: WORKER_SECRET_ALPHA,
        }),
      })
    ).json()) as DaemonRemoteProfileSummary;

    await fetch(`${daemon.baseUrl}${DAEMON_ROUTES.REMOTE_PROFILES}`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({
        name: 'Beta Worker',
        url: 'http://127.0.0.1:4799',
        token: WORKER_SECRET_BETA,
      }),
    });

    // Missing remoteProfileId -> 404
    const missingRes = await fetch(`${daemon.baseUrl}${DAEMON_ROUTES.NATIVE_VERIFY}`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({
        backend: 'remote',
        remoteProfileId: 'rwp-does-not-exist',
      }),
    });
    expect(missingRes.status).toBe(404);

    // Valid remoteProfileId -> resolves URL & token on daemon side
    const startRes = await fetch(`${daemon.baseUrl}${DAEMON_ROUTES.NATIVE_VERIFY}`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({
        backend: 'remote',
        remoteProfileId: profAlpha.id,
      }),
    });
    expect(startRes.status).toBe(202);
    const { jobId } = (await startRes.json()) as { jobId: string };

    expect(capturedOpts).toEqual([
      {
        remoteUrl: 'http://127.0.0.1:4789',
        remoteToken: WORKER_SECRET_ALPHA,
      },
    ]);

    // Stream NDJSON must redact BOTH persisted tokens
    const streamRes = await fetch(
      `${daemon.baseUrl}/api/daemon/native-verify/${jobId}/stream`,
      { headers: authHeaders() },
    );
    expect(streamRes.status).toBe(200);
    const ndjson = await streamRes.text();
    expect(ndjson).not.toContain(WORKER_SECRET_ALPHA);
    expect(ndjson).not.toContain(WORKER_SECRET_BETA);
    expect(ndjson).not.toContain(TEST_DAEMON_TOKEN);
    expect(ndjson).toContain('[REDACTED]');

    // Logs must also not contain any secrets
    for (const line of capturedLogs) {
      expect(line).not.toContain(WORKER_SECRET_ALPHA);
      expect(line).not.toContain(WORKER_SECRET_BETA);
      expect(line).not.toContain(TEST_DAEMON_TOKEN);
    }
  });
});

describe('GET /api/daemon/health?refresh=1 and xenociAuthHint', () => {
  test('caches capabilities by default and bypasses cache on ?refresh=1', async () => {
    const stateDir = makeTempDir('openpeach-daemon-health-refresh-');
    let callCount = 0;
    let currentCaps: DaemonCapabilities = {
      localXcode: false,
      xenociBox: false,
      remoteWorkerConfigured: false,
    };

    const daemon = await startDaemonServer({
      port: 0,
      token: TEST_DAEMON_TOKEN,
      stateDir,
      env: {},
      getCapabilities: () => {
        callCount += 1;
        return { ...currentCaps };
      },
    });
    activeDaemons.push(daemon);

    // First call populates cache
    const first = (await (
      await fetch(`${daemon.baseUrl}${DAEMON_ROUTES.HEALTH}`, { headers: authHeaders() })
    ).json()) as DaemonHealthResponse;
    expect(callCount).toBe(1);
    expect(first.capabilities.xenociBox).toBe(false);
    expect(first.capabilities.xenociAuthHint).toBe('missing');

    // Mutate underlying capability; cached call should NOT re-detect
    currentCaps = {
      localXcode: false,
      xenociBox: true,
      remoteWorkerConfigured: false,
    };
    const cached = (await (
      await fetch(`${daemon.baseUrl}${DAEMON_ROUTES.HEALTH}`, { headers: authHeaders() })
    ).json()) as DaemonHealthResponse;
    expect(callCount).toBe(1);
    expect(cached.capabilities.xenociBox).toBe(false);

    // ?refresh=1 forces fresh detection
    const refreshed = (await (
      await fetch(`${daemon.baseUrl}${DAEMON_ROUTES.HEALTH}?refresh=1`, {
        headers: authHeaders(),
      })
    ).json()) as DaemonHealthResponse;
    expect(callCount).toBe(2);
    expect(refreshed.capabilities.xenociBox).toBe(true);
    expect(refreshed.capabilities.xenociAuthHint).toBe('cli-installed');
  });

  test('populates xenociAuthHint as env-token, cli-installed, or missing from env and PATH', async () => {
    // Case 1: XENOCI_TOKEN set -> env-token
    const daemonEnvToken = await startDaemonServer({
      port: 0,
      token: TEST_DAEMON_TOKEN,
      stateDir: makeTempDir('openpeach-daemon-hint-token-'),
      env: { XENOCI_TOKEN: 'xci_test_token_123', PATH: '' },
    });
    activeDaemons.push(daemonEnvToken);

    const h1 = (await (
      await fetch(`${daemonEnvToken.baseUrl}${DAEMON_ROUTES.HEALTH}`, {
        headers: authHeaders(),
      })
    ).json()) as DaemonHealthResponse;
    expect(h1.capabilities.xenociAuthHint).toBe('env-token');

    // Case 2: XENOCI_API_KEY set -> env-token
    const daemonApiKey = await startDaemonServer({
      port: 0,
      token: TEST_DAEMON_TOKEN,
      stateDir: makeTempDir('openpeach-daemon-hint-apikey-'),
      env: { XENOCI_API_KEY: 'xci_api_key_456', PATH: '' },
    });
    activeDaemons.push(daemonApiKey);

    const h2 = (await (
      await fetch(`${daemonApiKey.baseUrl}${DAEMON_ROUTES.HEALTH}`, {
        headers: authHeaders(),
      })
    ).json()) as DaemonHealthResponse;
    expect(h2.capabilities.xenociAuthHint).toBe('env-token');

    // Case 3: box binary on PATH, no env token -> cli-installed
    const fakeBinDir = makeTempDir('openpeach-fake-box-bin-');
    const boxPath = path.join(fakeBinDir, 'box');
    fs.writeFileSync(boxPath, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    if (process.platform !== 'win32') {
      fs.chmodSync(boxPath, 0o755);
    }

    const daemonCli = await startDaemonServer({
      port: 0,
      token: TEST_DAEMON_TOKEN,
      stateDir: makeTempDir('openpeach-daemon-hint-cli-'),
      env: { PATH: fakeBinDir },
    });
    activeDaemons.push(daemonCli);

    const h3 = (await (
      await fetch(`${daemonCli.baseUrl}${DAEMON_ROUTES.HEALTH}`, {
        headers: authHeaders(),
      })
    ).json()) as DaemonHealthResponse;
    expect(h3.capabilities.xenociBox).toBe(true);
    expect(h3.capabilities.xenociAuthHint).toBe('cli-installed');

    // Case 4: neither token nor box -> missing
    const daemonMissing = await startDaemonServer({
      port: 0,
      token: TEST_DAEMON_TOKEN,
      stateDir: makeTempDir('openpeach-daemon-hint-missing-'),
      env: { PATH: makeTempDir('openpeach-empty-bin-') },
    });
    activeDaemons.push(daemonMissing);

    const h4 = (await (
      await fetch(`${daemonMissing.baseUrl}${DAEMON_ROUTES.HEALTH}`, {
        headers: authHeaders(),
      })
    ).json()) as DaemonHealthResponse;
    expect(h4.capabilities.xenociBox).toBe(false);
    expect(h4.capabilities.xenociAuthHint).toBe('missing');
  });
});
