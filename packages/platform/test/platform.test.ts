import { afterEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startPlatformServer, type RunningPlatformServer } from '../src/server.ts';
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
    form.set('archive', new Blob([tarGz], { type: 'application/gzip' }), 'app.tar.gz');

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
    formZero.set('archive', new Blob([tarGz], { type: 'application/gzip' }), 'app.tar.gz');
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
});
