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

export type SwiftProjectType = 'xcodeproj' | 'swiftpm' | 'swift-directory';

export interface ScannedAssetVariant {
  filename: string;
  path: string;
  scale: string | null;
  idiom: string | null;
}

export interface ScannedAssetImageset {
  /** Logical image name used in SwiftUI `Image("<name>")`. */
  name: string;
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

export interface ScannedSwiftUIProject {
  projectType: SwiftProjectType;
  rootDir: string;
  projectFile: string | null;
  appStructName: string | null;
  rootViewName: string | null;
  entryFile: string | null;
  swiftSources: string[];
  assetCatalogs: string[];
  assetImagesets: ScannedAssetImageset[];
  jsonResources: ScannedJsonResource[];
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
  entryFile: string | null;
} {
  const mainAppRe =
    /@main\b(?:\s+@[A-Za-z_][A-Za-z0-9_]*(?:\([^)]*\))?)*\s+(?:(?:public|internal|private|fileprivate|final)\s+)*struct\s+([A-Za-z_][A-Za-z0-9_]*)\s*:\s*[^{]*\bApp\b[^{]*\{/;

  for (const filePath of swiftSources) {
    const raw = fs.readFileSync(filePath, 'utf8');
    const stripped = stripSwiftComments(raw);
    const match = mainAppRe.exec(stripped);
    if (!match) continue;

    const appStructName = match[1]!;
    const openBrace = match.index + match[0].length - 1;
    const closeBrace = findMatchingBrace(stripped, openBrace);
    const appBody =
      closeBrace === -1 ? stripped.slice(openBrace + 1) : stripped.slice(openBrace + 1, closeBrace);

    return {
      appStructName,
      rootViewName: extractRootViewFromAppBody(appBody),
      entryFile: filePath,
    };
  }

  return { appStructName: null, rootViewName: null, entryFile: null };
}

function scaleScore(scale: string | null): number {
  if (scale === '3x') return 3;
  if (scale === '2x') return 2;
  if (scale === '1x') return 1;
  return 0;
}

function resolveImageset(imagesetDir: string, rootDir: string): ScannedAssetImageset | null {
  const name = path.basename(imagesetDir, '.imageset');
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
    imagesetDir,
    resolvedPath: best.path,
    relativePath: toPosixRelative(rootDir, best.path),
    scale: best.scale,
    variants: ranked,
  };
}

function scanAssetCatalog(
  catalogDir: string,
  rootDir: string,
  outImagesets: ScannedAssetImageset[]
): void {
  const entries = fs.readdirSync(catalogDir, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name)
  );
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const fullPath = path.join(catalogDir, entry.name);
    if (entry.name.endsWith('.imageset')) {
      const resolved = resolveImageset(fullPath, rootDir);
      if (resolved) outImagesets.push(resolved);
    } else if (
      !entry.name.endsWith('.colorset') &&
      !entry.name.endsWith('.appiconset') &&
      !entry.name.endsWith('.symbolset') &&
      !entry.name.endsWith('.dataset')
    ) {
      scanAssetCatalog(fullPath, rootDir, outImagesets);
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

function computeSourceSha256(
  rootDir: string,
  projectType: SwiftProjectType,
  projectFile: string | null,
  swiftSources: string[],
  jsonResources: ScannedJsonResource[],
  assetImagesets: ScannedAssetImageset[]
): string {
  const hash = createHash('sha256');
  hash.update(`projectType:${projectType}\n`);
  if (projectFile) {
    hash.update(`projectFile:${toPosixRelative(rootDir, projectFile)}\n`);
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

  return hash.digest('hex');
}

/**
 * Scans an Xcode (`.xcodeproj`) or SwiftPM (`Package.swift`) SwiftUI project
 * directory and returns a deterministic `ScannedSwiftUIProject` manifest.
 *
 * Throws `SwiftProjectNotFoundError` if `projectDir` does not exist, is not
 * a directory, or contains no app `.swift` source files.
 */
export function scanSwiftUIProject(projectDir: string): ScannedSwiftUIProject {
  const rootDir = path.resolve(projectDir);
  if (!fs.existsSync(rootDir) || !fs.statSync(rootDir).isDirectory()) {
    throw new SwiftProjectNotFoundError(rootDir, 'directory does not exist');
  }

  const { projectType, projectFile } = detectProjectType(rootDir);

  const swiftSources: string[] = [];
  const assetCatalogs: string[] = [];
  const assetImagesets: ScannedAssetImageset[] = [];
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
          scanAssetCatalog(fullPath, rootDir, assetImagesets);
          continue;
        }

        walk(fullPath);
        continue;
      }

      if (!entry.isFile()) continue;

      if (entry.name.endsWith('.swift')) {
        if (PACKAGE_MANIFEST_RE.test(entry.name)) continue;
        if (TEST_FILE_RE.test(entry.name)) continue;
        const content = fs.readFileSync(fullPath, 'utf8');
        if (isPreviewOnlySwiftFile(content)) continue;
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

  if (swiftSources.length === 0) {
    throw new SwiftProjectNotFoundError(rootDir, 'no Swift app source files found');
  }

  swiftSources.sort((a, b) => toPosixRelative(rootDir, a).localeCompare(toPosixRelative(rootDir, b)));
  assetCatalogs.sort((a, b) => toPosixRelative(rootDir, a).localeCompare(toPosixRelative(rootDir, b)));
  assetImagesets.sort((a, b) => a.name.localeCompare(b.name));
  jsonResources.sort((a, b) => a.relativePath.localeCompare(b.relativePath));

  const { appStructName, rootViewName, entryFile } = detectAppEntry(swiftSources);
  const sourceSha256 = computeSourceSha256(
    rootDir,
    projectType,
    projectFile,
    swiftSources,
    jsonResources,
    assetImagesets
  );

  return {
    projectType,
    rootDir,
    projectFile,
    appStructName,
    rootViewName,
    entryFile,
    swiftSources,
    assetCatalogs,
    assetImagesets,
    jsonResources,
    sourceSha256,
  };
}
