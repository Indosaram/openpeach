import { afterEach, describe, expect, test } from 'bun:test';
import type { CanvasKit } from 'canvaskit-wasm';
import {
  computeLayout,
  createSkiaTextMeasurer,
  DEFAULT_MEASURE_CACHE_MAX,
  getSkiaFontProvider,
  getTextMeasurer,
  installSkiaTextMeasurer,
  measureText,
  measureTextWithSkia,
  setTextMeasurer,
} from '../src/index.ts';
import { getCanvasKit } from '../src/skia-renderer.ts';
import { IOS_SYSTEM_FONT_VERTICAL_METRICS } from '../src/ios-system-font.ts';
import { resolveDevicePreset } from '../src/device-presets.ts';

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
    const restore = await installSkiaTextMeasurer();
    try {
      const installed = getTextMeasurer()!;
      for (const { text, style, maxWidth } of SAMPLES) {
        const painted = await measureTextWithSkia(text, style, maxWidth);
        const measured = installed(text, style, maxWidth)!;
        expect(measured.width).toBe(painted.width);
        expect(measured.height).toBe(painted.height);
        expect(measured.lines).toEqual(painted.lines);
      }
    } finally {
      restore();
    }
    // Also verify browser-safe CanvasKit-only createSkiaTextMeasurer produces consistent metrics
    const ck = await getCanvasKit();
    const browserMeasurer = createSkiaTextMeasurer(ck, getSkiaFontProvider(ck).fontProvider);
    for (const { text, style, maxWidth } of SAMPLES) {
      const measured = browserMeasurer(text, style, maxWidth)!;
      expect(measured.width).toBeGreaterThan(0);
      expect(measured.height).toBeGreaterThan(0);
      expect(measured.lines.length).toBeGreaterThan(0);
    }
  });

  test('with CoreText off, the box measured on a Mac holds the text the browser draws in it', async () => {
    const saved = process.env.OPENPEACH_DISABLE_CORETEXT;
    process.env.OPENPEACH_DISABLE_CORETEXT = '1';
    const restore = await installSkiaTextMeasurer();
    try {
      const ck = await getCanvasKit();
      const browser = createSkiaTextMeasurer(ck, getSkiaFontProvider(ck).fontProvider);
      for (const text of ['Save changes', 'System', 'Usage']) {
        const box = getTextMeasurer()!(text, { fontSize: 15 }, Infinity)!;
        expect(browser(text, { fontSize: 15 }, box.width)!.lines).toEqual([text]);
      }
    } finally {
      restore();
      if (saved === undefined) delete process.env.OPENPEACH_DISABLE_CORETEXT;
      else process.env.OPENPEACH_DISABLE_CORETEXT = saved;
    }
  });

  test('computeLayout sizes Text to the Skia longest line and wraps on word boundaries like the painter', async () => {
    const restore = await installSkiaTextMeasurer();
    try {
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

      // Layout width matches the painter's measured width on the centipoint layout grid.
      expect(textNode.modelRect.width).toBe(Math.round(painted.width * 100) / 100);
      expect(textNode.modelRect.height).toBe(Math.round(painted.height * 100) / 100);
      // Re-laying out at the node's own width preserves line count and height.
      const repainted = await measureTextWithSkia(text, { fontSize: 17 }, textNode.modelRect.width);
      expect(repainted.height).toBe(painted.height);
      expect(repainted.lineMetrics!.length).toBe(painted.lineMetrics!.length);

      const narrow = measureText('iiiiiiiiiiiiiiiiiiii', { fontSize: 17 });
      const wide = measureText('WWWWWWWWWWWWWWWWWWWW', { fontSize: 17 });
      expect(wide.width).toBeGreaterThan(narrow.width * 3);
    } finally {
      restore();
    }
  });

  test('a one-line label laid out at its own fractional width keeps every letter', async () => {
    const ck = await getCanvasKit();
    const measurer = createSkiaTextMeasurer(ck, getSkiaFontProvider(ck).fontProvider);
    for (const text of ['System', 'Usage', 'Today', 'Voice', 'Type']) {
      for (const fontSize of [12, 13, 14, 15, 17]) {
        const style = { fontSize, maxLines: 1, ellipsis: '\u2026' };
        const natural = measurer(text, style, Infinity)!;
        const fitted = measurer(text, style, natural.width)!;
        expect(fitted.lineMetrics![0]!.width).toBeCloseTo(natural.lineMetrics![0]!.width, 3);
      }
    }
  });

  test('text without lineHeight is as tall as its UIFont.lineHeight lines ceiled to the pixel grid (RCTCeilPixelValue)', async () => {
    const { scale } = resolveDevicePreset('iphone-17-pro');
    const { ascender, descender, unitsPerEm } = IOS_SYSTEM_FONT_VERTICAL_METRICS;
    const ck = await getCanvasKit();
    const measurer = createSkiaTextMeasurer(ck, getSkiaFontProvider(ck).fontProvider);
    const cases = [
      { text: 'DOLLAR', fontSize: 15, maxWidth: Infinity, lines: 1 },
      { text: 'DOLLAR', fontSize: 17, maxWidth: Infinity, lines: 1 },
      { text: 'Result', fontSize: 30, maxWidth: Infinity, lines: 1 },
      { text: 'Hello world, this is a wrapped sentence', fontSize: 17, maxWidth: 150, lines: 2 },
    ];
    for (const { text, fontSize, maxWidth, lines } of cases) {
      const expected = Math.ceil((lines * fontSize * (ascender + descender) * scale) / unitsPerEm) / scale;
      const measured = measurer(text, { fontSize }, maxWidth)!;
      expect(measured.lines.length).toBe(lines);
      expect(measured.height).toBe(expected);
      const painted = await measureTextWithSkia(text, { fontSize }, maxWidth);
      const expectedPainted =
        Math.ceil(((painted.lineMetrics?.length ?? painted.lines.length) * fontSize * (ascender + descender) * scale) / unitsPerEm) /
        scale;
      expect(painted.height).toBe(expectedPainted);
    }
  });

  test('single-line text with fractional intrinsic width does not wrap when re-laid out at its own measured width', async () => {
    const restore = await installSkiaTextMeasurer();
    try {
      const samples = [
        { text: 'Verify token', style: { fontSize: 12, fontWeight: '500' } },
        { text: 'Build version: 2.14.3.90412', style: { fontSize: 12 } },
        { text: 'Configure workspace', style: { fontSize: 14, fontWeight: '600' } },
      ];
      for (const { text, style } of samples) {
        const unconstrained = await measureTextWithSkia(text, style, Infinity);
        expect(unconstrained.lines.length).toBe(1);
        const repainted = await measureTextWithSkia(text, style, unconstrained.width);
        expect(repainted.lines.length).toBe(1);
        expect(repainted.height).toBe(unconstrained.height);
      }
    } finally {
      restore();
    }
  });

  test('empty text measures real single-line font height and honors installSkiaTextMeasurer({ scale }) pixel density', async () => {
    const scale = 2.8125;
    const restore = await installSkiaTextMeasurer({ scale });
    try {
      const installed = getTextMeasurer()!;
      const empty = installed('', { fontSize: 16 }, 300)!;
      const space = installed(' ', { fontSize: 16 }, 300)!;
      expect(empty.width).toBe(0);
      expect(empty.height).toBe(space.height);
      expect(Math.abs(empty.height * scale - Math.round(empty.height * scale))).toBeLessThan(1e-6);

      const explicit = installed('Hello', { fontSize: 14, lineHeight: 20 }, 300)!;
      expect(explicit.height).toBe(Math.ceil(20 * scale) / scale);
    } finally {
      restore();
    }
  });

  test('lineBreakStrategy "standard" prevents single-word orphans without adding lines while preserving default greedy wrap', async () => {
    const ck = await getCanvasKit();
    const measurer = createSkiaTextMeasurer(ck, getSkiaFontProvider(ck).fontProvider);
    // Find a width where greedy wrapping leaves a single orphan word ("today") on line 2,
    // while pulling "device" down onto line 2 still fits in 2 lines.
    const text = 'Tap to connect your device today';
    const full = measurer(text, { fontSize: 17 }, Infinity)!;
    const prefix = measurer('Tap to connect your device', { fontSize: 17 }, Infinity)!;
    const testWidth = Math.ceil(prefix.width) + 2;
    expect(testWidth).toBeLessThan(full.width);

    const greedy = measurer(text, { fontSize: 17 }, testWidth)!;
    expect(greedy.lines).toEqual(['Tap to connect your device', 'today']);

    const standard = measurer(text, { fontSize: 17, lineBreakStrategy: 'standard' }, testWidth)!;
    expect(standard.lines.length).toBe(2);
    expect(standard.lines[1]!.replace(/\u00A0/g, ' ')).toBe('device today');
    expect(standard.lines[0]).toBe('Tap to connect your');

    // Painter measureTextWithSkia matches the live measurer identically
    const painted = await measureTextWithSkia(text, { fontSize: 17, lineBreakStrategy: 'standard' }, testWidth);
    expect(painted.lines).toEqual(standard.lines);

    // When pulling the penultimate word would force a 3rd line, fall back cleanly to 2 lines
    const narrowTwoWords = 'Supercalifragilistic expialidocious';
    const w1 = measurer('Supercalifragilistic', { fontSize: 17 }, Infinity)!.width;
    const fallback = measurer(
      narrowTwoWords,
      { fontSize: 17, lineBreakStrategy: 'standard' },
      Math.ceil(w1) + 2
    )!;
    expect(fallback.lines.length).toBe(2);
  });

  function createCountingCanvasKit(ck: CanvasKit): { ck: CanvasKit; getBuilds: () => number; resetBuilds: () => void } {
    let builds = 0;
    const pbProxy = new Proxy(ck.ParagraphBuilder, {
      get(target, prop, receiver) {
        if (prop === 'MakeFromFontProvider') {
          return (...args: Parameters<typeof target.MakeFromFontProvider>) => {
            builds++;
            return target.MakeFromFontProvider(...args);
          };
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    const ckProxy = new Proxy(ck, {
      get(target, prop, receiver) {
        if (prop === 'ParagraphBuilder') return pbProxy;
        return Reflect.get(target, prop, receiver);
      },
    });
    return {
      ck: ckProxy,
      getBuilds: () => builds,
      resetBuilds: () => {
        builds = 0;
      },
    };
  }

  test('O(1) LRU eviction keeps hot entries alive at capacity and evicts only the oldest entry', async () => {
    const rawCk = await getCanvasKit();
    const provider = getSkiaFontProvider(rawCk).fontProvider;
    const { ck, getBuilds, resetBuilds } = createCountingCanvasKit(rawCk);
    const measurer = createSkiaTextMeasurer(ck, provider, { maxEntries: 3 });
    const style = { fontSize: 16 };

    // Fill cache to capacity: [A, B, C]
    const a1 = measurer('Alpha', style, Infinity)!;
    const b1 = measurer('Beta', style, Infinity)!;
    const c1 = measurer('Gamma', style, Infinity)!;
    expect(getBuilds()).toBe(3);

    // Touch A to promote it to MRU: [B, C, A]
    resetBuilds();
    const a2 = measurer('Alpha', style, Infinity)!;
    expect(a2).toBe(a1);
    expect(getBuilds()).toBe(0);

    // Insert D -> should evict B (oldest), keeping C and A: [C, A, D]
    measurer('Delta', style, Infinity);
    expect(getBuilds()).toBe(1);

    // A and C must still be cached hits (0 builds); B must miss (1 build)
    resetBuilds();
    expect(measurer('Alpha', style, Infinity)).toBe(a1);
    expect(measurer('Gamma', style, Infinity)).toBe(c1);
    expect(getBuilds()).toBe(0);

    const b2 = measurer('Beta', style, Infinity)!;
    expect(getBuilds()).toBe(1);
    expect(b2).toEqual(b1);
  });

  test('caches empty-string fallback measurements by style and freezes returned TextMetrics', async () => {
    const rawCk = await getCanvasKit();
    const provider = getSkiaFontProvider(rawCk).fontProvider;
    const { ck, getBuilds, resetBuilds } = createCountingCanvasKit(rawCk);
    const measurer = createSkiaTextMeasurer(ck, provider);
    const uncached = createSkiaTextMeasurer(rawCk, provider, { maxEntries: 0 });

    // Empty string, null, undefined across different maxWidths share the same style entry
    const e1 = measurer('', { fontSize: 16 }, 100)!;
    expect(getBuilds()).toBe(1);
    expect(measurer('', { fontSize: 16 }, 300)).toBe(e1);
    expect(measurer(null, { fontSize: 16 }, 200)).toBe(e1);
    expect(measurer(undefined, { fontSize: 16 }, Infinity)).toBe(e1);
    expect(getBuilds()).toBe(1);
    expect(e1).toEqual(uncached('', { fontSize: 16 }, 100)!);

    // Different fontSize or explicit lineHeight gets its own accurate entry
    resetBuilds();
    const e24 = measurer('', { fontSize: 24 }, 200)!;
    expect(getBuilds()).toBe(1);
    expect(e24.height).toBeGreaterThan(e1.height);
    expect(measurer('', { fontSize: 24 }, 400)).toBe(e24);
    expect(getBuilds()).toBe(1);

    resetBuilds();
    const explicit = measurer('', { fontSize: 16, lineHeight: 28 }, 200)!;
    expect(getBuilds()).toBe(0);
    expect(explicit.height).toBe(28);
    expect(measurer('', { fontSize: 16, lineHeight: 28 }, 400)).toBe(explicit);

    // Returned metrics (empty and non-empty) are frozen to prevent cache corruption
    const nonEmpty = measurer('Immutable sample', { fontSize: 16 }, 200)!;
    expect(Object.isFrozen(e1)).toBe(true);
    expect(Object.isFrozen(e1.lines)).toBe(true);
    expect(Object.isFrozen(e1.lineMetrics)).toBe(true);
    expect(Object.isFrozen(nonEmpty)).toBe(true);
    expect(Object.isFrozen(nonEmpty.lines)).toBe(true);
    expect(Object.isFrozen(nonEmpty.lineMetrics)).toBe(true);
    expect(Object.isFrozen(nonEmpty.lineMetrics![0])).toBe(true);
  });

  test('exact metric parity across normal, wrapped, CJK/emoji, empty string, and varied styles/widths', async () => {
    const rawCk = await getCanvasKit();
    const provider = getSkiaFontProvider(rawCk).fontProvider;
    const cachedMeasurer = createSkiaTextMeasurer(rawCk, provider);
    const uncachedMeasurer = createSkiaTextMeasurer(rawCk, provider, { maxEntries: 0 });

    const cases: Array<{ text: string; style: Record<string, unknown>; maxWidth: number }> = [
      { text: '', style: { fontSize: 15 }, maxWidth: 200 },
      { text: '', style: { fontSize: 20, lineHeight: 26 }, maxWidth: 120 },
      { text: 'Normal single line label', style: { fontSize: 17, fontWeight: '600' }, maxWidth: Infinity },
      { text: 'Wrapped paragraph with multiple words to force line breaks cleanly', style: { fontSize: 15, lineHeight: 22 }, maxWidth: 140 },
      { text: '안녕하세요 서울 오픈피치 텍스트 측정 테스트', style: { fontSize: 16 }, maxWidth: 120 },
      { text: '日本語のテキスト計測と改行テスト', style: { fontSize: 16, letterSpacing: 0.5 }, maxWidth: 130 },
      { text: '🚀 Rocket launch 🎉 with emoji & Latin mix', style: { fontSize: 17 }, maxWidth: 160 },
      { text: 'Ellipsis truncation test for a very long label', style: { fontSize: 14, maxLines: 1, ellipsis: '…' }, maxWidth: 90 },
      { text: 'Tabular 123,456.78', style: { fontSize: 16, fontTraits: 2, textAlign: 'right' }, maxWidth: 200 },
    ];

    // Measure twice to verify both cold miss and warm hit match uncached output identically
    for (const c of cases) {
      const expected = uncachedMeasurer(c.text, c.style, c.maxWidth)!;
      const cold = cachedMeasurer(c.text, c.style, c.maxWidth)!;
      const warm = cachedMeasurer(c.text, c.style, c.maxWidth)!;
      expect(cold).toEqual(expected);
      expect(warm).toBe(cold);
    }
  });

  test(
    'stress test: 2,500 unique strings across repeated frames have 100% hit rate past old 2,048 cliff',
    async () => {
      const rawCk = await getCanvasKit();
      const provider = getSkiaFontProvider(rawCk).fontProvider;
      const { ck, getBuilds, resetBuilds } = createCountingCanvasKit(rawCk);
      expect(DEFAULT_MEASURE_CACHE_MAX).toBe(16_384);
      const measurer = createSkiaTextMeasurer(ck, provider);
      const style = { fontSize: 15 };
      const strings = Array.from({ length: 2500 }, (_, i) => `Row item #${i} ($${(i * 1.37).toFixed(2)})`);

      // Frame 1: cold populate (at least 1 ParagraphBuilder per unique string)
      for (const s of strings) {
        measurer(s, style, 220);
      }
      expect(getBuilds()).toBeGreaterThanOrEqual(2500);

      // Frames 2 & 3: zero Skia rebuilds (no 2,048 cache-clear cliff)
      resetBuilds();
      for (let frame = 0; frame < 2; frame++) {
        for (const s of strings) {
          measurer(s, style, 220);
        }
      }
      expect(getBuilds()).toBe(0);
    },
    20_000
  );

  test('streaming window with bounded capacity preserves hot working set without cache-wipe thrashing', async () => {
    const rawCk = await getCanvasKit();
    const provider = getSkiaFontProvider(rawCk).fontProvider;
    const { ck, getBuilds, resetBuilds } = createCountingCanvasKit(rawCk);
    const measurer = createSkiaTextMeasurer(ck, provider, { maxEntries: 256 });
    const style = { fontSize: 14 };

    const hot = Array.from({ length: 120 }, (_, i) => `Hot header ${i}`);
    const cold = Array.from({ length: 600 }, (_, i) => `Cold row ${i}`);

    // Prime hot set
    for (const s of hot) measurer(s, style, 200);
    expect(getBuilds()).toBe(120);

    // Stream cold items in small batches interleaved with hot-set touches (simulating scrolling)
    resetBuilds();
    for (let b = 0; b < 6; b++) {
      // Touch 100 cold items (120 hot + 100 cold = 220 < 256 capacity)
      for (let i = b * 100; i < (b + 1) * 100; i++) {
        measurer(cold[i]!, style, 200);
      }
      // Re-measure hot set — every hot item should still be cached!
      const buildsBeforeHot = getBuilds();
      for (const s of hot) {
        measurer(s, style, 200);
      }
      expect(getBuilds()).toBe(buildsBeforeHot);
    }
    // Only the 600 cold items caused builds; 0 rebuilds of hot items across all 6 frames
    expect(getBuilds()).toBe(600);
  });
});
