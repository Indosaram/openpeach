import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import {
  computeLayout,
  decodePngToRgba,
  encodeRgbaToPng,
  getCanvasKit,
  getTextMeasurer,
  installSkiaTextMeasurer,
  measureText,
  measureTextWithSkia,
  renderSceneWithSkia,
  type SceneNodeInput,
} from '../src/index.ts';
import { resolveDevicePreset } from '../src/device-presets.ts';
import { continuousRoundedRectCommands, swiftUIContinuousRoundedRectCommands } from '../src/skia-renderer.ts';

function buildSampleScene(withGlass: boolean): SceneNodeInput {
  return {
    type: 'View',
    testID: 'root',
    style: {
      width: 402,
      height: 874,
      padding: 20,
      paddingTop: 64,
      gap: 16,
      linearGradient: {
        colors: ['#DCE7F9', '#ECE6F8', '#F6E7E1'],
        stops: [0, 0.5, 1],
        start: [0, 0],
        end: [1, 1],
      },
    },
    children: [
      // High-contrast striped banner behind the glass card so backdrop blur is unmistakable
      {
        type: 'View',
        testID: 'backdrop-stripes',
        style: {
          width: 362,
          height: 120,
          borderRadius: 20,
          overflow: 'hidden',
          flexDirection: 'row',
        },
        children: [
          { type: 'View', style: { flex: 1, height: 120, backgroundColor: '#0A84FF' } },
          { type: 'View', style: { flex: 1, height: 120, backgroundColor: '#FF2D55' } },
          { type: 'View', style: { flex: 1, height: 120, backgroundColor: '#30D158' } },
          { type: 'View', style: { flex: 1, height: 120, backgroundColor: '#FF9F0A' } },
        ],
      },
      // Glass / non-glass overlay card shifted up over the striped banner via translateY
      {
        type: 'View',
        testID: 'glass-card',
        glassEffect: withGlass
          ? {
              material: 'regular',
              blurRadius: 24,
              tintColor: 'rgba(255, 255, 255, 0.28)',
              refraction: 1.2,
            }
          : undefined,
        style: {
          width: 362,
          height: 160,
          padding: 20,
          gap: 10,
          borderRadius: 24,
          backgroundColor: withGlass ? 'rgba(255, 255, 255, 0.28)' : 'rgba(255, 255, 255, 0.28)',
          borderColor: 'rgba(255, 255, 255, 0.75)',
          borderWidth: 1,
          shadowColor: 'rgba(15, 23, 42, 0.22)',
          shadowRadius: 16,
          shadowOffsetY: 8,
          translateY: -88,
        },
        children: [
          {
            type: 'View',
            style: { flexDirection: 'row', gap: 10, height: 28 },
            children: [
              {
                type: 'View',
                testID: 'sf-symbol-star',
                svgPath: 'M12 2 L14.9 8.6 L22 9.3 L16.6 14 L18.2 21 L12 17.3 L5.8 21 L7.4 14 L2 9.3 L9.1 8.6 Z',
                style: { width: 24, height: 24, color: '#0A84FF' },
              },
              {
                type: 'Text',
                testID: 'card-title',
                text: 'OpenPeach Skia Engine',
                style: {
                  fontFamily: 'SF Pro',
                  fontSize: 20,
                  fontWeight: '700',
                  color: '#111827',
                },
              },
            ],
          },
          {
            type: 'Text',
            testID: 'card-subtitle',
            text: 'Real CanvasKit WASM rasterization with San Francisco font shaping and Liquid Glass backdrop blur.',
            style: {
              fontFamily: 'SF Pro',
              fontSize: 14,
              fontWeight: '400',
              lineHeight: 20,
              color: '#1F2937',
              width: 322,
            },
          },
        ],
      },
      // Rounded gradient action button with shadow
      {
        type: 'Button',
        testID: 'cta-button',
        style: {
          width: 362,
          height: 54,
          borderRadius: 16,
          paddingHorizontal: 18,
          paddingVertical: 15,
          linearGradient: {
            colors: ['#0A84FF', '#5E5CE6'],
            start: [0, 0],
            end: [1, 0],
          },
          shadowColor: 'rgba(10, 132, 255, 0.35)',
          shadowRadius: 12,
          shadowOffsetY: 6,
          translateY: -64,
        },
        children: [
          {
            type: 'Text',
            text: 'Inspect @3x Framebuffer',
            style: {
              fontFamily: 'SF Pro',
              fontSize: 16,
              fontWeight: '600',
              color: '#FFFFFF',
              textAlign: 'center',
              width: 326,
            },
          },
        ],
      },
    ],
  };
}

describe('OpenPeach Real Skia / CanvasKit Rendering Engine (M1)', () => {
  test('measureTextWithSkia uses real SF Pro shaping ("i" vs "W" widths + multi-line wrapping) and installs into scene.ts', async () => {
    const narrow = await measureTextWithSkia('i', { fontFamily: 'SF Pro', fontSize: 20 });
    const wide = await measureTextWithSkia('W', { fontFamily: 'SF Pro', fontSize: 20 });

    expect(narrow.width).toBeGreaterThan(0);
    expect(wide.width).toBeGreaterThan(narrow.width * 2);
    expect(narrow.lines).toEqual(['i']);
    expect(wide.lines).toEqual(['W']);
    expect(narrow.lineMetrics.length).toBe(1);

    const paragraph =
      'San Francisco proportional font shaping wraps long paragraphs accurately across multiple lines in Skia.';
    const wrapped = await measureTextWithSkia(
      paragraph,
      { fontFamily: 'SF Pro', fontSize: 16, lineHeight: 22 },
      180
    );
    expect(wrapped.lines.length).toBeGreaterThanOrEqual(3);
    expect(wrapped.lineMetrics.length).toBe(wrapped.lines.length);
    expect(wrapped.width).toBeLessThanOrEqual(181);
    expect(wrapped.height).toBeGreaterThanOrEqual(wrapped.lines.length * 20);

    // Install into scene.ts and verify measureText + computeLayout use Skia metrics
    expect(getTextMeasurer()).toBeNull();
    const uninstall = await installSkiaTextMeasurer();
    try {
      expect(getTextMeasurer()).not.toBeNull();
      const mI = measureText('iiiiii', { fontFamily: 'SF Pro', fontSize: 20 });
      const mW = measureText('WWWWWW', { fontFamily: 'SF Pro', fontSize: 20 });
      expect(mW.width).toBeGreaterThan(mI.width * 2);

      const layoutI = computeLayout(
        { type: 'Text', text: 'iiiiii', style: { fontSize: 20 } },
        { x: 0, y: 0, width: 300, height: 100 }
      );
      const layoutW = computeLayout(
        { type: 'Text', text: 'WWWWWW', style: { fontSize: 20 } },
        { x: 0, y: 0, width: 300, height: 100 }
      );
      expect(layoutW.modelRect.width).toBeGreaterThan(layoutI.modelRect.width * 2);
    } finally {
      uninstall();
      expect(getTextMeasurer()).toBeNull();
    }
  });

  test('renderSceneWithSkia renders 402x874 @3x (1206x2622) with valid PNG, exact RGBA size, and distinct Liquid Glass blur', async () => {
    const layoutGlass = computeLayout(buildSampleScene(true), { x: 0, y: 0, width: 402, height: 874 });
    const layoutPlain = computeLayout(buildSampleScene(false), { x: 0, y: 0, width: 402, height: 874 });

    const resGlass = await renderSceneWithSkia(layoutGlass, { width: 402, height: 874, scale: 3 });
    const resPlain = await renderSceneWithSkia(layoutPlain, { width: 402, height: 874, scale: 3 });

    expect(resGlass.backend).toBe('Skia-CanvasKit-Wasm');
    expect(resGlass.fontLoaded).toBe(true);
    expect(resGlass.width).toBe(1206);
    expect(resGlass.height).toBe(2622);
    expect(resGlass.scale).toBe(3);
    expect(resGlass.rgba.byteLength).toBe(1206 * 2622 * 4);

    // PNG magic header: 89 50 4E 47 0D 0A 1A 0A
    expect(resGlass.png[0]).toBe(0x89);
    expect(resGlass.png[1]).toBe(0x50);
    expect(resGlass.png[2]).toBe(0x4e);
    expect(resGlass.png[3]).toBe(0x47);
    expect(resGlass.png.byteLength).toBeGreaterThan(5000);

    // Verify non-uniform pixel content
    const firstR = resGlass.rgba[0];
    const firstG = resGlass.rgba[1];
    const firstB = resGlass.rgba[2];
    let distinctPixels = 0;
    for (let i = 0; i < resGlass.rgba.byteLength; i += 400) {
      if (
        resGlass.rgba[i] !== firstR ||
        resGlass.rgba[i + 1] !== firstG ||
        resGlass.rgba[i + 2] !== firstB
      ) {
        distinctPixels++;
      }
    }
    expect(distinctPixels).toBeGreaterThan(100);

    // Verify Liquid Glass blur produces visually distinct pixels over the striped backdrop
    let differingPixels = 0;
    for (let i = 0; i < resGlass.rgba.byteLength; i += 4) {
      const dr = Math.abs(resGlass.rgba[i]! - resPlain.rgba[i]!);
      const dg = Math.abs(resGlass.rgba[i + 1]! - resPlain.rgba[i + 1]!);
      const db = Math.abs(resGlass.rgba[i + 2]! - resPlain.rgba[i + 2]!);
      if (dr > 8 || dg > 8 || db > 8) {
        differingPixels++;
      }
    }
    expect(differingPixels).toBeGreaterThan(5000);
  });

  test('a border-only layer casts its ring shadow, not a filled-disc shadow over its empty interior', async () => {
    const size = 120;
    const ringWidth = 4;
    const scene = computeLayout(
      {
        type: 'View',
        style: { width: size, height: size, backgroundColor: '#FFFFFF', alignItems: 'center', justifyContent: 'center' },
        children: [
          {
            type: 'View',
            testID: 'ring',
            style: {
              width: 100,
              height: 100,
              borderRadius: 50,
              cornerCurve: 'circular',
              borderColor: '#FFFFFF',
              borderWidth: ringWidth,
              shadowColor: 'rgba(0, 0, 0, 0.5)',
              shadowRadius: 6,
              shadowOffsetX: 0,
              shadowOffsetY: 0,
            },
          },
        ],
      },
      { x: 0, y: 0, width: size, height: size }
    );
    const res = await renderSceneWithSkia(scene, { width: size, height: size, scale: 1, backgroundColor: '#FFFFFF' });
    const at = (x: number, y: number) => res.rgba[(y * size + x) * 4]!;
    // Centre is 46px from the ring's inner edge: far beyond the blur, so untouched
    expect(at(size / 2, size / 2)).toBe(255);
    // Just inside the ring the ring's shadow falls inward
    expect(at(size / 2, 10 + ringWidth + 2)).toBeLessThan(255);
  });

  test('side-specific borders paint only their own edge (React Navigation hairline tab bar top border)', async () => {
    const { scale } = resolveDevicePreset('iphone-17-pro');
    const hairline = 1 / scale; // StyleSheet.hairlineWidth: one device pixel
    const w = 40;
    const h = 20;
    const scene = computeLayout(
      {
        type: 'View',
        style: { width: w, height: h * 2, backgroundColor: '#FFFFFF' },
        children: [
          {
            type: 'View',
            testID: 'tab-bar',
            style: { width: w, height: h, borderTopWidth: hairline, borderColor: 'rgb(216, 216, 216)' },
          },
          {
            type: 'View',
            testID: 'left-edge',
            style: { width: w, height: h, borderLeftWidth: 2, borderLeftColor: '#FF0000' },
          },
        ],
      },
      { x: 0, y: 0, width: w, height: h * 2 }
    );
    const res = await renderSceneWithSkia(scene, { width: w, height: h * 2, scale, backgroundColor: '#FFFFFF' });
    const pw = w * scale;
    const px = (x: number, y: number) => Array.from(res.rgba.subarray((y * pw + x) * 4, (y * pw + x) * 4 + 3));
    // Top hairline: exactly the first device row of the tab bar, across its full width
    for (const x of [0, pw / 2, pw - 1]) expect(px(x, 0)).toEqual([216, 216, 216]);
    expect(px(pw / 2, 1)).toEqual([255, 255, 255]);
    // No other edge of the tab bar is painted
    expect(px(0, h * scale - 1)).toEqual([255, 255, 255]);
    expect(px(pw - 1, (h * scale) / 2)).toEqual([255, 255, 255]);
    // borderLeftColor paints a 2pt band on the left edge only
    const midY = h * scale + (h * scale) / 2;
    expect(px(0, midY)).toEqual([255, 0, 0]);
    expect(px(2 * scale - 1, midY)).toEqual([255, 0, 0]);
    expect(px(2 * scale, midY)).toEqual([255, 255, 255]);
    expect(px(pw - 1, midY)).toEqual([255, 255, 255]);
  });

  test('encodeRgbaToPng and decodePngToRgba round-trip accurately', async () => {
    const w = 16;
    const h = 12;
    const rgba = new Uint8Array(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const idx = (y * w + x) * 4;
        rgba[idx] = (x * 16) & 255;
        rgba[idx + 1] = (y * 20) & 255;
        rgba[idx + 2] = ((x + y) * 9) & 255;
        rgba[idx + 3] = 255;
      }
    }

    const png = await encodeRgbaToPng(rgba, w, h);
    expect(png[0]).toBe(0x89);
    expect(png[1]).toBe(0x50);
    expect(png[2]).toBe(0x4e);
    expect(png[3]).toBe(0x47);

    const decoded = await decodePngToRgba(png);
    expect(decoded.width).toBe(w);
    expect(decoded.height).toBe(h);
    expect(decoded.rgba.byteLength).toBe(rgba.byteLength);
    expect(Buffer.compare(Buffer.from(decoded.rgba), Buffer.from(rgba))).toBe(0);
  });
});

interface ContinuousCornerFixture {
  cases: Array<{ w: number; h: number; r: number; elements: Array<[string, ...number[]]> }>;
}

const continuousCornerFixture: ContinuousCornerFixture = JSON.parse(
  readFileSync(new URL('./fixtures/ios-continuous-corners.json', import.meta.url), 'utf8')
);

/**
 * CA's dump repeats each corner's first cubic end point as a zero-length line and closes with a line
 * back to the start instead of `Z`; drop both so the remaining elements line up one to one.
 */
function dumpedCommands(elements: Array<[string, ...number[]]>): Array<[string, ...number[]]> {
  const out: Array<[string, ...number[]]> = [];
  let pen: [number, number] = [0, 0];
  for (const [verb, ...pts] of elements) {
    if (verb === 'L' && pts[0] === pen[0] && pts[1] === pen[1]) continue;
    out.push([verb, ...pts]);
    pen = [pts[pts.length - 2]!, pts[pts.length - 1]!];
  }
  return out.slice(0, -1);
}

function findDumpedCase(w: number, h: number, r: number) {
  const found = continuousCornerFixture.cases.find(
    (c) => Math.abs(c.w - w) < 1e-9 && Math.abs(c.h - h) < 1e-9 && Math.abs(c.r - r) < 1e-9
  );
  if (!found) throw new Error(`no dumped case ${w}x${h} r${r}`);
  return found;
}

function expectCommandsToMatchDump(
  actual: ReturnType<typeof continuousRoundedRectCommands>,
  elements: Array<[string, ...number[]]>
) {
  const expected = dumpedCommands(elements);
  const generated = actual.filter((cmd) => cmd[0] !== 'Z');
  expect(generated.map((cmd): string => cmd[0])).toEqual(expected.map((cmd) => cmd[0]));
  generated.forEach((cmd, i) => {
    const want = expected[i]!.slice(1) as number[];
    const got = cmd.slice(1) as number[];
    want.forEach((v, j) => expect(Math.abs(got[j]! - v)).toBeLessThan(1e-9));
  });
}

describe('continuous corners match iOS 27.2 Core Animation', () => {
  test('path control points equal the dumped CA paths at r / min(w, h) 0.1 to 0.5', () => {
    const cases: Array<[number, number, number]> = [
      [200, 100, 10],
      [200, 100, 25],
      [200, 100, 40],
      [200, 100, 45],
      [100, 100, 50],
      [125 + 1 / 3, 36 + 2 / 3, 18 + 1 / 3],
    ];
    for (const [w, h, r] of cases) {
      const dumped = findDumpedCase(w, h, r);
      expectCommandsToMatchDump(continuousRoundedRectCommands(0, 0, dumped.w, dumped.h, dumped.r), dumped.elements);
    }
  });

  test('a radius above half the short side clamps to min(w, h) / 2 (ratio 0.6 draws the 0.5 path)', () => {
    const half = findDumpedCase(200, 100, 50);
    expectCommandsToMatchDump(continuousRoundedRectCommands(0, 0, 200, 100, 60), half.elements);
    const shifted = continuousRoundedRectCommands(10, 20, 200, 100, 50);
    expect(shifted[0]).toEqual(['M', 10 + 1.528665 * 50, 20]);
  });

  test('a continuous pill renders the overlapping CA corners, while circular stays a capsule', async () => {
    const w = 200;
    const h = 100;
    const render = (cornerCurve: 'continuous' | 'circular') =>
      renderSceneWithSkia(
        computeLayout(
          {
            type: 'View',
            style: { width: w, height: h, backgroundColor: '#FFFFFF' },
            children: [
              { type: 'View', style: { width: w, height: h, borderRadius: h / 2, cornerCurve, backgroundColor: '#000000' } },
            ],
          },
          { x: 0, y: 0, width: w, height: h }
        ),
        { width: w, height: h, scale: 1, backgroundColor: '#FFFFFF' }
      );
    const continuous = await render('continuous');
    const circular = await render('circular');

    const ck = await getCanvasKit();
    const surface = ck.MakeSurface(w, h);
    if (!surface) throw new Error('Failed to create CanvasKit surface');
    const raw = ck.Path.MakeFromSVGString(
      continuousRoundedRectCommands(0, 0, w, h, h / 2)
        .map((cmd) => cmd.join(' '))
        .join(' ')
    );
    if (!raw) throw new Error('Failed to build the raw CA outline');
    const paint = new ck.Paint();
    let reference: Uint8Array;
    try {
      paint.setColor(ck.BLACK);
      paint.setAntiAlias(true);
      const canvas = surface.getCanvas();
      canvas.clear(ck.WHITE);
      canvas.drawPath(raw, paint);
      const img = surface.makeImageSnapshot();
      try {
        const pixels = img.readPixels(0, 0, {
          width: w,
          height: h,
          colorType: ck.ColorType.RGBA_8888,
          alphaType: ck.AlphaType.Unpremul,
          colorSpace: ck.ColorSpace.SRGB,
        });
        if (!pixels) throw new Error('readPixels returned null');
        reference = new Uint8Array(pixels);
      } finally {
        img.delete();
      }
    } finally {
      raw.delete();
      paint.delete();
      surface.delete();
    }

    const countDiffering = (a: Uint8Array, b: Uint8Array, tolerance: number) => {
      let n = 0;
      for (let i = 0; i < a.length; i += 4) if (Math.abs(a[i]! - b[i]!) > tolerance) n++;
      return n;
    };
    // The renderer's bounds-resolved outline covers the raw CA outline's non-zero fill; the only
    // differences are antialiasing on the overlapping side edges (<= 16/255), where Skia sums the
    // coverage of the two folded edges of the raw path.
    expect(countDiffering(continuous.rgba, reference, 16)).toBe(0);
    // Along the top edge the CA corner is still clear of row 0 at x = 44, where the circular arc has
    // already reached it (it starts its flat run at x = r = 50).
    expect(continuous.rgba[44 * 4]).toBe(255);
    expect(circular.rgba[44 * 4]).toBeLessThan(128);
    expect(countDiffering(continuous.rgba, circular.rgba, 8)).toBeGreaterThan(200);
  });
});

interface SwiftUICornerFixture {
  cases: Array<{
    kind: 'roundedRectangle' | 'capsule';
    x: number;
    y: number;
    w: number;
    h: number;
    r: number;
    elements: Array<[string, ...number[]]>;
  }>;
}

const swiftUICornerFixture: SwiftUICornerFixture = JSON.parse(
  readFileSync(new URL('./fixtures/swiftui-continuous-corners.json', import.meta.url), 'utf8')
);

describe('swiftui-continuous corners match iOS 27.2 SwiftUI paths', () => {
  test('RoundedRectangle(.continuous) and Capsule(.continuous) control points equal the dumped SwiftUI paths', () => {
    // Ratios r / min(w, h) 0.1, 0.4, 0.45, 0.5, 0.6 (clamped), the island, the home indicator, capsules, an offset rect.
    expect(swiftUICornerFixture.cases.length).toBe(12);
    for (const c of swiftUICornerFixture.cases) {
      const generated = swiftUIContinuousRoundedRectCommands(c.x, c.y, c.w, c.h, c.r);
      expect(generated.map((cmd): string => cmd[0])).toEqual(c.elements.map((e) => e[0]));
      const tolerance = 1e-7 * Math.max(c.w, c.h);
      generated.forEach((cmd, i) => {
        const want = c.elements[i]!.slice(1) as number[];
        const got = cmd.slice(1) as number[];
        want.forEach((v, j) => expect(Math.abs(got[j]! - v)).toBeLessThan(tolerance));
      });
    }
  });

  test('SwiftUI corners shorten their lead-in at half a side instead of overlapping like CA corners', () => {
    const swiftui = swiftUIContinuousRoundedRectCommands(0, 0, 200, 100, 50);
    const ca = continuousRoundedRectCommands(0, 0, 200, 100, 50);
    // Bottom-right corner starts at half the right side (y = 50), not 1.528665r above the corner.
    expect(swiftui[1]).toEqual(['L', 200, 50]);
    expect(ca[0]).toEqual(['M', 1.528665 * 50, 0]);
    for (const cmd of swiftui) {
      for (let i = 1; i < cmd.length; i += 2) {
        expect(cmd[i] as number).toBeGreaterThanOrEqual(0);
        expect(cmd[i] as number).toBeLessThanOrEqual(200);
      }
    }
  });
});
