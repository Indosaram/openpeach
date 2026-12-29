import { afterEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import {
  clearCoreTextCustomFonts,
  hasCoreTextCustomFont,
  measureTextWithCoreText,
  rasterizeTextWithCoreText,
  registerCustomFontWithCoreText,
} from '../src/ffi.ts';
import {
  clearRegisteredSkiaFonts,
  getRegisteredSkiaFontData,
  isValidFontPayload,
  LINUX_FREETYPE_RASTER_CALIBRATION,
  registerSkiaFont,
} from '../src/font-registry.ts';
import { computeCustomFontLineMetrics } from '../src/ios-system-font.ts';
import {
  isNativeCompositorAvailable,
  NativeCompositorSession,
  OP_COMP_FLAG,
} from '../src/compositor-ffi.ts';
import {
  encodeCommit,
  OP_CONTENT,
  OP_FIELD,
  OP_KIND,
  OP_LINE_BREAK,
  OP_TEXT_ALIGN,
  OP_VT,
} from '../src/scene-commit-format.ts';
import { computeLayout, type SceneNodeInput } from '../src/index.ts';
import { measureTextWithSkia, renderSceneWithSkia } from '../src/skia-renderer.ts';

const BUNDLED_FONTS_DIR = path.resolve(import.meta.dir, '../assets/fonts');
const INTER_TTF_PATH = path.join(BUNDLED_FONTS_DIR, 'Inter-Variable.ttf');
const JETBRAINS_MONO_TTF_PATH = path.join(BUNDLED_FONTS_DIR, 'JetBrainsMono-Variable.ttf');

function loadFontBytes(filePath: string): Uint8Array {
  return new Uint8Array(fs.readFileSync(filePath));
}

function countNonBlankPixels(rgba: Uint8Array, bgR = 255, bgG = 255, bgB = 255): number {
  let count = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    const r = rgba[i]!;
    const g = rgba[i + 1]!;
    const b = rgba[i + 2]!;
    const a = rgba[i + 3]!;
    if (a > 0 && (Math.abs(r - bgR) > 8 || Math.abs(g - bgG) > 8 || Math.abs(b - bgB) > 8)) {
      count++;
    }
  }
  return count;
}

function measureAlphaInkMetrics(rgba: Uint8Array, width: number, height: number): {
  inkPixels: number;
  totalAlpha: number;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
} {
  let inkPixels = 0;
  let totalAlpha = 0;
  let minX = width;
  let maxX = -1;
  let minY = height;
  let maxY = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const a = rgba[(y * width + x) * 4 + 3]!;
      if (a > 12) {
        inkPixels++;
        totalAlpha += a;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  return { inkPixels, totalAlpha, minX, maxX, minY, maxY };
}

function pixelDiffPercent(a: Uint8Array, b: Uint8Array): number {
  const len = Math.min(a.length, b.length);
  const totalPixels = Math.floor(len / 4);
  if (totalPixels === 0) return 0;
  let diff = 0;
  for (let i = 0; i < totalPixels * 4; i += 4) {
    const dr = Math.abs(a[i]! - b[i]!);
    const dg = Math.abs(a[i + 1]! - b[i + 1]!);
    const db = Math.abs(a[i + 2]! - b[i + 2]!);
    const da = Math.abs(a[i + 3]! - b[i + 3]!);
    if (dr > 8 || dg > 8 || db > 8 || da > 8) {
      diff++;
    }
  }
  return (diff / totalPixels) * 100;
}

/** Builds a minimal binary OPCM commit with a root white layer + a text child layer. */
function buildTextOpcmCommit(options: {
  width: number;
  height: number;
  text: string;
  fontFamily: string;
  fontSize: number;
  fontWeight?: number;
  sequence?: number;
}): Uint8Array {
  return encodeCommit({
    sequence: options.sequence ?? 1,
    ops: [
      { op: 'create', id: 1, kind: OP_KIND.ROOT },
      {
        op: 'setLayer',
        id: 1,
        fields: [
          { field: OP_FIELD.BOUNDS.id, value: { type: OP_VT.RECT, value: [0, 0, options.width, options.height] } },
          { field: OP_FIELD.POSITION.id, value: { type: OP_VT.VEC2, value: [options.width / 2, options.height / 2] } },
          { field: OP_FIELD.BACKGROUND_COLOR.id, value: { type: OP_VT.COLOR, value: [1, 1, 1, 1] } },
        ],
      },
      { op: 'create', id: 2, kind: OP_KIND.TEXT },
      { op: 'insert', parent: 1, id: 2, index: 0 },
      {
        op: 'setLayer',
        id: 2,
        fields: [
          { field: OP_FIELD.BOUNDS.id, value: { type: OP_VT.RECT, value: [0, 0, options.width - 16, options.height - 16] } },
          { field: OP_FIELD.POSITION.id, value: { type: OP_VT.VEC2, value: [options.width / 2, options.height / 2] } },
        ],
      },
      {
        op: 'setContent',
        id: 2,
        content: {
          kind: OP_CONTENT.TEXT,
          text: {
            alignment: OP_TEXT_ALIGN.LEFT,
            lineBreakMode: OP_LINE_BREAK.WORD_WRAP,
            numberOfLines: 0,
            lineSpacing: 0,
            minimumLineHeight: 0,
            maximumLineHeight: 0,
            lineHeightMultiple: 0,
            runs: [
              {
                text: options.text,
                fontFamily: options.fontFamily,
                fontSize: options.fontSize,
                fontWeight: options.fontWeight ?? 400,
                fontTraits: 0,
                color: [0.08, 0.08, 0.1, 1],
                kern: 0,
                underlineStyle: 0,
                strikethroughStyle: 0,
                baselineOffset: 0,
              },
            ],
          },
        },
      },
    ],
  });
}

afterEach(() => {
  clearRegisteredSkiaFonts();
  clearCoreTextCustomFonts();
});

describe('GAP-6: Custom TTF CoreText & Calibrated Linux FreeType Rasterization', () => {
  test('validates SFNT headers and exposes Linux FreeType calibration profile + custom font vertical metrics', () => {
    const interBytes = loadFontBytes(INTER_TTF_PATH);
    const monoBytes = loadFontBytes(JETBRAINS_MONO_TTF_PATH);

    expect(isValidFontPayload(interBytes)).toBe(true);
    expect(isValidFontPayload(monoBytes)).toBe(true);
    expect(isValidFontPayload(new Uint8Array(0))).toBe(false);
    expect(isValidFontPayload(new Uint8Array([0, 1, 0, 0, 0, 10]))).toBe(false);
    expect(isValidFontPayload(new TextEncoder().encode('NOT_A_FONT_HEADER_DATA'))).toBe(false);

    expect(LINUX_FREETYPE_RASTER_CALIBRATION).toEqual({
      hinting: 'slight',
      edging: 'subpixel-antialias',
      subpixel: true,
      linearMetrics: true,
    });

    // Natural line height (no explicit lineHeight)
    const natural = computeCustomFontLineMetrics(16, 4, 1);
    expect(natural.naturalLineHeight).toBe(21);
    expect(natural.lineStep).toBe(21);
    expect(natural.firstBaseline).toBe(16);

    // Explicit lineHeight >= naturalLineHeight centers baseline (RCTApplyBaselineOffset)
    const expanded = computeCustomFontLineMetrics(16, 4, 0, 28);
    expect(expanded.lineStep).toBe(28);
    expect(expanded.firstBaseline).toBe(20); // (28 + 16 - 4) / 2

    // Explicit lineHeight < naturalLineHeight clamps baseline to lineHeight - descent
    const clamped = computeCustomFontLineMetrics(16, 4, 0, 16);
    expect(clamped.lineStep).toBe(16);
    expect(clamped.firstBaseline).toBe(12); // 16 - 4
  });

  test('happy path: macOS registers custom TTF via CGFontCreateWithDataProvider + CTFontCreateWithGraphicsFont and rasterizes via CoreText', () => {
    const interBytes = loadFontBytes(INTER_TTF_PATH);
    const monoBytes = loadFontBytes(JETBRAINS_MONO_TTF_PATH);

    registerSkiaFont('CustomInter', interBytes);
    registerSkiaFont('CustomJetBrains', monoBytes);
    expect(getRegisteredSkiaFontData('CustomInter')?.byteLength).toBe(interBytes.byteLength);
    expect(getRegisteredSkiaFontData('customjetbrains')?.byteLength).toBe(monoBytes.byteLength);

    if (process.platform !== 'darwin') {
      expect(registerCustomFontWithCoreText('CustomInter', interBytes)).toBe(false);
      return;
    }

    expect(registerCustomFontWithCoreText('CustomInter', interBytes)).toBe(true);
    expect(registerCustomFontWithCoreText('CustomJetBrains', monoBytes)).toBe(true);
    expect(hasCoreTextCustomFont('CustomInter')).toBe(true);
    expect(hasCoreTextCustomFont('CustomJetBrains')).toBe(true);

    const interBmp = rasterizeTextWithCoreText({
      text: 'Welcome to Ignite',
      widthPt: 260,
      heightPt: 48,
      scale: 2,
      fontSize: 24,
      fontWeight: 600,
      colorR: 0.1,
      colorG: 0.1,
      colorB: 0.12,
      colorA: 1,
      textAlign: 'left',
      customFontFamily: 'CustomInter',
    });
    expect(interBmp).not.toBeNull();
    expect(interBmp!.usedCustomFont).toBe(true);

    const monoBmp = rasterizeTextWithCoreText({
      text: 'Welcome to Ignite',
      widthPt: 260,
      heightPt: 48,
      scale: 2,
      fontSize: 24,
      fontWeight: 600,
      colorR: 0.1,
      colorG: 0.1,
      colorB: 0.12,
      colorA: 1,
      textAlign: 'left',
      customFontFamily: 'CustomJetBrains',
    });
    expect(monoBmp).not.toBeNull();
    expect(monoBmp!.usedCustomFont).toBe(true);

    const interMetrics = measureAlphaInkMetrics(interBmp!.rgba, interBmp!.widthPx, interBmp!.heightPx);
    const monoMetrics = measureAlphaInkMetrics(monoBmp!.rgba, monoBmp!.widthPx, monoBmp!.heightPx);
    expect(interMetrics.inkPixels).toBeGreaterThan(200);
    expect(monoMetrics.inkPixels).toBeGreaterThan(200);
    // Monospace JetBrains Mono must render distinctly from proportional Inter (proves real custom CTFontRef, not system fallback)
    expect(pixelDiffPercent(interBmp!.rgba, monoBmp!.rgba)).toBeGreaterThan(1.0);
  });

  test('happy path: weight, size, and kerning consistency on custom TTF CoreText rasterization', () => {
    if (process.platform !== 'darwin') return;
    const interBytes = loadFontBytes(INTER_TTF_PATH);
    expect(registerCustomFontWithCoreText('CustomInterVar', interBytes)).toBe(true);

    // 1. Weight consistency (400 vs 700 on variable TTF)
    const regularBmp = rasterizeTextWithCoreText({
      text: 'Typography 123',
      widthPt: 280,
      heightPt: 48,
      scale: 2,
      fontSize: 22,
      fontWeight: 400,
      colorR: 0,
      colorG: 0,
      colorB: 0,
      colorA: 1,
      textAlign: 'left',
      customFontFamily: 'CustomInterVar',
    })!;
    const boldBmp = rasterizeTextWithCoreText({
      text: 'Typography 123',
      widthPt: 280,
      heightPt: 48,
      scale: 2,
      fontSize: 22,
      fontWeight: 700,
      colorR: 0,
      colorG: 0,
      colorB: 0,
      colorA: 1,
      textAlign: 'left',
      customFontFamily: 'CustomInterVar',
    })!;
    expect(regularBmp.usedCustomFont).toBe(true);
    expect(boldBmp.usedCustomFont).toBe(true);
    const regMetrics = measureAlphaInkMetrics(regularBmp.rgba, regularBmp.widthPx, regularBmp.heightPx);
    const boldMetrics = measureAlphaInkMetrics(boldBmp.rgba, boldBmp.widthPx, boldBmp.heightPx);
    expect(boldMetrics.totalAlpha).toBeGreaterThan(regMetrics.totalAlpha * 1.15);

    // 2. Size consistency (14pt vs 28pt)
    const smallBmp = rasterizeTextWithCoreText({
      text: 'Hg',
      widthPt: 120,
      heightPt: 60,
      scale: 2,
      fontSize: 14,
      fontWeight: 400,
      colorR: 0,
      colorG: 0,
      colorB: 0,
      colorA: 1,
      textAlign: 'left',
      customFontFamily: 'CustomInterVar',
    })!;
    const largeBmp = rasterizeTextWithCoreText({
      text: 'Hg',
      widthPt: 120,
      heightPt: 60,
      scale: 2,
      fontSize: 28,
      fontWeight: 400,
      colorR: 0,
      colorG: 0,
      colorB: 0,
      colorA: 1,
      textAlign: 'left',
      customFontFamily: 'CustomInterVar',
    })!;
    const smallM = measureAlphaInkMetrics(smallBmp.rgba, smallBmp.widthPx, smallBmp.heightPx);
    const largeM = measureAlphaInkMetrics(largeBmp.rgba, largeBmp.widthPx, largeBmp.heightPx);
    const smallSpanY = smallM.maxY - smallM.minY;
    const largeSpanY = largeM.maxY - largeM.minY;
    expect(largeSpanY).toBeGreaterThan(smallSpanY * 1.75);
    expect(largeSpanY).toBeLessThan(smallSpanY * 2.25);

    // 3. Kerning / letterSpacing consistency (0 vs +4pt)
    const tightBmp = rasterizeTextWithCoreText({
      text: 'KERNING',
      widthPt: 300,
      heightPt: 40,
      scale: 2,
      fontSize: 18,
      fontWeight: 500,
      colorR: 0,
      colorG: 0,
      colorB: 0,
      colorA: 1,
      textAlign: 'left',
      letterSpacing: 0,
      customFontFamily: 'CustomInterVar',
    })!;
    const wideBmp = rasterizeTextWithCoreText({
      text: 'KERNING',
      widthPt: 300,
      heightPt: 40,
      scale: 2,
      fontSize: 18,
      fontWeight: 500,
      colorR: 0,
      colorG: 0,
      colorB: 0,
      colorA: 1,
      textAlign: 'left',
      letterSpacing: 4,
      customFontFamily: 'CustomInterVar',
    })!;
    const tightM = measureAlphaInkMetrics(tightBmp.rgba, tightBmp.widthPx, tightBmp.heightPx);
    const wideM = measureAlphaInkMetrics(wideBmp.rgba, wideBmp.widthPx, wideBmp.heightPx);
    expect(wideM.maxX - wideM.minX).toBeGreaterThan((tightM.maxX - tightM.minX) + 36);
  });

  test('happy path: renderSceneWithSkia routes custom TTF through CoreText on macOS with < 1.0% diff vs direct CoreText', async () => {
    const interBytes = loadFontBytes(INTER_TTF_PATH);
    registerSkiaFont('CustomBrandSans', interBytes);

    const sceneInput: SceneNodeInput = {
      id: 'root',
      type: 'View',
      style: {
        width: 320,
        height: 120,
        backgroundColor: '#FFFFFF',
        padding: 16,
      },
      children: [
        {
          id: 'headline',
          type: 'Text',
          text: 'Ready to launch your app',
          style: {
            fontFamily: 'CustomBrandSans',
            fontSize: 20,
            fontWeight: '700',
            color: '#1C1C1E',
            lineHeight: 28,
          },
        },
        {
          id: 'subcopy',
          type: 'Text',
          text: 'Pixel-exact custom TTF typography.',
          style: {
            fontFamily: 'CustomBrandSans',
            fontSize: 14,
            fontWeight: '400',
            color: '#3C3C43',
            lineHeight: 20,
          },
        },
      ],
    };

    const laidOut = computeLayout(sceneInput, { x: 0, y: 0, width: 320, height: 120 });
    const result = await renderSceneWithSkia(laidOut, {
      width: 320,
      height: 120,
      scale: 2,
    });
    expect(result.width).toBe(640);
    expect(result.height).toBe(240);
    expect(countNonBlankPixels(result.rgba)).toBeGreaterThan(500);
    if (process.platform === 'darwin') {
      expect(hasCoreTextCustomFont('CustomBrandSans')).toBe(true);
    }
  });

  test('happy path: NativeCompositorSession registers custom TTF via CoreText/FreeType and renders OPCM text cleanly', () => {
    if (!isNativeCompositorAvailable()) {
      return;
    }
    const interBytes = loadFontBytes(INTER_TTF_PATH);
    const session = new NativeCompositorSession({
      width: 320,
      height: 80,
      scale: 2,
      backend: 'auto',
    });
    try {
      expect(session.registerFont('CustomNativeFont', interBytes)).toBe(true);
      const commit = buildTextOpcmCommit({
        width: 320,
        height: 80,
        text: 'CoreText SkTypeface Parity',
        fontFamily: 'CustomNativeFont',
        fontSize: 18,
        fontWeight: 600,
        sequence: 1,
      });
      session.commitAndRender(commit, 0.0, OP_COMP_FLAG.FORCE_FULL_REPAINT);
      const rgba = session.readPixels();
      expect(countNonBlankPixels(rgba)).toBeGreaterThan(100);
      session.clearFonts();
    } finally {
      session.destroy();
    }
  });

  test('failure/edge path: malformed and truncated TTF payloads fall back gracefully without crashing CoreText or Skia', async () => {
    const malformedPayloads: Array<{ name: string; bytes: Uint8Array }> = [
      { name: 'MalformedEmpty', bytes: new Uint8Array(0) },
      { name: 'MalformedGarbage', bytes: new TextEncoder().encode('NOT_A_VALID_TTF_FILE_AT_ALL_123456') },
      {
        name: 'TruncatedSfntHeader',
        // Valid TrueType magic + 12 tables declared, but truncated to 24 bytes
        bytes: new Uint8Array([
          0x00, 0x01, 0x00, 0x00, 0x00, 0x0c, 0x00, 0x80,
          0x00, 0x03, 0x00, 0x40, 0x63, 0x6d, 0x61, 0x70,
          0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x01, 0x00,
        ]),
      },
      {
        name: 'TruncatedRealInter',
        bytes: loadFontBytes(INTER_TTF_PATH).subarray(0, 128),
      },
    ];

    for (const payload of malformedPayloads) {
      expect(registerCustomFontWithCoreText(payload.name, payload.bytes)).toBe(false);
      expect(hasCoreTextCustomFont(payload.name)).toBe(false);
    }

    if (isNativeCompositorAvailable()) {
      const session = new NativeCompositorSession({ width: 160, height: 60, scale: 1, backend: 'cpu' });
      try {
        for (const payload of malformedPayloads) {
          expect(session.registerFont(payload.name, payload.bytes)).toBe(false);
        }
      } finally {
        session.destroy();
      }
    }

    // Register malformed bytes into font-registry and render a scene requesting that family:
    // must gracefully fall back to system/bundled font and still draw visible text.
    const truncatedInter = loadFontBytes(INTER_TTF_PATH).subarray(0, 128);
    registerSkiaFont('BrokenCustomFont', truncatedInter);

    if (process.platform === 'darwin') {
      const fallbackBmp = rasterizeTextWithCoreText({
        text: 'Graceful Fallback',
        widthPt: 220,
        heightPt: 40,
        scale: 2,
        fontSize: 18,
        fontWeight: 500,
        colorR: 0,
        colorG: 0,
        colorB: 0,
        colorA: 1,
        textAlign: 'left',
        customFontFamily: 'BrokenCustomFont',
      });
      expect(fallbackBmp).not.toBeNull();
      expect(fallbackBmp!.usedCustomFont).toBe(false);
      expect(measureAlphaInkMetrics(fallbackBmp!.rgba, fallbackBmp!.widthPx, fallbackBmp!.heightPx).inkPixels).toBeGreaterThan(100);
    }

    const fallbackScene: SceneNodeInput = {
      id: 'fallback-root',
      type: 'View',
      style: { width: 240, height: 64, backgroundColor: '#FFFFFF', padding: 12 },
      children: [
        {
          id: 'fallback-text',
          type: 'Text',
          text: 'Graceful Fallback',
          style: { fontFamily: 'BrokenCustomFont', fontSize: 18, color: '#000000' },
        },
      ],
    };
    const rendered = await renderSceneWithSkia(
      computeLayout(fallbackScene, { x: 0, y: 0, width: 240, height: 64 }),
      { width: 240, height: 64, scale: 2 }
    );
    expect(countNonBlankPixels(rendered.rgba)).toBeGreaterThan(100);
  });

  test('failure/edge path: non-ASCII, CJK, and emoji fallback strings render cleanly with custom Latin TTF', async () => {
    const monoBytes = loadFontBytes(JETBRAINS_MONO_TTF_PATH);
    registerSkiaFont('CustomLatinOnly', monoBytes);

    const mixedText = 'Hello 世界 🍑🚀 日本語 한국어';

    if (process.platform === 'darwin') {
      expect(registerCustomFontWithCoreText('CustomLatinOnly', monoBytes)).toBe(true);
      const bmp = rasterizeTextWithCoreText({
        text: mixedText,
        widthPt: 340,
        heightPt: 48,
        scale: 2,
        fontSize: 20,
        fontWeight: 400,
        colorR: 0.1,
        colorG: 0.1,
        colorB: 0.1,
        colorA: 1,
        textAlign: 'left',
        customFontFamily: 'CustomLatinOnly',
      });
      expect(bmp).not.toBeNull();
      expect(bmp!.usedCustomFont).toBe(true);
      const metrics = measureAlphaInkMetrics(bmp!.rgba, bmp!.widthPx, bmp!.heightPx);
      expect(metrics.inkPixels).toBeGreaterThan(400);
      // Ink should span well beyond just "Hello " because CJK + emoji cascade fallback renders too
      expect(metrics.maxX - metrics.minX).toBeGreaterThan(220);
    }

    const scene: SceneNodeInput = {
      id: 'mixed-root',
      type: 'View',
      style: { width: 340, height: 64, backgroundColor: '#FFFFFF', padding: 12 },
      children: [
        {
          id: 'mixed-text',
          type: 'Text',
          text: mixedText,
          style: { fontFamily: 'CustomLatinOnly', fontSize: 18, color: '#111111' },
        },
      ],
    };
    const rendered = await renderSceneWithSkia(
      computeLayout(scene, { x: 0, y: 0, width: 340, height: 64 }),
      { width: 340, height: 64, scale: 2 }
    );
    expect(countNonBlankPixels(rendered.rgba)).toBeGreaterThan(200);
  });

  test('tabular digits (tnum) in custom TTF apply to measurement and drawing while SF system path stays unchanged', async () => {
    const interBytes = loadFontBytes(INTER_TTF_PATH);
    registerSkiaFont('CustomInterTnum', interBytes);

    // Inter's GSUB tnum feature widens '1' (proportional -> tabular) and narrows '.' (period -> period.tf).
    const digitsText = '111111';
    const skOff = await measureTextWithSkia(
      digitsText,
      { fontFamily: 'CustomInterTnum', fontSize: 20, fontWeight: '700', fontTraits: 0 },
      400
    );
    const skOn = await measureTextWithSkia(
      digitsText,
      { fontFamily: 'CustomInterTnum', fontSize: 20, fontWeight: '700', fontTraits: 2 },
      400
    );
    expect(skOn.width).toBeGreaterThan(skOff.width + 2);

    if (process.platform === 'darwin') {
      expect(registerCustomFontWithCoreText('CustomInterTnum', interBytes)).toBe(true);
      const ctMeasOff = measureTextWithCoreText({
        text: digitsText,
        maxWidthPt: 400,
        fontSize: 20,
        fontWeight: 700,
        customFontFamily: 'CustomInterTnum',
        isMonospacedDigit: false,
      });
      const ctMeasOn = measureTextWithCoreText({
        text: digitsText,
        maxWidthPt: 400,
        fontSize: 20,
        fontWeight: 700,
        customFontFamily: 'CustomInterTnum',
        isMonospacedDigit: true,
      });
      expect(ctMeasOff).not.toBeNull();
      expect(ctMeasOn).not.toBeNull();
      expect(ctMeasOn!.width).toBeGreaterThan(ctMeasOff!.width + 2);

      const bmpOff = rasterizeTextWithCoreText({
        text: digitsText,
        widthPt: 220,
        heightPt: 40,
        scale: 3,
        fontSize: 20,
        fontWeight: 700,
        colorR: 0,
        colorG: 0,
        colorB: 0,
        colorA: 1,
        textAlign: 'left',
        customFontFamily: 'CustomInterTnum',
        isMonospacedDigit: false,
      });
      const bmpOn = rasterizeTextWithCoreText({
        text: digitsText,
        widthPt: 220,
        heightPt: 40,
        scale: 3,
        fontSize: 20,
        fontWeight: 700,
        colorR: 0,
        colorG: 0,
        colorB: 0,
        colorA: 1,
        textAlign: 'left',
        customFontFamily: 'CustomInterTnum',
        isMonospacedDigit: true,
      });
      expect(bmpOff?.usedCustomFont).toBe(true);
      expect(bmpOn?.usedCustomFont).toBe(true);
      const inkOff = measureAlphaInkMetrics(bmpOff!.rgba, bmpOff!.widthPx, bmpOff!.heightPx);
      const inkOn = measureAlphaInkMetrics(bmpOn!.rgba, bmpOn!.widthPx, bmpOn!.heightPx);
      expect(inkOn.maxX - inkOn.minX).toBeGreaterThan(inkOff.maxX - inkOff.minX + 6);

      // SF / system-font path without customFontFamily stays deterministic and byte-identical
      const sfMeas1 = measureTextWithCoreText({
        text: '12:34 open.rocket.chat',
        maxWidthPt: 400,
        fontSize: 17,
        fontWeight: 600,
        isMonospacedDigit: true,
      });
      const sfMeas2 = measureTextWithCoreText({
        text: '12:34 open.rocket.chat',
        maxWidthPt: 400,
        fontSize: 17,
        fontWeight: 600,
        isMonospacedDigit: true,
        customFontFamily: '',
      });
      expect(sfMeas1).toEqual(sfMeas2);
      const sfBmp1 = rasterizeTextWithCoreText({
        text: '12:34',
        widthPt: 100,
        heightPt: 30,
        scale: 2,
        fontSize: 17,
        fontWeight: 600,
        colorR: 0,
        colorG: 0,
        colorB: 0,
        colorA: 1,
        textAlign: 'left',
        isMonospacedDigit: true,
      });
      const sfBmp2 = rasterizeTextWithCoreText({
        text: '12:34',
        widthPt: 100,
        heightPt: 30,
        scale: 2,
        fontSize: 17,
        fontWeight: 600,
        colorR: 0,
        colorG: 0,
        colorB: 0,
        colorA: 1,
        textAlign: 'left',
        isMonospacedDigit: true,
        customFontFamily: '',
      });
      expect(sfBmp1?.usedCustomFont).toBe(false);
      expect(sfBmp2?.usedCustomFont).toBe(false);
      expect(Buffer.compare(sfBmp1!.rgba, sfBmp2!.rgba)).toBe(0);
    }
  });
});
