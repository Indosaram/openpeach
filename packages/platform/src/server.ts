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
} from '../../qa/src/archive.ts';
import { renderPlatformConsoleHtml } from './bff-ui.ts';
import {
  BILLING_PACKS,
  buildOAuthAuthorizeUrl,
  createCreemCheckoutSession,
  createStripeCheckoutSession,
  exchangeOAuthCode,
  getBillingPack,
  verifyCreemSignature,
  verifyStripeSignature,
  type CreemConfig,
  type OAuthConfig,
  type StripeConfig,
} from './billing-auth.ts';
import { PlatformJobQueue } from './queue.ts';
import {
  PlatformStore,
  type NativeBuildMode,
  type NativeJobRecord,
  type OAuthProvider,
  type PreviewRecord,
  type TenantPlan,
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
  maxConcurrentNativeJobs?: number;
  retryBaseDelayMs?: number;
  previewOrigin?: string;
  oauth?: OAuthConfig;
  creem?: CreemConfig;
  stripe?: StripeConfig;
}

export interface RunningPlatformServer {
  server: ReturnType<typeof Bun.serve>;
  url: string;
  host: string;
  port: number;
  mode: PlatformMode;
  store: PlatformStore;
  queue: PlatformJobQueue;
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

const PREVIEW_SANDBOX_CSP = 'sandbox allow-scripts allow-forms allow-pointer-lock';

function serveStaticFile(
  rootDir: string,
  relPath: string,
  immutable: boolean,
  opts?: { cors?: boolean; sandboxHtml?: boolean }
): Response | null {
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

  const isHtml = filePath.endsWith('.html');
  const isHtmlOrManifest = isHtml || path.basename(filePath) === 'manifest.json';
  const cacheControl =
    immutable && !isHtmlOrManifest
      ? 'public, max-age=31536000, immutable'
      : 'public, max-age=0, must-revalidate';

  const headers: Record<string, string> = {
    'content-type': guessMime(filePath),
    'cache-control': cacheControl,
  };
  if (opts?.cors) {
    headers['access-control-allow-origin'] = '*';
    headers['cross-origin-resource-policy'] = 'cross-origin';
  }
  if (opts?.sandboxHtml && isHtml) {
    headers['content-security-policy'] = PREVIEW_SANDBOX_CSP;
    headers['x-content-type-options'] = 'nosniff';
    headers['referrer-policy'] = 'no-referrer';
  }

  return new Response(Bun.file(filePath), {
    status: 200,
    headers,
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
  const previewOrigin = options.previewOrigin?.trim().replace(/\/+$/, '') || '';
  const formatPreviewUrl = (id: string) =>
    previewOrigin ? `${previewOrigin}/p/${id}/` : `/p/${id}/`;

  fs.mkdirSync(sharedAssetsDir, { recursive: true });
  fs.mkdirSync(previewsDir, { recursive: true });
  fs.mkdirSync(sourcesDir, { recursive: true });

  const store = new PlatformStore(dbPath, options.masterKey);
  const queue = new PlatformJobQueue({
    store,
    dataDir,
    sourcesDir,
    workerUrl,
    workerToken,
    maxConcurrency: options.maxConcurrentNativeJobs ?? 2,
    retryBaseDelayMs: options.retryBaseDelayMs ?? 100,
  });
  const consoleHtml = renderPlatformConsoleHtml(mode);
  const oauthCfg: OAuthConfig = options.oauth ?? {};
  const creemCfg: CreemConfig = options.creem ?? {};
  const stripeCfg: StripeConfig = options.stripe ?? {};
  const isCreemConfigured = () => Boolean(creemCfg.apiKey || creemCfg.checkoutOverride);
  const isStripeConfigured = () => Boolean(stripeCfg.secretKey || stripeCfg.checkoutOverride);
  const oauthStates = new Map<string, { provider: OAuthProvider; expiresAt: number }>();

  const pruneOAuthStates = () => {
    const now = Date.now();
    for (const [k, v] of oauthStates) {
      if (v.expiresAt <= now) oauthStates.delete(k);
    }
  };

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

    // 0. Browser-Facing Frontend (BFF) Console
    if ((method === 'GET' || method === 'HEAD') && (pathname === '/' || pathname === '/index.html')) {
      return new Response(consoleHtml, {
        status: 200,
        headers: {
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'no-cache',
        },
      });
    }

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
      const res = serveStaticFile(sharedAssetsDir, rel, true, { cors: true });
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
      const res = serveStaticFile(record.previewPath, subPath, isHashedAsset, {
        cors: true,
        sandboxHtml: true,
      });
      return res ?? new Response('Not Found', { status: 404 });
    }

    // 4. Authenticated tenant profile & quota (`GET /api/v1/me`)
    if (method === 'GET' && pathname === '/api/v1/me') {
      const tenantOrRes = requireTenant(req);
      if (tenantOrRes instanceof Response) return tenantOrRes;
      const appleCreds = store.getAppleCredentialsMeta(tenantOrRes.id);
      const planQuotaSeconds =
        tenantOrRes.plan === 'self-hosted'
          ? null
          : tenantOrRes.plan === 'enterprise'
            ? 36000
            : tenantOrRes.plan === 'pro'
              ? 3600
              : 300;
      const quotaSeconds =
        planQuotaSeconds === null ? null : Math.max(planQuotaSeconds, tenantOrRes.macSecondsBalance);
      return jsonResponse({
        tenant: tenantOrRes,
        quotaSeconds,
        appleSigningConfigured: Boolean(appleCreds),
        appleCredentials: appleCreds,
        nativeWorkerAvailable: Boolean(workerUrl && workerToken),
        billingProvider: isCreemConfigured() ? 'creem' : isStripeConfigured() ? 'stripe' : null,
        creemConfigured: isCreemConfigured(),
        stripeConfigured: isStripeConfigured(),
        billingEvents: store.listBillingEvents(tenantOrRes.id),
      });
    }

    // 4b. Self-service Auth & OAuth endpoints
    if (method === 'GET' && pathname === '/api/v1/auth/providers') {
      return jsonResponse({
        emailPassword: true,
        apiKey: true,
        github: Boolean(oauthCfg.github?.clientId && oauthCfg.github?.clientSecret),
        google: Boolean(oauthCfg.google?.clientId && oauthCfg.google?.clientSecret),
      });
    }

    if (method === 'POST' && pathname === '/api/v1/auth/register') {
      let body: Record<string, unknown>;
      try {
        body = (await req.json()) as Record<string, unknown>;
      } catch {
        return jsonResponse({ error: 'Invalid JSON body' }, 400);
      }
      const email = typeof body.email === 'string' ? body.email : '';
      const password = typeof body.password === 'string' ? body.password : '';
      const name = typeof body.name === 'string' ? body.name : undefined;
      try {
        const result = store.registerUserWithEmail({
          email,
          password,
          name,
          plan: mode === 'self-hosted' ? 'self-hosted' : 'free',
        });
        return jsonResponse(result, 201);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return jsonResponse({ error: msg }, msg.includes('already exists') ? 409 : 400);
      }
    }

    if (method === 'POST' && pathname === '/api/v1/auth/login') {
      let body: Record<string, unknown>;
      try {
        body = (await req.json()) as Record<string, unknown>;
      } catch {
        return jsonResponse({ error: 'Invalid JSON body' }, 400);
      }
      const email = typeof body.email === 'string' ? body.email : '';
      const password = typeof body.password === 'string' ? body.password : '';
      const result = store.loginUserWithEmail(email, password);
      if (!result) {
        return jsonResponse({ error: 'Invalid email or password' }, 401);
      }
      return jsonResponse(result, 200);
    }

    if (method === 'POST' && pathname === '/api/v1/auth/logout') {
      const token = extractBearerToken(req);
      store.revokeSession(token);
      return jsonResponse({ ok: true }, 200);
    }

    if (method === 'POST' && pathname === '/api/v1/auth/rotate-key') {
      const tenantOrRes = requireTenant(req);
      if (tenantOrRes instanceof Response) return tenantOrRes;
      const apiKey = store.rotateTenantApiKey(tenantOrRes.id);
      return jsonResponse({ ok: true, apiKey }, 200);
    }

    const oauthStartMatch = /^\/api\/v1\/auth\/oauth\/(github|google)\/start$/.exec(pathname);
    if (method === 'GET' && oauthStartMatch) {
      const provider = oauthStartMatch[1] as OAuthProvider;
      const providerCfg = provider === 'github' ? oauthCfg.github : oauthCfg.google;
      if (!providerCfg?.clientId || !providerCfg?.clientSecret) {
        return jsonResponse({ error: `OAuth provider "${provider}" is not configured` }, 503);
      }
      pruneOAuthStates();
      const stateNonce = randomBytes(16).toString('hex');
      oauthStates.set(stateNonce, { provider, expiresAt: Date.now() + 10 * 60 * 1000 });
      const base = (oauthCfg.publicBaseUrl || url.origin).replace(/\/+$/, '');
      const redirectUri = `${base}/api/v1/auth/oauth/${provider}/callback`;
      const targetUrl = buildOAuthAuthorizeUrl(provider, providerCfg, redirectUri, stateNonce);
      return new Response(null, { status: 302, headers: { Location: targetUrl } });
    }

    const oauthCbMatch = /^\/api\/v1\/auth\/oauth\/(github|google)\/callback$/.exec(pathname);
    if (method === 'GET' && oauthCbMatch) {
      const provider = oauthCbMatch[1] as OAuthProvider;
      const stateNonce = url.searchParams.get('state') || '';
      const code = url.searchParams.get('code') || '';
      pruneOAuthStates();
      const pending = oauthStates.get(stateNonce);
      if (!pending || pending.provider !== provider || !code) {
        return jsonResponse({ error: 'Invalid or expired OAuth state/code' }, 400);
      }
      oauthStates.delete(stateNonce);
      const base = (oauthCfg.publicBaseUrl || url.origin).replace(/\/+$/, '');
      const redirectUri = `${base}/api/v1/auth/oauth/${provider}/callback`;
      try {
        const profile = await exchangeOAuthCode(provider, oauthCfg, code, redirectUri);
        const result = store.upsertOAuthUser({
          provider,
          subject: profile.subject,
          email: profile.email,
          name: profile.name,
        });
        return new Response(null, {
          status: 302,
          headers: { Location: `/#session=${encodeURIComponent(result.sessionToken)}` },
        });
      } catch (err) {
        return jsonResponse({ error: err instanceof Error ? err.message : String(err) }, 502);
      }
    }

    // 4c. Billing Packs, Creem / Stripe Checkout & Signed Webhooks
    if (method === 'GET' && pathname === '/api/v1/billing/packs') {
      return jsonResponse({
        packs: BILLING_PACKS,
        billingProvider: isCreemConfigured() ? 'creem' : isStripeConfigured() ? 'stripe' : null,
        creemConfigured: isCreemConfigured(),
        stripeConfigured: isStripeConfigured(),
      });
    }

    if (method === 'POST' && pathname === '/api/v1/billing/checkout') {
      const tenantOrRes = requireTenant(req);
      if (tenantOrRes instanceof Response) return tenantOrRes;
      let body: Record<string, unknown>;
      try {
        body = (await req.json()) as Record<string, unknown>;
      } catch {
        return jsonResponse({ error: 'Invalid JSON body' }, 400);
      }
      const packId = typeof body.packId === 'string' ? body.packId.trim() : '';
      const pack = getBillingPack(packId);
      if (!pack) {
        return jsonResponse({ error: `Unknown billing pack: ${packId}` }, 400);
      }
      const base = (oauthCfg.publicBaseUrl || url.origin).replace(/\/+$/, '');
      const requestedProvider =
        typeof body.provider === 'string' ? body.provider.trim().toLowerCase() : '';
      const useCreem =
        requestedProvider === 'creem' ||
        (requestedProvider !== 'stripe' && isCreemConfigured());
      try {
        if (useCreem) {
          const session = await createCreemCheckoutSession({
            creem: creemCfg,
            tenantId: tenantOrRes.id,
            pack,
            successUrl: `${base}/?billing=success#account`,
            customerEmail: store.getPrimaryEmailForTenant(tenantOrRes.id),
          });
          return jsonResponse(
            { provider: 'creem', checkoutId: session.id, checkoutUrl: session.url, pack },
            200
          );
        }
        const session = await createStripeCheckoutSession({
          stripe: stripeCfg,
          tenantId: tenantOrRes.id,
          pack,
          successUrl: `${base}/?billing=success#account`,
          cancelUrl: `${base}/?billing=cancelled#account`,
        });
        return jsonResponse(
          { provider: 'stripe', checkoutId: session.id, checkoutUrl: session.url, pack },
          200
        );
      } catch (err) {
        return jsonResponse({ error: err instanceof Error ? err.message : String(err) }, 503);
      }
    }

    if (method === 'POST' && pathname === '/api/v1/webhooks/creem') {
      if (!creemCfg.webhookSecret) {
        return jsonResponse({ error: 'Creem webhook secret is not configured' }, 503);
      }
      const rawBody = await req.text();
      const sigHeader = req.headers.get('creem-signature');
      if (!verifyCreemSignature(rawBody, sigHeader, creemCfg.webhookSecret)) {
        return jsonResponse({ error: 'Invalid Creem webhook signature' }, 400);
      }
      let evt: {
        id?: string;
        eventType?: string;
        object?: {
          id?: string;
          metadata?: Record<string, string>;
          order?: {
            amount?: number;
            amount_paid?: number;
            product?: string;
            metadata?: Record<string, string>;
          };
          product?: {
            id?: string;
            price?: number;
          };
        };
      };
      try {
        evt = JSON.parse(rawBody);
      } catch {
        return jsonResponse({ error: 'Invalid webhook JSON payload' }, 400);
      }
      if (!evt.id || !evt.eventType) {
        return jsonResponse({ error: 'Missing event id or eventType' }, 400);
      }
      if (evt.eventType === 'checkout.completed' || evt.eventType === 'subscription.paid') {
        const obj = evt.object;
        const meta = obj?.metadata ?? obj?.order?.metadata ?? {};
        const tenantId = meta.tenant_id;
        const productId = obj?.product?.id ?? obj?.order?.product;
        const mappedPackId =
          meta.pack_id ??
          Object.entries(creemCfg.productIds ?? {}).find(([, pid]) => pid && pid === productId)?.[0];
        const pack = mappedPackId ? getBillingPack(mappedPackId) : undefined;
        const macSeconds = Number(meta.mac_seconds ?? pack?.macSeconds ?? 0);
        const upgradePlan = (meta.upgrade_plan ?? pack?.upgradePlan) as TenantPlan | undefined;
        const amountCents = Number(
          obj?.order?.amount_paid ?? obj?.order?.amount ?? obj?.product?.price ?? pack?.amountCents ?? 0
        );
        if (tenantId && Number.isFinite(macSeconds) && macSeconds > 0) {
          const res = store.applyBillingCredit({
            stripeEventId: `creem:${evt.id}`,
            tenantId,
            kind: `creem:${evt.eventType}`,
            macSecondsDelta: Math.floor(macSeconds),
            amountCents,
            upgradePlan,
          });
          return jsonResponse({ received: true, applied: res.applied, tenant: res.tenant }, 200);
        }
      }
      if (
        evt.eventType === 'subscription.canceled' ||
        evt.eventType === 'subscription.expired' ||
        evt.eventType === 'subscription.revoked'
      ) {
        const obj = evt.object;
        const meta = obj?.metadata ?? obj?.order?.metadata ?? {};
        const tenantId = meta.tenant_id;
        if (tenantId) {
          const res = store.applySubscriptionRevocation({
            eventId: `creem:${evt.id}`,
            tenantId,
            kind: `creem:${evt.eventType}`,
          });
          return jsonResponse({ received: true, applied: res.applied, tenant: res.tenant }, 200);
        }
      }
      return jsonResponse({ received: true, applied: false }, 200);
    }

    if (method === 'POST' && pathname === '/api/v1/webhooks/stripe') {
      if (!stripeCfg.webhookSecret) {
        return jsonResponse({ error: 'Stripe webhook secret is not configured' }, 503);
      }
      const rawBody = await req.text();
      const sigHeader = req.headers.get('stripe-signature');
      if (!verifyStripeSignature(rawBody, sigHeader, stripeCfg.webhookSecret)) {
        return jsonResponse({ error: 'Invalid Stripe webhook signature' }, 400);
      }
      let evt: {
        id?: string;
        type?: string;
        data?: {
          object?: {
            amount_total?: number;
            metadata?: Record<string, string>;
          };
        };
      };
      try {
        evt = JSON.parse(rawBody);
      } catch {
        return jsonResponse({ error: 'Invalid webhook JSON payload' }, 400);
      }
      if (!evt.id || !evt.type) {
        return jsonResponse({ error: 'Missing event id or type' }, 400);
      }
      if (evt.type === 'checkout.session.completed' || evt.type === 'invoice.paid') {
        const obj = evt.data?.object;
        const meta = obj?.metadata ?? {};
        const tenantId = meta.tenant_id;
        const macSeconds = Number(meta.mac_seconds ?? 0);
        const upgradePlan = meta.upgrade_plan as TenantPlan | undefined;
        if (tenantId && Number.isFinite(macSeconds) && macSeconds > 0) {
          const res = store.applyBillingCredit({
            stripeEventId: evt.id,
            tenantId,
            kind: evt.type,
            macSecondsDelta: Math.floor(macSeconds),
            amountCents: Number(obj?.amount_total ?? 0),
            upgradePlan,
          });
          return jsonResponse({ received: true, applied: res.applied, tenant: res.tenant }, 200);
        }
      }
      return jsonResponse({ received: true, applied: false }, 200);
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
        previewUrl: formatPreviewUrl(p.id),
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
              previewUrl: formatPreviewUrl(previewId),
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
      const jobRecord: NativeJobRecord = {
        id: jobId,
        tenantId: tenantOrRes.id,
        previewId,
        mode: buildMode,
        status: 'queued',
        workerJobId: null,
        scheme: typeof body.scheme === 'string' ? body.scheme : null,
        device: typeof body.device === 'string' ? body.device : null,
        attempts: 0,
        maxAttempts: 3,
        nextRunAt: Date.now(),
        macSecondsUsed: 0,
        artifacts: [],
        error: null,
        createdAt: Date.now(),
        completedAt: null,
      };
      queue.enqueue(jobRecord);

      return jsonResponse(
        {
          job: jobRecord,
          streamUrl: `/api/v1/native-jobs/${jobId}/stream`,
        },
        202
      );
    }

    // 8b. List tenant native jobs (`GET /api/v1/native-jobs`)
    if (method === 'GET' && pathname === '/api/v1/native-jobs') {
      const tenantOrRes = requireTenant(req);
      if (tenantOrRes instanceof Response) return tenantOrRes;
      return jsonResponse({ jobs: store.listNativeJobs(tenantOrRes.id) });
    }

    // 9. Get or cancel native job (`GET` / `DELETE /api/v1/native-jobs/:id`)
    const jobStatusMatch = /^\/api\/v1\/native-jobs\/([^/]+)$/.exec(pathname);
    if ((method === 'GET' || method === 'DELETE') && jobStatusMatch) {
      const tenantOrRes = requireTenant(req);
      if (tenantOrRes instanceof Response) return tenantOrRes;
      const job = store.getNativeJob(jobStatusMatch[1]!);
      if (!job) return jsonResponse({ error: 'Job not found' }, 404);
      if (job.tenantId !== tenantOrRes.id) {
        return jsonResponse({ error: 'Forbidden: job belongs to another tenant' }, 403);
      }
      if (method === 'DELETE') {
        const cancelled = await queue.cancel(job.id);
        return jsonResponse({ job: cancelled });
      }
      return jsonResponse({ job });
    }

    // 10. Real incremental NDJSON stream (`GET /api/v1/native-jobs/:id/stream`)
    const jobStreamMatch = /^\/api\/v1\/native-jobs\/([^/]+)\/stream$/.exec(pathname);
    if (method === 'GET' && jobStreamMatch) {
      const tenantOrRes = requireTenant(req);
      if (tenantOrRes instanceof Response) return tenantOrRes;
      const job = store.getNativeJob(jobStreamMatch[1]!);
      if (!job) return jsonResponse({ error: 'Job not found' }, 404);
      if (job.tenantId !== tenantOrRes.id) {
        return jsonResponse({ error: 'Forbidden: job belongs to another tenant' }, 403);
      }

      return new Response(queue.createNdjsonStream(job.id), {
        status: 200,
        headers: {
          'content-type': 'application/x-ndjson; charset=utf-8',
          'cache-control': 'no-cache',
        },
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
    idleTimeout: 0,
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
    queue,
    stop: () => {
      queue.stop();
      server.stop(true);
      store.close();
    },
  };
}
