#!/usr/bin/env bun
/**
 * OpenPeach Platform Control Plane CLI
 *
 * Self-hosted single-node:
 *   bun run platform:start --mode self-hosted --worker-url http://127.0.0.1:4789 --worker-token "$OPENPEACH_WORKER_TOKEN"
 *
 * Managed multi-tenant SaaS:
 *   OPENPEACH_PLATFORM_MASTER_KEY="..." bun run platform:start --mode managed --host 0.0.0.0 --port 4800 --worker-url http://worker:4789 --worker-token "$OPENPEACH_WORKER_TOKEN"
 */

import { randomBytes } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { startPlatformServer, type PlatformMode } from './server.ts';

function parseArgs(argv: string[]) {
  let host = '127.0.0.1';
  let port = 4800;
  let mode: PlatformMode = (process.env.OPENPEACH_PLATFORM_MODE as PlatformMode) || 'self-hosted';
  let dataDir =
    process.env.OPENPEACH_PLATFORM_DATA_DIR || path.join(os.homedir(), '.openpeach-platform');
  let workerUrl = process.env.OPENPEACH_WORKER_URL;
  let workerToken = process.env.OPENPEACH_WORKER_TOKEN;
  let masterKey = process.env.OPENPEACH_PLATFORM_MASTER_KEY;
  let previewOrigin = process.env.PREVIEW_ORIGIN;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    const next = () => argv[++i]!;
    if (arg === '--host') host = next();
    else if (arg === '--port') port = Number(next());
    else if (arg === '--mode') mode = next() as PlatformMode;
    else if (arg === '--data-dir') dataDir = path.resolve(next());
    else if (arg === '--worker-url') workerUrl = next();
    else if (arg === '--worker-token') workerToken = next();
    else if (arg === '--master-key') masterKey = next();
    else if (arg === '--preview-origin') previewOrigin = next();
  }

  if (!masterKey) {
    if (mode === 'managed') {
      throw new Error(
        'OPENPEACH_PLATFORM_MASTER_KEY (or --master-key) is required in managed mode.'
      );
    }
    masterKey = randomBytes(32).toString('hex');
  }

  const oauth = {
    publicBaseUrl: process.env.PUBLIC_BASE_URL,
    github:
      process.env.GITHUB_CLIENT_ID && process.env.GITHUB_CLIENT_SECRET
        ? { clientId: process.env.GITHUB_CLIENT_ID, clientSecret: process.env.GITHUB_CLIENT_SECRET }
        : undefined,
    google:
      process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET
        ? { clientId: process.env.GOOGLE_CLIENT_ID, clientSecret: process.env.GOOGLE_CLIENT_SECRET }
        : undefined,
  };
  const creem = {
    apiKey: process.env.CREEM_API_KEY,
    webhookSecret: process.env.CREEM_WEBHOOK_SECRET,
    testMode: process.env.CREEM_TEST_MODE === '1' || process.env.CREEM_TEST_MODE === 'true',
    productIds: {
      pack_30m: process.env.CREEM_PRODUCT_PACK_30M,
      pro_1h: process.env.CREEM_PRODUCT_PRO_1H,
      scale_5h: process.env.CREEM_PRODUCT_SCALE_5H,
    },
  };
  const stripe = {
    secretKey: process.env.STRIPE_SECRET_KEY,
    webhookSecret: process.env.STRIPE_WEBHOOK_SECRET,
  };

  return { host, port, mode, dataDir, workerUrl, workerToken, masterKey, previewOrigin, oauth, creem, stripe };
}

const opts = parseArgs(process.argv.slice(2));
const running = startPlatformServer(opts);

let selfHostedKeyNote = '';
if (running.mode === 'self-hosted') {
  const existing = running.store.getTenant('ten_self_hosted');
  if (!existing) {
    const { apiKey } = running.store.createTenant({
      id: 'ten_self_hosted',
      name: 'Self-Hosted Admin',
      plan: 'self-hosted',
    });
    selfHostedKeyNote = `\n  Admin Key:   ${apiKey}`;
  }
}

console.log(
  `OpenPeach Platform Control Plane listening (${running.mode}):\n` +
    `  URL:         ${running.url}\n` +
    `  Data Dir:    ${opts.dataDir}\n` +
    `  Worker:      ${opts.workerUrl ?? '(not configured — Zero-VM previews only)'}${selfHostedKeyNote}`
);
