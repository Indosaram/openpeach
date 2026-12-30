/**
 * @openpeach/cli — Safe Cache & Artifact Cleanup (`openpeach cleanup`)
 *
 * Read-only dry-run by default. Reports reclaimable bytes across:
 *   - Project-local `.openpeach-cache/`
 *   - `~/.openpeach/cache/`
 *   - `~/.openpeach/downloads/`
 *   - Stale temp directories (`openpeach-*` under tmpdir)
 *   - With `--aggressive`: old `.oprec` recordings, agent evidence dirs, & temp screenshots
 *
 * Safety guarantees:
 *   - NEVER deletes anything unless `--apply` is explicitly passed.
 *   - NEVER touches active persistent storage profiles (`profiles/`) or project source files.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export type CleanupCategory =
  | 'project-cache'
  | 'global-cache'
  | 'downloads'
  | 'stale-temp'
  | 'recordings';

export interface CleanupEntry {
  category: CleanupCategory;
  path: string;
  bytes: number;
  fileCount: number;
  aggressiveOnly: boolean;
  deleted: boolean;
  reason: string;
  error?: string;
}

export interface CleanupReport {
  mode: 'dry-run' | 'applied';
  aggressive: boolean;
  stateDir: string;
  cwd: string;
  totalReclaimableBytes: number;
  totalReclaimedBytes: number;
  totalFiles: number;
  failedCount: number;
  protectedPaths: string[];
  entries: CleanupEntry[];
}

export interface CleanupOptions {
  apply?: boolean;
  aggressive?: boolean;
  stateDir?: string;
  cwd?: string;
  tmpDir?: string;
  staleAgeMs?: number;
  now?: () => number;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let val = bytes / 1024;
  let unitIdx = 0;
  while (val >= 1024 && unitIdx < units.length - 1) {
    val /= 1024;
    unitIdx += 1;
  }
  return `${val.toFixed(val >= 10 ? 1 : 2)} ${units[unitIdx]}`;
}

function measurePathStats(targetPath: string): { bytes: number; fileCount: number } {
  if (!fs.existsSync(targetPath)) return { bytes: 0, fileCount: 0 };
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(targetPath);
  } catch {
    return { bytes: 0, fileCount: 0 };
  }
  if (stat.isSymbolicLink() || stat.isFile()) {
    return { bytes: stat.size, fileCount: 1 };
  }
  if (!stat.isDirectory()) {
    return { bytes: 0, fileCount: 0 };
  }

  let bytes = 0;
  let fileCount = 0;
  const stack: string[] = [targetPath];
  while (stack.length > 0) {
    const dir = stack.pop()!;
    let children: fs.Dirent[];
    try {
      children = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const child of children) {
      const full = path.join(dir, child.name);
      try {
        if (child.isDirectory() && !child.isSymbolicLink()) {
          stack.push(full);
        } else {
          const st = fs.lstatSync(full);
          bytes += st.size;
          fileCount += 1;
        }
      } catch {
        // Ignore unreadable entries
      }
    }
  }
  return { bytes, fileCount };
}

function canonicalizePath(p: string): string {
  const resolved = path.resolve(p);
  try {
    return fs.realpathSync(resolved);
  } catch {
    return resolved;
  }
}

function isProtectedPath(candidate: string, protectedRoots: string[]): boolean {
  const norm = (p: string) => (process.platform === 'win32' ? p.toLowerCase() : p);
  const withSep = (p: string) => (p.endsWith(path.sep) ? p : p + path.sep);
  const resolved = norm(path.resolve(candidate));
  const canonical = norm(canonicalizePath(candidate));
  for (const root of protectedRoots) {
    const resolvedRoot = norm(path.resolve(root));
    const canonicalRoot = norm(canonicalizePath(root));
    for (const c of [resolved, canonical]) {
      for (const r of [resolvedRoot, canonicalRoot]) {
        if (c === r || c.startsWith(withSep(r)) || r.startsWith(withSep(c))) {
          return true;
        }
      }
    }
  }
  return false;
}

function isActiveStreamsStateFile(filePath: string): boolean {
  try {
    const lst = fs.lstatSync(filePath);
    if (!lst.isFile()) return false;
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as { pid?: number };
    if (typeof parsed.pid === 'number' && Number.isInteger(parsed.pid) && parsed.pid > 0) {
      try {
        process.kill(parsed.pid, 0);
        return true;
      } catch (err: any) {
        return err?.code === 'EPERM';
      }
    }
  } catch {
    // Unreadable or non-JSON -> treat as inactive
  }
  return false;
}

export function scanAndCleanup(options: CleanupOptions = {}): CleanupReport {
  const apply = Boolean(options.apply);
  const aggressive = Boolean(options.aggressive);
  const cwd = path.resolve(options.cwd ?? process.cwd());
  const stateDir = path.resolve(options.stateDir ?? path.join(os.homedir(), '.openpeach'));
  const tmpDir = path.resolve(options.tmpDir ?? os.tmpdir());
  const staleAgeMs = options.staleAgeMs ?? 60 * 60 * 1000; // 1 hour default
  const now = (options.now ?? (() => Date.now()))();

  // Persistent profiles, active bridge/stream metadata are strictly protected.
  const protectedPaths = [
    path.join(stateDir, 'profiles'),
    path.join(stateDir, 'bridge', 'profiles'),
    path.join(stateDir, 'bridge', 'bridge.json'),
    path.join(stateDir, 'bridge', 'state.json'),
    path.join(stateDir, 'streams.json'),
  ];

  const entries: CleanupEntry[] = [];

  const considerTarget = (
    category: CleanupCategory,
    targetPath: string,
    reason: string,
    aggressiveOnly: boolean
  ) => {
    if (aggressiveOnly && !aggressive) return;
    let exists = false;
    try {
      fs.lstatSync(targetPath);
      exists = true;
    } catch {
      exists = false;
    }
    if (!exists) return;
    if (isProtectedPath(targetPath, protectedPaths)) return;
    const stats = measurePathStats(targetPath);
    if (stats.bytes === 0 && stats.fileCount === 0) return;

    let deleted = false;
    let error: string | undefined;
    if (apply) {
      try {
        fs.rmSync(targetPath, { recursive: true, force: true });
        try {
          fs.lstatSync(targetPath);
          deleted = false;
        } catch {
          deleted = true;
        }
      } catch (err) {
        deleted = false;
        error = err instanceof Error ? err.message : String(err);
      }
    }

    entries.push({
      category,
      path: targetPath,
      bytes: stats.bytes,
      fileCount: stats.fileCount,
      aggressiveOnly,
      deleted,
      reason,
      ...(error ? { error } : {}),
    });
  };

  // 1. Project-local .openpeach-cache/
  considerTarget(
    'project-cache',
    path.join(cwd, '.openpeach-cache'),
    'Project-local build & preview cache',
    false
  );

  // 2. Global ~/.openpeach/cache/
  considerTarget(
    'global-cache',
    path.join(stateDir, 'cache'),
    'Shared OpenPeach cache directory',
    false
  );

  // 3. Global ~/.openpeach/downloads/
  considerTarget(
    'downloads',
    path.join(stateDir, 'downloads'),
    'Downloaded toolchain/SDK archives',
    false
  );

  // 4. Stale temp dirs & recordings in tmpDir
  if (fs.existsSync(tmpDir)) {
    let tmpEntries: fs.Dirent[] = [];
    try {
      tmpEntries = fs.readdirSync(tmpDir, { withFileTypes: true });
    } catch {
      tmpEntries = [];
    }
    for (const dirent of tmpEntries) {
      const name = dirent.name;
      const full = path.join(tmpDir, name);
      if (isProtectedPath(full, protectedPaths)) continue;

      if (name === 'openpeach-agent-evidence') {
        considerTarget(
          'recordings',
          full,
          'Cached agent UI inspection evidence (aggressive)',
          true
        );
        continue;
      }

      if (name.endsWith('.oprec') && name.startsWith('openpeach')) {
        considerTarget('recordings', full, 'Temporary .oprec recording (aggressive)', true);
        continue;
      }

      if (name.startsWith('openpeach-')) {
        if (name === 'openpeach-local-streams.json' && isActiveStreamsStateFile(full)) {
          continue;
        }
        try {
          const st = fs.lstatSync(full);
          if (st.isSymbolicLink()) continue;
          const ageMs = now - st.mtimeMs;
          const isStale = ageMs >= staleAgeMs;
          // Preserve active/recent compiled Compose JAR unless explicitly stale + aggressive
          if (name === 'openpeach-compose-live.jar' && (!isStale || !aggressive)) {
            continue;
          }
          if (isStale || aggressive) {
            considerTarget(
              'stale-temp',
              full,
              isStale
                ? `Stale OpenPeach temp artifact (${Math.round(ageMs / 60000)}m old)`
                : 'OpenPeach temp artifact (aggressive)',
              !isStale
            );
          }
        } catch {
          // Ignore disappeared temp files
        }
      }
    }
  }

  // 5. Aggressive: ~/.openpeach/recordings/
  considerTarget(
    'recordings',
    path.join(stateDir, 'recordings'),
    'Old session recordings (aggressive)',
    true
  );

  const totalReclaimableBytes = entries.reduce((sum, e) => sum + e.bytes, 0);
  const totalReclaimedBytes = entries
    .filter((e) => e.deleted)
    .reduce((sum, e) => sum + e.bytes, 0);
  const totalFiles = entries.reduce((sum, e) => sum + e.fileCount, 0);
  const failedCount = entries.filter((e) => Boolean(e.error)).length;

  return {
    mode: apply ? 'applied' : 'dry-run',
    aggressive,
    stateDir,
    cwd,
    totalReclaimableBytes,
    totalReclaimedBytes,
    totalFiles,
    failedCount,
    protectedPaths,
    entries,
  };
}

export function formatCleanupReport(report: CleanupReport): string {
  const lines: string[] = [];
  lines.push(
    `OpenPeach Cleanup (${report.mode === 'applied' ? 'APPLIED' : 'DRY-RUN'}${report.aggressive ? ', aggressive' : ''})`
  );
  if (report.entries.length === 0) {
    lines.push('  Nothing to clean.');
    return lines.join('\n');
  }
  for (const e of report.entries) {
    const tag = e.error ? '[FAILED]' : e.deleted ? '[DELETED]' : '[RECLAIM]';
    lines.push(`  ${tag} ${formatBytes(e.bytes)} (${e.fileCount} files)  ${e.path}`);
    lines.push(`            ${e.reason}`);
    if (e.error) {
      lines.push(`            error: ${e.error}`);
    }
  }
  lines.push('');
  if (report.mode === 'applied') {
    lines.push(`Reclaimed: ${formatBytes(report.totalReclaimedBytes)} across ${report.totalFiles} files`);
  } else {
    lines.push(
      `Reclaimable: ${formatBytes(report.totalReclaimableBytes)} across ${report.totalFiles} files (re-run with --apply to delete)`
    );
  }
  return lines.join('\n');
}

export interface CleanupCommandDeps {
  cwd?: string;
  tmpDir?: string;
  staleAgeMs?: number;
  now?: () => number;
  stdout?: (line: string) => void;
  stderr?: (line: string) => void;
}

export const CLEANUP_USAGE = `Usage:
  openpeach cleanup [--apply] [--aggressive] [--json] [--state-dir <dir>] [--cwd <dir>]`;

function parseValueFlag(
  args: string[],
  flag: string
): { value?: string; missing: boolean } {
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === flag) {
      const next = args[i + 1];
      if (next === undefined || next.startsWith('-')) {
        return { missing: true };
      }
      return { value: next, missing: false };
    }
    if (a.startsWith(`${flag}=`)) {
      const val = a.slice(flag.length + 1);
      if (val.length === 0) return { missing: true };
      return { value: val, missing: false };
    }
  }
  return { missing: false };
}

export async function runCleanupCommand(
  args: string[],
  deps: CleanupCommandDeps = {}
): Promise<number> {
  const stdout = deps.stdout ?? ((line: string) => console.log(line));
  const stderr = deps.stderr ?? ((line: string) => console.error(line));
  if (args.includes('--help') || args.includes('-h')) {
    stdout(CLEANUP_USAGE);
    return 0;
  }

  const stateDirFlag = parseValueFlag(args, '--state-dir');
  if (stateDirFlag.missing) {
    stderr(`Missing value for --state-dir.\n${CLEANUP_USAGE}`);
    return 2;
  }
  const cwdFlag = parseValueFlag(args, '--cwd');
  if (cwdFlag.missing) {
    stderr(`Missing value for --cwd.\n${CLEANUP_USAGE}`);
    return 2;
  }

  const report = scanAndCleanup({
    apply: args.includes('--apply'),
    aggressive: args.includes('--aggressive'),
    stateDir: stateDirFlag.value,
    cwd: cwdFlag.value ?? deps.cwd,
    tmpDir: deps.tmpDir,
    staleAgeMs: deps.staleAgeMs,
    now: deps.now,
  });

  if (args.includes('--json')) {
    stdout(JSON.stringify(report, null, 2));
  } else {
    stdout(formatCleanupReport(report));
  }
  return 0;
}
