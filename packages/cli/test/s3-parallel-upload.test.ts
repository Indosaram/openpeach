import { afterEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  DEFAULT_S3_UPLOAD_CONCURRENCY,
  S3UploadError,
  deriveAwsV4SigningKey,
  sha256Hex,
  signAwsV4Request,
  uploadDirectoryToS3,
  type S3FetchLike,
} from '../src/storage/s3-adapter.ts';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore cleanup error
    }
  }
});

const TEST_CREDS = {
  accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
  secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYOPENPEACHSECRET',
  sessionToken: 'FwoGZXIvYXdzEBYaDExampleSessionToken12345',
  region: 'us-east-1',
};

const FIXED_NOW = new Date('2026-04-15T12:34:56.000Z');

function createFixtureDir(assetCount: number, bytesPerAsset = 1024): string {
  const dir = makeTempDir('openpeach-s3-parallel-');
  const assetsDir = path.join(dir, 'assets');
  fs.mkdirSync(assetsDir, { recursive: true });

  for (let i = 0; i < assetCount; i++) {
    const name = `chunk-${String(i).padStart(3, '0')}.a1b2c3d4.js`;
    const payload = `// asset ${i}\n` + 'x'.repeat(Math.max(0, bytesPerAsset - 16));
    fs.writeFileSync(path.join(assetsDir, name), payload, 'utf8');
  }

  fs.writeFileSync(
    path.join(dir, 'manifest.json'),
    JSON.stringify({ version: 1, assets: assetCount }),
    'utf8'
  );
  fs.writeFileSync(
    path.join(dir, 'index.html'),
    '<!doctype html><html><body>preview</body></html>',
    'utf8'
  );

  return dir;
}

function keyFromUrl(input: string | URL | Request): string {
  const url = new URL(String(input));
  return url.pathname.replace(/^\/+/, '');
}

describe('s3-adapter bounded parallel Phase-0 upload, publish barrier, & SigV4 optimizations', () => {
  test('enforces strict atomic publish barrier (Phase 0 -> manifest.json -> index.html) under jittery latencies', async () => {
    const dir = createFixtureDir(24, 512);

    const events: Array<{ type: 'start' | 'end'; key: string }> = [];
    let inFlight = 0;
    let maxInFlight = 0;

    const fetchImpl: S3FetchLike = async (input) => {
      const key = keyFromUrl(input);
      events.push({ type: 'start', key });
      inFlight++;
      if (inFlight > maxInFlight) maxInFlight = inFlight;

      // Deliberately make an early asset the slowest to catch any barrier violation
      let delayMs = 5 + ((key.charCodeAt(key.length - 4) * 7) % 35);
      if (key.endsWith('chunk-000.a1b2c3d4.js')) {
        delayMs = 80;
      } else if (key.endsWith('/manifest.json')) {
        delayMs = 25;
      } else if (key.endsWith('/index.html')) {
        delayMs = 10;
      }

      await Bun.sleep(delayMs);
      inFlight--;
      events.push({ type: 'end', key });
      return new Response(null, { status: 200, headers: { etag: '"ok"' } });
    };

    const result = await uploadDirectoryToS3({
      sourceDir: dir,
      bucket: 'test-bucket',
      prefix: 'previews/barrier',
      endpoint: 'https://s3.example.test',
      concurrency: 8,
      now: FIXED_NOW,
      fetchImpl,
      ...TEST_CREDS,
    });

    expect(result.uploaded).toHaveLength(26);
    expect(maxInFlight).toBeGreaterThan(1);
    expect(maxInFlight).toBeLessThanOrEqual(8);

    // Verify deterministic result ordering: Phase 0 sorted -> manifest.json -> index.html
    const relPaths = result.uploaded.map((u) => u.relativePath);
    expect(relPaths[24]).toBe('manifest.json');
    expect(relPaths[25]).toBe('index.html');
    const phase0Paths = relPaths.slice(0, 24);
    expect(phase0Paths).toEqual([...phase0Paths].sort((a, b) => a.localeCompare(b)));

    // Verify ALL Phase 0 assets finished BEFORE manifest.json started
    const manifestStartIdx = events.findIndex(
      (e) => e.type === 'start' && e.key.endsWith('/manifest.json')
    );
    const manifestEndIdx = events.findIndex(
      (e) => e.type === 'end' && e.key.endsWith('/manifest.json')
    );
    const indexStartIdx = events.findIndex(
      (e) => e.type === 'start' && e.key.endsWith('/index.html')
    );

    expect(manifestStartIdx).toBeGreaterThan(0);
    expect(manifestEndIdx).toBeGreaterThan(manifestStartIdx);
    expect(indexStartIdx).toBeGreaterThan(manifestEndIdx);

    for (let i = 0; i < 24; i++) {
      const assetSuffix = `chunk-${String(i).padStart(3, '0')}.a1b2c3d4.js`;
      const assetEndIdx = events.findIndex((e) => e.type === 'end' && e.key.endsWith(assetSuffix));
      expect(assetEndIdx).toBeGreaterThan(-1);
      expect(assetEndIdx).toBeLessThan(manifestStartIdx);
    }
  });

  test('SigV4 cached signingKey + precomputed payloadHash matches uncached signing bit-for-bit', async () => {
    // Also test a non-zero byteOffset Uint8Array view to confirm zero-copy sha256Hex slices accurately
    const backing = new Uint8Array(64);
    for (let i = 0; i < backing.length; i++) backing[i] = i;
    const slicedBody = backing.subarray(12, 44);
    const copiedBody = new Uint8Array(slicedBody);

    const slicedHash = await sha256Hex(slicedBody);
    const copiedHash = await sha256Hex(copiedBody);
    expect(slicedHash).toBe(copiedHash);

    const signingKey = await deriveAwsV4SigningKey(
      TEST_CREDS.secretAccessKey,
      '20260415',
      TEST_CREDS.region,
      's3'
    );

    const common = {
      method: 'PUT' as const,
      url: 'https://test-bucket.s3.us-east-1.amazonaws.com/previews/p1/assets/chunk.js',
      region: TEST_CREDS.region,
      service: 's3',
      accessKeyId: TEST_CREDS.accessKeyId,
      secretAccessKey: TEST_CREDS.secretAccessKey,
      sessionToken: TEST_CREDS.sessionToken,
      headers: {
        'Content-Type': 'application/javascript; charset=utf-8',
        'Cache-Control': 'public, max-age=31536000, immutable',
      },
      now: FIXED_NOW,
    };

    const uncached = await signAwsV4Request({
      ...common,
      body: copiedBody,
    });
    const cached = await signAwsV4Request({
      ...common,
      payloadHash: slicedHash,
      signingKey,
    });

    expect(cached).toEqual(uncached);

    // Also verify empty payload parity without sessionToken
    const emptyHash = await sha256Hex(new Uint8Array(0));
    const uncachedEmpty = await signAwsV4Request({
      method: 'GET',
      url: 'https://test-bucket.s3.us-east-1.amazonaws.com/previews.json',
      region: TEST_CREDS.region,
      accessKeyId: TEST_CREDS.accessKeyId,
      secretAccessKey: TEST_CREDS.secretAccessKey,
      now: FIXED_NOW,
    });
    const cachedEmpty = await signAwsV4Request({
      method: 'GET',
      url: 'https://test-bucket.s3.us-east-1.amazonaws.com/previews.json',
      region: TEST_CREDS.region,
      accessKeyId: TEST_CREDS.accessKeyId,
      secretAccessKey: TEST_CREDS.secretAccessKey,
      payloadHash: emptyHash,
      signingKey,
      now: FIXED_NOW,
    });

    expect(cachedEmpty).toEqual(uncachedEmpty);
  });

  test('uploads 100 files at simulated 250 ms slow network with bounded parallelism', async () => {
    const dir = createFixtureDir(98, 2048); // 98 assets + manifest.json + index.html = 100 files

    let inFlight = 0;
    let maxInFlight = 0;
    let completedPhase0 = 0;
    let manifestStartedAfterAllPhase0 = false;

    const fetchImpl: S3FetchLike = async (input) => {
      const key = keyFromUrl(input);
      if (key.endsWith('/manifest.json')) {
        manifestStartedAfterAllPhase0 = completedPhase0 === 98;
      }
      inFlight++;
      if (inFlight > maxInFlight) maxInFlight = inFlight;
      await Bun.sleep(250);
      inFlight--;
      if (!key.endsWith('/manifest.json') && !key.endsWith('/index.html')) {
        completedPhase0++;
      }
      return new Response(null, { status: 200, headers: { etag: '"slow-ok"' } });
    };

    const t0 = performance.now();
    const result = await uploadDirectoryToS3({
      sourceDir: dir,
      bucket: 'slow-bucket',
      prefix: 'previews/slow-100',
      endpoint: 'https://s3.example.test',
      now: FIXED_NOW,
      fetchImpl,
      ...TEST_CREDS,
    });
    const elapsedMs = performance.now() - t0;

    expect(result.uploaded).toHaveLength(100);
    expect(manifestStartedAfterAllPhase0).toBe(true);
    expect(maxInFlight).toBeLessThanOrEqual(DEFAULT_S3_UPLOAD_CONCURRENCY);
    expect(maxInFlight).toBeGreaterThanOrEqual(8);
    // 100 files * 250ms sequential = 25,000ms; at c=16 (~7 waves + 2 sequential) it should finish in ~2.3s
    expect(elapsedMs).toBeLessThan(6000);
  });

  test('retries and recovers from transient 503, 429, and dropped-connection network errors', async () => {
    const dir = createFixtureDir(10, 256);
    const attemptsByKey = new Map<string, number>();

    const fetchImpl: S3FetchLike = async (input) => {
      const key = keyFromUrl(input);
      const attempt = (attemptsByKey.get(key) ?? 0) + 1;
      attemptsByKey.set(key, attempt);

      if (key.endsWith('chunk-001.a1b2c3d4.js') && attempt <= 2) {
        return new Response('Service Unavailable', { status: 503, statusText: 'Service Unavailable' });
      }
      if (key.endsWith('chunk-002.a1b2c3d4.js') && attempt === 1) {
        return new Response('SlowDown', {
          status: 429,
          statusText: 'Too Many Requests',
          headers: { 'Retry-After': '0' },
        });
      }
      if (key.endsWith('chunk-003.a1b2c3d4.js') && attempt <= 2) {
        throw new Error('ECONNRESET: connection dropped by peer');
      }
      if (key.endsWith('/manifest.json') && attempt === 1) {
        return new Response('Service Unavailable', { status: 503, statusText: 'Service Unavailable' });
      }
      if (key.endsWith('/index.html') && attempt === 1) {
        throw new Error('socket closed unexpectedly');
      }

      return new Response(null, { status: 200, headers: { etag: `"attempt-${attempt}"` } });
    };

    const result = await uploadDirectoryToS3({
      sourceDir: dir,
      bucket: 'retry-bucket',
      prefix: 'previews/retry',
      endpoint: 'https://s3.example.test',
      concurrency: 4,
      maxRetries: 3,
      retryBaseDelayMs: 5,
      now: FIXED_NOW,
      fetchImpl,
      ...TEST_CREDS,
    });

    expect(result.uploaded).toHaveLength(12);
    expect(attemptsByKey.get('retry-bucket/previews/retry/assets/chunk-001.a1b2c3d4.js')).toBe(3);
    expect(attemptsByKey.get('retry-bucket/previews/retry/assets/chunk-002.a1b2c3d4.js')).toBe(2);
    expect(attemptsByKey.get('retry-bucket/previews/retry/assets/chunk-003.a1b2c3d4.js')).toBe(3);
    expect(attemptsByKey.get('retry-bucket/previews/retry/manifest.json')).toBe(2);
    expect(attemptsByKey.get('retry-bucket/previews/retry/index.html')).toBe(2);
  });

  test('aborts remaining workers cleanly on fatal HTTP 403 mid-batch with zero unhandled rejections', async () => {
    const dir = createFixtureDir(40, 256);
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);

    const startedKeys: string[] = [];
    let callCount = 0;

    const fetchImpl: S3FetchLike = async (input, init) => {
      const key = keyFromUrl(input);
      startedKeys.push(key);
      const myCall = ++callCount;

      if (myCall === 5) {
        return new Response(
          `<Error><Code>AccessDenied</Code><Message>Denied for ${TEST_CREDS.secretAccessKey}</Message></Error>`,
          { status: 403, statusText: 'Forbidden' }
        );
      }

      // Simulate in-flight work that respects abort signal or finishes shortly
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(resolve, 30);
        init?.signal?.addEventListener(
          'abort',
          () => {
            clearTimeout(timer);
            reject(new DOMException('Aborted', 'AbortError'));
          },
          { once: true }
        );
      });

      return new Response(null, { status: 200 });
    };

    let caught: unknown;
    try {
      await uploadDirectoryToS3({
        sourceDir: dir,
        bucket: 'fatal-bucket',
        prefix: 'previews/fatal',
        endpoint: 'https://s3.example.test',
        concurrency: 6,
        retryBaseDelayMs: 5,
        now: FIXED_NOW,
        fetchImpl,
        ...TEST_CREDS,
      });
    } catch (err) {
      caught = err;
    }

    // Wait briefly for any stray background microtasks/timers to surface
    await Bun.sleep(60);
    process.off('unhandledRejection', onUnhandled);

    expect(caught).toBeInstanceOf(S3UploadError);
    const err = caught as S3UploadError;
    expect(err.statusCode).toBe(403);
    expect(err.message).toContain('HTTP 403');
    expect(err.message).toContain('[REDACTED]');
    expect(err.message).not.toContain(TEST_CREDS.secretAccessKey);

    // Remaining queued Phase-0 files were aborted and Phase 1 / Phase 2 never started
    expect(startedKeys.length).toBeLessThan(20);
    expect(startedKeys.some((k) => k.endsWith('/manifest.json'))).toBe(false);
    expect(startedKeys.some((k) => k.endsWith('/index.html'))).toBe(false);
    expect(unhandled).toHaveLength(0);
  });

  test('supports concurrency=1 backward compatibility and clamps out-of-range concurrency', async () => {
    const dir = createFixtureDir(8, 256);

    let inFlight = 0;
    let maxInFlight = 0;
    const order: string[] = [];

    const fetchImpl: S3FetchLike = async (input) => {
      const key = keyFromUrl(input);
      order.push(key);
      inFlight++;
      if (inFlight > maxInFlight) maxInFlight = inFlight;
      await Bun.sleep(5);
      inFlight--;
      return new Response(null, { status: 200 });
    };

    const result = await uploadDirectoryToS3({
      sourceDir: dir,
      bucket: 'seq-bucket',
      prefix: 'previews/seq',
      endpoint: 'https://s3.example.test',
      concurrency: 1,
      now: FIXED_NOW,
      fetchImpl,
      ...TEST_CREDS,
    });

    expect(maxInFlight).toBe(1);
    expect(result.uploaded).toHaveLength(10);
    expect(order[8]).toBe('seq-bucket/previews/seq/manifest.json');
    expect(order[9]).toBe('seq-bucket/previews/seq/index.html');

    // Also confirm concurrency=0 clamps to 1 without hanging
    maxInFlight = 0;
    const clampedResult = await uploadDirectoryToS3({
      sourceDir: dir,
      bucket: 'seq-bucket',
      prefix: 'previews/clamped',
      endpoint: 'https://s3.example.test',
      concurrency: 0,
      now: FIXED_NOW,
      fetchImpl,
      ...TEST_CREDS,
    });
    expect(maxInFlight).toBe(1);
    expect(clampedResult.uploaded).toHaveLength(10);
  });
});
