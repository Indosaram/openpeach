import { afterEach, describe, expect, test } from 'bun:test';
import {
  computeLayout,
  createSkiaTextMeasurer,
  getSkiaFontProvider,
  measureText,
  measureTextWithSkia,
  setTextMeasurer,
} from '../src/index.ts';
import { getCanvasKit } from '../src/skia-renderer.ts';

const SAMPLES: Array<{ text: string; style: Record<string, unknown>; maxWidth: number }> = [
  { text: 'iiiiiiiiiiiiiiiiiiii', style: { fontSize: 17 }, maxWidth: Infinity },
  { text: 'WWWWWWWWWWWWWWWWWWWW', style: { fontSize: 17 }, maxWidth: Infinity },
  { text: 'Hello world, this is a wrapped sentence', style: { fontSize: 17 }, maxWidth: 150 },
  { text: 'Bold large title', style: { fontSize: 34, fontWeight: 'bold' }, maxWidth: Infinity },
  { text: 'Tracked caption text', style: { fontSize: 13, letterSpacing: 1.5 }, maxWidth: Infinity },
  {
    text: 'Line height applies to every wrapped line of this paragraph',
    style: { fontSize: 15, lineHeight: 24 },
    maxWidth: 180,
  },
];

afterEach(() => {
  setTextMeasurer(null);
});

describe('createSkiaTextMeasurer (CanvasKit-injected measurer for live layout)', () => {
  test('matches the Skia painter paragraph metrics (width, lines, height) for fonts/letterSpacing/lineHeight', async () => {
    const ck = await getCanvasKit();
    const measurer = createSkiaTextMeasurer(ck, getSkiaFontProvider(ck).fontProvider);
    for (const { text, style, maxWidth } of SAMPLES) {
      const painted = await measureTextWithSkia(text, style, maxWidth);
      const measured = measurer(text, style, maxWidth)!;
      expect(measured.width).toBe(painted.width);
      expect(measured.height).toBe(painted.height);
      expect(measured.lines).toEqual(painted.lines);
    }
  });

  test('computeLayout sizes Text to the Skia longest line and wraps on word boundaries like the painter', async () => {
    const ck = await getCanvasKit();
    setTextMeasurer(createSkiaTextMeasurer(ck, getSkiaFontProvider(ck).fontProvider));

    const text = 'Hello world, this is a wrapped sentence';
    const layout = computeLayout(
      {
        type: 'View',
        style: { width: 150, alignItems: 'flex-start' },
        children: [{ type: 'Text', testID: 't', text, style: { fontSize: 17 } }],
      },
      { x: 0, y: 0, width: 150, height: 400 }
    );
    const textNode = layout.children[0]!;
    const painted = await measureTextWithSkia(text, { fontSize: 17 }, 150);
    const longestLine = Math.max(...(painted.lineMetrics ?? []).map((lm) => lm.width));

    // Layout width is the painter's longest line ceiled up to whole points (never narrower).
    expect(textNode.modelRect.width).toBeGreaterThanOrEqual(longestLine);
    expect(textNode.modelRect.width - longestLine).toBeLessThan(1.5);
    expect(textNode.modelRect.height).toBe(painted.height);
    // Re-laying out the painter paragraph at the node's own width keeps the same line breaks.
    const repainted = await measureTextWithSkia(text, { fontSize: 17 }, textNode.modelRect.width);
    expect(repainted.lines).toEqual(painted.lines);
    expect(painted.lines).toEqual(['Hello world, this is a', 'wrapped sentence']);

    const narrow = measureText('iiiiiiiiiiiiiiiiiiii', { fontSize: 17 });
    const wide = measureText('WWWWWWWWWWWWWWWWWWWW', { fontSize: 17 });
    expect(wide.width).toBeGreaterThan(narrow.width * 3);
  });
});
