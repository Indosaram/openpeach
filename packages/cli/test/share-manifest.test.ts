import { afterAll, afterEach, describe, expect, setSystemTime, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  parsePreviewManifest,
  PREVIEW_MANIFEST_FILENAME,
  PREVIEW_MANIFEST_VERSION,
  type PreviewManifestEntry,
  type PreviewManifestV1,
} from '../../core/src/index.ts';
import {
  MANIFEST_UPDATE_MAX_ATTEMPTS,
  parseShareArgs,
  prepareShareBuild,
  runShareUpload,
  SHARE_USAGE,
  ShareCommandError,
  startPreviewServer,
  updateRemotePreviewManifest,
} from '../src/commands/share.ts';
import { NO_CACHE_CONTROL, S3UploadError } from '../src/storage/s3-adapter.ts';

const tempDirs: string[] = [];
const activeServers: Array<{ stop: () => void }> = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function createPrebuiltPreviewDir(previewId = 'pr-102'): string {
  const dir = makeTempDir(`openpeach-share-manifest-${previewId}-`);
  fs.writeFileSync(
    path.join(dir, 'index.html'),
    '<!doctype html><html><body><script>window.__OPENPEACH_STATIC_CONFIG__={};</script></body></html>',
    'utf8',
  );
  fs.writeFileSync(
    path.join(dir, 'manifest.json'),
    JSON.stringify(
      {
        version: 1,
        mode: 'static',
        platform: 'rn',
        framework: 'expo',
        bundleBytes: 128,
        browserRuntimeBytes: 64,
        appName: 'my-mobile-app',
        previewId,
        baseUrl: './',
        device: 'iphone-17-pro',
        builtAt: '2026-12-19T00:00:00.000Z',
        entryHtml: 'index.html',
        manifestUrl: 'manifest.json',
        compositorWorkerUrl: 'compositor-worker.deadbeef.js',
        browserRuntimeUrl: 'assets/browser-runtime.deadbeef.js',
        assets: {
          engineWasmUrl: 'assets/openpeach_engine.deadbeef.wasm',
          canvaskitJsUrl: 'canvaskit/canvaskit.deadbeef.js',
          canvaskitWasmUrl: 'canvaskit/canvaskit.deadbeef.wasm',
          fonts: [],
        },
        files: [],
      },
      null,
      2,
    ),
    'utf8',
  );
  return dir;
}

afterAll(() => {
  for (const s of activeServers) {
    try {
      s.stop();
    } catch {
      // ignore cleanup errors
    }
  }
  for (const dir of tempDirs) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('openpeach share — manifest flag parsing & usage', () => {
  test('parses --update-manifest and metadata flags cleanly', () => {
    const parsed = parseShareArgs([
      './dist-openpeach',
      '--upload',
      'r2',
      '--bucket',
      'my-previews',
      '--update-manifest',
      '--manifest-key',
      'custom/previews.json',
      '--project=demo-app',
      '--branch',
      'feat/login',
      '--commit=abc1234',
      '--pr',
      '42',
      '--pixel-diff=0.35',
    ]);

    expect(parsed.updateManifest).toBe(true);
    expect(parsed.manifestKey).toBe('custom/previews.json');
    expect(parsed.project).toBe('demo-app');
    expect(parsed.branch).toBe('feat/login');
    expect(parsed.commit).toBe('abc1234');
    expect(parsed.pr).toBe(42);
    expect(parsed.pixelDiff).toBe(0.35);
    expect(SHARE_USAGE).toContain('--update-manifest');
    expect(SHARE_USAGE).toContain('--manifest-key');
    expect(SHARE_USAGE).toContain('--project');
    expect(SHARE_USAGE).toContain('--branch');
    expect(SHARE_USAGE).toContain('--commit');
    expect(SHARE_USAGE).toContain('--pr');
    expect(SHARE_USAGE).toContain('--pixel-diff');
  });

  test('rejects invalid --pr and --pixel-diff values', () => {
    expect(() =>
      parseShareArgs(['./dist', '--serve', '--pr', 'not-a-number']),
    ).toThrow(ShareCommandError);
    expect(() =>
      parseShareArgs(['./dist', '--serve', '--pr', '12.5']),
    ).toThrow(ShareCommandError);
    expect(() =>
      parseShareArgs(['./dist', '--serve', '--pixel-diff', 'NaN']),
    ).toThrow(ShareCommandError);
  });
});

describe('openpeach share --upload --update-manifest — ETag optimistic concurrency', () => {
  const dummyCreds = {
    accessKeyId: 'TESTKEYID1234567890',
    secretAccessKey: 'test-secret-access-key-0123456789abcdef',
  };

  test('retries on HTTP 412 (attempt 1 -> 412, attempt 2 -> 200) and preserves both PRs with Cache-Control: no-cache', async () => {
    const existingPr101: PreviewManifestEntry = {
      previewId: 'pr-101',
      project: 'demo-app',
      branch: 'feat/pr-101',
      commitSha: '1111111',
      prNumber: 101,
      url: 'https://previews.example.com/previews/pr-101/index.html',
      framework: 'expo',
      device: 'iphone-17-pro',
      updatedAt: '2026-12-19T00:05:00.000Z',
    };

    const existingPr100: PreviewManifestEntry = {
      previewId: 'pr-100',
      project: 'demo-app',
      branch: 'feat/pr-100',
      commitSha: '0000000',
      prNumber: 100,
      url: 'https://previews.example.com/previews/pr-100/index.html',
      framework: 'expo',
      device: 'iphone-17-pro',
      updatedAt: '2026-12-19T00:01:00.000Z',
    };

    // Simulate remote state: initially only PR 100 ("etag-v1").
    // While our attempt 1 is in flight, a concurrent writer updates it to PR 100 + PR 101 ("etag-v2").
    let remoteManifest: PreviewManifestV1 = {
      version: PREVIEW_MANIFEST_VERSION,
      updatedAt: existingPr100.updatedAt,
      previews: [existingPr100],
    };
    let remoteEtag = '"etag-v1"';
    let manifestPutCount = 0;
    const capturedManifestPuts: Array<{
      ifMatch: string | null;
      ifNoneMatch: string | null;
      cacheControl: string | null;
      contentType: string | null;
      body: string;
    }> = [];

    const mockFetch: typeof fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
      const method = init?.method ?? 'GET';
      const headers = new Headers(init?.headers);

      if (url.pathname.endsWith(`/${PREVIEW_MANIFEST_FILENAME}`)) {
        if (method === 'GET') {
          return new Response(JSON.stringify(remoteManifest), {
            status: 200,
            headers: {
              'Content-Type': 'application/json; charset=utf-8',
              ETag: remoteEtag,
            },
          });
        }

        if (method === 'PUT') {
          manifestPutCount++;
          const bodyText =
            typeof init?.body === 'string'
              ? init.body
              : new TextDecoder().decode(init?.body as Uint8Array);
          capturedManifestPuts.push({
            ifMatch: headers.get('if-match'),
            ifNoneMatch: headers.get('if-none-match'),
            cacheControl: headers.get('cache-control'),
            contentType: headers.get('content-type'),
            body: bodyText,
          });

          if (manifestPutCount === 1) {
            // Concurrent writer lands PR 101 before our first PUT
            remoteManifest = {
              version: PREVIEW_MANIFEST_VERSION,
              updatedAt: existingPr101.updatedAt,
              previews: [existingPr101, existingPr100],
            };
            remoteEtag = '"etag-v2"';
            return new Response('PreconditionFailed', { status: 412, statusText: 'Precondition Failed' });
          }

          if (headers.get('if-match') !== remoteEtag) {
            return new Response('PreconditionFailed', { status: 412, statusText: 'Precondition Failed' });
          }

          remoteManifest = JSON.parse(bodyText) as PreviewManifestV1;
          remoteEtag = '"etag-v3"';
          return new Response(null, { status: 200, headers: { ETag: remoteEtag } });
        }
      }

      // All preview asset PUTs succeed
      if (method === 'PUT') {
        return new Response(null, { status: 200, headers: { ETag: '"asset-etag"' } });
      }
      return new Response('Not Found', { status: 404 });
    }) as typeof fetch;

    const previewDir = createPrebuiltPreviewDir('pr-102');
    const parsed = parseShareArgs([
      previewDir,
      '--upload',
      'r2',
      '--bucket',
      'openpeach-previews',
      '--endpoint',
      'https://mock-r2.local',
      '--public-url',
      'https://previews.example.com',
      '--preview-id',
      'pr-102',
      '--update-manifest',
      '--project',
      'demo-app',
      '--branch',
      'feat/pr-102',
      '--commit',
      '2222222',
      '--pr',
      '102',
      '--pixel-diff',
      '0.12',
    ]);
    const prepared = await prepareShareBuild({
      targetDir: parsed.targetDir,
      mode: 'upload',
      previewId: parsed.previewId,
    });

    const result = await runShareUpload(parsed, prepared, {
      ...dummyCreds,
      fetchImpl: mockFetch,
      now: new Date('2026-12-19T00:10:00.000Z'),
    });

    expect(result.manifestUpdate).toBeDefined();
    expect(result.manifestUpdate!.attempts).toBe(2);
    expect(result.manifestUpdate!.etag).toBe('"etag-v3"');
    expect(capturedManifestPuts).toHaveLength(2);
    expect(capturedManifestPuts[0]!.ifMatch).toBe('"etag-v1"');
    expect(capturedManifestPuts[1]!.ifMatch).toBe('"etag-v2"');
    expect(capturedManifestPuts[1]!.cacheControl).toBe(NO_CACHE_CONTROL);
    expect(capturedManifestPuts[1]!.contentType).toBe('application/json; charset=utf-8');

    const finalManifest = parsePreviewManifest(JSON.parse(capturedManifestPuts[1]!.body));
    const ids = finalManifest.previews.map((p) => p.previewId);
    expect(ids).toEqual(['pr-102', 'pr-101', 'pr-100']);
    expect(finalManifest.previews[0]!.prNumber).toBe(102);
    expect(finalManifest.previews[0]!.pixelDiffPct).toBe(0.12);
    expect(finalManifest.previews[0]!.commitSha).toBe('2222222');
  });

  test('creates previews.json with If-None-Match: * when remote returns 404', async () => {
    let seenIfNoneMatch: string | null = null;
    let seenIfMatch: string | null = null;
    let seenCacheControl: string | null = null;

    const mockFetch: typeof fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      const headers = new Headers(init?.headers);
      if (method === 'GET') {
        return new Response('NoSuchKey', { status: 404, statusText: 'Not Found' });
      }
      seenIfNoneMatch = headers.get('if-none-match');
      seenIfMatch = headers.get('if-match');
      seenCacheControl = headers.get('cache-control');
      return new Response(null, { status: 200, headers: { ETag: '"created-v1"' } });
    }) as typeof fetch;

    const res = await updateRemotePreviewManifest({
      bucket: 'openpeach-previews',
      endpoint: 'https://mock-r2.local',
      entry: {
        previewId: 'pr-1',
        project: 'demo-app',
        branch: 'main',
        url: 'https://previews.example.com/previews/pr-1/index.html',
        framework: 'react-native',
        device: 'iphone-17-pro',
        updatedAt: '2026-12-19T00:00:00.000Z',
      },
      ...dummyCreds,
      fetchImpl: mockFetch,
    });

    expect(res.attempts).toBe(1);
    expect(res.key).toBe(PREVIEW_MANIFEST_FILENAME);
    expect(seenIfNoneMatch).toBe('*' as unknown as null);
    expect(seenIfMatch).toBeNull();
    expect(seenCacheControl).toBe(NO_CACHE_CONTROL as unknown as null);
  });

  test('throws S3UploadError (412) after 3 consecutive precondition failures', async () => {
    let putAttempts = 0;
    const mockFetch: typeof fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      if (method === 'GET') {
        return new Response('NoSuchKey', { status: 404 });
      }
      putAttempts++;
      return new Response('PreconditionFailed', { status: 412, statusText: 'Precondition Failed' });
    }) as typeof fetch;

    let caught: unknown;
    try {
      await updateRemotePreviewManifest({
        bucket: 'openpeach-previews',
        endpoint: 'https://mock-r2.local',
        entry: {
          previewId: 'pr-conflict',
          project: 'demo-app',
          branch: 'feat/conflict',
          url: 'https://previews.example.com/previews/pr-conflict/index.html',
          framework: 'react-native',
          device: 'iphone-17-pro',
          updatedAt: '2026-12-19T00:00:00.000Z',
        },
        ...dummyCreds,
        fetchImpl: mockFetch,
      });
    } catch (err) {
      caught = err;
    }

    expect(putAttempts).toBe(MANIFEST_UPDATE_MAX_ATTEMPTS);
    expect(caught).toBeInstanceOf(S3UploadError);
    expect((caught as S3UploadError).statusCode).toBe(412);
  });

  test('throws actionable ShareCommandError on corrupted remote previews.json', async () => {
    const corruptedJsonFetch = (async () => {
      return new Response('{ not-valid-json', {
        status: 200,
        headers: { 'Content-Type': 'application/json', ETag: '"bad-1"' },
      });
    }) as unknown as typeof fetch;

    await expect(
      updateRemotePreviewManifest({
        bucket: 'openpeach-previews',
        endpoint: 'https://mock-r2.local',
        entry: {
          previewId: 'pr-1',
          project: 'demo-app',
          branch: 'main',
          url: 'https://previews.example.com/previews/pr-1/index.html',
          framework: 'react-native',
          device: 'iphone-17-pro',
          updatedAt: '2026-12-19T00:00:00.000Z',
        },
        ...dummyCreds,
        fetchImpl: corruptedJsonFetch,
      }),
    ).rejects.toThrow(ShareCommandError);

    const invalidSchemaFetch = (async () => {
      return new Response(JSON.stringify({ version: 999, previews: 'nope' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json', ETag: '"bad-2"' },
      });
    }) as unknown as typeof fetch;

    await expect(
      updateRemotePreviewManifest({
        bucket: 'openpeach-previews',
        endpoint: 'https://mock-r2.local',
        entry: {
          previewId: 'pr-1',
          project: 'demo-app',
          branch: 'main',
          url: 'https://previews.example.com/previews/pr-1/index.html',
          framework: 'react-native',
          device: 'iphone-17-pro',
          updatedAt: '2026-12-19T00:00:00.000Z',
        },
        ...dummyCreds,
        fetchImpl: invalidSchemaFetch,
      }),
    ).rejects.toThrow(/Repair or delete/);
  });

  test('respects --dry-run without making network requests or requiring credentials', async () => {
    let fetchCalled = false;
    const mockFetch = (async () => {
      fetchCalled = true;
      return new Response('should not be called', { status: 500 });
    }) as unknown as typeof fetch;

    const previewDir = createPrebuiltPreviewDir('pr-dry');
    const parsed = parseShareArgs([
      previewDir,
      '--upload',
      'r2',
      '--bucket',
      'openpeach-previews',
      '--endpoint',
      'https://mock-r2.local',
      '--public-url',
      'https://previews.example.com',
      '--update-manifest',
      '--project',
      'dry-app',
      '--branch',
      'feat/dry',
      '--dry-run',
    ]);
    const prepared = await prepareShareBuild({
      targetDir: parsed.targetDir,
      mode: 'upload',
      previewId: parsed.previewId,
    });

    const result = await runShareUpload(parsed, prepared, {
      env: {},
      fetchImpl: mockFetch,
    });

    expect(fetchCalled).toBe(false);
    expect(result.dryRun).toBe(true);
    expect(result.manifestUpdate).toBeDefined();
    expect(result.manifestUpdate!.dryRun).toBe(true);
    expect(result.manifestUpdate!.manifest.previews[0]!.project).toBe('dry-app');
  });
});

describe('openpeach share --serve --update-manifest', () => {
  test('serves /previews.json with Cache-Control: no-cache and valid PreviewManifestV1', async () => {
    const previewDir = createPrebuiltPreviewDir('local-serve-manifest');
    const running = startPreviewServer({
      outDir: previewDir,
      previewId: 'local-serve-manifest',
      port: 0,
      host: '127.0.0.1',
      updateManifest: true,
      project: 'local-demo',
      branch: 'feat/serve-manifest',
      commit: 'deadbeef',
      pr: 77,
      pixelDiff: 0.04,
    });
    activeServers.push(running);

    expect(running.manifestUrl).toBe(`http://127.0.0.1:${running.port}/previews.json`);

    const res = await fetch(running.manifestUrl!);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/json; charset=utf-8');
    expect(res.headers.get('cache-control')).toBe(NO_CACHE_CONTROL);
    expect(res.headers.get('access-control-allow-origin')).toBe('*');
    expect(res.headers.get('cross-origin-resource-policy')).toBe('cross-origin');

    const parsed = parsePreviewManifest(await res.json());
    expect(parsed.version).toBe(PREVIEW_MANIFEST_VERSION);
    expect(parsed.previews).toHaveLength(1);
    expect(parsed.previews[0]!.previewId).toBe('local-serve-manifest');
    expect(parsed.previews[0]!.project).toBe('local-demo');
    expect(parsed.previews[0]!.branch).toBe('feat/serve-manifest');
    expect(parsed.previews[0]!.commitSha).toBe('deadbeef');
    expect(parsed.previews[0]!.prNumber).toBe(77);
    expect(parsed.previews[0]!.pixelDiffPct).toBe(0.04);
    expect(parsed.previews[0]!.url).toBe('/previews/local-serve-manifest/');

    // HEAD also works with CORS headers
    const headRes = await fetch(running.manifestUrl!, { method: 'HEAD' });
    expect(headRes.status).toBe(200);
    expect(headRes.headers.get('cache-control')).toBe(NO_CACHE_CONTROL);
    expect(headRes.headers.get('access-control-allow-origin')).toBe('*');
    expect(await headRes.text()).toBe('');

    // OPTIONS preflight (including Private Network Access) works for cross-origin Studio consoles
    const optRes = await fetch(running.manifestUrl!, {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://studio.openpeach.dev',
        'Access-Control-Request-Method': 'GET',
        'Access-Control-Request-Private-Network': 'true',
      },
    });
    expect(optRes.status).toBe(204);
    expect(optRes.headers.get('access-control-allow-origin')).toBe('*');
    expect(optRes.headers.get('access-control-allow-methods')).toContain('GET');
    expect(optRes.headers.get('access-control-allow-private-network')).toBe('true');
    expect(optRes.headers.get('vary')).toBe('Access-Control-Request-Private-Network');
    expect(optRes.headers.get('cache-control')).toBe('no-store');

    running.stop();
  });
});

describe('openpeach share --upload --update-manifest — share ordering', () => {
  const dummyCreds = {
    accessKeyId: 'TESTKEYID1234567890',
    secretAccessKey: 'test-secret-access-key-0123456789abcdef',
  };

  afterEach(() => {
    setSystemTime();
  });

  test('a share that started earlier keeps the newer entry for the same previewId and sends no PUT', async () => {
    const newer: PreviewManifestEntry = {
      previewId: 'pr-7',
      project: 'demo-app',
      branch: 'feat/seven',
      commitSha: 'bbbbbbb',
      url: 'https://previews.example.com/previews/pr-7/index.html',
      framework: 'react-native',
      device: 'iphone-17-pro',
      updatedAt: '2026-12-19T00:05:00.000Z',
    };
    const older: PreviewManifestEntry = { ...newer, commitSha: 'aaaaaaa', updatedAt: '2026-12-19T00:01:00.000Z' };
    const storedBody = JSON.stringify({ version: PREVIEW_MANIFEST_VERSION, updatedAt: newer.updatedAt, previews: [newer] });
    let manifestPuts = 0;
    const mockFetch: typeof fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      if ((init?.method ?? 'GET') === 'GET') {
        return new Response(storedBody, { status: 200, headers: { ETag: '"v1"' } });
      }
      manifestPuts++;
      return new Response(null, { status: 200, headers: { ETag: '"v2"' } });
    }) as typeof fetch;

    const res = await updateRemotePreviewManifest({
      bucket: 'openpeach-previews',
      endpoint: 'https://mock-r2.local',
      entry: older,
      ...dummyCreds,
      fetchImpl: mockFetch,
    });

    expect(manifestPuts).toBe(0);
    expect(res.supersededBy?.commitSha).toBe('bbbbbbb');
    expect(res.manifest.previews.map((p) => p.commitSha)).toEqual(['bbbbbbb']);
  });

  test('stamps the manifest entry with the time the share started, not when its upload finished', async () => {
    const startedAt = new Date('2026-12-19T00:01:00.000Z');
    const uploadFinishedAt = new Date('2026-12-19T00:09:00.000Z');
    let manifestBody = '';
    const mockFetch: typeof fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
      const method = init?.method ?? 'GET';
      if (!url.pathname.endsWith(`/${PREVIEW_MANIFEST_FILENAME}`)) {
        setSystemTime(uploadFinishedAt);
        return new Response(null, { status: 200, headers: { ETag: '"asset-etag"' } });
      }
      if (method === 'GET') {
        return new Response('NoSuchKey', { status: 404 });
      }
      const raw = init?.body;
      manifestBody = typeof raw === 'string' ? raw : raw instanceof Uint8Array ? new TextDecoder().decode(raw) : '';
      return new Response(null, { status: 200, headers: { ETag: '"v1"' } });
    }) as typeof fetch;

    const previewDir = createPrebuiltPreviewDir('pr-7');
    const parsed = parseShareArgs([
      previewDir,
      '--upload',
      'r2',
      '--bucket',
      'openpeach-previews',
      '--endpoint',
      'https://mock-r2.local',
      '--public-url',
      'https://previews.example.com',
      '--preview-id',
      'pr-7',
      '--update-manifest',
    ]);
    const prepared = await prepareShareBuild({ targetDir: parsed.targetDir, mode: 'upload', previewId: parsed.previewId });

    setSystemTime(startedAt);
    await runShareUpload(parsed, prepared, { ...dummyCreds, fetchImpl: mockFetch });

    const manifest = parsePreviewManifest(JSON.parse(manifestBody));
    expect(manifest.previews.map((p) => p.updatedAt)).toEqual([startedAt.toISOString()]);
  });
});
