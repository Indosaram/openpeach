/**
 * Universal SwiftUI Project Scanner
 *
 * Discovers Swift app sources, `@main` `App` entry point & root view,
 * `Assets.xcassets` imagesets (with `@3x` -> `@2x` -> `@1x` resolution),
 * and JSON bundle resources across both Xcode (`.xcodeproj`) and SwiftPM
 * (`Package.swift`) repositories without modifying the target project.
 */

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  parseColorset,
  readCatalogProvidesNamespace,
  type ScannedAssetColorset,
} from './xcassets-codegen.ts';
export type { ScannedAssetColorset };
import {
  classifyNonAppMainEntryFile,
  parsePbxprojTargets,
} from './xcode-targets.ts';

export type SwiftProjectType = 'xcodeproj' | 'swiftpm' | 'swift-directory';
export type SwiftAppFramework = 'swiftui' | 'uikit' | 'mixed' | 'unknown';
export type SwiftAppEntryKind = 'swiftui-app' | 'uikit-app-delegate' | 'uikit-main' | 'unknown';
export type SwiftPipeline = 'framework';

export interface SwiftPipelineCapabilities {
  appFramework: SwiftAppFramework;
  entryKind: SwiftAppEntryKind;
  hasSwiftUIImport?: boolean;
  hasUIKitImport?: boolean;
}

export interface ScanSwiftProjectOptions {
  /** Optional environment map for scanner resolution (defaults to `process.env`). */
  env?: Record<string, string | undefined>;
}

/**
 * Resolves the unified OpenPeach framework compilation/runtime pipeline.
 * Never branches on app names.
 */
export function resolveOpenPeachPipeline(
  capabilities: SwiftPipelineCapabilities,
  _env: Record<string, string | undefined> = process.env
): { pipeline: SwiftPipeline; reason: string } {
  // UIKit apps (UIApplicationMain / UIApplicationDelegate / UIKit-only entry points)
  // require the clean-room framework SDK commit pipeline.
  if (
    capabilities.entryKind === 'uikit-app-delegate' ||
    capabilities.entryKind === 'uikit-main' ||
    capabilities.appFramework === 'uikit'
  ) {
    return { pipeline: 'framework', reason: `capability:${capabilities.entryKind !== 'unknown' ? capabilities.entryKind : 'uikit'}` };
  }

  return { pipeline: 'framework', reason: 'default:framework' };
}

export interface ScannedAssetVariant {
  filename: string;
  path: string;
  scale: string | null;
  idiom: string | null;
}

export interface ScannedAssetImageset {
  /** Logical image name used in SwiftUI `Image("<name>")` (slash-prefixed when namespaced). */
  name: string;
  /** Leaf `.imageset` directory name without extension. */
  baseName?: string;
  /** Ancestor folder segments with `provides-namespace: true`. */
  namespacePath?: string[];
  /** Absolute path to the `.imageset` directory. */
  imagesetDir: string;
  /** Absolute path to the preferred resolved image file (`@3x` -> `@2x` -> `@1x`). */
  resolvedPath: string;
  /** POSIX-normalized relative path of `resolvedPath` from `rootDir`. */
  relativePath: string;
  /** Scale of the resolved image if declared (`"1x"`, `"2x"`, `"3x"`, or `null`). */
  scale: string | null;
  /** All existing image variants found in the imageset. */
  variants: ScannedAssetVariant[];
}

export interface ScannedJsonResource {
  /** Base filename (e.g., `"landmarkData.json"`). */
  name: string;
  /** Absolute path to the JSON resource file. */
  path: string;
  /** POSIX-normalized relative path from `rootDir`. */
  relativePath: string;
}

export type SwiftPackageRequirementKind =
  | 'upToNextMajorVersion'
  | 'upToNextMinorVersion'
  | 'exactVersion'
  | 'versionRange'
  | 'branch'
  | 'revision'
  | 'localPath'
  | 'unknown';

export interface SwiftPackageRequirement {
  kind: SwiftPackageRequirementKind;
  version?: string;
  minimumVersion?: string;
  maximumVersion?: string;
  branch?: string;
  revision?: string;
  path?: string;
}

export interface SwiftPackageResolvedPin {
  /** Canonical lowercase SwiftPM package identity (e.g. `"swift-collections"`). */
  identity: string;
  kind: string;
  location: string;
  revision?: string;
  version?: string;
  branch?: string;
  /** Schema version of `Package.resolved` (1, 2, or 3). */
  resolvedVersion: number;
}

export interface ScannedSwiftPackageDependency {
  /** Canonical lowercase SwiftPM package identity (e.g. `"swift-collections"`). */
  identity: string;
  /** Repository URL or local relative path. */
  url: string;
  /** Explicit package name if declared (e.g. `.package(name: "Foo", ...)`). */
  name?: string;
  /** Manifest source where this dependency was declared. */
  source: 'Package.swift' | 'project.pbxproj' | 'Package.resolved';
  /** Version/branch/revision requirement declared in the manifest. */
  requirement: SwiftPackageRequirement;
  /** Target product names referencing this package (e.g. `["OrderedCollections"]`). */
  products: string[];
  /** Matching pinned resolution from `Package.resolved` (v1/v2/v3), when present. */
  resolvedPin?: SwiftPackageResolvedPin;
  /** True when the dependency is a binary target (`.binaryTarget` / `.xcframework`). */
  isBinaryTarget?: boolean;
}

export type SwiftPackageDiagnosticCode =
  | 'MALFORMED_PACKAGE_RESOLVED'
  | 'MALFORMED_PACKAGE_SWIFT'
  | 'MALFORMED_PBXPROJ'
  | 'UNSUPPORTED_BINARY_TARGET'
  | 'APPLE_ONLY_PACKAGE_SKIPPED'
  | 'APPLE_ONLY_PACKAGE_SHIMMED'
  | 'LOCAL_PACKAGE_OUTSIDE_ROOT'
  | 'UNRESOLVED_PRODUCT_DEPENDENCY';

export interface SwiftPackageDiagnostic {
  code: SwiftPackageDiagnosticCode;
  severity: 'warning' | 'error' | 'info';
  message: string;
  sourceFile?: string;
  packageIdentity?: string;
  packageUrl?: string;
  productName?: string;
  shimTarget?: string;
}

export interface ScannedSwiftUIProject {
  projectType: SwiftProjectType;
  rootDir: string;
  projectFile: string | null;
  appStructName: string | null;
  rootViewName: string | null;
  /** Detected UIKit `UIApplicationDelegate` class name when present (e.g. `AppDelegate`). */
  appDelegateName: string | null;
  entryFile: string | null;
  /** Primary UI framework detected from imports and entry point (`swiftui`, `uikit`, `mixed`, `unknown`). */
  appFramework: SwiftAppFramework;
  /** Entry-point mechanism detected (`swiftui-app`, `uikit-app-delegate`, `uikit-main`, `unknown`). */
  entryKind: SwiftAppEntryKind;
  /** Selected compilation/runtime pipeline (`framework`). */
  pipeline: SwiftPipeline;
  /** Human-readable reason for the selected pipeline (capability rule or env override). */
  pipelineReason: string;
  swiftSources: string[];
  /** Primary iOS app target name resolved from `project.pbxproj`, when present. */
  primaryTargetName: string | null;
  /** Non-primary Xcode targets isolated from compilation (e.g. WidgetBundle, AppIntent, WatchApp, Tests). */
  excludedTargetNames: string[];
  /** Swift source files excluded because they belong to non-primary targets or secondary `@main` extensions. */
  excludedTargetSources: string[];
  assetCatalogs: string[];
  assetImagesets: ScannedAssetImageset[];
  assetColorsets: ScannedAssetColorset[];
  jsonResources: ScannedJsonResource[];
  /** External SwiftPM dependencies parsed read-only from `Package.swift`, `Package.resolved`, and `.xcodeproj/project.pbxproj`. */
  swiftPackageDependencies: ScannedSwiftPackageDependency[];
  /** Pinned resolutions parsed read-only from `Package.resolved` (v1/v2/v3). */
  resolvedPins: SwiftPackageResolvedPin[];
  /** Path to `Package.resolved` if found (strictly read-only). */
  packageResolvedPath: string | null;
  /** Structured non-fatal diagnostics encountered while scanning SwiftPM/Xcode manifests. */
  packageDiagnostics: SwiftPackageDiagnostic[];
  sourceSha256: string;
}

export class SwiftProjectNotFoundError extends Error {
  readonly searchPath: string;

  constructor(searchPath: string, reason?: string) {
    super(
      reason
        ? `No SwiftUI project found at "${searchPath}": ${reason}`
        : `No SwiftUI project found at "${searchPath}"`
    );
    this.name = 'SwiftProjectNotFoundError';
    this.searchPath = searchPath;
  }
}

const EXCLUDED_DIR_NAMES = new Set([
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

const IMAGE_FILE_RE = /\.(png|jpe?g|webp|heic|pdf|svg)$/i;
const TEST_FILE_RE = /(?:UI)?Tests?\.swift$/;
const PACKAGE_MANIFEST_RE = /^Package(?:@swift-[^/]+)?\.swift$/;

function toPosixRelative(rootDir: string, absPath: string): string {
  return path.relative(rootDir, absPath).split(path.sep).join('/');
}

function isExcludedDirectory(dirName: string): boolean {
  if (EXCLUDED_DIR_NAMES.has(dirName)) return true;
  if (dirName.endsWith('.xcodeproj') || dirName.endsWith('.xcworkspace')) return true;
  if (dirName === 'Tests' || dirName === 'Test' || dirName === 'UITests') return true;
  if (dirName.endsWith('Tests') || dirName.endsWith('UITests')) return true;
  return false;
}

/**
 * Strips Swift line comments and nested block comments
 * while preserving string literals and newlines.
 */
function stripSwiftComments(source: string): string {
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

/**
 * Given the index of an opening `{` in `text`, returns the index of the
 * matching closing `}`, or `-1` if unbalanced.
 */
function findMatchingBrace(text: string, openIndex: number): number {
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
    if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/**
 * Removes balanced `#Preview ... { ... }` and `struct ...: PreviewProvider { ... }`
 * blocks from comment-stripped Swift source.
 */
function stripPreviewBlocks(strippedSource: string): string {
  let result = strippedSource;

  // Strip `#Preview(...) { ... }` or `#Preview { ... }`
  const previewMacroRe = /#Preview\b/g;
  let match: RegExpExecArray | null;
  while ((match = previewMacroRe.exec(result)) !== null) {
    const braceStart = result.indexOf('{', match.index);
    if (braceStart === -1) break;
    const braceEnd = findMatchingBrace(result, braceStart);
    if (braceEnd === -1) break;
    result = result.slice(0, match.index) + result.slice(braceEnd + 1);
    previewMacroRe.lastIndex = match.index;
  }

  // Strip `struct Foo_Previews: PreviewProvider { ... }`
  const previewProviderRe =
    /(?:(?:public|internal|private|fileprivate)\s+)?struct\s+[A-Za-z_][A-Za-z0-9_]*\s*:\s*[^{]*\bPreviewProvider\b[^{]*\{/g;
  while ((match = previewProviderRe.exec(result)) !== null) {
    const braceStart = match.index + match[0].length - 1;
    const braceEnd = findMatchingBrace(result, braceStart);
    if (braceEnd === -1) break;
    result = result.slice(0, match.index) + result.slice(braceEnd + 1);
    previewProviderRe.lastIndex = match.index;
  }

  return result;
}

function isPreviewOnlySwiftFile(source: string): boolean {
  const stripped = stripSwiftComments(source);
  if (!/#Preview\b/.test(stripped) && !/\bPreviewProvider\b/.test(stripped)) {
    return false;
  }
  const withoutPreviews = stripPreviewBlocks(stripped)
    .replace(/^\s*import\s+[^\n]+$/gm, '')
    .replace(/^\s*#(?:if|else|elseif|endif)\b[^\n]*$/gm, '')
    .trim();
  return withoutPreviews.length === 0;
}

const NON_VIEW_CONSTRUCTORS = new Set([
  'WindowGroup',
  'DocumentGroup',
  'Settings',
  'MenuBarExtra',
  'Scene',
  'String',
  'Int',
  'Double',
  'Float',
  'Bool',
  'Array',
  'Dictionary',
  'Set',
  'URL',
  'Date',
  'UUID',
]);

const CONTAINER_VIEW_WRAPPERS = new Set([
  'NavigationStack',
  'NavigationView',
  'NavigationSplitView',
  'Group',
]);

function extractRootViewFromAppBody(appBody: string): string | null {
  const sceneRe = /\b(?:WindowGroup|DocumentGroup|Settings|MenuBarExtra)\b(?:\s*\([^)]*\))?\s*\{/g;
  const sceneMatch = sceneRe.exec(appBody);
  const searchRegion = (() => {
    if (!sceneMatch) return appBody;
    const openBrace = sceneMatch.index + sceneMatch[0].length - 1;
    const closeBrace = findMatchingBrace(appBody, openBrace);
    return closeBrace === -1 ? appBody.slice(openBrace + 1) : appBody.slice(openBrace + 1, closeBrace);
  })();

  const callRe = /\b([A-Z][A-Za-z0-9_]*)\s*\(/g;
  let fallbackContainer: string | null = null;
  let callMatch: RegExpExecArray | null;
  while ((callMatch = callRe.exec(searchRegion)) !== null) {
    const candidate = callMatch[1]!;
    if (NON_VIEW_CONSTRUCTORS.has(candidate)) continue;
    if (CONTAINER_VIEW_WRAPPERS.has(candidate)) {
      if (!fallbackContainer) fallbackContainer = candidate;
      continue;
    }
    return candidate;
  }

  return fallbackContainer;
}

function detectAppEntry(swiftSources: string[]): {
  appStructName: string | null;
  rootViewName: string | null;
  appDelegateName: string | null;
  entryFile: string | null;
  entryKind: SwiftAppEntryKind;
  appFramework: SwiftAppFramework;
  hasSwiftUIImport: boolean;
  hasUIKitImport: boolean;
} {
  const mainAppRe =
    /@main\b(?:\s+@[A-Za-z_][A-Za-z0-9_]*(?:\([^)]*\))?)*\s+(?:(?:public|internal|private|fileprivate|final)\s+)*struct\s+([A-Za-z_][A-Za-z0-9_]*)\s*:\s*[^{]*\bApp\b[^{]*\{/;
  const uiApplicationMainAttrRe =
    /@UIApplicationMain\b(?:\s+@[A-Za-z_][A-Za-z0-9_]*(?:\([^)]*\))?)*\s+(?:(?:public|internal|private|fileprivate|final|open)\s+)*class\s+([A-Za-z_][A-Za-z0-9_]*)\b/;
  const mainAppDelegateRe =
    /@main\b(?:\s+@[A-Za-z_][A-Za-z0-9_]*(?:\([^)]*\))?)*\s+(?:(?:public|internal|private|fileprivate|final|open)\s+)*class\s+([A-Za-z_][A-Za-z0-9_]*)\s*:\s*[^{]*\bUIApplicationDelegate\b/;
  const uiApplicationMainCallRe = /\bUIApplicationMain\s*\(/;
  const delegateClassRe =
    /(?:(?:public|internal|private|fileprivate|final|open)\s+)*class\s+([A-Za-z_][A-Za-z0-9_]*)\s*:\s*[^{]*\bUIApplicationDelegate\b/;
  const importSwiftUIRe = /^\s*(?:@_exported\s+)?import\s+SwiftUI\b/m;
  const importUIKitRe = /^\s*(?:@_exported\s+)?import\s+UIKit\b/m;

  let hasSwiftUIImport = false;
  let hasUIKitImport = false;

  let swiftUiEntry: { appStructName: string; rootViewName: string | null; entryFile: string } | null = null;
  let uikitAttrOrMainDelegate: { appDelegateName: string; entryFile: string } | null = null;
  let uikitMainCall: { appDelegateName: string | null; entryFile: string } | null = null;
  let fallbackDelegate: { appDelegateName: string; entryFile: string } | null = null;
  let fallbackUIKitMainSwift: string | null = null;

  for (const filePath of swiftSources) {
    const raw = fs.readFileSync(filePath, 'utf8');
    const stripped = stripSwiftComments(raw);

    const fileHasSwiftUI = importSwiftUIRe.test(stripped);
    const fileHasUIKit = importUIKitRe.test(stripped);
    if (fileHasSwiftUI) hasSwiftUIImport = true;
    if (fileHasUIKit) hasUIKitImport = true;

    if (!swiftUiEntry) {
      const match = mainAppRe.exec(stripped);
      if (match) {
        const appStructName = match[1]!;
        const openBrace = match.index + match[0].length - 1;
        const closeBrace = findMatchingBrace(stripped, openBrace);
        const appBody =
          closeBrace === -1 ? stripped.slice(openBrace + 1) : stripped.slice(openBrace + 1, closeBrace);
        swiftUiEntry = {
          appStructName,
          rootViewName: extractRootViewFromAppBody(appBody),
          entryFile: filePath,
        };
      }
    }

    if (!uikitAttrOrMainDelegate) {
      const uiAttrMatch = uiApplicationMainAttrRe.exec(stripped);
      if (uiAttrMatch) {
        uikitAttrOrMainDelegate = {
          appDelegateName: uiAttrMatch[1]!,
          entryFile: filePath,
        };
      } else {
        const mainDelegateMatch = mainAppDelegateRe.exec(stripped);
        if (mainDelegateMatch) {
          uikitAttrOrMainDelegate = {
            appDelegateName: mainDelegateMatch[1]!,
            entryFile: filePath,
          };
        }
      }
    }

    if (!uikitMainCall && uiApplicationMainCallRe.test(stripped)) {
      const nsStringMatch = /NSStringFromClass\s*\(\s*([A-Za-z_][A-Za-z0-9_]*)\.self\s*\)/.exec(stripped);
      uikitMainCall = {
        appDelegateName: nsStringMatch ? nsStringMatch[1]! : null,
        entryFile: filePath,
      };
    }

    if (!fallbackDelegate) {
      const delMatch = delegateClassRe.exec(stripped);
      if (delMatch) {
        fallbackDelegate = {
          appDelegateName: delMatch[1]!,
          entryFile: filePath,
        };
      }
    }

    if (!fallbackUIKitMainSwift && fileHasUIKit && path.basename(filePath) === 'main.swift') {
      fallbackUIKitMainSwift = filePath;
    }
  }

  const appFramework: SwiftAppFramework =
    hasSwiftUIImport && hasUIKitImport
      ? 'mixed'
      : hasUIKitImport
        ? 'uikit'
        : hasSwiftUIImport
          ? 'swiftui'
          : 'unknown';

  if (swiftUiEntry) {
    return {
      appStructName: swiftUiEntry.appStructName,
      rootViewName: swiftUiEntry.rootViewName,
      appDelegateName: uikitAttrOrMainDelegate?.appDelegateName ?? fallbackDelegate?.appDelegateName ?? null,
      entryFile: swiftUiEntry.entryFile,
      entryKind: 'swiftui-app',
      appFramework,
      hasSwiftUIImport,
      hasUIKitImport,
    };
  }

  if (uikitAttrOrMainDelegate) {
    return {
      appStructName: null,
      rootViewName: null,
      appDelegateName: uikitAttrOrMainDelegate.appDelegateName,
      entryFile: uikitAttrOrMainDelegate.entryFile,
      entryKind: 'uikit-app-delegate',
      appFramework: appFramework === 'unknown' ? 'uikit' : appFramework,
      hasSwiftUIImport,
      hasUIKitImport,
    };
  }

  if (uikitMainCall) {
    return {
      appStructName: null,
      rootViewName: null,
      appDelegateName: uikitMainCall.appDelegateName ?? fallbackDelegate?.appDelegateName ?? null,
      entryFile: uikitMainCall.entryFile,
      entryKind: 'uikit-main',
      appFramework: appFramework === 'unknown' ? 'uikit' : appFramework,
      hasSwiftUIImport,
      hasUIKitImport,
    };
  }

  if (fallbackDelegate && hasUIKitImport) {
    return {
      appStructName: null,
      rootViewName: null,
      appDelegateName: fallbackDelegate.appDelegateName,
      entryFile: fallbackDelegate.entryFile,
      entryKind: 'uikit-app-delegate',
      appFramework,
      hasSwiftUIImport,
      hasUIKitImport,
    };
  }

  if (fallbackUIKitMainSwift) {
    return {
      appStructName: null,
      rootViewName: null,
      appDelegateName: null,
      entryFile: fallbackUIKitMainSwift,
      entryKind: 'uikit-main',
      appFramework,
      hasSwiftUIImport,
      hasUIKitImport,
    };
  }

  return {
    appStructName: null,
    rootViewName: null,
    appDelegateName: null,
    entryFile: null,
    entryKind: 'unknown',
    appFramework,
    hasSwiftUIImport,
    hasUIKitImport,
  };
}

function scaleScore(scale: string | null): number {
  if (scale === '3x') return 3;
  if (scale === '2x') return 2;
  if (scale === '1x') return 1;
  return 0;
}

function resolveImageset(
  imagesetDir: string,
  rootDir: string,
  namespacePath: readonly string[] = []
): ScannedAssetImageset | null {
  const baseName = path.basename(imagesetDir, '.imageset');
  const name = namespacePath.length > 0 ? `${namespacePath.join('/')}/${baseName}` : baseName;
  const contentsPath = path.join(imagesetDir, 'Contents.json');
  const variants: ScannedAssetVariant[] = [];

  if (fs.existsSync(contentsPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(contentsPath, 'utf8')) as {
        images?: Array<{ filename?: string; scale?: string; idiom?: string }>;
      };
      for (const entry of parsed.images ?? []) {
        if (typeof entry.filename !== 'string' || entry.filename.length === 0) continue;
        const fullPath = path.join(imagesetDir, entry.filename);
        if (!fs.existsSync(fullPath)) continue;
        variants.push({
          filename: entry.filename,
          path: fullPath,
          scale: typeof entry.scale === 'string' ? entry.scale : null,
          idiom: typeof entry.idiom === 'string' ? entry.idiom : null,
        });
      }
    } catch {
      // Fall through to direct directory scan
    }
  }

  if (variants.length === 0) {
    const entries = fs.readdirSync(imagesetDir).sort();
    for (const file of entries) {
      if (!IMAGE_FILE_RE.test(file)) continue;
      const fullPath = path.join(imagesetDir, file);
      if (!fs.statSync(fullPath).isFile()) continue;
      const scaleMatch = /@([123]x)\.[^.]+$/i.exec(file);
      variants.push({
        filename: file,
        path: fullPath,
        scale: scaleMatch ? scaleMatch[1]!.toLowerCase() : null,
        idiom: null,
      });
    }
  }

  if (variants.length === 0) return null;

  const ranked = [...variants].sort((a, b) => {
    const diff = scaleScore(b.scale) - scaleScore(a.scale);
    if (diff !== 0) return diff;
    return a.filename.localeCompare(b.filename);
  });

  const best = ranked[0]!;
  return {
    name,
    baseName,
    namespacePath: [...namespacePath],
    imagesetDir,
    resolvedPath: best.path,
    relativePath: toPosixRelative(rootDir, best.path),
    scale: best.scale,
    variants: ranked,
  };
}

export function scanAssetCatalog(
  catalogDir: string,
  rootDir: string,
  outImagesets: ScannedAssetImageset[],
  outColorsets: ScannedAssetColorset[],
  namespacePath: readonly string[] = []
): void {
  const entries = fs.readdirSync(catalogDir, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name)
  );
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const fullPath = path.join(catalogDir, entry.name);
    if (entry.name.endsWith('.imageset')) {
      const resolved = resolveImageset(fullPath, rootDir, namespacePath);
      if (resolved) outImagesets.push(resolved);
    } else if (entry.name.endsWith('.symbolset')) {
      const baseName = entry.name.slice(0, -'.symbolset'.length);
      const name = namespacePath.length > 0 ? `${namespacePath.join('/')}/${baseName}` : baseName;
      let resolvedPath = path.join(fullPath, 'Contents.json');
      try {
        const symFiles = fs.readdirSync(fullPath).filter((f) => f.endsWith('.svg'));
        if (symFiles[0]) resolvedPath = path.join(fullPath, symFiles[0]);
      } catch {
        // fallback to Contents.json
      }
      if (fs.existsSync(resolvedPath)) {
        outImagesets.push({
          name,
          baseName,
          namespacePath: [...namespacePath],
          imagesetDir: fullPath,
          resolvedPath,
          relativePath: toPosixRelative(rootDir, resolvedPath),
          scale: '1x',
          variants: [],
        });
      }
    } else if (entry.name.endsWith('.colorset')) {
      const resolved = parseColorset(fullPath, rootDir, namespacePath);
      if (resolved) outColorsets.push(resolved);
    } else if (
      !entry.name.endsWith('.appiconset') &&
      !entry.name.endsWith('.symbolset') &&
      !entry.name.endsWith('.dataset')
    ) {
      const nextNs = readCatalogProvidesNamespace(fullPath)
        ? [...namespacePath, entry.name]
        : namespacePath;
      scanAssetCatalog(fullPath, rootDir, outImagesets, outColorsets, nextNs);
    }
  }
}

function detectProjectType(rootDir: string): {
  projectType: SwiftProjectType;
  projectFile: string | null;
} {
  const topEntries = fs.readdirSync(rootDir, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name)
  );

  for (const entry of topEntries) {
    if (entry.isDirectory() && entry.name.endsWith('.xcodeproj')) {
      return {
        projectType: 'xcodeproj',
        projectFile: path.join(rootDir, entry.name),
      };
    }
  }

  const packageSwift = path.join(rootDir, 'Package.swift');
  if (fs.existsSync(packageSwift) && fs.statSync(packageSwift).isFile()) {
    return {
      projectType: 'swiftpm',
      projectFile: packageSwift,
    };
  }

  return {
    projectType: 'swift-directory',
    projectFile: null,
  };
}

/**
 * Derives SwiftPM's canonical lowercase package identity from a repository URL or local path.
 * Examples:
 * - `https://github.com/apple/swift-collections.git` -> `swift-collections`
 * - `git@github.com:pointfreeco/swift-parsing.git` -> `swift-parsing`
 * - `../MyLocalPkg/` -> `mylocalpkg`
 */
export function deriveSwiftPackageIdentity(urlOrPath: string): string {
  const trimmed = urlOrPath.trim().replace(/\\/g, '/').replace(/\/+$/, '').replace(/\.git$/i, '');
  if (!trimmed) return '';
  const slashIdx = trimmed.lastIndexOf('/');
  const colonIdx = trimmed.lastIndexOf(':');
  const sepIdx = Math.max(slashIdx, colonIdx);
  const lastSegment = sepIdx >= 0 ? trimmed.slice(sepIdx + 1) : trimmed;
  return lastSegment.trim().toLowerCase();
}

function normalizeRepoLocationForMatch(url: string): string {
  return url.trim().replace(/\/+$/, '').replace(/\.git$/i, '').toLowerCase();
}

function findMatchingDelimiter(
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

/**
 * Parses `Package.resolved` (v1, v2, and v3) in strictly read-only mode.
 * Returns structured `MALFORMED_PACKAGE_RESOLVED` diagnostics instead of throwing.
 */
export function parsePackageResolved(
  content: string,
  sourceFile?: string
): { pins: SwiftPackageResolvedPin[]; diagnostics: SwiftPackageDiagnostic[] } {
  const pins: SwiftPackageResolvedPin[] = [];
  const diagnostics: SwiftPackageDiagnostic[] = [];

  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch (err) {
    diagnostics.push({
      code: 'MALFORMED_PACKAGE_RESOLVED',
      severity: 'warning',
      message: `Malformed Package.resolved JSON${sourceFile ? ` (${sourceFile})` : ''}: ${
        err instanceof Error ? err.message : String(err)
      }`,
      sourceFile,
    });
    return { pins, diagnostics };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    diagnostics.push({
      code: 'MALFORMED_PACKAGE_RESOLVED',
      severity: 'warning',
      message: `Malformed Package.resolved${sourceFile ? ` (${sourceFile})` : ''}: top-level value must be a JSON object`,
      sourceFile,
    });
    return { pins, diagnostics };
  }

  const root = parsed as Record<string, unknown>;
  const version = typeof root.version === 'number' ? root.version : 0;

  // v2 / v3 schema: { version: 2|3, originHash?: string, pins: [...] }
  if (version === 2 || version === 3) {
    if (!Array.isArray(root.pins)) {
      diagnostics.push({
        code: 'MALFORMED_PACKAGE_RESOLVED',
        severity: 'warning',
        message: `Malformed Package.resolved v${version}${sourceFile ? ` (${sourceFile})` : ''}: missing "pins" array`,
        sourceFile,
      });
      return { pins, diagnostics };
    }

    for (let idx = 0; idx < root.pins.length; idx += 1) {
      const rawPin = root.pins[idx];
      if (!rawPin || typeof rawPin !== 'object' || Array.isArray(rawPin)) {
        diagnostics.push({
          code: 'MALFORMED_PACKAGE_RESOLVED',
          severity: 'warning',
          message: `Malformed Package.resolved pin at index ${idx}: expected object`,
          sourceFile,
        });
        continue;
      }
      const pinObj = rawPin as Record<string, unknown>;
      const location = typeof pinObj.location === 'string' ? pinObj.location.trim() : '';
      const rawIdentity = typeof pinObj.identity === 'string' ? pinObj.identity.trim() : '';
      const identity = (rawIdentity || deriveSwiftPackageIdentity(location)).toLowerCase();
      const kind = typeof pinObj.kind === 'string' ? pinObj.kind.trim() : 'remoteSourceControl';
      const state =
        pinObj.state && typeof pinObj.state === 'object' && !Array.isArray(pinObj.state)
          ? (pinObj.state as Record<string, unknown>)
          : null;

      if (!identity || !location) {
        diagnostics.push({
          code: 'MALFORMED_PACKAGE_RESOLVED',
          severity: 'warning',
          message: `Malformed Package.resolved pin at index ${idx}: missing identity or location`,
          sourceFile,
        });
        continue;
      }

      const revision =
        state && typeof state.revision === 'string' && state.revision.trim()
          ? state.revision.trim()
          : undefined;
      const pinVersion =
        state && typeof state.version === 'string' && state.version.trim()
          ? state.version.trim()
          : undefined;
      const branch =
        state && typeof state.branch === 'string' && state.branch.trim()
          ? state.branch.trim()
          : undefined;

      pins.push({
        identity,
        kind,
        location,
        ...(revision ? { revision } : {}),
        ...(pinVersion ? { version: pinVersion } : {}),
        ...(branch ? { branch } : {}),
        resolvedVersion: version,
      });
    }

    return { pins, diagnostics };
  }

  // v1 schema: { version: 1, object: { pins: [{ package, repositoryURL, state: { branch, revision, version } }] } }
  if (version === 1) {
    const obj =
      root.object && typeof root.object === 'object' && !Array.isArray(root.object)
        ? (root.object as Record<string, unknown>)
        : null;
    if (!obj || !Array.isArray(obj.pins)) {
      diagnostics.push({
        code: 'MALFORMED_PACKAGE_RESOLVED',
        severity: 'warning',
        message: `Malformed Package.resolved v1${sourceFile ? ` (${sourceFile})` : ''}: missing "object.pins" array`,
        sourceFile,
      });
      return { pins, diagnostics };
    }

    for (let idx = 0; idx < obj.pins.length; idx += 1) {
      const rawPin = obj.pins[idx];
      if (!rawPin || typeof rawPin !== 'object' || Array.isArray(rawPin)) {
        diagnostics.push({
          code: 'MALFORMED_PACKAGE_RESOLVED',
          severity: 'warning',
          message: `Malformed Package.resolved v1 pin at index ${idx}: expected object`,
          sourceFile,
        });
        continue;
      }
      const pinObj = rawPin as Record<string, unknown>;
      const location =
        typeof pinObj.repositoryURL === 'string' ? pinObj.repositoryURL.trim() : '';
      const pkgName = typeof pinObj.package === 'string' ? pinObj.package.trim() : '';
      const identity = (deriveSwiftPackageIdentity(location) || pkgName).toLowerCase();
      const state =
        pinObj.state && typeof pinObj.state === 'object' && !Array.isArray(pinObj.state)
          ? (pinObj.state as Record<string, unknown>)
          : null;

      if (!identity || !location) {
        diagnostics.push({
          code: 'MALFORMED_PACKAGE_RESOLVED',
          severity: 'warning',
          message: `Malformed Package.resolved v1 pin at index ${idx}: missing package/repositoryURL`,
          sourceFile,
        });
        continue;
      }

      const revision =
        state && typeof state.revision === 'string' && state.revision.trim()
          ? state.revision.trim()
          : undefined;
      const pinVersion =
        state && typeof state.version === 'string' && state.version.trim()
          ? state.version.trim()
          : undefined;
      const branch =
        state && typeof state.branch === 'string' && state.branch.trim()
          ? state.branch.trim()
          : undefined;

      pins.push({
        identity,
        kind: 'remoteSourceControl',
        location,
        ...(revision ? { revision } : {}),
        ...(pinVersion ? { version: pinVersion } : {}),
        ...(branch ? { branch } : {}),
        resolvedVersion: 1,
      });
    }

    return { pins, diagnostics };
  }

  diagnostics.push({
    code: 'MALFORMED_PACKAGE_RESOLVED',
    severity: 'warning',
    message: `Unsupported or missing Package.resolved schema version (${String(root.version)})${
      sourceFile ? ` in ${sourceFile}` : ''
    }`,
    sourceFile,
  });
  return { pins, diagnostics };
}

function parsePackageSwiftRequirement(argsBody: string): SwiftPackageRequirement {
  const pathMatch = /\bpath\s*:\s*"([^"]+)"/.exec(argsBody);
  if (pathMatch) {
    return { kind: 'localPath', path: pathMatch[1]! };
  }

  const exactMatch =
    /\bexact\s*:\s*"([^"]+)"/.exec(argsBody) ??
    /\.exact\s*\(\s*"([^"]+)"\s*\)/.exec(argsBody);
  if (exactMatch) {
    return { kind: 'exactVersion', version: exactMatch[1]! };
  }

  const branchMatch =
    /\bbranch\s*:\s*"([^"]+)"/.exec(argsBody) ??
    /\.branch\s*\(\s*"([^"]+)"\s*\)/.exec(argsBody);
  if (branchMatch) {
    return { kind: 'branch', branch: branchMatch[1]! };
  }

  const revisionMatch =
    /\brevision\s*:\s*"([^"]+)"/.exec(argsBody) ??
    /\.revision\s*\(\s*"([^"]+)"\s*\)/.exec(argsBody);
  if (revisionMatch) {
    return { kind: 'revision', revision: revisionMatch[1]! };
  }

  const minorMatch = /\.upToNextMinor\s*\(\s*from\s*:\s*"([^"]+)"\s*\)/.exec(argsBody);
  if (minorMatch) {
    return { kind: 'upToNextMinorVersion', version: minorMatch[1]!, minimumVersion: minorMatch[1]! };
  }

  const majorMatch =
    /\.upToNextMajor\s*\(\s*from\s*:\s*"([^"]+)"\s*\)/.exec(argsBody) ??
    /\bfrom\s*:\s*"([^"]+)"/.exec(argsBody);
  if (majorMatch) {
    return { kind: 'upToNextMajorVersion', version: majorMatch[1]!, minimumVersion: majorMatch[1]! };
  }

  const rangeMatch = /"([^"]+)"\s*\.\.\s*[.<]\s*"([^"]+)"/.exec(argsBody);
  if (rangeMatch) {
    return {
      kind: 'versionRange',
      minimumVersion: rangeMatch[1]!,
      maximumVersion: rangeMatch[2]!,
    };
  }

  return { kind: 'unknown' };
}

/**
 * Parses `.package(...)` dependency declarations, `.product(name:package:)` target references,
 * and `.binaryTarget(...)` declarations from a SwiftPM `Package.swift` manifest (read-only).
 */
export function parsePackageSwiftDependencies(
  content: string,
  sourceFile?: string
): { dependencies: ScannedSwiftPackageDependency[]; diagnostics: SwiftPackageDiagnostic[] } {
  const cleaned = stripSwiftComments(content);
  const dependencies: ScannedSwiftPackageDependency[] = [];
  const diagnostics: SwiftPackageDiagnostic[] = [];
  const byIdentity = new Map<string, ScannedSwiftPackageDependency>();
  const byName = new Map<string, ScannedSwiftPackageDependency>();

  // 1. Scan all `.package(...)` declarations using balanced parentheses
  const pkgCallRe = /\.package\s*\(/g;
  let match: RegExpExecArray | null;
  while ((match = pkgCallRe.exec(cleaned)) !== null) {
    const openParen = cleaned.indexOf('(', match.index);
    if (openParen < 0) continue;
    const closeParen = findMatchingDelimiter(cleaned, openParen, '(', ')');
    if (closeParen < 0) {
      diagnostics.push({
        code: 'MALFORMED_PACKAGE_SWIFT',
        severity: 'warning',
        message: `Unbalanced parentheses in .package(...) declaration${sourceFile ? ` (${sourceFile})` : ''}`,
        sourceFile,
      });
      break;
    }

    const body = cleaned.slice(openParen + 1, closeParen);
    const urlMatch = /\burl\s*:\s*"([^"]+)"/.exec(body);
    const pathMatch = /\bpath\s*:\s*"([^"]+)"/.exec(body);
    const nameMatch = /\bname\s*:\s*"([^"]+)"/.exec(body);

    const urlOrPath = urlMatch?.[1] ?? pathMatch?.[1];
    if (!urlOrPath) continue;

    const identity = deriveSwiftPackageIdentity(urlOrPath);
    if (!identity) continue;

    const requirement = parsePackageSwiftRequirement(body);
    const explicitName = nameMatch?.[1];

    const existing = byIdentity.get(identity);
    if (!existing) {
      const dep: ScannedSwiftPackageDependency = {
        identity,
        url: urlOrPath,
        ...(explicitName ? { name: explicitName } : {}),
        source: 'Package.swift',
        requirement,
        products: [],
      };
      dependencies.push(dep);
      byIdentity.set(identity, dep);
      if (explicitName) {
        byName.set(explicitName.toLowerCase(), dep);
      }
    }
  }

  // 2. Scan `.product(name: "...", package: "...")` references across targets
  const productCallRe = /\.product\s*\(/g;
  while ((match = productCallRe.exec(cleaned)) !== null) {
    const openParen = cleaned.indexOf('(', match.index);
    if (openParen < 0) continue;
    const closeParen = findMatchingDelimiter(cleaned, openParen, '(', ')');
    if (closeParen < 0) continue;

    const body = cleaned.slice(openParen + 1, closeParen);
    const prodNameMatch = /\bname\s*:\s*"([^"]+)"/.exec(body);
    const pkgRefMatch = /\bpackage\s*:\s*"([^"]+)"/.exec(body);
    if (!prodNameMatch || !pkgRefMatch) continue;

    const productName = prodNameMatch[1]!;
    const pkgKey = pkgRefMatch[1]!.toLowerCase();
    const dep = byIdentity.get(pkgKey) ?? byName.get(pkgKey);
    if (dep) {
      if (!dep.products.includes(productName)) {
        dep.products.push(productName);
      }
    }
  }

  // 3. Detect `.binaryTarget(...)` declarations (unsupported in SwiftWasm/WASI)
  const binaryTargetRe = /\.binaryTarget\s*\(/g;
  while ((match = binaryTargetRe.exec(cleaned)) !== null) {
    const openParen = cleaned.indexOf('(', match.index);
    if (openParen < 0) continue;
    const closeParen = findMatchingDelimiter(cleaned, openParen, '(', ')');
    if (closeParen < 0) continue;

    const body = cleaned.slice(openParen + 1, closeParen);
    const nameMatch = /\bname\s*:\s*"([^"]+)"/.exec(body);
    const urlMatch = /\burl\s*:\s*"([^"]+)"/.exec(body);
    const pathMatch = /\bpath\s*:\s*"([^"]+)"/.exec(body);
    const binName = nameMatch?.[1] ?? 'UnknownBinaryTarget';
    const location = urlMatch?.[1] ?? pathMatch?.[1] ?? '';
    const identity = binName.toLowerCase();

    const dep: ScannedSwiftPackageDependency = {
      identity,
      url: location || binName,
      name: binName,
      source: 'Package.swift',
      requirement: pathMatch ? { kind: 'localPath', path: pathMatch[1]! } : { kind: 'unknown' },
      products: [binName],
      isBinaryTarget: true,
    };
    dependencies.push(dep);
    diagnostics.push({
      code: 'UNSUPPORTED_BINARY_TARGET',
      severity: 'warning',
      message: `Binary target "${binName}" declared in Package.swift is not supported for SwiftWasm/WASI and will be skipped.`,
      sourceFile,
      packageIdentity: identity,
      packageUrl: location || undefined,
      productName: binName,
    });
  }

  return { dependencies, diagnostics };
}

function unquotePbxValue(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, '\\');
  }
  return trimmed;
}

function extractPbxScalarField(block: string, fieldName: string): string | undefined {
  const re = new RegExp(`\\b${fieldName}\\s*=\\s*("(?:\\\\.|[^"\\\\])*"|[^;\\s{}]+)\\s*;`);
  const m = re.exec(block);
  return m ? unquotePbxValue(m[1]!) : undefined;
}

function extractPbxNestedBlock(block: string, fieldName: string): string | null {
  const re = new RegExp(`\\b${fieldName}\\s*=\\s*\\{`);
  const m = re.exec(block);
  if (!m) return null;
  const openBrace = m.index + m[0].length - 1;
  const closeBrace = findMatchingDelimiter(block, openBrace, '{', '}');
  if (closeBrace < 0) return null;
  return block.slice(openBrace + 1, closeBrace);
}

/**
 * Parses `XCRemoteSwiftPackageReference`, `XCLocalSwiftPackageReference`,
 * `XCSwiftPackageProductDependency`, and `.xcframework` binary references
 * from an Xcode `.xcodeproj/project.pbxproj` file (strictly read-only).
 */
export function parsePbxprojSwiftPackages(
  content: string,
  sourceFile?: string
): { dependencies: ScannedSwiftPackageDependency[]; diagnostics: SwiftPackageDiagnostic[] } {
  const dependencies: ScannedSwiftPackageDependency[] = [];
  const diagnostics: SwiftPackageDiagnostic[] = [];
  const remoteByObjectId = new Map<string, ScannedSwiftPackageDependency>();
  const byIdentity = new Map<string, ScannedSwiftPackageDependency>();

  // Scan top-level PBX object entries of the form:
  //   <OBJ_ID> /* optional comment */ = { ... isa = ...; ... };
  const entryHeaderRe = /^\s*([A-Za-z0-9_.-]+)(?:\s*\/\*[^*]*\*\/)?\s*=\s*\{/gm;
  interface PbxObject {
    id: string;
    isa: string;
    body: string;
  }
  const objects: PbxObject[] = [];
  let match: RegExpExecArray | null;
  while ((match = entryHeaderRe.exec(content)) !== null) {
    const id = match[1]!;
    const openBrace = match.index + match[0].length - 1;
    const closeBrace = findMatchingDelimiter(content, openBrace, '{', '}');
    if (closeBrace < 0) continue;
    const body = content.slice(openBrace + 1, closeBrace);
    const isa = extractPbxScalarField(body, 'isa');
    if (
      isa === 'XCRemoteSwiftPackageReference' ||
      isa === 'XCLocalSwiftPackageReference' ||
      isa === 'XCSwiftPackageProductDependency' ||
      isa === 'PBXFileReference'
    ) {
      objects.push({ id, isa, body });
    }
  }

  // 1. Parse XCRemoteSwiftPackageReference & XCLocalSwiftPackageReference
  for (const obj of objects) {
    if (obj.isa === 'XCRemoteSwiftPackageReference') {
      const repoUrl = extractPbxScalarField(obj.body, 'repositoryURL');
      if (!repoUrl) continue;
      const identity = deriveSwiftPackageIdentity(repoUrl);
      if (!identity) continue;

      const reqBlock = extractPbxNestedBlock(obj.body, 'requirement');
      let requirement: SwiftPackageRequirement = { kind: 'unknown' };
      if (reqBlock) {
        const reqKind = extractPbxScalarField(reqBlock, 'kind') ?? 'unknown';
        const minVer = extractPbxScalarField(reqBlock, 'minimumVersion');
        const maxVer = extractPbxScalarField(reqBlock, 'maximumVersion');
        const version = extractPbxScalarField(reqBlock, 'version');
        const branch = extractPbxScalarField(reqBlock, 'branch');
        const revision = extractPbxScalarField(reqBlock, 'revision');

        if (reqKind === 'upToNextMajorVersion') {
          requirement = {
            kind: 'upToNextMajorVersion',
            version: minVer ?? version,
            minimumVersion: minVer ?? version,
          };
        } else if (reqKind === 'upToNextMinorVersion') {
          requirement = {
            kind: 'upToNextMinorVersion',
            version: minVer ?? version,
            minimumVersion: minVer ?? version,
          };
        } else if (reqKind === 'exactVersion') {
          requirement = {
            kind: 'exactVersion',
            version: version ?? minVer,
          };
        } else if (reqKind === 'versionRange') {
          requirement = {
            kind: 'versionRange',
            minimumVersion: minVer,
            maximumVersion: maxVer,
          };
        } else if (reqKind === 'branch') {
          requirement = { kind: 'branch', branch };
        } else if (reqKind === 'revision') {
          requirement = { kind: 'revision', revision };
        }
      }

      const dep: ScannedSwiftPackageDependency = {
        identity,
        url: repoUrl,
        source: 'project.pbxproj',
        requirement,
        products: [],
      };
      dependencies.push(dep);
      remoteByObjectId.set(obj.id, dep);
      byIdentity.set(identity, dep);
    } else if (obj.isa === 'XCLocalSwiftPackageReference') {
      const relPath = extractPbxScalarField(obj.body, 'relativePath');
      if (!relPath) continue;
      const identity = deriveSwiftPackageIdentity(relPath);
      if (!identity) continue;
      const dep: ScannedSwiftPackageDependency = {
        identity,
        url: relPath,
        source: 'project.pbxproj',
        requirement: { kind: 'localPath', path: relPath },
        products: [],
      };
      dependencies.push(dep);
      remoteByObjectId.set(obj.id, dep);
      byIdentity.set(identity, dep);
    }
  }

  // 2. Link XCSwiftPackageProductDependency -> XCRemoteSwiftPackageReference
  for (const obj of objects) {
    if (obj.isa !== 'XCSwiftPackageProductDependency') continue;
    const productName = extractPbxScalarField(obj.body, 'productName');
    if (!productName) continue;

    // package = <ID> /* XCRemoteSwiftPackageReference "..." */;
    const pkgFieldMatch =
      /\bpackage\s*=\s*([A-Za-z0-9_.-]+)(?:\s*\/\*[^*]*?"([^"]+)"[^*]*?\*\/)?\s*;/.exec(obj.body);
    const pkgId = pkgFieldMatch?.[1];
    const pkgCommentName = pkgFieldMatch?.[2]?.toLowerCase();

    const targetDep =
      (pkgId ? remoteByObjectId.get(pkgId) : undefined) ??
      (pkgCommentName ? byIdentity.get(pkgCommentName) : undefined);

    if (targetDep) {
      if (!targetDep.products.includes(productName)) {
        targetDep.products.push(productName);
      }
    } else {
      diagnostics.push({
        code: 'UNRESOLVED_PRODUCT_DEPENDENCY',
        severity: 'warning',
        message: `XCSwiftPackageProductDependency "${productName}" references unknown package ID "${pkgId ?? 'none'}"`,
        sourceFile,
        productName,
      });
    }
  }

  // 3. Detect binary .xcframework references in PBXFileReference (unsupported in SwiftWasm/WASI)
  for (const obj of objects) {
    if (obj.isa !== 'PBXFileReference') continue;
    const fileType = extractPbxScalarField(obj.body, 'lastKnownFileType') ?? '';
    const refPath = extractPbxScalarField(obj.body, 'path') ?? '';
    const refName = extractPbxScalarField(obj.body, 'name') ?? '';
    if (
      fileType === 'wrapper.xcframework' ||
      refPath.toLowerCase().endsWith('.xcframework') ||
      refName.toLowerCase().endsWith('.xcframework')
    ) {
      const display = (refName || path.basename(refPath)).replace(/\.xcframework$/i, '');
      const identity = display.toLowerCase();
      if (!byIdentity.has(identity)) {
        const dep: ScannedSwiftPackageDependency = {
          identity,
          url: refPath || refName,
          name: display,
          source: 'project.pbxproj',
          requirement: { kind: 'localPath', path: refPath || refName },
          products: [display],
          isBinaryTarget: true,
        };
        dependencies.push(dep);
        byIdentity.set(identity, dep);
      }
      diagnostics.push({
        code: 'UNSUPPORTED_BINARY_TARGET',
        severity: 'warning',
        message: `Unsupported binary XCFramework "${display}" referenced in project.pbxproj; skipping for SwiftWasm/WASI.`,
        sourceFile,
        packageIdentity: identity,
        packageUrl: refPath || refName,
        productName: display,
      });
    }
  }

  return { dependencies, diagnostics };
}

/**
 * Discovers and merges external SwiftPM dependencies across `Package.swift`,
 * `.xcodeproj/project.pbxproj`, and `Package.resolved` (v1/v2/v3) in strictly read-only mode.
 */
export function scanSwiftPackageDependencies(
  rootDir: string,
  projectType: SwiftProjectType,
  projectFile: string | null
): {
  swiftPackageDependencies: ScannedSwiftPackageDependency[];
  resolvedPins: SwiftPackageResolvedPin[];
  packageResolvedPath: string | null;
  packageDiagnostics: SwiftPackageDiagnostic[];
} {
  const dependencies: ScannedSwiftPackageDependency[] = [];
  const byIdentity = new Map<string, ScannedSwiftPackageDependency>();
  const diagnostics: SwiftPackageDiagnostic[] = [];

  const mergeDep = (dep: ScannedSwiftPackageDependency) => {
    const existing = byIdentity.get(dep.identity);
    if (!existing) {
      dependencies.push(dep);
      byIdentity.set(dep.identity, dep);
      return;
    }
    for (const prod of dep.products) {
      if (!existing.products.includes(prod)) {
        existing.products.push(prod);
      }
    }
    if (dep.isBinaryTarget) {
      existing.isBinaryTarget = true;
    }
  };

  // 1. Parse .xcodeproj/project.pbxproj if present
  if (projectType === 'xcodeproj' && projectFile) {
    const pbxprojPath = path.join(projectFile, 'project.pbxproj');
    if (fs.existsSync(pbxprojPath) && fs.statSync(pbxprojPath).isFile()) {
      try {
        const content = fs.readFileSync(pbxprojPath, 'utf8');
        const parsed = parsePbxprojSwiftPackages(content, pbxprojPath);
        for (const dep of parsed.dependencies) mergeDep(dep);
        diagnostics.push(...parsed.diagnostics);
      } catch (err) {
        diagnostics.push({
          code: 'MALFORMED_PBXPROJ',
          severity: 'warning',
          message: `Failed to read project.pbxproj (${pbxprojPath}): ${
            err instanceof Error ? err.message : String(err)
          }`,
          sourceFile: pbxprojPath,
        });
      }
    }
  }

  // 2. Parse Package.swift if present at rootDir
  const packageSwiftPath = path.join(rootDir, 'Package.swift');
  if (fs.existsSync(packageSwiftPath) && fs.statSync(packageSwiftPath).isFile()) {
    try {
      const content = fs.readFileSync(packageSwiftPath, 'utf8');
      const parsed = parsePackageSwiftDependencies(content, packageSwiftPath);
      for (const dep of parsed.dependencies) mergeDep(dep);
      diagnostics.push(...parsed.diagnostics);
    } catch (err) {
      diagnostics.push({
        code: 'MALFORMED_PACKAGE_SWIFT',
        severity: 'warning',
        message: `Failed to read Package.swift (${packageSwiftPath}): ${
          err instanceof Error ? err.message : String(err)
        }`,
        sourceFile: packageSwiftPath,
      });
    }
  }

  // 3. Locate and parse Package.resolved (Xcode workspace path first, then root Package.resolved)
  const resolvedCandidates: string[] = [];
  if (projectType === 'xcodeproj' && projectFile) {
    resolvedCandidates.push(
      path.join(projectFile, 'project.xcworkspace', 'xcshareddata', 'swiftpm', 'Package.resolved')
    );
  }
  resolvedCandidates.push(path.join(rootDir, 'Package.resolved'));

  let packageResolvedPath: string | null = null;
  let resolvedPins: SwiftPackageResolvedPin[] = [];
  for (const candidate of resolvedCandidates) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      packageResolvedPath = candidate;
      try {
        const content = fs.readFileSync(candidate, 'utf8');
        const parsed = parsePackageResolved(content, candidate);
        resolvedPins = parsed.pins;
        diagnostics.push(...parsed.diagnostics);
      } catch (err) {
        diagnostics.push({
          code: 'MALFORMED_PACKAGE_RESOLVED',
          severity: 'warning',
          message: `Failed to read Package.resolved (${candidate}): ${
            err instanceof Error ? err.message : String(err)
          }`,
          sourceFile: candidate,
        });
      }
      break;
    }
  }

  // 4. Attach resolved pins to discovered dependencies by identity or normalized URL
  if (resolvedPins.length > 0) {
    const pinByIdentity = new Map<string, SwiftPackageResolvedPin>();
    const pinByLocation = new Map<string, SwiftPackageResolvedPin>();
    for (const pin of resolvedPins) {
      pinByIdentity.set(pin.identity.toLowerCase(), pin);
      pinByLocation.set(normalizeRepoLocationForMatch(pin.location), pin);
    }

    for (const dep of dependencies) {
      const matched =
        pinByIdentity.get(dep.identity.toLowerCase()) ??
        pinByLocation.get(normalizeRepoLocationForMatch(dep.url));
      if (matched) {
        dep.resolvedPin = matched;
      }
    }
  }

  dependencies.sort((a, b) => a.identity.localeCompare(b.identity));
  for (const dep of dependencies) {
    dep.products.sort((a, b) => a.localeCompare(b));
  }

  return {
    swiftPackageDependencies: dependencies,
    resolvedPins,
    packageResolvedPath,
    packageDiagnostics: diagnostics,
  };
}

function computeSourceSha256(
  rootDir: string,
  projectType: SwiftProjectType,
  projectFile: string | null,
  swiftSources: string[],
  jsonResources: ScannedJsonResource[],
  assetImagesets: ScannedAssetImageset[],
  assetColorsets: ScannedAssetColorset[],
  packageResolvedPath: string | null
): string {
  const hash = createHash('sha256');
  hash.update(`projectType:${projectType}\n`);
  if (projectFile) {
    hash.update(`projectFile:${toPosixRelative(rootDir, projectFile)}\n`);
    if (projectType === 'xcodeproj') {
      const pbxprojPath = path.join(projectFile, 'project.pbxproj');
      if (fs.existsSync(pbxprojPath) && fs.statSync(pbxprojPath).isFile()) {
        hash.update(`pbxproj:${toPosixRelative(rootDir, pbxprojPath)}\n`);
        hash.update(fs.readFileSync(pbxprojPath));
        hash.update('\n');
      }
    } else if (fs.existsSync(projectFile) && fs.statSync(projectFile).isFile()) {
      hash.update(`manifest:${toPosixRelative(rootDir, projectFile)}\n`);
      hash.update(fs.readFileSync(projectFile));
      hash.update('\n');
    }
  }

  if (packageResolvedPath && fs.existsSync(packageResolvedPath)) {
    hash.update(`packageResolved:${toPosixRelative(rootDir, packageResolvedPath)}\n`);
    hash.update(fs.readFileSync(packageResolvedPath));
    hash.update('\n');
  }

  for (const src of swiftSources) {
    hash.update(`swift:${toPosixRelative(rootDir, src)}\n`);
    hash.update(fs.readFileSync(src));
    hash.update('\n');
  }

  for (const res of jsonResources) {
    hash.update(`json:${res.relativePath}\n`);
    hash.update(fs.readFileSync(res.path));
    hash.update('\n');
  }

  for (const asset of assetImagesets) {
    hash.update(`asset:${asset.name}:${asset.relativePath}\n`);
    hash.update(fs.readFileSync(asset.resolvedPath));
    hash.update('\n');
  }

  for (const color of assetColorsets) {
    hash.update(`colorset:${color.name}:${color.relativePath}\n`);
    const contentsPath = path.join(color.colorsetDir, 'Contents.json');
    if (fs.existsSync(contentsPath) && fs.statSync(contentsPath).isFile()) {
      hash.update(fs.readFileSync(contentsPath));
    }
    hash.update('\n');
  }

  return hash.digest('hex');
}

/**
 * Scans an Xcode (`.xcodeproj`) or SwiftPM (`Package.swift`) SwiftUI project
 * directory and returns a deterministic `ScannedSwiftUIProject` manifest.
 *
 * Throws `SwiftProjectNotFoundError` if `projectDir` does not exist, is not
 * a directory, or contains no app `.swift` source files.
 */
export function scanSwiftUIProject(
  projectDir: string,
  options: ScanSwiftProjectOptions = {}
): ScannedSwiftUIProject {
  const rootDir = path.resolve(projectDir);
  if (!fs.existsSync(rootDir) || !fs.statSync(rootDir).isDirectory()) {
    throw new SwiftProjectNotFoundError(rootDir, 'directory does not exist');
  }

  const { projectType, projectFile } = detectProjectType(rootDir);

  let primaryTargetName: string | null = null;
  let excludedTargetNames: string[] = [];
  let pbxExcludedSourcePaths = new Set<string>();
  let pbxPrimarySourcePaths = new Set<string>();

  if (projectType === 'xcodeproj' && projectFile) {
    const pbxprojPath = path.join(projectFile, 'project.pbxproj');
    if (fs.existsSync(pbxprojPath) && fs.statSync(pbxprojPath).isFile()) {
      try {
        const pbxContent = fs.readFileSync(pbxprojPath, 'utf8');
        const parsedTargets = parsePbxprojTargets(pbxContent, rootDir);
        if (parsedTargets.primaryAppTarget) {
          primaryTargetName = parsedTargets.primaryAppTarget.name;
          excludedTargetNames = parsedTargets.excludedTargets
            .map((t) => t.name)
            .sort((a, b) => a.localeCompare(b));
          pbxExcludedSourcePaths = parsedTargets.excludedSourcePaths;
          pbxPrimarySourcePaths = parsedTargets.primarySourcePaths;
        }
      } catch {
        // Malformed pbxproj diagnostics are already reported by scanSwiftPackageDependencies
      }
    }
  }

  const swiftSources: string[] = [];
  const excludedTargetSources: string[] = [];
  const assetCatalogs: string[] = [];
  const assetImagesets: ScannedAssetImageset[] = [];
  const assetColorsets: ScannedAssetColorset[] = [];
  const jsonResources: ScannedJsonResource[] = [];

  function walk(currentDir: string): void {
    const entries = fs.readdirSync(currentDir, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name)
    );

    for (const entry of entries) {
      const fullPath = path.join(currentDir, entry.name);

      if (entry.isDirectory()) {
        if (isExcludedDirectory(entry.name)) continue;

        if (entry.name.endsWith('.xcassets')) {
          assetCatalogs.push(fullPath);
          scanAssetCatalog(fullPath, rootDir, assetImagesets, assetColorsets);
          continue;
        }

        walk(fullPath);
        continue;
      }

      if (!entry.isFile()) continue;

      if (entry.name.endsWith('.swift')) {
        if (PACKAGE_MANIFEST_RE.test(entry.name)) continue;
        if (TEST_FILE_RE.test(entry.name)) continue;
        const resolvedFull = path.resolve(fullPath);
        if (pbxExcludedSourcePaths.has(resolvedFull)) {
          excludedTargetSources.push(fullPath);
          continue;
        }
        const content = fs.readFileSync(fullPath, 'utf8');
        if (isPreviewOnlySwiftFile(content)) continue;
        const stripped = stripSwiftComments(content);
        if (classifyNonAppMainEntryFile(stripped).isNonAppMain) {
          excludedTargetSources.push(fullPath);
          continue;
        }
        swiftSources.push(fullPath);
      } else if (entry.name.endsWith('.json') && entry.name !== 'Contents.json') {
        jsonResources.push({
          name: entry.name,
          path: fullPath,
          relativePath: toPosixRelative(rootDir, fullPath),
        });
      }
    }
  }

  walk(rootDir);

  // Exclude orphaned duplicate `.swift` files on disk when `project.pbxproj`
  // explicitly includes another file with the exact same basename in the
  // primary app target (e.g. Apple's BackyardBirds keeps an unused duplicate
  // `Multiplatform/PrefersTabNavigationEnvironmentKey.swift` alongside the
  // active `Multiplatform/General/PrefersTabNavigationEnvironmentKey.swift`).
  if (pbxPrimarySourcePaths.size > 0) {
    const primaryBasenames = new Set<string>();
    for (const file of swiftSources) {
      if (pbxPrimarySourcePaths.has(path.resolve(file))) {
        primaryBasenames.add(path.basename(file));
      }
    }
    if (primaryBasenames.size > 0) {
      const filtered: string[] = [];
      for (const file of swiftSources) {
        const resolved = path.resolve(file);
        if (!pbxPrimarySourcePaths.has(resolved) && primaryBasenames.has(path.basename(file))) {
          excludedTargetSources.push(file);
        } else {
          filtered.push(file);
        }
      }
      swiftSources.length = 0;
      swiftSources.push(...filtered);
    }
  }

  if (swiftSources.length === 0) {
    throw new SwiftProjectNotFoundError(rootDir, 'no Swift app source files found');
  }

  swiftSources.sort((a, b) => toPosixRelative(rootDir, a).localeCompare(toPosixRelative(rootDir, b)));
  excludedTargetSources.sort((a, b) =>
    toPosixRelative(rootDir, a).localeCompare(toPosixRelative(rootDir, b))
  );
  assetCatalogs.sort((a, b) => toPosixRelative(rootDir, a).localeCompare(toPosixRelative(rootDir, b)));
  assetImagesets.sort((a, b) => a.name.localeCompare(b.name));
  assetColorsets.sort((a, b) => a.name.localeCompare(b.name));
  jsonResources.sort((a, b) => a.relativePath.localeCompare(b.relativePath));

  const {
    appStructName,
    rootViewName,
    appDelegateName,
    entryFile,
    entryKind,
    appFramework,
    hasSwiftUIImport,
    hasUIKitImport,
  } = detectAppEntry(swiftSources);
  const { pipeline, reason: pipelineReason } = resolveOpenPeachPipeline(
    { appFramework, entryKind, hasSwiftUIImport, hasUIKitImport },
    options.env
  );
  const {
    swiftPackageDependencies,
    resolvedPins,
    packageResolvedPath,
    packageDiagnostics,
  } = scanSwiftPackageDependencies(rootDir, projectType, projectFile);

  const sourceSha256 = computeSourceSha256(
    rootDir,
    projectType,
    projectFile,
    swiftSources,
    jsonResources,
    assetImagesets,
    assetColorsets,
    packageResolvedPath
  );

  return {
    projectType,
    rootDir,
    projectFile,
    appStructName,
    rootViewName,
    appDelegateName,
    entryFile,
    appFramework,
    entryKind,
    pipeline,
    pipelineReason,
    swiftSources,
    primaryTargetName,
    excludedTargetNames,
    excludedTargetSources,
    assetCatalogs,
    assetImagesets,
    assetColorsets,
    jsonResources,
    swiftPackageDependencies,
    resolvedPins,
    packageResolvedPath,
    packageDiagnostics,
    sourceSha256,
  };
}
