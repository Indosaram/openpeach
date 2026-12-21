/**
 * @openpeach/platform — OAuth (GitHub / Google) & Stripe Billing Helpers
 */

import { createHmac, timingSafeEqual } from 'node:crypto';
import type { OAuthProvider, TenantPlan } from './store.ts';

export interface BillingPack {
  id: string;
  label: string;
  description: string;
  macSeconds: number;
  amountCents: number;
  upgradePlan?: TenantPlan;
  includedBuilds?: number;
  billingCycle?: 'one-time' | 'monthly';
  features?: readonly string[];
}

export const BILLING_PACKS: readonly BillingPack[] = Object.freeze([
  {
    id: 'pack_30m',
    label: 'Starter Top-Up (10 Real-iPhone Builds)',
    description: '10 on-demand Mac mini M4 builds (1,800s pool) for device archives & TestFlight.',
    macSeconds: 1800,
    amountCents: 1500,
    includedBuilds: 10,
    billingCycle: 'one-time',
    features: Object.freeze([
      '10 on-demand Mac mini M4 builds',
      '1,800s metered build pool',
      'Device archives & TestFlight uploads',
    ]),
  },
  {
    id: 'pro_1h',
    label: 'Pro Plan (PR Hub + 20 Builds/mo)',
    description: 'Unlimited Zero-VM PR Previews, team access controls, TestFlight signing + 20 M4 builds (3,600s pool).',
    macSeconds: 3600,
    amountCents: 2900,
    upgradePlan: 'pro',
    includedBuilds: 20,
    billingCycle: 'monthly',
    features: Object.freeze([
      'Unlimited Zero-VM PR Previews',
      'Team access controls & TestFlight signing',
      '20 M4 builds/mo (3,600s pool)',
    ]),
  },
  {
    id: 'scale_5h',
    label: 'Team / Scale (100 Builds + Dedicated Pool)',
    description: 'Unlimited Zero-VM previews, SSO/audit logs, priority M4 worker pool + 100 builds (18,000s pool).',
    macSeconds: 18000,
    amountCents: 9900,
    upgradePlan: 'enterprise',
    includedBuilds: 100,
    billingCycle: 'monthly',
    features: Object.freeze([
      'Unlimited Zero-VM previews',
      'SSO & audit logs',
      'Priority M4 worker pool + 100 builds (18,000s)',
    ]),
  },
]);

export interface OAuthProviderConfig {
  clientId: string;
  clientSecret: string;
}

export interface OAuthConfig {
  github?: OAuthProviderConfig;
  google?: OAuthProviderConfig;
  publicBaseUrl?: string;
  exchangeOverride?: (
    provider: OAuthProvider,
    code: string,
    redirectUri: string
  ) => Promise<{ subject: string; email: string; name?: string }>;
}

export interface StripeConfig {
  secretKey?: string;
  webhookSecret?: string;
  checkoutOverride?: (opts: {
    tenantId: string;
    pack: BillingPack;
    successUrl: string;
    cancelUrl: string;
  }) => Promise<{ id: string; url: string }>;
}

export interface CreemConfig {
  apiKey?: string;
  webhookSecret?: string;
  testMode?: boolean;
  /** Map from OpenPeach pack ID (`pack_30m`, `pro_1h`, `scale_5h`) to Creem `prod_...` ID. */
  productIds?: Partial<Record<string, string>>;
  checkoutOverride?: (opts: {
    tenantId: string;
    pack: BillingPack;
    productId: string;
    successUrl: string;
    customerEmail?: string;
  }) => Promise<{ id: string; url: string }>;
}

export function getBillingPack(packId: string): BillingPack | undefined {
  return BILLING_PACKS.find((p) => p.id === packId);
}

/**
 * Verifies a Creem `creem-signature` header (HMAC-SHA256 hex digest of raw request body)
 * using constant-time comparison.
 */
export function verifyCreemSignature(
  rawBody: string,
  sigHeader: string | null,
  webhookSecret: string
): boolean {
  if (!sigHeader || !webhookSecret) return false;
  const sig = sigHeader.trim();
  if (!/^[0-9a-f]{64}$/i.test(sig)) return false;
  const expectedHex = createHmac('sha256', webhookSecret).update(rawBody, 'utf8').digest('hex');
  return timingSafeEqual(Buffer.from(sig, 'hex'), Buffer.from(expectedHex, 'hex'));
}

export function signCreemPayloadForTest(rawBody: string, webhookSecret: string): string {
  return createHmac('sha256', webhookSecret).update(rawBody, 'utf8').digest('hex');
}

export async function createCreemCheckoutSession(opts: {
  creem: CreemConfig;
  tenantId: string;
  pack: BillingPack;
  successUrl: string;
  customerEmail?: string;
}): Promise<{ id: string; url: string }> {
  const productId = opts.creem.productIds?.[opts.pack.id]?.trim() || '';
  if (opts.creem.checkoutOverride) {
    return opts.creem.checkoutOverride({
      tenantId: opts.tenantId,
      pack: opts.pack,
      productId: productId || `prod_${opts.pack.id}`,
      successUrl: opts.successUrl,
      customerEmail: opts.customerEmail,
    });
  }
  if (!opts.creem.apiKey) {
    throw new Error('Creem billing is not configured on this server (missing CREEM_API_KEY)');
  }
  if (!productId) {
    throw new Error(
      `Creem product ID is not configured for pack "${opts.pack.id}" (set CREEM_PRODUCT_${opts.pack.id.toUpperCase()})`
    );
  }
  const isTest = opts.creem.testMode === true || opts.creem.apiKey.startsWith('creem_test_');
  const apiBase = isTest ? 'https://test-api.creem.io' : 'https://api.creem.io';
  const payload: Record<string, unknown> = {
    product_id: productId,
    request_id: `${opts.tenantId}:${opts.pack.id}:${Date.now()}`,
    success_url: opts.successUrl,
    metadata: {
      tenant_id: opts.tenantId,
      pack_id: opts.pack.id,
      mac_seconds: String(opts.pack.macSeconds),
      ...(opts.pack.upgradePlan ? { upgrade_plan: opts.pack.upgradePlan } : {}),
    },
  };
  if (opts.customerEmail) {
    payload.customer = { email: opts.customerEmail };
  }
  const res = await fetch(`${apiBase}/v1/checkouts`, {
    method: 'POST',
    headers: {
      'x-api-key': opts.creem.apiKey,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  });
  const json = (await res.json()) as {
    id?: string;
    checkout_url?: string;
    message?: string;
    error?: string;
  };
  if (!res.ok || !json.id || !json.checkout_url) {
    throw new Error(json.message ?? json.error ?? `Creem checkout failed (${res.status})`);
  }
  return { id: json.id, url: json.checkout_url };
}

/**
 * Verifies a Stripe `Stripe-Signature` header (`t=<ts>,v1=<hmac_hex>`)
 * using HMAC-SHA256 + constant-time comparison + 300s replay window.
 */
export function verifyStripeSignature(
  rawBody: string,
  sigHeader: string | null,
  webhookSecret: string,
  nowSec = Math.floor(Date.now() / 1000)
): boolean {
  if (!sigHeader || !webhookSecret) return false;
  const parts = sigHeader.split(',').map((s) => s.trim());
  let timestamp = '';
  const signatures: string[] = [];
  for (const part of parts) {
    const [k, v] = part.split('=');
    if (k === 't' && v) timestamp = v;
    if (k === 'v1' && v) signatures.push(v);
  }
  const tsNum = Number(timestamp);
  if (!timestamp || !Number.isFinite(tsNum) || signatures.length === 0) return false;
  if (Math.abs(nowSec - tsNum) > 300) return false;

  const expectedHex = createHmac('sha256', webhookSecret)
    .update(`${timestamp}.${rawBody}`, 'utf8')
    .digest('hex');
  const expectedBuf = Buffer.from(expectedHex, 'hex');
  for (const sig of signatures) {
    if (!/^[0-9a-f]{64}$/i.test(sig)) continue;
    const sigBuf = Buffer.from(sig, 'hex');
    if (sigBuf.length === expectedBuf.length && timingSafeEqual(sigBuf, expectedBuf)) {
      return true;
    }
  }
  return false;
}

export function signStripePayloadForTest(
  rawBody: string,
  webhookSecret: string,
  timestampSec = Math.floor(Date.now() / 1000)
): string {
  const sig = createHmac('sha256', webhookSecret)
    .update(`${timestampSec}.${rawBody}`, 'utf8')
    .digest('hex');
  return `t=${timestampSec},v1=${sig}`;
}

export async function createStripeCheckoutSession(opts: {
  stripe: StripeConfig;
  tenantId: string;
  pack: BillingPack;
  successUrl: string;
  cancelUrl: string;
}): Promise<{ id: string; url: string }> {
  if (opts.stripe.checkoutOverride) {
    return opts.stripe.checkoutOverride({
      tenantId: opts.tenantId,
      pack: opts.pack,
      successUrl: opts.successUrl,
      cancelUrl: opts.cancelUrl,
    });
  }
  if (!opts.stripe.secretKey) {
    throw new Error('Stripe billing is not configured on this server (missing STRIPE_SECRET_KEY)');
  }
  const body = new URLSearchParams();
  body.set('mode', 'payment');
  body.set('success_url', opts.successUrl);
  body.set('cancel_url', opts.cancelUrl);
  body.set('line_items[0][quantity]', '1');
  body.set('line_items[0][price_data][currency]', 'usd');
  body.set('line_items[0][price_data][unit_amount]', String(opts.pack.amountCents));
  body.set('line_items[0][price_data][product_data][name]', `OpenPeach ${opts.pack.label}`);
  body.set('line_items[0][price_data][product_data][description]', opts.pack.description);
  body.set('metadata[tenant_id]', opts.tenantId);
  body.set('metadata[pack_id]', opts.pack.id);
  body.set('metadata[mac_seconds]', String(opts.pack.macSeconds));
  if (opts.pack.upgradePlan) {
    body.set('metadata[upgrade_plan]', opts.pack.upgradePlan);
  }

  const res = await fetch('https://api.stripe.com/v1/checkout/sessions', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${opts.stripe.secretKey}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: body.toString(),
  });
  const json = (await res.json()) as { id?: string; url?: string; error?: { message?: string } };
  if (!res.ok || !json.id || !json.url) {
    throw new Error(json.error?.message ?? `Stripe checkout failed (${res.status})`);
  }
  return { id: json.id, url: json.url };
}

export function buildOAuthAuthorizeUrl(
  provider: OAuthProvider,
  cfg: OAuthProviderConfig,
  redirectUri: string,
  state: string
): string {
  if (provider === 'github') {
    const u = new URL('https://github.com/login/oauth/authorize');
    u.searchParams.set('client_id', cfg.clientId);
    u.searchParams.set('redirect_uri', redirectUri);
    u.searchParams.set('scope', 'read:user user:email');
    u.searchParams.set('state', state);
    return u.toString();
  }
  const u = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  u.searchParams.set('client_id', cfg.clientId);
  u.searchParams.set('redirect_uri', redirectUri);
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('scope', 'openid email profile');
  u.searchParams.set('state', state);
  return u.toString();
}

export async function exchangeOAuthCode(
  provider: OAuthProvider,
  oauth: OAuthConfig,
  code: string,
  redirectUri: string
): Promise<{ subject: string; email: string; name?: string }> {
  if (oauth.exchangeOverride) {
    return oauth.exchangeOverride(provider, code, redirectUri);
  }
  const cfg = provider === 'github' ? oauth.github : oauth.google;
  if (!cfg) {
    throw new Error(`OAuth provider "${provider}" is not configured`);
  }

  if (provider === 'github') {
    const tokRes = await fetch('https://github.com/login/oauth/access_token', {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        client_id: cfg.clientId,
        client_secret: cfg.clientSecret,
        code,
        redirect_uri: redirectUri,
      }),
    });
    const tokJson = (await tokRes.json()) as { access_token?: string; error_description?: string };
    if (!tokRes.ok || !tokJson.access_token) {
      throw new Error(tokJson.error_description ?? 'GitHub OAuth token exchange failed');
    }
    const headers = {
      Authorization: `Bearer ${tokJson.access_token}`,
      Accept: 'application/vnd.github+json',
      'User-Agent': 'OpenPeach-Platform',
    };
    const userRes = await fetch('https://api.github.com/user', { headers });
    const userJson = (await userRes.json()) as { id?: number; email?: string | null; name?: string; login?: string };
    if (!userRes.ok || !userJson.id) throw new Error('GitHub user lookup failed');
    let email = '';
    const emailsRes = await fetch('https://api.github.com/user/emails', { headers });
    if (emailsRes.ok) {
      const list = (await emailsRes.json()) as Array<{ email: string; primary: boolean; verified: boolean }>;
      email = (list.find((e) => e.primary && e.verified) ?? list.find((e) => e.verified))?.email ?? '';
    }
    if (!email) throw new Error('GitHub account has no verified email address');
    return {
      subject: String(userJson.id),
      email,
      name: userJson.name || userJson.login || email.split('@')[0],
    };
  }

  // Google OAuth
  const body = new URLSearchParams({
    client_id: cfg.clientId,
    client_secret: cfg.clientSecret,
    code,
    redirect_uri: redirectUri,
    grant_type: 'authorization_code',
  });
  const tokRes = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });
  const tokJson = (await tokRes.json()) as { access_token?: string; error_description?: string };
  if (!tokRes.ok || !tokJson.access_token) {
    throw new Error(tokJson.error_description ?? 'Google OAuth token exchange failed');
  }
  const infoRes = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
    headers: { Authorization: `Bearer ${tokJson.access_token}` },
  });
  const info = (await infoRes.json()) as {
    sub?: string;
    email?: string;
    email_verified?: boolean;
    name?: string;
  };
  if (!infoRes.ok || !info.sub || !info.email || info.email_verified !== true) {
    throw new Error('Google account has no verified email address');
  }
  return { subject: info.sub, email: info.email, name: info.name };
}
