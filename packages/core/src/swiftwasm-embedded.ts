/**
 * Phase B Opt-in Embedded Swift (`swift-6.4.3-RELEASE_wasm-embedded`) Support (`GAP-4`).
 *
 * Provides:
 *  1. Build profile normalization (`'full'` vs opt-in `'embedded'`).
 *  2. Static pre-flight compatibility analysis detecting full-runtime-only Swift
 *     features (existential reflection, `any View` / `AnyView`, Foundation/Combine/
 *     SwiftData/MapKit imports, `@Observable`, external SPM packages) so incompatible
 *     apps fall back cleanly to Phase A (`swift-6.4.3-RELEASE_wasm`) with a structured
 *     diagnostic.
 *  3. Ephemeral Embedded Swift `Package.swift` generation targeting
 *     `swift/OpenPeachEmbeddedSDK` across the strict C-ABI-only `op_commit.h` host
 *     boundary (zero Swift dynamic linking, zero Swift generics across Wasm borders).
 *  4. Post-compile WebAssembly C-ABI boundary verification.
 */

import fs from 'node:fs';
import path from 'node:path';
import { OP_WASM_EXPORTS } from './scene-commit-format.ts';

export const EMBEDDED_SWIFT_SDK = 'swift-6.4.3-RELEASE_wasm-embedded';
export const FULL_SWIFT_SDK = 'swift-6.4.3-RELEASE_wasm';

export type SwiftWasmBuildProfile = 'full' | 'embedded';
export type EmbeddedSwiftMode = 'off' | 'auto' | 'force';

export interface EmbeddedEligibilitySourceFile {
  path?: string;
  content: string;
}

export interface EmbeddedEligibilityResult {
  eligible: boolean;
  reasons: string[];
  detectedPrimitives: string[];
  detectedImports: string[];
  unsupportedImports: string[];
  issues: EmbeddedCompatibilityIssue[];
}

export interface EmbeddedProfileSelectionOptions {
  embeddedMode?: EmbeddedSwiftMode;
  profile?: SwiftWasmBuildProfile;
  swiftSdk?: string;
  projectDir?: string;
  sourceFiles?: ReadonlyArray<string | EmbeddedEligibilitySourceFile>;
  hasExternalDependencies?: boolean;
  hasLocalPackageTargets?: boolean;
  swiftExec?: string;
  checkSdkAvailability?: boolean;
  env?: Record<string, string | undefined>;
}

export interface EmbeddedProfileSelectionResult {
  mode: EmbeddedSwiftMode;
  profile: SwiftWasmBuildProfile;
  selectedSdk: string;
  eligibility?: EmbeddedEligibilityResult;
  fallbackReason?: string;
}

export type EmbeddedFallbackCode =
  | 'NON_EMBEDDED_IMPORT'
  | 'NON_EMBEDDED_LANGUAGE_FEATURE'
  | 'EXTERNAL_OR_LOCAL_DEPENDENCIES'
  | 'EMBEDDED_SDK_UNAVAILABLE'
  | 'EMBEDDED_COMPILE_FAILED';

export interface EmbeddedFallbackDiagnostic {
  code: EmbeddedFallbackCode;
  reason: string;
  details: string[];
  fallbackSdk: string;
}

export interface EmbeddedCompatibilityIssue {
  code: EmbeddedFallbackCode;
  detail: string;
  file?: string;
}

export interface EmbeddedCompatibilityReport {
  compatible: boolean;
  issues: EmbeddedCompatibilityIssue[];
}

const EMBEDDED_CORE_ALLOWED_IMPORTS = new Set([
  'Swift',
  'SwiftUI',
  'OpenPeachCommit',
]);

const EMBEDDED_OPTIONAL_SDK_PRODUCTS = new Set([
  'Foundation',
  'UIKit',
  'SwiftData',
]);

const EMBEDDED_ALLOWED_IMPORTS = new Set([
  ...EMBEDDED_CORE_ALLOWED_IMPORTS,
  ...EMBEDDED_OPTIONAL_SDK_PRODUCTS,
]);

interface NonEmbeddedFeaturePattern {
  label: string;
  regex: RegExp;
}

const NON_EMBEDDED_FEATURE_PATTERNS: readonly NonEmbeddedFeaturePattern[] = [
  { label: 'existential reflection (Mirror)', regex: /\bMirror\s*\(/ },
  { label: 'reflection formatting (String(reflecting:))', regex: /\bString\s*\(\s*reflecting\s*:/ },
  { label: 'runtime metatype reflection (type(of:))', regex: /\btype\s*\(\s*of\s*:/ },
  { label: 'existential type erasure (AnyView)', regex: /\bAnyView\b/ },
  { label: 'existential box (AnyHashable)', regex: /\bAnyHashable\b/ },
  { label: 'existential object (AnyObject)', regex: /\bAnyObject\b/ },
  { label: 'existential protocol type (any Protocol)', regex: /\bany\s+[A-Z][A-Za-z0-9_]*\b/ },
  { label: 'Codable reflection conformance (Codable/Decodable/Encodable)', regex: /:\s*[^{}\n]*\b(?:Codable|Decodable|Encodable)\b/ },
  { label: 'Observation macro (@Observable)', regex: /@Observable\b/ },
  { label: 'SwiftData macro (@Model)', regex: /@Model\b/ },
  { label: 'SwiftData macro (@Query)', regex: /@Query\b/ },
  { label: 'UIKit controller/representable (UIViewController/UIViewRepresentable)', regex: /\b(?:UIViewController|UIViewRepresentable|UIViewControllerRepresentable|UIApplication)\b/ },
  { label: 'Combine observable pattern (ObservableObject/@Published/@StateObject/@ObservedObject/@EnvironmentObject)', regex: /(?:\bObservableObject\b|@(?:Published|StateObject|ObservedObject|EnvironmentObject)\b)/ },
  { label: 'Objective-C interop (@objc)', regex: /@objc\b/ },
  { label: 'Foundation NSObject', regex: /\bNSObject\b/ },
  { label: 'Foundation URLSession', regex: /\bURLSession\b/ },
  { label: 'Foundation JSONDecoder/JSONEncoder', regex: /\bJSON(?:Decoder|Encoder)\b/ },
];

interface EmbeddedPrimitivePattern {
  name: string;
  regex: RegExp;
}

const EMBEDDED_PRIMITIVE_PATTERNS: readonly EmbeddedPrimitivePattern[] = [
  { name: 'VStack', regex: /\bVStack\b/ },
  { name: 'HStack', regex: /\bHStack\b/ },
  { name: 'ZStack', regex: /\bZStack\b/ },
  { name: 'Text', regex: /\bText\s*\(/ },
  { name: 'Button', regex: /\bButton\s*(?:\(|\{)/ },
  { name: 'Image', regex: /\bImage\s*\(/ },
  { name: 'Spacer', regex: /\bSpacer\s*\(/ },
  { name: 'Divider', regex: /\bDivider\s*\(/ },
  { name: 'Color', regex: /\bColor\b/ },
  { name: 'Rectangle', regex: /\bRectangle\s*\(/ },
  { name: 'RoundedRectangle', regex: /\bRoundedRectangle\s*\(/ },
  { name: 'Circle', regex: /\bCircle\s*\(/ },
  { name: 'Capsule', regex: /\bCapsule\s*\(/ },
  { name: 'ScrollView', regex: /\bScrollView\b/ },
  { name: 'Toggle', regex: /\bToggle\s*\(/ },
  { name: 'TextField', regex: /\bTextField\s*\(/ },
  { name: 'List', regex: /\bList\s*(?:\(|\{)/ },
  { name: 'Section', regex: /\bSection\s*(?:\(|\{)/ },
  { name: 'Group', regex: /\bGroup\s*\{/ },
  { name: 'ForEach', regex: /\bForEach\s*\(/ },
  { name: 'WindowGroup', regex: /\bWindowGroup\b/ },
  { name: '@State', regex: /@State\b/ },
  { name: '@Binding', regex: /@Binding\b/ },
  { name: '.padding', regex: /\.padding\s*\(/ },
  { name: '.background', regex: /\.background\s*(?:\(|\{)/ },
  { name: '.foregroundColor', regex: /\.foregroundColor\s*\(/ },
  { name: '.foregroundStyle', regex: /\.foregroundStyle\s*\(/ },
  { name: '.font', regex: /\.font\s*\(/ },
  { name: '.cornerRadius', regex: /\.cornerRadius\s*\(/ },
  { name: '.frame', regex: /\.frame\s*\(/ },
  { name: '.opacity', regex: /\.opacity\s*\(/ },
  { name: '.shadow', regex: /\.shadow\s*\(/ },
  { name: '.border', regex: /\.border\s*\(/ },
  { name: '.overlay', regex: /\.overlay\s*(?:\(|\{)/ },
  { name: '.onTapGesture', regex: /\.onTapGesture\b/ },
  { name: '.tint', regex: /\.tint\s*\(/ },
  { name: '.disabled', regex: /\.disabled\s*\(/ },
  { name: '.clipped', regex: /\.clipped\s*\(/ },
  { name: 'NavigationStack', regex: /\bNavigationStack\b/ },
  { name: 'NavigationLink', regex: /\bNavigationLink\b/ },
  { name: 'TabView', regex: /\bTabView\b/ },
  { name: 'Form', regex: /\bForm\s*\{/ },
  { name: 'Picker', regex: /\bPicker\s*\(/ },
  { name: 'Slider', regex: /\bSlider\s*\(/ },
  { name: 'Stepper', regex: /\bStepper\s*\(/ },
  { name: 'ProgressView', regex: /\bProgressView\s*\(/ },
  { name: 'LazyVStack', regex: /\bLazyVStack\b/ },
  { name: 'LazyHStack', regex: /\bLazyHStack\b/ },
  { name: 'LazyVGrid', regex: /\bLazyVGrid\b/ },
  { name: 'GridItem', regex: /\bGridItem\b/ },
  { name: 'Label', regex: /\bLabel\s*\(/ },
  { name: '.navigationTitle', regex: /\.navigationTitle\s*\(/ },
  { name: '.toolbar', regex: /\.toolbar\s*\{/ },
  { name: '.tabItem', regex: /\.tabItem\s*\{/ },
  { name: '.sheet', regex: /\.sheet\s*\(/ },
  { name: '.alert', regex: /\.alert\s*\(/ },
];

/**
 * Strips `//` line comments and `/* ... * /` block comments so feature checks
 * don't false-positive on documentation comments.
 */
function stripSwiftComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/[^\n]*/g, '');
}

/**
 * Extracts Swift `import <Module>` declarations from comment-stripped source.
 */
function extractSwiftImports(strippedSource: string): string[] {
  const mods = new Set<string>();
  const importRegex = /^\s*(?:@testable\s+)?(?:(?:public|internal|fileprivate|private|package)\s+)?import\s+(?:(?:typealias|struct|class|enum|protocol|let|var|func)\s+)?([A-Za-z_][A-Za-z0-9_]*)/gm;
  let match: RegExpExecArray | null;
  while ((match = importRegex.exec(strippedSource)) !== null) {
    if (match[1]) mods.add(match[1]);
  }
  return Array.from(mods).sort();
}

/**
 * Resolves the requested `embeddedMode` (`'off' | 'auto' | 'force'`).
 */
export function normalizeEmbeddedMode(
  embeddedMode: EmbeddedSwiftMode | undefined,
  env: Record<string, string | undefined> = process.env
): EmbeddedSwiftMode {
  if (embeddedMode === 'off' || embeddedMode === 'auto' || embeddedMode === 'force') {
    return embeddedMode;
  }
  const envVal = (env.OPENPEACH_EMBEDDED_MODE ?? '').trim().toLowerCase();
  if (envVal === 'auto' || envVal === 'force' || envVal === 'off') {
    return envVal;
  }
  return 'off';
}

/**
 * Resolves the requested SwiftWasm build profile (`'full'` or `'embedded'`).
 */
export function normalizeSwiftWasmProfile(
  profile: SwiftWasmBuildProfile | undefined,
  swiftSdk: string | undefined,
  env: Record<string, string | undefined> = process.env,
  embeddedMode?: EmbeddedSwiftMode
): SwiftWasmBuildProfile {
  const mode = normalizeEmbeddedMode(embeddedMode, env);
  if (mode === 'force') return 'embedded';
  if (profile === 'embedded') return 'embedded';
  if (profile === 'full') return 'full';
  if (swiftSdk === EMBEDDED_SWIFT_SDK) return 'embedded';
  const envVal = (env.OPENPEACH_SWIFTWASM_PROFILE ?? '').trim().toLowerCase();
  if (envVal === 'embedded') return 'embedded';
  return 'full';
}

const SKIP_PROJECT_DIRS = new Set([
  '.build',
  '.git',
  'node_modules',
  'DerivedData',
  'Tests',
  'UITests',
]);

function collectProjectSwiftFiles(dir: string, out: string[]): void {
  if (!fs.existsSync(dir)) return;
  const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name)
  );
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (SKIP_PROJECT_DIRS.has(entry.name) || entry.name.startsWith('.')) {
        continue;
      }
      collectProjectSwiftFiles(full, out);
    } else if (
      entry.isFile() &&
      entry.name.endsWith('.swift') &&
      entry.name !== 'Package.swift'
    ) {
      out.push(full);
    }
  }
}

/**
 * Analyzes Swift source files (file paths on disk, raw source strings, or
 * `{ path?, content }` records) for Phase B Embedded Swift eligibility.
 *
 * Returns `{ eligible, reasons, detectedPrimitives, detectedImports, unsupportedImports, issues }`.
 */
export function analyzeEmbeddedSwiftEligibility(
  sourceFiles: ReadonlyArray<string | EmbeddedEligibilitySourceFile>,
  options?: {
    hasExternalDependencies?: boolean;
    hasLocalPackageTargets?: boolean;
  }
): EmbeddedEligibilityResult {
  const issues: EmbeddedCompatibilityIssue[] = [];
  const reasons: string[] = [];
  const detectedPrimitivesSet = new Set<string>();
  const detectedImportsSet = new Set<string>();
  const unsupportedImportsSet = new Set<string>();

  if (options?.hasExternalDependencies || options?.hasLocalPackageTargets) {
    const detail =
      'External SwiftPM or local package dependencies require the full Phase A SwiftWasm runtime.';
    issues.push({ code: 'EXTERNAL_OR_LOCAL_DEPENDENCIES', detail });
    reasons.push(detail);
  }

  for (let i = 0; i < sourceFiles.length; i++) {
    const item = sourceFiles[i]!;
    let fileLabel = `source_${i + 1}.swift`;
    let filePath: string | undefined;
    let raw = '';

    if (typeof item === 'string') {
      const looksLikePath = !item.includes('\n') && fs.existsSync(item) && fs.statSync(item).isFile();
      if (looksLikePath) {
        filePath = item;
        fileLabel = path.basename(item);
        try {
          raw = fs.readFileSync(item, 'utf8');
        } catch {
          continue;
        }
      } else {
        raw = item;
      }
    } else {
      filePath = item.path;
      fileLabel = item.path ? path.basename(item.path) : fileLabel;
      raw = item.content;
    }

    const stripped = stripSwiftComments(raw);
    const imports = extractSwiftImports(stripped);
    let fileHasUnsupportedFeature = false;

    for (const pattern of NON_EMBEDDED_FEATURE_PATTERNS) {
      if (pattern.regex.test(stripped)) {
        fileHasUnsupportedFeature = true;
        const detail = `Uses full-runtime Swift feature "${pattern.label}" in ${fileLabel}`;
        issues.push({
          code: 'NON_EMBEDDED_LANGUAGE_FEATURE',
          detail,
          file: filePath,
        });
        reasons.push(detail);
      }
    }

    for (const mod of imports) {
      detectedImportsSet.add(mod);
      const isOptionalShim = EMBEDDED_OPTIONAL_SDK_PRODUCTS.has(mod);
      const isAllowed =
        EMBEDDED_CORE_ALLOWED_IMPORTS.has(mod) ||
        (isOptionalShim && !fileHasUnsupportedFeature);
      if (!isAllowed && !unsupportedImportsSet.has(mod)) {
        unsupportedImportsSet.add(mod);
        const detail = isOptionalShim
          ? `Module import "${mod}" requires full Phase A runtime because ${fileLabel} uses unsupported full-runtime Swift features.`
          : `Module import "${mod}" is not supported in Phase B Embedded Swift (allowed: SwiftUI, OpenPeachCommit, Foundation, UIKit, SwiftData).`;
        issues.push({
          code: 'NON_EMBEDDED_IMPORT',
          detail,
          file: filePath,
        });
        reasons.push(detail);
      }
    }

    for (const prim of EMBEDDED_PRIMITIVE_PATTERNS) {
      if (prim.regex.test(stripped)) {
        detectedPrimitivesSet.add(prim.name);
      }
    }
  }

  return {
    eligible: issues.length === 0,
    reasons,
    detectedPrimitives: Array.from(detectedPrimitivesSet).sort(),
    detectedImports: Array.from(detectedImportsSet).sort(),
    unsupportedImports: Array.from(unsupportedImportsSet).sort(),
    issues,
  };
}

/**
 * Scans a Swift project directory and determines whether it can compile cleanly
 * under Phase B Embedded Swift (`swift-6.4.3-RELEASE_wasm-embedded`).
 */
export function canUseEmbeddedSwift(
  projectDir: string,
  options?: {
    hasExternalDependencies?: boolean;
    hasLocalPackageTargets?: boolean;
  }
): EmbeddedEligibilityResult {
  const swiftFiles: string[] = [];
  collectProjectSwiftFiles(projectDir, swiftFiles);

  if (swiftFiles.length === 0) {
    return {
      eligible: false,
      reasons: [`No Swift source files found in ${projectDir}`],
      detectedPrimitives: [],
      detectedImports: [],
      unsupportedImports: [],
      issues: [],
    };
  }

  let hasExternalDependencies = options?.hasExternalDependencies ?? false;
  if (options?.hasExternalDependencies === undefined) {
    const pkgPath = path.join(projectDir, 'Package.swift');
    if (fs.existsSync(pkgPath)) {
      try {
        const pkgContent = stripSwiftComments(fs.readFileSync(pkgPath, 'utf8'));
        if (/\.package\s*\(\s*(?:url|path)\s*:/.test(pkgContent)) {
          hasExternalDependencies = true;
        }
      } catch {
        // Ignore unreadable Package.swift
      }
    }
  }

  return analyzeEmbeddedSwiftEligibility(swiftFiles, {
    hasExternalDependencies,
    hasLocalPackageTargets: options?.hasLocalPackageTargets ?? false,
  });
}

/**
 * Selects between Phase A (`'full'`) and Phase B (`'embedded'`) SwiftWasm profiles
 * honoring `embeddedMode: 'off' | 'auto' | 'force'` with clean fallback to Phase A.
 */
export function selectSwiftWasmProfile(
  options: EmbeddedProfileSelectionOptions
): EmbeddedProfileSelectionResult {
  const env = options.env ?? process.env;
  const mode = normalizeEmbeddedMode(options.embeddedMode, env);

  const runEligibility = (): EmbeddedEligibilityResult | undefined => {
    if (options.sourceFiles && options.sourceFiles.length > 0) {
      return analyzeEmbeddedSwiftEligibility(options.sourceFiles, {
        hasExternalDependencies: options.hasExternalDependencies,
        hasLocalPackageTargets: options.hasLocalPackageTargets,
      });
    }
    if (options.projectDir) {
      return canUseEmbeddedSwift(options.projectDir, {
        hasExternalDependencies: options.hasExternalDependencies,
        hasLocalPackageTargets: options.hasLocalPackageTargets,
      });
    }
    return undefined;
  };

  if (mode === 'force') {
    const eligibility = runEligibility();
    return {
      mode,
      profile: 'embedded',
      selectedSdk: EMBEDDED_SWIFT_SDK,
      eligibility,
    };
  }

  if (mode === 'auto') {
    if (options.checkSdkAvailability) {
      const swiftExec = options.swiftExec ?? 'swift';
      if (!isEmbeddedSwiftSdkAvailable(swiftExec)) {
        return {
          mode,
          profile: 'full',
          selectedSdk: FULL_SWIFT_SDK,
          fallbackReason: `Embedded Swift SDK "${EMBEDDED_SWIFT_SDK}" is not available; falling back to Phase A (${FULL_SWIFT_SDK}).`,
        };
      }
    }

    const eligibility = runEligibility();
    if (!eligibility) {
      return {
        mode,
        profile: 'full',
        selectedSdk: FULL_SWIFT_SDK,
        fallbackReason: 'No Swift sources or project directory provided for auto eligibility analysis; falling back to Phase A.',
      };
    }

    if (eligibility.eligible) {
      return {
        mode,
        profile: 'embedded',
        selectedSdk: EMBEDDED_SWIFT_SDK,
        eligibility,
      };
    }

    return {
      mode,
      profile: 'full',
      selectedSdk: FULL_SWIFT_SDK,
      eligibility,
      fallbackReason: `Project is not eligible for Embedded Swift (${eligibility.reasons.join('; ')}); falling back cleanly to Phase A (${FULL_SWIFT_SDK}).`,
    };
  }

  // mode === 'off': honor explicit profile / swiftSdk / env override if set, otherwise Phase A
  const resolved = normalizeSwiftWasmProfile(options.profile, options.swiftSdk, env, 'off');
  return {
    mode,
    profile: resolved,
    selectedSdk: resolved === 'embedded' ? EMBEDDED_SWIFT_SDK : FULL_SWIFT_SDK,
  };
}

/**
 * Analyzes Swift app sources and dependencies for compatibility with
 * Phase B Embedded Swift (`swift-6.4.3-RELEASE_wasm-embedded`).
 */
export function detectEmbeddedSwiftIncompatibilities(input: {
  swiftFiles: string[];
  importedModules: string[];
  hasExternalDependencies: boolean;
  hasLocalPackageTargets: boolean;
}): EmbeddedCompatibilityReport {
  const issues: EmbeddedCompatibilityIssue[] = [];

  if (input.hasExternalDependencies || input.hasLocalPackageTargets) {
    issues.push({
      code: 'EXTERNAL_OR_LOCAL_DEPENDENCIES',
      detail:
        'External SwiftPM or local package dependencies require the full Phase A SwiftWasm runtime.',
    });
  }

  let hasUnsupportedFeature = false;
  for (const filePath of input.swiftFiles) {
    let raw = '';
    try {
      raw = fs.readFileSync(filePath, 'utf8');
    } catch {
      continue;
    }
    const stripped = stripSwiftComments(raw);
    for (const pattern of NON_EMBEDDED_FEATURE_PATTERNS) {
      if (pattern.regex.test(stripped)) {
        hasUnsupportedFeature = true;
        issues.push({
          code: 'NON_EMBEDDED_LANGUAGE_FEATURE',
          detail: `Uses full-runtime Swift feature "${pattern.label}" in ${path.basename(filePath)}`,
          file: filePath,
        });
      }
    }
  }

  for (const mod of input.importedModules) {
    const isOptionalShim = EMBEDDED_OPTIONAL_SDK_PRODUCTS.has(mod);
    const isAllowed =
      EMBEDDED_CORE_ALLOWED_IMPORTS.has(mod) ||
      (isOptionalShim && !hasUnsupportedFeature);
    if (!isAllowed) {
      issues.push({
        code: 'NON_EMBEDDED_IMPORT',
        detail: isOptionalShim
          ? `Module import "${mod}" requires full Phase A runtime because project uses unsupported full-runtime Swift features.`
          : `Module import "${mod}" is not supported in Phase B Embedded Swift (allowed: SwiftUI, OpenPeachCommit, Foundation, UIKit, SwiftData).`,
      });
    }
  }

  return {
    compatible: issues.length === 0,
    issues,
  };
}

const embeddedSdkAvailabilityCache = new Map<string, boolean>();

/**
 * Checks whether `swift-6.4.3-RELEASE_wasm-embedded` is installed for the given
 * `swift` executable (memoized per executable path).
 */
export function isEmbeddedSwiftSdkAvailable(
  swiftExec: string,
  options?: { bypassCache?: boolean }
): boolean {
  if (!options?.bypassCache && embeddedSdkAvailabilityCache.has(swiftExec)) {
    return embeddedSdkAvailabilityCache.get(swiftExec)!;
  }
  try {
    const proc = Bun.spawnSync([swiftExec, 'sdk', 'list'], {
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const out = new TextDecoder().decode(proc.stdout);
    const available =
      proc.exitCode === 0 &&
      out
        .split(/\r?\n/)
        .map((line) => line.trim())
        .includes(EMBEDDED_SWIFT_SDK);
    embeddedSdkAvailabilityCache.set(swiftExec, available);
    return available;
  } catch {
    embeddedSdkAvailabilityCache.set(swiftExec, false);
    return false;
  }
}

/**
 * Generates an ephemeral `Package.swift` for Phase B Embedded Swift compilation
 * linking strictly against `swift/OpenPeachEmbeddedSDK` (C-ABI-only boundary).
 */
export function generateEmbeddedPackageSwift(input: {
  targetName: string;
  embeddedSdkPath: string;
  importedModules?: readonly string[];
}): string {
  const exportFlags = Object.keys(OP_WASM_EXPORTS).map(
    (sym) => `                "-Xlinker", "--export-if-defined=${sym}",`
  ).join('\n');

  const productNames = ['OpenPeachCommit', 'SwiftUI'];
  if (input.importedModules) {
    const extra = Array.from(
      new Set(input.importedModules.filter((m) => EMBEDDED_OPTIONAL_SDK_PRODUCTS.has(m)))
    ).sort();
    productNames.push(...extra);
  }
  const productDeps = productNames
    .map((name) => `                .product(name: "${name}", package: "OpenPeachEmbeddedSDK"),`)
    .join('\n');

  return `// swift-tools-version: 6.0
// Auto-generated by OpenPeach Phase B Embedded Swift Builder — do not edit manually.
import PackageDescription

let package = Package(
    name: "${input.targetName}",
    dependencies: [
        .package(name: "OpenPeachEmbeddedSDK", path: "${input.embeddedSdkPath.replace(/\\/g, '/')}"),
    ],
    targets: [
        .executableTarget(
            name: "${input.targetName}",
            dependencies: [
${productDeps}
            ],
            path: "Sources/${input.targetName}",
            cSettings: [
                .unsafeFlags(["-ffunction-sections", "-fdata-sections"]),
            ],
            swiftSettings: [
                .unsafeFlags(["-Osize"]),
            ],
            linkerSettings: [
                .unsafeFlags([
                    "-Xlinker", "--gc-sections",
                    "-Xlinker", "--strip-all",
                    "-Xlinker", "--allow-undefined",
${exportFlags}
                ]),
            ]
        ),
    ]
)
`;
}

export interface EmbeddedCAbiValidationResult {
  valid: boolean;
  importModules: string[];
  exportedSymbols: string[];
  missingRequiredExports: string[];
  disallowedImportModules: string[];
}

const ALLOWED_EMBEDDED_IMPORT_MODULES = new Set([
  'openpeach_host',
  'wasi_snapshot_preview1',
  'env',
]);

const REQUIRED_C_ABI_EXPORTS = [
  'memory',
  'op_alloc',
  'op_free',
  'op_run_loop_tick',
  'op_dispatch_touch',
] as const;

/**
 * Validates that a compiled Embedded Swift `.wasm` adheres strictly to the
 * C-ABI-only host boundary (no Swift-level dynamic linking imports, required
 * `op_*` C-ABI exports present).
 */
export function validateEmbeddedWasmCAbiBoundary(
  wasmBytes: Uint8Array
): EmbeddedCAbiValidationResult {
  const mod = new WebAssembly.Module(
    wasmBytes.byteOffset === 0 && wasmBytes.byteLength === wasmBytes.buffer.byteLength
      ? (wasmBytes.buffer as ArrayBuffer)
      : wasmBytes.slice().buffer
  );
  const imports = WebAssembly.Module.imports(mod);
  const exports = WebAssembly.Module.exports(mod);

  const importModules = Array.from(new Set(imports.map((i) => i.module))).sort();
  const exportedSymbols = exports.map((e) => e.name).sort();
  const exportSet = new Set(exportedSymbols);

  const missingRequiredExports = REQUIRED_C_ABI_EXPORTS.filter(
    (sym) => !exportSet.has(sym)
  );
  const disallowedImportModules = importModules.filter(
    (m) => !ALLOWED_EMBEDDED_IMPORT_MODULES.has(m)
  );

  return {
    valid: missingRequiredExports.length === 0 && disallowedImportModules.length === 0,
    importModules,
    exportedSymbols,
    missingRequiredExports,
    disallowedImportModules,
  };
}
