#!/usr/bin/env bun
import { spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const REPO_ROOT = resolve(__dirname, '..');

const GROUPS = {
  tla: [
    ['bun', 'specs/checks/run-tlc.check.mjs'],
    ['bun', 'scripts/run-tlc.mjs', 'specs/PlatformJobQueue.tla'],
    ['bun', 'scripts/run-tlc.mjs', 'specs/BillingCredits.tla'],
    ['bun', 'scripts/run-tlc.mjs', 'specs/ShareCasAndLocks.tla'],
    ['bun', 'scripts/run-tlc.mjs', 'specs/RebuildAndStreaming.tla'],
  ],
  traces: [
    ['bun', 'specs/checks/platform-traces.check.ts'],
    ['bun', 'specs/checks/share-rebuild-traces.check.ts'],
  ],
  'fast-check': [
    [
      'bun',
      'test',
      'packages/core/test/state-machines.prop.test.ts',
      'packages/platform/test/billing-auth.prop.test.ts',
      'packages/cli/test/rebuild-scheduler.prop.test.ts',
    ],
  ],
  proptest: [['cargo', 'test', '--manifest-path', 'native/wasm-engine/Cargo.toml']],
  kani: [['bun', 'scripts/run-kani.mjs']],
};

const GROUP_ORDER = ['tla', 'traces', 'fast-check', 'proptest', 'kani'];

function usage() {
  return `Usage: bun scripts/verify-formal.mjs [--only=${GROUP_ORDER.join('|')}]`;
}

function parseArgs(argv) {
  let only = null;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      console.log(usage());
      process.exit(0);
    } else if (arg.startsWith('--only=')) {
      const value = arg.slice('--only='.length);
      if (!Object.prototype.hasOwnProperty.call(GROUPS, value)) {
        console.error(`[verify-formal] Unknown --only value: "${value}"\n${usage()}`);
        process.exit(2);
      }
      if (only !== null) {
        console.error(`[verify-formal] Duplicate --only flag provided.\n${usage()}`);
        process.exit(2);
      }
      only = value;
    } else if (arg === '--only') {
      const value = argv[++i];
      if (!value || !Object.prototype.hasOwnProperty.call(GROUPS, value)) {
        console.error(
          `[verify-formal] Invalid or missing --only value: "${value ?? ''}"\n${usage()}`
        );
        process.exit(2);
      }
      if (only !== null) {
        console.error(`[verify-formal] Duplicate --only flag provided.\n${usage()}`);
        process.exit(2);
      }
      only = value;
    } else {
      console.error(`[verify-formal] Unknown argument: "${arg}"\n${usage()}`);
      process.exit(2);
    }
  }

  return { only };
}

function runCommand(cmd) {
  const [bin, ...args] = cmd;
  console.log(`\n[verify-formal] $ ${cmd.join(' ')}`);
  const result = spawnSync(bin, args, {
    cwd: REPO_ROOT,
    stdio: 'inherit',
    env: process.env,
  });

  if (result.error) {
    console.error(`[verify-formal] ERROR: Failed to run "${bin}": ${result.error.message}`);
    process.exit(1);
  }

  if (result.status !== 0) {
    console.error(
      `[verify-formal] FAILED: "${cmd.join(' ')}" exited with code ${result.status ?? 'null'}`
    );
    process.exit(result.status ?? 1);
  }
}

function main() {
  const { only } = parseArgs(process.argv.slice(2));
  const selectedGroups = only ? [only] : GROUP_ORDER;

  const startMs = Date.now();
  console.log(`[verify-formal] Running groups: ${selectedGroups.join(', ')}`);

  for (const group of selectedGroups) {
    console.log(`\n=== [verify-formal] Group: ${group} ===`);
    for (const cmd of GROUPS[group]) {
      runCommand(cmd);
    }
    console.log(`=== [verify-formal] Group passed: ${group} ===`);
  }

  const elapsedSec = ((Date.now() - startMs) / 1000).toFixed(1);
  console.log(
    `\n[verify-formal] OK: All selected formal verification checks passed (${selectedGroups.join(', ')}) in ${elapsedSec}s.`
  );
}

main();
