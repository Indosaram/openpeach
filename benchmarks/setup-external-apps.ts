#!/usr/bin/env bun
/**
 * OpenPeach Benchmarks — Zero-Dirty-Tree External App Setup Utility
 *
 * Clones and checks out pinned commits from `benchmarks/external-apps-manifest.json`
 * into `external-apps/` and optionally installs JS dependencies into an isolated
 * external overlay directory (`--no-lockfile`) so every repository under
 * `external-apps/` is GUARANTEED to have an empty `git status --porcelain`
 * (`0-line git diff`).
 *
 * Usage:
 *   bun run benchmarks/setup-external-apps.ts [--tier=core|complex|all] [--platform=rn,expo,swiftui] [--app=<id>] [--install-deps] [--verify-only] [--dry-run]
 */

import fs from 'node:fs';
import path from 'node:path';
import { resolvePackageRoot } from '../packages/core/src/package-paths.ts';
import {
  assertExternalAppGitClean,
  loadBenchmarkManifest,
  resolveExternalAppsRoot,
  type BenchmarkManifestV2,
  type ExternalRepoGitAudit,
  type ManifestAppV2,
  type ManifestPlatform,
  type ManifestTier,
} from '../packages/qa/src/manifest.ts';

export interface SetupExternalAppsOptions {
  tier?: ManifestTier | 'all';
  platforms?: ManifestPlatform[];
  appIds?: string[];
  installDeps?: boolean;
  verifyOnly?: boolean;
  dryRun?: boolean;
  rootDir?: string;
  manifestPath?: string;
  depsOverlayRoot?: string;
}

export interface SetupRepoResult {
  repoDir: string;
  repoPath: string;
  repoUrl: string;
  commitSha: string;
  action: 'verified' | 'cloned' | 'checked-out' | 'dry-run';
  audit: ExternalRepoGitAudit | null;
}

export interface SetupAppDepsResult {
  appId: string;
  overlayDir: string;
  nodeModulesPath: string;
  installed: boolean;
}

export interface SetupExternalAppsReport {
  manifestPath: string;
  rootDir: string;
  selectedApps: string[];
  repos: SetupRepoResult[];
  depsOverlays: SetupAppDepsResult[];
  allClean: boolean;
}

export function parseSetupArgs(argv: string[]): SetupExternalAppsOptions {
  const opts: SetupExternalAppsOptions = {
    tier: 'all',
    installDeps: false,
    verifyOnly: false,
    dryRun: false,
  };

  for (const arg of argv) {
    if (arg.startsWith('--tier=')) {
      const val = arg.slice('--tier='.length).trim();
      if (val === 'core' || val === 'complex' || val === 'all') {
        opts.tier = val;
      } else {
        throw new Error(`Invalid --tier value "${val}". Expected core, complex, or all.`);
      }
    } else if (arg.startsWith('--platform=')) {
      const vals = arg
        .slice('--platform='.length)
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean) as ManifestPlatform[];
      for (const p of vals) {
        if (p !== 'rn' && p !== 'expo' && p !== 'swiftui') {
          throw new Error(`Invalid --platform value "${p}". Expected rn, expo, or swiftui.`);
        }
      }
      opts.platforms = vals;
    } else if (arg.startsWith('--app=')) {
      const vals = arg
        .slice('--app='.length)
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      opts.appIds = [...(opts.appIds ?? []), ...vals];
    } else if (arg === '--install-deps') {
      opts.installDeps = true;
    } else if (arg === '--verify-only') {
      opts.verifyOnly = true;
    } else if (arg === '--dry-run') {
      opts.dryRun = true;
    } else if (arg.startsWith('--root=')) {
      opts.rootDir = path.resolve(arg.slice('--root='.length).trim());
    } else if (arg.startsWith('--manifest=')) {
      opts.manifestPath = path.resolve(arg.slice('--manifest='.length).trim());
    }
  }

  return opts;
}

export function filterManifestApps(
  manifest: BenchmarkManifestV2,
  options: Pick<SetupExternalAppsOptions, 'tier' | 'platforms' | 'appIds'>
): ManifestAppV2[] {
  return manifest.apps.filter((app) => {
    if (options.tier && options.tier !== 'all' && app.tier !== options.tier) {
      return false;
    }
    if (options.platforms && options.platforms.length > 0 && !options.platforms.includes(app.platform)) {
      return false;
    }
    if (options.appIds && options.appIds.length > 0 && !options.appIds.includes(app.id)) {
      return false;
    }
    return true;
  });
}

function runGit(args: string[], cwd: string): string {
  const proc = Bun.spawnSync(['git', ...args], {
    cwd,
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const stdout = new TextDecoder().decode(proc.stdout).trim();
  const stderr = new TextDecoder().decode(proc.stderr).trim();
  if (proc.exitCode !== 0) {
    throw new Error(`git ${args.join(' ')} failed (exit ${proc.exitCode}): ${stderr || stdout}`);
  }
  return stdout;
}

const APP_LOCKFILES = ['bun.lock', 'yarn.lock', 'package-lock.json'] as const;
const OVERLAY_LOCK_STAMP = '.openpeach-source-lock';

/** The app's committed lockfile and its sha256 (what the real iOS build installed), if any. */
function sourceLockfile(absAppDir: string): { name: string; sha256: string } | null {
  for (const name of APP_LOCKFILES) {
    const p = path.join(absAppDir, name);
    if (fs.existsSync(p)) {
      return { name, sha256: new Bun.CryptoHasher('sha256').update(fs.readFileSync(p)).digest('hex') };
    }
  }
  return null;
}

/** True when the overlay was installed from the app's current package.json + lockfile. */
export function overlayMatchesSource(absAppDir: string, overlayDir: string): boolean {
  const stamp = path.join(overlayDir, OVERLAY_LOCK_STAMP);
  if (!fs.existsSync(stamp) || !fs.existsSync(path.join(overlayDir, 'node_modules'))) return false;
  return fs.readFileSync(stamp, 'utf8') === overlayStampFor(absAppDir);
}

function overlayStampFor(absAppDir: string): string {
  const pkgSha = new Bun.CryptoHasher('sha256').update(fs.readFileSync(path.join(absAppDir, 'package.json'))).digest('hex');
  const lock = sourceLockfile(absAppDir);
  return JSON.stringify({ packageJson: pkgSha, lockfile: lock });
}

/**
 * Installs JS dependencies for an external app into an external overlay directory, from the app's
 * committed lockfile when it has one (bun migrates yarn.lock / package-lock.json and keeps the
 * locked versions, so renders use the same library versions as the real build), guaranteeing that
 * the `external-apps/<repo>` checkout itself is NEVER touched or dirtied with `node_modules/` or
 * `bun.lock`.
 */
export function installDepsWithoutDirtyTree(
  app: ManifestAppV2,
  absAppDir: string,
  overlayRoot: string,
  options: { dryRun?: boolean } = {}
): SetupAppDepsResult {
  const overlayDir = path.join(overlayRoot, app.id);
  const nodeModulesPath = path.join(overlayDir, 'node_modules');
  const sourcePkgJson = path.join(absAppDir, 'package.json');

  if (app.platform === 'swiftui' || !fs.existsSync(sourcePkgJson)) {
    return {
      appId: app.id,
      overlayDir,
      nodeModulesPath,
      installed: false,
    };
  }

  if (options.dryRun) {
    return {
      appId: app.id,
      overlayDir,
      nodeModulesPath,
      installed: false,
    };
  }

  fs.mkdirSync(overlayDir, { recursive: true });
  fs.copyFileSync(sourcePkgJson, path.join(overlayDir, 'package.json'));
  for (const name of [...APP_LOCKFILES, 'bun.lockb']) fs.rmSync(path.join(overlayDir, name), { force: true });
  fs.rmSync(path.join(overlayDir, OVERLAY_LOCK_STAMP), { force: true });
  const lock = sourceLockfile(absAppDir);
  if (lock) fs.copyFileSync(path.join(absAppDir, lock.name), path.join(overlayDir, lock.name));

  const installArgs = lock
    ? ['bun', 'install', '--ignore-scripts']
    : ['bun', 'install', '--no-lockfile', '--ignore-scripts'];
  const proc = Bun.spawnSync(installArgs, {
    cwd: overlayDir,
    stdout: 'pipe',
    stderr: 'pipe',
  });
  if (proc.exitCode !== 0) {
    const stderr = new TextDecoder().decode(proc.stderr).trim();
    const stdout = new TextDecoder().decode(proc.stdout).trim();
    throw new Error(
      `${installArgs.join(' ')} failed for ${app.id} in overlay ${overlayDir}: ${stderr || stdout}`
    );
  }
  fs.writeFileSync(path.join(overlayDir, OVERLAY_LOCK_STAMP), overlayStampFor(absAppDir));

  return {
    appId: app.id,
    overlayDir,
    nodeModulesPath,
    installed: true,
  };
}

/**
 * Clones/checks out pinned commits for selected manifest apps into `external-apps/`
 * and enforces zero-dirty-tree (`git status --porcelain` empty) across every repo.
 */
export function setupExternalApps(
  options: SetupExternalAppsOptions = {}
): SetupExternalAppsReport {
  const pkgRoot = resolvePackageRoot();
  const manifestPath =
    options.manifestPath ?? path.join(pkgRoot, 'benchmarks', 'external-apps-manifest.json');
  const manifest = loadBenchmarkManifest(manifestPath);
  const rootDir = options.rootDir ?? resolveExternalAppsRoot(pkgRoot);
  const depsOverlayRoot =
    options.depsOverlayRoot ?? path.join(pkgRoot, '.cache', 'openpeach-ext-deps');

  const selected = filterManifestApps(manifest, options);
  const uniqueRepos = new Map<string, { repoDir: string; repoUrl: string; commitSha: string }>();
  for (const app of selected) {
    if (!uniqueRepos.has(app.repoDir)) {
      uniqueRepos.set(app.repoDir, {
        repoDir: app.repoDir,
        repoUrl: app.repoUrl,
        commitSha: app.commitSha,
      });
    }
  }

  const repos: SetupRepoResult[] = [];
  for (const repo of uniqueRepos.values()) {
    const repoPath = path.join(rootDir, repo.repoDir);
    if (options.dryRun) {
      repos.push({
        repoDir: repo.repoDir,
        repoPath,
        repoUrl: repo.repoUrl,
        commitSha: repo.commitSha,
        action: 'dry-run',
        audit: null,
      });
      continue;
    }

    let action: SetupRepoResult['action'] = 'verified';

    if (!fs.existsSync(path.join(repoPath, '.git'))) {
      if (options.verifyOnly) {
        throw new Error(`Missing external-apps repository in --verify-only mode: ${repoPath}`);
      }
      fs.mkdirSync(path.dirname(repoPath), { recursive: true });
      runGit(['clone', '--no-checkout', repo.repoUrl, repoPath], rootDir);
      runGit(['-C', repoPath, 'checkout', '--detach', repo.commitSha], rootDir);
      action = 'cloned';
    } else {
      const headSha = runGit(['-C', repoPath, 'rev-parse', 'HEAD'], rootDir);
      if (headSha.toLowerCase() !== repo.commitSha.toLowerCase()) {
        if (options.verifyOnly) {
          throw new Error(
            `Commit mismatch in ${repoPath}: HEAD is ${headSha}, expected ${repo.commitSha}`
          );
        }
        assertExternalAppGitClean(repoPath);
        try {
          runGit(['-C', repoPath, 'checkout', '--detach', repo.commitSha], rootDir);
        } catch {
          runGit(['-C', repoPath, 'fetch', 'origin', repo.commitSha], rootDir);
          runGit(['-C', repoPath, 'checkout', '--detach', repo.commitSha], rootDir);
        }
        action = 'checked-out';
      }
    }

    const audit = assertExternalAppGitClean(repoPath);
    repos.push({
      repoDir: repo.repoDir,
      repoPath,
      repoUrl: repo.repoUrl,
      commitSha: repo.commitSha,
      action,
      audit,
    });
  }

  const depsOverlays: SetupAppDepsResult[] = [];
  if (options.installDeps && !options.verifyOnly) {
    for (const app of selected) {
      const absAppDir = path.join(rootDir, app.appDir);
      const depRes = installDepsWithoutDirtyTree(app, absAppDir, depsOverlayRoot, {
        dryRun: options.dryRun,
      });
      depsOverlays.push(depRes);
    }
    if (!options.dryRun) {
      // Re-verify zero dirty tree after dependency overlay installation
      for (const repo of repos) {
        repo.audit = assertExternalAppGitClean(repo.repoPath);
      }
    }
  }

  return {
    manifestPath,
    rootDir,
    selectedApps: selected.map((a) => a.id),
    repos,
    depsOverlays,
    allClean: repos.every((r) => r.audit === null || r.audit.clean),
  };
}

if (import.meta.main) {
  try {
    const opts = parseSetupArgs(process.argv.slice(2));
    const report = setupExternalApps(opts);
    console.log(JSON.stringify(report, null, 2));
    process.exit(report.allClean ? 0 : 1);
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}
