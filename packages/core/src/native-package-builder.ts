/**
 * Native Package Builder (ObjC / ObjC++ / C / C++ / Swift -> wasm32-unknown-wasip1)
 *
 * Autolinks native React Native / Expo packages directly from `.podspec`,
 * `Package.swift`, and `expo-module.config.json` without CocoaPods, hashes
 * source contents + compiler flags + RN version into
 * `.openpeach-cache/native-packages/<hash>/`, compiles to wasm32 `.o`/`.a`
 * artifacts using Clang 21 (`gnustep-1.9` for ObjC/ObjC++, `c++20` +
 * `-fwasm-exceptions` for C++) and SwiftWasm, and provides the JS-side
 * `createWasmJsiHostImports` bridge for V8 / JavaScriptCore.
 */

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DEFAULT_WORKSPACE_ROOT = path.resolve(import.meta.dir, '../../..');
const DEFAULT_SWIFT_SDK = 'swift-6.4.3-RELEASE_wasm';
const DEFAULT_RN_VERSION = '0.89.1';
const BUILDER_SCHEMA_VERSION = 'openpeach-native-pkg-v1';

export const NATIVE_PACKAGES_CACHE_ENV = 'OPENPEACH_NATIVE_PACKAGES_CACHE_DIR';
export const DEFAULT_WASM_TARGET = 'wasm32-unknown-wasip1';

export const DEFAULT_C_FLAGS = ['-std=c11', '-O2', '-fno-exceptions'] as const;
export const DEFAULT_OBJC_FLAGS = [
  '-x',
  'objective-c',
  '-fobjc-runtime=gnustep-1.9',
  '-fobjc-arc',
  '-fblocks',
  '-fno-exceptions',
  '-fno-objc-exceptions',
  '-O2',
] as const;
export const DEFAULT_OBJCXX_FLAGS = [
  '-x',
  'objective-c++',
  '-std=c++20',
  '-fobjc-runtime=gnustep-1.9',
  '-fobjc-arc',
  '-fblocks',
  '-fno-exceptions',
  '-fno-objc-exceptions',
  '-O2',
] as const;
export const DEFAULT_CPP_FLAGS = [
  '-std=c++20',
  '-fwasm-exceptions',
  '-O2',
] as const;

export type NativeSourceLanguage = 'c' | 'cpp' | 'objc' | 'objcxx' | 'swift' | 'header';

export interface NativeWasmToolchain {
  clang: string;
  clangxx: string;
  llvmAr: string;
  wasmLd: string;
  swift: string;
  sysroot: string;
  swiftSdk: string;
  target: string;
}

export interface ParsedPodspec {
  name: string;
  version?: string;
  sourcePatterns: string[];
  excludePatterns: string[];
  publicHeaderPatterns: string[];
  headerSearchPaths: string[];
  preprocessorDefinitions: string[];
  subspecs: string[];
  /** Resolved relative paths from `packageRoot` when disk discovery ran. */
  resolvedFiles: string[];
  classified: ClassifiedNativeSources;
}

export interface ParsedExpoModuleConfig {
  platforms: string[];
  appleModules: string[];
  podspecPath?: string;
  swiftModuleName?: string;
  resolvedFiles: string[];
  classified: ClassifiedNativeSources;
}

export interface ClassifiedNativeSources {
  c: string[];
  cpp: string[];
  objc: string[];
  objcxx: string[];
  swift: string[];
  headers: string[];
}

export interface DiscoveredNativePackageSources {
  packageName: string;
  packageDir: string;
  podspecPath?: string;
  expoModuleConfigPath?: string;
  packageSwiftPath?: string;
  podspec?: ParsedPodspec;
  expoModuleConfig?: ParsedExpoModuleConfig;
  headerSearchPaths: string[];
  preprocessorDefinitions: string[];
  classified: ClassifiedNativeSources;
  allSourceFiles: string[];
}

export interface NativePackageContentHashInput {
  /** Map of normalized relative source path -> file contents. */
  sourceContents: Record<string, string>;
  compilerFlags: readonly string[];
  rnVersion: string;
  target?: string;
  toolchainId?: string;
}

export interface CompileSingleUnitOptions {
  workspaceRoot?: string;
  sharedCacheDir?: string;
  toolchain?: Partial<NativeWasmToolchain>;
  extraFlags?: readonly string[];
  rnVersion?: string;
  forceRebuild?: boolean;
}

export interface CompileSingleUnitResult {
  sourcePath: string;
  objectPath: string;
  bytesSize: number;
  contentHash: string;
  cacheDir: string;
  cacheHit: boolean;
  durationMs: number;
  command: string;
}

export interface BuildNativePackageOptions {
  workspaceRoot?: string;
  sharedCacheDir?: string;
  rnVersion?: string;
  toolchain?: Partial<NativeWasmToolchain>;
  extraCFlags?: readonly string[];
  extraCppFlags?: readonly string[];
  extraObjCFlags?: readonly string[];
  extraIncludeDirs?: readonly string[];
  extraDefines?: readonly string[];
  /** Override auto-discovered source files (paths relative to packageDir or absolute). */
  explicitSources?: readonly string[];
  /** Produce a static archive `.a` via `llvm-ar` (defaults to true). */
  archive?: boolean;
  forceRebuild?: boolean;
}

export interface BuildNativePackageResult {
  packageName: string;
  packageDir: string;
  rnVersion: string;
  contentHash: string;
  cacheDir: string;
  cacheHit: boolean;
  objectFiles: string[];
  archivePath: string | null;
  totalObjectBytes: number;
  discovered: DiscoveredNativePackageSources;
  durationMs: number;
}

export class NativePackageBuildError extends Error {
  readonly exitCode: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly command: string;

  constructor(params: {
    message: string;
    exitCode: number | null;
    stdout: string;
    stderr: string;
    command: string;
  }) {
    super(params.message);
    this.name = 'NativePackageBuildError';
    this.exitCode = params.exitCode;
    this.stdout = params.stdout;
    this.stderr = params.stderr;
    this.command = params.command;
  }
}

/* ============================================================================
 * Toolchain & Cache Resolution
 * ============================================================================ */

function firstExistingPath(candidates: readonly (string | undefined)[]): string | null {
  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

export function resolveNativeWasmToolchain(
  overrides?: Partial<NativeWasmToolchain>,
): NativeWasmToolchain {
  const home = os.homedir();
  const swiftToolchainBin = path.join(
    home,
    'Library/Developer/Toolchains/swift-6.4.3-RELEASE.xctoolchain/usr/bin',
  );
  const defaultSysroot = path.join(
    home,
    '.swiftpm/swift-sdks/swift-6.4.3-RELEASE_wasm.artifactbundle/swift-6.4.3-RELEASE_wasm/wasm32-unknown-wasip1/WASI.sdk',
  );

  const clang =
    overrides?.clang ??
    firstExistingPath([
      process.env.OPENPEACH_WASM_CLANG,
      path.join(swiftToolchainBin, 'clang'),
      '/opt/homebrew/opt/llvm/bin/clang',
    ]) ??
    'clang';

  const clangxx =
    overrides?.clangxx ??
    firstExistingPath([
      process.env.OPENPEACH_WASM_CLANGXX,
      path.join(swiftToolchainBin, 'clang++'),
      '/opt/homebrew/opt/llvm/bin/clang++',
    ]) ??
    'clang++';

  const llvmAr =
    overrides?.llvmAr ??
    firstExistingPath([
      process.env.OPENPEACH_WASM_AR,
      path.join(swiftToolchainBin, 'llvm-ar'),
      '/opt/homebrew/opt/llvm/bin/llvm-ar',
    ]) ??
    'llvm-ar';

  const wasmLd =
    overrides?.wasmLd ??
    firstExistingPath([
      process.env.OPENPEACH_WASM_LD,
      path.join(swiftToolchainBin, 'wasm-ld'),
      '/opt/homebrew/opt/llvm/bin/wasm-ld',
    ]) ??
    'wasm-ld';

  const swift =
    overrides?.swift ??
    firstExistingPath([
      process.env.OPENPEACH_SWIFT,
      path.join(swiftToolchainBin, 'swift'),
    ]) ??
    'swift';

  const sysroot =
    overrides?.sysroot ??
    firstExistingPath([process.env.OPENPEACH_WASI_SYSROOT, defaultSysroot]) ??
    defaultSysroot;

  return {
    clang,
    clangxx,
    llvmAr,
    wasmLd,
    swift,
    sysroot,
    swiftSdk: overrides?.swiftSdk ?? DEFAULT_SWIFT_SDK,
    target: overrides?.target ?? DEFAULT_WASM_TARGET,
  };
}

export function resolveNativePackagesCacheDir(options?: {
  workspaceRoot?: string;
  sharedCacheDir?: string;
}): string {
  if (options?.sharedCacheDir) {
    return path.resolve(options.sharedCacheDir);
  }
  const envDir = process.env[NATIVE_PACKAGES_CACHE_ENV];
  if (envDir && envDir.trim().length > 0) {
    return path.resolve(envDir.trim());
  }
  const root = options?.workspaceRoot ? path.resolve(options.workspaceRoot) : DEFAULT_WORKSPACE_ROOT;
  return path.resolve(root, '.openpeach-cache/native-packages');
}

/* ============================================================================
 * Source Classification & Glob Expansion
 * ============================================================================ */

export function classifyNativeSourceFile(filePath: string): NativeSourceLanguage | null {
  const ext = path.extname(filePath).toLowerCase();
  switch (ext) {
    case '.c':
      return 'c';
    case '.cc':
    case '.cpp':
    case '.cxx':
      return 'cpp';
    case '.m':
      return 'objc';
    case '.mm':
      return 'objcxx';
    case '.swift':
      return 'swift';
    case '.h':
    case '.hh':
    case '.hpp':
    case '.hxx':
      return 'header';
    default:
      return null;
  }
}

export function classifyNativeSources(files: readonly string[]): ClassifiedNativeSources {
  const result: ClassifiedNativeSources = {
    c: [],
    cpp: [],
    objc: [],
    objcxx: [],
    swift: [],
    headers: [],
  };
  const unique = Array.from(new Set(files.map((f) => f.replace(/\\/g, '/')))).sort();
  for (const f of unique) {
    const lang = classifyNativeSourceFile(f);
    if (!lang) continue;
    if (lang === 'header') {
      result.headers.push(f);
    } else {
      result[lang].push(f);
    }
  }
  return result;
}

function expandBraces(pattern: string): string[] {
  const match = pattern.match(/\{([^{}]+)\}/);
  if (!match || match.index === undefined) {
    return [pattern];
  }
  const prefix = pattern.slice(0, match.index);
  const suffix = pattern.slice(match.index + match[0].length);
  const parts = match[1].split(',').map((p) => p.trim());
  const expanded: string[] = [];
  for (const part of parts) {
    for (const sub of expandBraces(`${prefix}${part}${suffix}`)) {
      expanded.push(sub);
    }
  }
  return expanded;
}

function globToRegExp(globPattern: string): RegExp {
  const normalized = globPattern.replace(/\\/g, '/').replace(/^\.\//, '');
  let regex = '^';
  let i = 0;
  while (i < normalized.length) {
    const ch = normalized[i];
    if (ch === '*') {
      if (normalized[i + 1] === '*') {
        if (normalized[i + 2] === '/') {
          regex += '(?:.*/)?';
          i += 3;
          continue;
        }
        regex += '.*';
        i += 2;
        continue;
      }
      regex += '[^/]*';
      i += 1;
      continue;
    }
    if (ch === '?') {
      regex += '[^/]';
      i += 1;
      continue;
    }
    if ('^$.|+()[]\\'.includes(ch)) {
      regex += `\\${ch}`;
    } else {
      regex += ch;
    }
    i += 1;
  }
  regex += '$';
  return new RegExp(regex);
}

function walkFilesRelative(rootDir: string): string[] {
  const out: string[] = [];
  if (!fs.existsSync(rootDir)) return out;

  const visit = (dir: string, relPrefix: string) => {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (
        entry.name === 'node_modules' ||
        entry.name === '.git' ||
        entry.name === '.build' ||
        entry.name === 'Pods'
      ) {
        continue;
      }
      const full = path.join(dir, entry.name);
      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        visit(full, rel);
      } else if (entry.isFile()) {
        out.push(rel);
      }
    }
  };

  visit(rootDir, '');
  out.sort();
  return out;
}

function matchGlobPatterns(
  allFiles: readonly string[],
  includePatterns: readonly string[],
  excludePatterns: readonly string[] = [],
): string[] {
  const includeRegexes = includePatterns.flatMap(expandBraces).map(globToRegExp);
  const excludeRegexes = excludePatterns.flatMap(expandBraces).map(globToRegExp);
  const matched: string[] = [];

  for (const file of allFiles) {
    const normalized = file.replace(/\\/g, '/');
    const included = includeRegexes.some((re) => re.test(normalized));
    if (!included) continue;
    const excluded = excludeRegexes.some((re) => re.test(normalized));
    if (excluded) continue;
    matched.push(normalized);
  }
  return matched;
}

/* ============================================================================
 * .podspec, expo-module.config.json & Package.swift Autolinking Parsers
 * ============================================================================ */

function extractRubyStringOrArrayValues(content: string, attrName: string): string[] {
  const results: string[] = [];
  // Match `<var>.<attrName> = ...` (single string, comma-separated strings, or [...] array)
  const regex = new RegExp(
    `[a-zA-Z_][a-zA-Z0-9_]*\\.${attrName}\\s*=\\s*(\\[[\\s\\S]*?\\]|["'][^"']+["'](?:\\s*,\\s*["'][^"']+["'])*)`,
    'g',
  );
  let m: RegExpExecArray | null;
  while ((m = regex.exec(content)) !== null) {
    const rhs = m[1];
    const strRe = /["']([^"']+)["']/g;
    let sm: RegExpExecArray | null;
    while ((sm = strRe.exec(rhs)) !== null) {
      results.push(sm[1].trim());
    }
  }
  return Array.from(new Set(results));
}

/**
 * Parses a CocoaPods `.podspec` file (either file path or raw Ruby text) and
 * resolves matching C/C++/ObjC/ObjC++/Swift source files relative to `packageRoot`.
 */
export function parsePodspecSources(
  podspecPathOrContent: string,
  packageRoot?: string,
): ParsedPodspec {
  let content = podspecPathOrContent;
  let resolvedRoot = packageRoot;

  if (
    !podspecPathOrContent.includes('\n') &&
    podspecPathOrContent.endsWith('.podspec') &&
    fs.existsSync(podspecPathOrContent)
  ) {
    content = fs.readFileSync(podspecPathOrContent, 'utf8');
    if (!resolvedRoot) {
      resolvedRoot = path.dirname(podspecPathOrContent);
    }
  }

  // Strip Ruby line comments
  const cleaned = content
    .split('\n')
    .map((line) => line.replace(/(^|\s)#.*$/, ''))
    .join('\n');

  const nameMatch = cleaned.match(/[a-zA-Z_][a-zA-Z0-9_]*\.name\s*=\s*["']([^"']+)["']/);
  const versionMatch = cleaned.match(/[a-zA-Z_][a-zA-Z0-9_]*\.version\s*=\s*["']([^"']+)["']/);

  const sourcePatterns = extractRubyStringOrArrayValues(cleaned, 'source_files');
  const excludePatterns = extractRubyStringOrArrayValues(cleaned, 'exclude_files');
  const publicHeaderPatterns = extractRubyStringOrArrayValues(cleaned, 'public_header_files');

  const subspecs: string[] = [];
  const subspecRe = /\.subspec\s+["']([^"']+)["']/g;
  let subMatch: RegExpExecArray | null;
  while ((subMatch = subspecRe.exec(cleaned)) !== null) {
    subspecs.push(subMatch[1]);
  }

  const headerSearchPaths: string[] = [];
  const headerSearchRe = /["']HEADER_SEARCH_PATHS["']\s*=>\s*["']([^"']+)["']/g;
  let hspMatch: RegExpExecArray | null;
  while ((hspMatch = headerSearchRe.exec(cleaned)) !== null) {
    for (const token of hspMatch[1].split(/\s+/)) {
      const stripped = token.replace(/^["']|["']$/g, '').replace(/\$\(PODS_TARGET_SRCROOT\)\/?/g, '');
      if (stripped && !stripped.startsWith('$(')) {
        headerSearchPaths.push(stripped);
      }
    }
  }

  const preprocessorDefinitions: string[] = [];
  const defsRe = /["']GCC_PREPROCESSOR_DEFINITIONS["']\s*=>\s*["']([^"']+)["']/g;
  let defMatch: RegExpExecArray | null;
  while ((defMatch = defsRe.exec(cleaned)) !== null) {
    for (const token of defMatch[1].split(/\s+/)) {
      if (token && !token.startsWith('$(')) {
        preprocessorDefinitions.push(token);
      }
    }
  }

  let resolvedFiles: string[] = [];
  if (resolvedRoot && fs.existsSync(resolvedRoot) && sourcePatterns.length > 0) {
    const allFiles = walkFilesRelative(resolvedRoot);
    resolvedFiles = matchGlobPatterns(allFiles, sourcePatterns, excludePatterns);
  }

  return {
    name: nameMatch?.[1] ?? (resolvedRoot ? path.basename(resolvedRoot) : 'UnknownPod'),
    version: versionMatch?.[1],
    sourcePatterns,
    excludePatterns,
    publicHeaderPatterns,
    headerSearchPaths: Array.from(new Set(headerSearchPaths)),
    preprocessorDefinitions: Array.from(new Set(preprocessorDefinitions)),
    subspecs: Array.from(new Set(subspecs)),
    resolvedFiles,
    classified: classifyNativeSources(resolvedFiles),
  };
}

/**
 * Parses an Expo `expo-module.config.json` file (either file path or JSON text)
 * and discovers its native iOS/Apple sources.
 */
export function parseExpoModuleConfig(
  configPathOrContent: string,
  packageRoot?: string,
): ParsedExpoModuleConfig {
  let content = configPathOrContent;
  let resolvedRoot = packageRoot;

  if (
    !configPathOrContent.includes('\n') &&
    configPathOrContent.endsWith('.json') &&
    fs.existsSync(configPathOrContent)
  ) {
    content = fs.readFileSync(configPathOrContent, 'utf8');
    if (!resolvedRoot) {
      resolvedRoot = path.dirname(configPathOrContent);
    }
  }

  const parsed = JSON.parse(content) as {
    platforms?: string[];
    apple?: { modules?: string[]; podspecPath?: string; swiftModuleName?: string };
    ios?: { modules?: string[]; podspecPath?: string; swiftModuleName?: string };
  };

  const platforms = Array.isArray(parsed.platforms) ? parsed.platforms : [];
  const appleSection = parsed.apple ?? parsed.ios ?? {};
  const appleModules = Array.isArray(appleSection.modules) ? appleSection.modules : [];
  const podspecPath = appleSection.podspecPath;
  const swiftModuleName = appleSection.swiftModuleName;

  let resolvedFiles: string[] = [];
  if (resolvedRoot && fs.existsSync(resolvedRoot)) {
    if (podspecPath) {
      const fullPodspec = path.resolve(resolvedRoot, podspecPath);
      if (fs.existsSync(fullPodspec)) {
        const pod = parsePodspecSources(fullPodspec, path.dirname(fullPodspec));
        const podRelDir = path.relative(resolvedRoot, path.dirname(fullPodspec)).replace(/\\/g, '/');
        resolvedFiles = pod.resolvedFiles.map((f) => (podRelDir ? `${podRelDir}/${f}` : f));
      }
    }
    if (resolvedFiles.length === 0) {
      const allFiles = walkFilesRelative(resolvedRoot);
      resolvedFiles = matchGlobPatterns(allFiles, [
        'ios/**/*.{c,cc,cpp,cxx,m,mm,swift,h,hpp}',
        'apple/**/*.{c,cc,cpp,cxx,m,mm,swift,h,hpp}',
      ]);
    }
  }

  return {
    platforms,
    appleModules,
    podspecPath,
    swiftModuleName,
    resolvedFiles,
    classified: classifyNativeSources(resolvedFiles),
  };
}

/**
 * Discovers native sources declared in a SwiftPM `Package.swift` manifest.
 */
export function parseSwiftPackageSources(
  packageSwiftPathOrContent: string,
  packageRoot?: string,
): { targets: string[]; resolvedFiles: string[]; classified: ClassifiedNativeSources } {
  let content = packageSwiftPathOrContent;
  let resolvedRoot = packageRoot;

  if (
    !packageSwiftPathOrContent.includes('\n') &&
    packageSwiftPathOrContent.endsWith('Package.swift') &&
    fs.existsSync(packageSwiftPathOrContent)
  ) {
    content = fs.readFileSync(packageSwiftPathOrContent, 'utf8');
    if (!resolvedRoot) {
      resolvedRoot = path.dirname(packageSwiftPathOrContent);
    }
  }

  const targets: string[] = [];
  const targetPaths: string[] = [];
  const targetRe = /\.(?:target|executableTarget)\s*\(([\s\S]*?)\)/g;
  let m: RegExpExecArray | null;
  while ((m = targetRe.exec(content)) !== null) {
    const block = m[1];
    const nameMatch = block.match(/name\s*:\s*"([^"]+)"/);
    const pathMatch = block.match(/path\s*:\s*"([^"]+)"/);
    if (nameMatch) {
      targets.push(nameMatch[1]);
      targetPaths.push(pathMatch ? pathMatch[1] : `Sources/${nameMatch[1]}`);
    }
  }

  let resolvedFiles: string[] = [];
  if (resolvedRoot && fs.existsSync(resolvedRoot)) {
    const allFiles = walkFilesRelative(resolvedRoot);
    const patterns =
      targetPaths.length > 0
        ? targetPaths.map((p) => `${p.replace(/\/$/, '')}/**/*.{c,cc,cpp,cxx,m,mm,swift,h,hpp}`)
        : ['Sources/**/*.{c,cc,cpp,cxx,m,mm,swift,h,hpp}'];
    resolvedFiles = matchGlobPatterns(allFiles, patterns);
  }

  return {
    targets,
    resolvedFiles,
    classified: classifyNativeSources(resolvedFiles),
  };
}

export function discoverNativePackageSources(packageDir: string): DiscoveredNativePackageSources {
  const absDir = path.resolve(packageDir);
  const allFiles: string[] = [];
  const headerSearchPaths: string[] = [];
  const preprocessorDefinitions: string[] = [];
  let packageName = path.basename(absDir);

  let podspecPath: string | undefined;
  let podspec: ParsedPodspec | undefined;
  let expoModuleConfigPath: string | undefined;
  let expoModuleConfig: ParsedExpoModuleConfig | undefined;
  let packageSwiftPath: string | undefined;

  if (fs.existsSync(absDir)) {
    const topEntries = fs.readdirSync(absDir);
    const podspecFile = topEntries.find((f) => f.endsWith('.podspec'));
    if (podspecFile) {
      podspecPath = path.join(absDir, podspecFile);
      podspec = parsePodspecSources(podspecPath, absDir);
      packageName = podspec.name;
      allFiles.push(...podspec.resolvedFiles);
      headerSearchPaths.push(...podspec.headerSearchPaths);
      preprocessorDefinitions.push(...podspec.preprocessorDefinitions);
    }

    const expoConfig = path.join(absDir, 'expo-module.config.json');
    if (fs.existsSync(expoConfig)) {
      expoModuleConfigPath = expoConfig;
      expoModuleConfig = parseExpoModuleConfig(expoConfig, absDir);
      allFiles.push(...expoModuleConfig.resolvedFiles);
      if (!podspec && expoModuleConfig.swiftModuleName) {
        packageName = expoModuleConfig.swiftModuleName;
      }
    }

    const pkgSwift = path.join(absDir, 'Package.swift');
    if (fs.existsSync(pkgSwift)) {
      packageSwiftPath = pkgSwift;
      const spm = parseSwiftPackageSources(pkgSwift, absDir);
      allFiles.push(...spm.resolvedFiles);
    }
  }

  const classified = classifyNativeSources(allFiles);
  const allSourceFiles = [
    ...classified.c,
    ...classified.cpp,
    ...classified.objc,
    ...classified.objcxx,
    ...classified.swift,
  ].sort();

  return {
    packageName,
    packageDir: absDir,
    podspecPath,
    expoModuleConfigPath,
    packageSwiftPath,
    podspec,
    expoModuleConfig,
    headerSearchPaths: Array.from(new Set(headerSearchPaths)),
    preprocessorDefinitions: Array.from(new Set(preprocessorDefinitions)),
    classified,
    allSourceFiles,
  };
}

/* ============================================================================
 * Deterministic Content-Hash Cache Keying
 * ============================================================================ */

export function computeNativePackageContentHash(input: NativePackageContentHashInput): string {
  const hash = createHash('sha256');
  hash.update(`schema:${BUILDER_SCHEMA_VERSION}\n`);
  hash.update(`target:${input.target ?? DEFAULT_WASM_TARGET}\n`);
  hash.update(`rn:${input.rnVersion}\n`);
  if (input.toolchainId) {
    hash.update(`toolchain:${input.toolchainId}\n`);
  }
  hash.update(`flags:${JSON.stringify(input.compilerFlags)}\n`);

  const sortedPaths = Object.keys(input.sourceContents).sort();
  for (const relPath of sortedPaths) {
    hash.update(`file:${relPath}\n`);
    hash.update(input.sourceContents[relPath]);
    hash.update('\0');
  }

  return hash.digest('hex');
}

/* ============================================================================
 * Compiler Invocation Helpers
 * ============================================================================ */

function runCompiler(cmd: string, args: readonly string[], cwd: string): void {
  const fullCommand = [cmd, ...args].join(' ');
  const proc = spawnSync(cmd, args, {
    cwd,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  });

  if (proc.error) {
    throw new NativePackageBuildError({
      message: `Failed to spawn compiler "${cmd}": ${proc.error.message}`,
      exitCode: null,
      stdout: proc.stdout ?? '',
      stderr: proc.stderr ?? '',
      command: fullCommand,
    });
  }

  if (proc.status !== 0) {
    throw new NativePackageBuildError({
      message: `Compiler exited with code ${proc.status ?? 'null'}:\n${(proc.stderr || proc.stdout || '').trim()}`,
      exitCode: proc.status,
      stdout: proc.stdout ?? '',
      stderr: proc.stderr ?? '',
      command: fullCommand,
    });
  }
}

function collectDirectoryContents(dir: string, prefix: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!fs.existsSync(dir)) return out;
  for (const rel of walkFilesRelative(dir)) {
    const full = path.join(dir, rel);
    out[`${prefix}/${rel}`] = fs.readFileSync(full, 'utf8');
  }
  return out;
}

/* ============================================================================
 * Built-in Runtime Builders: ObjCRuntime & JSIHost
 * ============================================================================ */

export function compileObjCRuntimeToWasm(
  options?: CompileSingleUnitOptions,
): CompileSingleUnitResult {
  const startedAt = Date.now();
  const workspaceRoot = options?.workspaceRoot
    ? path.resolve(options.workspaceRoot)
    : DEFAULT_WORKSPACE_ROOT;
  const toolchain = resolveNativeWasmToolchain(options?.toolchain);
  const rnVersion = options?.rnVersion ?? DEFAULT_RN_VERSION;
  const objcDir = path.join(workspaceRoot, 'swift/OpenPeachSDK/Sources/ObjCRuntime');
  const sourcePath = path.join(objcDir, 'objc_runtime.c');
  const includeDir = path.join(objcDir, 'include');

  const compilerFlags = [
    `--target=${toolchain.target}`,
    `--sysroot=${toolchain.sysroot}`,
    ...DEFAULT_C_FLAGS,
    ...(options?.extraFlags ?? []),
  ];

  const sourceContents = collectDirectoryContents(objcDir, 'ObjCRuntime');
  const contentHash = computeNativePackageContentHash({
    sourceContents,
    compilerFlags,
    rnVersion,
    target: toolchain.target,
    toolchainId: path.basename(toolchain.clang),
  });

  const cacheRoot = resolveNativePackagesCacheDir({
    workspaceRoot,
    sharedCacheDir: options?.sharedCacheDir,
  });
  const cacheDir = path.join(cacheRoot, contentHash);
  const objectPath = path.join(cacheDir, 'objc_runtime.o');

  const args = [...compilerFlags, `-I${includeDir}`, '-c', sourcePath, '-o', objectPath];
  const command = [toolchain.clang, ...args].join(' ');

  if (!options?.forceRebuild && fs.existsSync(objectPath)) {
    const stat = fs.statSync(objectPath);
    if (stat.size > 0) {
      return {
        sourcePath,
        objectPath,
        bytesSize: stat.size,
        contentHash,
        cacheDir,
        cacheHit: true,
        durationMs: Date.now() - startedAt,
        command,
      };
    }
  }

  fs.mkdirSync(cacheDir, { recursive: true });
  runCompiler(toolchain.clang, args, workspaceRoot);
  const stat = fs.statSync(objectPath);

  return {
    sourcePath,
    objectPath,
    bytesSize: stat.size,
    contentHash,
    cacheDir,
    cacheHit: false,
    durationMs: Date.now() - startedAt,
    command,
  };
}

export function compileJSIHostToWasm(
  options?: CompileSingleUnitOptions,
): CompileSingleUnitResult {
  const startedAt = Date.now();
  const workspaceRoot = options?.workspaceRoot
    ? path.resolve(options.workspaceRoot)
    : DEFAULT_WORKSPACE_ROOT;
  const toolchain = resolveNativeWasmToolchain(options?.toolchain);
  const rnVersion = options?.rnVersion ?? DEFAULT_RN_VERSION;
  const jsiDir = path.join(workspaceRoot, 'swift/OpenPeachSDK/Sources/JSIHost');
  const sourcePath = path.join(jsiDir, 'wasm_jsi_runtime.cpp');
  const includeDir = path.join(jsiDir, 'include');
  const threadsShim = path.join(includeDir, 'op_threads_shim.h');

  const compilerFlags = [
    `--target=${toolchain.target}`,
    `--sysroot=${toolchain.sysroot}`,
    ...DEFAULT_CPP_FLAGS,
    ...(options?.extraFlags ?? []),
  ];

  const sourceContents = collectDirectoryContents(jsiDir, 'JSIHost');
  const contentHash = computeNativePackageContentHash({
    sourceContents,
    compilerFlags,
    rnVersion,
    target: toolchain.target,
    toolchainId: path.basename(toolchain.clangxx),
  });

  const cacheRoot = resolveNativePackagesCacheDir({
    workspaceRoot,
    sharedCacheDir: options?.sharedCacheDir,
  });
  const cacheDir = path.join(cacheRoot, contentHash);
  const objectPath = path.join(cacheDir, 'wasm_jsi_runtime.o');

  const args = [
    ...compilerFlags,
    '-include',
    threadsShim,
    `-I${includeDir}`,
    '-c',
    sourcePath,
    '-o',
    objectPath,
  ];
  const command = [toolchain.clangxx, ...args].join(' ');

  if (!options?.forceRebuild && fs.existsSync(objectPath)) {
    const stat = fs.statSync(objectPath);
    if (stat.size > 0) {
      return {
        sourcePath,
        objectPath,
        bytesSize: stat.size,
        contentHash,
        cacheDir,
        cacheHit: true,
        durationMs: Date.now() - startedAt,
        command,
      };
    }
  }

  fs.mkdirSync(cacheDir, { recursive: true });
  runCompiler(toolchain.clangxx, args, workspaceRoot);
  const stat = fs.statSync(objectPath);

  return {
    sourcePath,
    objectPath,
    bytesSize: stat.size,
    contentHash,
    cacheDir,
    cacheHit: false,
    durationMs: Date.now() - startedAt,
    command,
  };
}

/* ============================================================================
 * Generic Native Package Builder
 * ============================================================================ */

export function buildNativePackage(
  packageDir: string,
  options?: BuildNativePackageOptions,
): BuildNativePackageResult {
  const startedAt = Date.now();
  const absPkgDir = path.resolve(packageDir);
  const workspaceRoot = options?.workspaceRoot
    ? path.resolve(options.workspaceRoot)
    : DEFAULT_WORKSPACE_ROOT;
  const toolchain = resolveNativeWasmToolchain(options?.toolchain);
  const rnVersion = options?.rnVersion ?? DEFAULT_RN_VERSION;

  const discovered = discoverNativePackageSources(absPkgDir);
  const effectiveFiles = options?.explicitSources
    ? Array.from(
        new Set(
          options.explicitSources.map((p) =>
            path.isAbsolute(p) ? path.relative(absPkgDir, p).replace(/\\/g, '/') : p.replace(/\\/g, '/'),
          ),
        ),
      ).sort()
    : discovered.allSourceFiles;

  const classified = classifyNativeSources([
    ...effectiveFiles,
    ...discovered.classified.headers,
  ]);

  const objcIncludeDir = path.join(workspaceRoot, 'swift/OpenPeachSDK/Sources/ObjCRuntime/include');
  const jsiIncludeDir = path.join(workspaceRoot, 'swift/OpenPeachSDK/Sources/JSIHost/include');
  const threadsShim = path.join(jsiIncludeDir, 'op_threads_shim.h');

  const includeDirs = Array.from(
    new Set([
      objcIncludeDir,
      jsiIncludeDir,
      absPkgDir,
      ...discovered.headerSearchPaths.map((p) => path.resolve(absPkgDir, p)),
      ...(options?.extraIncludeDirs ?? []).map((p) => path.resolve(p)),
    ]),
  );

  const defines = Array.from(
    new Set([...discovered.preprocessorDefinitions, ...(options?.extraDefines ?? [])]),
  );

  const allFlagsForHash = [
    `target=${toolchain.target}`,
    ...DEFAULT_C_FLAGS,
    ...DEFAULT_OBJC_FLAGS,
    ...DEFAULT_OBJCXX_FLAGS,
    ...DEFAULT_CPP_FLAGS,
    ...(options?.extraCFlags ?? []),
    ...(options?.extraCppFlags ?? []),
    ...(options?.extraObjCFlags ?? []),
    ...defines.map((d) => `-D${d}`),
  ];

  const sourceContents: Record<string, string> = {};
  for (const rel of [...effectiveFiles, ...discovered.classified.headers].sort()) {
    const abs = path.join(absPkgDir, rel);
    if (fs.existsSync(abs) && fs.statSync(abs).isFile()) {
      sourceContents[rel] = fs.readFileSync(abs, 'utf8');
    }
  }

  const contentHash = computeNativePackageContentHash({
    sourceContents,
    compilerFlags: allFlagsForHash,
    rnVersion,
    target: toolchain.target,
    toolchainId: `${path.basename(toolchain.clang)}:${toolchain.swiftSdk}`,
  });

  const cacheRoot = resolveNativePackagesCacheDir({
    workspaceRoot,
    sharedCacheDir: options?.sharedCacheDir,
  });
  const cacheDir = path.join(cacheRoot, contentHash);
  const manifestPath = path.join(cacheDir, 'manifest.json');
  const archiveEnabled = options?.archive !== false;
  const safePkgName = discovered.packageName.replace(/[^a-zA-Z0-9_-]/g, '_');
  const expectedArchivePath = path.join(cacheDir, `lib${safePkgName}.a`);

  if (!options?.forceRebuild && fs.existsSync(manifestPath)) {
    try {
      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
        objectFiles: string[];
        archivePath: string | null;
      };
      const allPresent =
        manifest.objectFiles.every((f) => fs.existsSync(f)) &&
        (!manifest.archivePath || fs.existsSync(manifest.archivePath));
      if (allPresent) {
        const totalObjectBytes = manifest.objectFiles.reduce(
          (sum, f) => sum + fs.statSync(f).size,
          0,
        );
        return {
          packageName: discovered.packageName,
          packageDir: absPkgDir,
          rnVersion,
          contentHash,
          cacheDir,
          cacheHit: true,
          objectFiles: manifest.objectFiles,
          archivePath: manifest.archivePath,
          totalObjectBytes,
          discovered,
          durationMs: Date.now() - startedAt,
        };
      }
    } catch {
      // Corrupt manifest: rebuild cleanly.
    }
  }

  fs.mkdirSync(cacheDir, { recursive: true });
  const objectFiles: string[] = [];
  const includeFlags = includeDirs.map((d) => `-I${d}`);
  const defineFlags = defines.map((d) => `-D${d}`);

  const compileUnit = (relPath: string, lang: Exclude<NativeSourceLanguage, 'header'>) => {
    const absSrc = path.join(absPkgDir, relPath);
    const outName = `${relPath.replace(/[\\/]/g, '__')}.o`;
    const outObj = path.join(cacheDir, outName);

    if (lang === 'c') {
      runCompiler(
        toolchain.clang,
        [
          `--target=${toolchain.target}`,
          `--sysroot=${toolchain.sysroot}`,
          ...DEFAULT_C_FLAGS,
          ...(options?.extraCFlags ?? []),
          ...includeFlags,
          ...defineFlags,
          '-c',
          absSrc,
          '-o',
          outObj,
        ],
        absPkgDir,
      );
      objectFiles.push(outObj);
      return;
    }

    if (lang === 'objc') {
      runCompiler(
        toolchain.clang,
        [
          `--target=${toolchain.target}`,
          `--sysroot=${toolchain.sysroot}`,
          ...DEFAULT_OBJC_FLAGS,
          ...(options?.extraObjCFlags ?? []),
          ...includeFlags,
          ...defineFlags,
          '-c',
          absSrc,
          '-o',
          outObj,
        ],
        absPkgDir,
      );
      objectFiles.push(outObj);
      return;
    }

    if (lang === 'objcxx') {
      runCompiler(
        toolchain.clangxx,
        [
          `--target=${toolchain.target}`,
          `--sysroot=${toolchain.sysroot}`,
          ...DEFAULT_OBJCXX_FLAGS,
          '-include',
          threadsShim,
          ...(options?.extraObjCFlags ?? []),
          ...(options?.extraCppFlags ?? []),
          ...includeFlags,
          ...defineFlags,
          '-c',
          absSrc,
          '-o',
          outObj,
        ],
        absPkgDir,
      );
      objectFiles.push(outObj);
      return;
    }

    if (lang === 'cpp') {
      runCompiler(
        toolchain.clangxx,
        [
          `--target=${toolchain.target}`,
          `--sysroot=${toolchain.sysroot}`,
          ...DEFAULT_CPP_FLAGS,
          '-include',
          threadsShim,
          ...(options?.extraCppFlags ?? []),
          ...includeFlags,
          ...defineFlags,
          '-c',
          absSrc,
          '-o',
          outObj,
        ],
        absPkgDir,
      );
      objectFiles.push(outObj);
      return;
    }

    // Swift source compiled via SwiftWasm
    const swiftc = path.join(path.dirname(toolchain.swift), 'swiftc');
    runCompiler(
      fs.existsSync(swiftc) ? swiftc : 'swiftc',
      [
        '-target',
        toolchain.target,
        '-sdk',
        toolchain.sysroot,
        '-Osize',
        '-parse-as-library',
        '-c',
        absSrc,
        '-o',
        outObj,
      ],
      absPkgDir,
    );
    objectFiles.push(outObj);
  };

  for (const rel of classified.c) compileUnit(rel, 'c');
  for (const rel of classified.cpp) compileUnit(rel, 'cpp');
  for (const rel of classified.objc) compileUnit(rel, 'objc');
  for (const rel of classified.objcxx) compileUnit(rel, 'objcxx');
  for (const rel of classified.swift) compileUnit(rel, 'swift');

  let archivePath: string | null = null;
  if (archiveEnabled && objectFiles.length > 0) {
    runCompiler(toolchain.llvmAr, ['rcs', expectedArchivePath, ...objectFiles], cacheDir);
    archivePath = expectedArchivePath;
  }

  fs.writeFileSync(
    manifestPath,
    JSON.stringify(
      {
        schema: BUILDER_SCHEMA_VERSION,
        packageName: discovered.packageName,
        rnVersion,
        contentHash,
        objectFiles,
        archivePath,
      },
      null,
      2,
    ),
    'utf8',
  );

  const totalObjectBytes = objectFiles.reduce((sum, f) => sum + fs.statSync(f).size, 0);

  return {
    packageName: discovered.packageName,
    packageDir: absPkgDir,
    rnVersion,
    contentHash,
    cacheDir,
    cacheHit: false,
    objectFiles,
    archivePath,
    totalObjectBytes,
    discovered,
    durationMs: Date.now() - startedAt,
  };
}

/* ============================================================================
 * JS-Side Wasm JSI Host Imports (`op_jsi` module for V8 / JavaScriptCore)
 * ============================================================================ */

export interface WasmJsiExports extends WebAssembly.Exports {
  memory: WebAssembly.Memory;
  op_jsi_init: () => number;
  op_jsi_alloc: (size: number) => number;
  op_jsi_free: (ptr: number) => void;
  op_jsi_invoke_host_function: (
    hostFnId: number,
    thisHandle: number,
    argHandlesPtr: number,
    argc: number,
  ) => number;
  op_jsi_host_object_get: (hostObjId: number, namePtr: number, nameLen: number) => number;
  op_jsi_host_object_set: (
    hostObjId: number,
    namePtr: number,
    nameLen: number,
    valHandle: number,
  ) => void;
  op_jsi_release_host_object: (hostObjId: number) => void;
  op_jsi_release_host_function: (hostFnId: number) => void;
  op_jsi_fabric_node_count: () => number;
  op_jsi_fabric_root_commits: () => number;
}

export interface WasmJsiHostBridge {
  /** Import object ready to pass into `WebAssembly.instantiate(bytes, imports)`. */
  imports: {
    op_jsi: Record<string, (...args: number[]) => number | void>;
    env: Record<string, (...args: number[]) => number | void>;
  };
  /** Target global object onto which `nativeFabricUIManager` & `__turboModuleProxy` are installed. */
  globalObject: Record<string, unknown>;
  /** Bind the instantiated Wasm module so HostFunction / HostObject callbacks can invoke exports. */
  bindInstance: (instance: WebAssembly.Instance) => void;
  /** Inspect handle slab usage (for leak detection and diagnostics). */
  getHandleStats: () => { totalSlots: number; freeSlots: number; liveSlots: number };
}

export function createWasmJsiHostImports(options?: {
  globalObject?: Record<string, unknown>;
}): WasmJsiHostBridge {
  const globalObject: Record<string, unknown> = options?.globalObject ?? {};
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();

  // Static reserved handles matching `op_jsi_host.h`
  // 0 = undefined, 1 = null, 2 = false, 3 = true, 4 = globalObject
  const slab: unknown[] = [undefined, null, false, true, globalObject];
  const freeList: number[] = [];

  let exportsRef: WasmJsiExports | null = null;

  const hostObjectFinalizer =
    typeof FinalizationRegistry === 'function'
      ? new FinalizationRegistry<number>((hostObjId) => {
          exportsRef?.op_jsi_release_host_object(hostObjId);
        })
      : null;

  const allocHandle = (val: unknown): number => {
    if (val === undefined) return 0;
    if (val === null) return 1;
    if (val === false) return 2;
    if (val === true) return 3;
    if (val === globalObject) return 4;
    if (freeList.length > 0) {
      const idx = freeList.pop()!;
      slab[idx] = val;
      return idx;
    }
    slab.push(val);
    return slab.length - 1;
  };

  const releaseHandle = (handle: number): void => {
    if (handle < 5 || handle >= slab.length) return;
    slab[handle] = undefined;
    freeList.push(handle);
  };

  const readUtf8 = (ptr: number, len: number): string => {
    if (!exportsRef || len <= 0) return '';
    const view = new Uint8Array(exportsRef.memory.buffer, ptr, len);
    return decoder.decode(view);
  };

  const writeTempUtf8 = (str: string): { ptr: number; len: number } => {
    if (!exportsRef) return { ptr: 0, len: 0 };
    const encoded = encoder.encode(str);
    if (encoded.length === 0) return { ptr: 0, len: 0 };
    const ptr = exportsRef.op_jsi_alloc(encoded.length);
    new Uint8Array(exportsRef.memory.buffer, ptr, encoded.length).set(encoded);
    return { ptr, len: encoded.length };
  };

  const opJsiImports: Record<string, (...args: number[]) => number | void> = {
    global: () => 4,
    release_handle: (h: number) => releaseHandle(h),
    make_undefined: () => 0,
    make_null: () => 1,
    make_bool: (v: number) => (v ? 3 : 2),
    make_number: (v: number) => allocHandle(v),
    make_string: (ptr: number, len: number) => allocHandle(readUtf8(ptr, len)),
    make_object: () => allocHandle({}),
    make_array: (len: number) => allocHandle(new Array(Math.max(0, len))),

    value_kind: (h: number) => {
      const v = slab[h];
      if (v === undefined) return 0;
      if (v === null) return 1;
      const t = typeof v;
      if (t === 'boolean') return 2;
      if (t === 'number') return 3;
      if (t === 'string') return 4;
      if (t === 'function') return 6;
      if (t === 'symbol') return 7;
      if (t === 'bigint') return 8;
      return 5;
    },

    get_bool: (h: number) => (slab[h] ? 1 : 0),
    get_number: (h: number) => Number(slab[h] ?? 0),

    get_string_len: (h: number) => {
      const s = String(slab[h] ?? '');
      return encoder.encode(s).length;
    },

    get_string_utf8: (h: number, bufPtr: number, cap: number) => {
      if (!exportsRef || cap <= 0) return 0;
      const encoded = encoder.encode(String(slab[h] ?? ''));
      const n = Math.min(encoded.length, cap);
      new Uint8Array(exportsRef.memory.buffer, bufPtr, n).set(encoded.subarray(0, n));
      return n;
    },

    get_property: (objHandle: number, namePtr: number, nameLen: number) => {
      const obj = slab[objHandle] as Record<string, unknown> | null | undefined;
      if (obj == null) return 0;
      const key = readUtf8(namePtr, nameLen);
      return allocHandle(obj[key]);
    },

    set_property: (objHandle: number, namePtr: number, nameLen: number, valHandle: number) => {
      const obj = slab[objHandle] as Record<string, unknown> | null | undefined;
      if (obj == null) return;
      const key = readUtf8(namePtr, nameLen);
      obj[key] = slab[valHandle];
    },

    has_property: (objHandle: number, namePtr: number, nameLen: number) => {
      const obj = slab[objHandle] as Record<string, unknown> | null | undefined;
      if (obj == null) return 0;
      const key = readUtf8(namePtr, nameLen);
      return key in Object(obj) ? 1 : 0;
    },

    call: (fnHandle: number, thisHandle: number, argHandlesPtr: number, argc: number) => {
      const fn = slab[fnHandle];
      if (typeof fn !== 'function') return 0;
      const thisVal = slab[thisHandle];
      const args: unknown[] = [];
      if (exportsRef && argc > 0 && argHandlesPtr !== 0) {
        const argView = new Int32Array(exportsRef.memory.buffer, argHandlesPtr, argc);
        for (let i = 0; i < argc; i++) {
          args.push(slab[argView[i]]);
        }
      }
      return allocHandle((fn as (...a: unknown[]) => unknown).apply(thisVal, args));
    },

    create_host_function: (hostFnId: number, namePtr: number, nameLen: number) => {
      const fnName = readUtf8(namePtr, nameLen);
      const wrapper = function (this: unknown, ...jsArgs: unknown[]) {
        if (!exportsRef) return undefined;
        const thisHandle = allocHandle(this);
        const tempHandles: number[] = [thisHandle];
        let argPtr = 0;
        if (jsArgs.length > 0) {
          argPtr = exportsRef.op_jsi_alloc(jsArgs.length * 4);
          const argHandles = jsArgs.map((a) => {
            const h = allocHandle(a);
            tempHandles.push(h);
            return h;
          });
          new Int32Array(exportsRef.memory.buffer, argPtr, argHandles.length).set(argHandles);
        }
        try {
          const retHandle = exportsRef.op_jsi_invoke_host_function(
            hostFnId,
            thisHandle,
            argPtr,
            jsArgs.length,
          );
          const retVal = slab[retHandle];
          releaseHandle(retHandle);
          return retVal;
        } finally {
          if (argPtr !== 0) exportsRef.op_jsi_free(argPtr);
          for (const h of tempHandles) releaseHandle(h);
        }
      };
      if (fnName) {
        Object.defineProperty(wrapper, 'name', { value: fnName, configurable: true });
      }
      return allocHandle(wrapper);
    },

    create_host_object: (hostObjId: number) => {
      const target: Record<string, unknown> = {};
      const proxy = new Proxy(target, {
        get(_t, prop) {
          if (typeof prop !== 'string' || !exportsRef) return undefined;
          const { ptr, len } = writeTempUtf8(prop);
          try {
            const retHandle = exportsRef.op_jsi_host_object_get(hostObjId, ptr, len);
            const val = slab[retHandle];
            releaseHandle(retHandle);
            return val;
          } finally {
            if (ptr !== 0) exportsRef.op_jsi_free(ptr);
          }
        },
        set(_t, prop, value) {
          if (typeof prop !== 'string' || !exportsRef) return false;
          const { ptr, len } = writeTempUtf8(prop);
          const valHandle = allocHandle(value);
          try {
            exportsRef.op_jsi_host_object_set(hostObjId, ptr, len, valHandle);
            return true;
          } finally {
            releaseHandle(valHandle);
            if (ptr !== 0) exportsRef.op_jsi_free(ptr);
          }
        },
      });
      hostObjectFinalizer?.register(proxy, hostObjId);
      return allocHandle(proxy);
    },

    eval_utf8: (codePtr: number, codeLen: number) => {
      const code = readUtf8(codePtr, codeLen);
      const fn = new Function('globalThis', code);
      return allocHandle(fn(globalObject));
    },
  };

  // Fallback stubs for Wasm EH symbols omitted from WASI.sdk's default libc++abi.a
  const envImports: Record<string, (...args: number[]) => number | void> = {
    __cxa_allocate_exception: (size: number) => (exportsRef ? exportsRef.op_jsi_alloc(size) : 0),
    __cxa_free_exception: (ptr: number) => {
      if (exportsRef && ptr !== 0) exportsRef.op_jsi_free(ptr);
    },
    __cxa_throw: () => {
      throw new Error('Uncaught C++ exception in Wasm JSI module');
    },
    __cxa_begin_catch: (ptr: number) => ptr,
    __cxa_end_catch: () => {},
    _Unwind_CallPersonality: () => 0,
  };

  return {
    imports: { op_jsi: opJsiImports, env: envImports },
    globalObject,
    bindInstance: (instance: WebAssembly.Instance) => {
      exportsRef = instance.exports as WasmJsiExports;
    },
    getHandleStats: () => ({
      totalSlots: slab.length,
      freeSlots: freeList.length,
      liveSlots: slab.length - freeList.length,
    }),
  };
}
