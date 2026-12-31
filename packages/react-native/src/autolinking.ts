/**
 * @openpeach/react-native — Phase 4 Native Package Autolinking Discovery
 *
 * Scans a React Native / Expo project's `node_modules` (and any overlay
 * `extraNodeModulesDirs`) for native packages declaring `.podspec`,
 * `expo-module.config.json`, `Package.swift`, or `react-native.config.js`,
 * delegating per-package source discovery to `@openpeach/core`'s
 * `discoverNativePackageSources`.
 */

import fs from 'node:fs';
import path from 'node:path';
import {
  buildAutolinkedNativeReactor,
  discoverNativePackageSources,
  type AutolinkedNativePackageInput,
  type BuildAutolinkedReactorOptions,
  type BuildAutolinkedReactorResult,
  type CompiledAutolinkedPackage,
  type DiscoveredNativePackageSources,
  type NativePackageDiagnostic,
  type SkippedAutolinkedPackage,
} from '../../core/src/native-package-builder.ts';

export type {
  AutolinkedNativePackageInput,
  BuildAutolinkedReactorOptions,
  BuildAutolinkedReactorResult,
  CompiledAutolinkedPackage,
  NativePackageDiagnostic,
  SkippedAutolinkedPackage,
};

/**
 * Core upstream React Native / Expo native packages targeted by OpenPeach
 * autolinking compilation & linking to wasm32.
 */
export const CORE_AUTOLINKED_NATIVE_PACKAGES: readonly string[] = [
  'react-native-safe-area-context',
  'react-native-screens',
  'react-native-gesture-handler',
  'react-native-svg',
  'react-native-reanimated',
  'expo-modules-core',
  'expo-image',
  'expo-font',
  'expo-haptics',
  'expo-secure-store',
  '@react-native-async-storage/async-storage',
  'react-native-mmkv',
] as const;

export type NativePackageConfigKind =
  | 'podspec'
  | 'expo-module'
  | 'swift-package'
  | 'rn-config'
  | 'nitro-module';

export interface DiscoveredAutolinkedPackage {
  readonly name: string;
  readonly version: string | null;
  readonly packageDir: string;
  readonly kinds: NativePackageConfigKind[];
  readonly hasRnConfig: boolean;
  readonly sourceCount: number;
  readonly unsupportedBinaries: string[];
  readonly diagnostics: NativePackageDiagnostic[];
  readonly discovered: DiscoveredNativePackageSources;
}

export interface NativeAutolinkingResult {
  readonly projectDir: string;
  readonly scannedNodeModulesDirs: string[];
  readonly packages: DiscoveredAutolinkedPackage[];
  readonly totalNativeSources: number;
  readonly diagnostics: NativePackageDiagnostic[];
}

export interface DiscoverNativePackagesOptions {
  /** Root directory of the React Native / Expo app. */
  projectDir: string;
  /** Optional external overlay directories containing `node_modules` (or direct package dirs). */
  extraNodeModulesDirs?: string[];
  /** Maximum parent directories to walk upward looking for hoisted `node_modules`. Defaults to 1. */
  maxParentLevels?: number;
}

function collectNodeModulesDirs(options: DiscoverNativePackagesOptions): string[] {
  const dirs: string[] = [];
  const seen = new Set<string>();
  const addIfDir = (candidate: string) => {
    const abs = path.resolve(candidate);
    if (seen.has(abs)) return;
    if (fs.existsSync(abs) && fs.statSync(abs).isDirectory()) {
      seen.add(abs);
      dirs.push(abs);
    }
  };

  const projectRoot = path.resolve(options.projectDir);
  addIfDir(path.join(projectRoot, 'node_modules'));

  for (const extra of options.extraNodeModulesDirs ?? []) {
    const absExtra = path.resolve(extra);
    addIfDir(path.join(absExtra, 'node_modules'));
    if (path.basename(absExtra) === 'node_modules') {
      addIfDir(absExtra);
    }
  }

  const maxParents = options.maxParentLevels ?? 1;
  let cur = projectRoot;
  for (let i = 0; i < maxParents; i++) {
    const parent = path.dirname(cur);
    if (parent === cur) break;
    addIfDir(path.join(parent, 'node_modules'));
    cur = parent;
  }

  return dirs;
}

function readPackageVersion(pkgDir: string): string | null {
  const pkgJsonPath = path.join(pkgDir, 'package.json');
  if (!fs.existsSync(pkgJsonPath)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8')) as { version?: unknown };
    return typeof parsed.version === 'string' ? parsed.version : null;
  } catch {
    return null;
  }
}

function detectNativePackageKinds(pkgDir: string): {
  kinds: NativePackageConfigKind[];
  hasRnConfig: boolean;
} {
  let entries: string[];
  try {
    entries = fs.readdirSync(pkgDir);
  } catch {
    return { kinds: [], hasRnConfig: false };
  }

  const kinds: NativePackageConfigKind[] = [];
  if (entries.some((f) => f.endsWith('.podspec'))) {
    kinds.push('podspec');
  }
  if (entries.includes('expo-module.config.json')) {
    kinds.push('expo-module');
  }
  if (entries.includes('Package.swift')) {
    kinds.push('swift-package');
  }
  const hasRnConfig =
    entries.includes('react-native.config.js') ||
    entries.includes('react-native.config.cjs') ||
    entries.includes('react-native.config.ts');
  if (hasRnConfig) {
    kinds.push('rn-config');
  }
  if (
    entries.includes('nitrogen.json') ||
    fs.existsSync(path.join(pkgDir, 'nitrogen', 'generated'))
  ) {
    kinds.push('nitro-module');
  }
  return { kinds, hasRnConfig };
}

function enumeratePackageDirs(nodeModulesDir: string): Array<{ name: string; dir: string }> {
  const results: Array<{ name: string; dir: string }> = [];
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(nodeModulesDir, { withFileTypes: true });
  } catch {
    return results;
  }

  for (const ent of entries) {
    if (ent.name.startsWith('.')) continue;
    const full = path.join(nodeModulesDir, ent.name);
    let isDir = ent.isDirectory();
    if (!isDir && ent.isSymbolicLink()) {
      try {
        isDir = fs.statSync(full).isDirectory();
      } catch {
        isDir = false;
      }
    }
    if (!isDir) continue;

    if (ent.name.startsWith('@')) {
      let scopedEntries: fs.Dirent[];
      try {
        scopedEntries = fs.readdirSync(full, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const scoped of scopedEntries) {
        if (scoped.name.startsWith('.')) continue;
        const scopedFull = path.join(full, scoped.name);
        let scopedIsDir = scoped.isDirectory();
        if (!scopedIsDir && scoped.isSymbolicLink()) {
          try {
            scopedIsDir = fs.statSync(scopedFull).isDirectory();
          } catch {
            scopedIsDir = false;
          }
        }
        if (scopedIsDir) {
          results.push({ name: `${ent.name}/${scoped.name}`, dir: scopedFull });
        }
      }
    } else {
      results.push({ name: ent.name, dir: full });
    }
  }
  return results;
}

/**
 * Discovers all autolinkable native packages in a React Native / Expo project's
 * `node_modules` and returns their parsed native sources (`.podspec`,
 * `expo-module.config.json`, `Package.swift`, `react-native.config.js`).
 */
export function discoverNativePackages(
  input: string | DiscoverNativePackagesOptions,
): NativeAutolinkingResult {
  const options: DiscoverNativePackagesOptions =
    typeof input === 'string' ? { projectDir: input } : input;
  const projectDir = path.resolve(options.projectDir);
  const scannedNodeModulesDirs = collectNodeModulesDirs(options);
  const seenPackages = new Set<string>();
  const packages: DiscoveredAutolinkedPackage[] = [];
  const diagnostics: NativePackageDiagnostic[] = [];
  let totalNativeSources = 0;

  for (const nmDir of scannedNodeModulesDirs) {
    for (const candidate of enumeratePackageDirs(nmDir)) {
      if (seenPackages.has(candidate.name)) continue;
      const { kinds, hasRnConfig } = detectNativePackageKinds(candidate.dir);
      if (kinds.length === 0) continue;

      seenPackages.add(candidate.name);
      const discovered = discoverNativePackageSources(candidate.dir);
      const sourceCount = discovered.allSourceFiles.length;
      totalNativeSources += sourceCount;
      if (discovered.diagnostics.length > 0) {
        diagnostics.push(...discovered.diagnostics);
      }

      packages.push({
        name: candidate.name,
        version: readPackageVersion(candidate.dir),
        packageDir: candidate.dir,
        kinds,
        hasRnConfig,
        sourceCount,
        unsupportedBinaries: discovered.unsupportedBinaries,
        diagnostics: discovered.diagnostics,
        discovered,
      });
    }
  }

  packages.sort((a, b) => a.name.localeCompare(b.name));

  return {
    projectDir,
    scannedNodeModulesDirs,
    packages,
    totalNativeSources,
    diagnostics,
  };
}

export interface AutolinkAndBuildOptions
  extends Omit<BuildAutolinkedReactorOptions, 'packages'> {
  /** Optional package-name filter (if provided, only matching discovered packages are compiled). */
  packageFilter?: (pkg: DiscoveredAutolinkedPackage) => boolean;
  /** Optional map of package name -> wasm exported function symbols to retain during linking. */
  exportedFunctionsByPackage?: Readonly<Record<string, readonly string[]>>;
  /** Optional additional native package inputs (e.g., local ExpoModulesCore Swift modules). */
  additionalPackages?: readonly AutolinkedNativePackageInput[];
}

export interface AutolinkedNativeBuildResult {
  readonly autolinking: NativeAutolinkingResult;
  readonly reactor: BuildAutolinkedReactorResult;
  readonly compiledPackages: CompiledAutolinkedPackage[];
  readonly skippedPackages: SkippedAutolinkedPackage[];
  readonly diagnostics: NativePackageDiagnostic[];
  readonly wasmPath: string | null;
  readonly wasmBytes: Uint8Array | null;
  /** True when every compiled package and the linked reactor were served from content-hashed cache. */
  readonly cacheHit: boolean;
}

/**
 * Discovers autolinked native packages (`react-native-safe-area-context`,
 * `react-native-screens`, `react-native-gesture-handler`, `react-native-svg`,
 * `react-native-reanimated`, `ExpoModulesCore` Swift modules, etc.) and hands
 * them to `@openpeach/core`'s `buildAutolinkedNativeReactor` to compile to
 * wasm32 `.o`/`.a` artifacts and link into the app reactor with content-hashed
 * caching.
 */
export function autolinkAndBuildNativePackages(
  input: string | DiscoverNativePackagesOptions | NativeAutolinkingResult,
  options: AutolinkAndBuildOptions = {},
): AutolinkedNativeBuildResult {
  const autolinking: NativeAutolinkingResult =
    typeof input === 'object' && 'packages' in input && 'scannedNodeModulesDirs' in input
      ? input
      : discoverNativePackages(input);

  const selected = options.packageFilter
    ? autolinking.packages.filter(options.packageFilter)
    : autolinking.packages;

  const packageInputs: AutolinkedNativePackageInput[] = selected.map((pkg) => ({
    name: pkg.name,
    packageDir: pkg.packageDir,
    discovered: pkg.discovered,
    exportedFunctions: options.exportedFunctionsByPackage?.[pkg.name],
  }));

  if (options.additionalPackages && options.additionalPackages.length > 0) {
    packageInputs.push(...options.additionalPackages);
  }

  const reactor = buildAutolinkedNativeReactor({
    packages: packageInputs,
    workspaceRoot: options.workspaceRoot,
    sharedCacheDir: options.sharedCacheDir,
    outputWasmPath: options.outputWasmPath,
    rnVersion: options.rnVersion,
    toolchain: options.toolchain,
    includeRuntimeHost: options.includeRuntimeHost,
    includeUpstreamYoga: options.includeUpstreamYoga,
    exportedFunctions: options.exportedFunctions,
    continueOnError: options.continueOnError,
    forceRebuild: options.forceRebuild,
  });

  const allPackagesCacheHit =
    reactor.compiledPackages.length > 0
      ? reactor.compiledPackages.every((p) => p.cacheHit)
      : true;

  return {
    autolinking,
    reactor,
    compiledPackages: reactor.compiledPackages,
    skippedPackages: reactor.skippedPackages,
    diagnostics: reactor.diagnostics,
    wasmPath: reactor.wasmPath,
    wasmBytes: reactor.wasmBytes,
    cacheHit: reactor.reactorCacheHit && allPackagesCacheHit,
  };
}
