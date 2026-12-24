import { describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { signCreemPayloadForTest } from '../src/crypto.ts';
import {
  handlePlatformCfRequest,
  type D1DatabaseLike,
  type D1PreparedStatementLike,
  type PlatformCfEnv,
  type R2BucketLike,
} from '../src/worker.ts';

function createMockD1(): D1DatabaseLike {
  const db = new Database(':memory:');
  const migrationSql = fs.readFileSync(
    path.resolve(import.meta.dir, '../migrations/0001_init.sql'),
    'utf8'
  );
  db.exec(migrationSql);

  const wrap = (sql: string, params: unknown[]): D1PreparedStatementLike => ({
    bind(...values: unknown[]) {
      return wrap(sql, values);
    },
    async first<T = Record<string, unknown>>() {
      return (db.query(sql).get(...(params as any[])) as T | null) ?? null;
    },
    async all<T = Record<string, unknown>>() {
      return { results: db.query(sql).all(...(params as any[])) as T[] };
    },
    async run() {
      const res = db.query(sql).run(...(params as any[]));
      return { success: true, meta: { changes: res.changes } };
    },
  });
  return {
    prepare(query: string) {
      return wrap(query, []);
    },
  };
}

function createMockR2(): R2BucketLike & { size: () => number } {
  const store = new Map<string, { data: Uint8Array; contentType?: string }>();
  return {
    async get(key: string) {
      const entry = store.get(key);
      if (!entry) return null;
      return {
        body: entry.data,
        httpMetadata: { contentType: entry.contentType },
        async arrayBuffer() {
          return entry.data.slice().buffer;
        },
      };
    },
    async put(key: string, value: ArrayBuffer | Uint8Array | string, options) {
      const bytes =
        typeof value === 'string'
          ? new TextEncoder().encode(value)
          : value instanceof Uint8Array
            ? value
            : new Uint8Array(value);
      store.set(key, { data: bytes, contentType: options?.httpMetadata?.contentType });
    },
    async delete(keys: string | string[]) {
      for (const k of Array.isArray(keys) ? keys : [keys]) store.delete(k);
    },
    size: () => store.size,
  };
}

function makeEnv(overrides?: Partial<PlatformCfEnv>): PlatformCfEnv {
  return {
    DB: createMockD1(),
    PREVIEWS: createMockR2(),
    OPENPEACH_PLATFORM_MODE: 'managed',
    OPENPEACH_PLATFORM_MASTER_KEY: 'cf-test-master-key-64-chars-0123456789abcdef0123456789abcdef',
    CREEM_API_KEY: 'creem_test_key_cf',
    CREEM_WEBHOOK_SECRET: 'whsec_creem_cf_secret',
    CREEM_PRODUCT_PACK_30M: 'prod_cf_starter',
    CREEM_PRODUCT_PRO_1H: 'prod_cf_pro',
    CREEM_PRODUCT_SCALE_5H: 'prod_cf_scale',
    __testCreemCheckout: async ({ tenantId, packId, productId, successUrl, customerEmail }) => ({
      id: `ch_cf_${packId}_${tenantId}`,
      url: `https://checkout.creem.io/test/${productId}?email=${encodeURIComponent(customerEmail ?? '')}&success=${encodeURIComponent(successUrl)}`,
    }),
    ...overrides,
  };
}

describe('@openpeach/platform-cf — All-Cloudflare Workers + D1 + R2 E2E', () => {
  test('healthz, BFF console, auth lifecycle, Creem checkout + signed webhooks (idempotent + revocation), Apple .p8 encryption, and R2 CSP-sandboxed previews', async () => {
    const env = makeEnv();
    const call = (pathStr: string, init?: RequestInit) =>
      handlePlatformCfRequest(new Request(`https://openpeach-platform.workers.dev${pathStr}`, init), env);

    // 1. Healthz & Console
    const hz = await call('/healthz');
    expect(hz.status).toBe(200);
    const hzBody = (await hz.json()) as { ok: boolean; runtime: string; billingProvider: string };
    expect(hzBody.ok).toBe(true);
    expect(hzBody.runtime).toBe('cloudflare-workers');
    expect(hzBody.billingProvider).toBe('creem');

    const home = await call('/');
    expect(home.status).toBe(200);
    expect(await home.text()).toContain('OpenPeach Platform — Managed Cloud');

    // 2. Register + Login + /me
    const reg = await call('/api/v1/auth/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        email: 'cf-founder@example.com',
        password: 'super-secret-password',
        name: 'CF Founder',
      }),
    });
    expect(reg.status).toBe(201);
    const { apiKey, sessionToken, tenant } = (await reg.json()) as {
      apiKey: string;
      sessionToken: string;
      tenant: { id: string; plan: string; macSecondsBalance: number };
    };
    expect(tenant.plan).toBe('free');
    expect(tenant.macSecondsBalance).toBe(300);

    const meRes = await call('/api/v1/me', {
      headers: { authorization: `Bearer ${sessionToken}` },
    });
    expect(meRes.status).toBe(200);
    const meBody = (await meRes.json()) as { creemConfigured: boolean; billingProvider: string };
    expect(meBody.creemConfigured).toBe(true);
    expect(meBody.billingProvider).toBe('creem');

    // 3. Creem checkout with prefilled customer email
    const co = await call('/api/v1/billing/checkout', {
      method: 'POST',
      headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
      body: JSON.stringify({ packId: 'pro_1h' }),
    });
    expect(co.status).toBe(200);
    const coBody = (await co.json()) as { provider: string; checkoutUrl: string };
    expect(coBody.provider).toBe('creem');
    expect(coBody.checkoutUrl).toContain('prod_cf_pro');
    expect(coBody.checkoutUrl).toContain('email=cf-founder%40example.com');

    // 4. Creem webhook rejects bad signature
    const badWh = await call('/api/v1/webhooks/creem', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'creem-signature': '0'.repeat(64) },
      body: JSON.stringify({ id: 'evt_bad', eventType: 'checkout.completed' }),
    });
    expect(badWh.status).toBe(400);

    // 5. Creem checkout.completed credits balance & upgrades to pro (idempotent)
    const payBody = JSON.stringify({
      id: 'evt_cf_001',
      eventType: 'checkout.completed',
      object: {
        id: 'ch_cf_001',
        order: { amount_paid: 2900, product: 'prod_cf_pro' },
        metadata: { tenant_id: tenant.id, pack_id: 'pro_1h', mac_seconds: '3600', upgrade_plan: 'pro' },
      },
    });
    const sig1 = await signCreemPayloadForTest(payBody, env.CREEM_WEBHOOK_SECRET!);
    const wh1 = await call('/api/v1/webhooks/creem', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'creem-signature': sig1 },
      body: payBody,
    });
    expect(wh1.status).toBe(200);
    const wh1Json = (await wh1.json()) as { applied: boolean; tenant: { plan: string; macSecondsBalance: number } };
    expect(wh1Json.applied).toBe(true);
    expect(wh1Json.tenant.plan).toBe('pro');
    expect(wh1Json.tenant.macSecondsBalance).toBe(3900);

    const wh1Dup = await call('/api/v1/webhooks/creem', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'creem-signature': sig1 },
      body: payBody,
    });
    expect(((await wh1Dup.json()) as { applied: boolean }).applied).toBe(false);

    // 6. Creem subscription.canceled downgrades plan while keeping credits
    const cancelBody = JSON.stringify({
      id: 'evt_cf_cancel_002',
      eventType: 'subscription.canceled',
      object: { id: 'sub_1', metadata: { tenant_id: tenant.id } },
    });
    const sig2 = await signCreemPayloadForTest(cancelBody, env.CREEM_WEBHOOK_SECRET!);
    const wh2 = await call('/api/v1/webhooks/creem', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'creem-signature': sig2 },
      body: cancelBody,
    });
    const wh2Json = (await wh2.json()) as { applied: boolean; tenant: { plan: string; macSecondsBalance: number } };
    expect(wh2Json.applied).toBe(true);
    expect(wh2Json.tenant.plan).toBe('free');
    expect(wh2Json.tenant.macSecondsBalance).toBe(3900);

    // 7. Encrypted Apple .p8 credentials
    const appleRes = await call('/api/v1/apple-credentials', {
      method: 'PUT',
      headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        issuerId: 'iss_test_1',
        keyId: 'KEY1234567',
        privateKeyPem: '-----BEGIN PRIVATE KEY-----\nTEST\n-----END PRIVATE KEY-----',
      }),
    });
    expect(appleRes.status).toBe(200);

    // 8. R2 Preview upload & CSP-sandboxed serving
    const htmlB64 = btoa('<!doctype html><html><body><h1>Hello CF R2</h1></body></html>');
    const upRes = await call('/api/v1/previews/upload', {
      method: 'POST',
      headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'Counter Demo',
        framework: 'swiftui',
        buildMs: 120,
        files: [{ path: 'index.html', contentBase64: htmlB64 }],
      }),
    });
    expect(upRes.status).toBe(201);
    const { preview } = (await upRes.json()) as { preview: { id: string; previewUrl: string } };
    expect(preview.previewUrl).toBe(`/p/${preview.id}/`);

    const served = await call(`/p/${preview.id}/`);
    expect(served.status).toBe(200);
    expect(served.headers.get('content-security-policy')).toBe(
      'sandbox allow-scripts allow-forms allow-pointer-lock'
    );
    expect(served.headers.get('x-content-type-options')).toBe('nosniff');
    expect(await served.text()).toContain('Hello CF R2');

    // 9. Security regression: SVG content-type spoofing is ignored & sandboxed with CSP + nosniff
    const svgB64 = btoa('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    const svgUp = await call('/api/v1/previews/upload', {
      method: 'POST',
      headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'SVG Sandbox Test',
        files: [{ path: 'evil.svg', contentBase64: svgB64, contentType: 'text/html' }],
      }),
    });
    expect(svgUp.status).toBe(201);
    const { preview: svgPrev } = (await svgUp.json()) as { preview: { id: string } };
    const svgServed = await call(`/p/${svgPrev.id}/evil.svg`);
    expect(svgServed.status).toBe(200);
    expect(svgServed.headers.get('content-type')).toBe('image/svg+xml');
    expect(svgServed.headers.get('x-content-type-options')).toBe('nosniff');
    expect(svgServed.headers.get('content-security-policy')).toBe(
      'sandbox allow-scripts allow-forms allow-pointer-lock'
    );

    // 10. Upload validation regression: malformed base64 returns 400 (not 500) & writes 0 R2 objects
    const r2Mock = env.PREVIEWS as ReturnType<typeof createMockR2>;
    const r2CountBefore = r2Mock.size();
    const badB64Res = await call('/api/v1/previews/upload', {
      method: 'POST',
      headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'Bad Upload',
        files: [
          { path: 'ok.txt', contentBase64: btoa('ok') },
          { path: 'bad.txt', contentBase64: '!!!not-valid-base64!!!' },
        ],
      }),
    });
    expect(badB64Res.status).toBe(400);
    expect(r2Mock.size()).toBe(r2CountBefore);

    // 11. Webhook privilege escalation regression: `upgrade_plan: "self-hosted"` is ignored
    const escBody = JSON.stringify({
      id: 'evt_creem_escalate_1',
      eventType: 'checkout.completed',
      object: {
        product: 'prod_pack30m',
        metadata: { tenant_id: tenant.id, mac_seconds: '60', upgrade_plan: 'self-hosted' },
      },
    });
    const escSig = await signCreemPayloadForTest(escBody, env.CREEM_WEBHOOK_SECRET!);
    const escRes = await call('/api/v1/webhooks/creem', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'creem-signature': escSig },
      body: escBody,
    });
    expect(escRes.status).toBe(200);
    const escJson = (await escRes.json()) as { tenant: { plan: string } };
    expect(escJson.tenant.plan).not.toBe('self-hosted');
  });
});
