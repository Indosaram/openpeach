/**
 * OpenPeach QA — Conformance Fixture Verification & Pixel-Diff Grader
 *
 * Loads named conformance fixture sets (e.g. `benchmarks/conformance/uikit`),
 * verifies manifest/provenance/PNG integrity, grades candidate frames against
 * captured iOS Simulator baselines via `compareRgbaBuffers` (`pixel-diff.ts`)
 * using the standard conformance bar (threshold 12, < 1.0% differing pixels),
 * and writes structured JSON summary reports + optional diff heatmap PNGs.
 */

import { mkdirSync } from 'node:fs';
import { dirname, isAbsolute, resolve } from 'node:path';
import { compareRgbaBuffers } from './pixel-diff';
import { decodePngToRgba, encodeRgbaToPng, type DecodedRgbaImage } from './simctl-oracle';

export const DEFAULT_CONFORMANCE_THRESHOLD = 12;
export const DEFAULT_CONFORMANCE_MAX_DIFF_PERCENT = 1.0;

export interface ConformanceScreenSpec {
  id: string;
  title: string;
  baselinePng: string;
  width: number;
  height: number;
  scale: number;
  sha256: string;
  interfaceStyle?: 'light' | 'dark';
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
