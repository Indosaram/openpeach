import { afterAll, describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {
  packFilteredProjectArchive,
  TAR_BLOCK_SIZE,
} from '../../qa/src/archive.ts';
import {
  REMOTE_STREAM_CONTENT_TYPE,
  type NativeVerifyBackend,
  type NativeVerifyProgressEvent,
  type NativeVerifyReport,
  type NativeVerifyRequest,
  type RemoteJobCreateResponse,
  type RemoteJobStatusResponse,
} from '../../qa/src/native-verify-types.ts';
import {
  assertValidWorkerToken,
  constantTimeTokenEquals,
  DEFAULT_WORKER_HOST,
  DEFAULT_WORKER_PORT,
  DERIVED_DATA_WILDCARD_PIN,
  parseWorkerArgs,
  resolveJobDerivedDataKey,
  startWorkerServer,
  verifyBearerAuthHeader,
  WorkerCommandError,
  WorkspaceCacheManager,
  type RunningWorkerServer,
} from '../src/commands/worker.ts';

const TEST_TOKEN = 'openpeach-worker-secret-token-2026';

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

// ---------------------------------------------------------------------------
// Helpers: Fixture Archive, Malicious USTAR Builders, Mock Backend, Raw HTTP
// ---------------------------------------------------------------------------

function toBlob(bytes: Uint8Array): Blob {
  return new Blob([bytes as BlobPart]);
}

async function createFixtureArchive(
  files: Record<string, string>,
): Promise<{ archiveBytes: Uint8Array; contentHash: string }> {
  const projectDir = makeTempDir('openpeach-worker-proj-');
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(projectDir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, 'utf8');
  }
  const tarGzPath = path.join(makeTempDir('openpeach-worker-tar-'), 'project.tar.gz');
  const packed = await packFilteredProjectArchive(projectDir, tarGzPath);
  const archiveBytes = new Uint8Array(fs.readFileSync(packed.archivePath));
  return { archiveBytes, contentHash: packed.contentHash };
}

function buildHandCraftedTarGz(
  entryName: string,
  payload: Uint8Array,
  typeflag: string = '0',
): Uint8Array {
  const encoder = new TextEncoder();
  const paddedPayloadLen = Math.ceil(payload.byteLength / TAR_BLOCK_SIZE) * TAR_BLOCK_SIZE;
  const tar = new Uint8Array(TAR_BLOCK_SIZE + paddedPayloadLen + TAR_BLOCK_SIZE * 2);

  const nameBytes = encoder.encode(entryName);
  tar.set(nameBytes.subarray(0, 100), 0);
  tar.set(encoder.encode('0000644\0'), 100);
  tar.set(encoder.encode('0000000\0'), 108);
  tar.set(encoder.encode('0000000\0'), 116);
  tar.set(encoder.encode(`${payload.byteLength.toString(8).padStart(11, '0')}\0`), 124);
  tar.set(encoder.encode('00000000000\0'), 136);
  tar.fill(0x20, 148, 156);
  tar[156] = typeflag.charCodeAt(0);
  tar.set(encoder.encode('ustar\0'), 257);
  tar.set(encoder.encode('00'), 263);

  let sum = 0;
  for (let i = 0; i < TAR_BLOCK_SIZE; i++) sum += tar[i]!;
  tar.set(encoder.encode(`${sum.toString(8).padStart(6, '0')}\0 `), 148);

  if (payload.byteLength > 0) {
    tar.set(payload, TAR_BLOCK_SIZE);
  }
  return new Uint8Array(Bun.gzipSync(tar));
}

function makeFakeReport(req: NativeVerifyRequest, artifactPath?: string): NativeVerifyReport {
  return {
    schemaVersion: 1,
    passed: true,
    platform: req.platform,
    executionMode: 'local',
    device: {
      name: req.device ?? 'iPhone 16 Pro',
      udid: 'SIM-UDID-1234',
      runtime: 'com.apple.CoreSimulator.SimRuntime.iOS-18-0',
    },
    build: {
      success: true,
      durationMs: 42,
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
      coldLaunchMs: 310,
    },
    logs: {
      crashCount: 0,
      errorCount: 0,
      crashes: [],
      logExcerpt: ['App launched cleanly'],
    },
    artifacts: artifactPath ? { initial: artifactPath } : {},
    totalDurationMs: 120,
    timestamp: new Date().toISOString(),
  };
}

function createMockBackend(opts?: {
  delayMs?: number;
  throwMessage?: string;
  onVerify?: (req: NativeVerifyRequest, signal?: AbortSignal) => void;
}): NativeVerifyBackend {
  return {
    platform: 'ios',
    async isAvailable() {
      return { ok: true };
    },
    async verify(
      req: NativeVerifyRequest,
      onProgress?: (evt: NativeVerifyProgressEvent) => void,
      signal?: AbortSignal,
    ): Promise<NativeVerifyReport> {
      opts?.onVerify?.(req, signal);
      onProgress?.({
        type: 'phase',
        phase: 'build',
        message: 'Building iOS scheme',
        timestampMs: Date.now(),
      });

      if (opts?.delayMs && opts.delayMs > 0) {
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(resolve, opts.delayMs);
          signal?.addEventListener(
            'abort',
            () => {
              clearTimeout(timer);
              reject(new Error('Backend run aborted'));
            },
            { once: true },
          );
        });
      }

      if (opts?.throwMessage) {
        throw new Error(opts.throwMessage);
      }

      onProgress?.({
        type: 'log',
        phase: 'launch',
        message: 'Launched on warm simulator',
        timestampMs: Date.now(),
      });

      const pngPath = path.join(req.outDir, 'initial.png');
      fs.mkdirSync(req.outDir, { recursive: true });
      fs.writeFileSync(pngPath, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));

      return makeFakeReport(req, pngPath);
    },
  } as NativeVerifyBackend;
}

async function readNdjsonStream(res: Response): Promise<NativeVerifyProgressEvent[]> {
  const text = await res.text();
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as NativeVerifyProgressEvent);
}

function sendRawHttpRequest(
  port: number,
  rawPath: string,
  authHeader?: string,
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host: '127.0.0.1', port }, () => {
      const authLine = authHeader ? `Authorization: ${authHeader}\r\n` : '';
      socket.write(
        `GET ${rawPath} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\n${authLine}Connection: close\r\n\r\n`,
      );
    });
    let raw = '';
    socket.setEncoding('utf8');
    socket.on('data', (chunk) => {
      raw += chunk;
    });
    socket.on('end', () => {
      const statusLine = raw.split('\r\n', 1)[0] ?? '';
      const match = statusLine.match(/^HTTP\/\d\.\d\s+(\d{3})/);
      const status = match ? Number(match[1]) : 0;
      const bodyIndex = raw.indexOf('\r\n\r\n');
      const body = bodyIndex >= 0 ? raw.slice(bodyIndex + 4) : '';
      resolve({ status, body });
    });
    socket.on('error', reject);
  });
}

// ---------------------------------------------------------------------------
// 1. Startup Token Validation & CLI Argument Defaults
// ---------------------------------------------------------------------------

describe('worker startup token & CLI defaults', () => {
  test('rejects missing or <16-char token without leaking the token', () => {
    expect(() => assertValidWorkerToken(undefined)).toThrow(WorkerCommandError);
    expect(() => assertValidWorkerToken('')).toThrow(WorkerCommandError);
    expect(() => assertValidWorkerToken('   ')).toThrow(WorkerCommandError);

    const shortSecret = 'short-secret-12'; // 15 chars
    let caught: Error | null = null;
    try {
      assertValidWorkerToken(shortSecret);
    } catch (err) {
      caught = err as Error;
    }
    expect(caught).toBeInstanceOf(WorkerCommandError);
    expect(caught!.message).toContain('at least 16');
    expect(caught!.message).not.toContain(shortSecret);

    expect(() =>
      startWorkerServer({
        token: shortSecret,
        port: 0,
        cacheDir: makeTempDir('openpeach-worker-reject-'),
        backend: createMockBackend(),
      }),
    ).toThrow(WorkerCommandError);
  });

  test('defaults to 127.0.0.1:4789 and reads OPENPEACH_WORKER_TOKEN env fallback', () => {
    const parsed = parseWorkerArgs([], { OPENPEACH_WORKER_TOKEN: TEST_TOKEN });
    expect(parsed.host).toBe(DEFAULT_WORKER_HOST);
    expect(parsed.host).toBe('127.0.0.1');
    expect(parsed.port).toBe(DEFAULT_WORKER_PORT);
    expect(parsed.token).toBe(TEST_TOKEN);
    expect(parsed.concurrency).toBe(1);
    expect(parsed.maxUploadMb).toBe(100);
    expect(parsed.maxCacheGb).toBe(20);
    expect(parsed.cacheTtlHours).toBe(24);
  });

  test('parses explicit flags including --host, --port, --token, --max-upload-mb', () => {
    const parsed = parseWorkerArgs(
      [
        '--host',
        '0.0.0.0',
        '--port=4899',
        '--token',
        TEST_TOKEN,
        '--max-cache-gb',
        '10',
        '--cache-ttl-hours',
        '12',
        '--max-upload-mb',
        '50',
        '--job-timeout-ms',
        '120000',
        '--concurrency',
        '2',
        '--warm-device',
        'iPhone 16 Pro',
      ],
      {},
    );
    expect(parsed.host).toBe('0.0.0.0');
    expect(parsed.port).toBe(4899);
    expect(parsed.maxCacheGb).toBe(10);
    expect(parsed.cacheTtlHours).toBe(12);
    expect(parsed.maxUploadMb).toBe(50);
    expect(parsed.jobTimeoutMs).toBe(120000);
    expect(parsed.concurrency).toBe(2);
    expect(parsed.warmDevice).toBe('iPhone 16 Pro');
  });
});

// ---------------------------------------------------------------------------
// 2. Constant-Time Auth & Token Redaction
// ---------------------------------------------------------------------------

describe('constant-time Bearer auth & secret redaction', () => {
  test('constantTimeTokenEquals handles mismatched lengths without throwing', () => {
    expect(constantTimeTokenEquals(TEST_TOKEN, TEST_TOKEN)).toBe(true);
    expect(constantTimeTokenEquals('x', TEST_TOKEN)).toBe(false);
    expect(constantTimeTokenEquals(`${TEST_TOKEN}-extra-bytes`, TEST_TOKEN)).toBe(false);
    expect(constantTimeTokenEquals('', TEST_TOKEN)).toBe(false);
  });

  test('verifyBearerAuthHeader returns 401 on missing/malformed and 403 on wrong token', () => {
    expect(verifyBearerAuthHeader(null, TEST_TOKEN)).toMatchObject({ ok: false, status: 401 });
    expect(verifyBearerAuthHeader('Basic abc123', TEST_TOKEN)).toMatchObject({
      ok: false,
      status: 401,
    });
    expect(verifyBearerAuthHeader('Bearer short', TEST_TOKEN)).toMatchObject({
      ok: false,
      status: 403,
    });
    expect(verifyBearerAuthHeader(`Bearer ${TEST_TOKEN}`, TEST_TOKEN)).toEqual({ ok: true });
  });

  test('enforces auth on /v1/* endpoints and redacts token from backend errors', async () => {
    const cacheDir = makeTempDir('openpeach-worker-auth-');
    const server = trackServer(
      startWorkerServer({
        token: TEST_TOKEN,
        port: 0,
        cacheDir,
        backend: createMockBackend({
          throwMessage: `xcodebuild failed while using ${TEST_TOKEN}`,
        }),
      }),
    );

    expect(server.host).toBe('127.0.0.1');

    // Unauthenticated liveness /healthz works
    const healthzRes = await fetch(`${server.url}/healthz`);
    expect(healthzRes.status).toBe(200);
    const healthzJson = (await healthzRes.json()) as { ok: boolean; version: number };
    expect(healthzJson.ok).toBe(true);
    expect(healthzJson.version).toBe(1);

    // Missing auth -> 401
    const noAuthRes = await fetch(`${server.url}/v1/health`);
    expect(noAuthRes.status).toBe(401);
    const noAuthText = await noAuthRes.text();
    expect(noAuthText).not.toContain(TEST_TOKEN);

    // Wrong length token -> 403
    const wrongShortRes = await fetch(`${server.url}/v1/health`, {
      headers: { Authorization: 'Bearer nope' },
    });
    expect(wrongShortRes.status).toBe(403);

    // Wrong same-length token -> 403
    const wrongSameLen = 'x'.repeat(TEST_TOKEN.length);
    const wrongSameRes = await fetch(`${server.url}/v1/health`, {
      headers: { Authorization: `Bearer ${wrongSameLen}` },
    });
    expect(wrongSameRes.status).toBe(403);

    // Valid Bearer token -> 200
    const validRes = await fetch(`${server.url}/v1/health`, {
      headers: { Authorization: `Bearer ${TEST_TOKEN}` },
    });
    expect(validRes.status).toBe(200);
    const healthJson = (await validRes.json()) as {
      ok: boolean;
      protocolVersion: number;
      platform: string;
      arch: string;
      backend: { ok: boolean };
      activeJobs: number;
      cache: { totalBytes: number };
    };
    expect(healthJson.ok).toBe(true);
    expect(healthJson.protocolVersion).toBe(1);
    expect(healthJson.platform).toBe(process.platform);
    expect(healthJson.arch).toBe(process.arch);
    expect(healthJson.backend.ok).toBe(true);
    expect(healthJson.activeJobs).toBe(0);
    expect(typeof healthJson.cache.totalBytes).toBe('number');

    // Verify backend error containing TEST_TOKEN is redacted in NDJSON stream and job status
    const { archiveBytes, contentHash } = await createFixtureArchive({
      'App.swift': 'struct App {}',
    });
    const form = new FormData();
    form.set(
      'metadata',
      JSON.stringify({ contentHash, request: { platform: 'ios', profile: false } }),
    );
    form.set('archive', toBlob(archiveBytes), 'project.tar.gz');

    const streamRes = await fetch(`${server.url}/v1/verify`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${TEST_TOKEN}` },
      body: form,
    });
    expect(streamRes.status).toBe(200);
    const events = await readNdjsonStream(streamRes);
    const errorEvt = events.find((e) => e.type === 'error');
    expect(errorEvt).toBeDefined();
    expect(errorEvt!.message).toContain('[REDACTED]');
    expect(errorEvt!.message).not.toContain(TEST_TOKEN);
  });
});

// ---------------------------------------------------------------------------
// 3. Cache Probe, Multipart Upload, Cache-Hit Fast Path, NDJSON & Artifacts
// ---------------------------------------------------------------------------

describe('cache hit/miss, multipart upload, NDJSON streaming & artifact download', () => {
  test('HEAD /v1/cache/:hash miss -> multipart POST /v1/jobs -> stream -> artifact -> HEAD hit -> JSON fast path', async () => {
    const cacheDir = makeTempDir('openpeach-worker-e2e-');
    let verifyCount = 0;
    const seenProjectDirs: string[] = [];

    const server = trackServer(
      startWorkerServer({
        token: TEST_TOKEN,
        port: 0,
        cacheDir,
        backend: createMockBackend({
          onVerify(req) {
            verifyCount++;
            seenProjectDirs.push(req.projectDir);
          },
        }),
      }),
    );

    const authHeaders = { Authorization: `Bearer ${TEST_TOKEN}` };
    const { archiveBytes, contentHash } = await createFixtureArchive({
      'Sources/Main.swift': 'print("hello remote mac")',
      'Info.plist': '<plist/>',
    });

    // Invalid hash format -> 400
    const badHashRes = await fetch(`${server.url}/v1/cache/not-a-sha256`, {
      method: 'HEAD',
      headers: authHeaders,
    });
    expect(badHashRes.status).toBe(400);

    // Cold HEAD -> 404
    const missRes = await fetch(`${server.url}/v1/cache/${contentHash}`, {
      method: 'HEAD',
      headers: authHeaders,
    });
    expect(missRes.status).toBe(404);

    // JSON fast path before upload -> 404 cache miss
    const prematureJsonRes = await fetch(`${server.url}/v1/jobs`, {
      method: 'POST',
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ contentHash, request: { platform: 'ios', profile: false } }),
    });
    expect(prematureJsonRes.status).toBe(404);

    // Cold multipart upload -> 202 (cacheHit: false)
    const form = new FormData();
    form.set(
      'metadata',
      JSON.stringify({
        contentHash,
        request: { platform: 'ios', scheme: 'DemoApp', profile: false },
      }),
    );
    form.set('archive', toBlob(archiveBytes), 'project.tar.gz');

    const createRes = await fetch(`${server.url}/v1/jobs`, {
      method: 'POST',
      headers: authHeaders,
      body: form,
    });
    expect(createRes.status).toBe(202);
    const created = (await createRes.json()) as RemoteJobCreateResponse;
    expect(created.jobId).toBeTruthy();
    expect(created.cacheHit).toBe(false);

    // Consume NDJSON progress stream
    const streamRes = await fetch(`${server.url}/v1/jobs/${created.jobId}/stream`, {
      headers: authHeaders,
    });
    expect(streamRes.status).toBe(200);
    expect(streamRes.headers.get('content-type')).toBe(REMOTE_STREAM_CONTENT_TYPE);
    const events = await readNdjsonStream(streamRes);
    expect(events.some((e) => e.type === 'phase' && e.phase === 'build')).toBe(true);
    expect(events.some((e) => e.type === 'log' && e.phase === 'launch')).toBe(true);
    const terminal = events[events.length - 1]!;
    expect(terminal.type).toBe('complete');
    expect(terminal.report?.passed).toBe(true);
    expect(terminal.report?.executionMode).toBe('remote');

    // Check GET /v1/jobs/:id status
    const statusRes = await fetch(`${server.url}/v1/jobs/${created.jobId}`, {
      headers: authHeaders,
    });
    expect(statusRes.status).toBe(200);
    const statusJson = (await statusRes.json()) as RemoteJobStatusResponse;
    expect(statusJson.status).toBe('completed');
    expect(statusJson.artifacts).toContain('initial.png');

    // Download artifact via both /v1/jobs/:id/artifacts/:name and /v1/artifacts/:id/:name
    const artRes1 = await fetch(
      `${server.url}/v1/jobs/${created.jobId}/artifacts/initial.png`,
      { headers: authHeaders },
    );
    expect(artRes1.status).toBe(200);
    expect(artRes1.headers.get('content-type')).toBe('image/png');
    const pngBytes = new Uint8Array(await artRes1.arrayBuffer());
    expect(pngBytes[0]).toBe(0x89);
    expect(pngBytes[1]).toBe(0x50);

    const artRes2 = await fetch(
      `${server.url}/v1/artifacts/${created.jobId}/initial.png`,
      { headers: authHeaders },
    );
    expect(artRes2.status).toBe(200);

    // Warm HEAD -> 200
    const hitRes = await fetch(`${server.url}/v1/cache/${contentHash}`, {
      method: 'HEAD',
      headers: authHeaders,
    });
    expect(hitRes.status).toBe(200);

    // Warm JSON fast path -> 202 (cacheHit: true, zero tarball upload!)
    const warmCreateRes = await fetch(`${server.url}/v1/jobs`, {
      method: 'POST',
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contentHash,
        request: { platform: 'ios', scheme: 'DemoApp', profile: false },
      }),
    });
    expect(warmCreateRes.status).toBe(202);
    const warmCreated = (await warmCreateRes.json()) as RemoteJobCreateResponse;
    expect(warmCreated.cacheHit).toBe(true);

    const warmStreamRes = await fetch(`${server.url}/v1/jobs/${warmCreated.jobId}/stream`, {
      headers: authHeaders,
    });
    const warmEvents = await readNdjsonStream(warmStreamRes);
    expect(warmEvents[warmEvents.length - 1]?.type).toBe('complete');

    // Also verify POST /v1/verify with cached workspaceHash streams directly
    const directVerifyRes = await fetch(`${server.url}/v1/verify`, {
      method: 'POST',
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        workspaceHash: contentHash,
        request: { platform: 'ios', scheme: 'DemoApp', profile: false },
      }),
    });
    expect(directVerifyRes.status).toBe(200);
    expect(directVerifyRes.headers.get('content-type')).toBe(REMOTE_STREAM_CONTENT_TYPE);
    const directEvents = await readNdjsonStream(directVerifyRes);
    expect(directEvents[directEvents.length - 1]?.type).toBe('complete');

    expect(verifyCount).toBe(3);
    expect(seenProjectDirs[0]).toBe(seenProjectDirs[1]);
    expect(fs.existsSync(path.join(seenProjectDirs[0]!, 'Sources/Main.swift'))).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// 4. Malicious Archive Rejection & Upload Size Caps
// ---------------------------------------------------------------------------

describe('archive security & upload limits', () => {
  test('rejects path traversal, symlink, gzip-bomb, oversized upload, and oprecPath traversal', async () => {
    const cacheDir = makeTempDir('openpeach-worker-sec-');
    const server = trackServer(
      startWorkerServer({
        token: TEST_TOKEN,
        port: 0,
        cacheDir,
        maxUploadBytes: 64 * 1024, // 64 KB compressed cap
        maxUncompressedBytes: 4 * 1024, // 4 KB uncompressed cap (gzip-bomb test)
        backend: createMockBackend(),
      }),
    );

    const authHeaders = { Authorization: `Bearer ${TEST_TOKEN}` };
    const fakeHash = (tag: string) => createHash('sha256').update(tag).digest('hex');

    // 1. Path traversal tarball -> 400 PATH_TRAVERSAL
    const traversalTar = buildHandCraftedTarGz(
      '../../etc/evil.txt',
      new TextEncoder().encode('pwned'),
    );
    const f1 = new FormData();
    f1.set('metadata', JSON.stringify({ contentHash: fakeHash('trav'), request: { platform: 'ios', profile: false } }));
    f1.set('archive', toBlob(traversalTar), 'evil.tar.gz');
    const r1 = await fetch(`${server.url}/v1/jobs`, { method: 'POST', headers: authHeaders, body: f1 });
    expect(r1.status).toBe(400);
    const j1 = (await r1.json()) as { code?: string };
    expect(j1.code).toBe('PATH_TRAVERSAL');

    // 2. Symlink entry tarball -> 400 SYMLINK_FORBIDDEN
    const symlinkTar = buildHandCraftedTarGz('link.txt', new Uint8Array(0), '2');
    const f2 = new FormData();
    f2.set('metadata', JSON.stringify({ contentHash: fakeHash('sym'), request: { platform: 'ios', profile: false } }));
    f2.set('archive', toBlob(symlinkTar), 'sym.tar.gz');
    const r2 = await fetch(`${server.url}/v1/jobs`, { method: 'POST', headers: authHeaders, body: f2 });
    expect(r2.status).toBe(400);
    const j2 = (await r2.json()) as { code?: string };
    expect(j2.code).toBe('SYMLINK_FORBIDDEN');

    // 3. Gzip bomb (highly compressible 32 KB zeros > 4 KB maxUncompressedBytes) -> 400 UNCOMPRESSED_LIMIT
    const bombTar = buildHandCraftedTarGz('zeros.bin', new Uint8Array(32 * 1024));
    expect(bombTar.byteLength).toBeLessThan(2048); // tiny compressed, huge uncompressed
    const f3 = new FormData();
    f3.set('metadata', JSON.stringify({ contentHash: fakeHash('bomb'), request: { platform: 'ios', profile: false } }));
    f3.set('archive', toBlob(bombTar), 'bomb.tar.gz');
    const r3 = await fetch(`${server.url}/v1/jobs`, { method: 'POST', headers: authHeaders, body: f3 });
    expect(r3.status).toBe(400);
    const j3 = (await r3.json()) as { code?: string };
    expect(j3.code).toBe('UNCOMPRESSED_LIMIT');

    // 4. Oversized compressed upload (> 64 KB) -> 413
    const hugeCompressed = new Uint8Array(70 * 1024);
    const f4 = new FormData();
    f4.set('metadata', JSON.stringify({ contentHash: fakeHash('big'), request: { platform: 'ios', profile: false } }));
    f4.set('archive', toBlob(hugeCompressed), 'huge.tar.gz');
    const r4 = await fetch(`${server.url}/v1/jobs`, { method: 'POST', headers: authHeaders, body: f4 });
    expect(r4.status).toBe(413);

    // 5. oprecPath traversal outside workspace -> 400
    const { archiveBytes, contentHash } = await createFixtureArchive({ 'App.swift': 'struct A {}' });
    const f5 = new FormData();
    f5.set(
      'metadata',
      JSON.stringify({
        contentHash,
        request: { platform: 'ios', profile: false, oprecPath: '../../../etc/passwd' },
      }),
    );
    f5.set('archive', toBlob(archiveBytes), 'ok.tar.gz');
    const r5 = await fetch(`${server.url}/v1/jobs`, { method: 'POST', headers: authHeaders, body: f5 });
    expect(r5.status).toBe(400);
  });
});

// ---------------------------------------------------------------------------
// 5. Job Cancellation (DELETE & Client Disconnect) and Timeout
// ---------------------------------------------------------------------------

describe('job cancellation and timeout', () => {
  test('DELETE /v1/jobs/:id aborts running backend, marks cancelled, and unpins cache', async () => {
    const cacheDir = makeTempDir('openpeach-worker-cancel-');
    let observedAbort = false;

    const server = trackServer(
      startWorkerServer({
        token: TEST_TOKEN,
        port: 0,
        cacheDir,
        backend: createMockBackend({
          delayMs: 5_000,
          onVerify(_req, signal) {
            signal?.addEventListener('abort', () => {
              observedAbort = true;
            });
          },
        }),
      }),
    );

    const authHeaders = { Authorization: `Bearer ${TEST_TOKEN}` };
    const { archiveBytes, contentHash } = await createFixtureArchive({ 'Slow.swift': 'struct S {}' });

    const form = new FormData();
    form.set('metadata', JSON.stringify({ contentHash, request: { platform: 'ios', profile: false } }));
    form.set('archive', toBlob(archiveBytes), 'slow.tar.gz');

    const createRes = await fetch(`${server.url}/v1/jobs`, {
      method: 'POST',
      headers: authHeaders,
      body: form,
    });
    expect(createRes.status).toBe(202);
    const created = (await createRes.json()) as RemoteJobCreateResponse;

    // Hash must be pinned while job is active
    expect(server.cacheManager.isPinned(contentHash)).toBe(true);

    // Cancel via DELETE
    const delRes = await fetch(`${server.url}/v1/jobs/${created.jobId}`, {
      method: 'DELETE',
      headers: authHeaders,
    });
    expect(delRes.status).toBe(200);
    const delJson = (await delRes.json()) as RemoteJobStatusResponse;
    expect(delJson.status).toBe('cancelled');
    expect(observedAbort).toBe(true);
    expect(server.cacheManager.isPinned(contentHash)).toBe(false);
  });

  test('enforces jobTimeoutMs and marks timed-out job as failed', async () => {
    const cacheDir = makeTempDir('openpeach-worker-timeout-');
    const server = trackServer(
      startWorkerServer({
        token: TEST_TOKEN,
        port: 0,
        cacheDir,
        jobTimeoutMs: 80,
        backend: createMockBackend({ delayMs: 2_000 }),
      }),
    );

    const authHeaders = { Authorization: `Bearer ${TEST_TOKEN}` };
    const { archiveBytes, contentHash } = await createFixtureArchive({ 'Hang.swift': 'struct H {}' });

    const form = new FormData();
    form.set('metadata', JSON.stringify({ contentHash, request: { platform: 'ios', profile: false } }));
    form.set('archive', toBlob(archiveBytes), 'hang.tar.gz');

    const streamRes = await fetch(`${server.url}/v1/verify`, {
      method: 'POST',
      headers: authHeaders,
      body: form,
    });
    expect(streamRes.status).toBe(200);
    const events = await readNdjsonStream(streamRes);
    const errorEvt = events.find((e) => e.type === 'error');
    expect(errorEvt).toBeDefined();
    expect(errorEvt!.message).toContain('timed out');
    expect(server.cacheManager.isPinned(contentHash)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// 6. Active-Job-Pinned LRU / TTL Cache Eviction
// ---------------------------------------------------------------------------

describe('WorkspaceCacheManager active-job-pinned LRU/TTL eviction', () => {
  test('pinned entry survives both TTL and LRU eviction while older unpinned entries are evicted', () => {
    let fakeNow = 1_000_000;
    const cacheDir = makeTempDir('openpeach-worker-cache-');
    const mgr = new WorkspaceCacheManager({
      cacheDir,
      maxCacheBytes: 2_500,
      ttlMs: 10_000,
      now: () => fakeNow,
    });

    const hashA = createHash('sha256').update('workspace-A').digest('hex');
    const hashB = createHash('sha256').update('workspace-B').digest('hex');
    const hashC = createHash('sha256').update('workspace-C').digest('hex');
    const derivedPinned = 'derived-active-job';

    const writeEntry = (hash: string, bytes: number, ts: number): void => {
      const dir = mgr.getWorkspacePath(hash);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'payload.bin'), Buffer.alloc(bytes, 0x41));
      mgr.markWorkspaceReady(hash, ts);
    };

    // Create 3 workspaces (1000B each = ~3000B total > 2500B maxCacheBytes)
    writeEntry(hashA, 1_000, fakeNow - 20_000); // oldest & expired, but will be pinned
    writeEntry(hashB, 1_000, fakeNow - 5_000); // unpinned older
    writeEntry(hashC, 1_000, fakeNow - 1_000); // unpinned newest

    // Also create a pinned DerivedData directory that is expired
    const derivedDir = path.join(mgr.derivedDataDir, derivedPinned);
    fs.mkdirSync(derivedDir, { recursive: true });
    fs.writeFileSync(path.join(derivedDir, 'build.o'), Buffer.alloc(400, 0x42));
    mgr.touch(derivedPinned, fakeNow - 30_000);

    // Double-pin hashA and single-pin derivedPinned
    mgr.pin(hashA);
    mgr.pin(hashA);
    mgr.pin(derivedPinned);
    expect(mgr.getPinCount(hashA)).toBe(2);

    const res1 = mgr.evict();
    // hashA and derivedPinned MUST survive despite being older than TTL & over maxCacheBytes
    expect(res1.skippedPinned).toContain(hashA);
    expect(res1.skippedPinned).toContain(derivedPinned);
    expect(fs.existsSync(mgr.getWorkspacePath(hashA))).toBe(true);
    expect(fs.existsSync(derivedDir)).toBe(true);

    // hashB (oldest unpinned) MUST be evicted to get under 2500B; hashC (newest unpinned) survives
    expect(res1.evicted).toContain(hashB);
    expect(fs.existsSync(mgr.getWorkspacePath(hashB))).toBe(false);
    expect(fs.existsSync(mgr.getWorkspacePath(hashC))).toBe(true);

    // One unpin on hashA still leaves refcount=1 -> still protected
    mgr.unpin(hashA);
    expect(mgr.isPinned(hashA)).toBe(true);
    const res2 = mgr.evict();
    expect(fs.existsSync(mgr.getWorkspacePath(hashA))).toBe(true);
    expect(res2.skippedPinned).toContain(hashA);

    // Final unpin -> now TTL eviction removes both hashA and derivedPinned
    mgr.unpin(hashA);
    mgr.unpin(derivedPinned);
    expect(mgr.isPinned(hashA)).toBe(false);
    const res3 = mgr.evict();
    expect(res3.evicted).toContain(hashA);
    expect(res3.evicted).toContain(derivedPinned);
    expect(fs.existsSync(mgr.getWorkspacePath(hashA))).toBe(false);
    expect(fs.existsSync(derivedDir)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// 7. Artifact Download Path Traversal Rejection
// ---------------------------------------------------------------------------

describe('artifact download path traversal defense', () => {
  test('rejects raw .., encoded %2e%2e, backslash, and escaping symlink with 400/403', async () => {
    const cacheDir = makeTempDir('openpeach-worker-art-sec-');
    const server = trackServer(
      startWorkerServer({
        token: TEST_TOKEN,
        port: 0,
        cacheDir,
        backend: createMockBackend(),
      }),
    );

    const authHeader = `Bearer ${TEST_TOKEN}`;
    const { archiveBytes, contentHash } = await createFixtureArchive({ 'A.swift': 'struct A {}' });

    const form = new FormData();
    form.set('metadata', JSON.stringify({ contentHash, request: { platform: 'ios', profile: false } }));
    form.set('archive', toBlob(archiveBytes), 'a.tar.gz');

    const createRes = await fetch(`${server.url}/v1/jobs`, {
      method: 'POST',
      headers: { Authorization: authHeader },
      body: form,
    });
    const created = (await createRes.json()) as RemoteJobCreateResponse;

    // Wait for completion via stream
    const streamRes = await fetch(`${server.url}/v1/jobs/${created.jobId}/stream`, {
      headers: { Authorization: authHeader },
    });
    await readNdjsonStream(streamRes);

    // Create a secret file outside artifactsDir and a symlink inside artifactsDir pointing to it
    const secretFile = path.join(cacheDir, 'host-secret.txt');
    fs.writeFileSync(secretFile, 'TOP_SECRET_VALUE', 'utf8');
    const artifactsDir = path.join(cacheDir, 'jobs', created.jobId, 'artifacts');
    fs.symlinkSync(secretFile, path.join(artifactsDir, 'escape-link.txt'));

    // 1. Raw .. traversal on /v1/jobs/:id/artifacts/
    const r1 = await sendRawHttpRequest(
      server.port,
      `/v1/jobs/${created.jobId}/artifacts/../../host-secret.txt`,
      authHeader,
    );
    expect([400, 403]).toContain(r1.status);
    expect(r1.body).not.toContain('TOP_SECRET_VALUE');

    // 2. URL-encoded %2e%2e%2f traversal
    const r2 = await sendRawHttpRequest(
      server.port,
      `/v1/jobs/${created.jobId}/artifacts/%2e%2e%2f%2e%2e%2fhost-secret.txt`,
      authHeader,
    );
    expect([400, 403]).toContain(r2.status);
    expect(r2.body).not.toContain('TOP_SECRET_VALUE');

    // 3. Direct /v1/artifacts/:jobId/:name raw & encoded traversal
    const r3 = await sendRawHttpRequest(
      server.port,
      `/v1/artifacts/${created.jobId}/../artifacts/../../host-secret.txt`,
      authHeader,
    );
    expect([400, 403, 404]).toContain(r3.status);
    expect(r3.body).not.toContain('TOP_SECRET_VALUE');

    const r3b = await sendRawHttpRequest(
      server.port,
      `/v1/artifacts/${created.jobId}/%2e%2e%2fhost-secret.txt`,
      authHeader,
    );
    expect(r3b.status).toBe(400);
    expect(r3b.body).not.toContain('TOP_SECRET_VALUE');

    const r3c = await sendRawHttpRequest(
      server.port,
      `/v1/artifacts/${created.jobId}/..%5chost-secret.txt`,
      authHeader,
    );
    expect(r3c.status).toBe(400);
    expect(r3c.body).not.toContain('TOP_SECRET_VALUE');

    // 4. Symlink inside artifactsDir pointing outside -> 403
    const r4 = await fetch(
      `${server.url}/v1/jobs/${created.jobId}/artifacts/escape-link.txt`,
      { headers: { Authorization: authHeader } },
    );
    expect(r4.status).toBe(403);
    expect(await r4.text()).not.toContain('TOP_SECRET_VALUE');

    // 5. Missing artifact -> 404
    const r5 = await fetch(
      `${server.url}/v1/jobs/${created.jobId}/artifacts/does-not-exist.png`,
      { headers: { Authorization: authHeader } },
    );
    expect(r5.status).toBe(404);
  });
});

// ---------------------------------------------------------------------------
// 8. Regression: Active-Job DerivedData Pinning & resolveBackend Failure Guard
// ---------------------------------------------------------------------------

describe('active-job DerivedData eviction protection & resolveBackend error handling', () => {
  test('pins resolved logical DerivedData key during in-flight job and allows eviction after completion', async () => {
    let fakeNow = 2_000_000;
    const cacheDir = makeTempDir('openpeach-worker-derived-pin-');

    let signalRunning!: () => void;
    const runningPromise = new Promise<void>((resolve) => {
      signalRunning = resolve;
    });
    let releaseJob!: () => void;
    const releasePromise = new Promise<void>((resolve) => {
      releaseJob = resolve;
    });

    let jobDerivedDir = '';
    const controlledBackend: NativeVerifyBackend = {
      platform: 'ios',
      async isAvailable() {
        return { ok: true };
      },
      async verify(req: NativeVerifyRequest): Promise<NativeVerifyReport> {
        signalRunning();
        await releasePromise;
        const report = makeFakeReport(req);
        return {
          ...report,
          build: { ...report.build, derivedDataPath: jobDerivedDir },
        };
      },
    } as NativeVerifyBackend;

    const server = trackServer(
      startWorkerServer({
        token: TEST_TOKEN,
        port: 0,
        cacheDir,
        maxCacheBytes: 1_500,
        cacheTtlMs: 10_000,
        evictIntervalMs: 0,
        now: () => fakeNow,
        backend: controlledBackend,
      }),
    );

    const authHeaders = { Authorization: `Bearer ${TEST_TOKEN}` };
    const { archiveBytes, contentHash } = await createFixtureArchive({
      'DemoApp.xcodeproj/project.pbxproj': '// !$*UTF8*$!',
      'Package.resolved': '{"pins":[]}',
      'Sources/App.swift': 'struct DemoApp {}',
    });

    // Pre-compute the exact logical DerivedData key that the worker will resolve
    const probeDir = makeTempDir('openpeach-worker-derived-probe-');
    fs.mkdirSync(path.join(probeDir, 'DemoApp.xcodeproj'), { recursive: true });
    fs.writeFileSync(path.join(probeDir, 'DemoApp.xcodeproj/project.pbxproj'), '// !$*UTF8*$!');
    fs.writeFileSync(path.join(probeDir, 'Package.resolved'), '{"pins":[]}');
    const expectedDerivedKey = resolveJobDerivedDataKey(probeDir, {
      platform: 'ios',
      scheme: 'DemoApp',
    })!;
    expect(expectedDerivedKey).toMatch(/^[a-f0-9]{64}$/);

    // Seed an expired + oversized DerivedData entry for this job AND an unrelated stale one
    jobDerivedDir = path.join(server.cacheManager.derivedDataDir, expectedDerivedKey);
    fs.mkdirSync(jobDerivedDir, { recursive: true });
    fs.writeFileSync(path.join(jobDerivedDir, 'build.o'), Buffer.alloc(1_000, 0x41));
    server.cacheManager.touch(expectedDerivedKey, fakeNow - 30_000);

    const unrelatedDerivedDir = path.join(server.cacheManager.derivedDataDir, 'unrelated-stale-dd');
    fs.mkdirSync(unrelatedDerivedDir, { recursive: true });
    fs.writeFileSync(path.join(unrelatedDerivedDir, 'old.o'), Buffer.alloc(1_000, 0x42));
    server.cacheManager.touch('unrelated-stale-dd', fakeNow - 30_000);

    // Submit the job
    const form = new FormData();
    form.set(
      'metadata',
      JSON.stringify({
        contentHash,
        request: { platform: 'ios', scheme: 'DemoApp', profile: false },
      }),
    );
    form.set('archive', toBlob(archiveBytes), 'demo.tar.gz');

    const createRes = await fetch(`${server.url}/v1/jobs`, {
      method: 'POST',
      headers: authHeaders,
      body: form,
    });
    expect(createRes.status).toBe(202);
    const created = (await createRes.json()) as RemoteJobCreateResponse;

    await runningPromise;

    // While in-flight, advance clock past TTL and force eviction (simulating evictTimer / LRU pressure)
    fakeNow += 60_000;
    expect(server.cacheManager.isPinned(contentHash)).toBe(true);
    expect(server.cacheManager.isPinned(expectedDerivedKey)).toBe(true);

    const duringEvict = server.cacheManager.evict();
    expect(duringEvict.skippedPinned).toContain(expectedDerivedKey);
    expect(fs.existsSync(jobDerivedDir)).toBe(true);
    // Unrelated stale DerivedData is still evicted normally
    expect(duringEvict.evicted).toContain('unrelated-stale-dd');
    expect(fs.existsSync(unrelatedDerivedDir)).toBe(false);

    // Finish the job and drain the NDJSON stream
    releaseJob();
    const streamRes = await fetch(`${server.url}/v1/jobs/${created.jobId}/stream`, {
      headers: authHeaders,
    });
    const events = await readNdjsonStream(streamRes);
    expect(events[events.length - 1]?.type).toBe('complete');

    // After completion, pins must be released; once TTL elapses, eviction removes DerivedData
    expect(server.cacheManager.isPinned(contentHash)).toBe(false);
    expect(server.cacheManager.isPinned(expectedDerivedKey)).toBe(false);
    expect(server.cacheManager.getStats().pinnedCount).toBe(0);
    expect(fs.existsSync(jobDerivedDir)).toBe(true);

    fakeNow += 60_000;
    const afterEvict = server.cacheManager.evict();
    expect(afterEvict.evicted).toContain(expectedDerivedKey);
    expect(fs.existsSync(jobDerivedDir)).toBe(false);
  });

  test('protects derived-data via wildcard pin when scheme is omitted and unpins on completion', async () => {
    let fakeNow = 3_000_000;
    const cacheDir = makeTempDir('openpeach-worker-derived-wildcard-');

    let signalRunning!: () => void;
    const runningPromise = new Promise<void>((resolve) => {
      signalRunning = resolve;
    });
    let releaseJob!: () => void;
    const releasePromise = new Promise<void>((resolve) => {
      releaseJob = resolve;
    });

    const controlledBackend: NativeVerifyBackend = {
      platform: 'ios',
      async isAvailable() {
        return { ok: true };
      },
      async verify(req: NativeVerifyRequest): Promise<NativeVerifyReport> {
        signalRunning();
        await releasePromise;
        return makeFakeReport(req);
      },
    } as NativeVerifyBackend;

    const server = trackServer(
      startWorkerServer({
        token: TEST_TOKEN,
        port: 0,
        cacheDir,
        maxCacheBytes: 500,
        cacheTtlMs: 10_000,
        evictIntervalMs: 0,
        now: () => fakeNow,
        backend: controlledBackend,
      }),
    );

    const authHeaders = { Authorization: `Bearer ${TEST_TOKEN}` };
    const { archiveBytes, contentHash } = await createFixtureArchive({
      'App.swift': 'struct AutoSchemeApp {}',
    });

    const autoDerivedDir = path.join(server.cacheManager.derivedDataDir, 'auto-scheme-derived');
    fs.mkdirSync(autoDerivedDir, { recursive: true });
    fs.writeFileSync(path.join(autoDerivedDir, 'obj.o'), Buffer.alloc(1_000, 0x43));
    server.cacheManager.touch('auto-scheme-derived', fakeNow - 30_000);

    // Submit job WITHOUT scheme so worker uses wildcard DerivedData protection
    const form = new FormData();
    form.set(
      'metadata',
      JSON.stringify({
        contentHash,
        request: { platform: 'ios', profile: false },
      }),
    );
    form.set('archive', toBlob(archiveBytes), 'auto.tar.gz');

    const createRes = await fetch(`${server.url}/v1/jobs`, {
      method: 'POST',
      headers: authHeaders,
      body: form,
    });
    expect(createRes.status).toBe(202);
    const created = (await createRes.json()) as RemoteJobCreateResponse;

    await runningPromise;

    fakeNow += 60_000;
    expect(server.cacheManager.isPinned(DERIVED_DATA_WILDCARD_PIN)).toBe(true);
    const duringEvict = server.cacheManager.evict();
    expect(duringEvict.skippedPinned).toContain('auto-scheme-derived');
    expect(fs.existsSync(autoDerivedDir)).toBe(true);

    releaseJob();
    const streamRes = await fetch(`${server.url}/v1/jobs/${created.jobId}/stream`, {
      headers: authHeaders,
    });
    const events = await readNdjsonStream(streamRes);
    expect(events[events.length - 1]?.type).toBe('complete');

    expect(server.cacheManager.isPinned(DERIVED_DATA_WILDCARD_PIN)).toBe(false);
    expect(server.cacheManager.getStats().pinnedCount).toBe(0);

    // Run eviction (or verify automatic post-job eviction already removed it)
    fakeNow += 60_000;
    server.cacheManager.evict();
    expect(fs.existsSync(autoDerivedDir)).toBe(false);
  });

  test('resolveBackend() throwing transitions job to failed, emits terminal error NDJSON, clears timeout, and unpins caches', async () => {
    const cacheDir = makeTempDir('openpeach-worker-resolve-err-');
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);

    try {
      const server = trackServer(
        startWorkerServer({
          token: TEST_TOKEN,
          port: 0,
          cacheDir,
          jobTimeoutMs: 5_000,
          backend: () => {
            throw new Error(`resolveBackend failed with secret ${TEST_TOKEN}`);
          },
        }),
      );

      const authHeaders = { Authorization: `Bearer ${TEST_TOKEN}` };
      const { archiveBytes, contentHash } = await createFixtureArchive({
        'App.swift': 'struct BrokenBackend {}',
      });

      const form = new FormData();
      form.set(
        'metadata',
        JSON.stringify({
          contentHash,
          request: { platform: 'ios', profile: false },
        }),
      );
      form.set('archive', toBlob(archiveBytes), 'broken.tar.gz');

      const createRes = await fetch(`${server.url}/v1/jobs`, {
        method: 'POST',
        headers: authHeaders,
        body: form,
      });
      expect(createRes.status).toBe(202);
      const created = (await createRes.json()) as RemoteJobCreateResponse;

      // Stream must receive a terminal error NDJSON frame with redacted token
      const streamRes = await fetch(`${server.url}/v1/jobs/${created.jobId}/stream`, {
        headers: authHeaders,
      });
      expect(streamRes.status).toBe(200);
      const events = await readNdjsonStream(streamRes);
      const terminal = events[events.length - 1];
      expect(terminal?.type).toBe('error');
      expect(terminal?.message).toContain('resolveBackend failed');
      expect(terminal?.message).toContain('[REDACTED]');
      expect(terminal?.message).not.toContain(TEST_TOKEN);

      // GET /v1/jobs/:id must reflect failed status with redacted error
      const statusRes = await fetch(`${server.url}/v1/jobs/${created.jobId}`, {
        headers: authHeaders,
      });
      expect(statusRes.status).toBe(200);
      const statusJson = (await statusRes.json()) as RemoteJobStatusResponse;
      expect(statusJson.status).toBe('failed');
      expect(statusJson.error).toContain('resolveBackend failed');
      expect(statusJson.error).not.toContain(TEST_TOKEN);

      // All pins (workspace hash + DerivedData pin) must be cleanly released
      expect(server.cacheManager.isPinned(contentHash)).toBe(false);
      expect(server.cacheManager.isPinned(DERIVED_DATA_WILDCARD_PIN)).toBe(false);
      expect(server.cacheManager.getStats().pinnedCount).toBe(0);

      // Yield microtasks/macrotasks briefly to ensure no unhandled rejection escaped pumpQueue()
      await new Promise((r) => setTimeout(r, 20));
      expect(unhandled).toHaveLength(0);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });
});

// ---------------------------------------------------------------------------
// 9. R1 Security & Architecture Regression Tests
// ---------------------------------------------------------------------------

describe('R1 worker lifecycle, redaction, hash verification, and CLI regressions', () => {
  test('DELETE on running job preserves pins until backend exits and emits only ONE terminal error event', async () => {
    const cacheDir = makeTempDir('openpeach-worker-del-pin-');
    let signalRunning!: () => void;
    const runningPromise = new Promise<void>((resolve) => {
      signalRunning = resolve;
    });
    let releaseCleanup!: () => void;
    const cleanupPromise = new Promise<void>((resolve) => {
      releaseCleanup = resolve;
    });

    const slowCleanupBackend: NativeVerifyBackend = {
      platform: 'ios',
      async isAvailable() {
        return { ok: true };
      },
      async verify(req: NativeVerifyRequest, _onProgress, signal?: AbortSignal): Promise<NativeVerifyReport> {
        signalRunning();
        await new Promise<void>((resolve) => {
          if (signal?.aborted) {
            resolve();
            return;
          }
          signal?.addEventListener('abort', () => resolve(), { once: true });
        });
        // Simulate child process taking time to terminate after SIGTERM/abort
        await cleanupPromise;
        return makeFakeReport(req);
      },
    } as NativeVerifyBackend;

    const server = trackServer(
      startWorkerServer({
        token: TEST_TOKEN,
        port: 0,
        cacheDir,
        backend: slowCleanupBackend,
      }),
    );

    const authHeaders = { Authorization: `Bearer ${TEST_TOKEN}` };
    const { archiveBytes, contentHash } = await createFixtureArchive({ 'Slow.swift': 'struct S {}' });

    const form = new FormData();
    form.set('metadata', JSON.stringify({ contentHash, request: { platform: 'ios', profile: false } }));
    form.set('archive', toBlob(archiveBytes), 'slow.tar.gz');

    const createRes = await fetch(`${server.url}/v1/jobs`, {
      method: 'POST',
      headers: authHeaders,
      body: form,
    });
    expect(createRes.status).toBe(202);
    const created = (await createRes.json()) as RemoteJobCreateResponse;

    await runningPromise;

    // Issue DELETE while backend is still cleaning up
    const delRes = await fetch(`${server.url}/v1/jobs/${created.jobId}`, {
      method: 'DELETE',
      headers: authHeaders,
    });
    expect(delRes.status).toBe(200);

    // Pins MUST remain held while the backend has not finished terminating
    expect(server.cacheManager.isPinned(contentHash)).toBe(true);
    expect(server.cacheManager.isPinned(DERIVED_DATA_WILDCARD_PIN)).toBe(true);

    // Allow backend child process cleanup to finish
    releaseCleanup();
    await new Promise((r) => setTimeout(r, 30));

    // Pins must now be released
    expect(server.cacheManager.isPinned(contentHash)).toBe(false);
    expect(server.cacheManager.isPinned(DERIVED_DATA_WILDCARD_PIN)).toBe(false);

    // Stream must contain ONLY ONE terminal error event
    const streamRes = await fetch(`${server.url}/v1/jobs/${created.jobId}/stream`, {
      headers: authHeaders,
    });
    const events = await readNdjsonStream(streamRes);
    const terminalEvents = events.filter((e) => e.type === 'error' || e.type === 'complete');
    expect(terminalEvents).toHaveLength(1);
    expect(terminalEvents[0]?.type).toBe('error');
  });

  test('redacts Bearer token deeply from job.report and complete NDJSON event', async () => {
    const cacheDir = makeTempDir('openpeach-worker-redact-report-');
    const leakyBackend: NativeVerifyBackend = {
      platform: 'ios',
      async isAvailable() {
        return { ok: true };
      },
      async verify(req: NativeVerifyRequest): Promise<NativeVerifyReport> {
        const base = makeFakeReport(req);
        return {
          ...base,
          build: {
            ...base.build,
            stderrSnippet: `xcodebuild error with Bearer ${TEST_TOKEN}`,
          },
          logs: {
            ...base.logs,
            logExcerpt: [`leaked token=${TEST_TOKEN}`],
          },
        };
      },
    } as NativeVerifyBackend;

    const server = trackServer(
      startWorkerServer({
        token: TEST_TOKEN,
        port: 0,
        cacheDir,
        backend: leakyBackend,
      }),
    );

    const authHeaders = { Authorization: `Bearer ${TEST_TOKEN}` };
    const { archiveBytes, contentHash } = await createFixtureArchive({ 'App.swift': 'struct A {}' });

    const form = new FormData();
    form.set('metadata', JSON.stringify({ contentHash, request: { platform: 'ios', profile: false } }));
    form.set('archive', toBlob(archiveBytes), 'app.tar.gz');

    const createRes = await fetch(`${server.url}/v1/jobs`, {
      method: 'POST',
      headers: authHeaders,
      body: form,
    });
    const created = (await createRes.json()) as RemoteJobCreateResponse;

    const streamRes = await fetch(`${server.url}/v1/jobs/${created.jobId}/stream`, {
      headers: authHeaders,
    });
    const streamText = await streamRes.text();
    expect(streamText).not.toContain(TEST_TOKEN);
    expect(streamText).toContain('[REDACTED]');

    const statusRes = await fetch(`${server.url}/v1/jobs/${created.jobId}`, {
      headers: authHeaders,
    });
    const statusText = await statusRes.text();
    expect(statusText).not.toContain(TEST_TOKEN);
    expect(statusText).toContain('[REDACTED]');
  });

  test('rejects multipart upload when archive contentHash does not match declared contentHash', async () => {
    const cacheDir = makeTempDir('openpeach-worker-hash-mismatch-');
    const server = trackServer(
      startWorkerServer({
        token: TEST_TOKEN,
        port: 0,
        cacheDir,
        backend: createMockBackend(),
      }),
    );

    const authHeaders = { Authorization: `Bearer ${TEST_TOKEN}` };
    const { archiveBytes } = await createFixtureArchive({ 'App.swift': 'struct A {}' });
    const wrongHash = createHash('sha256').update('wrong-content').digest('hex');

    const form = new FormData();
    form.set(
      'metadata',
      JSON.stringify({ contentHash: wrongHash, request: { platform: 'ios', profile: false } }),
    );
    form.set('archive', toBlob(archiveBytes), 'mismatch.tar.gz');

    const res = await fetch(`${server.url}/v1/jobs`, {
      method: 'POST',
      headers: authHeaders,
      body: form,
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { code?: string };
    expect(body.code).toBe('HASH_MISMATCH');
  });

  test('prunes expired terminal jobs from jobs Map and jobsDir on disk', async () => {
    let fakeNow = 5_000_000;
    const cacheDir = makeTempDir('openpeach-worker-job-prune-');
    const server = trackServer(
      startWorkerServer({
        token: TEST_TOKEN,
        port: 0,
        cacheDir,
        jobRetentionMs: 1_000,
        evictIntervalMs: 0,
        now: () => fakeNow,
        backend: createMockBackend(),
      }),
    );

    const authHeaders = { Authorization: `Bearer ${TEST_TOKEN}` };
    const { archiveBytes, contentHash } = await createFixtureArchive({ 'A.swift': 'struct A {}' });

    const submitAndDrain = async (): Promise<string> => {
      const form = new FormData();
      form.set('metadata', JSON.stringify({ contentHash, request: { platform: 'ios', profile: false } }));
      form.set('archive', toBlob(archiveBytes), 'a.tar.gz');
      const res = await fetch(`${server.url}/v1/jobs`, {
        method: 'POST',
        headers: authHeaders,
        body: form,
      });
      const created = (await res.json()) as RemoteJobCreateResponse;
      const streamRes = await fetch(`${server.url}/v1/jobs/${created.jobId}/stream`, {
        headers: authHeaders,
      });
      await readNdjsonStream(streamRes);
      return created.jobId;
    };

    const job1 = await submitAndDrain();
    const job1Dir = path.join(server.cacheManager.jobsDir, job1);
    expect(fs.existsSync(job1Dir)).toBe(true);

    // Advance past jobRetentionMs and complete a second job to trigger post-job pruning
    fakeNow += 5_000;
    await submitAndDrain();

    const getJob1 = await fetch(`${server.url}/v1/jobs/${job1}`, { headers: authHeaders });
    expect(getJob1.status).toBe(404);
    expect(fs.existsSync(job1Dir)).toBe(false);
  });

  test('accepts --token starting with "-" and brackets IPv6 host in server.url', () => {
    const parsed = parseWorkerArgs(['--token', '-leading-dash-secret-token-1234'], {});
    expect(parsed.token).toBe('-leading-dash-secret-token-1234');

    const cacheDir = makeTempDir('openpeach-worker-ipv6-');
    const server = trackServer(
      startWorkerServer({
        token: TEST_TOKEN,
        host: '::1',
        port: 0,
        cacheDir,
        backend: createMockBackend(),
      }),
    );
    expect(server.url).toBe(`http://[::1]:${server.port}`);
  });
});
