/**
 * @openpeach/cli — Local Toolchain, Runtime, Compiler & SDK Manager
 *
 * Commands:
 *   openpeach runtime <list|which|install|use|remove> [version] [--from <path>] [--sha256 <hex>]
 *   openpeach compiler <list|which|install|use|remove> [version] [--from <path>] [--sha256 <hex>]
 *   openpeach sdk <list|swift|kotlin> [list|which|install|use|remove] [version] [--from <path>] [--sha256 <hex>]
 *   openpeach version [--app <dir>] [--json]
 *
 * Manages local registry & artifacts cleanly under `~/.openpeach/{runtimes,compilers,sdks}`
 * with SHA-256 checksum verification helpers and project config pin discovery.
 */

import { spawnSync as cpSpawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  getNativeLibraryPath,
  isNativeLoaded,
  resolveEngineWasmPath,
  resolvePackageRoot,
} from '../../../core/src/index.ts';

export type ToolchainCategory = 'runtime' | 'compiler' | 'sdk-swift' | 'sdk-kotlin';

export interface InstalledToolchainEntry {
  category: ToolchainCategory;
  version: string;
  installPath: string;
  source: string;
  sha256: string | null;
  installedAt: string;
}

export interface ToolchainRegistryState {
  schemaVersion: 1;
  active: Partial<Record<ToolchainCategory, string>>;
  entries: InstalledToolchainEntry[];
}

export interface ChecksumVerificationResult {
  ok: boolean;
  expected: string;
  actual: string;
}

export interface ProjectToolchainPins {
  sourceFile: string | null;
  runtime?: string;
  compiler?: string;
  swiftSdk?: string;
  kotlinSdk?: string;
}

export interface DetailedVersionInfo {
  cliVersion: string;
  bunVersion: string;
  platform: string;
  arch: string;
  engine: {
    mode: 'native-dylib' | 'wasm-fallback' | 'pure-ts';
    nativeLibraryPath: string | null;
    engineWasmPath: string | null;
  };
  managed: {
    stateDir: string;
    activeRuntime: string | null;
    activeCompiler: string | null;
    activeSwiftSdk: string | null;
    activeKotlinSdk: string | null;
    installedCount: number;
  };
  hostToolchains: {
    swift: { available: boolean; path: string | null; version: string | null };
    kotlin: { available: boolean; path: string | null; version: string | null };
    clang: { available: boolean; path: string | null; version: string | null };
  };
  projectPins: ProjectToolchainPins;
}

// ============================================================================
// SHA-256 Checksum Verification Helpers
// ============================================================================

export function computeBytesSha256(bytes: Uint8Array): string {
  const hasher = new Bun.CryptoHasher('sha256');
  hasher.update(bytes);
  return hasher.digest('hex');
}

export function computeFileSha256(filePath: string): string {
  const bytes = fs.readFileSync(filePath);
  return computeBytesSha256(new Uint8Array(bytes));
}

export function verifyFileSha256(
  filePath: string,
  expectedSha256: string
): ChecksumVerificationResult {
  const expected = expectedSha256.trim().toLowerCase().replace(/^sha256:/, '');
  const actual = computeFileSha256(filePath).toLowerCase();
  return {
    ok: actual === expected,
    expected,
    actual,
  };
}

// ============================================================================
// Registry & Directory Management
// ============================================================================

const SAFE_VERSION_RE = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/;

function assertValidVersion(version: string): void {
  if (!SAFE_VERSION_RE.test(version)) {
    throw new Error(
      `Invalid version "${version}". Must match ${SAFE_VERSION_RE.source}.`
    );
  }
}

export function resolveToolchainStateDir(override?: string): string {
  return path.resolve(override ?? path.join(os.homedir(), '.openpeach'));
}

function categorySubdir(stateDir: string, category: ToolchainCategory): string {
  switch (category) {
    case 'runtime':
      return path.join(stateDir, 'runtimes');
    case 'compiler':
      return path.join(stateDir, 'compilers');
    case 'sdk-swift':
      return path.join(stateDir, 'sdks', 'swift');
    case 'sdk-kotlin':
      return path.join(stateDir, 'sdks', 'kotlin');
  }
}

function registryPath(stateDir: string): string {
  return path.join(stateDir, 'toolchain-registry.json');
}

function normalizeForPrefixCheck(p: string): string {
  const resolved = path.resolve(p);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function isStrictlyInsideDir(child: string, parent: string): boolean {
  const c = normalizeForPrefixCheck(child);
  const p = normalizeForPrefixCheck(parent);
  if (c === p) return false;
  const prefix = p.endsWith(path.sep) ? p : p + path.sep;
  return c.startsWith(prefix);
}

function moveDirSafe(src: string, dst: string): void {
  try {
    fs.renameSync(src, dst);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (process.platform === 'win32' && (code === 'EPERM' || code === 'EBUSY' || code === 'EXDEV')) {
      fs.cpSync(src, dst, { recursive: true, force: true });
      fs.rmSync(src, { recursive: true, force: true });
      return;
    }
    throw err;
  }
}

function pathsOverlap(a: string, b: string): boolean {
  const ra = normalizeForPrefixCheck(a);
  const rb = normalizeForPrefixCheck(b);
  return ra === rb || isStrictlyInsideDir(ra, rb) || isStrictlyInsideDir(rb, ra);
}

export class ToolchainManager {
  readonly stateDir: string;

  constructor(stateDir?: string) {
    this.stateDir = resolveToolchainStateDir(stateDir);
    fs.mkdirSync(path.join(this.stateDir, 'runtimes'), { recursive: true });
    fs.mkdirSync(path.join(this.stateDir, 'compilers'), { recursive: true });
    fs.mkdirSync(path.join(this.stateDir, 'sdks', 'swift'), { recursive: true });
    fs.mkdirSync(path.join(this.stateDir, 'sdks', 'kotlin'), { recursive: true });
  }

  readRegistry(): ToolchainRegistryState {
    const p = registryPath(this.stateDir);
    if (!fs.existsSync(p)) {
      return { schemaVersion: 1, active: {}, entries: [] };
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(p, 'utf8')) as ToolchainRegistryState;
      return {
        schemaVersion: 1,
        active: parsed.active ?? {},
        entries: Array.isArray(parsed.entries) ? parsed.entries : [],
      };
    } catch {
      return { schemaVersion: 1, active: {}, entries: [] };
    }
  }

  private writeRegistry(state: ToolchainRegistryState): void {
    fs.mkdirSync(this.stateDir, { recursive: true });
    fs.writeFileSync(registryPath(this.stateDir), JSON.stringify(state, null, 2));
  }

  list(category?: ToolchainCategory): {
    active: string | null | Partial<Record<ToolchainCategory, string>>;
    entries: InstalledToolchainEntry[];
  } {
    const reg = this.readRegistry();
    if (!category) {
      return { active: reg.active, entries: reg.entries };
    }
    return {
      active: reg.active[category] ?? null,
      entries: reg.entries.filter((e) => e.category === category),
    };
  }

  install(
    category: ToolchainCategory,
    version: string,
    options: { from?: string; sha256?: string; activate?: boolean } = {}
  ): InstalledToolchainEntry {
    assertValidVersion(version);
    if (version.includes('/') || version.includes('\\') || version.includes('..')) {
      throw new Error(`Invalid version "${version}": path separators and ".." are disallowed.`);
    }
    const baseDir = path.resolve(categorySubdir(this.stateDir, category));
    const installDir = path.resolve(baseDir, version);
    if (!isStrictlyInsideDir(installDir, baseDir)) {
      throw new Error(`Refusing to install outside toolchain root: ${installDir}`);
    }
    let computedSha: string | null = null;
    let source = 'local-manifest';

    fs.mkdirSync(baseDir, { recursive: true });
    let srcPath: string | undefined;
    let srcStat: fs.Stats | undefined;

    if (options.from) {
      srcPath = path.resolve(options.from);
      if (!fs.existsSync(srcPath)) {
        throw new Error(`Source artifact does not exist: ${srcPath}`);
      }
      if (pathsOverlap(srcPath, installDir)) {
        throw new Error(
          `Source path "${srcPath}" overlaps with target install directory "${installDir}".`
        );
      }
      const realSrc = fs.realpathSync(srcPath);
      if (fs.existsSync(installDir)) {
        const realInstall = fs.realpathSync(installDir);
        if (pathsOverlap(realSrc, realInstall)) {
          throw new Error(
            `Source path "${srcPath}" overlaps with target install directory "${installDir}".`
          );
        }
      } else {
        const realBase = fs.realpathSync(baseDir);
        const projectedRealInstall = path.join(realBase, version);
        if (pathsOverlap(realSrc, projectedRealInstall)) {
          throw new Error(
            `Source path "${srcPath}" overlaps with target install directory "${installDir}".`
          );
        }
      }
      srcStat = fs.statSync(srcPath);
      if (!srcStat.isFile() && !srcStat.isDirectory()) {
        throw new Error(`Unsupported source artifact type: ${srcPath}`);
      }
      if (srcStat.isDirectory() && options.sha256) {
        throw new Error('--sha256 verification applies to archive/file sources, not directories.');
      }
    } else if (options.sha256) {
      throw new Error('--sha256 requires --from <file> to verify checksum.');
    }

    const stageDir = fs.mkdtempSync(path.join(baseDir, `.stage-${version}-`));
    const backupDir = path.join(baseDir, `.backup-${version}-${Date.now()}-${process.pid}`);
    try {
      if (srcPath && srcStat) {
        if (srcStat.isFile()) {
          const bytes = fs.readFileSync(srcPath);
          computedSha = computeBytesSha256(new Uint8Array(bytes)).toLowerCase();
          if (options.sha256) {
            const expected = options.sha256.trim().toLowerCase().replace(/^sha256:/, '');
            if (computedSha !== expected) {
              throw new Error(
                `SHA-256 checksum mismatch for ${srcPath}: expected ${expected}, got ${computedSha}`
              );
            }
          }
          fs.writeFileSync(path.join(stageDir, path.basename(srcPath)), bytes);
          source = srcPath;
        } else {
          fs.cpSync(srcPath, stageDir, { recursive: true });
          source = srcPath;
        }
      } else {
        const markerPath = path.join(stageDir, 'manifest.json');
        const manifestContent = JSON.stringify(
          {
            category,
            version,
            registeredAt: new Date().toISOString(),
          },
          null,
          2
        );
        fs.writeFileSync(markerPath, manifestContent, 'utf8');
        computedSha = computeBytesSha256(new TextEncoder().encode(manifestContent));
      }

      let hadBackup = false;
      if (fs.existsSync(installDir)) {
        moveDirSafe(installDir, backupDir);
        hadBackup = true;
      }
      try {
        moveDirSafe(stageDir, installDir);
      } catch (swapErr) {
        if (hadBackup && !fs.existsSync(installDir) && fs.existsSync(backupDir)) {
          try {
            moveDirSafe(backupDir, installDir);
          } catch {
            // best-effort rollback
          }
        }
        throw swapErr;
      }
      if (hadBackup) {
        fs.rmSync(backupDir, { recursive: true, force: true });
      }
    } catch (err) {
      fs.rmSync(stageDir, { recursive: true, force: true });
      throw err;
    }

    const entry: InstalledToolchainEntry = {
      category,
      version,
      installPath: installDir,
      source,
      sha256: computedSha,
      installedAt: new Date().toISOString(),
    };

    const reg = this.readRegistry();
    reg.entries = reg.entries.filter(
      (e) => !(e.category === category && e.version === version)
    );
    reg.entries.push(entry);
    if (options.activate !== false || !reg.active[category]) {
      reg.active[category] = version;
    }
    this.writeRegistry(reg);
    return entry;
  }

  use(category: ToolchainCategory, version: string): InstalledToolchainEntry {
    assertValidVersion(version);
    const reg = this.readRegistry();
    const found = reg.entries.find(
      (e) => e.category === category && e.version === version
    );
    if (!found) {
      throw new Error(
        `${category} version "${version}" is not installed. Run install first.`
      );
    }
    reg.active[category] = version;
    this.writeRegistry(reg);
    return found;
  }

  which(
    category: ToolchainCategory,
    projectDir?: string
  ): {
    category: ToolchainCategory;
    version: string | null;
    path: string | null;
    source: 'project-pin' | 'managed-active' | 'system-path' | 'none';
  } {
    const reg = this.readRegistry();
    const pins = readProjectToolchainPins(projectDir);
    const pinnedVersion =
      category === 'runtime'
        ? pins.runtime
        : category === 'compiler'
          ? pins.compiler
          : category === 'sdk-swift'
            ? pins.swiftSdk
            : pins.kotlinSdk;

    if (pinnedVersion) {
      const matched = reg.entries.find(
        (e) => e.category === category && e.version === pinnedVersion
      );
      if (matched) {
        return {
          category,
          version: matched.version,
          path: matched.installPath,
          source: 'project-pin',
        };
      }
    }

    const activeVer = reg.active[category];
    if (activeVer) {
      const matched = reg.entries.find(
        (e) => e.category === category && e.version === activeVer
      );
      if (matched) {
        return {
          category,
          version: matched.version,
          path: matched.installPath,
          source: 'managed-active',
        };
      }
    }

    const fallbackBin =
      category === 'runtime'
        ? 'bun'
        : category === 'compiler'
          ? 'clang'
          : category === 'sdk-swift'
            ? 'swift'
            : 'kotlinc';
    const sysPath = Bun.which(fallbackBin);
    if (sysPath) {
      return {
        category,
        version: null,
        path: sysPath,
        source: 'system-path',
      };
    }

    return { category, version: null, path: null, source: 'none' };
  }

  remove(category: ToolchainCategory, version: string): { removed: boolean; version: string } {
    assertValidVersion(version);
    if (version.includes('/') || version.includes('\\') || version.includes('..')) {
      throw new Error(`Invalid version "${version}": path separators and ".." are disallowed.`);
    }
    const base = path.resolve(categorySubdir(this.stateDir, category));
    const target = path.resolve(base, version);
    if (!isStrictlyInsideDir(target, base)) {
      throw new Error(`Refusing to remove path outside toolchain directory: ${target}`);
    }

    const reg = this.readRegistry();
    const found = reg.entries.find(
      (e) => e.category === category && e.version === version
    );
    if (!found) {
      return { removed: false, version };
    }

    let targetStat: fs.Stats | null = null;
    try {
      targetStat = fs.lstatSync(target);
    } catch (err: any) {
      if (err?.code !== 'ENOENT') throw err;
    }
    if (targetStat) {
      const realBase = fs.realpathSync(base);
      let realTarget: string;
      try {
        realTarget = fs.realpathSync(target);
      } catch {
        throw new Error(`Refusing to remove unresolvable symlink outside toolchain directory: ${target}`);
      }
      if (!isStrictlyInsideDir(realTarget, realBase)) {
        throw new Error(`Refusing to remove path escaping toolchain directory: ${target}`);
      }
      fs.rmSync(target, { recursive: true, force: true });
    }

    reg.entries = reg.entries.filter(
      (e) => !(e.category === category && e.version === version)
    );
    if (reg.active[category] === version) {
      const remaining = reg.entries.find((e) => e.category === category);
      if (remaining) reg.active[category] = remaining.version;
      else delete reg.active[category];
    }
    this.writeRegistry(reg);
    return { removed: true, version };
  }
}

// ============================================================================
// Project Pins & Detailed Version Info
// ============================================================================

export function readProjectToolchainPins(appDirInput?: string): ProjectToolchainPins {
  const dir = path.resolve(appDirInput ?? process.cwd());
  const candidates = [
    path.join(dir, 'openpeach.json'),
    path.join(dir, '.openpeachrc.json'),
    path.join(dir, 'package.json'),
  ];

  for (const file of candidates) {
    if (!fs.existsSync(file)) continue;
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
      const section =
        path.basename(file) === 'package.json'
          ? (parsed.openpeach as Record<string, unknown> | undefined)
          : parsed;
      if (!section || typeof section !== 'object') continue;
      const toolchain = (section.toolchain as Record<string, unknown> | undefined) ?? section;
      const runtime = typeof toolchain.runtime === 'string' ? toolchain.runtime : undefined;
      const compiler = typeof toolchain.compiler === 'string' ? toolchain.compiler : undefined;
      const sdkObj = toolchain.sdk as Record<string, unknown> | undefined;
      const swiftSdk =
        typeof toolchain.swiftSdk === 'string'
          ? toolchain.swiftSdk
          : typeof sdkObj?.swift === 'string'
            ? sdkObj.swift
            : undefined;
      const kotlinSdk =
        typeof toolchain.kotlinSdk === 'string'
          ? toolchain.kotlinSdk
          : typeof sdkObj?.kotlin === 'string'
            ? sdkObj.kotlin
            : undefined;

      if (runtime || compiler || swiftSdk || kotlinSdk) {
        return {
          sourceFile: file,
          ...(runtime ? { runtime } : {}),
          ...(compiler ? { compiler } : {}),
          ...(swiftSdk ? { swiftSdk } : {}),
          ...(kotlinSdk ? { kotlinSdk } : {}),
        };
      }
    } catch {
      // Ignore invalid JSON
    }
  }

  return { sourceFile: null };
}

function quoteWinCmdArg(arg: string): string {
  if (/[\0\r\n]/.test(arg)) return '""';
  if (arg.length === 0) return '""';
  if (!/[\s"&|<>()^;=%]/.test(arg)) return arg;
  return `"${arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"`;
}

function probeBinaryVersion(binary: string, args: string[]): {
  available: boolean;
  path: string | null;
  version: string | null;
} {
  const binPath =
    Bun.which(binary) ??
    (process.platform === 'win32'
      ? Bun.which(`${binary}.bat`) ?? Bun.which(`${binary}.cmd`)
      : null);
  if (!binPath) return { available: false, path: null, version: null };
  try {
    if (process.platform === 'win32' && /\.(?:bat|cmd)$/i.test(binPath)) {
      const cmdLine = `"${[quoteWinCmdArg(binPath), ...args.map(quoteWinCmdArg)].join(' ')}"`;
      const res = cpSpawnSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', cmdLine], {
        encoding: 'utf8',
        timeout: 2500,
        windowsVerbatimArguments: true,
        windowsHide: true,
      });
      const out = `${res.stdout ?? ''}\n${res.stderr ?? ''}`.trim();
      return {
        available: res.status === 0,
        path: binPath,
        version: out.split('\n')[0]?.trim() || null,
      };
    }
    const res = Bun.spawnSync([binPath, ...args], {
      stdout: 'pipe',
      stderr: 'pipe',
      timeout: 2500,
    });
    const out = `${res.stdout.toString('utf8')}\n${res.stderr.toString('utf8')}`.trim();
    return {
      available: res.exitCode === 0,
      path: binPath,
      version: out.split('\n')[0]?.trim() || null,
    };
  } catch {
    return { available: true, path: binPath, version: null };
  }
}

function resolveCliVersion(): string {
  try {
    const pkgPath = path.join(resolvePackageRoot(), 'package.json');
    if (fs.existsSync(pkgPath)) {
      const parsed = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { version?: string };
      if (parsed.version) return parsed.version;
    }
  } catch {
    // Fallback
  }
  return '1.0.0';
}

export function collectDetailedVersionInfo(options: {
  appDir?: string;
  stateDir?: string;
  probeHost?: boolean;
} = {}): DetailedVersionInfo {
  const manager = new ToolchainManager(options.stateDir);
  const reg = manager.readRegistry();

  const nativeLoaded = isNativeLoaded();
  const nativeLibraryPath = nativeLoaded ? getNativeLibraryPath() : null;
  const wasmPath = resolveEngineWasmPath();
  const hasWasm = fs.existsSync(wasmPath);
  const engineMode: DetailedVersionInfo['engine']['mode'] = nativeLoaded
    ? 'native-dylib'
    : hasWasm
      ? 'wasm-fallback'
      : 'pure-ts';

  const probe = options.probeHost !== false;
  return {
    cliVersion: resolveCliVersion(),
    bunVersion: typeof Bun !== 'undefined' && Bun.version ? Bun.version : 'unknown',
    platform: process.platform,
    arch: process.arch,
    engine: {
      mode: engineMode,
      nativeLibraryPath,
      engineWasmPath: hasWasm ? wasmPath : null,
    },
    managed: {
      stateDir: manager.stateDir,
      activeRuntime: reg.active.runtime ?? null,
      activeCompiler: reg.active.compiler ?? null,
      activeSwiftSdk: reg.active['sdk-swift'] ?? null,
      activeKotlinSdk: reg.active['sdk-kotlin'] ?? null,
      installedCount: reg.entries.length,
    },
    hostToolchains: {
      swift: probe ? probeBinaryVersion('swift', ['--version']) : { available: false, path: null, version: null },
      kotlin: probe ? probeBinaryVersion('kotlinc', ['-version']) : { available: false, path: null, version: null },
      clang: probe ? probeBinaryVersion('clang', ['--version']) : { available: false, path: null, version: null },
    },
    projectPins: readProjectToolchainPins(options.appDir),
  };
}

export function formatDetailedVersionInfo(info: DetailedVersionInfo): string {
  const lines: string[] = [];
  lines.push(`openpeach v${info.cliVersion} (Bun v${info.bunVersion}, ${info.platform}/${info.arch})`);
  lines.push(`  Engine:    ${info.engine.mode}`);
  lines.push(`  Runtime:   ${info.managed.activeRuntime ?? 'bundled'}`);
  lines.push(`  Compiler:  ${info.managed.activeCompiler ?? (info.hostToolchains.clang.version ?? 'system')}`);
  lines.push(`  Swift:     ${info.managed.activeSwiftSdk ?? info.hostToolchains.swift.version ?? 'not installed'}`);
  lines.push(`  Kotlin:    ${info.managed.activeKotlinSdk ?? info.hostToolchains.kotlin.version ?? 'not installed'}`);
  if (info.projectPins.sourceFile) {
    lines.push(`  Pins:      ${info.projectPins.sourceFile}`);
  }
  return lines.join('\n');
}

// ============================================================================
// CLI Command Dispatchers
// ============================================================================

export interface ToolchainCommandDeps {
  cwd?: string;
  stateDir?: string;
  probeHost?: boolean;
  stdout?: (line: string) => void;
  stderr?: (line: string) => void;
}

function getFlag(args: string[], flag: string): string | undefined {
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === flag && i + 1 < args.length) return args[i + 1];
    if (a.startsWith(`${flag}=`)) return a.slice(flag.length + 1);
  }
  return undefined;
}

function getPositionals(args: string[], valueFlags: Set<string>): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (valueFlags.has(a)) {
      i += 1;
      continue;
    }
    if (a.startsWith('--') || a === '-h') continue;
    out.push(a);
  }
  return out;
}

async function runCategoryCommand(
  category: ToolchainCategory,
  args: string[],
  deps: ToolchainCommandDeps
): Promise<number> {
  const stdout = deps.stdout ?? ((line: string) => console.log(line));
  const stderr = deps.stderr ?? ((line: string) => console.error(line));
  const asJson = args.includes('--json');
  const stateDir = getFlag(args, '--state-dir') ?? deps.stateDir;
  const manager = new ToolchainManager(stateDir);
  const valueFlags = new Set(['--from', '--sha256', '--state-dir', '--app']);
  const pos = getPositionals(args, valueFlags);
  const sub = pos[0]?.toLowerCase() ?? 'list';
  const version = pos[1];

  try {
    if (sub === 'list') {
      const res = manager.list(category);
      if (asJson) {
        stdout(JSON.stringify(res, null, 2));
      } else if (res.entries.length === 0) {
        stdout(`(no ${category} versions installed)`);
      } else {
        for (const e of res.entries) {
          const star = res.active === e.version ? '*' : ' ';
          stdout(`${star} ${e.version}  ${e.installPath}`);
        }
      }
      return 0;
    }

    if (sub === 'which') {
      const res = manager.which(category, getFlag(args, '--app') ?? deps.cwd);
      stdout(asJson ? JSON.stringify(res, null, 2) : res.path ?? '(none)');
      return res.path ? 0 : 1;
    }

    if (sub === 'install') {
      if (!version) {
        stderr(`Usage: openpeach ${category} install <version> [--from <path>] [--sha256 <hex>]`);
        return 2;
      }
      const res = manager.install(category, version, {
        from: getFlag(args, '--from'),
        sha256: getFlag(args, '--sha256'),
        activate: !args.includes('--no-use'),
      });
      stdout(
        asJson
          ? JSON.stringify(res, null, 2)
          : `INSTALLED ${category}@${res.version} -> ${res.installPath}`
      );
      return 0;
    }

    if (sub === 'use') {
      if (!version) {
        stderr(`Usage: openpeach ${category} use <version>`);
        return 2;
      }
      const res = manager.use(category, version);
      stdout(
        asJson ? JSON.stringify(res, null, 2) : `ACTIVE ${category}@${res.version}`
      );
      return 0;
    }

    if (sub === 'remove' || sub === 'uninstall') {
      if (!version) {
        stderr(`Usage: openpeach ${category} remove <version>`);
        return 2;
      }
      const res = manager.remove(category, version);
      stdout(
        asJson
          ? JSON.stringify(res, null, 2)
          : res.removed
            ? `REMOVED ${category}@${res.version}`
            : `NOT INSTALLED ${category}@${res.version}`
      );
      return res.removed ? 0 : 1;
    }

    stderr(`Unknown subcommand "${sub}". Expected: list, which, install, use, remove`);
    return 2;
  } catch (err) {
    stderr(err instanceof Error ? err.message : String(err));
    return 1;
  }
}

export async function runRuntimeCommand(
  args: string[],
  deps: ToolchainCommandDeps = {}
): Promise<number> {
  return await runCategoryCommand('runtime', args, deps);
}

export async function runCompilerCommand(
  args: string[],
  deps: ToolchainCommandDeps = {}
): Promise<number> {
  return await runCategoryCommand('compiler', args, deps);
}

export async function runSdkCommand(
  args: string[],
  deps: ToolchainCommandDeps = {}
): Promise<number> {
  const stdout = deps.stdout ?? ((line: string) => console.log(line));
  const stderr = deps.stderr ?? ((line: string) => console.error(line));
  const asJson = args.includes('--json');
  const stateDir = getFlag(args, '--state-dir') ?? deps.stateDir;
  const valueFlags = new Set(['--from', '--sha256', '--state-dir', '--app']);
  const pos = getPositionals(args, valueFlags);
  const target = pos[0]?.toLowerCase() ?? 'list';

  if (target === 'list') {
    const manager = new ToolchainManager(stateDir);
    const swift = manager.list('sdk-swift');
    const kotlin = manager.list('sdk-kotlin');
    if (asJson) {
      stdout(JSON.stringify({ swift, kotlin }, null, 2));
    } else {
      stdout(`Swift SDKs (${swift.entries.length}, active=${swift.active ?? 'none'})`);
      for (const e of swift.entries) stdout(`  - ${e.version} (${e.installPath})`);
      stdout(`Kotlin SDKs (${kotlin.entries.length}, active=${kotlin.active ?? 'none'})`);
      for (const e of kotlin.entries) stdout(`  - ${e.version} (${e.installPath})`);
    }
    return 0;
  }

  if (target === 'swift' || target === 'kotlin') {
    const idx = args.findIndex((a) => a.toLowerCase() === target);
    const restArgs = idx === -1 ? args : [...args.slice(0, idx), ...args.slice(idx + 1)];
    return await runCategoryCommand(target === 'swift' ? 'sdk-swift' : 'sdk-kotlin', restArgs, deps);
  }

  stderr('Usage: openpeach sdk <list|swift|kotlin> [list|which|install|use|remove] [version]');
  return 2;
}

export async function runVersionCommand(
  args: string[],
  deps: ToolchainCommandDeps = {}
): Promise<number> {
  const stdout = deps.stdout ?? ((line: string) => console.log(line));
  const info = collectDetailedVersionInfo({
    appDir: getFlag(args, '--app') ?? deps.cwd,
    stateDir: getFlag(args, '--state-dir') ?? deps.stateDir,
    probeHost: deps.probeHost,
  });
  if (args.includes('--json')) {
    stdout(JSON.stringify(info, null, 2));
  } else {
    stdout(formatDetailedVersionInfo(info));
  }
  return 0;
}

export interface UpgradeCommandDeps extends ToolchainCommandDeps {
  fetchImpl?: (url: string, init?: RequestInit) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;
  spawnFn?: (cmd: string[]) => { exitCode: number; stdout: string; stderr: string };
}

function compareSemver(a: string, b: string): number {
  const pa = a.replace(/^v/i, '').split('-')[0]!.split('.').map((n) => Number.parseInt(n, 10) || 0);
  const pb = b.replace(/^v/i, '').split('-')[0]!.split('.').map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

export async function runUpgradeCommand(
  args: string[],
  deps: UpgradeCommandDeps = {}
): Promise<number> {
  const stdout = deps.stdout ?? ((line: string) => console.log(line));
  const stderr = deps.stderr ?? ((line: string) => console.error(line));
  const asJson = args.includes('--json');
  const apply = args.includes('--apply') || args.includes('--yes');
  const force = args.includes('--force');
  const checkOnly = args.includes('--check') && !apply;
  const registryUrl =
    getFlag(args, '--registry-url') ?? 'https://registry.npmjs.org/@openpeach/cli/latest';

  const info = collectDetailedVersionInfo({
    appDir: getFlag(args, '--app') ?? deps.cwd,
    stateDir: getFlag(args, '--state-dir') ?? deps.stateDir,
    probeHost: deps.probeHost,
  });

  const fetchImpl = deps.fetchImpl ?? ((url: string, init?: RequestInit) => fetch(url, init));
  let latestVersion: string | null = null;
  let lookupError: string | null = null;
  try {
    const resp = await fetchImpl(registryUrl, {
      headers: { Accept: 'application/json' },
    });
    if (resp.ok) {
      const body = (await resp.json()) as { version?: unknown };
      if (typeof body?.version === 'string' && body.version.trim()) {
        latestVersion = body.version.trim();
      }
    } else {
      lookupError = `registry HTTP ${resp.status}`;
    }
  } catch (err) {
    lookupError = err instanceof Error ? err.message : String(err);
  }

  const updateAvailable =
    latestVersion !== null && compareSemver(latestVersion, info.cliVersion) > 0;
  const installCmd = ['bun', 'add', '-g', '@openpeach/cli@latest'];

  let applied = false;
  let applyExitCode: number | null = null;
  let applyOutput = '';
  if (apply && !checkOnly && (updateAvailable || force || latestVersion === null)) {
    const runSpawn =
      deps.spawnFn ??
      ((cmd: string[]) => {
        const proc = Bun.spawnSync(cmd, { stdout: 'pipe', stderr: 'pipe' });
        return {
          exitCode: proc.exitCode ?? 1,
          stdout: proc.stdout ? Buffer.from(proc.stdout).toString('utf8') : '',
          stderr: proc.stderr ? Buffer.from(proc.stderr).toString('utf8') : '',
        };
      });
    const res = runSpawn(installCmd);
    applyExitCode = res.exitCode;
    applyOutput = [res.stdout, res.stderr].filter(Boolean).join('\n').trim();
    applied = res.exitCode === 0;
    if (!applied) {
      if (asJson) {
        stdout(
          JSON.stringify(
            {
              ok: false,
              currentVersion: info.cliVersion,
              latestVersion,
              updateAvailable,
              applied: false,
              exitCode: applyExitCode,
              output: applyOutput,
              command: installCmd.join(' '),
            },
            null,
            2
          )
        );
      } else {
        stderr(`Upgrade failed (exit ${applyExitCode}): ${applyOutput}`);
      }
      return 1;
    }
  }

  if (asJson) {
    stdout(
      JSON.stringify(
        {
          ok: true,
          currentVersion: info.cliVersion,
          latestVersion,
          updateAvailable,
          applied,
          ...(lookupError ? { lookupError } : {}),
          command: installCmd.join(' '),
          versions: info,
        },
        null,
        2
      )
    );
  } else {
    stdout(formatDetailedVersionInfo(info));
    if (applied) {
      stdout(`UPGRADED @openpeach/cli -> ${latestVersion ?? 'latest'}`);
    } else if (updateAvailable) {
      stdout(`Update available: v${info.cliVersion} -> v${latestVersion}`);
      stdout(`Run \`openpeach upgrade --apply\` or \`${installCmd.join(' ')}\``);
    } else if (latestVersion) {
      stdout(`Up to date (v${info.cliVersion}, latest v${latestVersion}).`);
    } else {
      stdout(`Could not check latest version (${lookupError ?? 'offline'}). Run \`${installCmd.join(' ')}\` to upgrade.`);
    }
  }
  return 0;
}
