import { describe, expect, test } from 'bun:test';
import {
  parsePreviewManifest,
  PREVIEW_MANIFEST_FILENAME,
  PREVIEW_MANIFEST_VERSION,
  type PreviewManifestEntry,
} from '../../core/src/index.ts';
import { ShareCommandError, updateRemotePreviewManifest } from '../src/commands/share.ts';
import { S3UploadError } from '../src/storage/s3-adapter.ts';

const creds = {
  accessKeyId: 'TESTKEYID1234567890',
  secretAccessKey: 'test-secret-access-key-0123456789abcdef',
};

const entry: PreviewManifestEntry = {
  previewId: 'pr-7',
  project: 'demo-app',
  branch: 'feat/seven',
  url: 'https://previews.example.com/previews/pr-7/index.html',
  framework: 'react-native',
  device: 'iphone-17-pro',
  updatedAt: '2026-12-19T00:02:00.000Z',
};

interface StoredObject {
  body: string;
  etag: string;
}

// Single-key S3 stand-in that evaluates PutObject preconditions the way the
// S3 PutObject / conditional-writes docs specify (412 mismatch, 404 If-Match on
// a missing key, 409 ConditionalRequestConflict on a write that raced a delete).
function createConditionalStore(initial: StoredObject | null, options: { getReturnsEtag?: boolean } = {}) {
  const getReturnsEtag = options.getReturnsEtag ?? true;
  let object = initial;
  let version = 0;
  const putStatuses: number[] = [];
  let beforeNextPut: (() => number | null) | null = null;

  const fetchImpl: typeof fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    if (!url.pathname.endsWith(`/${PREVIEW_MANIFEST_FILENAME}`)) {
      return new Response('unexpected key', { status: 500 });
    }
    const method = init?.method ?? 'GET';
    if (method === 'GET') {
      if (!object) return new Response('NoSuchKey', { status: 404, statusText: 'Not Found' });
      return new Response(object.body, { status: 200, headers: getReturnsEtag ? { ETag: object.etag } : {} });
    }

    const hook = beforeNextPut;
    beforeNextPut = null;
    const forced = hook ? hook() : null;
    const headers = new Headers(init?.headers);
    const ifMatch = headers.get('if-match');
    const ifNoneMatch = headers.get('if-none-match');
    let status = 200;
    if (forced !== null) status = forced;
    else if (ifMatch !== null && !object) status = 404;
    else if (ifMatch !== null && object && object.etag !== ifMatch) status = 412;
    else if (ifNoneMatch === '*' && object) status = 412;
    putStatuses.push(status);
    if (status !== 200) {
      return new Response(`status ${status}`, { status });
    }
    const raw = init?.body;
    const body = typeof raw === 'string' ? raw : raw instanceof Uint8Array ? new TextDecoder().decode(raw) : '';
    version++;
    object = { body, etag: `"v${version}"` };
    return new Response(null, { status: 200, headers: { ETag: object.etag } });
  }) as typeof fetch;

  return {
    fetchImpl,
    putStatuses,
    current: () => object,
    deleteObject: () => {
      object = null;
    },
    replaceObject: (body: string) => {
      version++;
      object = { body, etag: `"v${version}"` };
    },
    onNextPut: (hook: () => number | null) => {
      beforeNextPut = hook;
    },
  };
}

describe('updateRemotePreviewManifest conflict statuses from a concurrent delete', () => {
  test('retries when previews.json is deleted between GET and the If-Match PUT (404)', async () => {
    const existing: PreviewManifestEntry = { ...entry, previewId: 'pr-6', branch: 'feat/six', updatedAt: '2026-12-19T00:01:00.000Z' };
    const store = createConditionalStore({
      body: JSON.stringify({ version: PREVIEW_MANIFEST_VERSION, updatedAt: existing.updatedAt, previews: [existing] }),
      etag: '"v0"',
    });
    store.onNextPut(() => {
      store.deleteObject();
      return null;
    });

    let failure: unknown;
    let attempts = 0;
    try {
      const res = await updateRemotePreviewManifest({
        bucket: 'openpeach-previews',
        endpoint: 'https://mock-r2.local',
        entry,
        ...creds,
        fetchImpl: store.fetchImpl,
      });
      attempts = res.attempts;
    } catch (err) {
      failure = err instanceof Error ? err.message : String(err);
    }

    expect(failure).toBeUndefined();
    expect(store.putStatuses).toEqual([404, 200]);
    expect(attempts).toBe(2);
    const stored = store.current();
    expect(stored).not.toBeNull();
    const manifest = parsePreviewManifest(JSON.parse(stored ? stored.body : 'null'));
    expect(manifest.previews.map((p) => p.previewId)).toEqual(['pr-7']);
  });

  test('retries a 409 ConditionalRequestConflict on the If-None-Match PUT', async () => {
    const store = createConditionalStore(null);
    store.onNextPut(() => 409);

    let failure: unknown;
    let attempts = 0;
    try {
      const res = await updateRemotePreviewManifest({
        bucket: 'openpeach-previews',
        endpoint: 'https://mock-r2.local',
        entry,
        ...creds,
        fetchImpl: store.fetchImpl,
      });
      attempts = res.attempts;
    } catch (err) {
      failure = err instanceof Error ? err.message : String(err);
    }

    expect(failure).toBeUndefined();
    expect(store.putStatuses).toEqual([409, 200]);
    expect(attempts).toBe(2);
    const stored = store.current();
    expect(stored).not.toBeNull();
    const manifest = parsePreviewManifest(JSON.parse(stored ? stored.body : 'null'));
    expect(manifest.previews.map((p) => p.previewId)).toEqual(['pr-7']);
  });

  test('keeps the last conflict status and original S3 message once retries are exhausted', async () => {
    const store = createConditionalStore(null);
    store.onNextPut(() => 409);

    let failure: unknown;
    try {
      await updateRemotePreviewManifest({
        bucket: 'openpeach-previews',
        endpoint: 'https://mock-r2.local',
        entry,
        ...creds,
        fetchImpl: store.fetchImpl,
        maxAttempts: 1,
      });
    } catch (err) {
      failure = err;
    }

    expect(store.putStatuses).toEqual([409]);
    expect(failure).toBeInstanceOf(S3UploadError);
    const error = failure instanceof S3UploadError ? failure : null;
    expect(error?.statusCode).toBe(409);
    expect(error?.message).toContain('after 1 attempts due to concurrent modification');
    expect(error?.message).toContain(`S3/R2 PUT failed for "${PREVIEW_MANIFEST_FILENAME}" with HTTP 409`);
  });
});

describe('updateRemotePreviewManifest without an ETag on the manifest GET', () => {
  test('refuses to PUT unconditionally and leaves a concurrent update in place', async () => {
    const existing: PreviewManifestEntry = { ...entry, previewId: 'pr-6', branch: 'feat/six', updatedAt: '2026-12-19T00:01:00.000Z' };
    const concurrent: PreviewManifestEntry = { ...entry, previewId: 'pr-8', branch: 'feat/eight', updatedAt: '2026-12-19T00:01:30.000Z' };
    const store = createConditionalStore(
      {
        body: JSON.stringify({ version: PREVIEW_MANIFEST_VERSION, updatedAt: existing.updatedAt, previews: [existing] }),
        etag: '"v0"',
      },
      { getReturnsEtag: false }
    );
    const concurrentBody = JSON.stringify({
      version: PREVIEW_MANIFEST_VERSION,
      updatedAt: concurrent.updatedAt,
      previews: [concurrent, existing],
    });
    store.onNextPut(() => {
      store.replaceObject(concurrentBody);
      return null;
    });

    let failure: unknown;
    try {
      await updateRemotePreviewManifest({
        bucket: 'openpeach-previews',
        endpoint: 'https://mock-r2.local',
        entry,
        ...creds,
        fetchImpl: store.fetchImpl,
      });
    } catch (err) {
      failure = err;
    }

    expect(store.putStatuses).toEqual([]);
    expect(failure).toBeInstanceOf(ShareCommandError);
    expect(failure instanceof Error ? failure.message : '').toContain('ETag');
    expect(store.current()?.body).toBe(
      JSON.stringify({ version: PREVIEW_MANIFEST_VERSION, updatedAt: existing.updatedAt, previews: [existing] })
    );
  });
});
