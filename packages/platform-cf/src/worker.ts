/**
 * @openpeach/platform-cf — All-Cloudflare Platform Control Plane (Workers + D1 + R2)
 *
 * Runs 100% on Cloudflare Free Tier:
 *   - Workers: BFF Console, Auth/OAuth, Creem.io MoR Billing/Webhooks, Native Worker Proxy
 *   - D1:      Tenants, Users, Sessions, OAuth States, Encrypted Apple .p8 Keys, Billing Ledger
 *   - R2:      Zero-VM Static Previews (`/p/<id>/*`) & Shared Runtime Assets (`/_openpeach_shared/*`)
 */

import { renderPlatformConsoleHtml } from '../../platform/src/bff-ui.ts';
import {
  BILLING_PACKS,
  PLAN_RANK,
  buildOAuthAuthorizeUrl,
  createCreemCheckoutSession,
  createStripeCheckoutSession,
  exchangeOAuthCode,
  getBillingPack,
  type OAuthProvider,
  type TenantPlan,
} from './billing.ts';
import {
  encryptJson,
  hashPassword,
  randomHex,
  sha256Hex,
  verifyCreemSignature,
  verifyPassword,
  verifyStripeSignature,
} from './crypto.ts';

export interface D1PreparedStatementLike {
  bind(...values: unknown[]): D1PreparedStatementLike;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
  run(): Promise<{ success: boolean; meta: { changes: number } }>;
}

export interface D1DatabaseLike {
  prepare(query: string): D1PreparedStatementLike;
}

export interface R2ObjectBodyLike {
  body: ReadableStream | ArrayBuffer | Uint8Array;
  httpMetadata?: { contentType?: string };
  arrayBuffer(): Promise<ArrayBuffer>;
}

export interface R2BucketLike {
  get(key: string): Promise<R2ObjectBodyLike | null>;
  put(
    key: string,
    value: ArrayBuffer | Uint8Array | string,
    options?: { httpMetadata?: { contentType?: string } }
  ): Promise<unknown>;
  delete(keys: string | string[]): Promise<void>;
}

export interface PlatformCfEnv {
  DB: D1DatabaseLike;
  ASSETS?: { fetch(request: Request): Promise<Response> };
  PREVIEWS: R2BucketLike;
  OPENPEACH_PLATFORM_MODE?: string;
  OPENPEACH_PLATFORM_MASTER_KEY?: string;
  PUBLIC_BASE_URL?: string;
  PREVIEW_ORIGIN?: string;
  OPENPEACH_WORKER_URL?: string;
  OPENPEACH_WORKER_TOKEN?: string;
  GITHUB_CLIENT_ID?: string;
  GITHUB_CLIENT_SECRET?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  CREEM_API_KEY?: string;
  CREEM_WEBHOOK_SECRET?: string;
  CREEM_TEST_MODE?: string;
  CREEM_PRODUCT_PACK_30M?: string;
  CREEM_PRODUCT_PRO_1H?: string;
  CREEM_PRODUCT_SCALE_5H?: string;
  STRIPE_SECRET_KEY?: string;
  STRIPE_WEBHOOK_SECRET?: string;
  /** Test-only injection hooks (never set in Cloudflare runtime). */
  __testCreemCheckout?: (opts: {
    tenantId: string;
    packId: string;
    productId: string;
    successUrl: string;
    customerEmail?: string;
  }) => Promise<{ id: string; url: string }>;
}

interface TenantRow {
  id: string;
  name: string;
  plan: TenantPlan;
  mac_seconds_balance: number;
  rate_limit_per_hour: number;
  created_at: number;
}

const SAFE_ID_RE = /^[a-zA-Z0-9_-]{3,80}$/;
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const OAUTH_STATE_TTL_MS = 10 * 60 * 1000;
const MAX_PREVIEW_FILES = 200;
const MAX_PREVIEW_BYTES = 25 * 1024 * 1024;
const ALLOWED_WEBHOOK_PLANS = new Set<TenantPlan>(['pro', 'enterprise']);

function jsonResponse(data: unknown, status = 200, extraHeaders?: Record<string, string>): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      ...(extraHeaders ?? {}),
    },
  });
}

function guessContentType(pathname: string): string {
  const lower = pathname.toLowerCase();
  if (lower.endsWith('.html')) return 'text/html; charset=utf-8';
  if (lower.endsWith('.js') || lower.endsWith('.mjs')) return 'application/javascript; charset=utf-8';
  if (lower.endsWith('.css')) return 'text/css; charset=utf-8';
  if (lower.endsWith('.json')) return 'application/json; charset=utf-8';
  if (lower.endsWith('.wasm')) return 'application/wasm';
  if (lower.endsWith('.svg')) return 'image/svg+xml';
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.woff2')) return 'font/woff2';
  if (lower.endsWith('.ttf')) return 'font/ttf';
  return 'application/octet-stream';
}

function sanitizeRelPath(raw: string): string | null {
  const cleaned = raw.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!cleaned || cleaned.includes('..') || cleaned.includes('\0')) return null;
  return cleaned;
}

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function extractBearerToken(req: Request): string | undefined {
  const auth = req.headers.get('authorization');
  if (!auth) return undefined;
  const match = /^Bearer\s+(.+)$/i.exec(auth.trim());
  return match?.[1]?.trim();
}

function mapTenant(row: TenantRow) {
  return {
    id: row.id,
    name: row.name,
    plan: row.plan,
    macSecondsBalance: row.mac_seconds_balance,
    rateLimitPerHour: row.rate_limit_per_hour,
    createdAt: row.created_at,
  };
}

async function authenticateTenant(env: PlatformCfEnv, rawToken: string | undefined) {
  if (!rawToken) return null;
  const hash = await sha256Hex(rawToken);
  const direct = await env.DB.prepare(
    `SELECT id, name, plan, mac_seconds_balance, rate_limit_per_hour, created_at
     FROM tenants WHERE api_key_hash = ?`
  )
    .bind(hash)
    .first<TenantRow>();
  if (direct) return mapTenant(direct);

  const sess = await env.DB.prepare(
    `SELECT s.expires_at, t.id, t.name, t.plan, t.mac_seconds_balance, t.rate_limit_per_hour, t.created_at
     FROM sessions s
     JOIN tenants t ON t.id = s.tenant_id
     WHERE s.token_hash = ?`
  )
    .bind(hash)
    .first<TenantRow & { expires_at: number }>();
  if (!sess || sess.expires_at <= Date.now()) return null;
  return mapTenant(sess);
}

async function createTenantAndUser(
  env: PlatformCfEnv,
  opts: {
    email: string;
    name: string;
    passwordHash?: string | null;
    oauthProvider?: OAuthProvider | null;
    oauthSubject?: string | null;
  }
) {
  const now = Date.now();
  const tenantId = `ten_${randomHex(6)}`;
  const userId = `usr_${randomHex(6)}`;
  const apiKey = `op_live_${randomHex(24)}`;
  const sessionToken = `op_sess_${randomHex(24)}`;
  const [apiKeyHash, sessionHash] = await Promise.all([sha256Hex(apiKey), sha256Hex(sessionToken)]);

  await env.DB.prepare(
    `INSERT INTO tenants (id, name, api_key_hash, plan, mac_seconds_balance, rate_limit_per_hour, created_at)
     VALUES (?, ?, ?, 'free', 300, 30, ?)`
  )
    .bind(tenantId, opts.name, apiKeyHash, now)
    .run();

  try {
    await env.DB.prepare(
      `INSERT INTO users (id, email, name, password_hash, oauth_provider, oauth_subject, tenant_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
      .bind(
        userId,
        opts.email.toLowerCase(),
        opts.name,
        opts.passwordHash ?? null,
        opts.oauthProvider ?? null,
        opts.oauthSubject ?? null,
        tenantId,
        now
      )
      .run();
  } catch (err) {
    await env.DB.prepare(`DELETE FROM tenants WHERE id = ?`).bind(tenantId).run().catch(() => {});
    throw err;
  }

  await env.DB.prepare(
    `INSERT INTO sessions (token_hash, user_id, tenant_id, expires_at, created_at)
     VALUES (?, ?, ?, ?, ?)`
  )
    .bind(sessionHash, userId, tenantId, now + SESSION_TTL_MS, now)
    .run();

  const tenant = {
    id: tenantId,
    name: opts.name,
    plan: 'free' as TenantPlan,
    macSecondsBalance: 300,
    rateLimitPerHour: 30,
    createdAt: now,
  };
  return {
    user: { id: userId, email: opts.email.toLowerCase(), name: opts.name, tenantId },
    tenant,
    apiKey,
    sessionToken,
  };
}

async function applyBillingCreditD1(
  env: PlatformCfEnv,
  opts: {
    eventId: string;
    tenantId: string;
    kind: string;
    macSecondsDelta: number;
    amountCents: number;
    upgradePlan?: TenantPlan;
  }
) {
  const ins = await env.DB.prepare(
    `INSERT OR IGNORE INTO billing_events (event_id, tenant_id, kind, mac_seconds_delta, amount_cents, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  )
    .bind(opts.eventId, opts.tenantId, opts.kind, opts.macSecondsDelta, opts.amountCents, Date.now())
    .run();

  const applied = (ins.meta?.changes ?? 0) > 0;
  if (applied) {
    const current = await env.DB.prepare(
      `SELECT id, name, plan, mac_seconds_balance, rate_limit_per_hour, created_at FROM tenants WHERE id = ?`
    )
      .bind(opts.tenantId)
      .first<TenantRow>();
    if (current) {
      let nextPlan: TenantPlan = current.plan;
      if (opts.upgradePlan && PLAN_RANK[opts.upgradePlan] >= PLAN_RANK[current.plan]) {
        nextPlan = opts.upgradePlan;
      }
      await env.DB.prepare(
        `UPDATE tenants SET mac_seconds_balance = MAX(0, mac_seconds_balance + ?), plan = ? WHERE id = ?`
      )
        .bind(opts.macSecondsDelta, nextPlan, opts.tenantId)
        .run();
    }
  }
  const updated = await env.DB.prepare(
    `SELECT id, name, plan, mac_seconds_balance, rate_limit_per_hour, created_at FROM tenants WHERE id = ?`
  )
    .bind(opts.tenantId)
    .first<TenantRow>();
  return { applied, tenant: updated ? mapTenant(updated) : null };
}

async function applySubscriptionRevocationD1(
  env: PlatformCfEnv,
  opts: { eventId: string; tenantId: string; kind: string }
) {
  const ins = await env.DB.prepare(
    `INSERT OR IGNORE INTO billing_events (event_id, tenant_id, kind, mac_seconds_delta, amount_cents, created_at)
     VALUES (?, ?, ?, 0, 0, ?)`
  )
    .bind(opts.eventId, opts.tenantId, opts.kind, Date.now())
    .run();

  const applied = (ins.meta?.changes ?? 0) > 0;
  if (applied) {
    await env.DB.prepare(
      `UPDATE tenants SET plan = 'free' WHERE id = ? AND plan NOT IN ('self-hosted', 'free')`
    )
      .bind(opts.tenantId)
      .run();
  }
  const updated = await env.DB.prepare(
    `SELECT id, name, plan, mac_seconds_balance, rate_limit_per_hour, created_at FROM tenants WHERE id = ?`
  )
    .bind(opts.tenantId)
    .first<TenantRow>();
  return { applied, tenant: updated ? mapTenant(updated) : null };
}

function getCreemProductIds(env: PlatformCfEnv): Record<string, string | undefined> {
  return {
    pack_30m: env.CREEM_PRODUCT_PACK_30M,
    pro_1h: env.CREEM_PRODUCT_PRO_1H,
    scale_5h: env.CREEM_PRODUCT_SCALE_5H,
  };
}

export async function handlePlatformCfRequest(req: Request, env: PlatformCfEnv): Promise<Response> {
  const url = new URL(req.url);
  const { pathname } = url;
  const method = req.method.toUpperCase();
  const mode = env.OPENPEACH_PLATFORM_MODE === 'self-hosted' ? 'self-hosted' : 'managed';
  const creemConfigured = Boolean(env.CREEM_API_KEY || env.__testCreemCheckout);
  const stripeConfigured = Boolean(env.STRIPE_SECRET_KEY);
  const billingProvider = creemConfigured ? 'creem' : stripeConfigured ? 'stripe' : null;
  const previewOrigin = env.PREVIEW_ORIGIN?.replace(/\/+$/, '');
  const formatPreviewUrl = (id: string) =>
    previewOrigin ? `${previewOrigin}/p/${id}/` : `/p/${id}/`;

  const consoleBase = env.ASSETS ? '/console' : '';

  // 0. BFF Console
  if (
    (method === 'GET' || method === 'HEAD') &&
    (pathname === '/console' ||
      pathname === '/console/' ||
      (!env.ASSETS && (pathname === '/' || pathname === '/index.html')))
  ) {
    return new Response(renderPlatformConsoleHtml(mode), {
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
      runtime: 'cloudflare-workers',
      storage: 'd1+r2',
      mode,
      billingProvider,
      workerConfigured: Boolean(env.OPENPEACH_WORKER_URL && env.OPENPEACH_WORKER_TOKEN),
    });
  }

  // 2. Shared immutable runtime assets from R2 (`/_openpeach_shared/*`), falling back to Pages static ASSETS
  if ((method === 'GET' || method === 'HEAD') && pathname.startsWith('/_openpeach_shared/')) {
    const rel = sanitizeRelPath(pathname.slice('/_openpeach_shared/'.length));
    if (!rel) return new Response('Bad Request', { status: 400 });
    const obj = await env.PREVIEWS.get(`_openpeach_shared/${rel}`);
    if (!obj) {
      if (env.ASSETS) {
        const assetRes = await env.ASSETS.fetch(req);
        if (assetRes.status !== 404) return assetRes;
      }
      return new Response('Not Found', { status: 404 });
    }
    return new Response(method === 'HEAD' ? null : (obj.body as BodyInit), {
      status: 200,
      headers: {
        'content-type': obj.httpMetadata?.contentType ?? guessContentType(rel),
        'cache-control': 'public, max-age=31536000, immutable',
        'access-control-allow-origin': '*',
      },
    });
  }

  // 3. Hosted Zero-VM static previews from R2 (`/p/<previewId>/*`)
  const previewRoute = /^\/p\/([^/]+)(\/.*)?$/.exec(pathname);
  if ((method === 'GET' || method === 'HEAD') && previewRoute) {
    const previewId = previewRoute[1]!;
    if (!SAFE_ID_RE.test(previewId)) return new Response('Bad Request', { status: 400 });
    const rec = await env.DB.prepare(`SELECT id, r2_prefix, status FROM previews WHERE id = ?`)
      .bind(previewId)
      .first<{ id: string; r2_prefix: string; status: string }>();
    if (!rec || rec.status !== 'ready') return new Response('Preview Not Found', { status: 404 });

    let subPath = previewRoute[2] ?? '/';
    if (subPath === '/' || subPath === '') subPath = 'index.html';
    const rel = sanitizeRelPath(subPath);
    if (!rel) return new Response('Bad Request', { status: 400 });

    const obj = await env.PREVIEWS.get(`${rec.r2_prefix}/${rel}`);
    if (!obj) return new Response('Not Found', { status: 404 });
    const contentType = guessContentType(rel);
    const isHashed = rel.startsWith('assets/') || rel.startsWith('canvaskit/');
    const headers: Record<string, string> = {
      'content-type': contentType,
      'cache-control': isHashed ? 'public, max-age=31536000, immutable' : 'no-cache',
      'access-control-allow-origin': '*',
      'x-content-type-options': 'nosniff',
      'content-security-policy': 'sandbox allow-scripts allow-forms allow-pointer-lock',
    };
    return new Response(method === 'HEAD' ? null : (obj.body as BodyInit), { status: 200, headers });
  }

  // 4. Auth providers
  if (method === 'GET' && pathname === '/api/v1/auth/providers') {
    return jsonResponse({
      emailPassword: true,
      apiKey: true,
      github: Boolean(env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET),
      google: Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET),
    });
  }

  // 4a. Email/Password Register
  if (method === 'POST' && pathname === '/api/v1/auth/register') {
    let body: Record<string, unknown>;
    try {
      body = (await req.json()) as Record<string, unknown>;
    } catch {
      return jsonResponse({ error: 'Invalid JSON body' }, 400);
    }
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    const password = typeof body.password === 'string' ? body.password : '';
    const name =
      typeof body.name === 'string' && body.name.trim()
        ? body.name.trim()
        : email.split('@')[0] || 'Developer';
    if (!email || !email.includes('@')) {
      return jsonResponse({ error: 'Valid email is required' }, 400);
    }
    if (password.length < 8) {
      return jsonResponse({ error: 'Password must be at least 8 characters' }, 400);
    }
    const existing = await env.DB.prepare(`SELECT id FROM users WHERE email = ?`)
      .bind(email)
      .first();
    if (existing) {
      return jsonResponse({ error: 'An account with this email already exists' }, 409);
    }
    const pwHash = await hashPassword(password);
    const created = await createTenantAndUser(env, { email, name, passwordHash: pwHash });
    return jsonResponse(created, 201);
  }

  // 4b. Email/Password Login
  if (method === 'POST' && pathname === '/api/v1/auth/login') {
    let body: Record<string, unknown>;
    try {
      body = (await req.json()) as Record<string, unknown>;
    } catch {
      return jsonResponse({ error: 'Invalid JSON body' }, 400);
    }
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    const password = typeof body.password === 'string' ? body.password : '';
    const user = await env.DB.prepare(
      `SELECT id, email, name, password_hash, tenant_id FROM users WHERE email = ?`
    )
      .bind(email)
      .first<{
        id: string;
        email: string;
        name: string;
        password_hash: string | null;
        tenant_id: string;
      }>();
    if (!user || !(await verifyPassword(password, user.password_hash))) {
      return jsonResponse({ error: 'Invalid email or password' }, 401);
    }
    const sessionToken = `op_sess_${randomHex(24)}`;
    const sessionHash = await sha256Hex(sessionToken);
    const now = Date.now();
    await env.DB.prepare(
      `INSERT INTO sessions (token_hash, user_id, tenant_id, expires_at, created_at)
       VALUES (?, ?, ?, ?, ?)`
    )
      .bind(sessionHash, user.id, user.tenant_id, now + SESSION_TTL_MS, now)
      .run();
    const tenantRow = await env.DB.prepare(
      `SELECT id, name, plan, mac_seconds_balance, rate_limit_per_hour, created_at FROM tenants WHERE id = ?`
    )
      .bind(user.tenant_id)
      .first<TenantRow>();
    return jsonResponse({
      user: { id: user.id, email: user.email, name: user.name, tenantId: user.tenant_id },
      tenant: tenantRow ? mapTenant(tenantRow) : null,
      sessionToken,
    });
  }

  // 4c. Logout
  if (method === 'POST' && pathname === '/api/v1/auth/logout') {
    const token = extractBearerToken(req);
    if (token) {
      const hash = await sha256Hex(token);
      await env.DB.prepare(`DELETE FROM sessions WHERE token_hash = ?`).bind(hash).run();
    }
    return jsonResponse({ ok: true });
  }

  // 4d. Rotate API Key
  if (method === 'POST' && pathname === '/api/v1/auth/rotate-key') {
    const tenant = await authenticateTenant(env, extractBearerToken(req));
    if (!tenant) return jsonResponse({ error: 'Unauthorized' }, 401);
    const apiKey = `op_live_${randomHex(24)}`;
    const apiKeyHash = await sha256Hex(apiKey);
    await env.DB.prepare(`UPDATE tenants SET api_key_hash = ? WHERE id = ?`)
      .bind(apiKeyHash, tenant.id)
      .run();
    return jsonResponse({ apiKey });
  }

  // 4e. OAuth Start & Callback (durable state in D1)
  const oauthStartMatch = /^\/api\/v1\/auth\/oauth\/(github|google)\/start$/.exec(pathname);
  if (method === 'GET' && oauthStartMatch) {
    const provider = oauthStartMatch[1] as OAuthProvider;
    const clientId = provider === 'github' ? env.GITHUB_CLIENT_ID : env.GOOGLE_CLIENT_ID;
    const clientSecret = provider === 'github' ? env.GITHUB_CLIENT_SECRET : env.GOOGLE_CLIENT_SECRET;
    if (!clientId || !clientSecret) {
      return jsonResponse({ error: `OAuth provider "${provider}" is not configured` }, 503);
    }
    const nonce = randomHex(20);
    await env.DB.prepare(`INSERT INTO oauth_states (nonce, provider, expires_at) VALUES (?, ?, ?)`)
      .bind(nonce, provider, Date.now() + OAUTH_STATE_TTL_MS)
      .run();
    const base = (env.PUBLIC_BASE_URL || url.origin).replace(/\/+$/, '');
    const redirectUri = `${base}/api/v1/auth/oauth/${provider}/callback`;
    return Response.redirect(buildOAuthAuthorizeUrl(provider, clientId, redirectUri, nonce), 302);
  }

  const oauthCbMatch = /^\/api\/v1\/auth\/oauth\/(github|google)\/callback$/.exec(pathname);
  if (method === 'GET' && oauthCbMatch) {
    const provider = oauthCbMatch[1] as OAuthProvider;
    const code = url.searchParams.get('code') ?? '';
    const stateNonce = url.searchParams.get('state') ?? '';
    const st = await env.DB.prepare(
      `SELECT nonce, provider, expires_at FROM oauth_states WHERE nonce = ?`
    )
      .bind(stateNonce)
      .first<{ nonce: string; provider: string; expires_at: number }>();
    if (!code || !st || st.provider !== provider || st.expires_at <= Date.now()) {
      return jsonResponse({ error: 'Invalid or expired OAuth state/code' }, 400);
    }
    await env.DB.prepare(`DELETE FROM oauth_states WHERE nonce = ?`).bind(stateNonce).run();
    const clientId = provider === 'github' ? env.GITHUB_CLIENT_ID! : env.GOOGLE_CLIENT_ID!;
    const clientSecret =
      provider === 'github' ? env.GITHUB_CLIENT_SECRET! : env.GOOGLE_CLIENT_SECRET!;
    const base = (env.PUBLIC_BASE_URL || url.origin).replace(/\/+$/, '');
    const redirectUri = `${base}/api/v1/auth/oauth/${provider}/callback`;
    try {
      const profile = await exchangeOAuthCode(provider, clientId, clientSecret, code, redirectUri);
      const email = profile.email.toLowerCase();
      let existing = await env.DB.prepare(
        `SELECT id, tenant_id FROM users WHERE (oauth_provider = ? AND oauth_subject = ?) OR email = ? LIMIT 1`
      )
        .bind(provider, profile.subject, email)
        .first<{ id: string; tenant_id: string }>();

      let sessionToken: string;
      if (existing) {
        sessionToken = `op_sess_${randomHex(24)}`;
        const sessionHash = await sha256Hex(sessionToken);
        const now = Date.now();
        await env.DB.prepare(
          `INSERT INTO sessions (token_hash, user_id, tenant_id, expires_at, created_at)
           VALUES (?, ?, ?, ?, ?)`
        )
          .bind(sessionHash, existing.id, existing.tenant_id, now + SESSION_TTL_MS, now)
          .run();
      } else {
        const created = await createTenantAndUser(env, {
          email,
          name: profile.name || email.split('@')[0] || 'Developer',
          oauthProvider: provider,
          oauthSubject: profile.subject,
        });
        sessionToken = created.sessionToken;
      }
      return Response.redirect(`${base}${consoleBase}/#session=${encodeURIComponent(sessionToken)}`, 302);
    } catch (err) {
      return jsonResponse({ error: err instanceof Error ? err.message : String(err) }, 400);
    }
  }

  // 5. Authenticated profile (`GET /api/v1/me`)
  if (method === 'GET' && pathname === '/api/v1/me') {
    const tenant = await authenticateTenant(env, extractBearerToken(req));
    if (!tenant) return jsonResponse({ error: 'Unauthorized' }, 401);
    const apple = await env.DB.prepare(
      `SELECT issuer_id, key_id, team_id, updated_at FROM apple_credentials WHERE tenant_id = ?`
    )
      .bind(tenant.id)
      .first<{ issuer_id: string; key_id: string; team_id: string | null; updated_at: number }>();
    const eventsRes = await env.DB.prepare(
      `SELECT event_id, tenant_id, kind, mac_seconds_delta, amount_cents, created_at
       FROM billing_events WHERE tenant_id = ? ORDER BY created_at DESC LIMIT 25`
    )
      .bind(tenant.id)
      .all();
    const planQuotaSeconds =
      tenant.plan === 'self-hosted'
        ? null
        : tenant.plan === 'enterprise'
          ? 36000
          : tenant.plan === 'pro'
            ? 3600
            : 300;
    const quotaSeconds =
      planQuotaSeconds === null ? null : Math.max(planQuotaSeconds, tenant.macSecondsBalance);
    return jsonResponse({
      tenant,
      quotaSeconds,
      appleSigningConfigured: Boolean(apple),
      appleCredentials: apple
        ? {
            issuerId: apple.issuer_id,
            keyId: apple.key_id,
            teamId: apple.team_id ?? undefined,
            updatedAt: apple.updated_at,
          }
        : null,
      nativeWorkerAvailable: Boolean(env.OPENPEACH_WORKER_URL && env.OPENPEACH_WORKER_TOKEN),
      billingProvider,
      creemConfigured,
      stripeConfigured,
      billingEvents: eventsRes.results,
    });
  }

  // 6. Billing Packs, Creem / Stripe Checkout & Signed Webhooks
  if (method === 'GET' && pathname === '/api/v1/billing/packs') {
    return jsonResponse({
      packs: BILLING_PACKS,
      billingProvider,
      creemConfigured,
      stripeConfigured,
    });
  }

  if (method === 'POST' && pathname === '/api/v1/billing/checkout') {
    const tenant = await authenticateTenant(env, extractBearerToken(req));
    if (!tenant) return jsonResponse({ error: 'Unauthorized' }, 401);
    let body: Record<string, unknown>;
    try {
      body = (await req.json()) as Record<string, unknown>;
    } catch {
      return jsonResponse({ error: 'Invalid JSON body' }, 400);
    }
    const packId = typeof body.packId === 'string' ? body.packId.trim() : '';
    const pack = getBillingPack(packId);
    if (!pack) return jsonResponse({ error: `Unknown billing pack: ${packId}` }, 400);

    const base = (env.PUBLIC_BASE_URL || url.origin).replace(/\/+$/, '');
    const userRow = await env.DB.prepare(
      `SELECT email FROM users WHERE tenant_id = ? ORDER BY created_at ASC LIMIT 1`
    )
      .bind(tenant.id)
      .first<{ email: string }>();

    const requestedProvider =
      typeof body.provider === 'string' ? body.provider.trim().toLowerCase() : '';
    const useCreem =
      requestedProvider === 'creem' || (requestedProvider !== 'stripe' && creemConfigured);

    try {
      if (useCreem) {
        const productIds = getCreemProductIds(env);
        const productId = productIds[pack.id]?.trim() || '';
        if (env.__testCreemCheckout) {
          const session = await env.__testCreemCheckout({
            tenantId: tenant.id,
            packId: pack.id,
            productId: productId || `prod_${pack.id}`,
            successUrl: `${base}${consoleBase}/?billing=success#account`,
            customerEmail: userRow?.email,
          });
          return jsonResponse({
            provider: 'creem',
            checkoutId: session.id,
            checkoutUrl: session.url,
            pack,
          });
        }
        if (!env.CREEM_API_KEY) {
          return jsonResponse(
            { error: 'Creem billing is not configured on this server (missing CREEM_API_KEY)' },
            503
          );
        }
        if (!productId) {
          return jsonResponse(
            {
              error: `Creem product ID is not configured for pack "${pack.id}" (set CREEM_PRODUCT_${pack.id.toUpperCase()})`,
            },
            503
          );
        }
        const session = await createCreemCheckoutSession({
          apiKey: env.CREEM_API_KEY,
          productId,
          testMode: env.CREEM_TEST_MODE === '1' || env.CREEM_TEST_MODE === 'true',
          tenantId: tenant.id,
          pack,
          successUrl: `${base}${consoleBase}/?billing=success#account`,
          customerEmail: userRow?.email,
        });
        return jsonResponse({
          provider: 'creem',
          checkoutId: session.id,
          checkoutUrl: session.url,
          pack,
        });
      }
      if (!env.STRIPE_SECRET_KEY) {
        return jsonResponse(
          { error: 'No billing provider configured (set CREEM_API_KEY or STRIPE_SECRET_KEY)' },
          503
        );
      }
      const session = await createStripeCheckoutSession({
        secretKey: env.STRIPE_SECRET_KEY,
        tenantId: tenant.id,
        pack,
        successUrl: `${base}${consoleBase}/?billing=success#account`,
        cancelUrl: `${base}${consoleBase}/?billing=cancelled#account`,
      });
      return jsonResponse({
        provider: 'stripe',
        checkoutId: session.id,
        checkoutUrl: session.url,
        pack,
      });
    } catch (err) {
      return jsonResponse({ error: err instanceof Error ? err.message : String(err) }, 503);
    }
  }

  if (
    method === 'POST' &&
    (pathname === '/api/v1/webhooks/creem' || pathname === '/api/v1/billing/webhook/creem')
  ) {
    if (!env.CREEM_WEBHOOK_SECRET) {
      return jsonResponse({ error: 'Creem webhook secret is not configured' }, 503);
    }
    const rawBody = await req.text();
    const sigHeader = req.headers.get('creem-signature');
    if (!(await verifyCreemSignature(rawBody, sigHeader, env.CREEM_WEBHOOK_SECRET))) {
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
        product?: string | { id?: string; price?: number };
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

    const obj = evt.object;
    const meta = obj?.metadata ?? obj?.order?.metadata ?? {};
    const tenantId = meta.tenant_id;

    if (evt.eventType === 'checkout.completed' || evt.eventType === 'subscription.paid') {
      const productId =
        typeof obj?.product === 'string'
          ? obj.product
          : (obj?.product?.id ?? obj?.order?.product);
      const productPrice = typeof obj?.product === 'object' ? obj.product?.price : undefined;
      const productIds = getCreemProductIds(env);
      const mappedPackId =
        meta.pack_id ??
        Object.entries(productIds).find(([, pid]) => pid && pid === productId)?.[0];
      const pack = mappedPackId ? getBillingPack(mappedPackId) : undefined;
      const macSeconds = Number(meta.mac_seconds ?? pack?.macSeconds ?? 0);
      const rawUpgradePlan = (meta.upgrade_plan ?? pack?.upgradePlan) as TenantPlan | undefined;
      const upgradePlan =
        rawUpgradePlan && ALLOWED_WEBHOOK_PLANS.has(rawUpgradePlan) ? rawUpgradePlan : undefined;
      const amountCents = Number(
        obj?.order?.amount_paid ?? obj?.order?.amount ?? productPrice ?? pack?.amountCents ?? 0
      );
      if (tenantId && Number.isFinite(macSeconds) && macSeconds > 0) {
        const res = await applyBillingCreditD1(env, {
          eventId: `creem:${evt.id}`,
          tenantId,
          kind: `creem:${evt.eventType}`,
          macSecondsDelta: Math.floor(macSeconds),
          amountCents,
          upgradePlan,
        });
        return jsonResponse({ received: true, applied: res.applied, tenant: res.tenant });
      }
    }

    if (
      evt.eventType === 'subscription.canceled' ||
      evt.eventType === 'subscription.expired' ||
      evt.eventType === 'subscription.revoked'
    ) {
      if (tenantId) {
        const res = await applySubscriptionRevocationD1(env, {
          eventId: `creem:${evt.id}`,
          tenantId,
          kind: `creem:${evt.eventType}`,
        });
        return jsonResponse({ received: true, applied: res.applied, tenant: res.tenant });
      }
    }
    return jsonResponse({ received: true, applied: false });
  }

  if (method === 'POST' && pathname === '/api/v1/webhooks/stripe') {
    if (!env.STRIPE_WEBHOOK_SECRET) {
      return jsonResponse({ error: 'Stripe webhook secret is not configured' }, 503);
    }
    const rawBody = await req.text();
    const sigHeader = req.headers.get('stripe-signature');
    if (!(await verifyStripeSignature(rawBody, sigHeader, env.STRIPE_WEBHOOK_SECRET))) {
      return jsonResponse({ error: 'Invalid Stripe webhook signature' }, 400);
    }
    let evt: {
      id?: string;
      type?: string;
      data?: { object?: { amount_total?: number; metadata?: Record<string, string> } };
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
        const res = await applyBillingCreditD1(env, {
          eventId: `stripe:${evt.id}`,
          tenantId,
          kind: evt.type,
          macSecondsDelta: Math.floor(macSeconds),
          amountCents: Number(obj?.amount_total ?? 0),
          upgradePlan,
        });
        return jsonResponse({ received: true, applied: res.applied, tenant: res.tenant });
      }
    }
    return jsonResponse({ received: true, applied: false });
  }

  // 7. Encrypted Apple App Store Connect credentials (`PUT /api/v1/apple-credentials`)
  if (method === 'PUT' && pathname === '/api/v1/apple-credentials') {
    const tenant = await authenticateTenant(env, extractBearerToken(req));
    if (!tenant) return jsonResponse({ error: 'Unauthorized' }, 401);
    if (!env.OPENPEACH_PLATFORM_MASTER_KEY) {
      return jsonResponse({ error: 'OPENPEACH_PLATFORM_MASTER_KEY is not configured' }, 503);
    }
    let body: Record<string, unknown>;
    try {
      body = (await req.json()) as Record<string, unknown>;
    } catch {
      return jsonResponse({ error: 'Invalid JSON body' }, 400);
    }
    const issuerId = typeof body.issuerId === 'string' ? body.issuerId.trim() : '';
    const keyId = typeof body.keyId === 'string' ? body.keyId.trim() : '';
    const privateKeyPem = typeof body.privateKeyPem === 'string' ? body.privateKeyPem.trim() : '';
    const teamId = typeof body.teamId === 'string' ? body.teamId.trim() : null;
    if (!issuerId || !keyId || !privateKeyPem) {
      return jsonResponse({ error: 'issuerId, keyId, and privateKeyPem are required' }, 400);
    }
    const encrypted = await encryptJson(
      { issuerId, keyId, teamId, privateKeyPem },
      env.OPENPEACH_PLATFORM_MASTER_KEY
    );
    const updatedAt = Date.now();
    await env.DB.prepare(
      `INSERT INTO apple_credentials (tenant_id, issuer_id, key_id, team_id, encrypted_payload, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(tenant_id) DO UPDATE SET
         issuer_id = excluded.issuer_id,
         key_id = excluded.key_id,
         team_id = excluded.team_id,
         encrypted_payload = excluded.encrypted_payload,
         updated_at = excluded.updated_at`
    )
      .bind(tenant.id, issuerId, keyId, teamId, encrypted, updatedAt)
      .run();
    return jsonResponse({
      ok: true,
      appleCredentials: { issuerId, keyId, teamId: teamId ?? undefined, updatedAt },
    });
  }

  // 8. List & Upload Zero-VM Previews (R2-backed)
  if (method === 'GET' && pathname === '/api/v1/previews') {
    const tenant = await authenticateTenant(env, extractBearerToken(req));
    if (!tenant) return jsonResponse({ error: 'Unauthorized' }, 401);
    const rows = await env.DB.prepare(
      `SELECT id, tenant_id, name, framework, bundle_bytes, build_ms, status, created_at
       FROM previews WHERE tenant_id = ? ORDER BY created_at DESC LIMIT 50`
    )
      .bind(tenant.id)
      .all<{
        id: string;
        tenant_id: string;
        name: string;
        framework: string;
        bundle_bytes: number;
        build_ms: number;
        status: string;
        created_at: number;
      }>();
    return jsonResponse({
      previews: rows.results.map((p) => ({
        id: p.id,
        tenantId: p.tenant_id,
        name: p.name,
        framework: p.framework,
        bundleBytes: p.bundle_bytes,
        buildMs: p.build_ms,
        status: p.status,
        createdAt: p.created_at,
        previewUrl: formatPreviewUrl(p.id),
      })),
    });
  }

  if (method === 'POST' && (pathname === '/api/v1/previews/upload' || pathname === '/api/v1/previews')) {
    const tenant = await authenticateTenant(env, extractBearerToken(req));
    if (!tenant) return jsonResponse({ error: 'Unauthorized' }, 401);
    const ct = (req.headers.get('content-type') || '').toLowerCase();
    if (!ct.includes('application/json')) {
      return jsonResponse(
        {
          error:
            'Cloudflare Workers hosts pre-built static previews directly on R2. Build locally or in CI with `bunx @openpeach/cli build` and upload via JSON `{ name, framework, files: [{ path, contentBase64 }] }` to `POST /api/v1/previews/upload`.',
        },
        415
      );
    }
    let body: {
      name?: string;
      framework?: string;
      buildMs?: number;
      files?: Array<{ path: string; contentBase64: string; contentType?: string }>;
    };
    try {
      body = (await req.json()) as typeof body;
    } catch {
      return jsonResponse({ error: 'Invalid JSON body' }, 400);
    }
    const files = Array.isArray(body.files) ? body.files : [];
    if (files.length === 0) {
      return jsonResponse({ error: 'files array is required and must not be empty' }, 400);
    }
    if (files.length > MAX_PREVIEW_FILES) {
      return jsonResponse({ error: `Too many files (max ${MAX_PREVIEW_FILES})` }, 413);
    }

    const validated: Array<{ rel: string; bytes: Uint8Array; contentType: string }> = [];
    const seenPaths = new Set<string>();
    let totalBytes = 0;

    for (const f of files) {
      if (!f || typeof f.path !== 'string' || typeof f.contentBase64 !== 'string') {
        return jsonResponse({ error: 'Each file must include string path and contentBase64' }, 400);
      }
      const rel = sanitizeRelPath(f.path);
      if (!rel) return jsonResponse({ error: `Invalid file path: ${f.path}` }, 400);
      if (seenPaths.has(rel)) {
        return jsonResponse({ error: `Duplicate file path: ${rel}` }, 400);
      }
      seenPaths.add(rel);
      let bytes: Uint8Array;
      try {
        bytes = base64ToBytes(f.contentBase64);
      } catch {
        return jsonResponse({ error: `Invalid base64 payload for ${rel}` }, 400);
      }
      totalBytes += bytes.byteLength;
      if (totalBytes > MAX_PREVIEW_BYTES) {
        return jsonResponse({ error: `Preview bundle exceeds max size (${MAX_PREVIEW_BYTES} bytes)` }, 413);
      }
      validated.push({ rel, bytes, contentType: guessContentType(rel) });
    }

    const previewId = `prv_${randomHex(6)}`;
    const r2Prefix = `previews/${previewId}`;

    for (const item of validated) {
      await env.PREVIEWS.put(`${r2Prefix}/${item.rel}`, item.bytes, {
        httpMetadata: { contentType: item.contentType },
      });
    }

    const now = Date.now();
    const name = (body.name || 'Untitled Preview').trim();
    const framework = (body.framework || 'unknown').trim();
    const buildMs = Number.isFinite(body.buildMs) ? Math.max(0, Math.floor(body.buildMs!)) : 0;

    await env.DB.prepare(
      `INSERT INTO previews (id, tenant_id, name, framework, r2_prefix, bundle_bytes, build_ms, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'ready', ?)`
    )
      .bind(previewId, tenant.id, name, framework, r2Prefix, totalBytes, buildMs, now)
      .run();

    return jsonResponse(
      {
        preview: {
          id: previewId,
          tenantId: tenant.id,
          name,
          framework,
          bundleBytes: totalBytes,
          buildMs,
          status: 'ready',
          createdAt: now,
          previewUrl: formatPreviewUrl(previewId),
        },
      },
      201
    );
  }

  // 9. Native Jobs list (D1-backed)
  if (method === 'GET' && pathname === '/api/v1/native-jobs') {
    const tenant = await authenticateTenant(env, extractBearerToken(req));
    if (!tenant) return jsonResponse({ error: 'Unauthorized' }, 401);
    const rows = await env.DB.prepare(
      `SELECT id, tenant_id, preview_id, mode, device, status, worker_job_id, error, created_at, updated_at
       FROM native_jobs WHERE tenant_id = ? ORDER BY created_at DESC LIMIT 50`
    )
      .bind(tenant.id)
      .all();
    return jsonResponse({ jobs: rows.results });
  }

  if (
    env.ASSETS &&
    !pathname.startsWith('/api/') &&
    !pathname.startsWith('/p/') &&
    !pathname.startsWith('/_openpeach_shared/')
  ) {
    return env.ASSETS.fetch(req);
  }

  return jsonResponse({ error: 'Not Found' }, 404);
}

export default {
  fetch(req: Request, env: PlatformCfEnv): Promise<Response> {
    return handlePlatformCfRequest(req, env);
  },
};
