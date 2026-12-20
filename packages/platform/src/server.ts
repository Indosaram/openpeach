/**
 * @openpeach/platform — Managed & Self-Hosted Control Plane Server
 *
 * Architecture:
 *  - Tier 1 (Zero-VM Browser Previews, ~95% of traffic, zero Mac cost):
 *      POST /api/v1/previews -> extracts workspace tar.gz -> builds static preview
 *      via `buildStaticPreview` with shared immutable runtime (`/_openpeach_shared/`)
 *      -> serves immediately at `/p/<previewId>/` (identical UX to local build).
 *  - Tier 2 (Metered Native iOS / Real-iPhone Builds via private XenoCI/Local Worker):
 *      POST /api/v1/previews/:id/native-build -> enforces tenant auth, hourly rate
 *      limit, macSeconds credit balance, and Apple credentials (for TestFlight) ->
 *      forwards workspace archive to private `openpeach worker` using server-side
 *      `workerToken` (never exposed to browsers) -> streams NDJSON progress and
 *      proxies artifacts (`screenshot.png`, `device-build.zip`) with tenant isolation
 *      -> deducts actual `macSecondsUsed` on completion.
 */

import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { buildStaticPreview } from '../../cli/src/commands/build.ts';
import {
  ArchiveSecurityError,
  extractSafeTarGz,
  packFilteredProjectArchive,
} from '../../qa/src/archive.ts';
import {
  PlatformStore,
  type NativeBuildMode,
  type NativeJobRecord,
  type PreviewRecord,
  type TenantRecord,
} from './store.ts';

export type PlatformMode = 'self-hosted' | 'managed';

export interface PlatformServerOptions {
  host?: string;
  port?: number;
  mode?: PlatformMode;
  dataDir: string;
  workspaceRoot?: string;
  masterKey: string;
  workerUrl?: string;
  workerToken?: string;
  maxUploadBytes?: number;
}

export interface RunningPlatformServer {
  server: ReturnType<typeof Bun.serve>;
  url: string;
  host: string;
  port: number;
  mode: PlatformMode;
  store: PlatformStore;
  stop: () => void;
}

const DEFAULT_MAX_UPLOAD_BYTES = 100 * 1024 * 1024;
const ONE_HOUR_MS = 60 * 60 * 1000;
const SAFE_ID_RE = /^[a-zA-Z0-9_-]{3,80}$/;
const SAFE_ARTIFACT_RE = /^[a-zA-Z0-9._-]{1,128}$/;

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

function guessMime(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  switch (ext) {
    case '.html':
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
    case '.png':
      return 'image/png';
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg';
    case '.svg':
      return 'image/svg+xml';
    case '.ttf':
      return 'font/ttf';
    case '.otf':
      return 'font/otf';
    case '.woff2':
      return 'font/woff2';
    case '.zip':
      return 'application/zip';
    default:
      return 'application/octet-stream';
  }
}

function serveStaticFile(rootDir: string, relPath: string, immutable: boolean): Response | null {
  const cleanRel = relPath.replace(/^\/+/, '') || 'index.html';
  const resolvedRoot = path.resolve(rootDir);
  const candidate = path.resolve(resolvedRoot, cleanRel);
  if (candidate !== resolvedRoot && !candidate.startsWith(resolvedRoot + path.sep)) {
    return new Response('Forbidden', { status: 403 });
  }
  if (!fs.existsSync(candidate)) return null;
  const stat = fs.statSync(candidate);
  const filePath = stat.isDirectory() ? path.join(candidate, 'index.html') : candidate;
  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) return null;

  const isHtmlOrManifest =
    filePath.endsWith('.html') || path.basename(filePath) === 'manifest.json';
  const cacheControl =
    immutable && !isHtmlOrManifest
      ? 'public, max-age=31536000, immutable'
      : 'public, max-age=0, must-revalidate';

  return new Response(Bun.file(filePath), {
    status: 200,
    headers: {
      'content-type': guessMime(filePath),
      'cache-control': cacheControl,
    },
  });
}

function extractBearerToken(req: Request): string | undefined {
  const header = req.headers.get('authorization');
  if (!header) return undefined;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match?.[1]?.trim();
}

export function startPlatformServer(options: PlatformServerOptions): RunningPlatformServer {
  const host = options.host ?? '127.0.0.1';
  const port = options.port ?? 4800;
  const mode: PlatformMode = options.mode ?? 'managed';
  const workspaceRoot = options.workspaceRoot ?? path.resolve(import.meta.dir, '../../..');
  const dataDir = path.resolve(options.dataDir);
  const sharedAssetsDir = path.join(dataDir, 'shared-assets');
  const previewsDir = path.join(dataDir, 'previews');
  const sourcesDir = path.join(dataDir, 'sources');
  const dbPath = path.join(dataDir, 'platform.sqlite');
  const maxUploadBytes = options.maxUploadBytes ?? DEFAULT_MAX_UPLOAD_BYTES;
  const workerUrl = options.workerUrl?.replace(/\/+$/, '');
  const workerToken = options.workerToken;

  fs.mkdirSync(sharedAssetsDir, { recursive: true });
  fs.mkdirSync(previewsDir, { recursive: true });
  fs.mkdirSync(sourcesDir, { recursive: true });

  const store = new PlatformStore(dbPath, options.masterKey);

  const requireTenant = (req: Request): TenantRecord | Response => {
    const token = extractBearerToken(req);
    const tenant = store.authenticateTenant(token);
    if (!tenant) {
      return jsonResponse({ error: 'Unauthorized: invalid or missing Bearer API key' }, 401);
    }
    return tenant;
  };

  const handleRequest = async (req: Request): Promise<Response> => {
    const url = new URL(req.url);
    const { pathname } = url;
    const method = req.method.toUpperCase();

    // 1. Public health
    if (method === 'GET' && pathname === '/healthz') {
      return jsonResponse({
        ok: true,
        mode,
        workerConfigured: Boolean(workerUrl && workerToken),
      });
    }

    // 2. Shared immutable runtime assets (`/_openpeach_shared/*`)
    if ((method === 'GET' || method === 'HEAD') && pathname.startsWith('/_openpeach_shared/')) {
      const rel = pathname.slice('/_openpeach_shared/'.length);
      const res = serveStaticFile(sharedAssetsDir, rel, true);
      return res ?? new Response('Not Found', { status: 404 });
    }

    // 3. Hosted Zero-VM static previews (`/p/<previewId>/*`)
    const previewRoute = /^\/p\/([^/]+)(\/.*)?$/.exec(pathname);
    if ((method === 'GET' || method === 'HEAD') && previewRoute) {
      const previewId = previewRoute[1]!;
      const subPath = previewRoute[2] ?? '/';
      if (!SAFE_ID_RE.test(previewId)) {
        return new Response('Bad Request', { status: 400 });
      }
      const record = store.getPreview(previewId);
      if (!record || record.status !== 'ready') {
        return new Response('Preview Not Found', { status: 404 });
      }
      const isHashedAsset = subPath.startsWith('/assets/') || subPath.startsWith('/canvaskit/');
      const res = serveStaticFile(record.previewPath, subPath, isHashedAsset);
      return res ?? new Response('Not Found', { status: 404 });
    }

    // 4. Authenticated tenant profile & quota (`GET /api/v1/me`)
    if (method === 'GET' && pathname === '/api/v1/me') {
      const tenantOrRes = requireTenant(req);
      if (tenantOrRes instanceof Response) return tenantOrRes;
      const appleCreds = store.getAppleCredentialsMeta(tenantOrRes.id);
      return jsonResponse({
        tenant: tenantOrRes,
        appleSigningConfigured: Boolean(appleCreds),
        appleCredentials: appleCreds,
        nativeWorkerAvailable: Boolean(workerUrl && workerToken),
      });
    }

    // 5. Register/update encrypted Apple App Store Connect credentials (`PUT /api/v1/apple-credentials`)
    if (method === 'PUT' && pathname === '/api/v1/apple-credentials') {
      const tenantOrRes = requireTenant(req);
      if (tenantOrRes instanceof Response) return tenantOrRes;
      let body: Record<string, unknown>;
      try {
        body = (await req.json()) as Record<string, unknown>;
      } catch {
        return jsonResponse({ error: 'Invalid JSON body' }, 400);
      }
      const issuerId = typeof body.issuerId === 'string' ? body.issuerId.trim() : '';
      const keyId = typeof body.keyId === 'string' ? body.keyId.trim() : '';
      const privateKeyPem = typeof body.privateKeyPem === 'string' ? body.privateKeyPem.trim() : '';
      const teamId = typeof body.teamId === 'string' ? body.teamId.trim() : undefined;
      if (!issuerId || !keyId || !privateKeyPem) {
        return jsonResponse(
          { error: 'issuerId, keyId, and privateKeyPem are required' },
          400
        );
      }
      const meta = store.saveAppleCredentials(tenantOrRes.id, {
        issuerId,
        keyId,
        privateKeyPem,
        teamId,
      });
      return jsonResponse({ ok: true, appleCredentials: meta }, 200);
    }

    // 6. List tenant previews (`GET /api/v1/previews`)
    if (method === 'GET' && pathname === '/api/v1/previews') {
      const tenantOrRes = requireTenant(req);
      if (tenantOrRes instanceof Response) return tenantOrRes;
      const previews = store.listPreviews(tenantOrRes.id).map((p) => ({
        ...p,
        previewUrl: `/p/${p.id}/`,
      }));
      return jsonResponse({ previews });
    }

    // 7. Create & build Zero-VM static preview (`POST /api/v1/previews`)
    if (method === 'POST' && pathname === '/api/v1/previews') {
      const tenantOrRes = requireTenant(req);
      if (tenantOrRes instanceof Response) return tenantOrRes;

      let form: FormData;
      try {
        form = await req.formData();
      } catch {
        return jsonResponse({ error: 'Expected multipart/form-data with "archive"' }, 400);
      }
      const archiveField = form.get('archive');
      if (!(archiveField instanceof Blob)) {
        return jsonResponse({ error: 'Missing required multipart file field "archive"' }, 400);
      }
      if (archiveField.size > maxUploadBytes) {
        return jsonResponse({ error: 'Archive exceeds maximum upload size' }, 413);
      }
      const rawName = form.get('name');
      const appName =
        typeof rawName === 'string' && rawName.trim() ? rawName.trim().slice(0, 80) : 'app-preview';

      const previewId = `prv_${randomBytes(6).toString('hex')}`;
      const srcDir = path.join(sourcesDir, previewId);
      const outDir = path.join(previewsDir, previewId);
      fs.mkdirSync(srcDir, { recursive: true });

      const archiveBytes = new Uint8Array(await archiveField.arrayBuffer());
      let contentHash: string;
      try {
        const extracted = await extractSafeTarGz(archiveBytes, srcDir);
        contentHash = extracted.contentHash;
      } catch (err) {
        fs.rmSync(srcDir, { recursive: true, force: true });
        const status = err instanceof ArchiveSecurityError ? 400 : 500;
        return jsonResponse(
          { error: err instanceof Error ? err.message : 'Failed to extract archive' },
          status
        );
      }

      const startedAt = performance.now();
      try {
        const built = await buildStaticPreview({
          projectDir: srcDir,
          outDir,
          workspaceRoot,
          baseUrl: `/p/${previewId}/`,
          sharedAssetsDir,
          sharedAssetsUrl: '/_openpeach_shared/',
        });
        const buildMs = Math.round(performance.now() - startedAt);
        const manifestPath = path.join(outDir, 'manifest.json');
        const manifest = fs.existsSync(manifestPath)
          ? (JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
              framework?: string;
              bundleBytes?: number;
            })
          : {};
        const record: PreviewRecord = {
          id: previewId,
          tenantId: tenantOrRes.id,
          name: appName,
          framework: manifest.framework ?? built.platform,
          status: 'ready',
          contentHash,
          previewPath: outDir,
          bundleBytes: manifest.bundleBytes ?? 0,
          buildMs,
          error: null,
          createdAt: Date.now(),
        };
        store.savePreview(record);
        return jsonResponse(
          {
            preview: {
              ...record,
              previewUrl: `/p/${previewId}/`,
            },
          },
          201
        );
      } catch (err) {
        const buildMs = Math.round(performance.now() - startedAt);
        const message = err instanceof Error ? err.message : String(err);
        store.savePreview({
          id: previewId,
          tenantId: tenantOrRes.id,
          name: appName,
          framework: 'unknown',
          status: 'failed',
          contentHash,
          previewPath: outDir,
          bundleBytes: 0,
          buildMs,
          error: message,
          createdAt: Date.now(),
        });
        return jsonResponse({ error: `Preview build failed: ${message}`, previewId }, 422);
      }
    }

    // 8. Trigger metered native/real-iPhone build (`POST /api/v1/previews/:id/native-build`)
    const nativeTriggerMatch = /^\/api\/v1\/previews\/([^/]+)\/native-build$/.exec(pathname);
    if (method === 'POST' && nativeTriggerMatch) {
      const tenantOrRes = requireTenant(req);
      if (tenantOrRes instanceof Response) return tenantOrRes;
      const previewId = nativeTriggerMatch[1]!;
      const preview = store.getPreview(previewId);
      if (!preview) {
        return jsonResponse({ error: 'Preview not found' }, 404);
      }
      if (preview.tenantId !== tenantOrRes.id) {
        return jsonResponse({ error: 'Forbidden: preview belongs to another tenant' }, 403);
      }
      if (!workerUrl || !workerToken) {
        return jsonResponse(
          { error: 'Native build worker is not configured on this platform instance' },
          503
        );
      }

      // Rate-limit & credit enforcement before touching XenoCI
      const recentJobs = store.countRecentNativeJobs(tenantOrRes.id, ONE_HOUR_MS);
      if (recentJobs >= tenantOrRes.rateLimitPerHour) {
        return jsonResponse(
          {
            error: `Rate limit exceeded (${tenantOrRes.rateLimitPerHour} native builds/hour)`,
          },
          429
        );
      }
      if (tenantOrRes.plan !== 'self-hosted' && tenantOrRes.macSecondsBalance <= 0) {
        return jsonResponse(
          {
            error: 'Insufficient Mac build credits. Top up credits to run native iOS builds.',
            macSecondsBalance: tenantOrRes.macSecondsBalance,
          },
          402
        );
      }

      let body: Record<string, unknown> = {};
      try {
        const text = await req.text();
        if (text.trim()) body = JSON.parse(text) as Record<string, unknown>;
      } catch {
        return jsonResponse({ error: 'Invalid JSON body' }, 400);
      }

      const buildMode: NativeBuildMode =
        body.mode === 'device-build' || body.mode === 'testflight' || body.mode === 'simulator'
          ? body.mode
          : 'simulator';

      // TestFlight requires the tenant's own Apple Developer credentials (never platform cert)
      if (buildMode === 'testflight' && !store.getAppleCredentialsMeta(tenantOrRes.id)) {
        return jsonResponse(
          {
            error:
              'TestFlight builds require your Apple App Store Connect API key. Register it via PUT /api/v1/apple-credentials first.',
          },
          422
        );
      }

      const srcDir = path.join(sourcesDir, previewId);
      if (!fs.existsSync(srcDir)) {
        return jsonResponse({ error: 'Preview source workspace no longer exists' }, 410);
      }

      const jobId = `job_${randomBytes(6).toString('hex')}`;
      const tmpArchive = path.join(dataDir, `upload-${jobId}.tar.gz`);
      try {
        const packed = await packFilteredProjectArchive(srcDir, tmpArchive);
        const archiveBytes = new Uint8Array(fs.readFileSync(packed.archivePath));
        const form = new FormData();
        form.set(
          'metadata',
          JSON.stringify({
            contentHash: packed.contentHash,
            request: {
              platform: 'ios',
              profile: false,
              scheme: typeof body.scheme === 'string' ? body.scheme : undefined,
              device: typeof body.device === 'string' ? body.device : undefined,
              deviceBuild: buildMode === 'device-build',
              shipToTestFlight: buildMode === 'testflight',
            },
          })
        );
        form.set(
          'archive',
          new Blob([archiveBytes], { type: 'application/gzip' }),
          'workspace.tar.gz'
        );

        const workerRes = await fetch(`${workerUrl}/v1/jobs`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${workerToken}` },
          body: form,
        });
        const workerJson = (await workerRes.json()) as { jobId?: string; error?: string };
        if (!workerRes.ok || !workerJson.jobId) {
          return jsonResponse(
            { error: workerJson.error ?? `Worker rejected job (${workerRes.status})` },
            502
          );
        }

        const jobRecord: NativeJobRecord = {
          id: jobId,
          tenantId: tenantOrRes.id,
          previewId,
          mode: buildMode,
          status: 'running',
          workerJobId: workerJson.jobId,
          macSecondsUsed: 0,
          artifacts: [],
          error: null,
          createdAt: Date.now(),
          completedAt: null,
        };
        store.saveNativeJob(jobRecord);

        return jsonResponse(
          {
            job: jobRecord,
            streamUrl: `/api/v1/native-jobs/${jobId}/stream`,
          },
          202
        );
      } finally {
        fs.rmSync(tmpArchive, { force: true });
      }
    }

    // 9. Get native job status (`GET /api/v1/native-jobs/:id`)
    const jobStatusMatch = /^\/api\/v1\/native-jobs\/([^/]+)$/.exec(pathname);
    if (method === 'GET' && jobStatusMatch) {
      const tenantOrRes = requireTenant(req);
      if (tenantOrRes instanceof Response) return tenantOrRes;
      const job = store.getNativeJob(jobStatusMatch[1]!);
      if (!job) return jsonResponse({ error: 'Job not found' }, 404);
      if (job.tenantId !== tenantOrRes.id) {
        return jsonResponse({ error: 'Forbidden: job belongs to another tenant' }, 403);
      }
      return jsonResponse({ job });
    }

    // 10. Stream native job NDJSON & meter macSeconds on completion (`GET /api/v1/native-jobs/:id/stream`)
    const jobStreamMatch = /^\/api\/v1\/native-jobs\/([^/]+)\/stream$/.exec(pathname);
    if (method === 'GET' && jobStreamMatch) {
      const tenantOrRes = requireTenant(req);
      if (tenantOrRes instanceof Response) return tenantOrRes;
      const job = store.getNativeJob(jobStreamMatch[1]!);
      if (!job) return jsonResponse({ error: 'Job not found' }, 404);
      if (job.tenantId !== tenantOrRes.id) {
        return jsonResponse({ error: 'Forbidden: job belongs to another tenant' }, 403);
      }
      if (!workerUrl || !workerToken || !job.workerJobId) {
        return jsonResponse({ error: 'Worker stream unavailable' }, 503);
      }

      const upstream = await fetch(`${workerUrl}/v1/jobs/${job.workerJobId}/stream`, {
        headers: { Authorization: `Bearer ${workerToken}` },
      });
      if (!upstream.ok) {
        return jsonResponse({ error: `Worker stream failed (${upstream.status})` }, 502);
      }
      const ndjsonText = await upstream.text();
      // Meter macSecondsUsed and persist discovered artifacts once when terminal event arrives
      if (job.status !== 'completed' && job.status !== 'failed') {
        let finalStatus: NativeJobRecord['status'] = 'completed';
        let durationMs = 1000;
        let errMsg: string | null = null;
        const foundArtifacts = new Set<string>(job.artifacts);
        for (const line of ndjsonText.split('\n')) {
          if (!line.trim()) continue;
          try {
            const evt = JSON.parse(line) as {
              type?: string;
              artifactName?: string;
              message?: string;
              report?: { totalDurationMs?: number; artifacts?: Record<string, string>; passed?: boolean };
            };
            if (evt.type === 'artifact' && evt.artifactName) {
              foundArtifacts.add(evt.artifactName);
            }
            if (evt.type === 'complete' && evt.report) {
              durationMs = Math.max(1000, evt.report.totalDurationMs ?? 1000);
              for (const k of Object.keys(evt.report.artifacts ?? {})) {
                foundArtifacts.add(k);
              }
              finalStatus = evt.report.passed === false ? 'failed' : 'completed';
            }
            if (evt.type === 'error') {
              finalStatus = 'failed';
              errMsg = evt.message ?? 'Native build failed';
            }
          } catch {
            // Ignore non-JSON lines
          }
        }
        const macSecondsUsed = Math.max(1, Math.ceil(durationMs / 1000));
        store.deductMacSeconds(job.tenantId, macSecondsUsed);
        store.saveNativeJob({
          ...job,
          status: finalStatus,
          macSecondsUsed,
          artifacts: Array.from(foundArtifacts).sort(),
          error: errMsg,
          completedAt: Date.now(),
        });
      }

      return new Response(ndjsonText, {
        status: 200,
        headers: { 'content-type': 'application/x-ndjson; charset=utf-8' },
      });
    }

    // 11. Proxy native job artifacts with tenant isolation (`GET /api/v1/native-jobs/:id/artifacts/:name`)
    const artifactMatch = /^\/api\/v1\/native-jobs\/([^/]+)\/artifacts\/([^/]+)$/.exec(pathname);
    if (method === 'GET' && artifactMatch) {
      const tenantOrRes = requireTenant(req);
      if (tenantOrRes instanceof Response) return tenantOrRes;
      const job = store.getNativeJob(artifactMatch[1]!);
      const artifactName = artifactMatch[2]!;
      if (!SAFE_ARTIFACT_RE.test(artifactName)) {
        return jsonResponse({ error: 'Invalid artifact name' }, 400);
      }
      if (!job) return jsonResponse({ error: 'Job not found' }, 404);
      if (job.tenantId !== tenantOrRes.id) {
        return jsonResponse({ error: 'Forbidden: job belongs to another tenant' }, 403);
      }
      if (!workerUrl || !workerToken || !job.workerJobId) {
        return jsonResponse({ error: 'Worker artifact proxy unavailable' }, 503);
      }
      const upstream = await fetch(
        `${workerUrl}/v1/jobs/${job.workerJobId}/artifacts/${encodeURIComponent(artifactName)}`,
        { headers: { Authorization: `Bearer ${workerToken}` } }
      );
      if (!upstream.ok) {
        return new Response(upstream.body, { status: upstream.status });
      }
      return new Response(upstream.body, {
        status: 200,
        headers: {
          'content-type': upstream.headers.get('content-type') ?? guessMime(artifactName),
          'cache-control': 'private, max-age=300',
        },
      });
    }

    return jsonResponse({ error: 'Not Found' }, 404);
  };

  const server = Bun.serve({
    hostname: host,
    port,
    fetch: handleRequest,
  });

  const boundPort = server.port ?? port;
  return {
    server,
    host,
    port: boundPort,
    url: `http://${host}:${boundPort}`,
    mode,
    store,
    stop: () => {
      server.stop(true);
      store.close();
    },
  };
}
