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

const EMBEDDED_ALLOWED_IMPORTS = new Set([
  'Swift',
  'SwiftUI',
  'OpenPeachCommit',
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
  { label: 'Observation macro (@Observable)', regex: /@Observable\b/ },
  { label: 'SwiftData macro (@Model)', regex: /@Model\b/ },
  { label: 'Objective-C interop (@objc)', regex: /@objc\b/ },
  { label: 'Foundation NSObject', regex: /\bNSObject\b/ },
  { label: 'Foundation JSONDecoder/JSONEncoder', regex: /\bJSON(?:Decoder|Encoder)\b/ },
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
 * Resolves the requested SwiftWasm build profile (`'full'` or `'embedded'`).
 */
export function normalizeSwiftWasmProfile(
  profile: SwiftWasmBuildProfile | undefined,
  swiftSdk: string | undefined,
  env: Record<string, string | undefined> = process.env
): SwiftWasmBuildProfile {
  if (profile === 'embedded') return 'embedded';
  if (profile === 'full') return 'full';
  if (swiftSdk === EMBEDDED_SWIFT_SDK) return 'embedded';
  const envVal = (env.OPENPEACH_SWIFTWASM_PROFILE ?? '').trim().toLowerCase();
  if (envVal === 'embedded') return 'embedded';
  return 'full';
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

  for (const mod of input.importedModules) {
    if (!EMBEDDED_ALLOWED_IMPORTS.has(mod)) {
      issues.push({
        code: 'NON_EMBEDDED_IMPORT',
        detail: `Module import "${mod}" is not supported in Phase B Embedded Swift (allowed: SwiftUI, OpenPeachCommit).`,
      });
    }
  }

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
        issues.push({
          code: 'NON_EMBEDDED_LANGUAGE_FEATURE',
          detail: `Uses full-runtime Swift feature "${pattern.label}" in ${path.basename(filePath)}`,
          file: filePath,
        });
      }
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
}): string {
  const exportFlags = Object.keys(OP_WASM_EXPORTS).map(
    (sym) => `                "-Xlinker", "--export-if-defined=${sym}",`
  ).join('\n');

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
                .product(name: "OpenPeachCommit", package: "OpenPeachEmbeddedSDK"),
                .product(name: "SwiftUI", package: "OpenPeachEmbeddedSDK"),
            ],
            path: "Sources/${input.targetName}",
            cSettings: [
                .unsafeFlags(["-ffunction-sections", "-fdata-sections"]),
            ],
            linkerSettings: [
                .unsafeFlags([
                    "-Xlinker", "--gc-sections",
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
