/**
 * Xcode Multi-Target `project.pbxproj` Parser & `@main` Entry-Point Isolation
 *
 * Parses `PBXNativeTarget`, `PBXSourcesBuildPhase`, `PBXBuildFile`,
 * `PBXFileReference`, `PBXGroup`, `PBXFileSystemSynchronizedRootGroup`, and
 * `XCBuildConfiguration` entries in read-only mode so multi-target Xcode
 * projects (iOS App + WidgetBundle / AppIntents / WatchApp / Test targets)
 * compile only the primary iOS application target's sources and `@main` entry
 * point without duplicate `@main` symbol collisions.
 *
 * XcodeGen projects that keep only `project.yml` in the repository are read into
 * the same result, so callers don't need the generated `.xcodeproj`.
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
  /** Build settings of the target on top of the project's, as written (see {@link expandBuildSetting}). */
  buildSettings: XcodeBuildSettings;
  /** Libraries and frameworks the target links by file, as absolute paths that may not exist. */
  linkedFiles: string[];
  /** Products of Swift packages the target links, by the package's name in an XcodeGen project. */
  packageProducts?: Array<{ package: string; product: string }>;
  /** Files and folders an XcodeGen project names for the target. */
  listedSources?: ListedSource[];
  /** Info.plist that XcodeGen writes for the target. */
  infoProperties?: Record<string, unknown>;
  /** Commands an XcodeGen project runs before it is generated and before the target is compiled, in order. */
  prebuildCommands?: PrebuildCommand[];
}

export interface ListedSource {
  /** As the project writes it. */
  name: string;
  /** Absolute path, which may not exist. */
  path: string;
  /** Copied into the app as it is. */
  isResource: boolean;
  /** The project says it may be missing. */
  isOptional: boolean;
}

export interface PrebuildCommand {
  shell: string;
  script: string;
}

/** Setting name to its list of values; `$(inherited)` is already resolved. */
export type XcodeBuildSettings = Record<string, string[]>;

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
  const len = text.length;
  for (let i = openIndex; i < len; i += 1) {
    const ch = text.charCodeAt(i);
    if (inString) {
      if (ch === 92 /* \ */) {
        i += 1;
        continue;
      }
      if (ch === 34 /* " */) inString = false;
      continue;
    }
    if (ch === 34 /* " */) {
      inString = true;
      continue;
    }
    if (ch === 47 /* / */ && i + 1 < len && text.charCodeAt(i + 1) === 42 /* * */) {
      const endComment = text.indexOf('*/', i + 2);
      if (endComment === -1) return -1;
      i = endComment + 1;
      continue;
    }
    if (ch === 123 /* { */) {
      depth += 1;
    } else if (ch === 125 /* } */) {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

const pbxStringFieldReCache = new Map<string, RegExp>();
const pbxIdListReCache = new Map<string, RegExp>();

function extractPbxStringField(body: string, fieldName: string): string | null {
  let re = pbxStringFieldReCache.get(fieldName);
  if (!re) {
    re = new RegExp(`\\b${fieldName}\\s*=\\s*("[^"\\\\]*(?:\\\\.[^"\\\\]*)*"|[^;\\n]+)\\s*;`);
    pbxStringFieldReCache.set(fieldName, re);
  }
  const match = re.exec(body);
  if (!match) return null;
  // Strip trailing inline /* comment */ if unquoted
  const cleaned = match[1]!.replace(/\/\*[\s\S]*?\*\//g, '').trim();
  return unquotePbxValue(cleaned);
}

function extractPbxIdList(body: string, fieldName: string): string[] {
  let re = pbxIdListReCache.get(fieldName);
  if (!re) {
    re = new RegExp(`\\b${fieldName}\\s*=\\s*\\(([\\s\\S]*?)\\)\\s*;`);
    pbxIdListReCache.set(fieldName, re);
  }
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
  // Scope to top-level `objects = { ... }` block when present so we don't scan the outer wrapper
  // or nested `buildSettings = { ... }` blocks. Fall back to the full string for snippet inputs.
  let searchRegion = pbxprojContent;
  const objectsMatch = /(?:^|\n)[ \t]*objects[ \t]*=[ \t]*\{/.exec(pbxprojContent);
  if (objectsMatch) {
    const objectsOpen = objectsMatch.index + objectsMatch[0].length - 1;
    const objectsClose = findMatchingBrace(pbxprojContent, objectsOpen);
    if (objectsClose !== -1) {
      searchRegion = pbxprojContent.slice(objectsOpen + 1, objectsClose);
    }
  }

  // Match `<ID> /* optional comment */ = {` where ID is a 24-char hex or alphanumeric pbxproj UUID
  const headerRe = /(?:^|\n)[ \t]*([A-Za-z0-9_]+)[ \t]*(?:\/\*[^*]*\*\/)?[ \t]*=[ \t]*\{/g;
  let match: RegExpExecArray | null;

  while ((match = headerRe.exec(searchRegion)) !== null) {
    const id = match[1]!;
    const openBrace = match.index + match[0].length - 1;
    const closeBrace = findMatchingBrace(searchRegion, openBrace);
    if (closeBrace === -1) continue;
    headerRe.lastIndex = closeBrace + 1;
    const body = searchRegion.slice(openBrace + 1, closeBrace);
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

export interface ParsePbxprojOptions {
  /** Preferred build configuration name (defaults to `'Debug'`). */
  configuration?: string;
  /** Preferred native target name to treat as the primary app target. */
  target?: string;
}

/**
 * Parses all `PBXNativeTarget` definitions and their Swift source file membership
 * from an Xcode `project.pbxproj` file (strictly read-only).
 */
export function parsePbxprojTargets(
  pbxprojContent: string,
  projectRootDir: string,
  options: ParsePbxprojOptions = {}
): ParsedXcodeTargetsResult {
  const rootDir = path.resolve(projectRootDir);
  const objects = extractPbxObjects(pbxprojContent);
  const requestedConfig = options.configuration?.trim() || 'Debug';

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
    if (segments.length === 1) return joined;
    if (fs.existsSync(joined)) return joined;

    // Fallback: direct relative path from rootDir (some synthetic pbxproj files store full relative path on fileRef)
    const direct = path.resolve(rootDir, leafPath);
    if (direct !== joined && fs.existsSync(direct)) return direct;

    return joined;
  };

  // Lazily resolve PBXFileReference ID -> resolved path only for referenced files
  const fileRefPathById = new Map<string, string | null>();
  const resolveFileRefPath = (fileRefId: string): string | undefined => {
    if (fileRefPathById.has(fileRefId)) {
      return fileRefPathById.get(fileRefId) ?? undefined;
    }
    const obj = objects.get(fileRefId);
    if (obj?.isa !== 'PBXFileReference') {
      fileRefPathById.set(fileRefId, null);
      return undefined;
    }
    const refPath = extractPbxStringField(obj.body, 'path');
    const sourceTree = extractPbxStringField(obj.body, 'sourceTree');
    const resolved = resolveObjectPath(obj.id, refPath, sourceTree);
    fileRefPathById.set(fileRefId, resolved);
    return resolved ?? undefined;
  };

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

  // Lazily resolve PBXBuildFile ID -> fileRef ID
  const buildFileRefById = new Map<string, string | null>();
  const resolveBuildFileRef = (buildFileId: string): string | undefined => {
    if (buildFileRefById.has(buildFileId)) {
      return buildFileRefById.get(buildFileId) ?? undefined;
    }
    const obj = objects.get(buildFileId);
    if (obj?.isa !== 'PBXBuildFile') {
      buildFileRefById.set(buildFileId, null);
      return undefined;
    }
    const fileRef = extractPbxStringField(obj.body, 'fileRef');
    buildFileRefById.set(buildFileId, fileRef);
    return fileRef ?? undefined;
  };

  const readConfiguration = (config: RawPbxObject, configName: string): XcodeBuildSettings[] => {
    const relativePath = extractPbxStringField(config.body, 'baseConfigurationReferenceRelativePath');
    const anchorDir = syncGroupDirById.get(extractPbxStringField(config.body, 'baseConfigurationReferenceAnchor') ?? '');
    const configFile =
      relativePath && anchorDir
        ? path.join(anchorDir, relativePath)
        : resolveFileRefPath(extractPbxStringField(config.body, 'baseConfigurationReference') ?? '');
    return [
      ...(configFile ? [readXcconfig(configFile, [], configName)] : []),
      parsePbxBuildSettings(config.body, configName),
    ];
  };

  // Map XCConfigurationList ID -> build settings and SDKROOT values from its XCBuildConfiguration children
  const sdkRootsByConfigList = new Map<string, string[]>();
  const settingsByConfigList = new Map<string, XcodeBuildSettings[]>();
  for (const obj of objects.values()) {
    if (obj.isa === 'XCConfigurationList') {
      const configIds = extractPbxIdList(obj.body, 'buildConfigurations');
      const sdks: string[] = [];
      const configs = configIds
        .map((cfgId) => objects.get(cfgId))
        .filter((cfg): cfg is RawPbxObject => cfg?.isa === 'XCBuildConfiguration');
      for (const cfgObj of configs) {
        const sdkRoot = extractPbxStringField(cfgObj.body, 'SDKROOT');
        if (sdkRoot) sdks.push(sdkRoot);
      }
      sdkRootsByConfigList.set(obj.id, sdks);
      // Select requested build configuration (exact, then case-insensitive), falling back to Debug then first.
      const runConfig =
        configs.find((cfg) => extractPbxStringField(cfg.body, 'name') === requestedConfig) ??
        configs.find(
          (cfg) =>
            (extractPbxStringField(cfg.body, 'name') ?? '').toLowerCase() === requestedConfig.toLowerCase()
        ) ??
        configs.find((cfg) => extractPbxStringField(cfg.body, 'name') === 'Debug') ??
        configs[0];
      if (runConfig) {
        const resolvedName = extractPbxStringField(runConfig.body, 'name') ?? requestedConfig;
        settingsByConfigList.set(obj.id, readConfiguration(runConfig, resolvedName));
      }
    }
  }

  const project = Array.from(objects.values()).find((obj) => obj.isa === 'PBXProject');
  const projectConfigListId = project
    ? extractPbxStringField(project.body, 'buildConfigurationList')
    : null;
  const projectSettings = settingsByConfigList.get(projectConfigListId ?? '') ?? [];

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
    const linkedFiles: string[] = [];

    for (const phaseId of extractPbxIdList(obj.body, 'buildPhases')) {
      const phaseObj = objects.get(phaseId);
      if (phaseObj?.isa !== 'PBXSourcesBuildPhase' && phaseObj?.isa !== 'PBXFrameworksBuildPhase') continue;
      for (const buildFileId of extractPbxIdList(phaseObj.body, 'files')) {
        const fileRefId = resolveBuildFileRef(buildFileId);
        if (!fileRefId) continue;
        const absPath = resolveFileRefPath(fileRefId);
        if (!absPath) continue;
        if (phaseObj.isa === 'PBXFrameworksBuildPhase') linkedFiles.push(absPath);
        else if (absPath.endsWith('.swift')) sourceFileSet.add(absPath);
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
      linkedFiles,
      buildSettings: [...projectSettings, ...(settingsByConfigList.get(configListId ?? '') ?? [])].reduce(
        mergeBuildSettings,
        {}
      ),
    });
  }

  return separatePrimaryAppTarget(targets, options.target);
}

function separatePrimaryAppTarget(
  targets: ParsedXcodeTarget[],
  preferredTargetName?: string
): ParsedXcodeTargetsResult {
  const wanted = preferredTargetName?.trim();
  const explicitTarget = wanted
    ? targets.find((t) => t.name === wanted || t.productName === wanted) ??
      targets.find(
        (t) =>
          t.name.toLowerCase() === wanted.toLowerCase() ||
          t.productName.toLowerCase() === wanted.toLowerCase()
      ) ??
      null
    : null;
  // Pick primary iOS application target (explicit target if requested, else ios-app, then any other application target)
  const primaryAppTarget =
    explicitTarget ??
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

/** Reads `buildSettings = { KEY = value; KEY = (a, b); "KEY[sdk=iphoneos*]" = value; }`. */
function parsePbxBuildSettings(configBody: string, configName = 'Debug'): XcodeBuildSettings {
  const start = /\bbuildSettings\s*=\s*\{/.exec(configBody);
  if (!start) return {};
  const open = start.index + start[0].length - 1;
  const body = configBody.slice(open + 1, findMatchingBrace(configBody, open));
  const entries: Array<[string, string[]]> = [];
  const entryRe = /("(?:[^"\\]|\\.)*"|[A-Za-z_][\w.]*)\s*=\s*(\((?:[^()"]|"(?:[^"\\]|\\.)*")*\)|"(?:[^"\\]|\\.)*"|[^;"(]+)\s*;/g;
  for (const [, key, raw] of body.matchAll(entryRe)) {
    const elements = raw!.startsWith('(')
      ? Array.from(raw!.slice(1, -1).matchAll(/"(?:[^"\\]|\\.)*"|[^\s,]+/g), ([element]) => element)
      : [raw!];
    entries.push([unquotePbxValue(key!), elements.flatMap((element) => splitBuildSettingList(unquotePbxValue(element)))]);
  }
  return applyConditions(entries, configName);
}

/** Reads `KEY = value` and `#include "other.xcconfig"` lines of a file, which may not exist. */
function readXcconfig(
  filePath: string,
  readers: readonly string[] = [],
  configName = 'Debug'
): XcodeBuildSettings {
  if (readers.includes(filePath) || !fs.existsSync(filePath)) return {};
  let included: XcodeBuildSettings = {};
  const entries: Array<[string, string[]]> = [];
  for (const line of fs.readFileSync(filePath, 'utf8').split('\n')) {
    // Everything behind // is a comment, also in quotes: that's why URLs in these files need a trick.
    const text = line.replace(/\/\/.*/, '').trim();
    const include = /^#include\??\s*"([^"]+)"/.exec(text)?.[1];
    if (include) {
      const file = path.resolve(path.dirname(filePath), include);
      included = { ...included, ...readXcconfig(file, [...readers, filePath], configName) };
      continue;
    }
    const [, key, value] = /^([A-Za-z_]\w*(?:\[[^\]]*\])*)\s*=\s*(.*?);?$/.exec(text) ?? [];
    if (key) entries.push([key, splitBuildSettingList(value!)]);
  }
  return mergeBuildSettings(included, applyConditions(entries, configName));
}

/** OpenPeach stands in for the simulator that Xcode's Run action uses, with the names Xcode gives it. */
const RUN_DESTINATION = { sdk: 'iphonesimulator', arch: 'arm64', config: 'Debug' } as const;

/** `KEY[sdk=iphonesimulator*]` replaces `KEY` where the condition holds, and may name it as `$(inherited)`. */
function applyConditions(
  entries: ReadonlyArray<readonly [string, string[]]>,
  configName = 'Debug'
): XcodeBuildSettings {
  const destination = { sdk: 'iphonesimulator', arch: 'arm64', config: configName };
  const settings: XcodeBuildSettings = {};
  const conditional: XcodeBuildSettings = {};
  for (const [key, values] of entries) {
    const [name, ...conditions] = key.split('[');
    if (conditions.length === 0) settings[name!] = values;
    else if (
      conditions
        .join(',')
        .replace(/\]/g, '')
        .split(',')
        .every((cond) => isMetByRunDestination(cond, destination))
    )
      conditional[name!] = values;
  }
  for (const [name, values] of Object.entries(conditional)) {
    settings[name] = values.flatMap((value) => (isInherited(value) ? (settings[name] ?? [value]) : [value]));
  }
  return settings;
}

function isMetByRunDestination(
  condition: string,
  destination: { sdk: string; arch: string; config: string }
): boolean {
  const [name, pattern = ''] = condition.split('=').map((part) => part.trim());
  const actual = Object.entries(destination).find(([key]) => key === name)?.[1];
  return actual !== undefined && new Bun.Glob(pattern).match(actual);
}

function isInherited(value: string): boolean {
  return /^\$[({]inherited[)}]$/.test(value);
}

/** Splits a setting at spaces the way Xcode does: quotes group words, a backslash keeps the next character. */
function splitBuildSettingList(value: string): string[] {
  return Array.from(value.matchAll(/(?:[^\s"'\\]|\\.|"(?:[^"\\]|\\.)*"|'[^']*')+/g), ([word]) =>
    word.replace(/"((?:[^"\\]|\\.)*)"|'([^']*)'/g, (_, double?: string, single?: string) => double ?? single ?? '')
      .replace(/\\(.)/g, '$1')
  );
}

function mergeBuildSettings(base: XcodeBuildSettings, own: XcodeBuildSettings): XcodeBuildSettings {
  const merged: XcodeBuildSettings = { ...base };
  for (const [key, values] of Object.entries(own)) {
    merged[key] = values.flatMap((value) => (isInherited(value) ? (base[key] ?? []) : [value]));
  }
  return merged;
}

/**
 * Values of a build setting with `$(NAME)` and `${NAME}` replaced by the project directory, other
 * settings, or the environment. Values that name something nobody defines are left out.
 */
export function expandBuildSetting(
  settings: XcodeBuildSettings,
  name: string,
  projectRootDir: string,
  env: Record<string, string | undefined> = process.env,
  resolving: ReadonlySet<string> = new Set()
): string[] {
  const rootDir = path.resolve(projectRootDir);
  const lookUp = (variable: string): string | null => {
    if (variable === 'SRCROOT' || variable === 'PROJECT_DIR' || variable === 'SOURCE_ROOT') return rootDir;
    if (variable === 'PLATFORM_NAME') return RUN_DESTINATION.sdk;
    if (variable === 'EFFECTIVE_PLATFORM_NAME') return `-${RUN_DESTINATION.sdk}`;
    if (resolving.has(variable)) return null;
    if (settings[variable]) {
      const nested = new Set([...resolving, variable]);
      return expandBuildSetting(settings, variable, rootDir, env, nested).join(' ');
    }
    if (variable === 'CONFIGURATION') return env[variable] ?? RUN_DESTINATION.config;
    return env[variable] ?? null;
  };
  return (settings[name] ?? []).flatMap((value) => {
    let isKnown = true;
    const expanded = value.replace(/\$(?:\((\w+)\)|\{(\w+)\})/g, (_, round?: string, curly?: string) => {
      const replacement = lookUp(round ?? curly ?? '');
      if (replacement === null) isKnown = false;
      return replacement ?? '';
    });
    return isKnown && expanded.length > 0 ? [expanded] : [];
  });
}

type YamlMap = Record<string, unknown>;

function asMap(value: unknown): YamlMap {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as YamlMap) : {};
}

function asList(value: unknown): unknown[] {
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? value : [value];
}

/** XcodeGen puts a target on top of its templates: maps merge, lists append, the rest is replaced. */
function mergeYaml(base: unknown, own: unknown): unknown {
  if (Array.isArray(base) && Array.isArray(own)) return [...base, ...own];
  if (Array.isArray(own) || typeof own !== 'object' || own === null) return own ?? base;
  const merged: YamlMap = { ...asMap(base) };
  for (const [key, value] of Object.entries(own)) merged[key] = mergeYaml(merged[key], value);
  return merged;
}

/**
 * XcodeGen's `settings`: either plain settings, or `groups`, `base` and `configs`, where a later one
 * replaces an earlier. `$(inherited)` stays, since it means the level above in the Xcode project.
 */
function readXcodeGenSettings(spec: YamlMap, value: unknown): XcodeBuildSettings {
  const settings = asMap(value);
  const isPlain = !('base' in settings || 'configs' in settings || 'groups' in settings);
  const plain = isPlain ? settings : asMap(settings.base);
  const configs = asMap(settings.configs);
  const debug = Object.entries(configs).find(([name]) => name.toLowerCase() === 'debug')?.[1];
  const entries: Array<[string, string[]]> = [];
  for (const group of asList(settings.groups)) {
    entries.push(...Object.entries(readXcodeGenSettings(spec, asMap(spec.settingGroups)[String(group)])));
  }
  for (const [key, raw] of [...Object.entries(plain), ...Object.entries(isPlain ? {} : asMap(debug))]) {
    entries.push([key, asList(raw).flatMap((item) => splitBuildSettingList(String(item)))]);
  }
  return applyConditions(entries);
}

/** XcodeGen's `configFiles`: the .xcconfig file below the settings, for each configuration. */
function readXcodeGenConfigFile(value: unknown, rootDir: string): XcodeBuildSettings {
  const file = Object.entries(asMap(value)).find(([name]) => name.toLowerCase() === 'debug')?.[1];
  return typeof file === 'string' ? readXcconfig(path.resolve(rootDir, file)) : {};
}

/** `SDKROOT` that Xcode gives each XcodeGen platform. */
const XCODEGEN_PLATFORM_SDKS: Readonly<Record<string, string>> = {
  iOS: 'iphoneos',
  macOS: 'macosx',
  tvOS: 'appletvos',
  watchOS: 'watchos',
  visionOS: 'xros',
};

/** What XcodeGen's SettingPresets/Configs/debug.yml says about the code that is compiled. */
const XCODEGEN_DEBUG_PRESET: XcodeBuildSettings = { SWIFT_ACTIVE_COMPILATION_CONDITIONS: ['DEBUG'] };

/** Properties that XcodeGen's InfoPlistGenerator writes for an app before the project's own. */
const XCODEGEN_INFO_DEFAULTS: Readonly<Record<string, string>> = {
  CFBundleIdentifier: '$(PRODUCT_BUNDLE_IDENTIFIER)',
  CFBundleInfoDictionaryVersion: '6.0',
  CFBundleName: '$(PRODUCT_NAME)',
  CFBundleExecutable: '$(EXECUTABLE_NAME)',
  CFBundleDevelopmentRegion: '$(DEVELOPMENT_LANGUAGE)',
  CFBundleShortVersionString: '1.0',
  CFBundleVersion: '1',
  CFBundlePackageType: 'APPL',
};

/** XcodeGen's `preGenCommand` and `preBuildScripts`, the only commands a project declares for every build. */
function readPrebuildCommands(spec: YamlMap, target: YamlMap, rootDir: string): PrebuildCommand[] {
  const { preGenCommand } = asMap(spec.options);
  const scripts = asList(target.preBuildScripts ?? target.prebuildScripts).flatMap((one): PrebuildCommand[] => {
    const { path: file, script, shell } = asMap(one);
    const said = typeof file === 'string' ? fs.existsSync(path.resolve(rootDir, file)) && fs.readFileSync(path.resolve(rootDir, file), 'utf8') : script;
    return typeof said === 'string' ? [{ shell: typeof shell === 'string' ? shell : '/bin/sh', script: said }] : [];
  });
  return typeof preGenCommand === 'string' ? [{ shell: '/bin/sh', script: preGenCommand }, ...scripts] : scripts;
}

/**
 * Parses the targets of an XcodeGen `project.yml` (strictly read-only). `include` files aren't followed.
 */
export function parseXcodeGenTargets(
  projectYaml: string,
  projectRootDir: string
): ParsedXcodeTargetsResult {
  const rootDir = path.resolve(projectRootDir);
  const spec = asMap(Bun.YAML.parse(projectYaml));
  const templates = asMap(spec.targetTemplates);
  const withTemplates = (value: unknown): YamlMap =>
    asMap(
      asList(asMap(value).templates).reduceRight(
        (merged, name) => mergeYaml(withTemplates(templates[String(name)]), merged),
        value
      )
    );

  const { settingPresets = 'all' } = asMap(spec.options);
  const projectSettings = [
    readXcodeGenConfigFile(spec.configFiles, rootDir),
    readXcodeGenSettings(spec, spec.settings),
  ].reduce(mergeBuildSettings, settingPresets === 'all' || settingPresets === 'project' ? XCODEGEN_DEBUG_PRESET : {});
  const targets = Object.entries(asMap(spec.targets)).map(([name, value]): ParsedXcodeTarget => {
    const target = withTemplates(value);
    const productType = `com.apple.product-type.${String(target.type ?? '')}`;
    const sdkRoots = asList(target.platform).flatMap(
      (platform) => XCODEGEN_PLATFORM_SDKS[String(platform)] ?? []
    );
    const sourceFiles = asList(target.sources).flatMap((source) => {
      const { path: sourcePath, excludes } =
        typeof source === 'string' ? { path: source, excludes: [] } : asMap(source);
      if (typeof sourcePath !== 'string') return [];
      const fullPath = path.resolve(rootDir, sourcePath);
      if (fullPath.endsWith('.swift')) return fs.existsSync(fullPath) ? [fullPath] : [];
      const excluded = asList(excludes).map((pattern) => new Bun.Glob(String(pattern)));
      return collectSwiftFilesInDir(fullPath).filter((file) => {
        const relative = path.relative(fullPath, file);
        return !excluded.some((glob) => glob.match(relative));
      });
    });
    const listedSources = asList(target.sources).flatMap((source): ListedSource[] => {
      const { path: name, buildPhase, optional } = typeof source === 'string' ? asMap({ path: source }) : asMap(source);
      if (typeof name !== 'string') return [];
      const isResource = buildPhase === 'resources' || (buildPhase === undefined && name.endsWith('.xcassets'));
      return [{ name, path: path.resolve(rootDir, name), isResource, isOptional: optional === true }];
    });
    return {
      id: name,
      name,
      productName: name,
      productType,
      listedSources,
      prebuildCommands: readPrebuildCommands(spec, target, rootDir),
      ...(target.info ? { infoProperties: { ...XCODEGEN_INFO_DEFAULTS, ...asMap(asMap(target.info).properties) } } : {}),
      kind: classifyXcodeTarget(productType, name, sdkRoots),
      sourceFiles: Array.from(new Set(sourceFiles)).sort((a, b) => a.localeCompare(b)),
      synchronizedDirs: [],
      buildSettings: [
        readXcodeGenConfigFile(target.configFiles, rootDir),
        readXcodeGenSettings(spec, target.settings),
      ].reduce(mergeBuildSettings, projectSettings),
      linkedFiles: asList(target.dependencies).flatMap((dependency) => {
        const { framework } = asMap(dependency);
        return typeof framework === 'string' ? [path.resolve(rootDir, framework)] : [];
      }),
      packageProducts: asList(target.dependencies).flatMap((dependency) => {
        const { package: name, product, products } = asMap(dependency);
        if (typeof name !== 'string') return [];
        const named = asList(products ?? product);
        return (named.length > 0 ? named : [name]).map((one) => ({ package: name, product: String(one) }));
      }),
    };
  });
  return separatePrimaryAppTarget(targets);
}

/** A package of an XcodeGen `project.yml`, with its fields as written. */
export interface XcodeGenPackage {
  name: string;
  /** Address of a remote package. */
  url?: string;
  /** Folder of a local package. */
  path?: string;
  traits?: string[];
  fields: Record<string, string>;
}

export function parseXcodeGenPackages(projectYaml: string): XcodeGenPackage[] {
  return Object.entries(asMap(asMap(Bun.YAML.parse(projectYaml)).packages)).map(([name, value]) => {
    const { traits, ...rest } = asMap(value);
    const fields = Object.fromEntries(Object.entries(rest).map(([key, field]) => [key, String(field)]));
    const url = fields.url ?? (fields.github ? `https://github.com/${fields.github}` : undefined);
    return { name, url, path: fields.path, traits: traits === undefined ? undefined : asList(traits).map(String), fields };
  });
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
