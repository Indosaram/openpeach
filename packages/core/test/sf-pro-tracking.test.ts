import { afterEach, describe, expect, test } from 'bun:test';
import { getTextMeasurer, installSkiaTextMeasurer, measureTextWithSkia, setTextMeasurer } from '../src/index.ts';
import { resolveAppleSystemTracking } from '../src/sf-pro-tracking.ts';

afterEach(() => {
  setTextMeasurer(null);
});

describe('SF Pro tracking', () => {
  test("follows Apple's published values at every size", () => {
    // Human Interface Guidelines > Typography > iOS, iPadOS, visionOS tracking values (SF Pro)
    for (const [size, points] of [
      [6, 0.24], [9, 0.17], [11, 0.06], [13, -0.08], [17, -0.43], [20, -0.45], [21, -0.36], [22, -0.26],
      [23, -0.1], [24, 0.07], [25, 0.15], [26, 0.22], [27, 0.29], [28, 0.38], [34, 0.4], [36, 0.37],
      [50, 0.34], [60, 0.26], [70, 0.14], [72, 0.14],
    ] as const) {
      expect(Math.abs(resolveAppleSystemTracking(size)! - points)).toBeLessThan(0.02);
    }
    for (const size of [12, 80, 96]) expect(resolveAppleSystemTracking(size)).toBeUndefined();
  });

  test('interpolates between the published sizes', () => {
    expect(resolveAppleSystemTracking(23.5)).toBeCloseTo(-0.015, 5);
    expect(resolveAppleSystemTracking(62)).toBeCloseTo(0.24, 5);
  });

  test('the painter and the layout measurer use them for a 24pt and a 72pt title', async () => {
    const restore = await installSkiaTextMeasurer();
    try {
      const layout = getTextMeasurer()!;
      const text = 'Offline maps for the weekend';
      // A letterSpacing equal to the default tracking stands for it, so the width must not change.
      for (const [fontSize, letterSpacing] of [[24, 0.07], [72, 0.14]] as const) {
        const painted = await measureTextWithSkia(text, { fontSize }, Infinity);
        const explicit = await measureTextWithSkia(text, { fontSize, letterSpacing }, Infinity);
        expect(explicit.width).toBeCloseTo(painted.width, 3);
        expect(layout(text, { fontSize, letterSpacing }, Infinity)!.width).toBeCloseTo(
          layout(text, { fontSize }, Infinity)!.width,
          3
        );
      }
    } finally {
      restore();
    }
  });
});
