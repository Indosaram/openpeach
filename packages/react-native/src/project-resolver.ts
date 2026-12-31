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
import { resolvePackageRoot } from '../../core/src/package-paths.ts';
import {
  classifyNativeSources,
  parseExpoModuleConfig,
  parsePodspecSources,
  type ClassifiedNativeSources,
  type ParsedExpoModuleConfig,
  type ParsedPodspec,
} from '../../core/src/native-package-builder.ts';
import {
  bundleReactNativeApp,
  type BundleReactNativeOptions,
  type BundledReactNativeApp,
} from './bundler.ts';
import {
  hasTurboExpoModuleBinding,
  listTurboExpoModulePackages,
} from './turbomodule-resolver.ts';
import { referencedSfSymbolNames, sfSymbolGlyph, sfSymbolGlyphs } from './runtime/generated/sf-symbols.ts';
import {
  expoVectorIconsRange,
  generatedVectorIconFont,
  generatedVectorIconVersion,
  readVectorIconFont,
  sourceStringLiterals,
  vectorIconFamilySources,
  type VectorIconFont,
} from './runtime/vector-icon-glyphs.ts';
import { IOS_SWIFTUI_BUTTON_MEASUREMENT } from '../../core/src/device-presets.ts';
import type {
  ExpoRouterLayoutEntry,
  ExpoRouterManifest,
  ExpoRouterPresentation,
  ExpoRouterRouteEntry,
  ExpoRouterScreenOptions,
  ExpoRouterSegment,
} from './runtime/expo-router.ts';

export type {
  ExpoRouterLayoutEntry,
  ExpoRouterManifest,
  ExpoRouterPresentation,
  ExpoRouterRouteEntry,
  ExpoRouterScreenOptions,
  ExpoRouterSegment,
} from './runtime/expo-router.ts';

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

/**
 * Pure-JS UI libraries whose adapters are replaced by the real package when the project has it
 * installed: they draw with RN primitives and Animated, which the runtime implements. Native-backed
 * pieces stay adapted: @react-navigation/native-stack and expo-router's stacks and tabs draw UIKit
 * views (react-native-screens), which the adapters render from measured iOS values.
 */
const REAL_JS_UI_PACKAGES = new Set([
  'react-native-paper',
  '@react-navigation/native',
  '@react-navigation/core',
  '@react-navigation/elements',
  '@react-navigation/stack',
  '@react-navigation/bottom-tabs',
  '@tanstack/react-query',
]);

/** Core modules handled by OpenPeach's runtime, TurboModule/ExpoModulesCore host bindings, or Expo adapters. */
const CORE_SHIMMED_PACKAGES = new Set([
  'react',
  'react-dom',
  'react-native',
  '@openpeach/react-native',
  ...listTurboExpoModulePackages(),
  'expo',
  'expo-router',
  'expo-status-bar',
  'expo-sqlite',
  'expo-symbols',
  'expo-haptics',
  'expo-media-library',
  '@expo/vector-icons',
  '@expo/ui',
  'lucide-react-native',
  'react-native-safe-area-context',
  'react-native-gesture-handler',
  'react-native-reanimated',
  'react-native-view-shot',
  '@shopify/flash-list',
]);

const OPENPEACH_RN_RUNTIME_PATH = (() => {
  const local = path.resolve(import.meta.dir, './index.ts');
  if (fs.existsSync(local)) return local;
  return path.join(resolvePackageRoot(), 'packages/react-native/src/index.ts');
})();

const IOS_SYSTEM_FONT_MODULE_PATH = path.resolve(
  path.dirname(OPENPEACH_RN_RUNTIME_PATH),
  '../../core/src/ios-system-font.ts'
);

const VISUAL_PRIMITIVES_RUNTIME_PATH = path.resolve(
  path.dirname(OPENPEACH_RN_RUNTIME_PATH),
  './runtime/visual-primitives.ts'
);

const SQLITE_RUNTIME_PATH = path.resolve(
  path.dirname(OPENPEACH_RN_RUNTIME_PATH),
  './runtime/sqlite.ts'
);

const EXPO_ROUTER_RUNTIME_PATH = path.resolve(
  path.dirname(OPENPEACH_RN_RUNTIME_PATH),
  './runtime/expo-router.ts'
);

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
  /** Whether to expose lazy base64 data URIs on discovered assets. Defaults to `true`. */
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
  /** Optional typed file-based route manifest when an Expo Router `app/` or `src/app/` dir exists. */
  routerManifest?: ExpoRouterManifest;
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
  bytes: Uint8Array<ArrayBuffer>;
  mimeType: string;
  asset: ResolvedProjectAsset;
}

export interface ProjectResolverPluginOptions {
  /** How static asset `require()`/`import` calls resolve at bundle time. Defaults to `'data-uri'`. */
  assetMode?: StaticAssetMode;
  /** Target platform for platform-specific extensions (`.ios.tsx`, etc.). Defaults to `'ios'`. */
  platform?: 'ios' | 'android' | 'web';
  /** Optional external overlay directories (e.g. `.cache/openpeach-ext-deps/<appId>`) for pure-JS `node_modules` resolution without mutating `external-apps/`. */
  extraNodeModulesDirs?: string[];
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

// @expo/metro-config sourceExts (getLanguageExtensionsInOrder: ts, tsx, js, jsx). metro-resolver tries,
// per extension, `.<platform>.<ext>`, then `.native.<ext>`, then `.<ext>`.
const METRO_SOURCE_EXTS = ['ts', 'tsx', 'js', 'jsx'] as const;

function metroFileCandidates(base: string, platform: string): string[] {
  return METRO_SOURCE_EXTS.flatMap((ext) => [
    `${base}.${platform}.${ext}`,
    `${base}.native.${ext}`,
    `${base}.${ext}`,
  ]);
}

function resolveWithExtensions(
  basePath: string,
  platform: 'ios' | 'android' | 'web' = 'ios',
  checkedPaths?: string[]
): string | null {
  const candidates = [
    basePath,
    ...metroFileCandidates(basePath, platform),
    ...metroFileCandidates(path.join(basePath, 'index'), platform),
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
  if (
    !specifier ||
    specifier.startsWith('.') ||
    specifier.startsWith('/') ||
    specifier.startsWith('node:') ||
    /^[A-Za-z]:[\\/]/.test(specifier) ||
    path.isAbsolute(specifier)
  ) {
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

function extractExportTarget(
  exportsField: unknown,
  entry: 'source' | 'commonjs' = 'source'
): string | null {
  if (typeof exportsField === 'string') return exportsField;
  if (Array.isArray(exportsField)) {
    for (const item of exportsField) {
      const target = extractExportTarget(item, entry);
      if (target) return target;
    }
    return null;
  }
  if (!exportsField || typeof exportsField !== 'object') return null;

  const obj = exportsField as Record<string, unknown>;
  if ('.' in obj) {
    return extractExportTarget(obj['.'], entry);
  }
  const conditionOrder =
    entry === 'commonjs'
      ? ['require', 'react-native', 'default', 'import', 'browser', 'node']
      : ['react-native', 'import', 'default', 'require', 'browser', 'node'];
  for (const key of conditionOrder) {
    if (key in obj) {
      const target = extractExportTarget(obj[key], entry);
      if (target) return target;
    }
  }
  return null;
}

function resolvePackageExportTarget(
  exportsField: unknown,
  subpath: string | undefined,
  entry: 'source' | 'commonjs' = 'source'
): string | null {
  if (!exportsField) return null;
  if (typeof exportsField === 'string' || Array.isArray(exportsField)) {
    return subpath ? null : extractExportTarget(exportsField, entry);
  }
  if (typeof exportsField !== 'object') return null;

  const obj = exportsField as Record<string, unknown>;
  const keys = Object.keys(obj);
  const isSubpathMap = keys.some((k) => k === '.' || k.startsWith('./'));
  if (!isSubpathMap) {
    return subpath ? null : extractExportTarget(obj, entry);
  }

  const normalizedSubpath = subpath ? subpath.replace(/^\/+/, '') : '';
  const exportKey = normalizedSubpath ? `./${normalizedSubpath}` : '.';

  // 1. Exact subpath match (e.g. "./incubating" or ".")
  if (exportKey in obj) {
    return extractExportTarget(obj[exportKey], entry);
  }

  // 2. Wildcard pattern match (e.g. "./*" or "./subpath/*.js"), longest prefix first
  const patternKeys = keys
    .filter((k) => k.startsWith('./') && k.includes('*'))
    .sort((a, b) => b.indexOf('*') - a.indexOf('*') || b.length - a.length);

  for (const patternKey of patternKeys) {
    const starIdx = patternKey.indexOf('*');
    if (starIdx !== patternKey.lastIndexOf('*')) continue;
    const prefix = patternKey.slice(0, starIdx);
    const suffix = patternKey.slice(starIdx + 1);
    if (
      exportKey.startsWith(prefix) &&
      exportKey.endsWith(suffix) &&
      exportKey.length >= prefix.length + suffix.length
    ) {
      const matched = exportKey.slice(
        prefix.length,
        suffix.length > 0 ? exportKey.length - suffix.length : exportKey.length
      );
      const rawTarget = extractExportTarget(obj[patternKey], entry);
      if (rawTarget) {
        return rawTarget.replace(/\*/g, matched);
      }
    }
  }

  // 3. Legacy trailing-slash prefix mapping (e.g. "./dist/": "./lib/")
  const prefixKeys = keys
    .filter((k) => k.startsWith('./') && k.endsWith('/'))
    .sort((a, b) => b.length - a.length);

  for (const prefixKey of prefixKeys) {
    if (exportKey.startsWith(prefixKey)) {
      const rest = exportKey.slice(prefixKey.length);
      const rawTarget = extractExportTarget(obj[prefixKey], entry);
      if (rawTarget && rawTarget.endsWith('/')) {
        return `${rawTarget}${rest}`;
      }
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
  platform: 'ios' | 'android' | 'web' = 'ios',
  entry: 'source' | 'commonjs' = 'source'
): LocalPackageResolution | null {
  const parsed = parsePackageSpecifier(specifier);
  if (!parsed) return null;

  const pkgDir = path.join(path.resolve(projectDir), 'node_modules', parsed.pkgName);
  if (!isDirectory(pkgDir)) return null;

  // Reject native C++/Node-API addon packages
  if (isFile(path.join(pkgDir, 'binding.gyp'))) {
    return null;
  }

  const pkgJsonPath = path.join(pkgDir, 'package.json');
  let pkgJson: {
    'react-native'?: string;
    module?: string;
    main?: string;
    exports?: unknown;
  } | null = null;
  if (isFile(pkgJsonPath)) {
    try {
      pkgJson = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8')) as {
        'react-native'?: string;
        module?: string;
        main?: string;
        exports?: unknown;
      };
    } catch {
      pkgJson = null;
    }
  }

  if (parsed.subpath) {
    if (pkgJson?.exports !== undefined) {
      const exportTarget = resolvePackageExportTarget(pkgJson.exports, parsed.subpath, entry);
      if (exportTarget) {
        const exportResolved = resolveWithExtensions(path.resolve(pkgDir, exportTarget), platform);
        if (exportResolved && PURE_JS_EXT_REGEX.test(exportResolved)) {
          return {
            name: parsed.pkgName,
            packageDir: pkgDir,
            entryPath: exportResolved,
            isPureJs: true,
          };
        }
      }
    }
    const subDir = path.join(pkgDir, parsed.subpath);
    const subPkgJsonPath = path.join(subDir, 'package.json');
    if (isFile(subPkgJsonPath)) {
      try {
        const subPkg = JSON.parse(fs.readFileSync(subPkgJsonPath, 'utf8')) as {
          'react-native'?: string;
          module?: string;
          main?: string;
        };
        const subCandidates: string[] = [];
        if (entry === 'commonjs' && typeof subPkg.main === 'string') subCandidates.push(subPkg.main);
        if (typeof subPkg['react-native'] === 'string') subCandidates.push(subPkg['react-native']);
        if (typeof subPkg.module === 'string') subCandidates.push(subPkg.module);
        if (typeof subPkg.main === 'string') subCandidates.push(subPkg.main);
        for (const cand of subCandidates) {
          const hit = resolveWithExtensions(path.resolve(subDir, cand), platform);
          if (hit && PURE_JS_EXT_REGEX.test(hit)) {
            return {
              name: parsed.pkgName,
              packageDir: pkgDir,
              entryPath: hit,
              isPureJs: true,
            };
          }
        }
      } catch {
        // Ignore malformed subpath package.json
      }
    }
    const subResolved = resolveWithExtensions(subDir, platform);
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

  const candidateEntries: string[] = [];

  if (pkgJson) {
    if (entry === 'commonjs' && typeof pkgJson.main === 'string') candidateEntries.push(pkgJson.main);
    if (typeof pkgJson['react-native'] === 'string') candidateEntries.push(pkgJson['react-native']);
    if (typeof pkgJson.module === 'string') candidateEntries.push(pkgJson.module);
    const exportTarget = resolvePackageExportTarget(pkgJson.exports, undefined, entry);
    if (exportTarget) candidateEntries.push(exportTarget);
    if (typeof pkgJson.main === 'string') candidateEntries.push(pkgJson.main);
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
    if (CORE_SHIMMED_PACKAGES.has(name) || hasTurboExpoModuleBinding(name)) continue;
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

/**
 * True when `filePath` lives inside `rootDir` after resolving symlinks on both sides,
 * so a symlink inside the project cannot expose files outside it.
 */
function isRealPathInsideRoot(rootDir: string, filePath: string): boolean {
  const rel = path.relative(safeRealpath(rootDir), safeRealpath(filePath));
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

function buildStaticAssetRecordFromResolved(
  resolvedProject: string,
  absolutePath: string,
  resolvedFile: string,
  bytes: number,
  httpRoutePrefix = DEFAULT_ASSET_HTTP_PREFIX,
  includeDataUris = true,
  referencedBy: string[] = []
): ResolvedProjectAsset | null {
  const ext = path.extname(absolutePath).toLowerCase();
  const meta = STATIC_ASSET_MIME_TYPES[ext];
  if (!meta) return null;

  const rel = toPosix(path.relative(resolvedProject, resolvedFile));
  const safeRel = rel.startsWith('..') ? path.basename(resolvedFile) : rel;
  const prefix = normalizeHttpPrefix(httpRoutePrefix);
  const encodedRel = safeRel
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
  const httpRoute = `${prefix}/${encodedRel}`;

  const record: ResolvedProjectAsset = {
    absolutePath: path.resolve(absolutePath),
    relativePath: safeRel,
    ext,
    mimeType: meta.mimeType,
    kind: meta.kind,
    bytes,
    httpRoute,
    dataUri: undefined as unknown as string,
    referencedBy: Array.from(new Set(referencedBy)).sort(),
  };

  if (includeDataUris) {
    let cachedDataUri: string | undefined;
    let dataUriLoaded = false;
    Object.defineProperty(record, 'dataUri', {
      enumerable: true,
      configurable: true,
      get(): string {
        if (!dataUriLoaded) {
          dataUriLoaded = true;
          try {
            const rawBuf = fs.readFileSync(resolvedFile);
            cachedDataUri = `data:${meta.mimeType};base64,${rawBuf.toString('base64')}`;
          } catch {
            cachedDataUri = '';
          }
        }
        return cachedDataUri ?? '';
      },
    });
  }

  return record;
}

export function buildStaticAssetRecord(
  projectDir: string,
  absolutePath: string,
  httpRoutePrefix = DEFAULT_ASSET_HTTP_PREFIX,
  includeDataUris = true,
  referencedBy: string[] = []
): ResolvedProjectAsset | null {
  if (!isFile(absolutePath)) return null;
  const resolvedProject = safeRealpath(projectDir);
  const resolvedFile = safeRealpath(absolutePath);

  let bytes: number;
  try {
    bytes = fs.statSync(resolvedFile).size;
  } catch {
    return null;
  }

  return buildStaticAssetRecordFromResolved(
    resolvedProject,
    absolutePath,
    resolvedFile,
    bytes,
    httpRoutePrefix,
    includeDataUris,
    referencedBy
  );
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
  const resolvedProjectDir = safeRealpath(projectDir);
  const realDirCache = new Map<string, string>();
  const resolveRealDir = (dir: string): string => {
    let real = realDirCache.get(dir);
    if (real === undefined) {
      real = safeRealpath(dir);
      realDirCache.set(dir, real);
    }
    return real;
  };

  for (const [absPath, refs] of refMap.entries()) {
    let lstat: fs.Stats;
    try {
      lstat = fs.lstatSync(absPath);
    } catch {
      continue;
    }
    let resolvedFile: string;
    let bytes: number;
    if (lstat.isSymbolicLink()) {
      resolvedFile = safeRealpath(absPath);
      try {
        const targetStat = fs.statSync(resolvedFile);
        if (!targetStat.isFile()) continue;
        bytes = targetStat.size;
      } catch {
        continue;
      }
    } else if (lstat.isFile()) {
      resolvedFile = path.join(resolveRealDir(path.dirname(absPath)), path.basename(absPath));
      bytes = lstat.size;
    } else {
      continue;
    }

    // Only files whose real path stays inside the project are servable over HTTP
    const relFromRoot = path.relative(resolvedProjectDir, resolvedFile);
    if (
      relFromRoot === '' ||
      relFromRoot === '..' ||
      relFromRoot.startsWith(`..${path.sep}`) ||
      path.isAbsolute(relFromRoot)
    ) {
      continue;
    }

    const record = buildStaticAssetRecordFromResolved(
      resolvedProjectDir,
      absPath,
      resolvedFile,
      bytes,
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
  let asset: ResolvedProjectAsset | undefined = resolved.assetRouteMap[cleanPath];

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
  // Re-check at serve time: a symlink may have been created or retargeted since discovery
  if (!isRealPathInsideRoot(resolved.projectDir, asset.absolutePath)) return null;
  const bytes = new Uint8Array(fs.readFileSync(asset.absolutePath));
  return {
    bytes,
    mimeType: asset.mimeType,
    asset,
  };
}

// ============================================================================
// Expo Router File-Based Route Scanner (`app/` or `src/app/`)
// ============================================================================

const EXPO_ROUTER_VALID_EXTS = ['.tsx', '.ts', '.jsx', '.js'] as const;
const EXPO_ROUTER_IGNORED_BASENAMES = new Set(['+html', '+middleware', '+native-intent']);
const EXPO_ROUTER_IGNORED_DIRS = new Set([
  'node_modules',
  '.git',
  'build',
  'dist',
  '.next',
  '__tests__',
  'coverage',
]);

function toPosixPath(p: string): string {
  return p.replace(/\\/g, '/');
}
const EXPO_ROUTER_PRESENTATIONS = new Set<ExpoRouterPresentation>([
  'card',
  'modal',
  'transparentModal',
  'fullScreenModal',
  'containedModal',
  'formSheet',
]);

function stripExpoRouterExtension(
  filename: string,
  platform: 'ios' | 'android' | 'web'
): { stem: string; priority: number } | null {
  if (filename.endsWith('.d.ts')) return null;
  if (/\.(test|spec)\.(tsx?|jsx?)$/i.test(filename)) return null;
  if (/\+api\.(tsx?|jsx?)$/i.test(filename)) return null;

  const platformOrder =
    platform === 'web'
      ? ['.web', '']
      : [`.${platform}`, '.native', ''];

  for (let pIdx = 0; pIdx < platformOrder.length; pIdx++) {
    const platSuffix = platformOrder[pIdx]!;
    for (let eIdx = 0; eIdx < EXPO_ROUTER_VALID_EXTS.length; eIdx++) {
      const ext = EXPO_ROUTER_VALID_EXTS[eIdx]!;
      const fullSuffix = `${platSuffix}${ext}`;
      if (filename.endsWith(fullSuffix)) {
        const stem = filename.slice(0, -fullSuffix.length);
        // Reject files targeting a different platform (e.g. `.android.tsx` when platform is `'ios'`)
        if (platSuffix === '' && /\.(ios|android|web|native)$/i.test(stem)) {
          return null;
        }
        return { stem, priority: pIdx * 10 + eIdx };
      }
    }
  }
  return null;
}

function parseExpoRouterSegment(raw: string): ExpoRouterSegment {
  if (raw === '+not-found') {
    return { raw, kind: 'not-found' };
  }
  if (raw === 'index') {
    return { raw, kind: 'index' };
  }
  const groupMatch = /^\(([^)]+)\)$/.exec(raw);
  if (groupMatch) {
    return { raw, kind: 'group', groupName: groupMatch[1]! };
  }
  const optCatchMatch = /^\[\[\.\.\.([^\]]+)\]\]$/.exec(raw);
  if (optCatchMatch) {
    return { raw, kind: 'optional-catch-all', paramName: optCatchMatch[1]! };
  }
  const catchMatch = /^\[\.\.\.([^\]]+)\]$/.exec(raw);
  if (catchMatch) {
    return { raw, kind: 'catch-all', paramName: catchMatch[1]! };
  }
  const dynMatch = /^\[([^\]]+)\]$/.exec(raw);
  if (dynMatch) {
    return { raw, kind: 'dynamic', paramName: dynMatch[1]! };
  }
  return { raw, kind: 'static' };
}

function parseStaticLayoutScreenOptions(
  source: string
): Record<string, ExpoRouterScreenOptions> {
  const result: Record<string, ExpoRouterScreenOptions> = {};
  const tagRegex = /<(?:Stack|Tabs)\.Screen\b([\s\S]*?)(?:\/>|>)/g;
  let match: RegExpExecArray | null;
  while ((match = tagRegex.exec(source)) !== null) {
    const attrs = match[1] ?? '';
    const nameMatch = /\bname\s*=\s*(?:["']([^"']+)["']|\{\s*["']([^"']+)["']\s*\})/.exec(attrs);
    const screenName = nameMatch?.[1] ?? nameMatch?.[2];
    if (!screenName) continue;

    const opts: ExpoRouterScreenOptions = {};
    const presMatch = /\bpresentation\s*:\s*["']([^"']+)["']/.exec(attrs);
    if (presMatch?.[1] && EXPO_ROUTER_PRESENTATIONS.has(presMatch[1] as ExpoRouterPresentation)) {
      opts.presentation = presMatch[1] as ExpoRouterPresentation;
    }
    const titleMatch = /\btitle\s*:\s*["']([^"']+)["']/.exec(attrs);
    if (titleMatch?.[1]) {
      opts.title = titleMatch[1];
    }
    const headerShownMatch = /\bheaderShown\s*:\s*(true|false)/.exec(attrs);
    if (headerShownMatch?.[1]) {
      opts.headerShown = headerShownMatch[1] === 'true';
    }
    const tabLabelMatch = /\btabBarLabel\s*:\s*["']([^"']+)["']/.exec(attrs);
    if (tabLabelMatch?.[1]) {
      opts.tabBarLabel = tabLabelMatch[1];
    }

    if (Object.keys(opts).length > 0) {
      result[screenName] = opts;
    }
  }
  return result;
}

function computeRouteSpecificity(urlSegments: ExpoRouterSegment[], isIndex: boolean): number {
  let score = isIndex ? 50 : 0;
  if (urlSegments.length === 0) return score + 1000;
  for (let i = 0; i < urlSegments.length; i++) {
    const seg = urlSegments[i]!;
    const weight = Math.max(1, 10 - i);
    if (seg.kind === 'static') score += 100 * weight;
    else if (seg.kind === 'dynamic') score += 20 * weight;
    else if (seg.kind === 'catch-all') score += 5;
    else if (seg.kind === 'optional-catch-all') score += 1;
  }
  return score;
}

/**
 * Scans an Expo Router `app/` (or `src/app/`) directory into a typed, deterministic
 * `ExpoRouterManifest` supporting nested `_layout.tsx`, index routes, static routes,
 * dynamic segments (`[id]`, `[...slug]`, `[[...slug]]`), route groups (`(tabs)`, `(auth)`),
 * `+not-found`, and static modal presentation options (`presentation: "modal"`).
 */
export function scanExpoRouterAppDir(
  projectDir: string,
  appDir: string,
  platform: 'ios' | 'android' | 'web' = 'ios'
): ExpoRouterManifest {
  const resolvedProjectDir = path.resolve(projectDir);
  const resolvedAppDir = path.resolve(appDir);
  const appDirRelative = toPosixPath(path.relative(resolvedProjectDir, resolvedAppDir)) || 'app';

  // Deduplicate platform-specific variants by routeKey (e.g. `index.ios.tsx` beats `index.tsx`)
  const bestByKey = new Map<string, { filePath: string; priority: number }>();

  function walk(dir: string): void {
    if (!isDirectory(dir)) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      if (EXPO_ROUTER_IGNORED_DIRS.has(entry.name)) continue;
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
        continue;
      }
      if (!entry.isFile()) continue;

      const parsedExt = stripExpoRouterExtension(entry.name, platform);
      if (!parsedExt) continue;
      const stem = parsedExt.stem;
      if (EXPO_ROUTER_IGNORED_BASENAMES.has(stem)) continue;
      // Ignore private helper files starting with `_` except `_layout`
      if (stem.startsWith('_') && stem !== '_layout') continue;

      const relDir = toPosixPath(path.relative(resolvedAppDir, dir));
      const routeKey = relDir ? `${relDir}/${stem}` : stem;
      const existing = bestByKey.get(routeKey);
      if (!existing || parsedExt.priority < existing.priority) {
        bestByKey.set(routeKey, { filePath: fullPath, priority: parsedExt.priority });
      }
    }
  }

  walk(resolvedAppDir);

  const layouts: ExpoRouterLayoutEntry[] = [];
  const rawRouteKeys: Array<{ routeKey: string; filePath: string }> = [];

  for (const [routeKey, info] of bestByKey.entries()) {
    const parts = routeKey.split('/');
    const leaf = parts[parts.length - 1]!;
    if (leaf === '_layout') {
      const dirPath = parts.slice(0, -1).join('/');
      const groups = parts
        .slice(0, -1)
        .map(parseExpoRouterSegment)
        .filter((s) => s.kind === 'group' && s.groupName)
        .map((s) => s.groupName!);
      let screenOptions: Record<string, ExpoRouterScreenOptions> = {};
      try {
        const src = fs.readFileSync(info.filePath, 'utf8');
        screenOptions = parseStaticLayoutScreenOptions(src);
      } catch {
        screenOptions = {};
      }
      layouts.push({
        id: routeKey,
        dirPath,
        filePath: info.filePath,
        relativePath: toPosixPath(path.relative(resolvedProjectDir, info.filePath)),
        groups,
        screenOptions,
      });
    } else {
      rawRouteKeys.push({ routeKey, filePath: info.filePath });
    }
  }

  layouts.sort((a, b) => {
    const depthDiff = a.id.split('/').length - b.id.split('/').length;
    return depthDiff !== 0 ? depthDiff : a.id.localeCompare(b.id);
  });

  const layoutByDir = new Map<string, ExpoRouterLayoutEntry>();
  for (const layout of layouts) {
    layoutByDir.set(layout.dirPath, layout);
  }

  const routes: ExpoRouterRouteEntry[] = [];
  let notFoundRoute: ExpoRouterRouteEntry | undefined;

  for (const { routeKey, filePath } of rawRouteKeys) {
    const parts = routeKey.split('/');
    const segments = parts.map(parseExpoRouterSegment);
    const leaf = segments[segments.length - 1]!;
    const isNotFound = leaf.kind === 'not-found';
    const isIndex = leaf.kind === 'index';

    const groups = segments
      .filter((s) => s.kind === 'group' && s.groupName)
      .map((s) => s.groupName!);

    // Public URL segments exclude route groups and trailing `index`
    const urlSegments = segments.filter((s, idx) => {
      if (s.kind === 'group') return false;
      if (s.kind === 'index' && idx === segments.length - 1) return false;
      return true;
    });

    const paramNames = urlSegments
      .filter((s) => s.paramName)
      .map((s) => s.paramName!);
    const isDynamic = paramNames.length > 0;

    const pattern =
      urlSegments.length === 0
        ? '/'
        : '/' +
          urlSegments
            .map((s) => {
              if (s.kind === 'dynamic') return `:${s.paramName}`;
              if (s.kind === 'catch-all' || s.kind === 'optional-catch-all') return `*${s.paramName}`;
              return s.raw;
            })
            .join('/');

    const pathnamePattern =
      urlSegments.length === 0
        ? '/'
        : '/' + urlSegments.map((s) => s.raw).join('/');

    // Build ordered ancestor layout chain from root `_layout` to nearest directory `_layout`
    const dirParts = parts.slice(0, -1);
    const layoutChain: string[] = [];
    const rootLayout = layoutByDir.get('');
    if (rootLayout) layoutChain.push(rootLayout.id);
    for (let i = 0; i < dirParts.length; i++) {
      const subDir = dirParts.slice(0, i + 1).join('/');
      const layout = layoutByDir.get(subDir);
      if (layout) layoutChain.push(layout.id);
    }

    // Resolve presentation from nearest enclosing layout's static `<Stack.Screen>` options
    let presentation: ExpoRouterPresentation = 'card';
    for (let i = layoutChain.length - 1; i >= 0; i--) {
      const layout = layouts.find((l) => l.id === layoutChain[i]);
      if (!layout) continue;
      const relToLayout = layout.dirPath
        ? routeKey.startsWith(`${layout.dirPath}/`)
          ? routeKey.slice(layout.dirPath.length + 1)
          : routeKey
        : routeKey;
      const opt = layout.screenOptions[relToLayout] ?? layout.screenOptions[routeKey];
      if (opt?.presentation) {
        presentation = opt.presentation;
        break;
      }
    }

    const entry: ExpoRouterRouteEntry = {
      routeKey,
      pattern,
      pathnamePattern,
      filePath,
      relativePath: toPosixPath(path.relative(resolvedProjectDir, filePath)),
      segments,
      urlSegments,
      groups,
      layoutChain,
      isIndex,
      isNotFound,
      isDynamic,
      paramNames,
      presentation,
      specificity: computeRouteSpecificity(urlSegments, isIndex),
    };

    if (isNotFound) {
      notFoundRoute = entry;
    } else {
      routes.push(entry);
    }
  }

  routes.sort((a, b) => {
    const specDiff = b.specificity - a.specificity;
    return specDiff !== 0 ? specDiff : a.routeKey.localeCompare(b.routeKey);
  });

  const initialRoute =
    routes.find((r) => r.pathnamePattern === '/')?.pathnamePattern ??
    routes[0]?.pathnamePattern ??
    '/';

  return {
    appDir: resolvedAppDir,
    appDirRelative,
    layouts,
    routes,
    notFoundRoute,
    initialRoute,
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
  let routerManifest: ExpoRouterManifest | undefined;
  let registryEntryPath: string | undefined;

  const indexJsImportsExpoRouter = (() => {
    for (const rel of ['index.js', 'index.ts', 'index.tsx']) {
      const abs = path.join(resolvedDir, rel);
      if (isFile(abs)) {
        try {
          const src = fs.readFileSync(abs, 'utf8');
          if (/['"]expo-router\/entry['"]/.test(src)) return true;
        } catch {
          // ignore unreadable index file
        }
      }
    }
    return false;
  })();

  const isExpoRouterMain =
    packageMain === 'expo-router/entry' ||
    Boolean(packageMain?.startsWith('expo-router/')) ||
    indexJsImportsExpoRouter;
  const isExpoAppEntryMain =
    packageMain === 'node_modules/expo/AppEntry.js' ||
    packageMain === 'expo/AppEntry' ||
    packageMain === 'expo/AppEntry.js';

  const hasExpoRouterDep = 'expo-router' in dependencies || 'expo-router' in devDependencies;
  const detectedAppDir = (() => {
    for (const candidate of ['src/app', 'app']) {
      const abs = path.join(resolvedDir, candidate);
      if (isDirectory(abs)) return abs;
    }
    return null;
  })();

  if ((isExpoRouterMain || hasExpoRouterDep) && detectedAppDir) {
    routerManifest = scanExpoRouterAppDir(resolvedDir, detectedAppDir, platform);
    const rootLayout = routerManifest.layouts.find((l) => l.id === '_layout');
    if (rootLayout) {
      routerLayoutPath = rootLayout.filePath;
    }
  }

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

    if (!entryPath && routerManifest && routerManifest.routes.length > 0) {
      const idxRoute = routerManifest.routes.find((r) => r.isIndex) ?? routerManifest.routes[0];
      if (idxRoute) {
        entryPath = idxRoute.filePath;
      }
    }

    if (!routerLayoutPath) {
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
  const { assets, assetRouteMap, assetsByAbsolutePath } = discoverProjectAssets(
    resolvedDir,
    tsconfigPaths,
    httpRoutePrefix,
    includeDataUris
  );

  let cachedLocalPackages: Record<string, LocalPackageResolution> | undefined;
  const resolvedProject: ResolvedReactNativeProject = {
    projectDir: resolvedDir,
    name: pkgName,
    projectKind,
    packageJsonPath: hasPackageJson ? packageJsonPath : undefined,
    packageMain,
    entryPath,
    registryEntryPath,
    routerLayoutPath,
    routerManifest,
    dependencies,
    devDependencies,
    tsconfigPaths,
    get localPackages(): Record<string, LocalPackageResolution> {
      if (cachedLocalPackages === undefined) {
        cachedLocalPackages = discoverLocalNodeModules(resolvedDir, allDeps, platform);
      }
      return cachedLocalPackages;
    },
    httpRoutePrefix,
    assets,
    assetRouteMap,
    assetsByAbsolutePath,
    checkedPaths,
  };

  return resolvedProject;
}

// ============================================================================
// Metro-Compatible Universal Project Bundler Plugin
// ============================================================================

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

const PROJECT_SOURCE_EXTENSIONS = new Set(['.js', '.jsx', '.ts', '.tsx', '.mjs', '.cjs']);
const projectSourceCache = new Map<string, string[]>();

/** Text of the project's own source files (not node_modules), where icon and symbol names are written. */
function projectSourceTexts(projectDir: string): string[] {
  let texts = projectSourceCache.get(projectDir);
  if (texts) return texts;
  texts = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
      const p = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(p);
      else if (PROJECT_SOURCE_EXTENSIONS.has(path.extname(entry.name))) texts!.push(fs.readFileSync(p, 'utf8'));
    }
  };
  walk(projectDir);
  projectSourceCache.set(projectDir, texts);
  return texts;
}

/**
 * The icon fonts the project's vector-icons components draw, with the glyphs its sources name: read
 * from the installed package when there is one, else from the generated copy of the version the
 * project declares (or the one its Expo SDK pins).
 */
function projectVectorIconFonts(
  resolved: ResolvedReactNativeProject,
  searchDirs: string[],
  pkg: '@expo/vector-icons' | 'react-native-vector-icons'
): Record<string, VectorIconFont> {
  const sources = projectSourceTexts(resolved.projectDir);
  const names = sourceStringLiterals(sources);
  const usedFamily = (family: string) => sources.some((s) => new RegExp('\\b' + family + '\\b').test(s));
  const fonts: Record<string, VectorIconFont> = {};
  const installed = searchDirs.map((d) => path.join(d, 'node_modules', pkg)).find((d) => isDirectory(d));
  if (installed) {
    const version = (JSON.parse(fs.readFileSync(path.join(installed, 'package.json'), 'utf8')) as { version: string }).version;
    for (const [family, source] of Object.entries(vectorIconFamilySources(installed))) {
      const ttf = source.fonts.default;
      if (ttf && usedFamily(family)) fonts[family] = readVectorIconFont(ttf, source.glyphmap, `${pkg}@${version} ${path.basename(ttf)}`, names);
    }
    return fonts;
  }
  const deps = { ...resolved.devDependencies, ...resolved.dependencies };
  const range = deps[pkg] ?? (pkg === '@expo/vector-icons' ? expoVectorIconsRange(deps) : undefined);
  const version = range ? generatedVectorIconVersion(pkg, range) : undefined;
  if (!version) return fonts;
  for (const family of VECTOR_ICON_FAMILIES.filter(usedFamily)) {
    const font = generatedVectorIconFont(pkg, version, family, 'default', names);
    if (font) fonts[family] = font;
  }
  return fonts;
}

function buildVectorIconsModuleSource(fonts: Record<string, VectorIconFont>, familyHint?: string): string {
  const familyExports = VECTOR_ICON_FAMILIES.map(
    (fam) => `export const ${fam} = createIconComponent(${JSON.stringify(fam)});`
  ).join('\n');

  return `
import React from 'react';
import { View, Dimensions } from ${JSON.stringify(OPENPEACH_RN_RUNTIME_PATH)};

const VECTOR_ICON_FONTS = ${JSON.stringify(fonts)};

// react-native-vector-icons renders <Text style={{ fontFamily, fontSize: size, color }}>{glyph}</Text>:
// a one-line box as wide as the glyph advance and as tall as the font's ascender + descender, with
// the outline on the baseline. RN ceils Text sizes to the device pixel grid.
function createIconComponent(family) {
  function VectorIcon(props = {}) {
    const size = props.size ?? 12;
    const name = props.name ?? 'icon';
    const flatStyle = Array.isArray(props.style)
      ? Object.assign({}, ...props.style.filter(Boolean))
      : (props.style || {});
    const font = VECTOR_ICON_FONTS[family];
    const glyph = font?.glyphs[name];
    const color = props.color ?? flatStyle.color ?? '#000000';
    if (!glyph) {
      return React.createElement(View, {
        testID: props.testID ?? ('vector-icon-' + family.toLowerCase() + '-' + name),
        accessibilityLabel: props.accessibilityLabel ?? (family + ':' + name),
        onPress: props.onPress,
        style: {
          width: size,
          height: size,
          borderRadius: size / 2,
          ...flatStyle,
        },
      });
    }
    const scale = Dimensions.get('window').scale;
    const k = size / font.unitsPerEm;
    const lineHeight = font.ascender + font.descender;
    return React.createElement(View, {
      testID: props.testID ?? ('vector-icon-' + family.toLowerCase() + '-' + name),
      accessibilityLabel: props.accessibilityLabel ?? (family + ':' + name),
      onPress: props.onPress,
      vectorDrawList: {
        viewBox: { x: 0, y: -font.ascender, width: glyph.advance, height: lineHeight },
        ops: [{ type: 'path', d: glyph.d, paint: { fill: color } }],
      },
      style: {
        width: Math.ceil(glyph.advance * k * scale) / scale,
        height: Math.ceil(lineHeight * k * scale) / scale,
        ...flatStyle,
      },
    });
  }
  VectorIcon.displayName = family;
  VectorIcon.font = { [family]: family };
  VectorIcon.loadFont = async () => {
    const expoFont = globalThis.expo && globalThis.expo.modules && globalThis.expo.modules.ExpoFontLoader;
    if (expoFont && typeof expoFont.loadAsync === 'function') {
      return expoFont.loadAsync(family, family);
    }
    return undefined;
  };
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
/**
 * Major version of @react-navigation/bottom-tabs the project runs: its own dependency, else the one
 * expo-router brings (expo-router 1.x and 2.x use v6, later ones v7).
 */
function bottomTabsMajor(resolved: ResolvedReactNativeProject): number {
  const major = (range: string | undefined) => {
    const m = range?.match(/(\d+)/);
    return m ? Number(m[1]) : undefined;
  };
  const declared = major(resolved.dependencies['@react-navigation/bottom-tabs']);
  if (declared !== undefined) return declared;
  const router = major(resolved.dependencies['expo-router']);
  return router !== undefined && router < 3 ? 6 : 7;
}

export function createProjectResolverPlugin(
  resolved: ResolvedReactNativeProject,
  options: ProjectResolverPluginOptions = {}
): BunPlugin {
  const assetMode: StaticAssetMode = options.assetMode ?? 'data-uri';
  const platform = options.platform ?? 'ios';
  const extraSearchDirs = (options.extraNodeModulesDirs ?? []).map((d) => {
    const resolvedOverlay = path.resolve(d);
    return path.basename(resolvedOverlay) === 'node_modules'
      ? path.dirname(resolvedOverlay)
      : resolvedOverlay;
  });
  const usesRealPackage = (specifier: string): boolean => {
    const parsed = parsePackageSpecifier(specifier);
    return (
      parsed !== null &&
      REAL_JS_UI_PACKAGES.has(parsed.pkgName) &&
      resolved.projectKind !== 'expo-router' &&
      [resolved.projectDir, ...extraSearchDirs].some((dir) => resolveLocalNodeModule(dir, parsed.pkgName, platform) !== null)
    );
  };

  const getOrCreateAsset = (absPath: string): ResolvedProjectAsset | null => {
    const existing = resolved.assetsByAbsolutePath[absPath];
    if (existing) {
      if (assetMode !== 'http-route' && !existing.dataUri) {
        const refreshed = buildStaticAssetRecord(
          resolved.projectDir,
          absPath,
          resolved.httpRoutePrefix,
          true,
          existing.referencedBy
        );
        if (refreshed) {
          resolved.assetsByAbsolutePath[absPath] = refreshed;
          if (isRealPathInsideRoot(resolved.projectDir, absPath)) {
            resolved.assetRouteMap[refreshed.httpRoute] = refreshed;
          }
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
    // Out-of-root files (e.g. overlay node_modules) may be inlined but never get an HTTP route
    if (isRealPathInsideRoot(resolved.projectDir, absPath)) {
      resolved.assetRouteMap[created.httpRoute] = created;
      resolved.assets.push(created);
    }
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

      // 1b. react-dom shim for pure-JS React libraries (e.g. @tanstack/react-query unstable_batchedUpdates)
      build.onResolve({ filter: /^react-dom$/ }, () => ({
        path: 'react-dom',
        namespace: 'openpeach-project-adapter',
      }));

      // 1c. react-native-paper Material Design adapter
      build.onResolve({ filter: /^react-native-paper(\/.*)?$/ }, (args) =>
        usesRealPackage(args.path)
          ? undefined
          : { path: 'react-native-paper', namespace: 'openpeach-project-adapter' }
      );

      // 1d. fetch-backed axios adapter (routes all HTTP calls through globalThis.fetch for NetworkReplayTape determinism)
      build.onResolve({ filter: /^axios$/ }, () => ({
        path: 'axios',
        namespace: 'openpeach-project-adapter',
      }));

      // 1e. openpeach-kit / peach-kit stub primitives (root and subpaths)
      build.onResolve(
        { filter: /^(?:openpeach-kit|peach-kit)(?:\/(haptics|animation|materials|text|ui|runtime))?$/ },
        (args) => ({
          path: args.path,
          namespace: 'openpeach-kit-adapter',
        })
      );

      build.onLoad({ filter: /.*/, namespace: 'openpeach-kit-adapter' }, (args) => {
        const kitPath = path.resolve(import.meta.dir, './openpeach-kit.ts');
        const subpath = args.path.includes('/') ? args.path.slice(args.path.indexOf('/') + 1) : '';
        if (!subpath) {
          return {
            contents: `export * from ${JSON.stringify(kitPath)};\nexport { default } from ${JSON.stringify(kitPath)};\n`,
            loader: 'ts',
          };
        }
        return {
          contents: `import * as kit from ${JSON.stringify(kitPath)};\nconst sub = kit[${JSON.stringify(subpath)}] ?? {};\nexport default sub;\nexport const haptics = kit.haptics;\nexport const spring = kit.animation.spring;\nexport const springResponse = kit.animation.springResponse;\nexport const ProgressiveBlurView = kit.materials.ProgressiveBlurView;\nexport const NumericText = kit.text.NumericText;\nexport const { Host, HStack, VStack, ZStack, Spacer, Divider, ScrollView, List, Section, Text, Button, Toggle, Switch, Slider, Stepper, Picker, ProgressView, TextField, SecureField, Image, Rectangle, RoundedRectangle, Capsule, Circle, LinearGradient, GlassEffectContainer } = kit.ui;\nexport const { getPlatform, getSystemPermissions, getNativeNotifications, getNativeAlerts, getDeviceSettings } = kit.runtime;\n`,
          loader: 'ts',
        };
      });

      // 2. @expo/vector-icons and subpaths (e.g. @expo/vector-icons/Ionicons), and the
      // react-native-vector-icons family modules it wraps (same components, same fonts).
      build.onResolve({ filter: /^(@expo\/vector-icons(\/.*)?|react-native-vector-icons\/[A-Za-z0-9]+)$/ }, (args) => ({
        path: args.path,
        namespace: 'openpeach-project-adapter',
      }));

      // 3. Common Expo / RN / React Navigation ecosystem adapters
      // Never intercept packages backed by an implemented bridge in the unified BRIDGE_REGISTRY
      // (e.g. expo-image, expo-font, expo-image-picker, expo-location, AsyncStorage, SecureStore).
      build.onResolve(
        {
          filter:
            /^(react-native-safe-area-context|expo|expo-modules-core(\/.*)?|@expo\/metro-runtime|@expo-google-fonts\/.*|styled-components(\/native)?|react-native-paper|expo-splash-screen|expo-status-bar|expo-sqlite|expo-web-browser|expo-blur|expo-router(\/.*)?|@react-navigation\/(native|bottom-tabs|native-stack|stack|elements|core)|expo-symbols|@expo\/ui(\/.*)?|expo-media-library|expo-haptics|lucide-react-native|@tanstack\/react-query|react-i18next|i18next|livekit-client|react-native-gesture-handler|react-native-reanimated|react-native-view-shot|react-native-snackbar|@shopify\/flash-list)$/,
        },
        (args) => {
          if (hasTurboExpoModuleBinding(args.path) || usesRealPackage(args.path)) {
            return undefined;
          }
          return {
            path: args.path.startsWith('@expo/ui')
              ? '@expo/ui'
              : args.path.startsWith('@expo-google-fonts/')
                ? '@expo-google-fonts'
                : args.path.startsWith('styled-components')
                  ? 'styled-components/native'
                  : args.path === 'expo-router/head'
                    ? 'expo-router/head'
                    : args.path.startsWith('expo-router')
                      ? 'expo-router'
                      : args.path.startsWith('expo-modules-core')
                        ? 'expo-modules-core'
                        : args.path,
            namespace: 'openpeach-project-adapter',
          };
        }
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
        if (args.path === 'axios') {
          return {
            contents: `
              function joinUrl(baseURL, url) {
                if (!url) return baseURL || '';
                if (/^https?:\\/\\//i.test(url)) return url;
                if (!baseURL) return url;
                return baseURL.replace(/\\/+$/, '') + '/' + url.replace(/^\\/+/, '');
              }
              async function dispatchFetch(defaults, method, url, data, config = {}) {
                const fullUrl = joinUrl(config.baseURL ?? defaults.baseURL, url);
                const headers = Object.assign({}, defaults.headers?.common, defaults.headers, config.headers);
                const init = { method: method.toUpperCase(), headers };
                if (data !== undefined && method.toUpperCase() !== 'GET' && method.toUpperCase() !== 'HEAD') {
                  init.body = typeof data === 'string' ? data : JSON.stringify(data);
                  if (!headers['Content-Type'] && !headers['content-type']) {
                    headers['Content-Type'] = 'application/json';
                  }
                }
                const resp = await globalThis.fetch(fullUrl, init);
                const text = await resp.text();
                let parsed = text;
                try { parsed = JSON.parse(text); } catch {}
                if (!resp.ok) {
                  const err = new Error('Request failed with status code ' + resp.status);
                  err.response = { status: resp.status, statusText: resp.statusText, data: parsed, headers: {} };
                  throw err;
                }
                return { status: resp.status, statusText: resp.statusText, data: parsed, headers: {}, config };
              }
              function createInstance(defaults = {}) {
                const inst = (config) => dispatchFetch(defaults, config.method || 'GET', config.url || '', config.data, config);
                inst.defaults = defaults;
                inst.interceptors = {
                  request: { use: () => 0, eject: () => {} },
                  response: { use: () => 0, eject: () => {} },
                };
                inst.get = (url, cfg) => dispatchFetch(defaults, 'GET', url, undefined, cfg);
                inst.delete = (url, cfg) => dispatchFetch(defaults, 'DELETE', url, undefined, cfg);
                inst.head = (url, cfg) => dispatchFetch(defaults, 'HEAD', url, undefined, cfg);
                inst.post = (url, data, cfg) => dispatchFetch(defaults, 'POST', url, data, cfg);
                inst.put = (url, data, cfg) => dispatchFetch(defaults, 'PUT', url, data, cfg);
                inst.patch = (url, data, cfg) => dispatchFetch(defaults, 'PATCH', url, data, cfg);
                inst.request = (cfg) => dispatchFetch(defaults, cfg?.method || 'GET', cfg?.url || '', cfg?.data, cfg);
                inst.create = (nextDefaults = {}) => createInstance(Object.assign({}, defaults, nextDefaults));
                inst.CancelToken = {
                  source: () => ({ token: {}, cancel: () => {} }),
                };
                inst.isCancel = () => false;
                return inst;
              }
              const axios = createInstance({});
              export const CancelToken = axios.CancelToken;
              export const isCancel = axios.isCancel;
              export const create = axios.create;
              export default axios;
            `,
            loader: 'js',
          };
        }
        if (args.path === 'react-dom') {
          return {
            contents: `
              export const unstable_batchedUpdates = (fn) => fn();
              export const flushSync = (fn) => fn();
              export const createPortal = (children) => children;
              export default { unstable_batchedUpdates, flushSync, createPortal };
            `,
            loader: 'js',
          };
        }
        if (args.path === 'react-native-paper') {
          return {
            contents: `
              import React from 'react';
              import { View, Text as RNText, Pressable, Image } from ${JSON.stringify(OPENPEACH_RN_RUNTIME_PATH)};
              export const DefaultTheme = {
                dark: false,
                colors: {
                  primary: '#6200ee',
                  background: '#f6f6f6',
                  surface: '#ffffff',
                  accent: '#03dac4',
                  text: '#000000',
                  onSurface: '#000000',
                  disabled: '#9e9e9e',
                  placeholder: '#757575',
                  backdrop: 'rgba(0,0,0,0.5)',
                  notification: '#f50057',
                },
              };
              export const DarkTheme = {
                dark: true,
                colors: {
                  primary: '#bb86fc',
                  background: '#121212',
                  surface: '#1e1e1e',
                  accent: '#03dac6',
                  text: '#ffffff',
                  onSurface: '#ffffff',
                  disabled: '#757575',
                  placeholder: '#9e9e9e',
                  backdrop: 'rgba(0,0,0,0.5)',
                  notification: '#ff80ab',
                },
              };
              export const MD3LightTheme = DefaultTheme;
              export const MD3DarkTheme = DarkTheme;
              export const Provider = ({ children }) => React.createElement(View, { style: { flex: 1 } }, children);
              export const PaperProvider = Provider;
              export const Text = ({ children, style, ...rest }) => React.createElement(RNText, { style, ...rest }, children);
              export const Paragraph = ({ children, style, ...rest }) => React.createElement(RNText, { style: [{ fontSize: 14, color: '#333333' }, style], ...rest }, children);
              export const Title = ({ children, style, ...rest }) => React.createElement(RNText, { style: [{ fontSize: 20, fontWeight: 'bold' }, style], ...rest }, children);
              export const Button = ({ children, onPress, style, labelStyle, mode, testID, ...rest }) =>
                React.createElement(
                  Pressable,
                  {
                    onPress,
                    testID,
                    accessibilityLabel: typeof children === 'string' ? children : rest.accessibilityLabel,
                    style: [
                      {
                        paddingVertical: 10,
                        paddingHorizontal: 18,
                        borderRadius: 6,
                        alignItems: 'center',
                        justifyContent: 'center',
                        marginVertical: 6,
                        backgroundColor: mode === 'contained' ? '#6200ee' : mode === 'outlined' ? '#ffffff' : 'transparent',
                        borderWidth: mode === 'outlined' ? 1 : 0,
                        borderColor: '#6200ee',
                      },
                      style,
                    ],
                  },
                  React.createElement(
                    RNText,
                    { style: [{ color: mode === 'contained' ? '#ffffff' : '#6200ee', fontSize: 15, fontWeight: '600' }, labelStyle] },
                    children
                  )
                );
              export const Switch = ({ value, onValueChange, style }) =>
                React.createElement(
                  Pressable,
                  {
                    onPress: () => onValueChange && onValueChange(!value),
                    style: [{ width: 44, height: 24, borderRadius: 12, backgroundColor: value ? '#6200ee' : '#cccccc', padding: 2 }, style],
                  },
                  React.createElement(View, { style: { width: 20, height: 20, borderRadius: 10, backgroundColor: '#ffffff' } })
                );
              export const Appbar = {
                Header: ({ children, style }) =>
                  React.createElement(
                    View,
                    { style: [{ height: 56, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 16, backgroundColor: '#6200ee' }, style] },
                    children
                  ),
                Content: ({ title, subtitle }) =>
                  React.createElement(
                    View,
                    { style: { flex: 1 } },
                    title ? React.createElement(RNText, { style: { color: '#ffffff', fontSize: 18, fontWeight: '700' } }, title) : null,
                    subtitle ? React.createElement(RNText, { style: { color: '#e0e0e0', fontSize: 12 } }, subtitle) : null
                  ),
                Action: ({ icon, onPress }) =>
                  React.createElement(
                    Pressable,
                    { onPress, accessibilityLabel: icon || 'action', style: { padding: 8 } },
                    React.createElement(RNText, { style: { color: '#ffffff', fontSize: 14, fontWeight: '600' } }, icon || '•')
                  ),
                BackAction: ({ onPress }) =>
                  React.createElement(
                    Pressable,
                    { onPress, accessibilityLabel: 'Back', style: { padding: 8 } },
                    React.createElement(RNText, { style: { color: '#ffffff', fontSize: 16 } }, '←')
                  ),
              };
              export const Card = Object.assign(
                ({ children, style }) =>
                  React.createElement(
                    View,
                    { style: [{ backgroundColor: '#ffffff', borderRadius: 10, padding: 12, marginVertical: 6, marginHorizontal: 12, borderWidth: 1, borderColor: '#e5e5ea' }, style] },
                    children
                  ),
                {
                  Cover: ({ source, style }) =>
                    React.createElement(Image, { source, style: [{ width: '100%', height: 140, borderRadius: 8, marginBottom: 8 }, style] }),
                  Title: ({ title, subtitle }) =>
                    React.createElement(
                      View,
                      { style: { marginBottom: 4 } },
                      title ? React.createElement(RNText, { style: { fontSize: 17, fontWeight: '700', color: '#111111' } }, title) : null,
                      subtitle ? React.createElement(RNText, { style: { fontSize: 13, color: '#666666' } }, subtitle) : null
                    ),
                  Content: ({ children, style }) => React.createElement(View, { style }, children),
                }
              );
              export const useTheme = () => DefaultTheme;
              export default { Provider, PaperProvider, Text, Paragraph, Title, Button, Switch, Appbar, Card, DefaultTheme, DarkTheme, MD3LightTheme, MD3DarkTheme, useTheme };
            `,
            loader: 'js',
          };
        }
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

        if (args.path.startsWith('react-native-vector-icons/')) {
          return {
            contents: buildVectorIconsModuleSource(
              projectVectorIconFonts(resolved, [resolved.projectDir, ...extraSearchDirs], 'react-native-vector-icons'),
              args.path.slice('react-native-vector-icons/'.length)
            ),
            loader: 'js',
          };
        }
        if (args.path === '@expo/vector-icons' || args.path.startsWith('@expo/vector-icons/')) {
          const subpath = args.path.includes('/') ? args.path.split('/').slice(2).join('/') : undefined;
          return {
            contents: buildVectorIconsModuleSource(
              projectVectorIconFonts(resolved, [resolved.projectDir, ...extraSearchDirs], '@expo/vector-icons'),
              subpath || undefined
            ),
            loader: 'js',
          };
        }

        switch (args.path) {
          case 'react-native-safe-area-context':
            return {
              contents: `
                import React from 'react';
                import { View, StyleSheet, Dimensions, SafeAreaInsetsContext, DEFAULT_SAFE_AREA_INSETS } from ${JSON.stringify(OPENPEACH_RN_RUNTIME_PATH)};
                export { SafeAreaInsetsContext };
                const windowFrame = () => {
                  const { width, height } = Dimensions.get('window');
                  return { x: 0, y: 0, width, height };
                };
                export const SafeAreaFrameContext = React.createContext(null);
                export const initialWindowMetrics = { frame: windowFrame(), insets: { ...DEFAULT_SAFE_AREA_INSETS } };
                export const initialWindowSafeAreaInsets = initialWindowMetrics.insets;
                export function useSafeAreaInsets() {
                  return { ...React.useContext(SafeAreaInsetsContext) };
                }
                export const useSafeArea = useSafeAreaInsets;
                export function useSafeAreaFrame() {
                  return React.useContext(SafeAreaFrameContext) ?? windowFrame();
                }
                export function SafeAreaConsumer(props) {
                  return props.children(useSafeAreaInsets());
                }
                export function withSafeAreaInsets(Component) {
                  return React.forwardRef((props, ref) =>
                    React.createElement(Component, { ...props, insets: useSafeAreaInsets(), ref })
                  );
                }
                // SafeAreaView.tsx: edges default to all four; an edge left out keeps the style padding.
                export function SafeAreaView(props = {}) {
                  const insets = useSafeAreaInsets();
                  const flat = StyleSheet.flatten(props.style) ?? {};
                  const edges = props.edges ?? ['top', 'right', 'bottom', 'left'];
                  const has = (e) => (Array.isArray(edges) ? edges.includes(e) : edges[e] != null && edges[e] !== 'off');
                  const pad = (edge, key) => (has(edge) ? insets[edge] + (flat[key] ?? flat.padding ?? 0) : flat[key]);
                  return React.createElement(View, {
                    ...props,
                    testID: props.testID ?? 'safe-area-view',
                    style: {
                      ...flat,
                      paddingTop: pad('top', 'paddingTop'),
                      paddingRight: pad('right', 'paddingRight'),
                      paddingBottom: pad('bottom', 'paddingBottom'),
                      paddingLeft: pad('left', 'paddingLeft'),
                    },
                  });
                }
                // SafeAreaContext.tsx: the provider is a native view styled { flex: 1 } that publishes the
                // window frame and the device insets to its subtree.
                export function SafeAreaProvider({ children, style, initialMetrics, initialSafeAreaInsets, ...rest } = {}) {
                  const parentInsets = React.useContext(SafeAreaInsetsContext);
                  const insets = initialMetrics?.insets ?? initialSafeAreaInsets ?? parentInsets;
                  const frame = initialMetrics?.frame ?? windowFrame();
                  return React.createElement(
                    View,
                    { ...rest, style: [{ flex: 1 }, style] },
                    React.createElement(
                      SafeAreaFrameContext.Provider,
                      { value: frame },
                      React.createElement(SafeAreaInsetsContext.Provider, { value: insets }, children)
                    )
                  );
                }
              `,
              loader: 'js',
            };

          // `expo-image` and `expo-font` are served exclusively by the unified bridge registry
          // (`bridges/registry.ts` -> `bridges/expo-core.ts`) via `createMetroCompatPlugin`.

          case 'expo-symbols':
            return {
              contents: `
                import React from 'react';
                import { View } from ${JSON.stringify(OPENPEACH_RN_RUNTIME_PATH)};
                const SF_SYMBOL_GLYPHS = ${JSON.stringify(sfSymbolGlyphs('symbol-view', referencedSfSymbolNames(projectSourceTexts(resolved.projectDir))))};
                export function SymbolView(props = {}) {
                  const flatStyle = Array.isArray(props.style)
                    ? Object.assign({}, ...props.style.filter(Boolean))
                    : (props.style || {});
                  // expo-symbols SymbolView.ios.tsx: size defaults to 24 and props.style overrides it.
                  const size = props.size || 24;
                  const color = props.tintColor ?? '#25292e';
                  const nameObj = typeof props.name === 'string'
                    ? props.name
                    : (props.name?.ios ?? props.name?.web ?? 'photo');
                  const glyph = SF_SYMBOL_GLYPHS[nameObj];
                  return React.createElement(View, {
                    testID: props.testID ?? ('symbol-' + nameObj),
                    // UIImageView scaleAspectFit of the UIImage box (glyph.width x glyph.height pt).
                    vectorDrawList: glyph
                      ? {
                          viewBox: { x: 0, y: 0, width: glyph.width, height: glyph.height },
                          ops: [{ type: 'path', d: glyph.d, paint: { fill: color } }],
                        }
                      : undefined,
                    style: { width: size, height: size, color, ...flatStyle },
                  });
                }
              `,
              loader: 'js',
            };

          case '@expo/ui':
            return {
              contents: `
                import React from 'react';
                import { View, Pressable, Dimensions, Text as RNText } from ${JSON.stringify(OPENPEACH_RN_RUNTIME_PATH)};
                import { iosSystemTextBoxHeight } from ${JSON.stringify(IOS_SYSTEM_FONT_MODULE_PATH)};
                const BUTTON = ${JSON.stringify(IOS_SWIFTUI_BUTTON_MEASUREMENT)};
                const PHOTO_GLYPH = ${JSON.stringify(sfSymbolGlyph('symbol-view', 'photo'))};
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
                  const mods = Array.isArray(props.modifiers) ? props.modifiers : [];
                  let btnStyle = 'automatic';
                  let ctrlSize = 'regular';
                  let fgColor = undefined;
                  let tintColor = '#007AFF';
                  for (const m of mods) {
                    if (!m || typeof m !== 'object') continue;
                    if (m.buttonStyle) btnStyle = m.buttonStyle;
                    if (m.controlSize) ctrlSize = m.controlSize;
                    if (m.foregroundStyle) fgColor = m.foregroundStyle;
                    if (m.tint) tintColor = m.tint;
                  }
                  const size = BUTTON.controlSizes[ctrlSize];
                  if (!size) throw new Error('@expo/ui Button: unmeasured controlSize ' + ctrlSize);
                  const isProminent = btnStyle === 'borderedProminent';
                  const isBordered = isProminent || btnStyle === 'bordered';
                  const color = fgColor ?? (isProminent ? '#FFFFFF' : tintColor);
                  const fontSize = size.titleFontSizePt;
                  const padH = isBordered ? size.borderedPaddingHorizontalPt : 0;
                  const padV = isBordered ? size.borderedPaddingVerticalPt : 0;
                  const children = [];
                  if (props.systemImage) {
                    const slot = BUTTON.photoSymbolSlotPtByFontSize[fontSize];
                    if (props.systemImage !== 'photo' || !slot) {
                      throw new Error('@expo/ui Button: unmeasured systemImage ' + props.systemImage + ' at ' + fontSize + 'pt');
                    }
                    // SwiftUI sizes the Label's symbol image to the measured slot; the outline (a
                    // UIImage(systemName:) box at body size) is drawn aspect-fit into it.
                    const k = Math.min(slot.width / PHOTO_GLYPH.width, slot.height / PHOTO_GLYPH.height);
                    const gw = PHOTO_GLYPH.width * k;
                    const gh = PHOTO_GLYPH.height * k;
                    children.push(
                      React.createElement(View, {
                        key: 'icon',
                        testID: 'expo-ui-button-icon',
                        style: { width: slot.width, height: slot.height },
                      }, React.createElement(View, {
                        vectorDrawList: {
                          viewBox: { x: 0, y: 0, width: PHOTO_GLYPH.width, height: PHOTO_GLYPH.height },
                          ops: [{ type: 'path', d: PHOTO_GLYPH.d, paint: { fill: color } }],
                        },
                        style: {
                          position: 'absolute',
                          left: (slot.width - gw) / 2,
                          top: (slot.height - gh) / 2,
                          width: gw,
                          height: gh,
                        },
                      }))
                    );
                  }
                  if (props.label) {
                    children.push(
                      React.createElement(
                        RNText,
                        { key: 'label', testID: 'expo-ui-button-title', style: { color, fontSize, fontWeight: String(BUTTON.titleFontWeight) } },
                        props.label
                      )
                    );
                  }
                  if (props.children) children.push(props.children);
                  return React.createElement(
                    Pressable,
                    {
                      testID: props.testID ?? 'expo-ui-button',
                      onPress: props.onPress,
                      style: {
                        flexDirection: 'row',
                        alignItems: 'center',
                        alignSelf: 'center',
                        gap: BUTTON.iconTitleSpacingPt,
                        paddingHorizontal: padH,
                        paddingVertical: padV,
                        // Capsule: half the button height (title line box + vertical padding).
                        borderRadius: isBordered ? (iosSystemTextBoxHeight(1, fontSize, Dimensions.get('window').scale) + 2 * padV) / 2 : 0,
                        backgroundColor: isProminent ? tintColor : 'transparent',
                        ...(props.style || {}),
                      },
                    },
                    ...children
                  );
                }
                export function buttonStyle(v) { return { buttonStyle: v }; }
                export function controlSize(v) { return { controlSize: v }; }
                export function foregroundStyle(v) { return { foregroundStyle: v }; }
                export function tint(v) { return { tint: v }; }
                export function font(v) { return { font: v }; }
                export function frame(v) { return { frame: v }; }
                export function background(color, shape) { return { background: { color, shape } }; }
                export const shapes = { circle: () => ({ shape: 'circle' }) };
                function modifierValue(props, key) {
                  const mods = Array.isArray(props.modifiers) ? props.modifiers : [];
                  let value;
                  for (const m of mods) if (m && typeof m === 'object' && key in m) value = m[key];
                  return value;
                }
                export function VStack(props = {}) {
                  return React.createElement(
                    View,
                    { testID: 'expo-ui-vstack', style: { flexDirection: 'column', alignItems: 'center', gap: props.spacing ?? 0 } },
                    props.children
                  );
                }
                export function Text(props = {}) {
                  const f = modifierValue(props, 'font');
                  return React.createElement(
                    RNText,
                    { style: { color: modifierValue(props, 'foregroundStyle'), fontSize: f?.size, fontWeight: f?.weight } },
                    props.children
                  );
                }
                export function Image(props = {}) {
                  const fr = modifierValue(props, 'frame');
                  const bg = modifierValue(props, 'background');
                  return React.createElement(View, {
                    testID: 'expo-ui-image-' + props.systemName,
                    style: {
                      width: fr?.width ?? props.size,
                      height: fr?.height ?? props.size,
                      color: props.color,
                      backgroundColor: bg?.color,
                      borderRadius: bg?.shape?.shape === 'circle' && fr ? Math.min(fr.width, fr.height) / 2 : undefined,
                    },
                  });
                }
                export default { BottomSheet, RNHostView, Host, Button, VStack, Text, Image, buttonStyle, controlSize, foregroundStyle, tint, font, frame, background, shapes };
              `,
              loader: 'js',
            };

          // `expo-image-picker` is served exclusively by the unified bridge registry
          // (`bridges/registry.ts` -> `bridges/expo-core.ts`) via `createMetroCompatPlugin`.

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
                import { View, Text, Image, ScrollView } from ${JSON.stringify(OPENPEACH_RN_RUNTIME_PATH)};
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
                export function useAnimatedRef() { return { current: null }; }
                export function useScrollViewOffset(_ref) { return useSharedValue(0); }
                export function interpolate(value, inputRange, outputRange) {
                  if (!Array.isArray(inputRange) || inputRange.length === 0) return value;
                  if (value <= inputRange[0]) return outputRange[0];
                  const last = inputRange.length - 1;
                  if (value >= inputRange[last]) return outputRange[last];
                  for (let i = 0; i < last; i++) {
                    if (value >= inputRange[i] && value <= inputRange[i + 1]) {
                      const t = (value - inputRange[i]) / ((inputRange[i + 1] - inputRange[i]) || 1);
                      return outputRange[i] + t * (outputRange[i + 1] - outputRange[i]);
                    }
                  }
                  return outputRange[0];
                }
                export function useAnimatedStyle(fn) { return fn(); }
                export function withSpring(val) { return val; }
                export function withTiming(val) { return val; }
                export function withSequence(...vals) { return vals[vals.length - 1] ?? 0; }
                export function withRepeat(val) { return val; }
                const Animated = { View, Text, Image, ScrollView };
                export default Animated;
              `,
              loader: 'js',
            };

          case 'expo':
            return {
              contents: `
                export function registerRootComponent(component) {
                  globalThis.__openpeachRegisteredRoot = component;
                }
                export default { registerRootComponent };
              `,
              loader: 'js',
            };

          case '@expo/metro-runtime':
            return {
              contents: `export default {};`,
              loader: 'js',
            };

          case 'expo-splash-screen':
            return {
              contents: `
                export async function preventAutoHideAsync() { return true; }
                export async function hideAsync() { return true; }
                export function hide() {}
                export function setOptions(_options) {}
                export default { preventAutoHideAsync, hideAsync, hide, setOptions };
              `,
              loader: 'js',
            };

          case 'expo-web-browser':
            return {
              contents: `
                export async function openBrowserAsync(url) { return { type: 'opened', url }; }
                export default { openBrowserAsync };
              `,
              loader: 'js',
            };

          case 'expo-blur':
            return {
              contents: `
                import React from 'react';
                import { View } from ${JSON.stringify(OPENPEACH_RN_RUNTIME_PATH)};
                export function BlurView(props = {}) {
                  return React.createElement(View, {
                    ...props,
                    style: { backgroundColor: 'rgba(248, 248, 248, 0.92)', ...(props.style || {}) },
                  }, props.children);
                }
                export default { BlurView };
              `,
              loader: 'js',
            };

          case 'react-native-snackbar':
            return {
              contents: `
                export const Snackbar = { LENGTH_SHORT: 1500, LENGTH_LONG: 2750, show() {}, dismiss() {} };
                export default Snackbar;
              `,
              loader: 'js',
            };

          case '@react-navigation/core':
          case '@react-navigation/native':
            return {
              contents: `
                import React from 'react';
                import { View } from ${JSON.stringify(OPENPEACH_RN_RUNTIME_PATH)};
                import {
                  ThemeProvider as ExpoRouterThemeProvider,
                  useTheme as useExpoRouterTheme,
                  DefaultTheme as ExpoRouterDefaultTheme,
                  DarkTheme as ExpoRouterDarkTheme,
                } from ${JSON.stringify(EXPO_ROUTER_RUNTIME_PATH)};
                const IOS_FONTS = {
                  regular: { fontFamily: 'System', fontWeight: '400' },
                  medium: { fontFamily: 'System', fontWeight: '500' },
                  bold: { fontFamily: 'System', fontWeight: '600' },
                  heavy: { fontFamily: 'System', fontWeight: '700' },
                };
                export const DefaultTheme = ExpoRouterDefaultTheme ?? {
                  dark: false,
                  colors: {
                    primary: 'rgb(0, 122, 255)',
                    background: 'rgb(242, 242, 242)',
                    card: 'rgb(255, 255, 255)',
                    text: 'rgb(28, 28, 30)',
                    border: 'rgb(216, 216, 216)',
                    notification: 'rgb(255, 59, 48)',
                  },
                  fonts: IOS_FONTS,
                };
                export const DarkTheme = ExpoRouterDarkTheme ?? {
                  dark: true,
                  colors: {
                    primary: 'rgb(10, 132, 255)',
                    background: 'rgb(1, 1, 1)',
                    card: 'rgb(18, 18, 18)',
                    text: 'rgb(229, 229, 231)',
                    border: 'rgb(39, 39, 41)',
                    notification: 'rgb(255, 69, 58)',
                  },
                  fonts: IOS_FONTS,
                };
                export const ThemeContext = React.createContext(DefaultTheme);
                export function ThemeProvider(props = {}) {
                  const val = props.value ?? DefaultTheme;
                  return React.createElement(
                    ExpoRouterThemeProvider,
                    { value: val },
                    React.createElement(ThemeContext.Provider, { value: val }, props.children)
                  );
                }
                export function NavigationContainer(props = {}) {
                  const val = props.theme ?? DefaultTheme;
                  return React.createElement(
                    ExpoRouterThemeProvider,
                    { value: val },
                    React.createElement(
                      ThemeContext.Provider,
                      { value: val },
                      React.createElement(View, { style: { flex: 1 } }, props.children)
                    )
                  );
                }
                export function createStaticNavigation(rootNav) {
                  return function StaticNavigation(props = {}) {
                    if (typeof props.onReady === 'function') {
                      try { props.onReady(); } catch {}
                    }
                    const Comp = rootNav?.Component;
                    return Comp
                      ? React.createElement(Comp, { theme: props.theme ?? DefaultTheme })
                      : null;
                  };
                }
                export const NavigationContext = React.createContext(undefined);
                export const NavigationRouteContext = React.createContext(undefined);
                export function useNavigation() {
                  return React.useContext(NavigationContext) ?? { navigate() {}, goBack() {}, setOptions() {}, addListener() { return () => {}; }, getParent() { return undefined; }, getState() { return { index: 0, routes: [] }; }, isFocused() { return true; } };
                }
                export function useTheme() { return React.useContext(ThemeContext) ?? DefaultTheme; }
                export function useIsFocused() { return true; }
                export function useFocusEffect(effect) {
                  React.useEffect(() => {
                    if (typeof effect === 'function') return effect();
                  }, [effect]);
                }
                export function useScrollToTop(_ref) {}
                export function useLinkTo() { return () => {}; }
                export const CommonActions = {
                  navigate(name, params) { return { type: 'NAVIGATE', payload: { name, params } }; },
                  reset(state) { return { type: 'RESET', payload: state }; },
                  goBack() { return { type: 'GO_BACK' }; },
                  setParams(params) { return { type: 'SET_PARAMS', payload: { params } }; },
                };
                export const StackActions = {
                  push(name, params) { return { type: 'PUSH', payload: { name, params } }; },
                  pop(count = 1) { return { type: 'POP', payload: { count } }; },
                  popToTop() { return { type: 'POP_TO_TOP' }; },
                  replace(name, params) { return { type: 'REPLACE', payload: { name, params } }; },
                };
                export const TabActions = {
                  jumpTo(name, params) { return { type: 'JUMP_TO', payload: { name, params } }; },
                };
                export const DrawerActions = {
                  openDrawer() { return { type: 'OPEN_DRAWER' }; },
                  closeDrawer() { return { type: 'CLOSE_DRAWER' }; },
                  toggleDrawer() { return { type: 'TOGGLE_DRAWER' }; },
                  jumpTo(name, params) { return { type: 'JUMP_TO', payload: { name, params } }; },
                };
                export function useRoute() {
                  return React.useContext(NavigationRouteContext) ?? { key: 'Home-0', name: 'Home', params: {} };
                }
                export default { DefaultTheme, DarkTheme, ThemeContext, ThemeProvider, NavigationContainer, NavigationContext, NavigationRouteContext, createStaticNavigation, useNavigation, useTheme, useRoute, useIsFocused, useFocusEffect, useScrollToTop, useLinkTo, CommonActions, StackActions, TabActions, DrawerActions };
              `,
              loader: 'js',
            };

          case '@react-navigation/stack':
          case '@react-navigation/native-stack':
            return {
              contents: `
                import React from 'react';
                import * as ReactNavigationNative from '@react-navigation/native';
                import { View } from ${JSON.stringify(OPENPEACH_RN_RUNTIME_PATH)};
                const NavContext = ReactNavigationNative.NavigationContext;
                const RouteContext = ReactNavigationNative.NavigationRouteContext;
                function wrapWithNavContexts(element, navProp, routeProp) {
                  let wrapped = element;
                  if (RouteContext && RouteContext.Provider) {
                    wrapped = React.createElement(RouteContext.Provider, { value: routeProp }, wrapped);
                  }
                  if (NavContext && NavContext.Provider) {
                    wrapped = React.createElement(NavContext.Provider, { value: navProp }, wrapped);
                  }
                  return wrapped;
                }
                export function createNativeStackNavigator(config = {}) {
                  const screens = config?.screens ?? {};
                  const entries = Object.entries(screens);
                  function NativeStackComponent(props = {}) {
                    if (entries.length === 0) return null;
                    const [, firstSpec] = entries[0];
                    const screenOrNav = typeof firstSpec === 'function' ? firstSpec : firstSpec?.screen;
                    const Target = typeof screenOrNav === 'function' ? screenOrNav : screenOrNav?.Component;
                    if (!Target) return null;
                    return React.createElement(View, { style: { flex: 1 } }, React.createElement(Target, props));
                  }
                  function Screen() { return null; }
                  function Group() { return null; }
                  function flattenScreens(children, inheritedOptions) {
                    const result = [];
                    React.Children.forEach(children, (child) => {
                      if (!child || !React.isValidElement(child)) return;
                      if (child.type === React.Fragment) {
                        result.push(...flattenScreens(child.props?.children, inheritedOptions));
                      } else if (child.type === Group) {
                        const groupOpts = child.props?.screenOptions;
                        const merged = groupOpts
                          ? (inheritedOptions ? [inheritedOptions, groupOpts] : [groupOpts])
                          : inheritedOptions;
                        result.push(...flattenScreens(child.props?.children, merged));
                      } else {
                        result.push({ element: child, groupOptions: inheritedOptions });
                      }
                    });
                    return result;
                  }
                  function resolveOpts(optOrFn, navProp, routeProp) {
                    if (!optOrFn) return {};
                    if (typeof optOrFn === 'function') {
                      try { return optOrFn({ navigation: navProp, route: routeProp }) || {}; } catch { return {}; }
                    }
                    return typeof optOrFn === 'object' ? optOrFn : {};
                  }
                  function Navigator(props = {}) {
                    const childEntries = flattenScreens(props.children, null);
                    const initialName = props.initialRouteName;
                    const activeEntry =
                      (initialName ? childEntries.find((e) => e.element?.props?.name === initialName) : null) ??
                      childEntries[0];
                    if (!activeEntry || !activeEntry.element || !activeEntry.element.props) return null;
                    const activeChild = activeEntry.element;
                    const Comp = activeChild.props.component;
                    const routeName = activeChild.props.name || 'Screen';
                    const routeProp = { key: routeName + '-0', name: routeName, params: activeChild.props.initialParams || {} };
                    const navProp = {
                      navigate() {},
                      goBack() {},
                      push() {},
                      replace() {},
                      setOptions() {},
                      dispatch() {},
                      addListener() { return () => {}; },
                      removeListener() {},
                      isFocused() { return true; },
                      canGoBack() { return false; },
                      getParent() { return undefined; },
                      getState() { return { index: 0, routes: [routeProp], routeNames: [routeName], type: 'stack', stale: false, key: 'stack-0' }; },
                    };
                    const navOpts = resolveOpts(props.screenOptions, navProp, routeProp);
                    const groupOptsList = Array.isArray(activeEntry.groupOptions)
                      ? activeEntry.groupOptions.map((o) => resolveOpts(o, navProp, routeProp))
                      : [];
                    const screenOpts = resolveOpts(activeChild.props.options, navProp, routeProp);
                    const contentStyles = [
                      { flex: 1 },
                      navOpts.contentStyle,
                      ...groupOptsList.map((o) => o.contentStyle),
                      screenOpts.contentStyle,
                    ].filter(Boolean);
                    if (typeof Comp === 'function') {
                      return React.createElement(
                        View,
                        { style: contentStyles },
                        wrapWithNavContexts(
                          React.createElement(Comp, { navigation: navProp, route: routeProp }),
                          navProp,
                          routeProp
                        )
                      );
                    }
                    const renderChild = typeof activeChild.props.children === 'function'
                      ? activeChild.props.children({ navigation: navProp, route: routeProp })
                      : (activeChild.props.children ?? null);
                    return React.createElement(
                      View,
                      { style: contentStyles },
                      wrapWithNavContexts(renderChild, navProp, routeProp)
                    );
                  }
                  return { config, Component: NativeStackComponent, Navigator, Screen, Group };
                }
                export const createStackNavigator = createNativeStackNavigator;
                export default { createNativeStackNavigator, createStackNavigator };
              `,
              loader: 'js',
            };

          case '@react-navigation/bottom-tabs':
            // Port of @react-navigation/bottom-tabs v7 `BottomTabBar` / `BottomTabItem` /
            // `TabBarIcon` (UIKit variant, labels below icons on a portrait iPhone). Every size
            // and colour below comes from that source.
            return {
              contents: `
                import React, { useState } from 'react';
                import { View, Text, Pressable, StyleSheet, SafeAreaInsetsContext } from ${JSON.stringify(OPENPEACH_RN_RUNTIME_PATH)};
                import { DefaultTheme } from '@react-navigation/native';
                const TABBAR_HEIGHT_UIKIT = 49;
                const IOS_TAB_BAR_INSET_REDUCTION = ${bottomTabsMajor(resolved) < 7 ? 4 : 0};
                const ICON_SIZE_WIDE = 31;
                const ICON_SIZE_TALL = 28;
                const ICON_SIZE_ROUND = 25;
                export function useBottomTabBarHeight() {
                  return TABBAR_HEIGHT_UIKIT + Math.max(React.useContext(SafeAreaInsetsContext).bottom - IOS_TAB_BAR_INSET_REDUCTION, 0);
                }
                function parseRgb(c) {
                  const s = String(c).trim();
                  const m = s.match(/^rgba?\\(([^)]+)\\)$/i);
                  if (m) return m[1].split(',').slice(0, 3).map((v) => Number.parseFloat(v));
                  const hex = s.replace('#', '');
                  const full = hex.length === 3 ? hex.split('').map((h) => h + h).join('') : hex.slice(0, 6);
                  return [0, 2, 4].map((i) => Number.parseInt(full.slice(i, i + 2), 16));
                }
                // \`Color(a).mix(Color(b), 0.5).hex()\` from the \`color\` package (equal alpha).
                function mixHalfHex(a, b) {
                  const ca = parseRgb(a);
                  const cb = parseRgb(b);
                  return '#' + ca.map((v, i) => Math.round((v + cb[i]) / 2).toString(16).padStart(2, '0')).join('').toUpperCase();
                }
                // v7 BottomTabBar: one item per route, rendered from each descriptor's options.
                export function BottomTabBar({ state, descriptors, navigation, insets, theme: themeProp } = {}) {
                  const safe = insets ?? React.useContext(SafeAreaInsetsContext);
                  // v6 getPaddingBottom: Math.max(insets.bottom - Platform.select({ ios: 4, default: 0 }), 0);
                  // v7 pads by the whole inset.
                  const paddingBottom = Math.max(safe.bottom - IOS_TAB_BAR_INSET_REDUCTION, 0);
                  const theme = themeProp ?? DefaultTheme;
                  const colors = theme.colors ?? DefaultTheme.colors;
                  const fonts = theme.fonts ?? DefaultTheme.fonts;
                  const focusedRoute = state.routes[state.index];
                  const activeOptions = descriptors[focusedRoute.key]?.options ?? {};
                  const backgroundElement = typeof activeOptions.tabBarBackground === 'function'
                    ? activeOptions.tabBarBackground()
                    : null;
                  const tabItems = state.routes.map((route, idx) => {
                    const focused = idx === state.index;
                    const opts = descriptors[route.key]?.options ?? {};
                    const activeTintColor = opts.tabBarActiveTintColor ?? colors.primary;
                    const inactiveTintColor = opts.tabBarInactiveTintColor ?? mixHalfHex(colors.text, colors.card);
                    const color = focused ? activeTintColor : inactiveTintColor;
                    const label = typeof opts.tabBarLabel === 'string' ? opts.tabBarLabel : (opts.title ?? route.name);
                    const icon = typeof opts.tabBarIcon === 'function'
                      ? React.createElement(
                          View,
                          { style: { width: ICON_SIZE_WIDE, height: ICON_SIZE_TALL } },
                          React.createElement(
                            View,
                            {
                              style: {
                                position: 'absolute',
                                alignSelf: 'center',
                                alignItems: 'center',
                                justifyContent: 'center',
                                height: '100%',
                                width: '100%',
                              },
                            },
                            opts.tabBarIcon({ focused, color, size: ICON_SIZE_ROUND })
                          )
                        )
                      : null;
                    const labelEl = opts.tabBarShowLabel === false
                      ? null
                      : React.createElement(
                          Text,
                          { style: [{ textAlign: 'center', fontSize: 10 }, fonts.medium, { color }, opts.tabBarLabelStyle] },
                          label
                        );
                    const Button = typeof opts.tabBarButton === 'function' ? opts.tabBarButton : Pressable;
                    return React.createElement(
                      View,
                      { key: route.key, style: [{ flex: 1, borderRadius: 0 }, opts.tabBarItemStyle] },
                      React.createElement(
                        Button,
                        {
                          testID: opts.tabBarButtonTestID ?? 'tab-' + route.name.toLowerCase(),
                          accessibilityRole: 'tab',
                          accessibilityState: { selected: focused },
                          onPress: () => navigation.navigate(route.name),
                          style: {
                            alignItems: 'center',
                            borderRadius: 10,
                            flex: 1,
                            backgroundColor: 'transparent',
                            justifyContent: 'flex-start',
                            flexDirection: 'column',
                            padding: 5,
                          },
                        },
                        icon,
                        labelEl
                      )
                    );
                  });
                  return React.createElement(
                    View,
                    {
                      testID: 'bottom-tab-bar',
                      style: [
                        {
                          borderTopWidth: StyleSheet.hairlineWidth,
                          backgroundColor: backgroundElement != null ? 'transparent' : colors.card,
                          borderColor: colors.border,
                          height: TABBAR_HEIGHT_UIKIT + paddingBottom,
                          paddingBottom,
                          paddingHorizontal: Math.max(safe.left, safe.right),
                        },
                        activeOptions.tabBarStyle,
                      ],
                    },
                    React.createElement(
                      View,
                      { style: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 } },
                      backgroundElement
                    ),
                    React.createElement(
                      View,
                      { style: { flex: 1, flexDirection: 'row' } },
                      ...tabItems
                    )
                  );
                }
                export function createBottomTabNavigator(config = {}) {
                  const screens = config?.screens ?? {};
                  const entries = Object.entries(screens);
                  function BottomTabsComponent(props = {}) {
                    const [activeIdx, setActiveIdx] = useState(0);
                    if (entries.length === 0) return null;
                    const optionsOf = (spec) => ({
                      ...(config.screenOptions ?? {}),
                      ...(typeof spec === 'object' ? (spec.options ?? {}) : {}),
                    });
                    const [, activeSpec] = entries[activeIdx] ?? entries[0];
                    const ActiveScreen = typeof activeSpec === 'function' ? activeSpec : activeSpec?.screen;
                    const state = { index: activeIdx, routes: entries.map(([name]) => ({ key: name, name })) };
                    const descriptors = Object.fromEntries(entries.map(([name, spec]) => [name, { options: optionsOf(spec) }]));
                    const navigation = { navigate: (name) => setActiveIdx(entries.findIndex(([n]) => n === name)) };
                    return React.createElement(
                      View,
                      { style: { flex: 1, flexDirection: 'column' } },
                      React.createElement(
                        View,
                        { style: { flex: 1 } },
                        ActiveScreen ? React.createElement(ActiveScreen, props) : null
                      ),
                      React.createElement(BottomTabBar, { state, descriptors, navigation, theme: props?.theme })
                    );
                  }
                  return { config, Component: BottomTabsComponent };
                }
                export default { createBottomTabNavigator, useBottomTabBarHeight, BottomTabBar };
              `,
              loader: 'js',
            };

          case '@react-navigation/elements':
            return {
              contents: `
                import React from 'react';
                import { Text as RNText, Pressable } from ${JSON.stringify(OPENPEACH_RN_RUNTIME_PATH)};
                export function Text(props = {}) { return React.createElement(RNText, props, props.children); }
                export function Button(props = {}) {
                  return React.createElement(
                    Pressable,
                    { onPress: props.onPress, style: props.style },
                    React.createElement(RNText, null, props.children)
                  );
                }
                export function PlatformPressable(props = {}) {
                  return React.createElement(Pressable, props, props.children);
                }
                export default { Text, Button, PlatformPressable };
              `,
              loader: 'js',
            };

          case 'react-native-view-shot':
            return {
              contents: `export { ViewShot, captureRef, captureScreen, releaseCapture, getCapturedViewShot } from ${JSON.stringify(VISUAL_PRIMITIVES_RUNTIME_PATH)};\nexport { ViewShot as default } from ${JSON.stringify(VISUAL_PRIMITIVES_RUNTIME_PATH)};\n`,
              loader: 'js',
            };

          case '@shopify/flash-list':
            return {
              contents: `
                import React from 'react';
                import { FlatList, Animated } from ${JSON.stringify(OPENPEACH_RN_RUNTIME_PATH)};
                export const FlashList = React.forwardRef(function FlashList(props, ref) {
                  return React.createElement(FlatList, { ...props, ref });
                });
                export const MasonryFlashList = FlashList;
                export const AnimatedFlashList = Animated && Animated.createAnimatedComponent
                  ? Animated.createAnimatedComponent(FlashList)
                  : FlashList;
                export function useRecyclingState(initialState, deps) {
                  return React.useState(typeof initialState === 'function' ? initialState() : initialState);
                }
                export function useMappingHelper() {
                  return { getMappingKey: (itemKey, index) => String(itemKey ?? index) };
                }
                export default { FlashList, MasonryFlashList, AnimatedFlashList, useRecyclingState, useMappingHelper };
              `,
              loader: 'js',
            };

          case 'expo-modules-core':
            return {
              contents: `
                import React from 'react';
                import { Platform as RNPlatform, View } from ${JSON.stringify(OPENPEACH_RN_RUNTIME_PATH)};
                export class CodedError extends Error {
                  constructor(code, message) { super(message || code); this.code = code; }
                }
                export class UnavailabilityError extends CodedError {
                  constructor(moduleName, propertyName) {
                    super('ERR_UNAVAILABLE', \`The method or property \${moduleName}.\${propertyName} is not available.\`);
                  }
                }
                export class EventEmitter {
                  constructor() { this._l = new Map(); }
                  addListener(event, fn) {
                    const set = this._l.get(event) || new Set();
                    set.add(fn); this._l.set(event, set);
                    return { remove: () => set.delete(fn) };
                  }
                  removeAllListeners(event) { event ? this._l.delete(event) : this._l.clear(); }
                  removeSubscription(sub) { sub && sub.remove && sub.remove(); }
                  emit(event, ...args) { const s = this._l.get(event); if (s) s.forEach((fn) => fn(...args)); }
                  listenerCount(event) { return (this._l.get(event) || new Set()).size; }
                }
                export const LegacyEventEmitter = EventEmitter;
                export class NativeModule extends EventEmitter {}
                export class SharedObject extends EventEmitter { release() {} }
                export class SharedRef extends SharedObject {}
                export const Platform = {
                  OS: (RNPlatform && RNPlatform.OS) || 'ios',
                  select(specifics) {
                    if (!specifics || typeof specifics !== 'object') return undefined;
                    const os = (RNPlatform && RNPlatform.OS) || 'ios';
                    if (os in specifics) return specifics[os];
                    if ('native' in specifics) return specifics.native;
                    return specifics.default;
                  },
                  isDOMAvailable: typeof window !== 'undefined',
                  canUseEventListeners: typeof window !== 'undefined',
                  canUseViewport: typeof window !== 'undefined',
                };
                export const PermissionStatus = { GRANTED: 'granted', DENIED: 'denied', UNDETERMINED: 'undetermined' };
                export function createPermissionHook({ getMethod, requestMethod } = {}) {
                  return function usePermission() {
                    const [status, setStatus] = React.useState({ status: 'granted', granted: true, canAskAgain: true, expires: 'never' });
                    const req = React.useCallback(async () => {
                      const next = requestMethod ? await requestMethod() : status;
                      if (next) setStatus(next);
                      return next || status;
                    }, [status]);
                    const get = React.useCallback(async () => {
                      const next = getMethod ? await getMethod() : status;
                      if (next) setStatus(next);
                      return next || status;
                    }, [status]);
                    return [status, req, get];
                  };
                }
                const _webModules = new Map();
                export function registerWebModule(Mod, name) {
                  const inst = typeof Mod === 'function' ? new Mod() : Mod;
                  if (name) _webModules.set(name, inst);
                  return inst;
                }
                function _makeModuleProxy(name) {
                  return new Proxy(new NativeModule(), {
                    get(t, p) {
                      if (p in t) return t[p];
                      if (p === 'then' || typeof p === 'symbol') return undefined;
                      return () => Promise.resolve(null);
                    },
                  });
                }
                export function requireOptionalNativeModule(name) {
                  return _webModules.get(name) || (globalThis.expo && globalThis.expo.modules && globalThis.expo.modules[name]) || _makeModuleProxy(name);
                }
                export function requireNativeModule(name) {
                  return requireOptionalNativeModule(name);
                }
                export function requireNativeViewManager(name) {
                  return React.forwardRef(function NativeViewStub(props, ref) {
                    return React.createElement(View, { ...props, ref });
                  });
                }
                export const requireNativeView = requireNativeViewManager;
                export const uuid = { v4: () => '00000000-0000-4000-8000-000000000000' };
                export default {
                  CodedError, UnavailabilityError, EventEmitter, LegacyEventEmitter, NativeModule, SharedObject, SharedRef,
                  Platform, PermissionStatus, createPermissionHook, registerWebModule,
                  requireNativeModule, requireOptionalNativeModule, requireNativeViewManager, requireNativeView, uuid,
                };
              `,
              loader: 'js',
            };

          case 'expo-router/head':
            return {
              contents: `export function Head() { return null; }\nexport default Head;\n`,
              loader: 'js',
            };

          case 'expo-status-bar':
            return {
              contents: `
                import React from 'react';
                export function StatusBar() { return null; }
                export function setStatusBarStyle() {}
                export function setStatusBarHidden() {}
                export function setStatusBarBackgroundColor() {}
                export function setStatusBarTranslucent() {}
                export function setStatusBarNetworkActivityIndicatorVisible() {}
                export default {
                  StatusBar,
                  setStatusBarStyle,
                  setStatusBarHidden,
                  setStatusBarBackgroundColor,
                  setStatusBarTranslucent,
                  setStatusBarNetworkActivityIndicatorVisible,
                };
              `,
              loader: 'js',
            };

          case 'expo-sqlite':
            return {
              contents: `export {
  SQLiteDatabase,
  SQLiteStatement,
  openDatabaseSync,
  openDatabaseAsync,
  deleteDatabaseSync,
  deleteDatabaseAsync,
  SQLiteProvider,
  useSQLiteContext,
  default,
} from ${JSON.stringify(SQLITE_RUNTIME_PATH)};\n`,
              loader: 'js',
            };

          case 'lucide-react-native':
            return {
              contents: `
                const vp = require(${JSON.stringify(VISUAL_PRIMITIVES_RUNTIME_PATH)});
                const iconProto = new Proxy({}, {
                  get(_target, prop) {
                    if (prop === '__esModule') return true;
                    if (prop === 'default') return iconExports;
                    if (prop === 'createLucideIcon') return vp.createLucideIcon;
                    if (prop === 'LUCIDE_ICON_PATHS') return vp.LUCIDE_ICON_PATHS;
                    if (prop === 'then' || typeof prop === 'symbol') return undefined;
                    return vp.getLucideIcon(String(prop));
                  },
                });
                const iconExports = Object.create(iconProto);
                module.exports = iconExports;
              `,
              loader: 'js',
            };

          case '@expo-google-fonts':
            return {
              contents: `
                const googleFontProto = new Proxy({}, {
                  get(_target, prop) {
                    if (prop === '__esModule') return true;
                    if (prop === 'default') return googleFontExports;
                    if (prop === 'useFonts') return () => [true, null];
                    if (prop === '__metadata__') return {};
                    if (prop === 'then' || typeof prop === 'symbol') return undefined;
                    return String(prop);
                  },
                });
                const googleFontExports = Object.create(googleFontProto);
                module.exports = googleFontExports;
              `,
              loader: 'js',
            };

          case 'styled-components/native':
            return {
              contents: `
                import React from 'react';
                import * as RN from ${JSON.stringify(OPENPEACH_RN_RUNTIME_PATH)};

                export const ThemeContext = React.createContext({});
                export function ThemeProvider({ theme = {}, children }) {
                  return React.createElement(ThemeContext.Provider, { value: theme }, children);
                }
                export function useTheme() {
                  return React.useContext(ThemeContext) || {};
                }
                export function css(strings, ...exprs) {
                  return { __css: true, strings, exprs };
                }
                function camelProp(k) {
                  return k.trim().replace(/-([a-z])/g, (_, c) => c.toUpperCase());
                }
                function parseCssToRnStyle(raw) {
                  const style = {};
                  if (!raw || typeof raw !== 'string') return style;
                  for (const decl of raw.split(';')) {
                    const idx = decl.indexOf(':');
                    if (idx === -1) continue;
                    const key = camelProp(decl.slice(0, idx));
                    const val = decl.slice(idx + 1).trim();
                    if (!key || !val) continue;
                    if (/^-?\\d+(\\.\\d+)?px$/.test(val)) {
                      style[key] = parseFloat(val);
                    } else if (/^-?\\d+(\\.\\d+)?$/.test(val) && key !== 'fontWeight') {
                      style[key] = parseFloat(val);
                    } else {
                      style[key] = val;
                    }
                  }
                  return style;
                }
                function evalTemplate(strings, exprs, props) {
                  if (!Array.isArray(strings)) return '';
                  let out = '';
                  for (let i = 0; i < strings.length; i++) {
                    out += strings[i] || '';
                    if (i < exprs.length) {
                      const e = exprs[i];
                      let v = typeof e === 'function' ? e(props) : e;
                      if (v && typeof v === 'object' && v.__css) {
                        v = evalTemplate(v.strings, v.exprs, props);
                      }
                      if (v !== undefined && v !== null && v !== false) out += String(v);
                    }
                  }
                  return out;
                }
                function makeStyled(Component, extraAttrs) {
                  const builder = (strings, ...exprs) => {
                    const StyledComp = React.forwardRef((props, ref) => {
                      const theme = React.useContext(ThemeContext) || {};
                      const mergedBase = { theme, ...props };
                      const attrsObj = typeof extraAttrs === 'function' ? extraAttrs(mergedBase) : (extraAttrs || {});
                      const fullProps = { ...attrsObj, ...props, theme };
                      const cssText = evalTemplate(strings, exprs, fullProps);
                      const parsed = parseCssToRnStyle(cssText);
                      const combinedStyle = props.style
                        ? (Array.isArray(props.style) ? [parsed, ...props.style] : [parsed, props.style])
                        : parsed;
                      const { theme: _t, ...passProps } = fullProps;
                      return React.createElement(Component || RN.View, { ...passProps, ref, style: combinedStyle }, props.children);
                    });
                    StyledComp.displayName = 'Styled(' + (typeof Component === 'string' ? Component : (Component && (Component.displayName || Component.name)) || 'View') + ')';
                    return StyledComp;
                  };
                  builder.attrs = (attrs) => makeStyled(Component, attrs);
                  return builder;
                }
                const styled = new Proxy(
                  (Component) => makeStyled(Component, null),
                  {
                    get(_target, prop) {
                      if (typeof prop !== 'string') return undefined;
                      const comp = RN[prop] || RN.View;
                      return makeStyled(comp, null);
                    },
                  }
                );
                export default styled;
              `,
              loader: 'js',
            };

          case 'react-native-paper':
            return {
              contents: `
                import React from 'react';
                import * as RN from ${JSON.stringify(OPENPEACH_RN_RUNTIME_PATH)};

                export const DefaultTheme = { dark: false, colors: { primary: '#6200ee', background: '#f6f6f6', surface: '#ffffff', text: '#000000' } };
                export const MD3LightTheme = DefaultTheme;
                export const MD3DarkTheme = { dark: true, colors: { primary: '#bb86fc', background: '#121212', surface: '#1e1e1e', text: '#ffffff' } };
                export function Provider({ children }) { return children ?? null; }
                export const PaperProvider = Provider;
                export function Button({ children, onPress, style, color, mode, ...rest }) {
                  const bg = mode === 'contained' ? (color || '#2182BD') : 'transparent';
                  return React.createElement(
                    RN.TouchableOpacity,
                    { onPress, style: [{ backgroundColor: bg, paddingHorizontal: 16, paddingVertical: 10, borderRadius: 6, alignItems: 'center', justifyContent: 'center' }, style], ...rest },
                    typeof children === 'string'
                      ? React.createElement(RN.Text, { style: { color: mode === 'contained' ? '#FFFFFF' : (color || '#2182BD'), fontWeight: '600', fontSize: 15 } }, children)
                      : children
                  );
                }
                export function TextInput({ label, value, onChangeText, style, ...rest }) {
                  return React.createElement(RN.TextInput, { placeholder: label, value, onChangeText, style: [{ borderWidth: 1, borderColor: '#CCCCCC', borderRadius: 4, padding: 10, backgroundColor: '#FFFFFF' }, style], ...rest });
                }
                export function Searchbar({ placeholder, value, onChangeText, style, ...rest }) {
                  return React.createElement(RN.TextInput, { placeholder: placeholder || 'Search', value, onChangeText, style: [{ borderWidth: 1, borderColor: '#DDDDDD', borderRadius: 8, padding: 10, backgroundColor: '#FFFFFF' }, style], ...rest });
                }
                export function ActivityIndicator(props) { return React.createElement(RN.ActivityIndicator, props); }
                export function Text({ children, style, ...rest }) { return React.createElement(RN.Text, { style, ...rest }, children); }
                export function Card({ children, style, ...rest }) { return React.createElement(RN.View, { style: [{ backgroundColor: '#FFFFFF', borderRadius: 8, padding: 12 }, style], ...rest }, children); }
                Card.Cover = ({ source, style, ...rest }) => React.createElement(RN.Image, { source, style: [{ width: '100%', height: 180 }, style], ...rest });
                Card.Content = ({ children, style, ...rest }) => React.createElement(RN.View, { style: [{ padding: 8 }, style], ...rest }, children);
                Card.Title = ({ title, subtitle }) => React.createElement(RN.View, null, title ? React.createElement(RN.Text, null, title) : null, subtitle ? React.createElement(RN.Text, null, subtitle) : null);
                export const List = {
                  Accordion: ({ title, children }) => React.createElement(RN.View, null, React.createElement(RN.Text, null, title), children),
                  Item: ({ title, description, onPress }) => React.createElement(RN.TouchableOpacity, { onPress }, React.createElement(RN.Text, null, title), description ? React.createElement(RN.Text, null, description) : null),
                  Section: ({ children }) => React.createElement(RN.View, null, children),
                  Icon: () => null,
                };
                export const Avatar = {
                  Icon: ({ style }) => React.createElement(RN.View, { style: [{ width: 48, height: 48, borderRadius: 24, backgroundColor: '#2182BD' }, style] }),
                  Image: ({ source, size = 48, style }) => React.createElement(RN.Image, { source, style: [{ width: size, height: size, borderRadius: size / 2 }, style] }),
                  Text: ({ label, size = 48, style }) => React.createElement(RN.View, { style: [{ width: size, height: size, borderRadius: size / 2, backgroundColor: '#2182BD', alignItems: 'center', justifyContent: 'center' }, style] }, React.createElement(RN.Text, { style: { color: '#FFFFFF' } }, label)),
                };
                export const Divider = ({ style }) => React.createElement(RN.View, { style: [{ height: 1, backgroundColor: '#E0E0E0' }, style] });
                export const Colors = { red800: '#C62828', blue300: '#64B5F6', white: '#FFFFFF', black: '#000000' };
                export default { Provider, PaperProvider, Button, TextInput, Searchbar, ActivityIndicator, Text, Card, List, Avatar, Divider, Colors, DefaultTheme, MD3LightTheme, MD3DarkTheme };
              `,
              loader: 'js',
            };

          case '@tanstack/react-query':
            return {
              contents: `
                import React from 'react';
                const QueryClientContext = React.createContext(null);
                export class QueryCache {
                  constructor(config) { this.config = config || {}; this._queries = new Map(); this._listeners = new Set(); }
                  getAll() { return Array.from(this._queries.values()); }
                  find(filters) { return this.getAll()[0]; }
                  findAll() { return this.getAll(); }
                  subscribe(listener) { this._listeners.add(listener); return () => this._listeners.delete(listener); }
                  clear() { this._queries.clear(); }
                }
                export class MutationCache {
                  constructor(config) { this.config = config || {}; this._mutations = []; this._listeners = new Set(); }
                  getAll() { return this._mutations; }
                  subscribe(listener) { this._listeners.add(listener); return () => this._listeners.delete(listener); }
                  clear() { this._mutations = []; }
                }
                export class QueryClient {
                  constructor(opts) {
                    this._opts = opts || {};
                    this._cache = new Map();
                    this._queryCache = (opts && opts.queryCache) || new QueryCache();
                    this._mutationCache = (opts && opts.mutationCache) || new MutationCache();
                  }
                  getQueryCache() { return this._queryCache; }
                  getMutationCache() { return this._mutationCache; }
                  getDefaultOptions() { return this._opts.defaultOptions || {}; }
                  setDefaultOptions(o) { this._opts.defaultOptions = o || {}; }
                  mount() {}
                  unmount() {}
                  isFetching() { return 0; }
                  isMutating() { return 0; }
                  invalidateQueries() { return Promise.resolve(); }
                  refetchQueries() { return Promise.resolve(); }
                  cancelQueries() { return Promise.resolve(); }
                  removeQueries() {}
                  resetQueries() { return Promise.resolve(); }
                  fetchQuery(opts) { return opts && typeof opts.queryFn === 'function' ? Promise.resolve(opts.queryFn({ queryKey: opts.queryKey || [] })) : Promise.resolve(undefined); }
                  prefetchQuery(opts) { return this.fetchQuery(opts).then(() => undefined); }
                  setQueryData(k, v) { this._cache.set(JSON.stringify(k), typeof v === 'function' ? v(this.getQueryData(k)) : v); }
                  getQueryData(k) { return this._cache.get(JSON.stringify(k)); }
                  clear() { this._cache.clear(); this._queryCache.clear(); this._mutationCache.clear(); }
                }
                export function QueryClientProvider({ client, children }) {
                  const c = React.useMemo(() => client || new QueryClient(), [client]);
                  return React.createElement(QueryClientContext.Provider, { value: c }, children);
                }
                export function useQueryClient() {
                  return React.useContext(QueryClientContext) || new QueryClient();
                }
                export function useQuery(options = {}) {
                  const [state, setState] = React.useState({
                    data: options.initialData ?? options.placeholderData,
                    error: null,
                    isLoading: false,
                    isPending: false,
                    isFetching: false,
                    isError: false,
                    isSuccess: true,
                    status: 'success',
                  });
                  const refetch = React.useCallback(async () => state, [state]);
                  return { ...state, refetch };
                }
                export function useMutation(options = {}) {
                  const [isPending, setIsPending] = React.useState(false);
                  const mutateAsync = React.useCallback(async (vars) => {
                    setIsPending(true);
                    try {
                      const res = options.mutationFn ? await options.mutationFn(vars) : undefined;
                      options.onSuccess?.(res, vars);
                      return res;
                    } finally {
                      setIsPending(false);
                    }
                  }, []);
                  const mutate = React.useCallback((vars) => { mutateAsync(vars).catch(() => {}); }, [mutateAsync]);
                  return { mutate, mutateAsync, isPending, isLoading: isPending, isError: false, error: null, reset: () => {} };
                }
                export const notifyManager = {
                  setScheduler() {},
                  setBatchNotifyFunction() {},
                  batch(cb) { return cb ? cb() : undefined; },
                  batchCalls(cb) { return cb; },
                  schedule(cb) { if (cb) cb(); },
                };
                export const focusManager = {
                  setEventListener() {},
                  setFocused() {},
                  isFocused() { return true; },
                };
                export const onlineManager = {
                  setEventListener() {},
                  setOnline() {},
                  isOnline() { return true; },
                };
                export default { QueryCache, MutationCache, QueryClient, QueryClientProvider, useQueryClient, useQuery, useMutation, notifyManager, focusManager, onlineManager };
              `,
              loader: 'js',
            };

          case 'i18next':
            return {
              contents: `
                const __resolveNested = (obj, pathStr) => {
                  if (!obj || typeof obj !== 'object') return undefined;
                  if (Object.prototype.hasOwnProperty.call(obj, pathStr)) return obj[pathStr];
                  const parts = String(pathStr).split('.');
                  let cur = obj;
                  for (const part of parts) {
                    if (cur && typeof cur === 'object' && Object.prototype.hasOwnProperty.call(cur, part)) {
                      cur = cur[part];
                    } else {
                      return undefined;
                    }
                  }
                  return cur;
                };
                const __interpolate = (str, opts) => {
                  if (typeof str !== 'string' || !opts || typeof opts !== 'object') return str;
                  return str.replace(/\\{\\{\\s*([^}]+?)\\s*\\}\\}/g, (_, k) =>
                    opts[k] !== undefined && opts[k] !== null ? String(opts[k]) : ''
                  );
                };
                const __lookupKey = (data, lng, fallbackLng, key, defaultNS) => {
                  if (!data || typeof data !== 'object') return undefined;
                  const langs = [];
                  for (const candidate of [lng, typeof lng === 'string' ? lng.split('-')[0] : null, fallbackLng, typeof fallbackLng === 'string' ? fallbackLng.split('-')[0] : null, 'en']) {
                    if (candidate && !langs.includes(candidate)) langs.push(candidate);
                  }
                  const raw = String(key ?? '');
                  const colonIdx = raw.indexOf(':');
                  const ns = colonIdx >= 0 ? raw.slice(0, colonIdx) : null;
                  const pathKey = colonIdx >= 0 ? raw.slice(colonIdx + 1) : raw;
                  for (const l of langs) {
                    const bundle = data[l];
                    if (!bundle || typeof bundle !== 'object') continue;
                    if (ns && bundle[ns]) {
                      const hit = __resolveNested(bundle[ns], pathKey);
                      if (typeof hit === 'string') return hit;
                    }
                    if (defaultNS && bundle[defaultNS]) {
                      const hit = __resolveNested(bundle[defaultNS], pathKey);
                      if (typeof hit === 'string') return hit;
                    }
                    const direct = __resolveNested(bundle, ns ? ns + '.' + pathKey : pathKey);
                    if (typeof direct === 'string') return direct;
                    if (bundle.translation) {
                      const tr = __resolveNested(bundle.translation, ns ? ns + '.' + pathKey : pathKey);
                      if (typeof tr === 'string') return tr;
                    }
                  }
                  return undefined;
                };
                const i18n = {
                  language: 'en',
                  resolvedLanguage: 'en',
                  languages: ['en'],
                  isInitialized: true,
                  options: { fallbackLng: 'en', defaultNS: 'translation' },
                  services: { resourceStore: { data: {} } },
                  use() { return i18n; },
                  init(opts) {
                    if (opts && typeof opts === 'object') {
                      i18n.options = { ...i18n.options, ...opts };
                      if (opts.resources && typeof opts.resources === 'object') {
                        i18n.services.resourceStore.data = { ...i18n.services.resourceStore.data, ...opts.resources };
                      }
                      if (typeof opts.lng === 'string' && opts.lng) {
                        i18n.language = opts.lng;
                        i18n.resolvedLanguage = opts.lng.split('-')[0] || opts.lng;
                        i18n.languages = [opts.lng, i18n.resolvedLanguage];
                      }
                    }
                    i18n.isInitialized = true;
                    globalThis.__openpeachI18n = i18n;
                    return Promise.resolve(i18n.t);
                  },
                  changeLanguage(lng) {
                    i18n.language = lng || 'en';
                    i18n.resolvedLanguage = String(i18n.language).split('-')[0] || i18n.language;
                    return Promise.resolve(i18n.t);
                  },
                  dir(lng) { return /^(ar|he|fa|ur)/.test(String(lng || i18n.language)) ? 'rtl' : 'ltr'; },
                  exists(key) {
                    const fb = Array.isArray(i18n.options.fallbackLng) ? i18n.options.fallbackLng[0] : i18n.options.fallbackLng;
                    return __lookupKey(i18n.services.resourceStore.data, i18n.language, fb, key, i18n.options.defaultNS) !== undefined;
                  },
                  getFixedT() { return i18n.t; },
                  hasResourceBundle(lng, ns) {
                    return Boolean(i18n.services.resourceStore.data?.[lng]?.[ns]);
                  },
                  addResourceBundle(lng, ns, res) {
                    if (!i18n.services.resourceStore.data[lng]) i18n.services.resourceStore.data[lng] = {};
                    i18n.services.resourceStore.data[lng][ns] = res;
                    return i18n;
                  },
                  t(key, opts) {
                    const fb = Array.isArray(i18n.options.fallbackLng) ? i18n.options.fallbackLng[0] : i18n.options.fallbackLng;
                    const hit = __lookupKey(i18n.services.resourceStore.data, i18n.language, fb, key, i18n.options.defaultNS);
                    if (typeof hit === 'string') return __interpolate(hit, opts);
                    return (opts && typeof opts.defaultValue === 'string') ? __interpolate(opts.defaultValue, opts) : String(key ?? '');
                  },
                  on() {},
                  off() {},
                };
                globalThis.__openpeachI18n = i18n;
                export const dir = i18n.dir;
                export const t = i18n.t;
                export const changeLanguage = i18n.changeLanguage;
                export default i18n;
              `,
              loader: 'js',
            };

          case 'react-i18next':
            return {
              contents: `
                import React from 'react';
                const getI18n = () => globalThis.__openpeachI18n || {
                  language: 'en',
                  resolvedLanguage: 'en',
                  dir(lng) { return /^(ar|he|fa|ur)/.test(String(lng || 'en')) ? 'rtl' : 'ltr'; },
                  changeLanguage: async () => {},
                  t: (key, opts) => (opts && typeof opts.defaultValue === 'string') ? opts.defaultValue : String(key ?? ''),
                };
                export const initReactI18next = { type: '3rdParty', init() {} };
                export function useTranslation(ns) {
                  const inst = getI18n();
                  return {
                    t: (key, opts) => {
                      const fullKey = (typeof ns === 'string' && typeof key === 'string' && !key.includes(':')) ? ns + ':' + key : key;
                      return inst.t(fullKey, opts);
                    },
                    i18n: inst,
                    ready: true,
                  };
                }
                export function I18nextProvider({ children }) { return children ?? null; }
                export function Trans({ children, i18nKey }) {
                  const inst = getI18n();
                  return children ?? (i18nKey ? inst.t(i18nKey) : null);
                }
                export default { initReactI18next, useTranslation, I18nextProvider, Trans };
              `,
              loader: 'js',
            };

          case 'livekit-client':
            return {
              contents: `
                export class Room {
                  constructor() { this.state = 'disconnected'; this.remoteParticipants = new Map(); }
                  async connect() { this.state = 'connected'; }
                  async disconnect() { this.state = 'disconnected'; }
                  on() { return this; }
                  off() { return this; }
                }
                export const RoomEvent = { Connected: 'connected', Disconnected: 'disconnected', TrackSubscribed: 'trackSubscribed', TrackUnsubscribed: 'trackUnsubscribed', ParticipantConnected: 'participantConnected', ParticipantDisconnected: 'participantDisconnected', DataReceived: 'dataReceived' };
                export const ConnectionState = { Connected: 'connected', Disconnected: 'disconnected', Connecting: 'connecting', Reconnecting: 'reconnecting' };
                export const Track = { Kind: { Video: 'video', Audio: 'audio', Unknown: 'unknown' }, Source: { Camera: 'camera', Microphone: 'microphone', ScreenShare: 'screen_share', Unknown: 'unknown' } };
                export const VideoPresets = { h720: { width: 1280, height: 720, frameRate: 30 }, h1080: { width: 1920, height: 1080, frameRate: 30 }, h540: { width: 960, height: 540, frameRate: 24 } };
                export default { Room, RoomEvent, ConnectionState, Track, VideoPresets };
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

      // Canonical realpath for the project root so tsconfig aliases and relative imports
      // resolve to the same physical module path even under symlinked directories (e.g. git worktrees or /var -> /private/var).
      const resolvedProjectRoot = fs.realpathSync(path.resolve(resolved.projectDir));

      // 6. tsconfig.json path aliases (covers both assets like `@/assets/*` and source modules like `@/*`)
      // Exclude `#`-prefixed package.json subpath imports so Bun resolves `package.json#imports` natively.
      if (Object.keys(resolved.tsconfigPaths).length > 0) {
        build.onResolve({ filter: /^[^./#]/ }, (args) => {
          if (path.isAbsolute(args.path) || /^[A-Za-z]:[\\/]/.test(args.path)) {
            return undefined;
          }
          const targets = resolveTsconfigAlias(args.path, resolvedProjectRoot, resolved.tsconfigPaths);
          for (const target of targets) {
            if (STATIC_ASSET_EXT_REGEX.test(target) && isFile(target)) {
              return { path: fs.realpathSync(target), namespace: 'openpeach-project-static-asset' };
            }
            const codeTarget = resolveWithExtensions(target, platform);
            if (codeTarget) {
              return { path: fs.realpathSync(codeTarget) };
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

      // 7b. Relative source imports inside the resolved project directory
      // (ensures deterministic `.ts`/`.tsx`/`.js`/platform extension resolution
      // even when Bun.build runs inside a parent ESM workspace package).
      // Metro applies platform extensions to every module it resolves, so the overlay node_modules
      // (installed outside the project) get them too, e.g. @react-navigation's useDocumentTitle.native.js.
      const platformResolvedRoots = [
        resolvedProjectRoot,
        ...extraSearchDirs.filter((d) => fs.existsSync(d)).map((d) => fs.realpathSync(d)),
      ];
      build.onResolve({ filter: /^\.\.?\// }, (args) => {
        if (args.namespace !== 'file' || !args.resolveDir) return undefined;
        if (STATIC_ASSET_EXT_REGEX.test(args.path)) return undefined;
        const absResolveDir = fs.realpathSync(path.resolve(args.resolveDir));
        if (!platformResolvedRoots.some((root) => absResolveDir === root || absResolveDir.startsWith(root + path.sep))) {
          return undefined;
        }
        const candidate = path.resolve(absResolveDir, args.path);
        const resolvedFile = resolveWithExtensions(candidate, platform);
        if (resolvedFile && !STATIC_ASSET_EXT_REGEX.test(resolvedFile)) {
          return { path: resolvedFile };
        }
        return undefined;
      });

      // 7b. Resolve `#`-prefixed package.json subpath imports (e.g. `#platform` in `@opentelemetry/instrumentation`)
      // explicitly against the nearest enclosing package.json so Bun never drops declarations in extra overlay dirs.
      build.onResolve({ filter: /^#/ }, (args) => {
        if (!args.importer) return undefined;
        let dir = path.dirname(args.importer);
        for (let depth = 0; depth < 8; depth += 1) {
          const pkgJsonPath = path.join(dir, 'package.json');
          if (fs.existsSync(pkgJsonPath)) {
            try {
              const pkgJson = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8')) as {
                imports?: Record<string, unknown>;
              };
              const importsField = pkgJson.imports;
              if (importsField && typeof importsField === 'object' && args.path in importsField) {
                const rawTarget = importsField[args.path];
                const pickBrowserTarget = (val: unknown): string | null => {
                  if (typeof val === 'string') return val;
                  if (val && typeof val === 'object' && !Array.isArray(val)) {
                    const obj = val as Record<string, unknown>;
                    for (const key of ['browser', 'react-native', 'import', 'default', 'require']) {
                      if (key in obj) {
                        const found = pickBrowserTarget(obj[key]);
                        if (found) return found;
                      }
                    }
                  }
                  return null;
                };
                const relTarget = pickBrowserTarget(rawTarget);
                if (relTarget) {
                  const candidate = path.resolve(dir, relTarget);
                  if (fs.existsSync(candidate)) {
                    return { path: candidate };
                  }
                }
              }
            } catch {
              // Ignore malformed package.json
            }
            break;
          }
          const parent = path.dirname(dir);
          if (parent === dir) break;
          dir = parent;
        }
        return undefined;
      });

      // 8. Local project `node_modules` pure-JS package resolution (plus optional external overlay dirs)
      // Exclude `#`-prefixed package.json subpath imports so Bun resolves `package.json#imports` natively.
      build.onResolve({ filter: /^[^./#]/ }, (args) => {
        if (path.isAbsolute(args.path) || /^[A-Za-z]:[\\/]/.test(args.path)) {
          return undefined;
        }
        const parsed = parsePackageSpecifier(args.path);
        if (
          !parsed ||
          CORE_SHIMMED_PACKAGES.has(parsed.pkgName) ||
          hasTurboExpoModuleBinding(args.path) ||
          hasTurboExpoModuleBinding(parsed.pkgName)
        ) {
          return undefined;
        }
        // Real UI packages load their CommonJS build: Metro executes CommonJS, where an import cycle
        // (react-native-paper's theming <-> themes) reads a not-yet-initialised binding as undefined
        // instead of throwing like ES modules do.
        const entry = REAL_JS_UI_PACKAGES.has(parsed.pkgName) ? 'commonjs' : 'source';
        const localPkg = resolveLocalNodeModule(resolved.projectDir, args.path, platform, entry);
        if (localPkg) {
          return { path: localPkg.entryPath };
        }
        for (const overlayDir of extraSearchDirs) {
          const overlayPkg = resolveLocalNodeModule(overlayDir, args.path, platform, entry);
          if (overlayPkg) {
            return { path: overlayPkg.entryPath };
          }
        }
        return undefined;
      });
    },
  };
}

/**
 * Convenience helper that resolves any arbitrary RN/Expo project directory and
 * bundles it via `bundleReactNativeApp` with strict plugin precedence:
 *   1. `createMetroCompatPlugin` (authoritative `BRIDGE_REGISTRY` bridges + React/RN)
 *   2. `createProjectResolverPlugin` (project assets, tsconfig aliases, ecosystem adapters)
 *   3. Caller-provided `options.plugins`
 *   4. `createCommunityStubFallbackPlugin` (generic fallback stub for unshimmed modules)
 * Never mutates the target project directory.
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

  // `bundleReactNativeApp` prepends `createMetroCompatPlugin` (registry-backed real bridges)
  // before `plugins` and appends `createCommunityStubFallbackPlugin` after `plugins`,
  // guaranteeing real bridges always take precedence over project adapters and generic stubs.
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

// ============================================================================
// Phase 4: Autolinked Native Package Discovery & Framework Readiness
// ============================================================================

export type NativePackageAutolinkKind = 'expo-module' | 'cocoapods' | 'both' | 'declared-only';
export type NativePackageReadiness = 'sdk-native' | 'compiled-native' | 'legacy-bridge' | 'missing';

export interface AutolinkedNativePackage {
  name: string;
  version?: string;
  packageDir?: string;
  installed: boolean;
  autolinkKind: NativePackageAutolinkKind;
  podspecPath?: string;
  expoModuleConfigPath?: string;
  podspec?: ParsedPodspec;
  expoModuleConfig?: ParsedExpoModuleConfig;
  classifiedSources: ClassifiedNativeSources;
  nativeSourceCount: number;
  readiness: NativePackageReadiness;
  frameworkReady: boolean;
  legacyBridgeAvailable: boolean;
  reason: string;
}

export interface DiscoverAutolinkedNativePackagesOptions {
  /** Additional parent directories containing a `node_modules` folder (e.g. external dep overlays). */
  extraNodeModulesDirs?: string[];
  /** Optional environment map (defaults to `process.env`). */
  env?: Record<string, string | undefined>;
}

export interface AutolinkedNativePackagesReport {
  projectRoot: string;
  packages: AutolinkedNativePackage[];
  frameworkReady: boolean;
  recommendedPipeline: 'framework';
  pipelineReason: string;
  blockingPackages: string[];
  summary: {
    total: number;
    installed: number;
    sdkNative: number;
    compiledNative: number;
    legacyBridge: number;
    missing: number;
  };
}

/** Packages whose native iOS implementation is built into OpenPeachSDK / Fabric core. */
export const SDK_COVERED_NATIVE_PACKAGES: ReadonlySet<string> = new Set([
  'react-native',
  'expo-modules-core',
  'expo-font',
  'expo-haptics',
]);

/** Pure-JS RN/Expo ecosystem packages that do not require native iOS compilation. */
const KNOWN_PURE_JS_ECOSYSTEM_PACKAGES: ReadonlySet<string> = new Set([
  'expo',
  'expo-router',
  'expo-status-bar',
  'expo-constants',
  'expo-linking',
  'expo-asset',
  '@expo/vector-icons',
  'react-native-paper',
  'react-native-web',
]);

/** Known native RN/Expo packages recognized even when `node_modules` is not yet installed. */
const KNOWN_NATIVE_PACKAGES: ReadonlySet<string> = new Set([
  'expo-font',
  'expo-haptics',
  'expo-modules-core',
  'expo-symbols',
  'expo-media-library',
  'expo-splash-screen',
  'expo-system-ui',
  'expo-localization',
  'expo-sqlite',
  'expo-file-system',
  'expo-camera',
  'expo-av',
  'expo-image',
  'expo-secure-store',
  'expo-notifications',
  'expo-location',
  'expo-device',
  'expo-blur',
  'expo-linear-gradient',
  'react-native-safe-area-context',
  'react-native-screens',
  'react-native-gesture-handler',
  'react-native-reanimated',
  'react-native-svg',
  'react-native-view-shot',
  'react-native-webview',
  'react-native-maps',
  'react-native-mmkv',
  'react-native-nitro-modules',
  'react-native-worklets',
  '@react-native-async-storage/async-storage',
  '@react-native-community/netinfo',
  '@react-native-community/datetimepicker',
]);

function findPodspecInPackageDir(pkgDir: string): string | undefined {
  if (!isDirectory(pkgDir)) return undefined;
  const topEntries = fs.readdirSync(pkgDir);
  const topPodspec = topEntries.find((f) => f.endsWith('.podspec'));
  if (topPodspec) return path.join(pkgDir, topPodspec);

  const iosDir = path.join(pkgDir, 'ios');
  if (isDirectory(iosDir)) {
    const iosPodspec = fs.readdirSync(iosDir).find((f) => f.endsWith('.podspec'));
    if (iosPodspec) return path.join(iosDir, iosPodspec);
  }
  return undefined;
}

function listInstalledPackagesInNodeModules(nodeModulesDir: string): Map<string, string> {
  const found = new Map<string, string>();
  if (!isDirectory(nodeModulesDir)) return found;
  for (const entry of fs.readdirSync(nodeModulesDir, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue;
    const full = path.join(nodeModulesDir, entry.name);
    if (!isDirectory(full)) continue;
    if (entry.name.startsWith('@')) {
      for (const scoped of fs.readdirSync(full, { withFileTypes: true })) {
        if (scoped.name.startsWith('.')) continue;
        const scopedFull = path.join(full, scoped.name);
        if (isDirectory(scopedFull)) {
          found.set(`${entry.name}/${scoped.name}`, scopedFull);
        }
      }
    } else {
      found.set(entry.name, full);
    }
  }
  return found;
}

function isLikelyDeclaredNativePackage(pkgName: string): boolean {
  if (KNOWN_PURE_JS_ECOSYSTEM_PACKAGES.has(pkgName)) return false;
  if (SDK_COVERED_NATIVE_PACKAGES.has(pkgName) || KNOWN_NATIVE_PACKAGES.has(pkgName)) return true;
  if (pkgName.startsWith('react-native-') || pkgName.startsWith('@react-native-community/')) return true;
  if (pkgName.startsWith('expo-')) return true;
  return false;
}

/**
 * Discovers autolinked native RN/Expo packages in `projectRoot` by parsing
 * `.podspec` files (`parsePodspecSources`) and `expo-module.config.json`
 * (`parseExpoModuleConfig`) from `native-package-builder.ts`, and reports
 * capability-based `framework` vs `legacy` readiness without hard-coded app names.
 */
export function discoverAutolinkedNativePackages(
  projectRoot: string,
  options: DiscoverAutolinkedNativePackagesOptions = {},
): AutolinkedNativePackagesReport {
  const absRoot = path.resolve(projectRoot);
  const declaredVersions = new Map<string, string>();

  const pkgJsonPath = path.join(absRoot, 'package.json');
  if (isFile(pkgJsonPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8')) as {
        dependencies?: Record<string, string>;
        peerDependencies?: Record<string, string>;
      };
      for (const [name, ver] of Object.entries(pkg.dependencies ?? {})) {
        if (typeof ver === 'string') declaredVersions.set(name, ver);
      }
      for (const [name, ver] of Object.entries(pkg.peerDependencies ?? {})) {
        if (typeof ver === 'string' && !declaredVersions.has(name)) declaredVersions.set(name, ver);
      }
    } catch {
      // Ignore malformed package.json
    }
  }

  // Collect installed packages from project node_modules + optional overlay dirs
  const installedMap = new Map<string, string>();
  const searchRoots = [absRoot, ...(options.extraNodeModulesDirs ?? []).map((d) => path.resolve(d))];
  for (const root of searchRoots) {
    const nmDir = path.basename(root) === 'node_modules' ? root : path.join(root, 'node_modules');
    for (const [name, dir] of listInstalledPackagesInNodeModules(nmDir)) {
      if (!installedMap.has(name)) {
        installedMap.set(name, dir);
      }
    }
  }

  const candidateNames = new Set<string>([
    ...declaredVersions.keys(),
    ...installedMap.keys(),
  ]);

  const packages: AutolinkedNativePackage[] = [];

  for (const pkgName of Array.from(candidateNames).sort()) {
    if (pkgName === 'react' || pkgName === 'react-dom' || pkgName.startsWith('@types/')) continue;

    const pkgDir = installedMap.get(pkgName);
    const installed = Boolean(pkgDir);

    let podspecPath: string | undefined;
    let podspec: ParsedPodspec | undefined;
    let expoModuleConfigPath: string | undefined;
    let expoModuleConfig: ParsedExpoModuleConfig | undefined;

    if (pkgDir) {
      const expoCfg = path.join(pkgDir, 'expo-module.config.json');
      if (isFile(expoCfg)) {
        expoModuleConfigPath = expoCfg;
        try {
          expoModuleConfig = parseExpoModuleConfig(expoCfg, pkgDir);
        } catch {
          // Ignore unparseable expo-module.config.json
        }
      }

      const foundPodspec = findPodspecInPackageDir(pkgDir);
      if (foundPodspec) {
        podspecPath = foundPodspec;
        try {
          podspec = parsePodspecSources(foundPodspec, path.dirname(foundPodspec));
        } catch {
          // Ignore unparseable podspec
        }
      }
    }

    const hasNativeManifest = Boolean(podspecPath || expoModuleConfigPath);
    const isDeclared = declaredVersions.has(pkgName);

    // Skip unrelated pure-JS packages in node_modules that have no native manifest
    if (!hasNativeManifest && !(isDeclared && isLikelyDeclaredNativePackage(pkgName))) {
      continue;
    }

    let version = declaredVersions.get(pkgName);
    if (!version && pkgDir) {
      const installedPkgJson = path.join(pkgDir, 'package.json');
      if (isFile(installedPkgJson)) {
        try {
          const parsedPkg = JSON.parse(fs.readFileSync(installedPkgJson, 'utf8')) as { version?: string };
          if (typeof parsedPkg.version === 'string') version = parsedPkg.version;
        } catch {
          // ignore
        }
      }
    }
    if (!version && podspec?.version) version = podspec.version;

    const allResolvedFiles = [
      ...(podspec?.resolvedFiles ?? []),
      ...(expoModuleConfig?.resolvedFiles ?? []),
    ];
    const classifiedSources = classifyNativeSources(allResolvedFiles);
    const nativeSourceCount =
      classifiedSources.c.length +
      classifiedSources.cpp.length +
      classifiedSources.objc.length +
      classifiedSources.objcxx.length +
      classifiedSources.swift.length;

    const autolinkKind: NativePackageAutolinkKind =
      podspecPath && expoModuleConfigPath
        ? 'both'
        : expoModuleConfigPath
          ? 'expo-module'
          : podspecPath
            ? 'cocoapods'
            : 'declared-only';

    const legacyBridgeAvailable =
      hasTurboExpoModuleBinding(pkgName) || CORE_SHIMMED_PACKAGES.has(pkgName);

    let readiness: NativePackageReadiness;
    let reason: string;

    if (SDK_COVERED_NATIVE_PACKAGES.has(pkgName)) {
      readiness = 'sdk-native';
      reason = 'Covered by OpenPeachSDK / Fabric core';
    } else if (nativeSourceCount > 0) {
      readiness = 'compiled-native';
      reason = `Compilable via native-package-builder (${nativeSourceCount} native source files)`;
    } else if (legacyBridgeAvailable) {
      readiness = 'legacy-bridge';
      reason = installed
        ? 'No native iOS sources found; served by legacy JS bridge'
        : 'Package not installed in node_modules; served by legacy JS bridge';
    } else {
      readiness = 'missing';
      reason = installed
        ? 'Native manifest present but no compilable iOS sources discovered'
        : 'Native package declared in package.json but not installed in node_modules';
    }

    packages.push({
      name: pkgName,
      version,
      packageDir: pkgDir,
      installed,
      autolinkKind,
      podspecPath,
      expoModuleConfigPath,
      podspec,
      expoModuleConfig,
      classifiedSources,
      nativeSourceCount,
      readiness,
      frameworkReady: readiness === 'sdk-native' || readiness === 'compiled-native',
      legacyBridgeAvailable,
      reason,
    });
  }

  const blockingPackages = packages.filter((p) => !p.frameworkReady).map((p) => p.name);
  const frameworkReady = blockingPackages.length === 0;

  const recommendedPipeline: 'framework' = 'framework';
  const pipelineReason = frameworkReady
    ? 'capability:all-native-packages-ready'
    : `capability:blocking-native-packages:${blockingPackages.join(',')}`;

  return {
    projectRoot: absRoot,
    packages,
    frameworkReady,
    recommendedPipeline,
    pipelineReason,
    blockingPackages,
    summary: {
      total: packages.length,
      installed: packages.filter((p) => p.installed).length,
      sdkNative: packages.filter((p) => p.readiness === 'sdk-native').length,
      compiledNative: packages.filter((p) => p.readiness === 'compiled-native').length,
      legacyBridge: packages.filter((p) => p.readiness === 'legacy-bridge').length,
      missing: packages.filter((p) => p.readiness === 'missing').length,
    },
  };
}
