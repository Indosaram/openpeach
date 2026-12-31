/**
 * OpenPeach QA — Pixel-Diff Grading Harness
 *
 * Compares RGBA framebuffers against golden baselines using the native C++
 * `nativeRgbaDiffCount` kernel when available (with a deterministic pure-TS
 * fallback), enforces the Peach publication bar (< 1.0% differing pixels by
 * default), and synthesizes an RGBA diff heatmap for visual triage in the same
 * pass. The heatmap palette is the engine's canonical one, so native and
 * fallback runs produce byte-identical output.
 */

import { isNativeLoaded, nativeRgbaDiffCount } from '../../core/src/index';

export interface IgnoreRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface LayoutNodeLike {
  testID?: string;
  presentationRect?: IgnoreRect;
  modelRect?: IgnoreRect;
  children?: LayoutNodeLike[];
}

export interface PixelDiffOptions {
  /** Per-channel absolute difference threshold (0..255). Defaults to 0. */
  threshold?: number;
  /**
   * Maximum allowed percentage of differing pixels (exclusive). Defaults to 1.0 (< 1.0% Peach bar).
   * A comparison with zero differing pixels always passes, so 0 means "pixel-identical".
   */
  maxDiffPercent?: number;
  /** Optional number of top pixel rows to mask/exclude from grading (e.g. status bar). */
  ignoreTopPx?: number;
  /** Optional number of bottom pixel rows to mask/exclude from grading (e.g. home indicator). */
  ignoreBottomPx?: number;
  /** Optional pixel-space rectangles to mask/exclude from diff & SSIM grading. */
  ignoreRects?: IgnoreRect[];
  /** Optional `testID`s to mask/exclude (resolved against `layoutRoot`). */
  ignoreTestIds?: string[];
  /** Optional layout tree used to resolve `ignoreTestIds` into pixel rectangles. */
  layoutRoot?: LayoutNodeLike | null;
  /** Pixel scale factor applied to `layoutRoot` rects when resolving `ignoreTestIds` (default 1). */
  layoutScale?: number;
  /** Compute structural similarity (SSIM) score alongside pixel diff. Defaults to `true`. */
  computeSsim?: boolean;
}

export interface PixelDiffResult {
  width: number;
  height: number;
  diffPixels: number;
  totalPixels: number;
  /** Unmasked pixels graded (denominator of `diffPercent`). */
  gradedPixels: number;
  /** Number of pixels excluded by `ignoreTopPx`, `ignoreBottomPx`, `ignoreRects`, or `ignoreTestIds`. */
  maskedPixels: number;
  diffPercent: number;
  /** Structural Similarity Index (Wang et al. 2004, BT.601 luma, 8x8 blocks). `1.0` = identical. */
  ssim: number;
  maxDiffPercent: number;
  threshold: number;
  passed: boolean;
  usedNative: boolean;
  diffHeatmap: Uint8Array;
}

/**
 * Resolves a list of `testID`s against a laid-out scene tree into pixel-space `IgnoreRect`s.
 */
export function resolveIgnoreTestIds(
  layoutRoot: LayoutNodeLike | null | undefined,
  testIds: readonly string[],
  scale = 1
): IgnoreRect[] {
  if (!layoutRoot || testIds.length === 0) return [];
  const wanted = new Set(testIds.map((id) => id.trim()).filter(Boolean));
  if (wanted.size === 0) return [];
  const safeScale = Number.isFinite(scale) && scale > 0 ? scale : 1;
  const rects: IgnoreRect[] = [];

  const visit = (node: LayoutNodeLike): void => {
    if (typeof node.testID === 'string' && wanted.has(node.testID)) {
      const r = node.presentationRect ?? node.modelRect;
      if (r && r.width > 0 && r.height > 0) {
        rects.push({
          x: Math.floor(r.x * safeScale),
          y: Math.floor(r.y * safeScale),
          width: Math.ceil(r.width * safeScale),
          height: Math.ceil(r.height * safeScale),
        });
      }
    }
    for (const child of node.children ?? []) {
      visit(child);
    }
  };

  visit(layoutRoot);
  return rects;
}

/**
 * Computes Structural Similarity Index (SSIM, Wang et al. 2004) over 8x8 blocks
 * on BT.601 luma derived from two RGBA8888 buffers. Optionally excludes pixels
 * marked non-zero in `mask` (`Uint8Array` of length `width * height`).
 */
export function computeRgbaSsim(
  actual: Uint8Array,
  expected: Uint8Array,
  width: number,
  height: number,
  mask?: Uint8Array
): number {
  if (!Number.isInteger(width) || width <= 0 || !Number.isInteger(height) || height <= 0) {
    throw new RangeError(
      `computeRgbaSsim: width (${width}) and height (${height}) must be positive integers`
    );
  }
  const totalPixels = width * height;
  const expectedBytes = totalPixels * 4;
  if (actual.length !== expectedBytes || expected.length !== expectedBytes) {
    throw new RangeError(
      `computeRgbaSsim: buffer length mismatch for ${width}x${height}x4 (${expectedBytes})`
    );
  }

  // Standard 8-bit SSIM stability constants: C1 = (0.01 * 255)^2, C2 = (0.03 * 255)^2
  const C1 = 6.5025;
  const C2 = 58.5225;
  const blockSize = 8;

  let ssimSum = 0;
  let blockCount = 0;

  for (let by = 0; by < height; by += blockSize) {
    const yEnd = Math.min(height, by + blockSize);
    for (let bx = 0; bx < width; bx += blockSize) {
      const xEnd = Math.min(width, bx + blockSize);
      let n = 0;
      let sumX = 0;
      let sumY = 0;
      let sumXX = 0;
      let sumYY = 0;
      let sumXY = 0;

      for (let y = by; y < yEnd; y++) {
        const rowOffset = y * width;
        for (let x = bx; x < xEnd; x++) {
          const p = rowOffset + x;
          if (mask && mask[p] !== 0) continue;
          const o = p * 4;
          const lx = 0.299 * actual[o]! + 0.587 * actual[o + 1]! + 0.114 * actual[o + 2]!;
          const ly = 0.299 * expected[o]! + 0.587 * expected[o + 1]! + 0.114 * expected[o + 2]!;
          sumX += lx;
          sumY += ly;
          sumXX += lx * lx;
          sumYY += ly * ly;
          sumXY += lx * ly;
          n++;
        }
      }

      if (n === 0) continue;
      const muX = sumX / n;
      const muY = sumY / n;
      const varX = Math.max(0, sumXX / n - muX * muX);
      const varY = Math.max(0, sumYY / n - muY * muY);
      const covXY = sumXY / n - muX * muY;

      const num = (2 * muX * muY + C1) * (2 * covXY + C2);
      const den = (muX * muX + muY * muY + C1) * (varX + varY + C2);
      const blockSsim = den > 0 ? num / den : 1;
      ssimSum += blockSsim;
      blockCount++;
    }
  }

  if (blockCount === 0) return 1.0;
  const meanSsim = ssimSum / blockCount;
  return Math.max(-1, Math.min(1, Math.round(meanSsim * 1_000_000) / 1_000_000));
}

function buildIgnoreMask(
  width: number,
  height: number,
  ignoreTopPx: number,
  ignoreBottomPx: number,
  ignoreRects: readonly IgnoreRect[]
): { mask: Uint8Array; maskedPixels: number } | null {
  if (ignoreTopPx <= 0 && ignoreBottomPx <= 0 && ignoreRects.length === 0) {
    return null;
  }
  const mask = new Uint8Array(width * height);
  if (ignoreTopPx > 0) {
    const endRow = Math.min(height, ignoreTopPx);
    mask.fill(1, 0, endRow * width);
  }
  if (ignoreBottomPx > 0) {
    const startRow = Math.max(0, height - ignoreBottomPx);
    mask.fill(1, startRow * width, height * width);
  }
  for (const rect of ignoreRects) {
    const x0 = Math.max(0, Math.min(width, Math.floor(rect.x)));
    const y0 = Math.max(0, Math.min(height, Math.floor(rect.y)));
    const x1 = Math.max(0, Math.min(width, Math.ceil(rect.x + rect.width)));
    const y1 = Math.max(0, Math.min(height, Math.ceil(rect.y + rect.height)));
    if (x1 <= x0 || y1 <= y0) continue;
    for (let y = y0; y < y1; y++) {
      mask.fill(1, y * width + x0, y * width + x1);
    }
  }
  let maskedPixels = 0;
  for (let i = 0; i < mask.length; i++) {
    if (mask[i] !== 0) maskedPixels++;
  }
  if (maskedPixels === 0) return null;
  return { mask, maskedPixels };
}

/**
 * Compares two RGBA8888 buffers of dimensions `width x height`.
 *
 * - Counts and builds the heatmap in a single `nativeRgbaDiffCount` call: the
 *   C++ kernel when the native library is loaded, otherwise the engine's
 *   pure TypeScript fallback (identical output).
 * - Supports optional region masking (`ignoreTopPx`, `ignoreBottomPx`,
 *   `ignoreRects`, `ignoreTestIds`) and Structural Similarity (SSIM).
 * - Produces an RGBA `diffHeatmap` where differing pixels are highlighted in
 *   opaque `rgba(255, 45, 85, 255)` and matching pixels are rendered as
 *   grayscale at one third of their BT.601 luma for contrast.
 * - Default Peach publication bar: `diffPercent < 1.0`.
 */
export function compareRgbaBuffers(
  actual: Uint8Array,
  expected: Uint8Array,
  width: number,
  height: number,
  options: PixelDiffOptions = {}
): PixelDiffResult {
  if (!Number.isInteger(width) || width <= 0 || !Number.isInteger(height) || height <= 0) {
    throw new RangeError(
      `compareRgbaBuffers: width (${width}) and height (${height}) must be positive integers`
    );
  }

  const totalPixels = width * height;
  const expectedByteLength = totalPixels * 4;

  if (actual.length !== expectedByteLength) {
    throw new RangeError(
      `compareRgbaBuffers: actual buffer length (${actual.length}) does not match ${width}x${height}x4 (${expectedByteLength})`
    );
  }
  if (expected.length !== expectedByteLength) {
    throw new RangeError(
      `compareRgbaBuffers: expected buffer length (${expected.length}) does not match ${width}x${height}x4 (${expectedByteLength})`
    );
  }

  const threshold = options.threshold ?? 0;
  if (!Number.isFinite(threshold) || threshold < 0 || threshold > 255) {
    throw new RangeError(`compareRgbaBuffers: threshold (${threshold}) must be in [0, 255]`);
  }

  const maxDiffPercent = options.maxDiffPercent ?? 1.0;
  if (!Number.isFinite(maxDiffPercent) || maxDiffPercent < 0 || maxDiffPercent > 100) {
    throw new RangeError(
      `compareRgbaBuffers: maxDiffPercent (${maxDiffPercent}) must be in [0, 100]`
    );
  }

  const ignoreTopPx = options.ignoreTopPx ?? 0;
  const ignoreBottomPx = options.ignoreBottomPx ?? 0;
  if (!Number.isInteger(ignoreTopPx) || ignoreTopPx < 0) {
    throw new RangeError(`compareRgbaBuffers: ignoreTopPx (${ignoreTopPx}) must be >= 0`);
  }
  if (!Number.isInteger(ignoreBottomPx) || ignoreBottomPx < 0) {
    throw new RangeError(`compareRgbaBuffers: ignoreBottomPx (${ignoreBottomPx}) must be >= 0`);
  }

  const resolvedTestIdRects =
    options.ignoreTestIds && options.ignoreTestIds.length > 0
      ? resolveIgnoreTestIds(options.layoutRoot, options.ignoreTestIds, options.layoutScale ?? 1)
      : [];
  const allIgnoreRects = [...(options.ignoreRects ?? []), ...resolvedTestIdRects];
  const maskInfo = buildIgnoreMask(width, height, ignoreTopPx, ignoreBottomPx, allIgnoreRects);

  let effectiveActual = actual;
  let maskedPixels = 0;
  if (maskInfo) {
    maskedPixels = maskInfo.maskedPixels;
    effectiveActual = new Uint8Array(actual);
    const { mask } = maskInfo;
    for (let p = 0; p < totalPixels; p++) {
      if (mask[p] !== 0) {
        const o = p * 4;
        effectiveActual[o] = expected[o]!;
        effectiveActual[o + 1] = expected[o + 1]!;
        effectiveActual[o + 2] = expected[o + 2]!;
        effectiveActual[o + 3] = expected[o + 3]!;
      }
    }
  }

  const gradedPixels = totalPixels - maskedPixels;
  const diffHeatmap = new Uint8Array(expectedByteLength);
  const usedNative = isNativeLoaded();
  const diffPixels = nativeRgbaDiffCount(effectiveActual, expected, threshold, diffHeatmap);
  const diffPercent = gradedPixels > 0 ? (diffPixels / gradedPixels) * 100 : 0;
  const passed = diffPixels === 0 || diffPercent < maxDiffPercent;
  const ssim =
    options.computeSsim === false
      ? 1.0
      : computeRgbaSsim(actual, expected, width, height, maskInfo?.mask);

  return {
    width,
    height,
    diffPixels,
    totalPixels,
    gradedPixels,
    maskedPixels,
    diffPercent,
    ssim,
    maxDiffPercent,
    threshold,
    passed,
    usedNative,
    diffHeatmap,
  };
}
