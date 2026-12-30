/**
 * @openpeach/cli — Pure-Bun S3 / Cloudflare R2 / MinIO SigV4 Upload Adapter
 *
 * Uses Bun's native Web Crypto (`crypto.subtle`) and `fetch` to upload static
 * preview directories with AWS Signature Version 4 (`AWS4-HMAC-SHA256`),
 * zero AWS SDK dependencies, and strict secret redaction on error paths.
 */

import fs from 'node:fs';
import path from 'node:path';

export const IMMUTABLE_CACHE_CONTROL = 'public, max-age=31536000, immutable';
export const NO_CACHE_CONTROL = 'no-cache';
export const DEFAULT_S3_UPLOAD_CONCURRENCY = 16;
export const MAX_S3_UPLOAD_CONCURRENCY = 64;

const DEFAULT_S3_MAX_RETRIES = 3;
const DEFAULT_S3_RETRY_BASE_DELAY_MS = 100;
const MAX_RETRY_AFTER_MS = 5000;

const CONTENT_HASHED_FILENAME_RE = /\.[a-f0-9]{8,}\.[a-z0-9]+$/i;
const textEncoder = new TextEncoder();

export class S3UploadError extends Error {
  readonly exitCode: number;
  readonly statusCode?: number;

  constructor(message: string, options?: { exitCode?: number; statusCode?: number }) {
    super(message);
    this.name = 'S3UploadError';
    this.exitCode = options?.exitCode ?? 1;
    this.statusCode = options?.statusCode;
  }
}

export interface S3Credentials {
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string;
}

export type S3FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export interface S3UploadOptions {
  sourceDir: string;
  bucket: string;
  prefix?: string;
  endpoint?: string;
  region?: string;
  publicUrl?: string;
  accessKeyId?: string;
  secretAccessKey?: string;
  sessionToken?: string;
  dryRun?: boolean;
  /** Maximum concurrent Phase-0 asset uploads (clamped to 1..64, default 16). */
  concurrency?: number;
  /** Maximum retry attempts for transient 429/503/network errors (clamped to 0..10, default 3). */
  maxRetries?: number;
  /** Base backoff delay in ms for transient retries (clamped to 0..5000, default 100). */
  retryBaseDelayMs?: number;
  env?: Record<string, string | undefined>;
  now?: Date;
  fetchImpl?: S3FetchLike;
}

export interface UploadedObjectRecord {
  key: string;
  relativePath: string;
  bytes: number;
  contentType: string;
  cacheControl: string;
  sha256: string;
  url: string;
  etag?: string;
  dryRun: boolean;
}

export interface S3UploadResult {
  bucket: string;
  region: string;
  endpoint: string;
  prefix: string;
  publicUrl: string;
  dryRun: boolean;
  totalBytes: number;
  uploaded: UploadedObjectRecord[];
}

export interface SignAwsV4Params {
  method: 'PUT' | 'GET' | 'HEAD' | 'DELETE';
  url: string;
  region: string;
  service?: string;
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string;
  headers?: Record<string, string>;
  body?: Uint8Array;
  /** Precomputed lowercase hex SHA-256 of `body` to avoid double-hashing payloads. */
  payloadHash?: string;
  /** Optional pre-derived SigV4 HMAC-SHA256 signing CryptoKey scoped to a batch. */
  signingKey?: CryptoKey;
  now?: Date;
}

export interface SignedAwsV4Headers {
  headers: Record<string, string>;
  authorization: string;
  amzDate: string;
  dateStamp: string;
  credentialScope: string;
  signedHeaders: string;
  payloadHash: string;
  canonicalRequest: string;
}

export function getMimeType(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  switch (ext) {
    case '.html':
    case '.htm':
      return 'text/html; charset=utf-8';
    case '.js':
    case '.mjs':
      return 'application/javascript; charset=utf-8';
    case '.css':
      return 'text/css; charset=utf-8';
    case '.json':
      return 'application/json; charset=utf-8';
    case '.wasm':
      return 'application/wasm';
    case '.ttf':
      return 'font/ttf';
    case '.otf':
      return 'font/otf';
    case '.woff':
      return 'font/woff';
    case '.woff2':
      return 'font/woff2';
    case '.svg':
      return 'image/svg+xml';
    case '.png':
      return 'image/png';
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg';
    case '.webp':
      return 'image/webp';
    case '.gif':
      return 'image/gif';
    case '.ico':
      return 'image/x-icon';
    case '.txt':
      return 'text/plain; charset=utf-8';
    case '.map':
      return 'application/json; charset=utf-8';
    default:
      return 'application/octet-stream';
  }
}

export function getCacheControlHeader(relativePath: string): string {
  const normalized = relativePath.replace(/^\/+/, '').replace(/\\/g, '/');
  const lower = normalized.toLowerCase();

  if (lower === 'index.html' || lower === 'manifest.json' || lower.endsWith('.html')) {
    return NO_CACHE_CONTROL;
  }

  if (
    normalized.startsWith('assets/') ||
    normalized.startsWith('canvaskit/') ||
    normalized.startsWith('fonts/') ||
    CONTENT_HASHED_FILENAME_RE.test(normalized)
  ) {
    return IMMUTABLE_CACHE_CONTROL;
  }

  return 'public, max-age=3600';
}

function toHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i]!.toString(16).padStart(2, '0');
  }
  return out;
}

function toDigestSource(bytes: Uint8Array): BufferSource {
  if (bytes.buffer instanceof ArrayBuffer) {
    if (bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength) {
      return bytes.buffer;
    }
    return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy;
}

export async function sha256Hex(data: Uint8Array | string): Promise<string> {
  const bytes = typeof data === 'string' ? textEncoder.encode(data) : data;
  const digest = await crypto.subtle.digest('SHA-256', toDigestSource(bytes));
  return toHex(new Uint8Array(digest));
}

async function hmacSha256(key: Uint8Array | string, message: string): Promise<Uint8Array> {
  const keyBytes = typeof key === 'string' ? textEncoder.encode(key) : key;
  const msgBytes = textEncoder.encode(message);
  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    toDigestSource(keyBytes),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', cryptoKey, msgBytes);
  return new Uint8Array(sig);
}

/**
 * Derive a reusable non-extractable HMAC-SHA256 `CryptoKey` for AWS SigV4
 * (`kDate -> kRegion -> kService -> kSigning`). Scope caching to a single
 * upload batch so secrets are never retained globally.
 */
export async function deriveAwsV4SigningKey(
  secretAccessKey: string,
  dateStamp: string,
  region: string,
  service = 's3'
): Promise<CryptoKey> {
  const kDate = await hmacSha256(`AWS4${secretAccessKey}`, dateStamp);
  const kRegion = await hmacSha256(kDate, region);
  const kService = await hmacSha256(kRegion, service);
  const kSigningBytes = await hmacSha256(kService, 'aws4_request');
  return crypto.subtle.importKey(
    'raw',
    toDigestSource(kSigningBytes),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
}

/**
 * Strict RFC 3986 URI encoding required by AWS SigV4.
 */
export function encodeRfc3986(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`
  );
}

function encodeCanonicalUri(pathname: string): string {
  const raw = pathname || '/';
  return raw
    .split('/')
    .map((segment) => {
      if (!segment) return '';
      let decoded = segment;
      try {
        decoded = decodeURIComponent(segment);
      } catch {
        // Keep raw segment if not valid percent-encoding
      }
      return encodeRfc3986(decoded);
    })
    .join('/');
}

function encodeCanonicalQuery(searchParams: URLSearchParams): string {
  const entries: Array<[string, string]> = [];
  searchParams.forEach((value, key) => {
    entries.push([encodeRfc3986(key), encodeRfc3986(value)]);
  });
  // SigV4 requires byte-order sorting of the encoded names, then values. Encoded
  // strings are ASCII, so code-unit comparison is byte order (localeCompare is not).
  const byteOrder = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  entries.sort((a, b) => byteOrder(a[0], b[0]) || byteOrder(a[1], b[1]));
  return entries.map(([k, v]) => `${k}=${v}`).join('&');
}

export function formatAmzDate(date: Date): { amzDate: string; dateStamp: string } {
  const iso = date.toISOString(); // YYYY-MM-DDTHH:mm:ss.sssZ
  const dateStamp = iso.slice(0, 10).replace(/-/g, '');
  const timeStamp = iso.slice(11, 19).replace(/:/g, '');
  return {
    amzDate: `${dateStamp}T${timeStamp}Z`,
    dateStamp,
  };
}

export function redactSecrets(text: string, secrets: Array<string | undefined>): string {
  let out = text;
  for (const secret of secrets) {
    if (secret && secret.length >= 4) {
      out = out.split(secret).join('[REDACTED]');
    }
  }
  return out;
}

export async function signAwsV4Request(params: SignAwsV4Params): Promise<SignedAwsV4Headers> {
  const parsedUrl = new URL(params.url);
  const service = params.service ?? 's3';
  const now = params.now ?? new Date();
  const { amzDate, dateStamp } = formatAmzDate(now);
  const payloadHash = params.payloadHash ?? (await sha256Hex(params.body ?? new Uint8Array(0)));

  const normalizedHeaders = new Map<string, string>();
  if (params.headers) {
    for (const [key, value] of Object.entries(params.headers)) {
      normalizedHeaders.set(key.toLowerCase(), value.trim().replace(/\s+/g, ' '));
    }
  }
  normalizedHeaders.set('host', parsedUrl.host);
  normalizedHeaders.set('x-amz-content-sha256', payloadHash);
  normalizedHeaders.set('x-amz-date', amzDate);
  if (params.sessionToken) {
    normalizedHeaders.set('x-amz-security-token', params.sessionToken);
  }

  const sortedHeaderNames = [...normalizedHeaders.keys()].sort();
  const canonicalHeaders =
    sortedHeaderNames.map((name) => `${name}:${normalizedHeaders.get(name)!}`).join('\n') + '\n';
  const signedHeaders = sortedHeaderNames.join(';');

  const canonicalUri = encodeCanonicalUri(parsedUrl.pathname);
  const canonicalQuery = encodeCanonicalQuery(parsedUrl.searchParams);

  const canonicalRequest = [
    params.method,
    canonicalUri,
    canonicalQuery,
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join('\n');

  const credentialScope = `${dateStamp}/${params.region}/${service}/aws4_request`;
  const canonicalRequestHash = await sha256Hex(canonicalRequest);
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, credentialScope, canonicalRequestHash].join(
    '\n'
  );

  const signingKey =
    params.signingKey ??
    (await deriveAwsV4SigningKey(params.secretAccessKey, dateStamp, params.region, service));
  const signatureBytes = new Uint8Array(
    await crypto.subtle.sign('HMAC', signingKey, textEncoder.encode(stringToSign))
  );
  const signature = toHex(signatureBytes);

  const authorization = `AWS4-HMAC-SHA256 Credential=${params.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

  const outHeaders: Record<string, string> = {};
  if (params.headers) {
    for (const [key, value] of Object.entries(params.headers)) {
      outHeaders[key] = value;
    }
  }
  outHeaders['x-amz-content-sha256'] = payloadHash;
  outHeaders['x-amz-date'] = amzDate;
  if (params.sessionToken) {
    outHeaders['x-amz-security-token'] = params.sessionToken;
  }
  outHeaders['Authorization'] = authorization;

  return {
    headers: outHeaders,
    authorization,
    amzDate,
    dateStamp,
    credentialScope,
    signedHeaders,
    payloadHash,
    canonicalRequest,
  };
}

export function resolveS3Credentials(
  options: Pick<S3UploadOptions, 'accessKeyId' | 'secretAccessKey' | 'sessionToken' | 'env'>
): S3Credentials {
  const env = options.env ?? process.env;
  const accessKeyId =
    options.accessKeyId?.trim() ||
    env.OPENPEACH_S3_ACCESS_KEY?.trim() ||
    env.AWS_ACCESS_KEY_ID?.trim();
  const secretAccessKey =
    options.secretAccessKey?.trim() ||
    env.OPENPEACH_S3_SECRET_KEY?.trim() ||
    env.AWS_SECRET_ACCESS_KEY?.trim();
  const sessionToken =
    options.sessionToken?.trim() ||
    env.OPENPEACH_S3_SESSION_TOKEN?.trim() ||
    env.AWS_SESSION_TOKEN?.trim() ||
    undefined;

  const missing: string[] = [];
  if (!accessKeyId) {
    missing.push('OPENPEACH_S3_ACCESS_KEY (or AWS_ACCESS_KEY_ID)');
  }
  if (!secretAccessKey) {
    missing.push('OPENPEACH_S3_SECRET_KEY (or AWS_SECRET_ACCESS_KEY)');
  }

  if (missing.length > 0) {
    throw new S3UploadError(
      `Missing S3/R2 credentials: set ${missing.join(' and ')} in your environment before uploading (or pass --dry-run to preview the upload plan).`
    );
  }

  return {
    accessKeyId: accessKeyId!,
    secretAccessKey: secretAccessKey!,
    sessionToken,
  };
}

function normalizePrefix(raw?: string): string {
  if (!raw) return '';
  return raw
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .replace(/\/+$/, '');
}

function buildObjectUrl(
  bucket: string,
  key: string,
  region: string,
  customEndpoint?: string
): { objectUrl: string; endpointBase: string } {
  const encodedKey = key
    .split('/')
    .filter(Boolean)
    .map((seg) => encodeRfc3986(seg))
    .join('/');

  if (customEndpoint) {
    let parsed: URL;
    try {
      parsed = new URL(customEndpoint);
    } catch {
      throw new S3UploadError(`Invalid S3/R2 --endpoint URL: "${customEndpoint}".`);
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new S3UploadError(
        `Invalid S3/R2 --endpoint URL "${customEndpoint}": only http:// and https:// are supported.`
      );
    }
    const base = customEndpoint.replace(/\/+$/, '');
    return {
      objectUrl: `${base}/${encodeRfc3986(bucket)}/${encodedKey}`,
      endpointBase: base,
    };
  }

  const endpointBase = `https://${bucket}.s3.${region}.amazonaws.com`;
  return {
    objectUrl: `${endpointBase}/${encodedKey}`,
    endpointBase,
  };
}

function getPublishPriority(relPath: string): 0 | 1 | 2 {
  if (relPath === 'index.html') return 2;
  if (relPath === 'manifest.json') return 1;
  return 0;
}

function resolveConcurrency(raw?: number): number {
  if (raw === undefined || !Number.isFinite(raw)) {
    return DEFAULT_S3_UPLOAD_CONCURRENCY;
  }
  const floored = Math.floor(raw);
  if (floored < 1) return 1;
  if (floored > MAX_S3_UPLOAD_CONCURRENCY) return MAX_S3_UPLOAD_CONCURRENCY;
  return floored;
}

function resolveMaxRetries(raw?: number): number {
  if (raw === undefined || !Number.isFinite(raw)) {
    return DEFAULT_S3_MAX_RETRIES;
  }
  const floored = Math.floor(raw);
  if (floored < 0) return 0;
  if (floored > 10) return 10;
  return floored;
}

function resolveRetryBaseDelayMs(raw?: number): number {
  if (raw === undefined || !Number.isFinite(raw)) {
    return DEFAULT_S3_RETRY_BASE_DELAY_MS;
  }
  if (raw <= 0) return 0;
  if (raw > MAX_RETRY_AFTER_MS) return MAX_RETRY_AFTER_MS;
  return raw;
}

function isRetryableStatus(status: number): boolean {
  return (
    status === 408 ||
    status === 429 ||
    status === 500 ||
    status === 502 ||
    status === 503 ||
    status === 504
  );
}

function computeRetryDelayMs(
  attempt: number,
  baseDelayMs: number,
  retryAfterHeader?: string | null
): number {
  if (baseDelayMs <= 0) return 0;
  if (retryAfterHeader) {
    const seconds = Number(retryAfterHeader.trim());
    if (Number.isFinite(seconds) && seconds >= 0) {
      return Math.min(Math.round(seconds * 1000), MAX_RETRY_AFTER_MS);
    }
  }
  const exp = baseDelayMs * Math.pow(2, attempt);
  const jitter = 0.75 + Math.random() * 0.5;
  return Math.min(Math.round(exp * jitter), MAX_RETRY_AFTER_MS);
}

function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) return Promise.resolve(false);
  if (ms <= 0) return Promise.resolve(true);
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve(false);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve(!signal?.aborted);
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function collectFilesRecursively(rootDir: string): Array<{ absPath: string; relPath: string }> {
  const results: Array<{ absPath: string; relPath: string }> = [];

  function walk(currentDir: string) {
    const entries = fs.readdirSync(currentDir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name === '.DS_Store') continue;
      const absPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        walk(absPath);
      } else if (entry.isFile()) {
        const relPath = path.relative(rootDir, absPath).replace(/\\/g, '/');
        results.push({ absPath, relPath });
      }
    }
  }

  walk(rootDir);

  // Upload immutable assets first, and `manifest.json` + `index.html` last so
  // live visitors never observe an HTML shell pointing at not-yet-uploaded assets.
  results.sort((a, b) => {
    const pa = getPublishPriority(a.relPath);
    const pb = getPublishPriority(b.relPath);
    if (pa !== pb) return pa - pb;
    return a.relPath.localeCompare(b.relPath);
  });

  return results;
}

export async function uploadDirectoryToS3(options: S3UploadOptions): Promise<S3UploadResult> {
  const env = options.env ?? process.env;
  const bucket = options.bucket?.trim();
  if (!bucket) {
    throw new S3UploadError('Missing required --bucket <name> for S3/R2 upload.');
  }
  if (!/^[a-zA-Z0-9._-]+$/.test(bucket)) {
    throw new S3UploadError(`Invalid S3/R2 bucket name "${bucket}".`);
  }

  const sourceDir = path.resolve(options.sourceDir);
  if (!fs.existsSync(sourceDir) || !fs.statSync(sourceDir).isDirectory()) {
    throw new S3UploadError(`Upload source directory does not exist: "${sourceDir}".`);
  }

  const endpoint = options.endpoint?.trim() || env.OPENPEACH_S3_ENDPOINT?.trim() || undefined;
  const isR2Endpoint = endpoint ? /\.r2\.cloudflarestorage\.com/i.test(endpoint) : false;
  const region =
    options.region?.trim() ||
    env.OPENPEACH_S3_REGION?.trim() ||
    env.AWS_REGION?.trim() ||
    (isR2Endpoint ? 'auto' : 'us-east-1');
  const prefix = normalizePrefix(options.prefix);
  const dryRun = Boolean(options.dryRun);
  const concurrency = resolveConcurrency(options.concurrency);
  const maxRetries = resolveMaxRetries(options.maxRetries);
  const retryBaseDelayMs = resolveRetryBaseDelayMs(options.retryBaseDelayMs);

  const credentials = dryRun ? null : resolveS3Credentials({ ...options, env });
  const files = collectFilesRecursively(sourceDir);
  if (files.length === 0) {
    throw new S3UploadError(`No files found to upload in "${sourceDir}".`);
  }

  // Validate endpoint URL eagerly before starting any concurrent upload workers.
  const firstKey = prefix ? `${prefix}/${files[0]!.relPath}` : files[0]!.relPath;
  const resolvedEndpointBase = buildObjectUrl(bucket, firstKey, region, endpoint).endpointBase;

  const fetchImpl = options.fetchImpl ?? fetch;
  const uploaded = new Array<UploadedObjectRecord>(files.length);

  // Batch-scoped SigV4 signing key cache: never retained globally across calls.
  const signingKeyCache = new Map<string, Promise<CryptoKey>>();
  const getSigningKey = (dateStamp: string): Promise<CryptoKey> => {
    const cacheKey = `${dateStamp}\0${region}\0s3\0${credentials!.secretAccessKey}`;
    let cached = signingKeyCache.get(cacheKey);
    if (!cached) {
      cached = deriveAwsV4SigningKey(credentials!.secretAccessKey, dateStamp, region, 's3');
      signingKeyCache.set(cacheKey, cached);
    }
    return cached;
  };

  const uploadSingleFile = async (
    file: { absPath: string; relPath: string },
    signal?: AbortSignal
  ): Promise<UploadedObjectRecord | null> => {
    if (signal?.aborted) return null;

    const rawBuf = fs.readFileSync(file.absPath);
    const body = new Uint8Array(rawBuf.buffer, rawBuf.byteOffset, rawBuf.byteLength);
    const key = prefix ? `${prefix}/${file.relPath}` : file.relPath;
    const contentType = getMimeType(file.relPath);
    const cacheControl = getCacheControlHeader(file.relPath);
    const { objectUrl } = buildObjectUrl(bucket, key, region, endpoint);
    const hash = await sha256Hex(body);

    if (dryRun) {
      return {
        key,
        relativePath: file.relPath,
        bytes: body.byteLength,
        contentType,
        cacheControl,
        sha256: hash,
        url: objectUrl,
        dryRun: true,
      };
    }

    for (let attempt = 0; ; attempt++) {
      if (signal?.aborted) return null;

      const requestNow = options.now ?? new Date();
      const { dateStamp } = formatAmzDate(requestNow);
      const signingKey = await getSigningKey(dateStamp);
      const signed = await signAwsV4Request({
        method: 'PUT',
        url: objectUrl,
        region,
        service: 's3',
        accessKeyId: credentials!.accessKeyId,
        secretAccessKey: credentials!.secretAccessKey,
        sessionToken: credentials!.sessionToken,
        headers: {
          'Content-Type': contentType,
          'Cache-Control': cacheControl,
        },
        payloadHash: hash,
        signingKey,
        now: requestNow,
      });

      if (signal?.aborted) return null;

      let response: Response;
      try {
        response = await fetchImpl(objectUrl, {
          method: 'PUT',
          headers: signed.headers,
          body,
          signal,
        });
      } catch (err) {
        if (signal?.aborted) return null;
        if (attempt < maxRetries) {
          const delayMs = computeRetryDelayMs(attempt, retryBaseDelayMs);
          const shouldContinue = await sleepWithAbort(delayMs, signal);
          if (!shouldContinue) return null;
          continue;
        }
        const rawMsg = err instanceof Error ? err.message : String(err);
        const safeMsg = redactSecrets(rawMsg, [
          credentials?.secretAccessKey,
          credentials?.sessionToken,
        ]);
        throw new S3UploadError(`S3/R2 upload network error for "${key}": ${safeMsg}`);
      }

      if (!response.ok) {
        if (isRetryableStatus(response.status) && attempt < maxRetries && !signal?.aborted) {
          const retryAfter = response.headers.get('retry-after');
          try {
            await response.body?.cancel();
          } catch {
            // ignore body cancel error
          }
          const delayMs = computeRetryDelayMs(attempt, retryBaseDelayMs, retryAfter);
          const shouldContinue = await sleepWithAbort(delayMs, signal);
          if (!shouldContinue) return null;
          continue;
        }

        let bodySnippet = '';
        try {
          const text = await response.text();
          bodySnippet = text.trim().slice(0, 300);
        } catch {
          // ignore body read error
        }
        const safeSnippet = redactSecrets(bodySnippet, [
          credentials?.secretAccessKey,
          credentials?.sessionToken,
        ]);
        const suffix = safeSnippet ? ` — ${safeSnippet}` : '';
        throw new S3UploadError(
          `S3/R2 upload failed for "${key}" with HTTP ${response.status} ${response.statusText}${suffix}`,
          { statusCode: response.status }
        );
      }

      return {
        key,
        relativePath: file.relPath,
        bytes: body.byteLength,
        contentType,
        cacheControl,
        sha256: hash,
        url: objectUrl,
        etag: response.headers.get('etag') ?? undefined,
        dryRun: false,
      };
    }
  };

  // Partition files by atomic publish phase while retaining original sorted index
  // for deterministic result ordering.
  type IndexedFile = { file: { absPath: string; relPath: string }; index: number };
  const phase0: IndexedFile[] = [];
  const phase1: IndexedFile[] = [];
  const phase2: IndexedFile[] = [];
  for (let i = 0; i < files.length; i++) {
    const file = files[i]!;
    const p = getPublishPriority(file.relPath);
    if (p === 0) phase0.push({ file, index: i });
    else if (p === 1) phase1.push({ file, index: i });
    else phase2.push({ file, index: i });
  }

  // Phase 0: bounded parallel asset uploads with strict fail-fast abort.
  if (phase0.length > 0) {
    const abortController = new AbortController();
    let nextQueueIdx = 0;
    let fatalError: unknown = null;
    const workerCount = Math.min(concurrency, phase0.length);

    const runWorker = async (): Promise<void> => {
      while (!abortController.signal.aborted) {
        const queueIdx = nextQueueIdx++;
        if (queueIdx >= phase0.length) return;
        const item = phase0[queueIdx]!;
        try {
          const record = await uploadSingleFile(item.file, abortController.signal);
          if (record !== null) {
            uploaded[item.index] = record;
          }
        } catch (err) {
          if (fatalError === null) {
            fatalError = err;
            abortController.abort();
          }
          return;
        }
      }
    };

    const workers = Array.from({ length: workerCount }, () => runWorker());
    await Promise.all(workers);
    if (fatalError !== null) {
      throw fatalError;
    }
  }

  // Phase 1: `manifest.json` sequentially AFTER all Phase 0 assets have completed.
  for (const item of phase1) {
    const record = await uploadSingleFile(item.file);
    if (record !== null) {
      uploaded[item.index] = record;
    }
  }

  // Phase 2: `index.html` sequentially AFTER `manifest.json` has completed.
  for (const item of phase2) {
    const record = await uploadSingleFile(item.file);
    if (record !== null) {
      uploaded[item.index] = record;
    }
  }

  let totalBytes = 0;
  for (let i = 0; i < uploaded.length; i++) {
    totalBytes += uploaded[i]!.bytes;
  }

  const indexKey = prefix ? `${prefix}/index.html` : 'index.html';
  const publicUrl = options.publicUrl?.trim()
    ? `${options.publicUrl.trim().replace(/\/+$/, '')}/${indexKey}`
    : buildObjectUrl(bucket, indexKey, region, endpoint).objectUrl;

  return {
    bucket,
    region,
    endpoint: resolvedEndpointBase,
    prefix,
    publicUrl,
    dryRun,
    totalBytes,
    uploaded,
  };
}

export interface S3GetObjectOptions {
  bucket: string;
  key: string;
  endpoint?: string;
  region?: string;
  accessKeyId?: string;
  secretAccessKey?: string;
  sessionToken?: string;
  env?: Record<string, string | undefined>;
  fetchImpl?: S3FetchLike;
  now?: Date;
}

export interface S3GetObjectResult {
  found: boolean;
  body?: string;
  etag?: string;
}

export interface S3PutObjectOptions {
  bucket: string;
  key: string;
  body: Uint8Array | string;
  contentType: string;
  cacheControl?: string;
  ifMatch?: string;
  ifNoneMatch?: string;
  endpoint?: string;
  region?: string;
  accessKeyId?: string;
  secretAccessKey?: string;
  sessionToken?: string;
  dryRun?: boolean;
  env?: Record<string, string | undefined>;
  fetchImpl?: S3FetchLike;
  now?: Date;
}

export interface S3PutObjectResult {
  key: string;
  url: string;
  bytes: number;
  etag?: string;
  dryRun: boolean;
}

function resolveSingleObjectTarget(opts: {
  bucket: string;
  key: string;
  endpoint?: string;
  region?: string;
  env?: Record<string, string | undefined>;
}): {
  env: Record<string, string | undefined>;
  bucket: string;
  key: string;
  endpoint?: string;
  region: string;
  objectUrl: string;
} {
  const env = opts.env ?? process.env;
  const bucket = opts.bucket?.trim();
  if (!bucket) {
    throw new S3UploadError('Missing required bucket name for S3/R2 request.');
  }
  if (!/^[a-zA-Z0-9._-]+$/.test(bucket)) {
    throw new S3UploadError(`Invalid S3/R2 bucket name "${bucket}".`);
  }

  const key = opts.key?.trim().replace(/\\/g, '/').replace(/^\/+/, '');
  if (!key) {
    throw new S3UploadError('Missing required object key for S3/R2 request.');
  }

  const endpoint = opts.endpoint?.trim() || env.OPENPEACH_S3_ENDPOINT?.trim() || undefined;
  const isR2Endpoint = endpoint ? /\.r2\.cloudflarestorage\.com/i.test(endpoint) : false;
  const region =
    opts.region?.trim() ||
    env.OPENPEACH_S3_REGION?.trim() ||
    env.AWS_REGION?.trim() ||
    (isR2Endpoint ? 'auto' : 'us-east-1');

  const { objectUrl } = buildObjectUrl(bucket, key, region, endpoint);
  return { env, bucket, key, endpoint, region, objectUrl };
}

export async function getObjectFromS3(opts: S3GetObjectOptions): Promise<S3GetObjectResult> {
  const { env, key, region, objectUrl } = resolveSingleObjectTarget(opts);
  const credentials = resolveS3Credentials({ ...opts, env });
  const fetchImpl = opts.fetchImpl ?? fetch;

  const signed = await signAwsV4Request({
    method: 'GET',
    url: objectUrl,
    region,
    service: 's3',
    accessKeyId: credentials.accessKeyId,
    secretAccessKey: credentials.secretAccessKey,
    sessionToken: credentials.sessionToken,
    now: opts.now,
  });

  let response: Response;
  try {
    response = await fetchImpl(objectUrl, {
      method: 'GET',
      headers: signed.headers,
    });
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    const safeMsg = redactSecrets(rawMsg, [
      credentials.secretAccessKey,
      credentials.sessionToken,
    ]);
    throw new S3UploadError(`S3/R2 GET network error for "${key}": ${safeMsg}`);
  }

  if (response.status === 404) {
    return { found: false };
  }

  if (!response.ok) {
    let bodySnippet = '';
    try {
      const text = await response.text();
      bodySnippet = text.trim().slice(0, 300);
    } catch {
      // ignore body read error
    }
    const safeSnippet = redactSecrets(bodySnippet, [
      credentials.secretAccessKey,
      credentials.sessionToken,
    ]);
    const suffix = safeSnippet ? ` — ${safeSnippet}` : '';
    throw new S3UploadError(
      `S3/R2 GET failed for "${key}" with HTTP ${response.status} ${response.statusText}${suffix}`,
      { statusCode: response.status },
    );
  }

  const body = await response.text();
  return {
    found: true,
    body,
    etag: response.headers.get('etag') ?? undefined,
  };
}

export async function putObjectToS3(opts: S3PutObjectOptions): Promise<S3PutObjectResult> {
  const { env, key, region, objectUrl } = resolveSingleObjectTarget(opts);
  const dryRun = Boolean(opts.dryRun);
  const bodyBytes =
    typeof opts.body === 'string' ? new TextEncoder().encode(opts.body) : opts.body;
  const cacheControl = opts.cacheControl ?? NO_CACHE_CONTROL;

  if (dryRun) {
    return {
      key,
      url: objectUrl,
      bytes: bodyBytes.byteLength,
      dryRun: true,
    };
  }

  const credentials = resolveS3Credentials({ ...opts, env });
  const fetchImpl = opts.fetchImpl ?? fetch;

  const headers: Record<string, string> = {
    'Content-Type': opts.contentType,
    'Cache-Control': cacheControl,
  };
  if (opts.ifMatch !== undefined) {
    headers['If-Match'] = opts.ifMatch;
  }
  if (opts.ifNoneMatch !== undefined) {
    headers['If-None-Match'] = opts.ifNoneMatch;
  }

  const signed = await signAwsV4Request({
    method: 'PUT',
    url: objectUrl,
    region,
    service: 's3',
    accessKeyId: credentials.accessKeyId,
    secretAccessKey: credentials.secretAccessKey,
    sessionToken: credentials.sessionToken,
    headers,
    body: bodyBytes,
    now: opts.now,
  });

  let response: Response;
  try {
    response = await fetchImpl(objectUrl, {
      method: 'PUT',
      headers: signed.headers,
      body: new Uint8Array(bodyBytes),
    });
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    const safeMsg = redactSecrets(rawMsg, [
      credentials.secretAccessKey,
      credentials.sessionToken,
    ]);
    throw new S3UploadError(`S3/R2 PUT network error for "${key}": ${safeMsg}`);
  }

  if (!response.ok) {
    let bodySnippet = '';
    try {
      const text = await response.text();
      bodySnippet = text.trim().slice(0, 300);
    } catch {
      // ignore body read error
    }
    const safeSnippet = redactSecrets(bodySnippet, [
      credentials.secretAccessKey,
      credentials.sessionToken,
    ]);
    const suffix = safeSnippet ? ` — ${safeSnippet}` : '';
    throw new S3UploadError(
      `S3/R2 PUT failed for "${key}" with HTTP ${response.status} ${response.statusText}${suffix}`,
      { statusCode: response.status },
    );
  }

  return {
    key,
    url: objectUrl,
    bytes: bodyBytes.byteLength,
    etag: response.headers.get('etag') ?? undefined,
    dryRun: false,
  };
}
