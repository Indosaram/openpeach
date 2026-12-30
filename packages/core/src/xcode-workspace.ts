/**
 * Xcode Workspace (`.xcworkspace`), Scheme (`.xcscheme`), Build Configuration (`.xcconfig`),
 * `Info.plist` Variable Expansion, Carthage (`Cartfile.resolved`), Rust FFI Staticlib Discovery
 * & Wasm Build, `wasm64` Toolchain Readiness Probe, and Swift Compiler Missing-API Aggregator.
 */

import { spawnSync, type SpawnSyncReturns } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { getSwiftPmSdksDirs, type SwiftPmSdksDirsOptions } from './swift-sdk-resolver.ts';

// ---------------------------------------------------------------------------
// Shared XML helpers (pure TypeScript, zero external dependencies)
// ---------------------------------------------------------------------------

function decodeXmlEntities(raw: string): string {
  return raw
    .replace(/&#x([0-9a-fA-F]+);/g, (m, hex: string) => {
      const cp = Number.parseInt(hex, 16);
      return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : m;
    })
    .replace(/&#([0-9]+);/g, (m, dec: string) => {
      const cp = Number.parseInt(dec, 10);
      return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : m;
    })
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function parseXmlAttributes(attrSource: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRe = /([A-Za-z_][A-Za-z0-9_.:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let match: RegExpExecArray | null;
  while ((match = attrRe.exec(attrSource)) !== null) {
    const key = match[1]!;
    const val = match[2] ?? match[3] ?? '';
    attrs[key] = decodeXmlEntities(val);
  }
  return attrs;
}

function isExistingDir(p: string): boolean {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function isExistingFile(p: string): boolean {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// 1. .xcworkspace Parser
// ---------------------------------------------------------------------------

export type WorkspaceLocationScheme = 'group' | 'container' | 'absolute' | 'self' | 'developer' | 'unknown';

export type WorkspaceFileRefKind = 'xcodeproj' | 'swift-package' | 'directory' | 'file';

export interface WorkspaceFileRef {
  rawLocation: string;
  scheme: WorkspaceLocationScheme;
  relativeOrRawPath: string;
  resolvedPath: string;
  kind: WorkspaceFileRefKind;
  exists: boolean;
}

export interface ParsedXcworkspace {
  workspacePath: string;
  contentsPath: string;
  workspaceParentDir: string;
  fileRefs: WorkspaceFileRef[];
  /** Absolute paths to all referenced `.xcodeproj` directories. */
  projects: string[];
  /** Absolute paths to all referenced local SwiftPM package directories (containing `Package.swift`). */
  localPackages: string[];
}

function splitWorkspaceLocation(location: string): {
  scheme: WorkspaceLocationScheme;
  relPath: string;
} {
  const colonIdx = location.indexOf(':');
  if (colonIdx === -1) {
    return { scheme: 'group', relPath: location };
  }
  const prefix = location.slice(0, colonIdx).trim().toLowerCase();
  const relPath = location.slice(colonIdx + 1);
  if (
    prefix === 'group' ||
    prefix === 'container' ||
    prefix === 'absolute' ||
    prefix === 'self' ||
    prefix === 'developer'
  ) {
    return { scheme: prefix, relPath };
  }
  return { scheme: 'unknown', relPath: location };
}

function resolveLocationPath(
  scheme: WorkspaceLocationScheme,
  relPath: string,
  currentGroupDir: string,
  containerDir: string,
  workspaceDir: string,
): string {
  switch (scheme) {
    case 'absolute':
      return path.resolve(relPath);
    case 'container':
      return path.resolve(containerDir, relPath);
    case 'self':
      return path.resolve(workspaceDir, relPath);
    case 'group':
      return path.resolve(currentGroupDir, relPath);
    case 'developer': {
      const devDir =
        process.env.DEVELOPER_DIR ||
        (process.platform === 'darwin' ? '/Applications/Xcode.app/Contents/Developer' : workspaceDir);
      return path.resolve(devDir, relPath);
    }
    default:
      return path.resolve(currentGroupDir, relPath);
  }
}

function classifyWorkspaceRef(resolvedPath: string): { kind: WorkspaceFileRefKind; normalizedPath: string; exists: boolean } {
  if (resolvedPath.endsWith('.xcodeproj')) {
    return {
      kind: 'xcodeproj',
      normalizedPath: resolvedPath,
      exists: isExistingDir(resolvedPath),
    };
  }
  if (path.basename(resolvedPath) === 'Package.swift') {
    const pkgDir = path.dirname(resolvedPath);
    return {
      kind: 'swift-package',
      normalizedPath: pkgDir,
      exists: isExistingFile(resolvedPath),
    };
  }
  if (isExistingDir(resolvedPath)) {
    if (isExistingFile(path.join(resolvedPath, 'Package.swift'))) {
      return {
        kind: 'swift-package',
        normalizedPath: resolvedPath,
        exists: true,
      };
    }
    return {
      kind: 'directory',
      normalizedPath: resolvedPath,
      exists: true,
    };
  }
  return {
    kind: 'file',
    normalizedPath: resolvedPath,
    exists: isExistingFile(resolvedPath),
  };
}

/**
 * Parses `contents.xcworkspacedata` XML content with explicit workspace/container paths.
 */
export function parseXcworkspaceXml(
  xmlContent: string,
  workspacePath: string,
): ParsedXcworkspace {
  const normalizedWorkspacePath = path.resolve(workspacePath);
  const isDataFile = path.basename(normalizedWorkspacePath) === 'contents.xcworkspacedata';
  const workspaceDir = isDataFile ? path.dirname(normalizedWorkspacePath) : normalizedWorkspacePath;
  const contentsPath = isDataFile
    ? normalizedWorkspacePath
    : path.join(workspaceDir, 'contents.xcworkspacedata');
  const workspaceParentDir = path.dirname(workspaceDir);

  const fileRefs: WorkspaceFileRef[] = [];
  const projectSet = new Set<string>();
  const packageSet = new Set<string>();

  // Strip XML comments before scanning tags
  const cleaned = xmlContent.replace(/<!--[\s\S]*?-->/g, '');
  const tagRe = /<(\/?)(Group|FileRef)\b([^>]*?)(\/?)>/g;

  const groupDirStack: string[] = [workspaceParentDir];
  let match: RegExpExecArray | null;

  while ((match = tagRe.exec(cleaned)) !== null) {
    const isClosing = match[1] === '/';
    const tagName = match[2]!;
    const attrStr = match[3] ?? '';
    const isSelfClosing = match[4] === '/';

    if (tagName === 'Group') {
      if (isClosing) {
        if (groupDirStack.length > 1) {
          groupDirStack.pop();
        }
        continue;
      }
      const attrs = parseXmlAttributes(attrStr);
      const currentBase = groupDirStack[groupDirStack.length - 1]!;
      let nextDir = currentBase;
      if (attrs.location) {
        const { scheme, relPath } = splitWorkspaceLocation(attrs.location);
        if (!(scheme === 'group' && relPath.length === 0)) {
          nextDir = resolveLocationPath(scheme, relPath, currentBase, workspaceParentDir, workspaceDir);
        }
      }
      if (!isSelfClosing) {
        groupDirStack.push(nextDir);
      }
      continue;
    }

    if (tagName === 'FileRef' && !isClosing) {
      const attrs = parseXmlAttributes(attrStr);
      const rawLocation = attrs.location;
      if (!rawLocation) continue;
      const { scheme, relPath } = splitWorkspaceLocation(rawLocation);
      const currentBase = groupDirStack[groupDirStack.length - 1]!;
      const resolvedPath = resolveLocationPath(
        scheme,
        relPath,
        currentBase,
        workspaceParentDir,
        workspaceDir,
      );
      const { kind, normalizedPath, exists } = classifyWorkspaceRef(resolvedPath);
      fileRefs.push({
        rawLocation,
        scheme,
        relativeOrRawPath: relPath,
        resolvedPath,
        kind,
        exists,
      });
      if (kind === 'xcodeproj') {
        projectSet.add(normalizedPath);
      } else if (kind === 'swift-package') {
        packageSet.add(normalizedPath);
      }
    }
  }

  return {
    workspacePath: workspaceDir,
    contentsPath,
    workspaceParentDir,
    fileRefs,
    projects: Array.from(projectSet),
    localPackages: Array.from(packageSet),
  };
}

/**
 * Parses an Xcode `.xcworkspace` bundle (or direct `contents.xcworkspacedata` path)
 * to discover all referenced `.xcodeproj` files and local SwiftPM packages.
 */
export function parseXcworkspace(workspacePath: string): ParsedXcworkspace {
  const resolved = path.resolve(workspacePath);
  const contentsPath =
    path.basename(resolved) === 'contents.xcworkspacedata'
      ? resolved
      : path.join(resolved, 'contents.xcworkspacedata');
  if (!fs.existsSync(contentsPath)) {
    throw new Error(`Xcode workspace data file not found: ${contentsPath}`);
  }
  const xml = fs.readFileSync(contentsPath, 'utf8');
  return parseXcworkspaceXml(xml, resolved);
}

// ---------------------------------------------------------------------------
// 2. .xcscheme Parser & Discovery
// ---------------------------------------------------------------------------

export interface XcodeSchemeEnvVar {
  key: string;
  value: string;
  isEnabled: boolean;
}

export interface XcodeSchemeCliArg {
  argument: string;
  isEnabled: boolean;
}

export interface XcodeSchemeRunnableReference {
  blueprintIdentifier: string | null;
  blueprintName: string;
  buildableName: string | null;
  referencedContainer: string | null;
}

export interface ParsedXcodeScheme {
  name: string;
  filePath: string | null;
  shared: boolean;
  user: string | null;
  buildConfiguration: string;
  runnableTarget: string | null;
  runnableReference: XcodeSchemeRunnableReference | null;
  environmentVariables: XcodeSchemeEnvVar[];
  enabledEnvironment: Record<string, string>;
  commandLineArguments: XcodeSchemeCliArg[];
  enabledArguments: string[];
}

function extractXmlSection(xml: string, tagName: string): { attrs: Record<string, string>; inner: string } | null {
  const openRe = new RegExp(`<${tagName}\\b([^>]*)>([\\s\\S]*?)<\\/${tagName}>`, 'i');
  const match = openRe.exec(xml);
  if (match) {
    return {
      attrs: parseXmlAttributes(match[1] ?? ''),
      inner: match[2] ?? '',
    };
  }
  const selfClosingRe = new RegExp(`<${tagName}\\b([^>]*)\\/>`, 'i');
  const scMatch = selfClosingRe.exec(xml);
  if (scMatch) {
    return {
      attrs: parseXmlAttributes(scMatch[1] ?? ''),
      inner: '',
    };
  }
  return null;
}

function parseBuildableReference(xmlFragment: string): XcodeSchemeRunnableReference | null {
  const refRe = /<BuildableReference\b([^>]*?)\/?>/i;
  const match = refRe.exec(xmlFragment);
  if (!match) return null;
  const attrs = parseXmlAttributes(match[1] ?? '');
  const blueprintName = attrs.BlueprintName ?? attrs.BuildableName ?? '';
  if (!blueprintName) return null;
  return {
    blueprintIdentifier: attrs.BlueprintIdentifier ?? null,
    blueprintName,
    buildableName: attrs.BuildableName ?? null,
    referencedContainer: attrs.ReferencedContainer ?? null,
  };
}

function parseBoolAttr(raw: string | undefined, defaultValue: boolean): boolean {
  if (raw === undefined) return defaultValue;
  const norm = raw.trim().toUpperCase();
  if (norm === 'YES' || norm === 'TRUE' || norm === '1') return true;
  if (norm === 'NO' || norm === 'FALSE' || norm === '0') return false;
  return defaultValue;
}

/**
 * Parses an Xcode `.xcscheme` XML document (or file path if `xmlOrPath` points to an existing file).
 */
export function parseXcscheme(
  xmlOrPath: string,
  filePath?: string,
): ParsedXcodeScheme {
  let xmlContent = xmlOrPath;
  let resolvedFilePath: string | null = filePath ? path.resolve(filePath) : null;
  if (!xmlOrPath.trimStart().startsWith('<') && fs.existsSync(xmlOrPath)) {
    resolvedFilePath = path.resolve(xmlOrPath);
    xmlContent = fs.readFileSync(resolvedFilePath, 'utf8');
  }

  const cleaned = xmlContent.replace(/<!--[\s\S]*?-->/g, '');
  const launchSection = extractXmlSection(cleaned, 'LaunchAction');
  const buildConfiguration = launchSection?.attrs.buildConfiguration || 'Debug';

  let runnableReference: XcodeSchemeRunnableReference | null = null;
  if (launchSection) {
    const runnableSection = extractXmlSection(launchSection.inner, 'BuildableProductRunnable');
    if (runnableSection) {
      runnableReference = parseBuildableReference(runnableSection.inner);
    }
    if (!runnableReference) {
      const macroSection = extractXmlSection(launchSection.inner, 'MacroExpansion');
      if (macroSection) {
        runnableReference = parseBuildableReference(macroSection.inner);
      }
    }
  }
  if (!runnableReference) {
    const buildAction = extractXmlSection(cleaned, 'BuildAction');
    if (buildAction) {
      const entryRe = /<BuildActionEntry\b([^>]*)>([\s\S]*?)<\/BuildActionEntry>/gi;
      let entryMatch: RegExpExecArray | null;
      while ((entryMatch = entryRe.exec(buildAction.inner)) !== null) {
        const entryAttrs = parseXmlAttributes(entryMatch[1] ?? '');
        if (parseBoolAttr(entryAttrs.buildForRunning, false)) {
          const ref = parseBuildableReference(entryMatch[2] ?? '');
          if (ref) {
            runnableReference = ref;
            break;
          }
        }
      }
    }
  }

  const environmentVariables: XcodeSchemeEnvVar[] = [];
  const enabledEnvironment: Record<string, string> = {};
  if (launchSection) {
    const envSection = extractXmlSection(launchSection.inner, 'EnvironmentVariables');
    if (envSection) {
      const envRe = /<EnvironmentVariable\b([^>]*?)\/?>/gi;
      let envMatch: RegExpExecArray | null;
      while ((envMatch = envRe.exec(envSection.inner)) !== null) {
        const attrs = parseXmlAttributes(envMatch[1] ?? '');
        if (attrs.key === undefined) continue;
        const isEnabled = parseBoolAttr(attrs.isEnabled, true);
        const value = attrs.value ?? '';
        environmentVariables.push({ key: attrs.key, value, isEnabled });
        if (isEnabled) {
          enabledEnvironment[attrs.key] = value;
        }
      }
    }
  }

  const commandLineArguments: XcodeSchemeCliArg[] = [];
  const enabledArguments: string[] = [];
  if (launchSection) {
    const argsSection = extractXmlSection(launchSection.inner, 'CommandLineArguments');
    if (argsSection) {
      const argRe = /<CommandLineArgument\b([^>]*?)\/?>/gi;
      let argMatch: RegExpExecArray | null;
      while ((argMatch = argRe.exec(argsSection.inner)) !== null) {
        const attrs = parseXmlAttributes(argMatch[1] ?? '');
        if (attrs.argument === undefined) continue;
        const isEnabled = parseBoolAttr(attrs.isEnabled, true);
        commandLineArguments.push({ argument: attrs.argument, isEnabled });
        if (isEnabled) {
          enabledArguments.push(attrs.argument);
        }
      }
    }
  }

  let shared = true;
  let user: string | null = null;
  if (resolvedFilePath) {
    const normalizedSlashes = resolvedFilePath.replace(/\\/g, '/');
    const userMatch = /\/xcuserdata\/([^/]+)\.xcuserdatad\/xcschemes\//.exec(normalizedSlashes)
      ?? /\/xcuserdata\/([^/]+)\/xcschemes\//.exec(normalizedSlashes);
    if (userMatch) {
      shared = false;
      user = userMatch[1]!;
    } else if (normalizedSlashes.includes('/xcshareddata/xcschemes/')) {
      shared = true;
    }
  }

  const name = resolvedFilePath
    ? path.basename(resolvedFilePath, '.xcscheme')
    : (runnableReference?.blueprintName ?? 'UnnamedScheme');

  return {
    name,
    filePath: resolvedFilePath,
    shared,
    user,
    buildConfiguration,
    runnableTarget: runnableReference?.blueprintName ?? null,
    runnableReference,
    environmentVariables,
    enabledEnvironment,
    commandLineArguments,
    enabledArguments,
  };
}

function collectSchemesFromContainer(containerDir: string, seenPaths: Set<string>, out: ParsedXcodeScheme[]): void {
  const sharedDir = path.join(containerDir, 'xcshareddata', 'xcschemes');
  if (isExistingDir(sharedDir)) {
    for (const entry of fs.readdirSync(sharedDir).sort((a, b) => a.localeCompare(b))) {
      if (!entry.endsWith('.xcscheme')) continue;
      const full = path.resolve(sharedDir, entry);
      if (seenPaths.has(full)) continue;
      seenPaths.add(full);
      out.push(parseXcscheme(full));
    }
  }

  const userDataDir = path.join(containerDir, 'xcuserdata');
  if (isExistingDir(userDataDir)) {
    for (const userEntry of fs.readdirSync(userDataDir).sort((a, b) => a.localeCompare(b))) {
      const userSchemesDir = path.join(userDataDir, userEntry, 'xcschemes');
      if (!isExistingDir(userSchemesDir)) continue;
      for (const entry of fs.readdirSync(userSchemesDir).sort((a, b) => a.localeCompare(b))) {
        if (!entry.endsWith('.xcscheme')) continue;
        const full = path.resolve(userSchemesDir, entry);
        if (seenPaths.has(full)) continue;
        seenPaths.add(full);
        out.push(parseXcscheme(full));
      }
    }
  }
}

/**
 * Discovers and parses all `.xcscheme` files under `xcshareddata/xcschemes/*.xcscheme`
 * and `xcuserdata/<user>/xcschemes/*.xcscheme` for one or more `.xcworkspace`,
 * `.xcodeproj`, or project root directories.
 */
export function discoverXcodeSchemes(containerPaths: string | readonly string[]): ParsedXcodeScheme[] {
  const inputs = Array.isArray(containerPaths) ? containerPaths : [containerPaths];
  const containerQueue: string[] = [];
  const visitedContainers = new Set<string>();

  const enqueueContainer = (p: string) => {
    const resolved = path.resolve(p);
    if (!visitedContainers.has(resolved) && isExistingDir(resolved)) {
      visitedContainers.add(resolved);
      containerQueue.push(resolved);
    }
  };

  for (const input of inputs) {
    const resolved = path.resolve(input);
    if (!isExistingDir(resolved)) continue;
    if (resolved.endsWith('.xcworkspace')) {
      enqueueContainer(resolved);
      if (isExistingFile(path.join(resolved, 'contents.xcworkspacedata'))) {
        try {
          const parsed = parseXcworkspace(resolved);
          for (const proj of parsed.projects) {
            enqueueContainer(proj);
          }
        } catch {
          // Ignore unreadable workspace data
        }
      }
    } else if (resolved.endsWith('.xcodeproj')) {
      enqueueContainer(resolved);
    } else {
      // Plain directory: inspect any top-level .xcworkspace and .xcodeproj bundles
      for (const entry of fs.readdirSync(resolved).sort((a, b) => a.localeCompare(b))) {
        const child = path.join(resolved, entry);
        if (entry.endsWith('.xcworkspace') && isExistingDir(child)) {
          enqueueContainer(child);
          if (isExistingFile(path.join(child, 'contents.xcworkspacedata'))) {
            try {
              const parsed = parseXcworkspace(child);
              for (const proj of parsed.projects) {
                enqueueContainer(proj);
              }
            } catch {
              // Ignore
            }
          }
        } else if (entry.endsWith('.xcodeproj') && isExistingDir(child)) {
          enqueueContainer(child);
        }
      }
    }
  }

  const seenSchemeFiles = new Set<string>();
  const schemes: ParsedXcodeScheme[] = [];
  for (const container of containerQueue) {
    collectSchemesFromContainer(container, seenSchemeFiles, schemes);
  }

  // Deterministic ordering: shared schemes before user schemes, then by name
  schemes.sort((a, b) => {
    if (a.shared !== b.shared) return a.shared ? -1 : 1;
    return a.name.localeCompare(b.name);
  });

  return schemes;
}

// ---------------------------------------------------------------------------
// 3. .xcconfig Parser & Build Settings Resolver
// ---------------------------------------------------------------------------

export interface XcconfigCondition {
  dimension: string;
  pattern: string;
}

export interface XcconfigAssignment {
  key: string;
  conditions: XcconfigCondition[];
  rawValue: string;
  filePath: string | null;
  line: number;
}

export interface ParsedXcconfig {
  filePath: string | null;
  assignments: XcconfigAssignment[];
  includedFiles: string[];
  warnings: string[];
  errors: string[];
}

export interface ParseXcconfigOptions {
  baseDir?: string;
  searchDirs?: readonly string[];
  /** If true, missing non-optional `#include` throws instead of only recording in `errors`. */
  strict?: boolean;
}

export interface XcodeBuildSettingsContext {
  sdk?: string;
  config?: string;
  arch?: string;
  variant?: string;
}

export interface ResolveXcodeBuildSettingsOptions {
  xcconfigPaths?: readonly string[];
  parsedConfigs?: readonly ParsedXcconfig[];
  baseSettings?: Record<string, string>;
  context?: XcodeBuildSettingsContext;
  projectDir?: string;
  searchDirs?: readonly string[];
}

export interface ResolvedXcodeBuildSettings {
  settings: Record<string, string>;
  rawSettings: Record<string, string>;
  swiftActiveCompilationConditions: string[];
  otherSwiftFlags: string[];
  swiftDefines: string[];
  otherLdFlags: string[];
  linkedLibraries: string[];
  bridgingHeader: string | null;
  headerSearchPaths: string[];
  librarySearchPaths: string[];
  includedFiles: string[];
  warnings: string[];
  errors: string[];
}

function stripXcconfigLineComment(line: string): string {
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]!;
    if (ch === '"' && line[i - 1] !== '\\') {
      inQuotes = !inQuotes;
      continue;
    }
    if (!inQuotes && ch === '/' && line[i + 1] === '/') {
      return line.slice(0, i);
    }
  }
  return line;
}

function resolveIncludePath(
  includeTarget: string,
  currentDir: string,
  searchDirs: readonly string[],
): string | null {
  if (path.isAbsolute(includeTarget)) {
    return isExistingFile(includeTarget) ? path.resolve(includeTarget) : null;
  }
  const candidates = [path.resolve(currentDir, includeTarget)];
  for (const dir of searchDirs) {
    candidates.push(path.resolve(dir, includeTarget));
  }
  for (const candidate of candidates) {
    if (isExistingFile(candidate)) return candidate;
  }
  return null;
}

function parseConditionQualifiers(rawKey: string): { key: string; conditions: XcconfigCondition[] } | null {
  const bracketIdx = rawKey.indexOf('[');
  if (bracketIdx === -1) {
    const key = rawKey.trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) return null;
    return { key, conditions: [] };
  }

  const key = rawKey.slice(0, bracketIdx).trim();
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) return null;

  const rest = rawKey.slice(bracketIdx).trim();
  const conditions: XcconfigCondition[] = [];
  const condRe = /\[\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*([^\]]+)\]/g;
  let consumed = 0;
  let match: RegExpExecArray | null;
  while ((match = condRe.exec(rest)) !== null) {
    if (match.index !== consumed && rest.slice(consumed, match.index).trim().length > 0) {
      return null;
    }
    conditions.push({
      dimension: match[1]!.trim().toLowerCase(),
      pattern: match[2]!.trim(),
    });
    consumed = condRe.lastIndex;
  }
  if (rest.slice(consumed).trim().length > 0) return null;
  return { key, conditions };
}

function parseXcconfigInternal(
  content: string,
  filePath: string | null,
  currentDir: string,
  searchDirs: readonly string[],
  activeStack: Set<string>,
  strict: boolean,
  out: ParsedXcconfig,
): void {
  const lines = content.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const lineNo = i + 1;
    const withoutComment = stripXcconfigLineComment(lines[i]!).trim();
    if (withoutComment.length === 0) continue;

    // Handle #include "..." and #include? "..."
    const includeMatch = /^#include(\?)?\s+"([^"]+)"\s*$/.exec(withoutComment)
      ?? /^#include(\?)?\s+<([^>]+)>\s*$/.exec(withoutComment);
    if (includeMatch) {
      const isOptional = includeMatch[1] === '?';
      const target = includeMatch[2]!.trim();
      const resolved = resolveIncludePath(target, currentDir, searchDirs);
      if (!resolved) {
        if (!isOptional) {
          const errMsg = `${filePath ?? '<memory>'}:${lineNo}: required #include "${target}" not found`;
          out.errors.push(errMsg);
          if (strict) {
            throw new Error(errMsg);
          }
        }
        continue;
      }
      if (activeStack.has(resolved)) {
        out.warnings.push(`${filePath ?? '<memory>'}:${lineNo}: skipping cyclic #include "${resolved}"`);
        continue;
      }
      activeStack.add(resolved);
      if (!out.includedFiles.includes(resolved)) {
        out.includedFiles.push(resolved);
      }
      try {
        const childContent = fs.readFileSync(resolved, 'utf8');
        parseXcconfigInternal(
          childContent,
          resolved,
          path.dirname(resolved),
          searchDirs,
          activeStack,
          strict,
          out,
        );
      } finally {
        activeStack.delete(resolved);
      }
      continue;
    }

    // Parse KEY[cond=val] = VALUE — find first '=' outside square brackets '[...]'
    let eqIdx = -1;
    let bracketDepth = 0;
    for (let j = 0; j < withoutComment.length; j += 1) {
      const ch = withoutComment[j]!;
      if (ch === '[') bracketDepth += 1;
      else if (ch === ']' && bracketDepth > 0) bracketDepth -= 1;
      else if (ch === '=' && bracketDepth === 0) {
        eqIdx = j;
        break;
      }
    }
    if (eqIdx === -1) {
      out.warnings.push(`${filePath ?? '<memory>'}:${lineNo}: ignoring malformed xcconfig line`);
      continue;
    }
    const lhs = withoutComment.slice(0, eqIdx).trim();
    let rhs = withoutComment.slice(eqIdx + 1).trim();
    // Strip trailing semicolon (Xcode permits optional `;` at end of line)
    if (rhs.endsWith(';')) {
      rhs = rhs.slice(0, -1).trim();
    }

    const parsedKey = parseConditionQualifiers(lhs);
    if (!parsedKey) {
      out.warnings.push(`${filePath ?? '<memory>'}:${lineNo}: invalid build setting key "${lhs}"`);
      continue;
    }

    out.assignments.push({
      key: parsedKey.key,
      conditions: parsedKey.conditions,
      rawValue: rhs,
      filePath,
      line: lineNo,
    });
  }
}

/**
 * Parses an `.xcconfig` file (or raw `.xcconfig` text content) including `#include`
 * and `#include?` directives, conditional assignments, and `KEY = VALUE` entries.
 */
export function parseXcconfig(
  filePathOrContent: string,
  options: ParseXcconfigOptions = {},
): ParsedXcconfig {
  const isFilePath = !filePathOrContent.includes('\n') && isExistingFile(filePathOrContent);
  const resolvedPath = isFilePath ? path.resolve(filePathOrContent) : null;
  const content = resolvedPath ? fs.readFileSync(resolvedPath, 'utf8') : filePathOrContent;
  const baseDir = resolvedPath
    ? path.dirname(resolvedPath)
    : path.resolve(options.baseDir ?? process.cwd());
  const searchDirs = options.searchDirs ?? [];

  const result: ParsedXcconfig = {
    filePath: resolvedPath,
    assignments: [],
    includedFiles: resolvedPath ? [resolvedPath] : [],
    warnings: [],
    errors: [],
  };

  const activeStack = new Set<string>();
  if (resolvedPath) activeStack.add(resolvedPath);

  parseXcconfigInternal(
    content,
    resolvedPath,
    baseDir,
    searchDirs,
    activeStack,
    Boolean(options.strict),
    result,
  );

  return result;
}

function globMatches(pattern: string, value: string): boolean {
  const escaped = pattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*')
    .replace(/\?/g, '.');
  return new RegExp(`^${escaped}$`, 'i').test(value);
}

function conditionsMatch(
  conditions: readonly XcconfigCondition[],
  ctx: Required<XcodeBuildSettingsContext>,
): boolean {
  for (const cond of conditions) {
    let actual: string;
    switch (cond.dimension) {
      case 'sdk':
        actual = ctx.sdk;
        break;
      case 'config':
      case 'configuration':
        actual = ctx.config;
        break;
      case 'arch':
        actual = ctx.arch;
        break;
      case 'variant':
        actual = ctx.variant;
        break;
      default:
        return false;
    }
    if (!globMatches(cond.pattern, actual)) {
      return false;
    }
  }
  return true;
}

function applyXcodeVariableModifier(value: string, modifier: string): string {
  switch (modifier.toLowerCase()) {
    case 'rfc1034identifier':
      return value.replace(/[^A-Za-z0-9-]/g, '-');
    case 'c99extidentifier':
      return value.replace(/[^A-Za-z0-9_]/g, '_');
    case 'lower':
      return value.toLowerCase();
    case 'upper':
      return value.toUpperCase();
    default:
      return value;
  }
}

function expandBuildSettingValue(
  raw: string,
  settings: Record<string, string>,
  stack: Set<string>,
  depth = 0,
): string {
  let current = raw;
  let iter = depth;
  while (iter < 16) {
    let changed = false;
    const next = current.replace(
      /\$\(([^()$]+)\)|\$\{([^{}$]+)\}/g,
      (_match, parenExpr?: string, braceExpr?: string) => {
        changed = true;
        const expr = (parenExpr ?? braceExpr ?? '').trim();
        if (!expr) return '';
        const colonIdx = expr.indexOf(':');
        const varName = colonIdx === -1 ? expr : expr.slice(0, colonIdx).trim();
        const modifier = colonIdx === -1 ? null : expr.slice(colonIdx + 1).trim();

        if (stack.has(varName)) return '';
        const found = settings[varName];
        if (found === undefined) return '';

        stack.add(varName);
        const expanded = expandBuildSettingValue(found, settings, stack, iter + 1);
        stack.delete(varName);
        return modifier ? applyXcodeVariableModifier(expanded, modifier) : expanded;
      },
    );
    current = next;
    if (!changed) break;
    iter += 1;
  }
  return current;
}

function tokenizeBuildFlagList(raw: string | undefined): string[] {
  if (!raw) return [];
  const tokens: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]!;
    if (quote) {
      if (ch === '\\' && i + 1 < raw.length) {
        current += raw[i + 1]!;
        i += 1;
        continue;
      }
      if (ch === quote) {
        quote = null;
        continue;
      }
      current += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (current.length > 0) {
        tokens.push(current);
        current = '';
      }
      continue;
    }
    current += ch;
  }
  if (current.length > 0) tokens.push(current);
  return tokens;
}

function extractSwiftDefinesFromFlags(flags: readonly string[]): string[] {
  const defines: string[] = [];
  for (let i = 0; i < flags.length; i += 1) {
    const token = flags[i]!;
    if (token === '-D' && i + 1 < flags.length) {
      defines.push(flags[i + 1]!);
      i += 1;
    } else if (token.startsWith('-D') && token.length > 2) {
      defines.push(token.slice(2));
    }
  }
  return defines;
}

function extractLinkedLibrariesFromLdFlags(flags: readonly string[]): string[] {
  const libs: string[] = [];
  for (let i = 0; i < flags.length; i += 1) {
    const token = flags[i]!;
    if (token === '-l' && i + 1 < flags.length) {
      libs.push(flags[i + 1]!);
      i += 1;
    } else if (token.startsWith('-l') && token.length > 2) {
      libs.push(token.slice(2));
    }
  }
  return Array.from(new Set(libs));
}

/**
 * Resolves Xcode build settings across base settings and one or more `.xcconfig` files,
 * handling `#include`/`#include?`, conditional qualifiers (`[sdk=iphonesimulator*]`,
 * `[config=Debug]`), `$(inherited)`, and recursive variable expansion.
 */
export function resolveXcodeBuildSettings(
  options: ResolveXcodeBuildSettingsOptions = {},
): ResolvedXcodeBuildSettings {
  const context: Required<XcodeBuildSettingsContext> = {
    sdk: options.context?.sdk ?? 'iphonesimulator',
    config: options.context?.config ?? 'Debug',
    arch: options.context?.arch ?? 'arm64',
    variant: options.context?.variant ?? 'normal',
  };

  const rawSettings: Record<string, string> = {};
  if (options.projectDir) {
    const absProjectDir = path.resolve(options.projectDir);
    rawSettings.SRCROOT = absProjectDir;
    rawSettings.PROJECT_DIR = absProjectDir;
  }
  rawSettings.CONFIGURATION = context.config;
  rawSettings.SDK_NAME = context.sdk;
  rawSettings.CURRENT_ARCH = context.arch;

  if (options.baseSettings) {
    for (const [k, v] of Object.entries(options.baseSettings)) {
      rawSettings[k] = v;
    }
  }

  const parsedConfigs: ParsedXcconfig[] = [];
  for (const cfgPath of options.xcconfigPaths ?? []) {
    parsedConfigs.push(parseXcconfig(cfgPath, { searchDirs: options.searchDirs }));
  }
  for (const parsed of options.parsedConfigs ?? []) {
    parsedConfigs.push(parsed);
  }

  const includedFiles: string[] = [];
  const warnings: string[] = [];
  const errors: string[] = [];

  for (const parsed of parsedConfigs) {
    for (const inc of parsed.includedFiles) {
      if (!includedFiles.includes(inc)) includedFiles.push(inc);
    }
    warnings.push(...parsed.warnings);
    errors.push(...parsed.errors);

    // Apply unconditional assignments first, then conditional ones by specificity within
    // the same config layer (preserving order for equal specificity), while honoring $(inherited)
    const matching = parsed.assignments
      .map((a, idx) => ({ a, idx }))
      .filter(({ a }) => conditionsMatch(a.conditions, context));

    matching.sort((x, y) => {
      if (x.a.conditions.length !== y.a.conditions.length) {
        return x.a.conditions.length - y.a.conditions.length;
      }
      return x.idx - y.idx;
    });

    for (const { a } of matching) {
      const inherited = rawSettings[a.key] ?? '';
      const withInherited = a.rawValue.replace(
        /\$\(\s*inherited\s*\)|\$\{\s*inherited\s*\}/g,
        () => inherited,
      );
      rawSettings[a.key] = withInherited.trim();
    }
  }

  const settings: Record<string, string> = {};
  for (const [key, rawVal] of Object.entries(rawSettings)) {
    settings[key] = expandBuildSettingValue(rawVal, rawSettings, new Set([key])).trim();
  }

  const swiftActiveCompilationConditions = tokenizeBuildFlagList(
    settings.SWIFT_ACTIVE_COMPILATION_CONDITIONS,
  );
  const otherSwiftFlags = tokenizeBuildFlagList(settings.OTHER_SWIFT_FLAGS);
  const swiftDefines = Array.from(
    new Set([
      ...swiftActiveCompilationConditions,
      ...extractSwiftDefinesFromFlags(otherSwiftFlags),
    ]),
  );

  const otherLdFlags = tokenizeBuildFlagList(settings.OTHER_LDFLAGS);
  const linkedLibraries = extractLinkedLibrariesFromLdFlags(otherLdFlags);

  const rawBridgingHeader = settings.SWIFT_OBJC_BRIDGING_HEADER?.trim() || null;
  let bridgingHeader = rawBridgingHeader;
  if (rawBridgingHeader && !path.isAbsolute(rawBridgingHeader)) {
    const baseRoot = settings.SRCROOT || settings.PROJECT_DIR || options.projectDir;
    if (baseRoot) {
      bridgingHeader = path.resolve(baseRoot, rawBridgingHeader);
    }
  }

  const headerSearchPaths = tokenizeBuildFlagList(settings.HEADER_SEARCH_PATHS);
  const librarySearchPaths = tokenizeBuildFlagList(settings.LIBRARY_SEARCH_PATHS);

  return {
    settings,
    rawSettings,
    swiftActiveCompilationConditions,
    otherSwiftFlags,
    swiftDefines,
    otherLdFlags,
    linkedLibraries,
    bridgingHeader,
    headerSearchPaths,
    librarySearchPaths,
    includedFiles,
    warnings,
    errors,
  };
}

// ---------------------------------------------------------------------------
// 4. Info.plist Variable Expansion
// ---------------------------------------------------------------------------

/**
 * Expands `$(SETTING)` and `${SETTING}` build setting references inside an `Info.plist`
 * string or nested plist dictionary/array against resolved build settings.
 * Undefined variables expand to `""` (empty string), matching Xcode's behavior.
 */
export function expandInfoPlistVariables(
  input: string,
  settings: Record<string, string>,
): string;
export function expandInfoPlistVariables<T extends Record<string, unknown> | unknown[]>(
  input: T,
  settings: Record<string, string>,
): T;
export function expandInfoPlistVariables(
  input: unknown,
  settings: Record<string, string>,
): unknown {
  if (typeof input === 'string') {
    return expandBuildSettingValue(input, settings, new Set());
  }
  if (Array.isArray(input)) {
    return input.map((item) => expandInfoPlistVariables(item as string, settings));
  }
  if (input && typeof input === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(input as Record<string, unknown>)) {
      out[key] = expandInfoPlistVariables(val as string, settings);
    }
    return out;
  }
  return input;
}

// ---------------------------------------------------------------------------
// 5. Carthage Discovery (`Cartfile.resolved` & `Carthage/Build`)
// ---------------------------------------------------------------------------

export interface CartfileResolvedEntry {
  origin: 'github' | 'git' | 'binary';
  repository: string;
  name: string;
  version: string;
  line: number;
}

export interface CarthagePrebuiltFramework {
  name: string;
  kind: 'xcframework' | 'framework';
  platform: string | null;
  path: string;
}

export interface ParsedCarthageResult {
  cartfileResolvedPath: string | null;
  entries: CartfileResolvedEntry[];
  buildDir: string | null;
  prebuiltFrameworks: CarthagePrebuiltFramework[];
  warnings: string[];
}

export function parseCartfileResolvedContent(content: string): {
  entries: CartfileResolvedEntry[];
  warnings: string[];
} {
  const entries: CartfileResolvedEntry[] = [];
  const warnings: string[] = [];
  const lines = content.split(/\r?\n/);

  for (let i = 0; i < lines.length; i += 1) {
    const lineNo = i + 1;
    const stripped = lines[i]!.replace(/#.*$/, '').trim();
    if (!stripped) continue;

    const match = /^(github|git|binary)\s+"([^"]+)"\s+"([^"]+)"$/.exec(stripped);
    if (!match) {
      warnings.push(`Cartfile.resolved:${lineNo}: unrecognized entry "${stripped}"`);
      continue;
    }

    const origin = match[1] as 'github' | 'git' | 'binary';
    const repository = match[2]!;
    const version = match[3]!;
    const repoLeaf = repository
      .replace(/\.git$/i, '')
      .replace(/\.json$/i, '')
      .split('/')
      .filter(Boolean)
      .pop() ?? repository;

    entries.push({
      origin,
      repository,
      name: repoLeaf,
      version,
      line: lineNo,
    });
  }

  return { entries, warnings };
}

function scanCarthageBuildDir(buildDir: string): CarthagePrebuiltFramework[] {
  if (!isExistingDir(buildDir)) return [];
  const frameworks: CarthagePrebuiltFramework[] = [];

  const scanLevel = (dir: string, platform: string | null) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(dir, entry.name);
      if (!entry.isDirectory()) continue;
      if (entry.name.endsWith('.xcframework')) {
        frameworks.push({
          name: entry.name.slice(0, -'.xcframework'.length),
          kind: 'xcframework',
          platform,
          path: path.resolve(full),
        });
      } else if (entry.name.endsWith('.framework')) {
        frameworks.push({
          name: entry.name.slice(0, -'.framework'.length),
          kind: 'framework',
          platform,
          path: path.resolve(full),
        });
      } else if (platform === null && !entry.name.startsWith('.')) {
        // Platform subdir like Carthage/Build/iOS or Carthage/Build/Mac
        scanLevel(full, entry.name);
      }
    }
  };

  scanLevel(buildDir, null);
  return frameworks;
}

/**
 * Parses `Cartfile.resolved` (`github` / `git` / `binary` pinned dependencies)
 * and scans `Carthage/Build` for prebuilt `.xcframework` / `.framework` artifacts.
 */
export function parseCartfileResolved(projectDirOrFile: string): ParsedCarthageResult {
  const resolved = path.resolve(projectDirOrFile);
  let projectDir: string;
  let cartfilePath: string | null;

  if (isExistingFile(resolved)) {
    cartfilePath = resolved;
    projectDir = path.dirname(resolved);
  } else {
    projectDir = resolved;
    const candidate = path.join(projectDir, 'Cartfile.resolved');
    cartfilePath = isExistingFile(candidate) ? candidate : null;
  }

  const parsed = cartfilePath
    ? parseCartfileResolvedContent(fs.readFileSync(cartfilePath, 'utf8'))
    : { entries: [], warnings: [] };

  const buildDirCandidate = path.join(projectDir, 'Carthage', 'Build');
  const buildDir = isExistingDir(buildDirCandidate) ? buildDirCandidate : null;
  const prebuiltFrameworks = buildDir ? scanCarthageBuildDir(buildDir) : [];

  return {
    cartfileResolvedPath: cartfilePath,
    entries: parsed.entries,
    buildDir,
    prebuiltFrameworks,
    warnings: parsed.warnings,
  };
}

// ---------------------------------------------------------------------------
// 6. Rust FFI Crate Discovery & Wasm Builder
// ---------------------------------------------------------------------------

export interface PrebuiltRustWasmArchive {
  target: 'wasm64-wasip1' | 'wasm32-wasip1' | 'wasm32-unknown-unknown';
  path: string;
}

export interface DiscoveredRustFfiCrate {
  packageName: string;
  libraryName: string;
  manifestPath: string;
  crateDir: string;
  crateTypes: string[];
  linkedFlagName: string;
  hasCargoLock: boolean;
  cargoLockPath: string | null;
  lockfileError: string | null;
  bridgingHeaderPath: string | null;
  bridgingHeaderIncludes: string[];
  prebuiltArchives: PrebuiltRustWasmArchive[];
}

export interface DiscoverRustFfiOptions {
  projectDir: string;
  linkedLibraries?: readonly string[];
  otherLdFlags?: readonly string[];
  bridgingHeader?: string | null;
  librarySearchPaths?: readonly string[];
}

export interface DiscoverRustFfiResult {
  crates: DiscoveredRustFfiCrate[];
  unmatchedLibraries: string[];
  errors: string[];
}

export interface BuildRustFfiOptions {
  target?: 'wasm32-wasip1' | 'wasm32-unknown-unknown' | 'wasm64-wasip1';
  profile?: 'release' | 'debug';
  preferPrebuilt?: boolean;
  cargoBin?: string;
  /** Optional custom runner for deterministic unit testing. */
  spawnSyncFn?: typeof spawnSync;
}

export type BuildRustFfiResult =
  | {
      ok: true;
      libraryName: string;
      target: string;
      archivePath: string;
      prebuilt: boolean;
      command?: string[];
    }
  | {
      ok: false;
      code: 'INVALID_LIBRARY_NAME' | 'MISSING_CARGO_LOCK' | 'CARGO_BUILD_FAILED' | 'ARCHIVE_NOT_FOUND';
      libraryName: string;
      error: string;
      command?: string[];
      stderr?: string;
    };

const RUST_LIBRARY_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

function normalizeRustLibName(name: string): string {
  return name.trim().replace(/-/g, '_');
}

function isValidRustLibraryName(name: string): boolean {
  return RUST_LIBRARY_NAME_RE.test(name);
}

function resolveProjectRealDir(projectDir: string): string {
  const abs = path.resolve(projectDir);
  try {
    return fs.realpathSync(abs);
  } catch {
    return abs;
  }
}

function isRealPathWithinRoot(candidatePath: string, rootRealDir: string): boolean {
  try {
    const candidateReal = fs.realpathSync(candidatePath);
    return candidateReal === rootRealDir || candidateReal.startsWith(rootRealDir + path.sep);
  } catch {
    return false;
  }
}

function parseCargoTomlSummary(content: string): {
  packageName: string | null;
  libName: string | null;
  crateTypes: string[];
  isWorkspace: boolean;
} {
  let section = '';
  let packageName: string | null = null;
  let libName: string | null = null;
  let crateTypes: string[] = [];
  let isWorkspace = false;

  const lines = content.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!.replace(/#.*$/, '').trim();
    if (!line) continue;

    const sectionMatch = /^\[([^\]]+)\]$/.exec(line);
    if (sectionMatch) {
      section = sectionMatch[1]!.trim();
      if (section === 'workspace') isWorkspace = true;
      continue;
    }

    if (section === 'package') {
      const nameMatch = /^name\s*=\s*"([^"]+)"$/.exec(line);
      if (nameMatch) packageName = nameMatch[1]!;
    } else if (section === 'lib') {
      const nameMatch = /^name\s*=\s*"([^"]+)"$/.exec(line);
      if (nameMatch) libName = nameMatch[1]!;

      const crateTypeMatch = /^crate-type\s*=\s*\[([^\]]*)\]$/.exec(line);
      if (crateTypeMatch) {
        crateTypes = Array.from(crateTypeMatch[1]!.matchAll(/"([^"]+)"/g)).map((m) => m[1]!);
      }
    }
  }

  return { packageName, libName, crateTypes, isWorkspace };
}

function findCargoTomls(rootDir: string): string[] {
  const results: string[] = [];
  const skipDirs = new Set(['target', '.git', 'node_modules', '.build', 'DerivedData', 'Pods', 'Carthage']);

  const walk = (dir: string, depth: number) => {
    if (depth > 6) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (skipDirs.has(entry.name) || entry.name.endsWith('.xcodeproj') || entry.name.endsWith('.xcworkspace')) {
          continue;
        }
        walk(full, depth + 1);
      } else if (entry.isFile() && entry.name === 'Cargo.toml') {
        results.push(path.resolve(full));
      }
    }
  };

  walk(path.resolve(rootDir), 0);
  return results;
}

function findCargoLockForCrate(crateDir: string, projectDir: string): string | null {
  let cur = path.resolve(crateDir);
  const stopDir = path.resolve(projectDir);
  while (true) {
    const candidate = path.join(cur, 'Cargo.lock');
    if (isExistingFile(candidate)) return candidate;
    if (cur === stopDir) break;
    const parent = path.dirname(cur);
    if (parent === cur) break;
    // Also stop if we left stopDir hierarchy
    if (!cur.startsWith(stopDir + path.sep)) break;
    cur = parent;
  }
  return null;
}

function parseBridgingHeaderIncludes(bridgingHeaderPath: string | null): string[] {
  if (!bridgingHeaderPath || !isExistingFile(bridgingHeaderPath)) return [];
  const content = fs.readFileSync(bridgingHeaderPath, 'utf8');
  const includes: string[] = [];
  const re = /^\s*#(?:include|import)\s+["<]([^">]+)[">]/gm;
  let match: RegExpExecArray | null;
  while ((match = re.exec(content)) !== null) {
    includes.push(match[1]!);
  }
  return includes;
}

function findPrebuiltWasmArchives(
  libraryName: string,
  crateDir: string,
  projectDir: string,
  cargoLockPath: string | null,
  librarySearchPaths: readonly string[],
): PrebuiltRustWasmArchive[] {
  if (!isValidRustLibraryName(libraryName)) return [];
  const archiveFile = `lib${libraryName}.a`;
  const targets: Array<'wasm64-wasip1' | 'wasm32-wasip1' | 'wasm32-unknown-unknown'> = [
    'wasm64-wasip1',
    'wasm32-wasip1',
    'wasm32-unknown-unknown',
  ];
  const projectRealDir = resolveProjectRealDir(projectDir);
  const workspaceRootDir = cargoLockPath ? path.dirname(cargoLockPath) : null;
  const found: PrebuiltRustWasmArchive[] = [];
  const seen = new Set<string>();

  const check = (target: 'wasm64-wasip1' | 'wasm32-wasip1' | 'wasm32-unknown-unknown', candidate: string) => {
    const resolved = path.resolve(candidate);
    if (seen.has(resolved)) return;
    if (!isExistingFile(resolved)) return;
    if (!isRealPathWithinRoot(resolved, projectRealDir)) return;
    seen.add(resolved);
    found.push({ target, path: resolved });
  };

  for (const target of targets) {
    check(target, path.join(crateDir, 'target', target, 'release', archiveFile));
    check(target, path.join(crateDir, 'target', target, 'debug', archiveFile));
    if (workspaceRootDir && workspaceRootDir !== crateDir) {
      check(target, path.join(workspaceRootDir, 'target', target, 'release', archiveFile));
      check(target, path.join(workspaceRootDir, 'target', target, 'debug', archiveFile));
    }
    check(target, path.join(crateDir, target, archiveFile));
    check(target, path.join(projectDir, target, archiveFile));
    check(target, path.join(projectDir, 'target', target, 'release', archiveFile));
    check(target, path.join(projectDir, 'target', target, 'debug', archiveFile));
    for (const searchPath of librarySearchPaths) {
      const absSearch = path.isAbsolute(searchPath)
        ? path.resolve(searchPath)
        : path.resolve(projectDir, searchPath);
      if (!isRealPathWithinRoot(absSearch, projectRealDir)) continue;
      check(target, path.join(absSearch, target, archiveFile));
      if (absSearch.endsWith(target)) {
        check(target, path.join(absSearch, archiveFile));
      }
    }
  }

  return found;
}

/**
 * Discovers Rust FFI `staticlib` crates referenced by `-l<crate>` in `OTHER_LDFLAGS`
 * (and optional C bridging header), checks for `Cargo.lock` presence, and detects
 * prebuilt `wasm64-wasip1/lib<name>.a` / `wasm32-wasip1/lib<name>.a` archives.
 */
export function discoverRustFfiCrates(options: DiscoverRustFfiOptions): DiscoverRustFfiResult {
  const projectDir = path.resolve(options.projectDir);
  const linked = Array.from(
    new Set([
      ...(options.linkedLibraries ?? []),
      ...extractLinkedLibrariesFromLdFlags(options.otherLdFlags ?? []),
    ]),
  );

  const bridgingHeaderPath = options.bridgingHeader
    ? path.isAbsolute(options.bridgingHeader)
      ? options.bridgingHeader
      : path.resolve(projectDir, options.bridgingHeader)
    : null;
  const bridgingHeaderIncludes = parseBridgingHeaderIncludes(bridgingHeaderPath);

  const cargoTomls = findCargoTomls(projectDir);
  const linkedByNorm = new Map<string, string>();
  const errors: string[] = [];
  for (const lib of linked) {
    const norm = normalizeRustLibName(lib);
    if (!isValidRustLibraryName(norm)) {
      errors.push(
        `Invalid Rust FFI library name "${lib}"; must match /^[A-Za-z_][A-Za-z0-9_]*$/.`,
      );
      continue;
    }
    linkedByNorm.set(norm, lib);
  }

  const matchedFlags = new Set<string>();
  const crates: DiscoveredRustFfiCrate[] = [];

  for (const manifestPath of cargoTomls) {
    const content = fs.readFileSync(manifestPath, 'utf8');
    const summary = parseCargoTomlSummary(content);
    if (!summary.packageName) continue;
    if (!summary.crateTypes.includes('staticlib')) continue;

    const rawLibName = summary.libName ?? summary.packageName;
    const libraryName = normalizeRustLibName(rawLibName);
    if (!isValidRustLibraryName(libraryName)) {
      errors.push(
        `Invalid Rust FFI library name "${rawLibName}" in ${manifestPath}; must match /^[A-Za-z_][A-Za-z0-9_]*$/.`,
      );
      continue;
    }
    const matchedFlag = linkedByNorm.get(libraryName);
    if (!matchedFlag) continue;

    matchedFlags.add(matchedFlag);
    const crateDir = path.dirname(manifestPath);
    const cargoLockPath = findCargoLockForCrate(crateDir, projectDir);
    const hasCargoLock = cargoLockPath !== null;
    const lockfileError = hasCargoLock
      ? null
      : `Missing Cargo.lock for Rust FFI crate "${summary.packageName}" at ${crateDir}. Run \`cargo generate-lockfile\` in ${crateDir} before compiling to WebAssembly.`;

    if (lockfileError) {
      errors.push(lockfileError);
    }

    const prebuiltArchives = findPrebuiltWasmArchives(
      libraryName,
      crateDir,
      projectDir,
      cargoLockPath,
      options.librarySearchPaths ?? [],
    );

    crates.push({
      packageName: summary.packageName,
      libraryName,
      manifestPath,
      crateDir,
      crateTypes: summary.crateTypes,
      linkedFlagName: matchedFlag,
      hasCargoLock,
      cargoLockPath,
      lockfileError,
      bridgingHeaderPath,
      bridgingHeaderIncludes,
      prebuiltArchives,
    });
  }

  const unmatchedLibraries = linked.filter((lib) => !matchedFlags.has(lib));
  return { crates, unmatchedLibraries, errors };
}

/**
 * Builds a discovered Rust FFI staticlib crate to WebAssembly (`wasm32-wasip1`,
 * `wasm32-unknown-unknown`, or `wasm64-wasip1`) or returns a prebuilt static archive.
 * Refuses builds when `Cargo.lock` is missing with an actionable error.
 */
export function buildRustFfiCrateToWasm(
  crate: DiscoveredRustFfiCrate,
  options: BuildRustFfiOptions = {},
): BuildRustFfiResult {
  const target = options.target ?? 'wasm32-wasip1';
  const profile = options.profile ?? 'release';
  const preferPrebuilt = options.preferPrebuilt ?? true;

  if (!isValidRustLibraryName(crate.libraryName)) {
    return {
      ok: false,
      code: 'INVALID_LIBRARY_NAME',
      libraryName: crate.libraryName,
      error: `Invalid Rust FFI library name "${crate.libraryName}"; must match /^[A-Za-z_][A-Za-z0-9_]*$/.`,
    };
  }

  if (preferPrebuilt && crate.prebuiltArchives.length > 0) {
    const exact = crate.prebuiltArchives.find((a) => a.target === target);
    if (exact) {
      return {
        ok: true,
        libraryName: crate.libraryName,
        target: exact.target,
        archivePath: exact.path,
        prebuilt: true,
      };
    }
  }

  if (!crate.hasCargoLock) {
    return {
      ok: false,
      code: 'MISSING_CARGO_LOCK',
      libraryName: crate.libraryName,
      error:
        crate.lockfileError ??
        `Missing Cargo.lock for Rust FFI crate "${crate.packageName}" at ${crate.crateDir}. Run \`cargo generate-lockfile\` so builds remain deterministic.`,
    };
  }

  const cargoBin = options.cargoBin ?? 'cargo';
  const args = [
    'build',
    '--locked',
    '--manifest-path',
    crate.manifestPath,
    '--target',
    target,
  ];
  if (profile === 'release') {
    args.push('--release');
  }

  const runner = options.spawnSyncFn ?? spawnSync;
  const proc: SpawnSyncReturns<string> = runner(cargoBin, args, {
    cwd: crate.crateDir,
    encoding: 'utf8',
  });

  if (proc.error || proc.status !== 0) {
    const stderr = (proc.stderr ?? '').trim();
    const errMsg = proc.error
      ? `Failed to execute ${cargoBin}: ${proc.error.message}`
      : `cargo build failed for crate "${crate.packageName}" (${target}) with exit code ${proc.status ?? 'unknown'}${stderr ? `: ${stderr}` : ''}`;
    return {
      ok: false,
      code: 'CARGO_BUILD_FAILED',
      libraryName: crate.libraryName,
      error: errMsg,
      command: [cargoBin, ...args],
      stderr,
    };
  }

  const archiveCandidates = [
    path.join(crate.crateDir, 'target', target, profile, `lib${crate.libraryName}.a`),
  ];
  if (crate.cargoLockPath) {
    const workspaceArchive = path.join(
      path.dirname(crate.cargoLockPath),
      'target',
      target,
      profile,
      `lib${crate.libraryName}.a`,
    );
    if (!archiveCandidates.includes(workspaceArchive)) {
      archiveCandidates.push(workspaceArchive);
    }
  }

  const expectedArchive = archiveCandidates.find((p) => isExistingFile(p));
  if (!expectedArchive) {
    return {
      ok: false,
      code: 'ARCHIVE_NOT_FOUND',
      libraryName: crate.libraryName,
      error: `cargo build succeeded but expected staticlib archive was not found at ${archiveCandidates.join(' or ')}`,
      command: [cargoBin, ...args],
    };
  }

  return {
    ok: true,
    libraryName: crate.libraryName,
    target,
    archivePath: expectedArchive,
    prebuilt: false,
    command: [cargoBin, ...args],
  };
}

// ---------------------------------------------------------------------------
// 7. Swift wasm64 Toolchain Readiness Probe
// ---------------------------------------------------------------------------

export interface ProbeSwiftWasm64Options extends SwiftPmSdksDirsOptions {
  /** Optional explicit swift-sdks directories to probe instead of default SwiftPM paths. */
  sdksDirs?: readonly string[];
}

export interface SwiftWasm64ProbeResult {
  supported: boolean;
  targetTriple: 'wasm64-unknown-wasip1' | 'wasm32-unknown-wasip1';
  int64SemanticsBridgeRequired: boolean;
  sdkId: string | null;
  sdkPath: string | null;
  searchedDirs: string[];
  reason: string;
}

function inspectArtifactBundleForWasm64(bundleDir: string): { sdkId: string; sdkPath: string } | null {
  const stack = [bundleDir];
  while (stack.length > 0) {
    const dir = stack.pop()!;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === 'wasm64-unknown-wasip1') {
          const sdkId = path.basename(bundleDir, '.artifactbundle');
          return { sdkId, sdkPath: full };
        }
        // Limit traversal to 3 levels inside artifactbundle
        const relDepth = path.relative(bundleDir, full).split(path.sep).length;
        if (relDepth <= 3) {
          stack.push(full);
        }
      } else if (entry.isFile() && entry.name === 'swift-sdk.json') {
        try {
          const parsed = JSON.parse(fs.readFileSync(full, 'utf8')) as {
            targetTriples?: Record<string, { sdkRootPath?: string }>;
          };
          const wasm64Entry = parsed.targetTriples?.['wasm64-unknown-wasip1'];
          if (wasm64Entry) {
            const sdkId = path.basename(bundleDir, '.artifactbundle');
            const resolvedRoot = wasm64Entry.sdkRootPath
              ? path.resolve(path.dirname(full), wasm64Entry.sdkRootPath)
              : path.dirname(full);
            return { sdkId, sdkPath: resolvedRoot };
          }
        } catch {
          // Ignore malformed swift-sdk.json
        }
      }
    }
  }
  return null;
}

/**
 * Probes installed Swift SDKs for `wasm64-unknown-wasip1` target support.
 * Returns `wasm64-unknown-wasip1` when installed, or cleanly falls back to
 * `wasm32-unknown-wasip1` with `int64SemanticsBridgeRequired: true`.
 */
export function probeSwiftWasm64Support(
  options: ProbeSwiftWasm64Options = {},
): SwiftWasm64ProbeResult {
  const searchedDirs = options.sdksDirs
    ? options.sdksDirs.map((d) => path.resolve(d))
    : getSwiftPmSdksDirs(options);

  for (const dir of searchedDirs) {
    if (!isExistingDir(dir)) continue;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (!entry.isDirectory() || !entry.name.endsWith('.artifactbundle')) continue;
      const found = inspectArtifactBundleForWasm64(path.join(dir, entry.name));
      if (found) {
        return {
          supported: true,
          targetTriple: 'wasm64-unknown-wasip1',
          int64SemanticsBridgeRequired: false,
          sdkId: found.sdkId,
          sdkPath: found.sdkPath,
          searchedDirs,
          reason: `Detected wasm64-unknown-wasip1 Swift SDK (${found.sdkId}).`,
        };
      }
    }
  }

  return {
    supported: false,
    targetTriple: 'wasm32-unknown-wasip1',
    int64SemanticsBridgeRequired: true,
    sdkId: null,
    sdkPath: null,
    searchedDirs,
    reason:
      'No installed Swift SDK supports wasm64-unknown-wasip1; using wasm32-unknown-wasip1 with 64-bit Int64 semantics bridge.',
  };
}

// ---------------------------------------------------------------------------
// 8. Swift Missing API & Module Report Aggregator
// ---------------------------------------------------------------------------

export interface SwiftDiagnosticOccurrence {
  file: string | null;
  line: number | null;
  column: number | null;
  message: string;
}

export interface MissingSwiftModuleEntry {
  module: string;
  count: number;
  files: string[];
  occurrences: SwiftDiagnosticOccurrence[];
}

export interface MissingSwiftApiEntry {
  symbol: string;
  kind: 'scope' | 'type' | 'member';
  ownerType?: string;
  memberName?: string;
  count: number;
  files: string[];
  occurrences: SwiftDiagnosticOccurrence[];
}

export interface SwiftMissingApiReport {
  missingModules: MissingSwiftModuleEntry[];
  missingApis: MissingSwiftApiEntry[];
  totalDiagnostics: number;
  summary: string;
}

const SWIFT_DIAG_LINE_RE = /^(?:(.+?):(\d+):(\d+):\s*)?(?:error|warning):\s*(.+)$/;
const NO_SUCH_MODULE_RE = /^no such module '([^']+)'/;
const CANNOT_FIND_IN_SCOPE_RE = /^cannot find '([^']+)' in scope/;
const CANNOT_FIND_TYPE_RE = /^cannot find type '([^']+)' in scope/;
const HAS_NO_MEMBER_RE = /^(?:value of type|type) '([^']+)' has no member '([^']+)'/;

/**
 * Parses Swift compiler diagnostics (`no such module 'X'`, `cannot find 'Y' in scope`,
 * `cannot find type 'Y' in scope`, `has no member 'Z'`) into a ranked missing-modules
 * and missing-APIs report grouped by symbol, count, and files.
 */
export function aggregateSwiftMissingApis(stderr: string): SwiftMissingApiReport {
  const moduleMap = new Map<string, MissingSwiftModuleEntry>();
  const apiMap = new Map<string, MissingSwiftApiEntry>();
  let totalDiagnostics = 0;

  const lines = stderr.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    const diagMatch = SWIFT_DIAG_LINE_RE.exec(line);
    if (!diagMatch) continue;

    const file = diagMatch[1]?.trim() || null;
    const lineNo = diagMatch[2] ? Number.parseInt(diagMatch[2], 10) : null;
    const colNo = diagMatch[3] ? Number.parseInt(diagMatch[3], 10) : null;
    const message = diagMatch[4]!.trim();

    const occ: SwiftDiagnosticOccurrence = {
      file,
      line: lineNo,
      column: colNo,
      message,
    };

    const modMatch = NO_SUCH_MODULE_RE.exec(message);
    if (modMatch) {
      totalDiagnostics += 1;
      const modName = modMatch[1]!;
      let entry = moduleMap.get(modName);
      if (!entry) {
        entry = { module: modName, count: 0, files: [], occurrences: [] };
        moduleMap.set(modName, entry);
      }
      entry.count += 1;
      if (file && !entry.files.includes(file)) entry.files.push(file);
      entry.occurrences.push(occ);
      continue;
    }

    const memberMatch = HAS_NO_MEMBER_RE.exec(message);
    if (memberMatch) {
      totalDiagnostics += 1;
      const ownerType = memberMatch[1]!;
      const memberName = memberMatch[2]!;
      const symbol = `${ownerType}.${memberName}`;
      let entry = apiMap.get(symbol);
      if (!entry) {
        entry = {
          symbol,
          kind: 'member',
          ownerType,
          memberName,
          count: 0,
          files: [],
          occurrences: [],
        };
        apiMap.set(symbol, entry);
      }
      entry.count += 1;
      if (file && !entry.files.includes(file)) entry.files.push(file);
      entry.occurrences.push(occ);
      continue;
    }

    const typeMatch = CANNOT_FIND_TYPE_RE.exec(message);
    if (typeMatch) {
      totalDiagnostics += 1;
      const symbol = typeMatch[1]!;
      let entry = apiMap.get(symbol);
      if (!entry) {
        entry = { symbol, kind: 'type', count: 0, files: [], occurrences: [] };
        apiMap.set(symbol, entry);
      }
      entry.count += 1;
      if (file && !entry.files.includes(file)) entry.files.push(file);
      entry.occurrences.push(occ);
      continue;
    }

    const scopeMatch = CANNOT_FIND_IN_SCOPE_RE.exec(message);
    if (scopeMatch) {
      totalDiagnostics += 1;
      const symbol = scopeMatch[1]!;
      let entry = apiMap.get(symbol);
      if (!entry) {
        entry = { symbol, kind: 'scope', count: 0, files: [], occurrences: [] };
        apiMap.set(symbol, entry);
      }
      entry.count += 1;
      if (file && !entry.files.includes(file)) entry.files.push(file);
      entry.occurrences.push(occ);
    }
  }

  const missingModules = Array.from(moduleMap.values())
    .map((m) => ({ ...m, files: [...m.files].sort((a, b) => a.localeCompare(b)) }))
    .sort((a, b) => (b.count !== a.count ? b.count - a.count : a.module.localeCompare(b.module)));

  const missingApis = Array.from(apiMap.values())
    .map((a) => ({ ...a, files: [...a.files].sort((x, y) => x.localeCompare(y)) }))
    .sort((a, b) => (b.count !== a.count ? b.count - a.count : a.symbol.localeCompare(b.symbol)));

  const summaryParts: string[] = [];
  if (missingModules.length > 0) {
    summaryParts.push(
      `Missing modules (${missingModules.length}): ${missingModules.map((m) => `${m.module} (${m.count})`).join(', ')}`,
    );
  }
  if (missingApis.length > 0) {
    summaryParts.push(
      `Missing APIs (${missingApis.length}): ${missingApis.map((a) => `${a.symbol} (${a.count})`).join(', ')}`,
    );
  }
  const summary =
    summaryParts.length > 0
      ? summaryParts.join(' | ')
      : 'No missing Swift modules or APIs detected.';

  return {
    missingModules,
    missingApis,
    totalDiagnostics,
    summary,
  };
}
