#!/usr/bin/env bun
/**
 * Pre-warms the content-hashed SwiftWasm OpenPeachSDK archive under
 * `.openpeach-cache/swiftwasm/sdk-<hash>/` (or `OPENPEACH_SWIFTWASM_CACHE_DIR`).
 *
 * Usage:
 *   bun run prewarm:swift
 *   bun scripts/prewarm-swift-cache.ts --cache-dir /var/cache/openpeach/swiftwasm --json
 */

import path from 'node:path';
import {
  buildOpenPeachSdkPrebuilt,
  SHARED_SWIFTWASM_CACHE_ENV,
} from '../packages/core/src/swiftwasm-builder.ts';

function parseArgs(argv: string[]): { cacheDir?: string; json: boolean } {
  let cacheDir: string | undefined;
  let json = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === '--json') {
      json = true;
    } else if (arg === '--cache-dir' && argv[i + 1]) {
      cacheDir = path.resolve(argv[++i]!);
    } else if (arg.startsWith('--cache-dir=')) {
      cacheDir = path.resolve(arg.slice('--cache-dir='.length));
    }
  }
  return { cacheDir, json };
}

const { cacheDir, json } = parseArgs(process.argv.slice(2));
const workspaceRoot = path.resolve(import.meta.dir, '..');
if (cacheDir) {
  process.env[SHARED_SWIFTWASM_CACHE_ENV] = cacheDir;
}

const startedAt = performance.now();
const result = buildOpenPeachSdkPrebuilt({
  workspaceRoot,
  ...(cacheDir ? { sharedCacheDir: cacheDir } : {}),
});
const durationMs = Math.round(performance.now() - startedAt);

const payload = {
  ok: true,
  cacheHit: result.cacheHit,
  sdkHash: result.sdkHash,
  swiftSdk: result.swiftSdk,
  cacheDir: result.cacheDir,
  products: result.products.length,
  durationMs,
};

if (json) {
  console.log(JSON.stringify(payload, null, 2));
} else {
  const status = result.cacheHit ? 'CACHE HIT' : 'PREBUILT';
  console.log(
    `[openpeach] SwiftWasm SDK ${status} (${durationMs}ms) — sdk=${result.swiftSdk} hash=${result.sdkHash.slice(0, 12)} products=${result.products.length} dir=${result.cacheDir}`
  );
}
