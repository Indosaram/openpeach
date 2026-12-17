#!/usr/bin/env bun
/**
 * OpenPeach Benchmarks — held-out evaluation set setup.
 *
 * Clones every app of `benchmarks/heldout/manifest.json` at its pinned commit into
 * `external-apps/heldout/` (blob-less partial clones; large monorepos are sparse-checked-out to the
 * app's directory), installs JS dependencies into `.cache/openpeach-heldout-deps/<id>` from the
 * app's committed lockfile, and verifies every checkout stays clean.
 *
 * Usage: bun run benchmarks/setup-heldout-apps.ts [--app=<id>,...] [--install-deps] [--verify-only]
 */

import fs from 'node:fs';
import path from 'node:path';
import { resolvePackageRoot } from '../packages/core/src/package-paths.ts';
import { assertExternalAppGitClean, resolveExternalAppsRoot, type ExternalRepoGitAudit } from '../packages/qa/src/manifest.ts';
import { loadHeldoutManifest, type HeldoutApp } from '../packages/qa/src/heldout-manifest.ts';
import { installDepsWithoutDirtyTree } from './setup-external-apps.ts';

export const HELDOUT_DEPS_OVERLAY_DIRNAME = path.join('.cache', 'openpeach-heldout-deps');

export interface SetupHeldoutOptions {
  appIds?: string[];
  installDeps?: boolean;
  verifyOnly?: boolean;
}

export interface SetupHeldoutReport {
  apps: Array<{ id: string; repoPath: string; action: 'verified' | 'cloned' | 'checked-out'; audit: ExternalRepoGitAudit; depsOverlay: string | null }>;
  allClean: boolean;
}

function runGit(args: string[], cwd: string): string {
  const proc = Bun.spawnSync(['git', ...args], { cwd, stdout: 'pipe', stderr: 'pipe' });
  const stdout = new TextDecoder().decode(proc.stdout).trim();
  if (proc.exitCode !== 0) {
    const stderr = new TextDecoder().decode(proc.stderr).trim();
    throw new Error(`git ${args.join(' ')} failed (exit ${proc.exitCode}): ${stderr || stdout}`);
  }
  return stdout;
}

function ensureCheckout(app: HeldoutApp, repoPath: string, verifyOnly: boolean): 'verified' | 'cloned' | 'checked-out' {
  if (!fs.existsSync(path.join(repoPath, '.git'))) {
    if (verifyOnly) throw new Error(`Missing held-out checkout in --verify-only mode: ${repoPath}`);
    fs.mkdirSync(path.dirname(repoPath), { recursive: true });
    runGit(['clone', '--filter=blob:none', '--no-checkout', app.repoUrl, repoPath], path.dirname(repoPath));
    if (app.sparse) {
      runGit(['-C', repoPath, 'sparse-checkout', 'set', '--cone', app.subdir], repoPath);
    }
    runGit(['-C', repoPath, 'checkout', '--detach', app.commitSha], repoPath);
    return 'cloned';
  }
  const head = runGit(['-C', repoPath, 'rev-parse', 'HEAD'], repoPath);
  if (head === app.commitSha) return 'verified';
  if (verifyOnly) throw new Error(`Commit mismatch in ${repoPath}: HEAD is ${head}, expected ${app.commitSha}`);
  assertExternalAppGitClean(repoPath);
  runGit(['-C', repoPath, 'fetch', '--filter=blob:none', 'origin', app.commitSha], repoPath);
  runGit(['-C', repoPath, 'checkout', '--detach', app.commitSha], repoPath);
  return 'checked-out';
}

export function setupHeldoutApps(options: SetupHeldoutOptions = {}): SetupHeldoutReport {
  const repoRoot = resolvePackageRoot();
  const manifest = loadHeldoutManifest(path.join(repoRoot, 'benchmarks', 'heldout', 'manifest.json'));
  const externalRoot = resolveExternalAppsRoot(repoRoot);
  const overlayRoot = path.join(repoRoot, HELDOUT_DEPS_OVERLAY_DIRNAME);
  const selected = manifest.apps.filter((a) => !options.appIds?.length || options.appIds.includes(a.id));

  const apps: SetupHeldoutReport['apps'] = [];
  for (const app of selected) {
    const repoPath = path.join(externalRoot, app.repoDir);
    const action = ensureCheckout(app, repoPath, options.verifyOnly ?? false);
    let depsOverlay: string | null = null;
    if (options.installDeps && !options.verifyOnly && app.platform !== 'swiftui') {
      depsOverlay = installDepsWithoutDirtyTree(app, path.join(externalRoot, app.appDir), overlayRoot).overlayDir;
    }
    apps.push({ id: app.id, repoPath, action, audit: assertExternalAppGitClean(repoPath), depsOverlay });
  }
  return { apps, allClean: apps.every((a) => a.audit.clean) };
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  const appIds = argv
    .filter((a) => a.startsWith('--app='))
    .flatMap((a) => a.slice('--app='.length).split(','))
    .map((s) => s.trim())
    .filter(Boolean);
  try {
    const report = setupHeldoutApps({
      appIds,
      installDeps: argv.includes('--install-deps'),
      verifyOnly: argv.includes('--verify-only'),
    });
    for (const a of report.apps) {
      console.log(`${a.id}: ${a.action}${a.audit.clean ? '' : ' DIRTY'}${a.depsOverlay ? ` deps=${a.depsOverlay}` : ''}`);
    }
    process.exit(report.allClean ? 0 : 1);
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}
