import fs from 'node:fs';
import path from 'node:path';

export class TauriProjectScanError extends Error {
  readonly filePath?: string;
  override readonly cause?: unknown;

  constructor(message: string, options?: { filePath?: string; cause?: unknown }) {
    super(message);
    this.name = 'TauriProjectScanError';
    this.filePath = options?.filePath;
    this.cause = options?.cause;
  }
}

export type TauriSchemaVersion = 'v2' | 'v1';

export interface TauriWindowConfig {
  label: string;
  title: string;
  width: number;
  height: number;
  resizable: boolean;
  fullscreen: boolean;
  decorations: boolean;
  url: string | null;
}

export interface TauriBuildConfig {
  devUrl: string | null;
  beforeDevCommand: string | null;
  beforeDevCommandCwd: string | null;
  beforeBuildCommand: string | null;
  frontendDist: string | null;
}

export interface TauriConfig {
  tauriVersion: TauriSchemaVersion;
  configPath: string;
  productName: string;
  version: string | null;
  identifier: string | null;
  build: TauriBuildConfig;
  windows: TauriWindowConfig[];
  withGlobalTauri: boolean;
  raw: Record<string, unknown>;
}

export interface TauriCargoDependency {
  name: string;
  version: string | null;
  path: string | null;
  features: string[];
  section: string;
}

export interface TauriCargoBinTarget {
  name: string;
  path: string | null;
}

export interface TauriCargoInfo {
  manifestPath: string;
  packageName: string;
  packageVersion: string | null;
  edition: string | null;
  defaultRun: string | null;
  libName: string | null;
  libPath: string | null;
  bins: TauriCargoBinTarget[];
  tauriDependencyVersion: string | null;
  tauriPlugins: string[];
  dependencies: TauriCargoDependency[];
}

export type TauriCrateStructureKind = 'lib-and-bin' | 'lib-only' | 'bin-only' | 'unknown';

export interface TauriCrateStructure {
  kind: TauriCrateStructureKind;
  tauriDir: string;
  srcDir: string;
  hasLibRs: boolean;
  libRsPath: string | null;
  hasMainRs: boolean;
  mainRsPath: string | null;
  rustFiles: string[];
}

export interface TauriMobileTargets {
  apple: boolean;
  android: boolean;
  appleDir: string | null;
  androidDir: string | null;
}

export type TauriCommandParamKind =
  | 'arg'
  | 'state'
  | 'app_handle'
  | 'window'
  | 'webview_window'
  | 'webview'
  | 'ipc_request'
  | 'channel';

export interface TauriCommandParam {
  name: string;
  jsName: string;
  rustType: string;
  kind: TauriCommandParamKind;
  isInjected: boolean;
  stateInnerType?: string | null;
}

export type TauriCommandVisibility = 'private' | 'pub' | 'pub(crate)' | 'pub(super)' | 'pub(in)';

export interface TauriRustCommand {
  name: string;
  visibility: TauriCommandVisibility;
  isPublic: boolean;
  isAsync: boolean;
  renameAll: string | null;
  params: TauriCommandParam[];
  args: TauriCommandParam[];
  usesState: boolean;
  usesAppHandle: boolean;
  usesWindow: boolean;
  unsupportedInjectedParams: string[];
  returnType: string | null;
  returnsResult: boolean;
  filePath: string;
  relativeFilePath: string;
  modulePath: string[];
  qualifiedPath: string;
  line: number;
  registeredInHandler: boolean;
}

export interface TauriHandlerRegistration {
  rawPath: string;
  commandName: string;
  filePath: string;
  line: number;
}

export interface TauriProjectScanResult {
  kind: 'tauri';
  projectDir: string;
  tauriDir: string;
  configPath: string;
  cargoTomlPath: string;
  config: TauriConfig;
  cargo: TauriCargoInfo;
  crateStructure: TauriCrateStructure;
  mobileTargets: TauriMobileTargets;
  commands: TauriRustCommand[];
  registeredHandlers: TauriHandlerRegistration[];
}

export interface TauriProjectLocation {
  projectDir: string;
  tauriDir: string;
  configPath: string;
  cargoTomlPath: string;
  reason: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asNonEmptyString(value: unknown): string | null {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  return null;
}

function asFiniteNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function asBoolean(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function extractCommandConfig(value: unknown): { script: string | null; cwd: string | null } {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return { script: trimmed.length > 0 ? trimmed : null, cwd: null };
  }
  if (isRecord(value)) {
    return {
      script: asNonEmptyString(value.script),
      cwd: asNonEmptyString(value.cwd),
    };
  }
  return { script: null, cwd: null };
}

function extractFrontendDist(value: unknown): string | null {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  if (Array.isArray(value)) {
    const first = value.find((entry) => typeof entry === 'string' && entry.trim().length > 0);
    return typeof first === 'string' ? first.trim() : null;
  }
  return null;
}

/**
 * Locates `tauri.conf.json` + `Cargo.toml` for a Tauri project directory.
 * Returns null if the directory is not a Tauri project (e.g., RN/Expo, SwiftUI, Android, plain Vite).
 */
export function locateTauriProject(projectDir: string): TauriProjectLocation | null {
  const resolvedDir = path.resolve(projectDir);
  if (!fs.existsSync(resolvedDir)) return null;

  let stat: fs.Stats;
  try {
    stat = fs.statSync(resolvedDir);
  } catch {
    return null;
  }
  if (!stat.isDirectory()) return null;

  const srcTauriDir = path.join(resolvedDir, 'src-tauri');
  const srcTauriConf = path.join(srcTauriDir, 'tauri.conf.json');
  const srcTauriCargo = path.join(srcTauriDir, 'Cargo.toml');

  if (fs.existsSync(srcTauriConf) && fs.existsSync(srcTauriCargo)) {
    return {
      projectDir: resolvedDir,
      tauriDir: srcTauriDir,
      configPath: srcTauriConf,
      cargoTomlPath: srcTauriCargo,
      reason: 'Found src-tauri/tauri.conf.json and src-tauri/Cargo.toml',
    };
  }

  const rootTauriConf = path.join(resolvedDir, 'tauri.conf.json');
  if (fs.existsSync(rootTauriConf) && fs.existsSync(srcTauriCargo)) {
    return {
      projectDir: resolvedDir,
      tauriDir: srcTauriDir,
      configPath: rootTauriConf,
      cargoTomlPath: srcTauriCargo,
      reason: 'Found tauri.conf.json and src-tauri/Cargo.toml',
    };
  }

  const rootCargo = path.join(resolvedDir, 'Cargo.toml');
  if (fs.existsSync(rootTauriConf) && fs.existsSync(rootCargo)) {
    return {
      projectDir: resolvedDir,
      tauriDir: resolvedDir,
      configPath: rootTauriConf,
      cargoTomlPath: rootCargo,
      reason: 'Found tauri.conf.json and Cargo.toml at project root',
    };
  }

  return null;
}

function detectTauriSchemaVersion(raw: Record<string, unknown>): TauriSchemaVersion {
  const schema = asNonEmptyString(raw.$schema);
  if (schema) {
    if (/\/config\/2\b|\/v2\b/i.test(schema)) return 'v2';
    if (/\/config\/1\b|\/v1\b/i.test(schema)) return 'v1';
  }

  const build = isRecord(raw.build) ? raw.build : null;
  const hasV2Signal =
    isRecord(raw.app) ||
    typeof raw.identifier === 'string' ||
    (build !== null && ('devUrl' in build || 'frontendDist' in build));
  const hasV1Signal =
    isRecord(raw.tauri) ||
    isRecord(raw.package) ||
    (build !== null && ('devPath' in build || 'distDir' in build));

  if (hasV2Signal) return 'v2';
  if (hasV1Signal) return 'v1';
  return 'v2';
}

function parseWindowsList(rawWindows: unknown, fallbackTitle: string): TauriWindowConfig[] {
  if (!Array.isArray(rawWindows) || rawWindows.length === 0) {
    return [
      {
        label: 'main',
        title: fallbackTitle,
        width: 800,
        height: 600,
        resizable: true,
        fullscreen: false,
        decorations: true,
        url: null,
      },
    ];
  }

  const result: TauriWindowConfig[] = [];
  for (let i = 0; i < rawWindows.length; i++) {
    const entry = rawWindows[i];
    if (!isRecord(entry)) continue;
    const label = asNonEmptyString(entry.label) ?? (i === 0 ? 'main' : `window-${i}`);
    const title = asNonEmptyString(entry.title) ?? fallbackTitle;
    result.push({
      label,
      title,
      width: asFiniteNumber(entry.width, 800),
      height: asFiniteNumber(entry.height, 600),
      resizable: asBoolean(entry.resizable, true),
      fullscreen: asBoolean(entry.fullscreen, false),
      decorations: asBoolean(entry.decorations, true),
      url: asNonEmptyString(entry.url),
    });
  }

  return result.length > 0
    ? result
    : [
        {
          label: 'main',
          title: fallbackTitle,
          width: 800,
          height: 600,
          resizable: true,
          fullscreen: false,
          decorations: true,
          url: null,
        },
      ];
}

/**
 * Parses a Tauri v2 or v1 `tauri.conf.json` file.
 * Throws `TauriProjectScanError` with file path and parse details if unreadable or malformed.
 */
export function parseTauriConfig(configPath: string, fallbackProductName?: string): TauriConfig {
  const resolvedPath = path.resolve(configPath);
  let rawText: string;
  try {
    rawText = fs.readFileSync(resolvedPath, 'utf8');
  } catch (err) {
    throw new TauriProjectScanError(
      `Failed to read Tauri config at ${resolvedPath}: ${err instanceof Error ? err.message : String(err)}`,
      { filePath: resolvedPath, cause: err }
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch (err) {
    throw new TauriProjectScanError(
      `Malformed tauri.conf.json at ${resolvedPath}: ${err instanceof Error ? err.message : String(err)}`,
      { filePath: resolvedPath, cause: err }
    );
  }

  if (!isRecord(parsed)) {
    throw new TauriProjectScanError(
      `Malformed tauri.conf.json at ${resolvedPath}: expected a JSON object at top level`,
      { filePath: resolvedPath }
    );
  }

  const tauriVersion = detectTauriSchemaVersion(parsed);
  const pkg = isRecord(parsed.package) ? parsed.package : null;
  const app = isRecord(parsed.app) ? parsed.app : null;
  const tauri = isRecord(parsed.tauri) ? parsed.tauri : null;
  const build = isRecord(parsed.build) ? parsed.build : null;
  const tauriBundle = tauri && isRecord(tauri.bundle) ? tauri.bundle : null;

  const fallbackName =
    fallbackProductName ??
    path.basename(
      path.basename(path.dirname(resolvedPath)) === 'src-tauri'
        ? path.dirname(path.dirname(resolvedPath))
        : path.dirname(resolvedPath)
    );

  const productName =
    asNonEmptyString(parsed.productName) ??
    asNonEmptyString(pkg?.productName) ??
    fallbackName;

  const version =
    asNonEmptyString(parsed.version) ??
    asNonEmptyString(pkg?.version) ??
    null;

  const identifier =
    asNonEmptyString(parsed.identifier) ??
    asNonEmptyString(tauriBundle?.identifier) ??
    null;

  const beforeDev = extractCommandConfig(build?.beforeDevCommand);
  const beforeBuild = extractCommandConfig(build?.beforeBuildCommand);

  const devUrl =
    asNonEmptyString(build?.devUrl) ??
    asNonEmptyString(build?.devPath) ??
    null;

  const frontendDist =
    extractFrontendDist(build?.frontendDist) ??
    extractFrontendDist(build?.distDir) ??
    null;

  const rawWindows = tauriVersion === 'v1' ? (tauri?.windows ?? app?.windows) : (app?.windows ?? tauri?.windows);
  const windows = parseWindowsList(rawWindows, productName);

  const withGlobalTauri = asBoolean(
    app?.withGlobalTauri ?? build?.withGlobalTauri,
    false
  );

  return {
    tauriVersion,
    configPath: resolvedPath,
    productName,
    version,
    identifier,
    build: {
      devUrl,
      beforeDevCommand: beforeDev.script,
      beforeDevCommandCwd: beforeDev.cwd,
      beforeBuildCommand: beforeBuild.script,
      frontendDist,
    },
    windows,
    withGlobalTauri,
    raw: parsed,
  };
}

function stripTomlComment(line: string): string {
  let inDouble = false;
  let inSingle = false;
  let escaped = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === '\\' && inDouble) {
      escaped = true;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
    } else if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
    } else if (ch === '#' && !inDouble && !inSingle) {
      return line.slice(0, i);
    }
  }
  return line;
}

function unquoteTomlString(raw: string): string | null {
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2)
  ) {
    return trimmed.slice(1, -1);
  }
  return null;
}

function parseTomlStringArray(raw: string): string[] {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) return [];
  const inner = trimmed.slice(1, -1);
  const values: string[] = [];
  const regex = /"([^"\\]*(?:\\.[^"\\]*)*)"|'([^']*)'/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(inner)) !== null) {
    const val = match[1] ?? match[2];
    if (val !== undefined) values.push(val);
  }
  return values;
}

function parseTomlInlineTable(raw: string): Record<string, string> {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) return {};
  const inner = trimmed.slice(1, -1);
  const fields: Record<string, string> = {};

  let i = 0;
  while (i < inner.length) {
    while (i < inner.length && /[\s,]/.test(inner[i])) i++;
    if (i >= inner.length) break;

    const eqIdx = inner.indexOf('=', i);
    if (eqIdx === -1) break;
    const key = inner.slice(i, eqIdx).trim().replace(/^["']|["']$/g, '');
    i = eqIdx + 1;
    while (i < inner.length && /\s/.test(inner[i])) i++;

    const valStart = i;
    let depthBracket = 0;
    let depthBrace = 0;
    let inDouble = false;
    let inSingle = false;
    let escaped = false;
    while (i < inner.length) {
      const ch = inner[i];
      if (escaped) {
        escaped = false;
        i++;
        continue;
      }
      if (ch === '\\' && inDouble) {
        escaped = true;
        i++;
        continue;
      }
      if (ch === '"' && !inSingle) inDouble = !inDouble;
      else if (ch === "'" && !inDouble) inSingle = !inSingle;
      else if (!inDouble && !inSingle) {
        if (ch === '[') depthBracket++;
        else if (ch === ']') depthBracket = Math.max(0, depthBracket - 1);
        else if (ch === '{') depthBrace++;
        else if (ch === '}') depthBrace = Math.max(0, depthBrace - 1);
        else if (ch === ',' && depthBracket === 0 && depthBrace === 0) break;
      }
      i++;
    }
    const value = inner.slice(valStart, i).trim();
    if (key) fields[key] = value;
  }

  return fields;
}

function isDependencySection(section: string): boolean {
  return (
    section === 'dependencies' ||
    section === 'dev-dependencies' ||
    section === 'build-dependencies' ||
    /^target\.[^.]+\.(?:dependencies|dev-dependencies|build-dependencies)$/.test(section) ||
    /^target\.['"][^'"]+['"]\.(?:dependencies|dev-dependencies|build-dependencies)$/.test(section)
  );
}

/**
 * Inspects `src-tauri/Cargo.toml` to extract package metadata, `[lib]`, `[[bin]]`,
 * Tauri dependency version, Tauri plugins, and dependency entries (including path deps).
 */
export function parseCargoToml(manifestPath: string): TauriCargoInfo {
  const resolvedPath = path.resolve(manifestPath);
  let content: string;
  try {
    content = fs.readFileSync(resolvedPath, 'utf8');
  } catch (err) {
    throw new TauriProjectScanError(
      `Failed to read Cargo.toml at ${resolvedPath}: ${err instanceof Error ? err.message : String(err)}`,
      { filePath: resolvedPath, cause: err }
    );
  }

  let packageName = '';
  let packageVersion: string | null = null;
  let edition: string | null = null;
  let defaultRun: string | null = null;
  let libName: string | null = null;
  let libPath: string | null = null;
  const bins: TauriCargoBinTarget[] = [];
  const depsByKey = new Map<string, TauriCargoDependency>();

  const rawLines = content.split(/\r?\n/);
  let currentSection = '';
  let currentBin: TauriCargoBinTarget | null = null;

  for (let lineIdx = 0; lineIdx < rawLines.length; lineIdx++) {
    let line = stripTomlComment(rawLines[lineIdx]).trim();
    if (!line) continue;

    // Handle multi-line values (arrays / inline tables spanning multiple lines)
    while (
      (line.includes('=') &&
        ((line.split('[').length - 1 > line.split(']').length - 1) ||
          (line.split('{').length - 1 > line.split('}').length - 1))) &&
      lineIdx + 1 < rawLines.length
    ) {
      lineIdx++;
      const nextPart = stripTomlComment(rawLines[lineIdx]).trim();
      if (nextPart) line += ' ' + nextPart;
    }

    if (line.startsWith('[[') && line.endsWith(']]')) {
      currentSection = line.slice(2, -2).trim();
      if (currentSection === 'bin') {
        currentBin = { name: '', path: null };
        bins.push(currentBin);
      } else {
        currentBin = null;
      }
      continue;
    }

    if (line.startsWith('[') && line.endsWith(']')) {
      currentSection = line.slice(1, -1).trim();
      currentBin = null;
      continue;
    }

    const eqIdx = line.indexOf('=');
    if (eqIdx === -1) continue;

    const key = line.slice(0, eqIdx).trim().replace(/^["']|["']$/g, '');
    const value = line.slice(eqIdx + 1).trim();

    if (currentSection === 'package') {
      if (key === 'name') packageName = unquoteTomlString(value) ?? packageName;
      else if (key === 'version') packageVersion = unquoteTomlString(value) ?? packageVersion;
      else if (key === 'edition') edition = unquoteTomlString(value) ?? edition;
      else if (key === 'default-run') defaultRun = unquoteTomlString(value) ?? defaultRun;
    } else if (currentSection === 'lib') {
      if (key === 'name') libName = unquoteTomlString(value) ?? libName;
      else if (key === 'path') libPath = unquoteTomlString(value) ?? libPath;
    } else if (currentSection === 'bin' && currentBin) {
      if (key === 'name') currentBin.name = unquoteTomlString(value) ?? currentBin.name;
      else if (key === 'path') currentBin.path = unquoteTomlString(value) ?? currentBin.path;
    } else if (isDependencySection(currentSection)) {
      const depKey = `${currentSection}:${key}`;
      const existing: TauriCargoDependency = depsByKey.get(depKey) ?? {
        name: key,
        version: null,
        path: null,
        features: [],
        section: currentSection,
      };
      if (value.startsWith('{')) {
        const table = parseTomlInlineTable(value);
        if (table.version) existing.version = unquoteTomlString(table.version) ?? existing.version;
        if (table.path) existing.path = unquoteTomlString(table.path) ?? existing.path;
        if (table.features) existing.features = parseTomlStringArray(table.features);
      } else {
        const strVal = unquoteTomlString(value);
        if (strVal !== null) existing.version = strVal;
      }
      depsByKey.set(depKey, existing);
    } else if (
      currentSection.startsWith('dependencies.') ||
      currentSection.startsWith('build-dependencies.') ||
      currentSection.startsWith('dev-dependencies.')
    ) {
      const dotIdx = currentSection.indexOf('.');
      const baseSection = currentSection.slice(0, dotIdx);
      const depName = currentSection.slice(dotIdx + 1).replace(/^["']|["']$/g, '');
      const depKey = `${baseSection}:${depName}`;
      const existing: TauriCargoDependency = depsByKey.get(depKey) ?? {
        name: depName,
        version: null,
        path: null,
        features: [],
        section: baseSection,
      };
      if (key === 'version') existing.version = unquoteTomlString(value) ?? existing.version;
      else if (key === 'path') existing.path = unquoteTomlString(value) ?? existing.path;
      else if (key === 'features') existing.features = parseTomlStringArray(value);
      depsByKey.set(depKey, existing);
    }
  }

  const dependencies = Array.from(depsByKey.values());
  const tauriDep =
    dependencies.find((d) => d.name === 'tauri' && d.section === 'dependencies') ??
    dependencies.find((d) => d.name === 'tauri') ??
    null;

  const tauriPlugins = Array.from(
    new Set(
      dependencies
        .filter((d) => d.name.startsWith('tauri-plugin-'))
        .map((d) => d.name)
    )
  ).sort();

  return {
    manifestPath: resolvedPath,
    packageName: packageName || path.basename(path.dirname(resolvedPath)),
    packageVersion,
    edition,
    defaultRun,
    libName,
    libPath,
    bins: bins.filter((b) => b.name.length > 0 || b.path !== null),
    tauriDependencyVersion: tauriDep?.version ?? null,
    tauriPlugins,
    dependencies,
  };
}

/**
 * Produces a 1:1-indexed sanitized shadow buffer of Rust source code where:
 * - line comments (`// ...`), nested block comments (`/* ... *\/`), and string/raw-string interiors
 *   are replaced with spaces while preserving every `\n` so line numbers and character offsets stay exact.
 * - Rust lifetimes (`'a`, `'_`, `'static`) are preserved intact.
 */
function sanitizeRustSource(source: string): string {
  const out = new Array<string>(source.length);
  let i = 0;

  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1];

    // Line comment
    if (ch === '/' && next === '/') {
      while (i < source.length && source[i] !== '\n') {
        out[i] = ' ';
        i++;
      }
      continue;
    }

    // Nested block comment
    if (ch === '/' && next === '*') {
      let depth = 1;
      out[i] = ' ';
      out[i + 1] = ' ';
      i += 2;
      while (i < source.length && depth > 0) {
        if (source[i] === '/' && source[i + 1] === '*') {
          depth++;
          out[i] = ' ';
          out[i + 1] = ' ';
          i += 2;
        } else if (source[i] === '*' && source[i + 1] === '/') {
          depth--;
          out[i] = ' ';
          out[i + 1] = ' ';
          i += 2;
        } else {
          out[i] = source[i] === '\n' ? '\n' : ' ';
          i++;
        }
      }
      continue;
    }

    // Raw string: r"...", r#"..."#, br#"..."#, cr#"..."#
    if (
      (ch === 'r' || ((ch === 'b' || ch === 'c') && next === 'r')) &&
      (i === 0 || !/[A-Za-z0-9_]/.test(source[i - 1]))
    ) {
      let j = ch === 'r' ? i + 1 : i + 2;
      let hashes = 0;
      while (j < source.length && source[j] === '#') {
        hashes++;
        j++;
      }
      if (j < source.length && source[j] === '"') {
        for (let k = i; k <= j; k++) out[k] = ' ';
        i = j + 1;
        while (i < source.length) {
          if (source[i] === '"') {
            let matchHashes = 0;
            while (matchHashes < hashes && source[i + 1 + matchHashes] === '#') {
              matchHashes++;
            }
            if (matchHashes === hashes) {
              for (let k = 0; k <= hashes; k++) out[i + k] = ' ';
              i += hashes + 1;
              break;
            }
          }
          out[i] = source[i] === '\n' ? '\n' : ' ';
          i++;
        }
        continue;
      }
    }

    // Normal string literal
    if (ch === '"') {
      out[i] = ' ';
      i++;
      while (i < source.length) {
        if (source[i] === '\\' && i + 1 < source.length) {
          out[i] = ' ';
          out[i + 1] = source[i + 1] === '\n' ? '\n' : ' ';
          i += 2;
          continue;
        }
        if (source[i] === '"') {
          out[i] = ' ';
          i++;
          break;
        }
        out[i] = source[i] === '\n' ? '\n' : ' ';
        i++;
      }
      continue;
    }

    // Character literal (carefully distinguish from lifetimes like 'a or '_)
    if (ch === "'") {
      if (next === '\\') {
        let j = i + 2;
        while (j < source.length && source[j] !== "'" && source[j] !== '\n' && j - i <= 14) {
          j++;
        }
        if (j < source.length && source[j] === "'") {
          for (let k = i; k <= j; k++) out[k] = ' ';
          i = j + 1;
          continue;
        }
      } else if (next !== undefined && next !== '\n' && next !== "'" && source[i + 2] === "'") {
        out[i] = ' ';
        out[i + 1] = ' ';
        out[i + 2] = ' ';
        i += 3;
        continue;
      }
    }

    out[i] = ch;
    i++;
  }

  return out.join('');
}

function lineNumberAt(source: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index && i < source.length; i++) {
    if (source[i] === '\n') line++;
  }
  return line;
}

function findMatchingDelimiter(
  sanitized: string,
  openIndex: number,
  openChar: string,
  closeChar: string
): number {
  let depth = 0;
  for (let i = openIndex; i < sanitized.length; i++) {
    const ch = sanitized[i];
    if (ch === openChar) depth++;
    else if (ch === closeChar) {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function splitTopLevelCommas(text: string): string[] {
  const parts: string[] = [];
  let start = 0;
  let angle = 0;
  let paren = 0;
  let bracket = 0;
  let brace = 0;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '<') angle++;
    else if (ch === '>' && angle > 0) angle--;
    else if (ch === '(') paren++;
    else if (ch === ')' && paren > 0) paren--;
    else if (ch === '[') bracket++;
    else if (ch === ']' && bracket > 0) bracket--;
    else if (ch === '{') brace++;
    else if (ch === '}' && brace > 0) brace--;
    else if (ch === ',' && angle === 0 && paren === 0 && bracket === 0 && brace === 0) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(text.slice(start));
  return parts.map((p) => p.trim()).filter((p) => p.length > 0);
}

function findTopLevelColon(param: string): number {
  let angle = 0;
  let paren = 0;
  let bracket = 0;
  let brace = 0;

  for (let i = 0; i < param.length; i++) {
    const ch = param[i];
    if (ch === '<') angle++;
    else if (ch === '>' && angle > 0) angle--;
    else if (ch === '(') paren++;
    else if (ch === ')' && paren > 0) paren--;
    else if (ch === '[') bracket++;
    else if (ch === ']' && bracket > 0) bracket--;
    else if (ch === '{') brace++;
    else if (ch === '}' && brace > 0) brace--;
    else if (
      ch === ':' &&
      param[i + 1] !== ':' &&
      param[i - 1] !== ':' &&
      angle === 0 &&
      paren === 0 &&
      bracket === 0 &&
      brace === 0
    ) {
      return i;
    }
  }
  return -1;
}

function snakeToCamelCase(name: string): string {
  // Preserve leading underscores if any, convert internal snake_case segments to camelCase
  const leadingMatch = /^(_+)(.*)$/.exec(name);
  const leading = leadingMatch ? leadingMatch[1] : '';
  const body = leadingMatch ? leadingMatch[2] : name;
  const camel = body.replace(/_+([a-zA-Z0-9])/g, (_m, c: string) => c.toUpperCase());
  return leading + camel;
}

function normalizeRustType(rawType: string): string {
  return rawType.replace(/\s+/g, ' ').trim();
}

function stripGenericArgs(typeStr: string): string {
  const ltIdx = typeStr.indexOf('<');
  return (ltIdx === -1 ? typeStr : typeStr.slice(0, ltIdx)).trim();
}

function extractGenericArgs(typeStr: string): string | null {
  const ltIdx = typeStr.indexOf('<');
  const gtIdx = typeStr.lastIndexOf('>');
  if (ltIdx === -1 || gtIdx <= ltIdx) return null;
  return typeStr.slice(ltIdx + 1, gtIdx).trim();
}

function classifyRustParamType(rustType: string): {
  kind: TauriCommandParamKind;
  stateInnerType?: string | null;
} {
  const normalized = normalizeRustType(rustType);
  const withoutRef = normalized.replace(/^&\s*(?:'[A-Za-z0-9_]+\s+)?(?:mut\s+)?/, '').trim();
  const basePath = stripGenericArgs(withoutRef);
  const segments = basePath.split('::').map((s) => s.trim()).filter(Boolean);
  const leaf = segments[segments.length - 1] ?? '';

  if (leaf === 'State' && (segments.length === 1 || segments.includes('tauri'))) {
    const innerArgs = extractGenericArgs(withoutRef);
    let innerType: string | null = null;
    if (innerArgs) {
      const parts = splitTopLevelCommas(innerArgs);
      // Skip leading lifetime parameter like `'_, AppState`
      const typePart = parts.find((p) => !p.startsWith("'"));
      innerType = typePart ? normalizeRustType(typePart) : null;
    }
    return { kind: 'state', stateInnerType: innerType };
  }

  if (leaf === 'AppHandle' && (segments.length === 1 || segments.includes('tauri'))) {
    return { kind: 'app_handle' };
  }

  if (leaf === 'WebviewWindow' && (segments.length === 1 || segments.includes('tauri'))) {
    return { kind: 'webview_window' };
  }

  if (leaf === 'Window' && (segments.length === 1 || segments.includes('tauri'))) {
    return { kind: 'window' };
  }

  if (leaf === 'Webview' && (segments.length === 1 || segments.includes('tauri'))) {
    return { kind: 'webview' };
  }

  if (leaf === 'Channel' && (segments.length === 1 || segments.includes('tauri') || segments.includes('ipc'))) {
    return { kind: 'channel' };
  }

  if (leaf === 'Request' && (segments.includes('ipc') || (segments.includes('tauri') && segments.includes('Request')))) {
    return { kind: 'ipc_request' };
  }

  return { kind: 'arg' };
}

function isResultReturnType(returnType: string | null): boolean {
  if (!returnType) return false;
  const normalized = normalizeRustType(returnType);
  const basePath = stripGenericArgs(normalized);
  const segments = basePath.split('::').map((s) => s.trim()).filter(Boolean);
  const leaf = segments[segments.length - 1] ?? '';
  return leaf === 'Result';
}

interface InlineModRange {
  name: string;
  start: number;
  end: number;
}

function findInlineModRanges(sanitized: string): InlineModRange[] {
  const ranges: InlineModRange[] = [];
  const modRegex = /\b(?:pub(?:\s*\([^)]*\))?\s+)?mod\s+([A-Za-z_][A-Za-z0-9_]*)\s*\{/g;
  let match: RegExpExecArray | null;
  while ((match = modRegex.exec(sanitized)) !== null) {
    const braceStart = match.index + match[0].length - 1;
    const braceEnd = findMatchingDelimiter(sanitized, braceStart, '{', '}');
    if (braceEnd !== -1) {
      ranges.push({
        name: match[1],
        start: braceStart,
        end: braceEnd,
      });
    }
  }
  return ranges;
}

function deriveFileModulePath(srcDir: string, filePath: string): string[] {
  const rel = path.relative(srcDir, filePath).split(path.sep).join('/');
  if (rel === 'lib.rs' || rel === 'main.rs') return [];
  const noExt = rel.replace(/\.rs$/, '');
  const parts = noExt.split('/').filter(Boolean);
  if (parts[parts.length - 1] === 'mod') {
    parts.pop();
  }
  return parts;
}

function hasImportedTauriCommandAttr(sanitized: string): boolean {
  return (
    /\buse\s+tauri\s*::\s*command\b/.test(sanitized) ||
    /\buse\s+tauri\s*::\s*\{[^}]*\bcommand\b[^}]*\}/.test(sanitized)
  );
}

function hasImportedGenerateHandler(sanitized: string): boolean {
  return (
    /\buse\s+tauri\s*::\s*generate_handler\b/.test(sanitized) ||
    /\buse\s+tauri\s*::\s*\{[^}]*\bgenerate_handler\b[^}]*\}/.test(sanitized) ||
    /\buse\s+tauri\s*::\s*\*\s*;/.test(sanitized)
  );
}

function parseTauriCommandAttribute(rawAttrInner: string, allowBareCommand: boolean): {
  isTauriCommand: boolean;
  renameAll: string | null;
  attrAsync: boolean;
} {
  const trimmed = rawAttrInner.trim();
  const headMatch = /^([A-Za-z_][A-Za-z0-9_:\s]*?)(?:\(([\s\S]*)\))?$/.exec(trimmed);
  if (!headMatch) {
    return { isTauriCommand: false, renameAll: null, attrAsync: false };
  }

  const attrPath = headMatch[1].replace(/\s+/g, '');
  const isTauriCommand =
    attrPath === 'tauri::command' ||
    attrPath === '::tauri::command' ||
    (allowBareCommand && attrPath === 'command');

  if (!isTauriCommand) {
    return { isTauriCommand: false, renameAll: null, attrAsync: false };
  }

  const argsText = headMatch[2] ?? '';
  const renameMatch = /\brename_all\s*=\s*"([^"]+)"/.exec(argsText);
  const attrAsync = /\basync\b/.test(argsText);

  return {
    isTauriCommand: true,
    renameAll: renameMatch ? renameMatch[1] : null,
    attrAsync,
  };
}

function parseRustFileCommandsAndHandlers(
  srcDir: string,
  filePath: string
): {
  commands: TauriRustCommand[];
  handlers: TauriHandlerRegistration[];
} {
  const original = fs.readFileSync(filePath, 'utf8');
  if (!original.includes('command') && !original.includes('generate_handler')) {
    return { commands: [], handlers: [] };
  }
  const sanitized = sanitizeRustSource(original);
  const allowBareCommand = hasImportedTauriCommandAttr(sanitized);
  const allowBareGenerateHandler = hasImportedGenerateHandler(sanitized);
  const fileModulePath = deriveFileModulePath(srcDir, filePath);
  const inlineMods = findInlineModRanges(sanitized);
  const relativeFilePath = path.relative(srcDir, filePath).split(path.sep).join('/');

  const commands: TauriRustCommand[] = [];

  // 1. Scan for #[tauri::command] attributes followed by a Rust fn
  let cursor = 0;
  while (cursor < sanitized.length) {
    const attrIdx = sanitized.indexOf('#[', cursor);
    if (attrIdx === -1) break;
    const attrEnd = findMatchingDelimiter(sanitized, attrIdx + 1, '[', ']');
    if (attrEnd === -1) break;

    const rawAttrInner = original.slice(attrIdx + 2, attrEnd);
    const parsedAttr = parseTauriCommandAttribute(rawAttrInner, allowBareCommand);
    cursor = attrEnd + 1;

    if (!parsedAttr.isTauriCommand) continue;

    // Skip additional attributes (e.g. #[allow(...)], #[cfg(...)]) and whitespace before fn
    let pos = attrEnd + 1;
    while (pos < sanitized.length) {
      while (pos < sanitized.length && /\s/.test(sanitized[pos])) pos++;
      if (sanitized[pos] === '#' && sanitized[pos + 1] === '[') {
        const nextAttrEnd = findMatchingDelimiter(sanitized, pos + 1, '[', ']');
        if (nextAttrEnd === -1) break;
        pos = nextAttrEnd + 1;
      } else {
        break;
      }
    }

    // Match optional visibility + optional async/unsafe/const + fn <name>
    const fnHeaderSlice = sanitized.slice(pos, Math.min(sanitized.length, pos + 512));
    const fnMatch =
      /^(?:(pub(?:\s*\([^)]*\))?)\s+)?(?:(async)\s+)?(?:(?:unsafe|const)\s+)?(?:extern\s+(?:"[^"]*"\s+)?)?fn\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(
        fnHeaderSlice
      );
    if (!fnMatch) continue;

    const rawVis = fnMatch[1]?.replace(/\s+/g, '') ?? '';
    let visibility: TauriCommandVisibility = 'private';
    if (rawVis === 'pub') visibility = 'pub';
    else if (rawVis === 'pub(crate)') visibility = 'pub(crate)';
    else if (rawVis === 'pub(super)') visibility = 'pub(super)';
    else if (rawVis.startsWith('pub(')) visibility = 'pub(in)';

    const isAsync = Boolean(fnMatch[2]) || parsedAttr.attrAsync;
    const fnName = fnMatch[3];
    const fnStartOffset = pos;
    let sigPos = pos + fnMatch[0].length;

    // Skip whitespace & optional generic params <...>
    while (sigPos < sanitized.length && /\s/.test(sanitized[sigPos])) sigPos++;
    if (sanitized[sigPos] === '<') {
      const genericEnd = findMatchingDelimiter(sanitized, sigPos, '<', '>');
      if (genericEnd === -1) continue;
      sigPos = genericEnd + 1;
    }

    while (sigPos < sanitized.length && /\s/.test(sanitized[sigPos])) sigPos++;
    if (sanitized[sigPos] !== '(') continue;

    const paramsEnd = findMatchingDelimiter(sanitized, sigPos, '(', ')');
    if (paramsEnd === -1) continue;

    // Use original source for parameter list (sanitized has comments stripped, so combine carefully:
    // take sanitized slice for comments/strings safety, or strip comments from original param list)
    const paramsSanitized = sanitized.slice(sigPos + 1, paramsEnd);
    const rawParams = splitTopLevelCommas(paramsSanitized);
    const params: TauriCommandParam[] = [];

    for (const rawParam of rawParams) {
      // Strip leading parameter attributes like #[allow(unused)]
      let cleaned = rawParam.trim();
      while (cleaned.startsWith('#[')) {
        const endAttr = findMatchingDelimiter(cleaned, 1, '[', ']');
        if (endAttr === -1) break;
        cleaned = cleaned.slice(endAttr + 1).trim();
      }
      if (!cleaned) continue;

      const colonIdx = findTopLevelColon(cleaned);
      if (colonIdx === -1) continue;

      const rawPattern = cleaned.slice(0, colonIdx).trim();
      const rawType = normalizeRustType(cleaned.slice(colonIdx + 1));

      // Extract identifier from pattern (strip `mut `, `ref `, `&`)
      const identMatch = /([A-Za-z_][A-Za-z0-9_]*)\s*$/.exec(rawPattern);
      const paramName = identMatch ? identMatch[1] : rawPattern;
      const jsName =
        parsedAttr.renameAll === 'snake_case' ? paramName : snakeToCamelCase(paramName);

      const classified = classifyRustParamType(rawType);
      params.push({
        name: paramName,
        jsName,
        rustType: rawType,
        kind: classified.kind,
        isInjected: classified.kind !== 'arg',
        ...(classified.kind === 'state' ? { stateInnerType: classified.stateInnerType ?? null } : {}),
      });
    }

    // Parse optional return type `-> <ReturnType>` before `where` or `{` or `;`
    let afterParamsPos = paramsEnd + 1;
    while (afterParamsPos < sanitized.length && /\s/.test(sanitized[afterParamsPos])) {
      afterParamsPos++;
    }

    let returnType: string | null = null;
    if (sanitized[afterParamsPos] === '-' && sanitized[afterParamsPos + 1] === '>') {
      afterParamsPos += 2;
      while (afterParamsPos < sanitized.length && /\s/.test(sanitized[afterParamsPos])) {
        afterParamsPos++;
      }
      const retStart = afterParamsPos;
      let angle = 0;
      let paren = 0;
      let bracket = 0;
      let brace = 0;
      while (afterParamsPos < sanitized.length) {
        const ch = sanitized[afterParamsPos];
        if (ch === '<') angle++;
        else if (ch === '>' && angle > 0) angle--;
        else if (ch === '(') paren++;
        else if (ch === ')' && paren > 0) paren--;
        else if (ch === '[') bracket++;
        else if (ch === ']' && bracket > 0) bracket--;
        else if (ch === '{') {
          if (angle === 0 && paren === 0 && bracket === 0 && brace === 0) break;
          brace++;
        } else if (ch === '}' && brace > 0) brace--;
        else if (ch === ';' && angle === 0 && paren === 0 && bracket === 0 && brace === 0) break;
        else if (
          angle === 0 &&
          paren === 0 &&
          bracket === 0 &&
          brace === 0 &&
          sanitized.slice(afterParamsPos, afterParamsPos + 5) === 'where' &&
          (afterParamsPos === 0 || !/[A-Za-z0-9_]/.test(sanitized[afterParamsPos - 1])) &&
          !/[A-Za-z0-9_]/.test(sanitized[afterParamsPos + 5] ?? '')
        ) {
          break;
        }
        afterParamsPos++;
      }
      const normalizedRet = normalizeRustType(sanitized.slice(retStart, afterParamsPos));
      returnType = normalizedRet.length > 0 && normalizedRet !== '()' ? normalizedRet : null;
    }

    const enclosingInlineMods = inlineMods
      .filter((m) => m.start < fnStartOffset && fnStartOffset < m.end)
      .sort((a, b) => a.start - b.start)
      .map((m) => m.name);

    const modulePath = [...fileModulePath, ...enclosingInlineMods];
    const qualifiedPath = modulePath.length > 0 ? `${modulePath.join('::')}::${fnName}` : fnName;

    const usesState = params.some((p) => p.kind === 'state');
    const usesAppHandle = params.some((p) => p.kind === 'app_handle');
    const usesWindow = params.some(
      (p) => p.kind === 'window' || p.kind === 'webview_window' || p.kind === 'webview'
    );

    const unsupportedInjectedParams: string[] = [];
    for (const p of params) {
      if (p.kind === 'app_handle') unsupportedInjectedParams.push('AppHandle');
      else if (p.kind === 'window') unsupportedInjectedParams.push('Window');
      else if (p.kind === 'webview_window') unsupportedInjectedParams.push('WebviewWindow');
      else if (p.kind === 'webview') unsupportedInjectedParams.push('Webview');
      else if (p.kind === 'ipc_request') unsupportedInjectedParams.push('tauri::ipc::Request');
      else if (p.kind === 'channel') unsupportedInjectedParams.push('Channel');
    }

    commands.push({
      name: fnName,
      visibility,
      isPublic: visibility === 'pub',
      isAsync,
      renameAll: parsedAttr.renameAll,
      params,
      args: params.filter((p) => p.kind === 'arg'),
      usesState,
      usesAppHandle,
      usesWindow,
      unsupportedInjectedParams: Array.from(new Set(unsupportedInjectedParams)),
      returnType,
      returnsResult: isResultReturnType(returnType),
      filePath,
      relativeFilePath,
      modulePath,
      qualifiedPath,
      line: lineNumberAt(original, fnStartOffset),
      registeredInHandler: false,
    });

    cursor = paramsEnd + 1;
  }

  // 2. Scan for tauri::generate_handler![...] macro invocations
  const handlers: TauriHandlerRegistration[] = [];
  const handlerRegex = /\b(?:(tauri)\s*::\s*)?generate_handler\s*!\s*([\[({])/g;
  let hMatch: RegExpExecArray | null;
  while ((hMatch = handlerRegex.exec(sanitized)) !== null) {
    const isQualified = Boolean(hMatch[1]);
    if (!isQualified && !allowBareGenerateHandler) continue;

    const openChar = hMatch[2];
    const closeChar = openChar === '[' ? ']' : openChar === '(' ? ')' : '}';
    const openIdx = hMatch.index + hMatch[0].length - 1;
    const closeIdx = findMatchingDelimiter(sanitized, openIdx, openChar, closeChar);
    if (closeIdx === -1) continue;

    const body = sanitized.slice(openIdx + 1, closeIdx);
    const entries = body
      .split(',')
      .map((entry) => entry.replace(/\s+/g, '').trim())
      .filter((entry) => entry.length > 0);

    const macroLine = lineNumberAt(original, hMatch.index);
    for (const rawPath of entries) {
      const segments = rawPath.split('::').filter(Boolean);
      const commandName = segments[segments.length - 1] ?? rawPath;
      handlers.push({
        rawPath,
        commandName,
        filePath,
        line: macroLine,
      });
    }
  }

  return { commands, handlers };
}

function collectRustSourceFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const results: string[] = [];

  const walk = (currentDir: string): void => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(currentDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name === 'target' || entry.name === '.git' || entry.name === 'node_modules') {
        continue;
      }
      const fullPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (entry.isFile() && entry.name.endsWith('.rs')) {
        results.push(fullPath);
      }
    }
  };

  walk(dir);
  results.sort();
  return results;
}

function normalizeHandlerPath(rawPath: string): string {
  return rawPath.replace(/^(?:crate|self|super)::/, '');
}

interface RustFileScanCacheEntry {
  mtimeNs: bigint;
  size: bigint;
  commands: readonly TauriRustCommand[];
  handlers: readonly TauriHandlerRegistration[];
}

const MAX_RUST_FILE_SCAN_CACHE_ENTRIES = 20_000;
const rustFileScanCache = new Map<string, RustFileScanCacheEntry>();

function getCachedOrParseRustFile(
  resolvedSrcDir: string,
  rustFile: string
): {
  commands: readonly TauriRustCommand[];
  handlers: readonly TauriHandlerRegistration[];
} {
  let stat: fs.BigIntStats | null = null;
  try {
    stat = fs.statSync(rustFile, { bigint: true });
  } catch {
    return parseRustFileCommandsAndHandlers(resolvedSrcDir, rustFile);
  }

  const cacheKey = `${resolvedSrcDir}\0${rustFile}`;
  const cached = rustFileScanCache.get(cacheKey);
  if (cached && cached.mtimeNs === stat.mtimeNs && cached.size === stat.size) {
    return cached;
  }

  const parsed = parseRustFileCommandsAndHandlers(resolvedSrcDir, rustFile);
  if (rustFileScanCache.size >= MAX_RUST_FILE_SCAN_CACHE_ENTRIES) {
    rustFileScanCache.clear();
  }
  rustFileScanCache.set(cacheKey, {
    mtimeNs: stat.mtimeNs,
    size: stat.size,
    commands: parsed.commands,
    handlers: parsed.handlers,
  });
  return parsed;
}

/**
 * Recursively scans `src-tauri/src/**\/*.rs` for `#[tauri::command]` functions and
 * `tauri::generate_handler![...]` registrations.
 */
export function scanRustCommands(srcDir: string): {
  commands: TauriRustCommand[];
  registeredHandlers: TauriHandlerRegistration[];
  rustFiles: string[];
} {
  const resolvedSrcDir = path.resolve(srcDir);
  const rustFiles = collectRustSourceFiles(resolvedSrcDir);
  const commands: TauriRustCommand[] = [];
  const registeredHandlers: TauriHandlerRegistration[] = [];

  for (const rustFile of rustFiles) {
    const parsed = getCachedOrParseRustFile(resolvedSrcDir, rustFile);
    for (const cmd of parsed.commands) {
      commands.push({ ...cmd });
    }
    if (parsed.handlers.length > 0) {
      registeredHandlers.push(...parsed.handlers);
    }
  }

  // Reconcile registeredInHandler flags across all scanned files
  for (const cmd of commands) {
    cmd.registeredInHandler = registeredHandlers.some((reg) => {
      const normalized = normalizeHandlerPath(reg.rawPath);
      if (normalized === cmd.qualifiedPath) return true;
      if (cmd.qualifiedPath.endsWith(`::${normalized}`)) return true;
      if (!normalized.includes('::') && normalized === cmd.name) return true;
      return false;
    });
  }

  return { commands, registeredHandlers, rustFiles };
}

/**
 * Performs a full static scan of a Tauri v2/v1 project directory:
 * - Locates `tauri.conf.json` + `Cargo.toml`
 * - Parses `tauri.conf.json` (v2 & v1 fallback)
 * - Inspects `Cargo.toml`
 * - Detects crate structure (`lib.rs` / `main.rs`) and mobile targets (`gen/apple`, `gen/android`)
 * - Discovers all `#[tauri::command]` functions and `tauri::generate_handler![...]` registrations
 */
export function scanTauriProject(projectDir: string): TauriProjectScanResult {
  const resolvedDir = path.resolve(projectDir);
  const located = locateTauriProject(resolvedDir);
  if (!located) {
    throw new TauriProjectScanError(
      `Directory is not a Tauri project (expected src-tauri/tauri.conf.json or tauri.conf.json with src-tauri/Cargo.toml): ${resolvedDir}`,
      { filePath: resolvedDir }
    );
  }

  const config = parseTauriConfig(located.configPath, path.basename(resolvedDir));
  const cargo = parseCargoToml(located.cargoTomlPath);

  const srcDir = path.join(located.tauriDir, 'src');
  const libRsCandidate = cargo.libPath
    ? path.resolve(located.tauriDir, cargo.libPath)
    : path.join(srcDir, 'lib.rs');
  const hasLibRs = fs.existsSync(libRsCandidate);

  const binPathCandidate = cargo.bins[0]?.path
    ? path.resolve(located.tauriDir, cargo.bins[0].path)
    : path.join(srcDir, 'main.rs');
  const hasMainRs = fs.existsSync(binPathCandidate);

  let structureKind: TauriCrateStructureKind = 'unknown';
  if (hasLibRs && hasMainRs) structureKind = 'lib-and-bin';
  else if (hasLibRs) structureKind = 'lib-only';
  else if (hasMainRs) structureKind = 'bin-only';

  const { commands, registeredHandlers, rustFiles } = scanRustCommands(srcDir);

  const appleDir = path.join(located.tauriDir, 'gen', 'apple');
  const androidDir = path.join(located.tauriDir, 'gen', 'android');
  const hasApple = fs.existsSync(appleDir);
  const hasAndroid = fs.existsSync(androidDir);

  return {
    kind: 'tauri',
    projectDir: resolvedDir,
    tauriDir: located.tauriDir,
    configPath: located.configPath,
    cargoTomlPath: located.cargoTomlPath,
    config,
    cargo,
    crateStructure: {
      kind: structureKind,
      tauriDir: located.tauriDir,
      srcDir,
      hasLibRs,
      libRsPath: hasLibRs ? libRsCandidate : null,
      hasMainRs,
      mainRsPath: hasMainRs ? binPathCandidate : null,
      rustFiles,
    },
    mobileTargets: {
      apple: hasApple,
      android: hasAndroid,
      appleDir: hasApple ? appleDir : null,
      androidDir: hasAndroid ? androidDir : null,
    },
    commands,
    registeredHandlers,
  };
}
