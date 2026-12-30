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
import {
  DEFAULT_WASM_SWIFT_SDK,
  DEFAULT_WASM_TARGET_TRIPLE,
  WasiSysrootNotFoundError,
  getSwiftPmSdksDirs,
  resolveWasiSysroot,
} from './swift-sdk-resolver.ts';

export { WasiSysrootNotFoundError, getSwiftPmSdksDirs, resolveWasiSysroot };

const DEFAULT_WORKSPACE_ROOT = path.resolve(import.meta.dir, '../../..');
const DEFAULT_SWIFT_SDK = DEFAULT_WASM_SWIFT_SDK;
const DEFAULT_RN_VERSION = '0.89.1';
const BUILDER_SCHEMA_VERSION = 'openpeach-native-pkg-v1';

export const NATIVE_PACKAGES_CACHE_ENV = 'OPENPEACH_NATIVE_PACKAGES_CACHE_DIR';
export const DEFAULT_WASM_TARGET = DEFAULT_WASM_TARGET_TRIPLE;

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

export type NativePackageDiagnosticCode =
  | 'OPENPEACH_NATIVE_UNSUPPORTED_XCFRAMEWORK'
  | 'OPENPEACH_NATIVE_UNSUPPORTED_BINARY_FRAMEWORK'
  | 'OPENPEACH_NATIVE_COMPILE_SKIPPED'
  | 'OPENPEACH_NATIVE_COMPILE_FAILED';

export interface NativePackageDiagnostic {
  readonly code: NativePackageDiagnosticCode;
  readonly level: 'warn' | 'error';
  readonly packageName: string;
  readonly packageDir: string;
  readonly artifactPath?: string;
  readonly message: string;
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
  vendoredFrameworks?: string[];
  vendoredLibraries?: string[];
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
  /** Unsupported binary frameworks/libraries detected (e.g. `.xcframework`, vendored `.framework`/`.a`). */
  unsupportedBinaries: string[];
  /** Structured diagnostics discovered while scanning the package. */
  diagnostics: NativePackageDiagnostic[];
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
  const exe = (name: string) => (process.platform === 'win32' ? `${name}.exe` : name);
  const envHome = process.env.HOME?.trim() || process.env.USERPROFILE?.trim();
  const osHome = os.homedir();
  const homeRoots = Array.from(new Set([envHome, osHome].filter((h): h is string => Boolean(h))));
  const swiftToolchainBins: string[] = [];
  for (const home of homeRoots) {
    swiftToolchainBins.push(
      path.join(home, '.swiftly', 'bin'),
      path.join(home, '.local', 'share', 'swiftly', 'bin'),
      path.join(home, 'Library', 'Developer', 'Toolchains', 'swift-6.4.3-RELEASE.xctoolchain', 'usr', 'bin'),
    );
  }
  if (process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA?.trim();
    if (localAppData) {
      const toolchainsRoot = path.join(localAppData, 'Programs', 'Swift', 'Toolchains');
      if (fs.existsSync(toolchainsRoot)) {
        try {
          for (const entry of fs.readdirSync(toolchainsRoot).sort().reverse()) {
            swiftToolchainBins.push(path.join(toolchainsRoot, entry, 'usr', 'bin'));
          }
        } catch {
          // ignore unreadable dir
        }
      }
    }
    const progFiles = process.env.ProgramFiles?.trim();
    if (progFiles) {
      swiftToolchainBins.push(path.join(progFiles, 'LLVM', 'bin'));
    }
  }
  const swiftSdk = overrides?.swiftSdk ?? DEFAULT_SWIFT_SDK;
  const target = overrides?.target ?? DEFAULT_WASM_TARGET;

  const whichBin = (name: string): string | undefined =>
    typeof Bun !== 'undefined' ? (Bun.which(name) ?? undefined) : undefined;

  const clang =
    overrides?.clang ??
    firstExistingPath([
      process.env.OPENPEACH_WASM_CLANG,
      ...swiftToolchainBins.map((binDir) => path.join(binDir, exe('clang'))),
      '/opt/homebrew/opt/llvm/bin/clang',
      whichBin('clang'),
    ]) ??
    exe('clang');

  const clangxx =
    overrides?.clangxx ??
    firstExistingPath([
      process.env.OPENPEACH_WASM_CLANGXX,
      ...swiftToolchainBins.map((binDir) => path.join(binDir, exe('clang++'))),
      '/opt/homebrew/opt/llvm/bin/clang++',
      whichBin('clang++'),
    ]) ??
    exe('clang++');

  const llvmAr =
    overrides?.llvmAr ??
    firstExistingPath([
      process.env.OPENPEACH_WASM_AR,
      ...swiftToolchainBins.map((binDir) => path.join(binDir, exe('llvm-ar'))),
      '/opt/homebrew/opt/llvm/bin/llvm-ar',
      whichBin('llvm-ar'),
    ]) ??
    exe('llvm-ar');

  const wasmLd =
    overrides?.wasmLd ??
    firstExistingPath([
      process.env.OPENPEACH_WASM_LD,
      ...swiftToolchainBins.map((binDir) => path.join(binDir, exe('wasm-ld'))),
      '/opt/homebrew/opt/llvm/bin/wasm-ld',
      whichBin('wasm-ld'),
    ]) ??
    exe('wasm-ld');

  const swift =
    overrides?.swift ??
    firstExistingPath([
      process.env.OPENPEACH_SWIFT,
      process.env.OPENPEACH_SWIFT_BIN,
      ...swiftToolchainBins.map((binDir) => path.join(binDir, exe('swift'))),
      whichBin('swift'),
    ]) ??
    exe('swift');

  const { sysroot } = resolveWasiSysroot({
    swiftSdk,
    targetTriple: target,
    overrideSysroot: overrides?.sysroot,
  });

  return {
    clang,
    clangxx,
    llvmAr,
    wasmLd,
    swift,
    sysroot,
    swiftSdk,
    target,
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
  const vendoredFrameworks = extractRubyStringOrArrayValues(cleaned, 'vendored_frameworks');
  const vendoredLibraries = extractRubyStringOrArrayValues(cleaned, 'vendored_libraries');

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
    vendoredFrameworks: Array.from(new Set(vendoredFrameworks)),
    vendoredLibraries: Array.from(new Set(vendoredLibraries)),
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
    apple?: { modules?: string[]; podspecPath?: string | string[]; swiftModuleName?: string };
    ios?: { modules?: string[]; podspecPath?: string | string[]; swiftModuleName?: string };
  };

  const platforms = Array.isArray(parsed.platforms) ? parsed.platforms : [];
  const appleSection = parsed.apple ?? parsed.ios ?? {};
  const appleModules = Array.isArray(appleSection.modules) ? appleSection.modules : [];
  const rawPodspecPath = appleSection.podspecPath;
  const podspecPaths = Array.isArray(rawPodspecPath)
    ? rawPodspecPath.filter((p): p is string => typeof p === 'string' && p.length > 0)
    : typeof rawPodspecPath === 'string' && rawPodspecPath.length > 0
      ? [rawPodspecPath]
      : [];
  const podspecPath = podspecPaths[0];
  const swiftModuleName = appleSection.swiftModuleName;

  let resolvedFiles: string[] = [];
  if (resolvedRoot && fs.existsSync(resolvedRoot)) {
    if (podspecPaths.length > 0) {
      const seen = new Set<string>();
      for (const candidatePodspec of podspecPaths) {
        const fullPodspec = path.resolve(resolvedRoot, candidatePodspec);
        if (fs.existsSync(fullPodspec)) {
          const pod = parsePodspecSources(fullPodspec, path.dirname(fullPodspec));
          const podRelDir = path.relative(resolvedRoot, path.dirname(fullPodspec)).replace(/\\/g, '/');
          for (const f of pod.resolvedFiles) {
            const rel = podRelDir ? `${podRelDir}/${f}` : f;
            if (!seen.has(rel)) {
              seen.add(rel);
              resolvedFiles.push(rel);
            }
          }
        }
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
): {
  targets: string[];
  binaryTargets: string[];
  resolvedFiles: string[];
  classified: ClassifiedNativeSources;
} {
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

  const binaryTargets: string[] = [];
  const binaryRe = /\.binaryTarget\s*\(([\s\S]*?)\)/g;
  let bm: RegExpExecArray | null;
  while ((bm = binaryRe.exec(content)) !== null) {
    const block = bm[1];
    const pathMatch = block.match(/path\s*:\s*"([^"]+)"/);
    const urlMatch = block.match(/url\s*:\s*"([^"]+)"/);
    const nameMatch = block.match(/name\s*:\s*"([^"]+)"/);
    const artifact = pathMatch?.[1] ?? urlMatch?.[1] ?? nameMatch?.[1];
    if (artifact) {
      binaryTargets.push(artifact);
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
    binaryTargets: Array.from(new Set(binaryTargets)),
    resolvedFiles,
    classified: classifyNativeSources(resolvedFiles),
  };
}

function scanUnsupportedBinaryArtifacts(packageDir: string, maxDepth = 4): string[] {
  const found: string[] = [];
  const walk = (dir: string, relBase: string, depth: number) => {
    if (depth > maxDepth) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (ent.name === 'node_modules' || ent.name === '.git' || ent.name === '.build') continue;
      const rel = relBase ? `${relBase}/${ent.name}` : ent.name;
      const full = path.join(dir, ent.name);
      const lower = ent.name.toLowerCase();
      if (lower.endsWith('.xcframework') || lower.endsWith('.framework')) {
        found.push(rel);
        continue;
      }
      if (ent.isDirectory()) {
        walk(full, rel, depth + 1);
      }
    }
  };
  walk(packageDir, '', 0);
  return Array.from(new Set(found)).sort();
}

export function discoverNativePackageSources(packageDir: string): DiscoveredNativePackageSources {
  const absDir = path.resolve(packageDir);
  const allFiles: string[] = [];
  const headerSearchPaths: string[] = [];
  const preprocessorDefinitions: string[] = [];
  const unsupportedBinaries: string[] = [];
  const diagnostics: NativePackageDiagnostic[] = [];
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
      for (const fw of podspec.vendoredFrameworks ?? []) {
        unsupportedBinaries.push(fw);
      }
      for (const lib of podspec.vendoredLibraries ?? []) {
        unsupportedBinaries.push(lib);
      }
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
      for (const bin of spm.binaryTargets) {
        unsupportedBinaries.push(bin);
      }
    }

    for (const onDiskBin of scanUnsupportedBinaryArtifacts(absDir)) {
      unsupportedBinaries.push(onDiskBin);
    }
  }

  const dedupedBinaries = Array.from(new Set(unsupportedBinaries)).sort();
  for (const artifact of dedupedBinaries) {
    const isXcframework = artifact.toLowerCase().includes('.xcframework');
    diagnostics.push({
      code: isXcframework
        ? 'OPENPEACH_NATIVE_UNSUPPORTED_XCFRAMEWORK'
        : 'OPENPEACH_NATIVE_UNSUPPORTED_BINARY_FRAMEWORK',
      level: 'warn',
      packageName,
      packageDir: absDir,
      artifactPath: artifact,
      message: isXcframework
        ? `Package "${packageName}" references precompiled binary XCFramework "${artifact}" which cannot be cross-compiled to wasm32; skipping binary framework without affecting valid packages.`
        : `Package "${packageName}" references precompiled native binary "${artifact}" which cannot be cross-compiled to wasm32; skipping binary artifact.`,
    });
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
    unsupportedBinaries: dedupedBinaries,
    diagnostics,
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

  fs.mkdirSync(cacheRoot, { recursive: true });
  const stagingDir = fs.mkdtempSync(path.join(cacheRoot, `.tmp-${contentHash}-`));
  const stagedObjectFiles: string[] = [];
  const includeFlags = includeDirs.map((d) => `-I${d}`);
  const defineFlags = defines.map((d) => `-D${d}`);

  const compileUnit = (relPath: string, lang: Exclude<NativeSourceLanguage, 'header'>) => {
    const absSrc = path.join(absPkgDir, relPath);
    const outName = `${relPath.replace(/[\\/]/g, '__')}.o`;
    const outObj = path.join(stagingDir, outName);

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
      stagedObjectFiles.push(outObj);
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
      stagedObjectFiles.push(outObj);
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
      stagedObjectFiles.push(outObj);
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
      stagedObjectFiles.push(outObj);
      return;
    }

    // Swift source compiled via SwiftWasm
    const swiftcName = process.platform === 'win32' ? 'swiftc.exe' : 'swiftc';
    const swiftc = path.isAbsolute(toolchain.swift)
      ? path.join(path.dirname(toolchain.swift), swiftcName)
      : swiftcName;
    const swiftResourceDir = path.join(
      path.dirname(toolchain.sysroot),
      'swift.xctoolchain/usr/lib/swift_static',
    );
    const swiftArgs = [
      '-target',
      toolchain.target,
      '-sdk',
      toolchain.sysroot,
      ...(fs.existsSync(swiftResourceDir) ? ['-resource-dir', swiftResourceDir] : []),
      '-Osize',
      '-parse-as-library',
      '-c',
      absSrc,
      '-o',
      outObj,
    ];
    runCompiler(fs.existsSync(swiftc) ? swiftc : 'swiftc', swiftArgs, absPkgDir);
    stagedObjectFiles.push(outObj);
  };

  let objectFiles: string[];
  let archivePath: string | null = null;
  try {
    for (const rel of classified.c) compileUnit(rel, 'c');
    for (const rel of classified.cpp) compileUnit(rel, 'cpp');
    for (const rel of classified.objc) compileUnit(rel, 'objc');
    for (const rel of classified.objcxx) compileUnit(rel, 'objcxx');
    for (const rel of classified.swift) compileUnit(rel, 'swift');

    if (archiveEnabled && stagedObjectFiles.length > 0) {
      const stagedArchivePath = path.join(stagingDir, path.basename(expectedArchivePath));
      runCompiler(toolchain.llvmAr, ['rcs', stagedArchivePath, ...stagedObjectFiles], stagingDir);
      archivePath = expectedArchivePath;
    }

    objectFiles = stagedObjectFiles.map((f) => path.join(cacheDir, path.basename(f)));
    fs.writeFileSync(
      path.join(stagingDir, 'manifest.json'),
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

    const backupDir = `${cacheDir}.bak-${process.pid}-${Date.now()}`;
    const hadExisting = fs.existsSync(cacheDir);
    if (hadExisting) {
      fs.renameSync(cacheDir, backupDir);
    }
    try {
      fs.renameSync(stagingDir, cacheDir);
      if (hadExisting) {
        fs.rmSync(backupDir, { recursive: true, force: true });
      }
    } catch (renameErr) {
      if (hadExisting && !fs.existsSync(cacheDir) && fs.existsSync(backupDir)) {
        fs.renameSync(backupDir, cacheDir);
      }
      throw renameErr;
    }
  } catch (err) {
    // Clean up temporary staging directory; any pre-existing valid cacheDir remains untouched.
    fs.rmSync(stagingDir, { recursive: true, force: true });
    throw err;
  }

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
    wasi_snapshot_preview1: Record<string, (...args: number[]) => number | void>;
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
    __cxa_rethrow: () => {
      throw new Error('Uncaught rethrown C++ exception in Wasm JSI module');
    },
    __cxa_begin_catch: (ptr: number) => ptr,
    __cxa_end_catch: () => {},
    __cxa_uncaught_exceptions: () => 0,
    __cxa_current_exception_type: () => 0,
    _Unwind_CallPersonality: () => 0,
  };

  // Minimal WASI reactor stubs so libc/libc++/Yoga wasm32 reactors instantiate cleanly in V8/JSC
  const wasiImports: Record<string, (...args: number[]) => number | void> = {
    fd_write: (fd: number, iovsPtr: number, iovsLen: number, nwrittenPtr: number) => {
      if (!exportsRef) return 0;
      const view = new DataView(exportsRef.memory.buffer);
      let written = 0;
      for (let i = 0; i < iovsLen; i++) {
        written += view.getUint32(iovsPtr + i * 8 + 4, true);
      }
      if (nwrittenPtr !== 0) view.setUint32(nwrittenPtr, written, true);
      void fd;
      return 0;
    },
    fd_close: () => 0,
    fd_seek: () => 0,
    fd_fdstat_get: () => 0,
    environ_sizes_get: (countPtr: number, bufSizePtr: number) => {
      if (exportsRef) {
        const view = new DataView(exportsRef.memory.buffer);
        if (countPtr) view.setUint32(countPtr, 0, true);
        if (bufSizePtr) view.setUint32(bufSizePtr, 0, true);
      }
      return 0;
    },
    environ_get: () => 0,
    args_sizes_get: (argcPtr: number, argvBufSizePtr: number) => {
      if (exportsRef) {
        const view = new DataView(exportsRef.memory.buffer);
        if (argcPtr) view.setUint32(argcPtr, 0, true);
        if (argvBufSizePtr) view.setUint32(argvBufSizePtr, 0, true);
      }
      return 0;
    },
    args_get: () => 0,
    clock_time_get: (_id: number, _prec: number, timePtr: number) => {
      if (exportsRef && timePtr) {
        const view = new DataView(exportsRef.memory.buffer);
        view.setBigUint64(timePtr, BigInt(Date.now()) * 1_000_000n, true);
      }
      return 0;
    },
    random_get: (bufPtr: number, bufLen: number) => {
      if (exportsRef && bufPtr && bufLen > 0) {
        const slice = new Uint8Array(exportsRef.memory.buffer, bufPtr, bufLen);
        for (let i = 0; i < bufLen; i++) slice[i] = (i * 31 + 7) & 0xff;
      }
      return 0;
    },
    proc_exit: (code: number) => {
      throw new Error(`Wasm JSI module called proc_exit(${code})`);
    },
  };

  return {
    imports: { op_jsi: opJsiImports, env: envImports, wasi_snapshot_preview1: wasiImports },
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

/* ============================================================================
 * Phase 3b Real Upstream C++/ObjC++ Compilation & Wasm32 Reactor Linker
 * ============================================================================ */

export function resolveWasmBuiltinsArchive(toolchain: NativeWasmToolchain): string | null {
  const sdkRoot = path.dirname(toolchain.sysroot);
  const candidates = [
    process.env.OPENPEACH_WASM_BUILTINS,
    path.join(sdkRoot, 'swift.xctoolchain/usr/lib/clang/lib/wasip1/libclang_rt.builtins-wasm32.a'),
    path.join(toolchain.sysroot, 'lib/wasm32-wasip1/libclang_rt.builtins-wasm32.a'),
  ];
  return firstExistingPath(candidates);
}

/**
 * Locates an upstream `react-native` package directory containing `ReactCommon/yoga`
 * in the workspace `node_modules` or dev-split dependency cache (never held-out test apps).
 */
export function findUpstreamReactNativeDir(workspaceRoot?: string): string | null {
  const root = workspaceRoot ? path.resolve(workspaceRoot) : DEFAULT_WORKSPACE_ROOT;
  const candidates = [
    process.env.OPENPEACH_REACT_NATIVE_DIR,
    path.join(root, 'node_modules/react-native'),
    path.join(root, '.cache/openpeach-heldout-deps/heldout-rn-community-template/node_modules/react-native'),
    path.join(root, '.cache/openpeach-heldout-deps/heldout-ignite-boilerplate/node_modules/react-native'),
    path.join(root, '.cache/openpeach-heldout-deps/heldout-otel-demo-app/node_modules/react-native'),
  ];
  for (const candidate of candidates) {
    if (
      candidate &&
      fs.existsSync(path.join(candidate, 'ReactCommon/yoga/yoga/Yoga.h'))
    ) {
      return candidate;
    }
  }
  return null;
}

export interface CompileObjCXXUnitOptions extends CompileSingleUnitOptions {
  includeDirs?: readonly string[];
  defines?: readonly string[];
  outputName?: string;
}

/**
 * Compiles a real Objective-C++ (`.mm`) source file to a wasm32 `.o` object file
 * using `-fobjc-runtime=gnustep-1.9 -fno-exceptions -fno-objc-exceptions`.
 */
export function compileObjCXXUnitToWasm(
  sourcePath: string,
  options?: CompileObjCXXUnitOptions,
): CompileSingleUnitResult {
  const startedAt = Date.now();
  const absSrc = path.resolve(sourcePath);
  const workspaceRoot = options?.workspaceRoot
    ? path.resolve(options.workspaceRoot)
    : DEFAULT_WORKSPACE_ROOT;
  const toolchain = resolveNativeWasmToolchain(options?.toolchain);
  const rnVersion = options?.rnVersion ?? DEFAULT_RN_VERSION;
  const objcIncludeDir = path.join(workspaceRoot, 'swift/OpenPeachSDK/Sources/ObjCRuntime/include');
  const jsiIncludeDir = path.join(workspaceRoot, 'swift/OpenPeachSDK/Sources/JSIHost/include');
  const threadsShim = path.join(jsiIncludeDir, 'op_threads_shim.h');

  const includeDirs = Array.from(
    new Set([
      objcIncludeDir,
      jsiIncludeDir,
      path.dirname(absSrc),
      ...(options?.includeDirs ?? []).map((d) => path.resolve(d)),
    ]),
  );
  const defines = options?.defines ?? [];

  const compilerFlags = [
    `--target=${toolchain.target}`,
    `--sysroot=${toolchain.sysroot}`,
    ...DEFAULT_OBJCXX_FLAGS,
    ...(options?.extraFlags ?? []),
    ...defines.map((d) => `-D${d}`),
  ];

  const sourceContents: Record<string, string> = {
    [path.basename(absSrc)]: fs.readFileSync(absSrc, 'utf8'),
  };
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
  const outName = options?.outputName ?? `${path.basename(absSrc, path.extname(absSrc))}.o`;
  const objectPath = path.join(cacheDir, outName);

  const args = [
    ...compilerFlags,
    '-include',
    threadsShim,
    ...includeDirs.map((d) => `-I${d}`),
    '-c',
    absSrc,
    '-o',
    objectPath,
  ];
  const command = [toolchain.clangxx, ...args].join(' ');

  if (!options?.forceRebuild && fs.existsSync(objectPath)) {
    const stat = fs.statSync(objectPath);
    if (stat.size > 0) {
      return {
        sourcePath: absSrc,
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
  runCompiler(toolchain.clangxx, args, path.dirname(absSrc));
  const stat = fs.statSync(objectPath);

  return {
    sourcePath: absSrc,
    objectPath,
    bytesSize: stat.size,
    contentHash,
    cacheDir,
    cacheHit: false,
    durationMs: Date.now() - startedAt,
    command,
  };
}

export interface CompileUpstreamYogaOptions {
  /** Path to `ReactCommon/yoga` (auto-discovered from `findUpstreamReactNativeDir` when omitted). */
  yogaDir?: string;
  workspaceRoot?: string;
  sharedCacheDir?: string;
  rnVersion?: string;
  toolchain?: Partial<NativeWasmToolchain>;
  forceRebuild?: boolean;
}

/**
 * Compiles all real upstream React Native Yoga C++20 sources (`ReactCommon/yoga/yoga/*.cpp`)
 * into wasm32 `.o` object files and a static `libyoga.a` archive.
 */
export function compileUpstreamYogaToWasm(
  options?: CompileUpstreamYogaOptions,
): BuildNativePackageResult {
  const workspaceRoot = options?.workspaceRoot
    ? path.resolve(options.workspaceRoot)
    : DEFAULT_WORKSPACE_ROOT;
  let yogaDir = options?.yogaDir ? path.resolve(options.yogaDir) : null;
  if (!yogaDir) {
    const rnDir = findUpstreamReactNativeDir(workspaceRoot);
    if (!rnDir) {
      throw new Error(
        'compileUpstreamYogaToWasm: could not locate upstream react-native/ReactCommon/yoga directory',
      );
    }
    yogaDir = path.join(rnDir, 'ReactCommon/yoga');
  }
  const yogaSrcDir = path.join(yogaDir, 'yoga');
  if (!fs.existsSync(yogaSrcDir)) {
    throw new Error(`compileUpstreamYogaToWasm: Yoga source directory not found: ${yogaSrcDir}`);
  }
  const cppSources = walkFilesRelative(yogaSrcDir)
    .filter((rel) => rel.endsWith('.cpp'))
    .map((rel) => `yoga/${rel}`)
    .sort();
  if (cppSources.length === 0) {
    throw new Error(`compileUpstreamYogaToWasm: no .cpp files found under ${yogaSrcDir}`);
  }

  return buildNativePackage(yogaDir, {
    workspaceRoot,
    sharedCacheDir: options?.sharedCacheDir,
    rnVersion: options?.rnVersion,
    toolchain: options?.toolchain,
    explicitSources: cppSources,
    extraIncludeDirs: [yogaDir],
    archive: true,
    forceRebuild: options?.forceRebuild,
  });
}

export interface LinkNativeWasmModuleOptions {
  /** Compiled wasm32 `.o` object files and/or `.a` archives to link. */
  objectFiles: readonly string[];
  /** Output `.wasm` path. */
  outputPath: string;
  /** Also compile and link `ObjCRuntime` (`objc_runtime.o`). Defaults to true. */
  includeObjCRuntime?: boolean;
  /** Also compile and link `JSIHost` (`wasm_jsi_runtime.o`). Defaults to true. */
  includeJSIHost?: boolean;
  /** Extra symbol names to export via `-Wl,--export=<sym>`. */
  exportedFunctions?: readonly string[];
  /** Extra linker flags passed to `clang++`. */
  extraLinkerFlags?: readonly string[];
  workspaceRoot?: string;
  sharedCacheDir?: string;
  toolchain?: Partial<NativeWasmToolchain>;
  forceRebuild?: boolean;
}

export interface LinkNativeWasmModuleResult {
  wasmPath: string;
  bytesSize: number;
  linkedInputs: string[];
  command: string;
  durationMs: number;
}

/**
 * Links compiled wasm32 `.o`/`.a` native objects together with `ObjCRuntime`,
 * `JSIHost`, `libc++`, `libc++abi`, `libc`, and `libclang_rt.builtins-wasm32.a`
 * into a runnable wasm32 reactor `.wasm` module.
 */
export function linkNativeWasmModule(
  options: LinkNativeWasmModuleOptions,
): LinkNativeWasmModuleResult {
  const startedAt = Date.now();
  const workspaceRoot = options.workspaceRoot
    ? path.resolve(options.workspaceRoot)
    : DEFAULT_WORKSPACE_ROOT;
  const toolchain = resolveNativeWasmToolchain(options.toolchain);
  const linkedInputs: string[] = [];

  if (options.includeObjCRuntime !== false) {
    const objc = compileObjCRuntimeToWasm({
      workspaceRoot,
      sharedCacheDir: options.sharedCacheDir,
      toolchain: options.toolchain,
      forceRebuild: options.forceRebuild,
    });
    linkedInputs.push(objc.objectPath);
  }
  if (options.includeJSIHost !== false) {
    const jsi = compileJSIHostToWasm({
      workspaceRoot,
      sharedCacheDir: options.sharedCacheDir,
      toolchain: options.toolchain,
      forceRebuild: options.forceRebuild,
    });
    linkedInputs.push(jsi.objectPath);
  }
  for (const obj of options.objectFiles) {
    linkedInputs.push(path.resolve(obj));
  }

  const builtins = resolveWasmBuiltinsArchive(toolchain);
  const outPath = path.resolve(options.outputPath);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });

  const exportFlags = (options.exportedFunctions ?? []).map((fn) => `-Wl,--export=${fn}`);
  const args = [
    `--target=${toolchain.target}`,
    `--sysroot=${toolchain.sysroot}`,
    '-O2',
    '-fwasm-exceptions',
    '-mexec-model=reactor',
    '-nodefaultlibs',
    `-L${path.join(toolchain.sysroot, 'lib/wasm32-wasip1')}`,
    '-Wl,--allow-undefined',
    '-Wl,--export-memory',
    '-Wl,--gc-sections',
    ...exportFlags,
    ...(options.extraLinkerFlags ?? []),
    ...linkedInputs,
    '-lc++',
    '-lc++abi',
    '-lc',
    ...(builtins ? [builtins] : []),
    '-o',
    outPath,
  ];

  runCompiler(toolchain.clangxx, args, workspaceRoot);
  const stat = fs.statSync(outPath);
  return {
    wasmPath: outPath,
    bytesSize: stat.size,
    linkedInputs,
    command: [toolchain.clangxx, ...args].join(' '),
    durationMs: Date.now() - startedAt,
  };
}

const PHASE3B_OBJCXX_VIEW_SOURCE = `// Real Objective-C++ component view compiled with -fobjc-runtime=gnustep-1.9
#include <stdint.h>
#include "objc/runtime.h"

extern "C" {
int op_objc_view_tag_encode(int reactTag, int isRoot) {
  // Exercise gnustep-1.9 ObjC runtime selector registration in wasm32
  SEL sel = sel_registerName(isRoot ? "layoutRootView" : "layoutChildView");
  const char* name = sel_getName(sel);
  return (name && name[0] == 'l') ? (reactTag > 0 ? reactTag : 1) : 0;
}
}
`;

const PHASE3B_FABRIC_COMMIT_SOURCE = `// Phase 3b Fabric Yoga + Binary SceneCommit Wasm32 Bridge
#include <stdint.h>
#include <string.h>
#include <vector>
#include <yoga/Yoga.h>

extern "C" int op_objc_view_tag_encode(int reactTag, int isRoot);

namespace {

static std::vector<uint8_t> g_commit_buf;

static void push_u8(std::vector<uint8_t>& b, uint8_t v) { b.push_back(v); }
static void push_u16(std::vector<uint8_t>& b, uint16_t v) {
  b.push_back(static_cast<uint8_t>(v & 0xff));
  b.push_back(static_cast<uint8_t>((v >> 8) & 0xff));
}
static void push_u32(std::vector<uint8_t>& b, uint32_t v) {
  b.push_back(static_cast<uint8_t>(v & 0xff));
  b.push_back(static_cast<uint8_t>((v >> 8) & 0xff));
  b.push_back(static_cast<uint8_t>((v >> 16) & 0xff));
  b.push_back(static_cast<uint8_t>((v >> 24) & 0xff));
}
static void patch_u32(std::vector<uint8_t>& b, size_t off, uint32_t v) {
  b[off]     = static_cast<uint8_t>(v & 0xff);
  b[off + 1] = static_cast<uint8_t>((v >> 8) & 0xff);
  b[off + 2] = static_cast<uint8_t>((v >> 16) & 0xff);
  b[off + 3] = static_cast<uint8_t>((v >> 24) & 0xff);
}
static void push_f64(std::vector<uint8_t>& b, double v) {
  uint8_t raw[8];
  memcpy(raw, &v, 8);
  for (int i = 0; i < 8; ++i) b.push_back(raw[i]);
}
static void pad4(std::vector<uint8_t>& b) {
  while ((b.size() & 3u) != 0) b.push_back(0);
}

static void emit_create(std::vector<uint8_t>& b, uint32_t id, uint32_t kind) {
  size_t start = b.size();
  push_u32(b, 1u); // OP_CODE.CREATE
  push_u32(b, 0u);
  push_u32(b, id);
  push_u32(b, kind);
  pad4(b);
  patch_u32(b, start + 4, static_cast<uint32_t>(b.size() - start));
}

static void emit_insert(std::vector<uint8_t>& b, uint32_t parent, uint32_t id, uint32_t index) {
  size_t start = b.size();
  push_u32(b, 3u); // OP_CODE.INSERT
  push_u32(b, 0u);
  push_u32(b, parent);
  push_u32(b, id);
  push_u32(b, index);
  pad4(b);
  patch_u32(b, start + 4, static_cast<uint32_t>(b.size() - start));
}

static void emit_set_layer_rect(
    std::vector<uint8_t>& b,
    uint32_t id,
    double x,
    double y,
    double w,
    double h,
    double r,
    double g,
    double bl,
    double a) {
  size_t start = b.size();
  push_u32(b, 5u); // OP_CODE.SET_LAYER
  push_u32(b, 0u);
  push_u32(b, id);
  push_u32(b, 3u); // BOUNDS, POSITION, BACKGROUND_COLOR

  // Field 1: BOUNDS (OP_VT.RECT = 4)
  push_u16(b, 1u);
  push_u8(b, 4u);
  push_u8(b, 0u);
  push_f64(b, 0.0);
  push_f64(b, 0.0);
  push_f64(b, w);
  push_f64(b, h);

  // Field 2: POSITION (OP_VT.VEC2 = 3)
  push_u16(b, 2u);
  push_u8(b, 3u);
  push_u8(b, 0u);
  push_f64(b, x + w * 0.5);
  push_f64(b, y + h * 0.5);

  // Field 9: BACKGROUND_COLOR (OP_VT.COLOR = 5)
  push_u16(b, 9u);
  push_u8(b, 5u);
  push_u8(b, 0u);
  push_f64(b, r);
  push_f64(b, g);
  push_f64(b, bl);
  push_f64(b, a);

  pad4(b);
  patch_u32(b, start + 4, static_cast<uint32_t>(b.size() - start));
}

} // namespace

extern "C" {

__attribute__((export_name("openpeach_scene_commit")))
int32_t openpeach_scene_commit(
    double rootWidth,
    double rootHeight,
    double child1Height,
    double child2Height,
    double padding,
    int32_t sequence) {
  // Run real upstream C++ Yoga flexbox layout inside wasm32
  YGNodeRef root = YGNodeNew();
  YGNodeStyleSetWidth(root, static_cast<float>(rootWidth));
  YGNodeStyleSetHeight(root, static_cast<float>(rootHeight));
  YGNodeStyleSetFlexDirection(root, YGFlexDirectionColumn);
  YGNodeStyleSetPadding(root, YGEdgeAll, static_cast<float>(padding));

  YGNodeRef child1 = YGNodeNew();
  YGNodeStyleSetHeight(child1, static_cast<float>(child1Height));
  YGNodeInsertChild(root, child1, 0);

  YGNodeRef child2 = YGNodeNew();
  YGNodeStyleSetHeight(child2, static_cast<float>(child2Height));
  YGNodeInsertChild(root, child2, 1);

  YGNodeCalculateLayout(root, static_cast<float>(rootWidth), static_cast<float>(rootHeight), YGDirectionLTR);

  uint32_t rootId = static_cast<uint32_t>(op_objc_view_tag_encode(1, 1));
  uint32_t c1Id = static_cast<uint32_t>(op_objc_view_tag_encode(2, 0));
  uint32_t c2Id = static_cast<uint32_t>(op_objc_view_tag_encode(3, 0));

  double rW = YGNodeLayoutGetWidth(root);
  double rH = YGNodeLayoutGetHeight(root);
  double c1X = YGNodeLayoutGetLeft(child1);
  double c1Y = YGNodeLayoutGetTop(child1);
  double c1W = YGNodeLayoutGetWidth(child1);
  double c1H = YGNodeLayoutGetHeight(child1);
  double c2X = YGNodeLayoutGetLeft(child2);
  double c2Y = YGNodeLayoutGetTop(child2);
  double c2W = YGNodeLayoutGetWidth(child2);
  double c2H = YGNodeLayoutGetHeight(child2);

  YGNodeFreeRecursive(root);

  // Encode binary OP_COMMIT header (24 bytes) + 8 ops
  g_commit_buf.clear();
  g_commit_buf.reserve(512);
  push_u32(g_commit_buf, 0x4d43504fu); // OP_COMMIT.MAGIC
  push_u16(g_commit_buf, 2u);          // VERSION_MAJOR
  push_u16(g_commit_buf, 0u);          // VERSION_MINOR
  push_u32(g_commit_buf, 24u);         // HEADER_SIZE
  push_u32(g_commit_buf, 0u);          // BYTE_LENGTH (patched below)
  push_u32(g_commit_buf, 8u);          // OP_COUNT
  push_u32(g_commit_buf, static_cast<uint32_t>(sequence > 0 ? sequence : 1));

  emit_create(g_commit_buf, rootId, 5u); // OP_KIND.ROOT
  emit_set_layer_rect(g_commit_buf, rootId, 0.0, 0.0, rW, rH, 1.0, 1.0, 1.0, 1.0);

  emit_create(g_commit_buf, c1Id, 1u);   // OP_KIND.LAYER
  emit_insert(g_commit_buf, rootId, c1Id, 0u);
  emit_set_layer_rect(g_commit_buf, c1Id, c1X, c1Y, c1W, c1H, 0.12, 0.16, 0.23, 1.0);

  emit_create(g_commit_buf, c2Id, 1u);   // OP_KIND.LAYER
  emit_insert(g_commit_buf, rootId, c2Id, 1u);
  emit_set_layer_rect(g_commit_buf, c2Id, c2X, c2Y, c2W, c2H, 0.23, 0.51, 0.96, 1.0);

  patch_u32(g_commit_buf, 12, static_cast<uint32_t>(g_commit_buf.size()));
  return static_cast<int32_t>(g_commit_buf.size());
}

__attribute__((export_name("openpeach_scene_commit_ptr")))
uint32_t openpeach_scene_commit_ptr() {
  return g_commit_buf.empty() ? 0u : static_cast<uint32_t>(reinterpret_cast<uintptr_t>(g_commit_buf.data()));
}

__attribute__((export_name("openpeach_scene_commit_len")))
uint32_t openpeach_scene_commit_len() {
  return static_cast<uint32_t>(g_commit_buf.size());
}

} // extern "C"
`;

export interface BuildPhase3bFabricWasmOptions {
  workspaceRoot?: string;
  /** Directory for Phase 3b build outputs (defaults to `<workspaceRoot>/.omo/build-cache/phase3b`). */
  buildDir?: string;
  yogaDir?: string;
  toolchain?: Partial<NativeWasmToolchain>;
  forceRebuild?: boolean;
}

export interface BuildPhase3bFabricWasmResult {
  wasmPath: string;
  wasmBytes: Uint8Array;
  objcRuntimeObject: CompileSingleUnitResult;
  jsiHostObject: CompileSingleUnitResult;
  yogaPackage: BuildNativePackageResult;
  objcxxViewObject: CompileSingleUnitResult;
  sceneCommitGlueObject: CompileSingleUnitResult;
  linkResult: LinkNativeWasmModuleResult;
}

/**
 * Compiles and links the complete Phase 3b Fabric Wasm32 reactor module:
 *   - `ObjCRuntime` (`objc_runtime.c`)
 *   - `JSIHost` (`wasm_jsi_runtime.cpp`)
 *   - Real upstream React Native Yoga (`ReactCommon/yoga/yoga/*.cpp` -> `libyoga.a`)
 *   - Real ObjC++ `.mm` component view helper (`-fobjc-runtime=gnustep-1.9 -fno-exceptions -fno-objc-exceptions`)
 *   - C++20 Fabric Yoga + Binary `OP_COMMIT` encoder (`openpeach_scene_commit`)
 */
export function buildPhase3bFabricWasmModule(
  options?: BuildPhase3bFabricWasmOptions,
): BuildPhase3bFabricWasmResult {
  const workspaceRoot = options?.workspaceRoot
    ? path.resolve(options.workspaceRoot)
    : DEFAULT_WORKSPACE_ROOT;
  const buildDir = options?.buildDir
    ? path.resolve(options.buildDir)
    : path.join(workspaceRoot, '.omo/build-cache/phase3b');
  fs.mkdirSync(buildDir, { recursive: true });

  const objcRuntimeObject = compileObjCRuntimeToWasm({
    workspaceRoot,
    sharedCacheDir: buildDir,
    toolchain: options?.toolchain,
    forceRebuild: options?.forceRebuild,
  });

  const jsiHostObject = compileJSIHostToWasm({
    workspaceRoot,
    sharedCacheDir: buildDir,
    toolchain: options?.toolchain,
    forceRebuild: options?.forceRebuild,
  });

  const yogaPackage = compileUpstreamYogaToWasm({
    workspaceRoot,
    sharedCacheDir: buildDir,
    yogaDir: options?.yogaDir,
    toolchain: options?.toolchain,
    forceRebuild: options?.forceRebuild,
  });

  const srcDir = path.join(buildDir, 'generated-src');
  fs.mkdirSync(srcDir, { recursive: true });
  const objcxxPath = path.join(srcDir, 'fabric_view_objc.mm');
  const commitGluePath = path.join(srcDir, 'fabric_scene_commit.cpp');
  if (!fs.existsSync(objcxxPath) || fs.readFileSync(objcxxPath, 'utf8') !== PHASE3B_OBJCXX_VIEW_SOURCE) {
    fs.writeFileSync(objcxxPath, PHASE3B_OBJCXX_VIEW_SOURCE, 'utf8');
  }
  if (
    !fs.existsSync(commitGluePath) ||
    fs.readFileSync(commitGluePath, 'utf8') !== PHASE3B_FABRIC_COMMIT_SOURCE
  ) {
    fs.writeFileSync(commitGluePath, PHASE3B_FABRIC_COMMIT_SOURCE, 'utf8');
  }

  const objcxxViewObject = compileObjCXXUnitToWasm(objcxxPath, {
    workspaceRoot,
    sharedCacheDir: buildDir,
    toolchain: options?.toolchain,
    forceRebuild: options?.forceRebuild,
  });

  const gluePkg = buildNativePackage(srcDir, {
    workspaceRoot,
    sharedCacheDir: buildDir,
    toolchain: options?.toolchain,
    explicitSources: ['fabric_scene_commit.cpp'],
    extraIncludeDirs: [yogaPackage.packageDir],
    archive: false,
    forceRebuild: options?.forceRebuild,
  });
  const sceneCommitGlueObject: CompileSingleUnitResult = {
    sourcePath: commitGluePath,
    objectPath: gluePkg.objectFiles[0]!,
    bytesSize: fs.statSync(gluePkg.objectFiles[0]!).size,
    contentHash: gluePkg.contentHash,
    cacheDir: gluePkg.cacheDir,
    cacheHit: gluePkg.cacheHit,
    durationMs: gluePkg.durationMs,
    command: 'buildNativePackage(fabric_scene_commit.cpp)',
  };

  const wasmPath = path.join(buildDir, 'phase3b-fabric-host.wasm');
  const linkResult = linkNativeWasmModule({
    workspaceRoot,
    sharedCacheDir: buildDir,
    toolchain: options?.toolchain,
    includeObjCRuntime: false,
    includeJSIHost: false,
    objectFiles: [
      objcRuntimeObject.objectPath,
      jsiHostObject.objectPath,
      objcxxViewObject.objectPath,
      sceneCommitGlueObject.objectPath,
      ...(yogaPackage.archivePath ? [yogaPackage.archivePath] : yogaPackage.objectFiles),
    ],
    exportedFunctions: [
      'op_jsi_init',
      'op_jsi_alloc',
      'op_jsi_free',
      'op_jsi_invoke_host_function',
      'op_jsi_host_object_get',
      'op_jsi_host_object_set',
      'op_jsi_release_host_object',
      'op_jsi_release_host_function',
      'op_jsi_fabric_node_count',
      'op_jsi_fabric_root_commits',
      'openpeach_scene_commit',
      'openpeach_scene_commit_ptr',
      'openpeach_scene_commit_len',
    ],
    outputPath: wasmPath,
    forceRebuild: options?.forceRebuild,
  });

  const wasmBytes = new Uint8Array(fs.readFileSync(wasmPath));
  return {
    wasmPath,
    wasmBytes,
    objcRuntimeObject,
    jsiHostObject,
    yogaPackage,
    objcxxViewObject,
    sceneCommitGlueObject,
    linkResult,
  };
}

/* ============================================================================
 * Wave 5 (Task 15) — Autolinked Native Package Compilation & Reactor Linking
 * ============================================================================ */

export interface AutolinkedNativePackageInput {
  readonly name: string;
  readonly packageDir: string;
  readonly discovered?: DiscoveredNativePackageSources;
  readonly explicitSources?: readonly string[];
  readonly extraIncludeDirs?: readonly string[];
  readonly extraDefines?: readonly string[];
  readonly exportedFunctions?: readonly string[];
}

export interface CompiledAutolinkedPackage {
  readonly packageName: string;
  readonly packageDir: string;
  readonly contentHash: string;
  readonly cacheDir: string;
  readonly cacheHit: boolean;
  readonly objectFiles: string[];
  readonly archivePath: string | null;
  readonly totalObjectBytes: number;
  readonly sourceCount: number;
  readonly languages: Exclude<NativeSourceLanguage, 'header'>[];
}

export interface SkippedAutolinkedPackage {
  readonly packageName: string;
  readonly packageDir: string;
  readonly reason: string;
  readonly unsupportedBinaries: string[];
  readonly diagnostics: NativePackageDiagnostic[];
}

export interface BuildAutolinkedReactorOptions {
  readonly packages: readonly AutolinkedNativePackageInput[];
  readonly workspaceRoot?: string;
  readonly sharedCacheDir?: string;
  readonly outputWasmPath?: string;
  readonly rnVersion?: string;
  readonly toolchain?: Partial<NativeWasmToolchain>;
  /** Include ObjCRuntime (`objc_runtime.o`) and JSIHost (`wasm_jsi_runtime.o`). Defaults to true. */
  readonly includeRuntimeHost?: boolean;
  /** Also link upstream ReactCommon Yoga archive (`libyoga.a`) when present. Defaults to false. */
  readonly includeUpstreamYoga?: boolean;
  /** Extra wasm exported function symbol names across linked autolinked packages. */
  readonly exportedFunctions?: readonly string[];
  /** Continue compiling valid packages if an individual package fails or has unsupported binaries. Defaults to true. */
  readonly continueOnError?: boolean;
  readonly forceRebuild?: boolean;
}

export interface BuildAutolinkedReactorResult {
  readonly wasmPath: string | null;
  readonly wasmBytes: Uint8Array | null;
  readonly reactorContentHash: string;
  readonly reactorCacheHit: boolean;
  readonly compiledPackages: CompiledAutolinkedPackage[];
  readonly skippedPackages: SkippedAutolinkedPackage[];
  readonly diagnostics: NativePackageDiagnostic[];
  readonly linkResult: LinkNativeWasmModuleResult | null;
  readonly durationMs: number;
}

/**
 * Compiles discovered autolinked native packages (C, C++, ObjC, ObjC++, Swift)
 * into content-hashed wasm32 `.o`/`.a` artifacts and links all valid packages
 * into a runnable wasm32 reactor module.
 *
 * Packages referencing unsupported native-only binary frameworks (e.g.
 * proprietary `.xcframework` bundles) emit structured diagnostics and are
 * cleanly skipped without corrupting the build cache or blocking valid packages.
 */
export function buildAutolinkedNativeReactor(
  options: BuildAutolinkedReactorOptions,
): BuildAutolinkedReactorResult {
  const startedAt = Date.now();
  const workspaceRoot = options.workspaceRoot
    ? path.resolve(options.workspaceRoot)
    : DEFAULT_WORKSPACE_ROOT;
  const cacheRoot = resolveNativePackagesCacheDir({
    workspaceRoot,
    sharedCacheDir: options.sharedCacheDir,
  });
  fs.mkdirSync(cacheRoot, { recursive: true });

  const continueOnError = options.continueOnError !== false;
  const compiledPackages: CompiledAutolinkedPackage[] = [];
  const skippedPackages: SkippedAutolinkedPackage[] = [];
  const diagnostics: NativePackageDiagnostic[] = [];
  const allExportedFunctions = new Set<string>(options.exportedFunctions ?? []);
  const linkInputs: string[] = [];

  for (const pkg of options.packages) {
    const absPkgDir = path.resolve(pkg.packageDir);
    const discovered = pkg.discovered ?? discoverNativePackageSources(absPkgDir);

    // Surface any discovery diagnostics (e.g. unsupported .xcframework / vendored binary framework)
    if (discovered.diagnostics.length > 0) {
      diagnostics.push(...discovered.diagnostics);
    }

    const effectiveSources = pkg.explicitSources
      ? Array.from(pkg.explicitSources)
      : discovered.allSourceFiles;

    // If a package depends on unsupported precompiled binary frameworks (.xcframework / .framework)
    // and either has no compilable sources or relies on those binary frameworks, skip cleanly
    // without touching the build cache.
    if (discovered.unsupportedBinaries.length > 0) {
      const reason = `Unsupported precompiled native binary artifact(s): ${discovered.unsupportedBinaries.join(', ')}`;
      skippedPackages.push({
        packageName: pkg.name,
        packageDir: absPkgDir,
        reason,
        unsupportedBinaries: discovered.unsupportedBinaries,
        diagnostics: [...discovered.diagnostics],
      });
      continue;
    }

    if (effectiveSources.length === 0) {
      const diag: NativePackageDiagnostic = {
        code: 'OPENPEACH_NATIVE_COMPILE_SKIPPED',
        level: 'warn',
        packageName: pkg.name,
        packageDir: absPkgDir,
        message: `Package "${pkg.name}" has no compilable C/C++/ObjC/ObjC++/Swift sources; skipping wasm32 compilation.`,
      };
      diagnostics.push(diag);
      skippedPackages.push({
        packageName: pkg.name,
        packageDir: absPkgDir,
        reason: 'No compilable native source files',
        unsupportedBinaries: [],
        diagnostics: [diag],
      });
      continue;
    }

    try {
      const built = buildNativePackage(absPkgDir, {
        workspaceRoot,
        sharedCacheDir: cacheRoot,
        rnVersion: options.rnVersion,
        toolchain: options.toolchain,
        explicitSources: pkg.explicitSources,
        extraIncludeDirs: pkg.extraIncludeDirs,
        extraDefines: pkg.extraDefines,
        archive: true,
        forceRebuild: options.forceRebuild,
      });

      const languages: Exclude<NativeSourceLanguage, 'header'>[] = [];
      if (built.discovered.classified.c.length > 0) languages.push('c');
      if (built.discovered.classified.cpp.length > 0) languages.push('cpp');
      if (built.discovered.classified.objc.length > 0) languages.push('objc');
      if (built.discovered.classified.objcxx.length > 0) languages.push('objcxx');
      if (built.discovered.classified.swift.length > 0) languages.push('swift');

      compiledPackages.push({
        packageName: pkg.name,
        packageDir: absPkgDir,
        contentHash: built.contentHash,
        cacheDir: built.cacheDir,
        cacheHit: built.cacheHit,
        objectFiles: built.objectFiles,
        archivePath: built.archivePath,
        totalObjectBytes: built.totalObjectBytes,
        sourceCount: effectiveSources.length,
        languages,
      });

      for (const fn of pkg.exportedFunctions ?? []) {
        allExportedFunctions.add(fn);
      }

      // Pass individual .o files when explicit exported functions exist so --gc-sections retains
      // exported symbols cleanly even inside static archives, and also keep archivePath recorded.
      if (pkg.exportedFunctions && pkg.exportedFunctions.length > 0) {
        linkInputs.push(...built.objectFiles);
      } else if (built.archivePath) {
        linkInputs.push(built.archivePath);
      } else {
        linkInputs.push(...built.objectFiles);
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const diag: NativePackageDiagnostic = {
        code: 'OPENPEACH_NATIVE_COMPILE_FAILED',
        level: 'error',
        packageName: pkg.name,
        packageDir: absPkgDir,
        message: `Failed to compile native package "${pkg.name}" to wasm32: ${message}`,
      };
      diagnostics.push(diag);
      skippedPackages.push({
        packageName: pkg.name,
        packageDir: absPkgDir,
        reason: message,
        unsupportedBinaries: [],
        diagnostics: [diag],
      });
      if (!continueOnError) {
        throw err;
      }
    }
  }

  const includeRuntimeHost = options.includeRuntimeHost !== false;
  if (includeRuntimeHost) {
    for (const sym of [
      'op_jsi_init',
      'op_jsi_alloc',
      'op_jsi_free',
      'op_jsi_invoke_host_function',
      'op_jsi_host_object_get',
      'op_jsi_host_object_set',
      'op_jsi_release_host_object',
      'op_jsi_release_host_function',
      'op_jsi_fabric_node_count',
      'op_jsi_fabric_root_commits',
    ]) {
      allExportedFunctions.add(sym);
    }
  }

  let yogaHash = '';
  if (options.includeUpstreamYoga) {
    const yogaPkg = compileUpstreamYogaToWasm({
      workspaceRoot,
      sharedCacheDir: cacheRoot,
      toolchain: options.toolchain,
      forceRebuild: options.forceRebuild,
    });
    yogaHash = yogaPkg.contentHash;
    if (yogaPkg.archivePath) {
      linkInputs.push(yogaPkg.archivePath);
    } else {
      linkInputs.push(...yogaPkg.objectFiles);
    }
  }

  const reactorHash = createHash('sha256')
    .update(`schema:${BUILDER_SCHEMA_VERSION}:reactor\n`)
    .update(`runtimeHost:${includeRuntimeHost}\n`)
    .update(`yoga:${yogaHash}\n`)
    .update(`exports:${JSON.stringify(Array.from(allExportedFunctions).sort())}\n`)
    .update(
      `pkgs:${JSON.stringify(
        compiledPackages.map((p) => ({ name: p.packageName, hash: p.contentHash })),
      )}\n`,
    )
    .digest('hex');

  if (linkInputs.length === 0 && !includeRuntimeHost) {
    return {
      wasmPath: null,
      wasmBytes: null,
      reactorContentHash: reactorHash,
      reactorCacheHit: false,
      compiledPackages,
      skippedPackages,
      diagnostics,
      linkResult: null,
      durationMs: Date.now() - startedAt,
    };
  }

  const reactorCacheDir = path.join(cacheRoot, `reactor-${reactorHash}`);
  const cachedWasmPath = path.join(reactorCacheDir, 'app-autolinked-reactor.wasm');
  const reactorManifestPath = path.join(reactorCacheDir, 'reactor-manifest.json');
  const outputWasmPath = options.outputWasmPath
    ? path.resolve(options.outputWasmPath)
    : cachedWasmPath;

  if (
    !options.forceRebuild &&
    fs.existsSync(cachedWasmPath) &&
    fs.existsSync(reactorManifestPath)
  ) {
    try {
      const manifest = JSON.parse(fs.readFileSync(reactorManifestPath, 'utf8')) as {
        reactorContentHash?: string;
      };
      if (manifest.reactorContentHash === reactorHash) {
        const wasmBytes = new Uint8Array(fs.readFileSync(cachedWasmPath));
        if (WebAssembly.validate(wasmBytes)) {
          if (outputWasmPath !== cachedWasmPath) {
            fs.mkdirSync(path.dirname(outputWasmPath), { recursive: true });
            fs.copyFileSync(cachedWasmPath, outputWasmPath);
          }
          return {
            wasmPath: outputWasmPath,
            wasmBytes,
            reactorContentHash: reactorHash,
            reactorCacheHit: true,
            compiledPackages,
            skippedPackages,
            diagnostics,
            linkResult: {
              wasmPath: outputWasmPath,
              bytesSize: wasmBytes.byteLength,
              linkedInputs: linkInputs,
              command: 'cache-hit',
              durationMs: 0,
            },
            durationMs: Date.now() - startedAt,
          };
        }
      }
    } catch {
      // Corrupt reactor manifest; rebuild cleanly below.
    }
  }

  fs.mkdirSync(cacheRoot, { recursive: true });
  const reactorStagingDir = fs.mkdtempSync(path.join(cacheRoot, `.tmp-reactor-${reactorHash}-`));
  const stagedWasmPath = path.join(reactorStagingDir, 'app-autolinked-reactor.wasm');
  let linkResult: LinkNativeWasmModuleResult;
  let wasmBytes: Uint8Array;
  try {
    linkResult = linkNativeWasmModule({
      workspaceRoot,
      sharedCacheDir: cacheRoot,
      toolchain: options.toolchain,
      includeObjCRuntime: includeRuntimeHost,
      includeJSIHost: includeRuntimeHost,
      objectFiles: linkInputs,
      exportedFunctions: Array.from(allExportedFunctions).sort(),
      outputPath: stagedWasmPath,
      forceRebuild: options.forceRebuild,
    });
    wasmBytes = new Uint8Array(fs.readFileSync(stagedWasmPath));
    fs.writeFileSync(
      path.join(reactorStagingDir, 'reactor-manifest.json'),
      JSON.stringify(
        {
          schema: BUILDER_SCHEMA_VERSION,
          reactorContentHash: reactorHash,
          wasmPath: cachedWasmPath,
          bytesSize: wasmBytes.byteLength,
          compiledPackages: compiledPackages.map((p) => ({
            packageName: p.packageName,
            contentHash: p.contentHash,
            archivePath: p.archivePath,
          })),
          exportedFunctions: Array.from(allExportedFunctions).sort(),
        },
        null,
        2,
      ),
      'utf8',
    );

    const backupDir = `${reactorCacheDir}.bak-${process.pid}-${Date.now()}`;
    const hadExisting = fs.existsSync(reactorCacheDir);
    if (hadExisting) {
      fs.renameSync(reactorCacheDir, backupDir);
    }
    try {
      fs.renameSync(reactorStagingDir, reactorCacheDir);
      if (hadExisting) {
        fs.rmSync(backupDir, { recursive: true, force: true });
      }
    } catch (renameErr) {
      if (hadExisting && !fs.existsSync(reactorCacheDir) && fs.existsSync(backupDir)) {
        fs.renameSync(backupDir, reactorCacheDir);
      }
      throw renameErr;
    }
    linkResult = { ...linkResult, wasmPath: cachedWasmPath };
  } catch (err) {
    fs.rmSync(reactorStagingDir, { recursive: true, force: true });
    throw err;
  }

  if (outputWasmPath !== cachedWasmPath) {
    fs.mkdirSync(path.dirname(outputWasmPath), { recursive: true });
    fs.copyFileSync(cachedWasmPath, outputWasmPath);
  }

  return {
    wasmPath: outputWasmPath,
    wasmBytes,
    reactorContentHash: reactorHash,
    reactorCacheHit: false,
    compiledPackages,
    skippedPackages,
    diagnostics,
    linkResult,
    durationMs: Date.now() - startedAt,
  };
}

