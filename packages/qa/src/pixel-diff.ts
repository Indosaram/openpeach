/**
 * OpenPeach QA — Pixel-Diff Grading Harness
 *
 * Compares RGBA framebuffers against golden baselines using the native C++
 * `nativeRgbaDiffCount` kernel when available (with a deterministic pure-TS
 * fallback), enforces the Peach publication bar (< 1.0% differing pixels by
 * default), and synthesizes a magenta RGBA diff heatmap for visual triage.
 */

import * as core from '../../core/src/index';

export interface PixelDiffOptions {
  /** Per-channel absolute difference threshold (0..255). Defaults to 0. */
  threshold?: number;
  /** Maximum allowed percentage of differing pixels (exclusive). Defaults to 1.0 (< 1.0% Peach bar). */
  maxDiffPercent?: number;
}

export interface PixelDiffResult {
  width: number;
  height: number;
  diffPixels: number;
  totalPixels: number;
  diffPercent: number;
  maxDiffPercent: number;
  threshold: number;
  passed: boolean;
  usedNative: boolean;
  diffHeatmap: Uint8Array;
}

type NativeRgbaDiffCountFn = (...args: unknown[]) => unknown;

function resolveNativeDiffCount(): NativeRgbaDiffCountFn | null {
  const candidate = (core as Record<string, unknown>).nativeRgbaDiffCount;
  return typeof candidate === 'function' ? (candidate as NativeRgbaDiffCountFn) : null;
}

function tryNativeDiffCount(
  fn: NativeRgbaDiffCountFn,
  actual: Uint8Array,
  expected: Uint8Array,
  totalPixels: number,
  threshold: number
): number | null {
  try {
    // Matches packages/core/src/ffi.ts: nativeRgbaDiffCount(a, b, threshold, outHeatmap)
    const raw = fn(actual, expected, threshold, null);
    if (
      typeof raw === 'number' &&
      Number.isInteger(raw) &&
      raw >= 0 &&
      raw <= totalPixels
    ) {
      return raw;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Compares two RGBA8888 buffers of dimensions `width x height`.
 *
 * - Uses `nativeRgbaDiffCount` from `packages/core/src/index` when available,
 *   falling back transparently to a pure TypeScript implementation.
 * - Produces an RGBA `diffHeatmap` where differing pixels are highlighted in
 *   opaque magenta (`rgba(255, 0, 255, 255)`) and matching pixels are rendered
 *   as dimmed grayscale for high visual contrast.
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

  const nativeFn = resolveNativeDiffCount();
  const nativeCount = nativeFn
    ? tryNativeDiffCount(nativeFn, actual, expected, totalPixels, threshold)
    : null;
  const usedNative = nativeCount !== null;

  const diffHeatmap = new Uint8Array(expectedByteLength);
  let tsDiffPixels = 0;

  for (let i = 0; i < expectedByteLength; i += 4) {
    const ar = actual[i]!;
    const ag = actual[i + 1]!;
    const ab = actual[i + 2]!;
    const aa = actual[i + 3]!;

    const dr = Math.abs(ar - expected[i]!);
    const dg = Math.abs(ag - expected[i + 1]!);
    const db = Math.abs(ab - expected[i + 2]!);
    const da = Math.abs(aa - expected[i + 3]!);

    if (dr > threshold || dg > threshold || db > threshold || da > threshold) {
      tsDiffPixels += 1;
      // Highlight differing pixel in solid magenta (#FF00FF)
      diffHeatmap[i] = 255;
      diffHeatmap[i + 1] = 0;
      diffHeatmap[i + 2] = 255;
      diffHeatmap[i + 3] = 255;
    } else {
      // Dimmed grayscale context for matching pixels (R === G === B)
      const luma = Math.round((0.299 * ar + 0.587 * ag + 0.114 * ab) * 0.35);
      diffHeatmap[i] = luma;
      diffHeatmap[i + 1] = luma;
      diffHeatmap[i + 2] = luma;
      diffHeatmap[i + 3] = 255;
    }
  }

  const diffPixels = usedNative ? nativeCount : tsDiffPixels;
  const diffPercent = (diffPixels / totalPixels) * 100;
  const passed = diffPercent < maxDiffPercent;

  return {
    width,
    height,
    diffPixels,
    totalPixels,
    diffPercent,
    maxDiffPercent,
    threshold,
    passed,
    usedNative,
    diffHeatmap,
  };
}
