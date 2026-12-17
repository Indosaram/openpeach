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
  discoverNativePackageSources,
  type DiscoveredNativePackageSources,
} from '../../core/src/native-package-builder.ts';

export type NativePackageConfigKind =
  | 'podspec'
  | 'expo-module'
  | 'swift-package'
  | 'rn-config';

export interface DiscoveredAutolinkedPackage {
  readonly name: string;
  readonly version: string | null;
  readonly packageDir: string;
  readonly kinds: NativePackageConfigKind[];
  readonly hasRnConfig: boolean;
  readonly sourceCount: number;
  readonly discovered: DiscoveredNativePackageSources;
}

export interface NativeAutolinkingResult {
  readonly projectDir: string;
  readonly scannedNodeModulesDirs: string[];
  readonly packages: DiscoveredAutolinkedPackage[];
  readonly totalNativeSources: number;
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

      packages.push({
        name: candidate.name,
        version: readPackageVersion(candidate.dir),
        packageDir: candidate.dir,
        kinds,
        hasRnConfig,
        sourceCount,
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
  };
}
