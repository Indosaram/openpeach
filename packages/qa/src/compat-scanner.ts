/**
 * @openpeach/qa — Phase 5 App Compatibility Scanner
 *
 * Scans any React Native, Expo, or SwiftUI/UIKit application directory,
 * discovers autolinked native packages (`.podspec` / `expo-module.config.json`)
 * and imported Apple frameworks (`.swift` / `.m` / `.mm`), classifies each as:
 *   - `sdk-native`      (covered directly by `OpenPeachSDK`)
 *   - `compiled-native` (buildable from source via `native-package-builder`)
 *   - `missing`         (not yet covered by OpenPeachSDK or compilable sources)
 * and outputs a structured compatibility report JSON.
 */

import fs from 'node:fs';
import path from 'node:path';
import {
  discoverAutolinkedNativePackages,
  type AutolinkedNativePackage,
} from '../../react-native/src/project-resolver.ts';
import { parseSwiftPackageSources } from '../../core/src/native-package-builder.ts';

export type CompatStatus = 'sdk-native' | 'compiled-native' | 'missing';
export type AppPlatformKind = 'react-native' | 'expo' | 'swiftui' | 'uikit' | 'hybrid' | 'unknown';

export interface CompatPackageEntry {
  name: string;
  version?: string;
  status: CompatStatus;
  installed: boolean;
  nativeSourceCount: number;
  sourceLanguages: string[];
  podspecPath?: string;
  expoModuleConfigPath?: string;
  reason: string;
}

export interface CompatFrameworkEntry {
  name: string;
  status: CompatStatus;
  importedBy: string[];
  reason: string;
}

export interface AppCompatibilitySummary {
  totalDependencies: number;
  sdkNative: number;
  compiledNative: number;
  missing: number;
  missingPackages: string[];
  missingFrameworks: string[];
}

export interface AppCompatibilityReport {
  schemaVersion: 1;
  appDir: string;
  appName: string;
  platform: AppPlatformKind;
  generatedAt: string;
  frameworkPipelineReady: boolean;
  nativePackages: CompatPackageEntry[];
  appleFrameworks: CompatFrameworkEntry[];
  summary: AppCompatibilitySummary;
}

export interface ScanAppCompatibilityOptions {
  /** Additional parent directories containing a `node_modules` folder. */
  extraNodeModulesDirs?: string[];
  /** Optional fixed ISO timestamp for deterministic JSON snapshots in tests. */
  generatedAt?: string;
}

/**
 * Apple frameworks implemented directly in `swift/OpenPeachSDK/Package.swift`.
 */
export const OPENPEACH_SDK_FRAMEWORKS: ReadonlySet<string> = new Set([
  'Foundation',
  'CoreFoundation',
  'CoreGraphics',
  'QuartzCore',
  'CoreText',
  'UIKit',
  'SwiftUI',
  'CoreLocation',
  'LocalAuthentication',
  'CoreMotion',
  'CoreBluetooth',
  'MapKit',
  'AVKit',
  'PhotosUI',
  'Charts',
  'SwiftData',
  'ExpoModulesCore',
  'OpenPeachCommit',
  'OpenPeachFoundation',
  // Standard Swift / WASI runtime modules always provided by SwiftWasm
  'Swift',
  'Observation',
  'Darwin',
  'Glibc',
  'WASILibc',
]);

/** Non-framework C/ObjC system or RN internal headers ignored when scanning `#import <...>`. */
const IGNORED_C_HEADER_MODULES: ReadonlySet<string> = new Set([
  'React',
  'RCTAnimation',
  'RCTBlob',
  'RCTImage',
  'RCTLinking',
  'RCTNetwork',
  'RCTSettings',
  'RCTText',
  'RCTTypeSafety',
  'RCTVibration',
  'Yoga',
  'jsi',
  'folly',
  'objc',
  'sys',
  'arpa',
  'netinet',
  'mach',
  'os',
  'dispatch',
  'xpc',
]);

const SKIPPED_SCAN_DIRS: ReadonlySet<string> = new Set([
  'node_modules',
  '.git',
  '.build',
  '.expo',
  'Pods',
  'DerivedData',
  'build',
  'dist',
  'android',
  '__tests__',
  'coverage',
]);

function isDirectory(p: string): boolean {
  try {
    return fs.existsSync(p) && fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function isFile(p: string): boolean {
  try {
    return fs.existsSync(p) && fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

function toPosix(p: string): string {
  return p.split(path.sep).join('/');
}

function collectNativeSourceFiles(rootDir: string): {
  swiftFiles: string[];
  objcFiles: string[];
  packageSwiftFiles: string[];
  hasXcodeProj: boolean;
} {
  const swiftFiles: string[] = [];
  const objcFiles: string[] = [];
  const packageSwiftFiles: string[] = [];
  let hasXcodeProj = false;

  if (!isDirectory(rootDir)) {
    return { swiftFiles, objcFiles, packageSwiftFiles, hasXcodeProj };
  }

  const visit = (dir: string) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (SKIPPED_SCAN_DIRS.has(entry.name)) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name.endsWith('.xcodeproj') || entry.name.endsWith('.xcworkspace')) {
          hasXcodeProj = true;
          continue;
        }
        visit(full);
      } else if (entry.isFile()) {
        if (entry.name === 'Package.swift') {
          packageSwiftFiles.push(full);
        } else if (entry.name.endsWith('.swift')) {
          swiftFiles.push(full);
        } else if (entry.name.endsWith('.m') || entry.name.endsWith('.mm')) {
          objcFiles.push(full);
        }
      }
    }
  };

  visit(rootDir);
  swiftFiles.sort();
  objcFiles.sort();
  packageSwiftFiles.sort();
  return { swiftFiles, objcFiles, packageSwiftFiles, hasXcodeProj };
}

function extractSwiftImports(content: string): string[] {
  const stripped = content
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/[^\n]*/g, '');
  const imports: string[] = [];
  const re =
    /^\s*(?:@\w+\s+)*(?:public\s+|internal\s+|private\s+|fileprivate\s+)?import\s+(?:(?:typealias|struct|class|enum|protocol|let|var|func)\s+)?([A-Za-z_][A-Za-z0-9_]*)/gm;
  let m: RegExpExecArray | null;
  while ((m = re.exec(stripped)) !== null) {
    if (m[1]) imports.push(m[1]);
  }
  return imports;
}

function extractObjCFrameworkImports(content: string): string[] {
  const stripped = content
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/[^\n]*/g, '');
  const imports: string[] = [];

  const atImportRe = /^\s*@import\s+([A-Za-z_][A-Za-z0-9_]*)\s*;/gm;
  let m: RegExpExecArray | null;
  while ((m = atImportRe.exec(stripped)) !== null) {
    if (m[1] && !IGNORED_C_HEADER_MODULES.has(m[1])) imports.push(m[1]);
  }

  const hashImportRe = /^\s*#(?:import|include)\s+<([A-Za-z_][A-Za-z0-9_]*)\/[^>]+>/gm;
  while ((m = hashImportRe.exec(stripped)) !== null) {
    if (m[1] && !IGNORED_C_HEADER_MODULES.has(m[1])) imports.push(m[1]);
  }

  return imports;
}

function mapPackageToCompatEntry(pkg: AutolinkedNativePackage): CompatPackageEntry {
  const sourceLanguages: string[] = [];
  if (pkg.classifiedSources.c.length > 0) sourceLanguages.push('c');
  if (pkg.classifiedSources.cpp.length > 0) sourceLanguages.push('cpp');
  if (pkg.classifiedSources.objc.length > 0) sourceLanguages.push('objc');
  if (pkg.classifiedSources.objcxx.length > 0) sourceLanguages.push('objcxx');
  if (pkg.classifiedSources.swift.length > 0) sourceLanguages.push('swift');

  let status: CompatStatus;
  let reason = pkg.reason;

  if (pkg.readiness === 'sdk-native') {
    status = 'sdk-native';
  } else if (pkg.readiness === 'compiled-native') {
    status = 'compiled-native';
  } else {
    status = 'missing';
    if (pkg.readiness === 'legacy-bridge') {
      reason = `${pkg.reason} (not yet compiled for framework pipeline)`;
    }
  }

  return {
    name: pkg.name,
    version: pkg.version,
    status,
    installed: pkg.installed,
    nativeSourceCount: pkg.nativeSourceCount,
    sourceLanguages,
    podspecPath: pkg.podspecPath,
    expoModuleConfigPath: pkg.expoModuleConfigPath,
    reason,
  };
}

function detectAppName(absDir: string): string {
  const pkgJsonPath = path.join(absDir, 'package.json');
  if (isFile(pkgJsonPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8')) as { name?: string };
      if (typeof parsed.name === 'string' && parsed.name.trim().length > 0) {
        return parsed.name.trim();
      }
    } catch {
      // ignore
    }
  }
  return path.basename(absDir);
}

function detectPlatform(
  absDir: string,
  frameworkNames: ReadonlySet<string>,
  hasSwiftSources: boolean,
  hasXcodeProj: boolean,
): AppPlatformKind {
  const pkgJsonPath = path.join(absDir, 'package.json');
  let hasRn = false;
  let hasExpo = false;

  if (isFile(pkgJsonPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8')) as {
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
      };
      const allDeps = { ...(parsed.dependencies ?? {}), ...(parsed.devDependencies ?? {}) };
      hasExpo = 'expo' in allDeps || 'expo-router' in allDeps;
      hasRn = 'react-native' in allDeps || hasExpo;
    } catch {
      // ignore
    }
  }

  if (hasExpo) return 'expo';
  if (hasRn) return 'react-native';
  if (hasSwiftSources || hasXcodeProj) {
    const hasSwiftUI = frameworkNames.has('SwiftUI');
    const hasUIKit = frameworkNames.has('UIKit');
    if (hasSwiftUI && hasUIKit) return 'hybrid';
    if (hasSwiftUI) return 'swiftui';
    if (hasUIKit) return 'uikit';
    return 'swiftui';
  }
  return 'unknown';
}

/**
 * Scans any RN, Expo, or SwiftUI/UIKit app directory and returns a structured
 * compatibility report classifying every autolinked native package and imported
 * Apple framework as `sdk-native`, `compiled-native`, or `missing`.
 */
export function scanAppCompatibility(
  appDir: string,
  options: ScanAppCompatibilityOptions = {},
): AppCompatibilityReport {
  const absDir = path.resolve(appDir);
  if (!isDirectory(absDir)) {
    throw new Error(`scanAppCompatibility: directory not found: ${absDir}`);
  }

  const appName = detectAppName(absDir);

  // 1. Discover autolinked RN/Expo native packages
  const autolinkReport = discoverAutolinkedNativePackages(absDir, {
    extraNodeModulesDirs: options.extraNodeModulesDirs,
  });
  const nativePackages = autolinkReport.packages.map(mapPackageToCompatEntry);

  // 2. Discover local SwiftPM targets (compilable from source) & scan Swift/ObjC imports
  const { swiftFiles, objcFiles, packageSwiftFiles, hasXcodeProj } =
    collectNativeSourceFiles(absDir);

  const localSwiftTargets = new Set<string>();
  for (const pkgSwift of packageSwiftFiles) {
    try {
      const parsed = parseSwiftPackageSources(pkgSwift, path.dirname(pkgSwift));
      for (const t of parsed.targets) {
        localSwiftTargets.add(t);
      }
    } catch {
      // ignore
    }
  }

  const frameworkImporters = new Map<string, Set<string>>();

  for (const file of swiftFiles) {
    let content = '';
    try {
      content = fs.readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    const rel = toPosix(path.relative(absDir, file));
    for (const mod of extractSwiftImports(content)) {
      let set = frameworkImporters.get(mod);
      if (!set) {
        set = new Set();
        frameworkImporters.set(mod, set);
      }
      set.add(rel);
    }
  }

  for (const file of objcFiles) {
    let content = '';
    try {
      content = fs.readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    const rel = toPosix(path.relative(absDir, file));
    for (const mod of extractObjCFrameworkImports(content)) {
      let set = frameworkImporters.get(mod);
      if (!set) {
        set = new Set();
        frameworkImporters.set(mod, set);
      }
      set.add(rel);
    }
  }

  // Classify each discovered framework
  const appleFrameworks: CompatFrameworkEntry[] = [];
  for (const name of Array.from(frameworkImporters.keys()).sort()) {
    const importedBy = Array.from(frameworkImporters.get(name)!).sort();
    let status: CompatStatus;
    let reason: string;

    if (OPENPEACH_SDK_FRAMEWORKS.has(name)) {
      status = 'sdk-native';
      reason = 'Covered by OpenPeachSDK';
    } else if (localSwiftTargets.has(name)) {
      status = 'compiled-native';
      reason = 'Local SwiftPM target compilable via native-package-builder';
    } else {
      status = 'missing';
      reason = 'Apple framework not yet implemented in OpenPeachSDK';
    }

    appleFrameworks.push({ name, status, importedBy, reason });
  }

  const allFrameworkNames = new Set(appleFrameworks.map((f) => f.name));
  const platform = detectPlatform(absDir, allFrameworkNames, swiftFiles.length > 0, hasXcodeProj);

  const allEntries: Array<{ status: CompatStatus }> = [...nativePackages, ...appleFrameworks];
  const sdkNative = allEntries.filter((e) => e.status === 'sdk-native').length;
  const compiledNative = allEntries.filter((e) => e.status === 'compiled-native').length;
  const missingPackages = nativePackages.filter((p) => p.status === 'missing').map((p) => p.name);
  const missingFrameworks = appleFrameworks.filter((f) => f.status === 'missing').map((f) => f.name);
  const missing = missingPackages.length + missingFrameworks.length;

  return {
    schemaVersion: 1,
    appDir: absDir,
    appName,
    platform,
    generatedAt: options.generatedAt ?? new Date().toISOString(),
    frameworkPipelineReady: missing === 0,
    nativePackages,
    appleFrameworks,
    summary: {
      totalDependencies: allEntries.length,
      sdkNative,
      compiledNative,
      missing,
      missingPackages,
      missingFrameworks,
    },
  };
}

/** Serializes an `AppCompatibilityReport` as pretty-printed JSON. */
export function formatCompatibilityReportJson(report: AppCompatibilityReport): string {
  return JSON.stringify(report, null, 2);
}
