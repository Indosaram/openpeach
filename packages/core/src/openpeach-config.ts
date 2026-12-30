/**
 * OpenPeach Core — Project Configuration Loader & Resolver (`openpeach.config.*`)
 *
 * Supports `openpeach.config.{ts,js,mjs,cjs}` with automatic fallback to
 * `peach.config.{ts,js,mjs,cjs}` (strict top-level key validation, path confinement,
 * stub package & library manifest discovery with semver checks, longest-key-first
 * module override matching, network host/port remapping, URL config serialization,
 * and app-kind applicability warnings).
 */

import fs from 'node:fs';
import path from 'node:path';
import {
  validateDeviceSettingsPatch,
  type DeviceSettings,
} from './device-settings.ts';

function encodeFileUrlPath(posixPath: string): string {
  return posixPath
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/');
}

function toFileUrlHref(absPath: string): string {
  // Strip Windows extended-length prefixes (\\?\UNC\server\share -> \\server\share, \\?\C:\... -> C:\...)
  const cleaned = absPath
    .replace(/^\\\\\?\\UNC\\/i, '\\\\')
    .replace(/^\\\\\?\\/, '');
  const normalized = cleaned.replace(/\\/g, '/');
  // Windows UNC path: //server/share/path -> file://server/share/path
  if (normalized.startsWith('//') && !normalized.startsWith('///')) {
    const rest = normalized.slice(2);
    const slashIdx = rest.indexOf('/');
    const host = slashIdx >= 0 ? rest.slice(0, slashIdx) : rest;
    const pathPart = slashIdx >= 0 ? rest.slice(slashIdx) : '/';
    return `file://${host}${encodeFileUrlPath(pathPart)}`;
  }
  const prefixed = normalized.startsWith('/') ? normalized : `/${normalized}`;
  // Preserve Windows drive colon (e.g. /C:/...) without percent-encoding ':'
  const encoded = prefixed
    .split('/')
    .map((seg, idx) => (idx === 1 && /^[A-Za-z]:$/.test(seg) ? seg : encodeURIComponent(seg)))
    .join('/');
  return `file://${encoded}`;
}

// ============================================================================
// Types & Constants
// ============================================================================

export type ModuleOverrideEntry =
  | 'noop'
  | false
  | { file: string }
  | { inline: Record<string, unknown> };

export interface PackageStubObject {
  source?: string;
  modules?: Record<string, 'noop' | string>;
  views?: Record<string, 'noop' | string>;
}

export type PackageStubEntry = 'noop' | PackageStubObject;

export interface OpenPeachOpenConfig {
  scheme?: string;
  target?: string;
  configuration?: string;
  variant?: string;
  activity?: string;
}

export interface OpenPeachNetworkConfig {
  remap?: Record<string, string>;
}

export interface OpenPeachVersionsConfig {
  runtime?: string;
  compiler?: string;
  kotlinSdk?: string;
  swiftSdk?: string;
}

export interface OpenPeachConfig {
  modules?: Record<string, ModuleOverrideEntry>;
  packages?: Record<string, PackageStubEntry>;
  open?: OpenPeachOpenConfig;
  env?: Record<string, string>;
  profiles?: Record<string, Partial<DeviceSettings>>;
  network?: OpenPeachNetworkConfig;
  versions?: OpenPeachVersionsConfig;
}

/** Alias matching Peach's config type name for seamless drop-in compatibility. */
export type PeachConfig = OpenPeachConfig;

export const ALLOWED_OPENPEACH_CONFIG_KEYS = [
  'modules',
  'packages',
  'open',
  'env',
  'profiles',
  'network',
  'versions',
] as const;

export type OpenPeachConfigKey = (typeof ALLOWED_OPENPEACH_CONFIG_KEYS)[number];

const ALLOWED_TOP_LEVEL_KEY_SET: ReadonlySet<string> = new Set(ALLOWED_OPENPEACH_CONFIG_KEYS);

const CLI_ONLY_CONFIG_KEYS: ReadonlySet<string> = new Set(['versions', 'profiles', 'open']);

export const OPENPEACH_CONFIG_FILENAMES = [
  'openpeach.config.ts',
  'openpeach.config.js',
  'openpeach.config.mjs',
  'openpeach.config.cjs',
  'peach.config.ts',
  'peach.config.js',
  'peach.config.mjs',
  'peach.config.cjs',
] as const;

export const CONFIG_URL_PARAM_KEY = 'openpeach_config';

export class OpenPeachConfigError extends Error {
  readonly configPath: string | null;

  constructor(message: string, configPath: string | null = null) {
    super(message);
    this.name = 'OpenPeachConfigError';
    this.configPath = configPath;
  }
}

export interface DiscoveredPackageStubSource {
  sourceKind: 'stub-package' | 'library-manifest';
  packageName: string;
  providerName: string;
  providerDir: string;
  versionsRange?: string;
  entry: PackageStubEntry;
}

export interface OpenPeachConfigWarning {
  code:
    | 'OPENPEACH_CONFIG_INAPPLICABLE_SECTION'
    | 'OPENPEACH_CONFIG_STUB_VERSION_MISMATCH'
    | 'OPENPEACH_CONFIG_LEGACY_FILENAME';
  key: string;
  message: string;
}

export interface LoadedOpenPeachConfig {
  config: OpenPeachConfig;
  configPath: string | null;
  configDir: string;
  projectDir: string;
  isLegacyPeachConfig: boolean;
  stubPackages: Record<string, DiscoveredPackageStubSource[]>;
  libraryManifests: Record<string, DiscoveredPackageStubSource>;
  warnings: OpenPeachConfigWarning[];
}

export interface ResolvedModuleOverride {
  matchedKey: string;
  entry: ModuleOverrideEntry;
  kind: 'noop' | 'disabled' | 'file' | 'inline';
  filePath?: string;
  inlineExports?: Record<string, unknown>;
}

export interface ResolvedPackageNativeStub {
  packageName: string;
  kind: 'module' | 'view';
  nativeName: string;
  stubKind: 'noop' | 'file' | 'source';
  filePath?: string;
  sourcePath?: string;
  precedenceSource: 'app-config' | 'stub-package' | 'library-manifest';
  providerName?: string;
}

export type OpenPeachAppKind = 'rn' | 'one' | 'swift' | 'android';

// ============================================================================
// Semver Range Evaluator (Zero external dependencies)
// ============================================================================

interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
  prerelease: string[];
}

function parseSemver(raw: string): ParsedSemver | null {
  const cleaned = raw.trim().replace(/^v/i, '');
  const match = /^(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(
    cleaned
  );
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: match[2] !== undefined ? Number(match[2]) : 0,
    patch: match[3] !== undefined ? Number(match[3]) : 0,
    prerelease: match[4] ? match[4].split('.') : [],
  };
}

function compareSemver(a: ParsedSemver, b: ParsedSemver): number {
  if (a.major !== b.major) return a.major - b.major;
  if (a.minor !== b.minor) return a.minor - b.minor;
  if (a.patch !== b.patch) return a.patch - b.patch;
  if (a.prerelease.length === 0 && b.prerelease.length === 0) return 0;
  if (a.prerelease.length === 0) return 1;
  if (b.prerelease.length === 0) return -1;
  const len = Math.max(a.prerelease.length, b.prerelease.length);
  for (let i = 0; i < len; i++) {
    const pa = a.prerelease[i];
    const pb = b.prerelease[i];
    if (pa === undefined) return -1;
    if (pb === undefined) return 1;
    const na = /^\d+$/.test(pa) ? Number(pa) : null;
    const nb = /^\d+$/.test(pb) ? Number(pb) : null;
    if (na !== null && nb !== null) {
      if (na !== nb) return na - nb;
    } else if (na !== null) {
      return -1;
    } else if (nb !== null) {
      return 1;
    } else if (pa !== pb) {
      return pa < pb ? -1 : 1;
    }
  }
  return 0;
}

function parsePartialVersion(raw: string): {
  major: number | null;
  minor: number | null;
  patch: number | null;
  prerelease: string[];
} | null {
  const cleaned = raw.trim().replace(/^v/i, '');
  if (cleaned === '*' || cleaned === 'x' || cleaned === 'X' || cleaned === '') {
    return { major: null, minor: null, patch: null, prerelease: [] };
  }
  const match =
    /^(\d+|x|X|\*)(?:\.(\d+|x|X|\*))?(?:\.(\d+|x|X|\*))?(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(
      cleaned
    );
  if (!match) return null;
  const parsePart = (part: string | undefined): number | null => {
    if (part === undefined || part === '*' || part === 'x' || part === 'X') return null;
    return Number(part);
  };
  return {
    major: parsePart(match[1]),
    minor: parsePart(match[2]),
    patch: parsePart(match[3]),
    prerelease: match[4] ? match[4].split('.') : [],
  };
}

function matchesSingleComparator(ver: ParsedSemver, token: string): boolean {
  const trimmed = token.trim();
  if (!trimmed || trimmed === '*' || trimmed === 'x' || trimmed === 'X') return true;

  const opMatch = /^(>=|<=|>|<|=|\^|~)?\s*(.+)$/.exec(trimmed);
  if (!opMatch) return false;
  const op = opMatch[1] ?? '=';
  const partial = parsePartialVersion(opMatch[2]!);
  if (!partial) return false;

  if (partial.major === null) return true;

  const lower: ParsedSemver = {
    major: partial.major,
    minor: partial.minor ?? 0,
    patch: partial.patch ?? 0,
    prerelease: partial.prerelease,
  };

  switch (op) {
    case '>=':
      return compareSemver(ver, lower) >= 0;
    case '>': {
      if (partial.minor === null) {
        return ver.major > partial.major;
      }
      if (partial.patch === null) {
        return (
          ver.major > partial.major ||
          (ver.major === partial.major && ver.minor > partial.minor)
        );
      }
      return compareSemver(ver, lower) > 0;
    }
    case '<=': {
      if (partial.minor === null) {
        return ver.major <= partial.major;
      }
      if (partial.patch === null) {
        return (
          ver.major < partial.major ||
          (ver.major === partial.major && ver.minor <= partial.minor)
        );
      }
      return compareSemver(ver, lower) <= 0;
    }
    case '<':
      return compareSemver(ver, lower) < 0;
    case '~': {
      const upper: ParsedSemver =
        partial.minor === null
          ? { major: partial.major + 1, minor: 0, patch: 0, prerelease: [] }
          : { major: partial.major, minor: partial.minor + 1, patch: 0, prerelease: [] };
      return compareSemver(ver, lower) >= 0 && compareSemver(ver, upper) < 0;
    }
    case '^': {
      let upper: ParsedSemver;
      if (partial.major > 0) {
        upper = { major: partial.major + 1, minor: 0, patch: 0, prerelease: [] };
      } else if ((partial.minor ?? 0) > 0) {
        upper = { major: 0, minor: (partial.minor ?? 0) + 1, patch: 0, prerelease: [] };
      } else if (partial.minor === null) {
        upper = { major: 1, minor: 0, patch: 0, prerelease: [] };
      } else if (partial.patch === null) {
        upper = { major: 0, minor: 1, patch: 0, prerelease: [] };
      } else {
        upper = { major: 0, minor: 0, patch: partial.patch + 1, prerelease: [] };
      }
      return compareSemver(ver, lower) >= 0 && compareSemver(ver, upper) < 0;
    }
    case '=':
    default: {
      if (partial.minor === null) {
        return ver.major === partial.major;
      }
      if (partial.patch === null) {
        return ver.major === partial.major && ver.minor === partial.minor;
      }
      return compareSemver(ver, lower) === 0;
    }
  }
}

function comparatorAllowsPrerelease(ver: ParsedSemver, token: string): boolean {
  const trimmed = token.trim();
  if (!trimmed || trimmed === '*' || trimmed === 'x' || trimmed === 'X') return false;
  const opMatch = /^(>=|<=|>|<|=|\^|~)?\s*(.+)$/.exec(trimmed);
  if (!opMatch) return false;
  const partial = parsePartialVersion(opMatch[2]!);
  if (!partial || partial.prerelease.length === 0 || partial.major === null) return false;
  return (
    partial.major === ver.major &&
    (partial.minor ?? 0) === ver.minor &&
    (partial.patch ?? 0) === ver.patch
  );
}

/**
 * Evaluates whether `version` satisfies an npm-style semver `range`
 * (supports exact, `^`, `~`, `>=`, `<=`, `>`, `<`, `*`/`x`, hyphen ranges `A - B`,
 * space-AND comparators, `||` OR branches, and npm prerelease tuple matching).
 */
export function satisfiesSemverRange(version: string, range: string): boolean {
  const parsed = parseSemver(version);
  if (!parsed) return false;

  const branches = range
    .split('||')
    .map((b) => b.trim())
    .filter((b) => b.length > 0);
  if (branches.length === 0) {
    return parsed.prerelease.length === 0;
  }

  for (const branch of branches) {
    // Handle hyphen range: "1.2.3 - 2.3.4"
    const hyphenMatch = /^(.+?)\s+-\s+(.+)$/.exec(branch);
    let comparators: string[];
    if (hyphenMatch) {
      comparators = [`>=${hyphenMatch[1]!.trim()}`, `<=${hyphenMatch[2]!.trim()}`];
    } else {
      // Normalize whitespace between operators and version numbers (e.g. ">= 1.0.0" -> ">=1.0.0")
      const normalizedBranch = branch.replace(/(>=|<=|>|<|=|\^|~)\s+/g, '$1');
      comparators = normalizedBranch.split(/\s+/).filter((t) => t.length > 0);
    }

    if (comparators.length === 0) continue;
    if (comparators.every((comp) => matchesSingleComparator(parsed, comp))) {
      if (
        parsed.prerelease.length === 0 ||
        comparators.some((comp) => comparatorAllowsPrerelease(parsed, comp))
      ) {
        return true;
      }
    }
  }
  return false;
}

// ============================================================================
// Discovery & Path Confinement
// ============================================================================

function isPathInsideRoot(candidate: string, rootDir: string): boolean {
  const resolvedRoot = path.resolve(rootDir);
  const resolvedCandidate = path.resolve(candidate);
  const rel = path.relative(resolvedRoot, resolvedCandidate);
  return (
    rel === '' ||
    (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel))
  );
}

function resolveRealPathWithMissing(absPath: string, depth = 0): string {
  if (depth > 40) {
    throw new OpenPeachConfigError(`Too many symlink levels while resolving "${absPath}".`);
  }
  const normalized = path.resolve(absPath);
  const trailing: string[] = [];
  let current = normalized;

  while (true) {
    if (fs.existsSync(current)) {
      const realAncestor = fs.realpathSync(current);
      return trailing.length > 0 ? path.join(realAncestor, ...trailing) : realAncestor;
    }
    try {
      const st = fs.lstatSync(current);
      if (st.isSymbolicLink()) {
        const linkTarget = fs.readlinkSync(current);
        const resolvedTarget = path.resolve(path.dirname(current), linkTarget);
        const next =
          trailing.length > 0 ? path.join(resolvedTarget, ...trailing) : resolvedTarget;
        return resolveRealPathWithMissing(next, depth + 1);
      }
    } catch {
      // Segment does not exist yet
    }
    const parent = path.dirname(current);
    if (parent === current) {
      return normalized;
    }
    trailing.unshift(path.basename(current));
    current = parent;
  }
}

function resolveConfinedPath(
  rawPath: string,
  baseDir: string,
  boundaryDir: string,
  label: string,
  configPath: string | null
): string {
  const trimmed = rawPath.trim();
  if (!trimmed) {
    throw new OpenPeachConfigError(`${label} must be a non-empty file path.`, configPath);
  }
  const resolved = path.isAbsolute(trimmed)
    ? path.resolve(trimmed)
    : path.resolve(baseDir, trimmed);
  const realBoundary = resolveRealPathWithMissing(boundaryDir);
  const realCandidate = resolveRealPathWithMissing(resolved);
  if (!isPathInsideRoot(realCandidate, realBoundary)) {
    throw new OpenPeachConfigError(
      `${label} ("${rawPath}") resolves outside the allowed directory ("${boundaryDir}").`,
      configPath
    );
  }
  return resolved;
}

/**
 * Walks upward from `startDir` looking for `openpeach.config.{ts,js,mjs,cjs}`,
 * falling back to `peach.config.{ts,js,mjs,cjs}`. Stops after checking the directory
 * containing `.git` when `stopAtGitRoot` is true (default).
 */
export function findOpenPeachConfigFile(
  startDir: string,
  stopAtGitRoot = true
): string | null {
  let current = path.resolve(startDir);
  if (fs.existsSync(current) && fs.statSync(current).isFile()) {
    current = path.dirname(current);
  }

  while (true) {
    for (const filename of OPENPEACH_CONFIG_FILENAMES) {
      const candidate = path.join(current, filename);
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        return candidate;
      }
    }

    if (stopAtGitRoot && fs.existsSync(path.join(current, '.git'))) {
      return null;
    }

    const parent = path.dirname(current);
    if (parent === current) {
      return null;
    }
    current = parent;
  }
}

// ============================================================================
// Validation & Normalization
// ============================================================================

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validateAndResolvePackageStubEntry(
  rawEntry: unknown,
  pkgName: string,
  baseDir: string,
  boundaryDir: string,
  configPath: string | null
): PackageStubEntry {
  if (rawEntry === 'noop') return 'noop';
  if (!isPlainObject(rawEntry)) {
    throw new OpenPeachConfigError(
      `Invalid "packages.${pkgName}" entry: expected "noop" or an object with optional { source, modules, views }.`,
      configPath
    );
  }

  const out: PackageStubObject = {};
  if (rawEntry.source !== undefined) {
    if (typeof rawEntry.source !== 'string') {
      throw new OpenPeachConfigError(
        `Invalid "packages.${pkgName}.source": expected a string path.`,
        configPath
      );
    }
    out.source = resolveConfinedPath(
      rawEntry.source,
      baseDir,
      boundaryDir,
      `packages.${pkgName}.source`,
      configPath
    );
  }

  if (rawEntry.modules !== undefined) {
    if (!isPlainObject(rawEntry.modules)) {
      throw new OpenPeachConfigError(
        `Invalid "packages.${pkgName}.modules": expected a record of native module stubs.`,
        configPath
      );
    }
    const resolvedModules: Record<string, 'noop' | string> = {};
    for (const [modName, target] of Object.entries(rawEntry.modules)) {
      if (target === 'noop') {
        resolvedModules[modName] = 'noop';
      } else if (typeof target === 'string') {
        resolvedModules[modName] = resolveConfinedPath(
          target,
          baseDir,
          boundaryDir,
          `packages.${pkgName}.modules.${modName}`,
          configPath
        );
      } else {
        throw new OpenPeachConfigError(
          `Invalid "packages.${pkgName}.modules.${modName}": expected "noop" or a file path string.`,
          configPath
        );
      }
    }
    out.modules = resolvedModules;
  }

  if (rawEntry.views !== undefined) {
    if (!isPlainObject(rawEntry.views)) {
      throw new OpenPeachConfigError(
        `Invalid "packages.${pkgName}.views": expected a record of native view stubs.`,
        configPath
      );
    }
    const resolvedViews: Record<string, 'noop' | string> = {};
    for (const [viewName, target] of Object.entries(rawEntry.views)) {
      if (target === 'noop') {
        resolvedViews[viewName] = 'noop';
      } else if (typeof target === 'string') {
        resolvedViews[viewName] = resolveConfinedPath(
          target,
          baseDir,
          boundaryDir,
          `packages.${pkgName}.views.${viewName}`,
          configPath
        );
      } else {
        throw new OpenPeachConfigError(
          `Invalid "packages.${pkgName}.views.${viewName}": expected "noop" or a file path string.`,
          configPath
        );
      }
    }
    out.views = resolvedViews;
  }

  return out;
}

function validateAndResolveConfig(
  raw: unknown,
  configDir: string,
  boundaryDir: string,
  configPath: string | null
): OpenPeachConfig {
  if (!isPlainObject(raw)) {
    throw new OpenPeachConfigError(
      'OpenPeach config must export a plain object (or factory returning a plain object).',
      configPath
    );
  }

  const unknownKeys = Object.keys(raw).filter((k) => !ALLOWED_TOP_LEVEL_KEY_SET.has(k));
  if (unknownKeys.length > 0) {
    throw new OpenPeachConfigError(
      `Unknown top-level OpenPeach config key(s): ${unknownKeys.join(', ')}. Allowed keys: ${ALLOWED_OPENPEACH_CONFIG_KEYS.join(', ')}.`,
      configPath
    );
  }

  const config: OpenPeachConfig = {};

  if (raw.modules !== undefined) {
    if (!isPlainObject(raw.modules)) {
      throw new OpenPeachConfigError('Config "modules" must be an object.', configPath);
    }
    const resolvedModules: Record<string, ModuleOverrideEntry> = {};
    for (const [modKey, entry] of Object.entries(raw.modules)) {
      if (entry === 'noop' || entry === false) {
        resolvedModules[modKey] = entry;
      } else if (isPlainObject(entry) && typeof entry.file === 'string') {
        resolvedModules[modKey] = {
          file: resolveConfinedPath(
            entry.file,
            configDir,
            boundaryDir,
            `modules["${modKey}"].file`,
            configPath
          ),
        };
      } else if (isPlainObject(entry) && isPlainObject(entry.inline)) {
        resolvedModules[modKey] = { inline: { ...entry.inline } };
      } else {
        throw new OpenPeachConfigError(
          `Invalid "modules[${JSON.stringify(modKey)}]" entry: expected "noop", false, { file: string }, or { inline: object }.`,
          configPath
        );
      }
    }
    config.modules = resolvedModules;
  }

  if (raw.packages !== undefined) {
    if (!isPlainObject(raw.packages)) {
      throw new OpenPeachConfigError('Config "packages" must be an object.', configPath);
    }
    const resolvedPackages: Record<string, PackageStubEntry> = {};
    for (const [pkgName, entry] of Object.entries(raw.packages)) {
      resolvedPackages[pkgName] = validateAndResolvePackageStubEntry(
        entry,
        pkgName,
        configDir,
        boundaryDir,
        configPath
      );
    }
    config.packages = resolvedPackages;
  }

  if (raw.open !== undefined) {
    if (!isPlainObject(raw.open)) {
      throw new OpenPeachConfigError('Config "open" must be an object.', configPath);
    }
    const allowedOpenKeys = new Set(['scheme', 'target', 'configuration', 'variant', 'activity']);
    const openOut: OpenPeachOpenConfig = {};
    for (const [k, v] of Object.entries(raw.open)) {
      if (!allowedOpenKeys.has(k)) {
        throw new OpenPeachConfigError(
          `Unknown "open.${k}" key. Allowed keys: scheme, target, configuration, variant, activity.`,
          configPath
        );
      }
      if (v !== undefined) {
        if (typeof v !== 'string') {
          throw new OpenPeachConfigError(`Config "open.${k}" must be a string.`, configPath);
        }
        (openOut as Record<string, string>)[k] = v;
      }
    }
    config.open = openOut;
  }

  if (raw.env !== undefined) {
    if (!isPlainObject(raw.env)) {
      throw new OpenPeachConfigError('Config "env" must be a Record<string, string>.', configPath);
    }
    const envOut: Record<string, string> = {};
    for (const [k, v] of Object.entries(raw.env)) {
      if (typeof v !== 'string') {
        throw new OpenPeachConfigError(
          `Config "env.${k}" must be a string, received ${typeof v}.`,
          configPath
        );
      }
      envOut[k] = v;
    }
    config.env = envOut;
  }

  if (raw.profiles !== undefined) {
    if (!isPlainObject(raw.profiles)) {
      throw new OpenPeachConfigError('Config "profiles" must be an object.', configPath);
    }
    const profilesOut: Record<string, Partial<DeviceSettings>> = {};
    for (const [profileName, patch] of Object.entries(raw.profiles)) {
      const validation = validateDeviceSettingsPatch(patch);
      if (!validation.valid) {
        throw new OpenPeachConfigError(
          `Invalid settings in "profiles.${profileName}": ${validation.errors.join('; ')}`,
          configPath
        );
      }
      profilesOut[profileName] = validation.sanitized;
    }
    config.profiles = profilesOut;
  }

  if (raw.network !== undefined) {
    if (!isPlainObject(raw.network)) {
      throw new OpenPeachConfigError('Config "network" must be an object.', configPath);
    }
    const netOut: OpenPeachNetworkConfig = {};
    if (raw.network.remap !== undefined) {
      if (!isPlainObject(raw.network.remap)) {
        throw new OpenPeachConfigError(
          'Config "network.remap" must be a Record<string, string>.',
          configPath
        );
      }
      const remapOut: Record<string, string> = {};
      for (const [from, to] of Object.entries(raw.network.remap)) {
        if (typeof to !== 'string' || !from.trim() || !to.trim()) {
          throw new OpenPeachConfigError(
            `Config "network.remap[${JSON.stringify(from)}]" must map non-empty strings.`,
            configPath
          );
        }
        remapOut[from.trim()] = to.trim();
      }
      netOut.remap = remapOut;
    }
    config.network = netOut;
  }

  if (raw.versions !== undefined) {
    if (!isPlainObject(raw.versions)) {
      throw new OpenPeachConfigError('Config "versions" must be an object.', configPath);
    }
    const allowedVersionKeys = new Set(['runtime', 'compiler', 'kotlinSdk', 'swiftSdk']);
    const versionsOut: OpenPeachVersionsConfig = {};
    for (const [k, v] of Object.entries(raw.versions)) {
      if (!allowedVersionKeys.has(k)) {
        throw new OpenPeachConfigError(
          `Unknown "versions.${k}" key. Allowed keys: runtime, compiler, kotlinSdk, swiftSdk.`,
          configPath
        );
      }
      if (v !== undefined) {
        if (typeof v !== 'string') {
          throw new OpenPeachConfigError(`Config "versions.${k}" must be a string.`, configPath);
        }
        (versionsOut as Record<string, string>)[k] = v;
      }
    }
    config.versions = versionsOut;
  }

  return config;
}

// ============================================================================
// node_modules Stub Package & Library Manifest Discovery
// ============================================================================

function isStubPackageName(pkgName: string): boolean {
  const unscoped = pkgName.startsWith('@') ? (pkgName.split('/')[1] ?? '') : pkgName;
  return unscoped.startsWith('openpeach-stub-') || unscoped.startsWith('peach-stub-');
}

function inferTargetPackageFromStubName(pkgName: string): string {
  const unscoped = pkgName.startsWith('@') ? (pkgName.split('/')[1] ?? pkgName) : pkgName;
  if (unscoped.startsWith('openpeach-stub-')) {
    return unscoped.slice('openpeach-stub-'.length);
  }
  if (unscoped.startsWith('peach-stub-')) {
    return unscoped.slice('peach-stub-'.length);
  }
  return unscoped;
}

function readJsonSafe(filePath: string): Record<string, unknown> | null {
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw);
    return isPlainObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

const VALID_NPM_PACKAGE_NAME_RE =
  /^(?:@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/i;

function readInstalledPackageVersion(nodeModulesDir: string, packageName: string): string | null {
  if (
    !packageName ||
    packageName.includes('..') ||
    !VALID_NPM_PACKAGE_NAME_RE.test(packageName)
  ) {
    return null;
  }
  const pkgJsonPath = path.resolve(nodeModulesDir, ...packageName.split('/'), 'package.json');
  if (!isPathInsideRoot(pkgJsonPath, nodeModulesDir)) {
    return null;
  }
  if (!fs.existsSync(pkgJsonPath)) return null;
  try {
    const realRoot = fs.realpathSync(nodeModulesDir);
    const realPkgJson = fs.realpathSync(pkgJsonPath);
    if (!isPathInsideRoot(realPkgJson, realRoot)) {
      return null;
    }
  } catch {
    return null;
  }
  const parsed = readJsonSafe(pkgJsonPath);
  return typeof parsed?.version === 'string' ? parsed.version : null;
}

function listInstalledPackages(nodeModulesDir: string): Array<{ name: string; dir: string }> {
  if (!fs.existsSync(nodeModulesDir) || !fs.statSync(nodeModulesDir).isDirectory()) {
    return [];
  }
  const results: Array<{ name: string; dir: string }> = [];
  for (const entry of fs.readdirSync(nodeModulesDir, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue;
    const entryPath = path.join(nodeModulesDir, entry.name);
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;

    if (entry.name.startsWith('@')) {
      try {
        for (const scoped of fs.readdirSync(entryPath, { withFileTypes: true })) {
          if (scoped.name.startsWith('.')) continue;
          const scopedDir = path.join(entryPath, scoped.name);
          if (fs.existsSync(path.join(scopedDir, 'package.json'))) {
            results.push({ name: `${entry.name}/${scoped.name}`, dir: scopedDir });
          }
        }
      } catch {
        // Ignore unreadable scoped directory
      }
    } else if (fs.existsSync(path.join(entryPath, 'package.json'))) {
      results.push({ name: entry.name, dir: entryPath });
    }
  }
  results.sort((a, b) => a.name.localeCompare(b.name));
  return results;
}

function discoverNodeModulesStubs(
  projectDir: string,
  warnings: OpenPeachConfigWarning[]
): {
  stubPackages: Record<string, DiscoveredPackageStubSource[]>;
  libraryManifests: Record<string, DiscoveredPackageStubSource>;
} {
  const stubPackages: Record<string, DiscoveredPackageStubSource[]> = {};
  const libraryManifests: Record<string, DiscoveredPackageStubSource> = {};
  const nodeModulesDir = path.join(projectDir, 'node_modules');
  const installed = listInstalledPackages(nodeModulesDir);

  for (const pkg of installed) {
    const pkgJsonPath = path.join(pkg.dir, 'package.json');
    const pkgJson = readJsonSafe(pkgJsonPath);
    if (!pkgJson) continue;

    const rawStubField = pkgJson.openpeach ?? pkgJson.peach;
    if (rawStubField === undefined) continue;

    if (isStubPackageName(pkg.name)) {
      if (rawStubField === 'noop') {
        const targetPkg = inferTargetPackageFromStubName(pkg.name);
        (stubPackages[targetPkg] ??= []).push({
          sourceKind: 'stub-package',
          packageName: targetPkg,
          providerName: pkg.name,
          providerDir: pkg.dir,
          entry: 'noop',
        });
        continue;
      }

      if (!isPlainObject(rawStubField)) continue;

      // Stub package may declare `packages: { [targetPkg]: stub }` or a single target stub
      if (isPlainObject(rawStubField.packages)) {
        for (const [targetPkg, subSpec] of Object.entries(rawStubField.packages)) {
          const versionsRange =
            isPlainObject(subSpec) && typeof subSpec.versions === 'string'
              ? subSpec.versions
              : typeof rawStubField.versions === 'string'
                ? rawStubField.versions
                : undefined;

          if (versionsRange) {
            const installedTargetVersion = readInstalledPackageVersion(nodeModulesDir, targetPkg);
            if (
              installedTargetVersion !== null &&
              !satisfiesSemverRange(installedTargetVersion, versionsRange)
            ) {
              warnings.push({
                code: 'OPENPEACH_CONFIG_STUB_VERSION_MISMATCH',
                key: `packages.${targetPkg}`,
                message: `Skipped stub package "${pkg.name}" for "${targetPkg}@${installedTargetVersion}": requires versions "${versionsRange}".`,
              });
              continue;
            }
          }

          const entry = validateAndResolvePackageStubEntry(
            subSpec,
            targetPkg,
            pkg.dir,
            pkg.dir,
            pkgJsonPath
          );
          (stubPackages[targetPkg] ??= []).push({
            sourceKind: 'stub-package',
            packageName: targetPkg,
            providerName: pkg.name,
            providerDir: pkg.dir,
            versionsRange,
            entry,
          });
        }
        continue;
      }

      const targetPkg =
        (typeof rawStubField.target === 'string' && rawStubField.target.trim()) ||
        (typeof rawStubField.package === 'string' && rawStubField.package.trim()) ||
        (typeof rawStubField.for === 'string' && rawStubField.for.trim()) ||
        inferTargetPackageFromStubName(pkg.name);

      const versionsRange =
        typeof rawStubField.versions === 'string' ? rawStubField.versions : undefined;

      if (versionsRange) {
        const installedTargetVersion = readInstalledPackageVersion(nodeModulesDir, targetPkg);
        if (
          installedTargetVersion !== null &&
          !satisfiesSemverRange(installedTargetVersion, versionsRange)
        ) {
          warnings.push({
            code: 'OPENPEACH_CONFIG_STUB_VERSION_MISMATCH',
            key: `packages.${targetPkg}`,
            message: `Skipped stub package "${pkg.name}" for "${targetPkg}@${installedTargetVersion}": requires versions "${versionsRange}".`,
          });
          continue;
        }
      }

      const entry = validateAndResolvePackageStubEntry(
        rawStubField,
        targetPkg,
        pkg.dir,
        pkg.dir,
        pkgJsonPath
      );
      (stubPackages[targetPkg] ??= []).push({
        sourceKind: 'stub-package',
        packageName: targetPkg,
        providerName: pkg.name,
        providerDir: pkg.dir,
        versionsRange,
        entry,
      });
    } else {
      // Library's own package.json `openpeach` / `peach` stub declaration
      const versionsRange =
        isPlainObject(rawStubField) && typeof rawStubField.versions === 'string'
          ? rawStubField.versions
          : undefined;
      const libVersion = typeof pkgJson.version === 'string' ? pkgJson.version : null;

      if (versionsRange && libVersion !== null && !satisfiesSemverRange(libVersion, versionsRange)) {
        warnings.push({
          code: 'OPENPEACH_CONFIG_STUB_VERSION_MISMATCH',
          key: `packages.${pkg.name}`,
          message: `Skipped library manifest stub in "${pkg.name}@${libVersion}": requires versions "${versionsRange}".`,
        });
        continue;
      }

      const entry = validateAndResolvePackageStubEntry(
        rawStubField,
        pkg.name,
        pkg.dir,
        pkg.dir,
        pkgJsonPath
      );
      libraryManifests[pkg.name] = {
        sourceKind: 'library-manifest',
        packageName: pkg.name,
        providerName: pkg.name,
        providerDir: pkg.dir,
        versionsRange,
        entry,
      };
    }
  }

  // Prefer openpeach-stub-* before peach-stub-* when multiple stub packages target the same library
  for (const list of Object.values(stubPackages)) {
    list.sort((a, b) => {
      const aIsOpen = a.providerName.includes('openpeach-stub-') ? 0 : 1;
      const bIsOpen = b.providerName.includes('openpeach-stub-') ? 0 : 1;
      if (aIsOpen !== bIsOpen) return aIsOpen - bIsOpen;
      return a.providerName.localeCompare(b.providerName);
    });
  }

  return { stubPackages, libraryManifests };
}

/**
 * Loads `openpeach.config.{ts,js,mjs,cjs}` (falling back to `peach.config.{ts,js,mjs,cjs}`),
 * validates all keys & paths confined to `projectDir`, and discovers installed stub packages
 * and library `package.json` stub declarations with semver range checks.
 */
export async function loadOpenPeachConfig(projectDir: string): Promise<LoadedOpenPeachConfig> {
  const resolvedProjectDir = path.resolve(projectDir);
  const configPath = findOpenPeachConfigFile(resolvedProjectDir, true);
  const warnings: OpenPeachConfigWarning[] = [];

  let config: OpenPeachConfig = {};
  let configDir = resolvedProjectDir;
  let isLegacyPeachConfig = false;

  if (configPath !== null) {
    configDir = path.dirname(configPath);
    const basename = path.basename(configPath);
    isLegacyPeachConfig = basename.startsWith('peach.config.');
    if (isLegacyPeachConfig) {
      warnings.push({
        code: 'OPENPEACH_CONFIG_LEGACY_FILENAME',
        key: basename,
        message: `Loaded legacy "${basename}". Consider renaming to "openpeach.config${path.extname(basename)}".`,
      });
    }

    const stat = fs.statSync(configPath);
    const fileUrl = `${toFileUrlHref(configPath)}?t=${stat.mtimeMs}`;
    let imported: Record<string, unknown>;
    try {
      imported = (await import(fileUrl)) as Record<string, unknown>;
    } catch (err) {
      throw new OpenPeachConfigError(
        `Failed to load OpenPeach config "${configPath}": ${err instanceof Error ? err.message : String(err)}`,
        configPath
      );
    }

    let exported: unknown = imported.default !== undefined ? imported.default : imported;
    if (typeof exported === 'function') {
      exported = await (exported as () => unknown)();
    }

    // Use the broader of configDir / resolvedProjectDir if config was found in an ancestor dir
    const boundaryDir = isPathInsideRoot(resolvedProjectDir, configDir)
      ? configDir
      : resolvedProjectDir;
    config = validateAndResolveConfig(exported, configDir, boundaryDir, configPath);
  }

  const { stubPackages, libraryManifests } = discoverNodeModulesStubs(
    resolvedProjectDir,
    warnings
  );

  return {
    config,
    configPath,
    configDir,
    projectDir: resolvedProjectDir,
    isLegacyPeachConfig,
    stubPackages,
    libraryManifests,
    warnings,
  };
}

// ============================================================================
// Runtime Resolution Helpers
// ============================================================================

function normalizeModulePath(raw: string): string {
  return raw.replace(/\\/g, '/').replace(/^\.\//, '');
}

function matchesPathFragment(normalizedPath: string, normalizedKey: string): boolean {
  if (!normalizedKey) return false;
  if (normalizedPath === normalizedKey) return true;

  let searchStart = 0;
  while (searchStart <= normalizedPath.length - normalizedKey.length) {
    const idx = normalizedPath.indexOf(normalizedKey, searchStart);
    if (idx === -1) return false;

    const beforeOk = idx === 0 || normalizedPath[idx - 1] === '/';
    const endIdx = idx + normalizedKey.length;
    const afterChar = normalizedPath[endIdx];
    const afterOk =
      endIdx === normalizedPath.length || afterChar === '/' || afterChar === '.';

    if (beforeOk && afterOk) {
      return true;
    }
    searchStart = idx + 1;
  }
  return false;
}

function unwrapConfig(
  input?: OpenPeachConfig | LoadedOpenPeachConfig | null
): OpenPeachConfig | null {
  if (!input) return null;
  if ('config' in input && 'projectDir' in input && isPlainObject(input.config)) {
    return input.config;
  }
  return input as OpenPeachConfig;
}

/**
 * Resolves a JS/TS module override using longest-key-first path-fragment matching.
 */
export function resolveModuleOverride(
  modulePath: string,
  configOrLoaded?: OpenPeachConfig | LoadedOpenPeachConfig | null
): ResolvedModuleOverride | null {
  const config = unwrapConfig(configOrLoaded);
  if (!config?.modules) return null;

  const normalizedTarget = normalizeModulePath(modulePath);
  const sortedEntries = Object.entries(config.modules)
    .map(([key, entry]) => ({
      rawKey: key,
      normalizedKey: normalizeModulePath(key),
      entry,
    }))
    .sort((a, b) => {
      if (b.normalizedKey.length !== a.normalizedKey.length) {
        return b.normalizedKey.length - a.normalizedKey.length;
      }
      return a.normalizedKey.localeCompare(b.normalizedKey);
    });

  for (const item of sortedEntries) {
    if (!matchesPathFragment(normalizedTarget, item.normalizedKey)) continue;

    if (item.entry === 'noop') {
      return { matchedKey: item.rawKey, entry: item.entry, kind: 'noop' };
    }
    if (item.entry === false) {
      return { matchedKey: item.rawKey, entry: item.entry, kind: 'disabled' };
    }
    if ('file' in item.entry) {
      return {
        matchedKey: item.rawKey,
        entry: item.entry,
        kind: 'file',
        filePath: item.entry.file,
      };
    }
    if ('inline' in item.entry) {
      return {
        matchedKey: item.rawKey,
        entry: item.entry,
        kind: 'inline',
        inlineExports: { ...item.entry.inline },
      };
    }
  }

  return null;
}

function matchPackageStubEntry(
  packageName: string,
  kind: 'module' | 'view',
  nativeName: string,
  entry: PackageStubEntry,
  precedenceSource: 'app-config' | 'stub-package' | 'library-manifest',
  providerName?: string
): ResolvedPackageNativeStub | null {
  if (entry === 'noop') {
    return {
      packageName,
      kind,
      nativeName,
      stubKind: 'noop',
      precedenceSource,
      providerName,
    };
  }

  const bucket = kind === 'module' ? entry.modules : entry.views;
  if (bucket) {
    const exact = bucket[nativeName] ?? bucket['*'];
    if (exact !== undefined) {
      if (exact === 'noop') {
        return {
          packageName,
          kind,
          nativeName,
          stubKind: 'noop',
          precedenceSource,
          providerName,
        };
      }
      return {
        packageName,
        kind,
        nativeName,
        stubKind: 'file',
        filePath: exact,
        precedenceSource,
        providerName,
      };
    }
  }

  if (entry.source) {
    return {
      packageName,
      kind,
      nativeName,
      stubKind: 'source',
      sourcePath: entry.source,
      precedenceSource,
      providerName,
    };
  }

  return null;
}

/**
 * Resolves a native module or native view stub for `packageName` with strict precedence:
 *   1. App config (`openpeach.config.*` `packages`)
 *   2. Installed stub package (`node_modules/openpeach-stub-*` / `peach-stub-*`)
 *   3. Library's own `package.json` `openpeach` / `peach` field
 */
export function resolvePackageNativeStub(
  packageName: string,
  kind: 'module' | 'view',
  nativeName: string,
  resolvedConfig: LoadedOpenPeachConfig | OpenPeachConfig
): ResolvedPackageNativeStub | null {
  const isLoaded =
    'config' in resolvedConfig &&
    'stubPackages' in resolvedConfig &&
    'libraryManifests' in resolvedConfig;

  const appConfig = isLoaded ? resolvedConfig.config : (resolvedConfig as OpenPeachConfig);

  // 1. App config (highest precedence)
  const appEntry = appConfig.packages?.[packageName];
  if (appEntry !== undefined) {
    const matched = matchPackageStubEntry(packageName, kind, nativeName, appEntry, 'app-config');
    if (matched) return matched;
  }

  if (isLoaded) {
    // 2. Installed stub packages
    const stubList = resolvedConfig.stubPackages[packageName] ?? [];
    for (const stubPkg of stubList) {
      const matched = matchPackageStubEntry(
        packageName,
        kind,
        nativeName,
        stubPkg.entry,
        'stub-package',
        stubPkg.providerName
      );
      if (matched) return matched;
    }

    // 3. Library's own package.json
    const libManifest = resolvedConfig.libraryManifests[packageName];
    if (libManifest) {
      const matched = matchPackageStubEntry(
        packageName,
        kind,
        nativeName,
        libManifest.entry,
        'library-manifest',
        libManifest.providerName
      );
      if (matched) return matched;
    }
  }

  return null;
}

/**
 * Rewrites `url`'s `host:port` or `host` according to `remap`, preserving protocol
 * (unless the target explicitly includes a scheme), pathname, query string, and hash.
 */
export function applyNetworkRemap(
  url: string,
  remap?: Record<string, string> | null
): string {
  if (!remap || Object.keys(remap).length === 0) return url;

  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return url;
  }

  const defaultPort =
    parsed.protocol === 'https:' || parsed.protocol === 'wss:'
      ? '443'
      : parsed.protocol === 'http:' || parsed.protocol === 'ws:'
        ? '80'
        : '';
  const effectivePort = parsed.port || defaultPort;
  const hostWithEffectivePort = effectivePort
    ? `${parsed.hostname}:${effectivePort}`
    : parsed.hostname;

  const entries = Object.entries(remap).sort((a, b) => b[0].length - a[0].length);

  for (const [rawFrom, rawTo] of entries) {
    const from = rawFrom.trim().toLowerCase();
    const to = rawTo.trim();
    if (!from || !to) continue;

    const fromMatch = /^(\[[^\]]+\]|[^:]+)(?::(\d+))?$/.exec(from);
    if (!fromMatch) continue;
    const fromHost = fromMatch[1]!;
    const fromPort = fromMatch[2];
    const matchedKeyWithPort = fromPort !== undefined;
    const matched = matchedKeyWithPort
      ? parsed.hostname.toLowerCase() === fromHost &&
        (parsed.port === fromPort || effectivePort === fromPort)
      : parsed.hostname.toLowerCase() === fromHost;

    if (!matched) continue;

    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(to)) {
      let targetUrl: URL;
      try {
        targetUrl = new URL(to);
      } catch {
        return url;
      }
      parsed.protocol = targetUrl.protocol;
      parsed.hostname = targetUrl.hostname;
      parsed.port = targetUrl.port;
      return parsed.toString();
    }

    // Target is "host:port" or bare "host"
    const hostPortMatch = /^(\[[^\]]+\]|[^/:]+)(?::(\d+))?$/.exec(to);
    if (!hostPortMatch) return url;

    const nextHost = hostPortMatch[1]!;
    const nextPort = hostPortMatch[2];
    parsed.hostname = nextHost;
    if (nextPort !== undefined) {
      parsed.port = nextPort;
    } else if (matchedKeyWithPort) {
      // Replacing "localhost:3000" -> "staging.api.dev" drops the old port.
      parsed.port = '';
    }
    return parsed.toString();
  }

  return url;
}

/**
 * Deep-merges two `OpenPeachConfig` objects without mutating either input.
 */
export function mergeOpenPeachConfig(
  base: OpenPeachConfig,
  override: OpenPeachConfig
): OpenPeachConfig {
  const merged: OpenPeachConfig = {};

  if (base.modules || override.modules) {
    merged.modules = {
      ...(base.modules ?? {}),
      ...(override.modules ?? {}),
    };
  }

  if (base.packages || override.packages) {
    const packagesOut: Record<string, PackageStubEntry> = {};
    for (const [k, v] of Object.entries(base.packages ?? {})) {
      packagesOut[k] =
        v === 'noop'
          ? 'noop'
          : {
              ...(v.source !== undefined ? { source: v.source } : {}),
              ...(v.modules ? { modules: { ...v.modules } } : {}),
              ...(v.views ? { views: { ...v.views } } : {}),
            };
    }
    for (const [k, v] of Object.entries(override.packages ?? {})) {
      const existing = packagesOut[k];
      if (v === 'noop' || existing === undefined || existing === 'noop') {
        packagesOut[k] =
          v === 'noop'
            ? 'noop'
            : {
                ...(v.source !== undefined ? { source: v.source } : {}),
                ...(v.modules ? { modules: { ...v.modules } } : {}),
                ...(v.views ? { views: { ...v.views } } : {}),
              };
      } else {
        packagesOut[k] = {
          ...(existing.source !== undefined ? { source: existing.source } : {}),
          ...(v.source !== undefined ? { source: v.source } : {}),
          ...(existing.modules || v.modules
            ? { modules: { ...(existing.modules ?? {}), ...(v.modules ?? {}) } }
            : {}),
          ...(existing.views || v.views
            ? { views: { ...(existing.views ?? {}), ...(v.views ?? {}) } }
            : {}),
        };
      }
    }
    merged.packages = packagesOut;
  }

  if (base.open || override.open) {
    merged.open = { ...(base.open ?? {}), ...(override.open ?? {}) };
  }

  if (base.env || override.env) {
    merged.env = { ...(base.env ?? {}), ...(override.env ?? {}) };
  }

  if (base.profiles || override.profiles) {
    const profilesOut: Record<string, Partial<DeviceSettings>> = {};
    for (const [name, p] of Object.entries(base.profiles ?? {})) {
      profilesOut[name] = { ...p };
    }
    for (const [name, p] of Object.entries(override.profiles ?? {})) {
      profilesOut[name] = { ...(profilesOut[name] ?? {}), ...p };
    }
    merged.profiles = profilesOut;
  }

  if (base.network || override.network) {
    const remap =
      base.network?.remap || override.network?.remap
        ? { ...(base.network?.remap ?? {}), ...(override.network?.remap ?? {}) }
        : undefined;
    merged.network = remap ? { remap } : {};
  }

  if (base.versions || override.versions) {
    merged.versions = { ...(base.versions ?? {}), ...(override.versions ?? {}) };
  }

  return merged;
}

/**
 * Serializes runtime-safe config fields into URL query parameters, stripping
 * CLI-only keys (`versions`, `profiles`, `open`) to match Peach's URL contract.
 */
export function serializeConfigForUrl(config: OpenPeachConfig): string {
  const runtimeConfig: OpenPeachConfig = {};
  if (config.modules && Object.keys(config.modules).length > 0) {
    runtimeConfig.modules = config.modules;
  }
  if (config.packages && Object.keys(config.packages).length > 0) {
    runtimeConfig.packages = config.packages;
  }
  if (config.env && Object.keys(config.env).length > 0) {
    runtimeConfig.env = config.env;
  }
  if (config.network?.remap && Object.keys(config.network.remap).length > 0) {
    runtimeConfig.network = { remap: config.network.remap };
  }

  const params = new URLSearchParams();
  if (Object.keys(runtimeConfig).length > 0) {
    params.set(CONFIG_URL_PARAM_KEY, JSON.stringify(runtimeConfig));
  }
  return params.toString();
}

function validateUrlSuppliedConfig(raw: Record<string, unknown>): OpenPeachConfig {
  const unknownKeys = Object.keys(raw).filter((k) => !ALLOWED_TOP_LEVEL_KEY_SET.has(k));
  if (unknownKeys.length > 0) {
    throw new OpenPeachConfigError(
      `Unknown top-level key(s) in "${CONFIG_URL_PARAM_KEY}": ${unknownKeys.join(', ')}.`
    );
  }

  const config: OpenPeachConfig = {};

  if (raw.modules !== undefined) {
    if (!isPlainObject(raw.modules)) {
      throw new OpenPeachConfigError(`URL config "modules" must be an object.`);
    }
    const modulesOut: Record<string, ModuleOverrideEntry> = {};
    for (const [modKey, entry] of Object.entries(raw.modules)) {
      if (modKey === '__proto__' || modKey === 'constructor' || modKey === 'prototype') continue;
      if (entry === 'noop' || entry === false) {
        modulesOut[modKey] = entry;
      } else if (isPlainObject(entry) && 'file' in entry) {
        throw new OpenPeachConfigError(
          `URL-supplied config cannot specify host filesystem path "modules[${JSON.stringify(modKey)}].file".`
        );
      } else if (isPlainObject(entry) && isPlainObject(entry.inline)) {
        modulesOut[modKey] = { inline: { ...entry.inline } };
      } else {
        throw new OpenPeachConfigError(
          `Invalid URL config "modules[${JSON.stringify(modKey)}]" entry: expected "noop", false, or { inline: object }.`
        );
      }
    }
    config.modules = modulesOut;
  }

  if (raw.packages !== undefined) {
    if (!isPlainObject(raw.packages)) {
      throw new OpenPeachConfigError(`URL config "packages" must be an object.`);
    }
    const packagesOut: Record<string, PackageStubEntry> = {};
    for (const [pkgName, entry] of Object.entries(raw.packages)) {
      if (pkgName === '__proto__' || pkgName === 'constructor' || pkgName === 'prototype') continue;
      if (entry === 'noop') {
        packagesOut[pkgName] = 'noop';
        continue;
      }
      if (!isPlainObject(entry)) {
        throw new OpenPeachConfigError(
          `Invalid URL config "packages.${pkgName}": expected "noop" or an object.`
        );
      }
      if (entry.source !== undefined) {
        throw new OpenPeachConfigError(
          `URL-supplied config cannot specify host filesystem path "packages.${pkgName}.source".`
        );
      }
      const pkgOut: PackageStubObject = {};
      if (entry.modules !== undefined) {
        if (!isPlainObject(entry.modules)) {
          throw new OpenPeachConfigError(`Invalid URL config "packages.${pkgName}.modules".`);
        }
        const modsOut: Record<string, 'noop' | string> = {};
        for (const [modName, target] of Object.entries(entry.modules)) {
          if (target !== 'noop') {
            throw new OpenPeachConfigError(
              `URL-supplied config cannot specify host filesystem path "packages.${pkgName}.modules.${modName}".`
            );
          }
          modsOut[modName] = 'noop';
        }
        pkgOut.modules = modsOut;
      }
      if (entry.views !== undefined) {
        if (!isPlainObject(entry.views)) {
          throw new OpenPeachConfigError(`Invalid URL config "packages.${pkgName}.views".`);
        }
        const viewsOut: Record<string, 'noop' | string> = {};
        for (const [viewName, target] of Object.entries(entry.views)) {
          if (target !== 'noop') {
            throw new OpenPeachConfigError(
              `URL-supplied config cannot specify host filesystem path "packages.${pkgName}.views.${viewName}".`
            );
          }
          viewsOut[viewName] = 'noop';
        }
        pkgOut.views = viewsOut;
      }
      packagesOut[pkgName] = pkgOut;
    }
    config.packages = packagesOut;
  }

  if (raw.env !== undefined) {
    if (!isPlainObject(raw.env)) {
      throw new OpenPeachConfigError(`URL config "env" must be a Record<string, string>.`);
    }
    const envOut: Record<string, string> = {};
    for (const [k, v] of Object.entries(raw.env)) {
      if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
      if (typeof v !== 'string') {
        throw new OpenPeachConfigError(`URL config "env.${k}" must be a string.`);
      }
      envOut[k] = v;
    }
    config.env = envOut;
  }

  if (raw.network !== undefined) {
    if (!isPlainObject(raw.network)) {
      throw new OpenPeachConfigError(`URL config "network" must be an object.`);
    }
    const netOut: OpenPeachNetworkConfig = {};
    if (raw.network.remap !== undefined) {
      if (!isPlainObject(raw.network.remap)) {
        throw new OpenPeachConfigError(
          `URL config "network.remap" must be a Record<string, string>.`
        );
      }
      const remapOut: Record<string, string> = {};
      for (const [from, to] of Object.entries(raw.network.remap)) {
        if (typeof to !== 'string' || !from.trim() || !to.trim()) {
          throw new OpenPeachConfigError(
            `URL config "network.remap[${JSON.stringify(from)}]" must map non-empty strings.`
          );
        }
        remapOut[from.trim()] = to.trim();
      }
      netOut.remap = remapOut;
    }
    config.network = netOut;
  }

  return config;
}

/**
 * Parses serialized runtime config from a `URLSearchParams`, query string, or full URL,
 * defensively stripping CLI-only keys (`versions`, `profiles`, `open`), strictly validating
 * the schema, and rejecting any untrusted host filesystem path fields.
 */
export function parseConfigFromUrl(searchParams: URLSearchParams | string): OpenPeachConfig {
  let params: URLSearchParams;
  if (typeof searchParams === 'string') {
    const trimmed = searchParams.trim();
    if (/^https?:\/\//i.test(trimmed)) {
      params = new URL(trimmed).searchParams;
    } else {
      params = new URLSearchParams(trimmed.startsWith('?') ? trimmed.slice(1) : trimmed);
    }
  } else {
    params = searchParams;
  }

  const raw = params.get(CONFIG_URL_PARAM_KEY);
  if (!raw) return {};

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new OpenPeachConfigError(
      `Invalid "${CONFIG_URL_PARAM_KEY}" URL JSON: ${err instanceof Error ? err.message : String(err)}`
    );
  }

  if (!isPlainObject(parsed)) {
    throw new OpenPeachConfigError(`"${CONFIG_URL_PARAM_KEY}" must decode to a JSON object.`);
  }

  const filtered: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(parsed)) {
    if (CLI_ONLY_CONFIG_KEYS.has(k)) continue;
    filtered[k] = v;
  }

  return validateUrlSuppliedConfig(filtered);
}

/**
 * Reports warnings when config sections do not apply to the target app kind
 * (`'rn' | 'one' | 'swift' | 'android'`).
 */
export function checkConfigApplicabilityWarnings(
  config: OpenPeachConfig,
  appKind: OpenPeachAppKind
): OpenPeachConfigWarning[] {
  const warnings: OpenPeachConfigWarning[] = [];

  if (appKind === 'swift') {
    if (config.modules && Object.keys(config.modules).length > 0) {
      warnings.push({
        code: 'OPENPEACH_CONFIG_INAPPLICABLE_SECTION',
        key: 'modules',
        message: 'Config "modules" only applies to JavaScript (React Native / One) apps and is ignored for native Swift apps.',
      });
    }
    if (config.packages && Object.keys(config.packages).length > 0) {
      warnings.push({
        code: 'OPENPEACH_CONFIG_INAPPLICABLE_SECTION',
        key: 'packages',
        message: 'Config "packages" (RN native module/view stubs) is ignored for native Swift apps.',
      });
    }
    if (config.open?.variant) {
      warnings.push({
        code: 'OPENPEACH_CONFIG_INAPPLICABLE_SECTION',
        key: 'open.variant',
        message: 'Config "open.variant" is Android-only and ignored for Swift apps.',
      });
    }
    if (config.open?.activity) {
      warnings.push({
        code: 'OPENPEACH_CONFIG_INAPPLICABLE_SECTION',
        key: 'open.activity',
        message: 'Config "open.activity" is Android-only and ignored for Swift apps.',
      });
    }
    if (config.versions?.kotlinSdk) {
      warnings.push({
        code: 'OPENPEACH_CONFIG_INAPPLICABLE_SECTION',
        key: 'versions.kotlinSdk',
        message: 'Config "versions.kotlinSdk" is Android-only and ignored for Swift apps.',
      });
    }
  } else if (appKind === 'android') {
    if (config.modules && Object.keys(config.modules).length > 0) {
      warnings.push({
        code: 'OPENPEACH_CONFIG_INAPPLICABLE_SECTION',
        key: 'modules',
        message: 'Config "modules" only applies to JavaScript (React Native / One) apps and is ignored for native Android apps.',
      });
    }
    if (config.packages && Object.keys(config.packages).length > 0) {
      warnings.push({
        code: 'OPENPEACH_CONFIG_INAPPLICABLE_SECTION',
        key: 'packages',
        message: 'Config "packages" (RN native module/view stubs) is ignored for native Android apps.',
      });
    }
    if (config.open?.scheme) {
      warnings.push({
        code: 'OPENPEACH_CONFIG_INAPPLICABLE_SECTION',
        key: 'open.scheme',
        message: 'Config "open.scheme" is Xcode/iOS-only and ignored for native Android apps.',
      });
    }
    if (config.open?.target) {
      warnings.push({
        code: 'OPENPEACH_CONFIG_INAPPLICABLE_SECTION',
        key: 'open.target',
        message: 'Config "open.target" is Xcode/iOS-only and ignored for native Android apps.',
      });
    }
    if (config.open?.configuration) {
      warnings.push({
        code: 'OPENPEACH_CONFIG_INAPPLICABLE_SECTION',
        key: 'open.configuration',
        message: 'Config "open.configuration" is Xcode/iOS-only and ignored for native Android apps.',
      });
    }
    if (config.versions?.swiftSdk) {
      warnings.push({
        code: 'OPENPEACH_CONFIG_INAPPLICABLE_SECTION',
        key: 'versions.swiftSdk',
        message: 'Config "versions.swiftSdk" is Swift/iOS-only and ignored for native Android apps.',
      });
    }
  } else if (appKind === 'rn' || appKind === 'one') {
    if (config.versions?.swiftSdk) {
      warnings.push({
        code: 'OPENPEACH_CONFIG_INAPPLICABLE_SECTION',
        key: 'versions.swiftSdk',
        message: `Config "versions.swiftSdk" does not apply to "${appKind}" JS apps unless compiling native Swift sources.`,
      });
    }
    if (config.versions?.kotlinSdk) {
      warnings.push({
        code: 'OPENPEACH_CONFIG_INAPPLICABLE_SECTION',
        key: 'versions.kotlinSdk',
        message: `Config "versions.kotlinSdk" does not apply to "${appKind}" JS apps unless compiling native Kotlin sources.`,
      });
    }
  }

  return warnings;
}
