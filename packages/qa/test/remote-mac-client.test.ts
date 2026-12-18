import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { extractSafeTarGz } from '../src/archive';
import {
  REMOTE_STREAM_CONTENT_TYPE,
  type NativeVerifyProgressEvent,
  type NativeVerifyReport,
  type RemoteJobCreateJsonBody,
} from '../src/native-verify-types';
import {
  RemoteMacClientError,
  RemoteMacVerifyBackend,
  toRemoteWorkspaceSubpath,
  validateSafeArtifactFilename,
} from '../src/remote-mac-client';

const TEST_TOKEN = 'super-secret-worker-token-9876543210';

function makeSampleReport(overrides: Partial<NativeVerifyReport> = {}): NativeVerifyReport {
  return {
    schemaVersion: 1,
    passed: true,
    platform: 'ios',
    executionMode: 'local',
    device: {
      name: 'iPhone 16 Pro',
      udid: 'SIM-UDID-001',
      runtime: 'iOS 18.2',
    },
    build: {
      success: true,
      durationMs: 1200,
      cacheHit: false,
      appBundlePath: '/remote/DerivedData/App.app',
      bundleId: 'com.openpeach.demo',
      derivedDataPath: '/remote/DerivedData',
      scheme: 'DemoApp',
      command: 'xcodebuild -scheme DemoApp',
    },
    launch: {
      launched: true,
      pid: 4321,
      coldLaunchMs: 420,
    },
    logs: {
      crashCount: 0,
      errorCount: 0,
      crashes: [],
      logExcerpt: ['App launched cleanly'],
    },
    performance: {
      metrics: {
        coldLaunchMs: 420,
        peakMemoryMb: 128,
        avgFps: 59.5,
        hitchRatioPercent: 0.4,
        cpuPeakPercent: 22,
        tracePath: '/remote/jobs/job-1/profile.trace',
        templateUsed: 'Time Profiler',
      },
      budget: {
        passed: true,
        violations: [],
      },
    },
    artifacts: {
      'screenshot.png': '/remote/jobs/job-1/screenshot.png',
      'profile.trace': '/remote/jobs/job-1/profile.trace',
    },
    totalDurationMs: 2400,
    timestamp: '2026-12-18T00:00:00.000Z',
    ...overrides,
  };
}

function asMockFetch(
  fn: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>,
): typeof fetch {
  return fn as unknown as typeof fetch;
}

function getHeader(init: RequestInit | undefined, name: string): string | null {
  return new Headers(init?.headers as HeadersInit | undefined).get(name);
}

function makeChunkedStream(chunks: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
}

describe('RemoteMacVerifyBackend', () => {
  let tmpRoot: string;
  let projectDir: string;
  let outDir: string;

  beforeEach(() => {
    tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'openpeach-remote-client-test-'));
    projectDir = path.join(tmpRoot, 'project');
    outDir = path.join(tmpRoot, 'out');
    mkdirSync(path.join(projectDir, 'Sources'), { recursive: true });
    mkdirSync(path.join(projectDir, 'node_modules', 'pkg'), { recursive: true });
    mkdirSync(path.join(projectDir, '.git'), { recursive: true });

    writeFileSync(path.join(projectDir, 'Sources', 'App.swift'), 'struct App {}\n');
    writeFileSync(path.join(projectDir, 'node_modules', 'pkg', 'index.js'), 'module.exports = 1;\n');
    writeFileSync(path.join(projectDir, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  });

  afterEach(() => {
    rmSync(tmpRoot, { recursive: true, force: true });
  });

  describe('constructor & URL/token validation', () => {
    test('trims trailing slashes on remoteUrl and accepts http/https', () => {
      const client = new RemoteMacVerifyBackend({
        remoteUrl: 'https://mac.local:4789///',
        token: TEST_TOKEN,
      });
      expect(client.remoteUrl).toBe('https://mac.local:4789');
      expect(client.platform).toBe('ios');
    });

    test('rejects invalid URL, non-http(s) protocol, and empty token', () => {
      expect(
        () => new RemoteMacVerifyBackend({ remoteUrl: 'not-a-url', token: TEST_TOKEN }),
      ).toThrow(/Invalid remoteUrl/);

      expect(
        () => new RemoteMacVerifyBackend({ remoteUrl: 'ftp://mac.local:4789', token: TEST_TOKEN }),
      ).toThrow(/Unsupported remoteUrl protocol/);

      expect(
        () => new RemoteMacVerifyBackend({ remoteUrl: 'http://127.0.0.1:4789', token: '   ' }),
      ).toThrow(/non-empty authentication token/);
    });
  });

  describe('isAvailable()', () => {
    test('returns ok: true when worker is healthy and protocol-compatible', async () => {
      let seenAuth = '';
      let seenUrl = '';
      const mockFetch = asMockFetch(async (input, init) => {
        seenUrl = String(input);
        seenAuth = getHeader(init, 'Authorization') ?? '';
        return new Response(
          JSON.stringify({ ok: true, platform: 'darwin', version: 1 }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      });

      const client = new RemoteMacVerifyBackend({
        remoteUrl: 'http://127.0.0.1:4789/',
        token: TEST_TOKEN,
        fetchImpl: mockFetch,
      });

      const res = await client.isAvailable();
      expect(res).toEqual({ ok: true });
      expect(seenUrl).toBe('http://127.0.0.1:4789/healthz');
      expect(seenAuth).toBe(`Bearer ${TEST_TOKEN}`);
    });

    test('returns ok: false with redacted reason on 401 unauthorized (never throws)', async () => {
      const mockFetch = asMockFetch(async () => {
        return new Response(
          JSON.stringify({ error: `Invalid bearer token: ${TEST_TOKEN}` }),
          { status: 401, headers: { 'Content-Type': 'application/json' } },
        );
      });

      const client = new RemoteMacVerifyBackend({
        remoteUrl: 'http://127.0.0.1:4789',
        token: TEST_TOKEN,
        fetchImpl: mockFetch,
      });

      const res = await client.isAvailable();
      expect(res.ok).toBe(false);
      expect(res.reason).toContain('401');
      expect(res.reason).toContain('[REDACTED]');
      expect(res.reason).not.toContain(TEST_TOKEN);
    });

    test('returns ok: false with redacted reason on network failure', async () => {
      const mockFetch = asMockFetch(async () => {
        throw new Error(`ECONNREFUSED with header Bearer ${TEST_TOKEN}`);
      });

      const client = new RemoteMacVerifyBackend({
        remoteUrl: 'http://127.0.0.1:4789',
        token: TEST_TOKEN,
        fetchImpl: mockFetch,
      });

      const res = await client.isAvailable();
      expect(res.ok).toBe(false);
      expect(res.reason).toContain('unreachable');
      expect(res.reason).toContain('[REDACTED]');
      expect(res.reason).not.toContain(TEST_TOKEN);
    });

    test('returns ok: false on protocol version mismatch', async () => {
      const mockFetch = asMockFetch(async () => {
        return new Response(
          JSON.stringify({ ok: true, platform: 'darwin', version: 2 }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      });

      const client = new RemoteMacVerifyBackend({
        remoteUrl: 'http://127.0.0.1:4789',
        token: TEST_TOKEN,
        fetchImpl: mockFetch,
      });

      const res = await client.isAvailable();
      expect(res.ok).toBe(false);
      expect(res.reason).toMatch(/protocol version mismatch/i);
    });
  });

  describe('verify() cache miss, split-chunk NDJSON stream, and artifact download', () => {
    test('HEAD 404 uploads filtered multipart .tar.gz, parses split-chunk NDJSON + ignores malformed lines, downloads artifacts', async () => {
      const sampleReport = makeSampleReport();
      const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      const traceBytes = new TextEncoder().encode('TRACE-DATA-V1');

      let headHash = '';
      let uploadedMetadata: RemoteJobCreateJsonBody | null = null;
      let uploadedArchiveBytes: Uint8Array | null = null;
      const calls: string[] = [];

      const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input));
        const method = init?.method ?? 'GET';
        calls.push(`${method} ${url.pathname}`);

        expect(getHeader(init, 'Authorization')).toBe(`Bearer ${TEST_TOKEN}`);

        if (method === 'HEAD' && url.pathname.startsWith('/v1/cache/')) {
          headHash = url.pathname.slice('/v1/cache/'.length);
          return new Response(null, { status: 404 });
        }

        if (method === 'POST' && url.pathname === '/v1/jobs') {
          expect(init?.body).toBeInstanceOf(FormData);
          const form = init?.body as FormData;
          const metaStr = form.get('metadata');
          const archiveFile = form.get('archive');
          expect(typeof metaStr).toBe('string');
          expect(archiveFile).toBeInstanceOf(Blob);
          uploadedMetadata = JSON.parse(metaStr as string) as RemoteJobCreateJsonBody;
          uploadedArchiveBytes = new Uint8Array(await (archiveFile as Blob).arrayBuffer());
          return new Response(
            JSON.stringify({ jobId: 'job-miss-1', status: 'running', cacheHit: false }),
            { status: 202, headers: { 'Content-Type': 'application/json' } },
          );
        }

        if (method === 'GET' && url.pathname === '/v1/jobs/job-miss-1/stream') {
          const ev1 = JSON.stringify({
            type: 'phase',
            phase: 'build',
            message: 'Building DemoApp',
            timestampMs: 1001,
          } satisfies NativeVerifyProgressEvent);
          const ev2 = JSON.stringify({
            type: 'log',
            message: 'Simulator booted',
            timestampMs: 1002,
          } satisfies NativeVerifyProgressEvent);
          const ev3 = JSON.stringify({
            type: 'complete',
            message: 'Verification complete',
            timestampMs: 1003,
            report: sampleReport,
          } satisfies NativeVerifyProgressEvent);

          // Split frames across chunk boundaries, include empty lines, CRLF,
          // a malformed JSON line, and omit trailing newline on final frame.
          const stream = makeChunkedStream([
            ev1.slice(0, 15),
            ev1.slice(15) + '\r\n\n   \n',
            '{malformed-json-line\n',
            ev2 + '\n' + ev3.slice(0, 25),
            ev3.slice(25),
          ]);

          return new Response(stream, {
            status: 200,
            headers: { 'Content-Type': REMOTE_STREAM_CONTENT_TYPE },
          });
        }

        if (method === 'GET' && url.pathname === '/v1/jobs/job-miss-1/artifacts/screenshot.png') {
          return new Response(pngBytes, { status: 200 });
        }

        if (method === 'GET' && url.pathname === '/v1/jobs/job-miss-1/artifacts/profile.trace') {
          return new Response(traceBytes, { status: 200 });
        }

        throw new Error(`Unexpected mock request: ${method} ${url.pathname}`);
      }) as typeof fetch;

      const client = new RemoteMacVerifyBackend({
        remoteUrl: 'http://127.0.0.1:4789',
        token: TEST_TOKEN,
        fetchImpl: mockFetch,
        registerSigint: false,
      });

      const progressEvents: NativeVerifyProgressEvent[] = [];
      const report = await client.verify(
        {
          projectDir,
          platform: 'ios',
          scheme: 'DemoApp',
          profile: true,
          outDir,
        },
        (evt) => progressEvents.push(evt),
      );

      expect(report.executionMode).toBe('remote');
      expect(report.passed).toBe(true);
      expect(uploadedMetadata).not.toBeNull();
      expect(uploadedMetadata!.contentHash).toBe(headHash);
      expect(uploadedMetadata!.request.scheme).toBe('DemoApp');
      expect('projectDir' in uploadedMetadata!.request).toBe(false);
      expect('outDir' in uploadedMetadata!.request).toBe(false);

      // Verify uploaded archive excludes node_modules and .git and round-trips cleanly
      const extractedDir = path.join(tmpRoot, 'extracted');
      await extractSafeTarGz(uploadedArchiveBytes!, extractedDir);
      expect(existsSync(path.join(extractedDir, 'Sources', 'App.swift'))).toBe(true);
      expect(existsSync(path.join(extractedDir, 'node_modules'))).toBe(false);
      expect(existsSync(path.join(extractedDir, '.git'))).toBe(false);

      // Verify progress events forwarded
      expect(progressEvents.some((e) => e.type === 'phase' && e.phase === 'build')).toBe(true);
      expect(progressEvents.some((e) => e.type === 'log' && e.message === 'Simulator booted')).toBe(true);
      expect(progressEvents.some((e) => e.type === 'complete')).toBe(true);

      // Verify artifacts downloaded to outDir and paths rewritten
      const localPng = report.artifacts['screenshot.png']!;
      const localTrace = report.artifacts['profile.trace']!;
      expect(path.dirname(localPng)).toBe(realpathSync(outDir));
      expect(new Uint8Array(readFileSync(localPng))).toEqual(pngBytes);
      expect(readFileSync(localTrace, 'utf8')).toBe('TRACE-DATA-V1');
      expect(report.performance?.metrics.tracePath).toBe(localTrace);
      expect(calls).toContain('POST /v1/jobs');
    });
  });

  describe('verify() cache hit fast path', () => {
    test('HEAD 200 skips archive upload and sends application/json metadata with contentHash', async () => {
      const sampleReport = makeSampleReport({ artifacts: {} });
      let receivedContentType = '';
      let receivedBodyText = '';

      const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input));
        const method = init?.method ?? 'GET';

        if (method === 'HEAD' && url.pathname.startsWith('/v1/cache/')) {
          return new Response(null, { status: 200 });
        }

        if (method === 'POST' && url.pathname === '/v1/jobs') {
          receivedContentType = getHeader(init, 'Content-Type') ?? '';
          expect(typeof init?.body).toBe('string');
          receivedBodyText = init?.body as string;
          return new Response(
            JSON.stringify({ jobId: 'job-hit-1', status: 'running', cacheHit: true }),
            { status: 202, headers: { 'Content-Type': 'application/json' } },
          );
        }

        if (method === 'GET' && url.pathname === '/v1/jobs/job-hit-1/stream') {
          const line = JSON.stringify({
            type: 'complete',
            message: 'Done',
            timestampMs: Date.now(),
            report: sampleReport,
          } satisfies NativeVerifyProgressEvent);
          return new Response(makeChunkedStream([`${line}\n`]), {
            status: 200,
            headers: { 'Content-Type': REMOTE_STREAM_CONTENT_TYPE },
          });
        }

        throw new Error(`Unexpected request: ${method} ${url.pathname}`);
      }) as typeof fetch;

      const client = new RemoteMacVerifyBackend({
        remoteUrl: 'http://127.0.0.1:4789',
        token: TEST_TOKEN,
        fetchImpl: mockFetch,
        registerSigint: false,
      });

      const report = await client.verify({
        projectDir,
        platform: 'ios',
        profile: false,
        outDir,
      });

      expect(receivedContentType).toContain('application/json');
      const parsed = JSON.parse(receivedBodyText) as RemoteJobCreateJsonBody;
      expect(parsed.contentHash).toMatch(/^[a-f0-9]{64}$/);
      expect(parsed.request.platform).toBe('ios');
      expect(report.executionMode).toBe('remote');
      expect(report.artifacts).toEqual({});
    });
  });

  describe('stream errors, truncated stream, polling fallback, and cancellation', () => {
    test('throws redacted STREAM_ERROR on error frame', async () => {
      const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input));
        const method = init?.method ?? 'GET';
        if (method === 'HEAD') return new Response(null, { status: 200 });
        if (method === 'POST') {
          return new Response(
            JSON.stringify({ jobId: 'job-err-1', status: 'running', cacheHit: true }),
            { status: 202 },
          );
        }
        if (method === 'GET' && url.pathname === '/v1/jobs/job-err-1/stream') {
          const errFrame = JSON.stringify({
            type: 'error',
            message: `xcodebuild failed using token ${TEST_TOKEN}`,
            timestampMs: 2000,
          } satisfies NativeVerifyProgressEvent);
          return new Response(makeChunkedStream([`${errFrame}\n`]), { status: 200 });
        }
        throw new Error(`Unexpected request: ${method} ${url.pathname}`);
      }) as typeof fetch;

      const client = new RemoteMacVerifyBackend({
        remoteUrl: 'http://127.0.0.1:4789',
        token: TEST_TOKEN,
        fetchImpl: mockFetch,
        registerSigint: false,
      });

      let caught: unknown;
      try {
        await client.verify({ projectDir, platform: 'ios', profile: false, outDir });
      } catch (err) {
        caught = err;
      }

      expect(caught).toBeInstanceOf(RemoteMacClientError);
      const clientErr = caught as RemoteMacClientError;
      expect(clientErr.code).toBe('STREAM_ERROR');
      expect(clientErr.message).toContain('[REDACTED]');
      expect(clientErr.message).not.toContain(TEST_TOKEN);
    });

    test('throws STREAM_TRUNCATED when stream closes without terminal frame and status poll fails', async () => {
      const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input));
        const method = init?.method ?? 'GET';
        if (method === 'HEAD') return new Response(null, { status: 200 });
        if (method === 'POST') {
          return new Response(
            JSON.stringify({ jobId: 'job-trunc-1', status: 'running', cacheHit: true }),
            { status: 202 },
          );
        }
        if (method === 'GET' && url.pathname === '/v1/jobs/job-trunc-1/stream') {
          const phaseFrame = JSON.stringify({
            type: 'phase',
            phase: 'build',
            message: 'Compiling...',
            timestampMs: 2001,
          } satisfies NativeVerifyProgressEvent);
          return new Response(makeChunkedStream([`${phaseFrame}\n`]), { status: 200 });
        }
        if (method === 'GET' && url.pathname === '/v1/jobs/job-trunc-1') {
          return new Response(JSON.stringify({ error: 'job gone' }), { status: 404 });
        }
        throw new Error(`Unexpected request: ${method} ${url.pathname}`);
      }) as typeof fetch;

      const client = new RemoteMacVerifyBackend({
        remoteUrl: 'http://127.0.0.1:4789',
        token: TEST_TOKEN,
        fetchImpl: mockFetch,
        registerSigint: false,
      });

      let caught: unknown;
      try {
        await client.verify({ projectDir, platform: 'ios', profile: false, outDir });
      } catch (err) {
        caught = err;
      }

      expect(caught).toBeInstanceOf(RemoteMacClientError);
      expect((caught as RemoteMacClientError).code).toBe('STREAM_TRUNCATED');
    });

    test('recovers via GET /v1/jobs/:id polling fallback when stream closes prematurely', async () => {
      const sampleReport = makeSampleReport({ artifacts: {} });
      let pollCount = 0;

      const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input));
        const method = init?.method ?? 'GET';
        if (method === 'HEAD') return new Response(null, { status: 200 });
        if (method === 'POST') {
          return new Response(
            JSON.stringify({ jobId: 'job-poll-1', status: 'running', cacheHit: true }),
            { status: 202 },
          );
        }
        if (method === 'GET' && url.pathname === '/v1/jobs/job-poll-1/stream') {
          return new Response(makeChunkedStream([]), { status: 200 });
        }
        if (method === 'GET' && url.pathname === '/v1/jobs/job-poll-1') {
          pollCount++;
          if (pollCount === 1) {
            return new Response(
              JSON.stringify({ jobId: 'job-poll-1', status: 'running', artifacts: [] }),
              { status: 200 },
            );
          }
          return new Response(
            JSON.stringify({
              jobId: 'job-poll-1',
              status: 'completed',
              report: sampleReport,
              artifacts: [],
            }),
            { status: 200 },
          );
        }
        throw new Error(`Unexpected request: ${method} ${url.pathname}`);
      }) as typeof fetch;

      const client = new RemoteMacVerifyBackend({
        remoteUrl: 'http://127.0.0.1:4789',
        token: TEST_TOKEN,
        fetchImpl: mockFetch,
        pollIntervalMs: 10,
        registerSigint: false,
      });

      const report = await client.verify({ projectDir, platform: 'ios', profile: false, outDir });
      expect(pollCount).toBe(2);
      expect(report.executionMode).toBe('remote');
      expect(report.passed).toBe(true);
    });

    test('AbortSignal cancels active remote job via DELETE /v1/jobs/:id', async () => {
      const abortController = new AbortController();
      let deletedJobPath = '';

      const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input));
        const method = init?.method ?? 'GET';
        if (method === 'HEAD') return new Response(null, { status: 200 });
        if (method === 'POST') {
          return new Response(
            JSON.stringify({ jobId: 'job-abort-1', status: 'running', cacheHit: true }),
            { status: 202 },
          );
        }
        if (method === 'DELETE') {
          deletedJobPath = url.pathname;
          return new Response(null, { status: 204 });
        }
        if (method === 'GET' && url.pathname === '/v1/jobs/job-abort-1/stream') {
          // Hang until aborted
          return new Promise<Response>((_resolve, reject) => {
            const sig = init?.signal;
            if (sig?.aborted) {
              reject(new Error('Aborted'));
              return;
            }
            sig?.addEventListener('abort', () => reject(new Error('Aborted')), { once: true });
          });
        }
        throw new Error(`Unexpected request: ${method} ${url.pathname}`);
      }) as typeof fetch;

      const client = new RemoteMacVerifyBackend({
        remoteUrl: 'http://127.0.0.1:4789',
        token: TEST_TOKEN,
        fetchImpl: mockFetch,
        registerSigint: false,
      });

      setTimeout(() => abortController.abort(), 25);

      let caught: unknown;
      try {
        await client.verify({
          projectDir,
          platform: 'ios',
          profile: false,
          outDir,
          signal: abortController.signal,
        });
      } catch (err) {
        caught = err;
      }

      expect(caught).toBeInstanceOf(RemoteMacClientError);
      expect((caught as RemoteMacClientError).code).toBe('ABORTED');
      expect(deletedJobPath).toBe('/v1/jobs/job-abort-1');
    });

    test('timeoutMs cancels active remote job via DELETE /v1/jobs/:id and throws TIMEOUT', async () => {
      let deletedJobPath = '';

      const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input));
        const method = init?.method ?? 'GET';
        if (method === 'HEAD') return new Response(null, { status: 200 });
        if (method === 'POST') {
          return new Response(
            JSON.stringify({ jobId: 'job-timeout-1', status: 'running', cacheHit: true }),
            { status: 202 },
          );
        }
        if (method === 'DELETE') {
          deletedJobPath = url.pathname;
          return new Response(null, { status: 204 });
        }
        if (method === 'GET' && url.pathname === '/v1/jobs/job-timeout-1/stream') {
          return new Promise<Response>((_resolve, reject) => {
            const sig = init?.signal;
            if (sig?.aborted) {
              reject(new Error('Timed out'));
              return;
            }
            sig?.addEventListener('abort', () => reject(new Error('Timed out')), { once: true });
          });
        }
        throw new Error(`Unexpected request: ${method} ${url.pathname}`);
      }) as typeof fetch;

      const client = new RemoteMacVerifyBackend({
        remoteUrl: 'http://127.0.0.1:4789',
        token: TEST_TOKEN,
        fetchImpl: mockFetch,
        timeoutMs: 40,
        registerSigint: false,
      });

      let caught: unknown;
      try {
        await client.verify({
          projectDir,
          platform: 'ios',
          profile: false,
          outDir,
        });
      } catch (err) {
        caught = err;
      }

      expect(caught).toBeInstanceOf(RemoteMacClientError);
      expect((caught as RemoteMacClientError).code).toBe('TIMEOUT');
      expect(deletedJobPath).toBe('/v1/jobs/job-timeout-1');
    });
  });

  describe('artifact path-traversal rejection & secret redaction', () => {
    test('rejects malicious artifact filenames before downloading or writing anything', async () => {
      const badNames = [
        '../escape.png',
        '../../etc/passwd',
        '/etc/passwd',
        'nested/file.png',
        'win\\path.png',
        'C:evil.png',
        'bad\0name.png',
        '..',
        '.',
        '',
      ];

      for (const bad of badNames) {
        expect(() => validateSafeArtifactFilename(bad)).toThrow(RemoteMacClientError);
      }

      let artifactFetchCalled = false;
      const evilReport = makeSampleReport({
        artifacts: {
          '../escaped-secret.txt': '/remote/../escaped-secret.txt',
        },
      });

      const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input));
        const method = init?.method ?? 'GET';
        if (method === 'HEAD') return new Response(null, { status: 200 });
        if (method === 'POST') {
          return new Response(
            JSON.stringify({ jobId: 'job-evil-1', status: 'running', cacheHit: true }),
            { status: 202 },
          );
        }
        if (method === 'GET' && url.pathname === '/v1/jobs/job-evil-1/stream') {
          const line = JSON.stringify({
            type: 'complete',
            message: 'Done',
            timestampMs: Date.now(),
            report: evilReport,
          } satisfies NativeVerifyProgressEvent);
          return new Response(makeChunkedStream([`${line}\n`]), { status: 200 });
        }
        if (url.pathname.includes('/artifacts/')) {
          artifactFetchCalled = true;
          return new Response('should never be fetched', { status: 200 });
        }
        throw new Error(`Unexpected request: ${method} ${url.pathname}`);
      }) as typeof fetch;

      const client = new RemoteMacVerifyBackend({
        remoteUrl: 'http://127.0.0.1:4789',
        token: TEST_TOKEN,
        fetchImpl: mockFetch,
        registerSigint: false,
      });

      let caught: unknown;
      try {
        await client.verify({ projectDir, platform: 'ios', profile: false, outDir });
      } catch (err) {
        caught = err;
      }

      expect(caught).toBeInstanceOf(RemoteMacClientError);
      expect((caught as RemoteMacClientError).code).toBe('ARTIFACT_SECURITY');
      expect(artifactFetchCalled).toBe(false);
      expect(existsSync(path.join(tmpRoot, 'escaped-secret.txt'))).toBe(false);
    });

    test('redacts Bearer token and custom secrets from 403 and 413 thrown errors', async () => {
      const extraSecret = 'secondary-api-key-xyz';

      const makeAuthErrorFetch = (status: number) =>
        asMockFetch(async () => {
          return new Response(
            JSON.stringify({
              error: `Rejected token=${TEST_TOKEN} extra=${extraSecret}`,
            }),
            { status, headers: { 'Content-Type': 'application/json' } },
          );
        });

      const client403 = new RemoteMacVerifyBackend({
        remoteUrl: 'http://127.0.0.1:4789',
        token: TEST_TOKEN,
        redactSecrets: [extraSecret],
        fetchImpl: makeAuthErrorFetch(403),
        registerSigint: false,
      });

      let err403: unknown;
      try {
        await client403.verify({ projectDir, platform: 'ios', profile: false, outDir });
      } catch (err) {
        err403 = err;
      }
      expect(err403).toBeInstanceOf(RemoteMacClientError);
      expect((err403 as RemoteMacClientError).code).toBe('AUTH_FAILED');
      expect((err403 as RemoteMacClientError).message).not.toContain(TEST_TOKEN);
      expect((err403 as RemoteMacClientError).message).not.toContain(extraSecret);
      expect((err403 as RemoteMacClientError).message).toContain('[REDACTED]');

      // 413 on POST /v1/jobs
      const client413 = new RemoteMacVerifyBackend({
        remoteUrl: 'http://127.0.0.1:4789',
        token: TEST_TOKEN,
        fetchImpl: (async (_input: RequestInfo | URL, init?: RequestInit) => {
          if (init?.method === 'HEAD') return new Response(null, { status: 404 });
          return new Response(`Upload too big for ${TEST_TOKEN}`, { status: 413 });
        }) as typeof fetch,
        registerSigint: false,
      });

      let err413: unknown;
      try {
        await client413.verify({ projectDir, platform: 'ios', profile: false, outDir });
      } catch (err) {
        err413 = err;
      }
      expect(err413).toBeInstanceOf(RemoteMacClientError);
      expect((err413 as RemoteMacClientError).code).toBe('PAYLOAD_TOO_LARGE');
      expect((err413 as RemoteMacClientError).message).not.toContain(TEST_TOKEN);
    });
  });

  describe('real local Bun.serve loopback integration smoke', () => {
    test('executes healthz, cold multipart upload, warm JSON cache hit, NDJSON stream, and artifact download over real HTTP', async () => {
      const cachedHashes = new Set<string>();
      const pngPayload = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);
      const uploadModes: string[] = [];
      let jobSeq = 0;

      const server = Bun.serve({
        hostname: '127.0.0.1',
        port: 0,
        async fetch(req) {
          const url = new URL(req.url);
          const auth = req.headers.get('Authorization');

          if (url.pathname === '/healthz') {
            return Response.json({ ok: true, platform: 'darwin', version: 1 });
          }

          if (auth !== `Bearer ${TEST_TOKEN}`) {
            return Response.json({ error: `Unauthorized: ${auth ?? 'missing'}` }, { status: 403 });
          }

          if (req.method === 'HEAD' && url.pathname.startsWith('/v1/cache/')) {
            const hash = url.pathname.slice('/v1/cache/'.length);
            return new Response(null, { status: cachedHashes.has(hash) ? 200 : 404 });
          }

          if (req.method === 'POST' && url.pathname === '/v1/jobs') {
            const ct = req.headers.get('Content-Type') ?? '';
            const jobId = `loopback-${++jobSeq}`;
            if (ct.includes('application/json')) {
              const body = (await req.json()) as RemoteJobCreateJsonBody;
              uploadModes.push('json');
              return Response.json(
                { jobId, status: 'running', cacheHit: cachedHashes.has(body.contentHash) },
                { status: 202 },
              );
            }
            if (ct.includes('multipart/form-data')) {
              const form = await req.formData();
              const meta = JSON.parse(String(form.get('metadata'))) as RemoteJobCreateJsonBody;
              const archive = form.get('archive') as Blob;
              const bytes = new Uint8Array(await archive.arrayBuffer());
              const extractTarget = path.join(tmpRoot, `srv-extract-${jobId}`);
              await extractSafeTarGz(bytes, extractTarget);
              cachedHashes.add(meta.contentHash);
              uploadModes.push('multipart');
              return Response.json({ jobId, status: 'running', cacheHit: false }, { status: 202 });
            }
            return Response.json({ error: 'Unsupported content type' }, { status: 400 });
          }

          if (req.method === 'GET' && url.pathname.endsWith('/stream')) {
            const report = makeSampleReport({
              artifacts: { 'screenshot.png': '/srv/screenshot.png' },
            });
            const events: NativeVerifyProgressEvent[] = [
              { type: 'phase', phase: 'build', message: 'xcodebuild ok', timestampMs: Date.now() },
              {
                type: 'complete',
                message: 'done',
                timestampMs: Date.now(),
                report,
              },
            ];
            return new Response(
              makeChunkedStream(events.map((e) => `${JSON.stringify(e)}\n`)),
              { status: 200, headers: { 'Content-Type': REMOTE_STREAM_CONTENT_TYPE } },
            );
          }

          if (req.method === 'GET' && url.pathname.endsWith('/artifacts/screenshot.png')) {
            return new Response(pngPayload, {
              status: 200,
              headers: { 'Content-Type': 'image/png' },
            });
          }

          return new Response('Not Found', { status: 404 });
        },
      });

      try {
        const baseUrl = `http://127.0.0.1:${server.port}`;
        const client = new RemoteMacVerifyBackend({
          remoteUrl: baseUrl,
          token: TEST_TOKEN,
          registerSigint: false,
        });

        // 1. Health check
        expect(await client.isAvailable()).toEqual({ ok: true });

        // 2. Cold run (multipart upload)
        const outDir1 = path.join(tmpRoot, 'loopback-out-1');
        const r1 = await client.verify({
          projectDir,
          platform: 'ios',
          profile: false,
          outDir: outDir1,
        });
        expect(r1.passed).toBe(true);
        expect(r1.executionMode).toBe('remote');
        expect(new Uint8Array(readFileSync(r1.artifacts['screenshot.png']!))).toEqual(pngPayload);

        // 3. Warm run (cache hit -> JSON fast path, no tarball)
        const outDir2 = path.join(tmpRoot, 'loopback-out-2');
        const r2 = await client.verify({
          projectDir,
          platform: 'ios',
          profile: false,
          outDir: outDir2,
        });
        expect(r2.passed).toBe(true);
        expect(uploadModes).toEqual(['multipart', 'json']);

        // 4. Wrong token fails with 403 and redacted error
        const badToken = 'wrong-secret-token-000000';
        const badClient = new RemoteMacVerifyBackend({
          remoteUrl: baseUrl,
          token: badToken,
          registerSigint: false,
        });
        let authErr: unknown;
        try {
          await badClient.verify({
            projectDir,
            platform: 'ios',
            profile: false,
            outDir: path.join(tmpRoot, 'loopback-out-3'),
          });
        } catch (err) {
          authErr = err;
        }
        expect(authErr).toBeInstanceOf(RemoteMacClientError);
        expect((authErr as RemoteMacClientError).code).toBe('AUTH_FAILED');
        expect((authErr as RemoteMacClientError).message).not.toContain(badToken);
      } finally {
        server.stop(true);
      }
    });
  });

  describe('R1 security & resilience regressions', () => {
    test('toRemoteWorkspaceSubpath handles ..foo inside workspace without misclassifying as traversal', () => {
      const dotdotDir = path.join(projectDir, '..foo');
      mkdirSync(dotdotDir, { recursive: true });
      const fileInDotDot = path.join(dotdotDir, 'session.oprec');
      writeFileSync(fileInDotDot, '{}', 'utf8');

      expect(toRemoteWorkspaceSubpath(projectDir, fileInDotDot)).toBe('..foo/session.oprec');
      expect(toRemoteWorkspaceSubpath(projectDir, '..foo')).toBe('..foo');
      expect(toRemoteWorkspaceSubpath(projectDir, '../outside.oprec')).toBe('../outside.oprec');
    });

    test('downloadArtifacts refuses to overwrite pre-existing leaf symlink in outDir', async () => {
      const outsideTarget = path.join(tmpRoot, 'outside-victim.png');
      writeFileSync(outsideTarget, 'ORIGINAL_CONTENT', 'utf8');
      mkdirSync(outDir, { recursive: true });
      symlinkSync(outsideTarget, path.join(outDir, 'screenshot.png'));

      const report = makeSampleReport({
        artifacts: { 'screenshot.png': '/srv/screenshot.png' },
      });

      const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input));
        const method = init?.method ?? 'GET';
        if (method === 'HEAD') return new Response(null, { status: 200 });
        if (method === 'POST') {
          return new Response(
            JSON.stringify({ jobId: 'job-sym-art-1', status: 'running', cacheHit: true }),
            { status: 202 },
          );
        }
        if (method === 'GET' && url.pathname === '/v1/jobs/job-sym-art-1/stream') {
          const line = JSON.stringify({
            type: 'complete',
            message: 'Done',
            timestampMs: Date.now(),
            report,
          } satisfies NativeVerifyProgressEvent);
          return new Response(makeChunkedStream([`${line}\n`]), { status: 200 });
        }
        if (method === 'GET' && url.pathname === '/v1/jobs/job-sym-art-1/artifacts/screenshot.png') {
          return new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 });
        }
        throw new Error(`Unexpected request: ${method} ${url.pathname}`);
      }) as typeof fetch;

      const client = new RemoteMacVerifyBackend({
        remoteUrl: 'http://127.0.0.1:4789',
        token: TEST_TOKEN,
        fetchImpl: mockFetch,
        registerSigint: false,
      });

      let caught: unknown;
      try {
        await client.verify({ projectDir, platform: 'ios', profile: false, outDir });
      } catch (err) {
        caught = err;
      }

      expect(caught).toBeInstanceOf(RemoteMacClientError);
      expect((caught as RemoteMacClientError).code).toBe('ARTIFACT_SECURITY');
      expect(readFileSync(outsideTarget, 'utf8')).toBe('ORIGINAL_CONTENT');
    });

    test('falls back once to multipart upload on TOCTOU cache eviction (HEAD 200 -> POST /v1/jobs 404)', async () => {
      const postModes: string[] = [];
      const report = makeSampleReport({ artifacts: {} });

      const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input));
        const method = init?.method ?? 'GET';

        if (method === 'HEAD' && url.pathname.startsWith('/v1/cache/')) {
          return new Response(null, { status: 200 });
        }
        if (method === 'POST' && url.pathname === '/v1/jobs') {
          if (init?.body instanceof FormData) {
            postModes.push('multipart');
            return new Response(
              JSON.stringify({ jobId: 'job-toctou-1', status: 'running', cacheHit: false }),
              { status: 202 },
            );
          }
          postModes.push('json');
          return new Response(
            JSON.stringify({ error: 'Workspace cache miss', code: 'CACHE_MISS' }),
            { status: 404 },
          );
        }
        if (method === 'GET' && url.pathname === '/v1/jobs/job-toctou-1/stream') {
          const line = JSON.stringify({
            type: 'complete',
            message: 'Done',
            timestampMs: Date.now(),
            report,
          } satisfies NativeVerifyProgressEvent);
          return new Response(makeChunkedStream([`${line}\n`]), { status: 200 });
        }
        throw new Error(`Unexpected request: ${method} ${url.pathname}`);
      }) as typeof fetch;

      const client = new RemoteMacVerifyBackend({
        remoteUrl: 'http://127.0.0.1:4789',
        token: TEST_TOKEN,
        fetchImpl: mockFetch,
        registerSigint: false,
      });

      const res = await client.verify({ projectDir, platform: 'ios', profile: false, outDir });
      expect(res.passed).toBe(true);
      expect(postModes).toEqual(['json', 'multipart']);
    });
  });
});
