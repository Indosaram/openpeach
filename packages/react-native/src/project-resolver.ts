/**
 * @openpeach/react-native — Universal RN / Expo Project & Static Asset Resolver
 *
 * Inspects any arbitrary React Native or Expo project directory without
 * mutating a single byte inside the target project:
 *   - Reads `package.json` (`main`, `expo-router/entry`, `node_modules/expo/AppEntry.js`,
 *     `App.tsx`/`App.js`/`index.js`, etc.) and `tsconfig.json` `compilerOptions.paths`.
 *   - Resolves local `node_modules` pure-JS packages when present.
 *   - Discovers and resolves static `require('./path/to/img.png|.jpg|.jpeg|.webp|.svg|.ttf|.otf')`
 *     assets into base64 data URIs and `/assets/project/...` HTTP route mappings.
 *   - Maps `@expo/vector-icons`, `expo-status-bar`, and common Expo/RN modules cleanly
 *     via a composable `BunPlugin` compatible with `bundleReactNativeApp` (`bundler.ts`)
 *     and `renderRoot` (`reconciler.ts`).
 *   - Throws an actionable `ProjectResolutionError` naming every checked candidate path
 *     when a directory has neither `package.json` nor a resolvable entry point.
 */

import fs from 'node:fs';
import path from 'node:path';
import type { BunPlugin } from 'bun';
import {
  bundleReactNativeApp,
  type BundleReactNativeOptions,
  type BundledReactNativeApp,
} from './bundler.ts';

// ============================================================================
// Constants & Types
// ============================================================================

export type ProjectKind = 'expo-router' | 'expo' | 'react-native-cli' | 'bare-rn';
export type ProjectAssetKind = 'image' | 'font';
export type StaticAssetMode = 'data-uri' | 'http-route' | 'descriptor';

export const DEFAULT_ASSET_HTTP_PREFIX = '/assets/project';

export const STATIC_ASSET_MIME_TYPES: Readonly<Record<string, { mimeType: string; kind: ProjectAssetKind }>> = {
  '.png': { mimeType: 'image/png', kind: 'image' },
  '.jpg': { mimeType: 'image/jpeg', kind: 'image' },
  '.jpeg': { mimeType: 'image/jpeg', kind: 'image' },
  '.webp': { mimeType: 'image/webp', kind: 'image' },
  '.svg': { mimeType: 'image/svg+xml', kind: 'image' },
  '.ttf': { mimeType: 'font/ttf', kind: 'font' },
  '.otf': { mimeType: 'font/otf', kind: 'font' },
};

const STATIC_ASSET_EXT_REGEX = /\.(png|jpe?g|webp|svg|ttf|otf)$/i;
const SOURCE_FILE_EXT_REGEX = /\.(tsx?|jsx?)$/i;
const PURE_JS_EXT_REGEX = /\.(m?js|cjs|tsx?|jsx?)$/i;
const IGNORED_DIRS = new Set([
  'node_modules',
  '.git',
  '.expo',
  'ios',
  'android',
  'build',
  'dist',
  '.next',
  '__tests__',
  'coverage',
]);

/** Core modules handled by OpenPeach's runtime or Expo adapter shims. */
const CORE_SHIMMED_PACKAGES = new Set([
  'react',
  'react-dom',
  'react-native',
  '@openpeach/react-native',
  'expo',
  'expo-router',
  'expo-status-bar',
  'expo-image',
  'expo-font',
  'expo-symbols',
  'expo-haptics',
  'expo-image-picker',
  'expo-media-library',
  '@expo/vector-icons',
  '@expo/ui',
  'react-native-safe-area-context',
  'react-native-gesture-handler',
  'react-native-reanimated',
  'react-native-view-shot',
]);

const OPENPEACH_RN_RUNTIME_PATH = path.resolve(import.meta.dir, './index.ts');

export interface ResolvedProjectAsset {
  /** Absolute read-only path on disk. */
  absolutePath: string;
  /** POSIX-normalized relative path from `projectDir`. */
  relativePath: string;
  /** Lowercase file extension with leading dot (e.g. `.png`, `.svg`, `.ttf`). */
  ext: string;
  /** MIME type (e.g. `image/png`, `image/svg+xml`, `font/ttf`). */
  mimeType: string;
  /** Asset category (`'image'` or `'font'`). */
  kind: ProjectAssetKind;
  /** File size in bytes. */
  bytes: number;
  /** HTTP route mapping under `/assets/project/...`. */
  httpRoute: string;
  /** Base64 data URI (`data:<mimeType>;base64,...`). */
  dataUri: string;
  /** POSIX relative paths of source files that statically referenced this asset. */
  referencedBy: string[];
}

export interface LocalPackageResolution {
  name: string;
  packageDir: string;
  entryPath: string;
  isPureJs: boolean;
}

export interface ResolveProjectOptions {
  /** HTTP route prefix for static assets. Defaults to `'/assets/project'`. */
  httpRoutePrefix?: string;
  /** Whether to eagerly compute base64 data URIs for discovered assets. Defaults to `true`. */
  includeDataUris?: boolean;
  /** Target platform for platform-specific extension resolution. Defaults to `'ios'`. */
  platform?: 'ios' | 'android' | 'web';
}

export interface ResolvedReactNativeProject {
  projectDir: string;
  name: string;
  projectKind: ProjectKind;
  packageJsonPath?: string;
  packageMain?: string;
  entryPath: string;
  /** Optional `index.js` AppRegistry bootstrap file when `entryPath` resolved to `App.*`. */
  registryEntryPath?: string;
  /** Optional Expo Router `_layout.*` file when `projectKind === 'expo-router'`. */
  routerLayoutPath?: string;
  dependencies: Record<string, string>;
  devDependencies: Record<string, string>;
  tsconfigPaths: Record<string, string[]>;
  localPackages: Record<string, LocalPackageResolution>;
  httpRoutePrefix: string;
  assets: ResolvedProjectAsset[];
  /** Lookup table keyed by `httpRoute` (e.g. `/assets/project/assets/hero.png`). */
  assetRouteMap: Record<string, ResolvedProjectAsset>;
  /** Lookup table keyed by `absolutePath`. */
  assetsByAbsolutePath: Record<string, ResolvedProjectAsset>;
  /** All candidate paths inspected while locating the project entry point. */
  checkedPaths: string[];
}

export interface ServedProjectAsset {
  bytes: Uint8Array;
  mimeType: string;
  asset: ResolvedProjectAsset;
}

export interface ProjectResolverPluginOptions {
  /** How static asset `require()`/`import` calls resolve at bundle time. Defaults to `'data-uri'`. */
  assetMode?: StaticAssetMode;
  /** Target platform for platform-specific extensions (`.ios.tsx`, etc.). Defaults to `'ios'`. */
  platform?: 'ios' | 'android' | 'web';
}

export interface BundleResolvedProjectOptions
  extends Omit<BundleReactNativeOptions, 'entryPath'>,
    ResolveProjectOptions,
    ProjectResolverPluginOptions {}

export interface BundledResolvedProject extends BundledReactNativeApp {
  project: ResolvedReactNativeProject;
}

// ============================================================================
// ProjectResolutionError
// ============================================================================

export class ProjectResolutionError extends Error {
  readonly projectDir: string;
  readonly checkedPaths: string[];
  readonly reason: string;

  constructor(projectDir: string, checkedPaths: string[], reason?: string) {
    const resolvedDir = path.resolve(projectDir);
    const deduped = Array.from(new Set(checkedPaths));
    const effectiveReason =
      reason ??
      'Directory has neither a valid package.json entry nor any App.*/index.* entry file.';
    const formattedPaths =
      deduped.length > 0
        ? deduped.map((p) => `  - ${p}`).join('\n')
        : `  - ${resolvedDir}`;

    super(
      `ProjectResolutionError: Could not resolve React Native / Expo project at "${resolvedDir}".\n` +
        `Reason: ${effectiveReason}\n` +
        `Checked candidate paths:\n${formattedPaths}`
    );
    this.name = 'ProjectResolutionError';
    this.projectDir = resolvedDir;
    this.checkedPaths = deduped;
    this.reason = effectiveReason;
    Object.setPrototypeOf(this, ProjectResolutionError.prototype);
  }
}

// ============================================================================
// Internal Helpers (Strictly Read-Only)
// ============================================================================

function toPosix(p: string): string {
  return p.split(path.sep).join('/');
}

function isFile(filePath: string): boolean {
  try {
    return fs.existsSync(filePath) && fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function isDirectory(dirPath: string): boolean {
  try {
    return fs.existsSync(dirPath) && fs.statSync(dirPath).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Strips `//` and `/* ... *\/` comments (outside JSON strings) and trailing commas
 * so real-world `tsconfig.json` files parse reliably.
 */
function parseJsonc(raw: string): unknown {
  let out = '';
  let inString = false;
  let escaped = false;
  let i = 0;

  while (i < raw.length) {
    const ch = raw[i]!;
    const next = raw[i + 1];

    if (inString) {
      out += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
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
      while (i < raw.length && raw[i] !== '\n') i += 1;
      continue;
    }

    if (ch === '/' && next === '*') {
      i += 2;
      while (i < raw.length && !(raw[i] === '*' && raw[i + 1] === '/')) i += 1;
      i += 2;
      continue;
    }

    out += ch;
    i += 1;
  }

  const withoutTrailingCommas = out.replace(/,\s*([}\]])/g, '$1');
  return JSON.parse(withoutTrailingCommas);
}

function readTsconfigPaths(projectDir: string): Record<string, string[]> {
  const tsconfigPath = path.join(projectDir, 'tsconfig.json');
  if (!isFile(tsconfigPath)) return {};
  try {
    const parsed = parseJsonc(fs.readFileSync(tsconfigPath, 'utf8')) as {
      compilerOptions?: { paths?: Record<string, string[]> };
    };
    const paths = parsed?.compilerOptions?.paths;
    if (!paths || typeof paths !== 'object') return {};
    const result: Record<string, string[]> = {};
    for (const [pattern, targets] of Object.entries(paths)) {
      if (Array.isArray(targets)) {
        result[pattern] = targets.filter((t): t is string => typeof t === 'string');
      }
    }
    return result;
  } catch {
    return {};
  }
}

function resolveWithExtensions(
  basePath: string,
  platform: 'ios' | 'android' | 'web' = 'ios',
  checkedPaths?: string[]
): string | null {
  const candidates = [
    basePath,
    `${basePath}.tsx`,
    `${basePath}.ts`,
    `${basePath}.jsx`,
    `${basePath}.js`,
    `${basePath}.${platform}.tsx`,
    `${basePath}.${platform}.ts`,
    `${basePath}.${platform}.jsx`,
    `${basePath}.${platform}.js`,
    `${basePath}.native.tsx`,
    `${basePath}.native.ts`,
    `${basePath}.native.jsx`,
    `${basePath}.native.js`,
    path.join(basePath, 'index.tsx'),
    path.join(basePath, 'index.ts'),
    path.join(basePath, 'index.jsx'),
    path.join(basePath, 'index.js'),
    path.join(basePath, `index.${platform}.tsx`),
    path.join(basePath, `index.${platform}.ts`),
    path.join(basePath, `index.${platform}.jsx`),
    path.join(basePath, `index.${platform}.js`),
  ];

  for (const candidate of candidates) {
    checkedPaths?.push(candidate);
    if (isFile(candidate)) {
      return candidate;
    }
  }
  return null;
}

function resolveTsconfigAlias(
  specifier: string,
  projectDir: string,
  tsconfigPaths: Record<string, string[]>
): string[] {
  const matches: Array<{ specificity: number; targetPath: string }> = [];

  for (const [pattern, targets] of Object.entries(tsconfigPaths)) {
    const starIdx = pattern.indexOf('*');
    if (starIdx === -1) {
      if (specifier === pattern) {
        for (const t of targets) {
          matches.push({ specificity: pattern.length + 1000, targetPath: path.resolve(projectDir, t) });
        }
      }
      continue;
    }

    const prefix = pattern.slice(0, starIdx);
    const suffix = pattern.slice(starIdx + 1);
    if (specifier.startsWith(prefix) && specifier.endsWith(suffix)) {
      const wildcard = specifier.slice(prefix.length, specifier.length - suffix.length);
      for (const t of targets) {
        const replaced = t.includes('*') ? t.replace('*', wildcard) : t;
        matches.push({
          specificity: prefix.length + suffix.length,
          targetPath: path.resolve(projectDir, replaced),
        });
      }
    }
  }

  matches.sort((a, b) => b.specificity - a.specificity);
  return matches.map((m) => m.targetPath);
}

// ============================================================================
// Local `node_modules` Pure-JS Package Resolver
// ============================================================================

function parsePackageSpecifier(specifier: string): { pkgName: string; subpath: string } | null {
  if (!specifier || specifier.startsWith('.') || specifier.startsWith('/') || specifier.startsWith('node:')) {
    return null;
  }
  const parts = specifier.split('/');
  if (specifier.startsWith('@')) {
    if (parts.length < 2) return null;
    return {
      pkgName: `${parts[0]}/${parts[1]}`,
      subpath: parts.slice(2).join('/'),
    };
  }
  return {
    pkgName: parts[0]!,
    subpath: parts.slice(1).join('/'),
  };
}

function extractExportTarget(exportsField: unknown): string | null {
  if (typeof exportsField === 'string') return exportsField;
  if (!exportsField || typeof exportsField !== 'object') return null;

  const obj = exportsField as Record<string, unknown>;
  if ('.' in obj) {
    return extractExportTarget(obj['.']);
  }
  for (const key of ['react-native', 'import', 'default', 'require']) {
    if (key in obj) {
      const target = extractExportTarget(obj[key]);
      if (target) return target;
    }
  }
  return null;
}

/**
 * Resolves a bare package specifier from `<projectDir>/node_modules` if it is
 * a pure-JS package (no `binding.gyp` and a JS/TS entry point).
 */
export function resolveLocalNodeModule(
  projectDir: string,
  specifier: string,
  platform: 'ios' | 'android' | 'web' = 'ios'
): LocalPackageResolution | null {
  const parsed = parsePackageSpecifier(specifier);
  if (!parsed) return null;

  const pkgDir = path.join(path.resolve(projectDir), 'node_modules', parsed.pkgName);
  if (!isDirectory(pkgDir)) return null;

  // Reject native C++/Node-API addon packages
  if (isFile(path.join(pkgDir, 'binding.gyp'))) {
    return null;
  }

  if (parsed.subpath) {
    const subResolved = resolveWithExtensions(path.join(pkgDir, parsed.subpath), platform);
    if (subResolved && PURE_JS_EXT_REGEX.test(subResolved)) {
      return {
        name: parsed.pkgName,
        packageDir: pkgDir,
        entryPath: subResolved,
        isPureJs: true,
      };
    }
    return null;
  }

  const pkgJsonPath = path.join(pkgDir, 'package.json');
  const candidateEntries: string[] = [];

  if (isFile(pkgJsonPath)) {
    try {
      const pkgJson = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8')) as {
        'react-native'?: string;
        module?: string;
        main?: string;
        exports?: unknown;
      };
      if (typeof pkgJson['react-native'] === 'string') candidateEntries.push(pkgJson['react-native']);
      if (typeof pkgJson.module === 'string') candidateEntries.push(pkgJson.module);
      const exportTarget = extractExportTarget(pkgJson.exports);
      if (exportTarget) candidateEntries.push(exportTarget);
      if (typeof pkgJson.main === 'string') candidateEntries.push(pkgJson.main);
    } catch {
      // Fall through to index.* lookup
    }
  }
  candidateEntries.push('index.js', 'index.mjs', 'index.cjs', 'index.ts', 'index.tsx');

  for (const relEntry of candidateEntries) {
    const resolved = resolveWithExtensions(path.resolve(pkgDir, relEntry), platform);
    if (resolved && PURE_JS_EXT_REGEX.test(resolved)) {
      return {
        name: parsed.pkgName,
        packageDir: pkgDir,
        entryPath: resolved,
        isPureJs: true,
      };
    }
  }

  return null;
}

function discoverLocalNodeModules(
  projectDir: string,
  dependencies: Record<string, string>,
  platform: 'ios' | 'android' | 'web'
): Record<string, LocalPackageResolution> {
  const result: Record<string, LocalPackageResolution> = {};
  const nodeModulesDir = path.join(projectDir, 'node_modules');
  if (!isDirectory(nodeModulesDir)) return result;

  const candidateNames = new Set<string>(Object.keys(dependencies));
  try {
    for (const entry of fs.readdirSync(nodeModulesDir, { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue;
      if (entry.name.startsWith('@') && entry.isDirectory()) {
        const scopeDir = path.join(nodeModulesDir, entry.name);
        for (const sub of fs.readdirSync(scopeDir, { withFileTypes: true })) {
          if (!sub.name.startsWith('.')) {
            candidateNames.add(`${entry.name}/${sub.name}`);
          }
        }
      } else {
        candidateNames.add(entry.name);
      }
    }
  } catch {
    // Ignore unreadable node_modules entries
  }

  for (const name of candidateNames) {
    if (CORE_SHIMMED_PACKAGES.has(name)) continue;
    const resolved = resolveLocalNodeModule(projectDir, name, platform);
    if (resolved) {
      result[name] = resolved;
    }
  }

  return result;
}

// ============================================================================
// Static Asset Discovery & HTTP Serving
// ============================================================================

function normalizeHttpPrefix(prefix: string): string {
  const trimmed = prefix.trim().replace(/\/+$/, '');
  if (!trimmed) return DEFAULT_ASSET_HTTP_PREFIX;
  return trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
}

function safeRealpath(p: string): string {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}

export function buildStaticAssetRecord(
  projectDir: string,
  absolutePath: string,
  httpRoutePrefix = DEFAULT_ASSET_HTTP_PREFIX,
  includeDataUris = true,
  referencedBy: string[] = []
): ResolvedProjectAsset | null {
  if (!isFile(absolutePath)) return null;
  const ext = path.extname(absolutePath).toLowerCase();
  const meta = STATIC_ASSET_MIME_TYPES[ext];
  if (!meta) return null;

  const resolvedProject = safeRealpath(projectDir);
  const resolvedFile = safeRealpath(absolutePath);
  const rel = toPosix(path.relative(resolvedProject, resolvedFile));
  const safeRel = rel.startsWith('..') ? path.basename(resolvedFile) : rel;
  const prefix = normalizeHttpPrefix(httpRoutePrefix);
  const encodedRel = safeRel
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
  const httpRoute = `${prefix}/${encodedRel}`;

  const rawBuf = fs.readFileSync(resolvedFile);
  const dataUri = includeDataUris
    ? `data:${meta.mimeType};base64,${rawBuf.toString('base64')}`
    : '';

  return {
    absolutePath: path.resolve(absolutePath),
    relativePath: safeRel,
    ext,
    mimeType: meta.mimeType,
    kind: meta.kind,
    bytes: rawBuf.byteLength,
    httpRoute,
    dataUri,
    referencedBy: Array.from(new Set(referencedBy)).sort(),
  };
}

function walkFiles(dir: string, predicate: (fullPath: string) => boolean, out: string[] = []): string[] {
  if (!isDirectory(dir)) return out;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }

  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (IGNORED_DIRS.has(entry.name) || entry.name.startsWith('.')) continue;
      walkFiles(path.join(dir, entry.name), predicate, out);
    } else if (entry.isFile()) {
      const fullPath = path.join(dir, entry.name);
      if (predicate(fullPath)) {
        out.push(fullPath);
      }
    }
  }
  return out;
}

const STATIC_REQUIRE_REGEX = /\brequire\(\s*(['"`])([^'"`]+)\1\s*\)/g;
const STATIC_IMPORT_REGEX = /\bimport\s+(?:[\s\S]*?\s+from\s+)?(['"`])([^'"`]+)\1/g;

function discoverProjectAssets(
  projectDir: string,
  tsconfigPaths: Record<string, string[]>,
  httpRoutePrefix: string,
  includeDataUris: boolean
): {
  assets: ResolvedProjectAsset[];
  assetRouteMap: Record<string, ResolvedProjectAsset>;
  assetsByAbsolutePath: Record<string, ResolvedProjectAsset>;
} {
  const refMap = new Map<string, Set<string>>();

  // 1. Scan all project source files for static require() / import of asset files
  const sourceFiles = walkFiles(projectDir, (f) => SOURCE_FILE_EXT_REGEX.test(f));
  for (const srcFile of sourceFiles) {
    let contents: string;
    try {
      contents = fs.readFileSync(srcFile, 'utf8');
    } catch {
      continue;
    }

    const srcRel = toPosix(path.relative(projectDir, srcFile));
    const srcDir = path.dirname(srcFile);
    const specifiers: string[] = [];

    for (const match of contents.matchAll(STATIC_REQUIRE_REGEX)) {
      if (match[2]) specifiers.push(match[2]);
    }
    for (const match of contents.matchAll(STATIC_IMPORT_REGEX)) {
      if (match[2]) specifiers.push(match[2]);
    }

    for (const spec of specifiers) {
      if (!STATIC_ASSET_EXT_REGEX.test(spec)) continue;

      let resolvedAssetPath: string | null = null;
      if (spec.startsWith('./') || spec.startsWith('../')) {
        const candidate = path.resolve(srcDir, spec);
        if (isFile(candidate)) resolvedAssetPath = candidate;
      } else {
        const aliasTargets = resolveTsconfigAlias(spec, projectDir, tsconfigPaths);
        for (const target of aliasTargets) {
          if (isFile(target)) {
            resolvedAssetPath = target;
            break;
          }
        }
      }

      if (resolvedAssetPath) {
        let refs = refMap.get(resolvedAssetPath);
        if (!refs) {
          refs = new Set<string>();
          refMap.set(resolvedAssetPath, refs);
        }
        refs.add(srcRel);
      }
    }
  }

  // 2. Scan conventional static asset directories (`assets`, `images`, `fonts`, `src/assets`, etc.)
  const assetDirCandidates = [
    path.join(projectDir, 'assets'),
    path.join(projectDir, 'images'),
    path.join(projectDir, 'fonts'),
    path.join(projectDir, 'src/assets'),
    path.join(projectDir, 'src/images'),
    path.join(projectDir, 'src/fonts'),
  ];
  for (const assetDir of assetDirCandidates) {
    const found = walkFiles(assetDir, (f) => STATIC_ASSET_EXT_REGEX.test(f));
    for (const f of found) {
      const abs = path.resolve(f);
      if (!refMap.has(abs)) {
        refMap.set(abs, new Set<string>());
      }
    }
  }

  const assets: ResolvedProjectAsset[] = [];
  const assetRouteMap: Record<string, ResolvedProjectAsset> = {};
  const assetsByAbsolutePath: Record<string, ResolvedProjectAsset> = {};

  for (const [absPath, refs] of refMap.entries()) {
    const record = buildStaticAssetRecord(
      projectDir,
      absPath,
      httpRoutePrefix,
      includeDataUris,
      Array.from(refs)
    );
    if (!record) continue;
    assets.push(record);
    assetRouteMap[record.httpRoute] = record;
    assetsByAbsolutePath[record.absolutePath] = record;
  }

  assets.sort((a, b) => a.relativePath.localeCompare(b.relativePath));
  return { assets, assetRouteMap, assetsByAbsolutePath };
}

/**
 * Resolves an HTTP request pathname (e.g. `/assets/project/assets/hero.png`)
 * to raw asset bytes and MIME type without mutating the external project directory.
 */
export function serveProjectAsset(
  resolved: ResolvedReactNativeProject,
  requestPathname: string
): ServedProjectAsset | null {
  const cleanPath = requestPathname.split('?')[0]?.split('#')[0] ?? '';
  let asset = resolved.assetRouteMap[cleanPath];

  if (!asset) {
    try {
      const decoded = decodeURIComponent(cleanPath);
      const prefix = `${resolved.httpRoutePrefix}/`;
      if (decoded.startsWith(prefix)) {
        const rel = decoded.slice(prefix.length);
        asset = resolved.assets.find((a) => a.relativePath === rel);
      }
    } catch {
      return null;
    }
  }

  if (!asset || !isFile(asset.absolutePath)) return null;
  const bytes = new Uint8Array(fs.readFileSync(asset.absolutePath));
  return {
    bytes,
    mimeType: asset.mimeType,
    asset,
  };
}

// ============================================================================
// Universal Project Resolver
// ============================================================================

/**
 * Inspects any arbitrary React Native / Expo project directory, auto-detecting
 * its entry point, `tsconfig.json` aliases, local pure-JS `node_modules`, and
 * static image/font assets without mutating the target directory.
 */
export function resolveReactNativeProject(
  projectDir: string,
  options: ResolveProjectOptions = {}
): ResolvedReactNativeProject {
  const resolvedDir = path.resolve(projectDir);
  const platform = options.platform ?? 'ios';
  const httpRoutePrefix = normalizeHttpPrefix(options.httpRoutePrefix ?? DEFAULT_ASSET_HTTP_PREFIX);
  const includeDataUris = options.includeDataUris ?? true;
  const checkedPaths: string[] = [];

  if (!isDirectory(resolvedDir)) {
    checkedPaths.push(resolvedDir);
    throw new ProjectResolutionError(
      resolvedDir,
      checkedPaths,
      'Project directory does not exist or is not a directory.'
    );
  }

  // 1. Inspect package.json (optional for bare App.tsx/App.js directories)
  const packageJsonPath = path.join(resolvedDir, 'package.json');
  checkedPaths.push(packageJsonPath);
  const hasPackageJson = isFile(packageJsonPath);

  let pkgName = path.basename(resolvedDir);
  let packageMain: string | undefined;
  let dependencies: Record<string, string> = {};
  let devDependencies: Record<string, string> = {};

  if (hasPackageJson) {
    try {
      const parsed = JSON.parse(fs.readFileSync(packageJsonPath, 'utf8')) as {
        name?: string;
        main?: string;
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
      };
      if (typeof parsed.name === 'string' && parsed.name.trim()) {
        pkgName = parsed.name.trim();
      }
      if (typeof parsed.main === 'string' && parsed.main.trim()) {
        packageMain = parsed.main.trim();
      }
      if (parsed.dependencies && typeof parsed.dependencies === 'object') {
        dependencies = { ...parsed.dependencies };
      }
      if (parsed.devDependencies && typeof parsed.devDependencies === 'object') {
        devDependencies = { ...parsed.devDependencies };
      }
    } catch (err) {
      throw new ProjectResolutionError(
        resolvedDir,
        checkedPaths,
        `Failed to parse package.json: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  // 2. Detect project kind & resolve entry point
  let entryPath: string | null = null;
  let routerLayoutPath: string | undefined;
  let registryEntryPath: string | undefined;

  const isExpoRouterMain =
    packageMain === 'expo-router/entry' || Boolean(packageMain?.startsWith('expo-router/'));
  const isExpoAppEntryMain =
    packageMain === 'node_modules/expo/AppEntry.js' ||
    packageMain === 'expo/AppEntry' ||
    packageMain === 'expo/AppEntry.js';

  if (isExpoRouterMain) {
    const routerCandidates = [
      'src/app/(tabs)/index.tsx',
      'src/app/(tabs)/index.ts',
      'src/app/(tabs)/index.jsx',
      'src/app/(tabs)/index.js',
      'src/app/index.tsx',
      'src/app/index.ts',
      'src/app/index.jsx',
      'src/app/index.js',
      'app/(tabs)/index.tsx',
      'app/(tabs)/index.ts',
      'app/(tabs)/index.jsx',
      'app/(tabs)/index.js',
      'app/index.tsx',
      'app/index.ts',
      'app/index.jsx',
      'app/index.js',
    ];
    for (const rel of routerCandidates) {
      const abs = path.join(resolvedDir, rel);
      checkedPaths.push(abs);
      if (isFile(abs)) {
        entryPath = abs;
        break;
      }
    }

    const layoutCandidates = [
      'src/app/_layout.tsx',
      'src/app/_layout.ts',
      'src/app/_layout.jsx',
      'src/app/_layout.js',
      'app/_layout.tsx',
      'app/_layout.ts',
      'app/_layout.jsx',
      'app/_layout.js',
    ];
    for (const rel of layoutCandidates) {
      const abs = path.join(resolvedDir, rel);
      if (isFile(abs)) {
        routerLayoutPath = abs;
        break;
      }
    }
  } else if (packageMain && !isExpoAppEntryMain) {
    const mainBase = path.resolve(resolvedDir, packageMain);
    entryPath = resolveWithExtensions(mainBase, platform, checkedPaths);
  }

  // Standard App.* / index.* fallback resolution (also handles Expo AppEntry.js and projects without `main`)
  if (!entryPath) {
    const standardCandidates = [
      'App.tsx',
      'App.ts',
      'App.jsx',
      'App.js',
      'src/App.tsx',
      'src/App.ts',
      'src/App.jsx',
      'src/App.js',
      'index.tsx',
      'index.ts',
      'index.jsx',
      'index.js',
      'src/index.tsx',
      'src/index.ts',
      'src/index.jsx',
      'src/index.js',
    ];
    for (const rel of standardCandidates) {
      const abs = path.join(resolvedDir, rel);
      checkedPaths.push(abs);
      if (isFile(abs)) {
        entryPath = abs;
        break;
      }
    }
  }

  if (!entryPath) {
    const reason = !hasPackageJson
      ? 'Directory contains neither package.json nor any App.*/index.* entry file.'
      : packageMain
        ? `package.json "main" ("${packageMain}") could not be resolved and no fallback App.*/index.* entry file was found.`
        : 'package.json has no resolvable "main" and no App.*/index.* entry file was found.';
    throw new ProjectResolutionError(resolvedDir, checkedPaths, reason);
  }

  // Record AppRegistry bootstrap `index.*` if entryPath is `App.*`
  if (/^App\.(tsx?|jsx?)$/i.test(path.basename(entryPath))) {
    for (const rel of ['index.js', 'index.ts', 'index.tsx', 'index.jsx']) {
      const abs = path.join(resolvedDir, rel);
      if (isFile(abs)) {
        registryEntryPath = abs;
        break;
      }
    }
  }

  const allDeps = { ...dependencies, ...devDependencies };
  const projectKind: ProjectKind = isExpoRouterMain
    ? 'expo-router'
    : 'expo' in allDeps || isExpoAppEntryMain
      ? 'expo'
      : 'react-native' in allDeps
        ? 'react-native-cli'
        : 'bare-rn';

  const tsconfigPaths = readTsconfigPaths(resolvedDir);
  const localPackages = discoverLocalNodeModules(resolvedDir, allDeps, platform);
  const { assets, assetRouteMap, assetsByAbsolutePath } = discoverProjectAssets(
    resolvedDir,
    tsconfigPaths,
    httpRoutePrefix,
    includeDataUris
  );

  return {
    projectDir: resolvedDir,
    name: pkgName,
    projectKind,
    packageJsonPath: hasPackageJson ? packageJsonPath : undefined,
    packageMain,
    entryPath,
    registryEntryPath,
    routerLayoutPath,
    dependencies,
    devDependencies,
    tsconfigPaths,
    localPackages,
    httpRoutePrefix,
    assets,
    assetRouteMap,
    assetsByAbsolutePath,
    checkedPaths,
  };
}

// ============================================================================
// Metro-Compatible Universal Project Bundler Plugin
// ============================================================================

const SF_PHOTO_PATH =
  'M 3.0 3.0 L 15.0 3.0 C 16.1 3.0 17.0 3.9 17.0 5.0 L 17.0 13.0 C 17.0 14.1 16.1 15.0 15.0 15.0 L 3.0 15.0 C 1.9 15.0 1.0 14.1 1.0 13.0 L 1.0 5.0 C 1.0 3.9 1.9 3.0 3.0 3.0 Z ' +
  'M 3.0 4.3 C 2.61 4.3 2.3 4.61 2.3 5.0 L 2.3 11.4 L 4.9 9.1 C 5.25 8.8 5.75 8.8 6.1 9.1 L 7.4 10.3 L 10.7 7.1 C 11.1 6.72 11.72 6.72 12.1 7.12 L 15.7 10.8 L 15.7 5.0 C 15.7 4.61 15.39 4.3 15.0 4.3 Z ' +
  'M 5.6 5.5 C 6.43 5.5 7.1 6.17 7.1 7.0 C 7.1 7.83 6.43 8.5 5.6 8.5 C 4.77 8.5 4.1 7.83 4.1 7.0 C 4.1 6.17 4.77 5.5 5.6 5.5 Z';

const VECTOR_ICON_FAMILIES = [
  'AntDesign',
  'Entypo',
  'EvilIcons',
  'Feather',
  'FontAwesome',
  'FontAwesome5',
  'FontAwesome6',
  'Foundation',
  'Ionicons',
  'MaterialCommunityIcons',
  'MaterialIcons',
  'Octicons',
  'SimpleLineIcons',
  'Zocial',
] as const;

function buildVectorIconsModuleSource(familyHint?: string): string {
  const familyExports = VECTOR_ICON_FAMILIES.map(
    (fam) => `export const ${fam} = createIconComponent(${JSON.stringify(fam)});`
  ).join('\n');

  return `
import React from 'react';
import { View } from ${JSON.stringify(OPENPEACH_RN_RUNTIME_PATH)};

function createIconComponent(family) {
  function VectorIcon(props = {}) {
    const size = props.size ?? 18;
    const name = props.name ?? 'icon';
    const flatStyle = Array.isArray(props.style)
      ? Object.assign({}, ...props.style.filter(Boolean))
      : (props.style || {});
    return React.createElement(View, {
      testID: props.testID ?? ('vector-icon-' + family.toLowerCase() + '-' + name),
      accessibilityLabel: props.accessibilityLabel ?? (family + ':' + name),
      style: {
        width: size,
        height: size,
        color: props.color ?? '#000000',
        ...flatStyle,
      },
    });
  }
  VectorIcon.displayName = family;
  return VectorIcon;
}

${familyExports}
const DefaultIcon = createIconComponent(${JSON.stringify(familyHint ?? 'VectorIcon')});
export default DefaultIcon;
`;
}

/**
 * Creates a `BunPlugin` that resolves:
 *  - Static assets (`.png`, `.jpg`, `.jpeg`, `.webp`, `.svg`, `.ttf`, `.otf`) into data URIs or `/assets/project/...` routes
 *  - `tsconfig.json` path aliases (e.g. `@/*`, `@/assets/*`) with platform-specific extensions
 *  - `@expo/vector-icons` (and subpaths) and `expo-status-bar` cleanly
 *  - Common Expo / RN community adapters (`expo-image`, `expo-font`, `expo-symbols`, `react-native-safe-area-context`, etc.)
 *  - Local `node_modules` pure-JS packages
 */
export function createProjectResolverPlugin(
  resolved: ResolvedReactNativeProject,
  options: ProjectResolverPluginOptions = {}
): BunPlugin {
  const assetMode: StaticAssetMode = options.assetMode ?? 'data-uri';
  const platform = options.platform ?? 'ios';

  const getOrCreateAsset = (absPath: string): ResolvedProjectAsset | null => {
    const existing = resolved.assetsByAbsolutePath[absPath];
    if (existing) {
      if (assetMode === 'data-uri' && !existing.dataUri) {
        const refreshed = buildStaticAssetRecord(
          resolved.projectDir,
          absPath,
          resolved.httpRoutePrefix,
          true,
          existing.referencedBy
        );
        if (refreshed) {
          resolved.assetsByAbsolutePath[absPath] = refreshed;
          resolved.assetRouteMap[refreshed.httpRoute] = refreshed;
          return refreshed;
        }
      }
      return existing;
    }

    const created = buildStaticAssetRecord(
      resolved.projectDir,
      absPath,
      resolved.httpRoutePrefix,
      assetMode !== 'http-route'
    );
    if (!created) return null;
    resolved.assetsByAbsolutePath[absPath] = created;
    resolved.assetRouteMap[created.httpRoute] = created;
    resolved.assets.push(created);
    return created;
  };

  return {
    name: 'openpeach-rn-project-resolver',
    setup(build) {
      // 1. expo-status-bar
      build.onResolve({ filter: /^expo-status-bar$/ }, () => ({
        path: 'expo-status-bar',
        namespace: 'openpeach-project-adapter',
      }));

      // 2. @expo/vector-icons and subpaths (e.g. @expo/vector-icons/Ionicons)
      build.onResolve({ filter: /^@expo\/vector-icons(\/.*)?$/ }, (args) => ({
        path: args.path,
        namespace: 'openpeach-project-adapter',
      }));

      // 3. Common Expo / RN ecosystem adapters (aligned with stickersmash-runner.ts)
      build.onResolve(
        {
          filter:
            /^(react-native-safe-area-context|expo-image|expo-font|expo-symbols|@expo\/ui(\/.*)?|expo-image-picker|expo-media-library|expo-haptics|react-native-gesture-handler|react-native-reanimated|react-native-view-shot)$/,
        },
        (args) => ({
          path: args.path.startsWith('@expo/ui') ? '@expo/ui' : args.path,
          namespace: 'openpeach-project-adapter',
        })
      );

      // 4. @expo/material-symbols/*.xml
      build.onResolve({ filter: /^@expo\/material-symbols\// }, (args) => ({
        path: args.path,
        namespace: 'openpeach-project-asset-literal',
      }));

      build.onLoad({ filter: /.*/, namespace: 'openpeach-project-asset-literal' }, (args) => ({
        contents: `export default ${JSON.stringify(args.path)};`,
        loader: 'js',
      }));

      // 5. Adapter module loaders
      build.onLoad({ filter: /.*/, namespace: 'openpeach-project-adapter' }, (args) => {
        if (args.path === 'expo-status-bar') {
          return {
            contents: `
              import React from 'react';
              import { StatusBar as RNStatusBar } from ${JSON.stringify(OPENPEACH_RN_RUNTIME_PATH)};
              export function StatusBar(props = {}) {
                return React.createElement(RNStatusBar, props);
              }
              export function setStatusBarStyle(_style, _animated) {}
              export function setStatusBarHidden(_hidden, _animation) {}
              export function setStatusBarBackgroundColor(_color, _animated) {}
              export function setStatusBarNetworkActivityIndicatorVisible(_visible) {}
              export function setStatusBarTranslucent(_translucent) {}
              export default {
                StatusBar,
                setStatusBarStyle,
                setStatusBarHidden,
                setStatusBarBackgroundColor,
                setStatusBarNetworkActivityIndicatorVisible,
                setStatusBarTranslucent,
              };
            `,
            loader: 'js',
          };
        }

        if (args.path === '@expo/vector-icons' || args.path.startsWith('@expo/vector-icons/')) {
          const subpath = args.path.includes('/') ? args.path.split('/').slice(2).join('/') : undefined;
          return {
            contents: buildVectorIconsModuleSource(subpath || undefined),
            loader: 'js',
          };
        }

        switch (args.path) {
          case 'react-native-safe-area-context':
            return {
              contents: `
                import React from 'react';
                import { View, StyleSheet } from ${JSON.stringify(OPENPEACH_RN_RUNTIME_PATH)};
                export function SafeAreaView(props = {}) {
                  const flat = StyleSheet.flatten(props.style);
                  return React.createElement(View, {
                    ...props,
                    testID: props.testID ?? 'safe-area-view',
                    style: { paddingTop: 62, paddingBottom: 34, ...flat },
                  });
                }
                export function SafeAreaProvider(props = {}) {
                  return React.createElement(View, props);
                }
                export function useSafeAreaInsets() {
                  return { top: 62, bottom: 34, left: 0, right: 0 };
                }
              `,
              loader: 'js',
            };

          case 'expo-image':
            return {
              contents: `
                import React from 'react';
                import { Image as RNImage } from ${JSON.stringify(OPENPEACH_RN_RUNTIME_PATH)};
                export function Image(props = {}) {
                  return React.createElement(RNImage, {
                    ...props,
                    contentFit: props.contentFit ?? 'cover',
                  });
                }
                export default { Image };
              `,
              loader: 'js',
            };

          case 'expo-font':
            return {
              contents: `
                const loadedFonts = new Map();
                export async function loadAsync(fontMap) {
                  if (fontMap && typeof fontMap === 'object') {
                    for (const [name, src] of Object.entries(fontMap)) {
                      loadedFonts.set(name, src);
                    }
                  }
                }
                export function isLoaded(name) {
                  return loadedFonts.has(name);
                }
                export function isLoading(_name) {
                  return false;
                }
                export function useFonts(fontMap) {
                  if (fontMap && typeof fontMap === 'object') {
                    for (const [name, src] of Object.entries(fontMap)) {
                      loadedFonts.set(name, src);
                    }
                  }
                  return [true, null];
                }
                export default { loadAsync, isLoaded, isLoading, useFonts };
              `,
              loader: 'js',
            };

          case 'expo-symbols':
            return {
              contents: `
                import React from 'react';
                import { View } from ${JSON.stringify(OPENPEACH_RN_RUNTIME_PATH)};
                const PHOTO_SVG = ${JSON.stringify(SF_PHOTO_PATH)};
                export function SymbolView(props = {}) {
                  const size = props.size ?? 18;
                  const color = props.tintColor ?? '#25292e';
                  const nameObj = typeof props.name === 'string'
                    ? props.name
                    : (props.name?.ios ?? props.name?.web ?? 'photo');
                  return React.createElement(View, {
                    testID: props.testID ?? ('symbol-' + nameObj),
                    svgPath: nameObj === 'photo' || nameObj === 'image' ? PHOTO_SVG : undefined,
                    style: { width: size, height: size, color, ...(props.style || {}) },
                  });
                }
              `,
              loader: 'js',
            };

          case '@expo/ui':
            return {
              contents: `
                import React from 'react';
                import { View, Pressable, Text } from ${JSON.stringify(OPENPEACH_RN_RUNTIME_PATH)};
                export function BottomSheet(props = {}) {
                  if (!props.isPresented) return null;
                  return React.createElement(View, {
                    testID: 'expo-bottom-sheet',
                    style: { backgroundColor: props.containerColor ?? '#25292e' },
                  }, props.children);
                }
                export function RNHostView(props = {}) {
                  return React.createElement(View, { testID: 'expo-rn-host-view' }, props.children);
                }
                export function Host(props = {}) {
                  return React.createElement(View, { testID: 'expo-ui-host', style: props.style }, props.children);
                }
                export function Button(props = {}) {
                  return React.createElement(
                    Pressable,
                    { testID: props.testID ?? 'expo-ui-button', onPress: props.onPress, style: props.style },
                    props.label ? React.createElement(Text, null, props.label) : props.children
                  );
                }
                export function buttonStyle(v) { return { buttonStyle: v }; }
                export function controlSize(v) { return { controlSize: v }; }
                export function foregroundStyle(v) { return { foregroundStyle: v }; }
                export function tint(v) { return { tint: v }; }
                export default { BottomSheet, RNHostView, Host, Button, buttonStyle, controlSize, foregroundStyle, tint };
              `,
              loader: 'js',
            };

          case 'expo-image-picker':
            return {
              contents: `
                export async function launchImageLibraryAsync() {
                  return { canceled: true, assets: null };
                }
                export default { launchImageLibraryAsync };
              `,
              loader: 'js',
            };

          case 'expo-media-library':
            return {
              contents: `
                export function usePermissions() {
                  return [{ granted: true, status: 'granted' }, async () => ({ granted: true })];
                }
                export const Asset = {
                  async create(uri) { return { id: 'asset-1', uri }; },
                };
                export default { usePermissions, Asset };
              `,
              loader: 'js',
            };

          case 'expo-haptics':
            return {
              contents: `
                import { NativeModules } from ${JSON.stringify(OPENPEACH_RN_RUNTIME_PATH)};
                export const NotificationFeedbackType = {
                  Success: 'success',
                  Warning: 'warning',
                  Error: 'error',
                };
                export const ImpactFeedbackStyle = {
                  Light: 'light',
                  Medium: 'medium',
                  Heavy: 'heavy',
                  Soft: 'soft',
                  Rigid: 'rigid',
                };
                export async function notificationAsync(type = 'success') {
                  return NativeModules.ExpoHaptics?.notificationAsync?.(type);
                }
                export async function impactAsync(style = 'medium') {
                  return NativeModules.ExpoHaptics?.impactAsync?.(style);
                }
                export async function selectionAsync() {
                  return NativeModules.ExpoHaptics?.selectionAsync?.();
                }
                export default {
                  NotificationFeedbackType,
                  ImpactFeedbackStyle,
                  notificationAsync,
                  impactAsync,
                  selectionAsync,
                };
              `,
              loader: 'js',
            };

          case 'react-native-gesture-handler':
            return {
              contents: `
                export function GestureDetector(props = {}) {
                  return props.children ?? null;
                }
                export function usePanGesture(cfg) { return { type: 'pan', cfg }; }
                export function useTapGesture(cfg) { return { type: 'tap', cfg }; }
                export function useSimultaneousGestures(...gestures) {
                  return { type: 'simultaneous', gestures };
                }
                export default { GestureDetector, usePanGesture, useTapGesture, useSimultaneousGestures };
              `,
              loader: 'js',
            };

          case 'react-native-reanimated':
            return {
              contents: `
                import { View, Text, Image } from ${JSON.stringify(OPENPEACH_RN_RUNTIME_PATH)};
                export function clamp(val, min, max) { return Math.min(Math.max(val, min), max); }
                export function useSharedValue(initial) {
                  let current = initial;
                  return {
                    get value() { return current; },
                    set value(v) { current = v; },
                    get() { return current; },
                    set(v) { current = v; },
                  };
                }
                export function useAnimatedStyle(fn) { return fn(); }
                export function withSpring(val) { return val; }
                const Animated = { View, Text, Image };
                export default Animated;
              `,
              loader: 'js',
            };

          case 'react-native-view-shot':
            return {
              contents: `
                export async function captureRef() {
                  return 'file:///tmp/openpeach-capture.png';
                }
                export default { captureRef };
              `,
              loader: 'js',
            };

          default:
            return {
              contents: `export default {};`,
              loader: 'js',
            };
        }
      });

      // 6. tsconfig.json path aliases (covers both assets like `@/assets/*` and source modules like `@/*`)
      if (Object.keys(resolved.tsconfigPaths).length > 0) {
        build.onResolve({ filter: /^[^./]/ }, (args) => {
          const targets = resolveTsconfigAlias(args.path, resolved.projectDir, resolved.tsconfigPaths);
          for (const target of targets) {
            if (STATIC_ASSET_EXT_REGEX.test(target) && isFile(target)) {
              return { path: target, namespace: 'openpeach-project-static-asset' };
            }
            const codeTarget = resolveWithExtensions(target, platform);
            if (codeTarget) {
              return { path: codeTarget };
            }
          }
          return undefined;
        });
      }

      // 7. Static asset require() / import (.png, .jpg, .jpeg, .webp, .svg, .ttf, .otf)
      build.onResolve({ filter: STATIC_ASSET_EXT_REGEX }, (args) => {
        if (args.namespace === 'openpeach-project-static-asset') return undefined;
        let absPath: string | null = null;
        if (args.path.startsWith('./') || args.path.startsWith('../')) {
          const candidate = path.resolve(args.resolveDir, args.path);
          if (isFile(candidate)) absPath = candidate;
        } else if (path.isAbsolute(args.path) && isFile(args.path)) {
          absPath = args.path;
        }
        if (absPath) {
          return { path: absPath, namespace: 'openpeach-project-static-asset' };
        }
        return undefined;
      });

      build.onLoad({ filter: /.*/, namespace: 'openpeach-project-static-asset' }, (args) => {
        const asset = getOrCreateAsset(args.path);
        if (!asset) {
          throw new Error(`openpeach-rn-project-resolver: static asset not found: ${args.path}`);
        }
        if (assetMode === 'http-route') {
          return {
            contents: `module.exports = ${JSON.stringify(asset.httpRoute)};`,
            loader: 'js',
          };
        }
        if (assetMode === 'descriptor') {
          return {
            contents: `module.exports = ${JSON.stringify({
              uri: asset.httpRoute,
              httpRoute: asset.httpRoute,
              dataUri: asset.dataUri,
              relativePath: asset.relativePath,
              mimeType: asset.mimeType,
              kind: asset.kind,
              bytes: asset.bytes,
            })};`,
            loader: 'js',
          };
        }
        // Default: 'data-uri'
        return {
          contents: `module.exports = ${JSON.stringify(asset.dataUri)};`,
          loader: 'js',
        };
      });

      // 8. Local project `node_modules` pure-JS package resolution
      build.onResolve({ filter: /^[^./]/ }, (args) => {
        const parsed = parsePackageSpecifier(args.path);
        if (!parsed || CORE_SHIMMED_PACKAGES.has(parsed.pkgName)) {
          return undefined;
        }
        const localPkg = resolveLocalNodeModule(resolved.projectDir, args.path, platform);
        if (localPkg) {
          return { path: localPkg.entryPath };
        }
        return undefined;
      });
    },
  };
}

/**
 * Convenience helper that resolves any arbitrary RN/Expo project directory and
 * bundles it via `bundleReactNativeApp` with `createProjectResolverPlugin` +
 * `createMetroCompatPlugin`. Never mutates the target project directory.
 */
export async function bundleResolvedReactNativeProject(
  projectDirOrResolved: string | ResolvedReactNativeProject,
  options: BundleResolvedProjectOptions = {}
): Promise<BundledResolvedProject> {
  const project =
    typeof projectDirOrResolved === 'string'
      ? resolveReactNativeProject(projectDirOrResolved, options)
      : projectDirOrResolved;

  const resolverPlugin = createProjectResolverPlugin(project, {
    assetMode: options.assetMode,
    platform: options.platform,
  });

  const bundled = await bundleReactNativeApp({
    entryPath: project.entryPath,
    outDir: options.outDir,
    aliases: options.aliases,
    minify: options.minify,
    plugins: [resolverPlugin, ...(options.plugins ?? [])],
  });

  return {
    ...bundled,
    project,
  };
}
