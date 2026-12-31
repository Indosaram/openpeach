/**
 * Phase A SwiftWasm Shrink & Direct Prebuilt SDK Linking (`GAP-4`, `IS-4`).
 *
 * Implements:
 *  1. Import-graph SDK pruning across `swift/OpenPeachSDK` module dependencies.
 *  2. `wasm-opt -Oz` post-link binary optimization using tools provisioned by
 *     `scripts/ensure-wasm-tools.ts`.
 *  3. Concrete `sdk-link-manifest.json` generation from the prebuilt OpenPeachSDK
 *     cache and direct `swiftc` + `wasm-ld` incremental linking (with automatic
 *     SwiftPM fallback when external SPM packages or macro plugins are present).
 */

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { OP_WASM_EXPORTS } from './scene-commit-format.ts';
import { SWIFT_TASK_EXECUTOR_LINKER_ARGUMENT } from './swift-task-executor.ts';
import { getSwiftPmSdksDirs } from './swift-sdk-resolver.ts';

/**
 * Canonical module dependency graph matching `swift/OpenPeachSDK/Package.swift`.
 * Keys are library products exported by `OpenPeachSDK`; values are direct SDK dependencies.
 */
export const OPENPEACH_SDK_DEPENDENCY_GRAPH: Record<string, readonly string[]> = {
  OpenPeachCommit: [],
  OpenPeachFoundation: [],
  OpenPeachObservation: [],
  CoreGraphics: ['OpenPeachFoundation'],
  QuartzCore: ['OpenPeachFoundation', 'CoreGraphics', 'OpenPeachCommit'],
  CoreText: ['CoreGraphics', 'OpenPeachCommit'],
  UIKit: [
    'OpenPeachFoundation',
    'CoreGraphics',
    'ImageIO',
    'QuartzCore',
    'CoreText',
    'OpenPeachCommit',
    'UniformTypeIdentifiers',
  ],
  SwiftUI: [
    'OpenPeachFoundation',
    'OpenPeachObservation',
    'CoreGraphics',
    'QuartzCore',
    'CoreText',
    'OpenPeachCommit',
    'UIKit',
    'Combine',
    'UniformTypeIdentifiers',
  ],
  CoreLocation: ['OpenPeachCommit'],
  LocalAuthentication: [],
  CoreMotion: [],
  CoreBluetooth: [],
  UniformTypeIdentifiers: [],
  OSLog: [],
  os: ['OSLog'],
  Combine: [],
  MapKit: ['CoreLocation', 'CoreGraphics', 'UIKit', 'SwiftUI'],
  AVKit: ['AVFoundation', 'UIKit', 'SwiftUI'],
  CoreTransferable: ['UniformTypeIdentifiers'],
  PhotosUI: ['CoreTransferable', 'UIKit', 'SwiftUI', 'UniformTypeIdentifiers'],
  OpenPeachMach: [],
  Metal: ['simd'],
  NaturalLanguage: [],
  Charts: ['CoreGraphics', 'QuartzCore', 'UIKit', 'SwiftUI'],
  SwiftData: ['OpenPeachFoundation', 'SwiftUI'],
  StoreKit: ['SwiftUI'],
  AuthenticationServices: ['UIKit', 'SwiftUI'],
  WeatherKit: ['CoreLocation', 'OpenPeachCommit'],
  ActivityKit: ['UserNotifications'],
  AppIntents: ['OpenPeachFoundation', 'SwiftUI'],
  WidgetKit: ['CoreGraphics', 'SwiftUI', 'AppIntents', 'ActivityKit'],
  AVFoundation: ['OpenPeachFoundation', 'CoreGraphics', 'QuartzCore', 'AVFAudio', 'CoreMedia', 'CoreVideo'],
  Speech: ['OpenPeachFoundation', 'AVFoundation'],
  Network: ['OpenPeachFoundation'],
  WebKit: ['OpenPeachFoundation', 'CoreGraphics', 'QuartzCore', 'UIKit', 'Network'],
  UserNotifications: ['OpenPeachFoundation'],
  SpriteKit: ['OpenPeachFoundation', 'CoreGraphics', 'QuartzCore', 'UIKit', 'SwiftUI', 'OpenPeachCommit'],
  AVFAudio: ['OpenPeachFoundation', 'CoreMedia'],
  CoreVideo: ['OpenPeachFoundation', 'CoreGraphics'],
  CoreMedia: ['OpenPeachFoundation', 'CoreVideo'],
  VideoToolbox: ['OpenPeachFoundation', 'CoreGraphics', 'CoreMedia'],
  ImageIO: ['OpenPeachFoundation', 'CoreGraphics', 'OpenPeachCommit'],
  Security: ['OpenPeachSecurity'],
  OpenPeachSecurity: ['OpenPeachFoundation', 'LocalAuthentication', 'CryptoKit'],
  SafariServices: ['OpenPeachFoundation', 'UIKit', 'WebKit'],
  GameController: ['OpenPeachFoundation'],
  BackgroundTasks: ['OpenPeachFoundation'],
  Vision: ['CoreGraphics'],
  VisionKit: ['OpenPeachFoundation', 'UIKit', 'Vision'],
  CoreML: ['OpenPeachFoundation', 'CoreVideo'],
  Accelerate: ['OpenPeachFoundation'],
  CryptoKit: ['OpenPeachFoundation', 'LocalAuthentication'],
  ExpoModulesCore: ['OpenPeachFoundation', 'CoreGraphics', 'CoreText', 'UIKit', 'OpenPeachCommit'],
  CoreData: ['OpenPeachFoundation'],
  CoreImage: ['OpenPeachFoundation', 'CoreGraphics'],
  Contacts: ['OpenPeachFoundation'],
  simd: [],
  SceneKit: ['CoreGraphics', 'simd', 'UIKit', 'SwiftUI'],
  RealityKit: ['simd', 'SwiftUI'],
  GLKit: ['simd', 'UIKit'],
  ModelIO: ['simd'],
  USDKit: [],
  MetalPerformanceShaders: ['Metal'],
};

/**
 * Canonical topological-friendly ordering of `OpenPeachSDK` products (leaf modules first,
 * high-level modules last). Reversing this order yields link order for static archives.
 */
export const CANONICAL_SDK_PRODUCT_ORDER: readonly string[] = [
  'OpenPeachCommit',
  'OpenPeachFoundation',
  'OpenPeachObservation',
  'CoreGraphics',
  'QuartzCore',
  'CoreText',
  'UIKit',
  'SwiftUI',
  'CoreLocation',
  'LocalAuthentication',
  'CoreMotion',
  'CoreBluetooth',
  'UniformTypeIdentifiers',
  'OSLog',
  'os',
  'Combine',
  'MapKit',
  'AVKit',
  'CoreTransferable',
  'PhotosUI',
  'OpenPeachMach',
  'Metal',
  'NaturalLanguage',
  'Charts',
  'SwiftData',
  'StoreKit',
  'AuthenticationServices',
  'WeatherKit',
  'ActivityKit',
  'AppIntents',
  'WidgetKit',
  'AVFoundation',
  'Speech',
  'Network',
  'WebKit',
  'UserNotifications',
  'SpriteKit',
  'AVFAudio',
  'CoreVideo',
  'CoreMedia',
  'VideoToolbox',
  'ImageIO',
  'Security',
  'OpenPeachSecurity',
  'SafariServices',
  'GameController',
  'BackgroundTasks',
  'Vision',
  'VisionKit',
  'CoreML',
  'Accelerate',
  'CryptoKit',
  'ExpoModulesCore',
  'CoreData',
  'CoreImage',
  'Contacts',
  'simd',
  'SceneKit',
  'RealityKit',
  'GLKit',
  'ModelIO',
  'USDKit',
  'MetalPerformanceShaders',
];

/**
 * Safe `wasm-opt -Oz` feature flags compatible with SwiftWasm 6.4.3 output.
 */
export const WASM_OPT_OZ_FLAGS: readonly string[] = [
  '-Oz',
  '--no-validation',
  '--enable-bulk-memory',
  '--enable-sign-ext',
  '--enable-mutable-globals',
  '--enable-nontrapping-float-to-int',
  '--enable-reference-types',
  '--enable-simd',
  '--enable-multivalue',
  '--enable-tail-call',
  '--strip-debug',
  '--strip-producers',
];

export type WasmOptMode = 'auto' | 'oz' | 'off';

export function normalizeWasmOptMode(
  opt: boolean | WasmOptMode | undefined,
  env: Record<string, string | undefined> = process.env,
): WasmOptMode {
  if (opt === true || opt === 'oz') return 'oz';
  if (opt === false || opt === 'off') return 'off';
  if (opt === 'auto') return 'auto';
  const envVal = env.OPENPEACH_WASM_OPT_MODE?.trim().toLowerCase();
  if (envVal === 'oz' || envVal === '1' || envVal === 'true') return 'oz';
  if (envVal === 'off' || envVal === '0' || envVal === 'false') return 'off';
  return 'auto';
}

/**
 * Strips Swift line comments, nested block comments, and string literals
 * while preserving newlines so regex-based import extraction never matches
 * commented-out or literal text.
 */
function stripSwiftCommentsAndStrings(source: string): string {
  let out = '';
  let i = 0;
  const n = source.length;
  while (i < n) {
    const ch = source[i]!;
    const next = i + 1 < n ? source[i + 1] : '';

    // Line comment
    if (ch === '/' && next === '/') {
      i += 2;
      while (i < n && source[i] !== '\n') i++;
      continue;
    }

    // Nested block comment
    if (ch === '/' && next === '*') {
      let depth = 1;
      i += 2;
      while (i < n && depth > 0) {
        if (source[i] === '/' && source[i + 1] === '*') {
          depth++;
          i += 2;
        } else if (source[i] === '*' && source[i + 1] === '/') {
          depth--;
          i += 2;
        } else {
          if (source[i] === '\n') out += '\n';
          i++;
        }
      }
      out += ' ';
      continue;
    }

    // Multi-line string literal """..."""
    if (ch === '"' && source[i + 1] === '"' && source[i + 2] === '"') {
      i += 3;
      while (i < n) {
        if (source[i] === '\\' && i + 1 < n) {
          i += 2;
          continue;
        }
        if (source[i] === '"' && source[i + 1] === '"' && source[i + 2] === '"') {
          i += 3;
          break;
        }
        if (source[i] === '\n') out += '\n';
        i++;
      }
      out += '""';
      continue;
    }

    // Single-line string literal "..."
    if (ch === '"') {
      i++;
      while (i < n && source[i] !== '\n') {
        if (source[i] === '\\' && i + 1 < n) {
          i += 2;
          continue;
        }
        if (source[i] === '"') {
          i++;
          break;
        }
        i++;
      }
      out += '""';
      continue;
    }

    out += ch;
    i++;
  }
  return out;
}

const SWIFT_IMPORT_RE =
  /(?:^|[;\n])[ \t]*(?:@(?:_exported|preconcurrency|testable|_implementationOnly|implementationOnly|retroactive)[ \t]+)*(?:(?:public|internal|package|fileprivate|private)[ \t]+)?import[ \t]+(?:(?:typealias|struct|class|enum|protocol|let|var|func)[ \t]+)?([A-Za-z_][A-Za-z0-9_]*)/g;

function extractSwiftImportsFromCleaned(cleaned: string): string[] {
  const modules = new Set<string>();
  SWIFT_IMPORT_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = SWIFT_IMPORT_RE.exec(cleaned)) !== null) {
    const mod = match[1];
    if (mod) modules.add(mod);
  }
  return Array.from(modules).sort();
}

/**
 * Extracts all top-level Swift module names imported by `source`.
 * Handles submodule imports (`import os.log` -> `os`), access modifiers,
 * attributes (`@_exported`, `@preconcurrency`, `@testable`), and symbol-kind
 * imports (`import struct SwiftUI.Text` -> `SwiftUI`).
 */
export function extractSwiftImports(source: string): string[] {
  return extractSwiftImportsFromCleaned(stripSwiftCommentsAndStrings(source));
}

/**
 * Computes the transitive closure of `OpenPeachSDK` products required by the given
 * Swift source files and optional raw Swift source strings (e.g. synthesized bridge).
 */
export function resolveRequiredOpenPeachSdkProducts(
  swiftSourceFiles: readonly string[],
  extraRawSources: readonly string[] = [],
): string[] {
  const directImports = new Set<string>();

  for (const filePath of swiftSourceFiles) {
    try {
      const raw = fs.readFileSync(filePath, 'utf8');
      for (const mod of extractSwiftImports(raw)) {
        directImports.add(mod);
      }
    } catch {
      // Skip unreadable file; compiler will surface missing file error if needed
    }
  }
  for (const raw of extraRawSources) {
    for (const mod of extractSwiftImports(raw)) {
      directImports.add(mod);
    }
  }

  const required = new Set<string>();
  const queue: string[] = [];
  const enqueue = (mod: string) => {
    if (!required.has(mod) && Object.prototype.hasOwnProperty.call(OPENPEACH_SDK_DEPENDENCY_GRAPH, mod)) {
      required.add(mod);
      queue.push(mod);
    }
  };

  for (const mod of directImports) {
    enqueue(mod);
    // Its stand-in adds the Mach headers to WASI's libc.
    if (mod === 'Darwin') enqueue('OpenPeachMach');
    // Toolchain `Observation` pairs with `OpenPeachObservation` bridge on wasm32.
    if (mod === 'Observation') {
      enqueue('OpenPeachObservation');
    }
  }

  // Always include the C commit runtime contract (`OpenPeachCommit`), which also
  // provides the wasm32 ICU stubdata symbol.
  enqueue('OpenPeachCommit');
  if (required.size === 1) {
    // App didn't import any Apple SDK module (e.g. pure Foundation CLI); include OpenPeachFoundation.
    enqueue('OpenPeachFoundation');
  }

  while (queue.length > 0) {
    const current = queue.shift()!;
    const deps = OPENPEACH_SDK_DEPENDENCY_GRAPH[current] ?? [];
    for (const dep of deps) {
      enqueue(dep);
    }
  }

  const orderIndex = new Map<string, number>(
    CANONICAL_SDK_PRODUCT_ORDER.map((name, idx) => [name, idx]),
  );
  return Array.from(required).sort((a, b) => {
    const ia = orderIndex.get(a) ?? Number.MAX_SAFE_INTEGER;
    const ib = orderIndex.get(b) ?? Number.MAX_SAFE_INTEGER;
    return ia !== ib ? ia - ib : a.localeCompare(b);
  });
}

const MACRO_USAGE_RE = /(?:#Preview\b|#Predicate\b|@Model\b|@Attribute\b|@Relationship\b|@Transient\b)/;

/**
 * Returns true if any Swift source file uses macro syntax (`#Preview`, `@Model`,
 * `#Predicate`, etc.) or imports `SwiftData`, requiring host macro plugins via SwiftPM.
 */
export function detectMacroPluginUsage(swiftSourceFiles: readonly string[]): boolean {
  for (const filePath of swiftSourceFiles) {
    try {
      const cleaned = stripSwiftCommentsAndStrings(fs.readFileSync(filePath, 'utf8'));
      if (MACRO_USAGE_RE.test(cleaned)) return true;
      const imports = extractSwiftImportsFromCleaned(cleaned);
      if (imports.includes('SwiftData')) return true;
    } catch {
      // Ignore unreadable files
    }
  }
  return false;
}

let cachedSwiftlyToolchainBinDir: string | null | undefined = undefined;

/**
 * Resolves the active Swiftly toolchain's `usr/bin` directory directly so callers
 * avoid ~20 ms per invocation of `swiftly` shim startup overhead.
 */
export function resolveSwiftlyToolchainBinDir(): string | null {
  if (cachedSwiftlyToolchainBinDir !== undefined) return cachedSwiftlyToolchainBinDir;
  const swiftlyExe = process.platform === 'win32' ? 'swiftly.exe' : 'swiftly';
  const candidates = [
    path.join(os.homedir(), '.swiftly', 'bin', swiftlyExe),
    path.join(os.homedir(), '.local', 'share', 'swiftly', 'bin', swiftlyExe),
    Bun.which('swiftly') ?? '',
  ];
  const swiftlyBin = candidates.find((c) => c && isExecutableFile(c));
  if (!swiftlyBin) {
    cachedSwiftlyToolchainBinDir = null;
    return null;
  }
  try {
    const res = Bun.spawnSync([swiftlyBin, 'use', '--print-location'], {
      stdout: 'pipe',
      stderr: 'pipe',
    });
    if (res.exitCode === 0) {
      const loc = new TextDecoder().decode(res.stdout).trim();
      if (loc) {
        const usrBin = path.join(loc, 'usr', 'bin');
        if (fs.existsSync(usrBin)) {
          cachedSwiftlyToolchainBinDir = usrBin;
          return usrBin;
        }
      }
    }
  } catch {
    // Fall back to shim paths cleanly
  }
  cachedSwiftlyToolchainBinDir = null;
  return null;
}

function resolveLlvmArBinary(): string | null {
  const exeName = process.platform === 'win32' ? 'llvm-ar.exe' : 'llvm-ar';
  const directBinDir = resolveSwiftlyToolchainBinDir();
  if (directBinDir) {
    const directAr = path.join(directBinDir, exeName);
    if (isExecutableFile(directAr)) return directAr;
  }
  const whichPath = Bun.which('llvm-ar');
  if (whichPath && isExecutableFile(whichPath)) return whichPath;
  for (const candidate of ['/opt/homebrew/opt/llvm/bin/llvm-ar', '/usr/local/opt/llvm/bin/llvm-ar']) {
    if (isExecutableFile(candidate)) return candidate;
  }
  return null;
}

function resolveDeduplicatedSdkArchive(
  mod: SdkLinkManifestModule,
  releaseDir: string,
): string {
  if (!mod.objectFiles || mod.objectFiles.length === 0) {
    return mod.archivePath;
  }
  const llvmAr = resolveLlvmArBinary();
  if (!llvmAr) return mod.archivePath;

  const thinDir = path.join(releaseDir, '.thin-archives');
  const thinPath = path.join(thinDir, `lib${mod.name}.thin.a`);
  try {
    const fatMtime = fs.existsSync(mod.archivePath) ? fs.statSync(mod.archivePath).mtimeMs : 0;
    if (fs.existsSync(thinPath)) {
      const thinStat = fs.statSync(thinPath);
      if (thinStat.size > 8 && thinStat.mtimeMs >= fatMtime) {
        return thinPath;
      }
    }
    for (const obj of mod.objectFiles) {
      if (!fs.existsSync(obj)) return mod.archivePath;
    }
    fs.mkdirSync(thinDir, { recursive: true });
    const tmpThin = `${thinPath}.tmp.${process.pid}.${Date.now()}`;
    const res = Bun.spawnSync([llvmAr, 'rcs', '--thin', tmpThin, ...mod.objectFiles], {
      stdout: 'pipe',
      stderr: 'pipe',
    });
    if (res.exitCode === 0 && fs.existsSync(tmpThin) && fs.statSync(tmpThin).size > 8) {
      fs.renameSync(tmpThin, thinPath);
      return thinPath;
    }
    fs.rmSync(tmpThin, { force: true });
  } catch {
    // Fall back cleanly to original fat archive
  }
  return mod.archivePath;
}

function isExecutableFile(filePath: string): boolean {
  if (!filePath || !fs.existsSync(filePath)) return false;
  try {
    if (!fs.statSync(filePath).isFile()) return false;
    if (process.platform === 'win32') return true;
    fs.accessSync(filePath, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function resolveWasmOptBinary(workspaceRoot: string): string | null {
  const envPath = process.env.OPENPEACH_WASM_OPT?.trim();
  if (envPath && isExecutableFile(envPath)) return envPath;

  const whichPath = Bun.which('wasm-opt');
  if (whichPath && isExecutableFile(whichPath)) return whichPath;

  for (const candidate of ['/opt/homebrew/bin/wasm-opt', '/usr/local/bin/wasm-opt']) {
    if (isExecutableFile(candidate)) return candidate;
  }

  const exeName = process.platform === 'win32' ? 'wasm-opt.exe' : 'wasm-opt';
  const cacheRoot =
    process.env.OPENPEACH_BINARYEN_CACHE_DIR ?? path.join(workspaceRoot, '.cache', 'binaryen');
  if (fs.existsSync(cacheRoot)) {
    try {
      for (const entry of fs.readdirSync(cacheRoot).sort().reverse()) {
        const candidate = path.join(cacheRoot, entry, 'bin', exeName);
        if (isExecutableFile(candidate)) return candidate;
      }
    } catch {
      // Ignore unreadable cache dir
    }
  }

  return null;
}

export function resolveWasmLdBinary(): string | null {
  const envPath = process.env.OPENPEACH_WASM_LD?.trim();
  if (envPath && isExecutableFile(envPath)) return envPath;

  const exeName = process.platform === 'win32' ? 'wasm-ld.exe' : 'wasm-ld';
  const directBinDir = resolveSwiftlyToolchainBinDir();
  if (directBinDir) {
    const directWasmLd = path.join(directBinDir, exeName);
    if (isExecutableFile(directWasmLd)) return directWasmLd;
  }
  for (const swiftlyWasmLd of [
    path.join(os.homedir(), '.swiftly', 'bin', exeName),
    path.join(os.homedir(), '.local', 'share', 'swiftly', 'bin', exeName),
  ]) {
    if (isExecutableFile(swiftlyWasmLd)) return swiftlyWasmLd;
  }

  const whichPath = Bun.which('wasm-ld');
  if (whichPath && isExecutableFile(whichPath)) return whichPath;

  for (const candidate of [
    '/opt/homebrew/opt/lld/bin/wasm-ld',
    '/opt/homebrew/opt/llvm/bin/wasm-ld',
    '/usr/local/opt/lld/bin/wasm-ld',
    '/usr/local/opt/llvm/bin/wasm-ld',
  ]) {
    if (isExecutableFile(candidate)) return candidate;
  }

  return null;
}

export interface WasmOptResult {
  applied: boolean;
  wasmOptPath: string | null;
  beforeBytes: number;
  afterBytes: number;
  durationMs: number;
  error?: string;
}

export function runWasmOptSync(
  inputPath: string,
  outputPath: string,
  workspaceRoot: string,
  flags: readonly string[] = WASM_OPT_OZ_FLAGS,
): WasmOptResult {
  const started = performance.now();
  const beforeBytes = fs.existsSync(inputPath) ? fs.statSync(inputPath).size : 0;
  const wasmOptPath = resolveWasmOptBinary(workspaceRoot);
  if (!wasmOptPath) {
    if (inputPath !== outputPath) fs.copyFileSync(inputPath, outputPath);
    return {
      applied: false,
      wasmOptPath: null,
      beforeBytes,
      afterBytes: beforeBytes,
      durationMs: performance.now() - started,
    };
  }

  const tmpOut = `${outputPath}.wasmopt.${process.pid}.${Date.now()}`;
  try {
    const proc = Bun.spawnSync([wasmOptPath, ...flags, inputPath, '-o', tmpOut], {
      stdout: 'pipe',
      stderr: 'pipe',
    });
    if (proc.exitCode !== 0 || !fs.existsSync(tmpOut)) {
      fs.rmSync(tmpOut, { force: true });
      if (inputPath !== outputPath) fs.copyFileSync(inputPath, outputPath);
      return {
        applied: false,
        wasmOptPath,
        beforeBytes,
        afterBytes: beforeBytes,
        durationMs: performance.now() - started,
        error: new TextDecoder().decode(proc.stderr).trim() || `exit ${proc.exitCode}`,
      };
    }
    fs.renameSync(tmpOut, outputPath);
    const afterBytes = fs.statSync(outputPath).size;
    return {
      applied: true,
      wasmOptPath,
      beforeBytes,
      afterBytes,
      durationMs: performance.now() - started,
    };
  } catch (err) {
    fs.rmSync(tmpOut, { force: true });
    if (inputPath !== outputPath) fs.copyFileSync(inputPath, outputPath);
    return {
      applied: false,
      wasmOptPath,
      beforeBytes,
      afterBytes: beforeBytes,
      durationMs: performance.now() - started,
      error: (err as Error).message,
    };
  }
}

export async function runWasmOptAsync(
  inputPath: string,
  outputPath: string,
  workspaceRoot: string,
  flags: readonly string[] = WASM_OPT_OZ_FLAGS,
): Promise<WasmOptResult> {
  const started = performance.now();
  const beforeBytes = fs.existsSync(inputPath) ? fs.statSync(inputPath).size : 0;
  const wasmOptPath = resolveWasmOptBinary(workspaceRoot);
  if (!wasmOptPath) {
    if (inputPath !== outputPath) fs.copyFileSync(inputPath, outputPath);
    return {
      applied: false,
      wasmOptPath: null,
      beforeBytes,
      afterBytes: beforeBytes,
      durationMs: performance.now() - started,
    };
  }

  const tmpOut = `${outputPath}.wasmopt.${process.pid}.${Date.now()}`;
  try {
    const proc = Bun.spawn([wasmOptPath, ...flags, inputPath, '-o', tmpOut], {
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const [, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    if (exitCode !== 0 || !fs.existsSync(tmpOut)) {
      fs.rmSync(tmpOut, { force: true });
      if (inputPath !== outputPath) fs.copyFileSync(inputPath, outputPath);
      return {
        applied: false,
        wasmOptPath,
        beforeBytes,
        afterBytes: beforeBytes,
        durationMs: performance.now() - started,
        error: stderr.trim() || `exit ${exitCode}`,
      };
    }
    fs.renameSync(tmpOut, outputPath);
    const afterBytes = fs.statSync(outputPath).size;
    return {
      applied: true,
      wasmOptPath,
      beforeBytes,
      afterBytes,
      durationMs: performance.now() - started,
    };
  } catch (err) {
    fs.rmSync(tmpOut, { force: true });
    if (inputPath !== outputPath) fs.copyFileSync(inputPath, outputPath);
    return {
      applied: false,
      wasmOptPath,
      beforeBytes,
      afterBytes: beforeBytes,
      durationMs: performance.now() - started,
      error: (err as Error).message,
    };
  }
}

export interface SwiftWasmSdkPaths {
  swiftSdk: string;
  targetTriple: string;
  bundleDir: string;
  sdkRootPath: string;
  swiftResourcesPath: string;
  crtObjectPath: string;
  swiftRtObjectPath: string;
  builtinsLibPath: string;
}

/**
 * Resolves the on-disk WASI sysroot, `swift_static` resource directory, CRT object,
 * `swiftrt.o`, and `libclang_rt.builtins-wasm32.a` for the installed SwiftWasm SDK.
 */
export function resolveSwiftWasmSdkPaths(
  swiftSdk: string = 'swift-6.4.3-RELEASE_wasm',
): SwiftWasmSdkPaths | null {
  const candidateRoots = getSwiftPmSdksDirs().filter((d) => fs.existsSync(d));
  if (candidateRoots.length === 0) return null;

  const targetTriple = 'wasm32-unknown-wasip1';
  const candidateBundles: string[] = [];
  for (const swiftSdksDir of candidateRoots) {
    const exactBundle = path.join(swiftSdksDir, `${swiftSdk}.artifactbundle`);
    if (fs.existsSync(exactBundle) && !candidateBundles.includes(exactBundle)) {
      candidateBundles.push(exactBundle);
    }
    try {
      for (const entry of fs.readdirSync(swiftSdksDir)) {
        const full = path.join(swiftSdksDir, entry);
        if (entry.endsWith('.artifactbundle') && !candidateBundles.includes(full)) {
          candidateBundles.push(full);
        }
      }
    } catch {
      // Ignore unreadable swift-sdks
    }
  }

  for (const bundleDir of candidateBundles) {
    const infoPath = path.join(bundleDir, 'info.json');
    let swiftSdkJson = path.join(bundleDir, swiftSdk, targetTriple, 'swift-sdk.json');
    if (fs.existsSync(infoPath)) {
      try {
        const info = JSON.parse(fs.readFileSync(infoPath, 'utf8')) as {
          artifacts?: Record<string, { variants?: Array<{ path?: string }> }>;
        };
        const variantPath = info.artifacts?.[swiftSdk]?.variants?.[0]?.path;
        if (variantPath) {
          swiftSdkJson = variantPath.endsWith('.json')
            ? path.resolve(bundleDir, variantPath)
            : path.resolve(bundleDir, variantPath, targetTriple, 'swift-sdk.json');
        }
      } catch {
        // Use default swiftSdkJson
      }
    }

    if (!fs.existsSync(swiftSdkJson)) continue;
    const tripleDir = path.dirname(swiftSdkJson);

    try {
      const spec = JSON.parse(fs.readFileSync(swiftSdkJson, 'utf8')) as {
        targetTriples?: Record<
          string,
          { sdkRootPath?: string; swiftResourcesPath?: string; swiftStaticResourcesPath?: string }
        >;
      };
      const tripleSpec = spec.targetTriples?.[targetTriple];
      if (!tripleSpec?.sdkRootPath) continue;

      const sdkRootPath = path.resolve(tripleDir, tripleSpec.sdkRootPath);
      const swiftResourcesPath = path.resolve(
        tripleDir,
        tripleSpec.swiftStaticResourcesPath ?? tripleSpec.swiftResourcesPath ?? 'swift.xctoolchain/usr/lib/swift_static',
      );
      const crtObjectPath = path.join(sdkRootPath, 'lib', 'wasm32-wasip1', 'crt1-command.o');
      const swiftRtObjectPath = path.join(swiftResourcesPath, 'wasi', 'wasm32', 'swiftrt.o');
      const builtinsLibPath = path.join(
        swiftResourcesPath,
        'clang',
        'lib',
        'wasip1',
        'libclang_rt.builtins-wasm32.a',
      );

      if (
        fs.existsSync(sdkRootPath) &&
        fs.existsSync(swiftResourcesPath) &&
        fs.existsSync(crtObjectPath) &&
        fs.existsSync(swiftRtObjectPath) &&
        fs.existsSync(builtinsLibPath)
      ) {
        return {
          swiftSdk,
          targetTriple,
          bundleDir,
          sdkRootPath,
          swiftResourcesPath,
          crtObjectPath,
          swiftRtObjectPath,
          builtinsLibPath,
        };
      }
    } catch {
      continue;
    }
  }

  return null;
}

export interface SdkLinkManifestModule {
  name: string;
  archivePath: string;
  objectFiles: string[];
  swiftmoduleDir: string | null;
  dependencies: string[];
}

export interface SdkLinkManifest {
  schemaVersion: 1;
  sdkHash: string;
  swiftSdk: string;
  targetTriple: string;
  releaseDir: string;
  sdkRootPath: string;
  swiftResourcesPath: string;
  crtObjectPath: string;
  swiftRtObjectPath: string;
  builtinsLibPath: string;
  wasmLdPath: string | null;
  moduleMapFiles: string[];
  cIncludeDirs: string[];
  compilerFlags: string[];
  stdlibLinkFlags: string[];
  modules: Record<string, SdkLinkManifestModule>;
  generatedAt: string;
}

export const SDK_LINK_MANIFEST_FILENAME = 'sdk-link-manifest.json';

const DEFAULT_WASM_STDLIB_LINK_FLAGS: readonly string[] = [
  '-lswiftCore',
  '-lswiftObservation',
  '-lswift_Concurrency',
  '-lswift_StringProcessing',
  '-lswift_RegexParser',
  '-lswiftSynchronization',
  '-lswiftWASILibc',
  '-lCoreFoundation',
  '-lFoundation',
  '-lFoundationEssentials',
  '-lFoundationInternationalization',
  '-l_FoundationICU',
  '-l_FoundationCShims',
  '-l_FoundationCollections',
  '-lwasi-emulated-getpid',
  '-lwasi-emulated-mman',
  '-lwasi-emulated-signal',
  '-lwasi-emulated-process-clocks',
  '-ldl',
  '-lc++',
  '-lc++abi',
  '-lm',
  '-lc',
];

/**
 * Captures `sdk-link-manifest.json` from a completed prebuilt `OpenPeachSDK` scratch directory.
 * Returns `null` if the SwiftWasm SDK paths or `.build/release` artifacts cannot be located.
 */
export function buildSdkLinkManifest(params: {
  sdkPackageDir: string;
  sdkHash: string;
  swiftSdk: string;
  scratchPath: string;
  compilerFlags: readonly string[];
}): SdkLinkManifest | null {
  const sdkPaths = resolveSwiftWasmSdkPaths(params.swiftSdk);
  if (!sdkPaths) return null;

  const releaseLink = fs.existsSync(path.join(params.scratchPath, 'release'))
    ? path.join(params.scratchPath, 'release')
    : path.join(params.scratchPath, sdkPaths.targetTriple || 'wasm32-unknown-wasip1', 'release');
  if (!fs.existsSync(releaseLink)) return null;
  let releaseDir: string;
  try {
    releaseDir = fs.realpathSync(releaseLink);
  } catch {
    releaseDir = releaseLink;
  }

  const modules: Record<string, SdkLinkManifestModule> = {};
  for (const modName of Object.keys(OPENPEACH_SDK_DEPENDENCY_GRAPH)) {
    const archivePath = path.join(releaseDir, `lib${modName}.a`);
    if (!fs.existsSync(archivePath)) continue;

    const objlibDir = path.join(releaseDir, `${modName}.objlib`);
    const objectFiles: string[] = [];
    if (fs.existsSync(objlibDir)) {
      for (const entry of fs.readdirSync(objlibDir).sort()) {
        if (entry.endsWith('.o') || entry.endsWith('.obj')) {
          objectFiles.push(path.join(objlibDir, entry));
        }
      }
    }

    const swiftmoduleDir = path.join(releaseDir, `${modName}.swiftmodule`);
    modules[modName] = {
      name: modName,
      archivePath,
      objectFiles,
      swiftmoduleDir: fs.existsSync(swiftmoduleDir) ? swiftmoduleDir : null,
      dependencies: [...(OPENPEACH_SDK_DEPENDENCY_GRAPH[modName] ?? [])],
    };
  }

  if (Object.keys(modules).length === 0) return null;

  const moduleMapFiles: string[] = [];
  const generatedMmDir = path.join(
    params.scratchPath,
    'out',
    'Intermediates.noindex',
    'GeneratedModuleMaps-webassembly-wasm32',
  );
  const commitMm = path.join(generatedMmDir, 'OpenPeachCommit.modulemap');
  if (fs.existsSync(commitMm)) {
    moduleMapFiles.push(commitMm);
  }

  const cIncludeDirs: string[] = [];
  const commitInclude = path.join(params.sdkPackageDir, 'Sources', 'OpenPeachCommit', 'include');
  if (fs.existsSync(commitInclude)) {
    cIncludeDirs.push(commitInclude);
  }

  return {
    schemaVersion: 1,
    sdkHash: params.sdkHash,
    swiftSdk: params.swiftSdk,
    targetTriple: sdkPaths.targetTriple,
    releaseDir,
    sdkRootPath: sdkPaths.sdkRootPath,
    swiftResourcesPath: sdkPaths.swiftResourcesPath,
    crtObjectPath: sdkPaths.crtObjectPath,
    swiftRtObjectPath: sdkPaths.swiftRtObjectPath,
    builtinsLibPath: sdkPaths.builtinsLibPath,
    wasmLdPath: resolveWasmLdBinary(),
    moduleMapFiles,
    cIncludeDirs,
    compilerFlags: [...params.compilerFlags],
    stdlibLinkFlags: [...DEFAULT_WASM_STDLIB_LINK_FLAGS],
    modules,
    generatedAt: new Date().toISOString(),
  };
}

const sdkLinkManifestCache = new Map<
  string,
  { mtimeMs: number; size: number; manifest: SdkLinkManifest }
>();

export function writeSdkLinkManifest(cacheDir: string, manifest: SdkLinkManifest): string {
  const manifestPath = path.join(cacheDir, SDK_LINK_MANIFEST_FILENAME);
  const tmpPath = `${manifestPath}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmpPath, JSON.stringify(manifest, null, 2));
  fs.renameSync(tmpPath, manifestPath);
  sdkLinkManifestCache.delete(manifestPath);
  return manifestPath;
}

export function readSdkLinkManifest(
  cacheDir: string,
  expectedSdkHash?: string,
): SdkLinkManifest | null {
  const manifestPath = path.join(cacheDir, SDK_LINK_MANIFEST_FILENAME);
  let stat: fs.Stats;
  try {
    stat = fs.statSync(manifestPath);
  } catch {
    sdkLinkManifestCache.delete(manifestPath);
    return null;
  }

  const cached = sdkLinkManifestCache.get(manifestPath);
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
    if (expectedSdkHash && cached.manifest.sdkHash !== expectedSdkHash) return null;
    if (!fs.existsSync(cached.manifest.releaseDir)) {
      sdkLinkManifestCache.delete(manifestPath);
      return null;
    }
    return cached.manifest;
  }

  try {
    const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as Partial<SdkLinkManifest>;
    if (parsed.schemaVersion !== 1) return null;
    if (!parsed.releaseDir || !fs.existsSync(parsed.releaseDir)) return null;
    if (!parsed.modules || Object.keys(parsed.modules).length === 0) return null;
    const manifest = parsed as SdkLinkManifest;
    sdkLinkManifestCache.set(manifestPath, {
      mtimeMs: stat.mtimeMs,
      size: stat.size,
      manifest,
    });
    if (expectedSdkHash && manifest.sdkHash !== expectedSdkHash) return null;
    return manifest;
  } catch {
    return null;
  }
}

export function canUseDirectSdkLink(params: {
  manifest: SdkLinkManifest | null;
  requiredSdkProducts: readonly string[];
  hasExternalDependencies: boolean;
  hasLocalPackageTargets: boolean;
  usesMacroPlugins: boolean;
  disableDirectLink?: boolean;
}): { eligible: boolean; reason?: string } {
  if (params.disableDirectLink || process.env.OPENPEACH_DISABLE_DIRECT_LINK === '1') {
    return { eligible: false, reason: 'disabled' };
  }
  if (params.hasExternalDependencies) {
    return { eligible: false, reason: 'external-spm-packages' };
  }
  if (params.hasLocalPackageTargets) {
    return { eligible: false, reason: 'local-spm-targets' };
  }
  if (params.usesMacroPlugins) {
    return { eligible: false, reason: 'macro-plugins' };
  }
  if (!params.manifest) {
    return { eligible: false, reason: 'missing-sdk-link-manifest' };
  }
  const wasmLd = params.manifest.wasmLdPath ?? resolveWasmLdBinary();
  if (!wasmLd || !isExecutableFile(wasmLd)) {
    return { eligible: false, reason: 'missing-wasm-ld' };
  }
  for (const prod of params.requiredSdkProducts) {
    const mod = params.manifest.modules[prod];
    if (!mod || !fs.existsSync(mod.archivePath)) {
      return { eligible: false, reason: `missing-archive:${prod}` };
    }
  }
  return { eligible: true };
}

/**
 * Shadow stack of a linked app. Both link paths need it spelled out: swift-driver passes
 * `-z stack-size=131072` (128 KiB), which nested SwiftUI views overflow into the app's data.
 *
 * Measured with VStack { HStack { child.padding(1) } } nested n deep (Swift 6.4.3, 2026-12-30):
 * n = 20 takes 151,128 bytes, 100 takes 693,848 and 200 takes 1,372,248. Deeper trees end in the
 * browser's own "Maximum call stack size exceeded": in Chrome after at most 1,921,352 bytes, in
 * WebKit after 2,520,936. An app whose views hold more data uses more bytes per call, so this leaves
 * three times that for the browser to report the overflow before the app's data is reached.
 */
export const SWIFTWASM_STACK_SIZE_BYTES = 8 * 1024 * 1024;

/** What `wasm-ld` needs for any app. swift-driver's stack size comes first, and it takes the last one. */
export const SDK_APP_LINKER_ARGUMENTS: readonly string[] = [
  '-z',
  `stack-size=${SWIFTWASM_STACK_SIZE_BYTES}`,
  SWIFT_TASK_EXECUTOR_LINKER_ARGUMENT,
  // OpenPeachCommit/wasi_cf_equal.c, without which comparing two Swift objects can trap.
  '--wrap=CFEqual',
];

/** What the page calls in an app: the engine's entry points, links to the app, and WebKit's if it has web views. */
export const SDK_APP_EXPORTS: readonly string[] = [
  ...Object.keys(OP_WASM_EXPORTS),
  'op_open_url',
  'op_web_view_poll',
  'op_web_view_batch',
  'op_web_view_deliver',
];

interface DirectLinkObjectState {
  sdkHash: string;
  swiftLanguageMode: 'v5' | 'v6';
  linkedSdkProducts: string[];
  cModulesKey?: string;
  files: Record<string, { sha256: string; objectPath: string }>;
}

export interface DirectLinkBuildInput {
  cacheDir: string;
  targetName: string;
  swiftcExec: string;
  manifest: SdkLinkManifest;
  stagedSwiftFiles: string[];
  requiredSdkProducts: string[];
  appLanguageMode: 'v5' | 'v6';
  /** How to compile and link against the C modules the app imports. */
  cModules?: { swiftcFlags: string[]; linkerArguments: string[]; key: string };
  outputWasmPath: string;
}

export interface DirectLinkBuildOutput {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  commandStr: string;
  wasWarmIncremental: boolean;
  recompiledFileCount: number;
  compileDurationMs: number;
  linkDurationMs: number;
  /** True if failure occurred in `wasm-ld` (eligible for SwiftPM fallback) rather than `swiftc` syntax/type errors. */
  linkerFailed: boolean;
}

function sha256FileContent(filePath: string): string {
  return createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function buildDirectCompileAndLinkPlan(input: DirectLinkBuildInput) {
  const directDir = path.join(input.cacheDir, '.direct-link');
  const objectsDir = path.join(directDir, 'objects');
  const statePath = path.join(directDir, 'state.json');
  fs.mkdirSync(objectsDir, { recursive: true });

  let prevState: DirectLinkObjectState | null = null;
  if (fs.existsSync(statePath)) {
    try {
      prevState = JSON.parse(fs.readFileSync(statePath, 'utf8')) as DirectLinkObjectState;
    } catch {
      prevState = null;
    }
  }

  const sameConfig =
    prevState !== null &&
    prevState.sdkHash === input.manifest.sdkHash &&
    prevState.swiftLanguageMode === input.appLanguageMode &&
    prevState.cModulesKey === input.cModules?.key &&
    JSON.stringify(prevState.linkedSdkProducts) === JSON.stringify(input.requiredSdkProducts);

  const fileEntries = input.stagedSwiftFiles.map((absPath) => {
    const relKey = path.relative(input.cacheDir, absPath);
    const sha256 = sha256FileContent(absPath);
    const objName = `${createHash('sha256').update(relKey).digest('hex').slice(0, 16)}.o`;
    const objectPath = path.join(objectsDir, objName);
    const prev = sameConfig ? prevState?.files[relKey] : undefined;
    const isFresh =
      prev !== undefined &&
      prev.sha256 === sha256 &&
      prev.objectPath === objectPath &&
      fs.existsSync(objectPath);
    return { absPath, relKey, sha256, objectPath, isFresh };
  });

  // If the set of files changed (file added or removed), recompile all files so
  // cross-file type references stay consistent.
  const prevKeys = prevState ? Object.keys(prevState.files).sort() : [];
  const currKeys = fileEntries.map((e) => e.relKey).sort();
  const fileSetUnchanged =
    sameConfig &&
    prevKeys.length === currKeys.length &&
    prevKeys.every((k, idx) => k === currKeys[idx]);

  const toCompile = fileSetUnchanged
    ? fileEntries.filter((e) => !e.isFresh)
    : fileEntries;

  const wasWarmIncremental =
    fileSetUnchanged &&
    toCompile.length > 0 &&
    (fileEntries.length === 1 || toCompile.length <= 2);

  const hasMainSwift = input.stagedSwiftFiles.some((f) => path.basename(f) === 'main.swift');
  const swiftVersion = input.appLanguageMode === 'v6' ? '6' : '5';
  const moduleCacheDir = path.join(input.manifest.releaseDir, '.swift-module-cache');
  fs.mkdirSync(moduleCacheDir, { recursive: true });

  const baseSwiftcFlags = [
    '-target',
    input.manifest.targetTriple,
    '-sdk',
    input.manifest.sdkRootPath,
    '-resource-dir',
    input.manifest.swiftResourcesPath,
    '-module-cache-path',
    moduleCacheDir,
    '-Osize',
    '-swift-version',
    swiftVersion,
    ...(hasMainSwift ? [] : ['-parse-as-library']),
    '-module-name',
    input.targetName,
    '-I',
    input.manifest.releaseDir,
    ...input.manifest.cIncludeDirs.flatMap((inc) => ['-I', inc]),
    ...input.manifest.moduleMapFiles.flatMap((mm) => ['-Xcc', `-fmodule-map-file=${mm}`]),
    ...(input.cModules?.swiftcFlags ?? []),
    '-Xcc',
    '-ffunction-sections',
    '-Xcc',
    '-fdata-sections',
  ];

  // Build compile command(s):
  // - Single-file app: `swiftc -c <singleFile> -o <obj>`
  // - Multi-file app: `swiftc -incremental -enable-batch-mode -j <N> -c -output-file-map <map.json> <all files...>`
  //   Removing stale `.o` files for SHA-256-changed inputs guarantees `swift-driver`
  //   recompiles every modified file even across sub-second edits while skipping
  //   unchanged files whose `.o` and `.swiftdeps` remain fresh.
  const compileCommands: string[][] = [];
  if (toCompile.length === 1 && fileEntries.length === 1) {
    compileCommands.push([
      input.swiftcExec,
      ...baseSwiftcFlags,
      '-c',
      toCompile[0]!.absPath,
      '-o',
      toCompile[0]!.objectPath,
    ]);
  } else if (toCompile.length > 0) {
    const masterSwiftDeps = path.join(directDir, 'build.swiftdeps');
    if (!fileSetUnchanged) {
      fs.rmSync(masterSwiftDeps, { force: true });
      for (const entry of fileEntries) {
        fs.rmSync(`${entry.objectPath}.swiftdeps`, { force: true });
      }
    }
    for (const entry of toCompile) {
      fs.rmSync(entry.objectPath, { force: true });
    }

    const outputFileMap: Record<string, Record<string, string>> = {
      '': {
        'swift-dependencies': masterSwiftDeps,
      },
    };
    for (const entry of fileEntries) {
      outputFileMap[entry.absPath] = {
        object: entry.objectPath,
        'swift-dependencies': `${entry.objectPath}.swiftdeps`,
      };
    }
    const mapPath = path.join(directDir, 'output-file-map.json');
    const mapJson = JSON.stringify(outputFileMap, null, 2);
    let existingMap: string | null = null;
    try {
      existingMap = fs.readFileSync(mapPath, 'utf8');
    } catch {
      existingMap = null;
    }
    if (existingMap !== mapJson) {
      fs.writeFileSync(mapPath, mapJson);
    }
    const jobs = Math.max(
      2,
      Math.min(
        typeof os.availableParallelism === 'function' ? os.availableParallelism() : os.cpus().length,
        fileEntries.length,
      ),
    );
    compileCommands.push([
      input.swiftcExec,
      ...baseSwiftcFlags,
      '-incremental',
      '-enable-batch-mode',
      '-j',
      String(jobs),
      '-c',
      '-output-file-map',
      mapPath,
      ...fileEntries.map((e) => e.absPath),
    ]);
  }

  // Link deduplicated thin archives in reverse canonical order (high-level modules before low-level leaves).
  // Thin archives contain only each module's unique .objlib/*.o instead of SwiftPM's fat transitive lib*.a.
  const sdkArchives = [...input.requiredSdkProducts]
    .reverse()
    .map((prod) => resolveDeduplicatedSdkArchive(input.manifest.modules[prod]!, input.manifest.releaseDir));

  // Also ensure OpenPeachCommit's icu_stubdata.o is linked explicitly before -l_FoundationICU
  // so wasm-ld always picks the 32-byte stub over the 34 MB icu_packaged_data.cpp.obj.
  const commitModule = input.manifest.modules.OpenPeachCommit;
  const icuStubObj = commitModule?.objectFiles.find((o) =>
    path.basename(o).toLowerCase().includes('icu_stubdata'),
  );

  // Prefer direct toolchain wasm-ld over a cached `.swiftly/bin/wasm-ld` shim when available.
  const resolvedWasmLd = resolveWasmLdBinary();
  const manifestWasmLd = input.manifest.wasmLdPath;
  const wasmLdExec =
    !manifestWasmLd ||
    (manifestWasmLd.includes(`${path.sep}.swiftly${path.sep}`) && resolvedWasmLd)
      ? (resolvedWasmLd ?? manifestWasmLd)!
      : manifestWasmLd;
  const exportArgs = SDK_APP_EXPORTS.map((sym) => `--export-if-defined=${sym}`);

  const linkCommand = [
    wasmLdExec,
    '-m',
    'wasm32',
    `-L${path.join(input.manifest.swiftResourcesPath, 'wasi')}`,
    `-L${path.join(input.manifest.sdkRootPath, 'lib', 'wasm32-wasip1')}`,
    input.manifest.crtObjectPath,
    input.manifest.swiftRtObjectPath,
    ...fileEntries.map((e) => e.objectPath),
    ...(icuStubObj && fs.existsSync(icuStubObj) ? [icuStubObj] : []),
    ...sdkArchives,
    ...(input.cModules?.linkerArguments ?? []),
    ...input.manifest.stdlibLinkFlags,
    input.manifest.builtinsLibPath,
    '--error-limit=20',
    '--global-base=4096',
    '--table-base=4096',
    ...SDK_APP_LINKER_ARGUMENTS,
    '--gc-sections',
    '--strip-all',
    // Object files pad every address to 5 bytes. wasm-opt does this too, but doesn't run on an edit:
    // a small app then took 23,418,948 bytes instead of 21,354,797, and no less time to link.
    '--compress-relocations',
    ...exportArgs,
    '-o',
    input.outputWasmPath,
  ];

  const nextState: DirectLinkObjectState = {
    sdkHash: input.manifest.sdkHash,
    swiftLanguageMode: input.appLanguageMode,
    linkedSdkProducts: [...input.requiredSdkProducts],
    ...(input.cModules ? { cModulesKey: input.cModules.key } : {}),
    files: Object.fromEntries(
      fileEntries.map((e) => [e.relKey, { sha256: e.sha256, objectPath: e.objectPath }]),
    ),
  };

  const commitState = () => {
    const tmp = `${statePath}.tmp.${process.pid}.${Date.now()}`;
    fs.writeFileSync(tmp, JSON.stringify(nextState, null, 2));
    fs.renameSync(tmp, statePath);
  };

  return {
    compileCommands,
    linkCommand,
    wasWarmIncremental,
    recompiledFileCount: toCompile.length,
    commitState,
  };
}

export function compileAndLinkDirectSync(
  input: DirectLinkBuildInput,
  cwd: string,
): DirectLinkBuildOutput {
  const plan = buildDirectCompileAndLinkPlan(input);
  const stdoutParts: string[] = [];
  const stderrParts: string[] = [];

  const compileStarted = performance.now();
  for (const cmd of plan.compileCommands) {
    const proc = Bun.spawnSync(cmd, { cwd, stdout: 'pipe', stderr: 'pipe' });
    const out = new TextDecoder().decode(proc.stdout);
    const err = new TextDecoder().decode(proc.stderr);
    if (out) stdoutParts.push(out);
    if (err) stderrParts.push(err);
    if (proc.exitCode !== 0) {
      return {
        exitCode: proc.exitCode,
        stdout: stdoutParts.join('\n'),
        stderr: stderrParts.join('\n'),
        commandStr: cmd.join(' '),
        wasWarmIncremental: plan.wasWarmIncremental,
        recompiledFileCount: plan.recompiledFileCount,
        compileDurationMs: performance.now() - compileStarted,
        linkDurationMs: 0,
        linkerFailed: false,
      };
    }
  }
  const compileDurationMs = performance.now() - compileStarted;

  fs.mkdirSync(path.dirname(input.outputWasmPath), { recursive: true });
  const linkStarted = performance.now();
  const linkProc = Bun.spawnSync(plan.linkCommand, { cwd, stdout: 'pipe', stderr: 'pipe' });
  const linkDurationMs = performance.now() - linkStarted;
  const linkOut = new TextDecoder().decode(linkProc.stdout);
  const linkErr = new TextDecoder().decode(linkProc.stderr);
  if (linkOut) stdoutParts.push(linkOut);
  if (linkErr) stderrParts.push(linkErr);

  if (linkProc.exitCode === 0) {
    plan.commitState();
  }

  return {
    exitCode: linkProc.exitCode,
    stdout: stdoutParts.join('\n'),
    stderr: stderrParts.join('\n'),
    commandStr: plan.linkCommand.join(' '),
    wasWarmIncremental: plan.wasWarmIncremental,
    recompiledFileCount: plan.recompiledFileCount,
    compileDurationMs,
    linkDurationMs,
    linkerFailed: linkProc.exitCode !== 0,
  };
}

export async function compileAndLinkDirectAsync(
  input: DirectLinkBuildInput,
  cwd: string,
): Promise<DirectLinkBuildOutput> {
  const plan = buildDirectCompileAndLinkPlan(input);
  const stdoutParts: string[] = [];
  const stderrParts: string[] = [];

  const compileStarted = performance.now();
  for (const cmd of plan.compileCommands) {
    const proc = Bun.spawn(cmd, { cwd, stdout: 'pipe', stderr: 'pipe' });
    const [out, err, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    if (out) stdoutParts.push(out);
    if (err) stderrParts.push(err);
    if (exitCode !== 0) {
      return {
        exitCode,
        stdout: stdoutParts.join('\n'),
        stderr: stderrParts.join('\n'),
        commandStr: cmd.join(' '),
        wasWarmIncremental: plan.wasWarmIncremental,
        recompiledFileCount: plan.recompiledFileCount,
        compileDurationMs: performance.now() - compileStarted,
        linkDurationMs: 0,
        linkerFailed: false,
      };
    }
  }
  const compileDurationMs = performance.now() - compileStarted;

  fs.mkdirSync(path.dirname(input.outputWasmPath), { recursive: true });
  const linkStarted = performance.now();
  const linkProc = Bun.spawn(plan.linkCommand, { cwd, stdout: 'pipe', stderr: 'pipe' });
  const [linkOut, linkErr, linkExit] = await Promise.all([
    new Response(linkProc.stdout).text(),
    new Response(linkProc.stderr).text(),
    linkProc.exited,
  ]);
  const linkDurationMs = performance.now() - linkStarted;
  if (linkOut) stdoutParts.push(linkOut);
  if (linkErr) stderrParts.push(linkErr);

  if (linkExit === 0) {
    plan.commitState();
  }

  return {
    exitCode: linkExit,
    stdout: stdoutParts.join('\n'),
    stderr: stderrParts.join('\n'),
    commandStr: plan.linkCommand.join(' '),
    wasWarmIncremental: plan.wasWarmIncremental,
    recompiledFileCount: plan.recompiledFileCount,
    compileDurationMs,
    linkDurationMs,
    linkerFailed: linkExit !== 0,
  };
}
