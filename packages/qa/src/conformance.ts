/**
 * OpenPeach QA — Conformance Fixture Verification & Pixel-Diff Grader
 *
 * Loads named conformance fixture sets (e.g. `benchmarks/conformance/uikit`),
 * verifies manifest/provenance/PNG integrity, grades candidate frames against
 * captured iOS Simulator baselines via `compareRgbaBuffers` (`pixel-diff.ts`)
 * using the standard conformance bar (threshold 12, < 1.0% differing pixels),
 * and writes structured JSON summary reports + optional diff heatmap PNGs.
 */

import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import {
  computeLayout,
  installSkiaTextMeasurer,
  renderSceneWithSkia,
  resolveDevicePreset,
  type LayoutNode,
  type SceneNodeInput,
} from '../../core/src/index';
import { buildDeviceChromeOverlay, resolveSFSymbolPath } from '../../core/src/ios-chrome';
import { CommitApplyError, SceneCommitApplier, type ResolvedImage } from '../../core/src/scene-commit';
import {
  CommitFormatError,
  OP_IMAGE_INFO,
  OP_SCREEN_METRICS,
  OP_STATUS,
  OP_STYLE,
  OP_WASM_EXPORTS,
  screenMetricsFromDevicePreset,
  writeScreenMetrics,
} from '../../core/src/scene-commit-format';
import { resolveSfSymbolPath } from '../../core/src/sf-symbols';
import { SWIFTWASM_STACK_SIZE_BYTES } from '../../core/src/swiftwasm-shrink';
import { measureSfSymbolWithAppKit } from '../../core/src/ffi';
import { getPreferredLanguages, setPreferredLanguages } from '../../core/src/skia-text-measurer';
import { createTextMeasureImport } from '../../core/src/swift-host-text';
import { compareRgbaBuffers } from './pixel-diff';
import { decodePngToRgba, encodeRgbaToPng, type DecodedRgbaImage } from './simctl-oracle';

export const DEFAULT_CONFORMANCE_THRESHOLD = 12;
export const DEFAULT_CONFORMANCE_MAX_DIFF_PERCENT = 1.0;
export const DEFAULT_SWIFTUI_CONFORMANCE_MAX_DIFF_PERCENT = 0.5;
export const DEFAULT_CROSS_BACKEND_MAX_DIFF_PERCENT = 1.0;

export interface ConformanceScreenSpec {
  id: string;
  title: string;
  baselinePng: string;
  width: number;
  height: number;
  scale: number;
  sha256: string;
  interfaceStyle?: 'light' | 'dark';
  preferredLanguages?: string[];
  preferredLanguagesProvenance?: string;
  description?: string;
}

export interface ConformanceManifest {
  schemaVersion: 1;
  suiteId: string;
  framework: 'uikit' | 'swiftui' | 'react-native';
  device: {
    name: string;
    deviceType: string;
    runtime: string;
    width: number;
    height: number;
    scale: number;
  };
  grading: {
    threshold: number;
    maxDiffPercent: number;
    ignoreTopPx?: number;
    ignoreBottomPx?: number;
  };
  screens: ConformanceScreenSpec[];
}

export interface ConformanceProvenanceCapture {
  id: string;
  baselinePng: string;
  sha256: string;
  width: number;
  height: number;
  scale: number;
  bytes: number;
}

export interface ConformanceProvenance {
  schemaVersion: 1;
  suiteId: string;
  capturedAt: string;
  source: {
    appDir: string;
    noPlatformConditionals: boolean;
    screenCount: number;
  };
  build: {
    xcode: string;
    projectGenerator?: string;
    scheme: string;
    bundleId: string;
  };
  capture: {
    simulator: {
      name: string;
      deviceType: string;
      runtime: string;
      temporary: boolean;
      deletedAfterCapture: boolean;
    };
    statusBarOverride: string;
    method: string;
  };
  captures: ConformanceProvenanceCapture[];
}

export interface ConformanceActualInput {
  screenId: string;
  actualPngPath?: string;
  actualRgba?: Uint8Array;
  width?: number;
  height?: number;
}

export interface GradeConformanceOptions {
  /** Path to the conformance suite directory containing `manifest.json`. */
  suiteDir: string;
  /**
   * Candidate frames keyed by `screenId` (as a PNG path, raw RGBA buffer, or
   * structured `ConformanceActualInput`), or an array of `ConformanceActualInput`.
   */
  actuals:
    | Record<string, ConformanceActualInput | string | Uint8Array>
    | ConformanceActualInput[];
  /** Per-channel absolute difference threshold (0..255). Defaults to manifest or 12. */
  threshold?: number;
  /** Max allowed differing pixel percentage (exclusive). Defaults to manifest or 1.0. */
  maxDiffPercent?: number;
  /** Optional top band (e.g. status bar) in physical pixels to exclude from grading. */
  ignoreTopPx?: number;
  /** Optional bottom band (e.g. home indicator) in physical pixels to exclude from grading. */
  ignoreBottomPx?: number;
  /** Optional directory where per-screen `<screenId>.diff.png` heatmaps are written. */
  diffHeatmapDir?: string;
  /** Optional file path where the JSON `ConformanceSuiteSummary` is written. */
  summaryOutPath?: string;
  /** Optional subset of screen IDs to grade. Defaults to all screens in the manifest. */
  screenIds?: string[];
}

export interface ConformanceScreenGrade {
  screenId: string;
  title: string;
  baselinePngPath: string;
  actualPngPath?: string;
  diffHeatmapOutPath?: string;
  width: number;
  height: number;
  diffPixels: number;
  totalPixels: number;
  gradedPixels: number;
  diffPercent: number;
  threshold: number;
  maxDiffPercent: number;
  passed: boolean;
  usedNative: boolean;
  status: 'passed' | 'failed' | 'missing_actual';
  error?: string;
}

export interface ConformanceSuiteSummary {
  schemaVersion: 1;
  suiteId: string;
  suiteDir: string;
  timestamp: string;
  threshold: number;
  maxDiffPercent: number;
  ignoreTopPx: number;
  ignoreBottomPx: number;
  totalScreens: number;
  passedScreens: number;
  failedScreens: number;
  missingScreens: number;
  allPassed: boolean;
  averageDiffPercent: number;
  maxObservedDiffPercent: number;
  results: ConformanceScreenGrade[];
}

export interface ConformanceFixtureVerificationItem {
  id: string;
  baselinePngPath: string;
  width: number;
  height: number;
  bytes: number;
  sha256: string;
  ok: boolean;
  errors: string[];
}

export interface ConformanceFixtureVerificationResult {
  suiteId: string;
  ok: boolean;
  errors: string[];
  screens: ConformanceFixtureVerificationItem[];
}

function ensureParentDir(filePath: string): void {
  mkdirSync(dirname(filePath), { recursive: true });
}

function resolveSuiteFile(suiteDir: string, relOrAbsPath: string): string {
  return isAbsolute(relOrAbsPath) ? relOrAbsPath : resolve(suiteDir, relOrAbsPath);
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const hasher = new Bun.CryptoHasher('sha256');
  hasher.update(bytes);
  return hasher.digest('hex');
}

export async function loadConformanceManifest(
  suiteDirOrManifestPath: string
): Promise<ConformanceManifest> {
  const manifestPath = suiteDirOrManifestPath.endsWith('.json')
    ? suiteDirOrManifestPath
    : resolve(suiteDirOrManifestPath, 'manifest.json');

  const file = Bun.file(manifestPath);
  if (!(await file.exists())) {
    throw new Error(`loadConformanceManifest: manifest not found at ${manifestPath}`);
  }

  const parsed = (await file.json()) as Partial<ConformanceManifest>;
  if (parsed.schemaVersion !== 1) {
    throw new Error(
      `loadConformanceManifest: expected schemaVersion 1, got ${String(parsed.schemaVersion)}`
    );
  }
  if (!parsed.suiteId || typeof parsed.suiteId !== 'string') {
    throw new Error('loadConformanceManifest: missing or invalid suiteId');
  }
  if (!Array.isArray(parsed.screens) || parsed.screens.length === 0) {
    throw new Error('loadConformanceManifest: screens must be a non-empty array');
  }

  const seenIds = new Set<string>();
  for (const screen of parsed.screens) {
    if (!screen.id || typeof screen.id !== 'string') {
      throw new Error('loadConformanceManifest: every screen must have a non-empty string id');
    }
    if (seenIds.has(screen.id)) {
      throw new Error(`loadConformanceManifest: duplicate screen id "${screen.id}"`);
    }
    seenIds.add(screen.id);
    if (!screen.baselinePng || typeof screen.baselinePng !== 'string') {
      throw new Error(`loadConformanceManifest(${screen.id}): missing baselinePng`);
    }
    if (!Number.isInteger(screen.width) || screen.width <= 0) {
      throw new Error(`loadConformanceManifest(${screen.id}): invalid width ${screen.width}`);
    }
    if (!Number.isInteger(screen.height) || screen.height <= 0) {
      throw new Error(`loadConformanceManifest(${screen.id}): invalid height ${screen.height}`);
    }
    if (!/^[a-f0-9]{64}$/i.test(screen.sha256)) {
      throw new Error(`loadConformanceManifest(${screen.id}): invalid sha256 "${screen.sha256}"`);
    }
  }

  return parsed as ConformanceManifest;
}

export async function loadConformanceProvenance(
  suiteDirOrProvenancePath: string
): Promise<ConformanceProvenance> {
  const provenancePath = suiteDirOrProvenancePath.endsWith('.json')
    ? suiteDirOrProvenancePath
    : resolve(suiteDirOrProvenancePath, 'provenance.json');

  const file = Bun.file(provenancePath);
  if (!(await file.exists())) {
    throw new Error(`loadConformanceProvenance: provenance not found at ${provenancePath}`);
  }

  const parsed = (await file.json()) as Partial<ConformanceProvenance>;
  if (parsed.schemaVersion !== 1) {
    throw new Error(
      `loadConformanceProvenance: expected schemaVersion 1, got ${String(parsed.schemaVersion)}`
    );
  }
  if (!parsed.suiteId || typeof parsed.suiteId !== 'string') {
    throw new Error('loadConformanceProvenance: missing or invalid suiteId');
  }
  if (!Array.isArray(parsed.captures) || parsed.captures.length === 0) {
    throw new Error('loadConformanceProvenance: captures must be a non-empty array');
  }

  return parsed as ConformanceProvenance;
}

export async function verifyConformanceFixtures(
  suiteDir: string
): Promise<ConformanceFixtureVerificationResult> {
  const manifest = await loadConformanceManifest(suiteDir);
  const provenance = await loadConformanceProvenance(suiteDir);

  const suiteErrors: string[] = [];
  if (manifest.suiteId !== provenance.suiteId) {
    suiteErrors.push(
      `suiteId mismatch: manifest="${manifest.suiteId}" vs provenance="${provenance.suiteId}"`
    );
  }

  const provById = new Map(provenance.captures.map((c) => [c.id, c]));
  const items: ConformanceFixtureVerificationItem[] = [];

  for (const screen of manifest.screens) {
    const errors: string[] = [];
    const pngPath = resolveSuiteFile(suiteDir, screen.baselinePng);
    const pngFile = Bun.file(pngPath);

    let width = 0;
    let height = 0;
    let bytes = 0;
    let actualSha = '';

    if (!(await pngFile.exists())) {
      errors.push(`missing baseline PNG: ${pngPath}`);
    } else {
      const pngBytes = new Uint8Array(await pngFile.arrayBuffer());
      bytes = pngBytes.byteLength;
      actualSha = await sha256Hex(pngBytes);

      if (actualSha !== screen.sha256) {
        errors.push(`sha256 mismatch: expected ${screen.sha256}, actual ${actualSha}`);
      }

      try {
        const decoded = await decodePngToRgba(pngBytes);
        width = decoded.width;
        height = decoded.height;
        if (width !== screen.width || height !== screen.height) {
          errors.push(
            `dimension mismatch: manifest=${screen.width}x${screen.height}, decoded=${width}x${height}`
          );
        }
      } catch (err) {
        errors.push(`PNG decode failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    const provEntry = provById.get(screen.id);
    if (!provEntry) {
      errors.push(`missing provenance entry for screen "${screen.id}"`);
    } else {
      if (provEntry.sha256 !== screen.sha256) {
        errors.push(`provenance sha256 mismatch for "${screen.id}"`);
      }
      if (provEntry.width !== screen.width || provEntry.height !== screen.height) {
        errors.push(`provenance dimensions mismatch for "${screen.id}"`);
      }
      if (bytes > 0 && provEntry.bytes !== bytes) {
        errors.push(
          `provenance byte size mismatch for "${screen.id}": expected ${provEntry.bytes}, actual ${bytes}`
        );
      }
    }

    items.push({
      id: screen.id,
      baselinePngPath: pngPath,
      width,
      height,
      bytes,
      sha256: actualSha,
      ok: errors.length === 0,
      errors,
    });
  }

  return {
    suiteId: manifest.suiteId,
    ok: suiteErrors.length === 0 && items.every((item) => item.ok),
    errors: suiteErrors,
    screens: items,
  };
}

function normalizeActualsMap(
  actuals: GradeConformanceOptions['actuals']
): Map<string, ConformanceActualInput> {
  const map = new Map<string, ConformanceActualInput>();
  if (Array.isArray(actuals)) {
    for (const item of actuals) {
      map.set(item.screenId, item);
    }
    return map;
  }

  for (const [screenId, entry] of Object.entries(actuals)) {
    if (typeof entry === 'string') {
      map.set(screenId, { screenId, actualPngPath: entry });
    } else if (entry instanceof Uint8Array) {
      map.set(screenId, { screenId, actualRgba: entry });
    } else {
      map.set(screenId, { ...entry, screenId: entry.screenId || screenId });
    }
  }
  return map;
}

async function resolveActualRgba(
  input: ConformanceActualInput,
  fallbackWidth: number,
  fallbackHeight: number
): Promise<DecodedRgbaImage> {
  if (input.actualRgba) {
    return {
      width: input.width ?? fallbackWidth,
      height: input.height ?? fallbackHeight,
      rgba: input.actualRgba,
    };
  }
  if (input.actualPngPath) {
    const file = Bun.file(input.actualPngPath);
    if (!(await file.exists())) {
      throw new Error(`actual PNG not found at ${input.actualPngPath}`);
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    return decodePngToRgba(bytes);
  }
  throw new Error(`screen "${input.screenId}" requires either actualPngPath or actualRgba`);
}

function applyVerticalIgnoreBands(
  actual: Uint8Array,
  expected: Uint8Array,
  width: number,
  height: number,
  ignoreTopPx: number,
  ignoreBottomPx: number
): { maskedActual: Uint8Array; maskedExpected: Uint8Array; gradedPixels: number } {
  if (ignoreTopPx === 0 && ignoreBottomPx === 0) {
    return {
      maskedActual: actual,
      maskedExpected: expected,
      gradedPixels: width * height,
    };
  }

  if (ignoreTopPx + ignoreBottomPx >= height) {
    throw new RangeError(
      `ignoreTopPx (${ignoreTopPx}) + ignoreBottomPx (${ignoreBottomPx}) must be < height (${height})`
    );
  }

  const maskedActual = new Uint8Array(actual);
  const maskedExpected = new Uint8Array(expected);
  const rowBytes = width * 4;

  if (ignoreTopPx > 0) {
    const topEnd = ignoreTopPx * rowBytes;
    maskedActual.set(maskedExpected.subarray(0, topEnd), 0);
  }
  if (ignoreBottomPx > 0) {
    const bottomStart = (height - ignoreBottomPx) * rowBytes;
    maskedActual.set(maskedExpected.subarray(bottomStart), bottomStart);
  }

  const gradedHeight = height - ignoreTopPx - ignoreBottomPx;
  return {
    maskedActual,
    maskedExpected,
    gradedPixels: width * gradedHeight,
  };
}

export async function gradeConformanceScreen(params: {
  screen: ConformanceScreenSpec;
  suiteDir: string;
  actualInput?: ConformanceActualInput;
  threshold: number;
  maxDiffPercent: number;
  ignoreTopPx: number;
  ignoreBottomPx: number;
  diffHeatmapDir?: string;
}): Promise<ConformanceScreenGrade> {
  const {
    screen,
    suiteDir,
    actualInput,
    threshold,
    maxDiffPercent,
    ignoreTopPx,
    ignoreBottomPx,
    diffHeatmapDir,
  } = params;

  const baselinePngPath = resolveSuiteFile(suiteDir, screen.baselinePng);

  if (!actualInput) {
    return {
      screenId: screen.id,
      title: screen.title,
      baselinePngPath,
      width: screen.width,
      height: screen.height,
      diffPixels: screen.width * screen.height,
      totalPixels: screen.width * screen.height,
      gradedPixels: Math.max(0, screen.width * (screen.height - ignoreTopPx - ignoreBottomPx)),
      diffPercent: 100,
      threshold,
      maxDiffPercent,
      passed: false,
      usedNative: false,
      status: 'missing_actual',
      error: `No actual capture provided for screen "${screen.id}"`,
    };
  }

  const expectedFile = Bun.file(baselinePngPath);
  if (!(await expectedFile.exists())) {
    throw new Error(`gradeConformanceScreen(${screen.id}): baseline PNG missing at ${baselinePngPath}`);
  }
  const expected = await decodePngToRgba(new Uint8Array(await expectedFile.arrayBuffer()));
  const actual = await resolveActualRgba(actualInput, expected.width, expected.height);

  if (expected.width !== actual.width || expected.height !== actual.height) {
    return {
      screenId: screen.id,
      title: screen.title,
      baselinePngPath,
      actualPngPath: actualInput.actualPngPath,
      width: expected.width,
      height: expected.height,
      diffPixels: expected.width * expected.height,
      totalPixels: expected.width * expected.height,
      gradedPixels: Math.max(0, expected.width * (expected.height - ignoreTopPx - ignoreBottomPx)),
      diffPercent: 100,
      threshold,
      maxDiffPercent,
      passed: false,
      usedNative: false,
      status: 'failed',
      error: `Dimension mismatch: expected ${expected.width}x${expected.height}, actual ${actual.width}x${actual.height}`,
    };
  }

  const { maskedActual, maskedExpected, gradedPixels } = applyVerticalIgnoreBands(
    actual.rgba,
    expected.rgba,
    expected.width,
    expected.height,
    ignoreTopPx,
    ignoreBottomPx
  );

  const diff = compareRgbaBuffers(
    maskedActual,
    maskedExpected,
    expected.width,
    expected.height,
    { threshold, maxDiffPercent }
  );

  const diffPercent = gradedPixels > 0 ? (diff.diffPixels / gradedPixels) * 100 : 0;
  const passed = diff.diffPixels === 0 || diffPercent < maxDiffPercent;

  let diffHeatmapOutPath: string | undefined;
  if (diffHeatmapDir) {
    diffHeatmapOutPath = resolve(diffHeatmapDir, `${screen.id}.diff.png`);
    ensureParentDir(diffHeatmapOutPath);
    const heatmapPng = await encodeRgbaToPng(diff.diffHeatmap, expected.width, expected.height);
    await Bun.write(diffHeatmapOutPath, heatmapPng);
  }

  return {
    screenId: screen.id,
    title: screen.title,
    baselinePngPath,
    actualPngPath: actualInput.actualPngPath,
    diffHeatmapOutPath,
    width: expected.width,
    height: expected.height,
    diffPixels: diff.diffPixels,
    totalPixels: diff.totalPixels,
    gradedPixels,
    diffPercent,
    threshold,
    maxDiffPercent,
    passed,
    usedNative: diff.usedNative,
    status: passed ? 'passed' : 'failed',
  };
}

/**
 * Grades a named conformance fixture suite against candidate captures and
 * optionally writes a structured summary JSON file.
 */
export async function gradeConformanceSuite(
  options: GradeConformanceOptions
): Promise<ConformanceSuiteSummary> {
  const manifest = await loadConformanceManifest(options.suiteDir);
  const threshold =
    options.threshold ?? manifest.grading?.threshold ?? DEFAULT_CONFORMANCE_THRESHOLD;
  const maxDiffPercent =
    options.maxDiffPercent ??
    manifest.grading?.maxDiffPercent ??
    DEFAULT_CONFORMANCE_MAX_DIFF_PERCENT;
  const ignoreTopPx = options.ignoreTopPx ?? manifest.grading?.ignoreTopPx ?? 0;
  const ignoreBottomPx = options.ignoreBottomPx ?? manifest.grading?.ignoreBottomPx ?? 0;

  const actualsMap = normalizeActualsMap(options.actuals);
  const selectedScreens = options.screenIds
    ? manifest.screens.filter((s) => options.screenIds!.includes(s.id))
    : manifest.screens;

  const results: ConformanceScreenGrade[] = [];
  for (const screen of selectedScreens) {
    const grade = await gradeConformanceScreen({
      screen,
      suiteDir: options.suiteDir,
      actualInput: actualsMap.get(screen.id),
      threshold,
      maxDiffPercent,
      ignoreTopPx,
      ignoreBottomPx,
      diffHeatmapDir: options.diffHeatmapDir,
    });
    results.push(grade);
  }

  const passedScreens = results.filter((r) => r.status === 'passed').length;
  const missingScreens = results.filter((r) => r.status === 'missing_actual').length;
  const failedScreens = results.filter((r) => r.status === 'failed').length;
  const allPassed = results.length > 0 && passedScreens === results.length;
  const averageDiffPercent =
    results.length > 0
      ? results.reduce((acc, r) => acc + r.diffPercent, 0) / results.length
      : 0;
  const maxObservedDiffPercent =
    results.length > 0 ? Math.max(...results.map((r) => r.diffPercent)) : 0;

  const summary: ConformanceSuiteSummary = {
    schemaVersion: 1,
    suiteId: manifest.suiteId,
    suiteDir: resolve(options.suiteDir),
    timestamp: new Date().toISOString(),
    threshold,
    maxDiffPercent,
    ignoreTopPx,
    ignoreBottomPx,
    totalScreens: results.length,
    passedScreens,
    failedScreens,
    missingScreens,
    allPassed,
    averageDiffPercent,
    maxObservedDiffPercent,
    results,
  };

  if (options.summaryOutPath) {
    ensureParentDir(options.summaryOutPath);
    await Bun.write(options.summaryOutPath, `${JSON.stringify(summary, null, 2)}\n`);
  }

  return summary;
}

// =============================================================================
// Real End-to-End Conformance Pipeline (UIKit & SwiftUI via OpenPeachSDK
// SwiftWasm -> CATransaction.flush() -> op_commit -> SceneCommitApplier ->
// SkiaRenderer)
// =============================================================================

export type ConformanceAppFramework = 'uikit' | 'swiftui';

const UIKIT_CONFORMANCE_TARGET_NAME = 'UIKitConformanceWasm';
const SWIFTUI_CONFORMANCE_TARGET_NAME = 'SwiftUIConformanceWasm';
const DEFAULT_SWIFT_WASM_SDK = 'swift-6.4.3-RELEASE_wasm';

const UIKIT_CONFORMANCE_SDK_PRODUCTS = [
  'OpenPeachCommit',
  'OpenPeachFoundation',
  'CoreGraphics',
  'QuartzCore',
  'CoreText',
  'UIKit',
] as const;

const SWIFTUI_CONFORMANCE_SDK_PRODUCTS = [
  'OpenPeachCommit',
  'OpenPeachFoundation',
  'OpenPeachObservation',
  'CoreGraphics',
  'QuartzCore',
  'CoreText',
  'UIKit',
  'SwiftUI',
  'CoreLocation',
  'WeatherKit',
  'Combine',
] as const;

export const CONFORMANCE_SDK_PRODUCTS: Record<ConformanceAppFramework, readonly string[]> = {
  uikit: UIKIT_CONFORMANCE_SDK_PRODUCTS,
  swiftui: SWIFTUI_CONFORMANCE_SDK_PRODUCTS,
};

export function resolveConformanceMaxDiffPercent(
  framework: ConformanceAppFramework,
  manifestMaxDiffPercent?: number,
  explicitMaxDiffPercent?: number
): number {
  if (explicitMaxDiffPercent !== undefined) {
    return explicitMaxDiffPercent;
  }
  if (framework === 'swiftui') {
    const isNativeMacSkia =
      process.platform === 'darwin' && process.env.OPENPEACH_DISABLE_SYSTEM_FONTS !== '1';
    if (!isNativeMacSkia) {
      return DEFAULT_CROSS_BACKEND_MAX_DIFF_PERCENT;
    }
    return manifestMaxDiffPercent ?? DEFAULT_SWIFTUI_CONFORMANCE_MAX_DIFF_PERCENT;
  }
  return manifestMaxDiffPercent ?? DEFAULT_CONFORMANCE_MAX_DIFF_PERCENT;
}

export interface BuildConformanceWasmOptions {
  framework?: ConformanceAppFramework;
  repoRoot?: string;
  appSourcesDir?: string;
  targetName?: string;
  sdkProducts?: readonly string[];
  swiftSdk?: string;
  forceRebuild?: boolean;
}

export type BuildUIKitConformanceWasmOptions = Omit<BuildConformanceWasmOptions, 'framework'>;
export type BuildSwiftUIConformanceWasmOptions = Omit<BuildConformanceWasmOptions, 'framework'>;

export interface BuildConformanceWasmResult {
  wasmPath: string;
  wasmBytes: Uint8Array;
  cacheHit: boolean;
  sourceHash: string;
}

export type BuildUIKitConformanceWasmResult = BuildConformanceWasmResult;
export type BuildSwiftUIConformanceWasmResult = BuildConformanceWasmResult;

export interface RenderConformanceScreenOptions {
  wasmBytes: Uint8Array;
  screenId: string;
  interfaceStyle?: 'light' | 'dark';
  preferredLanguages?: string[];
  width?: number;
  height?: number;
  scale?: number;
  includeDeviceChrome?: boolean;
  includeCutout?: boolean;
  outPngPath?: string;
  extraArgs?: string[];
  extraEnv?: Record<string, string>;
  targetName?: string;
}

export type RenderUIKitConformanceScreenOptions = RenderConformanceScreenOptions;
export type RenderSwiftUIConformanceScreenOptions = RenderConformanceScreenOptions;

export interface RenderConformanceScreenResult {
  screenId: string;
  width: number;
  height: number;
  rgba: Uint8Array;
  png: Uint8Array;
  commitCount: number;
  layerCount: number;
  layout: LayoutNode;
  outPngPath?: string;
}

export type RenderUIKitConformanceScreenResult = RenderConformanceScreenResult;
export type RenderSwiftUIConformanceScreenResult = RenderConformanceScreenResult;

export interface RunConformanceSuiteOptions {
  framework?: ConformanceAppFramework;
  repoRoot?: string;
  suiteDir?: string;
  appSourcesDir?: string;
  evidenceDir?: string;
  diffHeatmapDir?: string;
  summaryOutPath?: string;
  screenIds?: string[];
  threshold?: number;
  maxDiffPercent?: number;
  ignoreTopPx?: number;
  ignoreBottomPx?: number;
  forceRebuild?: boolean;
  includeDeviceChrome?: boolean;
  includeCutout?: boolean;
  extraArgs?: string[];
  extraEnv?: Record<string, string>;
  wasmBytes?: Uint8Array;
}

export type RunUIKitConformanceSuiteOptions = Omit<RunConformanceSuiteOptions, 'framework'>;
export type RunSwiftUIConformanceSuiteOptions = Omit<RunConformanceSuiteOptions, 'framework'>;

function resolveSwiftExecutablePath(): string {
  const envSwift = process.env.OPENPEACH_SWIFT_BIN?.trim();
  if (envSwift && existsSync(envSwift)) return envSwift;
  const exe = process.platform === 'win32' ? 'swift.exe' : 'swift';
  for (const cand of [
    join(homedir(), '.swiftly', 'bin', exe),
    join(homedir(), '.local', 'share', 'swiftly', 'bin', exe),
  ]) {
    if (existsSync(cand)) return cand;
  }
  return exe;
}

function collectFilesSorted(dir: string, exts: readonly string[]): string[] {
  if (!existsSync(dir)) return [];
  const results: string[] = [];
  const walk = (cur: string) => {
    for (const ent of readdirSync(cur, { withFileTypes: true })) {
      if (ent.name === '.git' || ent.name === '.build' || ent.name === 'node_modules') continue;
      const full = join(cur, ent.name);
      if (ent.isDirectory()) {
        walk(full);
      } else if (exts.some((ext) => ent.name.endsWith(ext))) {
        results.push(full);
      }
    }
  };
  walk(dir);
  results.sort();
  return results;
}

function computeTreeHash(dirs: readonly string[], extraSalt: string): string {
  const hasher = new Bun.CryptoHasher('sha256');
  hasher.update(extraSalt);
  for (const dir of dirs) {
    const files = collectFilesSorted(dir, ['.swift', '.c', '.h', '.modulemap']);
    for (const filePath of files) {
      hasher.update(relative(dir, filePath));
      hasher.update('\0');
      hasher.update(readFileSync(filePath));
      hasher.update('\0');
    }
  }
  return hasher.digest('hex');
}

function writeIfChanged(filePath: string, content: string | Uint8Array): void {
  mkdirSync(dirname(filePath), { recursive: true });
  if (existsSync(filePath)) {
    const existing = readFileSync(filePath);
    const next = typeof content === 'string' ? Buffer.from(content, 'utf8') : Buffer.from(content);
    if (existing.equals(next)) return;
  }
  writeFileSync(filePath, content);
}

function syncDirectorySwiftFiles(
  srcDir: string,
  dstDir: string,
  framework: ConformanceAppFramework = 'uikit'
): void {
  mkdirSync(dstDir, { recursive: true });
  const srcFiles = collectFilesSorted(srcDir, ['.swift']);
  let sceneDelegateClass: string | null = null;
  if (framework === 'uikit') {
    for (const src of srcFiles) {
      const text = readFileSync(src, 'utf8');
      const m = text.match(
        /\bclass\s+([A-Za-z_][A-Za-z0-9_]*)\b[^{]*\b(?:UIWindowSceneDelegate|UISceneDelegate)\b/
      );
      if (m) {
        sceneDelegateClass = m[1]!;
        break;
      }
    }
  }
  const expected = new Set<string>();
  for (const src of srcFiles) {
    const rel = relative(srcDir, src);
    const dst = join(dstDir, rel);
    expected.add(dst);
    let content: Buffer | string = readFileSync(src);
    if (framework === 'uikit') {
      const text = content.toString('utf8');
      const delegateMatch = text.match(
        /@main\s+(?:final\s+)?class\s+([A-Za-z_][A-Za-z0-9_]*)\b[^{]*\bUIApplicationDelegate\b/
      );
      if (delegateMatch) {
        const delegateClass = delegateMatch[1]!;
        const sceneArg = sceneDelegateClass ? `, sceneDelegate: ${sceneDelegateClass}()` : '';
        content =
          text.replace(/@main\b/, '/* @main */') +
          `\n@main\n@MainActor\nenum _OpenPeachUIApplicationMainEntry {\n    static func main() {\n        _ = UIApplicationMain(${delegateClass}()${sceneArg})\n    }\n}\n`;
      }
    }
    writeIfChanged(dst, content);
  }
  for (const existing of collectFilesSorted(dstDir, ['.swift'])) {
    if (!expected.has(existing)) {
      rmSync(existing, { force: true });
    }
  }
}

/**
 * Compiles an unmodified conformance app (`uikit` or `swiftui`) against the
 * local `swift/OpenPeachSDK` package into a real SwiftWasm executable with
 * SHA-256 incremental caching.
 */
export function buildConformanceWasm(
  options: BuildConformanceWasmOptions = {}
): BuildConformanceWasmResult {
  const framework: ConformanceAppFramework = options.framework ?? 'uikit';
  const repoRoot = resolve(options.repoRoot ?? resolve(import.meta.dir, '../../..'));
  const defaultAppSourcesRel =
    framework === 'swiftui'
      ? 'benchmarks/conformance/swiftui/SwiftUIConformanceApp/Sources'
      : 'benchmarks/conformance/uikit/UIKitConformanceApp/Sources';
  const appSourcesDir = resolve(options.appSourcesDir ?? resolve(repoRoot, defaultAppSourcesRel));
  const targetName =
    options.targetName ??
    (framework === 'swiftui' ? SWIFTUI_CONFORMANCE_TARGET_NAME : UIKIT_CONFORMANCE_TARGET_NAME);
  const sdkProducts = options.sdkProducts ?? CONFORMANCE_SDK_PRODUCTS[framework];
  const sdkPackageDir = resolve(repoRoot, 'swift/OpenPeachSDK');
  const swiftSdk = options.swiftSdk ?? DEFAULT_SWIFT_WASM_SDK;

  const pkgDir = resolve(
    repoRoot,
    framework === 'swiftui' ? '.build/swiftui-conformance-wasm' : '.build/uikit-conformance-wasm'
  );
  const cachedWasmPath = join(pkgDir, `${targetName}.cached.wasm`);
  const cachedHashPath = join(pkgDir, `${targetName}.cached.sha256`);

  const sourceHash = computeTreeHash(
    [appSourcesDir, join(sdkPackageDir, 'Sources')],
    `${framework}-conformance-v1|${targetName}|${swiftSdk}|${sdkProducts.join(',')}\n`
  );

  if (
    !options.forceRebuild &&
    existsSync(cachedWasmPath) &&
    existsSync(cachedHashPath) &&
    readFileSync(cachedHashPath, 'utf8').trim() === sourceHash
  ) {
    return {
      wasmPath: cachedWasmPath,
      wasmBytes: new Uint8Array(readFileSync(cachedWasmPath)),
      cacheHit: true,
      sourceHash,
    };
  }

  const targetSourcesDir = join(pkgDir, 'Sources', targetName);
  syncDirectorySwiftFiles(appSourcesDir, targetSourcesDir, framework);

  const sdkDeps = sdkProducts
    .map((prod) => `.product(name: "${prod}", package: "OpenPeachSDK")`)
    .join(', ');
  const exportFlags = Object.keys(OP_WASM_EXPORTS)
    .map((sym) => `                        "-Xlinker", "--export-if-defined=${sym}",`)
    .join('\n');

  const packageSwift = `// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "${targetName}",
    products: [
        .executable(name: "${targetName}", targets: ["${targetName}"]),
    ],
    dependencies: [
        .package(path: "${sdkPackageDir.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"),
    ],
    targets: [
        .executableTarget(
            name: "${targetName}",
            dependencies: [${sdkDeps}],
            swiftSettings: [
                .swiftLanguageMode(.v5),
                .unsafeFlags(["-default-isolation=MainActor"]),
            ],
            linkerSettings: [
                .unsafeFlags(
                    [
                        "-Xlinker", "-z", "-Xlinker", "stack-size=${SWIFTWASM_STACK_SIZE_BYTES}",
                        "-Xlinker", "--strip-all",
${exportFlags}
                    ],
                    .when(platforms: [.wasi])
                ),
            ]
        ),
    ]
)
`;
  writeIfChanged(join(pkgDir, 'Package.swift'), packageSwift);

  const swiftExec = resolveSwiftExecutablePath();
  const buildProc = Bun.spawnSync(
    [
      swiftExec,
      'build',
      '--package-path',
      pkgDir,
      '--swift-sdk',
      swiftSdk,
      '-c',
      'release',
      '-Xswiftc',
      '-Osize',
      '-Xlinker',
      '--strip-all',
    ],
    {
      cwd: repoRoot,
      stdout: 'pipe',
      stderr: 'pipe',
    }
  );

  if (buildProc.exitCode !== 0) {
    const stderr = buildProc.stderr.toString();
    const stdout = buildProc.stdout.toString();
    throw new Error(
      `buildConformanceWasm(${framework}/${targetName}) failed (exit ${buildProc.exitCode}):\n${stderr || stdout}`
    );
  }

  const binPathProc = Bun.spawnSync(
    [
      swiftExec,
      'build',
      '--package-path',
      pkgDir,
      '--swift-sdk',
      swiftSdk,
      '-c',
      'release',
      '--show-bin-path',
    ],
    {
      cwd: repoRoot,
      stdout: 'pipe',
      stderr: 'pipe',
    }
  );
  const binDir = binPathProc.stdout.toString().trim();
  const candidates = [join(binDir, `${targetName}.wasm`), join(binDir, targetName)];
  const builtWasmPath = candidates.find((p) => existsSync(p));
  if (!builtWasmPath) {
    throw new Error(
      `buildConformanceWasm(${framework}/${targetName}): could not locate compiled wasm in ${binDir} (checked ${candidates.join(', ')})`
    );
  }

  const wasmBytes = new Uint8Array(readFileSync(builtWasmPath));
  writeFileSync(cachedWasmPath, wasmBytes);
  writeFileSync(cachedHashPath, `${sourceHash}\n`, 'utf8');

  return {
    wasmPath: cachedWasmPath,
    wasmBytes,
    cacheHit: false,
    sourceHash,
  };
}

/**
 * Compiles the unmodified `benchmarks/conformance/uikit/UIKitConformanceApp/Sources`
 * against the local `swift/OpenPeachSDK` package into a real SwiftWasm executable
 * with SHA-256 incremental caching.
 */
export function buildUIKitConformanceWasm(
  options: BuildUIKitConformanceWasmOptions = {}
): BuildUIKitConformanceWasmResult {
  return buildConformanceWasm({ ...options, framework: 'uikit' });
}

/**
 * Compiles the unmodified `benchmarks/conformance/swiftui/SwiftUIConformanceApp/Sources`
 * against the local `swift/OpenPeachSDK` package into a real SwiftWasm executable
 * with SHA-256 incremental caching.
 */
export function buildSwiftUIConformanceWasm(
  options: BuildSwiftUIConformanceWasmOptions = {}
): BuildSwiftUIConformanceWasmResult {
  return buildConformanceWasm({ ...options, framework: 'swiftui' });
}

/**
 * Instantiates a compiled conformance SwiftWasm binary (`UIKit` or `SwiftUI`)
 * for a single screen, drives `_start()` -> `CATransaction.flush()` ->
 * `op_commit` -> `SceneCommitApplier`, and renders the resulting scene tree
 * through `SkiaRenderer`.
 */
export async function renderConformanceScreen(
  options: RenderConformanceScreenOptions
): Promise<RenderConformanceScreenResult> {
  const preset = resolveDevicePreset('iphone-17-pro');
  const scale = options.scale ?? preset.scale;
  const physicalWidth = options.width ?? Math.round(preset.width * scale);
  const physicalHeight = options.height ?? Math.round(preset.height * scale);
  const logicalWidth = physicalWidth / scale;
  const logicalHeight = physicalHeight / scale;
  const interfaceStyle = options.interfaceStyle ?? 'light';
  const includeDeviceChrome = options.includeDeviceChrome ?? true;
  const includeCutout = options.includeCutout ?? false;
  const targetLabel = options.targetName ?? 'ConformanceWasm';

  const forcedSystemFonts =
    process.platform === 'darwin' && process.env.OPENPEACH_USE_SYSTEM_FONTS === undefined;
  if (forcedSystemFonts) {
    process.env.OPENPEACH_USE_SYSTEM_FONTS = '1';
  }

  const resolvedLanguages: string[] = [...(options.preferredLanguages ?? [])];
  if (resolvedLanguages.length === 0 && Array.isArray(options.extraArgs)) {
    for (let i = 0; i < options.extraArgs.length - 1; i++) {
      const flag = options.extraArgs[i];
      const val = options.extraArgs[i + 1] ?? '';
      if (flag === '-AppleLanguages') {
        const cleaned = val.replace(/[()"\s]/g, '');
        for (const lang of cleaned.split(',')) {
          if (lang) resolvedLanguages.push(lang);
        }
      } else if (flag === '-AppleLocale' && resolvedLanguages.length === 0 && val) {
        const lang = val.split(/[_-]/)[0];
        if (lang) resolvedLanguages.push(lang);
      }
    }
  }
  const prevPreferredLanguages = [...getPreferredLanguages()];
  setPreferredLanguages(resolvedLanguages);

  const restoreMeasurer = await installSkiaTextMeasurer();
  try {
    const encoder = new TextEncoder();
    const decoder = new TextDecoder();
    const argv = ['openpeach_app.wasm', '--screen', options.screenId, ...(options.extraArgs ?? [])];
    const envVars = [
      'OPENPEACH_RUNTIME=swiftwasm',
      `CONFORMANCE_SCREEN=${options.screenId}`,
      ...Object.entries(options.extraEnv ?? {}).map(([k, v]) => `${k}=${v}`),
    ];

    let memory!: WebAssembly.Memory;
    const getView = () => new DataView(memory.buffer);
    const getU8 = () => new Uint8Array(memory.buffer);

    const ERRNO_SUCCESS = 0;
    const ERRNO_BADF = 8;
    const ERRNO_NOSYS = 52;

    const wasi: Record<string, (...args: any[]) => any> = {
      args_sizes_get(argcPtr: number, argvBufSizePtr: number) {
        const dv = getView();
        dv.setUint32(argcPtr, argv.length, true);
        let total = 0;
        for (const a of argv) total += encoder.encode(a).length + 1;
        dv.setUint32(argvBufSizePtr, total, true);
        return ERRNO_SUCCESS;
      },
      args_get(argvPtr: number, argvBufPtr: number) {
        const dv = getView();
        const u8 = getU8();
        let bufOffset = argvBufPtr;
        for (let i = 0; i < argv.length; i++) {
          dv.setUint32(argvPtr + i * 4, bufOffset, true);
          const bytes = encoder.encode(argv[i]!);
          u8.set(bytes, bufOffset);
          u8[bufOffset + bytes.length] = 0;
          bufOffset += bytes.length + 1;
        }
        return ERRNO_SUCCESS;
      },
      environ_sizes_get(countPtr: number, bufSizePtr: number) {
        const dv = getView();
        dv.setUint32(countPtr, envVars.length, true);
        let total = 0;
        for (const e of envVars) total += encoder.encode(e).length + 1;
        dv.setUint32(bufSizePtr, total, true);
        return ERRNO_SUCCESS;
      },
      environ_get(environPtr: number, environBufPtr: number) {
        const dv = getView();
        const u8 = getU8();
        let bufOffset = environBufPtr;
        for (let i = 0; i < envVars.length; i++) {
          dv.setUint32(environPtr + i * 4, bufOffset, true);
          const bytes = encoder.encode(envVars[i]!);
          u8.set(bytes, bufOffset);
          u8[bufOffset + bytes.length] = 0;
          bufOffset += bytes.length + 1;
        }
        return ERRNO_SUCCESS;
      },
      clock_res_get(_id: number, resPtr: number) {
        getView().setBigUint64(resPtr, 1_000_000n, true);
        return ERRNO_SUCCESS;
      },
      clock_time_get(_id: number, _precision: bigint, timePtr: number) {
        getView().setBigUint64(timePtr, BigInt(Date.now()) * 1_000_000n, true);
        return ERRNO_SUCCESS;
      },
      random_get(bufPtr: number, bufLen: number) {
        const target = getU8().subarray(bufPtr, bufPtr + bufLen);
        for (let i = 0; i < bufLen; i++) target[i] = (i * 73 + 19) & 0xff;
        return ERRNO_SUCCESS;
      },
      fd_write(fd: number, iovsPtr: number, iovsLen: number, nwrittenPtr: number) {
        if (fd !== 1 && fd !== 2) return ERRNO_BADF;
        const dv = getView();
        let written = 0;
        for (let i = 0; i < iovsLen; i++) {
          written += dv.getUint32(iovsPtr + i * 8 + 4, true);
        }
        dv.setUint32(nwrittenPtr, written, true);
        return ERRNO_SUCCESS;
      },
      fd_fdstat_get(fd: number, statPtr: number) {
        if (fd > 2) return ERRNO_BADF;
        const dv = getView();
        dv.setUint8(statPtr, 2);
        dv.setUint16(statPtr + 2, 0, true);
        dv.setBigUint64(statPtr + 8, 0xffffffffn, true);
        dv.setBigUint64(statPtr + 16, 0xffffffffn, true);
        return ERRNO_SUCCESS;
      },
      fd_prestat_get() {
        return ERRNO_BADF;
      },
      fd_close() {
        return ERRNO_SUCCESS;
      },
      proc_exit(code: number) {
        if (code !== 0) {
          throw new Error(`${targetLabel}(${options.screenId}) exited with code ${code}`);
        }
      },
    };
    const wasiProxy = new Proxy(wasi, {
      get(target, prop: string) {
        if (prop in target) return target[prop];
        return () => ERRNO_NOSYS;
      },
    });

    const imageIdsByName = new Map<string, { id: number; width: number; height: number; scale: number }>();
    const resolvedImagesById = new Map<number, ResolvedImage>();
    let nextImageId = 1;
    const applier = new SceneCommitApplier({
      resolveImage: (imageId) => resolvedImagesById.get(imageId),
    });
    let commitCount = 0;
    const textMeasureImport = createTextMeasureImport({
      memory: () => memory.buffer,
    });

    const openpeachHost: Record<string, (...args: number[]) => number> = {
      op_commit(bytesPtr: number, length: number): number {
        if (!memory) return OP_STATUS.UNAVAILABLE;
        const bufLen = memory.buffer.byteLength;
        if (bytesPtr < 0 || length < 0 || bytesPtr + length > bufLen) {
          return OP_STATUS.INVALID;
        }
        try {
          const bytes = new Uint8Array(memory.buffer, bytesPtr, length);
          applier.applyBytes(bytes);
          commitCount++;
          return OP_STATUS.OK;
        } catch (err) {
          if (err instanceof CommitFormatError || err instanceof CommitApplyError) {
            return OP_STATUS.INVALID;
          }
          throw err;
        }
      },
      op_screen_metrics(outPtr: number): number {
        if (!memory) return OP_STATUS.UNAVAILABLE;
        if (outPtr < 0 || outPtr + OP_SCREEN_METRICS.SIZE > memory.buffer.byteLength) {
          return OP_STATUS.INVALID;
        }
        const metrics = screenMetricsFromDevicePreset(preset, {
          orientation: 'portrait',
          userInterfaceStyle: interfaceStyle === 'dark' ? OP_STYLE.DARK : OP_STYLE.LIGHT,
        });
        writeScreenMetrics(getView(), outPtr, metrics);
        return OP_STATUS.OK;
      },
      op_text_measure: textMeasureImport,
      op_clock_now(): number {
        return 0;
      },
      op_frame_clock(): number {
        return OP_STATUS.UNAVAILABLE;
      },
      op_image_info(namePtr: number, nameLength: number, outPtr: number): number {
        if (!memory) return OP_STATUS.UNAVAILABLE;
        const bufLen = memory.buffer.byteLength;
        if (
          namePtr < 0 ||
          nameLength < 0 ||
          namePtr + nameLength > bufLen ||
          outPtr < 0 ||
          outPtr + OP_IMAGE_INFO.SIZE > bufLen
        ) {
          return OP_STATUS.INVALID;
        }
        const name = decoder.decode(getU8().subarray(namePtr, namePtr + nameLength));
        let cached = imageIdsByName.get(name);
        if (!cached) {
          if (name.startsWith('sf:')) {
            const sym = name.slice(3);
            const svgPath = resolveSfSymbolPath(sym)?.path ?? resolveSFSymbolPath(sym);
            if (!svgPath && process.platform !== 'darwin') return OP_STATUS.NOT_FOUND;
            const id = nextImageId++;
            const measured =
              process.platform === 'darwin' &&
              process.env.OPENPEACH_DISABLE_SYSTEM_FONTS !== '1' &&
              process.env.OPENPEACH_DISABLE_CORETEXT !== '1'
                ? measureSfSymbolWithAppKit(sym, 17)
                : null;
            cached = {
              id,
              width: measured ? measured.width : 18,
              height: measured ? measured.height : 18,
              scale: 1,
            };
            imageIdsByName.set(name, cached);
            resolvedImagesById.set(id, { ...(svgPath ? { svgPath } : {}), sfSymbol: sym });
          } else {
            return OP_STATUS.NOT_FOUND;
          }
        }
        const dv = getView();
        dv.setFloat64(outPtr + OP_IMAGE_INFO.OFFSET_WIDTH, cached.width, true);
        dv.setFloat64(outPtr + OP_IMAGE_INFO.OFFSET_HEIGHT, cached.height, true);
        dv.setFloat64(outPtr + OP_IMAGE_INFO.OFFSET_SCALE, cached.scale, true);
        return cached.id;
      },
      op_font_register(): number {
        return OP_STATUS.UNAVAILABLE;
      },
      op_presentation_value(): number {
        return OP_STATUS.NOT_FOUND;
      },
      op_log(ptr: number, len: number): number {
        if (memory && ptr >= 0 && len > 0 && ptr + len <= memory.buffer.byteLength) {
          void decoder.decode(getU8().subarray(ptr, ptr + len));
        }
        return OP_STATUS.OK;
      },
    };
    const openpeachHostProxy = new Proxy(openpeachHost, {
      get(target, prop: string) {
        if (prop in target) return target[prop];
        return () => 0;
      },
    });

    const instantiated = await WebAssembly.instantiate(options.wasmBytes, {
      wasi_snapshot_preview1: wasiProxy,
      openpeach_host: openpeachHostProxy,
    });
    const exp = instantiated.instance.exports as Record<string, any>;
    memory = exp.memory as WebAssembly.Memory;

    if (typeof exp._start === 'function') {
      exp._start();
    }
    if (commitCount === 0 && typeof exp.op_run_loop_tick === 'function') {
      exp.op_run_loop_tick();
    }

    const appScene = applier.toSceneInput();
    if (!appScene) {
      throw new Error(
        `renderConformanceScreen(${targetLabel}/${options.screenId}): Wasm app committed empty scene tree (commits=${commitCount})`
      );
    }

    let rootScene: SceneNodeInput = appScene;
    if (includeDeviceChrome) {
      const chromeNodes = buildDeviceChromeOverlay({
        device: preset,
        width: logicalWidth,
        height: logicalHeight,
        style: interfaceStyle === 'dark' ? 'light' : 'dark',
        includeCutout,
        includeHomeIndicator: false,
      });
      rootScene = {
        id: `conformance-shell-${options.screenId}`,
        type: 'View',
        style: {
          width: logicalWidth,
          height: logicalHeight,
          backgroundColor: interfaceStyle === 'dark' ? '#000000' : '#FFFFFF',
          overflow: 'hidden',
        },
        children: [appScene, ...chromeNodes],
      };
    }

    const layout = computeLayout(rootScene, {
      x: 0,
      y: 0,
      width: logicalWidth,
      height: logicalHeight,
    });
    const rendered = await renderSceneWithSkia(layout, {
      width: logicalWidth,
      height: logicalHeight,
      scale,
      backgroundColor: interfaceStyle === 'dark' ? '#000000' : '#FFFFFF',
    });

    if (options.outPngPath) {
      ensureParentDir(options.outPngPath);
      await Bun.write(options.outPngPath, rendered.png);
    }

    return {
      screenId: options.screenId,
      width: rendered.width,
      height: rendered.height,
      rgba: rendered.rgba,
      png: rendered.png,
      commitCount,
      layerCount: applier.layerCount,
      layout,
      outPngPath: options.outPngPath,
    };
  } finally {
    restoreMeasurer();
    setPreferredLanguages(prevPreferredLanguages);
    if (forcedSystemFonts) {
      delete process.env.OPENPEACH_USE_SYSTEM_FONTS;
    }
  }
}

export async function renderUIKitConformanceScreen(
  options: RenderUIKitConformanceScreenOptions
): Promise<RenderUIKitConformanceScreenResult> {
  return renderConformanceScreen({
    ...options,
    targetName: options.targetName ?? UIKIT_CONFORMANCE_TARGET_NAME,
  });
}

export async function renderSwiftUIConformanceScreen(
  options: RenderSwiftUIConformanceScreenOptions
): Promise<RenderSwiftUIConformanceScreenResult> {
  return renderConformanceScreen({
    ...options,
    targetName: options.targetName ?? SWIFTUI_CONFORMANCE_TARGET_NAME,
    extraArgs: options.extraArgs ?? ['--weather-source', 'fixture'],
  });
}

/**
 * End-to-end conformance runner supporting both `uikit` and `swiftui` suites:
 * compiles the conformance app to SwiftWasm, executes every selected screen
 * through `OpenPeachSDK` -> `CATransaction.flush()` -> `op_commit` ->
 * `SceneCommitApplier` -> `SkiaRenderer`, writes renders + diff heatmap PNGs +
 * structured JSON summary report, and returns the graded summary.
 */
export async function runConformanceSuite(
  options: RunConformanceSuiteOptions = {}
): Promise<ConformanceSuiteSummary> {
  const repoRoot = resolve(options.repoRoot ?? resolve(import.meta.dir, '../../..'));
  const inferredFramework: ConformanceAppFramework =
    options.framework ??
    (options.suiteDir && options.suiteDir.includes('swiftui') ? 'swiftui' : 'uikit');
  const suiteDir = resolve(
    options.suiteDir ??
      resolve(
        repoRoot,
        inferredFramework === 'swiftui'
          ? 'benchmarks/conformance/swiftui'
          : 'benchmarks/conformance/uikit'
      )
  );
  const manifest = await loadConformanceManifest(suiteDir);
  const framework: ConformanceAppFramework =
    options.framework ?? (manifest.framework === 'swiftui' ? 'swiftui' : 'uikit');

  const defaultEvidenceDir =
    framework === 'swiftui'
      ? resolve(repoRoot, '.omo/evidence/simulator-pixel-perfect-parity/tdd-baseline')
      : resolve(repoRoot, '.omo/evidence/conformance');
  const evidenceDir = resolve(options.evidenceDir ?? defaultEvidenceDir);
  const rendersDir = join(evidenceDir, 'renders');
  const diffsDir = resolve(options.diffHeatmapDir ?? join(evidenceDir, 'diffs'));
  const summaryOutPath = resolve(
    options.summaryOutPath ?? join(evidenceDir, `${framework}-summary.json`)
  );

  const maxDiffPercent = resolveConformanceMaxDiffPercent(
    framework,
    manifest.grading?.maxDiffPercent,
    options.maxDiffPercent
  );

  const wasmBytes =
    options.wasmBytes ??
    buildConformanceWasm({
      framework,
      repoRoot,
      appSourcesDir: options.appSourcesDir,
      forceRebuild: options.forceRebuild,
    }).wasmBytes;

  const targetName =
    framework === 'swiftui' ? SWIFTUI_CONFORMANCE_TARGET_NAME : UIKIT_CONFORMANCE_TARGET_NAME;
  const extraArgs =
    options.extraArgs ?? (framework === 'swiftui' ? ['--weather-source', 'fixture'] : undefined);

  const selectedScreens = options.screenIds
    ? manifest.screens.filter((s) => options.screenIds!.includes(s.id))
    : manifest.screens;

  const actuals: ConformanceActualInput[] = [];
  for (const screen of selectedScreens) {
    const outPngPath = join(rendersDir, `${screen.id}.png`);
    const rendered = await renderConformanceScreen({
      wasmBytes,
      screenId: screen.id,
      interfaceStyle: screen.interfaceStyle ?? 'light',
      preferredLanguages: screen.preferredLanguages,
      width: screen.width,
      height: screen.height,
      scale: screen.scale,
      includeDeviceChrome: options.includeDeviceChrome ?? true,
      includeCutout: options.includeCutout ?? false,
      outPngPath,
      extraArgs,
      extraEnv: options.extraEnv,
      targetName,
    });
    actuals.push({
      screenId: screen.id,
      actualPngPath: outPngPath,
      actualRgba: rendered.rgba,
      width: rendered.width,
      height: rendered.height,
    });
  }

  return gradeConformanceSuite({
    suiteDir,
    actuals,
    screenIds: options.screenIds,
    threshold: options.threshold,
    maxDiffPercent,
    ignoreTopPx: options.ignoreTopPx,
    ignoreBottomPx: options.ignoreBottomPx,
    diffHeatmapDir: diffsDir,
    summaryOutPath,
  });
}

/**
 * End-to-end UIKit Conformance runner: compiles `UIKitConformanceApp` to SwiftWasm,
 * executes all 8 screens through `OpenPeachSDK` -> `CATransaction.flush()` -> `op_commit` ->
 * `SceneCommitApplier` -> `SkiaRenderer`, writes renders + diff PNGs + `uikit-summary.json`,
 * and returns the graded summary.
 */
export async function runUIKitConformanceSuite(
  options: RunUIKitConformanceSuiteOptions = {}
): Promise<ConformanceSuiteSummary> {
  return runConformanceSuite({ ...options, framework: 'uikit' });
}

/**
 * End-to-end SwiftUI Conformance runner: compiles `SwiftUIConformanceApp` to SwiftWasm
 * linking `SwiftUI`, `UIKit`, `CoreLocation`, `WeatherKit`, `Combine`, and `OpenPeachObservation`,
 * executes all 14 screens, writes renders + diff heatmaps + JSON summary report under
 * `.omo/evidence/simulator-pixel-perfect-parity/` (or configured `evidenceDir`), and returns
 * the graded summary (`0.5%` bar on macOS native Skia; `1.0%` cross-backend).
 */
export async function runSwiftUIConformanceSuite(
  options: RunSwiftUIConformanceSuiteOptions = {}
): Promise<ConformanceSuiteSummary> {
  return runConformanceSuite({ ...options, framework: 'swiftui' });
}
