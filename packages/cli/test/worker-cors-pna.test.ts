import { afterAll, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { packFilteredProjectArchive } from '../../qa/src/archive.ts';
import {
  REMOTE_STREAM_CONTENT_TYPE,
  type NativeVerifyBackend,
  type NativeVerifyProgressEvent,
  type NativeVerifyReport,
  type NativeVerifyRequest,
  type RemoteJobCreateResponse,
} from '../../qa/src/native-verify-types.ts';
import {
  parseWorkerArgs,
  startWorkerServer,
  WORKER_CORS_ALLOW_METHODS,
  WORKER_USAGE,
  WorkerCommandError,
  type RunningWorkerServer,
} from '../src/commands/worker.ts';

const TEST_TOKEN = 'openpeach-worker-cors-secret-2026';
const ALLOWED_ORIGIN = 'https://app.openpeach.dev';
const SECOND_ALLOWED_ORIGIN = 'https://console.openpeach.dev';
const EVIL_ORIGIN = 'https://evil.example';

const tempDirs: string[] = [];
const activeServers: RunningWorkerServer[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function trackServer(server: RunningWorkerServer): RunningWorkerServer {
  activeServers.push(server);
  return server;
}

afterAll(() => {
  for (const s of activeServers) {
    try {
      s.stop();
    } catch {
      // Ignore cleanup errors
    }
  }
  for (const dir of tempDirs) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup errors
    }
  }
});

function toBlob(bytes: Uint8Array): Blob {
  return new Blob([bytes as BlobPart]);
}

async function createFixtureArchive(
  files: Record<string, string>,
): Promise<{ archiveBytes: Uint8Array; contentHash: string }> {
  const projectDir = makeTempDir('openpeach-worker-cors-proj-');
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(projectDir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, 'utf8');
  }
  const tarGzPath = path.join(makeTempDir('openpeach-worker-cors-tar-'), 'project.tar.gz');
  const packed = await packFilteredProjectArchive(projectDir, tarGzPath);
  const archiveBytes = new Uint8Array(fs.readFileSync(packed.archivePath));
  return { archiveBytes, contentHash: packed.contentHash };
}

function createMockBackend(): NativeVerifyBackend {
  return {
    platform: 'ios',
    async isAvailable() {
      return { ok: true };
    },
    async verify(
      req: NativeVerifyRequest,
      onProgress?: (evt: NativeVerifyProgressEvent) => void,
    ): Promise<NativeVerifyReport> {
      onProgress?.({
        type: 'phase',
        phase: 'build',
        message: 'Building iOS scheme',
        timestampMs: Date.now(),
      });

      const pngPath = path.join(req.outDir, 'initial.png');
      fs.mkdirSync(req.outDir, { recursive: true });
      fs.writeFileSync(pngPath, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));

      return {
        schemaVersion: 1,
        passed: true,
        platform: req.platform,
        executionMode: 'local',
        device: {
          name: req.device ?? 'iPhone 16 Pro',
          udid: 'SIM-UDID-CORS',
          runtime: 'com.apple.CoreSimulator.SimRuntime.iOS-18-0',
        },
        build: {
          success: true,
          durationMs: 25,
          cacheHit: false,
          appBundlePath: '/tmp/App.app',
          bundleId: 'dev.openpeach.demo',
          derivedDataPath: path.join(req.outDir, 'derived'),
          scheme: req.scheme ?? 'DemoApp',
          command: 'xcodebuild -scheme DemoApp',
        },
        launch: {
          launched: true,
          pid: 4242,
          coldLaunchMs: 180,
        },
        logs: {
          crashCount: 0,
          errorCount: 0,
          crashes: [],
          logExcerpt: ['App launched cleanly'],
        },
        artifacts: { initial: pngPath },
        totalDurationMs: 60,
        timestamp: new Date().toISOString(),
      };
    },
  } as NativeVerifyBackend;
}

describe('worker --allow-origin CLI flag and OPENPEACH_WORKER_ALLOWED_ORIGINS env var', () => {
  test('WORKER_USAGE documents --allow-origin', () => {
    expect(WORKER_USAGE).toContain('--allow-origin <origin>');
  });

  test('defaults allowedOrigins to empty array', () => {
    const parsed = parseWorkerArgs([], { OPENPEACH_WORKER_TOKEN: TEST_TOKEN });
    expect(parsed.allowedOrigins).toEqual([]);
  });

  test('parses repeatable --allow-origin flags (space and = syntax) and normalizes trailing slashes', () => {
    const parsed = parseWorkerArgs(
      [
        '--token',
        TEST_TOKEN,
        '--allow-origin',
        `${ALLOWED_ORIGIN}/`,
        `--allow-origin=${SECOND_ALLOWED_ORIGIN}///`,
        '--allow-origin',
        ALLOWED_ORIGIN,
      ],
      {},
    );
    expect(parsed.allowedOrigins).toEqual([ALLOWED_ORIGIN, SECOND_ALLOWED_ORIGIN]);
  });

  test('parses OPENPEACH_WORKER_ALLOWED_ORIGINS comma-separated env var and merges with CLI flags', () => {
    const parsed = parseWorkerArgs(
      ['--allow-origin', SECOND_ALLOWED_ORIGIN],
      {
        OPENPEACH_WORKER_TOKEN: TEST_TOKEN,
        OPENPEACH_WORKER_ALLOWED_ORIGINS: ` ${ALLOWED_ORIGIN}/ , , null , https://preview.openpeach.dev `,
      },
    );
    expect(parsed.allowedOrigins).toEqual([
      ALLOWED_ORIGIN,
      'https://preview.openpeach.dev',
      SECOND_ALLOWED_ORIGIN,
    ]);
  });

  test('throws WorkerCommandError when --allow-origin is missing its value', () => {
    expect(() =>
      parseWorkerArgs(['--token', TEST_TOKEN, '--allow-origin'], {}),
    ).toThrow(WorkerCommandError);
    expect(() =>
      parseWorkerArgs(['--token', TEST_TOKEN, '--allow-origin='], {}),
    ).toThrow(WorkerCommandError);
  });
});

describe('worker default CORS behavior (no --allow-origin)', () => {
  test('allows CLI requests without Origin and rejects cross-origin OPTIONS and GET with 403', async () => {
    const server = trackServer(
      startWorkerServer({
        token: TEST_TOKEN,
        port: 0,
        cacheDir: makeTempDir('openpeach-worker-cors-default-'),
        backend: createMockBackend(),
      }),
    );

    // CLI / curl requests without Origin continue working identically
    const cliHealthz = await fetch(`${server.url}/healthz`);
    expect(cliHealthz.status).toBe(200);
    expect(cliHealthz.headers.get('access-control-allow-origin')).toBeNull();

    const cliHealth = await fetch(`${server.url}/v1/health`, {
      headers: { Authorization: `Bearer ${TEST_TOKEN}` },
    });
    expect(cliHealth.status).toBe(200);
    expect(cliHealth.headers.get('access-control-allow-origin')).toBeNull();

    // Cross-origin OPTIONS preflight -> 403
    const crossOptions = await fetch(`${server.url}/v1/health`, {
      method: 'OPTIONS',
      headers: {
        Origin: ALLOWED_ORIGIN,
        'Access-Control-Request-Method': 'GET',
        'Access-Control-Request-Private-Network': 'true',
      },
    });
    expect(crossOptions.status).toBe(403);
    expect(crossOptions.headers.get('access-control-allow-origin')).toBeNull();
    expect(crossOptions.headers.get('access-control-allow-private-network')).toBeNull();
    expect(crossOptions.headers.get('vary')).toContain('Origin');

    // Cross-origin GET /v1/health even with valid Bearer token -> 403
    const crossGet = await fetch(`${server.url}/v1/health`, {
      headers: {
        Origin: ALLOWED_ORIGIN,
        Authorization: `Bearer ${TEST_TOKEN}`,
      },
    });
    expect(crossGet.status).toBe(403);
    expect(crossGet.headers.get('access-control-allow-origin')).toBeNull();
  });
});

describe('worker opt-in CORS and PNA with --allow-origin and OPENPEACH_WORKER_ALLOWED_ORIGINS', () => {
  test('OPTIONS PNA preflight returns 204 with HEAD method and PNA header across all worker routes', async () => {
    const parsed = parseWorkerArgs(
      ['--token', TEST_TOKEN, '--allow-origin', ALLOWED_ORIGIN],
      {},
    );
    const server = trackServer(
      startWorkerServer({
        token: parsed.token,
        port: 0,
        cacheDir: makeTempDir('openpeach-worker-cors-preflight-'),
        allowedOrigins: parsed.allowedOrigins,
        backend: createMockBackend(),
      }),
    );

    const routes = [
      '/healthz',
      '/v1/health',
      '/v1/jobs',
      '/v1/jobs/1',
      '/v1/jobs/1/stream',
      '/v1/jobs/1/artifacts/out.png',
      '/v1/verify',
      '/v1/cache/abc',
      '/v1/artifacts/1/out.png',
    ];

    for (const route of routes) {
      const res = await fetch(`${server.url}${route}`, {
        method: 'OPTIONS',
        headers: {
          Origin: ALLOWED_ORIGIN,
          'Access-Control-Request-Method': 'HEAD',
          'Access-Control-Request-Headers': 'Authorization, Content-Type',
          'Access-Control-Request-Private-Network': 'true',
        },
      });
      expect(res.status).toBe(204);
      expect(res.headers.get('access-control-allow-origin')).toBe(ALLOWED_ORIGIN);
      expect(res.headers.get('access-control-allow-methods')).toBe(WORKER_CORS_ALLOW_METHODS);
      expect(res.headers.get('access-control-allow-methods')).toContain('HEAD');
      expect(res.headers.get('access-control-allow-headers')).toBe(
        'Authorization, Content-Type',
      );
      expect(res.headers.get('access-control-allow-private-network')).toBe('true');
      expect(res.headers.get('vary')).toBe('Origin, Access-Control-Request-Private-Network');
    }

    // Without Access-Control-Request-Private-Network: true, PNA response header is omitted
    const nonPna = await fetch(`${server.url}/v1/health`, {
      method: 'OPTIONS',
      headers: {
        Origin: ALLOWED_ORIGIN,
        'Access-Control-Request-Method': 'GET',
      },
    });
    expect(nonPna.status).toBe(204);
    expect(nonPna.headers.get('access-control-allow-origin')).toBe(ALLOWED_ORIGIN);
    expect(nonPna.headers.get('access-control-allow-private-network')).toBeNull();
  });

  test('attaches CORS headers to 200, 401, 403, 404, HEAD, NDJSON streams, and artifact downloads (via OPENPEACH_WORKER_ALLOWED_ORIGINS)', async () => {
    const parsed = parseWorkerArgs([], {
      OPENPEACH_WORKER_TOKEN: TEST_TOKEN,
      OPENPEACH_WORKER_ALLOWED_ORIGINS: `${ALLOWED_ORIGIN}, ${SECOND_ALLOWED_ORIGIN}`,
    });
    const server = trackServer(
      startWorkerServer({
        token: parsed.token,
        port: 0,
        cacheDir: makeTempDir('openpeach-worker-cors-responses-'),
        allowedOrigins: parsed.allowedOrigins,
        backend: createMockBackend(),
      }),
    );

    const assertAllowedCors = (res: Response, origin: string = ALLOWED_ORIGIN) => {
      expect(res.headers.get('access-control-allow-origin')).toBe(origin);
      expect(res.headers.get('vary')).toContain('Origin');
      expect(res.headers.get('access-control-allow-private-network')).toBeNull();
    };

    // 1. Authenticated GET /v1/health -> 200 + CORS headers
    const authHealth = await fetch(`${server.url}/v1/health`, {
      headers: {
        Origin: ALLOWED_ORIGIN,
        Authorization: `Bearer ${TEST_TOKEN}`,
      },
    });
    expect(authHealth.status).toBe(200);
    assertAllowedCors(authHealth);

    // 2. Unauthenticated GET /v1/health -> 401 + CORS headers
    const unauthHealth = await fetch(`${server.url}/v1/health`, {
      headers: { Origin: ALLOWED_ORIGIN },
    });
    expect(unauthHealth.status).toBe(401);
    assertAllowedCors(unauthHealth);

    // 3. Invalid Bearer token -> 403 + CORS headers
    const badAuthHealth = await fetch(`${server.url}/v1/health`, {
      headers: {
        Origin: SECOND_ALLOWED_ORIGIN,
        Authorization: 'Bearer invalid-worker-token-value',
      },
    });
    expect(badAuthHealth.status).toBe(403);
    assertAllowedCors(badAuthHealth, SECOND_ALLOWED_ORIGIN);

    // 4. Unknown route -> 404 + CORS headers
    const notFound = await fetch(`${server.url}/v1/does-not-exist`, {
      headers: {
        Origin: ALLOWED_ORIGIN,
        Authorization: `Bearer ${TEST_TOKEN}`,
      },
    });
    expect(notFound.status).toBe(404);
    assertAllowedCors(notFound);

    // 5. Upload archive, check HEAD cache miss/hit, NDJSON stream, and artifact downloads
    const { archiveBytes, contentHash } = await createFixtureArchive({
      'App.swift': 'print("hello cors")\n',
    });

    const headMiss = await fetch(`${server.url}/v1/cache/${contentHash}`, {
      method: 'HEAD',
      headers: {
        Origin: ALLOWED_ORIGIN,
        Authorization: `Bearer ${TEST_TOKEN}`,
      },
    });
    expect(headMiss.status).toBe(404);
    assertAllowedCors(headMiss);

    const form = new FormData();
    form.set(
      'metadata',
      JSON.stringify({
        contentHash,
        request: { platform: 'ios', scheme: 'DemoApp' },
      }),
    );
    form.set('archive', toBlob(archiveBytes), 'workspace.tar.gz');

    const createRes = await fetch(`${server.url}/v1/jobs`, {
      method: 'POST',
      headers: {
        Origin: ALLOWED_ORIGIN,
        Authorization: `Bearer ${TEST_TOKEN}`,
      },
      body: form,
    });
    expect(createRes.status).toBe(202);
    assertAllowedCors(createRes);
    const created = (await createRes.json()) as RemoteJobCreateResponse;

    // NDJSON stream response includes CORS headers
    const streamRes = await fetch(`${server.url}/v1/jobs/${created.jobId}/stream`, {
      headers: {
        Origin: ALLOWED_ORIGIN,
        Authorization: `Bearer ${TEST_TOKEN}`,
      },
    });
    expect(streamRes.status).toBe(200);
    expect(streamRes.headers.get('content-type')).toBe(REMOTE_STREAM_CONTENT_TYPE);
    assertAllowedCors(streamRes);
    const streamText = await streamRes.text();
    expect(streamText).toContain('"type":"complete"');

    // HEAD cache hit includes CORS headers
    const headHit = await fetch(`${server.url}/v1/cache/${contentHash}`, {
      method: 'HEAD',
      headers: {
        Origin: ALLOWED_ORIGIN,
        Authorization: `Bearer ${TEST_TOKEN}`,
      },
    });
    expect(headHit.status).toBe(200);
    assertAllowedCors(headHit);

    // Artifact download responses (both canonical and direct alias) include CORS headers
    const jobArtifactRes = await fetch(
      `${server.url}/v1/jobs/${created.jobId}/artifacts/initial.png`,
      {
        headers: {
          Origin: ALLOWED_ORIGIN,
          Authorization: `Bearer ${TEST_TOKEN}`,
        },
      },
    );
    expect(jobArtifactRes.status).toBe(200);
    assertAllowedCors(jobArtifactRes);
    expect((await jobArtifactRes.arrayBuffer()).byteLength).toBe(8);

    const directArtifactRes = await fetch(
      `${server.url}/v1/artifacts/${created.jobId}/initial.png`,
      {
        headers: {
          Origin: SECOND_ALLOWED_ORIGIN,
          Authorization: `Bearer ${TEST_TOKEN}`,
        },
      },
    );
    expect(directArtifactRes.status).toBe(200);
    assertAllowedCors(directArtifactRes, SECOND_ALLOWED_ORIGIN);
    expect((await directArtifactRes.arrayBuffer()).byteLength).toBe(8);
  });

  test('rejects disallowed Origin with 403 on OPTIONS, GET /v1/health, and HEAD /v1/cache/abc even with valid Bearer token', async () => {
    const server = trackServer(
      startWorkerServer({
        token: TEST_TOKEN,
        port: 0,
        cacheDir: makeTempDir('openpeach-worker-cors-evil-'),
        allowedOrigins: [ALLOWED_ORIGIN],
        backend: createMockBackend(),
      }),
    );

    const evilOptions = await fetch(`${server.url}/v1/health`, {
      method: 'OPTIONS',
      headers: {
        Origin: EVIL_ORIGIN,
        'Access-Control-Request-Method': 'GET',
        'Access-Control-Request-Private-Network': 'true',
      },
    });
    expect(evilOptions.status).toBe(403);
    expect(evilOptions.headers.get('access-control-allow-origin')).toBeNull();
    expect(evilOptions.headers.get('access-control-allow-private-network')).toBeNull();

    const evilGet = await fetch(`${server.url}/v1/health`, {
      headers: {
        Origin: EVIL_ORIGIN,
        Authorization: `Bearer ${TEST_TOKEN}`,
      },
    });
    expect(evilGet.status).toBe(403);
    expect(evilGet.headers.get('access-control-allow-origin')).toBeNull();

    const evilHead = await fetch(`${server.url}/v1/cache/abc`, {
      method: 'HEAD',
      headers: {
        Origin: EVIL_ORIGIN,
        Authorization: `Bearer ${TEST_TOKEN}`,
      },
    });
    expect(evilHead.status).toBe(403);
    expect(evilHead.headers.get('access-control-allow-origin')).toBeNull();

    // Disallowed Origin without auth still gets 403 (rejected BEFORE Bearer auth, not 401)
    const evilUnauth = await fetch(`${server.url}/v1/health`, {
      headers: { Origin: EVIL_ORIGIN },
    });
    expect(evilUnauth.status).toBe(403);
    expect(evilUnauth.headers.get('access-control-allow-origin')).toBeNull();

    // Null origin is also rejected with 403
    const nullOrigin = await fetch(`${server.url}/v1/health`, {
      headers: {
        Origin: 'null',
        Authorization: `Bearer ${TEST_TOKEN}`,
      },
    });
    expect(nullOrigin.status).toBe(403);
    expect(nullOrigin.headers.get('access-control-allow-origin')).toBeNull();
  });
});
