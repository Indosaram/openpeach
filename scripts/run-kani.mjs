#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

const repoRoot = resolve(import.meta.dirname ?? process.cwd(), '..');
const manifestPath = join(repoRoot, 'native', 'wasm-engine', 'Cargo.toml');
const cargoBinDir = join(homedir(), '.cargo', 'bin');
const isWin = process.platform === 'win32';
const kaniExe = isWin ? 'cargo-kani.exe' : 'cargo-kani';

function locateCargoKani() {
  const pathEntries = (process.env.PATH ?? '').split(isWin ? ';' : ':').filter(Boolean);
  for (const dir of pathEntries) {
    const candidate = join(dir, kaniExe);
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  const fallback = join(cargoBinDir, kaniExe);
  if (existsSync(fallback)) {
    return fallback;
  }
  return null;
}

const cargoKaniPath = locateCargoKani();
if (!cargoKaniPath) {
  console.error(
    `[run-kani] ERROR: '${kaniExe}' not found in PATH or ${cargoBinDir}.\n` +
      'Install Kani via: cargo install --locked kani-verifier && cargo kani setup'
  );
  process.exit(1);
}

if (!existsSync(manifestPath)) {
  console.error(`[run-kani] ERROR: Cargo manifest not found at ${manifestPath}`);
  process.exit(1);
}

const env = { ...process.env };
const sep = isWin ? ';' : ':';
const currentPath = env.PATH ?? '';
if (!currentPath.split(sep).includes(cargoBinDir) && existsSync(cargoBinDir)) {
  env.PATH = `${cargoBinDir}${sep}${currentPath}`;
}

const extraArgs = process.argv.slice(2);
const args = ['kani', '--manifest-path', manifestPath, ...extraArgs];

console.log(`[run-kani] Using ${cargoKaniPath}`);
console.log(`[run-kani] Running: cargo ${args.join(' ')}`);

const result = spawnSync('cargo', args, {
  cwd: repoRoot,
  env,
  stdio: 'inherit',
});

if (result.error) {
  console.error(`[run-kani] ERROR: Failed to execute cargo kani: ${result.error.message}`);
  process.exit(1);
}

if (result.status !== 0) {
  console.error(`[run-kani] FAILED: cargo kani exited with code ${result.status ?? 'null'}`);
  process.exit(result.status ?? 1);
}

console.log('[run-kani] OK: All Kani proofs passed.');
