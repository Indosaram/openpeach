#!/usr/bin/env bun
/**
 * OpenPeach Benchmarks — Capacitor & Flutter external open-source corpus setup.
 *
 * Clones every app of `benchmarks/web-frameworks-manifest.json` at its pinned commit
 * into `external-apps/web-frameworks/`, optionally builds Capacitor web bundles while
 * keeping every repository 100% git-clean (0-line diff).
 *
 * Usage: bun run benchmarks/setup-web-frameworks.ts [--build-cap] [--verify-only]
 */

import fs from 'node:fs';
import path from 'node:path';
import { resolvePackageRoot } from '../packages/core/src/package-paths.ts';
import { assertExternalAppGitClean } from '../packages/qa/src/manifest.ts';

export interface WebFrameworkManifestApp {
  id: string;
  name: string;
  tier: string;
  platform: 'capacitor' | 'flutter';
  framework: 'capacitor' | 'flutter';
  repoUrl: string;
  commitSha: string;
  repoDir: string;
  appDir: string;
  buildWebCmd?: string[];
  license: string;
}

interface WebFrameworkManifest {
  schemaVersion: number;
  apps: WebFrameworkManifestApp[];
}

function runCmd(cmd: string[], cwd: string): void {
  const proc = Bun.spawnSync(cmd, { cwd, stdout: 'pipe', stderr: 'pipe' });
  if (proc.exitCode !== 0) {
    const stderr = new TextDecoder().decode(proc.stderr).trim();
    const stdout = new TextDecoder().decode(proc.stdout).trim();
    throw new Error(`${cmd.join(' ')} failed in ${cwd} (exit ${proc.exitCode}): ${stderr || stdout}`);
  }
}

function ensureCheckout(repoUrl: string, commitSha: string, repoPath: string, verifyOnly: boolean): 'verified' | 'cloned' | 'checked-out' {
  if (!fs.existsSync(path.join(repoPath, '.git'))) {
    if (verifyOnly) throw new Error(`Missing checkout in --verify-only mode: ${repoPath}`);
    fs.mkdirSync(path.dirname(repoPath), { recursive: true });
    runCmd(['git', 'clone', '--filter=blob:none', '--no-checkout', repoUrl, repoPath], path.dirname(repoPath));
    runCmd(['git', '-C', repoPath, 'checkout', '--detach', commitSha], repoPath);
    return 'cloned';
  }
  const proc = Bun.spawnSync(['git', '-C', repoPath, 'rev-parse', 'HEAD'], { stdout: 'pipe', stderr: 'pipe' });
  const head = new TextDecoder().decode(proc.stdout).trim();
  if (head === commitSha) return 'verified';
  if (verifyOnly) throw new Error(`Commit mismatch in ${repoPath}: HEAD=${head}, expected=${commitSha}`);
  assertExternalAppGitClean(repoPath);
  runCmd(['git', '-C', repoPath, 'fetch', '--filter=blob:none', 'origin', commitSha], repoPath);
  runCmd(['git', '-C', repoPath, 'checkout', '--detach', commitSha], repoPath);
  return 'checked-out';
}

export function setupWebFrameworks(options: { buildCap?: boolean; verifyOnly?: boolean } = {}): void {
  const repoRoot = resolvePackageRoot();
  const manifestPath = path.join(repoRoot, 'benchmarks', 'web-frameworks-manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as WebFrameworkManifest;
  const seenRepos = new Set<string>();

  for (const app of manifest.apps) {
    const repoPath = path.join(repoRoot, app.repoDir);
    if (!seenRepos.has(repoPath)) {
      const action = ensureCheckout(app.repoUrl, app.commitSha, repoPath, options.verifyOnly ?? false);
      seenRepos.add(repoPath);
      console.log(`[repo] ${app.repoDir}: ${action}`);
    }

    if (options.buildCap && !options.verifyOnly && app.platform === 'capacitor' && app.buildWebCmd?.length) {
      const appPath = path.join(repoRoot, app.appDir);
      runCmd(['bun', 'install', '--no-save'], appPath);
      runCmd(app.buildWebCmd, appPath);
      const lockFile = path.join(appPath, 'bun.lock');
      if (fs.existsSync(lockFile)) {
        fs.rmSync(lockFile, { force: true });
      }
    }

    const audit = assertExternalAppGitClean(repoPath);
    console.log(`[app]  ${app.id} (${app.framework}): clean=${audit.clean}`);
  }
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  try {
    setupWebFrameworks({
      buildCap: argv.includes('--build-cap'),
      verifyOnly: argv.includes('--verify-only'),
    });
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}
