#!/usr/bin/env bun
/**
 * Live Real-Device XenoCI + Optional Apple .p8 TestFlight Smoke Test
 *
 * Usage:
 *   BOX_API_KEY="box_live_..." bun run smoke:xenoci [--project <path>] [--mode device-build|simulator|testflight]
 *
 * Optional for TestFlight mode:
 *   ASC_ISSUER_ID="..." ASC_KEY_ID="..." ASC_PRIVATE_KEY_PATH="/path/to/AuthKey.p8" ASC_TEAM_ID="..."
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { startWorkerServer } from '../packages/cli/src/commands/worker.ts';
import { startPlatformServer } from '../packages/platform/src/server.ts';
import { packFilteredProjectArchive } from '../packages/qa/src/archive.ts';

function resolveDefaultProjectDir(): string {
  const candidates = [
    path.resolve(import.meta.dir, '../external-apps/SwiftUI-Landmarks'),
    path.resolve(import.meta.dir, '../examples/rn-app'),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return candidates[0]!;
}

function hasLocalBoxLogin(): boolean {
  try {
    const res = Bun.spawnSync(['box', 'status'], { stdout: 'pipe', stderr: 'pipe' });
    return res.exitCode === 0;
  } catch {
    return false;
  }
}

type SmokeMode = 'simulator' | 'device-build' | 'testflight';

function parseArgs(argv: string[]): { projectDir: string; mode: SmokeMode; checkOnly: boolean } {
  let projectDir = resolveDefaultProjectDir();
  let mode: SmokeMode = 'device-build';
  let checkOnly = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === '--project') projectDir = path.resolve(argv[++i]!);
    else if (a === '--mode') mode = argv[++i] as SmokeMode;
    else if (a === '--check-only') checkOnly = true;
  }
  return { projectDir, mode, checkOnly };
}

const { projectDir, mode, checkOnly } = parseArgs(process.argv.slice(2));
const boxApiKey = process.env.BOX_API_KEY?.trim();
const localBoxAuth = !boxApiKey && hasLocalBoxLogin();

if (!boxApiKey && !localBoxAuth) {
  console.error(
    'Live XenoCI smoke check requires BOX_API_KEY in environment.\n' +
      'Example:\n' +
      '  BOX_API_KEY="box_live_..." bun run smoke:xenoci --mode device-build'
  );
  process.exit(checkOnly ? 0 : 2);
}

if (mode === 'testflight') {
  if (!process.env.ASC_ISSUER_ID || !process.env.ASC_KEY_ID || !process.env.ASC_PRIVATE_KEY_PATH) {
    console.error(
      'TestFlight mode requires ASC_ISSUER_ID, ASC_KEY_ID, and ASC_PRIVATE_KEY_PATH.'
    );
    process.exit(2);
  }
}

if (checkOnly) {
  console.log(`Preflight OK: auth=${boxApiKey ? 'BOX_API_KEY' : 'box-login'}, mode=${mode}, project=${projectDir}`);
  process.exit(0);
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-live-smoke-'));
const workerToken = randomBytes(16).toString('hex');
const worker = startWorkerServer({
  port: 0,
  token: workerToken,
  cacheDir: path.join(tmp, 'worker-cache'),
  backendMode: 'xenoci',
});
const platform = startPlatformServer({
  port: 0,
  mode: 'managed',
  dataDir: path.join(tmp, 'platform-data'),
  masterKey: randomBytes(32).toString('hex'),
  workerUrl: worker.url,
  workerToken,
});

try {
  const { apiKey } = platform.store.createTenant({
    name: 'Live XenoCI Smoke',
    plan: 'pro',
    macSecondsBalance: 3600,
  });
  const headers = { Authorization: `Bearer ${apiKey}` };

  if (mode === 'testflight') {
    const pem = fs.readFileSync(process.env.ASC_PRIVATE_KEY_PATH!, 'utf8');
    const credRes = await fetch(`${platform.url}/api/v1/apple-credentials`, {
      method: 'PUT',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({
        issuerId: process.env.ASC_ISSUER_ID,
        keyId: process.env.ASC_KEY_ID,
        teamId: process.env.ASC_TEAM_ID,
        privateKeyPem: pem,
      }),
    });
    if (!credRes.ok) throw new Error(`Apple credentials setup failed: ${await credRes.text()}`);
  }

  const tarPath = path.join(tmp, 'app.tar.gz');
  await packFilteredProjectArchive(projectDir, tarPath);
  const fd = new FormData();
  fd.set('name', path.basename(projectDir));
  fd.set('archive', new Blob([fs.readFileSync(tarPath)], { type: 'application/gzip' }), 'app.tar.gz');
  const prevRes = await fetch(`${platform.url}/api/v1/previews`, { method: 'POST', headers, body: fd });
  if (!prevRes.ok) throw new Error(`Preview upload failed: ${prevRes.status} ${await prevRes.text()}`);
  const { preview } = (await prevRes.json()) as { preview: { id: string } };

  const jobRes = await fetch(`${platform.url}/api/v1/previews/${preview.id}/native-build`, {
    method: 'POST',
    headers: { ...headers, 'content-type': 'application/json' },
    body: JSON.stringify({ mode }),
  });
  if (!jobRes.ok) throw new Error(`Native build enqueue failed: ${jobRes.status} ${await jobRes.text()}`);
  const { job, streamUrl } = (await jobRes.json()) as { job: { id: string }; streamUrl: string };

  console.log(`Streaming live XenoCI job ${job.id} (${mode})...`);
  const streamRes = await fetch(`${platform.url}${streamUrl}`, { headers });
  const reader = streamRes.body?.getReader();
  const decoder = new TextDecoder();
  if (reader) {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      process.stdout.write(decoder.decode(value, { stream: true }));
    }
    const tail = decoder.decode();
    if (tail) process.stdout.write(tail);
  }

  const finalRes = await fetch(`${platform.url}/api/v1/native-jobs/${job.id}`, { headers });
  const finalJson = (await finalRes.json()) as { job: { status: string; artifacts: string[]; macSecondsUsed: number } };
  console.log(`\nFinal status: ${finalJson.job.status} (${finalJson.job.macSecondsUsed}s), artifacts: ${finalJson.job.artifacts.join(', ')}`);
  if (finalJson.job.status !== 'completed') process.exit(1);
} finally {
  platform.stop();
  worker.stop();
  fs.rmSync(tmp, { recursive: true, force: true });
}
