import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const DEFAULT_WASM_SWIFT_SDK = 'swift-6.4.3-RELEASE_wasm';
export const DEFAULT_WASM_TARGET_TRIPLE = 'wasm32-unknown-wasip1';

export interface SwiftPmSdksDirsOptions {
  homeDir?: string;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
}

export interface ResolveWasiSysrootOptions extends SwiftPmSdksDirsOptions {
  swiftSdk?: string;
  targetTriple?: string;
  overrideSysroot?: string;
}

export interface WasiSysrootResolution {
  sysroot: string;
  source: 'override' | 'env' | 'swiftpm';
  searchedPaths: string[];
}

export class WasiSysrootNotFoundError extends Error {
  readonly swiftSdk: string;
  readonly targetTriple: string;
  readonly searchedPaths: readonly string[];

  constructor(swiftSdk: string, targetTriple: string, searchedPaths: readonly string[]) {
    const formattedPaths = searchedPaths.map((p) => `  - ${p}`).join('\n');
    super(
      `WASI sysroot (WASI.sdk) not found for Swift SDK "${swiftSdk}" (${targetTriple}).\n` +
        `Searched paths:\n${formattedPaths}\n` +
        `Install the SwiftWasm SDK with \`swift sdk install\` or set OPENPEACH_WASI_SYSROOT.`,
    );
    this.name = 'WasiSysrootNotFoundError';
    this.swiftSdk = swiftSdk;
    this.targetTriple = targetTriple;
    this.searchedPaths = [...searchedPaths];
  }
}

function resolveHomeDir(options?: SwiftPmSdksDirsOptions): string {
  const explicit = options?.homeDir?.trim();
  if (explicit) return explicit;
  const env = options?.env ?? process.env;
  const envHome = env.HOME?.trim() || env.USERPROFILE?.trim();
  if (envHome) return envHome;
  return os.homedir();
}

function isExistingDirectory(dirPath: string): boolean {
  try {
    return fs.statSync(dirPath).isDirectory();
  } catch {
    return false;
  }
}

function pushUnique(list: string[], candidate: string): void {
  const normalized = path.resolve(candidate);
  if (!list.includes(normalized)) {
    list.push(normalized);
  }
}

/**
 * Returns the candidate SwiftPM `swift-sdks` directories in priority order,
 * matching SwiftPM's `Sources/Basics/FileSystem/FileSystem+Extensions.swift`:
 *
 * - macOS idiomatic directory (`idiomaticSwiftPMDirectory`):
 *   `~/Library/org.swift.swiftpm/swift-sdks`
 * - XDG override (`dotSwiftPM` when `XDG_CONFIG_HOME` is set):
 *   `$XDG_CONFIG_HOME/swiftpm/swift-sdks`
 * - Default dotSwiftPM directory (`dotSwiftPM` fallback / macOS symlink):
 *   `~/.swiftpm/swift-sdks`
 */
export function getSwiftPmSdksDirs(options?: SwiftPmSdksDirsOptions): string[] {
  const env = options?.env ?? process.env;
  const platform = options?.platform ?? process.platform;
  const home = resolveHomeDir(options);
  const xdgConfigHome = env.XDG_CONFIG_HOME?.trim();
  const localAppData = env.LOCALAPPDATA?.trim();
  const appData = env.APPDATA?.trim();

  const macOsIdiomatic = path.join(home, 'Library', 'org.swift.swiftpm', 'swift-sdks');
  const dotSwiftPm = path.join(home, '.swiftpm', 'swift-sdks');
  const xdgSwiftPm = xdgConfigHome ? path.join(xdgConfigHome, 'swiftpm', 'swift-sdks') : null;
  const winLocalSwiftPm = localAppData
    ? path.join(localAppData, 'org.swift.swiftpm', 'swift-sdks')
    : path.join(home, 'AppData', 'Local', 'org.swift.swiftpm', 'swift-sdks');
  const winRoamingSwiftPm = appData
    ? path.join(appData, 'org.swift.swiftpm', 'swift-sdks')
    : path.join(home, 'AppData', 'Roaming', 'org.swift.swiftpm', 'swift-sdks');

  const dirs: string[] = [];
  if (platform === 'darwin') {
    pushUnique(dirs, macOsIdiomatic);
    if (xdgSwiftPm) pushUnique(dirs, xdgSwiftPm);
    pushUnique(dirs, dotSwiftPm);
  } else if (platform === 'win32') {
    pushUnique(dirs, winLocalSwiftPm);
    pushUnique(dirs, winRoamingSwiftPm);
    if (xdgSwiftPm) pushUnique(dirs, xdgSwiftPm);
    pushUnique(dirs, dotSwiftPm);
  } else {
    if (xdgSwiftPm) pushUnique(dirs, xdgSwiftPm);
    pushUnique(dirs, dotSwiftPm);
    pushUnique(dirs, macOsIdiomatic);
  }

  return dirs;
}

function collectBundleSdkRootCandidates(
  swiftSdksDir: string,
  swiftSdk: string,
  targetTriple: string,
): string[] {
  const candidates: string[] = [];
  const bundleDirs: string[] = [];

  const exactBundle = path.join(swiftSdksDir, `${swiftSdk}.artifactbundle`);
  if (isExistingDirectory(exactBundle)) {
    pushUnique(bundleDirs, exactBundle);
  }

  try {
    for (const entry of fs.readdirSync(swiftSdksDir)) {
      if (!entry.endsWith('.artifactbundle')) continue;
      const full = path.join(swiftSdksDir, entry);
      if (isExistingDirectory(full)) {
        pushUnique(bundleDirs, full);
      }
    }
  } catch {
    // Ignore unreadable swift-sdks directory
  }

  for (const bundleDir of bundleDirs) {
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
        // Fall back to default swift-sdk.json path
      }
    }

    if (!fs.existsSync(swiftSdkJson)) continue;
    try {
      const spec = JSON.parse(fs.readFileSync(swiftSdkJson, 'utf8')) as {
        targetTriples?: Record<string, { sdkRootPath?: string }>;
      };
      const sdkRootRel = spec.targetTriples?.[targetTriple]?.sdkRootPath;
      if (sdkRootRel) {
        pushUnique(candidates, path.resolve(path.dirname(swiftSdkJson), sdkRootRel));
      }
    } catch {
      // Ignore malformed swift-sdk.json
    }
  }

  return candidates;
}

/**
 * Resolves the on-disk WASI sysroot (`WASI.sdk`) directory by checking:
 * 1. Explicit `overrideSysroot` option (if provided, must exist)
 * 2. `OPENPEACH_WASI_SYSROOT` environment variable
 * 3. All SwiftPM `swift-sdks` locations (`~/Library/org.swift.swiftpm/swift-sdks`,
 *    `$XDG_CONFIG_HOME/swiftpm/swift-sdks`, `~/.swiftpm/swift-sdks`)
 *
 * Throws `WasiSysrootNotFoundError` listing every searched path if no existing
 * `WASI.sdk` directory is found.
 */
export function resolveWasiSysroot(options?: ResolveWasiSysrootOptions): WasiSysrootResolution {
  const env = options?.env ?? process.env;
  const swiftSdk = options?.swiftSdk ?? DEFAULT_WASM_SWIFT_SDK;
  const targetTriple = options?.targetTriple ?? DEFAULT_WASM_TARGET_TRIPLE;
  const searchedPaths: string[] = [];

  const explicitOverride = options?.overrideSysroot?.trim();
  if (explicitOverride) {
    const resolvedOverride = path.resolve(explicitOverride);
    pushUnique(searchedPaths, resolvedOverride);
    if (isExistingDirectory(resolvedOverride)) {
      return {
        sysroot: resolvedOverride,
        source: 'override',
        searchedPaths,
      };
    }
    throw new WasiSysrootNotFoundError(swiftSdk, targetTriple, searchedPaths);
  }

  const envSysroot = env.OPENPEACH_WASI_SYSROOT?.trim();
  if (envSysroot) {
    const resolvedEnv = path.resolve(envSysroot);
    pushUnique(searchedPaths, resolvedEnv);
    if (isExistingDirectory(resolvedEnv)) {
      return {
        sysroot: resolvedEnv,
        source: 'env',
        searchedPaths,
      };
    }
  }

  const sdksDirs = getSwiftPmSdksDirs(options);
  for (const swiftSdksDir of sdksDirs) {
    const canonicalSysroot = path.resolve(
      swiftSdksDir,
      `${swiftSdk}.artifactbundle`,
      swiftSdk,
      targetTriple,
      'WASI.sdk',
    );
    pushUnique(searchedPaths, canonicalSysroot);
    if (isExistingDirectory(canonicalSysroot)) {
      return {
        sysroot: canonicalSysroot,
        source: 'swiftpm',
        searchedPaths,
      };
    }

    if (isExistingDirectory(swiftSdksDir)) {
      for (const bundleSysroot of collectBundleSdkRootCandidates(
        swiftSdksDir,
        swiftSdk,
        targetTriple,
      )) {
        pushUnique(searchedPaths, bundleSysroot);
        if (isExistingDirectory(bundleSysroot)) {
          return {
            sysroot: bundleSysroot,
            source: 'swiftpm',
            searchedPaths,
          };
        }
      }
    }
  }

  throw new WasiSysrootNotFoundError(swiftSdk, targetTriple, searchedPaths);
}
