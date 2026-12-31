/**
 * Universal SwiftUI Project Scanner
 *
 * Discovers Swift app sources, `@main` `App` entry point & root view,
 * `Assets.xcassets` imagesets (with `@3x` -> `@2x` -> `@1x` resolution),
 * JSON bundle resources and imported C modules across Xcode (`.xcodeproj`), XcodeGen
 * (`project.yml`) and SwiftPM (`Package.swift`) repositories. It changes nothing in the project itself;
 * only when something `project.yml` lists is missing does it run the commands `project.yml` declares to make it.
 */

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  catalogImageFiles,
  parseCatalogAppearances,
  parseColorset,
  readCatalogProvidesNamespace,
  svgProblem,
  type CatalogVariant,
  type ScannedAssetColorset,
} from './xcassets-codegen.ts';
export type { ScannedAssetColorset };
import {
  classifyNonAppMainEntryFile,
  parsePbxprojTargets,
  expandBuildSetting,
  parseXcodeGenPackages,
  parseXcodeGenTargets,
  type ParsedXcodeTarget,
  type ParsedXcodeTargetsResult,
  type XcodeBuildSettings,
} from './xcode-targets.ts';
import { makeInfoPlist } from './info-plist.ts';
import type { DiscoveredLocalSwiftPackageTarget } from './swiftwasm-builder.ts';
import { cModuleFiles, discoverCModules, type ScannedCModules } from './c-module-discovery.ts';
import {
  discoverRustFfiCrates,
  discoverXcodeSchemes,
  parseCartfileResolved,
  parseXcconfig,
  parseXcworkspace,
  resolveXcodeBuildSettings,
  type CartfileResolvedEntry,
  type DiscoveredRustFfiCrate,
  type ParsedXcodeScheme,
} from './xcode-workspace.ts';
import {
  resolveCocoaPodsProject,
  type ResolvedCocoaPodsProject,
} from './cocoapods-resolver.ts';
import {
  compileInterfaceBuilderFile,
  InterfaceBuilderCompileError,
} from './ib-compiler.ts';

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
  /** Optional Xcode scheme name to resolve target, configuration, launch args & env vars. */
  scheme?: string;
  /** Optional explicit Xcode target name override. */
  target?: string;
  /** Optional Xcode build configuration override (e.g. `Debug`, `Release`). */
  configuration?: string;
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

export interface ScannedAssetVariant extends CatalogVariant {
  filename: string;
  path: string;
  scale: string | null;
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

/** A JSON file of the project, or any file its app target lists as a resource. */
export interface ScannedJsonResource {
  /** Base filename (e.g., `"landmarkData.json"`). */
  name: string;
  /** Absolute path to the resource file. */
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
  source: 'Package.swift' | 'project.pbxproj' | 'project.yml' | 'Package.resolved';
  /** Version/branch/revision requirement declared in the manifest. */
  requirement: SwiftPackageRequirement;
  /** Target product names referencing this package (e.g. `["OrderedCollections"]`). */
  products: string[];
  /** Matching pinned resolution from `Package.resolved` (v1/v2/v3), when present. */
  resolvedPin?: SwiftPackageResolvedPin;
  /** Traits the project asks for, instead of the package's default ones. */
  traits?: string[];
  /** True when the dependency is a binary target (`.binaryTarget` / `.xcframework`). */
  isBinaryTarget?: boolean;
}

export type SwiftPackageDiagnosticCode =
  | 'MALFORMED_PACKAGE_RESOLVED'
  | 'MALFORMED_PACKAGE_SWIFT'
  | 'MALFORMED_PBXPROJ'
  | 'UNSUPPORTED_BINARY_TARGET'
  | 'PACKAGE_INTERFACE_ONLY'
  | 'APPLE_ONLY_PACKAGE_SKIPPED'
  | 'APPLE_ONLY_PACKAGE_SHIMMED'
  | 'LOCAL_PACKAGE_OUTSIDE_ROOT'
  | 'UNRESOLVED_PRODUCT_DEPENDENCY'
  | 'MISSING_PROJECT_FILE'
  | 'MISSING_RUST_CARGO_LOCK'
  | 'COCOAPODS_WARNING'
  | 'INTERFACE_BUILDER_ERROR';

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
  /** Info.plist of the app target, as an XML property list with its build settings filled in. */
  infoPlist?: string;
  /** Default iPhone orientation inferred from Info.plist / `INFOPLIST_KEY_UISupportedInterfaceOrientations`. */
  defaultOrientation?: 'portrait' | 'landscape';
  /** External SwiftPM dependencies parsed read-only from `Package.swift`, `Package.resolved`, and `.xcodeproj/project.pbxproj`. */
  swiftPackageDependencies: ScannedSwiftPackageDependency[];
  /** Pinned resolutions parsed read-only from `Package.resolved` (v1/v2/v3). */
  resolvedPins: SwiftPackageResolvedPin[];
  /** Path to `Package.resolved` if found (strictly read-only). */
  packageResolvedPath: string | null;
  /** Structured non-fatal diagnostics encountered while scanning SwiftPM/Xcode manifests. */
  packageDiagnostics: SwiftPackageDiagnostic[];
  /** Targets of Swift packages that are compiled with the app, set while the build prepares them. */
  packageTargets?: DiscoveredLocalSwiftPackageTarget[];
  /** `SWIFT_VERSION` of the primary Xcode/XcodeGen target. */
  swiftVersion?: string;
  /** `SWIFT_ACTIVE_COMPILATION_CONDITIONS` of the Debug configuration, which Xcode runs an app in. */
  compilationConditions?: string[];
  /** False when the target turns `ASSETCATALOG_COMPILER_GENERATE_ASSET_SYMBOLS` off. */
  declaresAssetSymbols?: boolean;
  /** C modules the primary Xcode/XcodeGen target imports through its header search paths. */
  cModules: ScannedCModules | null;
  /** Resolved `.xcworkspace` path when opened via or containing a workspace. */
  workspaceFile?: string | null;
  /** Resolved Xcode scheme name (`.xcscheme`), when selected or auto-discovered. */
  schemeName?: string | null;
  /** Resolved Xcode build configuration name (e.g. `Debug`, `Release`), when explicitly selected. */
  buildConfiguration?: string | null;
  /** Enabled launch CLI arguments parsed from the selected `.xcscheme`. */
  schemeLaunchArguments?: string[];
  /** Enabled launch environment variables parsed from the selected `.xcscheme`. */
  schemeEnvironmentVariables?: Record<string, string>;
  /** Resolved Objective-C/C bridging header path (`SWIFT_OBJC_BRIDGING_HEADER`), when present. */
  bridgingHeaderPath?: string | null;
  /** Header search directories from the primary target (`SWIFT_INCLUDE_PATHS` + `HEADER_SEARCH_PATHS`). */
  headerSearchPaths?: string[];
  /** Discovered Rust FFI `staticlib` crates referenced via `-l<crate>` in `OTHER_LDFLAGS`. */
  rustFfiCrates?: DiscoveredRustFfiCrate[];
  /** Pinned Carthage entries parsed from `Cartfile.resolved`, when present. */
  carthageEntries?: CartfileResolvedEntry[];
  /** Resolved CocoaPods project metadata (`Podfile` / `Podfile.lock` / pods), when present. */
  cocoapods?: ResolvedCocoaPodsProject;
  /** Discovered Interface Builder `.storyboard` and `.xib` files in the project. */
  interfaceBuilderFiles?: string[];
  /** Compiled Interface Builder Swift builder sources generated from `.storyboard` / `.xib` files. */
  compiledInterfaceBuilder?: Array<{
    filePath: string;
    swiftSource: string;
    kind: 'storyboard' | 'xib';
    launchScreen: boolean;
  }>;
  /** Discovered `.xcconfig` files honored during build setting resolution. */
  xcconfigFiles?: string[];
  /** Pre-package raw source SHA-256 preserved across `withSwiftPackages` mutation. */
  rawSourceSha256?: string;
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
  if (source.indexOf('//') === -1 && source.indexOf('/*') === -1) {
    return source;
  }

  const parts: string[] = [];
  let sliceStart = 0;
  let i = 0;
  const n = source.length;
  let inString = false;
  let blockDepth = 0;

  while (i < n) {
    const ch = source.charCodeAt(i);
    const next = i + 1 < n ? source.charCodeAt(i + 1) : 0;

    if (blockDepth > 0) {
      if (ch === 47 /* / */ && next === 42 /* * */) {
        blockDepth += 1;
        i += 2;
      } else if (ch === 42 /* * */ && next === 47 /* / */) {
        blockDepth -= 1;
        i += 2;
        if (blockDepth === 0) {
          sliceStart = i;
        }
      } else {
        if (ch === 10 /* \n */) parts.push('\n');
        i += 1;
      }
      continue;
    }

    if (inString) {
      if (ch === 92 /* \ */ && i + 1 < n) {
        i += 2;
        continue;
      }
      if (ch === 34 /* " */) {
        inString = false;
      }
      i += 1;
      continue;
    }

    if (ch === 34 /* " */) {
      inString = true;
      i += 1;
      continue;
    }

    if (ch === 47 /* / */ && next === 47 /* / */) {
      if (i > sliceStart) parts.push(source.slice(sliceStart, i));
      const nl = source.indexOf('\n', i + 2);
      if (nl === -1) {
        sliceStart = n;
        break;
      }
      i = nl;
      sliceStart = nl;
      continue;
    }

    if (ch === 47 /* / */ && next === 42 /* * */) {
      if (i > sliceStart) parts.push(source.slice(sliceStart, i));
      blockDepth = 1;
      i += 2;
      continue;
    }

    i += 1;
  }

  if (blockDepth === 0 && sliceStart < n) {
    parts.push(source.slice(sliceStart, n));
  }

  return parts.join('');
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

function isPreviewOnlySwiftFile(stripped: string): boolean {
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

function detectAppEntry(
  swiftSources: string[],
  strippedByPath?: ReadonlyMap<string, string>
): {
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
    const stripped = strippedByPath?.get(filePath) ?? stripSwiftComments(fs.readFileSync(filePath, 'utf8'));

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
        images?: Array<{
          filename?: string;
          scale?: string;
          idiom?: string;
          appearances?: Array<{ appearance?: string; value?: string }>;
        }>;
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
          ...parseCatalogAppearances(entry),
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
        appearance: 'any',
        highContrast: false,
      });
    }
  }

  if (variants.length === 0) return null;

  const ranked = [...variants].sort(
    (a, b) => scaleScore(b.scale) - scaleScore(a.scale) || a.filename.localeCompare(b.filename)
  );
  const files = catalogImageFiles([{ name, resolvedPath: ranked[0]!.path, scale: ranked[0]!.scale, variants: ranked }]);
  for (const file of new Set(files.map((served) => served.path))) {
    const problem = /\.svg$/i.test(file) ? svgProblem(fs.readFileSync(file, 'utf8')) : null;
    if (problem) console.warn(`[openpeach] image "${name}" stays blank, because "${file}" is not a valid SVG: ${problem}`);
  }
  // A set for another device only, or for high contrast only, is in the scan but never served.
  const best = ranked.find((variant) => variant.path === files[0]?.path) ?? ranked[0]!;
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
  if (
    !content.includes('XCRemoteSwiftPackageReference') &&
    !content.includes('XCLocalSwiftPackageReference') &&
    !content.includes('XCSwiftPackageProductDependency') &&
    !/\.xcframework/i.test(content)
  ) {
    return { dependencies, diagnostics };
  }

  const remoteByObjectId = new Map<string, ScannedSwiftPackageDependency>();
  const byIdentity = new Map<string, ScannedSwiftPackageDependency>();

  // Scope to top-level `objects = { ... }` when present so we don't scan the outer wrapper.
  let searchRegion = content;
  const objectsMatch = /(?:^|\n)[ \t]*objects[ \t]*=[ \t]*\{/.exec(content);
  if (objectsMatch) {
    const objectsOpen = objectsMatch.index + objectsMatch[0].length - 1;
    const objectsClose = findMatchingDelimiter(content, objectsOpen, '{', '}');
    if (objectsClose >= 0) {
      searchRegion = content.slice(objectsOpen + 1, objectsClose);
    }
  }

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
  while ((match = entryHeaderRe.exec(searchRegion)) !== null) {
    const id = match[1]!;
    const openBrace = match.index + match[0].length - 1;
    const closeBrace = findMatchingDelimiter(searchRegion, openBrace, '{', '}');
    if (closeBrace < 0) continue;
    entryHeaderRe.lastIndex = closeBrace + 1;
    const body = searchRegion.slice(openBrace + 1, closeBrace);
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
/** The packages of an XcodeGen `project.yml` that its app target links. */
export function parseXcodeGenSwiftPackages(projectYaml: string, rootDir: string): ScannedSwiftPackageDependency[] {
  const linked = parseXcodeGenTargets(projectYaml, rootDir).primaryAppTarget?.packageProducts ?? [];
  return parseXcodeGenPackages(projectYaml).flatMap(({ name, url, path: folder, traits, fields }) => {
    const products = linked.filter((dependency) => dependency.package === name).map(({ product }) => product);
    const location = url ?? folder;
    if (products.length === 0 || location === undefined) return [];
    return [
      {
        identity: deriveSwiftPackageIdentity(location),
        url: location,
        name,
        source: 'project.yml' as const,
        requirement: url === undefined ? { kind: 'localPath' as const, path: folder } : xcodeGenRequirement(fields),
        products,
        ...(traits ? { traits } : {}),
      },
    ];
  });
}

function xcodeGenRequirement(fields: Record<string, string>): SwiftPackageRequirement {
  const { exactVersion, version, from, majorVersion, minorVersion, minVersion, maxVersion, branch, revision } = fields;
  const exact = exactVersion ?? version;
  if (exact) return { kind: 'exactVersion', version: exact };
  if (minorVersion) return { kind: 'upToNextMinorVersion', minimumVersion: minorVersion };
  if (minVersion && maxVersion) return { kind: 'versionRange', minimumVersion: minVersion, maximumVersion: maxVersion };
  if (branch) return { kind: 'branch', branch };
  if (revision) return { kind: 'revision', revision };
  return { kind: 'upToNextMajorVersion', minimumVersion: from ?? majorVersion };
}

export function scanSwiftPackageDependencies(
  rootDir: string,
  projectType: SwiftProjectType,
  projectFile: string | null,
  preloadedPbxprojContent?: string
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

  const xcodeGenPath = path.join(rootDir, 'project.yml');
  if (projectType === 'swift-directory' && fs.existsSync(xcodeGenPath)) {
    parseXcodeGenSwiftPackages(fs.readFileSync(xcodeGenPath, 'utf8'), rootDir).forEach(mergeDep);
  }

  // 1. Parse .xcodeproj/project.pbxproj if present
  if (projectType === 'xcodeproj' && projectFile) {
    const pbxprojPath = path.join(projectFile, 'project.pbxproj');
    if (preloadedPbxprojContent !== undefined || (fs.existsSync(pbxprojPath) && fs.statSync(pbxprojPath).isFile())) {
      try {
        const content = preloadedPbxprojContent ?? fs.readFileSync(pbxprojPath, 'utf8');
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

interface CachedAssetDigest {
  ino: bigint;
  size: bigint;
  mtimeNs: bigint;
  ctimeNs: bigint;
  sha256: string;
}

const MAX_ASSET_DIGEST_CACHE_ENTRIES = 4096;
const assetDigestCache = new Map<string, CachedAssetDigest>();

const MAX_PROJECT_SHA256_CACHE_ENTRIES = 64;
const projectSourceSha256Cache = new Map<string, string>();

function setBoundedCacheEntry<K, V>(cache: Map<K, V>, key: K, value: V, maxEntries: number): void {
  if (cache.has(key)) {
    cache.delete(key);
  } else if (cache.size >= maxEntries) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey !== undefined) cache.delete(oldestKey);
  }
  cache.set(key, value);
}

function computeSourceSha256(
  rootDir: string,
  projectType: SwiftProjectType,
  projectFile: string | null,
  swiftSources: string[],
  jsonResources: ScannedJsonResource[],
  assetImagesets: ScannedAssetImageset[],
  assetColorsets: ScannedAssetColorset[],
  packageResolvedPath: string | null,
  cModules: ScannedCModules | null,
  declaresAssetSymbols: boolean,
  compilationConditions: string[],
  swiftBuffersByPath?: ReadonlyMap<string, Buffer>,
  pbxprojBuffer?: Buffer
): string {
  const updateBeforeAssets = (targets: Array<ReturnType<typeof createHash>>): void => {
    const feed = (chunk: string | Buffer): void => {
      for (const h of targets) h.update(chunk);
    };

    feed(`projectType:${projectType}\n`);
    if (!declaresAssetSymbols) feed('assetSymbols:off\n');
    if (compilationConditions.length > 0) feed(`conditions:${compilationConditions.join(' ')}\n`);
    if (projectFile) {
      feed(`projectFile:${toPosixRelative(rootDir, projectFile)}\n`);
      if (projectType === 'xcodeproj') {
        const pbxprojPath = path.join(projectFile, 'project.pbxproj');
        if (pbxprojBuffer !== undefined) {
          feed(`pbxproj:${toPosixRelative(rootDir, pbxprojPath)}\n`);
          feed(pbxprojBuffer);
          feed('\n');
        } else if (fs.existsSync(pbxprojPath) && fs.statSync(pbxprojPath).isFile()) {
          feed(`pbxproj:${toPosixRelative(rootDir, pbxprojPath)}\n`);
          feed(fs.readFileSync(pbxprojPath));
          feed('\n');
        }
      } else if (fs.existsSync(projectFile) && fs.statSync(projectFile).isFile()) {
        feed(`manifest:${toPosixRelative(rootDir, projectFile)}\n`);
        feed(fs.readFileSync(projectFile));
        feed('\n');
      }
    }

    if (packageResolvedPath && fs.existsSync(packageResolvedPath)) {
      feed(`packageResolved:${toPosixRelative(rootDir, packageResolvedPath)}\n`);
      feed(fs.readFileSync(packageResolvedPath));
      feed('\n');
    }

    for (const src of swiftSources) {
      feed(`swift:${toPosixRelative(rootDir, src)}\n`);
      feed(swiftBuffersByPath?.get(src) ?? fs.readFileSync(src));
      feed('\n');
    }

    for (const res of jsonResources) {
      feed(`json:${res.relativePath}\n`);
      feed(fs.readFileSync(res.path));
      feed('\n');
    }
  };

  const updateAfterAssets = (targets: Array<ReturnType<typeof createHash>>): void => {
    const feed = (chunk: string | Buffer): void => {
      for (const h of targets) h.update(chunk);
    };

    for (const color of assetColorsets) {
      feed(`colorset:${color.name}:${color.relativePath}\n`);
      const contentsPath = path.join(color.colorsetDir, 'Contents.json');
      if (fs.existsSync(contentsPath) && fs.statSync(contentsPath).isFile()) {
        feed(fs.readFileSync(contentsPath));
      }
      feed('\n');
    }

    for (const file of cModules ? cModuleFiles(cModules) : []) {
      feed(`cModule:${toPosixRelative(rootDir, file)}\n`);
      feed(fs.readFileSync(file));
      feed('\n');
    }
  };

  if (assetImagesets.length === 0) {
    const exactHash = createHash('sha256');
    updateBeforeAssets([exactHash]);
    updateAfterAssets([exactHash]);
    return exactHash.digest('hex');
  }

  // Stat each binary asset once and check the bounded (absPath -> ino, size, mtimeNs, ctimeNs, sha256) cache.
  let allAssetsCached = true;
  const assetEntries: Array<{
    asset: ScannedAssetImageset;
    stat: fs.BigIntStats;
    cachedSha256: string | null;
  }> = new Array(assetImagesets.length);

  for (let i = 0; i < assetImagesets.length; i += 1) {
    const asset = assetImagesets[i]!;
    const st = fs.statSync(asset.resolvedPath, { bigint: true });
    const cached = assetDigestCache.get(asset.resolvedPath);
    if (
      cached &&
      cached.ino === st.ino &&
      cached.size === st.size &&
      cached.mtimeNs === st.mtimeNs &&
      cached.ctimeNs === st.ctimeNs
    ) {
      assetEntries[i] = { asset, stat: st, cachedSha256: cached.sha256 };
    } else {
      allAssetsCached = false;
      assetEntries[i] = { asset, stat: st, cachedSha256: null };
    }
  }

  // Fast path: every binary asset stat matches its cached cryptographic SHA-256 digest.
  // Compute a collision-resistant project fingerprint without reading any binary PNGs/JPEGs;
  // on a memo hit we return the exact bit-for-bit identical sourceSha256 immediately.
  if (allAssetsCached) {
    const fingerprintHash = createHash('sha256');
    updateBeforeAssets([fingerprintHash]);
    for (const entry of assetEntries) {
      fingerprintHash.update(
        `asset:${entry.asset.name}:${entry.asset.relativePath}:${entry.cachedSha256!}\n`
      );
    }
    updateAfterAssets([fingerprintHash]);
    const fingerprint = fingerprintHash.digest('hex');
    const cachedProjectDigest = projectSourceSha256Cache.get(fingerprint);
    if (cachedProjectDigest !== undefined) {
      return cachedProjectDigest;
    }

    // Non-asset inputs changed while binary assets stayed unchanged: compute exact SHA-256 once.
    const exactHash = createHash('sha256');
    updateBeforeAssets([exactHash]);
    for (const entry of assetEntries) {
      exactHash.update(`asset:${entry.asset.name}:${entry.asset.relativePath}\n`);
      exactHash.update(fs.readFileSync(entry.asset.resolvedPath));
      exactHash.update('\n');
    }
    updateAfterAssets([exactHash]);
    const exactDigest = exactHash.digest('hex');
    setBoundedCacheEntry(
      projectSourceSha256Cache,
      fingerprint,
      exactDigest,
      MAX_PROJECT_SHA256_CACHE_ENTRIES
    );
    return exactDigest;
  }

  // Cold scan or modified binary asset: read each binary asset once, compute exact SHA-256
  // and populate both the per-asset digest cache and the project sourceSha256 memo cache.
  const exactHash = createHash('sha256');
  const fingerprintHash = createHash('sha256');
  updateBeforeAssets([exactHash, fingerprintHash]);

  for (const entry of assetEntries) {
    const { asset, stat } = entry;
    const buf = fs.readFileSync(asset.resolvedPath);
    exactHash.update(`asset:${asset.name}:${asset.relativePath}\n`);
    exactHash.update(buf);
    exactHash.update('\n');

    let assetSha256 = entry.cachedSha256;
    if (assetSha256 === null) {
      assetSha256 = createHash('sha256').update(buf).digest('hex');
      setBoundedCacheEntry(
        assetDigestCache,
        asset.resolvedPath,
        {
          ino: stat.ino,
          size: stat.size,
          mtimeNs: stat.mtimeNs,
          ctimeNs: stat.ctimeNs,
          sha256: assetSha256,
        },
        MAX_ASSET_DIGEST_CACHE_ENTRIES
      );
    }
    fingerprintHash.update(`asset:${asset.name}:${asset.relativePath}:${assetSha256}\n`);
  }

  updateAfterAssets([exactHash, fingerprintHash]);
  const exactDigest = exactHash.digest('hex');
  const fingerprint = fingerprintHash.digest('hex');
  setBoundedCacheEntry(
    projectSourceSha256Cache,
    fingerprint,
    exactDigest,
    MAX_PROJECT_SHA256_CACHE_ENTRIES
  );
  return exactDigest;
}

/** Commands already run in this process, so a project that still lacks a file doesn't run them on every scan. */
const ranPrebuildCommands = new Set<string>();

/**
 * What the app target lists in `project.yml` and isn't there, after the project's own commands had a chance to
 * make it. XcodeGen itself refuses to generate a project that lacks a listed path.
 */
function makeMissingSources(target: ParsedXcodeTarget, rootDir: string): SwiftPackageDiagnostic[] {
  const missing = () =>
    (target.listedSources ?? []).filter((source) => !source.isOptional && !fs.existsSync(source.path));
  const failures: string[] = [];
  for (const { shell, script } of missing().length > 0 ? (target.prebuildCommands ?? []) : []) {
    const key = `${rootDir}\0${script}`;
    if (ranPrebuildCommands.has(key)) continue;
    ranPrebuildCommands.add(key);
    // Xcode's names for the folder and the target, which build scripts start from.
    const env = { ...process.env, SRCROOT: rootDir, PROJECT_DIR: rootDir, TARGET_NAME: target.name };
    const [program = '/bin/sh', ...words] = shell.split(' ');
    const { status, stderr, error } = spawnSync(program, [...words, '-c', script], { cwd: rootDir, env, encoding: 'utf8' });
    if (status !== 0) failures.push(error?.message ?? stderr.trim().split('\n').at(-1) ?? '');
  }
  return missing().map(({ name, path: file }) => {
    const why =
      failures.length > 0
        ? `the command project.yml declares to make it failed: ${failures.join('; ')}`
        : (target.prebuildCommands ?? []).length > 0
          ? "the commands project.yml declares didn't make it"
          : 'project.yml declares no command that makes it, so run the step of the project that does';
    return {
      code: 'MISSING_PROJECT_FILE' as const,
      severity: 'warning' as const,
      message: `${name} is listed in project.yml but missing, and the app runs without it. Looked for ${file}; ${why}`,
      sourceFile: path.join(rootDir, 'project.yml'),
    };
  });
}

function resolveContainerProjectFromScheme(
  scheme: ParsedXcodeScheme,
  candidates: readonly string[]
): string | null {
  const container = scheme.runnableReference?.referencedContainer ?? null;
  if (!container) return null;
  const rel = container.replace(/^container:/, '').replace(/\\/g, '/');
  if (scheme.filePath) {
    const schemeBaseDir = path.dirname(path.dirname(path.dirname(path.dirname(scheme.filePath))));
    const direct = path.resolve(schemeBaseDir, rel);
    if (fs.existsSync(direct) && direct.endsWith('.xcodeproj')) return direct;
  }
  const wantedBase = path.basename(rel);
  return candidates.find((p) => path.basename(p) === wantedBase) ?? null;
}

/**
 * Scans an Xcode (`.xcodeproj` / `.xcworkspace`) or SwiftPM (`Package.swift`) SwiftUI project
 * directory and returns a deterministic `ScannedSwiftUIProject` manifest.
 *
 * Throws `SwiftProjectNotFoundError` if `projectDir` does not exist, is not
 * a directory, or contains no app `.swift` source files.
 */
export function scanSwiftUIProject(
  projectDir: string,
  options: ScanSwiftProjectOptions = {}
): ScannedSwiftUIProject {
  const resolvedInput = path.resolve(projectDir);
  if (!fs.existsSync(resolvedInput) || !fs.statSync(resolvedInput).isDirectory()) {
    throw new SwiftProjectNotFoundError(resolvedInput, 'directory does not exist');
  }

  let explicitWorkspace: string | null = null;
  let explicitXcodeproj: string | null = null;
  let rootDir = resolvedInput;
  if (resolvedInput.endsWith('.xcworkspace')) {
    explicitWorkspace = resolvedInput;
    rootDir = path.dirname(resolvedInput);
  } else if (resolvedInput.endsWith('.xcodeproj')) {
    explicitXcodeproj = resolvedInput;
    rootDir = path.dirname(resolvedInput);
  }

  let workspaceFile: string | null = explicitWorkspace;
  if (!workspaceFile && !explicitXcodeproj) {
    const topWs = fs
      .readdirSync(rootDir, { withFileTypes: true })
      .sort((a, b) => a.name.localeCompare(b.name))
      .find((e) => e.isDirectory() && e.name.endsWith('.xcworkspace'));
    if (topWs) {
      workspaceFile = path.join(rootDir, topWs.name);
    }
  }

  const workspaceProjects: string[] = [];
  if (workspaceFile && fs.existsSync(path.join(workspaceFile, 'contents.xcworkspacedata'))) {
    try {
      const parsedWs = parseXcworkspace(workspaceFile);
      for (const proj of parsedWs.projects) {
        if (fs.existsSync(proj)) workspaceProjects.push(proj);
      }
    } catch {
      // Fall back to regular project detection if workspace XML is malformed
    }
  }

  let { projectType, projectFile } = explicitXcodeproj
    ? { projectType: 'xcodeproj' as SwiftProjectType, projectFile: explicitXcodeproj }
    : detectProjectType(rootDir);

  if (!projectFile && workspaceProjects.length > 0) {
    projectType = 'xcodeproj';
    projectFile = workspaceProjects[0]!;
  }

  const schemeContainers: string[] = [];
  if (workspaceFile) schemeContainers.push(workspaceFile);
  for (const proj of workspaceProjects) {
    if (!schemeContainers.includes(proj)) schemeContainers.push(proj);
  }
  if (projectFile && projectType === 'xcodeproj' && !schemeContainers.includes(projectFile)) {
    schemeContainers.push(projectFile);
  }

  let selectedScheme: ParsedXcodeScheme | null = null;
  if (schemeContainers.length > 0 && (options.scheme || workspaceFile)) {
    const discoveredSchemes = discoverXcodeSchemes(schemeContainers);
    if (options.scheme) {
      selectedScheme =
        discoveredSchemes.find((s) => s.name === options.scheme) ??
        discoveredSchemes.find((s) => s.name.toLowerCase() === options.scheme!.toLowerCase()) ??
        null;
      if (!selectedScheme) {
        const available = discoveredSchemes.map((s) => s.name).join(', ') || 'none';
        throw new SwiftProjectNotFoundError(
          resolvedInput,
          `scheme "${options.scheme}" not found (available schemes: ${available})`
        );
      }
    } else if (workspaceFile && discoveredSchemes.length > 0) {
      selectedScheme =
        discoveredSchemes.find((s) => s.runnableReference !== null) ??
        discoveredSchemes[0] ??
        null;
    }
  }

  if (selectedScheme) {
    const schemeProject = resolveContainerProjectFromScheme(selectedScheme, [
      ...workspaceProjects,
      ...(projectFile && projectType === 'xcodeproj' ? [projectFile] : []),
    ]);
    if (schemeProject) {
      projectType = 'xcodeproj';
      projectFile = schemeProject;
    }
  }

  const effectiveTargetName =
    options.target?.trim() ||
    selectedScheme?.runnableTarget ||
    selectedScheme?.runnableReference?.blueprintName ||
    undefined;
  const effectiveConfiguration =
    options.configuration?.trim() ||
    selectedScheme?.buildConfiguration ||
    undefined;

  let primaryTargetName: string | null = null;
  let excludedTargetNames: string[] = [];
  let pbxExcludedSourcePaths = new Set<string>();
  let pbxPrimarySourcePaths = new Set<string>();
  let primaryBuildSettings: XcodeBuildSettings = {};
  let primaryLinkedFiles: string[] = [];
  let primaryTarget = null as ParsedXcodeTarget | null;

  const usePrimaryTarget = (parsedTargets: ParsedXcodeTargetsResult): void => {
    if (!parsedTargets.primaryAppTarget) return;
    primaryTarget = parsedTargets.primaryAppTarget;
    primaryTargetName = parsedTargets.primaryAppTarget.name;
    excludedTargetNames = parsedTargets.excludedTargets
      .map((t) => t.name)
      .sort((a, b) => a.localeCompare(b));
    pbxExcludedSourcePaths = parsedTargets.excludedSourcePaths;
    pbxPrimarySourcePaths = parsedTargets.primarySourcePaths;
    primaryBuildSettings = parsedTargets.primaryAppTarget.buildSettings;
    primaryLinkedFiles = parsedTargets.primaryAppTarget.linkedFiles;
  };

  const xcodeprojDir =
    projectType === 'xcodeproj' && projectFile ? path.dirname(projectFile) : rootDir;

  let pbxprojBuffer: Buffer | undefined;
  let pbxprojText: string | undefined;
  if (projectType === 'xcodeproj' && projectFile) {
    const pbxprojPath = path.join(projectFile, 'project.pbxproj');
    if (fs.existsSync(pbxprojPath) && fs.statSync(pbxprojPath).isFile()) {
      try {
        pbxprojBuffer = fs.readFileSync(pbxprojPath);
        pbxprojText = pbxprojBuffer.toString('utf8');
        usePrimaryTarget(
          parsePbxprojTargets(pbxprojText, xcodeprojDir, {
            configuration: effectiveConfiguration,
            target: effectiveTargetName,
          })
        );
      } catch {
        // Malformed pbxproj diagnostics are already reported by scanSwiftPackageDependencies
      }
    }
  }
  const xcodeGenPath = path.join(rootDir, 'project.yml');
  if (projectType === 'swift-directory' && fs.existsSync(xcodeGenPath)) {
    try {
      usePrimaryTarget(parseXcodeGenTargets(fs.readFileSync(xcodeGenPath, 'utf8'), rootDir));
    } catch (error) {
      throw new Error(`Couldn't read ${xcodeGenPath}`, { cause: error });
    }
  }

  const swiftSources: string[] = [];
  const swiftBuffersByPath = new Map<string, Buffer>();
  const swiftStrippedByPath = new Map<string, string>();
  const excludedTargetSources: string[] = [];
  const assetCatalogs: string[] = [];
  const assetImagesets: ScannedAssetImageset[] = [];
  const assetColorsets: ScannedAssetColorset[] = [];
  const jsonResources: ScannedJsonResource[] = [];
  const interfaceBuilderFiles: string[] = [];
  const discoveredXcconfigFiles: string[] = [];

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
        const rawBuffer = fs.readFileSync(fullPath);
        const content = rawBuffer.toString('utf8');
        const stripped = stripSwiftComments(content);
        if (isPreviewOnlySwiftFile(stripped)) continue;
        if (classifyNonAppMainEntryFile(stripped).isNonAppMain) {
          excludedTargetSources.push(fullPath);
          continue;
        }
        swiftSources.push(fullPath);
        swiftBuffersByPath.set(fullPath, rawBuffer);
        swiftStrippedByPath.set(fullPath, stripped);
      } else if (entry.name.endsWith('.json') && entry.name !== 'Contents.json') {
        jsonResources.push({
          name: entry.name,
          path: fullPath,
          relativePath: toPosixRelative(rootDir, fullPath),
        });
      } else if (entry.name.endsWith('.storyboard') || entry.name.endsWith('.xib')) {
        const resolvedIb = path.resolve(fullPath);
        if (!pbxExcludedSourcePaths.has(resolvedIb)) {
          interfaceBuilderFiles.push(fullPath);
        }
      } else if (entry.name.endsWith('.xcconfig')) {
        discoveredXcconfigFiles.push(fullPath);
      }
    }
  }

  const missingFiles = primaryTarget ? makeMissingSources(primaryTarget, rootDir) : [];
  walk(rootDir);

  // A target can also list what lies outside the project's folder, such as something another tool generates.
  for (const { path: listed, isResource } of primaryTarget?.listedSources ?? []) {
    if (!isResource || !fs.existsSync(listed)) continue;
    if (listed.endsWith('.xcassets')) {
      if (assetCatalogs.includes(listed)) continue;
      assetCatalogs.push(listed);
      scanAssetCatalog(listed, rootDir, assetImagesets, assetColorsets);
    } else if (
      fs.statSync(listed).isFile() &&
      !/\.(?:ttf|otf|ttc)$/i.test(listed) &&
      !jsonResources.some((known) => known.path === listed)
    ) {
      jsonResources.push({ name: path.basename(listed), path: listed, relativePath: toPosixRelative(rootDir, listed) });
    }
  }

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
  } = detectAppEntry(swiftSources, swiftStrippedByPath);
  const { pipeline, reason: pipelineReason } = resolveOpenPeachPipeline(
    { appFramework, entryKind, hasSwiftUIImport, hasUIKitImport },
    options.env
  );
  const {
    swiftPackageDependencies,
    resolvedPins,
    packageResolvedPath,
    packageDiagnostics,
  } = scanSwiftPackageDependencies(rootDir, projectType, projectFile, pbxprojText);

  const cModules = discoverCModules(primaryBuildSettings, rootDir, swiftSources, options.env, primaryLinkedFiles);
  const effectiveEnv = options.env ?? process.env;

  // Honor `.xcconfig` files discovered in project or CocoaPods Target Support Files via `xcode-workspace.ts`.
  const xcconfigCandidates = new Set<string>(discoveredXcconfigFiles);
  const podsSupportDir = path.join(rootDir, 'Pods', 'Target Support Files');
  if (fs.existsSync(podsSupportDir) && fs.statSync(podsSupportDir).isDirectory()) {
    const configLower = (effectiveConfiguration ?? 'debug').toLowerCase();
    for (const ent of fs.readdirSync(podsSupportDir, { withFileTypes: true })) {
      if (!ent.isDirectory()) continue;
      const subDir = path.join(podsSupportDir, ent.name);
      for (const f of fs.readdirSync(subDir)) {
        if (f.endsWith('.xcconfig') && (f.toLowerCase().includes(configLower) || !effectiveConfiguration)) {
          xcconfigCandidates.add(path.join(subDir, f));
        }
      }
    }
  }
  const xcconfigFiles = Array.from(xcconfigCandidates).sort((a, b) =>
    toPosixRelative(rootDir, a).localeCompare(toPosixRelative(rootDir, b))
  );
  let xcconfigResolved: Record<string, string> = {};
  if (xcconfigFiles.length > 0) {
    try {
      const parsedConfigs = xcconfigFiles.map((cfgPath) =>
        parseXcconfig(cfgPath, {
          baseDir: path.dirname(cfgPath),
          searchDirs: [rootDir, xcodeprojDir, path.join(rootDir, 'Pods')],
        })
      );
      const basePbxFlat: Record<string, string> = {};
      for (const [k, vals] of Object.entries(primaryBuildSettings)) {
        if (vals && vals.length > 0) basePbxFlat[k] = vals.join(' ');
      }
      const resolved = resolveXcodeBuildSettings({
        parsedConfigs,
        projectDir: rootDir,
        searchDirs: [rootDir, xcodeprojDir, path.join(rootDir, 'Pods')],
        context: {
          config: effectiveConfiguration ?? 'Debug',
          sdk: 'iphonesimulator',
          arch: 'arm64',
        },
        baseSettings: {
          SRCROOT: xcodeprojDir,
          PROJECT_DIR: rootDir,
          PODS_ROOT: path.join(rootDir, 'Pods'),
          ...basePbxFlat,
        },
      });
      xcconfigResolved = resolved.settings;
      for (const key of [
        'SWIFT_VERSION',
        'SWIFT_ACTIVE_COMPILATION_CONDITIONS',
        'HEADER_SEARCH_PATHS',
        'SWIFT_INCLUDE_PATHS',
        'OTHER_LDFLAGS',
        'SWIFT_OBJC_BRIDGING_HEADER',
      ] as const) {
        if (!primaryBuildSettings[key] && xcconfigResolved[key]) {
          if (key === 'HEADER_SEARCH_PATHS' && resolved.headerSearchPaths.length > 0) {
            primaryBuildSettings[key] = [...resolved.headerSearchPaths];
          } else {
            primaryBuildSettings[key] = xcconfigResolved[key]!
              .split(/\s+/)
              .map((t) => t.replace(/^["']|["']$/g, ''))
              .filter(Boolean);
          }
        }
      }
    } catch {
      // Ignore malformed/partial xcconfig files without breaking project scans
    }
  }

  // Wire CocoaPods resolver when Podfile or Podfile.lock exists
  const hasCocoaPods =
    fs.existsSync(path.join(rootDir, 'Podfile')) || fs.existsSync(path.join(rootDir, 'Podfile.lock'));
  const cocoapods = hasCocoaPods ? resolveCocoaPodsProject(rootDir, { env: effectiveEnv }) : undefined;
  const cocoapodsDiagnostics: SwiftPackageDiagnostic[] = (cocoapods?.warnings ?? []).map((message) => ({
    code: 'COCOAPODS_WARNING' as const,
    severity: 'warning' as const,
    message,
    sourceFile: path.join(rootDir, 'Podfile'),
  }));

  // Wire Interface Builder compiler for discovered `.storyboard` / `.xib` files
  interfaceBuilderFiles.sort((a, b) =>
    toPosixRelative(rootDir, a).localeCompare(toPosixRelative(rootDir, b))
  );
  const compiledInterfaceBuilder: NonNullable<ScannedSwiftUIProject['compiledInterfaceBuilder']> = [];
  const ibDiagnostics: SwiftPackageDiagnostic[] = [];
  for (const ibFile of interfaceBuilderFiles) {
    try {
      const compiled = compileInterfaceBuilderFile(ibFile);
      compiledInterfaceBuilder.push({
        filePath: ibFile,
        swiftSource: compiled.swiftSource,
        kind: compiled.doc.kind,
        launchScreen: compiled.doc.launchScreen,
      });
    } catch (err) {
      if (err instanceof InterfaceBuilderCompileError) {
        ibDiagnostics.push({
          code: 'INTERFACE_BUILDER_ERROR',
          severity: 'warning',
          message: err.message,
          sourceFile: ibFile,
        });
      }
    }
  }

  const [swiftVersion] = expandBuildSetting(primaryBuildSettings, 'SWIFT_VERSION', rootDir, effectiveEnv);

  const [assetSymbols = 'YES'] = expandBuildSetting(
    primaryBuildSettings,
    'ASSETCATALOG_COMPILER_GENERATE_ASSET_SYMBOLS',
    rootDir,
    effectiveEnv
  );
  const declaresAssetSymbols = !/^(?:no|false|0)$/i.test(assetSymbols);

  const compilationConditions = expandBuildSetting(
    primaryBuildSettings,
    'SWIFT_ACTIVE_COMPILATION_CONDITIONS',
    rootDir,
    effectiveEnv
  );

  const [rawBridgingHeader] = expandBuildSetting(
    primaryBuildSettings,
    'SWIFT_OBJC_BRIDGING_HEADER',
    xcodeprojDir,
    effectiveEnv
  );
  const resolvedBridgingHeader = rawBridgingHeader
    ? path.isAbsolute(rawBridgingHeader)
      ? rawBridgingHeader
      : path.resolve(xcodeprojDir, rawBridgingHeader)
    : null;
  const bridgingHeaderPath =
    resolvedBridgingHeader && fs.existsSync(resolvedBridgingHeader) ? resolvedBridgingHeader : null;

  const headerSearchPaths = Array.from(
    new Set(
      [
        ...expandBuildSetting(primaryBuildSettings, 'SWIFT_INCLUDE_PATHS', xcodeprojDir, effectiveEnv),
        ...expandBuildSetting(primaryBuildSettings, 'HEADER_SEARCH_PATHS', xcodeprojDir, effectiveEnv),
        ...(cocoapods?.headerSearchPaths ?? []),
      ]
        .map((v) => path.resolve(xcodeprojDir, v.endsWith('/**') ? v.slice(0, -3) : v))
        .filter((d) => fs.existsSync(d) && fs.statSync(d).isDirectory())
    )
  );

  const otherLdFlags = expandBuildSetting(primaryBuildSettings, 'OTHER_LDFLAGS', xcodeprojDir, effectiveEnv);
  const librarySearchPaths = expandBuildSetting(
    primaryBuildSettings,
    'LIBRARY_SEARCH_PATHS',
    xcodeprojDir,
    effectiveEnv
  ).map((v) => (path.isAbsolute(v) ? v : path.resolve(xcodeprojDir, v)));
  const rustDiscovery =
    otherLdFlags.length > 0 || bridgingHeaderPath
      ? discoverRustFfiCrates({
          projectDir: rootDir,
          otherLdFlags,
          librarySearchPaths,
          bridgingHeader: bridgingHeaderPath ?? undefined,
        })
      : { crates: [], unmatchedLibraries: [], errors: [] };

  const rustDiagnostics: SwiftPackageDiagnostic[] = rustDiscovery.errors.map((message) => ({
    code: 'MISSING_RUST_CARGO_LOCK' as const,
    severity: 'error' as const,
    message,
  }));

  const carthageResult = fs.existsSync(path.join(rootDir, 'Cartfile.resolved'))
    ? parseCartfileResolved(rootDir)
    : null;

  const schemeLaunchArguments = selectedScheme?.enabledArguments;
  const schemeEnvironmentVariables = selectedScheme?.enabledEnvironment;

  const infoPlist = primaryTarget && makeInfoPlist(primaryTarget, rootDir, effectiveEnv);
  const defaultOrientation: 'portrait' | 'landscape' | undefined = (() => {
    const rawSettings =
      primaryBuildSettings?.INFOPLIST_KEY_UISupportedInterfaceOrientations_iPhone ??
      primaryBuildSettings?.INFOPLIST_KEY_UISupportedInterfaceOrientations ??
      null;
    const rawOrientations: string[] = [];
    if (rawSettings && rawSettings.length > 0) {
      for (const entry of rawSettings) {
        rawOrientations.push(...entry.split(/\s+/).filter(Boolean));
      }
    } else if (infoPlist) {
      const m = /<key>UISupportedInterfaceOrientations<\/key>\s*<array>([\s\S]*?)<\/array>/.exec(infoPlist);
      if (m) {
        for (const s of m[1]!.matchAll(/<string>([^<]+)<\/string>/g)) {
          rawOrientations.push(s[1]!.trim());
        }
      }
    }
    if (rawOrientations.length === 0) return undefined;
    const hasLandscape = rawOrientations.some((o) => /Landscape/i.test(o));
    const hasPortrait = rawOrientations.some((o) => /Portrait/i.test(o));
    return hasLandscape && !hasPortrait ? 'landscape' : 'portrait';
  })();

  const baseSourceSha256 = computeSourceSha256(
    rootDir,
    projectType,
    projectFile,
    swiftSources,
    jsonResources,
    assetImagesets,
    assetColorsets,
    packageResolvedPath,
    cModules,
    declaresAssetSymbols,
    compilationConditions,
    swiftBuffersByPath,
    pbxprojBuffer
  );
  const hasExplicitSelection = Boolean(
    options.scheme ||
      options.target ||
      options.configuration ||
      bridgingHeaderPath ||
      rustDiscovery.crates.length > 0 ||
      cocoapods !== undefined ||
      compiledInterfaceBuilder.length > 0
  );
  const hashFileContent = (filePath: string): string => {
    try {
      return createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
    } catch {
      return 'missing';
    }
  };
  const sourceSha256 = hasExplicitSelection
    ? createHash('sha256')
        .update(baseSourceSha256)
        .update(
          JSON.stringify({
            scheme: selectedScheme?.name ?? null,
            target: primaryTargetName,
            configuration: effectiveConfiguration ?? null,
            bridgingHeader: bridgingHeaderPath,
            rustCrates: rustDiscovery.crates.map((c) => `${c.libraryName}:${c.hasCargoLock}`),
            ...(cocoapods
              ? {
                  cocoapods: cocoapods.pods.map((p) => ({
                    name: p.name,
                    version: p.version ?? '',
                    swift: p.swiftSources.map((f) => `${toPosixRelative(rootDir, f)}:${hashFileContent(f)}`),
                    objc: p.objcSources.map((f) => `${toPosixRelative(rootDir, f)}:${hashFileContent(f)}`),
                    cCpp: p.cCppSources.map((f) => `${toPosixRelative(rootDir, f)}:${hashFileContent(f)}`),
                  })),
                }
              : {}),
            ...(compiledInterfaceBuilder.length > 0
              ? {
                  interfaceBuilder: compiledInterfaceBuilder.map(
                    (ib) =>
                      `${toPosixRelative(rootDir, ib.filePath)}:${createHash('sha256').update(ib.swiftSource, 'utf8').digest('hex')}`
                  ),
                }
              : {}),
          })
        )
        .digest('hex')
    : baseSourceSha256;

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
    ...(infoPlist ? { infoPlist } : {}),
    ...(defaultOrientation ? { defaultOrientation } : {}),
    swiftPackageDependencies,
    resolvedPins,
    packageResolvedPath,
    packageDiagnostics: [
      ...packageDiagnostics,
      ...missingFiles,
      ...rustDiagnostics,
      ...cocoapodsDiagnostics,
      ...ibDiagnostics,
    ],
    cModules,
    ...(workspaceFile ? { workspaceFile } : {}),
    ...(selectedScheme ? { schemeName: selectedScheme.name } : {}),
    ...(effectiveConfiguration ? { buildConfiguration: effectiveConfiguration } : {}),
    ...(schemeLaunchArguments && schemeLaunchArguments.length > 0 ? { schemeLaunchArguments } : {}),
    ...(schemeEnvironmentVariables && Object.keys(schemeEnvironmentVariables).length > 0
      ? { schemeEnvironmentVariables }
      : {}),
    ...(bridgingHeaderPath ? { bridgingHeaderPath } : {}),
    ...(headerSearchPaths.length > 0 ? { headerSearchPaths } : {}),
    ...(rustDiscovery.crates.length > 0 ? { rustFfiCrates: rustDiscovery.crates } : {}),
    ...(carthageResult && carthageResult.entries.length > 0
      ? { carthageEntries: carthageResult.entries }
      : {}),
    ...(cocoapods ? { cocoapods } : {}),
    ...(interfaceBuilderFiles.length > 0 ? { interfaceBuilderFiles } : {}),
    ...(compiledInterfaceBuilder.length > 0 ? { compiledInterfaceBuilder } : {}),
    ...(xcconfigFiles.length > 0 ? { xcconfigFiles } : {}),
    ...(compilationConditions.length > 0 ? { compilationConditions } : {}),
    ...(declaresAssetSymbols ? {} : { declaresAssetSymbols }),
    ...(swiftVersion ? { swiftVersion } : {}),
    sourceSha256,
  };
}
