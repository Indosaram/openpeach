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
  S3UploadError,
  uploadDirectoryToS3,
  type S3UploadResult,
} from '../storage/s3-adapter.ts';

export const SHARE_USAGE = `Usage:
  openpeach share <project-or-build-dir> --serve [--port <n>] [--host <h>] [--base-url <path>] [--preview-id <id>] [--device <preset>] [--out <dir>] [--coop-coep]
  openpeach share <project-or-build-dir> --upload s3|r2 --bucket <name> [--endpoint <url>] [--region <region>] [--prefix <path>] [--public-url <url>] [--preview-id <id>] [--device <preset>] [--out <dir>] [--dry-run]`;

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
}

export interface RunningPreviewServer {
  server: ReturnType<typeof Bun.serve>;
  host: string;
  port: number;
  mountPath: string;
  url: string;
  previewId: string;
  outDir: string;
  stop: () => void;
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
]);

const BOOLEAN_FLAGS = new Set(['--serve', '--coop-coep', '--dry-run']);

export function parseShareArgs(cliArgs: string[]): ParsedShareArgs {
  let targetDir: string | undefined;
  let serve = false;
  let coopCoep = false;
  let dryRun = false;
  const flagValues = new Map<string, string>();

  for (let i = 0; i < cliArgs.length; i++) {
    const arg = cliArgs[i]!;
    if (BOOLEAN_FLAGS.has(arg)) {
      if (arg === '--serve') serve = true;
      if (arg === '--coop-coep') coopCoep = true;
      if (arg === '--dry-run') dryRun = true;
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

  const server = Bun.serve({
    hostname: host,
    port,
    fetch(req) {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        return new Response('Method Not Allowed', {
          status: 405,
          headers: { Allow: 'GET, HEAD' },
        });
      }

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

      const headers: Record<string, string> = {
        'Content-Type': getMimeType(relPath),
        'Cache-Control': getCacheControlHeader(relPath),
        'X-Content-Type-Options': 'nosniff',
        'Content-Length': String(stat.size),
      };

      if (coopCoep) {
        headers['Cross-Origin-Opener-Policy'] = 'same-origin';
        headers['Cross-Origin-Embedder-Policy'] = 'require-corp';
      }

      if (req.method === 'HEAD') {
        return new Response(null, { status: 200, headers });
      }

      return new Response(Bun.file(realFilePath), { status: 200, headers });
    },
  });

  const actualPort = server.port ?? port;
  const displayHost = host === '0.0.0.0' ? 'localhost' : host;
  const url = `http://${displayHost}:${actualPort}${mountPath}`;

  return {
    server,
    host,
    port: actualPort,
    mountPath,
    url,
    previewId,
    outDir,
    stop: () => {
      server.stop(true);
    },
  };
}

export async function runShareUpload(
  parsed: ParsedShareArgs,
  prepared: PreparedShareBuild
): Promise<S3UploadResult> {
  if (!parsed.bucket) {
    throw new ShareCommandError(
      `Missing required --bucket <name> for --upload ${parsed.uploadProvider}.\n${SHARE_USAGE}`
    );
  }

  const prefix = parsed.prefix ?? `previews/${prepared.previewId}`;
  return uploadDirectoryToS3({
    sourceDir: prepared.outDir,
    bucket: parsed.bucket,
    prefix,
    endpoint: parsed.endpoint,
    region: parsed.region,
    publicUrl: parsed.publicUrl,
    dryRun: parsed.dryRun,
  });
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
      });

      console.log(
        `OpenPeach preview server ready:\n` +
          `  URL:        ${running.url}\n` +
          `  Preview ID: ${running.previewId}\n` +
          `  Directory:  ${running.outDir}\n` +
          `  COOP/COEP:  ${parsed.coopCoep ? 'enabled' : 'disabled'}`
      );
      return;
    }

    const result = await runShareUpload(parsed, prepared);
    const actionLabel = result.dryRun ? 'Dry-run upload plan' : 'Uploaded OpenPeach preview';
    console.log(
      `${actionLabel} (${parsed.uploadProvider?.toUpperCase()}):\n` +
        `  Bucket:     ${result.bucket}\n` +
        `  Prefix:     ${result.prefix || '(root)'}\n` +
        `  Endpoint:   ${result.endpoint}\n` +
        `  Files:      ${result.uploaded.length} (${result.totalBytes} bytes)\n` +
        `  Public URL: ${result.publicUrl}`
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
