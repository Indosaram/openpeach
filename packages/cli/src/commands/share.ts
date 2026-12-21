/**
 * @openpeach/cli — Self-Hosted Preview Server & S3/R2 Share Command (`openpeach share`)
 *
 * Two modes:
 *   1. `--serve [--port <n>] [--host <h>] [--base-url <path>] [--coop-coep]`
 *      Builds (if not already a built static preview) and serves under `/previews/<id>/`
 *      via `Bun.serve` with immutable CDN `Cache-Control` headers for content-hashed
 *      assets, `Cache-Control: no-cache` for `index.html`, strict path traversal
 *      protection, and optional COOP/COEP headers.
 *   2. `--upload s3|r2 --bucket <name> [--endpoint <url>] [--region <r>] [--prefix <p>] [--public-url <url>] [--dry-run]`
 *      Builds (if needed) and uploads via pure-Bun Web Crypto AWS SigV4 (`s3-adapter.ts`).
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  DEFAULT_DEVICE_PRESET_ID,
  resolveDevicePreset,
  type DevicePreset,
  type DevicePresetId,
} from '../../../core/src/device-presets.ts';
import {
  parsePreviewManifest,
  PREVIEW_MANIFEST_FILENAME,
  upsertPreviewManifestEntry,
  type PreviewManifestEntry,
  type PreviewManifestV1,
} from '../../../core/src/index.ts';
import { sanitizePreviewId } from '../../../core/src/swiftwasm-runtime.ts';
import {
  buildStaticPreview,
  normalizeBaseUrl,
  StaticBuildError,
  type StaticExportManifest,
} from './build.ts';
import {
  getCacheControlHeader,
  getMimeType,
  getObjectFromS3,
  NO_CACHE_CONTROL,
  putObjectToS3,
  S3UploadError,
  uploadDirectoryToS3,
  type S3UploadResult,
} from '../storage/s3-adapter.ts';

export const MANIFEST_UPDATE_MAX_ATTEMPTS = 3;

export const SHARE_USAGE = `Usage:
  openpeach share <project-or-build-dir> --serve [--port <n>] [--host <h>] [--base-url <path>] [--preview-id <id>] [--device <preset>] [--out <dir>] [--coop-coep] [--update-manifest] [--project <name>] [--branch <name>] [--commit <sha>] [--pr <number>] [--pixel-diff <pct>]
  openpeach share <project-or-build-dir> --upload s3|r2 --bucket <name> [--endpoint <url>] [--region <region>] [--prefix <path>] [--public-url <url>] [--preview-id <id>] [--device <preset>] [--out <dir>] [--update-manifest] [--manifest-key <key>] [--project <name>] [--branch <name>] [--commit <sha>] [--pr <number>] [--pixel-diff <pct>] [--dry-run]`;

export class ShareCommandError extends Error {
  readonly exitCode: number;

  constructor(message: string, exitCode = 1) {
    super(message);
    this.name = 'ShareCommandError';
    this.exitCode = exitCode;
  }
}

export interface ParsedShareArgs {
  targetDir: string;
  mode: 'serve' | 'upload';
  uploadProvider?: 's3' | 'r2';
  port: number;
  host: string;
  baseUrl?: string;
  previewId?: string;
  outDir?: string;
  devicePreset: DevicePreset;
  coopCoep: boolean;
  bucket?: string;
  endpoint?: string;
  region?: string;
  prefix?: string;
  publicUrl?: string;
  dryRun: boolean;
  updateManifest: boolean;
  manifestKey?: string;
  project?: string;
  branch?: string;
  commit?: string;
  pr?: number;
  pixelDiff?: number;
}

export interface PreparedShareBuild {
  outDir: string;
  previewId: string;
  manifest: StaticExportManifest;
  rebuilt: boolean;
}

export interface PreviewServerOptions {
  outDir: string;
  previewId: string;
  port?: number;
  host?: string;
  baseUrl?: string;
  coopCoep?: boolean;
  updateManifest?: boolean;
  manifestEntry?: PreviewManifestEntry;
  manifest?: StaticExportManifest;
  project?: string;
  branch?: string;
  commit?: string;
  pr?: number;
  pixelDiff?: number;
}

export interface RunningPreviewServer {
  server: ReturnType<typeof Bun.serve>;
  host: string;
  port: number;
  mountPath: string;
  url: string;
  previewId: string;
  outDir: string;
  manifestUrl?: string;
  stop: () => void;
}

export interface UpdateRemotePreviewManifestOptions {
  bucket: string;
  manifestKey?: string;
  entry: PreviewManifestEntry;
  endpoint?: string;
  region?: string;
  accessKeyId?: string;
  secretAccessKey?: string;
  sessionToken?: string;
  dryRun?: boolean;
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
  now?: Date;
  maxAttempts?: number;
}

export interface PreviewManifestUpdateResult {
  key: string;
  etag?: string;
  dryRun: boolean;
  attempts: number;
  manifest: PreviewManifestV1;
  /** Newer entry already in previews.json that this (older) share left in place without writing. */
  supersededBy?: PreviewManifestEntry;
}

export interface ShareUploadDeps {
  accessKeyId?: string;
  secretAccessKey?: string;
  sessionToken?: string;
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
  now?: Date;
}

export interface ShareUploadResult extends S3UploadResult {
  manifestUpdate?: PreviewManifestUpdateResult;
}

const VALUE_FLAGS = new Set([
  '--port',
  '--host',
  '--base-url',
  '--preview-id',
  '--device',
  '--out',
  '--upload',
  '--bucket',
  '--endpoint',
  '--region',
  '--prefix',
  '--public-url',
  '--manifest-key',
  '--project',
  '--branch',
  '--commit',
  '--pr',
  '--pixel-diff',
]);

const BOOLEAN_FLAGS = new Set(['--serve', '--coop-coep', '--dry-run', '--update-manifest']);

export function parseShareArgs(cliArgs: string[]): ParsedShareArgs {
  let targetDir: string | undefined;
  let serve = false;
  let coopCoep = false;
  let dryRun = false;
  let updateManifest = false;
  const flagValues = new Map<string, string>();

  for (let i = 0; i < cliArgs.length; i++) {
    const arg = cliArgs[i]!;
    if (BOOLEAN_FLAGS.has(arg)) {
      if (arg === '--serve') serve = true;
      if (arg === '--coop-coep') coopCoep = true;
      if (arg === '--dry-run') dryRun = true;
      if (arg === '--update-manifest') updateManifest = true;
      continue;
    }

    if (VALUE_FLAGS.has(arg)) {
      const next = cliArgs[i + 1];
      if (!next || next.startsWith('-')) {
        throw new ShareCommandError(`Missing value for ${arg}.\n${SHARE_USAGE}`);
      }
      flagValues.set(arg, next);
      i++;
      continue;
    }

    const eqIndex = arg.indexOf('=');
    if (arg.startsWith('--') && eqIndex > 0) {
      const flagName = arg.slice(0, eqIndex);
      if (VALUE_FLAGS.has(flagName)) {
        const value = arg.slice(eqIndex + 1);
        if (!value) {
          throw new ShareCommandError(`Missing value for ${flagName}.\n${SHARE_USAGE}`);
        }
        flagValues.set(flagName, value);
        continue;
      }
    }

    if (arg.startsWith('-')) {
      throw new ShareCommandError(`Unknown option "${arg}".\n${SHARE_USAGE}`);
    }

    if (!targetDir) {
      targetDir = arg;
    } else {
      throw new ShareCommandError(`Unexpected extra argument "${arg}".\n${SHARE_USAGE}`);
    }
  }

  if (!targetDir) {
    throw new ShareCommandError(`Missing <project-or-build-dir> argument.\n${SHARE_USAGE}`);
  }

  const rawUpload = flagValues.get('--upload');
  if (serve && rawUpload) {
    throw new ShareCommandError(
      `Cannot combine --serve and --upload in the same invocation.\n${SHARE_USAGE}`
    );
  }
  if (!serve && !rawUpload) {
    throw new ShareCommandError(
      `Specify either --serve or --upload s3|r2.\n${SHARE_USAGE}`
    );
  }

  let uploadProvider: 's3' | 'r2' | undefined;
  if (rawUpload) {
    const normalized = rawUpload.trim().toLowerCase();
    if (normalized !== 's3' && normalized !== 'r2') {
      throw new ShareCommandError(
        `Unsupported --upload provider "${rawUpload}". Supported providers: s3, r2.`
      );
    }
    uploadProvider = normalized;
  }

  const rawPort = flagValues.get('--port');
  let port = 4173;
  if (rawPort !== undefined) {
    const parsedPort = Number(rawPort);
    if (!Number.isInteger(parsedPort) || parsedPort < 0 || parsedPort > 65535) {
      throw new ShareCommandError(
        `Invalid --port "${rawPort}": must be an integer between 0 and 65535.`
      );
    }
    port = parsedPort;
  }

  const host = flagValues.get('--host')?.trim() || '127.0.0.1';
  const rawBaseUrl = flagValues.get('--base-url');
  let baseUrl: string | undefined;
  if (rawBaseUrl !== undefined) {
    try {
      baseUrl = normalizeBaseUrl(rawBaseUrl);
    } catch (err) {
      throw new ShareCommandError(err instanceof Error ? err.message : String(err));
    }
  }

  const rawPreviewId = flagValues.get('--preview-id');
  const previewId = rawPreviewId ? sanitizePreviewId(rawPreviewId) : undefined;
  const rawDevice = flagValues.get('--device');
  const devicePreset = resolveDevicePreset((rawDevice as DevicePresetId | undefined) ?? DEFAULT_DEVICE_PRESET_ID);
  const rawOut = flagValues.get('--out');
  const outDir = rawOut ? path.resolve(rawOut) : undefined;

  const rawPr = flagValues.get('--pr');
  let pr: number | undefined;
  if (rawPr !== undefined) {
    const parsedPr = Number(rawPr);
    if (!Number.isInteger(parsedPr) || parsedPr < 0) {
      throw new ShareCommandError(
        `Invalid --pr "${rawPr}": must be a non-negative integer.`
      );
    }
    pr = parsedPr;
  }

  const rawPixelDiff = flagValues.get('--pixel-diff');
  let pixelDiff: number | undefined;
  if (rawPixelDiff !== undefined) {
    const parsedPixelDiff = Number(rawPixelDiff);
    if (!rawPixelDiff.trim() || !Number.isFinite(parsedPixelDiff)) {
      throw new ShareCommandError(
        `Invalid --pixel-diff "${rawPixelDiff}": must be a finite number.`
      );
    }
    pixelDiff = parsedPixelDiff;
  }

  const rawManifestKey = flagValues.get('--manifest-key')?.trim();
  const manifestKey = rawManifestKey
    ? rawManifestKey.replace(/\\/g, '/').replace(/^\/+/, '')
    : undefined;

  return {
    targetDir: path.resolve(targetDir),
    mode: serve ? 'serve' : 'upload',
    uploadProvider,
    port,
    host,
    baseUrl,
    previewId,
    outDir,
    devicePreset,
    coopCoep,
    bucket: flagValues.get('--bucket'),
    endpoint: flagValues.get('--endpoint'),
    region: flagValues.get('--region'),
    prefix: flagValues.get('--prefix'),
    publicUrl: flagValues.get('--public-url'),
    dryRun,
    updateManifest,
    manifestKey,
    project: flagValues.get('--project')?.trim() || undefined,
    branch: flagValues.get('--branch')?.trim() || undefined,
    commit: flagValues.get('--commit')?.trim() || undefined,
    pr,
    pixelDiff,
  };
}

function isBuiltStaticPreviewDir(dir: string): boolean {
  return (
    fs.existsSync(path.join(dir, 'index.html')) &&
    fs.existsSync(path.join(dir, 'manifest.json'))
  );
}

export async function prepareShareBuild(options: {
  targetDir: string;
  mode: 'serve' | 'upload';
  outDir?: string;
  baseUrl?: string;
  previewId?: string;
  device?: DevicePreset | DevicePresetId;
}): Promise<PreparedShareBuild> {
  const targetDir = path.resolve(options.targetDir);
  if (!fs.existsSync(targetDir)) {
    throw new ShareCommandError(`Directory does not exist: "${targetDir}".`);
  }
  if (!fs.statSync(targetDir).isDirectory()) {
    throw new ShareCommandError(`Expected a directory, got file: "${targetDir}".`);
  }

  if (isBuiltStaticPreviewDir(targetDir)) {
    let manifest: StaticExportManifest;
    try {
      manifest = JSON.parse(
        fs.readFileSync(path.join(targetDir, 'manifest.json'), 'utf8')
      ) as StaticExportManifest;
    } catch (err) {
      throw new ShareCommandError(
        `Failed to parse existing manifest.json in "${targetDir}": ${err instanceof Error ? err.message : String(err)}`
      );
    }
    const previewId = sanitizePreviewId(
      options.previewId || manifest.previewId || path.basename(targetDir)
    );
    return {
      outDir: targetDir,
      previewId,
      manifest,
      rebuilt: false,
    };
  }

  const previewId = sanitizePreviewId(options.previewId || path.basename(targetDir));
  const effectiveBaseUrl =
    options.baseUrl ?? (options.mode === 'serve' ? `/previews/${previewId}/` : './');

  const outDir =
    options.outDir ??
    fs.mkdtempSync(path.join(os.tmpdir(), `openpeach-share-${previewId}-`));

  try {
    const built = await buildStaticPreview({
      projectDir: targetDir,
      outDir,
      baseUrl: effectiveBaseUrl,
      previewId,
      device: options.device,
    });
    return {
      outDir: built.outDir,
      previewId: built.manifest.previewId,
      manifest: built.manifest,
      rebuilt: true,
    };
  } catch (err) {
    if (err instanceof StaticBuildError) {
      throw new ShareCommandError(err.message, err.exitCode);
    }
    throw new ShareCommandError(err instanceof Error ? err.message : String(err));
  }
}

/**
 * Extracts raw pathname from an HTTP request URL *before* URL normalization so
 * path traversal payloads like `/previews/id/../../etc/passwd` or `%2e%2e`
 * cannot sneak past `new URL()` dot-segment collapsing.
 */
function extractRawPathname(rawUrl: string): string {
  const withoutFragment = rawUrl.split('#', 1)[0] ?? rawUrl;
  const withoutQuery = withoutFragment.split('?', 1)[0] ?? withoutFragment;
  const schemeIdx = withoutQuery.indexOf('://');
  if (schemeIdx >= 0) {
    const pathStart = withoutQuery.indexOf('/', schemeIdx + 3);
    return pathStart >= 0 ? withoutQuery.slice(pathStart) : '/';
  }
  return withoutQuery.startsWith('/') ? withoutQuery : `/${withoutQuery}`;
}

function hasPathTraversalPayload(rawPath: string): boolean {
  if (
    rawPath.includes('\0') ||
    rawPath.includes('\\') ||
    /%00/i.test(rawPath) ||
    /%5c/i.test(rawPath) ||
    /%2e/i.test(rawPath)
  ) {
    return true;
  }
  for (const segment of rawPath.split('/')) {
    if (segment === '..') return true;
  }
  return false;
}

export function resolveMountPath(previewId: string, baseUrl?: string): string {
  if (baseUrl && baseUrl.startsWith('/')) {
    const normalized = normalizeBaseUrl(baseUrl);
    return normalized.endsWith('/') ? normalized : `${normalized}/`;
  }
  return `/previews/${sanitizePreviewId(previewId)}/`;
}

function tryReadStaticManifest(outDir: string): Partial<StaticExportManifest> | null {
  const manifestPath = path.join(outDir, 'manifest.json');
  if (!fs.existsSync(manifestPath)) return null;
  try {
    return JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as Partial<StaticExportManifest>;
  } catch {
    return null;
  }
}

export function buildPreviewManifestEntry(options: {
  previewId: string;
  url: string;
  manifest?: Partial<StaticExportManifest> | null;
  project?: string;
  branch?: string;
  commit?: string;
  pr?: number;
  pixelDiff?: number;
  device?: string;
  now?: Date;
}): PreviewManifestEntry {
  const entry: PreviewManifestEntry = {
    previewId: sanitizePreviewId(options.previewId),
    project: options.project?.trim() || options.manifest?.appName || options.previewId,
    branch: options.branch?.trim() || 'main',
    url: options.url,
    framework: options.manifest?.framework || 'react-native',
    device: options.manifest?.device || options.device || DEFAULT_DEVICE_PRESET_ID,
    updatedAt: (options.now ?? new Date()).toISOString(),
  };

  if (options.commit?.trim()) {
    entry.commitSha = options.commit.trim();
  }
  if (options.pr !== undefined) {
    entry.prNumber = options.pr;
  }
  if (options.pixelDiff !== undefined) {
    entry.pixelDiffPct = options.pixelDiff;
  }

  return entry;
}

/**
 * Finds an existing entry that `upsertPreviewManifestEntry` would replace but that was
 * recorded by a share started after `entry`'s, so an older share never overwrites it.
 */
function findNewerReplacedEntry(
  manifest: PreviewManifestV1 | null,
  entry: PreviewManifestEntry
): PreviewManifestEntry | undefined {
  const incomingTime = Date.parse(entry.updatedAt);
  return manifest?.previews.find(
    (item) =>
      (item.previewId === entry.previewId ||
        (item.project === entry.project && item.branch === entry.branch)) &&
      Date.parse(item.updatedAt) > incomingTime
  );
}

/**
 * S3 conditional-write statuses that mean the manifest changed under us and must be re-read:
 * 412 (ETag / existence precondition failed), 409 ConditionalRequestConflict (write raced
 * another operation), and 404 on an If-Match PUT (the manifest was deleted after our GET).
 */
function isConcurrentManifestWriteConflict(statusCode: number | undefined, sentIfMatch: boolean): boolean {
  return statusCode === 412 || statusCode === 409 || (statusCode === 404 && sentIfMatch);
}

export async function updateRemotePreviewManifest(
  options: UpdateRemotePreviewManifestOptions
): Promise<PreviewManifestUpdateResult> {
  const manifestKey =
    options.manifestKey?.trim().replace(/\\/g, '/').replace(/^\/+/, '') ||
    PREVIEW_MANIFEST_FILENAME;
  const maxAttempts = options.maxAttempts ?? MANIFEST_UPDATE_MAX_ATTEMPTS;

  if (options.dryRun) {
    const merged = upsertPreviewManifestEntry(null, options.entry);
    const body = `${JSON.stringify(merged, null, 2)}\n`;
    const putRes = await putObjectToS3({
      bucket: options.bucket,
      key: manifestKey,
      body,
      contentType: 'application/json; charset=utf-8',
      cacheControl: NO_CACHE_CONTROL,
      ifNoneMatch: '*',
      endpoint: options.endpoint,
      region: options.region,
      accessKeyId: options.accessKeyId,
      secretAccessKey: options.secretAccessKey,
      sessionToken: options.sessionToken,
      dryRun: true,
      env: options.env,
      fetchImpl: options.fetchImpl,
      now: options.now,
    });
    return {
      ...putRes,
      attempts: 1,
      manifest: merged,
    };
  }

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const existing = await getObjectFromS3({
      bucket: options.bucket,
      key: manifestKey,
      endpoint: options.endpoint,
      region: options.region,
      accessKeyId: options.accessKeyId,
      secretAccessKey: options.secretAccessKey,
      sessionToken: options.sessionToken,
      env: options.env,
      fetchImpl: options.fetchImpl,
      now: options.now,
    });

    let currentManifest: PreviewManifestV1 | null = null;
    let etag: string | undefined;

    if (existing.found) {
      let parsedJson: unknown;
      try {
        parsedJson = JSON.parse(existing.body ?? '');
      } catch (err) {
        throw new ShareCommandError(
          `Remote preview manifest "${manifestKey}" contains corrupted JSON: ${err instanceof Error ? err.message : String(err)}. Repair or delete "${manifestKey}" in bucket "${options.bucket}" and retry.`
        );
      }
      try {
        currentManifest = parsePreviewManifest(parsedJson);
      } catch (err) {
        throw new ShareCommandError(
          `Remote preview manifest "${manifestKey}" is invalid: ${err instanceof Error ? err.message : String(err)}. Repair or delete "${manifestKey}" in bucket "${options.bucket}" and retry.`
        );
      }
      if (!existing.etag) {
        throw new ShareCommandError(
          `Remote preview manifest "${manifestKey}" was returned without an ETag, so it cannot be updated safely against concurrent writers. Use an S3/R2 endpoint (and any proxy in front of it) that returns the ETag header on GET.`
        );
      }
      etag = existing.etag;
    }

    const newer = findNewerReplacedEntry(currentManifest, options.entry);
    if (currentManifest && newer) {
      return {
        key: manifestKey,
        etag,
        dryRun: false,
        attempts: attempt,
        manifest: currentManifest,
        supersededBy: newer,
      };
    }

    const merged = upsertPreviewManifestEntry(currentManifest, options.entry);
    const body = `${JSON.stringify(merged, null, 2)}\n`;

    try {
      const putRes = await putObjectToS3({
        bucket: options.bucket,
        key: manifestKey,
        body,
        contentType: 'application/json; charset=utf-8',
        cacheControl: NO_CACHE_CONTROL,
        ...(etag ? { ifMatch: etag } : { ifNoneMatch: '*' }),
        endpoint: options.endpoint,
        region: options.region,
        accessKeyId: options.accessKeyId,
        secretAccessKey: options.secretAccessKey,
        sessionToken: options.sessionToken,
        dryRun: false,
        env: options.env,
        fetchImpl: options.fetchImpl,
        now: options.now,
      });

      return {
        ...putRes,
        attempts: attempt,
        manifest: merged,
      };
    } catch (err) {
      if (err instanceof S3UploadError && isConcurrentManifestWriteConflict(err.statusCode, Boolean(etag))) {
        if (attempt < maxAttempts) {
          continue;
        }
        throw new S3UploadError(
          `Failed to update "${manifestKey}" after ${maxAttempts} attempts due to concurrent modification: ${err.message}`,
          { statusCode: err.statusCode, exitCode: err.exitCode }
        );
      }
      throw err;
    }
  }

  throw new S3UploadError(
    `Failed to update "${manifestKey}" after ${maxAttempts} attempts.`,
    { statusCode: 412 }
  );
}

export function startPreviewServer(options: PreviewServerOptions): RunningPreviewServer {
  const outDir = path.resolve(options.outDir);
  if (!fs.existsSync(outDir) || !fs.statSync(outDir).isDirectory()) {
    throw new ShareCommandError(`Preview directory does not exist: "${outDir}".`);
  }

  const realRootDir = fs.realpathSync(outDir);
  const previewId = sanitizePreviewId(options.previewId);
  const mountPath = resolveMountPath(previewId, options.baseUrl);
  const mountPathNoSlash = mountPath.length > 1 ? mountPath.slice(0, -1) : mountPath;
  const host = options.host ?? '127.0.0.1';
  const port = options.port ?? 4173;
  const coopCoep = Boolean(options.coopCoep);

  let servedManifestJson: string | null = null;
  if (options.updateManifest) {
    const staticManifest = options.manifest ?? tryReadStaticManifest(realRootDir);
    const entry =
      options.manifestEntry ??
      buildPreviewManifestEntry({
        previewId,
        url: mountPath,
        manifest: staticManifest,
        project: options.project,
        branch: options.branch ?? 'local',
        commit: options.commit,
        pr: options.pr,
        pixelDiff: options.pixelDiff,
      });
    const manifestDoc = upsertPreviewManifestEntry(null, entry);
    servedManifestJson = `${JSON.stringify(manifestDoc, null, 2)}\n`;
  }

  const server = Bun.serve({
    hostname: host,
    port,
    fetch(req) {
      const rawPath = extractRawPathname(req.url);
      if (hasPathTraversalPayload(rawPath)) {
        return new Response('Bad Request: path traversal is not allowed', {
          status: 400,
          headers: { 'Content-Type': 'text/plain; charset=utf-8' },
        });
      }

      let decodedPath: string;
      try {
        decodedPath = decodeURIComponent(rawPath);
      } catch {
        return new Response('Bad Request: malformed URL encoding', {
          status: 400,
          headers: { 'Content-Type': 'text/plain; charset=utf-8' },
        });
      }

      if (hasPathTraversalPayload(decodedPath)) {
        return new Response('Bad Request: path traversal is not allowed', {
          status: 400,
          headers: { 'Content-Type': 'text/plain; charset=utf-8' },
        });
      }

      if (
        servedManifestJson !== null &&
        (decodedPath === `/${PREVIEW_MANIFEST_FILENAME}` ||
          decodedPath === `${mountPath}${PREVIEW_MANIFEST_FILENAME}`)
      ) {
        const manifestCorsHeaders: Record<string, string> = {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
          'Access-Control-Allow-Headers': 'Accept, Cache-Control',
          'Cross-Origin-Resource-Policy': 'cross-origin',
        };
        if (req.headers.get('access-control-request-private-network') === 'true') {
          manifestCorsHeaders['Access-Control-Allow-Private-Network'] = 'true';
        }
        if (req.method === 'OPTIONS') {
          const existingVary = manifestCorsHeaders.Vary;
          const varyHeader = existingVary
            ? `${existingVary}, Access-Control-Request-Private-Network`
            : 'Access-Control-Request-Private-Network';
          return new Response(null, {
            status: 204,
            headers: {
              ...manifestCorsHeaders,
              Vary: varyHeader,
              'Cache-Control': 'no-store',
            },
          });
        }
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          return new Response('Method Not Allowed', {
            status: 405,
            headers: { Allow: 'GET, HEAD, OPTIONS', ...manifestCorsHeaders },
          });
        }
        const manifestHeaders: Record<string, string> = {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': NO_CACHE_CONTROL,
          'X-Content-Type-Options': 'nosniff',
          'Content-Length': String(Buffer.byteLength(servedManifestJson, 'utf8')),
          ...manifestCorsHeaders,
        };
        if (coopCoep) {
          manifestHeaders['Cross-Origin-Opener-Policy'] = 'same-origin';
          manifestHeaders['Cross-Origin-Embedder-Policy'] = 'require-corp';
        }
        if (req.method === 'HEAD') {
          return new Response(null, { status: 200, headers: manifestHeaders });
        }
        return new Response(servedManifestJson, { status: 200, headers: manifestHeaders });
      }

      if (req.method !== 'GET' && req.method !== 'HEAD') {
        return new Response('Method Not Allowed', {
          status: 405,
          headers: { Allow: 'GET, HEAD' },
        });
      }

      if (decodedPath === '/' || decodedPath === mountPathNoSlash) {
        return new Response(null, {
          status: 302,
          headers: { Location: mountPath },
        });
      }

      if (!decodedPath.startsWith(mountPath)) {
        return new Response('Not Found', {
          status: 404,
          headers: { 'Content-Type': 'text/plain; charset=utf-8' },
        });
      }

      let relPath = decodedPath.slice(mountPath.length);
      if (!relPath || relPath.endsWith('/')) {
        relPath = `${relPath}index.html`;
      }

      const resolvedCandidate = path.resolve(realRootDir, relPath);
      if (
        resolvedCandidate !== realRootDir &&
        !resolvedCandidate.startsWith(`${realRootDir}${path.sep}`)
      ) {
        return new Response('Forbidden', {
          status: 403,
          headers: { 'Content-Type': 'text/plain; charset=utf-8' },
        });
      }

      if (!fs.existsSync(resolvedCandidate)) {
        return new Response('Not Found', {
          status: 404,
          headers: { 'Content-Type': 'text/plain; charset=utf-8' },
        });
      }

      let realFilePath: string;
      try {
        realFilePath = fs.realpathSync(resolvedCandidate);
      } catch {
        return new Response('Not Found', {
          status: 404,
          headers: { 'Content-Type': 'text/plain; charset=utf-8' },
        });
      }

      if (
        realFilePath !== realRootDir &&
        !realFilePath.startsWith(`${realRootDir}${path.sep}`)
      ) {
        return new Response('Forbidden', {
          status: 403,
          headers: { 'Content-Type': 'text/plain; charset=utf-8' },
        });
      }

      const stat = fs.statSync(realFilePath);
      if (!stat.isFile()) {
        return new Response('Not Found', {
          status: 404,
          headers: { 'Content-Type': 'text/plain; charset=utf-8' },
        });
      }

      const isRootIndexHtml = servedManifestJson !== null && relPath === 'index.html';
      let injectedHtmlBody: string | null = null;
      if (isRootIndexHtml) {
        const rawHtml = fs.readFileSync(realFilePath, 'utf8');
        const manifestConfigScript = `<script>window.__OPENPEACH_CONSOLE_CONFIG__=Object.assign({},window.__OPENPEACH_CONSOLE_CONFIG__,{manifestUrl:${JSON.stringify(`/${PREVIEW_MANIFEST_FILENAME}`)}});</script>`;
        injectedHtmlBody = rawHtml.includes('</head>')
          ? rawHtml.replace('</head>', `${manifestConfigScript}</head>`)
          : `${manifestConfigScript}${rawHtml}`;
      }

      const headers: Record<string, string> = {
        'Content-Type': getMimeType(relPath),
        'Cache-Control': getCacheControlHeader(relPath),
        'X-Content-Type-Options': 'nosniff',
        'Content-Length': String(
          injectedHtmlBody !== null ? Buffer.byteLength(injectedHtmlBody, 'utf8') : stat.size
        ),
      };

      if (coopCoep) {
        headers['Cross-Origin-Opener-Policy'] = 'same-origin';
        headers['Cross-Origin-Embedder-Policy'] = 'require-corp';
      }

      if (req.method === 'HEAD') {
        return new Response(null, { status: 200, headers });
      }

      if (injectedHtmlBody !== null) {
        return new Response(injectedHtmlBody, { status: 200, headers });
      }

      return new Response(Bun.file(realFilePath), { status: 200, headers });
    },
  });

  const actualPort = server.port ?? port;
  const displayHost = host === '0.0.0.0' ? 'localhost' : host;
  const url = `http://${displayHost}:${actualPort}${mountPath}`;
  const manifestUrl =
    servedManifestJson !== null
      ? `http://${displayHost}:${actualPort}/${PREVIEW_MANIFEST_FILENAME}`
      : undefined;

  return {
    server,
    host,
    port: actualPort,
    mountPath,
    url,
    previewId,
    outDir,
    manifestUrl,
    stop: () => {
      server.stop(true);
    },
  };
}

export async function runShareUpload(
  parsed: ParsedShareArgs,
  prepared: PreparedShareBuild,
  deps: ShareUploadDeps = {}
): Promise<ShareUploadResult> {
  if (!parsed.bucket) {
    throw new ShareCommandError(
      `Missing required --bucket <name> for --upload ${parsed.uploadProvider}.\n${SHARE_USAGE}`
    );
  }

  const startedAt = deps.now ?? new Date();
  const prefix = parsed.prefix ?? `previews/${prepared.previewId}`;
  const uploadResult = await uploadDirectoryToS3({
    sourceDir: prepared.outDir,
    bucket: parsed.bucket,
    prefix,
    endpoint: parsed.endpoint,
    region: parsed.region,
    publicUrl: parsed.publicUrl,
    dryRun: parsed.dryRun,
    accessKeyId: deps.accessKeyId,
    secretAccessKey: deps.secretAccessKey,
    sessionToken: deps.sessionToken,
    env: deps.env,
    fetchImpl: deps.fetchImpl,
    now: deps.now,
  });

  if (!parsed.updateManifest) {
    return uploadResult;
  }

  const entry = buildPreviewManifestEntry({
    previewId: prepared.previewId,
    url: uploadResult.publicUrl,
    manifest: prepared.manifest,
    project: parsed.project,
    branch: parsed.branch,
    commit: parsed.commit,
    pr: parsed.pr,
    pixelDiff: parsed.pixelDiff,
    device: parsed.devicePreset.id,
    now: startedAt,
  });

  const manifestUpdate = await updateRemotePreviewManifest({
    bucket: parsed.bucket,
    manifestKey: parsed.manifestKey,
    entry,
    endpoint: parsed.endpoint,
    region: parsed.region,
    accessKeyId: deps.accessKeyId,
    secretAccessKey: deps.secretAccessKey,
    sessionToken: deps.sessionToken,
    dryRun: parsed.dryRun,
    env: deps.env,
    fetchImpl: deps.fetchImpl,
    now: deps.now,
  });

  return {
    ...uploadResult,
    manifestUpdate,
  };
}

export async function runShareCommand(cliArgs: string[]): Promise<void> {
  try {
    const parsed = parseShareArgs(cliArgs);
    const prepared = await prepareShareBuild({
      targetDir: parsed.targetDir,
      mode: parsed.mode,
      outDir: parsed.outDir,
      baseUrl: parsed.baseUrl,
      previewId: parsed.previewId,
      device: parsed.devicePreset,
    });

    if (parsed.mode === 'serve') {
      const running = startPreviewServer({
        outDir: prepared.outDir,
        previewId: prepared.previewId,
        port: parsed.port,
        host: parsed.host,
        baseUrl: parsed.baseUrl,
        coopCoep: parsed.coopCoep,
        updateManifest: parsed.updateManifest,
        manifest: prepared.manifest,
        project: parsed.project,
        branch: parsed.branch,
        commit: parsed.commit,
        pr: parsed.pr,
        pixelDiff: parsed.pixelDiff,
      });

      const manifestLine = running.manifestUrl ? `\n  Manifest:   ${running.manifestUrl}` : '';
      console.log(
        `OpenPeach preview server ready:\n` +
          `  URL:        ${running.url}\n` +
          `  Preview ID: ${running.previewId}\n` +
          `  Directory:  ${running.outDir}\n` +
          `  COOP/COEP:  ${parsed.coopCoep ? 'enabled' : 'disabled'}` +
          manifestLine
      );
      return;
    }

    const result = await runShareUpload(parsed, prepared);
    const actionLabel = result.dryRun ? 'Dry-run upload plan' : 'Uploaded OpenPeach preview';
    const manifestLine = result.manifestUpdate
      ? `\n  Manifest:   ${result.manifestUpdate.key} (${result.manifestUpdate.dryRun ? 'dry-run' : result.manifestUpdate.supersededBy ? `kept newer entry from ${result.manifestUpdate.supersededBy.updatedAt}` : `updated in ${result.manifestUpdate.attempts} attempt(s)`})`
      : '';
    console.log(
      `${actionLabel} (${parsed.uploadProvider?.toUpperCase()}):\n` +
        `  Bucket:     ${result.bucket}\n` +
        `  Prefix:     ${result.prefix || '(root)'}\n` +
        `  Endpoint:   ${result.endpoint}\n` +
        `  Files:      ${result.uploaded.length} (${result.totalBytes} bytes)\n` +
        `  Public URL: ${result.publicUrl}` +
        manifestLine
    );
  } catch (err) {
    if (err instanceof ShareCommandError || err instanceof S3UploadError) {
      console.error(`Error: ${err.message}`);
      process.exit(err.exitCode);
    }
    console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}
