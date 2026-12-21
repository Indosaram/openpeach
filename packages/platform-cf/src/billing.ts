/**
 * @openpeach/platform-cf — Creem.io (Primary MoR), Stripe (Fallback) & OAuth helpers
 */

export type TenantPlan = 'free' | 'pro' | 'enterprise' | 'self-hosted';
export type OAuthProvider = 'github' | 'google';

export const PLAN_RANK: Record<TenantPlan, number> = {
  free: 0,
  pro: 1,
  enterprise: 2,
  'self-hosted': 3,
};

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
    description:
      'Unlimited Zero-VM PR Previews, team access controls, TestFlight signing + 20 M4 builds (3,600s pool).',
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
    description:
      'Unlimited Zero-VM previews, SSO/audit logs, priority M4 worker pool + 100 builds (18,000s pool).',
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

export function getBillingPack(packId: string): BillingPack | undefined {
  return BILLING_PACKS.find((p) => p.id === packId);
}

export async function createCreemCheckoutSession(opts: {
  apiKey: string;
  productId: string;
  testMode?: boolean;
  tenantId: string;
  pack: BillingPack;
  successUrl: string;
  customerEmail?: string;
}): Promise<{ id: string; url: string }> {
  const isTest = opts.testMode === true || opts.apiKey.startsWith('creem_test_');
  const apiBase = isTest ? 'https://test-api.creem.io' : 'https://api.creem.io';
  const payload: Record<string, unknown> = {
    product_id: opts.productId,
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
      'x-api-key': opts.apiKey,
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

export async function createStripeCheckoutSession(opts: {
  secretKey: string;
  tenantId: string;
  pack: BillingPack;
  successUrl: string;
  cancelUrl: string;
}): Promise<{ id: string; url: string }> {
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
      Authorization: `Bearer ${opts.secretKey}`,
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
  clientId: string,
  redirectUri: string,
  state: string
): string {
  if (provider === 'github') {
    const u = new URL('https://github.com/login/oauth/authorize');
    u.searchParams.set('client_id', clientId);
    u.searchParams.set('redirect_uri', redirectUri);
    u.searchParams.set('scope', 'read:user user:email');
    u.searchParams.set('state', state);
    return u.toString();
  }
  const u = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  u.searchParams.set('client_id', clientId);
  u.searchParams.set('redirect_uri', redirectUri);
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('scope', 'openid email profile');
  u.searchParams.set('state', state);
  return u.toString();
}

export async function exchangeOAuthCode(
  provider: OAuthProvider,
  clientId: string,
  clientSecret: string,
  code: string,
  redirectUri: string
): Promise<{ subject: string; email: string; name?: string }> {
  if (provider === 'github') {
    const tokRes = await fetch('https://github.com/login/oauth/access_token', {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        client_id: clientId,
        client_secret: clientSecret,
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
      'User-Agent': 'OpenPeach-Platform-CF',
    };
    const userRes = await fetch('https://api.github.com/user', { headers });
    const userJson = (await userRes.json()) as {
      id?: number;
      email?: string | null;
      name?: string;
      login?: string;
    };
    if (!userRes.ok || !userJson.id) throw new Error('GitHub user lookup failed');
    let email = '';
    const emailsRes = await fetch('https://api.github.com/user/emails', { headers });
    if (emailsRes.ok) {
      const list = (await emailsRes.json()) as Array<{
        email: string;
        primary: boolean;
        verified: boolean;
      }>;
      email =
        (list.find((e) => e.primary && e.verified) ?? list.find((e) => e.verified))?.email ?? '';
    }
    if (!email) throw new Error('GitHub account has no verified email address');
    return {
      subject: String(userJson.id),
      email,
      name: userJson.name || userJson.login || email.split('@')[0],
    };
  }

  const body = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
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
