/**
 * Xcode Multi-Target `project.pbxproj` Parser & `@main` Entry-Point Isolation
 *
 * Parses `PBXNativeTarget`, `PBXSourcesBuildPhase`, `PBXBuildFile`,
 * `PBXFileReference`, `PBXGroup`, `PBXFileSystemSynchronizedRootGroup`, and
 * `XCBuildConfiguration` entries in read-only mode so multi-target Xcode
 * projects (iOS App + WidgetBundle / AppIntents / WatchApp / Test targets)
 * compile only the primary iOS application target's sources and `@main` entry
 * point without duplicate `@main` symbol collisions.
 */

import fs from 'node:fs';
import path from 'node:path';

export type XcodeTargetKind =
  | 'ios-app'
  | 'watch-app'
  | 'macos-app'
  | 'tvos-app'
  | 'app-extension'
  | 'unit-test'
  | 'ui-test'
  | 'framework'
  | 'other';

export interface ParsedXcodeTarget {
  id: string;
  name: string;
  productName: string;
  productType: string;
  kind: XcodeTargetKind;
  /** Resolved absolute paths of `.swift` files in this target's Sources build phase or synchronized groups. */
  sourceFiles: string[];
  /** Resolved absolute paths of synchronized root directories (Xcode 16 `PBXFileSystemSynchronizedRootGroup`). */
  synchronizedDirs: string[];
}

export interface ParsedXcodeTargetsResult {
  targets: ParsedXcodeTarget[];
  primaryAppTarget: ParsedXcodeTarget | null;
  excludedTargets: ParsedXcodeTarget[];
  /** Absolute paths of `.swift` files belonging to `primaryAppTarget`. */
  primarySourcePaths: Set<string>;
  /** Absolute paths of `.swift` files belonging ONLY to non-primary targets (not shared with `primaryAppTarget`). */
  excludedSourcePaths: Set<string>;
}

interface RawPbxObject {
  id: string;
  isa: string;
  body: string;
}

function unquotePbxValue(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed
      .slice(1, -1)
      .replace(/\\"/g, '"')
      .replace(/\\\\/g, '\\');
  }
  return trimmed;
}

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
    if (ch === '/' && text[i + 1] === '*') {
      const endComment = text.indexOf('*/', i + 2);
      if (endComment === -1) return -1;
      i = endComment + 1;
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

function extractPbxStringField(body: string, fieldName: string): string | null {
  const re = new RegExp(`\\b${fieldName}\\s*=\\s*("[^"\\\\]*(?:\\\\.[^"\\\\]*)*"|[^;\\n]+)\\s*;`);
  const match = re.exec(body);
  if (!match) return null;
  // Strip trailing inline /* comment */ if unquoted
  const cleaned = match[1]!.replace(/\/\*[\s\S]*?\*\//g, '').trim();
  return unquotePbxValue(cleaned);
}

function extractPbxIdList(body: string, fieldName: string): string[] {
  const re = new RegExp(`\\b${fieldName}\\s*=\\s*\\(([\\s\\S]*?)\\)\\s*;`);
  const match = re.exec(body);
  if (!match) return [];
  const inner = match[1]!.replace(/\/\*[\s\S]*?\*\//g, '');
  const ids: string[] = [];
  for (const token of inner.split(',')) {
    const cleaned = unquotePbxValue(token);
    if (cleaned.length > 0) ids.push(cleaned);
  }
  return ids;
}

function extractPbxObjects(pbxprojContent: string): Map<string, RawPbxObject> {
  const objects = new Map<string, RawPbxObject>();
  // Match `<ID> /* optional comment */ = {` where ID is a 24-char hex or alphanumeric pbxproj UUID
  const headerRe = /(?:^|\n)[ \t]*([A-Za-z0-9_]+)[ \t]*(?:\/\*[^*]*\*\/)?[ \t]*=[ \t]*\{/g;
  let match: RegExpExecArray | null;

  while ((match = headerRe.exec(pbxprojContent)) !== null) {
    const id = match[1]!;
    const openBrace = match.index + match[0].length - 1;
    const closeBrace = findMatchingBrace(pbxprojContent, openBrace);
    if (closeBrace === -1) continue;
    const body = pbxprojContent.slice(openBrace + 1, closeBrace);
    const isa = extractPbxStringField(body, 'isa');
    if (isa) {
      objects.set(id, { id, isa, body });
    }
  }

  return objects;
}

function classifyXcodeTarget(
  productType: string,
  name: string,
  sdkRoots: readonly string[]
): XcodeTargetKind {
  const pt = productType.toLowerCase();
  const lowerName = name.toLowerCase();
  const lowerSdks = sdkRoots.map((s) => s.toLowerCase());

  if (pt === 'com.apple.product-type.bundle.unit-test') return 'unit-test';
  if (pt === 'com.apple.product-type.bundle.ui-testing') return 'ui-test';
  if (
    pt.startsWith('com.apple.product-type.app-extension') ||
    pt.includes('extension') ||
    pt.includes('widget')
  ) {
    return 'app-extension';
  }
  if (pt.includes('watchapp') || pt.includes('watchkit')) return 'watch-app';
  if (pt === 'com.apple.product-type.framework' || pt.startsWith('com.apple.product-type.library')) {
    return 'framework';
  }

  if (pt === 'com.apple.product-type.application') {
    if (lowerSdks.some((s) => s.includes('watchos')) || /\bwatch(?:\s*app|\s*os)?\b/i.test(lowerName) || lowerName.endsWith('watch')) {
      return 'watch-app';
    }
    if (lowerSdks.some((s) => s.includes('appletvos') || s.includes('tvos')) || /\btvos\b/i.test(lowerName)) {
      return 'tvos-app';
    }
    if (
      lowerSdks.length > 0 &&
      lowerSdks.every((s) => s.includes('macosx')) &&
      !lowerSdks.some((s) => s.includes('iphoneos'))
    ) {
      return 'macos-app';
    }
    return 'ios-app';
  }

  return 'other';
}

function collectSwiftFilesInDir(dirPath: string): string[] {
  if (!fs.existsSync(dirPath) || !fs.statSync(dirPath).isDirectory()) return [];
  const out: string[] = [];
  const walk = (current: string) => {
    const entries = fs.readdirSync(current, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name)
    );
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        if (entry.name.endsWith('.xcassets') || entry.name.endsWith('.xcodeproj')) continue;
        walk(full);
      } else if (entry.isFile() && entry.name.endsWith('.swift')) {
        out.push(path.resolve(full));
      }
    }
  };
  walk(dirPath);
  return out;
}

/**
 * Parses all `PBXNativeTarget` definitions and their Swift source file membership
 * from an Xcode `project.pbxproj` file (strictly read-only).
 */
export function parsePbxprojTargets(
  pbxprojContent: string,
  projectRootDir: string
): ParsedXcodeTargetsResult {
  const rootDir = path.resolve(projectRootDir);
  const objects = extractPbxObjects(pbxprojContent);

  // Build child -> parent group map so we can resolve `<group>` relative paths accurately
  const parentGroupById = new Map<string, string>();
  const groupPathById = new Map<string, { path: string | null; sourceTree: string | null }>();
  for (const obj of objects.values()) {
    if (obj.isa === 'PBXGroup' || obj.isa === 'PBXVariantGroup') {
      const grpPath = extractPbxStringField(obj.body, 'path');
      const sourceTree = extractPbxStringField(obj.body, 'sourceTree');
      groupPathById.set(obj.id, { path: grpPath, sourceTree });
      for (const childId of extractPbxIdList(obj.body, 'children')) {
        parentGroupById.set(childId, obj.id);
      }
    }
  }

  const resolveObjectPath = (objId: string, leafPath: string | null, sourceTree: string | null): string | null => {
    if (!leafPath) return null;
    if (sourceTree === '<absolute>' || path.isAbsolute(leafPath)) {
      return path.resolve(leafPath);
    }
    if (sourceTree === 'SOURCE_ROOT' || sourceTree === 'PROJECT_DIR') {
      return path.resolve(rootDir, leafPath);
    }

    // Walk up PBXGroup chain for `<group>`
    const segments: string[] = [leafPath];
    let cur: string | undefined = parentGroupById.get(objId);
    const visited = new Set<string>();
    while (cur && !visited.has(cur)) {
      visited.add(cur);
      const grp = groupPathById.get(cur);
      if (grp?.path) {
        segments.unshift(grp.path);
      }
      if (grp?.sourceTree === 'SOURCE_ROOT' || grp?.sourceTree === 'PROJECT_DIR') {
        break;
      }
      cur = parentGroupById.get(cur);
    }

    const joined = path.resolve(rootDir, ...segments);
    if (fs.existsSync(joined)) return joined;

    // Fallback: direct relative path from rootDir (some synthetic pbxproj files store full relative path on fileRef)
    const direct = path.resolve(rootDir, leafPath);
    if (fs.existsSync(direct)) return direct;

    return joined;
  };

  // Map PBXFileReference ID -> resolved path
  const fileRefPathById = new Map<string, string>();
  for (const obj of objects.values()) {
    if (obj.isa === 'PBXFileReference') {
      const refPath = extractPbxStringField(obj.body, 'path');
      const sourceTree = extractPbxStringField(obj.body, 'sourceTree');
      const resolved = resolveObjectPath(obj.id, refPath, sourceTree);
      if (resolved) {
        fileRefPathById.set(obj.id, resolved);
      }
    }
  }

  // Map PBXFileSystemSynchronizedRootGroup ID -> resolved directory path (Xcode 16+)
  const syncGroupDirById = new Map<string, string>();
  for (const obj of objects.values()) {
    if (obj.isa === 'PBXFileSystemSynchronizedRootGroup') {
      const grpPath = extractPbxStringField(obj.body, 'path');
      const sourceTree = extractPbxStringField(obj.body, 'sourceTree');
      const resolved = resolveObjectPath(obj.id, grpPath, sourceTree);
      if (resolved) {
        syncGroupDirById.set(obj.id, resolved);
      }
    }
  }

  // Map PBXBuildFile ID -> fileRef ID
  const buildFileRefById = new Map<string, string>();
  for (const obj of objects.values()) {
    if (obj.isa === 'PBXBuildFile') {
      const fileRef = extractPbxStringField(obj.body, 'fileRef');
      if (fileRef) buildFileRefById.set(obj.id, fileRef);
    }
  }

  // Map XCConfigurationList ID -> SDKROOT values from its XCBuildConfiguration children
  const sdkRootsByConfigList = new Map<string, string[]>();
  for (const obj of objects.values()) {
    if (obj.isa === 'XCConfigurationList') {
      const configIds = extractPbxIdList(obj.body, 'buildConfigurations');
      const sdks: string[] = [];
      for (const cfgId of configIds) {
        const cfgObj = objects.get(cfgId);
        if (!cfgObj || cfgObj.isa !== 'XCBuildConfiguration') continue;
        const sdkRoot = extractPbxStringField(cfgObj.body, 'SDKROOT');
        if (sdkRoot) sdks.push(sdkRoot);
      }
      sdkRootsByConfigList.set(obj.id, sdks);
    }
  }

  const targets: ParsedXcodeTarget[] = [];
  for (const obj of objects.values()) {
    if (obj.isa !== 'PBXNativeTarget') continue;
    const name = extractPbxStringField(obj.body, 'name') ?? obj.id;
    const productName = extractPbxStringField(obj.body, 'productName') ?? name;
    const productType = extractPbxStringField(obj.body, 'productType') ?? '';
    const configListId = extractPbxStringField(obj.body, 'buildConfigurationList');
    const sdkRoots = configListId ? (sdkRootsByConfigList.get(configListId) ?? []) : [];
    const kind = classifyXcodeTarget(productType, name, sdkRoots);

    const sourceFileSet = new Set<string>();
    const synchronizedDirs: string[] = [];

    for (const phaseId of extractPbxIdList(obj.body, 'buildPhases')) {
      const phaseObj = objects.get(phaseId);
      if (!phaseObj || phaseObj.isa !== 'PBXSourcesBuildPhase') continue;
      for (const buildFileId of extractPbxIdList(phaseObj.body, 'files')) {
        const fileRefId = buildFileRefById.get(buildFileId);
        if (!fileRefId) continue;
        const absPath = fileRefPathById.get(fileRefId);
        if (absPath && absPath.endsWith('.swift')) {
          sourceFileSet.add(absPath);
        }
      }
    }

    for (const syncGroupId of extractPbxIdList(obj.body, 'fileSystemSynchronizedGroups')) {
      const dirPath = syncGroupDirById.get(syncGroupId);
      if (!dirPath) continue;
      synchronizedDirs.push(dirPath);
      for (const swiftFile of collectSwiftFilesInDir(dirPath)) {
        sourceFileSet.add(swiftFile);
      }
    }

    targets.push({
      id: obj.id,
      name,
      productName,
      productType,
      kind,
      sourceFiles: Array.from(sourceFileSet).sort((a, b) => a.localeCompare(b)),
      synchronizedDirs,
    });
  }

  // Pick primary iOS application target (prefer ios-app, then any other application target)
  const primaryAppTarget =
    targets.find((t) => t.kind === 'ios-app') ??
    targets.find((t) => t.productType === 'com.apple.product-type.application') ??
    null;

  const excludedTargets = primaryAppTarget
    ? targets.filter((t) => t.id !== primaryAppTarget.id)
    : [];

  const primarySourcePaths = new Set<string>(primaryAppTarget?.sourceFiles ?? []);
  const excludedSourcePaths = new Set<string>();
  for (const target of excludedTargets) {
    for (const file of target.sourceFiles) {
      if (!primarySourcePaths.has(file)) {
        excludedSourcePaths.add(file);
      }
    }
  }

  return {
    targets,
    primaryAppTarget,
    excludedTargets,
    primarySourcePaths,
    excludedSourcePaths,
  };
}

const NON_APP_MAIN_CONFORMANCE_RE =
  /@main\b(?:\s+@[A-Za-z_][A-Za-z0-9_]*(?:\([^)]*\))?)*\s+(?:(?:public|internal|private|fileprivate|final|open)\s+)*(?:struct|class|enum)\s+[A-Za-z_][A-Za-z0-9_]*\s*:\s*[^{]*\b(WidgetBundle|Widget|ControlWidget|AppExtension|AppIntentsExtension|LiveActivity|NotificationServiceExtension|WatchKitExtension)\b/;

/**
 * Classifies whether a comment-stripped Swift source file defines a non-app
 * `@main` entry point (such as a `WidgetBundle`, `Widget`, `ControlWidget`,
 * `AppExtension`, or `AppIntentsExtension`) that must be isolated from the
 * primary iOS application target.
 */
export function classifyNonAppMainEntryFile(
  strippedSwiftSource: string
): { isNonAppMain: boolean; reason: string | null } {
  const match = NON_APP_MAIN_CONFORMANCE_RE.exec(strippedSwiftSource);
  if (match) {
    return {
      isNonAppMain: true,
      reason: `non-app @main conformance: ${match[1]}`,
    };
  }
  return { isNonAppMain: false, reason: null };
}
