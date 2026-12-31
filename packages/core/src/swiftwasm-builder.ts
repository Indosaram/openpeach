/**
 * Universal Incremental SwiftWasm Package Generator & Compiler Wrapper
 *
 * Consumes `scanSwiftUIProject(dir)`, generates an ephemeral SwiftPM package
 * inside `<workspaceRoot>/.build/swiftwasm-cache/<project-hash>/` linking the
 * scanned Swift sources (with `@main` cleanly stripped in the ephemeral copy),
 * OpenPeach's clean-room `SwiftUI` / `MapKit` / `CoreLocation` SDK modules,
 * an auto-generated `WasmBridge.swift`, and bundled JSON resources, and
 * compiles to a browser-ready `.wasm` binary with SHA-256 incremental caching.
 *
 * NEVER modifies the source project directory (e.g. `external-apps/`).
 */

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  scanAssetCatalog,
  scanSwiftUIProject,
  type ScanSwiftProjectOptions,
  type ScannedAssetColorset,
  type ScannedAssetImageset,
  type ScannedSwiftPackageDependency,
  type ScannedSwiftUIProject,
  type SwiftPackageDiagnostic,
  type SwiftPipeline,
} from './swiftui-project-scanner.ts';
import {
  aggregateSwiftMissingApis,
  buildRustFfiCrateToWasm,
  probeSwiftWasm64Support,
  type SwiftMissingApiReport,
  type SwiftWasm64ProbeResult,
} from './xcode-workspace.ts';
import {
  appendWasmAppEntrySection,
  appendWasmCustomSection,
  encodeWasmAppEntrySection,
} from './swiftwasm-runtime.ts';
import { C_MODULE_INTERFACE_SECTION } from './c-module-interface.ts';
import { runStepsAsync, runStepsSync, type Steps } from './command-steps.ts';
import { SWIFT_TASK_EXECUTOR } from './swift-task-executor.ts';
import { lowerBlocks, lowerDarwin, lowerSelectors, usesDarwin } from './swift-objc-lowering.ts';
import {
  prepareSwiftPackages,
  rejectFailedSwiftPackages,
  type PackageSources,
  type PrepareSwiftPackagesInput,
} from './swift-package-library.ts';
import {
  prepareCModules,
  type CLibraryMode,
  type CModuleHostProgram,
  type PreparedCModules,
  type PrepareCModulesInput,
} from './c-module-library.ts';
import {
  buildSdkLinkManifest,
  canUseDirectSdkLink,
  compileAndLinkDirectAsync,
  compileAndLinkDirectSync,
  detectMacroPluginUsage,
  extractSwiftImports,
  normalizeWasmOptMode,
  OPENPEACH_SDK_DEPENDENCY_GRAPH,
  readSdkLinkManifest,
  resolveRequiredOpenPeachSdkProducts,
  resolveSwiftlyToolchainBinDir,
  resolveWasmLdBinary,
  resolveSwiftWasmSdkPaths,
  resolveWasmOptBinary,
  runWasmOptAsync,
  runWasmOptSync,
  SDK_LINK_MANIFEST_FILENAME,
  SDK_APP_EXPORTS,
  SDK_APP_LINKER_ARGUMENTS,
  WASM_OPT_OZ_FLAGS,
  writeSdkLinkManifest,
  type DirectLinkBuildInput,
  type SdkLinkManifest,
  type WasmOptMode,
} from './swiftwasm-shrink.ts';
import { generateAssetSymbolsSwift } from './xcassets-codegen.ts';
import {
  liftXcframeworkArm64ToWasm,
  type Arm64LiftResult,
} from './arm64-wasm-lifter.ts';
import {
  analyzeEmbeddedSwiftEligibility,
  canUseEmbeddedSwift,
  detectEmbeddedSwiftIncompatibilities,
  EMBEDDED_SWIFT_SDK,
  generateEmbeddedPackageSwift,
  isEmbeddedSwiftSdkAvailable,
  normalizeEmbeddedMode,
  normalizeSwiftWasmProfile,
  selectSwiftWasmProfile,
  validateEmbeddedWasmCAbiBoundary,
  type EmbeddedCompatibilityReport,
  type EmbeddedFallbackCode,
  type EmbeddedFallbackDiagnostic,
  type EmbeddedProfileSelectionResult,
  type EmbeddedSwiftMode,
  type SwiftWasmBuildProfile,
} from './swiftwasm-embedded.ts';

export {
  analyzeEmbeddedSwiftEligibility,
  buildSdkLinkManifest,
  canUseDirectSdkLink,
  canUseEmbeddedSwift,
  detectEmbeddedSwiftIncompatibilities,
  detectMacroPluginUsage,
  EMBEDDED_SWIFT_SDK,
  extractSwiftImports,
  isEmbeddedSwiftSdkAvailable,
  normalizeEmbeddedMode,
  normalizeSwiftWasmProfile,
  OPENPEACH_SDK_DEPENDENCY_GRAPH,
  readSdkLinkManifest,
  resolveRequiredOpenPeachSdkProducts,
  resolveWasmLdBinary,
  resolveWasmOptBinary,
  SDK_LINK_MANIFEST_FILENAME,
  selectSwiftWasmProfile,
  validateEmbeddedWasmCAbiBoundary,
  WASM_OPT_OZ_FLAGS,
  type EmbeddedCompatibilityReport,
  type EmbeddedFallbackCode,
  type EmbeddedFallbackDiagnostic,
  type EmbeddedProfileSelectionResult,
  type EmbeddedSwiftMode,
  type SdkLinkManifest,
  type SwiftWasmBuildProfile,
  type WasmOptMode,
};

const DEFAULT_WORKSPACE_ROOT = path.resolve(import.meta.dir, '../../..');
const DEFAULT_SWIFT_SDK = 'swift-6.4.3-RELEASE_wasm';
// v3: artifacts cached before sources were hashed as staged may hold another revision's code.
const BRIDGE_GENERATOR_VERSION = 'openpeach-swiftwasm-bridge-v3';
const TARGET_NAME = 'OpenPeachWasmApp';

export const OPENPEACH_SDK_PRODUCTS = [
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
] as const;

export const DEFAULT_OPENPEACH_SDK_COMPILER_FLAGS = [
  '-c',
  'release',
  '-Xswiftc',
  '-Osize',
  '-Xcc',
  '-ffunction-sections',
  '-Xcc',
  '-fdata-sections',
] as const;

export const SHARED_SWIFTWASM_CACHE_ENV = 'OPENPEACH_SWIFTWASM_CACHE_DIR';
export const DEFAULT_SWIFTWASM_COMPILER_FLAGS = [
  '-c',
  'release',
  '-Xswiftc',
  '-Osize',
  '-Xcc',
  '-ffunction-sections',
  '-Xcc',
  '-fdata-sections',
  '-Xlinker',
  '--gc-sections',
  '-Xlinker',
  '--strip-all',
] as const;

export interface BuildLockOptions {
  /** Maximum time to wait for an active lock before throwing (ms). Defaults to 180_000. */
  timeoutMs?: number;
  /**
   * Heartbeat age after which a lock whose holder cannot be probed (another host, or no PID
   * recorded) is considered stale (ms). A holder on this host whose PID is alive always keeps
   * the lock regardless of age. Defaults to 120_000.
   */
  staleMs?: number;
  /** Initial polling interval between lock acquisition attempts (ms); backs off up to 250ms. Defaults to 25. */
  pollIntervalMs?: number;
  /** Optional build identifier recorded inside the lock metadata file. */
  buildKey?: string;
}

export interface BuildLockHandle {
  lockPath: string;
  pid: number;
  acquiredAt: number;
  recoveredStaleLock: boolean;
  /** Refreshes the lock heartbeat (mtime). Also runs on a timer while the event loop is free. */
  refresh: () => void;
  release: () => void;
}

export interface SwiftWasmContentHashInput {
  /** Deterministic SHA-256 of the scanned Swift source files (or explicit file map). */
  sourceSha256?: string;
  /** Optional explicit map of relative Swift source path -> file contents. */
  swiftSources?: Record<string, string>;
  /** Generated or project `Package.swift` manifest content. */
  packageSwift: string;
  /** SwiftWasm SDK identifier. */
  swiftSdk: string;
  /** Compiler flags passed to `swift build`. */
  compilerFlags: readonly string[];
  /** Optional OpenPeach SDK/toolchain hash. */
  toolchainHash?: string;
}

export type SwiftLanguageMode = 'v5' | 'v6';

export interface AppleFrameworkTargetSpec {
  name: string;
  dependencies: string[];
  usesMacroPlugin?: boolean;
  macroPluginModules?: string[];
}

export interface DiscoveredSdkTarget extends AppleFrameworkTargetSpec {
  sourceDir: string;
  swiftFiles: string[];
  isOptional: boolean;
}

export const CORE_SDK_TARGETS: readonly AppleFrameworkTargetSpec[] = [
  { name: 'CoreLocation', dependencies: [] },
  { name: 'SwiftUI', dependencies: [] },
  { name: 'MapKit', dependencies: ['CoreLocation', 'SwiftUI'] },
  { name: 'LocalAuthentication', dependencies: [] },
];

export const OPTIONAL_APPLE_FRAMEWORK_TARGETS: readonly AppleFrameworkTargetSpec[] = [
  {
    name: 'SwiftData',
    dependencies: ['SwiftUI'],
    usesMacroPlugin: true,
    macroPluginModules: ['OpenPeachSwiftDataMacros'],
  },
  { name: 'Charts', dependencies: ['SwiftUI'] },
  { name: 'PhotosUI', dependencies: ['SwiftUI'] },
  { name: 'AVKit', dependencies: ['SwiftUI'] },
  { name: 'CoreMotion', dependencies: [] },
  { name: 'CoreBluetooth', dependencies: [] },
  { name: 'UniformTypeIdentifiers', dependencies: [] },
  { name: 'OSLog', dependencies: [] },
  { name: 'os', dependencies: ['OSLog'] },
  { name: 'Combine', dependencies: [] },
  { name: 'StoreKit', dependencies: ['SwiftUI'] },
  { name: 'AuthenticationServices', dependencies: ['SwiftUI'] },
  { name: 'WeatherKit', dependencies: ['CoreLocation'] },
  { name: 'ActivityKit', dependencies: ['UserNotifications'] },
  { name: 'AppIntents', dependencies: ['SwiftUI'] },
  { name: 'WidgetKit', dependencies: ['SwiftUI', 'AppIntents', 'ActivityKit'] },
  { name: 'AVFoundation', dependencies: ['OpenPeachFoundation'] },
  { name: 'Speech', dependencies: ['OpenPeachFoundation', 'AVFoundation'] },
  { name: 'Network', dependencies: ['OpenPeachFoundation'] },
  { name: 'WebKit', dependencies: ['UIKit'] },
  { name: 'UserNotifications', dependencies: [] },
  { name: 'SpriteKit', dependencies: ['OpenPeachFoundation', 'CoreGraphics', 'QuartzCore', 'UIKit', 'SwiftUI', 'OpenPeachCommit'] },
];

export interface SwiftCompilerDiagnostic {
  file: string;
  line: number;
  column: number;
  severity: 'error' | 'warning' | 'note';
  message: string;
}

export class SwiftWasmBuildError extends Error {
  /** Compiler exit code, or `null` when the process was terminated by a signal (e.g. timeout kill). */
  readonly exitCode: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly diagnostics: SwiftCompilerDiagnostic[];
  readonly command: string;
  readonly projectDir: string;
  readonly cacheDir: string;
  /** Structured missing-module and missing-API summary parsed from Swift compiler stderr. */
  readonly missingApiReport?: SwiftMissingApiReport;
  /** Persisted full compile log file path under `~/.openpeach/logs/`, when writable. */
  readonly compileLogPath?: string;

  constructor(params: {
    message: string;
    exitCode: number | null;
    stdout: string;
    stderr: string;
    diagnostics: SwiftCompilerDiagnostic[];
    command: string;
    projectDir: string;
    cacheDir: string;
    missingApiReport?: SwiftMissingApiReport;
    compileLogPath?: string;
  }) {
    super(params.message);
    this.name = 'SwiftWasmBuildError';
    this.exitCode = params.exitCode;
    this.stdout = params.stdout;
    this.stderr = params.stderr;
    this.diagnostics = params.diagnostics;
    this.command = params.command;
    this.projectDir = params.projectDir;
    this.cacheDir = params.cacheDir;
    this.missingApiReport = params.missingApiReport;
    this.compileLogPath = params.compileLogPath;
  }
}

function persistSwiftCompileLog(
  appLabel: string,
  command: string,
  stdout: string,
  stderr: string,
  env: Record<string, string | undefined> = process.env
): string | undefined {
  try {
    const baseHome = env.OPENPEACH_HOME?.trim() || path.join(os.homedir(), '.openpeach');
    const logsDir = path.join(baseHome, 'logs');
    fs.mkdirSync(logsDir, { recursive: true });
    const safeApp = (appLabel || 'app').replace(/[^A-Za-z0-9._-]+/g, '-').slice(0, 48);
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const logPath = path.join(logsDir, `swift-compile-${safeApp}-${stamp}-${process.pid}.log`);
    const body = [
      `# OpenPeach SwiftWasm Compile Log`,
      `# Command: ${command}`,
      `# Timestamp: ${new Date().toISOString()}`,
      '',
      '=== STDERR ===',
      stderr || '(empty)',
      '',
      '=== STDOUT ===',
      stdout || '(empty)',
      '',
    ].join('\n');
    fs.writeFileSync(logPath, body, 'utf8');
    return logPath;
  } catch {
    return undefined;
  }
}

export interface BuildOpenPeachSdkOptions {
  /** Override OpenPeach workspace root (defaults to repo root). */
  workspaceRoot?: string;
  /** Override shared content-hashed cache directory (defaults to `OPENPEACH_SWIFTWASM_CACHE_DIR` or `<workspaceRoot>/.openpeach-cache/swiftwasm`). */
  sharedCacheDir?: string;
  /** Override Swift SDK identifier (defaults to `swift-6.4.3-RELEASE_wasm`). */
  swiftSdk?: string;
  /** Optional extra compiler flags included in both `swift build` and the SDK content hash. */
  compilerFlags?: string[];
  /** Force full SDK rebuild even when the content-hashed prebuilt cache matches. */
  forceRebuild?: boolean;
  /** Cross-process lock acquisition timeout (ms). */
  lockTimeoutMs?: number;
  /** Age threshold for stale lock recovery (ms). */
  staleLockMs?: number;
}

export interface OpenPeachSdkPrebuiltResult {
  sdkPackageDir: string;
  sdkHash: string;
  cacheDir: string;
  scratchPath: string;
  swiftSdk: string;
  products: string[];
  /** Path to generated `sdk-link-manifest.json` for direct `swiftc` + `wasm-ld` incremental linking. */
  linkManifestPath?: string;
  cacheHit: boolean;
  durationMs: number;
}

export interface BuildSwiftWasmOptions {
  /** Override OpenPeach workspace root (defaults to repo root). */
  workspaceRoot?: string;
  /** Override ephemeral SwiftPM build root directory (defaults to `<workspaceRoot>/.build/swiftwasm-cache`). */
  cacheRoot?: string;
  /** Override shared content-hashed `.wasm` cache directory (defaults to `OPENPEACH_SWIFTWASM_CACHE_DIR` or `<workspaceRoot>/.openpeach-cache/swiftwasm`). */
  sharedCacheDir?: string;
  /** Optional output `.wasm` path to copy the compiled binary to. */
  outWasmPath?: string;
  /** Force full rebuild even when the SHA-256 cache matches. */
  forceRebuild?: boolean;
  /** Override Swift SDK identifier (defaults to `swift-6.4.3-RELEASE_wasm`). */
  swiftSdk?: string;
  /** Optional Phase B opt-in build profile (`'full'` default, or `'embedded'` for `swift-6.4.3-RELEASE_wasm-embedded`). */
  profile?: SwiftWasmBuildProfile;
  /**
   * Phase B Embedded Swift selection mode (`'off' | 'auto' | 'force'`).
   * Honors `OPENPEACH_EMBEDDED_MODE` when omitted; defaults to `'off'` to preserve
   * Phase A `OpenPeachSDK` compatibility for existing callers/tests.
   */
  embeddedMode?: EmbeddedSwiftMode;
  /** Override detected Swift language mode for the app target (`'v5'` or `'v6'`). */
  swiftLanguageMode?: SwiftLanguageMode;
  /** Optional explicit pipeline override (`'framework'`). */
  pipeline?: SwiftPipeline;
  /** Optional environment map passed to scanner. */
  env?: Record<string, string | undefined>;
  /** Optional Xcode scheme name (`.xcscheme`) to select project/target/configuration. */
  scheme?: string;
  /** Optional explicit Xcode native target name override. */
  target?: string;
  /** Optional Xcode build configuration override (e.g. `Debug`, `Release`). */
  configuration?: string;
  /** Prefer `wasm64-unknown-wasip1` when a wasm64 Swift SDK is installed (Epic 3.2). */
  preferWasm64?: boolean;
  /** Attempt ARM64 -> Wasm lifting fallback for binary `.xcframework` targets without Swift source (default: true). */
  liftBinaryTargets?: boolean;
  /** Optional extra compiler flags included in both `swift build` and the content hash. */
  compilerFlags?: string[];
  /** Post-link `wasm-opt -Oz` optimization policy (`'auto'` runs on cold/full builds, skips on warm 1-file incremental rebuilds; `'oz'`/true always runs; `'off'`/false disables). */
  wasmOpt?: boolean | WasmOptMode;
  /** Disable direct `swiftc` + `wasm-ld` manifest linking and force SwiftPM. */
  disableDirectLink?: boolean;
  /**
   * How libraries behind the app's C modules reach it: linked into the `.wasm`, or hosted next to
   * the dev server (defaults to `OPENPEACH_C_LIBRARIES`, then `'auto'`: linked in when they compile).
   */
  cLibraries?: CLibraryMode;
  /** Cross-process lock acquisition timeout (ms). */
  lockTimeoutMs?: number;
  /** Age threshold for stale lock recovery (ms). */
  staleLockMs?: number;
}

export interface ExternalPackageCompatibilityRule {
  /** Canonical lowercase SwiftPM package identities matched by this rule. */
  identities: string[];
  /** Optional product names matched by this rule (case-insensitive). */
  products?: string[];
  /** `'shim'` maps to an available OpenPeach local SDK target; `'skip'` skips with structured warning. */
  action: 'shim' | 'skip';
  /** Local OpenPeach SDK target name when `action === 'shim'`. */
  shimTarget?: string;
  /** Human-readable explanation included in structured diagnostics. */
  reason: string;
}

export const KNOWN_INCOMPATIBLE_SWIFT_PACKAGES: readonly ExternalPackageCompatibilityRule[] = [
  {
    identities: ['sparkle'],
    products: ['Sparkle'],
    action: 'skip',
    reason: 'Sparkle is a macOS-only binary framework incompatible with SwiftWasm/WASI.',
  },
  {
    identities: ['firebase-ios-sdk'],
    products: [
      'FirebaseCore',
      'FirebaseAnalytics',
      'FirebaseAuth',
      'FirebaseFirestore',
      'FirebaseCrashlytics',
      'FirebaseMessaging',
    ],
    action: 'skip',
    reason: 'Firebase iOS SDK depends on Apple-only binary XCFrameworks and Objective-C runtimes.',
  },
  {
    identities: ['swift-package-manager-google-mobile-ads', 'googlemobileads'],
    products: ['GoogleMobileAds'],
    action: 'skip',
    reason: 'GoogleMobileAds is an iOS-only binary XCFramework incompatible with SwiftWasm/WASI.',
  },
  {
    identities: ['realm-swift', 'realm-core'],
    products: ['RealmSwift', 'Realm'],
    action: 'skip',
    reason: 'RealmSwift requires native Apple C++/Objective-C binary targets unsupported on WASI.',
  },
  {
    identities: ['sentry-cocoa'],
    products: ['Sentry'],
    action: 'skip',
    reason: 'Sentry Cocoa relies on Apple Mach/Objective-C crash reporting APIs unsupported on WASI.',
  },
  {
    identities: ['lottie-ios'],
    products: ['Lottie'],
    action: 'skip',
    reason: 'lottie-ios depends on UIKit/AppKit CoreAnimation APIs unavailable in SwiftWasm.',
  },
  {
    identities: ['kingfisher'],
    products: ['Kingfisher'],
    action: 'skip',
    reason: 'Kingfisher depends on UIKit/AppKit/ImageIO APIs unavailable in SwiftWasm.',
  },
  {
    identities: ['sdwebimage', 'sdwebimageswiftui'],
    products: ['SDWebImage', 'SDWebImageSwiftUI'],
    action: 'skip',
    reason: 'SDWebImage depends on Objective-C/UIKit image decoders unavailable in SwiftWasm.',
  },
  {
    identities: ['snapkit'],
    products: ['SnapKit'],
    action: 'skip',
    reason: 'SnapKit depends on UIKit/AppKit AutoLayout APIs unavailable in SwiftWasm.',
  },
  {
    identities: ['alamofire'],
    products: ['Alamofire'],
    action: 'skip',
    reason: 'Alamofire depends on Darwin URLSession/CFNetwork APIs unavailable in SwiftWasm.',
  },
  {
    identities: ['purchases-ios'],
    products: ['RevenueCat'],
    action: 'skip',
    reason: 'RevenueCat depends on Apple StoreKit APIs unavailable in SwiftWasm.',
  },
  {
    identities: ['facebook-ios-sdk'],
    products: ['FacebookCore', 'FacebookLogin'],
    action: 'skip',
    reason: 'Facebook iOS SDK depends on UIKit/Objective-C APIs unavailable in SwiftWasm.',
  },
  {
    identities: ['swift-charts', 'charts'],
    products: ['Charts'],
    action: 'shim',
    shimTarget: 'Charts',
    reason: 'Mapped Charts dependency to OpenPeach built-in clean-room Charts SDK target.',
  },
  {
    identities: ['swiftdata'],
    products: ['SwiftData'],
    action: 'shim',
    shimTarget: 'SwiftData',
    reason: 'Mapped SwiftData dependency to OpenPeach built-in clean-room SwiftData SDK target.',
  },
];

export interface ResolvedSwiftPackageEntry {
  identity: string;
  url: string;
  /** Exact SwiftPM `.package(...)` declaration line emitted into ephemeral `Package.swift`. */
  packageClause: string;
  pinningStrategy: 'resolved-revision' | 'resolved-version' | 'manifest-requirement' | 'local-path';
  revision?: string;
  version?: string;
  branch?: string;
  /** Traits the project asks for, instead of the package's default ones. */
  traits?: string[];
  products: Array<{ name: string; package: string }>;
}

export interface ResolvedExternalDependenciesResult {
  emittedDependencies: ResolvedSwiftPackageEntry[];
  skippedDependencies: ScannedSwiftPackageDependency[];
  shimmedDependencies: Array<{
    dependency: ScannedSwiftPackageDependency;
    shimTarget: string;
  }>;
  diagnostics: SwiftPackageDiagnostic[];
}

export interface DiscoveredLocalSwiftPackageTarget {
  /** SwiftPM library target name (e.g. `FoodTruckKit`, `BackyardBirdsData`). */
  name: string;
  /** Absolute path to the local package directory containing `Package.swift`. */
  packageDir: string;
  /** Absolute path to the local `Package.swift` manifest file. */
  manifestPath: string;
  /** Absolute path to the resolved source root directory for this target. */
  sourceDir: string;
  /** Sorted absolute paths of `.swift` files belonging to this target. */
  swiftFiles: string[];
  /** Dependencies on other discovered local library targets. */
  localDependencies: string[];
  /** Raw target/product dependency names parsed from `Package.swift`. */
  rawDependencies: string[];
  /** Detected Swift language mode (`'v5'` or `'v6'`) for this local package. */
  languageMode: SwiftLanguageMode;
  /** Of a target in C or C++, which has no Swift files: the folder with its module's headers. */
  publicHeadersPath?: string;
  settings?: PackageSources['settings'];
}

export interface StagedSwiftSourceEntry {
  absSrc: string;
  relPosix: string;
  stagedRelPosix: string;
}

export interface PreparedEphemeralSwiftWasmPackage {
  projectDir: string;
  projectHash: string;
  cacheDir: string;
  packageSwiftPath: string;
  packageSwiftContent: string;
  discoveredTargets: DiscoveredSdkTarget[];
  localPackageTargets: DiscoveredLocalSwiftPackageTarget[];
  appLanguageMode: SwiftLanguageMode;
  pipeline: SwiftPipeline;
  /** Pruned OpenPeachSDK products linked for framework builds (transitive closure of app imports). */
  linkedSdkProducts?: string[];
  resolvedExternalDependencies: ResolvedExternalDependenciesResult;
  resourceFiles: Record<string, string>;
  scan: ScannedSwiftUIProject;
}

export type SwiftWasmBuildOptions = BuildSwiftWasmOptions;
export type SwiftWasmResolvedProfile = 'standard' | 'embedded';

export interface SwiftWasmBuildResult {
  projectDir: string;
  projectHash: string;
  cacheDir: string;
  wasmPath: string;
  wasmBytesSize: number;
  cacheHit: boolean;
  durationMs: number;
  sourceSha256: string;
  toolchainHash: string;
  buildKey: string;
  /** Content-addressed SHA-256 hash across Swift sources, Package.swift, toolchain, and compiler flags. */
  contentHash: string;
  /** Shared disk cache path (`<sharedCacheDir>/<contentHash>.wasm`). */
  sharedCachePath: string;
  appStructName: string | null;
  rootViewName: string | null;
  pipeline: SwiftPipeline;
  /** Prebuilt `swift/OpenPeachSDK` cache directory used when `pipeline === 'framework'`. */
  sdkPrebuiltCacheDir?: string;
  /** Path to `sdk-link-manifest.json` when available for framework builds. */
  sdkLinkManifestPath?: string;
  /** Pruned OpenPeachSDK module closure linked into this build (`pipeline === 'framework'`). */
  linkedSdkProducts?: string[];
  /** Linking backend used for this build (`'direct-manifest'`, `'swiftpm'`, or `'cache'`). */
  linkMode?: 'direct-manifest' | 'swiftpm' | 'cache';
  /** Whether post-link `wasm-opt -Oz` ran on this build output. */
  wasmOptApplied?: boolean;
  /** Effective SwiftWasm build profile that produced the `.wasm` (`'full'` or `'embedded'`). */
  buildProfile?: SwiftWasmBuildProfile;
  /** Resolved high-level profile (`'standard'` for Phase A OpenPeachSDK, `'embedded'` for Phase B Embedded Swift). */
  resolvedProfile?: SwiftWasmResolvedProfile;
  /** Requested SwiftWasm build profile (`'full'` or `'embedded'`). */
  requestedProfile?: SwiftWasmBuildProfile;
  /** Human-readable reason populated when Embedded Swift (`embeddedMode: 'auto'` or `profile: 'embedded'`) fell back cleanly to Phase A `'standard'`. */
  embeddedFallbackReason?: string;
  /** Structured diagnostic populated when `profile: 'embedded'` or `embeddedMode: 'auto'` fell back cleanly to Phase A `'full'`. */
  embeddedFallbackDiagnostic?: EmbeddedFallbackDiagnostic;
  scan: ScannedSwiftUIProject;
  /** Map of JSON resource filename -> absolute path in cache resources dir. */
  resourceFiles: Record<string, string>;
  /** Discovered OpenPeach SDK & optional Apple-framework target names linked into this build. */
  discoveredSdkTargets: string[];
  /** Swift language mode applied to the compiled app executable target. */
  appLanguageMode: SwiftLanguageMode;
  /** Resolved external SwiftPM dependencies emitted/shimmed/skipped in ephemeral Package.swift. */
  resolvedExternalDependencies: ResolvedExternalDependenciesResult;
  /** Structured diagnostics from scanning and resolving external SwiftPM dependencies. */
  packageDiagnostics: SwiftPackageDiagnostic[];
  /** Libraries behind the app's C modules, when it imports any. */
  cModules?: SwiftWasmCModules;
}

export interface SwiftWasmCModules {
  libraries: PreparedCModules['libraries'];
  /** Program the dev server has to run for this app (`CModuleHost`), or `null` when it needs none. */
  hostProgram: CModuleHostProgram | null;
  /** Functions the bridge to the hosted library can't carry; the app throws when it calls one. */
  unsupportedFunctions: Array<{ name: string; reason: string }>;
}

function describeCModules({ libraries, hosted }: PreparedCModules): SwiftWasmCModules {
  return {
    libraries,
    hostProgram: hosted?.program ?? null,
    unsupportedFunctions: (hosted?.interface.functions ?? []).flatMap((fn) =>
      'unsupported' in fn ? [{ name: fn.name, reason: fn.unsupported }] : []
    ),
  };
}

interface CacheMeta {
  buildKey: string;
  sourceSha256: string;
  toolchainHash: string;
  bridgeVersion: string;
  swiftSdk: string;
  appStructName: string | null;
  rootViewName: string | null;
  wasmBytesSize: number;
  builtAt: string;
}

function sha256Hex(input: string | Buffer | Uint8Array): string {
  return createHash('sha256').update(input).digest('hex');
}

/**
 * Resolves the shared content-hashed SwiftWasm disk cache directory.
 * Precedence: explicit `options.sharedCacheDir` > `OPENPEACH_SWIFTWASM_CACHE_DIR` env > `<workspaceRoot>/.openpeach-cache/swiftwasm`.
 */
export function resolveSharedSwiftWasmCacheDir(
  workspaceRoot: string = DEFAULT_WORKSPACE_ROOT,
  options: string | { sharedCacheDir?: string; env?: Record<string, string | undefined> } = {}
): string {
  const normalized = typeof options === 'string' ? { sharedCacheDir: options } : options;
  if (normalized.sharedCacheDir && normalized.sharedCacheDir.trim().length > 0) {
    return path.resolve(normalized.sharedCacheDir);
  }
  const env = normalized.env ?? process.env;
  const envDir = env[SHARED_SWIFTWASM_CACHE_ENV];
  if (envDir && envDir.trim().length > 0) {
    return path.resolve(envDir);
  }
  return path.resolve(workspaceRoot, '.openpeach-cache/swiftwasm');
}

/**
 * Computes a deterministic SHA-256 content hash across Swift source files,
 * `Package.swift` manifest content, Swift SDK, compiler flags, and toolchain hash.
 */
export function computeSwiftWasmContentHash(input: SwiftWasmContentHashInput): string {
  const hash = createHash('sha256');
  hash.update(`bridge:${BRIDGE_GENERATOR_VERSION}\n`);
  hash.update(`sdk:${input.swiftSdk}\n`);
  if (input.toolchainHash) {
    hash.update(`toolchain:${input.toolchainHash}\n`);
  }
  hash.update(`flags:${JSON.stringify([...input.compilerFlags])}\n`);
  hash.update(`packageSwift:${sha256Hex(input.packageSwift)}\n`);
  if (input.swiftSources) {
    const keys = Object.keys(input.swiftSources).sort();
    for (const relPath of keys) {
      hash.update(`src:${relPath}:${sha256Hex(input.swiftSources[relPath]!)}\n`);
    }
  } else if (input.sourceSha256) {
    hash.update(`sourceSha256:${input.sourceSha256}\n`);
  }
  return hash.digest('hex');
}

const SYNC_SLEEP_SAB = new Int32Array(new SharedArrayBuffer(4));

function sleepSyncMs(ms: number): void {
  if (ms <= 0) return;
  Atomics.wait(SYNC_SLEEP_SAB, 0, 0, ms);
}

/** Max poll interval for lock waiting; the interval backs off from `pollIntervalMs` up to this. */
const MAX_LOCK_POLL_INTERVAL_MS = 250;
/** A takeover guard is held only for a few syscalls; one this old (or whose PID is dead) was abandoned. */
const TAKEOVER_GUARD_STALE_MS = 10_000;

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    // EPERM means the process exists but belongs to another user.
    return code === 'EPERM';
  }
}

interface ObservedLockFile {
  ino: number;
  mtimeMs: number;
  raw: string;
}

function observeLockFile(filePath: string): ObservedLockFile | null {
  try {
    const stat = fs.statSync(filePath);
    return { ino: stat.ino, mtimeMs: stat.mtimeMs, raw: fs.readFileSync(filePath, 'utf8').trim() };
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return null;
    throw err;
  }
}

/**
 * A lock whose holder runs on this host is stale only when its PID is dead: a live holder
 * always keeps the lock, however long its build runs. Holders that cannot be probed (another
 * host, no PID recorded) are stale once their heartbeat (mtime) is older than `staleMs`.
 */
function isLockHolderStale(observed: ObservedLockFile, staleMs: number): boolean {
  const ageMs = Date.now() - observed.mtimeMs;
  let parsed: { pid?: unknown; host?: unknown };
  try {
    parsed = JSON.parse(observed.raw) as { pid?: unknown; host?: unknown };
  } catch {
    // Corrupt/unparseable lock file; lock files are written whole, so only a crash leaves one.
    return ageMs > Math.min(staleMs, 1000);
  }
  const sameHost = parsed.host === undefined || parsed.host === os.hostname();
  if (sameHost && typeof parsed.pid === 'number' && parsed.pid > 0) {
    return !isProcessAlive(parsed.pid);
  }
  return ageMs > staleMs;
}

type LockAttempt = BuildLockHandle | 'retry' | 'wait';

interface LockAttemptContext {
  lockPath: string;
  staleMs: number;
  buildKey: string | null;
  token: string;
}

function createBuildLockHandle(
  ctx: LockAttemptContext,
  recoveredStaleLock: boolean
): BuildLockHandle {
  const { lockPath, token } = ctx;
  const ownIno = fs.statSync(lockPath).ino;
  const ownsLockFile = (): boolean => {
    try {
      if (ownIno !== 0) {
        return fs.statSync(lockPath).ino === ownIno;
      }
      return fs.readFileSync(lockPath, 'utf8').includes(token);
    } catch {
      return false;
    }
  };
  const refresh = (): void => {
    if (!ownsLockFile()) return;
    const now = new Date();
    try {
      fs.utimesSync(lockPath, now, now);
    } catch {
      // Lock vanished between stat and touch; nothing to refresh
    }
  };
  const heartbeatMs = Math.max(250, Math.min(30_000, Math.floor(ctx.staleMs / 4)));
  const heartbeat = setInterval(refresh, heartbeatMs);
  heartbeat.unref?.();

  let released = false;
  return {
    lockPath,
    pid: process.pid,
    acquiredAt: Date.now(),
    recoveredStaleLock,
    refresh,
    release: () => {
      if (released) return;
      released = true;
      clearInterval(heartbeat);
      try {
        const raw = fs.readFileSync(lockPath, 'utf8');
        if (raw.includes(token)) {
          fs.unlinkSync(lockPath);
        }
      } catch {
        // Already removed
      }
    },
  };
}

function isTakeoverGuardStale(guardPath: string): boolean {
  const observed = observeLockFile(guardPath);
  if (!observed) return false;
  const ageMs = Date.now() - observed.mtimeMs;
  try {
    const parsed = JSON.parse(observed.raw) as { pid?: unknown; host?: unknown };
    if (parsed.host === os.hostname() && typeof parsed.pid === 'number' && parsed.pid > 0) {
      return !isProcessAlive(parsed.pid);
    }
  } catch {
    // Guard is written right after creation; an empty one older than 1s was abandoned
    return ageMs > 1000;
  }
  return ageMs > TAKEOVER_GUARD_STALE_MS;
}

/**
 * Takeover guards form a chain of `O_EXCL` files: generation 0 is `<lock>.takeover`, later
 * generations are `<lock>.takeover.<n>`. A contender skips a generation whose owner is dead
 * instead of deleting it, so a guard can never be removed from under a live owner.
 */
function takeoverGuardPath(lockPath: string, generation: number): string {
  return generation === 0 ? `${lockPath}.takeover` : `${lockPath}.takeover.${generation}`;
}

/**
 * Called only by a contender that has just replaced the stale lock: every other guard holder
 * observed the replaced lock, so none of them can still act on it.
 */
function removeAbandonedTakeoverGuards(lockPath: string): void {
  const dir = path.dirname(lockPath);
  const prefix = `${path.basename(lockPath)}.takeover`;
  for (const name of fs.readdirSync(dir)) {
    if (!name.startsWith(prefix)) continue;
    const suffix = name.slice(prefix.length);
    if (suffix !== '' && !/^\.\d+$/.test(suffix)) continue;
    const guardPath = path.join(dir, name);
    if (isTakeoverGuardStale(guardPath)) fs.rmSync(guardPath, { force: true });
  }
}

/**
 * Replaces a stale lock while holding a takeover guard, and only if the lock file is still the
 * exact file (inode and content) observed as stale. Contenders therefore can never both win,
 * and nobody replaces a lock that was freshly created in the meantime.
 */
function takeOverStaleLock(
  ctx: LockAttemptContext,
  stale: ObservedLockFile,
  ownLockTmpPath: string
): LockAttempt {
  for (let generation = 0; ; generation += 1) {
    const guardPath = takeoverGuardPath(ctx.lockPath, generation);
    let guardFd: number;
    try {
      guardFd = fs.openSync(guardPath, 'wx');
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== 'EEXIST') throw err;
      if (isTakeoverGuardStale(guardPath)) continue;
      return 'wait';
    }
    try {
      fs.writeSync(guardFd, JSON.stringify({ pid: process.pid, host: os.hostname() }));
      fs.closeSync(guardFd);
      const current = observeLockFile(ctx.lockPath);
      if (!current) return 'retry';
      if (current.ino !== stale.ino || current.raw !== stale.raw) return 'retry';
      if (!isLockHolderStale(current, ctx.staleMs)) return 'wait';
      fs.renameSync(ownLockTmpPath, ctx.lockPath);
      removeAbandonedTakeoverGuards(ctx.lockPath);
      return createBuildLockHandle(ctx, true);
    } finally {
      fs.rmSync(guardPath, { force: true });
    }
  }
}

/** One non-blocking acquisition attempt shared by the sync and async lock APIs. */
function attemptBuildLock(ctx: LockAttemptContext): LockAttempt {
  // Lock files are created whole: write to a private temp file, then hard-link it into place,
  // which fails with EEXIST when the lock is held. Readers never see a half-written lock.
  const tmpPath = `${ctx.lockPath}.${ctx.token}.tmp`;
  const payload = JSON.stringify({
    pid: process.pid,
    host: os.hostname(),
    token: ctx.token,
    createdAt: Date.now(),
    buildKey: ctx.buildKey,
  });
  fs.writeFileSync(tmpPath, `${payload}\n`);
  try {
    try {
      fs.linkSync(tmpPath, ctx.lockPath);
      return createBuildLockHandle(ctx, false);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === 'EPERM' || code === 'ENOTSUP' || code === 'EXDEV') {
        // Filesystems without hard-link support (e.g., FAT32/exFAT/SMB/some Windows mounts):
        // fall back to exclusive file creation (`O_CREAT | O_EXCL`).
        try {
          const fd = fs.openSync(ctx.lockPath, 'wx');
          try {
            fs.writeSync(fd, `${payload}\n`);
          } finally {
            fs.closeSync(fd);
          }
          return createBuildLockHandle(ctx, false);
        } catch (wxErr) {
          if ((wxErr as NodeJS.ErrnoException)?.code !== 'EEXIST') throw wxErr;
        }
      } else if (code !== 'EEXIST') {
        throw err;
      }
    }
    const observed = observeLockFile(ctx.lockPath);
    if (!observed) return 'retry';
    if (!isLockHolderStale(observed, ctx.staleMs)) return 'wait';
    return takeOverStaleLock(ctx, observed, tmpPath);
  } finally {
    fs.rmSync(tmpPath, { force: true });
  }
}

function prepareLockAttempt(lockPath: string, options: BuildLockOptions) {
  fs.mkdirSync(path.dirname(lockPath), { recursive: true });
  const timeoutMs = options.timeoutMs ?? 180_000;
  return {
    ctx: {
      lockPath,
      staleMs: options.staleMs ?? 120_000,
      buildKey: options.buildKey ?? null,
      token: `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
    } satisfies LockAttemptContext,
    timeoutMs,
    deadline: Date.now() + timeoutMs,
    pollIntervalMs: Math.max(5, options.pollIntervalMs ?? 25),
  };
}

function lockTimeoutError(timeoutMs: number, lockPath: string): Error {
  return new Error(`Timed out after ${timeoutMs}ms waiting for SwiftWasm build lock at ${lockPath}`);
}

/**
 * Acquires an atomic cross-process file lock (hard-link create, `O_EXCL` guarded stale
 * takeover) with bounded wait. A holder on this host whose PID is alive is never displaced;
 * see {@link BuildLockOptions.staleMs}. Blocks the calling thread while waiting; prefer
 * {@link acquireBuildLockAsync} from async code.
 */
export function acquireBuildLock(
  lockPath: string,
  options: BuildLockOptions = {}
): BuildLockHandle {
  const { ctx, timeoutMs, deadline, ...wait } = prepareLockAttempt(lockPath, options);
  let pollIntervalMs = wait.pollIntervalMs;
  while (true) {
    const attempt = attemptBuildLock(ctx);
    if (attempt === 'retry') continue;
    if (attempt !== 'wait') return attempt;
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) throw lockTimeoutError(timeoutMs, lockPath);
    sleepSyncMs(Math.min(pollIntervalMs, remainingMs));
    pollIntervalMs = Math.min(MAX_LOCK_POLL_INTERVAL_MS, Math.ceil(pollIntervalMs * 1.5));
  }
}

/** Event-loop friendly variant of {@link acquireBuildLock}. */
export async function acquireBuildLockAsync(
  lockPath: string,
  options: BuildLockOptions = {}
): Promise<BuildLockHandle> {
  const { ctx, timeoutMs, deadline, ...wait } = prepareLockAttempt(lockPath, options);
  let pollIntervalMs = wait.pollIntervalMs;
  while (true) {
    const attempt = attemptBuildLock(ctx);
    if (attempt === 'retry') continue;
    if (attempt !== 'wait') return attempt;
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) throw lockTimeoutError(timeoutMs, lockPath);
    await Bun.sleep(Math.min(pollIntervalMs, remainingMs));
    pollIntervalMs = Math.min(MAX_LOCK_POLL_INTERVAL_MS, Math.ceil(pollIntervalMs * 1.5));
  }
}

/**
 * Executes `fn` while holding an atomic cross-process file lock, guaranteeing
 * lock release in `finally`.
 */
export function withBuildLock<T>(
  lockPath: string,
  fn: (lock: BuildLockHandle) => T,
  options: BuildLockOptions = {}
): T {
  const handle = acquireBuildLock(lockPath, options);
  try {
    return fn(handle);
  } finally {
    handle.release();
  }
}

/** Async variant of {@link withBuildLock}; the heartbeat keeps the lock fresh while `fn` awaits. */
export async function withBuildLockAsync<T>(
  lockPath: string,
  fn: (lock: BuildLockHandle) => Promise<T>,
  options: BuildLockOptions = {}
): Promise<T> {
  const handle = await acquireBuildLockAsync(lockPath, options);
  try {
    return await fn(handle);
  } finally {
    handle.release();
  }
}

function hasValidWasmMagic(filePath: string): boolean {
  if (!fs.existsSync(filePath)) return false;
  const stat = fs.statSync(filePath);
  if (!stat.isFile() || stat.size < 8) return false;
  const fd = fs.openSync(filePath, 'r');
  try {
    const header = Buffer.alloc(4);
    const read = fs.readSync(fd, header, 0, 4, 0);
    return (
      read === 4 &&
      header[0] === 0x00 &&
      header[1] === 0x61 &&
      header[2] === 0x73 &&
      header[3] === 0x6d
    );
  } finally {
    fs.closeSync(fd);
  }
}

function resolveSwiftExecutable(): string {
  const override = process.env.OPENPEACH_SWIFT_BIN?.trim();
  if (override && fs.existsSync(override)) return override;
  const exe = process.platform === 'win32' ? 'swift.exe' : 'swift';
  const directBinDir = resolveSwiftlyToolchainBinDir();
  if (directBinDir) {
    const directSwift = path.join(directBinDir, exe);
    if (fs.existsSync(directSwift)) return directSwift;
  }
  const home = process.env.HOME ?? process.env.USERPROFILE ?? os.homedir();
  for (const cand of [
    path.join(home, '.swiftly', 'bin', exe),
    path.join(home, '.local', 'share', 'swiftly', 'bin', exe),
  ]) {
    if (fs.existsSync(cand)) return cand;
  }
  return exe;
}

function resolveSwiftcExecutable(): string {
  const override = process.env.OPENPEACH_SWIFTC_BIN?.trim();
  if (override && fs.existsSync(override)) return override;
  const exe = process.platform === 'win32' ? 'swiftc.exe' : 'swiftc';
  const directBinDir = resolveSwiftlyToolchainBinDir();
  if (directBinDir) {
    const directSwiftc = path.join(directBinDir, exe);
    if (fs.existsSync(directSwiftc)) return directSwiftc;
  }
  const home = process.env.HOME ?? process.env.USERPROFILE ?? os.homedir();
  for (const cand of [
    path.join(home, '.swiftly', 'bin', exe),
    path.join(home, '.local', 'share', 'swiftly', 'bin', exe),
  ]) {
    if (fs.existsSync(cand)) return cand;
  }
  return exe;
}

/**
 * Ensures the host `OpenPeachPreviewMacros` plugin binary is built so
 * unmodified `#Preview { ... }` declarations compile cleanly in Wasm builds.
 */
function ensureMacroPluginBinary(workspaceRoot: string): string | null {
  const macroSrc = path.join(workspaceRoot, 'swift/OpenPeachSDK/MacroPlugin/main.swift');
  if (!fs.existsSync(macroSrc)) return null;

  const sdkDir = path.join(workspaceRoot, '.build/openpeach-sdk');
  const macroName =
    process.platform === 'win32' ? 'OpenPeachPreviewMacros.exe' : 'OpenPeachPreviewMacros';
  const macroBin = path.join(sdkDir, macroName);

  let needsBuild = !fs.existsSync(macroBin);
  if (!needsBuild) {
    const srcMtime = fs.statSync(macroSrc).mtimeMs;
    const binMtime = fs.statSync(macroBin).mtimeMs;
    if (srcMtime > binMtime) needsBuild = true;
  }

  if (needsBuild) {
    fs.mkdirSync(sdkDir, { recursive: true });
    const tmpBin = path.join(
      sdkDir,
      `OpenPeachPreviewMacros.tmp.${process.pid}${process.platform === 'win32' ? '.exe' : ''}`,
    );
    const swiftcExec = resolveSwiftcExecutable();
    const proc = Bun.spawnSync([swiftcExec, '-O', macroSrc, '-o', tmpBin], {
      cwd: workspaceRoot,
      stdout: 'pipe',
      stderr: 'pipe',
    });
    if (proc.exitCode === 0 && fs.existsSync(tmpBin)) {
      try {
        fs.renameSync(tmpBin, macroBin);
      } catch {
        fs.rmSync(tmpBin, { force: true });
        return fs.existsSync(macroBin) ? macroBin : null;
      }
    } else {
      fs.rmSync(tmpBin, { force: true });
      return fs.existsSync(macroBin) ? macroBin : null;
    }
  }

  return macroBin;
}

function collectSwiftFilesSorted(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const out: string[] = [];
  const walk = (current: string) => {
    const entries = fs.readdirSync(current, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.name.endsWith('.swift')) {
        out.push(full);
      }
    }
  };
  walk(dir);
  out.sort((a, b) => a.localeCompare(b));
  return out;
}

/**
 * Dynamically discovers core OpenPeach SDK targets and any optional Wave 3
 * Apple-framework targets present under `swift/OpenPeachSDK/Sources/<Name>/`.
 */
export function discoverAvailableSdkTargets(workspaceRoot: string): DiscoveredSdkTarget[] {
  const openPeachSdkSources = path.join(workspaceRoot, 'swift/OpenPeachSDK/Sources');
  const discovered: DiscoveredSdkTarget[] = [];

  const allSpecs: Array<{ spec: AppleFrameworkTargetSpec; isOptional: boolean }> = [
    ...CORE_SDK_TARGETS.map((spec) => ({ spec, isOptional: false })),
    ...OPTIONAL_APPLE_FRAMEWORK_TARGETS.map((spec) => ({ spec, isOptional: true })),
  ];

  for (const { spec, isOptional } of allSpecs) {
    const unifiedDir = path.join(openPeachSdkSources, spec.name);
    const swiftFiles = collectSwiftFilesSorted(unifiedDir);
    if (swiftFiles.length > 0) {
      discovered.push({
        ...spec,
        sourceDir: unifiedDir,
        swiftFiles,
        isOptional,
      });
    }
  }

  return discovered;
}

/**
 * Detects whether an external SwiftUI project requires legacy Swift 5 language mode
 * (`.swiftLanguageMode(.v5)`) vs Swift 6 concurrency-safe defaults (`.swiftLanguageMode(.v6)`).
 */
export function detectAppSwiftLanguageMode(
  scan: Pick<ScannedSwiftUIProject, 'projectType' | 'projectFile' | 'swiftSources' | 'swiftVersion'>
): SwiftLanguageMode {
  if (scan.projectFile && path.basename(scan.projectFile).startsWith('Package')) {
    try {
      const manifest = fs.readFileSync(scan.projectFile, 'utf8');
      const toolsMatch = /\/\/\s*swift-tools-version:\s*(\d+)(?:\.(\d+))?/i.exec(manifest);
      if (toolsMatch) {
        const major = Number(toolsMatch[1]);
        if (Number.isFinite(major) && major < 6) {
          return 'v5';
        }
      }
      if (/\.swiftLanguageMode\(\s*\.v5\s*\)/.test(manifest) || /swiftLanguageVersions\s*:\s*\[[^\]]*\.v5/.test(manifest)) {
        return 'v5';
      }
      return 'v6';
    } catch {
      return 'v5';
    }
  }

  if (scan.projectType === 'xcodeproj' && scan.projectFile) {
    try {
      const pbxprojPath = path.join(scan.projectFile, 'project.pbxproj');
      if (fs.existsSync(pbxprojPath)) {
        const pbx = fs.readFileSync(pbxprojPath, 'utf8');
        const hasV6 = /SWIFT_VERSION\s*=\s*"?6(?:\.\d+)?"?\s*;/.test(pbx);
        const hasV5 = /SWIFT_VERSION\s*=\s*"?5(?:\.\d+)?"?\s*;/.test(pbx);
        if (hasV6 && !hasV5) return 'v6';
      }
    } catch {
      // Fall through to legacy Swift 5 default for Xcode projects
    }
    return 'v5';
  }

  // XcodeGen's project.yml says it for the app target.
  if (scan.swiftVersion) return Number.parseInt(scan.swiftVersion, 10) < 6 ? 'v5' : 'v6';

  // Standalone Swift directory: inspect sources for legacy Swift 5 concurrency patterns
  for (const filePath of scan.swiftSources) {
    try {
      const src = fs.readFileSync(filePath, 'utf8');
      if (/\bObservableObject\b/.test(src) && !/@MainActor\b/.test(src)) {
        return 'v5';
      }
      if (/(?<!nonisolated\(unsafe\)\s+)(?<!@MainActor\s+)\bstatic\s+var\b/.test(src)) {
        return 'v5';
      }
    } catch {
      // ignore unreadable source
    }
  }

  return 'v6';
}

function escapeSwiftString(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function findCompatibilityRule(
  dep: ScannedSwiftPackageDependency
): ExternalPackageCompatibilityRule | null {
  const idLower = dep.identity.toLowerCase();
  const prodLowers = new Set(dep.products.map((p) => p.toLowerCase()));
  for (const rule of KNOWN_INCOMPATIBLE_SWIFT_PACKAGES) {
    if (rule.identities.includes(idLower)) return rule;
    if (rule.products?.some((p) => prodLowers.has(p.toLowerCase()))) return rule;
  }
  return null;
}

/**
 * Resolves discovered external SwiftPM dependencies into ephemeral `Package.swift`
 * clauses (preferring exact pinned revisions/versions from `Package.resolved`),
 * local OpenPeach SDK shims, or structured skip diagnostics for unsupported
 * binary/Apple-only packages. Strictly read-only.
 */
export function resolveExternalSwiftDependencies(
  scan: ScannedSwiftUIProject,
  discoveredTargets: AppleFrameworkTargetSpec[] = [...CORE_SDK_TARGETS]
): ResolvedExternalDependenciesResult {
  const availableSdkTargets = new Set(discoveredTargets.map((t) => t.name));
  const emittedDependencies: ResolvedSwiftPackageEntry[] = [];
  const skippedDependencies: ScannedSwiftPackageDependency[] = [];
  const shimmedDependencies: Array<{
    dependency: ScannedSwiftPackageDependency;
    shimTarget: string;
  }> = [];
  const diagnostics: SwiftPackageDiagnostic[] = [...(scan.packageDiagnostics ?? [])];
  const existingDiagKeys = new Set(
    diagnostics.map((d) => `${d.code}:${d.packageIdentity ?? ''}:${d.productName ?? ''}`)
  );

  const pushUniqueDiagnostic = (diag: SwiftPackageDiagnostic) => {
    const key = `${diag.code}:${diag.packageIdentity ?? ''}:${diag.productName ?? ''}`;
    if (!existingDiagKeys.has(key)) {
      existingDiagKeys.add(key);
      diagnostics.push(diag);
    }
  };

  for (const dep of scan.swiftPackageDependencies ?? []) {
    // 1. Skip binary targets (.binaryTarget / .xcframework) cleanly
    if (dep.isBinaryTarget) {
      skippedDependencies.push(dep);
      pushUniqueDiagnostic({
        code: 'UNSUPPORTED_BINARY_TARGET',
        severity: 'warning',
        message: `Skipping unsupported binary target "${dep.name ?? dep.identity}" (${dep.url}) for SwiftWasm/WASI.`,
        packageIdentity: dep.identity,
        packageUrl: dep.url,
        productName: dep.products[0],
      });
      continue;
    }

    // 1b. Skip build-tool / linter-only SwiftPM plugin packages (never imported by Wasm app code)
    const lowerIdentity = (dep.identity || '').toLowerCase();
    const isBuildToolPluginOnly =
      lowerIdentity === 'swiftlint' ||
      lowerIdentity === 'swiftformat' ||
      lowerIdentity === 'periphery' ||
      lowerIdentity === 'swift-docc-plugin' ||
      (dep.products.length > 0 && dep.products.every((p) => /(?:BuildTool|Command)Plugin$/i.test(p)));
    if (isBuildToolPluginOnly) {
      skippedDependencies.push(dep);
      pushUniqueDiagnostic({
        code: 'APPLE_ONLY_PACKAGE_SKIPPED',
        severity: 'info',
        message: `Skipping build-tool/linter plugin package "${dep.identity}" for SwiftWasm build.`,
        packageIdentity: dep.identity,
        packageUrl: dep.url,
        productName: dep.products[0],
      });
      continue;
    }

    // 2. Check known Apple-only / UIKit-incompatible / shimmable package table
    const rule = findCompatibilityRule(dep);
    if (rule) {
      if (rule.action === 'shim' && rule.shimTarget && availableSdkTargets.has(rule.shimTarget)) {
        shimmedDependencies.push({ dependency: dep, shimTarget: rule.shimTarget });
        pushUniqueDiagnostic({
          code: 'APPLE_ONLY_PACKAGE_SHIMMED',
          severity: 'info',
          message: `${rule.reason} (package "${dep.identity}" -> OpenPeach "${rule.shimTarget}")`,
          packageIdentity: dep.identity,
          packageUrl: dep.url,
          shimTarget: rule.shimTarget,
        });
        continue;
      }

      skippedDependencies.push(dep);
      pushUniqueDiagnostic({
        code: 'APPLE_ONLY_PACKAGE_SKIPPED',
        severity: 'warning',
        message: `Skipping incompatible external package "${dep.identity}": ${rule.reason}`,
        packageIdentity: dep.identity,
        packageUrl: dep.url,
        productName: dep.products[0],
      });
      continue;
    }

    // 3. Emit compatible SwiftPM dependency with Package.resolved pinning when available
    const pin = dep.resolvedPin;
    const effectiveUrl = pin?.location || dep.url;
    let packageClause: string;
    let pinningStrategy: ResolvedSwiftPackageEntry['pinningStrategy'];
    let revision: string | undefined;
    let version: string | undefined;
    let branch: string | undefined;

    if (dep.requirement.kind === 'localPath') {
      const resolvedLocalPath = path.resolve(scan.rootDir, dep.requirement.path ?? dep.url);
      packageClause = `.package(path: "${escapeSwiftString(resolvedLocalPath)}")`;
      pinningStrategy = 'local-path';
    } else if (pin?.revision) {
      revision = pin.revision;
      version = pin.version;
      branch = pin.branch;
      const versionComment = pin.version ? ` /* pinned v${pin.version} */` : '';
      packageClause = `.package(url: "${escapeSwiftString(effectiveUrl)}", revision: "${escapeSwiftString(pin.revision)}")${versionComment}`;
      pinningStrategy = 'resolved-revision';
    } else if (pin?.version) {
      version = pin.version;
      packageClause = `.package(url: "${escapeSwiftString(effectiveUrl)}", exact: "${escapeSwiftString(pin.version)}")`;
      pinningStrategy = 'resolved-version';
    } else if (pin?.branch) {
      branch = pin.branch;
      packageClause = `.package(url: "${escapeSwiftString(effectiveUrl)}", branch: "${escapeSwiftString(pin.branch)}")`;
      pinningStrategy = 'resolved-version';
    } else {
      pinningStrategy = 'manifest-requirement';
      const req = dep.requirement;
      switch (req.kind) {
        case 'exactVersion':
          version = req.version ?? req.minimumVersion ?? '1.0.0';
          packageClause = `.package(url: "${escapeSwiftString(effectiveUrl)}", exact: "${escapeSwiftString(version)}")`;
          break;
        case 'upToNextMinorVersion':
          version = req.version ?? req.minimumVersion ?? '1.0.0';
          packageClause = `.package(url: "${escapeSwiftString(effectiveUrl)}", .upToNextMinor(from: "${escapeSwiftString(version)}"))`;
          break;
        case 'versionRange':
          version = req.minimumVersion ?? '1.0.0';
          packageClause = `.package(url: "${escapeSwiftString(effectiveUrl)}", "${escapeSwiftString(req.minimumVersion ?? '1.0.0')}"..<"${escapeSwiftString(req.maximumVersion ?? '2.0.0')}")`;
          break;
        case 'branch':
          branch = req.branch ?? 'main';
          packageClause = `.package(url: "${escapeSwiftString(effectiveUrl)}", branch: "${escapeSwiftString(branch)}")`;
          break;
        case 'revision':
          revision = req.revision ?? '';
          packageClause = `.package(url: "${escapeSwiftString(effectiveUrl)}", revision: "${escapeSwiftString(revision)}")`;
          break;
        case 'upToNextMajorVersion':
        default:
          version = req.version ?? req.minimumVersion ?? '1.0.0';
          packageClause = `.package(url: "${escapeSwiftString(effectiveUrl)}", from: "${escapeSwiftString(version)}")`;
          break;
      }
    }

    const products = dep.products.map((prodName) => ({
      name: prodName,
      package: dep.identity,
    }));

    emittedDependencies.push({
      identity: dep.identity,
      url: effectiveUrl,
      packageClause: dep.traits
        ? packageClause.replace(/\)$/, `, traits: [${dep.traits.map((trait) => `"${escapeSwiftString(trait)}"`).join(', ')}])`)
        : packageClause,
      pinningStrategy,
      ...(dep.traits ? { traits: dep.traits } : {}),
      ...(revision ? { revision } : {}),
      ...(version ? { version } : {}),
      ...(branch ? { branch } : {}),
      products,
    });
  }

  return {
    emittedDependencies,
    skippedDependencies,
    shimmedDependencies,
    diagnostics,
  };
}

const LOCAL_PACKAGE_EXCLUDED_DIRS = new Set([
  '.git',
  '.build',
  '.swiftpm',
  'DerivedData',
  'build',
  'node_modules',
  'Pods',
  'Carthage',
  'xcuserdata',
  'Preview Content',
]);
const LOCAL_PACKAGE_MANIFEST_RE = /^Package(?:@swift-[^/]+)?\.swift$/;
const LOCAL_PACKAGE_TEST_FILE_RE = /(?:UI)?Tests?\.swift$/;

function isExcludedLocalPackageDir(dirName: string): boolean {
  if (LOCAL_PACKAGE_EXCLUDED_DIRS.has(dirName)) return true;
  if (dirName.endsWith('.xcodeproj') || dirName.endsWith('.xcworkspace')) return true;
  if (dirName === 'Tests' || dirName === 'Test' || dirName === 'UITests') return true;
  if (dirName.endsWith('Tests') || dirName.endsWith('UITests')) return true;
  return false;
}

function isPathWithinRoot(rootDir: string, candidatePath: string): boolean {
  const rel = path.relative(path.resolve(rootDir), path.resolve(candidatePath));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function stripSwiftCommentsForManifest(source: string): string {
  let out = '';
  let i = 0;
  const n = source.length;
  let inString = false;
  let blockDepth = 0;

  while (i < n) {
    const ch = source[i]!;
    const next = i + 1 < n ? source[i + 1]! : '';

    if (blockDepth > 0) {
      if (ch === '/' && next === '*') {
        blockDepth += 1;
        i += 2;
      } else if (ch === '*' && next === '/') {
        blockDepth -= 1;
        i += 2;
      } else {
        if (ch === '\n') out += '\n';
        i += 1;
      }
      continue;
    }

    if (inString) {
      out += ch;
      if (ch === '\\' && i + 1 < n) {
        out += next;
        i += 2;
        continue;
      }
      if (ch === '"') {
        inString = false;
      }
      i += 1;
      continue;
    }

    if (ch === '"') {
      inString = true;
      out += ch;
      i += 1;
      continue;
    }

    if (ch === '/' && next === '/') {
      i += 2;
      while (i < n && source[i] !== '\n') i += 1;
      continue;
    }

    if (ch === '/' && next === '*') {
      blockDepth = 1;
      i += 2;
      continue;
    }

    out += ch;
    i += 1;
  }

  return out;
}

function findBalancedDelimiterEnd(
  text: string,
  openIndex: number,
  openChar: string,
  closeChar: string
): number {
  let depth = 0;
  let inString = false;
  for (let i = openIndex; i < text.length; i += 1) {
    const ch = text[i]!;
    if (inString) {
      if (ch === '\\') {
        i += 1;
        continue;
      }
      if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === openChar) {
      depth += 1;
    } else if (ch === closeChar) {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function extractTopLevelNamedArray(block: string, label: string): string | null {
  const labelRe = new RegExp(`(?:^|[,\\s(])${label}\\s*:\\s*\\[`, 'g');
  let depthParen = 0;
  let depthBracket = 0;
  let inString = false;

  for (let i = 0; i < block.length; i += 1) {
    const ch = block[i]!;
    if (inString) {
      if (ch === '\\') {
        i += 1;
        continue;
      }
      if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (depthParen === 0 && depthBracket === 0) {
      labelRe.lastIndex = i;
      const match = labelRe.exec(block);
      if (match && match.index === i) {
        const bracketOpen = match.index + match[0].length - 1;
        const bracketClose = findBalancedDelimiterEnd(block, bracketOpen, '[', ']');
        if (bracketClose !== -1) {
          return block.slice(bracketOpen + 1, bracketClose);
        }
        return null;
      }
    }
    if (ch === '(') depthParen += 1;
    else if (ch === ')') depthParen = Math.max(0, depthParen - 1);
    else if (ch === '[') depthBracket += 1;
    else if (ch === ']') depthBracket = Math.max(0, depthBracket - 1);
  }
  return null;
}

function extractTopLevelNamedString(block: string, label: string): string | null {
  const labelRe = new RegExp(`(?:^|[,\\s(])${label}\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"`, 'g');
  let depthParen = 0;
  let depthBracket = 0;
  let inString = false;

  for (let i = 0; i < block.length; i += 1) {
    const ch = block[i]!;
    if (inString) {
      if (ch === '\\') {
        i += 1;
        continue;
      }
      if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (depthParen === 0 && depthBracket === 0) {
      labelRe.lastIndex = i;
      const match = labelRe.exec(block);
      if (match && match.index === i) {
        return match[1]!.replace(/\\"/g, '"').replace(/\\\\/g, '\\');
      }
    }
    if (ch === '(') depthParen += 1;
    else if (ch === ')') depthParen = Math.max(0, depthParen - 1);
    else if (ch === '[') depthBracket += 1;
    else if (ch === ']') depthBracket = Math.max(0, depthBracket - 1);
  }
  return null;
}

function parseSwiftStringArrayLiteral(arrayBody: string): string[] {
  const out: string[] = [];
  const strRe = /"((?:[^"\\]|\\.)*)"/g;
  let match: RegExpExecArray | null;
  while ((match = strRe.exec(arrayBody)) !== null) {
    out.push(match[1]!.replace(/\\"/g, '"').replace(/\\\\/g, '\\'));
  }
  return out;
}

function parseTargetDependenciesArray(arrayBody: string): string[] {
  const deps: string[] = [];
  const seen = new Set<string>();
  const add = (name: string) => {
    const trimmed = name.trim();
    if (trimmed.length > 0 && !seen.has(trimmed)) {
      seen.add(trimmed);
      deps.push(trimmed);
    }
  };

  // Split top-level comma-separated entries inside `dependencies: [...]`
  let start = 0;
  let depthParen = 0;
  let depthBracket = 0;
  let inString = false;
  const entries: string[] = [];

  for (let i = 0; i <= arrayBody.length; i += 1) {
    const ch = i < arrayBody.length ? arrayBody[i]! : ',';
    if (inString) {
      if (ch === '\\') {
        i += 1;
        continue;
      }
      if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === '(') depthParen += 1;
    else if (ch === ')') depthParen = Math.max(0, depthParen - 1);
    else if (ch === '[') depthBracket += 1;
    else if (ch === ']') depthBracket = Math.max(0, depthBracket - 1);
    else if (ch === ',' && depthParen === 0 && depthBracket === 0) {
      const piece = arrayBody.slice(start, i).trim();
      if (piece.length > 0) entries.push(piece);
      start = i + 1;
    }
  }

  for (const entry of entries) {
    // Plain string literal: "BackyardBirdsData"
    const plainMatch = /^"((?:[^"\\]|\\.)*)"$/.exec(entry);
    if (plainMatch) {
      add(plainMatch[1]!);
      continue;
    }
    // .target(name: "Foo", ...) | .byName(name: "Foo", ...) | .product(name: "Foo", package: "Bar", ...)
    const callMatch =
      /(?:Target\.Dependency)?\.(?:target|byName|product)\s*\(([\s\S]*)\)\s*$/.exec(entry);
    if (callMatch) {
      const name = extractTopLevelNamedString(callMatch[1]!, 'name');
      if (name) add(name);
    }
  }

  return deps;
}

function detectManifestLanguageMode(rawManifest: string): SwiftLanguageMode {
  const toolsMatch = /\/\/\s*swift-tools-version:\s*(\d+)(?:\.(\d+))?/i.exec(rawManifest);
  if (toolsMatch) {
    const major = Number(toolsMatch[1]);
    if (Number.isFinite(major) && major < 6) {
      return 'v5';
    }
  }
  if (
    /\.swiftLanguageMode\(\s*\.v5\s*\)/.test(rawManifest) ||
    /swiftLanguageVersions\s*:\s*\[[^\]]*\.v5/.test(rawManifest)
  ) {
    return 'v5';
  }
  return 'v6';
}

interface ParsedManifestTargetEntry {
  kind: 'target' | 'testTarget' | 'executableTarget' | 'plugin' | 'macro' | 'binaryTarget' | 'systemLibrary';
  name: string;
  path?: string;
  exclude: string[];
  sources?: string[];
  rawDependencies: string[];
}

function parseLocalManifestTargets(strippedManifest: string): {
  hasProductsBlock: boolean;
  libraryProductTargets: Set<string>;
  targets: ParsedManifestTargetEntry[];
} {
  const pkgOpenMatch = /Package\s*\(/.exec(strippedManifest);
  const pkgBody = pkgOpenMatch
    ? (() => {
        const openIdx = pkgOpenMatch.index + pkgOpenMatch[0].length - 1;
        const closeIdx = findBalancedDelimiterEnd(strippedManifest, openIdx, '(', ')');
        return closeIdx !== -1 ? strippedManifest.slice(openIdx + 1, closeIdx) : strippedManifest;
      })()
    : strippedManifest;

  const productsArray = extractTopLevelNamedArray(pkgBody, 'products');
  const hasProductsBlock = productsArray !== null;
  const libraryProductTargets = new Set<string>();

  if (productsArray) {
    const libRe = /(?:Product)?\.library\s*\(/g;
    let libMatch: RegExpExecArray | null;
    while ((libMatch = libRe.exec(productsArray)) !== null) {
      const openIdx = libMatch.index + libMatch[0].length - 1;
      const closeIdx = findBalancedDelimiterEnd(productsArray, openIdx, '(', ')');
      if (closeIdx === -1) break;
      const libBody = productsArray.slice(openIdx + 1, closeIdx);
      const targetsArr = extractTopLevelNamedArray(libBody, 'targets');
      if (targetsArr) {
        for (const tName of parseSwiftStringArrayLiteral(targetsArr)) {
          libraryProductTargets.add(tName);
        }
      }
      libRe.lastIndex = closeIdx + 1;
    }
  }

  const targetsArray = extractTopLevelNamedArray(pkgBody, 'targets');
  const targets: ParsedManifestTargetEntry[] = [];
  if (!targetsArray) {
    return { hasProductsBlock, libraryProductTargets, targets };
  }

  // Scan top-level `.target(...)`, `.testTarget(...)`, `.plugin(...)`, `.macro(...)`, etc.
  const targetCallRe =
    /(?:Target)?\.(target|testTarget|executableTarget|plugin|macro|binaryTarget|systemLibrary)\s*\(/g;
  let i = 0;
  let depthParen = 0;
  let depthBracket = 0;
  let inString = false;

  while (i < targetsArray.length) {
    const ch = targetsArray[i]!;
    if (inString) {
      if (ch === '\\') {
        i += 2;
        continue;
      }
      if (ch === '"') inString = false;
      i += 1;
      continue;
    }
    if (ch === '"') {
      inString = true;
      i += 1;
      continue;
    }
    if (depthParen === 0 && depthBracket === 0) {
      targetCallRe.lastIndex = i;
      const match = targetCallRe.exec(targetsArray);
      if (match && match.index === i) {
        const kind = match[1] as ParsedManifestTargetEntry['kind'];
        const openIdx = match.index + match[0].length - 1;
        const closeIdx = findBalancedDelimiterEnd(targetsArray, openIdx, '(', ')');
        if (closeIdx === -1) break;
        const body = targetsArray.slice(openIdx + 1, closeIdx);
        const name = extractTopLevelNamedString(body, 'name');
        if (name) {
          const targetPath = extractTopLevelNamedString(body, 'path') ?? undefined;
          const excludeArr = extractTopLevelNamedArray(body, 'exclude');
          const sourcesArr = extractTopLevelNamedArray(body, 'sources');
          const depsArr = extractTopLevelNamedArray(body, 'dependencies');
          targets.push({
            kind,
            name,
            ...(targetPath !== undefined ? { path: targetPath } : {}),
            exclude: excludeArr ? parseSwiftStringArrayLiteral(excludeArr) : [],
            ...(sourcesArr ? { sources: parseSwiftStringArrayLiteral(sourcesArr) } : {}),
            rawDependencies: depsArr ? parseTargetDependenciesArray(depsArr) : [],
          });
        }
        i = closeIdx + 1;
        continue;
      }
    }
    if (ch === '(') depthParen += 1;
    else if (ch === ')') depthParen = Math.max(0, depthParen - 1);
    else if (ch === '[') depthBracket += 1;
    else if (ch === ']') depthBracket = Math.max(0, depthBracket - 1);
    i += 1;
  }

  return { hasProductsBlock, libraryProductTargets, targets };
}

function collectLocalTargetSwiftFiles(
  sourceDir: string,
  pkgDir: string,
  excludeRelPaths: string[],
  includeSourcesRelPaths?: string[]
): string[] {
  if (!fs.existsSync(sourceDir)) return [];
  const normalizedExcludes = excludeRelPaths
    .map((e) => e.replace(/\\/g, '/').replace(/^\/+|\/+$/g, ''))
    .filter((e) => e.length > 0);
  const normalizedSources = includeSourcesRelPaths
    ?.map((s) => s.replace(/\\/g, '/').replace(/^\/+|\/+$/g, ''))
    .filter((s) => s.length > 0);

  const isExcludedRel = (relPosix: string): boolean => {
    for (const ex of normalizedExcludes) {
      if (relPosix === ex || relPosix.startsWith(`${ex}/`)) return true;
    }
    return false;
  };

  const isIncludedBySources = (relPosix: string): boolean => {
    if (!normalizedSources || normalizedSources.length === 0) return true;
    for (const inc of normalizedSources) {
      if (relPosix === inc || relPosix.startsWith(`${inc}/`)) return true;
    }
    return false;
  };

  const out: string[] = [];
  const resolvedPkgDir = path.resolve(pkgDir);

  const walk = (current: string) => {
    const entries = fs.readdirSync(current, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      const full = path.join(current, entry.name);
      const relPosix = path.relative(sourceDir, full).split(path.sep).join('/');
      if (isExcludedRel(relPosix)) continue;

      if (entry.isDirectory()) {
        if (isExcludedLocalPackageDir(entry.name)) continue;
        // Never descend into a nested sub-package that has its own Package.swift
        if (
          path.resolve(full) !== resolvedPkgDir &&
          fs.existsSync(path.join(full, 'Package.swift'))
        ) {
          continue;
        }
        walk(full);
      } else if (entry.name.endsWith('.swift')) {
        if (LOCAL_PACKAGE_MANIFEST_RE.test(entry.name)) continue;
        if (LOCAL_PACKAGE_TEST_FILE_RE.test(entry.name)) continue;
        if (!isIncludedBySources(relPosix)) continue;
        out.push(full);
      }
    }
  };

  walk(sourceDir);
  out.sort((a, b) => a.localeCompare(b));
  return out;
}

/**
 * Computes deterministic staged relative paths for Swift source files within a single SwiftPM
 * target. Preserves relative subdirectory structure and disambiguates any colliding basenames
 * (case-insensitively) so `swiftc` never fails with `filename "<X>.swift" used twice`.
 */
export function computeStagedSwiftRelativePaths(
  rootDir: string,
  swiftFiles: readonly string[]
): StagedSwiftSourceEntry[] {
  const normalized = swiftFiles.map((absSrc) => {
    let relPosix = path.relative(rootDir, absSrc).split(path.sep).join('/');
    if (!relPosix || relPosix.startsWith('..') || path.isAbsolute(relPosix)) {
      relPosix = path.basename(absSrc);
    }
    return { absSrc, relPosix };
  });

  const basenameCounts = new Map<string, number>();
  for (const item of normalized) {
    const lowerBase = path.posix.basename(item.relPosix).toLowerCase();
    basenameCounts.set(lowerBase, (basenameCounts.get(lowerBase) ?? 0) + 1);
  }

  const usedBasenamesLower = new Set<string>();
  const results: StagedSwiftSourceEntry[] = [];

  for (const item of normalized) {
    const base = path.posix.basename(item.relPosix);
    const lowerBase = base.toLowerCase();
    const dir = path.posix.dirname(item.relPosix);

    if ((basenameCounts.get(lowerBase) ?? 0) <= 1 && !usedBasenamesLower.has(lowerBase)) {
      usedBasenamesLower.add(lowerBase);
      results.push({
        absSrc: item.absSrc,
        relPosix: item.relPosix,
        stagedRelPosix: item.relPosix,
      });
      continue;
    }

    const ext = path.posix.extname(base);
    const stem = base.slice(0, base.length - ext.length);
    const dirSlug =
      (dir === '.' ? 'root' : dir)
        .replace(/[^A-Za-z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '')
        .slice(0, 24) || 'sub';
    const shortHash = sha256Hex(item.relPosix).slice(0, 8);

    let candidateBase = `${stem}__${dirSlug}_${shortHash}${ext}`;
    let collisionIdx = 2;
    while (usedBasenamesLower.has(candidateBase.toLowerCase())) {
      candidateBase = `${stem}__${dirSlug}_${shortHash}_${collisionIdx}${ext}`;
      collisionIdx += 1;
    }
    usedBasenamesLower.add(candidateBase.toLowerCase());

    const stagedRelPosix = dir === '.' ? candidateBase : `${dir}/${candidateBase}`;
    results.push({
      absSrc: item.absSrc,
      relPosix: item.relPosix,
      stagedRelPosix,
    });
  }

  return results;
}

/**
 * Discovers local sibling/nested SwiftPM `Package.swift` library targets inside a scanned
 * SwiftUI project root so they can be compiled as first-class wasm32 library targets in the
 * ephemeral SwiftWasm `Package.swift`. Automatically excludes test targets, build-tool/command
 * plugins, macro plugins, binary targets, system libraries, and executable targets.
 */
export function discoverLocalSwiftPackageTargets(
  projectRootDir: string,
  reservedTargetNames: ReadonlySet<string> = new Set([TARGET_NAME])
): DiscoveredLocalSwiftPackageTarget[] {
  const resolvedRoot = path.resolve(projectRootDir);
  if (!fs.existsSync(resolvedRoot)) return [];

  const manifestPaths: string[] = [];
  const walk = (currentDir: string) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(currentDir, { withFileTypes: true });
    } catch {
      return;
    }

    if (path.resolve(currentDir) !== resolvedRoot) {
      const primaryManifest = path.join(currentDir, 'Package.swift');
      if (fs.existsSync(primaryManifest)) {
        manifestPaths.push(primaryManifest);
      } else {
        const versioned = entries
          .filter((e) => !e.isDirectory() && LOCAL_PACKAGE_MANIFEST_RE.test(e.name))
          .map((e) => e.name)
          .sort((a, b) => a.localeCompare(b));
        if (versioned.length > 0) {
          manifestPaths.push(path.join(currentDir, versioned[0]!));
        }
      }
    }

    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (entry.name.startsWith('.')) continue;
      if (isExcludedLocalPackageDir(entry.name)) continue;
      walk(path.join(currentDir, entry.name));
    }
  };

  walk(resolvedRoot);
  manifestPaths.sort((a, b) => a.localeCompare(b));

  const discoveredByName = new Map<string, DiscoveredLocalSwiftPackageTarget>();

  for (const manifestPath of manifestPaths) {
    const pkgDir = path.dirname(manifestPath);
    let rawManifest: string;
    try {
      rawManifest = fs.readFileSync(manifestPath, 'utf8');
    } catch {
      continue;
    }

    const languageMode = detectManifestLanguageMode(rawManifest);
    const stripped = stripSwiftCommentsForManifest(rawManifest);
    const parsed = parseLocalManifestTargets(stripped);
    if (parsed.targets.length === 0) {
      // Fallback for programmatic SwiftPM manifests (e.g. `InternalTarget.allCases.map(\.target)`)
      // where literal `.target(name: ...)` calls are absent: discover targets from `Sources/<TargetName>`.
      const sourcesDir = path.join(pkgDir, 'Sources');
      if (fs.existsSync(sourcesDir)) {
        let sourceEntries: fs.Dirent[] = [];
        try {
          sourceEntries = fs.readdirSync(sourcesDir, { withFileTypes: true });
        } catch {
          sourceEntries = [];
        }
        const subdirs = sourceEntries
          .filter((e) => e.isDirectory() && !e.name.startsWith('.') && !e.name.endsWith('Tests'))
          .sort((a, b) => a.name.localeCompare(b.name));
        for (const subdir of subdirs) {
          const targetName = subdir.name;
          if (reservedTargetNames.has(targetName) || discoveredByName.has(targetName)) continue;
          const targetSourceDir = path.join(sourcesDir, targetName);
          if (!isPathWithinRoot(resolvedRoot, targetSourceDir)) continue;
          const swiftFiles = collectLocalTargetSwiftFiles(targetSourceDir, pkgDir, [], undefined);
          if (swiftFiles.length === 0) continue;
          const importSet = new Set<string>();
          for (const absSrc of swiftFiles) {
            try {
              const raw = fs.readFileSync(absSrc, 'utf8');
              for (const imp of extractSwiftImports(raw)) {
                importSet.add(imp);
              }
            } catch {
              // ignore unreadable files
            }
          }
          discoveredByName.set(targetName, {
            name: targetName,
            packageDir: pkgDir,
            manifestPath,
            sourceDir: targetSourceDir,
            swiftFiles,
            localDependencies: [],
            rawDependencies: Array.from(importSet),
            languageMode,
          });
        }
      }
      continue;
    }

    const regularTargets = parsed.targets.filter((t) => t.kind === 'target');
    if (regularTargets.length === 0) continue;

    // Determine which regular `.target(...)` entries belong to library products vs non-wasm helpers
    const regularByName = new Map(regularTargets.map((t) => [t.name, t]));
    let selectedNames: Set<string>;

    if (parsed.hasProductsBlock) {
      selectedNames = new Set<string>();
      const queue = [...parsed.libraryProductTargets].filter((n) => regularByName.has(n));
      while (queue.length > 0) {
        const current = queue.shift()!;
        if (selectedNames.has(current)) continue;
        selectedNames.add(current);
        const targetEntry = regularByName.get(current);
        if (targetEntry) {
          for (const dep of targetEntry.rawDependencies) {
            if (regularByName.has(dep) && !selectedNames.has(dep)) {
              queue.push(dep);
            }
          }
        }
      }
    } else {
      // No `products:` block: exclude targets that are exclusively referenced by non-library targets
      const excludedHelperNames = new Set<string>();
      for (const nonLib of parsed.targets) {
        if (nonLib.kind !== 'target') {
          for (const dep of nonLib.rawDependencies) {
            if (regularByName.has(dep)) excludedHelperNames.add(dep);
          }
        }
      }
      selectedNames = new Set(
        regularTargets.map((t) => t.name).filter((name) => !excludedHelperNames.has(name))
      );
    }

    for (const target of regularTargets) {
      if (!selectedNames.has(target.name)) continue;
      if (reservedTargetNames.has(target.name)) continue;
      if (discoveredByName.has(target.name)) continue;

      let sourceDir: string;
      if (target.path !== undefined) {
        sourceDir = path.resolve(pkgDir, target.path);
      } else {
        const defaultSourcesNamed = path.join(pkgDir, 'Sources', target.name);
        const altSourceNamed = path.join(pkgDir, 'Source', target.name);
        const defaultSourcesRoot = path.join(pkgDir, 'Sources');
        if (fs.existsSync(defaultSourcesNamed)) {
          sourceDir = defaultSourcesNamed;
        } else if (fs.existsSync(altSourceNamed)) {
          sourceDir = altSourceNamed;
        } else if (regularTargets.length === 1 && fs.existsSync(defaultSourcesRoot)) {
          sourceDir = defaultSourcesRoot;
        } else {
          continue;
        }
      }

      if (!isPathWithinRoot(resolvedRoot, sourceDir)) continue;
      const swiftFiles = collectLocalTargetSwiftFiles(
        sourceDir,
        pkgDir,
        target.exclude,
        target.sources
      );
      if (swiftFiles.length === 0) continue;

      discoveredByName.set(target.name, {
        name: target.name,
        packageDir: pkgDir,
        manifestPath,
        sourceDir,
        swiftFiles,
        localDependencies: [],
        rawDependencies: target.rawDependencies,
        languageMode,
      });
    }
  }

  // Resolve inter-target local dependencies & break any cycles deterministically
  const allTargets = Array.from(discoveredByName.values()).sort((a, b) =>
    a.name.localeCompare(b.name)
  );
  for (const target of allTargets) {
    target.localDependencies = target.rawDependencies.filter(
      (dep) => dep !== target.name && discoveredByName.has(dep)
    );
  }

  // Break any dependency cycles using DFS
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const breakCycles = (name: string) => {
    if (visited.has(name)) return;
    visiting.add(name);
    const target = discoveredByName.get(name)!;
    const safeDeps: string[] = [];
    for (const dep of target.localDependencies) {
      if (visiting.has(dep)) continue;
      safeDeps.push(dep);
      breakCycles(dep);
    }
    target.localDependencies = safeDeps;
    visiting.delete(name);
    visited.add(name);
  };
  for (const target of allTargets) {
    breakCycles(target.name);
  }

  return allTargets;
}

function filterRedundantExternalDependencies(
  emittedExt: ResolvedSwiftPackageEntry[],
  localPackageTargets: readonly DiscoveredLocalSwiftPackageTarget[]
): ResolvedSwiftPackageEntry[] {
  if (localPackageTargets.length === 0 || emittedExt.length === 0) return emittedExt;
  const localNames = new Set(localPackageTargets.map((t) => t.name));
  const localPkgDirs = new Set(localPackageTargets.map((t) => path.resolve(t.packageDir)));

  return emittedExt.filter((ext) => {
    if (ext.pinningStrategy === 'local-path') {
      const pathMatch = /path:\s*"([^"]+)"/.exec(ext.packageClause);
      if (pathMatch && localPkgDirs.has(path.resolve(pathMatch[1]!))) {
        return false;
      }
      if (ext.products.length > 0 && ext.products.every((p) => localNames.has(p.name))) {
        return false;
      }
    }
    return true;
  });
}

function computeToolchainHash(
  workspaceRoot: string,
  swiftSdk: string,
  appStructName: string | null,
  rootViewName: string | null,
  discoveredTargets: DiscoveredSdkTarget[],
  appLanguageMode: SwiftLanguageMode,
  resolvedExternalDeps?: ResolvedExternalDependenciesResult,
  localPackageTargets: readonly DiscoveredLocalSwiftPackageTarget[] = []
): string {
  const hash = createHash('sha256');
  hash.update(`bridge:${BRIDGE_GENERATOR_VERSION}\n`);
  hash.update(`sdk:${swiftSdk}\n`);
  hash.update(`appStruct:${appStructName ?? ''}\n`);
  hash.update(`rootView:${rootViewName ?? ''}\n`);
  hash.update(`appLanguageMode:${appLanguageMode}\n`);
  hash.update(`targets:${discoveredTargets.map((t) => t.name).join(',')}\n`);
  if (localPackageTargets.length > 0) {
    hash.update(
      `localTargets:${localPackageTargets
        .map((t) => `${t.name}:${t.languageMode}:${t.localDependencies.join('+')}`)
        .join('|')}\n`
    );
  }
  if (resolvedExternalDeps && resolvedExternalDeps.emittedDependencies.length > 0) {
    hash.update(
      `externalDeps:${resolvedExternalDeps.emittedDependencies
        .map((d) => `${d.identity}:${d.packageClause}:${d.products.map((p) => p.name).join('+')}`)
        .join('|')}\n`
    );
  }

  for (const target of discoveredTargets) {
    for (const abs of target.swiftFiles) {
      const rel = path.relative(workspaceRoot, abs).split(path.sep).join('/');
      hash.update(`file:${rel}\n`);
      hash.update(fs.readFileSync(abs));
      hash.update('\n');
    }
  }

  const macroRel = 'swift/OpenPeachSDK/MacroPlugin/main.swift';
  const macroAbs = path.join(workspaceRoot, macroRel);
  hash.update(`file:${macroRel}\n`);
  if (fs.existsSync(macroAbs)) {
    hash.update(fs.readFileSync(macroAbs));
  }
  hash.update('\n');

  return hash.digest('hex');
}

/**
 * Strips `@main` attributes outside Swift comments and string literals,
 * preserving line numbers for accurate compiler diagnostics.
 */
function stripMainAttribute(source: string): string {
  let out = '';
  let i = 0;
  const n = source.length;
  let inString = false;
  let blockDepth = 0;

  while (i < n) {
    const ch = source[i]!;
    const next = i + 1 < n ? source[i + 1]! : '';

    if (blockDepth > 0) {
      if (ch === '/' && next === '*') {
        blockDepth += 1;
        out += '/*';
        i += 2;
      } else if (ch === '*' && next === '/') {
        blockDepth -= 1;
        out += '*/';
        i += 2;
      } else {
        out += ch;
        i += 1;
      }
      continue;
    }

    if (inString) {
      out += ch;
      if (ch === '\\' && i + 1 < n) {
        out += next;
        i += 2;
        continue;
      }
      if (ch === '"') {
        inString = false;
      }
      i += 1;
      continue;
    }

    if (ch === '"') {
      inString = true;
      out += ch;
      i += 1;
      continue;
    }

    if (ch === '/' && next === '/') {
      out += '//';
      i += 2;
      while (i < n && source[i] !== '\n') {
        out += source[i]!;
        i += 1;
      }
      continue;
    }

    if (ch === '/' && next === '*') {
      blockDepth = 1;
      out += '/*';
      i += 2;
      continue;
    }

    if (ch === '@' && source.slice(i, i + 5) === '@main') {
      const after = i + 5 < n ? source[i + 5]! : '';
      if (!/[A-Za-z0-9_]/.test(after)) {
        out += '/* @main */';
        i += 5;
        continue;
      }
    }

    out += ch;
    i += 1;
  }

  return out;
}

function detectFallbackViewName(scan: ScannedSwiftUIProject): string {
  if (scan.rootViewName) return scan.rootViewName;
  const viewRe =
    /(?:(?:public|internal|private|fileprivate|final)\s+)*struct\s+([A-Za-z_][A-Za-z0-9_]*)\s*:\s*[^{]*\bView\b/;
  let firstFound: string | null = null;
  for (const filePath of scan.swiftSources) {
    const content = fs.readFileSync(filePath, 'utf8');
    const match = viewRe.exec(content);
    if (match) {
      const name = match[1]!;
      if (name === 'ContentView') return name;
      if (!firstFound) firstFound = name;
    }
  }
  return firstFound ?? 'ContentView';
}

/** Declares a local package's target in the app's manifest. `sdkEntries` is what every target may import. */
function localTargetBlock(
  target: DiscoveredLocalSwiftPackageTarget,
  sdkEntries: readonly string[],
  externalProducts: ReadonlyMap<string, string>
): string {
  const dependencies = new Set(target.localDependencies.map((name) => `"${escapeSwiftString(name)}"`));
  if (target.publicHeadersPath === undefined) {
    for (const entry of sdkEntries) dependencies.add(entry);
    for (const name of target.rawDependencies) {
      const product = externalProducts.get(name);
      if (product) dependencies.add(product);
    }
  } else {
    // C code sees the SDK's C headers only.
    for (const entry of sdkEntries) if (entry.includes('"OpenPeachMach"')) dependencies.add(entry);
  }
  const settings = {
    cSettings: target.settings?.cSettings ?? [],
    cxxSettings: target.settings?.cxxSettings ?? [],
    swiftSettings: [
      target.languageMode === 'v5' ? '.swiftLanguageMode(.v5)' : '.swiftLanguageMode(.v6)',
      ...(target.settings?.swiftSettings ?? []),
    ],
  };
  const lines = [
    `name: "${escapeSwiftString(target.name)}"`,
    `dependencies: [${[...dependencies].join(', ')}]`,
    ...(target.publicHeadersPath === undefined
      ? []
      : [`publicHeadersPath: "${escapeSwiftString(target.publicHeadersPath)}"`]),
    ...Object.entries(settings).flatMap(([argument, values]) =>
      values.length === 0 || (argument === 'swiftSettings' && target.publicHeadersPath !== undefined)
        ? []
        : [`${argument}: [\n${values.map((value) => `                ${value},\n`).join('')}            ]`]
    ),
  ];
  return `        .target(\n${lines.map((line) => `            ${line}`).join(',\n')}\n        ),`;
}

/**
 * Generates an ephemeral `Package.swift` for the framework pipeline (`UIKit` / `QuartzCore` /
 * `OpenPeachSDK`), linking the app executable against the local `swift/OpenPeachSDK` package
 * and exporting all `op_commit.h` wasm entry points (`--export-if-defined`).
 */
export function generateFrameworkPackageSwift(
  sdkPackagePath: string,
  appLanguageMode: SwiftLanguageMode = 'v5',
  externalDependencies?: ResolvedExternalDependenciesResult,
  localPackageTargets: readonly DiscoveredLocalSwiftPackageTarget[] = [],
  requiredSdkProducts?: readonly string[],
  includeWasiDarwinShim: boolean = false,
  cModules?: Pick<PreparedCModules, 'swiftcFlags' | 'linkerArguments'>,
  compilationConditions: readonly string[] = []
): string {
  const emittedExt = filterRedundantExternalDependencies(
    externalDependencies?.emittedDependencies ?? [],
    localPackageTargets
  );
  const packageDepLines: string[] = [
    `        .package(path: "${escapeSwiftString(sdkPackagePath)}"),`,
    ...emittedExt.map((d) => `        ${d.packageClause},`),
  ];

  const effectiveSdkProducts: readonly string[] =
    requiredSdkProducts && requiredSdkProducts.length > 0
      ? requiredSdkProducts
      : OPENPEACH_SDK_PRODUCTS;
  const sdkProductEntries: string[] = effectiveSdkProducts.map(
    (prod) => `.product(name: "${prod}", package: "OpenPeachSDK")`
  );
  const isBuildToolPluginProduct = (name: string): boolean =>
    name.startsWith('plugin:') || /BuildToolPlugin$/i.test(name) || /LintPlugin$/i.test(name);
  const externalProductByName = new Map<string, string>();
  for (const ext of emittedExt) {
    for (const prod of ext.products) {
      if (isBuildToolPluginProduct(prod.name)) continue;
      externalProductByName.set(
        prod.name,
        `.product(name: "${escapeSwiftString(prod.name)}", package: "${escapeSwiftString(prod.package)}")`
      );
    }
  }

  const darwinTargetBlock = includeWasiDarwinShim
    ? `        .target(\n            name: "OpenPeachWasiDarwin",\n            dependencies: [.product(name: "OpenPeachMach", package: "OpenPeachSDK")],\n            path: "Sources/OpenPeachWasiDarwin"\n        ),\n`
    : '';
  const localTargetBlocks = localPackageTargets
    .map((localTarget) =>
      localTargetBlock(
        localTarget,
        [...sdkProductEntries, ...(includeWasiDarwinShim ? ['"OpenPeachWasiDarwin"'] : [])],
        externalProductByName
      )
    )
    .join('\n');

  const execDepEntries: string[] = [
    ...sdkProductEntries,
    ...(includeWasiDarwinShim ? ['"OpenPeachWasiDarwin"'] : []),
    ...localPackageTargets.map((t) => `"${escapeSwiftString(t.name)}"`),
  ];
  for (const ext of emittedExt) {
    for (const prod of ext.products) {
      if (isBuildToolPluginProduct(prod.name)) continue;
      execDepEntries.push(
        `.product(name: "${escapeSwiftString(prod.name)}", package: "${escapeSwiftString(prod.package)}")`
      );
    }
  }
  const execDeps = execDepEntries.join(', ');
  const langModeSetting =
    appLanguageMode === 'v5' ? '.swiftLanguageMode(.v5)' : '.swiftLanguageMode(.v6)';
  const exportFlags = SDK_APP_EXPORTS
    .map((sym) => `                        "-Xlinker", "--export-if-defined=${sym}",`)
    .join('\n');

  const linkerFlags = [...SDK_APP_LINKER_ARGUMENTS, ...(cModules?.linkerArguments ?? [])]
    .map((argument) => `                        "-Xlinker", "${escapeSwiftString(argument)}",`)
    .join('\n');
  const cModuleSettings = cModules
    ? `\n                .unsafeFlags([${cModules.swiftcFlags.map((flag) => `"${escapeSwiftString(flag)}"`).join(', ')}]),`
    : '';
  const conditionSettings = compilationConditions
    .map((name) => `\n                .define("${escapeSwiftString(name)}"),`)
    .join('');

  const localTargetsPrefix =
    darwinTargetBlock + (localTargetBlocks.length > 0 ? `${localTargetBlocks}\n` : '');

  // A dependency's traits came with 6.1, and a target's default isolation with 6.2.
  const toolsVersion = localTargetBlocks.includes('.defaultIsolation(')
    ? '6.2'
    : externalDependencies?.emittedDependencies.some(({ traits }) => traits)
      ? '6.1'
      : '6.0';
  return `// swift-tools-version: ${toolsVersion}
import PackageDescription

let package = Package(
    name: "${TARGET_NAME}",
    products: [
        .executable(name: "${TARGET_NAME}", targets: ["${TARGET_NAME}"]),
    ],
    dependencies: [
${packageDepLines.join('\n')}
    ],
    targets: [
${localTargetsPrefix}        .executableTarget(
            name: "${TARGET_NAME}",
            dependencies: [${execDeps}],
            swiftSettings: [
                ${langModeSetting},${conditionSettings}${cModuleSettings}
            ],
            linkerSettings: [
                .unsafeFlags(
                    [
                        "-Xlinker", "--gc-sections",
                        "-Xlinker", "--strip-all",
${linkerFlags}
${exportFlags}
                    ],
                    .when(platforms: [.wasi])
                ),
            ]
        ),
    ]
)
`;
}

const SDK_SOURCE_FILE_RE = /\.(swift|c|h|m|mm|cpp|modulemap)$/i;

function collectSdkFilesSorted(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const out: string[] = [];
  const walk = (current: string) => {
    const entries = fs.readdirSync(current, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (SDK_SOURCE_FILE_RE.test(entry.name)) {
        out.push(full);
      }
    }
  };
  walk(dir);
  out.sort((a, b) => a.localeCompare(b));
  return out;
}

const DEFAULT_OPENPEACH_SDK_HASH_TTL_MS = 2_000;

interface CachedOpenPeachSdkHash {
  sdkPackageDir: string;
  sdkHash: string;
  swiftSdk: string;
  compilerFlags: string[];
  files: string[];
  fileStats: Array<{ path: string; mtimeMs: number; size: number }>;
  checkedAt: number;
}

const openPeachSdkHashCache = new Map<string, CachedOpenPeachSdkHash>();

function copyFileFastSync(src: string, dst: string): void {
  try {
    fs.copyFileSync(src, dst, fs.constants.COPYFILE_FICLONE);
  } catch {
    fs.copyFileSync(src, dst);
  }
}

/**
 * Copies `srcPath` to `dstPath` via copy-on-write clone and appends the ~25-byte
 * `openpeach.entry` custom section without reading/copying the entire multi-MB `.wasm` in RAM.
 */
function copyWasmWithAppEntrySectionSync(
  srcPath: string,
  dstPath: string,
  appEntryName: string | null
): void {
  copyFileFastSync(srcPath, dstPath);
  if (!appEntryName) return;
  const section = encodeWasmAppEntrySection(appEntryName);
  if (!section) return;
  const sectionSize = section.byteLength;
  const fileSize = fs.statSync(dstPath).size;
  if (fileSize >= sectionSize) {
    const tail = Buffer.allocUnsafe(sectionSize);
    const fd = fs.openSync(dstPath, 'r');
    let bytesRead = 0;
    try {
      bytesRead = fs.readSync(fd, tail, 0, sectionSize, fileSize - sectionSize);
    } finally {
      fs.closeSync(fd);
    }
    if (bytesRead === sectionSize) {
      let alreadyPresent = true;
      for (let i = 0; i < sectionSize; i++) {
        if (tail[i] !== section[i]) {
          alreadyPresent = false;
          break;
        }
      }
      if (alreadyPresent) return;
    }
  }
  fs.appendFileSync(dstPath, section);
}

/**
 * Computes a deterministic SHA-256 content hash across `swift/OpenPeachSDK/Package.swift`,
 * all source/header files under `swift/OpenPeachSDK/Sources/`, the SwiftWasm SDK id, and
 * compiler flags. Used to key the prebuilt SDK cache under `.openpeach-cache/swiftwasm`.
 */
export function computeOpenPeachSdkHash(
  options: Pick<BuildOpenPeachSdkOptions, 'workspaceRoot' | 'swiftSdk' | 'compilerFlags'> & {
    /** Bypass the in-memory TTL and stat cache to force a fresh disk walk and SHA-256 recomputation. */
    bypassCache?: boolean;
    /** Revalidation TTL in milliseconds (defaults to 2000 ms). Pass 0 to always re-stat files. */
    ttlMs?: number;
  } = {}
): {
  sdkPackageDir: string;
  sdkHash: string;
  swiftSdk: string;
  compilerFlags: string[];
  files: string[];
} {
  const workspaceRoot = path.resolve(options.workspaceRoot ?? DEFAULT_WORKSPACE_ROOT);
  const sdkPackageDir = path.join(workspaceRoot, 'swift/OpenPeachSDK');
  const swiftSdk = options.swiftSdk ?? DEFAULT_SWIFT_SDK;
  const compilerFlags = [
    ...DEFAULT_OPENPEACH_SDK_COMPILER_FLAGS,
    ...(options.compilerFlags ?? []),
  ];
  const bypassCache = options.bypassCache === true;
  const ttlMs = options.ttlMs ?? DEFAULT_OPENPEACH_SDK_HASH_TTL_MS;

  const cacheKey = `${sdkPackageDir}\0${swiftSdk}\0${JSON.stringify(compilerFlags)}`;
  const cached = openPeachSdkHashCache.get(cacheKey);
  const now = performance.now();
  if (!bypassCache && cached && ttlMs > 0 && now - cached.checkedAt < ttlMs) {
    return {
      sdkPackageDir: cached.sdkPackageDir,
      sdkHash: cached.sdkHash,
      swiftSdk: cached.swiftSdk,
      compilerFlags: [...cached.compilerFlags],
      files: [...cached.files],
    };
  }

  const manifestPath = path.join(sdkPackageDir, 'Package.swift');
  const sourcesDir = path.join(sdkPackageDir, 'Sources');
  const sourceFiles = collectSdkFilesSorted(sourcesDir);
  const files = fs.existsSync(manifestPath) ? [manifestPath, ...sourceFiles] : sourceFiles;

  if (!bypassCache && cached && cached.fileStats.length === files.length) {
    let allMatch = true;
    for (let i = 0; i < files.length; i++) {
      const abs = files[i]!;
      const prev = cached.fileStats[i]!;
      if (prev.path !== abs) {
        allMatch = false;
        break;
      }
      try {
        const st = fs.statSync(abs);
        if (st.mtimeMs !== prev.mtimeMs || st.size !== prev.size) {
          allMatch = false;
          break;
        }
      } catch {
        allMatch = false;
        break;
      }
    }
    if (allMatch) {
      cached.checkedAt = performance.now();
      return {
        sdkPackageDir: cached.sdkPackageDir,
        sdkHash: cached.sdkHash,
        swiftSdk: cached.swiftSdk,
        compilerFlags: [...cached.compilerFlags],
        files: [...cached.files],
      };
    }
  }

  const hash = createHash('sha256');
  hash.update(`openpeach-sdk-prebuilt-v1\n`);
  hash.update(`sdk:${swiftSdk}\n`);
  hash.update(`flags:${JSON.stringify(compilerFlags)}\n`);
  const fileStats: Array<{ path: string; mtimeMs: number; size: number }> = [];
  for (const abs of files) {
    const rel = path.relative(sdkPackageDir, abs).split(path.sep).join('/');
    const st = fs.statSync(abs);
    fileStats.push({ path: abs, mtimeMs: st.mtimeMs, size: st.size });
    hash.update(`file:${rel}\n`);
    hash.update(fs.readFileSync(abs));
    hash.update('\n');
  }

  const sdkHash = hash.digest('hex');
  openPeachSdkHashCache.set(cacheKey, {
    sdkPackageDir,
    sdkHash,
    swiftSdk,
    compilerFlags: [...compilerFlags],
    files: [...files],
    fileStats,
    checkedAt: performance.now(),
  });

  return {
    sdkPackageDir,
    sdkHash,
    swiftSdk,
    compilerFlags,
    files,
  };
}

interface SdkPrebuiltMeta {
  sdkHash: string;
  swiftSdk: string;
  compilerFlags: string[];
  products: string[];
  builtAt: string;
}

function isSdkPrebuiltValid(metaPath: string, scratchPath: string, expectedHash: string): boolean {
  if (!fs.existsSync(metaPath) || !fs.existsSync(scratchPath)) return false;
  try {
    const parsed = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as Partial<SdkPrebuiltMeta>;
    return parsed.sdkHash === expectedHash;
  } catch {
    return false;
  }
}

function buildSdkPrebuiltPlan(
  options: BuildOpenPeachSdkOptions = {},
  precomputedInfo?: ReturnType<typeof computeOpenPeachSdkHash>
) {
  const started = performance.now();
  const workspaceRoot = path.resolve(options.workspaceRoot ?? DEFAULT_WORKSPACE_ROOT);
  const sharedCacheDir = resolveSharedSwiftWasmCacheDir(workspaceRoot, {
    sharedCacheDir: options.sharedCacheDir,
  });
  const info = precomputedInfo ?? computeOpenPeachSdkHash(options);
  const cacheDir = path.join(sharedCacheDir, `sdk-${info.sdkHash.slice(0, 16)}`);
  const scratchPath = path.join(cacheDir, '.build');
  const metaPath = path.join(cacheDir, 'sdk-meta.json');
  const lockPath = path.join(sharedCacheDir, '.sdk-build.lock');
  const swiftExec = resolveSwiftExecutable();
  const args = [
    swiftExec,
    'build',
    '--package-path',
    info.sdkPackageDir,
    '--scratch-path',
    scratchPath,
    '--swift-sdk',
    info.swiftSdk,
    ...info.compilerFlags,
  ];
  const commandStr = args.join(' ');

  const ensureLinkManifest = (): string | undefined => {
    const existing = readSdkLinkManifest(cacheDir, info.sdkHash);
    if (existing) {
      return path.join(cacheDir, SDK_LINK_MANIFEST_FILENAME);
    }
    const manifest = buildSdkLinkManifest({
      sdkPackageDir: info.sdkPackageDir,
      sdkHash: info.sdkHash,
      swiftSdk: info.swiftSdk,
      scratchPath,
      compilerFlags: info.compilerFlags,
    });
    if (!manifest) return undefined;
    return writeSdkLinkManifest(cacheDir, manifest);
  };

  const hitResult = (): OpenPeachSdkPrebuiltResult | null => {
    if (!options.forceRebuild && isSdkPrebuiltValid(metaPath, scratchPath, info.sdkHash)) {
      const linkManifestPath = ensureLinkManifest();
      return {
        sdkPackageDir: info.sdkPackageDir,
        sdkHash: info.sdkHash,
        cacheDir,
        scratchPath,
        swiftSdk: info.swiftSdk,
        products: [...OPENPEACH_SDK_PRODUCTS],
        ...(linkManifestPath ? { linkManifestPath } : {}),
        cacheHit: true,
        durationMs: performance.now() - started,
      };
    }
    return null;
  };

  const prepare = () => {
    fs.mkdirSync(sharedCacheDir, { recursive: true });
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.rmSync(metaPath, { force: true });
    fs.rmSync(path.join(cacheDir, SDK_LINK_MANIFEST_FILENAME), { force: true });
  };

  const complete = (proc: SwiftWasmCompileOutput): OpenPeachSdkPrebuiltResult => {
    if (proc.exitCode !== 0) {
      fs.rmSync(metaPath, { force: true });
      const combined = [proc.stderr, proc.stdout].filter(Boolean).join('\n');
      const diagnostics = parseSwiftDiagnostics(combined);
      const firstErr = diagnostics.find((d) => d.severity === 'error');
      const summary = firstErr
        ? `${firstErr.file}:${firstErr.line}:${firstErr.column}: ${firstErr.message}`
        : (proc.stderr || proc.stdout || 'unknown OpenPeachSDK build failure').trim().split('\n')[0]!;
      throw new SwiftWasmBuildError({
        message: `OpenPeachSDK prebuilt build failed (exit ${proc.exitCode}): ${summary}`,
        exitCode: proc.exitCode,
        stdout: proc.stdout,
        stderr: proc.stderr,
        diagnostics,
        command: commandStr,
        projectDir: info.sdkPackageDir,
        cacheDir,
      });
    }
    const linkManifestPath = ensureLinkManifest();
    const meta: SdkPrebuiltMeta = {
      sdkHash: info.sdkHash,
      swiftSdk: info.swiftSdk,
      compilerFlags: info.compilerFlags,
      products: [...OPENPEACH_SDK_PRODUCTS],
      builtAt: new Date().toISOString(),
    };
    const tmpMeta = `${metaPath}.tmp.${process.pid}.${Date.now()}`;
    fs.writeFileSync(tmpMeta, JSON.stringify(meta, null, 2));
    fs.renameSync(tmpMeta, metaPath);
    return {
      sdkPackageDir: info.sdkPackageDir,
      sdkHash: info.sdkHash,
      cacheDir,
      scratchPath,
      swiftSdk: info.swiftSdk,
      products: [...OPENPEACH_SDK_PRODUCTS],
      ...(linkManifestPath ? { linkManifestPath } : {}),
      cacheHit: false,
      durationMs: performance.now() - started,
    };
  };

  return {
    workspaceRoot,
    lockPath,
    lockOptions: {
      timeoutMs: options.lockTimeoutMs,
      staleMs: options.staleLockMs,
      buildKey: `sdk-${info.sdkHash}`,
    },
    args,
    hitResult,
    prepare,
    complete,
  };
}

/**
 * Builds `swift/OpenPeachSDK` for SwiftWasm into a content-hashed prebuilt cache
 * under `.openpeach-cache/swiftwasm/sdk-<hash>/`. Subsequent builds with unchanged SDK
 * sources return immediately with `cacheHit: true`.
 */
function buildOpenPeachSdkPrebuiltWithInfo(
  options: BuildOpenPeachSdkOptions = {},
  precomputedInfo?: ReturnType<typeof computeOpenPeachSdkHash>
): OpenPeachSdkPrebuiltResult {
  const plan = buildSdkPrebuiltPlan(options, precomputedInfo);
  const hit = plan.hitResult();
  if (hit) return hit;

  return withBuildLock(
    plan.lockPath,
    (lock) => {
      const lockedHit = plan.hitResult();
      if (lockedHit) return lockedHit;
      plan.prepare();
      lock.refresh();
      const proc = Bun.spawnSync(plan.args, {
        cwd: plan.workspaceRoot,
        stdout: 'pipe',
        stderr: 'pipe',
      });
      lock.refresh();
      return plan.complete({
        exitCode: proc.exitCode,
        stdout: new TextDecoder().decode(proc.stdout),
        stderr: new TextDecoder().decode(proc.stderr),
      });
    },
    plan.lockOptions
  );
}

export function buildOpenPeachSdkPrebuilt(
  options: BuildOpenPeachSdkOptions = {}
): OpenPeachSdkPrebuiltResult {
  return buildOpenPeachSdkPrebuiltWithInfo(options);
}

async function buildOpenPeachSdkPrebuiltAsyncWithInfo(
  options: BuildOpenPeachSdkOptions = {},
  precomputedInfo?: ReturnType<typeof computeOpenPeachSdkHash>
): Promise<OpenPeachSdkPrebuiltResult> {
  const plan = buildSdkPrebuiltPlan(options, precomputedInfo);
  const hit = plan.hitResult();
  if (hit) return hit;

  return withBuildLockAsync(
    plan.lockPath,
    async () => {
      const lockedHit = plan.hitResult();
      if (lockedHit) return lockedHit;
      plan.prepare();
      const proc = Bun.spawn(plan.args, {
        cwd: plan.workspaceRoot,
        stdout: 'pipe',
        stderr: 'pipe',
      });
      const [stdout, stderr, exitCode] = await Promise.all([
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
        proc.exited,
      ]);
      return plan.complete({ exitCode, stdout, stderr });
    },
    plan.lockOptions
  );
}

/**
 * Async variant of {@link buildOpenPeachSdkPrebuilt} that keeps the event loop responsive.
 */
export async function buildOpenPeachSdkPrebuiltAsync(
  options: BuildOpenPeachSdkOptions = {}
): Promise<OpenPeachSdkPrebuiltResult> {
  return buildOpenPeachSdkPrebuiltAsyncWithInfo(options);
}

function seedAppScratchFromPrebuiltSdk(cacheDir: string, sdkScratchPath: string): void {
  const appBuildDir = path.join(cacheDir, '.build');
  if (fs.existsSync(appBuildDir) || !fs.existsSync(sdkScratchPath)) return;
  try {
    fs.cpSync(sdkScratchPath, appBuildDir, {
      recursive: true,
      force: false,
      errorOnExist: false,
      filter: (src) => {
        const base = path.basename(src);
        return base !== 'ModuleCache.noindex' && base !== 'ModuleCache';
      },
    });
  } catch {
    // Best-effort seed; SwiftPM will compile cleanly if seeding fails.
  }
}

export function generatePackageSwift(
  discoveredTargets: AppleFrameworkTargetSpec[] = [...CORE_SDK_TARGETS],
  appLanguageMode: SwiftLanguageMode = 'v5',
  externalDependencies?: ResolvedExternalDependenciesResult,
  localPackageTargets: readonly DiscoveredLocalSwiftPackageTarget[] = []
): string {
  const availableNames = new Set(discoveredTargets.map((t) => t.name));

  const emittedExt = filterRedundantExternalDependencies(
    externalDependencies?.emittedDependencies ?? [],
    localPackageTargets
  );
  const isBuildToolPluginProduct = (name: string): boolean =>
    name.startsWith('plugin:') || /BuildToolPlugin$/i.test(name) || /LintPlugin$/i.test(name);
  const externalProductByName = new Map<string, string>();
  for (const ext of emittedExt) {
    for (const prod of ext.products) {
      if (isBuildToolPluginProduct(prod.name)) continue;
      externalProductByName.set(
        prod.name,
        `.product(name: "${escapeSwiftString(prod.name)}", package: "${escapeSwiftString(prod.package)}")`
      );
    }
  }

  const sdkTargetBlocks = discoveredTargets.map((target) => {
    const deps = target.dependencies.filter((d) => availableNames.has(d));
    const depsLine =
      deps.length > 0
        ? `,\n            dependencies: [${deps.map((d) => `"${d}"`).join(', ')}]`
        : '';
    return `        .target(\n            name: "${target.name}"${depsLine}\n        ),`;
  });

  const sdkTargets = discoveredTargets.map((t) => `"${escapeSwiftString(t.name)}"`);
  const localTargetBlocks = localPackageTargets.map((localTarget) =>
    localTargetBlock(localTarget, sdkTargets, externalProductByName)
  );

  const targetBlocks = [...sdkTargetBlocks, ...localTargetBlocks].join('\n');

  const packageDependenciesBlock =
    emittedExt.length > 0
      ? `\n    dependencies: [\n${emittedExt
          .map((d) => `        ${d.packageClause},`)
          .join('\n')}\n    ],`
      : '';

  const execDepEntries: string[] = [
    ...discoveredTargets.map((t) => `"${t.name}"`),
    ...localPackageTargets.map((t) => `"${escapeSwiftString(t.name)}"`),
  ];
  for (const ext of emittedExt) {
    for (const prod of ext.products) {
      if (isBuildToolPluginProduct(prod.name)) continue;
      execDepEntries.push(
        `.product(name: "${escapeSwiftString(prod.name)}", package: "${escapeSwiftString(prod.package)}")`
      );
    }
  }
  const execDeps = execDepEntries.join(', ');
  const langModeSetting =
    appLanguageMode === 'v5' ? '.swiftLanguageMode(.v5)' : '.swiftLanguageMode(.v6)';

  return `// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "${TARGET_NAME}",
    products: [
        .executable(name: "${TARGET_NAME}", targets: ["${TARGET_NAME}"]),
    ],${packageDependenciesBlock}
    targets: [
${targetBlocks}
        .executableTarget(
            name: "${TARGET_NAME}",
            dependencies: [${execDeps}],
            swiftSettings: [
                ${langModeSetting},
            ],
            linkerSettings: [
                .unsafeFlags(
                    [
                        "-Xlinker", "--strip-all",
                        "-Xlinker", "--export=op_app_init",
                        "-Xlinker", "--export=op_app_render",
                        "-Xlinker", "--export=op_app_dispatch_event",
                        "-Xlinker", "--export=op_app_alloc",
                        "-Xlinker", "--export=op_app_free",
                        "-Xlinker", "--export=op_app_get_buf_ptr",
                        "-Xlinker", "--export=op_app_get_buf_len",
                        "-Xlinker", "--export=op_landmarks_render",
                        "-Xlinker", "--export=op_landmarks_get_buf_ptr",
                        "-Xlinker", "--export=op_landmarks_get_buf_len",
                        "-Xlinker", "--export=op_landmarks_toggle_favorites",
                        "-Xlinker", "--export=op_landmarks_select_landmark",
                        "-Xlinker", "--export=op_landmarks_navigate_back",
                        "-Xlinker", "--export=op_landmarks_is_favorites_only",
                        "-Xlinker", "--export=op_landmarks_current_screen_id",
                    ],
                    .when(platforms: [.wasi])
                ),
            ]
        ),
    ]
)
`;
}

function generateWasmBridgeSwift(scan: ScannedSwiftUIProject): string {
  const hasAppStruct = typeof scan.appStructName === 'string' && scan.appStructName.length > 0;
  const synthesizedAppDecl = hasAppStruct
    ? ''
    : `
private struct OpenPeachSynthesizedApp: App {
    var body: some Scene {
        WindowGroup {
            ${detectFallbackViewName(scan)}()
        }
    }
}
`;
  const appTypeName = hasAppStruct ? scan.appStructName! : 'OpenPeachSynthesizedApp';

  return `import Foundation
@_exported import Observation
import SwiftUI
${synthesizedAppDecl}
@main
struct OpenPeachWasmEntry {
    static func main() {
        // WASI _start entry point; rendering is driven by exported C-ABI symbols.
    }
}

private final class OpenPeachWasmBridgeState {
    nonisolated(unsafe) static let shared = OpenPeachWasmBridgeState()

    var runtimeRoot: OpenPeachRuntimeRoot<${appTypeName}>? = nil
    var showFavoritesOnly: Bool = false
    var selectedItemId: Int32 = 0

    // Explicitly owned reusable UTF-8 output buffer (zero escaping Array pointer hazards)
    private var outputPtr: UnsafeMutablePointer<UInt8>? = nil
    private var outputCapacity: Int = 0
    private var outputLength: Int = 0

    deinit {
        outputPtr?.deallocate()
    }

    @discardableResult
    func ensureInitialized() -> OpenPeachRuntimeRoot<${appTypeName}> {
        if let existing = runtimeRoot {
            return existing
        }
        let created = OpenPeachRuntimeRoot<${appTypeName}>()
        runtimeRoot = created
        return created
    }

    func syncScreenMode() {
        if selectedItemId > 0 {
            OpenPeachScreenMode.overrideScreen = "detail:\\(selectedItemId)"
        } else if showFavoritesOnly {
            OpenPeachScreenMode.overrideScreen = "favorites"
        } else {
            OpenPeachScreenMode.overrideScreen = "list"
        }
    }

    @discardableResult
    func storeOutputUTF8(_ text: String) -> Int32 {
        let bytes = Array(text.utf8)
        let count = bytes.count
        if count > outputCapacity {
            outputPtr?.deallocate()
            let newCapacity = max(count, max(outputCapacity * 2, 4096))
            outputPtr = UnsafeMutablePointer<UInt8>.allocate(capacity: newCapacity)
            outputCapacity = newCapacity
        }
        if let ptr = outputPtr, count > 0 {
            bytes.withUnsafeBytes { raw in
                if let src = raw.baseAddress {
                    UnsafeMutableRawPointer(ptr).copyMemory(from: src, byteCount: count)
                }
            }
        }
        outputLength = count
        return Int32(count)
    }

    func getOutputPointer() -> UnsafePointer<UInt8>? {
        if outputLength == 0 && outputPtr == nil {
            _ = render(width: nil, height: nil, scale: nil)
        }
        guard let ptr = outputPtr else { return nil }
        return UnsafePointer(ptr)
    }

    func getOutputLength() -> Int32 {
        Int32(outputLength)
    }

    func render(width: Double? = nil, height: Double? = nil, scale: Double? = nil) -> Int32 {
        let root = ensureInitialized()
        syncScreenMode()
        let json = root.renderSceneJSON(width: width, height: height, scale: scale)
        return storeOutputUTF8(json)
    }

    func dispatchEvent(jsonPtr: UnsafePointer<UInt8>?, jsonLen: Int32) -> Int32 {
        let root = ensureInitialized()
        guard let jsonPtr, jsonLen > 0 else {
            _ = storeOutputUTF8(openPeachSerializeJSON([
                "ok": false,
                "code": "EMPTY_PAYLOAD",
                "error": "Empty or null JSON event payload"
            ]))
            return -1
        }

        let data = Data(bytes: jsonPtr, count: Int(jsonLen))
        guard let rawJSON = String(data: data, encoding: .utf8) else {
            _ = storeOutputUTF8(openPeachSerializeJSON([
                "ok": false,
                "code": "INVALID_UTF8",
                "error": "Event payload is not valid UTF-8"
            ]))
            return -2
        }

        let decoded: OpenPeachJSONValue
        do {
            decoded = try JSONDecoder().decode(OpenPeachJSONValue.self, from: data)
        } catch {
            _ = storeOutputUTF8(openPeachSerializeJSON([
                "ok": false,
                "code": "MALFORMED_JSON",
                "error": "Malformed JSON event payload: \\(error)"
            ]))
            return -1
        }

        guard let eventObj = decoded.objectValue else {
            _ = storeOutputUTF8(openPeachSerializeJSON([
                "ok": false,
                "code": "INVALID_EVENT_OBJECT",
                "error": "Event payload must be a JSON object"
            ]))
            return -1
        }

        if let eventType = eventObj["type"]?.stringValue {
            switch eventType {
            case "toggle_favorites":
                showFavoritesOnly.toggle()
                selectedItemId = 0
            case "select_landmark", "select_item":
                if let idVal = eventObj["id"]?.intValue {
                    selectedItemId = Int32(idVal)
                }
            case "navigate_back":
                selectedItemId = 0
            case "viewport", "resize":
                let w = eventObj["width"]?.doubleValue ?? root.viewport.width
                let h = eventObj["height"]?.doubleValue ?? root.viewport.height
                let s = eventObj["scale"]?.doubleValue ?? root.viewport.scale
                root.viewport = OpenPeachViewport(width: w, height: h, scale: s)
            default:
                break
            }
        }

        root.recordEvent(eventObj, rawJSON: rawJSON)
        syncScreenMode()
        let json = root.renderSceneJSON()
        return storeOutputUTF8(json)
    }
}

@_cdecl("op_app_init")
public func op_app_init() -> Int32 {
    _ = OpenPeachWasmBridgeState.shared.ensureInitialized()
    return 0
}

@_cdecl("op_app_alloc")
public func op_app_alloc(_ len: Int32) -> UnsafeMutablePointer<UInt8>? {
    guard len > 0 else { return nil }
    return UnsafeMutablePointer<UInt8>.allocate(capacity: Int(len))
}

@_cdecl("op_app_free")
public func op_app_free(_ ptr: UnsafeMutablePointer<UInt8>?, _ len: Int32) {
    guard let ptr else { return }
    _ = len
    ptr.deallocate()
}

@_cdecl("op_app_render")
public func op_app_render(_ width: Double, _ height: Double, _ scale: Double) -> Int32 {
    OpenPeachWasmBridgeState.shared.render(width: width, height: height, scale: scale)
}

@_cdecl("op_app_dispatch_event")
public func op_app_dispatch_event(_ jsonPtr: UnsafePointer<UInt8>?, _ jsonLen: Int32) -> Int32 {
    OpenPeachWasmBridgeState.shared.dispatchEvent(jsonPtr: jsonPtr, jsonLen: jsonLen)
}

@_cdecl("op_app_get_buf_ptr")
public func op_app_get_buf_ptr() -> UnsafePointer<UInt8>? {
    OpenPeachWasmBridgeState.shared.getOutputPointer()
}

@_cdecl("op_app_get_buf_len")
public func op_app_get_buf_len() -> Int32 {
    OpenPeachWasmBridgeState.shared.getOutputLength()
}

@_cdecl("op_landmarks_render")
public func op_landmarks_render() -> Int32 {
    OpenPeachWasmBridgeState.shared.render()
}

@_cdecl("op_landmarks_get_buf_ptr")
public func op_landmarks_get_buf_ptr() -> UnsafePointer<UInt8>? {
    op_app_get_buf_ptr()
}

@_cdecl("op_landmarks_get_buf_len")
public func op_landmarks_get_buf_len() -> Int32 {
    op_app_get_buf_len()
}

@_cdecl("op_landmarks_toggle_favorites")
public func op_landmarks_toggle_favorites() -> Int32 {
    let state = OpenPeachWasmBridgeState.shared
    state.showFavoritesOnly.toggle()
    state.selectedItemId = 0
    _ = state.render()
    return state.showFavoritesOnly ? 1 : 0
}

@_cdecl("op_landmarks_select_landmark")
public func op_landmarks_select_landmark(_ landmarkId: Int32) -> Int32 {
    let state = OpenPeachWasmBridgeState.shared
    state.selectedItemId = landmarkId
    return state.render()
}

@_cdecl("op_landmarks_navigate_back")
public func op_landmarks_navigate_back() -> Int32 {
    let state = OpenPeachWasmBridgeState.shared
    state.selectedItemId = 0
    return state.render()
}

@_cdecl("op_landmarks_is_favorites_only")
public func op_landmarks_is_favorites_only() -> Int32 {
    OpenPeachWasmBridgeState.shared.showFavoritesOnly ? 1 : 0
}

@_cdecl("op_landmarks_current_screen_id")
public func op_landmarks_current_screen_id() -> Int32 {
    OpenPeachWasmBridgeState.shared.selectedItemId
}
`;
}

function writeFileIfChanged(filePath: string, content: string | Buffer): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  if (fs.existsSync(filePath)) {
    const existing = fs.readFileSync(filePath);
    const incoming = typeof content === 'string' ? Buffer.from(content, 'utf8') : content;
    if (existing.equals(incoming)) return;
  }
  fs.writeFileSync(filePath, content);
}

function ensureSymlink(linkPath: string, targetPath: string): void {
  fs.mkdirSync(path.dirname(linkPath), { recursive: true });
  const resolvedTarget = path.resolve(targetPath);
  const targetExists = fs.existsSync(resolvedTarget);
  const targetStat = targetExists ? fs.statSync(resolvedTarget) : null;
  const targetIsDir = Boolean(targetStat?.isDirectory());
  try {
    const stat = fs.lstatSync(linkPath);
    if (stat.isSymbolicLink()) {
      const existingTarget = fs
        .readlinkSync(linkPath)
        .replace(/^\\\\\?\\UNC\\/, '\\\\')
        .replace(/^\\\\\?\\/, '');
      if (path.resolve(path.dirname(linkPath), existingTarget) === resolvedTarget) {
        return;
      }
    } else if (!targetIsDir && stat.isFile() && targetStat) {
      if (stat.ino !== 0 && stat.ino === targetStat.ino && stat.dev === targetStat.dev) {
        return;
      }
      if (
        stat.size === targetStat.size &&
        fs.readFileSync(linkPath).equals(fs.readFileSync(resolvedTarget))
      ) {
        return;
      }
    }
    fs.rmSync(linkPath, { recursive: true, force: true });
  } catch {
    // linkPath does not exist yet
  }
  try {
    if (process.platform === 'win32' && targetIsDir) {
      fs.symlinkSync(resolvedTarget, linkPath, 'junction');
    } else {
      fs.symlinkSync(resolvedTarget, linkPath);
    }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code !== 'EPERM' && code !== 'EACCES' && code !== 'ENOTSUP') {
      throw err;
    }
    if (targetIsDir) {
      fs.cpSync(resolvedTarget, linkPath, { recursive: true, force: true });
    } else {
      try {
        fs.linkSync(resolvedTarget, linkPath);
      } catch {
        fs.copyFileSync(resolvedTarget, linkPath);
      }
    }
  }
}

function collectFilesRecursive(dir: string, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectFilesRecursive(full, out);
    } else {
      out.push(full);
    }
  }
  return out;
}

function sanitizeSwiftSourceForWasm(
  raw: string,
  _pipeline: SwiftPipeline = 'framework',
  isPrimaryEntryFile = true,
  sceneDelegateClass: string | null = null
): string {
  let transformed = raw;
  if (!isPrimaryEntryFile) {
    // Isolate multi-target secondary @main / @UIApplicationMain attributes in ephemeral copies.
    transformed = raw.includes('@main') ? stripMainAttribute(raw) : raw;
    if (transformed.includes('@UIApplicationMain')) {
      transformed = transformed.replace(/@UIApplicationMain\b/g, '/* @UIApplicationMain */');
    }
  } else if (raw.includes('@UIApplicationMain')) {
    transformed = raw.replace(/@UIApplicationMain\b/g, '/* @UIApplicationMain */');
    const classMatch = transformed.match(
      /\bclass\s+([A-Za-z_][A-Za-z0-9_]*)\b[^{]*\bUIApplicationDelegate\b/
    );
    if (classMatch) {
      const delegateClass = classMatch[1];
      const sceneArg = sceneDelegateClass ? `, sceneDelegate: ${sceneDelegateClass}()` : '';
      transformed += `\n@main\n@MainActor\nenum _OpenPeachUIApplicationMainEntry {\n    static func main() {\n        _ = UIApplicationMain(${delegateClass}()${sceneArg})\n    }\n}\n`;
    }
  }
  // WASI FoundationEssentials marks Data.WritingOptions.atomic as unavailable; strip it in ephemeral copies only.
  if (transformed.includes('.atomic')) {
    transformed = transformed
      .replace(/\[\s*\.atomic\s*,\s*/g, '[')
      .replace(/,\s*\.atomic\s*\]/g, ']')
      .replace(/\[\s*\.atomic\s*\]/g, '[]');
  }
  // Route `import Foundation` through `OpenPeachFoundation` (which `@_exported import Foundation`)
  // so WASI-safe DateFormatter / URLSession / localization shims apply cleanly when ICU data is stubbed.
  if (/^\s*import\s+Foundation\b/m.test(transformed)) {
    const needsCombine =
      (/\bObservableObject\b/.test(transformed) || /@Published\b/.test(transformed)) &&
      !/^\s*import\s+(Combine|SwiftUI)\b/m.test(transformed);
    const needsObservation =
      /@Observable\b/.test(transformed) &&
      !/^\s*import\s+Observation\b/m.test(transformed);
    const extraImports = [
      needsCombine ? 'import Combine' : '',
      needsObservation ? 'import Observation' : '',
    ].filter(Boolean);
    transformed = transformed.replace(
      /^(\s*)import\s+Foundation\b/gm,
      extraImports.length > 0
        ? `$1import OpenPeachFoundation\n${extraImports.map((imp) => `$1${imp}`).join('\n')}`
        : '$1import OpenPeachFoundation'
    );
  }
  transformed = lowerDarwin(transformed);
  if (transformed.includes('.formatted(date:')) {
    transformed = transformed.replace(/\.formatted\(\s*date:/g, '._openPeachFormatted(date:');
  }
  if (transformed.includes('RunLoop.main.add(')) {
    transformed = transformed.replace(/^(\s*)RunLoop\.main\.add\([^\n]+\)/gm, '$1_ = ()');
  }
  // WASI Foundation.Timer calls CoreFoundation CFRunLoopTimerCreate which traps without a live CFRunLoop.
  // Route Timer annotations and initializers to OpenPeachFoundation.OpenPeachTimer in ephemeral copies.
  if (/\bTimer\b/.test(transformed)) {
    transformed = transformed
      .replace(/(?<![.\w])Timer(?=\s*\?|\s*\(|\.scheduledTimer\b)/g, 'OpenPeachFoundation.OpenPeachTimer')
      .replace(/(?<=:\s*)Timer\b(?!\.publish)/g, 'OpenPeachFoundation.OpenPeachTimer');
  }
  // WASI Foundation.ByteCountFormatter calls ICU/CFNumberFormatter which traps when ICU data is stubbed.
  if (/\bByteCountFormatter\b/.test(transformed)) {
    transformed = transformed.replace(
      /(?<![.\w])ByteCountFormatter\b/g,
      'OpenPeachFoundation.OpenPeachByteCountFormatter'
    );
  }
  // Non-Darwin SwiftWasm has no Objective-C runtime: strip @objc attributes and lower selectors and blocks.
  if (transformed.includes('@objc')) {
    transformed = transformed.replace(/@objc(?:\s*\([^)]*\))?\s+/g, '');
  }
  transformed = lowerBlocks(lowerSelectors(transformed));
  // OpenPeachSDK provides an iOS-compatible SwiftUI + UIKit runtime on WASI: treat `#if os(iOS)` as true on WASI.
  if (transformed.includes('os(iOS)')) {
    transformed = transformed.replace(
      /^(\s*#(?:if|elseif)\b[^\n]*)$/gm,
      (line) => line.replace(/\bos\(\s*iOS\s*\)/g, '(os(iOS) || os(WASI))')
    );
  }
  // Lower SwiftData `@ModelActor` on `actor <Name>` into explicit `ModelActor` conformance + synthesized members.
  if (transformed.includes('@ModelActor')) {
    transformed = transformed.replace(
      /@ModelActor\s*\n(\s*)((?:(?:public|internal|private|fileprivate)\s+)?)actor\s+([A-Za-z_][A-Za-z0-9_]*)(?:\s*:\s*([^{]+))?\s*\{/g,
      (_match, indent: string, access: string, name: string, conformances?: string) => {
        const cleanedConf = conformances?.trim();
        const confClause = cleanedConf
          ? cleanedConf.includes('ModelActor')
            ? `: ${cleanedConf}`
            : `: ${cleanedConf}, ModelActor`
          : ': ModelActor';
        const mod = access || '';
        return `${indent}${mod}actor ${name}${confClause} {\n${indent}    ${mod}nonisolated let modelExecutor: any ModelExecutor\n${indent}    ${mod}nonisolated let modelContainer: ModelContainer\n${indent}    ${mod}init(modelContainer: ModelContainer) {\n${indent}        let modelContext = ModelContext(modelContainer)\n${indent}        self.modelExecutor = DefaultSerialModelExecutor(modelContext: modelContext)\n${indent}        self.modelContainer = modelContainer\n${indent}    }`;
      }
    );
  }
  return transformed;
}

function findNestedLocalPackageDirs(projectRootDir: string): string[] {
  const resolvedRoot = path.resolve(projectRootDir);
  if (!fs.existsSync(resolvedRoot)) return [];

  const dirs: string[] = [];
  const walk = (currentDir: string) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(currentDir, { withFileTypes: true });
    } catch {
      return;
    }

    if (path.resolve(currentDir) !== resolvedRoot) {
      const hasManifest = entries.some(
        (e) => !e.isDirectory() && LOCAL_PACKAGE_MANIFEST_RE.test(e.name)
      );
      if (hasManifest) {
        dirs.push(path.resolve(currentDir));
      }
    }

    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (entry.name.startsWith('.')) continue;
      if (isExcludedLocalPackageDir(entry.name)) continue;
      walk(path.join(currentDir, entry.name));
    }
  };

  walk(resolvedRoot);
  dirs.sort((a, b) => a.localeCompare(b));
  return dirs;
}

function collectLocalOwnedSwiftFiles(
  localPackageTargets: readonly DiscoveredLocalSwiftPackageTarget[],
  projectRootDir?: string
): { ownedFiles: Set<string>; localPackageDirs: string[] } {
  const ownedFiles = new Set<string>();
  const dirSet = new Set<string>();
  for (const target of localPackageTargets) {
    dirSet.add(path.resolve(target.packageDir));
    for (const absSrc of target.swiftFiles) {
      ownedFiles.add(path.resolve(absSrc));
    }
  }
  if (projectRootDir) {
    for (const pkgDir of findNestedLocalPackageDirs(projectRootDir)) {
      dirSet.add(pkgDir);
    }
  }
  return { ownedFiles, localPackageDirs: Array.from(dirSet) };
}

/** Files of a target in C or C++, with the headers it includes. */
const C_SOURCE_EXTENSIONS = 'c,cc,cpp,cxx,h,hh,hpp,hxx,inc,def,modulemap';

function syncLocalPackageTargets(
  cacheDir: string,
  localPackageTargets: readonly DiscoveredLocalSwiftPackageTarget[],
  activeNonLocalTargetNames: ReadonlySet<string>,
  pipeline: SwiftPipeline = 'framework'
): StagedSwiftSource[] {
  const staged: StagedSwiftSource[] = [];
  const sourcesRoot = path.join(cacheDir, 'Sources');
  fs.mkdirSync(sourcesRoot, { recursive: true });

  const activeLocalNames = new Set(localPackageTargets.map((t) => t.name));

  // Remove stale target directories left over from previously discovered local packages
  for (const entry of fs.readdirSync(sourcesRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    if (
      entry.name !== TARGET_NAME &&
      !activeNonLocalTargetNames.has(entry.name) &&
      !activeLocalNames.has(entry.name)
    ) {
      fs.rmSync(path.join(sourcesRoot, entry.name), { recursive: true, force: true });
    }
  }

  for (const target of localPackageTargets) {
    const destRoot = path.join(sourcesRoot, target.name);
    fs.mkdirSync(destRoot, { recursive: true });
    const expectedFiles = new Set<string>();
    const existingColorStaticNames = new Set<string>();
    const existingImageStaticNames = new Set<string>();

    if (target.publicHeadersPath !== undefined) {
      for (const file of new Bun.Glob(`**/*.{${C_SOURCE_EXTENSIONS}}`).scanSync(target.sourceDir)) {
        const destPath = path.join(destRoot, file);
        expectedFiles.add(destPath);
        writeFileIfChanged(destPath, fs.readFileSync(path.join(target.sourceDir, file), 'utf8'));
      }
    }

    const stagedEntries = computeStagedSwiftRelativePaths(target.sourceDir, target.swiftFiles);
    for (const entry of stagedEntries) {
      const destPath = path.join(destRoot, entry.stagedRelPosix);
      expectedFiles.add(destPath);
      const raw = fs.readFileSync(entry.absSrc, 'utf8');
      const colorExtRegex = /\bextension\s+(?:SwiftUI\.)?Color\b[^{]*\{([\s\S]*?)\}/g;
      let extMatch: RegExpExecArray | null;
      while ((extMatch = colorExtRegex.exec(raw)) !== null) {
        const body = extMatch[1] ?? '';
        const staticRegex = /\bstatic\s+(?:let|var)\s+([A-Za-z_][A-Za-z0-9_]*)\b/g;
        let stMatch: RegExpExecArray | null;
        while ((stMatch = staticRegex.exec(body)) !== null) {
          if (stMatch[1]) existingColorStaticNames.add(stMatch[1]);
        }
      }
      const imageExtRegex = /\bextension\s+(?:SwiftUI\.)?Image\b[^{]*\{([\s\S]*?)\}/g;
      while ((extMatch = imageExtRegex.exec(raw)) !== null) {
        const body = extMatch[1] ?? '';
        const staticRegex = /\bstatic\s+(?:let|var)\s+([A-Za-z_][A-Za-z0-9_]*)\b/g;
        let stMatch: RegExpExecArray | null;
        while ((stMatch = staticRegex.exec(body)) !== null) {
          if (stMatch[1]) existingImageStaticNames.add(stMatch[1]);
        }
      }
      const transformed = sanitizeSwiftSourceForWasm(raw, pipeline);
      writeFileIfChanged(destPath, transformed);
      staged.push({ stagedPath: destPath, sourcePath: entry.absSrc, raw, transformed });
    }

    // Scan `.xcassets` inside the local target's sourceDir to emit GeneratedAssetSymbols.swift
    const localImagesets: ScannedAssetImageset[] = [];
    const localColorsets: ScannedAssetColorset[] = [];
    const walkAssets = (dir: string) => {
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
        const full = path.join(dir, entry.name);
        if (entry.name.endsWith('.xcassets')) {
          scanAssetCatalog(full, target.sourceDir, localImagesets, localColorsets);
        } else {
          walkAssets(full);
        }
      }
    };
    walkAssets(target.sourceDir);
    if (localImagesets.length > 0 || localColorsets.length > 0) {
      localImagesets.sort((a, b) => a.name.localeCompare(b.name));
      localColorsets.sort((a, b) => a.name.localeCompare(b.name));
      const generatedAssetsSwift = generateAssetSymbolsSwift(
        { assetColorsets: localColorsets, assetImagesets: localImagesets },
        { pipeline, existingColorStaticNames, existingImageStaticNames }
      );
      if (generatedAssetsSwift !== null) {
        const generatedAssetsPath = path.join(destRoot, 'GeneratedAssetSymbols.swift');
        expectedFiles.add(generatedAssetsPath);
        writeFileIfChanged(generatedAssetsPath, generatedAssetsSwift);
      }
    }

    for (const existing of collectFilesRecursive(destRoot)) {
      if (!expectedFiles.has(existing)) {
        fs.rmSync(existing, { force: true });
      }
    }
  }
  return staged;
}

function syncAppSources(
  cacheDir: string,
  scan: ScannedSwiftUIProject,
  pipeline: SwiftPipeline = 'framework',
  excluded?: { ownedFiles: ReadonlySet<string>; localPackageDirs: readonly string[] }
): StagedSwiftSource[] {
  const staged: StagedSwiftSource[] = [];
  const appSourcesRoot = path.join(cacheDir, 'Sources', TARGET_NAME, 'AppSources');
  fs.mkdirSync(appSourcesRoot, { recursive: true });

  const appSwiftSources =
    excluded && (excluded.ownedFiles.size > 0 || excluded.localPackageDirs.length > 0)
      ? scan.swiftSources.filter((absSrc) => {
          const resolved = path.resolve(absSrc);
          if (excluded.ownedFiles.has(resolved)) return false;
          for (const pkgDir of excluded.localPackageDirs) {
            if (isPathWithinRoot(pkgDir, resolved)) return false;
          }
          return true;
        })
      : scan.swiftSources;

  const expectedFiles = new Set<string>();
  const stagedEntries = computeStagedSwiftRelativePaths(scan.rootDir, appSwiftSources);
  const primaryEntryResolved = scan.entryFile ? path.resolve(scan.entryFile) : null;

  const existingColorStaticNames = new Set<string>();
  for (const entry of stagedEntries) {
    const destPath = path.join(appSourcesRoot, entry.stagedRelPosix);
    expectedFiles.add(destPath);

    const raw = fs.readFileSync(entry.absSrc, 'utf8');
    // Scan user-declared `extension Color { static let/var ... }` to prevent GeneratedAssetSymbols redeclaration
    const colorExtRegex = /\bextension\s+(?:SwiftUI\.)?Color\b[^{]*\{([\s\S]*?)\}/g;
    let extMatch: RegExpExecArray | null;
    while ((extMatch = colorExtRegex.exec(raw)) !== null) {
      const body = extMatch[1] ?? '';
      const staticRegex = /\bstatic\s+(?:let|var)\s+([A-Za-z_][A-Za-z0-9_]*)\b/g;
      let stMatch: RegExpExecArray | null;
      while ((stMatch = staticRegex.exec(body)) !== null) {
        if (stMatch[1]) existingColorStaticNames.add(stMatch[1]);
      }
    }
    const isPrimaryEntryFile =
      primaryEntryResolved === null || path.resolve(entry.absSrc) === primaryEntryResolved;
    const detectedSceneDelegate =
      isPrimaryEntryFile && raw.includes('@UIApplicationMain')
        ? (() => {
            for (const other of stagedEntries) {
              const otherSrc = fs.readFileSync(other.absSrc, 'utf8');
              const m = otherSrc.match(
                /\bclass\s+([A-Za-z_][A-Za-z0-9_]*)\b[^{]*\b(?:UIWindowSceneDelegate|UISceneDelegate)\b/
              );
              if (m?.[1]) return m[1];
            }
            return null;
          })()
        : null;
    const transformed = sanitizeSwiftSourceForWasm(
      raw,
      pipeline,
      isPrimaryEntryFile,
      detectedSceneDelegate
    );
    writeFileIfChanged(destPath, transformed);
    staged.push({ stagedPath: destPath, sourcePath: entry.absSrc, raw, transformed });
  }

  // Emit Xcode 15/16-compatible GeneratedAssetSymbols.swift from scanned .xcassets catalogs
  const generatedAssetsSwift = generateAssetSymbolsSwift(
    {
      assetColorsets: scan.assetColorsets ?? [],
      assetImagesets: scan.assetImagesets ?? [],
    },
    { pipeline, existingColorStaticNames, declaresSymbols: scan.declaresAssetSymbols ?? true }
  );
  if (generatedAssetsSwift !== null) {
    const generatedAssetsPath = path.join(appSourcesRoot, 'GeneratedAssetSymbols.swift');
    expectedFiles.add(generatedAssetsPath);
    writeFileIfChanged(generatedAssetsPath, generatedAssetsSwift);
  }

  // Stage scanned CocoaPods Swift sources under AppSources/CocoaPods/<pod>/
  const stagedSet = new Set(appSwiftSources.map((s) => path.resolve(s)));
  for (const pod of scan.cocoapods?.pods ?? []) {
    for (const podSwift of pod.swiftSources) {
      const absPodSwift = path.resolve(podSwift);
      if (stagedSet.has(absPodSwift) || !fs.existsSync(absPodSwift)) continue;
      stagedSet.add(absPodSwift);
      const rel = path.relative(pod.rootDir, absPodSwift).split(path.sep).join('/');
      const destPath = path.join(appSourcesRoot, 'CocoaPods', pod.name, rel);
      expectedFiles.add(destPath);
      const raw = fs.readFileSync(absPodSwift, 'utf8');
      const transformed = sanitizeSwiftSourceForWasm(raw, pipeline, false);
      writeFileIfChanged(destPath, transformed);
      staged.push({ stagedPath: destPath, sourcePath: absPodSwift, raw, transformed });
    }
  }

  // Stage compiled Interface Builder (.storyboard / .xib) Swift builder sources under AppSources/InterfaceBuilder/
  for (const ib of scan.compiledInterfaceBuilder ?? []) {
    const base = path.basename(ib.filePath, path.extname(ib.filePath)).replace(/[^A-Za-z0-9_]/g, '_');
    const destPath = path.join(appSourcesRoot, 'InterfaceBuilder', `IB_${base}.swift`);
    expectedFiles.add(destPath);
    writeFileIfChanged(destPath, ib.swiftSource);
    staged.push({ stagedPath: destPath, sourcePath: ib.filePath, raw: ib.swiftSource, transformed: ib.swiftSource });
  }

  // Stage ARM64->Wasm lifted stand-in Swift interfaces for binary XCFrameworks when generated
  const liftedDir = path.join(cacheDir, 'lifted-xcframeworks');
  if (fs.existsSync(liftedDir)) {
    for (const ent of fs.readdirSync(liftedDir)) {
      if (!ent.endsWith('.swift')) continue;
      const srcPath = path.join(liftedDir, ent);
      const destPath = path.join(appSourcesRoot, 'LiftedFrameworks', ent);
      expectedFiles.add(destPath);
      const raw = fs.readFileSync(srcPath, 'utf8');
      writeFileIfChanged(destPath, raw);
      staged.push({ stagedPath: destPath, sourcePath: srcPath, raw, transformed: raw });
    }
  }

  // Remove any stale Swift files that no longer exist in the scanned project
  for (const existing of collectFilesRecursive(appSourcesRoot)) {
    if (!expectedFiles.has(existing)) {
      fs.rmSync(existing, { force: true });
    }
  }
  return staged;
}

function frameworkNeedsSynthesizedEntry(scan: ScannedSwiftUIProject): boolean {
  for (const absSrc of scan.swiftSources) {
    if (path.basename(absSrc) === 'main.swift') return false;
    const raw = fs.readFileSync(absSrc, 'utf8');
    if (/@main\b/.test(raw) || /@UIApplicationMain\b/.test(raw)) return false;
  }
  return true;
}

function generateFrameworkWasmBridgeSwift(scan: ScannedSwiftUIProject): string | null {
  const needsEntry = frameworkNeedsSynthesizedEntry(scan);
  if (!needsEntry) {
    return `import Foundation
@_exported import Observation
import OpenPeachObservation
${SWIFT_TASK_EXECUTOR}`;
  }
  return `import Foundation
@_exported import Observation
import OpenPeachObservation
import UIKit
${SWIFT_TASK_EXECUTOR}
@main
struct OpenPeachFrameworkEntry {
    static func main() {
        // WASI _start entry point for UIKit/OpenPeachSDK apps without an explicit @main or main.swift.
    }
}
`;
}

function syncJsonResources(
  cacheDir: string,
  scan: ScannedSwiftUIProject
): Record<string, string> {
  const resourcesDir = path.join(cacheDir, 'resources');
  fs.mkdirSync(resourcesDir, { recursive: true });

  const resourceFiles: Record<string, string> = {};
  const expectedFiles = new Set<string>();

  for (const res of scan.jsonResources) {
    const destPath = path.join(resourcesDir, res.name);
    expectedFiles.add(destPath);
    writeFileIfChanged(destPath, fs.readFileSync(res.path));
    resourceFiles[res.name] = destPath;
  }
  // `Bundle.main` reads its dictionary from the file next to the executable.
  if (scan.infoPlist) {
    const destPath = path.join(resourcesDir, 'Info.plist');
    expectedFiles.add(destPath);
    writeFileIfChanged(destPath, scan.infoPlist);
    resourceFiles['Info.plist'] = destPath;
  }

  for (const existing of collectFilesRecursive(resourcesDir)) {
    if (!expectedFiles.has(existing)) {
      fs.rmSync(existing, { force: true });
    }
  }

  return resourceFiles;
}

function stripAnsi(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/\x1b\[[0-9;]*m/g, '');
}

function parseSwiftDiagnostics(output: string): SwiftCompilerDiagnostic[] {
  const clean = stripAnsi(output);
  const diagnostics: SwiftCompilerDiagnostic[] = [];
  const diagRe = /^(.+?):(\d+):(\d+):\s+(error|warning|note):\s+(.+)$/gm;
  let match: RegExpExecArray | null;
  while ((match = diagRe.exec(clean)) !== null) {
    diagnostics.push({
      file: match[1]!.trim(),
      line: Number(match[2]),
      column: Number(match[3]),
      severity: match[4] as 'error' | 'warning' | 'note',
      message: match[5]!.trim(),
    });
  }
  return diagnostics;
}

/** A project source and the copy of it the compiler reads. */
interface StagedSwiftSource {
  stagedPath: string;
  sourcePath: string;
  raw: string;
  transformed: string;
}

/**
 * Line of the project file that line `stagedLine` of its staged copy came from. Staging rewrites
 * some lines and adds or drops others, so count from the nearest line that both files hold once.
 */
function sourceLineFor(source: StagedSwiftSource, stagedLine: number): number {
  if (source.raw === source.transformed) return stagedLine;
  const rawLines = source.raw.split('\n');
  const stagedLines = source.transformed.split('\n');
  const uniqueLines = (lines: string[]) => {
    const seen = new Map<string, number>();
    lines.forEach((text, index) => seen.set(text, seen.has(text) ? -1 : index));
    return seen;
  };
  const rawUnique = uniqueLines(rawLines);
  const stagedUnique = uniqueLines(stagedLines);
  const anchorAt = (index: number): number | null => {
    const text = stagedLines[index] ?? '';
    const rawIndex = rawUnique.get(text) ?? -1;
    return rawIndex >= 0 && stagedUnique.get(text) === index ? rawIndex : null;
  };

  const index = stagedLine - 1;
  let above = -1;
  let rawAbove = -1;
  for (let i = index; i >= 0; i--) {
    const anchor = anchorAt(i);
    if (anchor !== null) {
      above = i;
      rawAbove = anchor;
      break;
    }
  }
  if (above === index) return rawAbove + 1;
  let below = stagedLines.length;
  let rawBelow = rawLines.length;
  for (let i = index + 1; i < stagedLines.length; i++) {
    const anchor = anchorAt(i);
    if (anchor !== null) {
      below = i;
      rawBelow = anchor;
      break;
    }
  }
  const fromAbove = rawAbove + (index - above);
  const fromBelow = rawBelow - (below - index);
  const matches = (candidate: number) => rawLines[candidate] === stagedLines[index];
  const picked = !matches(fromAbove) && matches(fromBelow) ? fromBelow : fromAbove;
  return Math.max(rawAbove + 1, Math.min(picked, rawBelow - 1, rawLines.length - 1)) + 1;
}

/** Compiler diagnostics with staged copies named as the project files they were made from. */
function parseProjectDiagnostics(
  output: string,
  projectRoot: string,
  cacheDir: string,
  staged: readonly StagedSwiftSource[]
): SwiftCompilerDiagnostic[] {
  const byRelativePath = new Map(
    staged.map((source) => [path.relative(cacheDir, source.stagedPath), source])
  );
  const roots = [cacheDir, fs.existsSync(cacheDir) ? fs.realpathSync(cacheDir) : cacheDir];
  const seen = new Set<string>();
  const located: SwiftCompilerDiagnostic[] = [];
  for (const diagnostic of parseSwiftDiagnostics(output)) {
    const source = roots
      .map((root) => byRelativePath.get(path.relative(root, diagnostic.file)))
      .find((match) => match !== undefined);
    const entry = source
      ? {
          ...diagnostic,
          file: path.relative(projectRoot, source.sourcePath).split(path.sep).join('/'),
          line: sourceLineFor(source, diagnostic.line),
        }
      : diagnostic;
    // SwiftPM prints a diagnostic again for every module that sees the file.
    const key = JSON.stringify(entry);
    if (seen.has(key)) continue;
    seen.add(key);
    located.push(entry);
  }
  return located;
}

function syncSdkTargetSymlinks(cacheDir: string, discoveredTargets: DiscoveredSdkTarget[]): void {
  const discoveredNames = new Set(discoveredTargets.map((t) => t.name));

  // Remove any previously symlinked optional target directories that are no longer present
  for (const opt of OPTIONAL_APPLE_FRAMEWORK_TARGETS) {
    if (!discoveredNames.has(opt.name)) {
      const staleDir = path.join(cacheDir, 'Sources', opt.name);
      if (fs.existsSync(staleDir)) {
        fs.rmSync(staleDir, { recursive: true, force: true });
      }
    }
  }

  for (const target of discoveredTargets) {
    const destRoot = path.join(cacheDir, 'Sources', target.name);
    fs.mkdirSync(destRoot, { recursive: true });
    const expectedFiles = new Set<string>();

    for (const absSrc of target.swiftFiles) {
      const rel = path.relative(target.sourceDir, absSrc);
      const destPath = path.join(destRoot, rel);
      expectedFiles.add(destPath);
      ensureSymlink(destPath, absSrc);
    }

    for (const existing of collectFilesRecursive(destRoot)) {
      if (!expectedFiles.has(existing)) {
        fs.rmSync(existing, { force: true });
      }
    }
  }
}

function assertCacheOutsideProjectDir(cacheDir: string, projectRootDir: string): void {
  const rel = path.relative(projectRootDir, cacheDir);
  if (rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))) {
    throw new Error(
      `Refusing to write ephemeral SwiftWasm workspace inside scanned project directory ("${cacheDir}" is inside "${projectRootDir}")`
    );
  }
}

function computeRequiredFrameworkSdkProducts(
  scan: ScannedSwiftUIProject,
  localPackageTargets: readonly DiscoveredLocalSwiftPackageTarget[]
): string[] {
  const allSwiftFiles = [
    ...scan.swiftSources,
    ...(scan.cocoapods?.swiftSources ?? []),
    ...localPackageTargets.flatMap((t) => t.swiftFiles),
  ];
  const fwBridge = generateFrameworkWasmBridgeSwift(scan);
  const hasCTargets = localPackageTargets.some(({ publicHeadersPath }) => publicHeadersPath !== undefined);
  const ibSources = (scan.compiledInterfaceBuilder ?? []).map((ib) => ib.swiftSource);
  const podFrameworkImports = (scan.cocoapods?.frameworks ?? []).map((fw) => `import ${fw}`);
  return resolveRequiredOpenPeachSdkProducts(allSwiftFiles, [
    ...(fwBridge ? [fwBridge] : []),
    ...(hasCTargets ? ['import OpenPeachMach'] : []),
    ...ibSources,
    ...podFrameworkImports,
  ]);
}

function resolveProjectCacheDir(
  scan: ScannedSwiftUIProject,
  options: Pick<BuildSwiftWasmOptions, 'workspaceRoot' | 'cacheRoot'>
): { workspaceRoot: string; projectHash: string; cacheDir: string } {
  const workspaceRoot = path.resolve(options.workspaceRoot ?? DEFAULT_WORKSPACE_ROOT);
  const cacheRoot = path.resolve(
    options.cacheRoot ?? path.join(workspaceRoot, '.build/swiftwasm-cache')
  );
  const projectHash = sha256Hex(scan.rootDir).slice(0, 16);
  const cacheDir = path.join(cacheRoot, projectHash);
  assertCacheOutsideProjectDir(cacheDir, scan.rootDir);
  return { workspaceRoot, projectHash, cacheDir };
}

/** What it takes to build the libraries behind the project's C modules, or `null` if it has none. */
function cModulesInput(
  scan: ScannedSwiftUIProject,
  options: Pick<BuildSwiftWasmOptions, 'workspaceRoot' | 'cacheRoot' | 'swiftSdk' | 'cLibraries' | 'env'>
): PrepareCModulesInput | null {
  if (!scan.cModules) return null;
  const swiftSdk = options.swiftSdk ?? DEFAULT_SWIFT_SDK;
  const sdkPaths = resolveSwiftWasmSdkPaths(swiftSdk);
  if (!sdkPaths) throw new Error(`The Swift SDK "${swiftSdk}" isn't installed, and C modules need its headers`);
  return {
    cModules: scan.cModules,
    projectDir: scan.rootDir,
    workDir: path.join(resolveProjectCacheDir(scan, options).cacheDir, 'c-modules'),
    swiftcExec: resolveSwiftcExecutable(),
    wasiSysroot: sdkPaths.sdkRootPath,
    mode: options.cLibraries,
    env: options.env,
  };
}

type OpenPeachSdkHashInfo = ReturnType<typeof computeOpenPeachSdkHash>;

interface PreparedProject {
  scan: ScannedSwiftUIProject;
  cModules: PreparedCModules | undefined;
  sdkInfo?: OpenPeachSdkHashInfo;
}

type PrepareProjectOptions = Pick<
  BuildSwiftWasmOptions,
  | 'workspaceRoot'
  | 'cacheRoot'
  | 'swiftSdk'
  | 'preferWasm64'
  | 'liftBinaryTargets'
  | 'cLibraries'
  | 'env'
  | 'pipeline'
  | 'scheme'
  | 'target'
  | 'configuration'
>;

export interface ResolvedSwiftWasmTarget {
  targetTriple: 'wasm64-unknown-wasip1' | 'wasm32-unknown-wasip1';
  pointerBits: 32 | 64;
  swiftSdk: string;
  probe: SwiftWasm64ProbeResult;
}

/**
 * Resolves whether to target `wasm64-unknown-wasip1` or `wasm32-unknown-wasip1`
 * using `probeSwiftWasm64Support()`.
 */
export function resolveSwiftWasmTarget(
  options: { preferWasm64?: boolean; swiftSdk?: string; env?: Record<string, string | undefined> } = {}
): ResolvedSwiftWasmTarget {
  const probe = probeSwiftWasm64Support({ env: options.env });
  if (options.preferWasm64 && probe.supported && probe.sdkId) {
    return {
      targetTriple: 'wasm64-unknown-wasip1',
      pointerBits: 64,
      swiftSdk: options.swiftSdk ?? probe.sdkId,
      probe,
    };
  }
  return {
    targetTriple: 'wasm32-unknown-wasip1',
    pointerBits: 32,
    swiftSdk: options.swiftSdk ?? DEFAULT_SWIFT_SDK,
    probe,
  };
}

export const OBJC_DEAD_STRIP_PRESERVE_SYMBOLS: readonly string[] = [
  'objc_msgSend',
  'objc_msg_lookup',
  'objc_getClass',
  'objc_lookUpClass',
  'objc_allocateClassPair',
  'objc_registerClassPair',
  'objc_retain',
  'objc_release',
  'objc_autorelease',
  'objc_storeWeak',
  'objc_loadWeakRetained',
  'sel_registerName',
  '__objc_exec_class',
  '_Block_copy',
  '_Block_release',
];

export interface UnifiedNativeObjCPlan {
  targetTriple: 'wasm32-unknown-wasip1' | 'wasm64-unknown-wasip1';
  objcFiles: string[];
  cFiles: string[];
  cppFiles: string[];
  objcRuntimeSource: string;
  objcRuntimeIncludeDir: string;
  compileInvocations: Array<{ source: string; args: string[] }>;
  linkerPreserveFlags: string[];
}

/**
 * Discovers `.m`, `.mm`, `.c`, `.cc`, `.cpp` sources in a mixed Swift+ObjC+C++ project
 * and builds the Clang GNUstep 1.9 (`-fobjc-runtime=gnustep-1.9 -fobjc-arc -fblocks`)
 * compilation + dynamic-symbol-preserving dead-strip link plan for single-Wasm linking.
 */
export function buildUnifiedNativeObjCPlan(
  projectDir: string,
  options: {
    workspaceRoot?: string;
    targetTriple?: 'wasm32-unknown-wasip1' | 'wasm64-unknown-wasip1';
    headerSearchPaths?: readonly string[];
    extraSources?: readonly string[];
  } = {}
): UnifiedNativeObjCPlan {
  const root = path.resolve(projectDir);
  const workspaceRoot = path.resolve(options.workspaceRoot ?? path.resolve(import.meta.dir, '../../..'));
  const targetTriple = options.targetTriple ?? 'wasm32-unknown-wasip1';
  const objcRuntimeDir = path.join(workspaceRoot, 'swift', 'OpenPeachSDK', 'Sources', 'ObjCRuntime');
  const objcRuntimeSource = path.join(objcRuntimeDir, 'objc_runtime.c');
  const objcRuntimeIncludeDir = path.join(objcRuntimeDir, 'include');

  const objcFiles: string[] = [];
  const cFiles: string[] = [];
  const cppFiles: string[] = [];
  const seen = new Set<string>();

  const walk = (dir: string) => {
    if (!fs.existsSync(dir)) return;
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (ent.name.startsWith('.') || ent.name === 'node_modules' || ent.name === 'build' || ent.name === 'DerivedData') {
        continue;
      }
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        walk(full);
      } else {
        addFile(full);
      }
    }
  };

  const addFile = (abs: string) => {
    if (seen.has(abs)) return;
    seen.add(abs);
    const ext = path.extname(abs).toLowerCase();
    if (ext === '.m' || ext === '.mm') objcFiles.push(abs);
    else if (ext === '.c') cFiles.push(abs);
    else if (ext === '.cpp' || ext === '.cc' || ext === '.cxx') cppFiles.push(abs);
  };

  walk(root);
  for (const extra of options.extraSources ?? []) {
    if (fs.existsSync(extra)) addFile(path.resolve(extra));
  }

  const includeFlags = [
    `-I${objcRuntimeIncludeDir}`,
    `-I${root}`,
    ...(options.headerSearchPaths ?? []).map((p) => `-I${path.resolve(p)}`),
  ];

  const compileInvocations: UnifiedNativeObjCPlan['compileInvocations'] = [];
  let objSeq = 0;
  const makeObjName = (src: string) => `${path.basename(src, path.extname(src))}_${objSeq++}.o`;

  objcFiles.forEach((src) => {
    const isObjCpp = src.toLowerCase().endsWith('.mm');
    compileInvocations.push({
      source: src,
      args: [
        isObjCpp ? 'clang++' : 'clang',
        `--target=${targetTriple}`,
        '-fobjc-runtime=gnustep-1.9',
        '-fobjc-arc',
        '-fblocks',
        '-fno-exceptions',
        '-ffunction-sections',
        '-fdata-sections',
        ...includeFlags,
        '-c',
        src,
        '-o',
        makeObjName(src),
      ],
    });
  });

  cFiles.forEach((src) => {
    compileInvocations.push({
      source: src,
      args: [
        'clang',
        `--target=${targetTriple}`,
        '-ffunction-sections',
        '-fdata-sections',
        ...includeFlags,
        '-c',
        src,
        '-o',
        makeObjName(src),
      ],
    });
  });

  cppFiles.forEach((src) => {
    compileInvocations.push({
      source: src,
      args: [
        'clang++',
        `--target=${targetTriple}`,
        '-std=c++20',
        '-fno-exceptions',
        '-ffunction-sections',
        '-fdata-sections',
        ...includeFlags,
        '-c',
        src,
        '-o',
        makeObjName(src),
      ],
    });
  });

  if (objcFiles.length > 0 && fs.existsSync(objcRuntimeSource)) {
    compileInvocations.push({
      source: objcRuntimeSource,
      args: [
        'clang',
        `--target=${targetTriple}`,
        '-ffunction-sections',
        '-fdata-sections',
        `-I${objcRuntimeIncludeDir}`,
        '-c',
        objcRuntimeSource,
        '-o',
        'openpeach_objc_runtime.o',
      ],
    });
  }

  const linkerPreserveFlags = [
    '-Xlinker',
    '--gc-sections',
    ...(objcFiles.length > 0
      ? OBJC_DEAD_STRIP_PRESERVE_SYMBOLS.flatMap((sym) => ['-Xlinker', `--undefined=${sym}`])
      : []),
  ];

  return {
    targetTriple,
    objcFiles,
    cFiles,
    cppFiles,
    objcRuntimeSource,
    objcRuntimeIncludeDir,
    compileInvocations,
    linkerPreserveFlags,
  };
}

function scanOptionsFrom(options: Pick<BuildSwiftWasmOptions, 'env' | 'scheme' | 'target' | 'configuration'>): ScanSwiftProjectOptions {
  return {
    env: options.env,
    ...(options.scheme ? { scheme: options.scheme } : {}),
    ...(options.target ? { target: options.target } : {}),
    ...(options.configuration ? { configuration: options.configuration } : {}),
  };
}

export interface UnifiedObjCCompileOutcome {
  plan: UnifiedNativeObjCPlan;
  compiledObjects: string[];
  linkerArguments: string[];
  fallbackReason?: string;
}

/**
 * Compiles discovered `.m`/`.mm` sources alongside `ObjCRuntime/objc_runtime.c` via Clang
 * GNUstep 1.9 for WASI when a compatible clang + WASI sysroot is available, falling back cleanly
 * with a structured diagnostic reason when the host toolchain cannot emit WASI ObjC objects.
 */
export function executeUnifiedNativeObjCPlan(
  scan: ScannedSwiftUIProject,
  options: {
    workspaceRoot: string;
    cacheDir: string;
    targetTriple: 'wasm32-unknown-wasip1' | 'wasm64-unknown-wasip1';
    swiftSdk: string;
    env?: Record<string, string | undefined>;
  }
): UnifiedObjCCompileOutcome | null {
  const plan = buildUnifiedNativeObjCPlan(scan.rootDir, {
    workspaceRoot: options.workspaceRoot,
    targetTriple: options.targetTriple,
    headerSearchPaths: [
      ...(scan.headerSearchPaths ?? []),
      ...(scan.cocoapods?.headerSearchPaths ?? []),
    ],
    extraSources: [
      ...(scan.cocoapods?.objcSources ?? []),
      ...(scan.cocoapods?.cCppSources ?? []),
    ],
  });
  if (plan.objcFiles.length === 0) return null;

  const sdkPaths = resolveSwiftWasmSdkPaths(options.swiftSdk);
  const objOutDir = path.join(options.cacheDir, 'objc-objs');
  fs.mkdirSync(objOutDir, { recursive: true });
  const compiledObjects: string[] = [];

  for (const inv of plan.compileInvocations) {
    const outIdx = inv.args.indexOf('-o');
    const objName = outIdx >= 0 && inv.args[outIdx + 1] ? inv.args[outIdx + 1]! : 'objc_unit.o';
    const absObj = path.join(objOutDir, objName);
    const args = [...inv.args];
    if (outIdx >= 0 && outIdx + 1 < args.length) {
      args[outIdx + 1] = absObj;
    }
    if (sdkPaths?.sdkRootPath) {
      const sysrootFlag = `--sysroot=${sdkPaths.sdkRootPath}`;
      args.splice(2, 0, sysrootFlag);
    }
    const proc = Bun.spawnSync(args, {
      cwd: scan.rootDir,
      env: options.env ?? process.env,
      stdout: 'pipe',
      stderr: 'pipe',
    });
    if (proc.exitCode !== 0 || !fs.existsSync(absObj)) {
      const stderr = new TextDecoder().decode(proc.stderr).trim();
      return {
        plan,
        compiledObjects: [],
        linkerArguments: [],
        fallbackReason: `Clang WASI Objective-C compilation fell back for ${path.basename(inv.source)} (exit ${proc.exitCode}): ${stderr.split('\n')[0] || 'unsupported target/sysroot'}`,
      };
    }
    compiledObjects.push(absObj);
  }

  return {
    plan,
    compiledObjects,
    linkerArguments: [...compiledObjects, ...plan.linkerPreserveFlags],
  };
}

export interface LiftedBinaryTargetArtifact {
  name: string;
  xcframeworkPath: string;
  wasmPath: string;
  standInSwiftPath?: string;
  liftResult: Arm64LiftResult & { sliceBinaryPath: string };
}

/**
 * Attempts ARM64 -> Wasm lifting for binary `.xcframework` dependencies that lack Swift source.
 */
export function liftBinaryXcframeworkTargets(
  scan: ScannedSwiftUIProject,
  cacheDir: string
): { lifted: LiftedBinaryTargetArtifact[]; diagnostics: SwiftPackageDiagnostic[] } {
  const lifted: LiftedBinaryTargetArtifact[] = [];
  const diagnostics: SwiftPackageDiagnostic[] = [];
  const binaryDeps = (scan.swiftPackageDependencies ?? []).filter((d) => d.isBinaryTarget);
  if (binaryDeps.length === 0) return { lifted, diagnostics };

  const outDir = path.join(cacheDir, 'lifted-xcframeworks');
  for (const dep of binaryDeps) {
    const rawLoc = dep.requirement.path ?? dep.url;
    if (!rawLoc) continue;
    const candidate = path.isAbsolute(rawLoc) ? rawLoc : path.resolve(scan.rootDir, rawLoc);
    if (!candidate.toLowerCase().endsWith('.xcframework') || !fs.existsSync(candidate)) continue;
    const frameworkName = dep.name ?? path.basename(candidate, '.xcframework');
    try {
      const result = liftXcframeworkArm64ToWasm(candidate, { frameworkName });
      fs.mkdirSync(outDir, { recursive: true });
      const wasmPath = path.join(outDir, `${frameworkName}.wasm`);
      writeFileIfChanged(wasmPath, Buffer.from(result.wasmBytes));
      let standInSwiftPath: string | undefined;
      if (result.standInSwiftSource) {
        standInSwiftPath = path.join(outDir, `${frameworkName}StandIn.swift`);
        writeFileIfChanged(standInSwiftPath, result.standInSwiftSource);
      }
      lifted.push({
        name: frameworkName,
        xcframeworkPath: candidate,
        wasmPath,
        ...(standInSwiftPath ? { standInSwiftPath } : {}),
        liftResult: result,
      });
      diagnostics.push({
        code: 'PACKAGE_INTERFACE_ONLY',
        severity: 'info',
        message: `Lifted ARM64 binary XCFramework "${frameworkName}" (${result.liftedSymbols.length} symbols) to ${wasmPath}.`,
        packageIdentity: dep.identity,
        packageUrl: candidate,
        productName: frameworkName,
      });
    } catch (err) {
      diagnostics.push({
        code: 'UNSUPPORTED_BINARY_TARGET',
        severity: 'warning',
        message: `ARM64->Wasm lift fallback failed for "${frameworkName}": ${err instanceof Error ? err.message : String(err)}`,
        packageIdentity: dep.identity,
        packageUrl: candidate,
        productName: frameworkName,
      });
    }
  }
  return { lifted, diagnostics };
}

/**
 * Merges Swift bridging headers (`SWIFT_OBJC_BRIDGING_HEADER`), Rust FFI staticlib crates,
 * unified Objective-C GNUstep 1.9 objects, and lifted binary XCFrameworks into prepared C-module inputs.
 */
function mergeBridgingAndRustFfi(
  scan: ScannedSwiftUIProject,
  existing: PreparedCModules | undefined,
  options: PrepareProjectOptions
): PreparedCModules | undefined {
  const bridgingHeader = scan.bridgingHeaderPath ?? null;
  const rustCrates = scan.rustFfiCrates ?? [];
  const { workspaceRoot, cacheDir } = resolveProjectCacheDir(scan, options);
  const resolvedTarget = resolveSwiftWasmTarget({
    preferWasm64: options.preferWasm64,
    swiftSdk: options.swiftSdk,
    env: options.env,
  });

  // Attempt ARM64 -> Wasm lifting for local binary .xcframework dependencies when enabled (default true)
  if (options.liftBinaryTargets !== false) {
    const liftedOut = liftBinaryXcframeworkTargets(scan, cacheDir);
    if (liftedOut.diagnostics.length > 0) {
      scan.packageDiagnostics.push(...liftedOut.diagnostics);
    }
  }

  // Attempt unified ObjC (`.m`/`.mm` + `ObjCRuntime/objc_runtime.c`) compilation when ObjC files exist
  const objcOutcome = executeUnifiedNativeObjCPlan(scan, {
    workspaceRoot,
    cacheDir,
    targetTriple: resolvedTarget.targetTriple,
    swiftSdk: resolvedTarget.swiftSdk,
    env: options.env,
  });
  if (objcOutcome?.fallbackReason) {
    scan.packageDiagnostics.push({
      code: 'PACKAGE_INTERFACE_ONLY',
      severity: 'warning',
      message: objcOutcome.fallbackReason,
    });
  }

  const hasObjcLinks = Boolean(objcOutcome && objcOutcome.linkerArguments.length > 0);
  if (!bridgingHeader && rustCrates.length === 0 && !hasObjcLinks) return existing;

  const alreadyBuilt = new Set((existing?.libraries ?? []).map((l) => l.name));
  const extraSwiftcFlags: string[] = [];
  const extraLinkerArgs: string[] = [];
  const extraLibraries: PreparedCModules['libraries'] = [];
  const extraKeyParts: string[] = [];

  if (bridgingHeader) {
    extraSwiftcFlags.push('-import-objc-header', bridgingHeader);
    extraKeyParts.push(`bridging:${bridgingHeader}:${sha256Hex(fs.readFileSync(bridgingHeader, 'utf8'))}`);
    for (const dir of scan.headerSearchPaths ?? []) {
      const hasDirFlag =
        (existing?.swiftcFlags ?? []).some((f, idx, arr) => f === '-I' && arr[idx + 1] === dir) ||
        extraSwiftcFlags.some((f, idx, arr) => f === '-I' && arr[idx + 1] === dir);
      if (!hasDirFlag) {
        extraSwiftcFlags.push('-I', dir);
      }
    }
  }

  if (hasObjcLinks && objcOutcome) {
    extraLinkerArgs.push(...objcOutcome.linkerArguments);
    const objHashes = objcOutcome.compiledObjects.map((objPath) => {
      try {
        return `${path.basename(objPath)}:${sha256Hex(fs.readFileSync(objPath))}`;
      } catch {
        return `${path.basename(objPath)}:missing`;
      }
    });
    extraKeyParts.push(`objc:${objcOutcome.plan.targetTriple}:${objHashes.join(',')}`);
  }

  const rustTarget = resolvedTarget.targetTriple === 'wasm64-unknown-wasip1' ? 'wasm64-wasip1' : 'wasm32-wasip1';
  for (const crate of rustCrates) {
    if (alreadyBuilt.has(crate.libraryName)) continue;
    const built = buildRustFfiCrateToWasm(crate, {
      target: rustTarget,
      profile: 'release',
      preferPrebuilt: true,
    });
    if (!built.ok) {
      throw new SwiftWasmBuildError({
        message: `Rust FFI build failed for crate "${crate.packageName}" (${built.code}): ${built.error}`,
        exitCode: 1,
        stdout: '',
        stderr: built.stderr ?? built.error,
        diagnostics: [],
        command: built.command?.join(' ') ?? `cargo build --locked --manifest-path ${crate.manifestPath} --target wasm32-wasip1 --release`,
        projectDir: scan.rootDir,
        cacheDir: resolveProjectCacheDir(scan, options).cacheDir,
      });
    }
    extraLinkerArgs.push(built.archivePath);
    extraLibraries.push({ name: crate.libraryName, route: 'wasm' });
    extraKeyParts.push(`rust:${crate.libraryName}:${sha256Hex(fs.readFileSync(built.archivePath))}`);
  }

  if (extraSwiftcFlags.length === 0 && extraLinkerArgs.length === 0) return existing;

  const mergedSwiftcFlags = [...(existing?.swiftcFlags ?? []), ...extraSwiftcFlags];
  const mergedLinkerArgs = [...(existing?.linkerArguments ?? []), ...extraLinkerArgs];
  const mergedLibraries = [...(existing?.libraries ?? []), ...extraLibraries];
  const key = sha256Hex([existing?.key ?? '', ...extraKeyParts, mergedSwiftcFlags.join('\0')].join('\n'));
  return {
    swiftcFlags: mergedSwiftcFlags,
    linkerArguments: mergedLinkerArgs,
    key,
    libraries: mergedLibraries,
    notBuilt: (existing?.notBuilt ?? []).filter((name) => !extraLibraries.some((l) => l.name === name)),
    hosted: existing?.hosted ?? null,
  };
}

/** Scans the project and builds what its own sources need first: Swift packages and C libraries. */
function* prepareProject(
  projectDir: string,
  options: PrepareProjectOptions,
  precomputedSdkInfo?: OpenPeachSdkHashInfo
): Steps<PreparedProject> {
  const sdkInfoBox: { value?: OpenPeachSdkHashInfo } = { value: precomputedSdkInfo };
  const scan = yield* withSwiftPackages(
    scanSwiftUIProject(projectDir, scanOptionsFrom(options)),
    options,
    sdkInfoBox
  );
  const prepared = yield* prepareLibraries(scan, options);
  return { ...prepared, sdkInfo: sdkInfoBox.value };
}

function* prepareLibraries(scan: ScannedSwiftUIProject, options: PrepareProjectOptions): Steps<PreparedProject> {
  const input = cModulesInput(scan, options);
  const baseCModules = input ? yield* prepareCModules(input) : undefined;
  const cModules = mergeBridgingAndRustFfi(scan, baseCModules, options);
  return { scan, cModules };
}

function swiftPackagesInput(
  scan: ScannedSwiftUIProject,
  options: PrepareProjectOptions,
  sdkInfoBox?: { value?: OpenPeachSdkHashInfo }
): PrepareSwiftPackagesInput | null {
  if ((options.pipeline ?? scan.pipeline) !== 'framework') return null;
  const packages = resolveExternalSwiftDependencies(scan, []).emittedDependencies;
  if (packages.length === 0) return null;
  const { workspaceRoot, cacheDir } = resolveProjectCacheDir(scan, options);
  const swiftSdk = options.swiftSdk ?? DEFAULT_SWIFT_SDK;
  const sdkPaths = resolveSwiftWasmSdkPaths(swiftSdk);
  if (!sdkPaths) throw new Error(`The Swift SDK "${swiftSdk}" isn't installed, and Swift packages need its modules`);
  const sdkInfo = sdkInfoBox?.value ?? computeOpenPeachSdkHash({ workspaceRoot, swiftSdk });
  if (sdkInfoBox) sdkInfoBox.value = sdkInfo;
  return {
    packages: packages.map(({ identity, packageClause, products, traits }) => ({
      identity,
      packageClause,
      products: products.map(({ name }) => name),
      traits,
    })),
    workDir: path.join(cacheDir, 'swift-packages'),
    swiftExec: resolveSwiftExecutable(),
    toolchainModulesDir: path.join(sdkPaths.swiftResourcesPath, 'wasi'),
    // `import Darwin` becomes an import of the module that stands in for it.
    sdkModules: new Set([...OPENPEACH_SDK_PRODUCTS, 'Darwin']),
    sdkHash: sdkInfo.sdkHash,
    env: options.env ?? process.env,
  };
}

/** Replaces the packages that SwiftPM can't build for wasm by targets compiled with the app. */
function* withSwiftPackages(
  scan: ScannedSwiftUIProject,
  options: PrepareProjectOptions,
  sdkInfoBox?: { value?: OpenPeachSdkHashInfo }
): Steps<ScannedSwiftUIProject> {
  const input = swiftPackagesInput(scan, options, sdkInfoBox);
  if (!input) return scan;
  const replaced = new Set<string>();
  const packageTargets: DiscoveredLocalSwiftPackageTarget[] = [];
  const diagnostics: SwiftPackageDiagnostic[] = [];
  const preparedPackages = yield* prepareSwiftPackages(input);
  for (const prepared of preparedPackages) {
    if (prepared.route === 'swiftpm') continue;
    replaced.add(prepared.identity);
    if (prepared.route === 'sources') {
      for (const { sources, exclude, dependencies, ...target } of prepared.targets) {
        packageTargets.push({
          ...target,
          manifestPath: path.join(target.packageDir, 'Package.swift'),
          swiftFiles: collectLocalTargetSwiftFiles(target.sourceDir, target.packageDir, exclude, sources),
          localDependencies: dependencies,
          rawDependencies: dependencies,
        });
      }
      continue;
    }
    const names = prepared.targets.map(({ name }) => name);
    for (const { name, file } of prepared.targets) {
      const sourceDir = path.dirname(file);
      const imported = names.filter((other) => other !== name && extractSwiftImports(fs.readFileSync(file, 'utf8')).includes(other));
      packageTargets.push({
        name,
        packageDir: path.dirname(sourceDir),
        manifestPath: file,
        sourceDir,
        swiftFiles: [file],
        localDependencies: imported,
        rawDependencies: imported,
        languageMode: 'v6',
      });
    }
    diagnostics.push({
      code: 'PACKAGE_INTERFACE_ONLY',
      severity: 'warning',
      message: `The app gets only the public interface of the package "${prepared.identity}", and what it calls there fails at run time: ${prepared.reason}`,
      packageIdentity: prepared.identity,
    });
  }
  const files = packageTargets.flatMap(({ swiftFiles }) => swiftFiles).map((file) => fs.readFileSync(file, 'utf8'));
  return {
    ...scan,
    rawSourceSha256: scan.rawSourceSha256 ?? scan.sourceSha256,
    sourceSha256: sha256Hex([scan.sourceSha256, ...preparedPackages.map(({ key }) => key), ...files].join('\0')),
    swiftPackageDependencies: scan.swiftPackageDependencies.filter(({ identity }) => !replaced.has(identity)),
    packageDiagnostics: [...scan.packageDiagnostics, ...diagnostics],
    packageTargets,
  };
}

function projectPackageTargets(
  scan: ScannedSwiftUIProject,
  reservedTargetNames: ReadonlySet<string>
): DiscoveredLocalSwiftPackageTarget[] {
  return [...discoverLocalSwiftPackageTargets(scan.rootDir, reservedTargetNames), ...(scan.packageTargets ?? [])];
}

/** Whether a failed build can work with only the interface of the package that broke it. */
function* rejectFailedPackages(
  projectDir: string,
  options: PrepareProjectOptions,
  error: unknown
): Steps<boolean> {
  if (!(error instanceof SwiftWasmBuildError)) return false;
  const input = swiftPackagesInput(scanSwiftUIProject(projectDir, scanOptionsFrom(options)), options);
  if (!input) return false;
  const errors = error.diagnostics.filter(({ severity }) => severity === 'error');
  return rejectFailedSwiftPackages(input, yield* prepareSwiftPackages(input), errors);
}

/** The app builds, but a part of it won't work. */
function warnAboutProject({ scan, cModules }: PreparedProject): void {
  for (const { code, message } of scan.packageDiagnostics) {
    if (code === 'PACKAGE_INTERFACE_ONLY' || code === 'MISSING_PROJECT_FILE') console.warn(`[openpeach] ${message}`);
  }
  for (const { name, reason } of cModules ? describeCModules(cModules).unsupportedFunctions : []) {
    console.warn(`[openpeach] A call of the C function ${name} will fail: it ${reason}`);
  }
}

/**
 * Scans a SwiftUI project read-only, resolves external SwiftPM dependencies,
 * and materializes an ephemeral SwiftPM workspace under `cacheRoot/<project-hash>/`
 * (NEVER inside the scanned project directory).
 *
 * It fetches nothing, so the package has the project's dependencies as declared. A build first
 * resolves them, and compiles those that need OpenPeachSDK together with the app.
 */
export function prepareEphemeralSwiftWasmPackage(
  projectDir: string,
  options: BuildSwiftWasmOptions = {}
): PreparedEphemeralSwiftWasmPackage {
  const { scan, cModules } = runStepsSync(
    prepareLibraries(scanSwiftUIProject(projectDir, scanOptionsFrom(options)), options)
  );
  const pipeline: SwiftPipeline = options.pipeline ?? scan.pipeline;
  const { workspaceRoot, projectHash, cacheDir } = resolveProjectCacheDir(scan, options);

  const discoveredTargets =
    pipeline === 'framework' ? [] : discoverAvailableSdkTargets(workspaceRoot);
  const reservedTargetNames = new Set<string>([
    TARGET_NAME,
    ...discoveredTargets.map((t) => t.name),
    ...(pipeline === 'framework' ? OPENPEACH_SDK_PRODUCTS : []),
  ]);
  const localPackageTargets = projectPackageTargets(scan, reservedTargetNames);
  const localOwnedSwiftFiles = collectLocalOwnedSwiftFiles(localPackageTargets, scan.rootDir);
  const appLanguageMode: SwiftLanguageMode =
    options.swiftLanguageMode ?? detectAppSwiftLanguageMode(scan);
  const resolvedExternalDependencies = resolveExternalSwiftDependencies(scan, discoveredTargets);
  const linkedSdkProducts =
    pipeline === 'framework'
      ? computeRequiredFrameworkSdkProducts(scan, localPackageTargets)
      : undefined;

  fs.mkdirSync(cacheDir, { recursive: true });
  const sdkPackageDir = path.join(workspaceRoot, 'swift/OpenPeachSDK');
  const packageSwiftContent =
    pipeline === 'framework'
      ? generateFrameworkPackageSwift(
          sdkPackageDir,
          appLanguageMode,
          resolvedExternalDependencies,
          localPackageTargets,
          linkedSdkProducts,
          false,
          cModules,
          scan.compilationConditions
        )
      : generatePackageSwift(
          discoveredTargets,
          appLanguageMode,
          resolvedExternalDependencies,
          localPackageTargets
        );
  const packageSwiftPath = path.join(cacheDir, 'Package.swift');
  writeFileIfChanged(packageSwiftPath, packageSwiftContent);

  const bridgePath = path.join(cacheDir, 'Sources', TARGET_NAME, 'WasmBridge.swift');
  syncLocalPackageTargets(cacheDir, localPackageTargets, reservedTargetNames, 'framework');
  syncAppSources(cacheDir, scan, 'framework', localOwnedSwiftFiles);
  const fwBridge = generateFrameworkWasmBridgeSwift(scan);
  if (fwBridge !== null) {
    writeFileIfChanged(bridgePath, fwBridge);
  } else {
    fs.rmSync(bridgePath, { force: true });
  }
  const resourceFiles = syncJsonResources(cacheDir, scan);

  return {
    projectDir: scan.rootDir,
    projectHash,
    cacheDir,
    packageSwiftPath,
    packageSwiftContent,
    discoveredTargets,
    localPackageTargets,
    appLanguageMode,
    pipeline,
    ...(linkedSdkProducts ? { linkedSdkProducts } : {}),
    resolvedExternalDependencies,
    resourceFiles,
    scan,
  };
}

/**
 * Scans an arbitrary SwiftUI/UIKit project directory, generates an ephemeral SwiftPM
 * package under `.build/swiftwasm-cache/<project-hash>/`, and compiles it to
 * a WebAssembly binary with SHA-256 incremental caching.
 */
export function computeProjectSwiftWasmContentHash(
  projectDir: string,
  options: Pick<
    BuildSwiftWasmOptions,
    | 'workspaceRoot'
    | 'cacheRoot'
    | 'sharedCacheDir'
    | 'swiftSdk'
    | 'swiftLanguageMode'
    | 'compilerFlags'
    | 'pipeline'
    | 'env'
    | 'wasmOpt'
    | 'cLibraries'
  > = {}
): {
  contentHash: string;
  sharedCacheDir: string;
  sharedCachePath: string;
  packageSwift: string;
  compilerFlags: string[];
  sourceSha256: string;
  pipeline: SwiftPipeline;
  linkedSdkProducts?: string[];
} {
  const workspaceRoot = path.resolve(options.workspaceRoot ?? DEFAULT_WORKSPACE_ROOT);
  const sharedCacheDir = resolveSharedSwiftWasmCacheDir(workspaceRoot, options.sharedCacheDir);
  const resolvedTarget = resolveSwiftWasmTarget({
    preferWasm64: (options as BuildSwiftWasmOptions).preferWasm64,
    swiftSdk: options.swiftSdk,
    env: options.env,
  });
  const swiftSdk = resolvedTarget.swiftSdk;
  const { scan, cModules, sdkInfo: preparedSdkInfo } = runStepsSync(prepareProject(projectDir, options));
  const pipeline: SwiftPipeline = options.pipeline ?? scan.pipeline;
  const wasmOptMode = normalizeWasmOptMode(options.wasmOpt, options.env);
  const discoveredTargets =
    pipeline === 'framework' ? [] : discoverAvailableSdkTargets(workspaceRoot);
  const reservedTargetNames = new Set<string>([
    TARGET_NAME,
    ...discoveredTargets.map((t) => t.name),
    ...(pipeline === 'framework' ? OPENPEACH_SDK_PRODUCTS : []),
  ]);
  const localPackageTargets = projectPackageTargets(scan, reservedTargetNames);
  const appLanguageMode: SwiftLanguageMode =
    options.swiftLanguageMode ?? detectAppSwiftLanguageMode(scan);
  const resolvedExternalDependencies = resolveExternalSwiftDependencies(scan, discoveredTargets);
  const linkedSdkProducts =
    pipeline === 'framework'
      ? computeRequiredFrameworkSdkProducts(scan, localPackageTargets)
      : undefined;
  const sdkInfo =
    pipeline === 'framework'
      ? (preparedSdkInfo ?? computeOpenPeachSdkHash({ workspaceRoot, swiftSdk }))
      : null;
  const packageSwift =
    pipeline === 'framework'
      ? generateFrameworkPackageSwift(
          sdkInfo!.sdkPackageDir,
          appLanguageMode,
          resolvedExternalDependencies,
          localPackageTargets,
          linkedSdkProducts,
          false,
          cModules,
          scan.compilationConditions
        )
      : generatePackageSwift(
          discoveredTargets,
          appLanguageMode,
          resolvedExternalDependencies,
          localPackageTargets
        );
  const compilerFlags = [
    ...DEFAULT_SWIFTWASM_COMPILER_FLAGS,
    ...(options.compilerFlags ?? []),
  ];
  const toolchainHash =
    pipeline === 'framework'
      ? sha256Hex(
          `pipeline:framework\nsdk:${swiftSdk}\nopenPeachSdk:${sdkInfo!.sdkHash}\nlang:${appLanguageMode}\nlocalTargets:${localPackageTargets.map((t) => t.name).join(',')}\nsdkProducts:${(linkedSdkProducts ?? []).join(',')}\nbridgeSource:${generateFrameworkWasmBridgeSwift(scan)}\nwasmOpt:${wasmOptMode}\n${cModules ? `cModules:${cModules.key}\n` : ''}`
        )
      : computeToolchainHash(
          workspaceRoot,
          swiftSdk,
          scan.appStructName,
          scan.rootViewName,
          discoveredTargets,
          appLanguageMode,
          resolvedExternalDependencies,
          localPackageTargets
        );
  const contentHash = computeSwiftWasmContentHash({
    sourceSha256: scan.sourceSha256,
    packageSwift,
    swiftSdk,
    compilerFlags,
    toolchainHash,
  });
  return {
    contentHash,
    sharedCacheDir,
    sharedCachePath: path.join(sharedCacheDir, `${contentHash}.wasm`),
    packageSwift,
    compilerFlags,
    sourceSha256: scan.sourceSha256,
    pipeline,
    ...(linkedSdkProducts ? { linkedSdkProducts } : {}),
  };
}

function planSwiftWasmBuild(
  scan: ScannedSwiftUIProject,
  options: BuildSwiftWasmOptions,
  cModules: PreparedCModules | undefined,
  started: number,
  precomputedSdkInfo?: OpenPeachSdkHashInfo
): SwiftWasmBuildPlan {
  const { workspaceRoot, projectHash, cacheDir } = resolveProjectCacheDir(scan, options);
  const sharedCacheDir = resolveSharedSwiftWasmCacheDir(workspaceRoot, {
    sharedCacheDir: options.sharedCacheDir,
  });
  const resolvedTarget = resolveSwiftWasmTarget({
    preferWasm64: options.preferWasm64,
    swiftSdk: options.swiftSdk,
    env: options.env,
  });
  const swiftSdk = resolvedTarget.swiftSdk;
  const targetTriple = resolvedTarget.targetTriple;

  const pipeline: SwiftPipeline = options.pipeline ?? scan.pipeline;
  const wasmOptMode = normalizeWasmOptMode(options.wasmOpt, options.env);
  const cachedWasmPath = path.join(cacheDir, 'app.wasm');
  const cacheMetaPath = path.join(cacheDir, 'cache-meta.json');

  const discoveredTargets =
    pipeline === 'framework' ? [] : discoverAvailableSdkTargets(workspaceRoot);
  const reservedTargetNames = new Set<string>([
    TARGET_NAME,
    ...discoveredTargets.map((t) => t.name),
    ...(pipeline === 'framework' ? OPENPEACH_SDK_PRODUCTS : []),
  ]);
  const localPackageTargets = projectPackageTargets(scan, reservedTargetNames);
  const localOwnedSwiftFiles = collectLocalOwnedSwiftFiles(localPackageTargets, scan.rootDir);
  const appLanguageMode: SwiftLanguageMode =
    options.swiftLanguageMode ?? detectAppSwiftLanguageMode(scan);
  const resolvedExternalDependencies = resolveExternalSwiftDependencies(scan, discoveredTargets);
  const linkedSdkProducts =
    pipeline === 'framework'
      ? computeRequiredFrameworkSdkProducts(scan, localPackageTargets)
      : undefined;
  const discoveredTargetNames =
    pipeline === 'framework'
      ? [...(linkedSdkProducts ?? OPENPEACH_SDK_PRODUCTS)]
      : discoveredTargets.map((t) => t.name);
  const sdkInfo =
    pipeline === 'framework'
      ? (precomputedSdkInfo ?? computeOpenPeachSdkHash({ workspaceRoot, swiftSdk }))
      : null;
  const sdkPrebuiltCacheDir = sdkInfo
    ? path.join(sharedCacheDir, `sdk-${sdkInfo.sdkHash.slice(0, 16)}`)
    : undefined;
  const needsWasiDarwinShim =
    pipeline === 'framework' &&
    [...scan.swiftSources, ...localPackageTargets.flatMap(({ swiftFiles }) => swiftFiles)].some((filePath) => {
      try {
        return usesDarwin(fs.readFileSync(filePath, 'utf8'));
      } catch {
        return false;
      }
    });
  const packageSwiftContent =
    pipeline === 'framework'
      ? generateFrameworkPackageSwift(
          sdkInfo!.sdkPackageDir,
          appLanguageMode,
          resolvedExternalDependencies,
          localPackageTargets,
          linkedSdkProducts,
          needsWasiDarwinShim,
          cModules,
          scan.compilationConditions
        )
      : generatePackageSwift(
          discoveredTargets,
          appLanguageMode,
          resolvedExternalDependencies,
          localPackageTargets
        );
  const compilerFlags = [
    ...DEFAULT_SWIFTWASM_COMPILER_FLAGS,
    ...(options.compilerFlags ?? []),
  ];

  const toolchainHash =
    pipeline === 'framework'
      ? sha256Hex(
          `pipeline:framework\nsdk:${swiftSdk}\nopenPeachSdk:${sdkInfo!.sdkHash}\nlang:${appLanguageMode}\nlocalTargets:${localPackageTargets.map((t) => t.name).join(',')}\nsdkProducts:${(linkedSdkProducts ?? []).join(',')}\nbridgeSource:${generateFrameworkWasmBridgeSwift(scan)}\nwasmOpt:${wasmOptMode}\n${cModules ? `cModules:${cModules.key}\n` : ''}`
        )
      : computeToolchainHash(
          workspaceRoot,
          swiftSdk,
          scan.appStructName,
          scan.rootViewName,
          discoveredTargets,
          appLanguageMode,
          resolvedExternalDependencies,
          localPackageTargets
        );
  const contentHash = computeSwiftWasmContentHash({
    sourceSha256: scan.sourceSha256,
    packageSwift: packageSwiftContent,
    swiftSdk,
    compilerFlags,
    toolchainHash,
  });
  const buildKey = contentHash;
  const sharedCachePath = path.join(sharedCacheDir, `${contentHash}.wasm`);

  const resolveResourcesForCacheHit = (): Record<string, string> => {
    // The dictionary depends on build settings that aren't a part of the wasm's key.
    if (scan.infoPlist) return syncJsonResources(cacheDir, scan);
    if (scan.jsonResources.length === 0) return {};
    const resourceFiles: Record<string, string> = {};
    const resourcesDir = path.join(cacheDir, 'resources');
    let allPresent = true;
    for (const res of scan.jsonResources) {
      const cachedRes = path.join(resourcesDir, res.name);
      if (!fs.existsSync(cachedRes)) {
        allPresent = false;
        break;
      }
      resourceFiles[res.name] = cachedRes;
    }
    return allPresent ? resourceFiles : syncJsonResources(cacheDir, scan);
  };

  const buildHitResult = (wasmSourcePath: string): SwiftWasmBuildResult => {
    const resourceFiles = resolveResourcesForCacheHit();
    let finalWasmPath = wasmSourcePath;
    if (options.outWasmPath) {
      const resolvedOut = path.resolve(options.outWasmPath);
      fs.mkdirSync(path.dirname(resolvedOut), { recursive: true });
      copyFileFastSync(wasmSourcePath, resolvedOut);
      finalWasmPath = resolvedOut;
    }
    const wasmBytesSize = fs.statSync(wasmSourcePath).size;
    return {
      projectDir: scan.rootDir,
      projectHash,
      cacheDir,
      wasmPath: finalWasmPath,
      wasmBytesSize,
      cacheHit: true,
      durationMs: performance.now() - started,
      sourceSha256: scan.sourceSha256,
      toolchainHash,
      buildKey,
      contentHash,
      sharedCachePath,
      appStructName: scan.appStructName,
      rootViewName: scan.rootViewName,
      pipeline,
      ...(sdkPrebuiltCacheDir ? { sdkPrebuiltCacheDir } : {}),
      ...(linkedSdkProducts ? { linkedSdkProducts } : {}),
      linkMode: 'cache',
      scan,
      resourceFiles,
      discoveredSdkTargets: discoveredTargetNames,
      appLanguageMode,
      resolvedExternalDependencies,
      packageDiagnostics: resolvedExternalDependencies.diagnostics,
      ...(cModules ? { cModules: describeCModules(cModules) } : {}),
    };
  };

  const cachedHit = (): SwiftWasmBuildResult | null => {
    // Fast-path 1: Shared content-hashed disk cache hit (<50ms, lock-free read)
    if (!options.forceRebuild && hasValidWasmMagic(sharedCachePath)) {
      return buildHitResult(sharedCachePath);
    }

    // Fast-path 2: Per-project incremental cache hit (promote to shared cache)
    if (!options.forceRebuild && fs.existsSync(cacheMetaPath) && hasValidWasmMagic(cachedWasmPath)) {
      try {
        const meta = JSON.parse(fs.readFileSync(cacheMetaPath, 'utf8')) as CacheMeta;
        if (meta.buildKey === buildKey) {
          try {
            fs.mkdirSync(sharedCacheDir, { recursive: true });
            const tmpShared = `${sharedCachePath}.tmp.${process.pid}.${Date.now()}`;
            fs.copyFileSync(cachedWasmPath, tmpShared);
            fs.renameSync(tmpShared, sharedCachePath);
          } catch {
            // Best-effort promotion
          }
          return buildHitResult(hasValidWasmMagic(sharedCachePath) ? sharedCachePath : cachedWasmPath);
        }
      } catch {
        // Fall through to locked rebuild on corrupt cache metadata
      }
    }
    return null;
  };

  const prepare = (sdkPrebuilt?: OpenPeachSdkPrebuiltResult): PreparedSwiftWasmCompile => {
    // Invalidate per-project cached artifact before building so failures never leave stale/corrupt .wasm
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.mkdirSync(sharedCacheDir, { recursive: true });
    fs.rmSync(cachedWasmPath, { force: true });
    fs.rmSync(cacheMetaPath, { force: true });

    // 1. Generate ephemeral SwiftPM manifest & link unified OpenPeachSDK targets
    writeFileIfChanged(path.join(cacheDir, 'Package.swift'), packageSwiftContent);
    const bridgePath = path.join(cacheDir, 'Sources', TARGET_NAME, 'WasmBridge.swift');

    const stagedSources = syncLocalPackageTargets(cacheDir, localPackageTargets, reservedTargetNames, 'framework');
    if (needsWasiDarwinShim) {
      const wasiDarwinSrc = path.join(workspaceRoot, 'swift', 'OpenPeachSDK', 'Sources', 'WasiDarwin', 'Darwin.swift');
      if (fs.existsSync(wasiDarwinSrc)) {
        const darwinDestDir = path.join(cacheDir, 'Sources', 'OpenPeachWasiDarwin');
        fs.mkdirSync(darwinDestDir, { recursive: true });
        ensureSymlink(path.join(darwinDestDir, 'Darwin.swift'), wasiDarwinSrc);
      }
    }
    stagedSources.push(...syncAppSources(cacheDir, scan, 'framework', localOwnedSwiftFiles));
    const fwBridge = generateFrameworkWasmBridgeSwift(scan);
    if (fwBridge !== null) {
      writeFileIfChanged(bridgePath, fwBridge);
    } else {
      fs.rmSync(bridgePath, { force: true });
    }

    const targetSourcesDir = path.join(cacheDir, 'Sources', TARGET_NAME);
    const stagedSwiftFiles = collectSwiftFilesSorted(targetSourcesDir);
    const directOutputWasmPath = path.join(cacheDir, '.build', 'release', `${TARGET_NAME}.wasm`);

    let directLinkInput: DirectLinkBuildInput | undefined;
    let sdkLinkManifestPath: string | undefined;
    if (pipeline === 'framework' && sdkPrebuilt) {
      const manifest = readSdkLinkManifest(sdkPrebuilt.cacheDir, sdkPrebuilt.sdkHash);
      if (manifest) {
        sdkLinkManifestPath = path.join(sdkPrebuilt.cacheDir, SDK_LINK_MANIFEST_FILENAME);
      }
      const eligibility = canUseDirectSdkLink({
        manifest,
        requiredSdkProducts: linkedSdkProducts ?? [],
        hasExternalDependencies: resolvedExternalDependencies.emittedDependencies.length > 0,
        hasLocalPackageTargets: localPackageTargets.length > 0 || needsWasiDarwinShim,
        usesMacroPlugins: detectMacroPluginUsage(stagedSwiftFiles),
        disableDirectLink: options.disableDirectLink,
      });
      if (eligibility.eligible && manifest && stagedSwiftFiles.length > 0) {
        directLinkInput = {
          cacheDir,
          targetName: TARGET_NAME,
          swiftcExec: resolveSwiftcExecutable(),
          manifest,
          stagedSwiftFiles,
          requiredSdkProducts: linkedSdkProducts ?? [],
          appLanguageMode,
          cModules,
          outputWasmPath: directOutputWasmPath,
        };
      } else {
        seedAppScratchFromPrebuiltSdk(cacheDir, sdkPrebuilt.scratchPath);
      }
    }

    // 3. Sync bundled JSON resources
    const resourceFiles = syncJsonResources(cacheDir, scan);

    // 4-5. Build SwiftPM fallback invocation lazily so the warm direct-manifest path
    // skips host macro-plugin checks and SwiftPM argument construction unless needed.
    let cachedSwiftPmInvocation: { args: string[]; commandStr: string } | null = null;
    const getSwiftPmInvocation = (): { args: string[]; commandStr: string } => {
      if (cachedSwiftPmInvocation) return cachedSwiftPmInvocation;
      const macroBin = ensureMacroPluginBinary(workspaceRoot);
      const swiftExec = resolveSwiftExecutable();
      const buildArgs = [
        swiftExec,
        'build',
        '--package-path',
        cacheDir,
        '--swift-sdk',
        swiftSdk,
        ...compilerFlags,
      ];

      if (macroBin) {
        const macroModules = new Set<string>(['OpenPeachPreviewMacros']);
        if (pipeline === 'framework') {
          macroModules.add('OpenPeachSwiftDataMacros');
        }
        for (const target of discoveredTargets) {
          if (target.usesMacroPlugin && target.macroPluginModules) {
            for (const modName of target.macroPluginModules) {
              macroModules.add(modName);
            }
          }
        }
        buildArgs.push(
          '-Xswiftc',
          '-load-plugin-executable',
          '-Xswiftc',
          `${macroBin}#${Array.from(macroModules).join(',')}`
        );
      }

      cachedSwiftPmInvocation = {
        args: buildArgs,
        commandStr: buildArgs.join(' '),
      };
      return cachedSwiftPmInvocation;
    };

    return {
      getSwiftPmInvocation,
      resourceFiles,
      stagedSources,
      directLinkInput,
      sdkLinkManifestPath,
      sdkScratchPath: sdkPrebuilt?.scratchPath,
    };
  };

  const locateBuiltWasm = (): string | null => {
    let newestPath: string | null = null;
    let newestMtime = -1;
    const candidateDirs = Array.from(
      new Set([
        path.join(cacheDir, '.build', 'release'),
        path.join(cacheDir, '.build', targetTriple, 'release'),
        path.join(cacheDir, '.build', 'wasm32-unknown-wasip1', 'release'),
      ])
    );
    for (const releaseDir of candidateDirs) {
      if (!fs.existsSync(releaseDir)) continue;
      const wasmFileName = fs
        .readdirSync(releaseDir)
        .find((f) => f === `${TARGET_NAME}.wasm` || (f.endsWith('.wasm') && !f.startsWith('._')));
      if (!wasmFileName) continue;
      const fullPath = path.join(releaseDir, wasmFileName);
      try {
        const mtime = fs.statSync(fullPath).mtimeMs;
        if (mtime > newestMtime) {
          newestMtime = mtime;
          newestPath = fullPath;
        }
      } catch {
        if (!newestPath) newestPath = fullPath;
      }
    }
    return newestPath;
  };

  const complete = (
    prepared: PreparedSwiftWasmCompile,
    proc: SwiftWasmCompileOutput,
    metaInfo: { linkMode: 'direct-manifest' | 'swiftpm'; wasmOptApplied: boolean; commandStr?: string } = {
      linkMode: 'swiftpm',
      wasmOptApplied: false,
    }
  ): SwiftWasmBuildResult => {
    const { resourceFiles } = prepared;
    const commandStr = metaInfo.commandStr ?? prepared.getSwiftPmInvocation().commandStr;
    const { stdout, stderr } = proc;
    if (proc.exitCode !== 0) {
      fs.rmSync(cachedWasmPath, { force: true });
      fs.rmSync(cacheMetaPath, { force: true });
      const combined = [stderr, stdout].filter(Boolean).join('\n');
      const diagnostics = parseProjectDiagnostics(combined, scan.rootDir, cacheDir, prepared.stagedSources);
      const firstErr = diagnostics.find((d) => d.severity === 'error');
      const summary = firstErr
        ? `${firstErr.file}:${firstErr.line}:${firstErr.column}: ${firstErr.message}`
        : (stderr || stdout || 'unknown SwiftWasm compiler failure').trim().split('\n')[0]!;
      const notBuilt = combined.includes('undefined symbol') ? (cModules?.notBuilt ?? []) : [];
      const hint =
        notBuilt.length > 0
          ? `\nThe app links ${notBuilt.join(', ')}, and no Cargo package near the project builds a library of that name.`
          : '';
      const missingApiReport = aggregateSwiftMissingApis(combined);
      const missingHint =
        missingApiReport.totalDiagnostics > 0 ? `\n${missingApiReport.summary}` : '';
      const appLabel = scan.primaryTargetName ?? scan.appStructName ?? path.basename(scan.rootDir);
      const compileLogPath = persistSwiftCompileLog(appLabel, commandStr, stdout, stderr, options.env);
      const logHint = compileLogPath ? `\nFull compile log: ${compileLogPath}` : '';

      throw new SwiftWasmBuildError({
        message: `SwiftWasm build failed (exit ${proc.exitCode}): ${summary}${hint}${missingHint}${logHint}`,
        exitCode: proc.exitCode,
        stdout,
        stderr,
        diagnostics,
        command: commandStr,
        projectDir: scan.rootDir,
        cacheDir,
        ...(missingApiReport.totalDiagnostics > 0 ? { missingApiReport } : {}),
        ...(compileLogPath ? { compileLogPath } : {}),
      });
    }

    const builtWasmPath = locateBuiltWasm();
    if (!builtWasmPath) {
      fs.rmSync(cachedWasmPath, { force: true });
      fs.rmSync(cacheMetaPath, { force: true });
      throw new SwiftWasmBuildError({
        message: `SwiftWasm build succeeded but no .wasm output was found in ${path.join(cacheDir, '.build/release')}`,
        exitCode: 1,
        stdout,
        stderr,
        diagnostics: [],
        command: commandStr,
        projectDir: scan.rootDir,
        cacheDir,
      });
    }

    if (!hasValidWasmMagic(builtWasmPath)) {
      fs.rmSync(cachedWasmPath, { force: true });
      fs.rmSync(cacheMetaPath, { force: true });
      throw new SwiftWasmBuildError({
        message: `Compiled output ${builtWasmPath} does not have a valid WebAssembly header`,
        exitCode: 1,
        stdout,
        stderr,
        diagnostics: [],
        command: commandStr,
        projectDir: scan.rootDir,
        cacheDir,
      });
    }

    // Atomically commit compiled .wasm into BOTH shared content-hashed cache and per-project cache
    const uniqueSuffix = `${process.pid}.${Date.now()}`;
    const tmpShared = `${sharedCachePath}.tmp.${uniqueSuffix}`;
    const appEntryName = scan.appStructName ?? scan.appDelegateName ?? null;
    if (appEntryName || cModules?.hosted) {
      let wasm: Uint8Array = new Uint8Array(fs.readFileSync(builtWasmPath));
      if (appEntryName) wasm = appendWasmAppEntrySection(wasm, appEntryName);
      if (cModules?.hosted) {
        wasm = appendWasmCustomSection(
          wasm,
          C_MODULE_INTERFACE_SECTION,
          JSON.stringify(cModules.hosted.interface)
        );
      }
      fs.writeFileSync(tmpShared, wasm);
    } else {
      copyFileFastSync(builtWasmPath, tmpShared);
    }
    fs.renameSync(tmpShared, sharedCachePath);

    const tmpWasm = `${cachedWasmPath}.tmp.${uniqueSuffix}`;
    copyFileFastSync(sharedCachePath, tmpWasm);
    fs.renameSync(tmpWasm, cachedWasmPath);

    const wasmBytesSize = fs.statSync(sharedCachePath).size;
    const meta: CacheMeta = {
      buildKey,
      sourceSha256: scan.sourceSha256,
      toolchainHash,
      bridgeVersion: BRIDGE_GENERATOR_VERSION,
      swiftSdk,
      appStructName: scan.appStructName,
      rootViewName: scan.rootViewName,
      wasmBytesSize,
      builtAt: new Date().toISOString(),
    };
    const tmpMeta = `${cacheMetaPath}.tmp.${uniqueSuffix}`;
    fs.writeFileSync(tmpMeta, JSON.stringify(meta, null, 2));
    fs.renameSync(tmpMeta, cacheMetaPath);

    let finalWasmPath = sharedCachePath;
    if (options.outWasmPath) {
      const resolvedOut = path.resolve(options.outWasmPath);
      fs.mkdirSync(path.dirname(resolvedOut), { recursive: true });
      copyFileFastSync(sharedCachePath, resolvedOut);
      finalWasmPath = resolvedOut;
    }

    return {
      projectDir: scan.rootDir,
      projectHash,
      cacheDir,
      wasmPath: finalWasmPath,
      wasmBytesSize,
      cacheHit: false,
      durationMs: performance.now() - started,
      sourceSha256: scan.sourceSha256,
      toolchainHash,
      buildKey,
      contentHash,
      sharedCachePath,
      appStructName: scan.appStructName,
      rootViewName: scan.rootViewName,
      pipeline,
      ...(sdkPrebuiltCacheDir ? { sdkPrebuiltCacheDir } : {}),
      ...(prepared.sdkLinkManifestPath ? { sdkLinkManifestPath: prepared.sdkLinkManifestPath } : {}),
      ...(linkedSdkProducts ? { linkedSdkProducts } : {}),
      linkMode: metaInfo.linkMode,
      wasmOptApplied: metaInfo.wasmOptApplied,
      scan,
      resourceFiles,
      discoveredSdkTargets: discoveredTargetNames,
      appLanguageMode,
      resolvedExternalDependencies,
      packageDiagnostics: resolvedExternalDependencies.diagnostics,
      ...(cModules ? { cModules: describeCModules(cModules) } : {}),
    };
  };

  const sdkPrebuiltOptions: BuildOpenPeachSdkOptions | null =
    pipeline === 'framework'
      ? {
          workspaceRoot,
          sharedCacheDir,
          swiftSdk,
          lockTimeoutMs: options.lockTimeoutMs,
          staleLockMs: options.staleLockMs,
        }
      : null;

  return {
    workspaceRoot,
    cacheDir,
    pipeline,
    wasmOptMode,
    sdkPrebuiltOptions,
    sdkInfo,
    lockPath: path.join(sharedCacheDir, '.build.lock'),
    lockOptions: {
      timeoutMs: options.lockTimeoutMs,
      staleMs: options.staleLockMs,
      buildKey: contentHash,
    },
    cachedHit,
    // Double-checked locking: another process may have populated the shared cache while we waited
    lockedHit: () =>
      !options.forceRebuild && hasValidWasmMagic(sharedCachePath)
        ? buildHitResult(sharedCachePath)
        : null,
    prepare,
    stagedSourcesAreCurrent: () =>
      scanSwiftUIProject(scan.rootDir, scanOptionsFrom(options)).sourceSha256 ===
      ((scan as ScannedSwiftUIProject & { rawSourceSha256?: string }).rawSourceSha256 ?? scan.sourceSha256),
    replan: () => {
      const fresh = runStepsSync(prepareProject(scan.rootDir, options, sdkInfo ?? undefined));
      return planSwiftWasmBuild(fresh.scan, options, fresh.cModules, started, fresh.sdkInfo ?? sdkInfo ?? undefined);
    },
    locateBuiltWasm,
    complete,
  };
}

/** Restaging only repeats when a source was saved within the milliseconds a staging pass takes. */
const MAX_STAGING_PASSES = 10;

/**
 * Stages the sources for a compile while the build lock is held. A plan made before the wait for
 * the lock, or a file saved during staging, would put one revision's code under another's hash, so
 * plan again until the staged copy is the one that was hashed.
 */
function stageUnderLock(
  initial: SwiftWasmBuildPlan,
  sdkPrebuilt: OpenPeachSdkPrebuiltResult | undefined
): { plan: SwiftWasmBuildPlan; hit: SwiftWasmBuildResult } | { plan: SwiftWasmBuildPlan; prepared: PreparedSwiftWasmCompile } {
  let plan = initial;
  for (let pass = 0; pass < MAX_STAGING_PASSES; pass++) {
    if (!plan.stagedSourcesAreCurrent()) {
      plan = plan.replan();
    }
    const hit = plan.lockedHit();
    if (hit) return { plan, hit };
    const prepared = plan.prepare(sdkPrebuilt);
    if (plan.stagedSourcesAreCurrent()) return { plan, prepared };
  }
  throw new Error('The project sources kept changing while they were being copied for the build');
}

interface PreparedSwiftWasmCompile {
  getSwiftPmInvocation: () => { args: string[]; commandStr: string };
  resourceFiles: Record<string, string>;
  stagedSources: readonly StagedSwiftSource[];
  directLinkInput?: DirectLinkBuildInput;
  sdkLinkManifestPath?: string;
  sdkScratchPath?: string;
}

interface SwiftWasmCompileOutput {
  exitCode: number | null;
  stdout: string;
  stderr: string;
}

interface SwiftWasmBuildPlan {
  workspaceRoot: string;
  cacheDir: string;
  pipeline: SwiftPipeline;
  wasmOptMode: WasmOptMode;
  sdkPrebuiltOptions: BuildOpenPeachSdkOptions | null;
  sdkInfo: ReturnType<typeof computeOpenPeachSdkHash> | null;
  lockPath: string;
  lockOptions: BuildLockOptions;
  /** Lock-free shared / per-project cache fast paths. */
  cachedHit: () => SwiftWasmBuildResult | null;
  /** Shared cache re-check performed after the build lock is held. */
  lockedHit: () => SwiftWasmBuildResult | null;
  /** Writes the ephemeral SwiftPM package and returns the compiler invocation. */
  prepare: (sdkPrebuilt?: OpenPeachSdkPrebuiltResult) => PreparedSwiftWasmCompile;
  /** Whether the project on disk still has the sources this plan was hashed from. */
  stagedSourcesAreCurrent: () => boolean;
  /** The same build planned from the sources on disk now. */
  replan: () => SwiftWasmBuildPlan;
  /** Returns path to the newly built `.wasm` in `<cacheDir>/.build/release`. */
  locateBuiltWasm: () => string | null;
  /** Validates compiler output and commits the `.wasm` into the caches. */
  complete: (
    prepared: PreparedSwiftWasmCompile,
    proc: SwiftWasmCompileOutput,
    metaInfo?: { linkMode: 'direct-manifest' | 'swiftpm'; wasmOptApplied: boolean; commandStr?: string }
  ) => SwiftWasmBuildResult;
}

/**
 * Prepares and validates an opt-in Phase B Embedded Swift (`swift-6.4.3-RELEASE_wasm-embedded`)
 * build plan, or returns a structured `EmbeddedFallbackDiagnostic` if the project uses
 * full-runtime Swift features or the Embedded SDK is unavailable.
 */
interface EmbeddedBuildPlan {
  workspaceRoot: string;
  sharedCacheDir: string;
  sharedCachePath: string;
  embeddedCacheDir: string;
  cachedWasmPath: string;
  projectHash: string;
  contentHash: string;
  toolchainHash: string;
  buildKey: string;
  wasmOptMode: WasmOptMode;
  lockPath: string;
  lockOptions: BuildLockOptions;
  scan: ScannedSwiftUIProject;
  packageSwiftContent: string;
  swiftBuildArgs: string[];
  commandStr: string;
  outWasmPath?: string;
  forceRebuild?: boolean;
  started: number;
}

type EmbeddedPlanAttempt =
  | { kind: 'plan'; plan: EmbeddedBuildPlan }
  | { kind: 'fallback'; diagnostic: EmbeddedFallbackDiagnostic };

function planEmbeddedSwiftWasmBuild(
  projectDir: string,
  options: BuildSwiftWasmOptions
): EmbeddedPlanAttempt {
  const started = performance.now();
  const workspaceRoot = path.resolve(options.workspaceRoot ?? DEFAULT_WORKSPACE_ROOT);
  const embeddedSdkDir = path.join(workspaceRoot, 'swift/OpenPeachEmbeddedSDK');
  const swiftExec = resolveSwiftExecutable();

  if (!fs.existsSync(path.join(embeddedSdkDir, 'Package.swift'))) {
    return {
      kind: 'fallback',
      diagnostic: {
        code: 'EMBEDDED_SDK_UNAVAILABLE',
        reason: `OpenPeachEmbeddedSDK package not found at ${embeddedSdkDir}; falling back to Phase A (${DEFAULT_SWIFT_SDK}).`,
        details: [`Missing ${path.join(embeddedSdkDir, 'Package.swift')}`],
        fallbackSdk: DEFAULT_SWIFT_SDK,
      },
    };
  }

  if (!isEmbeddedSwiftSdkAvailable(swiftExec)) {
    return {
      kind: 'fallback',
      diagnostic: {
        code: 'EMBEDDED_SDK_UNAVAILABLE',
        reason: `Swift SDK "${EMBEDDED_SWIFT_SDK}" is not installed; falling back to Phase A (${DEFAULT_SWIFT_SDK}).`,
        details: [`Run "swift sdk list" with ${swiftExec} to install ${EMBEDDED_SWIFT_SDK}.`],
        fallbackSdk: DEFAULT_SWIFT_SDK,
      },
    };
  }

  const scan = scanSwiftUIProject(projectDir, scanOptionsFrom(options));
  const importedModulesSet = new Set<string>();
  for (const filePath of scan.swiftSources) {
    try {
      const content = fs.readFileSync(filePath, 'utf8');
      for (const mod of extractSwiftImports(content)) {
        importedModulesSet.add(mod);
      }
    } catch {
      // ignore unreadable file
    }
  }
  const importedModules = [...importedModulesSet];
  const localPackageTargets = discoverLocalSwiftPackageTargets(scan.rootDir, new Set([TARGET_NAME]));
  const discoveredTargets = discoverAvailableSdkTargets(workspaceRoot);
  const resolvedExternal = resolveExternalSwiftDependencies(scan, discoveredTargets);

  const compat = detectEmbeddedSwiftIncompatibilities({
    swiftFiles: scan.swiftSources,
    importedModules,
    hasExternalDependencies: resolvedExternal.emittedDependencies.length > 0,
    hasLocalPackageTargets: localPackageTargets.length > 0,
  });

  if (!compat.compatible) {
    const primaryCode = compat.issues[0]!.code;
    return {
      kind: 'fallback',
      diagnostic: {
        code: primaryCode,
        reason: `Project uses features unsupported by Embedded Swift (${EMBEDDED_SWIFT_SDK}); falling back cleanly to Phase A (${DEFAULT_SWIFT_SDK}).`,
        details: compat.issues.map((i) => i.detail),
        fallbackSdk: DEFAULT_SWIFT_SDK,
      },
    };
  }

  const cacheRoot = path.resolve(
    options.cacheRoot ?? path.join(workspaceRoot, '.build/swiftwasm-cache')
  );
  const sharedCacheDir = resolveSharedSwiftWasmCacheDir(workspaceRoot, options.sharedCacheDir);
  const projectHash = sha256Hex(scan.rootDir).slice(0, 12);
  const embeddedCacheDir = path.join(cacheRoot, `${projectHash}-embedded`);
  const cachedWasmPath = path.join(embeddedCacheDir, 'app.wasm');
  const wasmOptMode = normalizeWasmOptMode(options.wasmOpt, options.env);
  const compilerFlags = [...(options.compilerFlags ?? [])];

  const packageSwiftContent = generateEmbeddedPackageSwift({
    targetName: TARGET_NAME,
    embeddedSdkPath: embeddedSdkDir,
    importedModules,
  });

  // Hash embedded SDK sources so SDK updates cleanly invalidate cached embedded .wasm
  const embeddedSdkFiles = collectSwiftFilesSorted(path.join(embeddedSdkDir, 'Sources'));
  const embeddedSdkHash = createHash('sha256');
  for (const f of embeddedSdkFiles) {
    embeddedSdkHash.update(path.relative(embeddedSdkDir, f));
    embeddedSdkHash.update(fs.readFileSync(f));
  }
  const sdkFingerprint = embeddedSdkHash.digest('hex');

  const toolchainHash = sha256Hex(
    `pipeline:embedded\nsdk:${EMBEDDED_SWIFT_SDK}\nembeddedSdk:${sdkFingerprint}\nbridge:${BRIDGE_GENERATOR_VERSION}\nwasmOpt:${wasmOptMode}\nopt:Osize\n`
  );
  const contentHash = computeSwiftWasmContentHash({
    sourceSha256: scan.sourceSha256,
    packageSwift: packageSwiftContent,
    swiftSdk: EMBEDDED_SWIFT_SDK,
    compilerFlags,
    toolchainHash,
  });
  const sharedCachePath = path.join(sharedCacheDir, `${contentHash}.wasm`);
  const buildKey = sha256Hex(
    `${scan.sourceSha256}|${toolchainHash}|${EMBEDDED_SWIFT_SDK}|${sdkFingerprint}|${wasmOptMode}`
  );

  const swiftBuildArgs = [
    swiftExec,
    'build',
    '-c',
    'release',
    '--package-path',
    embeddedCacheDir,
    '--swift-sdk',
    EMBEDDED_SWIFT_SDK,
    '-Xswiftc',
    '-Osize',
    ...compilerFlags,
  ];

  return {
    kind: 'plan',
    plan: {
      workspaceRoot,
      sharedCacheDir,
      sharedCachePath,
      embeddedCacheDir,
      cachedWasmPath,
      projectHash,
      contentHash,
      toolchainHash,
      buildKey,
      wasmOptMode,
      lockPath: path.join(sharedCacheDir, '.build.lock'),
      lockOptions: {
        timeoutMs: options.lockTimeoutMs,
        staleMs: options.staleLockMs,
        buildKey: contentHash,
      },
      scan,
      packageSwiftContent,
      swiftBuildArgs,
      commandStr: swiftBuildArgs.join(' '),
      outWasmPath: options.outWasmPath,
      forceRebuild: options.forceRebuild,
      started,
    },
  };
}

function stageEmbeddedSwiftPackage(plan: EmbeddedBuildPlan): StagedEmbeddedPackage {
  const targetSourcesDir = path.join(plan.embeddedCacheDir, 'Sources', TARGET_NAME);
  fs.mkdirSync(targetSourcesDir, { recursive: true });
  writeFileIfChanged(
    path.join(plan.embeddedCacheDir, 'Package.swift'),
    plan.packageSwiftContent
  );

  const stagedEntries = computeStagedSwiftRelativePaths(plan.scan.rootDir, plan.scan.swiftSources);
  const expectedFiles = new Set<string>();
  const stagedSources: StagedSwiftSource[] = [];
  for (const entry of stagedEntries) {
    const destPath = path.join(targetSourcesDir, entry.stagedRelPosix);
    expectedFiles.add(destPath);
    const content = fs.readFileSync(entry.absSrc, 'utf8');
    writeFileIfChanged(destPath, content);
    stagedSources.push({ stagedPath: destPath, sourcePath: entry.absSrc, raw: content, transformed: content });
  }
  for (const existing of collectFilesRecursive(targetSourcesDir)) {
    if (!expectedFiles.has(existing)) {
      fs.rmSync(existing, { force: true });
    }
  }
  return { resourceFiles: syncJsonResources(plan.embeddedCacheDir, plan.scan), stagedSources };
}

interface StagedEmbeddedPackage {
  resourceFiles: Record<string, string>;
  stagedSources: readonly StagedSwiftSource[];
}

type EmbeddedBuildOutcome =
  | { ok: true; result: SwiftWasmBuildResult }
  | { ok: false; diagnostic: EmbeddedFallbackDiagnostic; compilerDiagnostics?: SwiftCompilerDiagnostic[] };

/** The Embedded Swift counterpart of {@link stageUnderLock}. */
function stageEmbeddedUnderLock(
  initial: EmbeddedBuildPlan,
  replan: () => EmbeddedPlanAttempt,
  scanOpts: ScanSwiftProjectOptions = {}
): { outcome: EmbeddedBuildOutcome } | { plan: EmbeddedBuildPlan; staged: StagedEmbeddedPackage } {
  const isCurrent = (candidate: EmbeddedBuildPlan) =>
    scanSwiftUIProject(candidate.scan.rootDir, scanOpts).sourceSha256 === candidate.scan.sourceSha256;
  let plan = initial;
  for (let pass = 0; pass < MAX_STAGING_PASSES; pass++) {
    if (!isCurrent(plan)) {
      const attempt = replan();
      if (attempt.kind === 'fallback') return { outcome: { ok: false, diagnostic: attempt.diagnostic } };
      plan = attempt.plan;
    }
    if (!plan.forceRebuild && hasValidWasmMagic(plan.sharedCachePath)) {
      const resourceFiles = syncJsonResources(plan.embeddedCacheDir, plan.scan);
      return {
        outcome: {
          ok: true,
          result: finalizeEmbeddedBuildResult(
            plan,
            plan.sharedCachePath,
            true,
            plan.wasmOptMode !== 'off',
            resourceFiles
          ),
        },
      };
    }
    const staged = stageEmbeddedSwiftPackage(plan);
    if (isCurrent(plan)) return { plan, staged };
  }
  throw new Error('The project sources kept changing while they were being copied for the build');
}

function finalizeEmbeddedBuildResult(
  plan: EmbeddedBuildPlan,
  wasmPath: string,
  cacheHit: boolean,
  wasmOptApplied: boolean,
  resourceFiles: Record<string, string>
): SwiftWasmBuildResult {
  let finalWasmPath = wasmPath;
  if (plan.outWasmPath) {
    const resolvedOut = path.resolve(plan.outWasmPath);
    fs.mkdirSync(path.dirname(resolvedOut), { recursive: true });
    copyFileFastSync(wasmPath, resolvedOut);
    finalWasmPath = resolvedOut;
  }
  const wasmBytesSize = fs.statSync(finalWasmPath).size;
  return {
    projectDir: plan.scan.rootDir,
    projectHash: plan.projectHash,
    cacheDir: plan.embeddedCacheDir,
    wasmPath: finalWasmPath,
    wasmBytesSize,
    cacheHit,
    durationMs: performance.now() - plan.started,
    sourceSha256: plan.scan.sourceSha256,
    toolchainHash: plan.toolchainHash,
    buildKey: plan.buildKey,
    contentHash: plan.contentHash,
    sharedCachePath: plan.sharedCachePath,
    appStructName: plan.scan.appStructName,
    rootViewName: plan.scan.rootViewName,
    pipeline: 'framework',
    linkedSdkProducts: ['OpenPeachCommit', 'SwiftUI'],
    linkMode: cacheHit ? 'cache' : 'swiftpm',
    wasmOptApplied,
    buildProfile: 'embedded',
    resolvedProfile: 'embedded',
    requestedProfile: 'embedded',
    scan: plan.scan,
    resourceFiles,
    discoveredSdkTargets: ['OpenPeachCommit', 'SwiftUI'],
    appLanguageMode: 'v6',
    resolvedExternalDependencies: {
      emittedDependencies: [],
      skippedDependencies: [],
      shimmedDependencies: [],
      diagnostics: [],
    },
    packageDiagnostics: [],
  };
}

function locateEmbeddedBuiltWasm(
  embeddedCacheDir: string,
  targetTriple: 'wasm32-unknown-wasip1' | 'wasm64-unknown-wasip1' = 'wasm32-unknown-wasip1'
): string | null {
  let newestPath: string | null = null;
  let newestMtime = -1;
  const candidateDirs = Array.from(
    new Set([
      path.join(embeddedCacheDir, '.build', 'release'),
      path.join(embeddedCacheDir, '.build', targetTriple, 'release'),
      path.join(embeddedCacheDir, '.build', 'wasm32-unknown-wasip1', 'release'),
    ])
  );
  for (const releaseDir of candidateDirs) {
    if (!fs.existsSync(releaseDir)) continue;
    const wasmFile = fs
      .readdirSync(releaseDir)
      .find((f) => f === `${TARGET_NAME}.wasm` || (f.endsWith('.wasm') && !f.startsWith('._')));
    if (!wasmFile) continue;
    const fullPath = path.join(releaseDir, wasmFile);
    try {
      const mtime = fs.statSync(fullPath).mtimeMs;
      if (mtime > newestMtime) {
        newestMtime = mtime;
        newestPath = fullPath;
      }
    } catch {
      if (!newestPath) newestPath = fullPath;
    }
  }
  return newestPath;
}

function buildEmbeddedSwiftWasmSync(
  initialPlan: EmbeddedBuildPlan,
  replan: () => EmbeddedPlanAttempt
): EmbeddedBuildOutcome {
  fs.mkdirSync(initialPlan.sharedCacheDir, { recursive: true });
  if (!initialPlan.forceRebuild && hasValidWasmMagic(initialPlan.sharedCachePath)) {
    const resourceFiles = syncJsonResources(initialPlan.embeddedCacheDir, initialPlan.scan);
    return {
      ok: true,
      result: finalizeEmbeddedBuildResult(
        initialPlan,
        initialPlan.sharedCachePath,
        true,
        initialPlan.wasmOptMode !== 'off',
        resourceFiles
      ),
    };
  }

  return withBuildLock(
    initialPlan.lockPath,
    (lock) => {
      const current = stageEmbeddedUnderLock(initialPlan, replan);
      if ('outcome' in current) return current.outcome;
      const { plan } = current;
      const { resourceFiles, stagedSources } = current.staged;
      lock.refresh();
      const proc = Bun.spawnSync(plan.swiftBuildArgs, {
        cwd: plan.workspaceRoot,
        stdout: 'pipe',
        stderr: 'pipe',
      });
      lock.refresh();
      const stdout = new TextDecoder().decode(proc.stdout);
      const stderr = new TextDecoder().decode(proc.stderr);
      if (proc.exitCode !== 0) {
        const combined = [stderr, stdout].filter(Boolean).join('\n');
        const firstLine = combined.trim().split('\n')[0] || `exit ${proc.exitCode}`;
        return {
          ok: false as const,
          diagnostic: {
            code: 'EMBEDDED_COMPILE_FAILED',
            reason: `Embedded Swift (${EMBEDDED_SWIFT_SDK}) compilation failed; falling back cleanly to Phase A (${DEFAULT_SWIFT_SDK}).`,
            details: [firstLine],
            fallbackSdk: DEFAULT_SWIFT_SDK,
          },
          compilerDiagnostics: parseProjectDiagnostics(
            combined,
            plan.scan.rootDir,
            plan.embeddedCacheDir,
            stagedSources
          ),
        };
      }

      const builtWasm = locateEmbeddedBuiltWasm(plan.embeddedCacheDir);
      if (!builtWasm || !hasValidWasmMagic(builtWasm)) {
        return {
          ok: false as const,
          diagnostic: {
            code: 'EMBEDDED_COMPILE_FAILED',
            reason: `Embedded Swift build produced no valid .wasm output; falling back to Phase A (${DEFAULT_SWIFT_SDK}).`,
            details: [`Missing valid .wasm under ${path.join(plan.embeddedCacheDir, '.build/release')}`],
            fallbackSdk: DEFAULT_SWIFT_SDK,
          },
        };
      }

      let wasmOptApplied = false;
      if (plan.wasmOptMode !== 'off') {
        const optRes = runWasmOptSync(builtWasm, builtWasm, plan.workspaceRoot);
        wasmOptApplied = optRes.applied;
        lock.refresh();
      }

      const cAbiCheck = validateEmbeddedWasmCAbiBoundary(new Uint8Array(fs.readFileSync(builtWasm)));
      if (!cAbiCheck.valid) {
        return {
          ok: false as const,
          diagnostic: {
            code: 'EMBEDDED_COMPILE_FAILED',
            reason: `Embedded Swift .wasm failed strict C-ABI boundary check; falling back to Phase A (${DEFAULT_SWIFT_SDK}).`,
            details: [
              ...(cAbiCheck.missingRequiredExports.length > 0
                ? [`Missing C-ABI exports: ${cAbiCheck.missingRequiredExports.join(', ')}`]
                : []),
              ...(cAbiCheck.disallowedImportModules.length > 0
                ? [`Disallowed import modules: ${cAbiCheck.disallowedImportModules.join(', ')}`]
                : []),
            ],
            fallbackSdk: DEFAULT_SWIFT_SDK,
          },
        };
      }

      const uniqueSuffix = `${process.pid}.${Date.now()}`;
      const tmpShared = `${plan.sharedCachePath}.tmp.${uniqueSuffix}`;
      const appEntryName = plan.scan.appStructName ?? plan.scan.appDelegateName ?? null;
      copyWasmWithAppEntrySectionSync(builtWasm, tmpShared, appEntryName);
      fs.renameSync(tmpShared, plan.sharedCachePath);
      const tmpWasm = `${plan.cachedWasmPath}.tmp.${uniqueSuffix}`;
      copyFileFastSync(plan.sharedCachePath, tmpWasm);
      fs.renameSync(tmpWasm, plan.cachedWasmPath);

      return {
        ok: true as const,
        result: finalizeEmbeddedBuildResult(
          plan,
          plan.sharedCachePath,
          false,
          wasmOptApplied,
          resourceFiles
        ),
      };
    },
    initialPlan.lockOptions
  );
}

async function buildEmbeddedSwiftWasmAsync(
  initialPlan: EmbeddedBuildPlan,
  replan: () => EmbeddedPlanAttempt
): Promise<EmbeddedBuildOutcome> {
  fs.mkdirSync(initialPlan.sharedCacheDir, { recursive: true });
  if (!initialPlan.forceRebuild && hasValidWasmMagic(initialPlan.sharedCachePath)) {
    const resourceFiles = syncJsonResources(initialPlan.embeddedCacheDir, initialPlan.scan);
    return {
      ok: true,
      result: finalizeEmbeddedBuildResult(
        initialPlan,
        initialPlan.sharedCachePath,
        true,
        initialPlan.wasmOptMode !== 'off',
        resourceFiles
      ),
    };
  }

  return withBuildLockAsync(
    initialPlan.lockPath,
    async () => {
      const current = stageEmbeddedUnderLock(initialPlan, replan);
      if ('outcome' in current) return current.outcome;
      const { plan } = current;
      const { resourceFiles, stagedSources } = current.staged;
      const proc = Bun.spawn(plan.swiftBuildArgs, {
        cwd: plan.workspaceRoot,
        stdout: 'pipe',
        stderr: 'pipe',
      });
      const [stdout, stderr, exitCode] = await Promise.all([
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
        proc.exited,
      ]);

      if (exitCode !== 0) {
        const combined = [stderr, stdout].filter(Boolean).join('\n');
        const firstLine = combined.trim().split('\n')[0] || `exit ${exitCode}`;
        return {
          ok: false as const,
          diagnostic: {
            code: 'EMBEDDED_COMPILE_FAILED',
            reason: `Embedded Swift (${EMBEDDED_SWIFT_SDK}) compilation failed; falling back cleanly to Phase A (${DEFAULT_SWIFT_SDK}).`,
            details: [firstLine],
            fallbackSdk: DEFAULT_SWIFT_SDK,
          },
          compilerDiagnostics: parseProjectDiagnostics(
            combined,
            plan.scan.rootDir,
            plan.embeddedCacheDir,
            stagedSources
          ),
        };
      }

      const builtWasm = locateEmbeddedBuiltWasm(plan.embeddedCacheDir);
      if (!builtWasm || !hasValidWasmMagic(builtWasm)) {
        return {
          ok: false as const,
          diagnostic: {
            code: 'EMBEDDED_COMPILE_FAILED',
            reason: `Embedded Swift build produced no valid .wasm output; falling back to Phase A (${DEFAULT_SWIFT_SDK}).`,
            details: [`Missing valid .wasm under ${path.join(plan.embeddedCacheDir, '.build/release')}`],
            fallbackSdk: DEFAULT_SWIFT_SDK,
          },
        };
      }

      let wasmOptApplied = false;
      if (plan.wasmOptMode !== 'off') {
        const optRes = await runWasmOptAsync(builtWasm, builtWasm, plan.workspaceRoot);
        wasmOptApplied = optRes.applied;
      }

      const cAbiCheck = validateEmbeddedWasmCAbiBoundary(new Uint8Array(fs.readFileSync(builtWasm)));
      if (!cAbiCheck.valid) {
        return {
          ok: false as const,
          diagnostic: {
            code: 'EMBEDDED_COMPILE_FAILED',
            reason: `Embedded Swift .wasm failed strict C-ABI boundary check; falling back to Phase A (${DEFAULT_SWIFT_SDK}).`,
            details: [
              ...(cAbiCheck.missingRequiredExports.length > 0
                ? [`Missing C-ABI exports: ${cAbiCheck.missingRequiredExports.join(', ')}`]
                : []),
              ...(cAbiCheck.disallowedImportModules.length > 0
                ? [`Disallowed import modules: ${cAbiCheck.disallowedImportModules.join(', ')}`]
                : []),
            ],
            fallbackSdk: DEFAULT_SWIFT_SDK,
          },
        };
      }

      const uniqueSuffix = `${process.pid}.${Date.now()}`;
      const tmpShared = `${plan.sharedCachePath}.tmp.${uniqueSuffix}`;
      const appEntryName = plan.scan.appStructName ?? plan.scan.appDelegateName ?? null;
      copyWasmWithAppEntrySectionSync(builtWasm, tmpShared, appEntryName);
      fs.renameSync(tmpShared, plan.sharedCachePath);
      const tmpWasm = `${plan.cachedWasmPath}.tmp.${uniqueSuffix}`;
      copyFileFastSync(plan.sharedCachePath, tmpWasm);
      fs.renameSync(tmpWasm, plan.cachedWasmPath);

      return {
        ok: true as const,
        result: finalizeEmbeddedBuildResult(
          plan,
          plan.sharedCachePath,
          false,
          wasmOptApplied,
          resourceFiles
        ),
      };
    },
    initialPlan.lockOptions
  );
}

function diagnosticFromProfileSelection(
  selection: EmbeddedProfileSelectionResult
): EmbeddedFallbackDiagnostic | undefined {
  if (!selection.fallbackReason) return undefined;
  const issues = selection.eligibility?.issues ?? [];
  const primaryCode: EmbeddedFallbackCode =
    issues[0]?.code ??
    (selection.fallbackReason.includes('not available')
      ? 'EMBEDDED_SDK_UNAVAILABLE'
      : 'NON_EMBEDDED_LANGUAGE_FEATURE');
  const details =
    issues.length > 0
      ? issues.map((i) => i.detail)
      : selection.eligibility?.reasons && selection.eligibility.reasons.length > 0
        ? selection.eligibility.reasons
        : [selection.fallbackReason];
  return {
    code: primaryCode,
    reason: selection.fallbackReason,
    details,
    fallbackSdk: DEFAULT_SWIFT_SDK,
  };
}

function throwForcedEmbeddedError(
  projectDir: string,
  diagnostic: EmbeddedFallbackDiagnostic,
  command = `swift build --swift-sdk ${EMBEDDED_SWIFT_SDK}`,
  cacheDir = '',
  compilerDiagnostics: SwiftCompilerDiagnostic[] = []
): never {
  const detailsText =
    diagnostic.details.length > 0 ? `\n  - ${diagnostic.details.join('\n  - ')}` : '';
  const message =
    `Embedded Swift forced build failed (${diagnostic.code}): ${diagnostic.reason}${detailsText}`;
  throw new SwiftWasmBuildError({
    message,
    exitCode: 1,
    stdout: '',
    stderr: diagnostic.details.join('\n'),
    diagnostics: compilerDiagnostics,
    command,
    projectDir: path.resolve(projectDir),
    cacheDir,
  });
}

/**
 * Builds a SwiftUI or UIKit project to `.wasm`. Blocks the calling thread for the whole compile
 * (minutes on a cold cache); async callers should use {@link buildSwiftWasmProjectAsync}.
 */
export function buildSwiftWasmProject(
  projectDir: string,
  options: BuildSwiftWasmOptions = {}
): SwiftWasmBuildResult {
  try {
    return buildSwiftWasmProjectOnce(projectDir, options);
  } catch (error) {
    if (!runStepsSync(rejectFailedPackages(projectDir, options, error))) throw error;
    return buildSwiftWasmProject(projectDir, options);
  }
}

function buildSwiftWasmProjectOnce(projectDir: string, options: BuildSwiftWasmOptions): SwiftWasmBuildResult {
  const swiftExec = resolveSwiftExecutable();
  const selection = selectSwiftWasmProfile({
    embeddedMode: options.embeddedMode,
    profile: options.profile,
    swiftSdk: options.swiftSdk,
    projectDir,
    swiftExec,
    checkSdkAvailability: true,
    env: options.env,
  });
  const requestedProfile: SwiftWasmBuildProfile =
    selection.mode === 'auto' ? 'embedded' : selection.profile;
  let fallbackDiagnostic: EmbeddedFallbackDiagnostic | undefined =
    diagnosticFromProfileSelection(selection);

  if (selection.profile === 'embedded') {
    const attempt = planEmbeddedSwiftWasmBuild(projectDir, options);
    if (attempt.kind === 'plan') {
      const embeddedOut = buildEmbeddedSwiftWasmSync(attempt.plan, () =>
        planEmbeddedSwiftWasmBuild(projectDir, options)
      );
      if (embeddedOut.ok) {
        return embeddedOut.result;
      }
      if (selection.mode === 'force') {
        throwForcedEmbeddedError(
          projectDir,
          embeddedOut.diagnostic,
          attempt.plan.commandStr,
          attempt.plan.embeddedCacheDir,
          embeddedOut.compilerDiagnostics
        );
      }
      fallbackDiagnostic = embeddedOut.diagnostic;
    } else {
      if (selection.mode === 'force') {
        throwForcedEmbeddedError(projectDir, attempt.diagnostic);
      }
      fallbackDiagnostic = attempt.diagnostic;
    }
  }

  const effectiveOptions: BuildSwiftWasmOptions = fallbackDiagnostic
    ? {
        ...options,
        profile: 'full',
        embeddedMode: 'off',
        swiftSdk:
          options.swiftSdk === EMBEDDED_SWIFT_SDK ? DEFAULT_SWIFT_SDK : options.swiftSdk,
      }
    : options;

  const started = performance.now();
  const { scan, cModules, sdkInfo } = runStepsSync(prepareProject(projectDir, effectiveOptions));
  warnAboutProject({ scan, cModules });
  const initialPlan = planSwiftWasmBuild(scan, effectiveOptions, cModules, started, sdkInfo);
  const attachProfile = (res: SwiftWasmBuildResult): SwiftWasmBuildResult => ({
    ...res,
    buildProfile: 'full',
    resolvedProfile: 'standard',
    requestedProfile,
    ...(fallbackDiagnostic
      ? {
          embeddedFallbackReason: fallbackDiagnostic.reason,
          embeddedFallbackDiagnostic: fallbackDiagnostic,
        }
      : {}),
  });

  const hit = initialPlan.cachedHit();
  if (hit) return attachProfile(hit);

  // Ensure prebuilt OpenPeachSDK cache before acquiring the app build lock (separate lock file)
  const sdkPrebuilt = initialPlan.sdkPrebuiltOptions
    ? buildOpenPeachSdkPrebuiltWithInfo(initialPlan.sdkPrebuiltOptions, initialPlan.sdkInfo ?? undefined)
    : undefined;

  // Cache miss: acquire cross-process build lock so parallel builds never contend
  return attachProfile(withBuildLock(
    initialPlan.lockPath,
    (lock) => {
      const staged = stageUnderLock(initialPlan, sdkPrebuilt);
      if ('hit' in staged) return staged.hit;
      const { plan, prepared } = staged;
      // The heartbeat timer cannot fire while spawnSync blocks; refresh around the compile.
      lock.refresh();

      if (prepared.directLinkInput) {
        const directOut = compileAndLinkDirectSync(prepared.directLinkInput, plan.workspaceRoot);
        lock.refresh();
        if (directOut.exitCode === 0) {
          const shouldOpt =
            plan.wasmOptMode === 'oz' ||
            (plan.wasmOptMode === 'auto' && !directOut.wasWarmIncremental);
          let wasmOptApplied = false;
          if (shouldOpt) {
            const optRes = runWasmOptSync(
              prepared.directLinkInput.outputWasmPath,
              prepared.directLinkInput.outputWasmPath,
              plan.workspaceRoot
            );
            wasmOptApplied = optRes.applied;
            lock.refresh();
          }
          return plan.complete(
            prepared,
            { exitCode: 0, stdout: directOut.stdout, stderr: directOut.stderr },
            { linkMode: 'direct-manifest', wasmOptApplied, commandStr: directOut.commandStr }
          );
        }
        // Surface Swift compiler syntax/type errors immediately; only fall back to SwiftPM on unexpected linker failures.
        if (!directOut.linkerFailed) {
          return plan.complete(
            prepared,
            { exitCode: directOut.exitCode, stdout: directOut.stdout, stderr: directOut.stderr },
            { linkMode: 'direct-manifest', wasmOptApplied: false, commandStr: directOut.commandStr }
          );
        }
        if (prepared.sdkScratchPath) {
          seedAppScratchFromPrebuiltSdk(plan.cacheDir, prepared.sdkScratchPath);
        }
      }

      const isWarmSwiftPmEdit = plan.locateBuiltWasm() !== null;
      const swiftPmInvocation = prepared.getSwiftPmInvocation();
      const proc = Bun.spawnSync(swiftPmInvocation.args, {
        cwd: plan.workspaceRoot,
        stdout: 'pipe',
        stderr: 'pipe',
      });
      lock.refresh();

      let wasmOptApplied = false;
      const shouldOptSwiftPm =
        plan.wasmOptMode === 'oz' || (plan.wasmOptMode === 'auto' && !isWarmSwiftPmEdit);
      if (proc.exitCode === 0 && plan.pipeline === 'framework' && shouldOptSwiftPm) {
        const builtWasm = plan.locateBuiltWasm();
        if (builtWasm) {
          const optRes = runWasmOptSync(builtWasm, builtWasm, plan.workspaceRoot);
          wasmOptApplied = optRes.applied;
          lock.refresh();
        }
      }

      return plan.complete(
        prepared,
        {
          exitCode: proc.exitCode,
          stdout: new TextDecoder().decode(proc.stdout),
          stderr: new TextDecoder().decode(proc.stderr),
        },
        { linkMode: 'swiftpm', wasmOptApplied }
      );
    },
    initialPlan.lockOptions
  ));
}

/**
 * Event-loop friendly variant of {@link buildSwiftWasmProject}: waits for the build lock and
 * the `swift build` child process asynchronously, keeping the lock heartbeat alive throughout.
 */
export async function buildSwiftWasmProjectAsync(
  projectDir: string,
  options: BuildSwiftWasmOptions = {}
): Promise<SwiftWasmBuildResult> {
  try {
    return await buildSwiftWasmProjectOnceAsync(projectDir, options);
  } catch (error) {
    if (!(await runStepsAsync(rejectFailedPackages(projectDir, options, error)))) throw error;
    return buildSwiftWasmProjectAsync(projectDir, options);
  }
}

async function buildSwiftWasmProjectOnceAsync(
  projectDir: string,
  options: BuildSwiftWasmOptions
): Promise<SwiftWasmBuildResult> {
  const swiftExec = resolveSwiftExecutable();
  const selection = selectSwiftWasmProfile({
    embeddedMode: options.embeddedMode,
    profile: options.profile,
    swiftSdk: options.swiftSdk,
    projectDir,
    swiftExec,
    checkSdkAvailability: true,
    env: options.env,
  });
  const requestedProfile: SwiftWasmBuildProfile =
    selection.mode === 'auto' ? 'embedded' : selection.profile;
  let fallbackDiagnostic: EmbeddedFallbackDiagnostic | undefined =
    diagnosticFromProfileSelection(selection);

  if (selection.profile === 'embedded') {
    const attempt = planEmbeddedSwiftWasmBuild(projectDir, options);
    if (attempt.kind === 'plan') {
      const embeddedOut = await buildEmbeddedSwiftWasmAsync(attempt.plan, () =>
        planEmbeddedSwiftWasmBuild(projectDir, options)
      );
      if (embeddedOut.ok) {
        return embeddedOut.result;
      }
      if (selection.mode === 'force') {
        throwForcedEmbeddedError(
          projectDir,
          embeddedOut.diagnostic,
          attempt.plan.commandStr,
          attempt.plan.embeddedCacheDir,
          embeddedOut.compilerDiagnostics
        );
      }
      fallbackDiagnostic = embeddedOut.diagnostic;
    } else {
      if (selection.mode === 'force') {
        throwForcedEmbeddedError(projectDir, attempt.diagnostic);
      }
      fallbackDiagnostic = attempt.diagnostic;
    }
  }

  const effectiveOptions: BuildSwiftWasmOptions = fallbackDiagnostic
    ? {
        ...options,
        profile: 'full',
        embeddedMode: 'off',
        swiftSdk:
          options.swiftSdk === EMBEDDED_SWIFT_SDK ? DEFAULT_SWIFT_SDK : options.swiftSdk,
      }
    : options;

  const started = performance.now();
  const { scan, cModules, sdkInfo } = await runStepsAsync(prepareProject(projectDir, effectiveOptions));
  warnAboutProject({ scan, cModules });
  const initialPlan = planSwiftWasmBuild(scan, effectiveOptions, cModules, started, sdkInfo);
  const attachProfile = (res: SwiftWasmBuildResult): SwiftWasmBuildResult => ({
    ...res,
    buildProfile: 'full',
    resolvedProfile: 'standard',
    requestedProfile,
    ...(fallbackDiagnostic
      ? {
          embeddedFallbackReason: fallbackDiagnostic.reason,
          embeddedFallbackDiagnostic: fallbackDiagnostic,
        }
      : {}),
  });

  const hit = initialPlan.cachedHit();
  if (hit) return attachProfile(hit);

  const sdkPrebuilt = initialPlan.sdkPrebuiltOptions
    ? await buildOpenPeachSdkPrebuiltAsyncWithInfo(initialPlan.sdkPrebuiltOptions, initialPlan.sdkInfo ?? undefined)
    : undefined;

  return attachProfile(await withBuildLockAsync(
    initialPlan.lockPath,
    async () => {
      const staged = stageUnderLock(initialPlan, sdkPrebuilt);
      if ('hit' in staged) return staged.hit;
      const { plan, prepared } = staged;

      if (prepared.directLinkInput) {
        const directOut = await compileAndLinkDirectAsync(
          prepared.directLinkInput,
          plan.workspaceRoot
        );
        if (directOut.exitCode === 0) {
          const shouldOpt =
            plan.wasmOptMode === 'oz' ||
            (plan.wasmOptMode === 'auto' && !directOut.wasWarmIncremental);
          let wasmOptApplied = false;
          if (shouldOpt) {
            const optRes = await runWasmOptAsync(
              prepared.directLinkInput.outputWasmPath,
              prepared.directLinkInput.outputWasmPath,
              plan.workspaceRoot
            );
            wasmOptApplied = optRes.applied;
          }
          return plan.complete(
            prepared,
            { exitCode: 0, stdout: directOut.stdout, stderr: directOut.stderr },
            { linkMode: 'direct-manifest', wasmOptApplied, commandStr: directOut.commandStr }
          );
        }
        if (!directOut.linkerFailed) {
          return plan.complete(
            prepared,
            { exitCode: directOut.exitCode, stdout: directOut.stdout, stderr: directOut.stderr },
            { linkMode: 'direct-manifest', wasmOptApplied: false, commandStr: directOut.commandStr }
          );
        }
        if (prepared.sdkScratchPath) {
          seedAppScratchFromPrebuiltSdk(plan.cacheDir, prepared.sdkScratchPath);
        }
      }

      const isWarmSwiftPmEdit = plan.locateBuiltWasm() !== null;
      const swiftPmInvocation = prepared.getSwiftPmInvocation();
      const proc = Bun.spawn(swiftPmInvocation.args, {
        cwd: plan.workspaceRoot,
        stdout: 'pipe',
        stderr: 'pipe',
      });
      const [stdout, stderr, exitCode] = await Promise.all([
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
        proc.exited,
      ]);

      let wasmOptApplied = false;
      const shouldOptSwiftPm =
        plan.wasmOptMode === 'oz' || (plan.wasmOptMode === 'auto' && !isWarmSwiftPmEdit);
      if (exitCode === 0 && plan.pipeline === 'framework' && shouldOptSwiftPm) {
        const builtWasm = plan.locateBuiltWasm();
        if (builtWasm) {
          const optRes = await runWasmOptAsync(builtWasm, builtWasm, plan.workspaceRoot);
          wasmOptApplied = optRes.applied;
        }
      }

      return plan.complete(
        prepared,
        { exitCode, stdout, stderr },
        { linkMode: 'swiftpm', wasmOptApplied }
      );
    },
    initialPlan.lockOptions
  ));
}
