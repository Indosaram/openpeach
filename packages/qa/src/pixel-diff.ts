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

export interface PixelDiffOptions {
  /** Per-channel absolute difference threshold (0..255). Defaults to 0. */
  threshold?: number;
  /**
   * Maximum allowed percentage of differing pixels (exclusive). Defaults to 1.0 (< 1.0% Peach bar).
   * A comparison with zero differing pixels always passes, so 0 means "pixel-identical".
   */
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

/**
 * Compares two RGBA8888 buffers of dimensions `width x height`.
 *
 * - Counts and builds the heatmap in a single `nativeRgbaDiffCount` call: the
 *   C++ kernel when the native library is loaded, otherwise the engine's
 *   pure TypeScript fallback (identical output).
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

  const diffHeatmap = new Uint8Array(expectedByteLength);
  const usedNative = isNativeLoaded();
  const diffPixels = nativeRgbaDiffCount(actual, expected, threshold, diffHeatmap);
  const diffPercent = (diffPixels / totalPixels) * 100;
  const passed = diffPixels === 0 || diffPercent < maxDiffPercent;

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
