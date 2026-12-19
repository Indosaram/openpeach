import { describe, expect, test } from 'bun:test';
import {
  DAEMON_ROUTES,
  type DaemonCapabilities,
  type DaemonNativeVerifyStartRequest,
  type DaemonRemoteProfileListResponse,
  type DaemonRemoteProfileSummary,
  type DaemonRemoteProfileUpsertRequest,
  type DaemonRemoteTestRequest,
  type DaemonRemoteTestResponse,
} from '../src/daemon/protocol.ts';
import { evaluateOriginAndPna } from '../src/daemon/security.ts';
import {
  NO_CACHE_CONTROL,
  S3UploadError,
  getObjectFromS3,
  putObjectToS3,
} from '../src/storage/s3-adapter.ts';

const TEST_CREDS = {
  accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
  secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
  sessionToken: 'FwoGZXIvYXdzEBYaDExampleSessionToken12345',
};

const FIXED_DATE = new Date('2026-04-01T12:00:00.000Z');

describe('s3-adapter manifest GET / conditional ETag PUT helpers', () => {
  test('getObjectFromS3 returns { found: false } on HTTP 404', async () => {
    const seen: Array<{ url: string; method?: string; headers: Record<string, string> }> = [];
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      seen.push({
        url: String(input),
        method: init?.method,
        headers: (init?.headers ?? {}) as Record<string, string>,
      });
      return new Response('NoSuchKey', { status: 404, statusText: 'Not Found' });
    }) as typeof fetch;

    const result = await getObjectFromS3({
      bucket: 'my-previews',
      key: 'previews.json',
      region: 'us-east-1',
      ...TEST_CREDS,
      now: FIXED_DATE,
      fetchImpl,
    });

    expect(result).toEqual({ found: false });
    expect(seen).toHaveLength(1);
    expect(seen[0]?.method).toBe('GET');
    expect(seen[0]?.url).toBe('https://my-previews.s3.us-east-1.amazonaws.com/previews.json');
    expect(seen[0]?.headers.Authorization).toContain('AWS4-HMAC-SHA256');
  });

  test('getObjectFromS3 returns { found: true, body, etag } on HTTP 200', async () => {
    const payload = JSON.stringify({ version: 1, updatedAt: '2026-04-01T12:00:00.000Z', previews: [] });
    const fetchImpl = (async () =>
      new Response(payload, {
        status: 200,
        headers: { etag: '"etag-abc-123"', 'content-type': 'application/json' },
      })) as typeof fetch;

    const result = await getObjectFromS3({
      bucket: 'my-previews',
      key: 'previews.json',
      endpoint: 'https://account.r2.cloudflarestorage.com',
      ...TEST_CREDS,
      now: FIXED_DATE,
      fetchImpl,
    });

    expect(result).toEqual({
      found: true,
      body: payload,
      etag: '"etag-abc-123"',
    });
  });

  test('getObjectFromS3 throws redacted S3UploadError on HTTP 403 without leaking secrets', async () => {
    const fetchImpl = (async () =>
      new Response(
        `AccessDenied for key ${TEST_CREDS.secretAccessKey} token=${TEST_CREDS.sessionToken}`,
        { status: 403, statusText: 'Forbidden' },
      )) as typeof fetch;

    let caught: unknown;
    try {
      await getObjectFromS3({
        bucket: 'my-previews',
        key: 'previews.json',
        ...TEST_CREDS,
        now: FIXED_DATE,
        fetchImpl,
      });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(S3UploadError);
    const err = caught as S3UploadError;
    expect(err.statusCode).toBe(403);
    expect(err.message).not.toContain(TEST_CREDS.secretAccessKey);
    expect(err.message).not.toContain(TEST_CREDS.sessionToken);
    expect(err.message).toContain('[REDACTED]');
  });

  test('putObjectToS3 defaults Cache-Control to no-cache and signs If-None-Match header', async () => {
    const seen: Array<{ url: string; method?: string; headers: Record<string, string> }> = [];
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      seen.push({
        url: String(input),
        method: init?.method,
        headers: (init?.headers ?? {}) as Record<string, string>,
      });
      return new Response(null, { status: 200, headers: { etag: '"new-etag-1"' } });
    }) as typeof fetch;

    const body = JSON.stringify({ version: 1, updatedAt: '2026-04-01T12:00:00.000Z', previews: [] });
    const res = await putObjectToS3({
      bucket: 'my-previews',
      key: 'previews.json',
      body,
      contentType: 'application/json; charset=utf-8',
      ifNoneMatch: '*',
      region: 'us-east-1',
      ...TEST_CREDS,
      now: FIXED_DATE,
      fetchImpl,
    });

    expect(res).toEqual({
      key: 'previews.json',
      url: 'https://my-previews.s3.us-east-1.amazonaws.com/previews.json',
      bytes: new TextEncoder().encode(body).byteLength,
      etag: '"new-etag-1"',
      dryRun: false,
    });
    expect(seen).toHaveLength(1);
    const headers = seen[0]!.headers;
    expect(headers['Cache-Control']).toBe(NO_CACHE_CONTROL);
    expect(headers['If-None-Match']).toBe('*');
    expect(headers.Authorization).toContain('if-none-match');
  });

  test('putObjectToS3 signs If-Match header and preserves statusCode 412 on precondition failure', async () => {
    const seenHeaders: Record<string, string>[] = [];
    const fetchImpl = (async (_input: string | URL | Request, init?: RequestInit) => {
      seenHeaders.push((init?.headers ?? {}) as Record<string, string>);
      return new Response(`PreconditionFailed ${TEST_CREDS.secretAccessKey}`, {
        status: 412,
        statusText: 'Precondition Failed',
      });
    }) as typeof fetch;

    let caught: unknown;
    try {
      await putObjectToS3({
        bucket: 'my-previews',
        key: 'previews.json',
        body: '{}',
        contentType: 'application/json; charset=utf-8',
        ifMatch: '"etag-prev-1"',
        region: 'us-east-1',
        ...TEST_CREDS,
        now: FIXED_DATE,
        fetchImpl,
      });
    } catch (err) {
      caught = err;
    }

    expect(seenHeaders).toHaveLength(1);
    expect(seenHeaders[0]?.['If-Match']).toBe('"etag-prev-1"');
    expect(seenHeaders[0]?.Authorization).toContain('if-match');

    expect(caught).toBeInstanceOf(S3UploadError);
    const err = caught as S3UploadError;
    expect(err.statusCode).toBe(412);
    expect(err.message).not.toContain(TEST_CREDS.secretAccessKey);
    expect(err.message).toContain('[REDACTED]');
  });

  test('putObjectToS3 respects dryRun: true without calling fetch or requiring credentials', async () => {
    let called = false;
    const fetchImpl = (async () => {
      called = true;
      return new Response(null, { status: 200 });
    }) as typeof fetch;

    const payload = '{"version":1,"updatedAt":"2026-04-01T12:00:00.000Z","previews":[]}';
    const res = await putObjectToS3({
      bucket: 'my-previews',
      key: 'previews.json',
      body: payload,
      contentType: 'application/json; charset=utf-8',
      region: 'us-east-1',
      dryRun: true,
      env: {},
      fetchImpl,
    });

    expect(called).toBe(false);
    expect(res).toEqual({
      key: 'previews.json',
      url: 'https://my-previews.s3.us-east-1.amazonaws.com/previews.json',
      bytes: new TextEncoder().encode(payload).byteLength,
      dryRun: true,
    });
  });
});

describe('daemon protocol remote contracts & evaluateOriginAndPna allowedMethods', () => {
  test('freezes remote test and remote profile routes and DTOs', () => {
    expect(DAEMON_ROUTES.REMOTE_TEST).toBe('/api/daemon/remote/test');
    expect(DAEMON_ROUTES.REMOTE_PROFILES).toBe('/api/daemon/remote/profiles');
    expect(DAEMON_ROUTES.REMOTE_PROFILE_BY_ID).toBe('/api/daemon/remote/profiles/:id');

    const caps: DaemonCapabilities = {
      localXcode: false,
      xenociBox: true,
      remoteWorkerConfigured: true,
      xenociAuthHint: 'env-token',
    };
    const testReq: DaemonRemoteTestRequest = {
      remoteUrl: 'https://worker.example.com',
      profileId: 'prof-1',
    };
    const testRes: DaemonRemoteTestResponse = {
      ok: true,
      statusCode: 200,
      protocolVersion: 1,
      platform: 'darwin',
      latencyMs: 42,
    };
    const summary: DaemonRemoteProfileSummary = {
      id: 'prof-1',
      name: 'Mac Studio CI',
      url: 'https://worker.example.com',
      hasToken: true,
      updatedAt: '2026-04-01T12:00:00.000Z',
    };
    const upsert: DaemonRemoteProfileUpsertRequest = {
      name: 'Mac Studio CI',
      url: 'https://worker.example.com',
      token: 'secret-token',
    };
    const list: DaemonRemoteProfileListResponse = { profiles: [summary] };
    const startReq: DaemonNativeVerifyStartRequest = {
      backend: 'remote',
      remoteProfileId: 'prof-1',
    };

    expect(caps.xenociAuthHint).toBe('env-token');
    expect(testReq.profileId).toBe('prof-1');
    expect(testRes.ok).toBe(true);
    expect(list.profiles[0]?.hasToken).toBe(true);
    expect(upsert.name).toBe('Mac Studio CI');
    expect(startReq.remoteProfileId).toBe('prof-1');
  });

  test('evaluateOriginAndPna supports custom allowedMethods while preserving default', () => {
    const req = new Request('http://127.0.0.1:4791/api/daemon/health', {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://app.openpeach.dev',
        'Access-Control-Request-Private-Network': 'true',
      },
    });

    const defaultRes = evaluateOriginAndPna(req, ['https://app.openpeach.dev'], 4791);
    expect(defaultRes.allowed).toBe(true);
    expect(defaultRes.headers['Access-Control-Allow-Methods']).toBe('GET, POST, DELETE, OPTIONS');
    expect(defaultRes.headers['Access-Control-Allow-Private-Network']).toBe('true');

    const customRes = evaluateOriginAndPna(
      req,
      ['https://app.openpeach.dev'],
      4791,
      'GET, POST, HEAD, DELETE, OPTIONS',
    );
    expect(customRes.allowed).toBe(true);
    expect(customRes.headers['Access-Control-Allow-Methods']).toBe(
      'GET, POST, HEAD, DELETE, OPTIONS',
    );
    expect(customRes.headers['Access-Control-Allow-Private-Network']).toBe('true');
  });
});
