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

const CONTENT_HASHED_FILENAME_RE = /\.[a-f0-9]{8,}\.[a-z0-9]+$/i;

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

export async function sha256Hex(data: Uint8Array | string): Promise<string> {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await crypto.subtle.digest('SHA-256', copy.buffer);
  return toHex(new Uint8Array(digest));
}

async function hmacSha256(key: Uint8Array | string, message: string): Promise<Uint8Array> {
  const keyBytes = typeof key === 'string' ? new TextEncoder().encode(key) : key;
  const keyCopy = new Uint8Array(keyBytes.byteLength);
  keyCopy.set(keyBytes);
  const msgBytes = new TextEncoder().encode(message);
  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    keyCopy.buffer,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', cryptoKey, msgBytes);
  return new Uint8Array(sig);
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
  const body = params.body ?? new Uint8Array(0);
  const payloadHash = await sha256Hex(body);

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

  const kDate = await hmacSha256(`AWS4${params.secretAccessKey}`, dateStamp);
  const kRegion = await hmacSha256(kDate, params.region);
  const kService = await hmacSha256(kRegion, service);
  const kSigning = await hmacSha256(kService, 'aws4_request');
  const signatureBytes = await hmacSha256(kSigning, stringToSign);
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
  const priority = (relPath: string): number => {
    if (relPath === 'index.html') return 2;
    if (relPath === 'manifest.json') return 1;
    return 0;
  };
  results.sort((a, b) => {
    const pa = priority(a.relPath);
    const pb = priority(b.relPath);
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

  const credentials = dryRun ? null : resolveS3Credentials({ ...options, env });
  const files = collectFilesRecursively(sourceDir);
  if (files.length === 0) {
    throw new S3UploadError(`No files found to upload in "${sourceDir}".`);
  }

  const fetchImpl = options.fetchImpl ?? fetch;
  const uploaded: UploadedObjectRecord[] = [];
  let totalBytes = 0;
  let resolvedEndpointBase = endpoint?.replace(/\/+$/, '') || `https://${bucket}.s3.${region}.amazonaws.com`;

  for (const file of files) {
    const body = new Uint8Array(fs.readFileSync(file.absPath));
    const key = prefix ? `${prefix}/${file.relPath}` : file.relPath;
    const contentType = getMimeType(file.relPath);
    const cacheControl = getCacheControlHeader(file.relPath);
    const { objectUrl, endpointBase } = buildObjectUrl(bucket, key, region, endpoint);
    resolvedEndpointBase = endpointBase;
    const hash = await sha256Hex(body);
    totalBytes += body.byteLength;

    if (dryRun) {
      uploaded.push({
        key,
        relativePath: file.relPath,
        bytes: body.byteLength,
        contentType,
        cacheControl,
        sha256: hash,
        url: objectUrl,
        dryRun: true,
      });
      continue;
    }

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
      body,
      now: options.now,
    });

    let response: Response;
    try {
      response = await fetchImpl(objectUrl, {
        method: 'PUT',
        headers: signed.headers,
        body,
      });
    } catch (err) {
      const rawMsg = err instanceof Error ? err.message : String(err);
      const safeMsg = redactSecrets(rawMsg, [
        credentials?.secretAccessKey,
        credentials?.sessionToken,
      ]);
      throw new S3UploadError(`S3/R2 upload network error for "${key}": ${safeMsg}`);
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
        credentials?.secretAccessKey,
        credentials?.sessionToken,
      ]);
      const suffix = safeSnippet ? ` — ${safeSnippet}` : '';
      throw new S3UploadError(
        `S3/R2 upload failed for "${key}" with HTTP ${response.status} ${response.statusText}${suffix}`,
        { statusCode: response.status }
      );
    }

    uploaded.push({
      key,
      relativePath: file.relPath,
      bytes: body.byteLength,
      contentType,
      cacheControl,
      sha256: hash,
      url: objectUrl,
      etag: response.headers.get('etag') ?? undefined,
      dryRun: false,
    });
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
