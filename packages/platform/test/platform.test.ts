import { afterEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startPlatformServer, type RunningPlatformServer } from '../src/server.ts';
import { signCreemPayloadForTest, signStripePayloadForTest } from '../src/billing-auth.ts';
import { PlatformJobQueue } from '../src/queue.ts';
import { PlatformStore } from '../src/store.ts';
import { startWorkerServer, type RunningWorkerServer } from '../../cli/src/commands/worker.ts';
import { packFilteredProjectArchive } from '../../qa/src/archive.ts';
import {
  XenoCiVerifyBackend,
  type CommandRunner,
  type CommandRunOptions,
  type CommandRunResult,
} from '../../qa/src/xenoci-backend.ts';

const WORKER_TOKEN = 'private-internal-worker-token-2026';
const MASTER_KEY = 'platform-aes-256-gcm-master-key-test';
const FAKE_BOX_API_KEY = 'box_live_platform_only_secret_key_777';
const REPO_ROOT = path.resolve(import.meta.dir, '../../..');

const tempDirs: string[] = [];
const platformServers: RunningPlatformServer[] = [];
const workerServers: RunningWorkerServer[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function createSampleRnTarGz(): Promise<Uint8Array> {
  const projDir = makeTempDir('openpeach-plat-rn-');
  const outTar = path.join(makeTempDir('openpeach-plat-tar-'), 'app.tar.gz');
  fs.writeFileSync(
    path.join(projDir, 'package.json'),
    JSON.stringify({
      name: 'managed-rn-demo',
      version: '1.0.0',
      main: 'App.tsx',
      dependencies: { react: '^19.0.0', 'react-native': '^0.79.0' },
    }),
    'utf8'
  );
  fs.writeFileSync(
    path.join(projDir, 'App.tsx'),
    `import React from 'react';
import { View, Text } from 'react-native';
export default function App() {
  return <View><Text>Managed OpenPeach Preview</Text></View>;
}
`,
    'utf8'
  );
  const packed = await packFilteredProjectArchive(projDir, outTar);
  return new Uint8Array(fs.readFileSync(packed.archivePath));
}

afterEach(() => {
  while (platformServers.length > 0) platformServers.pop()!.stop();
  while (workerServers.length > 0) workerServers.pop()!.stop();
  while (tempDirs.length > 0) fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

describe('@openpeach/platform — Control Plane E2E (Managed & Self-Hosted)', () => {
  test('full managed flow: BFF console + Zero-VM preview + durable async queue + real ephemeral Apple .p8 TestFlight signing + device-build + cancellation', async () => {
    const workerCacheDir = makeTempDir('openpeach-plat-worker-cache-');
    const platformDataDir = makeTempDir('openpeach-plat-data-');

    let capturedAscIssuer: string | undefined;
    let capturedAscKeyId: string | undefined;
    let capturedAscKeyPath: string | undefined;
    let capturedAscKeyContent: string | undefined;

    const mockBoxRunner: CommandRunner = {
      async run(_cmd: string, args: string[], opts?: CommandRunOptions): Promise<CommandRunResult> {
        if (args[0] === '--version') {
          return { exitCode: 0, stdout: 'box 1.4.0\n', stderr: '', timedOut: false, aborted: false, durationMs: 4 };
        }
        if (args[0] === 'ship') {
          capturedAscIssuer = opts?.env?.APP_STORE_CONNECT_ISSUER_ID;
          capturedAscKeyId = opts?.env?.APP_STORE_CONNECT_KEY_ID;
          capturedAscKeyPath = opts?.env?.APP_STORE_CONNECT_PRIVATE_KEY_PATH;
          if (capturedAscKeyPath && fs.existsSync(capturedAscKeyPath)) {
            capturedAscKeyContent = fs.readFileSync(capturedAscKeyPath, 'utf8');
          }
          opts?.onStdoutLine?.(`Shipping with issuer=${capturedAscIssuer} pem=SECRET_P8_BODY`);
          return {
            exitCode: 0,
            stdout: 'Uploaded signed build to TestFlight\n',
            stderr: '',
            timedOut: false,
            aborted: false,
            durationMs: 1_800,
          };
        }
        const outJobDir = path.join(opts!.cwd!, '.box', 'out', 'job-real-iphone-1');
        fs.mkdirSync(outJobDir, { recursive: true });
        fs.writeFileSync(path.join(outJobDir, 'device-build.zip'), 'REAL-IPHONE-DEVICE-ZIP-BYTES');
        opts?.onStdoutLine?.(`XenoCI building with ${FAKE_BOX_API_KEY}`);
        return {
          exitCode: 0,
          stdout: 'job=job-real-iphone-1 completed\n',
          stderr: '',
          timedOut: false,
          aborted: false,
          durationMs: 2_500,
        };
      },
    };

    // 1. Start private XenoCI worker (server-side only, holds BOX_API_KEY)
    const worker = startWorkerServer({
      token: WORKER_TOKEN,
      port: 0,
      cacheDir: workerCacheDir,
      backendMode: 'xenoci',
      backend: new XenoCiVerifyBackend({
        runner: mockBoxRunner,
        env: { BOX_API_KEY: FAKE_BOX_API_KEY },
      }),
    });
    workerServers.push(worker);

    // 2. Start Platform Control Plane connected to private worker
    const platform = startPlatformServer({
      port: 0,
      mode: 'managed',
      dataDir: platformDataDir,
      workspaceRoot: REPO_ROOT,
      masterKey: MASTER_KEY,
      workerUrl: worker.url,
      workerToken: WORKER_TOKEN,
    });
    platformServers.push(platform);

    // Provision 3 tenants: Pro (with credits), Free (0 credits), Other (isolation test)
    const pro = platform.store.createTenant({ name: 'Pro User', plan: 'pro', macSecondsBalance: 120 });
    const zeroCredit = platform.store.createTenant({ name: 'Empty User', plan: 'free', macSecondsBalance: 0 });
    const other = platform.store.createTenant({ name: 'Other User', plan: 'pro', macSecondsBalance: 120 });

    const proHeaders = { Authorization: `Bearer ${pro.apiKey}` };
    const zeroHeaders = { Authorization: `Bearer ${zeroCredit.apiKey}` };
    const otherHeaders = { Authorization: `Bearer ${other.apiKey}` };

    // Unauthenticated request rejected with 401; BFF Web Console served at GET /
    expect((await fetch(`${platform.url}/api/v1/me`)).status).toBe(401);
    const bffRes = await fetch(`${platform.url}/`);
    expect(bffRes.status).toBe(200);
    const bffHtml = await bffRes.text();
    expect(bffHtml).toContain('OpenPeach Platform — Managed Cloud');
    expect(bffHtml).toContain('sessionStorage');
    expect(bffHtml).not.toContain('localStorage');

    // 3. Upload & build Zero-VM static preview (shared immutable runtime, zero Mac cost)
    const tarGz = await createSampleRnTarGz();
    const form = new FormData();
    form.set('name', 'My RN App');
    form.set('archive', new Blob([tarGz as BlobPart], { type: 'application/gzip' }), 'app.tar.gz');

    const createPreviewRes = await fetch(`${platform.url}/api/v1/previews`, {
      method: 'POST',
      headers: proHeaders,
      body: form,
    });
    expect(createPreviewRes.status).toBe(201);
    const { preview } = (await createPreviewRes.json()) as {
      preview: { id: string; previewUrl: string; framework: string };
    };
    expect(preview.framework).toBe('react-native');

    // Hosted preview serves index.html (must-revalidate) + shared runtime (immutable)
    const htmlRes = await fetch(`${platform.url}${preview.previewUrl}`);
    expect(htmlRes.status).toBe(200);
    expect(htmlRes.headers.get('cache-control')).toContain('must-revalidate');
    const htmlText = await htmlRes.text();
    const runtimeMatch = /\/_openpeach_shared\/assets\/browser-runtime\.[0-9a-f]{8}\.js/.exec(htmlText);
    expect(runtimeMatch).not.toBeNull();

    const sharedRuntimeRes = await fetch(`${platform.url}${runtimeMatch![0]}`);
    expect(sharedRuntimeRes.status).toBe(200);
    expect(sharedRuntimeRes.headers.get('cache-control')).toContain('immutable');

    // 4. Tenant isolation: Other user cannot trigger native build on Pro's preview -> 403
    const forbiddenRes = await fetch(`${platform.url}/api/v1/previews/${preview.id}/native-build`, {
      method: 'POST',
      headers: { ...otherHeaders, 'content-type': 'application/json' },
      body: JSON.stringify({ mode: 'device-build' }),
    });
    expect(forbiddenRes.status).toBe(403);

    // 5. Credit enforcement: 0-credit user creates own preview, gets 402 on native build
    const formZero = new FormData();
    formZero.set('name', 'Zero Credit App');
    formZero.set('archive', new Blob([tarGz as BlobPart], { type: 'application/gzip' }), 'app.tar.gz');
    const zeroPrev = (await (
      await fetch(`${platform.url}/api/v1/previews`, { method: 'POST', headers: zeroHeaders, body: formZero })
    ).json()) as { preview: { id: string } };
    const noCreditRes = await fetch(`${platform.url}/api/v1/previews/${zeroPrev.preview.id}/native-build`, {
      method: 'POST',
      headers: { ...zeroHeaders, 'content-type': 'application/json' },
      body: JSON.stringify({ mode: 'device-build' }),
    });
    expect(noCreditRes.status).toBe(402);

    // 6. TestFlight gate: requires tenant's own Apple credentials (422 before upload, encrypted after)
    const noAppleRes = await fetch(`${platform.url}/api/v1/previews/${preview.id}/native-build`, {
      method: 'POST',
      headers: { ...proHeaders, 'content-type': 'application/json' },
      body: JSON.stringify({ mode: 'testflight' }),
    });
    expect(noAppleRes.status).toBe(422);

    const saveAppleRes = await fetch(`${platform.url}/api/v1/apple-credentials`, {
      method: 'PUT',
      headers: { ...proHeaders, 'content-type': 'application/json' },
      body: JSON.stringify({
        issuerId: 'issuer-1234',
        keyId: 'KEY5678',
        privateKeyPem: '-----BEGIN PRIVATE KEY-----\nSECRET_P8_BODY\n-----END PRIVATE KEY-----',
        teamId: 'TEAM999',
      }),
    });
    expect(saveAppleRes.status).toBe(200);
    const saveAppleText = await saveAppleRes.text();
    expect(saveAppleText).not.toContain('SECRET_P8_BODY');
    expect(platform.store.decryptAppleCredentials(pro.tenant.id)?.privateKeyPem).toContain('SECRET_P8_BODY');

    // 7. Full Real-iPhone managed build via durable async queue: returns queued immediately -> streams NDJSON -> downloads device-build.zip
    const buildRes = await fetch(`${platform.url}/api/v1/previews/${preview.id}/native-build`, {
      method: 'POST',
      headers: { ...proHeaders, 'content-type': 'application/json' },
      body: JSON.stringify({ mode: 'device-build' }),
    });
    expect(buildRes.status).toBe(202);
    const { job, streamUrl } = (await buildRes.json()) as {
      job: { id: string; status: string };
      streamUrl: string;
    };
    expect(job.status).toBe('queued');

    const streamRes = await fetch(`${platform.url}${streamUrl}`, { headers: proHeaders });
    expect(streamRes.status).toBe(200);
    const ndjson = await streamRes.text();
    expect(ndjson).toContain('device-build.zip');
    expect(ndjson).not.toContain(FAKE_BOX_API_KEY);
    expect(ndjson).not.toContain(WORKER_TOKEN);

    // Pro downloads device-build.zip; Other user gets 403
    const zipRes = await fetch(`${platform.url}/api/v1/native-jobs/${job.id}/artifacts/device-build.zip`, {
      headers: proHeaders,
    });
    expect(zipRes.status).toBe(200);
    expect(await zipRes.text()).toBe('REAL-IPHONE-DEVICE-ZIP-BYTES');

    const otherZipRes = await fetch(`${platform.url}/api/v1/native-jobs/${job.id}/artifacts/device-build.zip`, {
      headers: otherHeaders,
    });
    expect(otherZipRes.status).toBe(403);

    // 8. Real TestFlight signing flow: platform decrypts Apple key -> worker passes ephemeral .p8 to box ship -> wipes .p8 in finally
    const shipRes = await fetch(`${platform.url}/api/v1/previews/${preview.id}/native-build`, {
      method: 'POST',
      headers: { ...proHeaders, 'content-type': 'application/json' },
      body: JSON.stringify({ mode: 'testflight' }),
    });
    expect(shipRes.status).toBe(202);
    const shipData = (await shipRes.json()) as { job: { id: string }; streamUrl: string };
    const shipStreamRes = await fetch(`${platform.url}${shipData.streamUrl}`, { headers: proHeaders });
    expect(shipStreamRes.status).toBe(200);
    const shipNdjson = await shipStreamRes.text();
    expect(shipNdjson).not.toContain('SECRET_P8_BODY');
    expect(capturedAscIssuer).toBe('issuer-1234');
    expect(capturedAscKeyId).toBe('KEY5678');
    expect(capturedAscKeyContent).toContain('SECRET_P8_BODY');
    expect(capturedAscKeyPath).toBeDefined();
    expect(fs.existsSync(capturedAscKeyPath!)).toBe(false);

    // Credits deducted after both completed jobs
    const updatedTenant = platform.store.getTenant(pro.tenant.id)!;
    expect(updatedTenant.macSecondsBalance).toBeLessThan(120);
  });

  test('self-service auth (email register/login/logout + API key rotation), GitHub OAuth CSRF callback, and Stripe signed webhook idempotency', async () => {
    const tmp = makeTempDir('openpeach-auth-billing-');
    const webhookSecret = 'whsec_test_openpeach_billing_999';
    const platform = startPlatformServer({
      port: 0,
      mode: 'managed',
      dataDir: path.join(tmp, 'data'),
      workspaceRoot: REPO_ROOT,
      masterKey: MASTER_KEY,
      oauth: {
        github: { clientId: 'gh_id_test', clientSecret: 'gh_secret_test' },
        exchangeOverride: async (provider, code) => {
          expect(provider).toBe('github');
          expect(code).toBe('gh_auth_code_123');
          return { subject: 'gh-user-42', email: 'founder@peach.dev', name: 'Peach Founder' };
        },
      },
      stripe: {
        webhookSecret,
        checkoutOverride: async ({ tenantId, pack }) => ({
          id: `cs_test_${tenantId}_${pack.id}`,
          url: `https://checkout.stripe.com/c/pay/cs_test_${pack.id}`,
        }),
      },
    });
    platformServers.push(platform);

    // 1. Auth providers discovery
    const provRes = await fetch(`${platform.url}/api/v1/auth/providers`);
    expect(provRes.status).toBe(200);
    const prov = (await provRes.json()) as { emailPassword: boolean; github: boolean; google: boolean };
    expect(prov.emailPassword).toBe(true);
    expect(prov.github).toBe(true);
    expect(prov.google).toBe(false);

    // 2. Email/password registration -> session + initial API key
    const regRes = await fetch(`${platform.url}/api/v1/auth/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'dev@acme.io', password: 'strongpassword123', name: 'Acme Dev' }),
    });
    expect(regRes.status).toBe(201);
    const reg = (await regRes.json()) as {
      sessionToken: string;
      apiKey: string;
      tenant: { id: string; plan: string; macSecondsBalance: number };
    };
    expect(reg.sessionToken.startsWith('op_sess_')).toBe(true);
    expect(reg.apiKey.startsWith('op_live_')).toBe(true);
    expect(reg.tenant.macSecondsBalance).toBe(300);

    // Duplicate email rejected with 409
    const dupRes = await fetch(`${platform.url}/api/v1/auth/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'dev@acme.io', password: 'strongpassword123' }),
    });
    expect(dupRes.status).toBe(409);

    // Session token authenticates /api/v1/me
    const meSess = await fetch(`${platform.url}/api/v1/me`, {
      headers: { Authorization: `Bearer ${reg.sessionToken}` },
    });
    expect(meSess.status).toBe(200);

    // Logout revokes session token
    const logoutRes = await fetch(`${platform.url}/api/v1/auth/logout`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${reg.sessionToken}` },
    });
    expect(logoutRes.status).toBe(200);
    expect(
      (await fetch(`${platform.url}/api/v1/me`, { headers: { Authorization: `Bearer ${reg.sessionToken}` } })).status
    ).toBe(401);

    // Email login issues fresh session; wrong password rejected
    expect(
      (
        await fetch(`${platform.url}/api/v1/auth/login`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ email: 'dev@acme.io', password: 'wrongpassword' }),
        })
      ).status
    ).toBe(401);
    const loginRes = await fetch(`${platform.url}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'dev@acme.io', password: 'strongpassword123' }),
    });
    expect(loginRes.status).toBe(200);
    const login = (await loginRes.json()) as { sessionToken: string };
    const authHdr = { Authorization: `Bearer ${login.sessionToken}` };

    // Rotate API key invalidates old API key & activates new one
    const rotRes = await fetch(`${platform.url}/api/v1/auth/rotate-key`, { method: 'POST', headers: authHdr });
    expect(rotRes.status).toBe(200);
    const rot = (await rotRes.json()) as { apiKey: string };
    expect(rot.apiKey).not.toBe(reg.apiKey);
    expect((await fetch(`${platform.url}/api/v1/me`, { headers: { Authorization: `Bearer ${reg.apiKey}` } })).status).toBe(401);
    expect((await fetch(`${platform.url}/api/v1/me`, { headers: { Authorization: `Bearer ${rot.apiKey}` } })).status).toBe(200);

    // 3. GitHub OAuth start -> CSRF state -> callback -> #session= redirect
    const startRes = await fetch(`${platform.url}/api/v1/auth/oauth/github/start`, { redirect: 'manual' });
    expect(startRes.status).toBe(302);
    const loc = new URL(startRes.headers.get('location')!);
    const stateNonce = loc.searchParams.get('state')!;
    expect(stateNonce.length).toBeGreaterThan(10);

    // Invalid state rejected
    expect(
      (await fetch(`${platform.url}/api/v1/auth/oauth/github/callback?code=gh_auth_code_123&state=bad`, { redirect: 'manual' }))
        .status
    ).toBe(400);

    // Valid callback redirects with #session=op_sess_...
    const cbRes = await fetch(
      `${platform.url}/api/v1/auth/oauth/github/callback?code=gh_auth_code_123&state=${encodeURIComponent(stateNonce)}`,
      { redirect: 'manual' }
    );
    expect(cbRes.status).toBe(302);
    const cbLoc = cbRes.headers.get('location')!;
    expect(cbLoc.startsWith('/#session=op_sess_')).toBe(true);
    const oauthTok = decodeURIComponent(cbLoc.slice('/#session='.length));
    expect((await fetch(`${platform.url}/api/v1/me`, { headers: { Authorization: `Bearer ${oauthTok}` } })).status).toBe(200);

    // 4. Stripe Checkout + HMAC-SHA256 Signed Webhook + Duplicate-Event Idempotency
    const coRes = await fetch(`${platform.url}/api/v1/billing/checkout`, {
      method: 'POST',
      headers: { ...authHdr, 'content-type': 'application/json' },
      body: JSON.stringify({ packId: 'pro_1h' }),
    });
    expect(coRes.status).toBe(200);
    const co = (await coRes.json()) as { checkoutUrl: string };
    expect(co.checkoutUrl).toContain('checkout.stripe.com');

    const webhookPayload = JSON.stringify({
      id: 'evt_stripe_idempotent_001',
      type: 'checkout.session.completed',
      data: {
        object: {
          amount_total: 2900,
          metadata: {
            tenant_id: reg.tenant.id,
            pack_id: 'pro_1h',
            mac_seconds: '3600',
            upgrade_plan: 'pro',
          },
        },
      },
    });

    // Bad signature rejected with 400
    expect(
      (
        await fetch(`${platform.url}/api/v1/webhooks/stripe`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'stripe-signature': 't=123,v1=deadbeef' },
          body: webhookPayload,
        })
      ).status
    ).toBe(400);

    // Valid signature credits +3600s and upgrades plan to pro
    const validSig = signStripePayloadForTest(webhookPayload, webhookSecret);
    const wh1 = await fetch(`${platform.url}/api/v1/webhooks/stripe`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'stripe-signature': validSig },
      body: webhookPayload,
    });
    expect(wh1.status).toBe(200);
    const wh1Json = (await wh1.json()) as { applied: boolean; tenant: { plan: string; macSecondsBalance: number } };
    expect(wh1Json.applied).toBe(true);
    expect(wh1Json.tenant.plan).toBe('pro');
    expect(wh1Json.tenant.macSecondsBalance).toBe(3900);

    // Replayed duplicate Stripe event is strictly idempotent (no double-credit!)
    const wh2 = await fetch(`${platform.url}/api/v1/webhooks/stripe`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'stripe-signature': validSig },
      body: webhookPayload,
    });
    expect(wh2.status).toBe(200);
    const wh2Json = (await wh2.json()) as { applied: boolean; tenant: { macSecondsBalance: number } };
    expect(wh2Json.applied).toBe(false);
    expect(wh2Json.tenant.macSecondsBalance).toBe(3900);
  });

  test('Preview origin & sandbox isolation headers + iframe sandbox attribute', async () => {
    const tmpDir = makeTempDir('openpeach-plat-sandbox-');
    const archiveBytes = await createSampleRnTarGz();

    const platform = startPlatformServer({
      port: 0,
      mode: 'managed',
      dataDir: path.join(tmpDir, 'platform-sandbox-data'),
      masterKey: 'sandbox-isolation-master-key-32b',
      previewOrigin: 'https://preview.openpeach.dev/',
    });
    platformServers.push(platform);

    // 1. BFF Console HTML enforces strict sandbox on previewFrame (no allow-same-origin)
    const consoleRes = await fetch(`${platform.url}/`);
    expect(consoleRes.status).toBe(200);
    const consoleHtml = await consoleRes.text();
    expect(consoleHtml).toContain(
      'id="previewFrame" title="OpenPeach Hosted Browser Preview" sandbox="allow-scripts allow-forms allow-pointer-lock"'
    );
    expect(consoleHtml).not.toContain('allow-same-origin');

    // 2. Upload preview and verify previewOrigin prefix + sandbox CSP + CORS headers
    const { apiKey } = platform.store.createTenant({ name: 'Sandbox Tenant', plan: 'free' });
    const form = new FormData();
    form.set('name', 'sandboxed-app');
    form.set('archive', new Blob([archiveBytes as BlobPart], { type: 'application/gzip' }), 'app.tar.gz');

    const upRes = await fetch(`${platform.url}/api/v1/previews`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}` },
      body: form,
    });
    expect(upRes.status).toBe(201);
    const upJson = (await upRes.json()) as { preview: { id: string; previewUrl: string } };
    expect(upJson.preview.previewUrl).toBe(`https://preview.openpeach.dev/p/${upJson.preview.id}/`);

    const listRes = await fetch(`${platform.url}/api/v1/previews`, {
      headers: { Authorization: `Bearer ${apiKey}` },
    });
    const listJson = (await listRes.json()) as { previews: Array<{ id: string; previewUrl: string }> };
    expect(listJson.previews[0]?.previewUrl).toBe(
      `https://preview.openpeach.dev/p/${upJson.preview.id}/`
    );

    // 3. Preview HTML returns CSP sandbox header + CORS + CORP
    const htmlRes = await fetch(`${platform.url}/p/${upJson.preview.id}/`);
    expect(htmlRes.status).toBe(200);
    expect(htmlRes.headers.get('content-security-policy')).toBe(
      'sandbox allow-scripts allow-forms allow-pointer-lock'
    );
    expect(htmlRes.headers.get('access-control-allow-origin')).toBe('*');
    expect(htmlRes.headers.get('cross-origin-resource-policy')).toBe('cross-origin');
    expect(htmlRes.headers.get('x-content-type-options')).toBe('nosniff');

    // 4. Shared runtime asset under /_openpeach_shared/ returns CORS + CORP for null-origin sandboxes
    const sharedDir = path.join(tmpDir, 'platform-sandbox-data', 'shared-assets');
    const sharedEntries = fs.readdirSync(sharedDir, { withFileTypes: true }).filter((e) => !e.name.startsWith('.'));
    const sharedFile = sharedEntries.find((e) => e.isFile())?.name;
    if (sharedFile) {
      const sharedRes = await fetch(`${platform.url}/_openpeach_shared/${sharedFile}`);
      expect(sharedRes.status).toBe(200);
      expect(sharedRes.headers.get('access-control-allow-origin')).toBe('*');
      expect(sharedRes.headers.get('cross-origin-resource-policy')).toBe('cross-origin');
    }
  });

  test('regression Defect #1: cancel-during-submit keeps status cancelled, persists workerJobId, and DELETEs orphan worker job', async () => {
    const tmpDir = makeTempDir('openpeach-plat-d1-');
    const dataDir = path.join(tmpDir, 'data');
    const sourcesDir = path.join(tmpDir, 'sources');
    fs.mkdirSync(dataDir, { recursive: true });
    fs.mkdirSync(path.join(sourcesDir, 'prev_d1'), { recursive: true });
    fs.writeFileSync(path.join(sourcesDir, 'prev_d1', 'package.json'), JSON.stringify({ name: 'd1' }), 'utf8');

    const deletedWorkerIds: string[] = [];
    const mockWorker = Bun.serve({
      port: 0,
      fetch(req) {
        const url = new URL(req.url);
        if (req.method === 'POST' && url.pathname === '/v1/jobs') {
          return Response.json({ jobId: 'wjob_orphan_1' }, { status: 201 });
        }
        if (req.method === 'DELETE' && url.pathname.startsWith('/v1/jobs/')) {
          deletedWorkerIds.push(url.pathname.slice('/v1/jobs/'.length));
          return Response.json({ deleted: true }, { status: 200 });
        }
        return new Response('Not found', { status: 404 });
      },
    });

    const store = new PlatformStore(path.join(dataDir, 'platform.sqlite'), MASTER_KEY);
    const traceEvents: Array<Record<string, unknown>> = [];
    const queue = new PlatformJobQueue({
      store,
      dataDir,
      sourcesDir,
      workerUrl: mockWorker.url.toString(),
      workerToken: WORKER_TOKEN,
      maxConcurrency: 1,
      pollIntervalMs: 20,
      onTraceEvent: (evt) => traceEvents.push(evt),
    });

    const origFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const res = await origFetch(input, init);
      const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (init?.method === 'POST' && urlStr.endsWith('/v1/jobs')) {
        const realJson = res.json.bind(res);
        res.json = async () => {
          const data = await realJson();
          // Simulate cancel landing right after POST /v1/jobs returns jobId, before saveNativeJob(runningJob)
          await queue.cancel('job_d1');
          return data;
        };
      }
      return res;
    }) as typeof fetch;

    try {
      const { tenant } = store.createTenant({ name: 'D1 Tenant', plan: 'pro', macSecondsBalance: 500 });
      store.savePreview({
        id: 'prev_d1',
        tenantId: tenant.id,
        name: 'D1 Preview',
        framework: 'react-native',
        status: 'ready',
        contentHash: 'd1hash',
        previewPath: path.join(sourcesDir, 'prev_d1'),
        bundleBytes: 64,
        buildMs: 5,
        error: null,
        createdAt: Date.now(),
      });

      queue.enqueue({
        id: 'job_d1',
        tenantId: tenant.id,
        previewId: 'prev_d1',
        mode: 'device-build',
        status: 'queued',
        workerJobId: null,
        attempts: 0,
        maxAttempts: 2,
        nextRunAt: 0,
        macSecondsUsed: 0,
        artifacts: [],
        error: null,
        createdAt: Date.now(),
        completedAt: null,
      });

      const deadline = Date.now() + 3000;
      while (Date.now() < deadline && !deletedWorkerIds.includes('wjob_orphan_1')) {
        await Bun.sleep(15);
      }

      const finalJob = store.getNativeJob('job_d1')!;
      expect(finalJob.status).toBe('cancelled');
      expect(finalJob.workerJobId).toBe('wjob_orphan_1');
      expect(deletedWorkerIds).toContain('wjob_orphan_1');
      expect(traceEvents.some((e) => e.action === 'CancelDuringSubmit' && e.orphanDeleted === true)).toBe(true);
    } finally {
      globalThis.fetch = origFetch;
      queue.stop();
      mockWorker.stop(true);
      store.close();
    }
  });

  test('regression Defect #2: failJob never overwrites an already cancelled job to queued or failed', () => {
    const tmpDir = makeTempDir('openpeach-plat-d2-');
    const dataDir = path.join(tmpDir, 'data');
    const sourcesDir = path.join(tmpDir, 'sources');
    fs.mkdirSync(dataDir, { recursive: true });
    fs.mkdirSync(sourcesDir, { recursive: true });

    const store = new PlatformStore(path.join(dataDir, 'platform.sqlite'), MASTER_KEY);
    const traceEvents: Array<Record<string, unknown>> = [];
    const queue = new PlatformJobQueue({
      store,
      dataDir,
      sourcesDir,
      maxConcurrency: 1,
      pollIntervalMs: 500,
      onTraceEvent: (evt) => traceEvents.push(evt),
    });

    try {
      const { tenant } = store.createTenant({ name: 'D2 Tenant', plan: 'pro', macSecondsBalance: 500 });
      store.savePreview({
        id: 'prev_d2',
        tenantId: tenant.id,
        name: 'D2 Preview',
        framework: 'react-native',
        status: 'ready',
        contentHash: 'd2hash',
        previewPath: sourcesDir,
        bundleBytes: 64,
        buildMs: 5,
        error: null,
        createdAt: Date.now(),
      });

      const job = {
        id: 'job_d2',
        tenantId: tenant.id,
        previewId: 'prev_d2',
        mode: 'simulator' as const,
        status: 'cancelled' as const,
        workerJobId: null,
        attempts: 1,
        maxAttempts: 3,
        nextRunAt: 0,
        macSecondsUsed: 0,
        artifacts: [],
        error: 'Job cancelled by tenant',
        createdAt: Date.now(),
        completedAt: Date.now(),
      };
      store.saveNativeJob(job);

      // Call private failJob with retryable=true and retryable=false on already-cancelled job
      const failJobFn = (queue as unknown as {
        failJob: (j: Omit<typeof job, 'status'> & { status: string }, msg: string, retryable: boolean) => void;
      }).failJob.bind(queue);

      failJobFn({ ...job, status: 'queued' }, 'transient failure', true);
      expect(store.getNativeJob('job_d2')?.status).toBe('cancelled');

      failJobFn({ ...job, status: 'queued' }, 'permanent failure', false);
      expect(store.getNativeJob('job_d2')?.status).toBe('cancelled');
      expect(traceEvents.filter((e) => e.action === 'FailIgnoredCancelled').length).toBe(2);
    } finally {
      queue.stop();
      store.close();
    }
  });

  test('regression Defect #3: applyBillingCredit enforces atomic idempotency and monotonic plan rank', () => {
    const tmpDir = makeTempDir('openpeach-plat-d3-');
    const store = new PlatformStore(path.join(tmpDir, 'platform.sqlite'), MASTER_KEY);
    try {
      const ent = store.createTenant({ name: 'Ent', plan: 'enterprise', macSecondsBalance: 1000 });

      // Enterprise buying pro_1h gets credits but MUST NOT downgrade to pro
      const r1 = store.applyBillingCredit({
        stripeEventId: 'evt_ent_pro_1',
        tenantId: ent.tenant.id,
        kind: 'pro_1h',
        macSecondsDelta: 3600,
        amountCents: 2900,
        upgradePlan: 'pro',
      });
      expect(r1.applied).toBe(true);
      expect(r1.tenant?.plan).toBe('enterprise');
      expect(r1.tenant?.macSecondsBalance).toBe(4600);

      // Duplicate stripe_event_id is ignored atomically inside the transaction
      const r2 = store.applyBillingCredit({
        stripeEventId: 'evt_ent_pro_1',
        tenantId: ent.tenant.id,
        kind: 'pro_1h',
        macSecondsDelta: 3600,
        amountCents: 2900,
        upgradePlan: 'pro',
      });
      expect(r2.applied).toBe(false);
      expect(r2.tenant?.plan).toBe('enterprise');
      expect(r2.tenant?.macSecondsBalance).toBe(4600);

      // Self-hosted buying enterprise scale_5h MUST stay self-hosted
      const sh = store.createTenant({ name: 'SH', plan: 'self-hosted', macSecondsBalance: 5000 });
      const r3 = store.applyBillingCredit({
        stripeEventId: 'evt_sh_ent_1',
        tenantId: sh.tenant.id,
        kind: 'scale_5h',
        macSecondsDelta: 18000,
        amountCents: 9900,
        upgradePlan: 'enterprise',
      });
      expect(r3.applied).toBe(true);
      expect(r3.tenant?.plan).toBe('self-hosted');

      // Free buying pro_1h DOES upgrade to pro
      const fr = store.createTenant({ name: 'Free', plan: 'free', macSecondsBalance: 300 });
      const r4 = store.applyBillingCredit({
        stripeEventId: 'evt_free_pro_1',
        tenantId: fr.tenant.id,
        kind: 'pro_1h',
        macSecondsDelta: 3600,
        amountCents: 2900,
        upgradePlan: 'pro',
      });
      expect(r4.applied).toBe(true);
      expect(r4.tenant?.plan).toBe('pro');
      expect(r4.tenant?.macSecondsBalance).toBe(3900);
    } finally {
      store.close();
    }
  });

  test('outcome-based billing packs expose backwards-compatible IDs, metadata, and BFF console cards', async () => {
    const tmp = makeTempDir('openpeach-billing-packs-');
    const platform = startPlatformServer({
      port: 0,
      mode: 'managed',
      dataDir: path.join(tmp, 'data'),
      masterKey: MASTER_KEY,
    });
    platformServers.push(platform);

    const packsRes = await fetch(`${platform.url}/api/v1/billing/packs`);
    expect(packsRes.status).toBe(200);
    const { packs } = (await packsRes.json()) as {
      packs: Array<{
        id: string;
        label: string;
        description: string;
        macSeconds: number;
        amountCents: number;
        upgradePlan?: string;
        includedBuilds?: number;
        billingCycle?: string;
        features?: string[];
      }>;
    };

    expect(packs.map((p) => p.id)).toEqual(['pack_30m', 'pro_1h', 'scale_5h']);

    const starter = packs.find((p) => p.id === 'pack_30m')!;
    expect(starter.label).toBe('Starter Top-Up (10 Real-iPhone Builds)');
    expect(starter.amountCents).toBe(1500);
    expect(starter.macSeconds).toBe(1800);
    expect(starter.includedBuilds).toBe(10);
    expect(starter.billingCycle).toBe('one-time');
    expect(starter.features?.length).toBeGreaterThanOrEqual(3);

    const pro = packs.find((p) => p.id === 'pro_1h')!;
    expect(pro.label).toBe('Pro Plan (PR Hub + 20 Builds/mo)');
    expect(pro.amountCents).toBe(2900);
    expect(pro.macSeconds).toBe(3600);
    expect(pro.upgradePlan).toBe('pro');
    expect(pro.includedBuilds).toBe(20);
    expect(pro.billingCycle).toBe('monthly');
    expect(pro.features?.length).toBeGreaterThanOrEqual(3);

    const scale = packs.find((p) => p.id === 'scale_5h')!;
    expect(scale.label).toBe('Team / Scale (100 Builds + Dedicated Pool)');
    expect(scale.amountCents).toBe(9900);
    expect(scale.macSeconds).toBe(18000);
    expect(scale.upgradePlan).toBe('enterprise');
    expect(scale.includedBuilds).toBe(100);
    expect(scale.billingCycle).toBe('monthly');
    expect(scale.features?.length).toBeGreaterThanOrEqual(3);

    const consoleHtml = await (await fetch(`${platform.url}/`)).text();
    expect(consoleHtml).toContain('Plans &amp; Real-iPhone Build Packs (Creem / Stripe Billing)');
    expect(consoleHtml).toContain('pack.includedBuilds');
    expect(consoleHtml).toContain('pack.billingCycle');
    expect(consoleHtml).toContain('pack.features');
  });

  test('Creem.io checkout & HMAC-SHA256 signed webhooks (checkout.completed + subscription.paid) are idempotent and reject bad signatures', async () => {
    const dataDir = makeTempDir('openpeach-plat-creem-');
    const webhookSecret = 'whsec_creem_test_secret_987654';
    const platform = startPlatformServer({
      host: '127.0.0.1',
      port: 0,
      mode: 'managed',
      dataDir,
      masterKey: MASTER_KEY,
      creem: {
        apiKey: 'creem_test_key_123',
        webhookSecret,
        productIds: {
          pack_30m: 'prod_starter_topup',
          pro_1h: 'prod_pro_monthly',
          scale_5h: 'prod_scale_monthly',
        },
        checkoutOverride: async ({ tenantId, pack, productId, successUrl, customerEmail }) => ({
          id: `ch_creem_${pack.id}_${tenantId}`,
          url: `https://checkout.creem.io/test/${productId}?email=${encodeURIComponent(customerEmail ?? '')}&success=${encodeURIComponent(successUrl)}`,
        }),
      },
    });
    platformServers.push(platform);

    const regRes = await fetch(`${platform.url}/api/v1/auth/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        email: 'creem-buyer@example.com',
        password: 'strong-password-123',
        name: 'Creem Buyer',
      }),
    });
    expect(regRes.status).toBe(201);
    const { apiKey, tenant } = (await regRes.json()) as { apiKey: string; tenant: { id: string } };

    // 1. Billing packs reports Creem as active provider
    const packsRes = await fetch(`${platform.url}/api/v1/billing/packs`);
    const packsBody = (await packsRes.json()) as {
      billingProvider: string;
      creemConfigured: boolean;
      stripeConfigured: boolean;
    };
    expect(packsBody.billingProvider).toBe('creem');
    expect(packsBody.creemConfigured).toBe(true);
    expect(packsBody.stripeConfigured).toBe(false);

    // 2. Checkout routes through Creem
    const checkoutRes = await fetch(`${platform.url}/api/v1/billing/checkout`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${apiKey}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ packId: 'pro_1h' }),
    });
    expect(checkoutRes.status).toBe(200);
    const checkoutBody = (await checkoutRes.json()) as {
      provider: string;
      checkoutId: string;
      checkoutUrl: string;
    };
    expect(checkoutBody.provider).toBe('creem');
    expect(checkoutBody.checkoutId).toBe(`ch_creem_pro_1h_${tenant.id}`);
    expect(checkoutBody.checkoutUrl).toContain('https://checkout.creem.io/test/prod_pro_monthly');
    expect(checkoutBody.checkoutUrl).toContain('email=creem-buyer%40example.com');

    // 3. Invalid signature rejected
    const badRes = await fetch(`${platform.url}/api/v1/webhooks/creem`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'creem-signature': '0'.repeat(64),
      },
      body: JSON.stringify({ id: 'evt_bad', eventType: 'checkout.completed' }),
    });
    expect(badRes.status).toBe(400);

    // 4. Valid signed checkout.completed credits balance + upgrades plan
    const payload = JSON.stringify({
      id: 'evt_creem_001',
      eventType: 'checkout.completed',
      object: {
        id: 'ch_creem_001',
        order: { amount_paid: 2900, product: 'prod_pro_monthly' },
        metadata: {
          tenant_id: tenant.id,
          pack_id: 'pro_1h',
          mac_seconds: '3600',
          upgrade_plan: 'pro',
        },
      },
    });
    const sig = signCreemPayloadForTest(payload, webhookSecret);
    const wh1 = await fetch(`${platform.url}/api/v1/webhooks/creem`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'creem-signature': sig },
      body: payload,
    });
    expect(wh1.status).toBe(200);
    const wh1Body = (await wh1.json()) as {
      applied: boolean;
      tenant: { plan: string; macSecondsBalance: number };
    };
    expect(wh1Body.applied).toBe(true);
    expect(wh1Body.tenant.plan).toBe('pro');
    expect(wh1Body.tenant.macSecondsBalance).toBeGreaterThanOrEqual(3600);
    const balanceAfterFirst = wh1Body.tenant.macSecondsBalance;

    // 5. Duplicate webhook delivery is idempotent
    const wh2 = await fetch(`${platform.url}/api/v1/webhooks/creem`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'creem-signature': sig },
      body: payload,
    });
    expect(wh2.status).toBe(200);
    const wh2Body = (await wh2.json()) as {
      applied: boolean;
      tenant: { macSecondsBalance: number };
    };
    expect(wh2Body.applied).toBe(false);
    expect(wh2Body.tenant.macSecondsBalance).toBe(balanceAfterFirst);

    // 6. Recurring subscription.paid resolves pack via product.id fallback
    const subPayload = JSON.stringify({
      id: 'evt_creem_sub_002',
      eventType: 'subscription.paid',
      object: {
        id: 'sub_creem_001',
        product: { id: 'prod_pro_monthly', price: 2900 },
        metadata: { tenant_id: tenant.id },
      },
    });
    const subSig = signCreemPayloadForTest(subPayload, webhookSecret);
    const wh3 = await fetch(`${platform.url}/api/v1/webhooks/creem`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'creem-signature': subSig },
      body: subPayload,
    });
    expect(wh3.status).toBe(200);
    const wh3Body = (await wh3.json()) as {
      applied: boolean;
      tenant: { macSecondsBalance: number };
    };
    expect(wh3Body.applied).toBe(true);
    expect(wh3Body.tenant.macSecondsBalance).toBe(balanceAfterFirst + 3600);

    // 7. subscription.canceled downgrades plan to free while preserving remaining credits (idempotent)
    const cancelPayload = JSON.stringify({
      id: 'evt_creem_cancel_003',
      eventType: 'subscription.canceled',
      object: {
        id: 'sub_creem_001',
        metadata: { tenant_id: tenant.id },
      },
    });
    const cancelSig = signCreemPayloadForTest(cancelPayload, webhookSecret);
    const wh4 = await fetch(`${platform.url}/api/v1/webhooks/creem`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'creem-signature': cancelSig },
      body: cancelPayload,
    });
    expect(wh4.status).toBe(200);
    const wh4Body = (await wh4.json()) as {
      applied: boolean;
      tenant: { plan: string; macSecondsBalance: number };
    };
    expect(wh4Body.applied).toBe(true);
    expect(wh4Body.tenant.plan).toBe('free');
    expect(wh4Body.tenant.macSecondsBalance).toBe(balanceAfterFirst + 3600);

    const wh4Dup = await fetch(`${platform.url}/api/v1/webhooks/creem`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'creem-signature': cancelSig },
      body: cancelPayload,
    });
    expect(wh4Dup.status).toBe(200);
    expect(((await wh4Dup.json()) as { applied: boolean }).applied).toBe(false);
  });
});
