/**
 * Android Manifest (`AndroidManifest.xml`), Gradle (`build.gradle` / `build.gradle.kts`),
 * Version Catalog (`gradle/libs.versions.toml`), Compose BOM closure validator, and
 * Android Resources (`res/values` & `res/values-night` `colors.xml` / `themes.xml`).
 */

import fs from 'node:fs';
import path from 'node:path';

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

function lineNumberAtOffset(text: string, offset: number): number {
  let line = 1;
  const limit = Math.min(offset, text.length);
  for (let i = 0; i < limit; i += 1) {
    if (text.charCodeAt(i) === 10) line += 1;
  }
  return line;
}

function decodeXmlEntities(raw: string): string {
  return raw
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function parseXmlAttrsWithOffsets(
  attrText: string,
  baseOffset: number,
  fullXml: string,
): Record<string, { value: string; line: number }> {
  const attrs: Record<string, { value: string; line: number }> = {};
  const attrRe = /([A-Za-z_][A-Za-z0-9_.:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let match: RegExpExecArray | null;
  while ((match = attrRe.exec(attrText)) !== null) {
    const key = match[1]!;
    const val = decodeXmlEntities(match[2] ?? match[3] ?? '');
    attrs[key] = {
      value: val,
      line: lineNumberAtOffset(fullXml, baseOffset + match.index),
    };
  }
  return attrs;
}

function maskXmlCommentsPreservingLines(xml: string): string {
  return xml.replace(/<!--[\s\S]*?-->/g, (block) =>
    block.replace(/[^\n]/g, ' '),
  );
}

function isExistingFile(p: string): boolean {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

function isExistingDir(p: string): boolean {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// 1. AndroidManifest.xml Parser & Activity Resolution
// ---------------------------------------------------------------------------

export type AndroidManifestErrorCode =
  | 'UNSUPPORTED_PROVIDER'
  | 'UNSUPPORTED_ANDROID_PROCESS'
  | 'UNSUPPORTED_APP_COMPONENT_FACTORY'
  | 'UNSUPPORTED_MANIFEST_PLACEHOLDER'
  | 'MALFORMED_MANIFEST';

export interface AndroidManifestDiagnostic {
  code: AndroidManifestErrorCode;
  message: string;
  filePath: string;
  line: number;
}

export interface AndroidIntentFilter {
  actions: string[];
  categories: string[];
}

export interface AndroidManifestApplication {
  name: string | null;
  theme: string | null;
  label: string | null;
  allowBackup: boolean | null;
  supportsRtl: boolean | null;
  enableOnBackInvokedCallback: boolean | null;
  line: number;
}

export interface AndroidManifestActivity {
  kind: 'activity';
  name: string;
  fqcn: string;
  exported: boolean | null;
  /** Android-accurate effective exportability. */
  isExported: boolean;
  enabled: boolean;
  theme: string | null;
  effectiveTheme: string | null;
  configChanges: string[];
  windowSoftInputMode: string[];
  enableOnBackInvokedCallback: boolean | null;
  intentFilters: AndroidIntentFilter[];
  isMainLauncher: boolean;
  line: number;
}

export interface AndroidManifestActivityAlias {
  kind: 'activity-alias';
  name: string;
  fqcn: string;
  targetActivity: string;
  targetFqcn: string;
  exported: boolean | null;
  isExported: boolean;
  enabled: boolean;
  intentFilters: AndroidIntentFilter[];
  isMainLauncher: boolean;
  line: number;
}

export interface ParsedAndroidManifest {
  filePath: string;
  packageName: string;
  minSdkVersion: number | null;
  targetSdkVersion: number | null;
  application: AndroidManifestApplication | null;
  activities: AndroidManifestActivity[];
  activityAliases: AndroidManifestActivityAlias[];
  launcherEntry: AndroidManifestActivity | AndroidManifestActivityAlias | null;
  errors: AndroidManifestDiagnostic[];
  ok: boolean;
}

export type ResolveActivityErrorCode =
  | 'ACTIVITY_NOT_FOUND'
  | 'ACTIVITY_DISABLED'
  | 'ACTIVITY_NOT_EXPORTED'
  | 'ALIAS_TARGET_MISSING'
  | 'NO_LAUNCHER_ACTIVITY';

export type ResolveLaunchActivityResult =
  | {
      ok: true;
      activity: AndroidManifestActivity;
      alias: AndroidManifestActivityAlias | null;
      launchedFqcn: string;
    }
  | {
      ok: false;
      code: ResolveActivityErrorCode;
      error: string;
      filePath: string;
      line?: number;
    };

export function resolveAndroidComponentFqcn(rawName: string, packageName: string): string {
  const trimmed = rawName.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('.')) {
    return packageName ? `${packageName}${trimmed}` : trimmed.slice(1);
  }
  if (!trimmed.includes('.') && packageName) {
    return `${packageName}.${trimmed}`;
  }
  return trimmed;
}

function parseOptionalBool(raw: string | undefined): boolean | null {
  if (raw === undefined) return null;
  const norm = raw.trim().toLowerCase();
  if (norm === 'true') return true;
  if (norm === 'false') return false;
  return null;
}

function splitPipeList(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .split('|')
    .map((s) => s.trim())
    .filter(Boolean);
}

function parseIntentFiltersFromBody(body: string): AndroidIntentFilter[] {
  const filters: AndroidIntentFilter[] = [];
  const filterRe = /<intent-filter\b[^>]*>([\s\S]*?)<\/intent-filter>/gi;
  let match: RegExpExecArray | null;
  while ((match = filterRe.exec(body)) !== null) {
    const inner = match[1] ?? '';
    const actions: string[] = [];
    const categories: string[] = [];

    const actionRe = /<action\b[^>]*android:name\s*=\s*(?:"([^"]+)"|'([^']+)')[^>]*\/?>/gi;
    let am: RegExpExecArray | null;
    while ((am = actionRe.exec(inner)) !== null) {
      actions.push(decodeXmlEntities(am[1] ?? am[2] ?? ''));
    }

    const catRe = /<category\b[^>]*android:name\s*=\s*(?:"([^"]+)"|'([^']+)')[^>]*\/?>/gi;
    let cm: RegExpExecArray | null;
    while ((cm = catRe.exec(inner)) !== null) {
      categories.push(decodeXmlEntities(cm[1] ?? cm[2] ?? ''));
    }

    filters.push({ actions, categories });
  }
  return filters;
}

function hasMainLauncherFilter(filters: readonly AndroidIntentFilter[]): boolean {
  return filters.some(
    (f) =>
      f.actions.includes('android.intent.action.MAIN') &&
      f.categories.includes('android.intent.category.LAUNCHER'),
  );
}

/**
 * Parses an `AndroidManifest.xml` document with exact line reporting.
 * Rejects `<provider>`, `android:process`, `android:appComponentFactory`, and
 * `${...}` manifest placeholders with file & line diagnostics.
 */
export function parseAndroidManifest(
  xml: string,
  filePath = 'AndroidManifest.xml',
): ParsedAndroidManifest {
  const masked = maskXmlCommentsPreservingLines(xml);
  const errors: AndroidManifestDiagnostic[] = [];

  // 1. Reject `${...}` manifest placeholders anywhere outside XML comments
  const placeholderRe = /\$\{([^}]+)\}/g;
  let phMatch: RegExpExecArray | null;
  while ((phMatch = placeholderRe.exec(masked)) !== null) {
    const line = lineNumberAtOffset(masked, phMatch.index);
    errors.push({
      code: 'UNSUPPORTED_MANIFEST_PLACEHOLDER',
      message: `Unsupported manifest placeholder "\${${phMatch[1]}}" at ${filePath}:${line}. Replace with a literal value.`,
      filePath,
      line,
    });
  }

  // 2. Reject `<provider>` components
  const providerRe = /<provider(?=[\s/>])[^>]*>/gi;
  let provMatch: RegExpExecArray | null;
  while ((provMatch = providerRe.exec(masked)) !== null) {
    const line = lineNumberAtOffset(masked, provMatch.index);
    errors.push({
      code: 'UNSUPPORTED_PROVIDER',
      message: `Unsupported <provider> component declared in ${filePath}:${line}. ContentProviders are not supported in the clean-room simulator.`,
      filePath,
      line,
    });
  }

  // 3. Reject `android:process` attributes on any tag
  const processRe = /\bandroid:process\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let procMatch: RegExpExecArray | null;
  while ((procMatch = processRe.exec(masked)) !== null) {
    const line = lineNumberAtOffset(masked, procMatch.index);
    const val = procMatch[1] ?? procMatch[2] ?? '';
    errors.push({
      code: 'UNSUPPORTED_ANDROID_PROCESS',
      message: `Unsupported android:process="${val}" at ${filePath}:${line}. Multi-process Android components are not supported.`,
      filePath,
      line,
    });
  }

  // 4. Reject `android:appComponentFactory` attributes
  const factoryRe = /\bandroid:appComponentFactory\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let facMatch: RegExpExecArray | null;
  while ((facMatch = factoryRe.exec(masked)) !== null) {
    const line = lineNumberAtOffset(masked, facMatch.index);
    const val = facMatch[1] ?? facMatch[2] ?? '';
    errors.push({
      code: 'UNSUPPORTED_APP_COMPONENT_FACTORY',
      message: `Unsupported android:appComponentFactory="${val}" at ${filePath}:${line}. Custom AppComponentFactory classes are not supported.`,
      filePath,
      line,
    });
  }

  // 5. Parse <manifest> package
  const manifestTagMatch = /<manifest(?=[\s/>])([^>]*)>/i.exec(masked);
  let packageName = '';
  if (manifestTagMatch) {
    const attrs = parseXmlAttrsWithOffsets(
      manifestTagMatch[1] ?? '',
      manifestTagMatch.index + '<manifest'.length,
      masked,
    );
    packageName = attrs.package?.value ?? '';
  } else {
    errors.push({
      code: 'MALFORMED_MANIFEST',
      message: `Missing <manifest> root element in ${filePath}:1.`,
      filePath,
      line: 1,
    });
  }

  // Optional <uses-sdk>
  let minSdkVersion: number | null = null;
  let targetSdkVersion: number | null = null;
  const usesSdkMatch = /<uses-sdk(?=[\s/>])([^>]*)\/?>/i.exec(masked);
  if (usesSdkMatch) {
    const sdkAttrs = parseXmlAttrsWithOffsets(
      usesSdkMatch[1] ?? '',
      usesSdkMatch.index + '<uses-sdk'.length,
      masked,
    );
    if (sdkAttrs['android:minSdkVersion']) {
      const parsed = Number.parseInt(sdkAttrs['android:minSdkVersion'].value, 10);
      if (Number.isFinite(parsed)) minSdkVersion = parsed;
    }
    if (sdkAttrs['android:targetSdkVersion']) {
      const parsed = Number.parseInt(sdkAttrs['android:targetSdkVersion'].value, 10);
      if (Number.isFinite(parsed)) targetSdkVersion = parsed;
    }
  }

  // 6. Parse <application>
  let application: AndroidManifestApplication | null = null;
  const appOpenMatch = /<application(?=[\s/>])([^>]*)>/i.exec(masked);
  if (appOpenMatch) {
    const appLine = lineNumberAtOffset(masked, appOpenMatch.index);
    const attrs = parseXmlAttrsWithOffsets(
      appOpenMatch[1] ?? '',
      appOpenMatch.index + '<application'.length,
      masked,
    );
    application = {
      name: attrs['android:name']?.value ?? null,
      theme: attrs['android:theme']?.value ?? null,
      label: attrs['android:label']?.value ?? null,
      allowBackup: parseOptionalBool(attrs['android:allowBackup']?.value),
      supportsRtl: parseOptionalBool(attrs['android:supportsRtl']?.value),
      enableOnBackInvokedCallback: parseOptionalBool(attrs['android:enableOnBackInvokedCallback']?.value),
      line: appLine,
    };
  }

  // 7. Parse <activity> elements (self-closing or with body; never match <activity-alias>)
  const activities: AndroidManifestActivity[] = [];
  const activityRe = /<activity(?=[\s/>])([^>]*?)(?:\/>|>([\s\S]*?)<\/activity>)/gi;
  let actMatch: RegExpExecArray | null;
  while ((actMatch = activityRe.exec(masked)) !== null) {
    const attrStr = actMatch[1] ?? '';
    const body = actMatch[2] ?? '';
    const line = lineNumberAtOffset(masked, actMatch.index);
    const attrs = parseXmlAttrsWithOffsets(attrStr, actMatch.index + '<activity'.length, masked);
    const rawName = attrs['android:name']?.value ?? '';
    if (!rawName) continue;

    const fqcn = resolveAndroidComponentFqcn(rawName, packageName);
    const intentFilters = parseIntentFiltersFromBody(body);
    const isMainLauncher = hasMainLauncherFilter(intentFilters);
    const exported = parseOptionalBool(attrs['android:exported']?.value);
    const isExported = exported !== null ? exported : intentFilters.length > 0;
    const enabled = parseOptionalBool(attrs['android:enabled']?.value) ?? true;
    const theme = attrs['android:theme']?.value ?? null;
    const backProp = parseOptionalBool(attrs['android:enableOnBackInvokedCallback']?.value);

    activities.push({
      kind: 'activity',
      name: rawName,
      fqcn,
      exported,
      isExported,
      enabled,
      theme,
      effectiveTheme: theme ?? application?.theme ?? null,
      configChanges: splitPipeList(attrs['android:configChanges']?.value),
      windowSoftInputMode: splitPipeList(attrs['android:windowSoftInputMode']?.value),
      enableOnBackInvokedCallback: backProp ?? application?.enableOnBackInvokedCallback ?? null,
      intentFilters,
      isMainLauncher,
      line,
    });
  }

  // 8. Parse <activity-alias> elements
  const activityAliases: AndroidManifestActivityAlias[] = [];
  const aliasRe = /<activity-alias(?=[\s/>])([^>]*?)(?:\/>|>([\s\S]*?)<\/activity-alias>)/gi;
  let aliasMatch: RegExpExecArray | null;
  while ((aliasMatch = aliasRe.exec(masked)) !== null) {
    const attrStr = aliasMatch[1] ?? '';
    const body = aliasMatch[2] ?? '';
    const line = lineNumberAtOffset(masked, aliasMatch.index);
    const attrs = parseXmlAttrsWithOffsets(attrStr, aliasMatch.index + '<activity-alias'.length, masked);
    const rawName = attrs['android:name']?.value ?? '';
    const rawTarget = attrs['android:targetActivity']?.value ?? '';
    if (!rawName || !rawTarget) continue;

    const fqcn = resolveAndroidComponentFqcn(rawName, packageName);
    const targetFqcn = resolveAndroidComponentFqcn(rawTarget, packageName);
    const intentFilters = parseIntentFiltersFromBody(body);
    const isMainLauncher = hasMainLauncherFilter(intentFilters);
    const exported = parseOptionalBool(attrs['android:exported']?.value);
    const isExported = exported !== null ? exported : intentFilters.length > 0;
    const enabled = parseOptionalBool(attrs['android:enabled']?.value) ?? true;

    activityAliases.push({
      kind: 'activity-alias',
      name: rawName,
      fqcn,
      targetActivity: rawTarget,
      targetFqcn,
      exported,
      isExported,
      enabled,
      intentFilters,
      isMainLauncher,
      line,
    });
  }

  const launcherEntry: AndroidManifestActivity | AndroidManifestActivityAlias | null =
    activities.find((a) => a.isMainLauncher && a.enabled && a.isExported) ??
    activityAliases.find((a) => a.isMainLauncher && a.enabled && a.isExported) ??
    activities.find((a) => a.isMainLauncher && a.enabled) ??
    activityAliases.find((a) => a.isMainLauncher && a.enabled) ??
    activities.find((a) => a.isMainLauncher) ??
    activityAliases.find((a) => a.isMainLauncher) ??
    null;

  return {
    filePath,
    packageName,
    minSdkVersion,
    targetSdkVersion,
    application,
    activities,
    activityAliases,
    launcherEntry,
    errors,
    ok: errors.length === 0,
  };
}

/**
 * Resolves either the default `MAIN`/`LAUNCHER` Activity or an explicit `--activity`
 * component name (`.SettingsActivity`, `SettingsActivity`, or FQCN) with
 * Android-accurate errors (`ACTIVITY_NOT_FOUND`, `ACTIVITY_DISABLED`,
 * `ACTIVITY_NOT_EXPORTED`, `ALIAS_TARGET_MISSING`, `NO_LAUNCHER_ACTIVITY`).
 */
export function resolveLaunchActivity(
  manifest: ParsedAndroidManifest,
  requestedActivity?: string,
  packageOverride?: string,
): ResolveLaunchActivityResult {
  const effectivePkg = manifest.packageName || packageOverride || '';

  const withEffectiveActivity = (act: AndroidManifestActivity): AndroidManifestActivity => {
    const resolvedFqcn = resolveAndroidComponentFqcn(act.name, effectivePkg);
    return resolvedFqcn === act.fqcn ? act : { ...act, fqcn: resolvedFqcn };
  };

  const withEffectiveAlias = (alias: AndroidManifestActivityAlias): AndroidManifestActivityAlias => {
    const resolvedFqcn = resolveAndroidComponentFqcn(alias.name, effectivePkg);
    const resolvedTargetFqcn = resolveAndroidComponentFqcn(alias.targetActivity, effectivePkg);
    return resolvedFqcn === alias.fqcn && resolvedTargetFqcn === alias.targetFqcn
      ? alias
      : { ...alias, fqcn: resolvedFqcn, targetFqcn: resolvedTargetFqcn };
  };

  const findTargetForAlias = (alias: AndroidManifestActivityAlias): ResolveLaunchActivityResult => {
    const effAlias = withEffectiveAlias(alias);
    if (!effAlias.enabled) {
      return {
        ok: false,
        code: 'ACTIVITY_DISABLED',
        error: `Activity alias "${effAlias.fqcn}" is disabled (android:enabled="false") and cannot be launched.`,
        filePath: manifest.filePath,
        line: effAlias.line,
      };
    }
    if (!effAlias.isExported) {
      return {
        ok: false,
        code: 'ACTIVITY_NOT_EXPORTED',
        error: `Permission Denial: Activity alias "${effAlias.fqcn}" is not exported (android:exported="false").`,
        filePath: manifest.filePath,
        line: effAlias.line,
      };
    }
    const target = manifest.activities.find(
      (a) =>
        a.fqcn === alias.targetFqcn ||
        a.name === alias.targetActivity ||
        resolveAndroidComponentFqcn(a.name, effectivePkg) === effAlias.targetFqcn,
    );
    if (!target) {
      return {
        ok: false,
        code: 'ALIAS_TARGET_MISSING',
        error: `Activity alias "${effAlias.fqcn}" references missing targetActivity "${effAlias.targetActivity}".`,
        filePath: manifest.filePath,
        line: effAlias.line,
      };
    }
    const effTarget = withEffectiveActivity(target);
    if (!effTarget.enabled) {
      return {
        ok: false,
        code: 'ACTIVITY_DISABLED',
        error: `Target activity "${effTarget.fqcn}" of alias "${effAlias.fqcn}" is disabled (android:enabled="false").`,
        filePath: manifest.filePath,
        line: effTarget.line,
      };
    }
    return {
      ok: true,
      activity: effTarget,
      alias: effAlias,
      launchedFqcn: effAlias.fqcn,
    };
  };

  if (!requestedActivity || requestedActivity.trim().length === 0) {
    const launcher = manifest.launcherEntry;
    if (!launcher) {
      return {
        ok: false,
        code: 'NO_LAUNCHER_ACTIVITY',
        error: `No MAIN/LAUNCHER activity declared in ${manifest.filePath}.`,
        filePath: manifest.filePath,
      };
    }
    if (launcher.kind === 'activity-alias') {
      return findTargetForAlias(launcher);
    }
    const effLauncher = withEffectiveActivity(launcher);
    if (!effLauncher.enabled) {
      return {
        ok: false,
        code: 'ACTIVITY_DISABLED',
        error: `Launcher activity "${effLauncher.fqcn}" is disabled (android:enabled="false").`,
        filePath: manifest.filePath,
        line: effLauncher.line,
      };
    }
    if (!effLauncher.isExported) {
      return {
        ok: false,
        code: 'ACTIVITY_NOT_EXPORTED',
        error: `Permission Denial: Launcher activity "${effLauncher.fqcn}" is not exported (android:exported="false").`,
        filePath: manifest.filePath,
        line: effLauncher.line,
      };
    }
    return {
      ok: true,
      activity: effLauncher,
      alias: null,
      launchedFqcn: effLauncher.fqcn,
    };
  }

  const normalizedReq = resolveAndroidComponentFqcn(requestedActivity, effectivePkg);
  const matchesName = (entry: { name: string; fqcn: string }): boolean =>
    entry.fqcn === normalizedReq ||
    entry.name === requestedActivity.trim() ||
    resolveAndroidComponentFqcn(entry.name, effectivePkg) === normalizedReq;

  const matchedActivity = manifest.activities.find(matchesName);
  if (matchedActivity) {
    const effActivity = withEffectiveActivity(matchedActivity);
    if (!effActivity.enabled) {
      return {
        ok: false,
        code: 'ACTIVITY_DISABLED',
        error: `Activity "${effActivity.fqcn}" is disabled (android:enabled="false") and cannot be launched.`,
        filePath: manifest.filePath,
        line: effActivity.line,
      };
    }
    if (!effActivity.isExported) {
      return {
        ok: false,
        code: 'ACTIVITY_NOT_EXPORTED',
        error: `Permission Denial: Activity "${effActivity.fqcn}" is not exported (android:exported="false").`,
        filePath: manifest.filePath,
        line: effActivity.line,
      };
    }
    return {
      ok: true,
      activity: effActivity,
      alias: null,
      launchedFqcn: effActivity.fqcn,
    };
  }

  const matchedAlias = manifest.activityAliases.find(matchesName);
  if (matchedAlias) {
    return findTargetForAlias(matchedAlias);
  }

  const available = [
    ...manifest.activities.map((a) => resolveAndroidComponentFqcn(a.name, effectivePkg)),
    ...manifest.activityAliases.map((a) => resolveAndroidComponentFqcn(a.name, effectivePkg)),
  ];
  return {
    ok: false,
    code: 'ACTIVITY_NOT_FOUND',
    error: `Activity "${requestedActivity}" not found in ${manifest.filePath}${
      available.length > 0 ? ` (declared: ${available.join(', ')})` : ''
    }.`,
    filePath: manifest.filePath,
  };
}

// ---------------------------------------------------------------------------
// 2. Gradle (`build.gradle` / `build.gradle.kts`) & `gradle/libs.versions.toml`
// ---------------------------------------------------------------------------

export interface VersionCatalogLibrary {
  alias: string;
  group: string;
  name: string;
  version: string | null;
  versionRef: string | null;
  line: number;
}

export interface VersionCatalogPlugin {
  alias: string;
  id: string;
  version: string | null;
  versionRef: string | null;
  line: number;
}

export interface ParsedVersionCatalog {
  filePath: string | null;
  versions: Record<string, string>;
  libraries: Record<string, VersionCatalogLibrary>;
  plugins: Record<string, VersionCatalogPlugin>;
  bundles: Record<string, string[]>;
}

export interface GradlePluginEntry {
  id: string;
  version: string | null;
  fromCatalogAlias: string | null;
  filePath: string;
  line: number;
}

export interface GradleDependencyEntry {
  configuration: string;
  group: string;
  name: string;
  version: string | null;
  coordinate: string;
  isPlatformBom: boolean;
  fromCatalogAlias: string | null;
  filePath: string;
  line: number;
}

export type GradleDiagnosticKind =
  | 'UNSUPPORTED_PLUGIN'
  | 'UNSUPPORTED_DEPENDENCY'
  | 'NON_LITERAL_EXPRESSION'
  | 'UNKNOWN_CATALOG_ALIAS';

export interface GradleDiagnostic {
  kind: GradleDiagnosticKind;
  id: string;
  message: string;
  filePath: string;
  line: number;
}

export interface ParsedGradleProject {
  projectDir: string;
  buildGradleFiles: string[];
  catalog: ParsedVersionCatalog;
  namespace: string | null;
  applicationId: string | null;
  compileSdk: number | null;
  minSdk: number | null;
  targetSdk: number | null;
  composeBomCoordinate: string | null;
  plugins: GradlePluginEntry[];
  dependencies: GradleDependencyEntry[];
  unsupportedPlugins: GradleDiagnostic[];
  unsupportedDependencies: GradleDiagnostic[];
  nonLiteralExpressions: GradleDiagnostic[];
  diagnostics: GradleDiagnostic[];
  ok: boolean;
}

/**
 * Pinned Jetpack Compose & AndroidX plugin / dependency closure supported by OpenPeach.
 */
export const PINNED_COMPOSE_CLOSURE = {
  supportedPlugins: new Set<string>([
    'com.android.application',
    'com.android.library',
    'org.jetbrains.kotlin.android',
    'org.jetbrains.kotlin.plugin.compose',
    'org.jetbrains.kotlin.multiplatform',
    'org.jetbrains.compose',
  ]),
  supportedDependencyGroups: [
    'androidx.compose',
    'androidx.compose.ui',
    'androidx.compose.foundation',
    'androidx.compose.material',
    'androidx.compose.material3',
    'androidx.compose.runtime',
    'androidx.compose.animation',
    'androidx.activity',
    'androidx.core',
    'androidx.lifecycle',
    'androidx.navigation',
    'org.jetbrains.kotlin',
    'org.jetbrains.kotlinx',
    'org.jetbrains.compose',
    'com.google.android.material',
  ],
  testConfigurations: new Set<string>([
    'testImplementation',
    'androidTestImplementation',
    'testRuntimeOnly',
    'androidTestRuntimeOnly',
  ]),
} as const;

function normalizeCatalogKey(raw: string): string {
  return raw.trim().replace(/[._]/g, '-').toLowerCase();
}

function stripTomlLineComment(line: string): string {
  let inDouble = false;
  let inSingle = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]!;
    if (ch === '"' && !inSingle) {
      let backslashes = 0;
      for (let b = i - 1; b >= 0 && line[b] === '\\'; b -= 1) {
        backslashes += 1;
      }
      if (backslashes % 2 === 0) {
        inDouble = !inDouble;
      }
    } else if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
    } else if (ch === '#' && !inDouble && !inSingle) {
      return line.slice(0, i);
    }
  }
  return line;
}

function countTomlBracketsOutsideQuotes(text: string): number {
  let depth = 0;
  let inDouble = false;
  let inSingle = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if (ch === '"' && !inSingle) {
      let backslashes = 0;
      for (let b = i - 1; b >= 0 && text[b] === '\\'; b -= 1) {
        backslashes += 1;
      }
      if (backslashes % 2 === 0) inDouble = !inDouble;
    } else if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
    } else if (!inDouble && !inSingle) {
      if (ch === '[') depth += 1;
      else if (ch === ']') depth -= 1;
    }
  }
  return depth;
}

function parseTomlInlineTable(raw: string): Record<string, string> {
  const result: Record<string, string> = {};
  const inner = raw.trim().replace(/^\{/, '').replace(/\}$/, '');

  // First extract nested inline tables like `version = { ref = "composeBom" }`
  const maskedInner = inner.replace(
    /([A-Za-z0-9_.-]+)\s*=\s*\{([^{}]*)\}/g,
    (_m, outerKey: string, nestedBody: string) => {
      const nestedPairRe = /([A-Za-z0-9_.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
      let nm: RegExpExecArray | null;
      while ((nm = nestedPairRe.exec(nestedBody)) !== null) {
        result[`${outerKey.trim()}.${nm[1]!.trim()}`] = nm[2] ?? nm[3] ?? '';
      }
      return '';
    },
  );

  const pairRe = /([A-Za-z0-9_.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m: RegExpExecArray | null;
  while ((m = pairRe.exec(maskedInner)) !== null) {
    result[m[1]!.trim()] = m[2] ?? m[3] ?? '';
  }
  return result;
}

export function parseVersionCatalogToml(
  tomlContent: string,
  filePath: string | null = 'gradle/libs.versions.toml',
): ParsedVersionCatalog {
  const versions: Record<string, string> = {};
  const libraries: Record<string, VersionCatalogLibrary> = {};
  const plugins: Record<string, VersionCatalogPlugin> = {};
  const bundles: Record<string, string[]> = {};

  let section = '';
  const lines = tomlContent.split(/\r?\n/);

  for (let i = 0; i < lines.length; i += 1) {
    const lineNo = i + 1;
    const stripped = stripTomlLineComment(lines[i]!).trim();
    if (!stripped) continue;

    const secMatch = /^\[([A-Za-z0-9_.-]+)\]$/.exec(stripped);
    if (secMatch) {
      section = secMatch[1]!.trim().toLowerCase();
      continue;
    }

    const eqIdx = stripped.indexOf('=');
    if (eqIdx === -1) continue;
    const key = stripped.slice(0, eqIdx).trim().replace(/^["']|["']$/g, '');
    let rhs = stripped.slice(eqIdx + 1).trim();
    const normKey = normalizeCatalogKey(key);

    if (section === 'versions') {
      const strMatch = /^["']([^"']*)["']$/.exec(rhs);
      if (strMatch) {
        versions[normKey] = strMatch[1]!;
        versions[key] = strMatch[1]!;
      } else if (rhs.startsWith('{')) {
        const tbl = parseTomlInlineTable(rhs);
        const val = tbl.strictly ?? tbl.require ?? tbl.prefer ?? '';
        if (val) {
          versions[normKey] = val;
          versions[key] = val;
        }
      }
    } else if (section === 'libraries') {
      const strMatch = /^["']([^"']+)["']$/.exec(rhs);
      if (strMatch) {
        const parts = strMatch[1]!.split(':');
        if (parts.length >= 2) {
          libraries[normKey] = {
            alias: key,
            group: parts[0]!,
            name: parts[1]!,
            version: parts[2] ?? null,
            versionRef: null,
            line: lineNo,
          };
        }
      } else if (rhs.startsWith('{')) {
        const tbl = parseTomlInlineTable(rhs);
        let group = tbl.group ?? '';
        let name = tbl.name ?? '';
        if (tbl.module && tbl.module.includes(':')) {
          const [g, n] = tbl.module.split(':');
          group = g!;
          name = n!;
        }
        const versionRef = tbl['version.ref'] ?? null;
        const inlineVer =
          tbl.version ?? tbl['version.strictly'] ?? tbl['version.require'] ?? tbl['version.prefer'] ?? null;
        if (group && name) {
          libraries[normKey] = {
            alias: key,
            group,
            name,
            version: versionRef ? null : inlineVer,
            versionRef,
            line: lineNo,
          };
        }
      }
    } else if (section === 'plugins') {
      const strMatch = /^["']([^"']+)["']$/.exec(rhs);
      if (strMatch) {
        const [id, ver] = strMatch[1]!.split(':');
        if (id) {
          plugins[normKey] = {
            alias: key,
            id,
            version: ver ?? null,
            versionRef: null,
            line: lineNo,
          };
        }
      } else if (rhs.startsWith('{')) {
        const tbl = parseTomlInlineTable(rhs);
        const id = tbl.id ?? '';
        const versionRef = tbl['version.ref'] ?? null;
        const inlineVer =
          tbl.version ?? tbl['version.strictly'] ?? tbl['version.require'] ?? tbl['version.prefer'] ?? null;
        if (id) {
          plugins[normKey] = {
            alias: key,
            id,
            version: versionRef ? null : inlineVer,
            versionRef,
            line: lineNo,
          };
        }
      }
    } else if (section === 'bundles') {
      if (rhs.startsWith('[')) {
        let bracketDepth = countTomlBracketsOutsideQuotes(rhs);
        while (bracketDepth > 0 && i + 1 < lines.length) {
          i += 1;
          const nextPart = stripTomlLineComment(lines[i]!).trim();
          if (!nextPart) continue;
          rhs += ` ${nextPart}`;
          bracketDepth += countTomlBracketsOutsideQuotes(nextPart);
        }
        const listMatch = /^\[([\s\S]*)\]$/.exec(rhs.trim());
        if (listMatch) {
          bundles[normKey] = Array.from(listMatch[1]!.matchAll(/["']([^"']+)["']/g)).map((m) =>
            normalizeCatalogKey(m[1]!),
          );
        }
      }
    }
  }

  // Second pass: resolve `version.ref` after all `[versions]` entries have been parsed
  for (const lib of Object.values(libraries)) {
    if (lib.version === null && lib.versionRef) {
      lib.version = versions[normalizeCatalogKey(lib.versionRef)] ?? versions[lib.versionRef] ?? null;
    }
  }
  for (const plugin of Object.values(plugins)) {
    if (plugin.version === null && plugin.versionRef) {
      plugin.version = versions[normalizeCatalogKey(plugin.versionRef)] ?? versions[plugin.versionRef] ?? null;
    }
  }

  return { filePath, versions, libraries, plugins, bundles };
}

function isSupportedDependency(group: string, name: string): boolean {
  if (PINNED_COMPOSE_CLOSURE.supportedDependencyGroups.includes(group as never)) {
    return true;
  }
  if (group.startsWith('androidx.compose.') || group.startsWith('org.jetbrains.compose.')) {
    return true;
  }
  if (group === 'androidx.compose' && name === 'compose-bom') return true;
  return false;
}

function stripGradleLineComments(content: string): string[] {
  let inBlockComment = false;
  return content.split(/\r?\n/).map((line) => {
    let out = '';
    let inDouble = false;
    let inSingle = false;
    for (let i = 0; i < line.length; i += 1) {
      const ch = line[i]!;
      const next = line[i + 1];
      if (inBlockComment) {
        if (ch === '*' && next === '/') {
          inBlockComment = false;
          i += 1;
        }
        continue;
      }
      if (!inDouble && !inSingle) {
        if (ch === '/' && next === '/') break;
        if (ch === '/' && next === '*') {
          inBlockComment = true;
          i += 1;
          continue;
        }
      }
      if (ch === '"' && !inSingle && line[i - 1] !== '\\') inDouble = !inDouble;
      else if (ch === "'" && !inDouble && line[i - 1] !== '\\') inSingle = !inSingle;
      out += ch;
    }
    return out;
  });
}

function findGradleBuildFiles(projectDir: string): string[] {
  const candidates = [
    path.join(projectDir, 'app', 'build.gradle.kts'),
    path.join(projectDir, 'app', 'build.gradle'),
    path.join(projectDir, 'build.gradle.kts'),
    path.join(projectDir, 'build.gradle'),
  ];
  return candidates.filter((p) => isExistingFile(p));
}

function countBracesOutsideQuotes(line: string): { opens: number; closes: number } {
  let opens = 0;
  let closes = 0;
  let inDouble = false;
  let inSingle = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]!;
    if (ch === '"' && !inSingle && line[i - 1] !== '\\') {
      inDouble = !inDouble;
    } else if (ch === "'" && !inDouble && line[i - 1] !== '\\') {
      inSingle = !inSingle;
    } else if (!inDouble && !inSingle) {
      if (ch === '{') opens += 1;
      else if (ch === '}') closes += 1;
    }
  }
  return { opens, closes };
}

function splitGradleInlineStatements(blockText: string): string[] {
  const statements: string[] = [];
  let current = '';
  let inDouble = false;
  let inSingle = false;
  let parenDepth = 0;
  let braceDepth = 0;
  for (let i = 0; i < blockText.length; i += 1) {
    const ch = blockText[i]!;
    if (ch === '"' && !inSingle && blockText[i - 1] !== '\\') {
      inDouble = !inDouble;
    } else if (ch === "'" && !inDouble && blockText[i - 1] !== '\\') {
      inSingle = !inSingle;
    } else if (!inDouble && !inSingle) {
      if (ch === '(') parenDepth += 1;
      else if (ch === ')' && parenDepth > 0) parenDepth -= 1;
      else if (ch === '{') braceDepth += 1;
      else if (ch === '}' && braceDepth > 0) braceDepth -= 1;
      else if (ch === ';' && parenDepth === 0 && braceDepth === 0) {
        const trimmed = current.trim();
        if (trimmed) statements.push(trimmed);
        current = '';
        continue;
      }
    }
    current += ch;
  }
  const tail = current.trim();
  if (tail) statements.push(tail);
  return statements;
}

function stripTrailingGradleClosure(raw: string): string {
  let inDouble = false;
  let inSingle = false;
  let parenDepth = 0;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]!;
    if (ch === '"' && !inSingle && raw[i - 1] !== '\\') {
      inDouble = !inDouble;
    } else if (ch === "'" && !inDouble && raw[i - 1] !== '\\') {
      inSingle = !inSingle;
    } else if (!inDouble && !inSingle) {
      if (ch === '(') parenDepth += 1;
      else if (ch === ')' && parenDepth > 0) parenDepth -= 1;
      else if (ch === '{' && parenDepth === 0) {
        return raw.slice(0, i).trim().replace(/,\s*$/, '').trim();
      }
    }
  }
  return raw.trim();
}

function unwrapOuterParens(expr: string): string {
  const trimmed = expr.trim();
  if (!trimmed.startsWith('(') || !trimmed.endsWith(')')) return trimmed;
  let inDouble = false;
  let inSingle = false;
  let depth = 0;
  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i]!;
    if (ch === '"' && !inSingle && trimmed[i - 1] !== '\\') {
      inDouble = !inDouble;
    } else if (ch === "'" && !inDouble && trimmed[i - 1] !== '\\') {
      inSingle = !inSingle;
    } else if (!inDouble && !inSingle) {
      if (ch === '(') depth += 1;
      else if (ch === ')') {
        depth -= 1;
        if (depth === 0 && i < trimmed.length - 1) {
          return trimmed;
        }
      }
    }
  }
  return depth === 0 ? trimmed.slice(1, -1).trim() : trimmed;
}

/**
 * Parses `gradle/libs.versions.toml` and `build.gradle` / `build.gradle.kts` files,
 * resolves Compose BOM (`platform(...)`), and validates plugins, dependencies, and
 * literal expressions against the pinned Compose closure with exact file & line reports.
 */
export function parseGradleAndCatalog(projectDir: string): ParsedGradleProject {
  const rootDir = path.resolve(projectDir);
  const catalogPath = path.join(rootDir, 'gradle', 'libs.versions.toml');
  const catalog: ParsedVersionCatalog = isExistingFile(catalogPath)
    ? parseVersionCatalogToml(fs.readFileSync(catalogPath, 'utf8'), catalogPath)
    : { filePath: null, versions: {}, libraries: {}, plugins: {}, bundles: {} };

  const buildGradleFiles = findGradleBuildFiles(rootDir);

  let namespace: string | null = null;
  let applicationId: string | null = null;
  let compileSdk: number | null = null;
  let minSdk: number | null = null;
  let targetSdk: number | null = null;
  let composeBomCoordinate: string | null = null;

  const plugins: GradlePluginEntry[] = [];
  const dependencies: GradleDependencyEntry[] = [];
  const unsupportedPlugins: GradleDiagnostic[] = [];
  const unsupportedDependencies: GradleDiagnostic[] = [];
  const nonLiteralExpressions: GradleDiagnostic[] = [];
  const diagnostics: GradleDiagnostic[] = [];

  const pushDiag = (diag: GradleDiagnostic) => {
    diagnostics.push(diag);
    if (diag.kind === 'UNSUPPORTED_PLUGIN') unsupportedPlugins.push(diag);
    else if (diag.kind === 'UNSUPPORTED_DEPENDENCY') unsupportedDependencies.push(diag);
    else if (diag.kind === 'NON_LITERAL_EXPRESSION') nonLiteralExpressions.push(diag);
  };

  const processPluginStatement = (stmt: string, gradleFile: string, lineNo: number) => {
    const trimmed = stmt.trim();
    if (!trimmed || trimmed === '}') return;

    const aliasMatch = /^alias\s*\(\s*libs\.plugins\.([A-Za-z0-9_.-]+)\s*\)/.exec(trimmed);
    const idMatch = /^id\s*(?:\(\s*)?["']([^"']+)["']\s*\)?(?:\s+version\s+["']([^"']+)["'])?/.exec(trimmed);
    const kotlinShortMatch = /^kotlin\s*\(\s*["']([^"']+)["']\s*\)/.exec(trimmed);

    let pluginId: string | null = null;
    let pluginVersion: string | null = null;
    let fromAlias: string | null = null;

    if (aliasMatch) {
      fromAlias = aliasMatch[1]!;
      const norm = normalizeCatalogKey(fromAlias);
      const catPlugin = catalog.plugins[norm];
      if (!catPlugin) {
        pushDiag({
          kind: 'UNKNOWN_CATALOG_ALIAS',
          id: `libs.plugins.${fromAlias}`,
          message: `Unknown version catalog plugin alias "libs.plugins.${fromAlias}" at ${gradleFile}:${lineNo}.`,
          filePath: gradleFile,
          line: lineNo,
        });
      } else {
        pluginId = catPlugin.id;
        pluginVersion = catPlugin.version;
      }
    } else if (idMatch) {
      if (idMatch[1]!.includes('$')) {
        pushDiag({
          kind: 'NON_LITERAL_EXPRESSION',
          id: idMatch[1]!,
          message: `Non-literal plugin expression "${trimmed}" at ${gradleFile}:${lineNo}.`,
          filePath: gradleFile,
          line: lineNo,
        });
      } else {
        pluginId = idMatch[1]!;
        pluginVersion = idMatch[2] ?? null;
      }
    } else if (kotlinShortMatch) {
      const sub = kotlinShortMatch[1]!;
      pluginId = sub === 'android'
        ? 'org.jetbrains.kotlin.android'
        : `org.jetbrains.kotlin.${sub}`;
    } else {
      pushDiag({
        kind: 'NON_LITERAL_EXPRESSION',
        id: trimmed,
        message: `Unsupported or non-literal plugin declaration "${trimmed}" at ${gradleFile}:${lineNo}.`,
        filePath: gradleFile,
        line: lineNo,
      });
    }

    if (pluginId) {
      plugins.push({
        id: pluginId,
        version: pluginVersion,
        fromCatalogAlias: fromAlias,
        filePath: gradleFile,
        line: lineNo,
      });
      if (!PINNED_COMPOSE_CLOSURE.supportedPlugins.has(pluginId)) {
        pushDiag({
          kind: 'UNSUPPORTED_PLUGIN',
          id: pluginId,
          message: `Unsupported Gradle plugin "${pluginId}" at ${gradleFile}:${lineNo}.`,
          filePath: gradleFile,
          line: lineNo,
        });
      }
    }
  };

  const processDependencyStatement = (stmt: string, gradleFile: string, lineNo: number) => {
    const trimmed = stmt.trim();
    if (!trimmed || trimmed === '}') return;

    const depPrefixMatch =
      /^(implementation|api|runtimeOnly|compileOnly|debugImplementation|testImplementation|androidTestImplementation|ksp|kapt)(?=[\s(])([\s\S]*)$/.exec(
        trimmed,
      );
    if (!depPrefixMatch) return;

    const config = depPrefixMatch[1]!;
    const withoutClosure = stripTrailingGradleClosure(depPrefixMatch[2]!);
    const rawArg = unwrapOuterParens(withoutClosure);

    // Check if wrapped in `platform(...)` (Compose BOM)
    let isPlatformBom = false;
    let innerArg = rawArg;
    const platformMatch = /^platform\s*\(([\s\S]+)\)$/.exec(rawArg);
    if (platformMatch) {
      isPlatformBom = true;
      innerArg = platformMatch[1]!.trim();
    }

    // Case A: string literal `"group:name"` or `"group:name:version"` (rejecting `$` interpolation!)
    const litMatch = /^["']([^"']+)["']$/.exec(innerArg);
    // Case B: version catalog `libs.foo.bar` or `libs.bundles.foo`
    const catalogBundleMatch = /^libs\.bundles\.([A-Za-z0-9_.-]+)$/.exec(innerArg);
    const catalogLibMatch = /^libs\.([A-Za-z0-9_.-]+)$/.exec(innerArg);

    const recordDep = (group: string, name: string, version: string | null, fromAlias: string | null) => {
      const coord = version ? `${group}:${name}:${version}` : `${group}:${name}`;
      dependencies.push({
        configuration: config,
        group,
        name,
        version,
        coordinate: coord,
        isPlatformBom,
        fromCatalogAlias: fromAlias,
        filePath: gradleFile,
        line: lineNo,
      });
      if (isPlatformBom && group === 'androidx.compose' && name === 'compose-bom') {
        composeBomCoordinate = coord;
      }
      if (
        !PINNED_COMPOSE_CLOSURE.testConfigurations.has(config) &&
        !isSupportedDependency(group, name)
      ) {
        pushDiag({
          kind: 'UNSUPPORTED_DEPENDENCY',
          id: coord,
          message: `Unsupported dependency "${coord}" (${config}) at ${gradleFile}:${lineNo}; outside pinned Compose closure.`,
          filePath: gradleFile,
          line: lineNo,
        });
      }
    };

    if (litMatch) {
      const coordStr = litMatch[1]!;
      if (coordStr.includes('$')) {
        pushDiag({
          kind: 'NON_LITERAL_EXPRESSION',
          id: coordStr,
          message: `Non-literal interpolated dependency "${coordStr}" at ${gradleFile}:${lineNo}.`,
          filePath: gradleFile,
          line: lineNo,
        });
      } else {
        const parts = coordStr.split(':');
        if (parts.length < 2 || !parts[0] || !parts[1]) {
          pushDiag({
            kind: 'NON_LITERAL_EXPRESSION',
            id: coordStr,
            message: `Malformed Maven coordinate "${coordStr}" at ${gradleFile}:${lineNo}.`,
            filePath: gradleFile,
            line: lineNo,
          });
        } else {
          recordDep(parts[0], parts[1], parts[2] ?? null, null);
        }
      }
    } else if (catalogBundleMatch) {
      const bundleKey = normalizeCatalogKey(catalogBundleMatch[1]!);
      const members = catalog.bundles[bundleKey];
      if (!members) {
        pushDiag({
          kind: 'UNKNOWN_CATALOG_ALIAS',
          id: innerArg,
          message: `Unknown version catalog bundle "${innerArg}" at ${gradleFile}:${lineNo}.`,
          filePath: gradleFile,
          line: lineNo,
        });
      } else {
        for (const memberKey of members) {
          const lib = catalog.libraries[memberKey];
          if (lib) {
            recordDep(lib.group, lib.name, lib.version, `libs.bundles.${catalogBundleMatch[1]}.${lib.alias}`);
          } else {
            pushDiag({
              kind: 'UNKNOWN_CATALOG_ALIAS',
              id: `libs.bundles.${catalogBundleMatch[1]}.${memberKey}`,
              message: `Unknown version catalog library "${memberKey}" referenced by bundle "${innerArg}" at ${gradleFile}:${lineNo}.`,
              filePath: gradleFile,
              line: lineNo,
            });
          }
        }
      }
    } else if (catalogLibMatch) {
      const alias = catalogLibMatch[1]!;
      const norm = normalizeCatalogKey(alias);
      const lib = catalog.libraries[norm];
      if (!lib) {
        pushDiag({
          kind: 'UNKNOWN_CATALOG_ALIAS',
          id: innerArg,
          message: `Unknown version catalog library "${innerArg}" at ${gradleFile}:${lineNo}.`,
          filePath: gradleFile,
          line: lineNo,
        });
      } else {
        recordDep(lib.group, lib.name, lib.version, `libs.${alias}`);
      }
    } else {
      // Dynamic / non-literal expression (e.g. `project(":core")`, `fileTree(...)`, function call, variable)
      pushDiag({
        kind: 'NON_LITERAL_EXPRESSION',
        id: rawArg,
        message: `Non-literal dependency expression "${config}(${rawArg})" at ${gradleFile}:${lineNo}.`,
        filePath: gradleFile,
        line: lineNo,
      });
    }
  };

  for (const gradleFile of buildGradleFiles) {
    const content = fs.readFileSync(gradleFile, 'utf8');
    const lines = stripGradleLineComments(content);

    let activeBlock: 'none' | 'plugins' | 'dependencies' = 'none';
    let blockDepth = 0;

    for (let i = 0; i < lines.length; i += 1) {
      const lineNo = i + 1;
      const line = lines[i]!.trim();
      if (!line) continue;

      const { opens, closes } = countBracesOutsideQuotes(line);

      if (activeBlock === 'none') {
        const pluginsStart = /^plugins\s*\{/.exec(line);
        if (pluginsStart) {
          const inlineBodyRaw = line.slice(pluginsStart[0].length);
          blockDepth = opens - closes;
          const inlineBody = blockDepth <= 0 ? inlineBodyRaw.replace(/\}\s*$/, '') : inlineBodyRaw;
          for (const stmt of splitGradleInlineStatements(inlineBody)) {
            processPluginStatement(stmt, gradleFile, lineNo);
          }
          activeBlock = blockDepth > 0 ? 'plugins' : 'none';
          continue;
        }
        const depsStart = /^dependencies\s*\{/.exec(line);
        if (depsStart) {
          const inlineBodyRaw = line.slice(depsStart[0].length);
          blockDepth = opens - closes;
          const inlineBody = blockDepth <= 0 ? inlineBodyRaw.replace(/\}\s*$/, '') : inlineBodyRaw;
          for (const stmt of splitGradleInlineStatements(inlineBody)) {
            processDependencyStatement(stmt, gradleFile, lineNo);
          }
          activeBlock = blockDepth > 0 ? 'dependencies' : 'none';
          continue;
        }

        // Android config fields
        const nsMatch = /\bnamespace\s*=?\s*["']([^"'$]+)["']/.exec(line);
        if (nsMatch && !namespace) namespace = nsMatch[1]!;
        const appIdMatch = /\bapplicationId\s*=?\s*["']([^"'$]+)["']/.exec(line);
        if (appIdMatch && !applicationId) applicationId = appIdMatch[1]!;
        const compileSdkMatch = /\bcompileSdk(?:Version)?\s*=?\s*(\d+)/.exec(line);
        if (compileSdkMatch && compileSdk === null) compileSdk = Number.parseInt(compileSdkMatch[1]!, 10);
        const minSdkMatch = /\bminSdk(?:Version)?\s*=?\s*(\d+)/.exec(line);
        if (minSdkMatch && minSdk === null) minSdk = Number.parseInt(minSdkMatch[1]!, 10);
        const targetSdkMatch = /\btargetSdk(?:Version)?\s*=?\s*(\d+)/.exec(line);
        if (targetSdkMatch && targetSdk === null) targetSdk = Number.parseInt(targetSdkMatch[1]!, 10);

        // Detect non-literal namespace / applicationId / targetSdk expressions
        const dynFieldMatch = /\b(namespace|applicationId)\s*=?\s*(["'][^"']*\$\{?[^"']*["']|[A-Za-z_][A-Za-z0-9_.]*\s*\()/.exec(line);
        if (dynFieldMatch) {
          pushDiag({
            kind: 'NON_LITERAL_EXPRESSION',
            id: dynFieldMatch[1]!,
            message: `Non-literal Gradle expression for "${dynFieldMatch[1]}" at ${gradleFile}:${lineNo}: ${line}`,
            filePath: gradleFile,
            line: lineNo,
          });
        }
        continue;
      }

      const depthBeforeLine = blockDepth;
      blockDepth += opens - closes;

      if (activeBlock === 'plugins') {
        if (depthBeforeLine === 1 && line !== '}') {
          const bodyText = blockDepth <= 0 ? line.replace(/\}\s*$/, '') : line;
          for (const stmt of splitGradleInlineStatements(bodyText)) {
            processPluginStatement(stmt, gradleFile, lineNo);
          }
        }
        if (blockDepth <= 0) activeBlock = 'none';
        continue;
      }

      if (activeBlock === 'dependencies') {
        if (depthBeforeLine === 1 && line !== '}') {
          const bodyText = blockDepth <= 0 ? line.replace(/\}\s*$/, '') : line;
          for (const stmt of splitGradleInlineStatements(bodyText)) {
            processDependencyStatement(stmt, gradleFile, lineNo);
          }
        }
        if (blockDepth <= 0) activeBlock = 'none';
      }
    }
  }

  return {
    projectDir: rootDir,
    buildGradleFiles,
    catalog,
    namespace,
    applicationId,
    compileSdk,
    minSdk,
    targetSdk,
    composeBomCoordinate,
    plugins,
    dependencies,
    unsupportedPlugins,
    unsupportedDependencies,
    nonLiteralExpressions,
    diagnostics,
    ok: diagnostics.length === 0,
  };
}

// ---------------------------------------------------------------------------
// 3. Android Resources (`res/values` & `res/values-night` colors & themes)
// ---------------------------------------------------------------------------

export interface AndroidThemeDefinition {
  name: string;
  parent: string | null;
  attributes: Record<string, string>;
}

export interface ParsedAndroidResources {
  resDirs: string[];
  lightColors: Record<string, string>;
  nightColors: Record<string, string>;
  lightThemes: Record<string, AndroidThemeDefinition>;
  nightThemes: Record<string, AndroidThemeDefinition>;
  /** Resolves a color name (or `@color/...` reference) for light or dark mode. */
  resolveColor: (nameOrRef: string, isDarkMode?: boolean) => string | null;
  /** Resolves theme attributes (walking parent chain & `@color/...` refs) for light or dark mode. */
  resolveThemeAttributes: (themeName: string, isDarkMode?: boolean) => Record<string, string>;
}

function parseColorsXmlContent(xml: string): Record<string, string> {
  const colors: Record<string, string> = {};
  const cleaned = maskXmlCommentsPreservingLines(xml);
  const colorRe = /<color\b[^>]*name\s*=\s*(?:"([^"]+)"|'([^']+)')[^>]*>([\s\S]*?)<\/color>/gi;
  let match: RegExpExecArray | null;
  while ((match = colorRe.exec(cleaned)) !== null) {
    const colorName = decodeXmlEntities(match[1] ?? match[2] ?? '').trim();
    if (colorName) {
      colors[colorName] = decodeXmlEntities(match[3]!).trim();
    }
  }
  return colors;
}

function parseThemesXmlContent(xml: string): Record<string, AndroidThemeDefinition> {
  const themes: Record<string, AndroidThemeDefinition> = {};
  const cleaned = maskXmlCommentsPreservingLines(xml);
  const styleRe = /<style\b([^>]*)>([\s\S]*?)<\/style>/gi;
  let match: RegExpExecArray | null;
  while ((match = styleRe.exec(cleaned)) !== null) {
    const attrs = parseXmlAttrsWithOffsets(match[1] ?? '', 0, cleaned);
    const name = attrs.name?.value;
    if (!name) continue;
    const parent = attrs.parent !== undefined ? attrs.parent.value : null;
    const body = match[2] ?? '';
    const itemAttrs: Record<string, string> = {};
    const itemRe = /<item\b[^>]*name\s*=\s*(?:"([^"]+)"|'([^']+)')[^>]*>([\s\S]*?)<\/item>/gi;
    let im: RegExpExecArray | null;
    while ((im = itemRe.exec(body)) !== null) {
      const itemName = decodeXmlEntities(im[1] ?? im[2] ?? '').trim();
      if (itemName) {
        itemAttrs[itemName] = decodeXmlEntities(im[3]!).trim();
      }
    }
    themes[name] = { name, parent, attributes: itemAttrs };
  }
  return themes;
}

function findAndroidResDirs(projectDir: string): string[] {
  const candidates = [
    path.join(projectDir, 'app', 'src', 'main', 'res'),
    path.join(projectDir, 'src', 'main', 'res'),
    path.join(projectDir, 'res'),
  ];
  return candidates.filter((d) => isExistingDir(d));
}

function readValuesDir(
  valuesDir: string,
  colorsOut: Record<string, string>,
  themesOut: Record<string, AndroidThemeDefinition>,
): void {
  if (!isExistingDir(valuesDir)) return;
  for (const entry of fs.readdirSync(valuesDir).sort((a, b) => a.localeCompare(b))) {
    if (!entry.endsWith('.xml')) continue;
    const full = path.join(valuesDir, entry);
    if (!isExistingFile(full)) continue;
    const xml = fs.readFileSync(full, 'utf8');
    if (xml.includes('<color')) {
      Object.assign(colorsOut, parseColorsXmlContent(xml));
    }
    if (xml.includes('<style')) {
      Object.assign(themesOut, parseThemesXmlContent(xml));
    }
  }
}

/**
 * Parses `res/values/` and `res/values-night/` `colors.xml` and `themes.xml`/`styles.xml`
 * files with light/night color & theme attribute resolution.
 */
export function parseAndroidResources(projectDir: string): ParsedAndroidResources {
  const rootDir = path.resolve(projectDir);
  const resDirs = findAndroidResDirs(rootDir);

  const lightColors: Record<string, string> = {};
  const nightColors: Record<string, string> = {};
  const lightThemes: Record<string, AndroidThemeDefinition> = {};
  const nightThemes: Record<string, AndroidThemeDefinition> = {};

  for (const resDir of resDirs) {
    readValuesDir(path.join(resDir, 'values'), lightColors, lightThemes);
    readValuesDir(path.join(resDir, 'values-night'), nightColors, nightThemes);
  }

  const resolveColor = (nameOrRef: string, isDarkMode = false): string | null => {
    const visited = new Set<string>();
    let current = nameOrRef.trim();
    if (current.startsWith('@color/')) {
      current = current.slice('@color/'.length);
    }

    while (true) {
      if (current.startsWith('#')) return current;
      if (visited.has(current)) return null;
      visited.add(current);

      const lookup = isDarkMode
        ? (nightColors[current] ?? lightColors[current])
        : lightColors[current];
      if (!lookup) return null;
      if (lookup.startsWith('@color/')) {
        current = lookup.slice('@color/'.length);
        continue;
      }
      return lookup;
    }
  };

  const resolveThemeAttributes = (themeName: string, isDarkMode = false): Record<string, string> => {
    const normalized = themeName.trim().replace(/^@style\//, '');
    const getTheme = (n: string): AndroidThemeDefinition | undefined =>
      isDarkMode ? (nightThemes[n] ?? lightThemes[n]) : lightThemes[n];

    const chain: AndroidThemeDefinition[] = [];
    const visited = new Set<string>();
    let curName: string | null = normalized;
    while (curName && !visited.has(curName)) {
      visited.add(curName);
      const def = getTheme(curName);
      if (!def) break;
      chain.unshift(def);
      if (def.parent !== null) {
        const explicitParent = def.parent.trim().replace(/^@style\//, '');
        curName = explicitParent.length > 0 ? explicitParent : null;
      } else {
        const lastDot = curName.lastIndexOf('.');
        curName = lastDot > 0 ? curName.slice(0, lastDot) : null;
      }
    }

    const merged: Record<string, string> = {};
    for (const def of chain) {
      for (const [k, v] of Object.entries(def.attributes)) {
        if (v.startsWith('@color/')) {
          merged[k] = resolveColor(v, isDarkMode) ?? v;
        } else {
          merged[k] = v;
        }
      }
    }
    return merged;
  };

  return {
    resDirs,
    lightColors,
    nightColors,
    lightThemes,
    nightThemes,
    resolveColor,
    resolveThemeAttributes,
  };
}
