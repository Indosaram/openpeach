/**
 * @openpeach/cli — Read-Only Bounded Workspace Scanner (`openpeach project-report`)
 *
 * Safely inspects a repository/workspace without executing any user code:
 *   - Bounded traversal: max depth 12, max 10,000 directories
 *   - Skips `node_modules`, `.git`, `build`, `.build`, `DerivedData`, `Pods`, etc.
 *   - Discovers React Native / Expo, SwiftUI / Xcode, Android, Flutter, Capacitor, and Tauri projects
 *   - Extracts declared, locked, and installed versions from:
 *       `package.json`, `bun.lock`, `package-lock.json`, `Package.resolved`,
 *       `Podfile.lock`, and `libs.versions.toml`
 *   - Probes host toolchains
 *   - Redacts credentials in any discovered URLs
 */

import { spawnSync as cpSpawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { redactString } from '../sim-bridge.ts';

export const PROJECT_REPORT_MAX_DEPTH = 12;
export const PROJECT_REPORT_MAX_DIRS = 10_000;

export const PROJECT_REPORT_SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  'build',
  '.build',
  'DerivedData',
  'Pods',
  '.gradle',
  'dist',
  'target',
  '.dart_tool',
  '.next',
  '.expo',
  '.openpeach-cache',
  'coverage',
  '.turbo',
  '.cache',
]);

export type DiscoveredProjectKind =
  | 'expo'
  | 'react-native'
  | 'swiftui'
  | 'xcode'
  | 'android'
  | 'flutter'
  | 'capacitor'
  | 'tauri';

export interface DependencyVersionRecord {
  name: string;
  declared?: string;
  locked?: string;
  installed?: string;
  source: 'package.json' | 'bun.lock' | 'package-lock.json' | 'Package.resolved' | 'Podfile.lock' | 'libs.versions.toml';
  location?: string;
}

export interface DiscoveredProject {
  name: string;
  kind: DiscoveredProjectKind;
  path: string;
  relativePath: string;
  markers: string[];
  repositoryUrl?: string;
  dependencies: DependencyVersionRecord[];
  lockfiles: string[];
}

export interface HostToolchainInfo {
  name: string;
  available: boolean;
  path: string | null;
  version: string | null;
}

export interface ProjectReport {
  rootDir: string;
  scannedAt: string;
  scanStats: {
    durationMs: number;
    dirsVisited: number;
    maxDepth: number;
    maxDirs: number;
    depthLimitHit: boolean;
    dirLimitHit: boolean;
  };
  projects: DiscoveredProject[];
  toolchains: HostToolchainInfo[];
}

export interface ProjectReportOptions {
  maxDepth?: number;
  maxDirs?: number;
  probeToolchains?: boolean;
}

export function redactCredentialUrl(rawUrl: string): string {
  let out = rawUrl.trim();
  // Strip user:pass@ or token@ before hostname
  out = out.replace(/([a-z][a-z0-9+.-]*:\/\/)([^/\s@]+)@/gi, '$1[REDACTED]@');
  // Also redact query tokens/keys and Bearer patterns
  out = redactString(out);
  return out;
}

function safeReadUtf8(filePath: string, maxBytes = 2 * 1024 * 1024): string | null {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile() || stat.size > maxBytes) return null;
    return fs.readFileSync(filePath, 'utf8');
  } catch {
    return null;
  }
}

function parseJsonSafe<T = Record<string, unknown>>(filePath: string): T | null {
  const raw = safeReadUtf8(filePath);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function parseBunLockVersions(lockPath: string): Map<string, string> {
  const out = new Map<string, string>();
  const raw = safeReadUtf8(lockPath);
  if (!raw) return out;
  // bun.lock is JSONC (trailing commas allowed). Extract `"name": ["name@version", ...]` entries cleanly.
  const re = /"((?:@[^"\/]+\/)?[^"@\s]+)"\s*:\s*\[\s*"(?:@[^"\/]+\/)?[^"@\s]+@([^"]+)"/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw)) !== null) {
    if (m[1] && m[2]) {
      out.set(m[1], m[2]);
    }
  }
  return out;
}

function parsePackageLockVersions(lockPath: string): Map<string, string> {
  const out = new Map<string, string>();
  const parsed = parseJsonSafe<{
    packages?: Record<string, { version?: string }>;
    dependencies?: Record<string, { version?: string }>;
  }>(lockPath);
  if (!parsed) return out;
  if (parsed.packages && typeof parsed.packages === 'object') {
    for (const [pkgPath, entry] of Object.entries(parsed.packages)) {
      if (!entry?.version) continue;
      const idx = pkgPath.lastIndexOf('node_modules/');
      if (idx !== -1) {
        const name = pkgPath.slice(idx + 'node_modules/'.length);
        if (name) out.set(name, entry.version);
      }
    }
  }
  if (parsed.dependencies && typeof parsed.dependencies === 'object') {
    for (const [name, entry] of Object.entries(parsed.dependencies)) {
      if (entry?.version && !out.has(name)) {
        out.set(name, entry.version);
      }
    }
  }
  return out;
}

function readInstalledNodeModuleVersion(projectDir: string, pkgName: string): string | undefined {
  const pkgJsonPath = path.join(projectDir, 'node_modules', pkgName, 'package.json');
  const parsed = parseJsonSafe<{ version?: string }>(pkgJsonPath);
  return typeof parsed?.version === 'string' ? parsed.version : undefined;
}

interface RawPackageResolvedPin {
  identity?: string;
  package?: string;
  location?: string;
  repositoryURL?: string;
  state?: { version?: string; revision?: string; branch?: string };
}

export function parsePackageResolvedFile(filePath: string): DependencyVersionRecord[] {
  const parsed = parseJsonSafe<{
    pins?: RawPackageResolvedPin[];
    object?: {
      pins?: RawPackageResolvedPin[];
    };
  }>(filePath);
  if (!parsed) return [];
  const pins: RawPackageResolvedPin[] = parsed.pins ?? parsed.object?.pins ?? [];
  const out: DependencyVersionRecord[] = [];
  for (const pin of pins) {
    const name = pin.identity ?? pin.package;
    if (!name) continue;
    const locked = pin.state?.version ?? pin.state?.branch ?? pin.state?.revision?.slice(0, 12);
    const rawLoc = pin.location ?? pin.repositoryURL;
    out.push({
      name,
      ...(locked ? { locked } : {}),
      source: 'Package.resolved',
      ...(rawLoc ? { location: redactCredentialUrl(rawLoc) } : {}),
    });
  }
  return out;
}

export function parsePodfileLockFile(filePath: string): DependencyVersionRecord[] {
  const raw = safeReadUtf8(filePath);
  if (!raw) return [];
  const out: DependencyVersionRecord[] = [];
  let inPods = false;
  for (const line of raw.split('\n')) {
    if (/^PODS:\s*$/.test(line)) {
      inPods = true;
      continue;
    }
    if (/^[A-Z][A-Z0-9 _-]+:\s*$/.test(line)) {
      inPods = false;
      continue;
    }
    if (inPods) {
      const m = /^  - ([^\s(]+)\s+\(([^)]+)\)/.exec(line);
      if (m && m[1] && m[2]) {
        out.push({
          name: m[1],
          locked: m[2],
          source: 'Podfile.lock',
        });
      }
    }
  }
  return out;
}

export function parseLibsVersionsToml(filePath: string): DependencyVersionRecord[] {
  const raw = safeReadUtf8(filePath);
  if (!raw) return [];
  const versions = new Map<string, string>();
  const out: DependencyVersionRecord[] = [];
  let section = '';

  for (const rawLine of raw.split('\n')) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const secMatch = /^\[([^\]]+)\]$/.exec(line);
    if (secMatch) {
      section = secMatch[1]!.trim();
      continue;
    }
    if (section === 'versions') {
      const kv = /^([A-Za-z0-9_.-]+)\s*=\s*"([^"]+)"/.exec(line);
      if (kv && kv[1] && kv[2]) {
        versions.set(kv[1], kv[2]);
      }
    } else if (section === 'libraries') {
      const libMatch = /^([A-Za-z0-9_.-]+)\s*=\s*(.+)$/.exec(line);
      if (!libMatch) continue;
      const alias = libMatch[1]!;
      const rhs = libMatch[2]!;
      const moduleMatch = /module\s*=\s*"([^"]+)"/.exec(rhs);
      const groupMatch = /group\s*=\s*"([^"]+)"/.exec(rhs);
      const nameMatch = /name\s*=\s*"([^"]+)"/.exec(rhs);
      const verRefMatch = /version\.ref\s*=\s*"([^"]+)"/.exec(rhs);
      const directVerMatch = /version\s*=\s*"([^"]+)"/.exec(rhs);
      const coordMatch = /^"([^":]+:[^":]+):([^"]+)"$/.exec(rhs);

      const depName =
        coordMatch?.[1] ??
        moduleMatch?.[1] ??
        (groupMatch && nameMatch ? `${groupMatch[1]}:${nameMatch[1]}` : alias);
      const declared =
        coordMatch?.[2] ??
        directVerMatch?.[1] ??
        (verRefMatch ? versions.get(verRefMatch[1]!) : undefined);
      out.push({
        name: depName,
        ...(declared ? { declared } : {}),
        source: 'libs.versions.toml',
      });
    }
  }

  // If only [versions] existed without [libraries], still surface version entries
  if (out.length === 0) {
    for (const [k, v] of versions.entries()) {
      out.push({ name: k, declared: v, source: 'libs.versions.toml' });
    }
  }

  return out;
}

function extractRepositoryUrl(pkg: Record<string, unknown>): string | undefined {
  const repo = pkg.repository;
  if (typeof repo === 'string' && repo.trim()) {
    return redactCredentialUrl(repo);
  }
  if (repo && typeof repo === 'object' && typeof (repo as { url?: unknown }).url === 'string') {
    return redactCredentialUrl((repo as { url: string }).url);
  }
  return undefined;
}

function quoteWinCmdArg(arg: string): string {
  if (/[\0\r\n]/.test(arg)) return '""';
  if (arg.length === 0) return '""';
  if (!/[\s"&|<>()^;=%]/.test(arg)) return arg;
  return `"${arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"`;
}

function probeToolchain(name: string, binary: string, args: string[]): HostToolchainInfo {
  const binPath =
    Bun.which(binary) ??
    (process.platform === 'win32'
      ? Bun.which(`${binary}.bat`) ?? Bun.which(`${binary}.cmd`)
      : null);
  if (!binPath) {
    return { name, available: false, path: null, version: null };
  }
  try {
    let combined: string;
    let exitCode = 1;
    if (process.platform === 'win32' && /\.(?:bat|cmd)$/i.test(binPath)) {
      const cmdLine = `"${[quoteWinCmdArg(binPath), ...args.map(quoteWinCmdArg)].join(' ')}"`;
      const res = cpSpawnSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', cmdLine], {
        encoding: 'utf8',
        timeout: 2500,
        windowsVerbatimArguments: true,
        windowsHide: true,
      });
      exitCode = res.status ?? 1;
      combined = `${res.stdout ?? ''}\n${res.stderr ?? ''}`.trim();
    } else {
      const res = Bun.spawnSync([binPath, ...args], {
        stdout: 'pipe',
        stderr: 'pipe',
        timeout: 2500,
      });
      exitCode = res.exitCode ?? 1;
      combined = `${res.stdout.toString('utf8')}\n${res.stderr.toString('utf8')}`.trim();
    }
    const firstLine = combined.split('\n')[0]?.trim() || null;
    return {
      name,
      available: exitCode === 0,
      path: binPath,
      version: firstLine,
    };
  } catch {
    return { name, available: true, path: binPath, version: null };
  }
}

export function probeHostToolchains(): HostToolchainInfo[] {
  return [
    probeToolchain('bun', 'bun', ['--version']),
    probeToolchain('node', 'node', ['--version']),
    probeToolchain('swift', 'swift', ['--version']),
    probeToolchain('xcodebuild', 'xcodebuild', ['-version']),
    probeToolchain('kotlinc', 'kotlinc', ['-version']),
    probeToolchain('java', 'java', ['-version']),
    probeToolchain('flutter', 'flutter', ['--version']),
    probeToolchain('cargo', 'cargo', ['--version']),
    probeToolchain('clang', 'clang', ['--version']),
    probeToolchain('git', 'git', ['--version']),
  ];
}

function inspectDirectoryForProject(
  dir: string,
  entries: fs.Dirent[],
  rootDir: string,
  rootLockVersions: { bun: Map<string, string>; npm: Map<string, string> }
): DiscoveredProject | null {
  const names = new Set(entries.map((e) => e.name));
  const markers: string[] = [];
  const lockfiles: string[] = [];
  const dependencies: DependencyVersionRecord[] = [];
  let kind: DiscoveredProjectKind | null = null;
  let projectName = path.basename(dir);
  let repositoryUrl: string | undefined;

  const pkgPath = path.join(dir, 'package.json');
  const pkg = names.has('package.json') ? parseJsonSafe<Record<string, unknown>>(pkgPath) : null;
  const allPkgDeps = new Map<string, string>();
  if (pkg) {
    if (typeof pkg.name === 'string' && pkg.name.trim()) projectName = pkg.name.trim();
    repositoryUrl = extractRepositoryUrl(pkg);
    for (const field of ['dependencies', 'devDependencies', 'peerDependencies'] as const) {
      const sec = pkg[field];
      if (sec && typeof sec === 'object' && !Array.isArray(sec)) {
        for (const [k, v] of Object.entries(sec as Record<string, unknown>)) {
          if (typeof v === 'string') allPkgDeps.set(k, v);
        }
      }
    }
  }

  // Local lockfiles
  let bunLocked = rootLockVersions.bun;
  let npmLocked = rootLockVersions.npm;
  if (names.has('bun.lock')) {
    lockfiles.push('bun.lock');
    bunLocked = parseBunLockVersions(path.join(dir, 'bun.lock'));
  }
  if (names.has('package-lock.json')) {
    lockfiles.push('package-lock.json');
    npmLocked = parsePackageLockVersions(path.join(dir, 'package-lock.json'));
  }

  // Framework classification
  if (names.has('src-tauri') || names.has('tauri.conf.json') || allPkgDeps.has('@tauri-apps/api')) {
    kind = 'tauri';
    if (names.has('src-tauri')) markers.push('src-tauri');
    if (names.has('tauri.conf.json')) markers.push('tauri.conf.json');
    if (allPkgDeps.has('@tauri-apps/api')) markers.push('@tauri-apps/api');
  } else if (
    names.has('capacitor.config.ts') ||
    names.has('capacitor.config.json') ||
    names.has('capacitor.config.js') ||
    allPkgDeps.has('@capacitor/core')
  ) {
    kind = 'capacitor';
    markers.push('capacitor');
  } else if (names.has('pubspec.yaml')) {
    kind = 'flutter';
    markers.push('pubspec.yaml');
  } else if (allPkgDeps.has('expo')) {
    kind = 'expo';
    markers.push('package.json (expo)');
    if (names.has('app.json')) markers.push('app.json');
  } else if (allPkgDeps.has('react-native')) {
    kind = 'react-native';
    markers.push('package.json (react-native)');
  } else if (
    entries.some((e) => e.name.endsWith('.xcodeproj') || e.name.endsWith('.xcworkspace'))
  ) {
    kind = 'xcode';
    for (const e of entries) {
      if (e.name.endsWith('.xcodeproj') || e.name.endsWith('.xcworkspace')) markers.push(e.name);
    }
  } else if (names.has('Package.swift')) {
    kind = 'swiftui';
    markers.push('Package.swift');
  } else if (
    names.has('settings.gradle.kts') ||
    names.has('settings.gradle') ||
    names.has('AndroidManifest.xml')
  ) {
    kind = 'android';
    if (names.has('settings.gradle.kts')) markers.push('settings.gradle.kts');
    if (names.has('settings.gradle')) markers.push('settings.gradle');
    if (names.has('AndroidManifest.xml')) markers.push('AndroidManifest.xml');
  }

  if (!kind) return null;

  // Populate JS/TS dependency versions (declared + locked + installed)
  if (allPkgDeps.size > 0) {
    for (const [depName, declared] of allPkgDeps.entries()) {
      const locked = bunLocked.get(depName) ?? npmLocked.get(depName);
      const installed =
        readInstalledNodeModuleVersion(dir, depName) ??
        readInstalledNodeModuleVersion(rootDir, depName);
      dependencies.push({
        name: depName,
        declared: redactCredentialUrl(declared),
        ...(locked ? { locked } : {}),
        ...(installed ? { installed } : {}),
        source: 'package.json',
      });
    }
  }

  // Package.resolved
  const packageResolvedCandidates = [
    path.join(dir, 'Package.resolved'),
    ...entries
      .filter((e) => e.name.endsWith('.xcodeproj'))
      .map((e) => path.join(dir, e.name, 'project.xcworkspace', 'xcshareddata', 'swiftpm', 'Package.resolved')),
  ];
  for (const prPath of packageResolvedCandidates) {
    if (fs.existsSync(prPath)) {
      lockfiles.push(path.relative(dir, prPath));
      dependencies.push(...parsePackageResolvedFile(prPath));
    }
  }

  // Podfile.lock (direct or under ios/)
  for (const podPath of [path.join(dir, 'Podfile.lock'), path.join(dir, 'ios', 'Podfile.lock')]) {
    if (fs.existsSync(podPath)) {
      lockfiles.push(path.relative(dir, podPath));
      dependencies.push(...parsePodfileLockFile(podPath));
    }
  }

  // libs.versions.toml (direct, gradle/, or android/gradle/)
  for (const tomlPath of [
    path.join(dir, 'libs.versions.toml'),
    path.join(dir, 'gradle', 'libs.versions.toml'),
    path.join(dir, 'android', 'gradle', 'libs.versions.toml'),
  ]) {
    if (fs.existsSync(tomlPath)) {
      lockfiles.push(path.relative(dir, tomlPath));
      dependencies.push(...parseLibsVersionsToml(tomlPath));
    }
  }

  return {
    name: projectName,
    kind,
    path: dir,
    relativePath: path.relative(rootDir, dir) || '.',
    markers,
    ...(repositoryUrl ? { repositoryUrl } : {}),
    dependencies,
    lockfiles,
  };
}

export function scanProjectReport(
  rootDirInput: string = process.cwd(),
  options: ProjectReportOptions = {}
): ProjectReport {
  const started = performance.now();
  const rootDir = path.resolve(rootDirInput);
  if (!fs.existsSync(rootDir) || !fs.statSync(rootDir).isDirectory()) {
    throw new Error(`Directory not found: ${rootDir}`);
  }

  const maxDepth = options.maxDepth ?? PROJECT_REPORT_MAX_DEPTH;
  const maxDirs = options.maxDirs ?? PROJECT_REPORT_MAX_DIRS;

  // Pre-parse root lockfiles once so workspace children can inherit locked versions
  const rootLockVersions = {
    bun: fs.existsSync(path.join(rootDir, 'bun.lock'))
      ? parseBunLockVersions(path.join(rootDir, 'bun.lock'))
      : new Map<string, string>(),
    npm: fs.existsSync(path.join(rootDir, 'package-lock.json'))
      ? parsePackageLockVersions(path.join(rootDir, 'package-lock.json'))
      : new Map<string, string>(),
  };

  const projects: DiscoveredProject[] = [];
  const queue: Array<{ dir: string; depth: number }> = [{ dir: rootDir, depth: 0 }];
  let dirsVisited = 0;
  let depthLimitHit = false;
  let dirLimitHit = false;

  while (queue.length > 0) {
    if (dirsVisited >= maxDirs) {
      dirLimitHit = true;
      break;
    }
    const { dir, depth } = queue.shift()!;
    dirsVisited += 1;

    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }

    const found = inspectDirectoryForProject(dir, entries, rootDir, rootLockVersions);
    if (found) {
      projects.push(found);
    }

    for (const entry of entries) {
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
      if (PROJECT_REPORT_SKIP_DIRS.has(entry.name)) continue;
      if (entry.name.endsWith('.xcodeproj') || entry.name.endsWith('.xcworkspace')) continue;
      if (depth + 1 > maxDepth) {
        depthLimitHit = true;
        continue;
      }
      queue.push({ dir: path.join(dir, entry.name), depth: depth + 1 });
    }
  }

  const toolchains = options.probeToolchains === false ? [] : probeHostToolchains();

  return {
    rootDir,
    scannedAt: new Date().toISOString(),
    scanStats: {
      durationMs: Number((performance.now() - started).toFixed(2)),
      dirsVisited,
      maxDepth,
      maxDirs,
      depthLimitHit,
      dirLimitHit,
    },
    projects,
    toolchains,
  };
}

export function formatProjectReport(report: ProjectReport): string {
  const lines: string[] = [];
  lines.push(`OpenPeach Project Report: ${report.rootDir}`);
  lines.push(
    `Scanned ${report.scanStats.dirsVisited} dirs in ${report.scanStats.durationMs}ms (maxDepth=${report.scanStats.maxDepth}, maxDirs=${report.scanStats.maxDirs})`
  );
  lines.push('');

  if (report.projects.length === 0) {
    lines.push('Projects: (none discovered)');
  } else {
    lines.push(`Projects (${report.projects.length}):`);
    for (const p of report.projects) {
      lines.push(`  - [${p.kind}] ${p.name} (${p.relativePath})`);
      if (p.repositoryUrl) lines.push(`      repo: ${p.repositoryUrl}`);
      if (p.lockfiles.length > 0) lines.push(`      lockfiles: ${p.lockfiles.join(', ')}`);
      lines.push(`      dependencies: ${p.dependencies.length}`);
    }
  }

  if (report.toolchains.length > 0) {
    lines.push('');
    lines.push('Host Toolchains:');
    for (const t of report.toolchains) {
      const badge = t.available ? '[OK]' : '[--]';
      lines.push(`  ${badge} ${t.name}${t.version ? `: ${t.version}` : ''}`);
    }
  }
  return lines.join('\n');
}

export interface ProjectReportCommandDeps {
  cwd?: string;
  probeToolchains?: boolean;
  stdout?: (line: string) => void;
  stderr?: (line: string) => void;
}

export const PROJECT_REPORT_USAGE = `Usage:
  openpeach project-report [--app <dir>] [--json]`;

function getFlag(args: string[], flag: string): string | undefined {
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === flag && i + 1 < args.length) return args[i + 1];
    if (a.startsWith(`${flag}=`)) return a.slice(flag.length + 1);
  }
  return undefined;
}

export async function runProjectReportCommand(
  args: string[],
  deps: ProjectReportCommandDeps = {}
): Promise<number> {
  const stdout = deps.stdout ?? ((line: string) => console.log(line));
  const stderr = deps.stderr ?? ((line: string) => console.error(line));
  if (args.includes('--help') || args.includes('-h')) {
    stdout(PROJECT_REPORT_USAGE);
    return 0;
  }

  const appDir = getFlag(args, '--app') ?? args.find((a) => !a.startsWith('-')) ?? deps.cwd ?? process.cwd();
  const asJson = args.includes('--json');

  try {
    const report = scanProjectReport(appDir, {
      probeToolchains: deps.probeToolchains,
    });
    stdout(asJson ? JSON.stringify(report, null, 2) : formatProjectReport(report));
    return 0;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (asJson) {
      stdout(JSON.stringify({ ok: false, error: message }, null, 2));
    } else {
      stderr(`Error: ${message}`);
    }
    return 1;
  }
}
