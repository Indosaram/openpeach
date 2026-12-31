/**
 * OpenPeach QA — iOS vs Android Side-by-Side Dual-OS Maestro Comparison Runner
 *
 * Executes the exact same Maestro YAML flow simultaneously against an iOS simulator
 * session (default `iphone-17-pro`) and an Android simulator session (default `pixel-9`),
 * mirrors input steps, and computes:
 *   1. Step-by-step pass/fail & duration parity.
 *   2. Accessibility & layout parity (matching testIDs/labels, missing elements,
 *      label mismatches, and per-element + aggregate frame delta statistics).
 *   3. Optional RGBA pixel diff via `compareRgbaBuffers`.
 *   4. Markdown report formatting (`formatDualOsComparisonMarkdown`).
 */

import fs from 'node:fs';
import path from 'node:path';
import {
  resolveDevicePreset,
  type DevicePresetId,
} from '../../core/src/device-presets.ts';
import {
  FrameLoop,
  type RenderEnvironment,
} from '../../core/src/frameloop.ts';
import { QARunner } from '../../core/src/qa.ts';
import type {
  AccessibilityNode,
  Rect,
  SceneNodeInput,
} from '../../core/src/scene.ts';
import type { SceneNode } from '../../detox/src/index.ts';
import {
  createLocalMaestroDriver,
  MaestroRunner,
  type MaestroFlowResult,
  type MaestroStepResult,
  type MaestroTargetDriver,
} from './maestro-runner.ts';
import {
  compareRgbaBuffers,
  type PixelDiffOptions,
} from './pixel-diff.ts';

// ============================================================================
// Constants & Types
// ============================================================================

export const DEFAULT_DUAL_OS_IOS_DEVICE: DevicePresetId = 'iphone-17-pro';
export const DEFAULT_DUAL_OS_ANDROID_DEVICE: DevicePresetId = 'pixel-9';

export type DualOsRenderRootFn = (env: RenderEnvironment) => SceneNodeInput;

export interface DualOsComparisonOptions {
  /** Inline Maestro YAML flow source. Required unless `flowFilePath` is provided. */
  readonly flowYaml?: string;
  /** Path to a Maestro YAML flow file. Used when `flowYaml` is omitted. */
  readonly flowFilePath?: string;
  /** Optional flow display name override. */
  readonly flowName?: string;
  /** Shared env variables passed to both iOS and Android Maestro runners. */
  readonly env?: Record<string, string>;
  /** Shared render root used for both iOS and Android FrameLoops. */
  readonly renderRoot?: DualOsRenderRootFn;
  /** Optional iOS-specific render root override (or used instead of `renderRoot`). */
  readonly iosRenderRoot?: DualOsRenderRootFn;
  /** Optional Android-specific render root override (or used instead of `renderRoot`). */
  readonly androidRenderRoot?: DualOsRenderRootFn;
  /** Optional pre-built iOS MaestroTargetDriver (bypasses FrameLoop creation for iOS). */
  readonly iosDriver?: MaestroTargetDriver;
  /** Optional pre-built Android MaestroTargetDriver (bypasses FrameLoop creation for Android). */
  readonly androidDriver?: MaestroTargetDriver;
  /** iOS device preset ID (default: `'iphone-17-pro'`). */
  readonly iosDevice?: DevicePresetId;
  /** Android device preset ID (default: `'pixel-9'`). */
  readonly androidDevice?: DevicePresetId;
  /** Deterministic waits inside MaestroRunner (default: `true`). */
  readonly deterministicWait?: boolean;
  /** Enable optional RGBA pixel diff comparison on the final rendered frames. */
  readonly includePixelDiff?: boolean;
  /** Custom RGBA renderer for pixel diffing (normalized to `pixelDiffSize`). */
  readonly renderRgba?: (
    scene: SceneNode | null,
    viewport: { width: number; height: number },
    platform: 'ios' | 'android'
  ) => Promise<Uint8Array | null> | Uint8Array | null;
  /** Dimensions used for normalized RGBA pixel diff when `includePixelDiff` is enabled. */
  readonly pixelDiffSize?: { readonly width: number; readonly height: number };
  /** Options forwarded to `compareRgbaBuffers`. */
  readonly pixelDiffOptions?: PixelDiffOptions;
  /** When true, missing testIDs or label mismatches fail overall `report.passed`. */
  readonly requireStrictA11yParity?: boolean;
}

export interface DualOsPlatformRunSummary {
  readonly platform: 'ios' | 'android';
  readonly device: DevicePresetId;
  readonly viewport: { readonly width: number; readonly height: number };
  readonly passed: boolean;
  readonly durationMs: number;
  readonly totalSteps: number;
  readonly passedSteps: number;
  readonly failedSteps: number;
  readonly skippedSteps: number;
  readonly error?: string;
  readonly flowResult: MaestroFlowResult;
}

export interface DualOsStepComparison {
  readonly index: number;
  readonly verb: string;
  readonly iosStatus: MaestroStepResult['status'] | 'missing';
  readonly androidStatus: MaestroStepResult['status'] | 'missing';
  readonly iosDurationMs: number;
  readonly androidDurationMs: number;
  readonly iosError?: string;
  readonly androidError?: string;
  readonly parity: boolean;
}

export interface DualOsLabelMismatch {
  readonly testID: string;
  readonly iosLabel: string | null;
  readonly androidLabel: string | null;
}

export interface DualOsElementFrameDelta {
  readonly testID: string;
  readonly iosBounds: Rect;
  readonly androidBounds: Rect;
  readonly dx: number;
  readonly dy: number;
  readonly dw: number;
  readonly dh: number;
  readonly positionDeltaPx: number;
  readonly sizeDeltaPx: number;
  readonly normalizedPositionDelta: number;
  readonly normalizedSizeDelta: number;
}

export interface DualOsFrameDeltaStats {
  readonly comparedElements: number;
  readonly maxPositionDeltaPx: number;
  readonly meanPositionDeltaPx: number;
  readonly maxSizeDeltaPx: number;
  readonly meanSizeDeltaPx: number;
  readonly maxNormalizedPositionDelta: number;
  readonly maxNormalizedSizeDelta: number;
}

export interface DualOsA11yLayoutParity {
  readonly iosElementCount: number;
  readonly androidElementCount: number;
  readonly matchingTestIds: readonly string[];
  readonly missingOnAndroid: readonly string[];
  readonly missingOnIos: readonly string[];
  readonly matchingLabels: readonly string[];
  readonly labelMismatches: readonly DualOsLabelMismatch[];
  readonly frameDeltas: readonly DualOsElementFrameDelta[];
  readonly frameDeltaStats: DualOsFrameDeltaStats;
  readonly parityScore: number;
}

export interface DualOsPixelDiffSummary {
  readonly width: number;
  readonly height: number;
  readonly diffPixels: number;
  readonly totalPixels: number;
  readonly diffPercent: number;
  readonly maxDiffPercent: number;
  readonly threshold: number;
  readonly passed: boolean;
  readonly usedNative: boolean;
}

export interface DualOsComparisonReport {
  readonly flowName: string;
  readonly passed: boolean;
  readonly durationMs: number;
  readonly ios: DualOsPlatformRunSummary;
  readonly android: DualOsPlatformRunSummary;
  readonly stepComparison: readonly DualOsStepComparison[];
  readonly stepParityPassed: boolean;
  readonly a11yLayoutParity: DualOsA11yLayoutParity;
  readonly pixelDiff: DualOsPixelDiffSummary | null;
}

// ============================================================================
// Internal Helpers: Accessibility Extraction, Layout Parity & Software RGBA
// ============================================================================

interface IndexedElement {
  readonly testID: string | null;
  readonly label: string | null;
  readonly role: string;
  readonly bounds: Rect;
}

function collectAccessibilityElements(
  root: AccessibilityNode | null,
  out: IndexedElement[] = []
): IndexedElement[] {
  if (!root) return out;
  out.push({
    testID: root.testID ?? null,
    label: root.label ?? root.value ?? null,
    role: root.role,
    bounds: { ...root.bounds },
  });
  for (const child of root.children) {
    collectAccessibilityElements(child, out);
  }
  return out;
}

function collectSceneElements(root: SceneNode | null, out: IndexedElement[] = []): IndexedElement[] {
  if (!root) return out;
  const r = root.modelRect ?? { x: 0, y: 0, width: 0, height: 0 };
  out.push({
    testID: root.testID ?? null,
    label: root.accessibilityLabel ?? root.text ?? null,
    role: root.accessibilityRole ?? root.type,
    bounds: { x: r.x, y: r.y, width: r.width, height: r.height },
  });
  for (const child of root.children ?? []) {
    collectSceneElements(child, out);
  }
  return out;
}

function computeA11yLayoutParity(
  iosTree: AccessibilityNode | null,
  androidTree: AccessibilityNode | null,
  iosScene: SceneNode | null,
  androidScene: SceneNode | null,
  iosViewport: { width: number; height: number },
  androidViewport: { width: number; height: number }
): DualOsA11yLayoutParity {
  const iosElements = iosTree ? collectAccessibilityElements(iosTree) : collectSceneElements(iosScene);
  const androidElements = androidTree
    ? collectAccessibilityElements(androidTree)
    : collectSceneElements(androidScene);

  const iosById = new Map<string, IndexedElement>();
  const androidById = new Map<string, IndexedElement>();
  const iosLabels = new Set<string>();
  const androidLabels = new Set<string>();

  for (const el of iosElements) {
    if (el.testID && !iosById.has(el.testID)) iosById.set(el.testID, el);
    if (el.label) iosLabels.add(el.label);
  }
  for (const el of androidElements) {
    if (el.testID && !androidById.has(el.testID)) androidById.set(el.testID, el);
    if (el.label) androidLabels.add(el.label);
  }

  const matchingTestIds: string[] = [];
  const missingOnAndroid: string[] = [];
  const missingOnIos: string[] = [];
  const labelMismatches: DualOsLabelMismatch[] = [];
  const frameDeltas: DualOsElementFrameDelta[] = [];

  for (const [id, iosEl] of iosById.entries()) {
    const andEl = androidById.get(id);
    if (!andEl) {
      missingOnAndroid.push(id);
      continue;
    }
    matchingTestIds.push(id);

    if ((iosEl.label ?? null) !== (andEl.label ?? null)) {
      labelMismatches.push({
        testID: id,
        iosLabel: iosEl.label,
        androidLabel: andEl.label,
      });
    }

    const dx = andEl.bounds.x - iosEl.bounds.x;
    const dy = andEl.bounds.y - iosEl.bounds.y;
    const dw = andEl.bounds.width - iosEl.bounds.width;
    const dh = andEl.bounds.height - iosEl.bounds.height;
    const positionDeltaPx = Math.hypot(dx, dy);
    const sizeDeltaPx = Math.hypot(dw, dh);

    const iosW = Math.max(1, iosViewport.width);
    const iosH = Math.max(1, iosViewport.height);
    const andW = Math.max(1, androidViewport.width);
    const andH = Math.max(1, androidViewport.height);
    const ndx = andEl.bounds.x / andW - iosEl.bounds.x / iosW;
    const ndy = andEl.bounds.y / andH - iosEl.bounds.y / iosH;
    const ndw = andEl.bounds.width / andW - iosEl.bounds.width / iosW;
    const ndh = andEl.bounds.height / andH - iosEl.bounds.height / iosH;

    frameDeltas.push({
      testID: id,
      iosBounds: iosEl.bounds,
      androidBounds: andEl.bounds,
      dx: Number(dx.toFixed(2)),
      dy: Number(dy.toFixed(2)),
      dw: Number(dw.toFixed(2)),
      dh: Number(dh.toFixed(2)),
      positionDeltaPx: Number(positionDeltaPx.toFixed(2)),
      sizeDeltaPx: Number(sizeDeltaPx.toFixed(2)),
      normalizedPositionDelta: Number(Math.hypot(ndx, ndy).toFixed(4)),
      normalizedSizeDelta: Number(Math.hypot(ndw, ndh).toFixed(4)),
    });
  }

  for (const id of androidById.keys()) {
    if (!iosById.has(id)) {
      missingOnIos.push(id);
    }
  }

  matchingTestIds.sort();
  missingOnAndroid.sort();
  missingOnIos.sort();

  const matchingLabels = Array.from(iosLabels)
    .filter((label) => androidLabels.has(label))
    .sort();

  const compared = frameDeltas.length;
  const maxPositionDeltaPx =
    compared > 0 ? Math.max(...frameDeltas.map((d) => d.positionDeltaPx)) : 0;
  const meanPositionDeltaPx =
    compared > 0
      ? Number(
          (frameDeltas.reduce((acc, d) => acc + d.positionDeltaPx, 0) / compared).toFixed(2)
        )
      : 0;
  const maxSizeDeltaPx = compared > 0 ? Math.max(...frameDeltas.map((d) => d.sizeDeltaPx)) : 0;
  const meanSizeDeltaPx =
    compared > 0
      ? Number((frameDeltas.reduce((acc, d) => acc + d.sizeDeltaPx, 0) / compared).toFixed(2))
      : 0;
  const maxNormalizedPositionDelta =
    compared > 0 ? Math.max(...frameDeltas.map((d) => d.normalizedPositionDelta)) : 0;
  const maxNormalizedSizeDelta =
    compared > 0 ? Math.max(...frameDeltas.map((d) => d.normalizedSizeDelta)) : 0;

  const unionCount = matchingTestIds.length + missingOnAndroid.length + missingOnIos.length;
  let parityScore = 100;
  if (unionCount > 0) {
    const idCoverage = matchingTestIds.length / unionCount;
    const labelPenalty =
      matchingTestIds.length > 0 ? (labelMismatches.length / matchingTestIds.length) * 0.25 : 0;
    parityScore = Math.max(0, Math.min(100, Number(((idCoverage - labelPenalty) * 100).toFixed(2))));
  }

  return {
    iosElementCount: iosElements.length,
    androidElementCount: androidElements.length,
    matchingTestIds,
    missingOnAndroid,
    missingOnIos,
    matchingLabels,
    labelMismatches,
    frameDeltas,
    frameDeltaStats: {
      comparedElements: compared,
      maxPositionDeltaPx,
      meanPositionDeltaPx,
      maxSizeDeltaPx,
      meanSizeDeltaPx,
      maxNormalizedPositionDelta,
      maxNormalizedSizeDelta,
    },
    parityScore,
  };
}

function compareSteps(
  iosSteps: readonly MaestroStepResult[],
  androidSteps: readonly MaestroStepResult[]
): DualOsStepComparison[] {
  const maxLen = Math.max(iosSteps.length, androidSteps.length);
  const out: DualOsStepComparison[] = [];
  for (let i = 0; i < maxLen; i++) {
    const iosStep = iosSteps[i];
    const andStep = androidSteps[i];
    const iosStatus = iosStep ? iosStep.status : 'missing';
    const androidStatus = andStep ? andStep.status : 'missing';
    const verb = iosStep?.verb ?? andStep?.verb ?? 'unknown';
    out.push({
      index: i,
      verb,
      iosStatus,
      androidStatus,
      iosDurationMs: iosStep?.durationMs ?? 0,
      androidDurationMs: andStep?.durationMs ?? 0,
      iosError: iosStep?.error,
      androidError: andStep?.error,
      parity: iosStatus === androidStatus && iosStatus !== 'missing',
    });
  }
  return out;
}

function parseColorRgba(color: unknown): [number, number, number, number] | null {
  if (typeof color !== 'string') return null;
  const s = color.trim().toLowerCase();
  if (!s || s === 'transparent') return null;
  if (s === 'white') return [255, 255, 255, 255];
  if (s === 'black') return [0, 0, 0, 255];
  if (s.startsWith('#')) {
    const hex = s.slice(1);
    if (hex.length === 3) {
      return [
        Number.parseInt(hex[0]! + hex[0]!, 16),
        Number.parseInt(hex[1]! + hex[1]!, 16),
        Number.parseInt(hex[2]! + hex[2]!, 16),
        255,
      ];
    }
    if (hex.length === 6) {
      return [
        Number.parseInt(hex.slice(0, 2), 16),
        Number.parseInt(hex.slice(2, 4), 16),
        Number.parseInt(hex.slice(4, 6), 16),
        255,
      ];
    }
  }
  const m = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*([\d.]+))?\s*\)$/.exec(s);
  if (m) {
    return [
      Math.min(255, Number(m[1])),
      Math.min(255, Number(m[2])),
      Math.min(255, Number(m[3])),
      m[4] !== undefined ? Math.round(Math.min(1, Number(m[4])) * 255) : 255,
    ];
  }
  return null;
}

/**
 * Deterministic normalized scene-to-RGBA rasterizer so iOS and Android scenes of
 * differing native viewport dimensions can be compared in a shared pixel space.
 */
function rasterizeNormalizedSceneRgba(
  scene: SceneNode | null,
  srcViewport: { width: number; height: number },
  dstWidth: number,
  dstHeight: number
): Uint8Array {
  const rgba = new Uint8Array(dstWidth * dstHeight * 4);
  if (!scene) return rgba;
  const scaleX = dstWidth / Math.max(1, srcViewport.width);
  const scaleY = dstHeight / Math.max(1, srcViewport.height);

  const paint = (node: SceneNode) => {
    const col =
      parseColorRgba(node.style?.backgroundColor) ??
      (node.type === 'Text' && node.text ? parseColorRgba(node.style?.color) ?? [30, 41, 59, 255] : null);
    const rect = node.modelRect;
    if (col && col[3] > 0 && rect) {
      const x0 = Math.max(0, Math.floor(rect.x * scaleX));
      const y0 = Math.max(0, Math.floor(rect.y * scaleY));
      const x1 = Math.min(dstWidth, Math.ceil((rect.x + rect.width) * scaleX));
      const y1 = Math.min(dstHeight, Math.ceil((rect.y + rect.height) * scaleY));
      const aNorm = col[3] / 255;
      const invA = 1 - aNorm;
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const off = (y * dstWidth + x) * 4;
          rgba[off] = Math.round(col[0] * aNorm + rgba[off]! * invA);
          rgba[off + 1] = Math.round(col[1] * aNorm + rgba[off + 1]! * invA);
          rgba[off + 2] = Math.round(col[2] * aNorm + rgba[off + 2]! * invA);
          rgba[off + 3] = Math.min(255, Math.round(col[3] + rgba[off + 3]! * invA));
        }
      }
    }
    for (const child of node.children ?? []) {
      paint(child);
    }
  };

  paint(scene);
  return rgba;
}

function summarizePlatformRun(
  platform: 'ios' | 'android',
  device: DevicePresetId,
  viewport: { width: number; height: number },
  flowResult: MaestroFlowResult
): DualOsPlatformRunSummary {
  const passedSteps = flowResult.steps.filter((s) => s.status === 'passed').length;
  const failedSteps = flowResult.steps.filter((s) => s.status === 'failed').length;
  const skippedSteps = flowResult.steps.filter((s) => s.status === 'skipped').length;
  return {
    platform,
    device,
    viewport,
    passed: flowResult.passed,
    durationMs: flowResult.durationMs,
    totalSteps: flowResult.steps.length,
    passedSteps,
    failedSteps,
    skippedSteps,
    error: flowResult.error,
    flowResult,
  };
}

// ============================================================================
// Public API: runDualOsComparison
// ============================================================================

/**
 * Runs the same Maestro YAML flow concurrently on an iOS session and an Android
 * session, computing step parity, layout/accessibility parity, and optional RGBA pixel diff.
 */
export async function runDualOsComparison(
  options: DualOsComparisonOptions
): Promise<DualOsComparisonReport> {
  const startedAt = Date.now();
  const iosDevice = options.iosDevice ?? DEFAULT_DUAL_OS_IOS_DEVICE;
  const androidDevice = options.androidDevice ?? DEFAULT_DUAL_OS_ANDROID_DEVICE;

  // Validate both device presets up front
  resolveDevicePreset(iosDevice);
  resolveDevicePreset(androidDevice);

  let flowYaml = options.flowYaml;
  let resolvedFlowPath: string | undefined;
  if (!flowYaml) {
    if (!options.flowFilePath) {
      throw new Error('runDualOsComparison requires either `flowYaml` or `flowFilePath`.');
    }
    resolvedFlowPath = path.resolve(options.flowFilePath);
    flowYaml = fs.readFileSync(resolvedFlowPath, 'utf8');
  }

  let iosDriver = options.iosDriver;
  if (!iosDriver) {
    const iosRoot = options.iosRenderRoot ?? options.renderRoot;
    if (!iosRoot) {
      throw new Error('runDualOsComparison requires `renderRoot`, `iosRenderRoot`, or `iosDriver`.');
    }
    const iosLoop = new FrameLoop({
      renderRoot: iosRoot,
      profile: iosDevice,
      deterministic: true,
    });
    iosLoop.step();
    const iosQa = new QARunner(iosLoop);
    iosDriver = createLocalMaestroDriver(iosQa, { platform: 'ios' });
  }

  let androidDriver = options.androidDriver;
  if (!androidDriver) {
    const androidRoot = options.androidRenderRoot ?? options.renderRoot;
    if (!androidRoot) {
      throw new Error(
        'runDualOsComparison requires `renderRoot`, `androidRenderRoot`, or `androidDriver`.'
      );
    }
    const androidLoop = new FrameLoop({
      renderRoot: androidRoot,
      profile: androidDevice,
      deterministic: true,
    });
    androidLoop.step();
    const androidQa = new QARunner(androidLoop);
    androidDriver = createLocalMaestroDriver(androidQa, { platform: 'android' });
  }

  const deterministicWait = options.deterministicWait ?? true;
  const sharedEnv = options.env ?? {};

  const iosRunner = new MaestroRunner({
    driver: iosDriver,
    env: { ...sharedEnv, OPENPEACH_PLATFORM: 'ios', OPENPEACH_DEVICE: iosDevice },
    deterministicWait,
    writeFailureBundleOnError: false,
  });

  const androidRunner = new MaestroRunner({
    driver: androidDriver,
    env: { ...sharedEnv, OPENPEACH_PLATFORM: 'android', OPENPEACH_DEVICE: androidDevice },
    deterministicWait,
    writeFailureBundleOnError: false,
  });

  // Execute the identical flow simultaneously on iOS and Android
  const [iosFlowResult, androidFlowResult] = await Promise.all([
    iosRunner.runYaml(flowYaml, {
      name: options.flowName,
      filePath: resolvedFlowPath,
    }),
    androidRunner.runYaml(flowYaml, {
      name: options.flowName,
      filePath: resolvedFlowPath,
    }),
  ]);

  const [iosViewport, androidViewport, iosScene, androidScene, iosA11y, androidA11y] =
    await Promise.all([
      iosDriver.getViewport(),
      androidDriver.getViewport(),
      iosDriver.getScene(),
      androidDriver.getScene(),
      iosDriver.getAccessibilityTree(),
      androidDriver.getAccessibilityTree(),
    ]);

  const iosSummary = summarizePlatformRun('ios', iosDevice, iosViewport, iosFlowResult);
  const androidSummary = summarizePlatformRun(
    'android',
    androidDevice,
    androidViewport,
    androidFlowResult
  );

  const stepComparison = compareSteps(iosFlowResult.steps, androidFlowResult.steps);
  const stepParityPassed = stepComparison.every((s) => s.parity);

  const a11yLayoutParity = computeA11yLayoutParity(
    iosA11y,
    androidA11y,
    iosScene,
    androidScene,
    iosViewport,
    androidViewport
  );

  let pixelDiff: DualOsPixelDiffSummary | null = null;
  if (options.includePixelDiff || options.renderRgba) {
    const diffW = options.pixelDiffSize?.width ?? Math.min(iosViewport.width, androidViewport.width, 200);
    const diffH = options.pixelDiffSize?.height ?? Math.min(iosViewport.height, androidViewport.height, 400);

    const [iosRgba, androidRgba] = await Promise.all([
      options.renderRgba
        ? options.renderRgba(iosScene, { width: diffW, height: diffH }, 'ios')
        : rasterizeNormalizedSceneRgba(iosScene, iosViewport, diffW, diffH),
      options.renderRgba
        ? options.renderRgba(androidScene, { width: diffW, height: diffH }, 'android')
        : rasterizeNormalizedSceneRgba(androidScene, androidViewport, diffW, diffH),
    ]);

    if (iosRgba && androidRgba) {
      const diff = compareRgbaBuffers(
        androidRgba,
        iosRgba,
        diffW,
        diffH,
        options.pixelDiffOptions ?? {}
      );
      pixelDiff = {
        width: diff.width,
        height: diff.height,
        diffPixels: diff.diffPixels,
        totalPixels: diff.totalPixels,
        diffPercent: Number(diff.diffPercent.toFixed(4)),
        maxDiffPercent: diff.maxDiffPercent,
        threshold: diff.threshold,
        passed: diff.passed,
        usedNative: diff.usedNative,
      };
    }
  }

  const strictA11yOk =
    !options.requireStrictA11yParity ||
    (a11yLayoutParity.missingOnAndroid.length === 0 &&
      a11yLayoutParity.missingOnIos.length === 0 &&
      a11yLayoutParity.labelMismatches.length === 0);

  const flowName = options.flowName ?? iosFlowResult.name ?? androidFlowResult.name ?? 'dual-os-flow';
  const passed = iosSummary.passed && androidSummary.passed && strictA11yOk;

  return {
    flowName,
    passed,
    durationMs: Date.now() - startedAt,
    ios: iosSummary,
    android: androidSummary,
    stepComparison,
    stepParityPassed,
    a11yLayoutParity,
    pixelDiff,
  };
}

// ============================================================================
// Markdown Formatter
// ============================================================================

/**
 * Formats a `DualOsComparisonReport` into a clean side-by-side Markdown summary.
 */
export function formatDualOsComparisonMarkdown(report: DualOsComparisonReport): string {
  const lines: string[] = [];
  const overallBadge = report.passed ? 'PASS' : 'FAIL';

  lines.push(`# Dual-OS Comparison Report: ${report.flowName} (${overallBadge})`);
  lines.push('');
  lines.push('| Platform | Device | Viewport | Status | Steps (Pass/Fail/Skip) | Duration |');
  lines.push('| --- | --- | --- | --- | --- | --- |');
  lines.push(
    `| iOS | \`${report.ios.device}\` | ${report.ios.viewport.width}x${report.ios.viewport.height} | ${report.ios.passed ? 'PASS' : 'FAIL'} | ${report.ios.passedSteps}/${report.ios.failedSteps}/${report.ios.skippedSteps} | ${report.ios.durationMs}ms |`
  );
  lines.push(
    `| Android | \`${report.android.device}\` | ${report.android.viewport.width}x${report.android.viewport.height} | ${report.android.passed ? 'PASS' : 'FAIL'} | ${report.android.passedSteps}/${report.android.failedSteps}/${report.android.skippedSteps} | ${report.android.durationMs}ms |`
  );
  lines.push('');

  lines.push('## Step Parity');
  lines.push('');
  lines.push('| # | Verb | iOS | Android | Parity |');
  lines.push('| --- | --- | --- | --- | --- |');
  for (const step of report.stepComparison) {
    lines.push(
      `| ${step.index + 1} | \`${step.verb}\` | ${step.iosStatus} (${step.iosDurationMs}ms) | ${step.androidStatus} (${step.androidDurationMs}ms) | ${step.parity ? 'MATCH' : 'DIFF'} |`
    );
  }
  lines.push('');

  const p = report.a11yLayoutParity;
  lines.push('## Layout & Accessibility Parity');
  lines.push('');
  lines.push(`- Parity score: **${p.parityScore}%**`);
  lines.push(`- Matching testIDs (${p.matchingTestIds.length}): ${p.matchingTestIds.join(', ') || 'none'}`);
  if (p.missingOnAndroid.length > 0) {
    lines.push(`- Missing on Android (${p.missingOnAndroid.length}): ${p.missingOnAndroid.join(', ')}`);
  }
  if (p.missingOnIos.length > 0) {
    lines.push(`- Missing on iOS (${p.missingOnIos.length}): ${p.missingOnIos.join(', ')}`);
  }
  if (p.labelMismatches.length > 0) {
    lines.push(
      `- Label mismatches (${p.labelMismatches.length}): ${p.labelMismatches
        .map((m) => `${m.testID} (iOS="${m.iosLabel ?? ''}" vs Android="${m.androidLabel ?? ''}")`)
        .join('; ')}`
    );
  }
  lines.push(
    `- Frame deltas (${p.frameDeltaStats.comparedElements} elements): max pos ${p.frameDeltaStats.maxPositionDeltaPx}px (mean ${p.frameDeltaStats.meanPositionDeltaPx}px), max size ${p.frameDeltaStats.maxSizeDeltaPx}px (mean ${p.frameDeltaStats.meanSizeDeltaPx}px)`
  );

  if (report.pixelDiff) {
    lines.push('');
    lines.push('## RGBA Pixel Diff');
    lines.push('');
    lines.push(
      `- Resolution: ${report.pixelDiff.width}x${report.pixelDiff.height} (${report.pixelDiff.totalPixels} px)`
    );
    lines.push(
      `- Diff: ${report.pixelDiff.diffPixels} px (${report.pixelDiff.diffPercent}%, bar < ${report.pixelDiff.maxDiffPercent}%) -> ${report.pixelDiff.passed ? 'PASS' : 'FAIL'}`
    );
  }

  return lines.join('\n');
}
