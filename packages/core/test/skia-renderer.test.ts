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
  registerSkiaFont,
  renderSceneWithSkia,
  renderSwiftUISceneWithSkia,
  setTextMeasurer,
  type SceneNodeInput,
  type TextMeasurer,
} from '../src/index.ts';
import { resolveDevicePreset } from '../src/device-presets.ts';
import { continuousRoundedRectCommands } from '../src/skia-renderer.ts';
import { computeSfSymbolDrawRect } from '../src/sf-symbol-placement.ts';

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
  }, 15_000);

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

interface DumpedPathFixture {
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

interface OnScreenEdgeFixture {
  scale: number;
  cases: Array<{ id: string; w: number; h: number; r: number; leftEdge: number[]; topEdge: number[] }>;
}

const readFixture = <T>(name: string): T =>
  JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8'));

describe('continuous corners match iOS 27.2', () => {
  test('control points equal the dumped SwiftUI RoundedRectangle / Capsule (.continuous) paths', () => {
    // Ratios r / min(w, h) 0.1, 0.4, 0.45, 0.5, 0.6 (clamped), the island, the home indicator, capsules, an offset rect.
    const fixture = readFixture<DumpedPathFixture>('swiftui-continuous-corners.json');
    expect(fixture.cases.length).toBe(12);
    for (const c of fixture.cases) {
      const generated = continuousRoundedRectCommands(c.x, c.y, c.w, c.h, c.r);
      expect(generated.map((cmd): string => cmd[0])).toEqual(c.elements.map((e) => e[0]));
      const tolerance = 1e-7 * Math.max(c.w, c.h);
      generated.forEach((cmd, i) => {
        const want = c.elements[i]!.slice(1) as number[];
        const got = cmd.slice(1) as number[];
        want.forEach((v, j) => expect(Math.abs(got[j]! - v)).toBeLessThan(tolerance));
      });
    }
  });

  test('corners shorten their lead-in at half a side instead of overlapping', () => {
    const commands = continuousRoundedRectCommands(0, 0, 200, 100, 50);
    // The bottom-right corner starts at half the right side (y = 50), not 1.528665r above the corner.
    expect(commands[1]).toEqual(['L', 200, 50]);
    for (const cmd of commands) {
      for (let i = 1; i < cmd.length; i += 2) {
        expect(cmd[i] as number).toBeGreaterThanOrEqual(0);
        expect(cmd[i] as number).toBeLessThanOrEqual(200);
      }
    }
  });

  test('rendered edges follow the XCUITest screenshot of real continuous and circular layers', async () => {
    const fixture = readFixture<OnScreenEdgeFixture>('ios-onscreen-corner-edges.json');
    const byId = new Map(fixture.cases.map((c) => [c.id, c]));
    const meanDiff = (a: number[], b: number[]) => a.reduce((s, v, i) => s + Math.abs(v - b[i]!), 0) / a.length;
    const screen = (id: string) => {
      const c = byId.get(id);
      if (!c) throw new Error(`missing on-screen case ${id}`);
      return c;
    };
    // On screen a CALayer continuous pill, a SwiftUI Capsule and .clipShape(.capsule) are the same shape.
    const caPill = screen('caContinuousPill');
    for (const id of ['swiftUICapsulePill', 'swiftUIClipCapsulePill']) {
      expect(meanDiff(screen(id).leftEdge, caPill.leftEdge)).toBeLessThan(0.01);
      expect(meanDiff(screen(id).topEdge, caPill.topEdge)).toBeLessThan(0.01);
    }

    const renderedEdges = async (c: OnScreenEdgeFixture['cases'][number], cornerCurve: 'continuous' | 'circular') => {
      const scene = computeLayout(
        {
          type: 'View',
          style: { width: c.w, height: c.h, backgroundColor: '#FFFFFF' },
          children: [{ type: 'View', style: { width: c.w, height: c.h, borderRadius: c.r, cornerCurve, backgroundColor: '#000000' } }],
        },
        { x: 0, y: 0, width: c.w, height: c.h }
      );
      const res = await renderSceneWithSkia(scene, { width: c.w, height: c.h, scale: fixture.scale, backgroundColor: '#FFFFFF' });
      const pw = c.leftEdge.length === 0 ? 0 : c.topEdge.length;
      const ph = c.leftEdge.length;
      const cov = (x: number, y: number) => 1 - res.rgba[(y * pw + x) * 4]! / 255;
      const leftEdge: number[] = [];
      const topEdge: number[] = [];
      for (let y = 0; y < ph; y++) {
        let s = 0;
        for (let x = 0; x < pw / 2; x++) s += cov(x, y);
        leftEdge.push(pw / 2 - s);
      }
      for (let x = 0; x < pw; x++) {
        let s = 0;
        for (let y = 0; y < ph / 2; y++) s += cov(x, y);
        topEdge.push(ph / 2 - s);
      }
      return meanDiff([...leftEdge, ...topEdge], [...c.leftEdge, ...c.topEdge]);
    };

    // Measured mean edge errors (device px), continuous construction vs circular arcs:
    // pill 0.468 vs 0.876, r45 0.414 vs 0.797, island 0.141 vs 0.231, r25 0.184 vs 0.426.
    for (const id of ['caContinuousPill', 'swiftUIRoundedRect45', 'caContinuousIsland', 'swiftUIRoundedRect25']) {
      const continuous = await renderedEdges(screen(id), 'continuous');
      const circular = await renderedEdges(screen(id), 'circular');
      expect(continuous).toBeLessThan(0.5);
      expect(continuous).toBeLessThan(circular);
    }
    // A circular layer stays circular: 0.151 against circular arcs, 1.0 against continuous corners.
    const circularPill = screen('caCircularPill');
    expect(await renderedEdges(circularPill, 'circular')).toBeLessThan(0.2);
    expect(await renderedEdges(circularPill, 'continuous')).toBeGreaterThan(0.5);
  });
});

describe('installSkiaTextMeasurer restore', () => {
  const callerMeasurer: TextMeasurer = () => ({ width: 7, height: 7, lines: ['x'] });
  const wideRatio = () =>
    measureText('WWWWWW', { fontFamily: 'SF Pro', fontSize: 20 }).width /
    measureText('iiiiii', { fontFamily: 'SF Pro', fontSize: 20 }).width;

  test('renderSwiftUISceneWithSkia leaves the caller-installed measurer in place', async () => {
    setTextMeasurer(callerMeasurer);
    try {
      await renderSwiftUISceneWithSkia(
        { resolveImage: () => null },
        { type: 'Text', text: 'Hello', style: { fontSize: 17 } },
        { mapTileCacheDir: '/tmp/openpeach-unused-map-cache' }
      );
      expect(getTextMeasurer()).toBe(callerMeasurer);
    } finally {
      setTextMeasurer(null);
    }
  });

  test('overlapping installs keep Skia metrics until the last one restores the caller measurer', async () => {
    setTextMeasurer(callerMeasurer);
    try {
      const [restoreA, restoreB] = await Promise.all([installSkiaTextMeasurer(), installSkiaTextMeasurer()]);
      restoreA();
      expect(wideRatio()).toBeGreaterThan(2);
      restoreA();
      expect(wideRatio()).toBeGreaterThan(2);
      restoreB();
      expect(getTextMeasurer()).toBe(callerMeasurer);
    } finally {
      setTextMeasurer(null);
    }
  });

  test('a caller replacing the measurer ends the Skia scope of an install that is never cleaned up', async () => {
    await installSkiaTextMeasurer();
    setTextMeasurer(callerMeasurer);
    try {
      const restore = await installSkiaTextMeasurer();
      expect(wideRatio()).toBeGreaterThan(2);
      restore();
      expect(getTextMeasurer()).toBe(callerMeasurer);
    } finally {
      setTextMeasurer(null);
    }
  });
});

describe('Skia text metrics after a late custom font registration', () => {
  test('measureText and measureTextWithSkia drop metrics cached before the family was registered', async () => {
    const style = { fontFamily: 'OpenPeachLateMonoTest', fontSize: 20 };
    const restore = await installSkiaTextMeasurer();
    try {
      const fallbackScene = measureText('iiiiii', style).width;
      const fallbackDirect = (await measureTextWithSkia('iiiiii', style)).width;

      const monoUrl = new URL('../assets/fonts/JetBrainsMono-Variable.ttf', import.meta.url);
      registerSkiaFont(style.fontFamily, new Uint8Array(readFileSync(monoUrl)));
      const registered = (await measureTextWithSkia('iiiiii', style, 5000)).width;

      expect(registered).toBeGreaterThan(fallbackDirect * 2);
      expect((await measureTextWithSkia('iiiiii', style)).width).toBe(registered);
      const sceneRegistered = measureText('iiiiii', style, 5000).width;
      expect(sceneRegistered).toBeGreaterThan(fallbackScene * 2);
      expect(measureText('iiiiii', style).width).toBe(sceneRegistered);
    } finally {
      restore();
    }
  });
});

describe('SF Symbol OS-independent sizing and placement', () => {
  test('produces identical final ink box whether AppKit shrinks 3% (27.2) or does not shrink (27.0.1)', () => {
    const sharedTarget = {
      targetFrameWidth: 37.15,
      targetFrameHeight: 39.0,
      targetInk: { minX: 2.6, minY: 2.6, width: 33.5, height: 33.7 },
      targetFrameCenterX: 18.575,
      targetFrameCenterY: 19.5,
    };
    // Measured on macOS 27.2 where AppKit renders cloud.rain.fill @30pt ~3% smaller (98x99 px @3x)
    const macos272 = computeSfSymbolDrawRect({
      metrics: {
        ...sharedTarget,
        imgWidth: 37,
        imgHeight: 39,
        measuredInk: { minX: 2.6667, minY: 3.3333, width: 98 / 3, height: 99 / 3 },
      },
      boxWidthPt: 60,
      boxHeightPt: 60,
      scale: 3,
      fitToBounds: false,
      subpixelOffsetX: 0.25,
      subpixelOffsetY: -0.4,
    });
    // Measured on macOS 27.0.1 where AppKit does not shrink cloud.rain.fill @30pt (101x102 px @3x)
    const macos2701 = computeSfSymbolDrawRect({
      metrics: {
        ...sharedTarget,
        imgWidth: 38,
        imgHeight: 40,
        measuredInk: { minX: 2.3333, minY: 2.6667, width: 101 / 3, height: 102 / 3 },
      },
      boxWidthPt: 60,
      boxHeightPt: 60,
      scale: 3,
      fitToBounds: false,
      subpixelOffsetX: 0.25,
      subpixelOffsetY: -0.4,
    });

    expect(macos272.scaleX).toBeGreaterThan(1.02);
    expect(macos2701.scaleX).toBeCloseTo(1.0, 2);
    expect(macos272.finalInkBox.x).toBeCloseTo(macos2701.finalInkBox.x, 9);
    expect(macos272.finalInkBox.y).toBeCloseTo(macos2701.finalInkBox.y, 9);
    expect(macos272.finalInkBox.width).toBeCloseTo(macos2701.finalInkBox.width, 9);
    expect(macos272.finalInkBox.height).toBeCloseTo(macos2701.finalInkBox.height, 9);
  });

  test('cancels anisotropic 1pt AppKit quantization and asymmetric image padding', () => {
    const sharedTarget = {
      targetFrameWidth: 35.95,
      targetFrameHeight: 34.1,
      targetInk: { minX: 2.7, minY: 2.4, width: 30.6, height: 29.2 },
      targetFrameCenterX: 17.975,
      targetFrameCenterY: 17.05,
    };
    // star.fill @28pt: 27.2 measures 89x91 px inside 36x35; 27.0.1 measures 92x88 px inside 37x34
    const osA = computeSfSymbolDrawRect({
      metrics: {
        ...sharedTarget,
        imgWidth: 36,
        imgHeight: 35,
        measuredInk: { minX: 2.6667, minY: 2.3333, width: 89 / 3, height: 91 / 3 },
      },
      boxWidthPt: 56,
      boxHeightPt: 56,
      scale: 3,
      fitToBounds: false,
    });
    const osB = computeSfSymbolDrawRect({
      metrics: {
        ...sharedTarget,
        imgWidth: 37,
        imgHeight: 34,
        measuredInk: { minX: 1.6667, minY: 3.3333, width: 92 / 3, height: 88 / 3 },
      },
      boxWidthPt: 56,
      boxHeightPt: 56,
      scale: 3,
      fitToBounds: false,
    });

    expect(osA.finalInkBox.x).toBeCloseTo(osB.finalInkBox.x, 9);
    expect(osA.finalInkBox.y).toBeCloseTo(osB.finalInkBox.y, 9);
    expect(osA.finalInkBox.width).toBeCloseTo(osB.finalInkBox.width, 9);
    expect(osA.finalInkBox.height).toBeCloseTo(osB.finalInkBox.height, 9);
  });

  test('fitToBounds produces identical fitted ink box across OS image sizes', () => {
    const sharedTarget = {
      targetFrameWidth: 44.2,
      targetFrameHeight: 46.5,
      targetInk: { minX: 1.7, minY: 2.7, width: 42.5, height: 41.1 },
      targetFrameCenterX: 21.5,
      targetFrameCenterY: 23.25,
    };
    const osA = computeSfSymbolDrawRect({
      metrics: {
        ...sharedTarget,
        imgWidth: 45,
        imgHeight: 47,
        measuredInk: { minX: 1.6667, minY: 3.0, width: 128 / 3, height: 124 / 3 },
      },
      boxWidthPt: 24,
      boxHeightPt: 24,
      scale: 3,
      fitToBounds: true,
    });
    const osB = computeSfSymbolDrawRect({
      metrics: {
        ...sharedTarget,
        imgWidth: 45,
        imgHeight: 48,
        measuredInk: { minX: 1.6667, minY: 2.0, width: 128 / 3, height: 127 / 3 },
      },
      boxWidthPt: 24,
      boxHeightPt: 24,
      scale: 3,
      fitToBounds: true,
    });

    expect(osA.finalInkBox.width).toBeLessThanOrEqual(24);
    expect(osA.finalInkBox.height).toBeLessThanOrEqual(24);
    expect(osA.finalInkBox.x).toBeCloseTo(osB.finalInkBox.x, 9);
    expect(osA.finalInkBox.y).toBeCloseTo(osB.finalInkBox.y, 9);
    expect(osA.finalInkBox.width).toBeCloseTo(osB.finalInkBox.width, 9);
    expect(osA.finalInkBox.height).toBeCloseTo(osB.finalInkBox.height, 9);
  });
});

describe('exact lineHeight smaller than natural font height', () => {
  test('pins baseline to lineHeight - descent so descenders stay inside the line box', async () => {
    const prev = process.env.OPENPEACH_DISABLE_CORETEXT;
    process.env.OPENPEACH_DISABLE_CORETEXT = '1';
    try {
      const boxTop = 40;
      const lineH = 36;
      const scene = computeLayout(
        {
          type: 'View',
          style: { width: 160, height: 120, backgroundColor: '#FFFFFF' },
          children: [
            {
              type: 'Text',
              text: 'Hgy',
              style: {
                position: 'absolute',
                top: boxTop,
                left: 10,
                width: 140,
                height: lineH,
                fontSize: 40,
                lineHeight: lineH,
                color: '#000000',
              },
            },
          ],
        },
        { x: 0, y: 0, width: 160, height: 120 }
      );
      const res = await renderSceneWithSkia(scene, {
        width: 160,
        height: 120,
        scale: 2,
        backgroundColor: '#FFFFFF',
      });
      // Find lowest y (in logical pt) with dark glyph ink.
      const pw = 160 * 2;
      const ph = 120 * 2;
      let maxInkY = -1;
      for (let y = 0; y < ph; y++) {
        for (let x = 0; x < pw; x++) {
          if (res.rgba[(y * pw + x) * 4]! < 200) maxInkY = y / 2;
        }
      }
      // With Apple TextKit negative leading (baseline = lineHeight - descent), descenders end at or above boxTop + lineH.
      expect(maxInkY).toBeGreaterThan(boxTop);
      expect(maxInkY).toBeLessThanOrEqual(boxTop + lineH);
    } finally {
      if (prev === undefined) delete process.env.OPENPEACH_DISABLE_CORETEXT;
      else process.env.OPENPEACH_DISABLE_CORETEXT = prev;
    }
  });
});
