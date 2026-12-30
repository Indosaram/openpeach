import fs from 'node:fs';
import path from 'node:path';
import { resolvePackageRoot } from '../../core/src/package-paths.ts';

export interface AndroidDrawableAsset {
  /** Valid Kotlin identifier derived from the drawable basename (e.g. `ic_logo`). */
  name: string;
  /** Original file name (e.g. `ic_logo.png`). */
  fileName: string;
  /** Relative path from the Android project root. */
  relativePath: string;
  /** Absolute path on disk. */
  absolutePath: string;
  /** Virtual OpenPeach asset URL served under `/assets/android/`. */
  assetUrl: string;
}

export interface AndroidEntryPoint {
  /** Absolute path to the `.kt` file declaring the entry Composable. */
  filePath: string;
  /** Path relative to the Android project root. */
  relativePath: string;
  /** Package declared in the entry `.kt` file (empty string for default package). */
  packageName: string;
  /** Entry function name (e.g. `App`, `MainScreen`, `OpenPeachEntry`). */
  functionName: string;
  /** JVM class name to load via URLClassLoader (e.g. `com.example.app.MainScreenKt`). */
  className: string;
  /** Whether the entry is an `@Composable`, `OpenPeachEntry`, or `ComposeScope` function. */
  kind: 'composable' | 'openpeach-entry' | 'compose-scope';
}

export interface AndroidProjectScan {
  kind: 'android';
  projectDir: string;
  appName: string;
  packageName: string;
  reason: string;
  isGradleProject: boolean;
  kotlinFiles: string[];
  stringsXmlFiles: string[];
  strings: Record<string, string>;
  drawables: AndroidDrawableAsset[];
  entryPoint: AndroidEntryPoint | null;
}

export class AndroidProjectScanError extends Error {
  readonly phase: 'resolve' = 'resolve';
  readonly projectDir: string;

  constructor(projectDir: string, message: string) {
    super(message);
    this.name = 'AndroidProjectScanError';
    this.projectDir = projectDir;
  }
}

const GRADLE_AND_MANIFEST_MARKERS = [
  'build.gradle.kts',
  'build.gradle',
  'settings.gradle.kts',
  'settings.gradle',
  path.join('app', 'build.gradle.kts'),
  path.join('app', 'build.gradle'),
  'AndroidManifest.xml',
  path.join('app', 'src', 'main', 'AndroidManifest.xml'),
];

const IGNORED_SCAN_DIRS = new Set([
  'node_modules',
  '.git',
  'build',
  '.gradle',
  '.idea',
  '.omo',
  'target',
  'dist',
  'androidTest',
  'test',
]);

const DRAWABLE_EXTENSIONS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.gif',
  '.svg',
  '.xml',
]);

function isExcludedFrameworkProject(resolvedDir: string): boolean {
  // Reject Tauri projects (src-tauri/tauri.conf.json or root tauri.conf.json + src-tauri/Cargo.toml)
  if (
    fs.existsSync(path.join(resolvedDir, 'src-tauri', 'tauri.conf.json')) ||
    (fs.existsSync(path.join(resolvedDir, 'tauri.conf.json')) &&
      fs.existsSync(path.join(resolvedDir, 'src-tauri', 'Cargo.toml')))
  ) {
    return true;
  }

  // Reject React Native / Expo projects (even when they contain an android/ native folder)
  const pkgPath = path.join(resolvedDir, 'package.json');
  if (fs.existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as {
        dependencies?: Record<string, unknown>;
        devDependencies?: Record<string, unknown>;
      };
      const deps = { ...pkg.dependencies, ...pkg.devDependencies };
      if ('react-native' in deps || 'expo' in deps) {
        return true;
      }
    } catch {
      // Ignore malformed package.json
    }
  }

  // Reject pure SwiftUI / SwiftPM projects when no Android root markers exist
  if (fs.existsSync(path.join(resolvedDir, 'Package.swift'))) {
    const hasAndroidRootMarker = GRADLE_AND_MANIFEST_MARKERS.some((rel) =>
      fs.existsSync(path.join(resolvedDir, rel))
    );
    if (!hasAndroidRootMarker) {
      return true;
    }
  }

  return false;
}

function collectProjectFiles(
  rootDir: string,
  dir: string,
  kotlinFiles: string[],
  stringsXmlFiles: string[],
  drawables: AndroidDrawableAsset[],
  depth = 0
): void {
  if (depth > 10) return;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }

  entries.sort((a, b) => a.name.localeCompare(b.name));

  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (IGNORED_SCAN_DIRS.has(entry.name)) continue;
      // Skip build/test source sets like src/test or src/androidTest
      const rel = path.relative(rootDir, fullPath).replace(/\\/g, '/');
      if (
        /(^|\/)(test|androidTest|unitTest)(\/|$)/.test(rel) ||
        rel.endsWith('.xcodeproj') ||
        rel.endsWith('.xcworkspace')
      ) {
        continue;
      }
      collectProjectFiles(rootDir, fullPath, kotlinFiles, stringsXmlFiles, drawables, depth + 1);
    } else if (entry.isFile()) {
      const rel = path.relative(rootDir, fullPath).replace(/\\/g, '/');
      if (entry.name.endsWith('.kt')) {
        kotlinFiles.push(fullPath);
      } else if (entry.name === 'strings.xml' && /(^|\/)res\/values(-[^/]+)?\/strings\.xml$/.test(rel)) {
        stringsXmlFiles.push(fullPath);
      } else if (/(^|\/)res\/drawable(-[^/]+)?\/[^/]+$/.test(rel)) {
        const ext = path.extname(entry.name).toLowerCase();
        if (DRAWABLE_EXTENSIONS.has(ext)) {
          const base = path.basename(entry.name, ext);
          const kotlinName = sanitizeKotlinIdentifier(base);
          drawables.push({
            name: kotlinName,
            fileName: entry.name,
            relativePath: rel,
            absolutePath: fullPath,
            assetUrl: `/assets/android/${entry.name}`,
          });
        }
      }
    }
  }
}

export function sanitizeKotlinIdentifier(raw: string): string {
  const cleaned = raw.replace(/[^A-Za-z0-9_]/g, '_');
  if (!cleaned) return '_res';
  return /^[0-9]/.test(cleaned) ? `_${cleaned}` : cleaned;
}

function decodeAndroidXmlString(raw: string): string {
  return raw
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/\\'/g, "'")
    .replace(/\\"/g, '"')
    .replace(/\\n/g, '\n')
    .replace(/\\t/g, '\t')
    .trim();
}

export function parseStringsXml(xmlContent: string): Record<string, string> {
  const result: Record<string, string> = {};
  const regex = /<string\s+[^>]*name\s*=\s*"([^"]+)"[^>]*>([\s\S]*?)<\/string>/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(xmlContent)) !== null) {
    const key = sanitizeKotlinIdentifier(match[1]!);
    const val = decodeAndroidXmlString(match[2]!);
    result[key] = val;
  }
  return result;
}

function readKotlinCached(ktPath: string, cache: Map<string, string>): string | null {
  const cached = cache.get(ktPath);
  if (cached !== undefined) return cached;
  try {
    const content = fs.readFileSync(ktPath, 'utf8');
    cache.set(ktPath, content);
    return content;
  } catch {
    return null;
  }
}

function inferPackageName(
  projectDir: string,
  kotlinFiles: string[],
  ktContents: Map<string, string>
): string {
  // 1. Check AndroidManifest.xml package attribute
  const manifestCandidates = [
    path.join(projectDir, 'AndroidManifest.xml'),
    path.join(projectDir, 'src', 'main', 'AndroidManifest.xml'),
    path.join(projectDir, 'app', 'src', 'main', 'AndroidManifest.xml'),
  ];
  for (const manifestPath of manifestCandidates) {
    if (!fs.existsSync(manifestPath)) continue;
    try {
      const xml = fs.readFileSync(manifestPath, 'utf8');
      const m = xml.match(/\bpackage\s*=\s*"([A-Za-z_][A-Za-z0-9_.]*)"/);
      if (m?.[1]) return m[1];
    } catch {
      // Ignore unreadable manifest
    }
  }

  // 2. Check build.gradle(.kts) namespace / applicationId
  const gradleCandidates = [
    path.join(projectDir, 'app', 'build.gradle.kts'),
    path.join(projectDir, 'app', 'build.gradle'),
    path.join(projectDir, 'build.gradle.kts'),
    path.join(projectDir, 'build.gradle'),
  ];
  for (const gradlePath of gradleCandidates) {
    if (!fs.existsSync(gradlePath)) continue;
    try {
      const content = fs.readFileSync(gradlePath, 'utf8');
      const nsMatch = content.match(/\bnamespace\s*=?\s*["']([A-Za-z_][A-Za-z0-9_.]*)["']/);
      if (nsMatch?.[1]) return nsMatch[1];
      const appIdMatch = content.match(/\bapplicationId\s*=?\s*["']([A-Za-z_][A-Za-z0-9_.]*)["']/);
      if (appIdMatch?.[1]) return appIdMatch[1];
    } catch {
      // Ignore unreadable gradle file
    }
  }

  // 3. Check first package declaration in Kotlin source files
  for (const ktPath of kotlinFiles) {
    const content = readKotlinCached(ktPath, ktContents);
    if (content === null) continue;
    const pkgMatch = content.match(/^\s*package\s+([A-Za-z_][A-Za-z0-9_.]*)/m);
    if (pkgMatch?.[1]) return pkgMatch[1];
  }

  return 'com.openpeach.app';
}

function inferAppName(projectDir: string, strings: Record<string, string>): string {
  if (strings['app_name']) {
    return strings['app_name'];
  }

  const settingsCandidates = [
    path.join(projectDir, 'settings.gradle.kts'),
    path.join(projectDir, 'settings.gradle'),
  ];
  for (const settingsPath of settingsCandidates) {
    if (!fs.existsSync(settingsPath)) continue;
    try {
      const content = fs.readFileSync(settingsPath, 'utf8');
      const m = content.match(/rootProject\.name\s*=\s*["']([^"']+)["']/);
      if (m?.[1]) return m[1];
    } catch {
      // Ignore unreadable settings file
    }
  }

  return path.basename(projectDir);
}

function kotlinFileToJvmClassName(filePath: string, packageName: string): string {
  const rawBase = path.basename(filePath, '.kt');
  const sanitized = rawBase.replace(/[^A-Za-z0-9_]/g, '_');
  const capitalized = sanitized.length > 0
    ? sanitized[0]!.toUpperCase() + sanitized.slice(1)
    : 'Main';
  const simpleName = `${capitalized}Kt`;
  return packageName ? `${packageName}.${simpleName}` : simpleName;
}

function detectEntryPoint(
  projectDir: string,
  kotlinFiles: string[],
  ktContents: Map<string, string>
): AndroidEntryPoint | null {
  interface Candidate {
    priority: number;
    entry: AndroidEntryPoint;
  }

  const candidates: Candidate[] = [];

  for (const ktPath of kotlinFiles) {
    const content = readKotlinCached(ktPath, ktContents);
    if (content === null) continue;
    if (
      !content.includes('@Composable') &&
      !content.includes('OpenPeachEntry') &&
      !content.includes('App') &&
      !content.includes('MainScreen')
    ) {
      continue;
    }

    const pkgMatch = content.match(/^\s*package\s+([A-Za-z_][A-Za-z0-9_.]*)/m);
    const filePkg = pkgMatch?.[1] ?? '';
    const relPath = path.relative(projectDir, ktPath).replace(/\\/g, '/');
    const fileJvmClass = kotlinFileToJvmClassName(ktPath, filePkg);

    // Priority 1: `object OpenPeachEntry`
    if (/\bobject\s+OpenPeachEntry\b/.test(content)) {
      const objClass = filePkg ? `${filePkg}.OpenPeachEntry` : 'OpenPeachEntry';
      const fnMatch = content.match(/\bfun\s+(App|MainScreen|render|OpenPeachEntry)\s*\(\s*\)/);
      candidates.push({
        priority: 1,
        entry: {
          filePath: ktPath,
          relativePath: relPath,
          packageName: filePkg,
          functionName: fnMatch?.[1] ?? 'render',
          className: objClass,
          kind: 'openpeach-entry',
        },
      });
    }

    // Priority 2: Top-level `fun OpenPeachEntry()`
    if (/\bfun\s+(?:ComposeScope\.)?OpenPeachEntry\s*\(\s*\)/.test(content)) {
      const isScope = /\bfun\s+ComposeScope\.OpenPeachEntry\s*\(\s*\)/.test(content);
      candidates.push({
        priority: 2,
        entry: {
          filePath: ktPath,
          relativePath: relPath,
          packageName: filePkg,
          functionName: 'OpenPeachEntry',
          className: fileJvmClass,
          kind: isScope ? 'compose-scope' : 'openpeach-entry',
        },
      });
    }

    // Priority 3: `@Composable fun App()` or `fun ComposeScope.App()` or `fun App()`
    if (/@Composable[\s\S]{0,120}?\bfun\s+App\s*\(\s*\)/.test(content)) {
      candidates.push({
        priority: 3,
        entry: {
          filePath: ktPath,
          relativePath: relPath,
          packageName: filePkg,
          functionName: 'App',
          className: fileJvmClass,
          kind: 'composable',
        },
      });
    } else if (/\bfun\s+(?:ComposeScope\.)?App\s*\(\s*\)/.test(content)) {
      const isScope = /\bfun\s+ComposeScope\.App\s*\(\s*\)/.test(content);
      candidates.push({
        priority: 4,
        entry: {
          filePath: ktPath,
          relativePath: relPath,
          packageName: filePkg,
          functionName: 'App',
          className: fileJvmClass,
          kind: isScope ? 'compose-scope' : 'composable',
        },
      });
    }

    // Priority 5: `@Composable fun MainScreen()` or `fun MainScreen()`
    if (/@Composable[\s\S]{0,120}?\bfun\s+MainScreen\s*\(\s*\)/.test(content)) {
      candidates.push({
        priority: 5,
        entry: {
          filePath: ktPath,
          relativePath: relPath,
          packageName: filePkg,
          functionName: 'MainScreen',
          className: fileJvmClass,
          kind: 'composable',
        },
      });
    } else if (/\bfun\s+(?:ComposeScope\.)?MainScreen\s*\(\s*\)/.test(content)) {
      const isScope = /\bfun\s+ComposeScope\.MainScreen\s*\(\s*\)/.test(content);
      candidates.push({
        priority: 6,
        entry: {
          filePath: ktPath,
          relativePath: relPath,
          packageName: filePkg,
          functionName: 'MainScreen',
          className: fileJvmClass,
          kind: isScope ? 'compose-scope' : 'composable',
        },
      });
    }

    // Priority 7: Any zero-arg `@Composable fun <Name>()`
    const anyComposable = content.match(/@Composable[\s\S]{0,120}?\bfun\s+([A-Z][A-Za-z0-9_]*)\s*\(\s*\)/);
    if (anyComposable?.[1]) {
      candidates.push({
        priority: 7,
        entry: {
          filePath: ktPath,
          relativePath: relPath,
          packageName: filePkg,
          functionName: anyComposable[1],
          className: fileJvmClass,
          kind: 'composable',
        },
      });
    }
  }

  if (candidates.length === 0) return null;
  candidates.sort((a, b) => a.priority - b.priority || a.entry.relativePath.localeCompare(b.entry.relativePath));
  return candidates[0]!.entry;
}

/**
 * Scans a directory to determine if it is an Android / Kotlin Compose project
 * and extracts Kotlin sources, XML string resources, drawables, package name,
 * app name, and entry Composable metadata.
 */
export function scanAndroidProject(
  projectDir: string,
  options: { requireEntryPoint?: boolean } = {}
): AndroidProjectScan | null {
  const resolvedDir = path.resolve(projectDir);
  if (!fs.existsSync(resolvedDir) || !fs.statSync(resolvedDir).isDirectory()) {
    if (options.requireEntryPoint) {
      throw new AndroidProjectScanError(resolvedDir, `Android project directory does not exist: ${resolvedDir}`);
    }
    return null;
  }

  if (isExcludedFrameworkProject(resolvedDir)) {
    return null;
  }

  let matchedMarker: string | null = null;
  for (const relMarker of GRADLE_AND_MANIFEST_MARKERS) {
    if (fs.existsSync(path.join(resolvedDir, relMarker))) {
      matchedMarker = relMarker;
      break;
    }
  }

  const kotlinFiles: string[] = [];
  const stringsXmlFiles: string[] = [];
  const drawables: AndroidDrawableAsset[] = [];
  collectProjectFiles(resolvedDir, resolvedDir, kotlinFiles, stringsXmlFiles, drawables);

  const ktContents = new Map<string, string>();
  let composeKtMatch: string | null = null;
  if (!matchedMarker) {
    for (const ktPath of kotlinFiles) {
      const content = readKotlinCached(ktPath, ktContents);
      if (content !== null && (content.includes('@Composable') || content.includes('openpeach.compose'))) {
        composeKtMatch = path.relative(resolvedDir, ktPath).replace(/\\/g, '/');
        break;
      }
    }
  }

  if (!matchedMarker && !composeKtMatch) {
    return null;
  }

  const strings: Record<string, string> = {};
  for (const xmlPath of stringsXmlFiles) {
    try {
      const parsed = parseStringsXml(fs.readFileSync(xmlPath, 'utf8'));
      Object.assign(strings, parsed);
    } catch {
      // Ignore unreadable strings.xml
    }
  }

  // Deduplicate drawables by Kotlin identifier (preferring first/higher-priority sorted entry)
  const uniqueDrawables: AndroidDrawableAsset[] = [];
  const seenDrawableNames = new Set<string>();
  for (const asset of drawables) {
    if (!seenDrawableNames.has(asset.name)) {
      seenDrawableNames.add(asset.name);
      uniqueDrawables.push(asset);
    }
  }

  const entryPoint = detectEntryPoint(resolvedDir, kotlinFiles, ktContents);
  if (options.requireEntryPoint && !entryPoint) {
    throw new AndroidProjectScanError(
      resolvedDir,
      `No entry Composable found in ${resolvedDir}. Declare @Composable fun App(), fun MainScreen(), or OpenPeachEntry.`
    );
  }

  const packageName = inferPackageName(resolvedDir, kotlinFiles, ktContents);
  const appName = inferAppName(resolvedDir, strings);
  const reason = matchedMarker
    ? `Found ${matchedMarker}`
    : `Found Compose Kotlin source ${composeKtMatch}`;

  return {
    kind: 'android',
    projectDir: resolvedDir,
    appName,
    packageName,
    reason,
    isGradleProject: matchedMarker !== null,
    kotlinFiles,
    stringsXmlFiles,
    strings,
    drawables: uniqueDrawables,
    entryPoint,
  };
}

function escapeKotlinString(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\$/g, '\\$')
    .replace(/\n/g, '\\n')
    .replace(/\r/g, '\\r')
    .replace(/\t/g, '\\t');
}

/**
 * Generates an in-cache `R.kt` resource stub (`R.string.*`, `R.drawable.*`)
 * so Android resource references compile cleanly via `kotlinc` without
 * modifying the user's project directory.
 */
export function generateResourceStubKotlin(scan: AndroidProjectScan): string {
  const pkg = scan.packageName.trim();
  const lines: string[] = [];

  if (pkg) {
    lines.push(`package ${pkg}`);
    lines.push('');
  }

  lines.push('// Auto-generated by OpenPeach Android scanner (in-cache build artifact)');
  lines.push('@Suppress("ClassName", "ObjectPropertyName", "ConstPropertyName")');
  lines.push('object R {');
  lines.push('    object string {');

  const stringKeys = Object.keys(scan.strings).sort();
  if (stringKeys.length === 0) {
    lines.push(`        const val app_name: String = "${escapeKotlinString(scan.appName)}"`);
  } else {
    for (const key of stringKeys) {
      lines.push(`        const val ${key}: String = "${escapeKotlinString(scan.strings[key]!)}"`);
    }
    if (!scan.strings['app_name']) {
      lines.push(`        const val app_name: String = "${escapeKotlinString(scan.appName)}"`);
    }
  }

  lines.push('    }');
  lines.push('');
  lines.push('    object drawable {');

  const sortedDrawables = [...scan.drawables].sort((a, b) => a.name.localeCompare(b.name));
  for (const drawable of sortedDrawables) {
    lines.push(`        const val ${drawable.name}: String = "${escapeKotlinString(drawable.assetUrl)}"`);
  }

  lines.push('    }');
  lines.push('}');
  lines.push('');

  return lines.join('\n');
}

/**
 * Writes the generated `R.kt` resource stub strictly inside `cacheDir`
 * (never inside the user's project directory).
 */
export function writeResourceStub(scan: AndroidProjectScan, cacheDir: string): string {
  const resolvedCache = path.resolve(cacheDir);
  const resolvedProject = path.resolve(scan.projectDir);
  if (
    resolvedCache === resolvedProject ||
    resolvedCache.startsWith(resolvedProject + path.sep)
  ) {
    throw new AndroidProjectScanError(
      scan.projectDir,
      `Refusing to write generated R.kt inside user project directory: ${resolvedCache}`
    );
  }
  fs.mkdirSync(resolvedCache, { recursive: true });
  const targetPath = path.join(resolvedCache, 'R.kt');
  fs.writeFileSync(targetPath, generateResourceStubKotlin(scan), 'utf8');
  return targetPath;
}

/**
 * Locates `kotlin/OpenPeachCompose/src` via `resolvePackageRoot()` so it works
 * identically in the source repository and the packed CLI distribution.
 */
export function resolveKotlinRuntimeDir(): string {
  return path.join(resolvePackageRoot(), 'kotlin', 'OpenPeachCompose', 'src');
}

/**
 * Returns all Kotlin runtime host & `androidx.compose.*` shim source files
 * under `kotlin/OpenPeachCompose/src` in deterministic sorted order.
 */
export function resolveKotlinRuntimeSources(): string[] {
  const srcDir = resolveKotlinRuntimeDir();
  if (!fs.existsSync(srcDir)) {
    return [];
  }

  const files: string[] = [];
  const walk = (dir: string) => {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (entry.isFile() && entry.name.endsWith('.kt')) {
        files.push(fullPath);
      }
    }
  };
  walk(srcDir);
  return files;
}
