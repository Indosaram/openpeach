/**
 * OpenPeach Real Skia / CanvasKit Rendering Engine
 *
 * Provides:
 * - Lazy cached CanvasKit WASM singleton (`canvaskit-wasm`)
 * - macOS San Francisco system font loading via `TypefaceFontProvider` (with graceful fallback)
 * - Real Skia ParagraphBuilder text shaping & measurement (`measureTextWithSkia`, `installSkiaTextMeasurer`)
 * - Full Scene Graph rasterization (`renderSceneWithSkia`) with:
 *   - Rounded rects, linear gradients, shadows, borders, overflow clipping
 *   - Raster images (`cover` | `contain` | `fill`) & SVG vector paths
 *   - Real Liquid Glass backdrop blur (`saveLayer` + `ImageFilter.MakeBlur` + specular sheen + rim)
 *   - Presentation transforms (`translateX`, `translateY`, `scale`, `opacity`) & debug overlays
 * - Pure-Bun PNG <-> RGBA codec (`decodePngToRgba`, `encodeRgbaToPng`)
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import CanvasKitInit, {
  type Canvas,
  type CanvasKit,
  type Color,
  type EmbindEnumEntity,
  type Image as SkImage,
  type ImageFilter,
  type MaskFilter,
  type Paint,
  type Paragraph,
  type ParagraphBuilder,
  type Path as SkPath,
  type Shader,
  type Surface,
  type TypefaceFontProvider,
} from 'canvaskit-wasm';
import {
  attachSkiaFontProvider,
  clearRegisteredSkiaFonts,
  getRegisteredSkiaFonts,
  registerSkiaFont,
} from './font-registry.ts';
import { rasterizeTextWithCoreText, type CoreTextSpan } from './ffi.ts';
import {
  setTextMeasurer,
  type DamageRect,
  type GlassEffectDescriptor,
  type LayoutNode,
  type NodeStyle,
  type TextLineMetric,
  type TextMetrics,
} from './scene.ts';
import {
  resolveDevicePreset,
  type DevicePreset,
  type DevicePresetId,
} from './device-presets.ts';
import {
  getThemeTokens,
  normalizeThemeEnvironment,
  resolveSemanticColor,
  scaleFontSize,
  type ColorScheme,
  type ThemeEnvironment,
} from './theme-tokens.ts';

export { registerSkiaFont, getRegisteredSkiaFonts, clearRegisteredSkiaFonts };

export interface SkiaTextMetrics extends TextMetrics {
  lineMetrics: TextLineMetric[];
}

export interface SkiaRenderOptions {
  device?: DevicePresetId | DevicePreset;
  width?: number;
  height?: number;
  scale?: number;
  backgroundColor?: string;
  colorScheme?: ColorScheme;
  dynamicTypeScale?: number;
  theme?: Partial<ThemeEnvironment>;
  showHitboxes?: boolean;
  showDamage?: boolean;
  damageRects?: DamageRect[];
  imageCache?: Map<string, Uint8Array>;
}

export interface SkiaPaintTelemetry {
  paintedNodes: number;
  culledNodes: number;
  virtualizedTotalItems: number;
  virtualizedRenderedItems: number;
}

export interface SkiaRenderResult {
  width: number;
  height: number;
  scale: number;
  rgba: Uint8Array;
  png: Uint8Array;
  backend: 'Skia-CanvasKit-Wasm';
  fontLoaded: boolean;
  telemetry: SkiaPaintTelemetry;
}

interface FontRegistration {
  filePath: string;
  families: string[];
}

const MACOS_SF_FONTS: readonly FontRegistration[] = [
  {
    filePath: '/System/Library/Fonts/SFNS.ttf',
    families: ['SF Pro', 'SF Pro Text', 'SF Pro Display', '-apple-system', 'system-ui', 'sans-serif'],
  },
  {
    filePath: '/System/Library/Fonts/SFNSMono.ttf',
    families: ['SF Mono', 'SFMono-Regular', 'ui-monospace', 'monospace'],
  },
  {
    filePath: '/System/Library/Fonts/SFNSRounded.ttf',
    families: ['SF Pro Rounded'],
  },
];

const NAMED_COLORS: Record<string, [number, number, number, number]> = {
  transparent: [0, 0, 0, 0],
  black: [0, 0, 0, 1],
  white: [1, 1, 1, 1],
  red: [1, 0, 0, 1],
  green: [0, 0.502, 0, 1],
  blue: [0, 0, 1, 1],
  yellow: [1, 1, 0, 1],
  orange: [1, 0.647, 0, 1],
  purple: [0.502, 0, 0.502, 1],
  pink: [1, 0.753, 0.796, 1],
  cyan: [0, 1, 1, 1],
  gray: [0.502, 0.502, 0.502, 1],
  grey: [0.502, 0.502, 0.502, 1],
};

// ---------------------------------------------------------------------------
// 1. Lazy CanvasKit Singleton & System Font Provider
// ---------------------------------------------------------------------------

let ckPromise: Promise<CanvasKit> | null = null;
let ckInstance: CanvasKit | null = null;
let fontProviderInstance: TypefaceFontProvider | null = null;
let fontLoadedFlag = false;

function resolveCanvasKitWasmDir(): string | null {
  try {
    const dir = path.dirname(fileURLToPath(import.meta.url));
    const candidates = [
      path.resolve(dir, '../../../node_modules/canvaskit-wasm/bin'),
      path.resolve(process.cwd(), 'node_modules/canvaskit-wasm/bin'),
    ];
    for (const candidate of candidates) {
      if (fs.existsSync(path.join(candidate, 'canvaskit.wasm'))) {
        return candidate;
      }
    }
  } catch {
    // Fall back to default CanvasKit locator
  }
  return null;
}

export async function getCanvasKit(): Promise<CanvasKit> {
  if (ckInstance) return ckInstance;
  if (!ckPromise) {
    const wasmDir = resolveCanvasKitWasmDir();
    ckPromise = CanvasKitInit(
      wasmDir
        ? {
            locateFile: (file: string) => path.join(wasmDir, file),
          }
        : undefined
    ).then((ck) => {
      ckInstance = ck;
      initFontProvider(ck);
      return ck;
    });
  }
  return ckPromise;
}

export function getSkiaFontProvider(ck: CanvasKit): {
  fontProvider: TypefaceFontProvider;
  fontLoaded: boolean;
} {
  return initFontProvider(ck);
}

function initFontProvider(ck: CanvasKit): { fontProvider: TypefaceFontProvider; fontLoaded: boolean } {
  if (fontProviderInstance) {
    return { fontProvider: fontProviderInstance, fontLoaded: fontLoadedFlag };
  }

  const provider = ck.TypefaceFontProvider.Make();
  let loadedAny = false;

  for (const reg of MACOS_SF_FONTS) {
    try {
      if (fs.existsSync(reg.filePath)) {
        const bytes = fs.readFileSync(reg.filePath);
        const arrayBuf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
        for (const family of reg.families) {
          provider.registerFont(arrayBuf, family);
        }
        loadedAny = true;
      }
    } catch {
      // Gracefully ignore missing/unreadable system fonts
    }
  }

  if (attachSkiaFontProvider(provider) > 0) {
    loadedAny = true;
  }

  fontProviderInstance = provider;
  fontLoadedFlag = loadedAny;
  return { fontProvider: provider, fontLoaded: loadedAny };
}

// ---------------------------------------------------------------------------
// 2. Color, Typography & Style Mapping Helpers
// ---------------------------------------------------------------------------

function parseColorRGBA(colorStr: string | undefined | null, fallback: [number, number, number, number] = [0, 0, 0, 0]): [number, number, number, number] {
  if (!colorStr || typeof colorStr !== 'string') return fallback;
  const s = colorStr.trim().toLowerCase();
  if (NAMED_COLORS[s]) return NAMED_COLORS[s]!;

  if (s.startsWith('#')) {
    const hex = s.slice(1);
    if (hex.length === 3 || hex.length === 4) {
      const r = parseInt(hex[0]! + hex[0]!, 16) / 255;
      const g = parseInt(hex[1]! + hex[1]!, 16) / 255;
      const b = parseInt(hex[2]! + hex[2]!, 16) / 255;
      const a = hex.length === 4 ? parseInt(hex[3]! + hex[3]!, 16) / 255 : 1;
      if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b) && Number.isFinite(a)) {
        return [r, g, b, a];
      }
    } else if (hex.length === 6 || hex.length === 8) {
      const r = parseInt(hex.slice(0, 2), 16) / 255;
      const g = parseInt(hex.slice(2, 4), 16) / 255;
      const b = parseInt(hex.slice(4, 6), 16) / 255;
      const a = hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1;
      if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b) && Number.isFinite(a)) {
        return [r, g, b, a];
      }
    }
  }

  const m = s.match(
    /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/
  );
  if (m) {
    const r = Math.min(255, Math.max(0, Number(m[1]))) / 255;
    const g = Math.min(255, Math.max(0, Number(m[2]))) / 255;
    const b = Math.min(255, Math.max(0, Number(m[3]))) / 255;
    const a = m[4] !== undefined ? Math.min(1, Math.max(0, Number(m[4]))) : 1;
    return [r, g, b, a];
  }

  return fallback;
}

function toSkiaColor(ck: CanvasKit, colorStr: string | undefined | null, fallback: [number, number, number, number] = [0, 0, 0, 0]): Color {
  const [r, g, b, a] = parseColorRGBA(colorStr, fallback);
  return ck.Color4f(r, g, b, a);
}

function mapFontWeight(ck: CanvasKit, weight: string | number | undefined): EmbindEnumEntity {
  if (weight == null) return ck.FontWeight.Normal;
  const w = typeof weight === 'string' ? weight.trim().toLowerCase() : weight;
  if (w === 'thin' || w === 100 || w === '100') return ck.FontWeight.Thin;
  if (w === 'extralight' || w === 'ultralight' || w === 200 || w === '200') return ck.FontWeight.ExtraLight;
  if (w === 'light' || w === 300 || w === '300') return ck.FontWeight.Light;
  if (w === 'normal' || w === 'regular' || w === 400 || w === '400') return ck.FontWeight.Normal;
  if (w === 'medium' || w === 500 || w === '500') return ck.FontWeight.Medium;
  if (w === 'semibold' || w === 'demibold' || w === 600 || w === '600') return ck.FontWeight.SemiBold;
  if (w === 'bold' || w === 700 || w === '700') return ck.FontWeight.Bold;
  if (w === 'extrabold' || w === 'heavy' || w === 800 || w === '800') return ck.FontWeight.ExtraBold;
  if (w === 'black' || w === 900 || w === '900') return ck.FontWeight.Black;
  const num = Number(w);
  if (Number.isFinite(num)) {
    if (num <= 150) return ck.FontWeight.Thin;
    if (num <= 250) return ck.FontWeight.ExtraLight;
    if (num <= 350) return ck.FontWeight.Light;
    if (num <= 450) return ck.FontWeight.Normal;
    if (num <= 550) return ck.FontWeight.Medium;
    if (num <= 650) return ck.FontWeight.SemiBold;
    if (num <= 750) return ck.FontWeight.Bold;
    if (num <= 850) return ck.FontWeight.ExtraBold;
    return ck.FontWeight.Black;
  }
  return ck.FontWeight.Normal;
}

function mapTextAlign(ck: CanvasKit, align: NodeStyle['textAlign']): EmbindEnumEntity {
  switch (align) {
    case 'center':
      return ck.TextAlign.Center;
    case 'right':
      return ck.TextAlign.Right;
    case 'justify':
      return ck.TextAlign.Justify;
    case 'start':
      return ck.TextAlign.Start;
    case 'end':
      return ck.TextAlign.End;
    case 'left':
    default:
      return ck.TextAlign.Left;
  }
}

function resolveFontFamilies(style: NodeStyle): string[] {
  const families: string[] = [];
  if (typeof style.fontFamily === 'string' && style.fontFamily.trim().length > 0) {
    for (const part of style.fontFamily.split(',')) {
      const cleaned = part.trim().replace(/^['"]|['"]$/g, '');
      if (cleaned) families.push(cleaned);
    }
  }
  if (!families.includes('SF Pro')) {
    families.push('SF Pro', 'SF Pro Text', 'sans-serif');
  }
  return families;
}

function resolveNumericFontWeight(weight: string | number | undefined): number {
  if (weight == null) return 400;
  const w = typeof weight === 'string' ? weight.trim().toLowerCase() : weight;
  if (w === 'thin' || w === 100 || w === '100') return 100;
  if (w === 'extralight' || w === 'ultralight' || w === 200 || w === '200') return 200;
  if (w === 'light' || w === 300 || w === '300') return 300;
  if (w === 'normal' || w === 'regular' || w === 400 || w === '400') return 400;
  if (w === 'medium' || w === 500 || w === '500') return 500;
  if (w === 'semibold' || w === 'demibold' || w === 600 || w === '600') return 600;
  if (w === 'bold' || w === 700 || w === '700') return 700;
  if (w === 'extrabold' || w === 'heavy' || w === 800 || w === '800') return 800;
  if (w === 'black' || w === 900 || w === '900') return 900;
  const num = Number(w);
  return Number.isFinite(num) ? Math.min(900, Math.max(100, num)) : 400;
}

/**
 * Apple CoreText `UIFont.systemFont(ofSize:)` optical tracking table for SF Pro.
 * Applied when no explicit `letterSpacing` is provided and the system SF Pro font is used.
 */
function resolveAppleSystemTracking(fontSize: number): number | undefined {
  if (fontSize <= 12) return undefined;
  if (fontSize <= 13.5) return -0.08;
  if (fontSize <= 14.5) return -0.15;
  if (fontSize <= 15.5) return -0.23;
  if (fontSize <= 16.5) return -0.31;
  if (fontSize <= 17.5) return -0.43;
  if (fontSize <= 20.5) return -0.45;
  if (fontSize <= 23.5) return -0.26;
  if (fontSize <= 27.5) return 0.36;
  if (fontSize <= 33.5) return 0.38;
  return 0.4;
}

function buildSkiaParagraph(
  ck: CanvasKit,
  provider: TypefaceFontProvider,
  text: string,
  style: NodeStyle,
  colorOverride?: string
): { builder: ParagraphBuilder; paragraph: Paragraph } {
  const fontSize = style.fontSize ?? 16;
  // On iOS CoreText, minimumLineHeight does not crush a line below natural SF Pro metrics (~1.19x)
  const heightMultiplier =
    style.lineHeight && style.lineHeight > fontSize * 1.19 && fontSize > 0
      ? style.lineHeight / fontSize
      : undefined;
  const numericWeight = resolveNumericFontWeight(style.fontWeight);
  const families = resolveFontFamilies(style);
  const usesSystemSF =
    !style.fontFamily ||
    families[0] === 'SF Pro' ||
    families[0] === 'SF Pro Text' ||
    families[0] === 'SF Pro Display';
  const letterSpacing =
    typeof style.letterSpacing === 'number' && Number.isFinite(style.letterSpacing)
      ? style.letterSpacing
      : usesSystemSF
        ? resolveAppleSystemTracking(fontSize)
        : undefined;

  const paraStyle = new ck.ParagraphStyle({
    textAlign: mapTextAlign(ck, style.textAlign),
    maxLines: typeof style.maxLines === 'number' && style.maxLines > 0 ? style.maxLines : undefined,
    ellipsis: typeof style.ellipsis === 'string' ? style.ellipsis : style.maxLines ? '…' : undefined,
    textStyle: {
      color: toSkiaColor(ck, colorOverride ?? style.color ?? '#1C1C1E', [0.11, 0.11, 0.118, 1]),
      fontFamilies: resolveFontFamilies(style),
      fontSize,
      letterSpacing,
      fontStyle: {
        weight: mapFontWeight(ck, style.fontWeight),
      },
      fontVariations: [
        { axis: 'wght', value: numericWeight },
        { axis: 'opsz', value: fontSize },
      ],
      heightMultiplier,
      halfLeading: heightMultiplier !== undefined,
    } as Record<string, unknown>,
  });

  const builder = ck.ParagraphBuilder.MakeFromFontProvider(paraStyle, provider);
  builder.addText(text);
  const paragraph = builder.build();
  return { builder, paragraph };
}

// ---------------------------------------------------------------------------
// 3. Real Skia Text Shaping & Measurement
// ---------------------------------------------------------------------------

const SKIA_TEXT_MEASURE_CACHE = new Map<string, SkiaTextMetrics>();
const SKIA_TEXT_MEASURE_CACHE_MAX = 2048;

function measureTextSyncWithSkia(
  ck: CanvasKit,
  provider: TypefaceFontProvider,
  text: string | undefined | null,
  style: NodeStyle = {},
  maxWidth = Infinity
): SkiaTextMetrics {
  const fontSize = style.fontSize ?? 16;
  const fallbackLineHeight = style.lineHeight ?? Math.round(fontSize * 1.35);
  const hasText = Boolean(text && text.length > 0);

  if (!hasText) {
    return {
      width: 0,
      height: fallbackLineHeight,
      lines: [''],
      lineMetrics: [],
    };
  }

  const content = String(text);
  const layoutWidth = Number.isFinite(maxWidth) && maxWidth > 0 ? maxWidth : 1e6;
  const cacheKey = `${fontSize}|${style.lineHeight ?? ''}|${style.fontWeight ?? ''}|${style.fontFamily ?? ''}|${style.letterSpacing ?? ''}|${style.textAlign ?? ''}|${style.maxLines ?? ''}|${style.ellipsis ?? ''}|${layoutWidth}|${content}`;
  const cached = SKIA_TEXT_MEASURE_CACHE.get(cacheKey);
  if (cached) {
    return cached;
  }

  let builder: ParagraphBuilder | null = null;
  let paragraph: Paragraph | null = null;
  try {
    const built = buildSkiaParagraph(ck, provider, content, style);
    builder = built.builder;
    paragraph = built.paragraph;
    paragraph.layout(layoutWidth);

    const rawMetrics = paragraph.getLineMetrics();
    const lineMetrics: TextLineMetric[] = [];
    const lines: string[] = [];

    for (const lm of rawMetrics) {
      lineMetrics.push({
        startIndex: lm.startIndex,
        endIndex: lm.endIndex,
        width: lm.width,
        height: lm.height,
        baseline: lm.baseline,
        left: lm.left,
        lineNumber: lm.lineNumber,
      });
      const sliceEnd =
        typeof lm.endExcludingWhitespaces === 'number' && lm.endExcludingWhitespaces >= lm.startIndex
          ? lm.endExcludingWhitespaces
          : lm.endIndex;
      lines.push(content.slice(lm.startIndex, sliceEnd));
    }

    const longestLine = paragraph.getLongestLine();
    const maxIntrinsic = paragraph.getMaxIntrinsicWidth();
    const measuredWidth =
      lines.length <= 1
        ? Math.min(layoutWidth, Math.max(longestLine, maxIntrinsic))
        : longestLine > 0
          ? longestLine
          : Math.min(layoutWidth, maxIntrinsic);
    const measuredHeight = paragraph.getHeight();
    // CoreText UIFont.systemFont(ofSize:).lineHeight is ~1.19336x snapped to 1/3pt (3x pixel grid),
    // whereas Skia Paragraph.getHeight() rounds each line to integer pt (causing 0.33pt/block drift).
    const lineCount = Math.max(1, lines.length);
    const coreTextMinHeight =
      style.lineHeight == null && fontSize > 0 && (lineCount > 1 || fontSize >= 34)
        ? Math.ceil(lineCount * fontSize * 1.19336 * 3) / 3
        : 0;
    const effectiveHeight = Math.max(measuredHeight > 0 ? measuredHeight : fallbackLineHeight, coreTextMinHeight);

    const result: SkiaTextMetrics = {
      width: Math.min(layoutWidth, Math.ceil(measuredWidth + 0.5)),
      height: Math.ceil(effectiveHeight * 100) / 100,
      lines: lines.length > 0 ? lines : [content],
      lineMetrics,
    };
    if (SKIA_TEXT_MEASURE_CACHE.size >= SKIA_TEXT_MEASURE_CACHE_MAX) {
      SKIA_TEXT_MEASURE_CACHE.clear();
    }
    SKIA_TEXT_MEASURE_CACHE.set(cacheKey, result);
    return result;
  } finally {
    paragraph?.delete();
    builder?.delete();
  }
}

/**
 * Measures text using real Skia ParagraphBuilder + loaded San Francisco fonts.
 */
export async function measureTextWithSkia(
  text: string | undefined | null,
  style: NodeStyle = {},
  maxWidth = Infinity,
  dynamicTypeScale?: number
): Promise<SkiaTextMetrics> {
  const ck = await getCanvasKit();
  const { fontProvider } = initFontProvider(ck);
  const effectiveStyle: NodeStyle =
    dynamicTypeScale != null && style.__dynamicTypeScaled !== true
      ? {
          ...style,
          fontSize: scaleFontSize(style.fontSize ?? 16, dynamicTypeScale),
          ...(typeof style.lineHeight === 'number' && style.lineHeight > 0
            ? { lineHeight: scaleFontSize(style.lineHeight, dynamicTypeScale) }
            : {}),
          __dynamicTypeScaled: true,
        }
      : style;
  return measureTextSyncWithSkia(ck, fontProvider, text, effectiveStyle, maxWidth);
}

function computeCaretXFromParagraph(
  ck: CanvasKit,
  provider: TypefaceFontProvider,
  paragraph: Paragraph,
  text: string,
  selectionIndex: number,
  style: NodeStyle,
  layoutWidth: number
): number {
  if (!text || text.length === 0) return 0;
  const clamped = Math.max(0, Math.min(text.length, Math.floor(selectionIndex)));
  if (clamped <= 0) return 0;

  try {
    const rects = paragraph.getRectsForRange(
      0,
      clamped,
      ck.RectHeightStyle.Max,
      ck.RectWidthStyle.Tight
    ) as Array<{ rect?: Float32Array | number[] } | Float32Array | number[]>;
    if (Array.isArray(rects) && rects.length > 0) {
      const last = rects[rects.length - 1]!;
      const box =
        last && typeof last === 'object' && 'rect' in last && last.rect
          ? last.rect
          : (last as Float32Array | number[]);
      const right = typeof box?.[2] === 'number' ? box[2] : Number.NaN;
      if (Number.isFinite(right) && right >= 0) {
        return Math.round(right * 100) / 100;
      }
    }
  } catch {
    // Fall through to prefix paragraph measurement
  }

  // Fallback: measure prefix paragraph directly
  let prefixBuilder: ParagraphBuilder | null = null;
  let prefixParagraph: Paragraph | null = null;
  try {
    const prefix = text.slice(0, clamped);
    const built = buildSkiaParagraph(ck, provider, prefix, style);
    prefixBuilder = built.builder;
    prefixParagraph = built.paragraph;
    prefixParagraph.layout(layoutWidth);
    const w = Math.max(prefixParagraph.getLongestLine(), prefixParagraph.getMaxIntrinsicWidth());
    return Math.round(Math.max(0, w) * 100) / 100;
  } finally {
    prefixParagraph?.delete();
    prefixBuilder?.delete();
  }
}

/**
 * Computes exact caret X offset (in logical px from text origin) at `selectionIndex`
 * using real Skia glyph shaping and advance metrics.
 */
export async function computeCaretXWithSkia(
  text: string | undefined | null,
  selectionIndex: number,
  style: NodeStyle = {},
  maxWidth = Infinity
): Promise<number> {
  const content = typeof text === 'string' ? text : '';
  if (content.length === 0 || !Number.isFinite(selectionIndex) || selectionIndex <= 0) {
    return 0;
  }
  const ck = await getCanvasKit();
  const { fontProvider } = initFontProvider(ck);
  const layoutWidth = Number.isFinite(maxWidth) && maxWidth > 0 ? maxWidth : 1e6;

  let builder: ParagraphBuilder | null = null;
  let paragraph: Paragraph | null = null;
  try {
    const built = buildSkiaParagraph(ck, fontProvider, content, style);
    builder = built.builder;
    paragraph = built.paragraph;
    paragraph.layout(layoutWidth);
    return computeCaretXFromParagraph(
      ck,
      fontProvider,
      paragraph,
      content,
      selectionIndex,
      style,
      layoutWidth
    );
  } finally {
    paragraph?.delete();
    builder?.delete();
  }
}

/**
 * Initializes CanvasKit + system fonts and installs real Skia text measurement
 * into `packages/core/src/scene.ts` so `measureText` and `computeLayout` use real font metrics.
 * Returns a cleanup function that restores the default text measurer.
 */
export async function installSkiaTextMeasurer(): Promise<() => void> {
  const ck = await getCanvasKit();
  const { fontProvider } = initFontProvider(ck);
  setTextMeasurer((text, style, maxWidth) =>
    measureTextSyncWithSkia(ck, fontProvider, text, style, maxWidth)
  );
  return () => {
    setTextMeasurer(null);
  };
}

// ---------------------------------------------------------------------------
// 4. Scene Graph Skia Rasterizer
// ---------------------------------------------------------------------------

function normalizeGlassConfig(node: LayoutNode): (Partial<GlassEffectDescriptor> & {
  borderHighlight?: string;
  specularOpacity?: number;
}) | null {
  if (node.glassEffect && typeof node.glassEffect === 'object') {
    return node.glassEffect;
  }
  const legacyGlass = node.glass as
    | boolean
    | (Partial<GlassEffectDescriptor> & { borderHighlight?: string; specularOpacity?: number })
    | undefined;
  if (!legacyGlass) return null;
  if (legacyGlass === true) {
    return {
      material: 'regular',
      blurRadius: 20,
      tintColor: 'rgba(255, 255, 255, 0.35)',
      refraction: 1.15,
    };
  }
  return legacyGlass;
}

function loadNodeImageBytes(
  node: LayoutNode,
  imageCache?: Map<string, Uint8Array>
): Uint8Array | null {
  if (node.imageBytes instanceof Uint8Array && node.imageBytes.byteLength > 0) {
    return node.imageBytes;
  }
  if (typeof node.imageBase64 === 'string' && node.imageBase64.length > 0) {
    const cleaned = node.imageBase64.replace(/^data:[^;]+;base64,/, '');
    const buf = Buffer.from(cleaned, 'base64');
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  }
  if (typeof node.imagePath === 'string' && node.imagePath.length > 0) {
    if (node.imagePath.startsWith('data:')) {
      const cleaned = node.imagePath.replace(/^data:[^;]+;base64,/, '');
      const buf = Buffer.from(cleaned, 'base64');
      return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    }
    const cached = imageCache?.get(node.imagePath);
    if (cached) return cached;
    try {
      if (fs.existsSync(node.imagePath)) {
        const buf = fs.readFileSync(node.imagePath);
        const bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
        imageCache?.set(node.imagePath, bytes);
        return bytes;
      }
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * Constructs an iOS continuous squircle rounded-rectangle SkPath using smooth
 * cubic Bezier corner transitions (matching Apple CALayerCornerCurve.continuous).
 * Falls back to circular RRect when the shape is a full circle/capsule or
 * `cornerCurve === 'circular'`.
 */
export function makeContinuousRoundedRectPath(
  ck: CanvasKit,
  x: number,
  y: number,
  w: number,
  h: number,
  radius: number
): SkPath | null {
  const r = Math.min(radius, w / 2, h / 2);
  // Apple CALayerCornerCurve.continuous approximation: gentle curvature ramp
  // starting at ~1.2819*r (clamped to half-edge) with smooth C2-like Bezier handles.
  const p = Math.min(r * 1.2819, w / 2, h / 2);
  const c1 = p - r * 0.5117;
  const c2 = r * 0.095;

  const right = x + w;
  const bottom = y + h;

  const svg =
    `M ${x + p} ${y} ` +
    `L ${right - p} ${y} ` +
    `C ${right - p + c1} ${y} ${right - c2} ${y + c2} ${right} ${y + p} ` +
    `L ${right} ${bottom - p} ` +
    `C ${right} ${bottom - p + c1} ${right - c2} ${bottom - c2} ${right - p} ${bottom} ` +
    `L ${x + p} ${bottom} ` +
    `C ${x + p - c1} ${bottom} ${x + c2} ${bottom - c2} ${x} ${bottom - p} ` +
    `L ${x} ${y + p} ` +
    `C ${x} ${y + p - c1} ${x + c2} ${y + c2} ${x + p} ${y} Z`;
  return ck.Path.MakeFromSVGString(svg);
}

function shouldUseContinuousCorner(
  w: number,
  h: number,
  radius: number,
  cornerCurve?: 'continuous' | 'circular'
): boolean {
  if (radius <= 0) return false;
  if (cornerCurve === 'circular') return false;
  // Full circles & pills are geometrically circular arcs, not squircles
  const minHalf = Math.min(w, h) / 2;
  if (radius >= minHalf - 0.5) return false;
  return cornerCurve === 'continuous' || radius >= 6;
}

function drawRoundedOrRect(
  ck: CanvasKit,
  canvas: Canvas,
  x: number,
  y: number,
  w: number,
  h: number,
  radius: number,
  paint: Paint,
  cornerCurve?: 'continuous' | 'circular'
): void {
  const rect = ck.LTRBRect(x, y, x + w, y + h);
  if (radius > 0) {
    if (shouldUseContinuousCorner(w, h, radius, cornerCurve)) {
      const path = makeContinuousRoundedRectPath(ck, x, y, w, h, radius);
      if (path) {
        try {
          canvas.drawPath(path, paint);
        } finally {
          path.delete();
        }
        return;
      }
    }
    const clampedR = Math.min(radius, w / 2, h / 2);
    canvas.drawRRect(ck.RRectXY(rect, clampedR, clampedR), paint);
  } else {
    canvas.drawRect(rect, paint);
  }
}

function clipRoundedOrRect(
  ck: CanvasKit,
  canvas: Canvas,
  x: number,
  y: number,
  w: number,
  h: number,
  radius: number,
  cornerCurve?: 'continuous' | 'circular'
): void {
  if (radius > 0) {
    if (shouldUseContinuousCorner(w, h, radius, cornerCurve)) {
      const path = makeContinuousRoundedRectPath(ck, x, y, w, h, radius);
      if (path) {
        try {
          canvas.clipPath(path, ck.ClipOp.Intersect, true);
        } finally {
          path.delete();
        }
        return;
      }
    }
    const clampedR = Math.min(radius, w / 2, h / 2);
    canvas.clipRRect(
      ck.RRectXY(ck.LTRBRect(x, y, x + w, y + h), clampedR, clampedR),
      ck.ClipOp.Intersect,
      true
    );
  } else {
    canvas.clipRect(ck.LTRBRect(x, y, x + w, y + h), ck.ClipOp.Intersect, true);
  }
}

function drawShadow(
  ck: CanvasKit,
  canvas: Canvas,
  w: number,
  h: number,
  radius: number,
  style: NodeStyle
): void {
  if (!style.shadowColor) return;
  const shadowRadius = style.shadowRadius ?? 12;
  const offsetX = style.shadowOffsetX ?? 0;
  const offsetY = style.shadowOffsetY ?? 4;

  const paint = new ck.Paint();
  let blur: MaskFilter | null = null;
  try {
    paint.setAntiAlias(true);
    paint.setStyle(ck.PaintStyle.Fill);
    paint.setColor(toSkiaColor(ck, style.shadowColor, [0, 0, 0, 0.22]));
    const sigma = Math.max(0.5, shadowRadius * 0.5);
    blur = ck.MaskFilter.MakeBlur(ck.BlurStyle.Normal, sigma, true);
    paint.setMaskFilter(blur);
    drawRoundedOrRect(ck, canvas, offsetX, offsetY, w, h, radius, paint, style.cornerCurve);
  } finally {
    blur?.delete();
    paint.delete();
  }
}

function drawLiquidGlass(
  ck: CanvasKit,
  canvas: Canvas,
  w: number,
  h: number,
  radius: number,
  style: NodeStyle,
  glass: Partial<GlassEffectDescriptor> & { borderHighlight?: string; specularOpacity?: number }
): void {
  const rect = ck.LTRBRect(0, 0, w, h);
  const clampedR = Math.min(radius > 0 ? radius : 16, w / 2, h / 2);
  const rrect = ck.RRectXY(rect, clampedR, clampedR);
  const sigma = Math.max(1.5, (glass.blurRadius ?? 20) * 0.5);

  let blurFilter: ImageFilter | null = null;
  let tintPaint: Paint | null = null;
  let specularPaint: Paint | null = null;
  let specularShader: Shader | null = null;
  let rimPaint: Paint | null = null;

  try {
    // 1. Clip to rounded rect and blur existing backdrop via saveLayer + ImageFilter.MakeBlur
    canvas.save();
    canvas.clipRRect(rrect, ck.ClipOp.Intersect, true);

    blurFilter = ck.ImageFilter.MakeBlur(sigma, sigma, ck.TileMode.Clamp, null);
    canvas.saveLayer(undefined, rect, blurFilter, 0);
    canvas.restore();

    // 2. Translucent tint overlay
    tintPaint = new ck.Paint();
    tintPaint.setAntiAlias(true);
    tintPaint.setStyle(ck.PaintStyle.Fill);
    tintPaint.setColor(
      toSkiaColor(
        ck,
        glass.tintColor ?? style.backgroundColor ?? 'rgba(255, 255, 255, 0.35)',
        [1, 1, 1, 0.35]
      )
    );
    canvas.drawRRect(rrect, tintPaint);

    // 3. Top-to-bottom specular highlight gradient
    const specularTop = glass.specularOpacity ?? 0.42;
    specularShader = ck.Shader.MakeLinearGradient(
      [0, 0],
      [0, h],
      [
        ck.Color4f(1, 1, 1, specularTop),
        ck.Color4f(1, 1, 1, 0.06),
        ck.Color4f(1, 1, 1, 0.14),
      ],
      [0, 0.38, 1],
      ck.TileMode.Clamp
    );
    specularPaint = new ck.Paint();
    specularPaint.setAntiAlias(true);
    specularPaint.setStyle(ck.PaintStyle.Fill);
    specularPaint.setShader(specularShader);
    canvas.drawRRect(rrect, specularPaint);

    canvas.restore();

    // 4. Subtle 0.75px rim highlight border
    const rimWidth = style.borderWidth ?? 0.75;
    const inset = rimWidth / 2;
    const rimRect = ck.LTRBRect(inset, inset, Math.max(inset, w - inset), Math.max(inset, h - inset));
    const rimRRect = ck.RRectXY(rimRect, Math.max(0, clampedR - inset), Math.max(0, clampedR - inset));
    rimPaint = new ck.Paint();
    rimPaint.setAntiAlias(true);
    rimPaint.setStyle(ck.PaintStyle.Stroke);
    rimPaint.setStrokeWidth(rimWidth);
    rimPaint.setColor(
      toSkiaColor(
        ck,
        glass.borderHighlight ?? style.borderColor ?? 'rgba(255, 255, 255, 0.78)',
        [1, 1, 1, 0.78]
      )
    );
    canvas.drawRRect(rimRRect, rimPaint);
  } finally {
    blurFilter?.delete();
    tintPaint?.delete();
    specularShader?.delete();
    specularPaint?.delete();
    rimPaint?.delete();
  }
}

function drawFillOrGradient(
  ck: CanvasKit,
  canvas: Canvas,
  w: number,
  h: number,
  radius: number,
  style: NodeStyle
): void {
  const grad = style.linearGradient;
  if (grad && Array.isArray(grad.colors) && grad.colors.length >= 2) {
    const paint = new ck.Paint();
    let shader: Shader | null = null;
    try {
      const startPt = grad.start ?? [0, 0];
      const endPt = grad.end ?? [0, 1];
      const colors = grad.colors.map((c) => toSkiaColor(ck, c, [0, 0, 0, 1]));
      const stops =
        Array.isArray(grad.stops) && grad.stops.length === colors.length
          ? grad.stops
          : null;
      shader = ck.Shader.MakeLinearGradient(
        [startPt[0] * w, startPt[1] * h],
        [endPt[0] * w, endPt[1] * h],
        colors,
        stops,
        ck.TileMode.Clamp
      );
      paint.setAntiAlias(true);
      paint.setStyle(ck.PaintStyle.Fill);
      paint.setShader(shader);
      drawRoundedOrRect(ck, canvas, 0, 0, w, h, radius, paint, style.cornerCurve);
    } finally {
      shader?.delete();
      paint.delete();
    }
    return;
  }

  if (style.backgroundColor) {
    const [r, g, b, a] = parseColorRGBA(style.backgroundColor, [0, 0, 0, 0]);
    if (a <= 0) return;
    const paint = new ck.Paint();
    try {
      paint.setAntiAlias(true);
      paint.setStyle(ck.PaintStyle.Fill);
      paint.setColor(ck.Color4f(r, g, b, a));
      drawRoundedOrRect(ck, canvas, 0, 0, w, h, radius, paint, style.cornerCurve);
    } finally {
      paint.delete();
    }
  }
}

function drawRasterImage(
  ck: CanvasKit,
  canvas: Canvas,
  w: number,
  h: number,
  radius: number,
  node: LayoutNode,
  style: NodeStyle,
  imageCache?: Map<string, Uint8Array>
): void {
  const bytes = loadNodeImageBytes(node, imageCache);
  if (!bytes) return;

  let img: SkImage | null = null;
  let paint: Paint | null = null;
  try {
    img = ck.MakeImageFromEncoded(bytes);
    if (!img) return;
    const imgW = img.width();
    const imgH = img.height();
    if (imgW <= 0 || imgH <= 0) return;

    const mode = node.contentMode ?? style.contentMode ?? 'cover';
    let srcRect = ck.LTRBRect(0, 0, imgW, imgH);
    let dstRect = ck.LTRBRect(0, 0, w, h);

    if (mode === 'cover') {
      const scale = Math.max(w / imgW, h / imgH);
      const cropW = w / scale;
      const cropH = h / scale;
      const sx = (imgW - cropW) / 2;
      const sy = (imgH - cropH) / 2;
      srcRect = ck.LTRBRect(sx, sy, sx + cropW, sy + cropH);
    } else if (mode === 'contain') {
      const scale = Math.min(w / imgW, h / imgH);
      const drawW = imgW * scale;
      const drawH = imgH * scale;
      const dx = (w - drawW) / 2;
      const dy = (h - drawH) / 2;
      dstRect = ck.LTRBRect(dx, dy, dx + drawW, dy + drawH);
    }

    paint = new ck.Paint();
    paint.setAntiAlias(true);

    canvas.save();
    clipRoundedOrRect(ck, canvas, 0, 0, w, h, radius, style.cornerCurve);
    if (typeof (canvas as unknown as Record<string, unknown>).drawImageRectOptions === 'function') {
      (canvas as unknown as {
        drawImageRectOptions: (
          i: SkImage,
          s: Float32Array,
          d: Float32Array,
          f: EmbindEnumEntity,
          m: EmbindEnumEntity,
          p: Paint
        ) => void;
      }).drawImageRectOptions(img, srcRect, dstRect, ck.FilterMode.Linear, ck.MipmapMode.None, paint);
    } else {
      canvas.drawImageRect(img, srcRect, dstRect, paint);
    }
    canvas.restore();
  } finally {
    paint?.delete();
    img?.delete();
  }
}

function drawSvgPath(
  ck: CanvasKit,
  canvas: Canvas,
  w: number,
  h: number,
  node: LayoutNode,
  style: NodeStyle
): void {
  const svgStr = node.svgPath ?? style.svgPath;
  if (!svgStr || typeof svgStr !== 'string') return;

  let skPath: SkPath | null = null;
  let paint: Paint | null = null;
  try {
    skPath = ck.Path.MakeFromSVGString(svgStr);
    if (!skPath) return;

    const padLeft = style.paddingLeft ?? style.paddingHorizontal ?? style.padding ?? 0;
    const padRight = style.paddingRight ?? style.paddingHorizontal ?? style.padding ?? 0;
    const padTop = style.paddingTop ?? style.paddingVertical ?? style.padding ?? 0;
    const padBottom = style.paddingBottom ?? style.paddingVertical ?? style.padding ?? 0;
    const innerW = Math.max(1, w - padLeft - padRight);
    const innerH = Math.max(1, h - padTop - padBottom);

    const bounds = skPath.computeTightBounds();
    const bw = Math.max(0.001, bounds[2]! - bounds[0]!);
    const bh = Math.max(0.001, bounds[3]! - bounds[1]!);
    const scale = Math.min(innerW / bw, innerH / bh);

    paint = new ck.Paint();
    paint.setAntiAlias(true);
    paint.setStyle(ck.PaintStyle.Fill);
    paint.setColor(toSkiaColor(ck, style.color ?? '#1C1C1E', [0.11, 0.11, 0.118, 1]));

    canvas.save();
    const tx = padLeft + (innerW - bw * scale) / 2 - bounds[0]! * scale;
    const ty = padTop + (innerH - bh * scale) / 2 - bounds[1]! * scale;
    canvas.translate(tx, ty);
    canvas.scale(scale, scale);
    canvas.drawPath(skPath, paint);
    canvas.restore();
  } finally {
    paint?.delete();
    skPath?.delete();
  }
}

function collectInlineTextSpans(
  node: LayoutNode,
  baseWeight: number,
  displayText: string
): CoreTextSpan[] | undefined {
  if (node.type !== 'Text' || !node.children || node.children.length === 0) {
    return undefined;
  }
  const spans: CoreTextSpan[] = [];
  let offset = 0;
  let hasWeightOverride = false;
  const walk = (n: LayoutNode, inheritedWeight: number): void => {
    const w =
      n.style?.fontWeight != null
        ? resolveNumericFontWeight(n.style.fontWeight)
        : inheritedWeight;
    const textChildren = (n.children ?? []).filter((c) => c.type === 'Text');
    if (textChildren.length === 0) {
      const t = n.text ?? '';
      if (t.length > 0) {
        if (w !== baseWeight) hasWeightOverride = true;
        spans.push({ start: offset, length: t.length, fontWeight: w });
        offset += t.length;
      }
      return;
    }
    for (const child of textChildren) {
      walk(child, w);
    }
  };
  walk(node, baseWeight);
  if (!hasWeightOverride || offset !== displayText.length) {
    return undefined;
  }
  return spans;
}

function drawNodeText(
  ck: CanvasKit,
  canvas: Canvas,
  provider: TypefaceFontProvider,
  w: number,
  h: number,
  node: LayoutNode,
  style: NodeStyle,
  renderScale: number = 3
): void {
  const isTextNode =
    node.type === 'Text' ||
    node.type === 'TextInput' ||
    (typeof node.text === 'string' && node.text.length > 0 && (!node.children || node.children.length === 0));
  if (!isTextNode) return;

  const rawText = typeof node.text === 'string' ? node.text : '';
  const composing =
    node.type === 'TextInput' && typeof node.composingText === 'string' ? node.composingText : '';
  const rawSelStart =
    typeof node.selectionStart === 'number' && Number.isFinite(node.selectionStart)
      ? Math.max(0, Math.min(rawText.length, Math.floor(node.selectionStart)))
      : rawText.length;
  const rawSelEnd =
    typeof node.selectionEnd === 'number' && Number.isFinite(node.selectionEnd)
      ? Math.max(0, Math.min(rawText.length, Math.floor(node.selectionEnd)))
      : rawSelStart;
  const selStart = Math.min(rawSelStart, rawSelEnd);
  const selEnd = Math.max(rawSelStart, rawSelEnd);

  const effectiveText =
    composing.length > 0
      ? rawText.slice(0, selStart) + composing + rawText.slice(selEnd)
      : rawText;

  const preferPlaceholder =
    node.type === 'TextInput' &&
    Boolean((style as Record<string, unknown>).__preferPlaceholder) &&
    Boolean(node.placeholder);
  const isPlaceholder = node.type === 'TextInput' && (effectiveText.length === 0 || preferPlaceholder);
  const display =
    !isPlaceholder && effectiveText.length > 0
      ? effectiveText
      : isPlaceholder
        ? (node.placeholder ?? '')
        : '';

  const isFocusedInput = node.type === 'TextInput' && Boolean(node.focused);
  if (!display && !isFocusedInput) return;

  const padLeft = style.paddingLeft ?? style.paddingHorizontal ?? style.padding ?? 0;
  const padRight = style.paddingRight ?? style.paddingHorizontal ?? style.padding ?? 0;
  const padTop = style.paddingTop ?? style.paddingVertical ?? style.padding ?? 0;
  const padBottom = style.paddingBottom ?? style.paddingVertical ?? style.padding ?? 0;
  const innerW = Math.max(1, w - padLeft - padRight);
  const innerH = Math.max(1, h - padTop - padBottom);
  const fontSize = style.fontSize ?? 16;

  let builder: ParagraphBuilder | null = null;
  let paragraph: Paragraph | null = null;
  let selPaint: Paint | null = null;
  let caretPaint: Paint | null = null;
  try {
    let paraH = Math.round(fontSize * 1.25);
    let yOffset =
      node.type === 'TextInput'
        ? padTop + Math.max(0, (innerH - paraH) / 2)
        : padTop;

    if (display) {
      const placeholderColor =
        typeof (style as Record<string, unknown>).__placeholderColor === 'string'
          ? ((style as Record<string, unknown>).__placeholderColor as string)
          : '#8E8E93';
      const built = buildSkiaParagraph(
        ck,
        provider,
        display,
        style,
        isPlaceholder ? placeholderColor : style.color ?? '#1C1C1E'
      );
      builder = built.builder;
      paragraph = built.paragraph;
      paragraph.layout(innerW);

      paraH = paragraph.getHeight() || paraH;
      const coreTextOpticalDy =
        node.type === 'TextInput' && style.lineHeight == null && style.translateY == null
          ? -Math.round(fontSize * 0.03 * 3) / 3
          : 0;
      yOffset =
        (node.type === 'TextInput'
          ? padTop + Math.max(0, (innerH - paraH) / 2)
          : padTop) + coreTextOpticalDy;

      // Draw selection highlight behind text when a non-empty range is selected
      if (isFocusedInput && !isPlaceholder && selEnd > selStart) {
        const startX = computeCaretXFromParagraph(
          ck,
          provider,
          paragraph,
          effectiveText,
          selStart,
          style,
          innerW
        );
        const endX = computeCaretXFromParagraph(
          ck,
          provider,
          paragraph,
          effectiveText,
          selEnd,
          style,
          innerW
        );
        if (endX > startX) {
          selPaint = new ck.Paint();
          selPaint.setAntiAlias(true);
          selPaint.setStyle(ck.PaintStyle.Fill);
          selPaint.setColor(ck.Color4f(10 / 255, 132 / 255, 1, 0.22));
          canvas.drawRect(
            ck.LTRBRect(
              padLeft + startX,
              yOffset,
              Math.min(padLeft + innerW, padLeft + endX),
              yOffset + paraH
            ),
            selPaint
          );
        }
      }

      const families = resolveFontFamilies(style);
      const isSystemSF =
        !style.fontFamily ||
        families[0] === 'SF Pro' ||
        families[0] === 'SF Pro Text' ||
        families[0] === 'SF Pro Display' ||
        families[0] === 'SF Pro Rounded' ||
        families[0] === 'SF Mono';
      let drewWithCoreText = false;
      if (isSystemSF && !isFocusedInput && node.type !== 'TextInput') {
        const rgbaCol = toSkiaColor(
          ck,
          isPlaceholder ? placeholderColor : style.color ?? '#1C1C1E',
          [0.11, 0.11, 0.118, 1]
        );
        const drawH = Math.max(innerH, paraH) + Math.ceil(fontSize * 0.25);
        const skiaLines =
          typeof paragraph.getLineMetrics === 'function' ? paragraph.getLineMetrics().length : 0;
        const effectiveMaxLines =
          typeof style.maxLines === 'number'
            ? style.maxLines
            : skiaLines === 1 && !display.includes('\n')
              ? 1
              : undefined;
        const baseWeight = resolveNumericFontWeight(style.fontWeight);
        const defaultOpticalTracking = resolveAppleSystemTracking(fontSize);
        const explicitTracking =
          typeof style.letterSpacing === 'number' && Number.isFinite(style.letterSpacing)
            ? defaultOpticalTracking !== undefined &&
              Math.abs(style.letterSpacing - defaultOpticalTracking) <= 0.12
              ? undefined
              : style.letterSpacing
            : undefined;
        const ctBitmap = rasterizeTextWithCoreText({
          text: display,
          widthPt: innerW,
          heightPt: drawH,
          scale: renderScale,
          fontSize,
          fontWeight: baseWeight,
          colorR: rgbaCol[0] ?? 0,
          colorG: rgbaCol[1] ?? 0,
          colorB: rgbaCol[2] ?? 0,
          colorA: rgbaCol[3] ?? 1,
          textAlign:
            style.textAlign === 'center'
              ? 'center'
              : style.textAlign === 'right'
                ? 'right'
                : 'left',
          lineHeight: typeof style.lineHeight === 'number' ? style.lineHeight : undefined,
          letterSpacing: explicitTracking,
          maxLines: effectiveMaxLines,
          isMonospace: families[0] === 'SF Mono',
          isRounded: families[0] === 'SF Pro Rounded',
        });
        if (ctBitmap) {
          const ctImg = ck.MakeImage(
            {
              width: ctBitmap.widthPx,
              height: ctBitmap.heightPx,
              alphaType: ck.AlphaType.Premul,
              colorType: ck.ColorType.RGBA_8888,
              colorSpace: ck.ColorSpace.SRGB,
            },
            ctBitmap.rgba,
            ctBitmap.widthPx * 4
          );
          if (ctImg) {
            const imgPaint = new ck.Paint();
            imgPaint.setAntiAlias(true);
            try {
              const dstW = ctBitmap.widthPx / renderScale;
              const dstH = ctBitmap.heightPx / renderScale;
              canvas.drawImageRect(
                ctImg,
                ck.LTRBRect(0, 0, ctBitmap.widthPx, ctBitmap.heightPx),
                ck.LTRBRect(padLeft, yOffset, padLeft + dstW, yOffset + dstH),
                imgPaint
              );
              drewWithCoreText = true;
            } finally {
              imgPaint.delete();
              ctImg.delete();
            }
          }
        }
      }
      if (!drewWithCoreText) {
        canvas.drawParagraph(paragraph, padLeft, yOffset);
      }
    }

    // Draw Skia caret for focused TextInput
    if (isFocusedInput && node.caretVisible !== false) {
      const caretIndex = composing.length > 0 ? selStart + composing.length : selEnd;
      const caretOffsetX =
        !isPlaceholder && paragraph && effectiveText.length > 0
          ? computeCaretXFromParagraph(
              ck,
              provider,
              paragraph,
              effectiveText,
              caretIndex,
              style,
              innerW
            )
          : 0;
      const caretW = 2;
      const caretX = Math.min(padLeft + innerW - caretW, padLeft + caretOffsetX + (caretOffsetX > 0 ? 1 : 0));
      const caretH = Math.min(innerH, Math.max(fontSize * 1.15, paraH));
      const caretTop = padTop + Math.max(0, (innerH - caretH) / 2);

      caretPaint = new ck.Paint();
      caretPaint.setAntiAlias(true);
      caretPaint.setStyle(ck.PaintStyle.Fill);
      caretPaint.setColor(ck.Color4f(10 / 255, 132 / 255, 1, 1));
      canvas.drawRRect(
        ck.RRectXY(ck.LTRBRect(caretX, caretTop, caretX + caretW, caretTop + caretH), 1, 1),
        caretPaint
      );
    }
  } finally {
    caretPaint?.delete();
    selPaint?.delete();
    paragraph?.delete();
    builder?.delete();
  }
}

function drawFocusRing(
  ck: CanvasKit,
  canvas: Canvas,
  w: number,
  h: number,
  radius: number,
  style: NodeStyle
): void {
  const haloPaint = new ck.Paint();
  const ringPaint = new ck.Paint();
  try {
    // Soft outer focus halo
    haloPaint.setAntiAlias(true);
    haloPaint.setStyle(ck.PaintStyle.Stroke);
    haloPaint.setStrokeWidth(4);
    haloPaint.setColor(ck.Color4f(10 / 255, 132 / 255, 1, 0.24));
    drawRoundedOrRect(
      ck,
      canvas,
      -1,
      -1,
      w + 2,
      h + 2,
      radius > 0 ? radius + 1 : 0,
      haloPaint,
      style.cornerCurve
    );

    // Crisp 2px iOS blue focus border
    ringPaint.setAntiAlias(true);
    ringPaint.setStyle(ck.PaintStyle.Stroke);
    ringPaint.setStrokeWidth(2);
    ringPaint.setColor(ck.Color4f(10 / 255, 132 / 255, 1, 1));
    drawRoundedOrRect(
      ck,
      canvas,
      1,
      1,
      Math.max(0, w - 2),
      Math.max(0, h - 2),
      Math.max(0, radius - 1),
      ringPaint,
      style.cornerCurve
    );
  } finally {
    ringPaint.delete();
    haloPaint.delete();
  }
}

function drawBorder(
  ck: CanvasKit,
  canvas: Canvas,
  w: number,
  h: number,
  radius: number,
  style: NodeStyle
): void {
  if (!style.borderWidth || style.borderWidth <= 0 || !style.borderColor) return;
  const paint = new ck.Paint();
  try {
    paint.setAntiAlias(true);
    paint.setStyle(ck.PaintStyle.Stroke);
    paint.setStrokeWidth(style.borderWidth);
    paint.setColor(toSkiaColor(ck, style.borderColor, [0, 0, 0, 0]));
    const inset = style.borderWidth / 2;
    drawRoundedOrRect(
      ck,
      canvas,
      inset,
      inset,
      Math.max(0, w - style.borderWidth),
      Math.max(0, h - style.borderWidth),
      Math.max(0, radius - inset),
      paint,
      style.cornerCurve
    );
  } finally {
    paint.delete();
  }
}

function drawHitboxOverlay(
  ck: CanvasKit,
  canvas: Canvas,
  provider: TypefaceFontProvider,
  w: number,
  h: number,
  testID: string
): void {
  const strokePaint = new ck.Paint();
  const badgePaint = new ck.Paint();
  let builder: ParagraphBuilder | null = null;
  let paragraph: Paragraph | null = null;
  try {
    strokePaint.setAntiAlias(true);
    strokePaint.setStyle(ck.PaintStyle.Stroke);
    strokePaint.setStrokeWidth(1.25);
    strokePaint.setColor(ck.Color4f(1, 0.32, 0.32, 0.88));
    canvas.drawRect(ck.LTRBRect(0.5, 0.5, Math.max(0.5, w - 0.5), Math.max(0.5, h - 0.5)), strokePaint);

    const built = buildSkiaParagraph(
      ck,
      provider,
      testID,
      { fontFamily: 'SF Mono', fontSize: 9, fontWeight: '600', color: '#FFFFFF' },
      '#FFFFFF'
    );
    builder = built.builder;
    paragraph = built.paragraph;
    paragraph.layout(Math.max(20, w));
    const badgeW = Math.min(w, Math.ceil(paragraph.getLongestLine()) + 6);
    badgePaint.setStyle(ck.PaintStyle.Fill);
    badgePaint.setColor(ck.Color4f(1, 0.32, 0.32, 0.88));
    canvas.drawRect(ck.LTRBRect(0, 0, badgeW, 13), badgePaint);
    canvas.drawParagraph(paragraph, 3, 1);
  } finally {
    paragraph?.delete();
    builder?.delete();
    badgePaint.delete();
    strokePaint.delete();
  }
}

interface ClipBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

function intersectBounds(a: ClipBounds, b: ClipBounds): ClipBounds {
  const x1 = Math.max(a.x, b.x);
  const y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.width, b.x + b.width);
  const y2 = Math.min(a.y + a.height, b.y + b.height);
  return {
    x: x1,
    y: y1,
    width: Math.max(0, x2 - x1),
    height: Math.max(0, y2 - y1),
  };
}

function rectsIntersect(a: ClipBounds, b: ClipBounds): boolean {
  if (a.width <= 0 || a.height <= 0 || b.width <= 0 || b.height <= 0) return false;
  return (
    a.x < b.x + b.width &&
    a.x + a.width > b.x &&
    a.y < b.y + b.height &&
    a.y + a.height > b.y
  );
}

function resolveSkiaRenderTheme(
  root: LayoutNode,
  options: SkiaRenderOptions
): ThemeEnvironment | undefined {
  if (
    options.theme ||
    options.colorScheme !== undefined ||
    options.dynamicTypeScale !== undefined ||
    root.theme
  ) {
    return normalizeThemeEnvironment({
      colorScheme: options.theme?.colorScheme ?? options.colorScheme ?? root.theme?.colorScheme,
      dynamicTypeScale:
        options.theme?.dynamicTypeScale ??
        options.dynamicTypeScale ??
        root.theme?.dynamicTypeScale,
    });
  }
  return undefined;
}

function resolveNodeStyleForTheme(
  node: LayoutNode,
  rawStyle: NodeStyle,
  theme?: ThemeEnvironment
): NodeStyle {
  if (!theme) return rawStyle;
  let next: NodeStyle | null = null;
  const ensure = () => {
    if (!next) next = { ...rawStyle };
    return next;
  };
  if (typeof rawStyle.backgroundColor === 'string') {
    const resolved = resolveSemanticColor(rawStyle.backgroundColor, theme.colorScheme);
    if (resolved && resolved !== rawStyle.backgroundColor) {
      ensure().backgroundColor = resolved;
    }
  }
  if (typeof rawStyle.color === 'string') {
    const resolved = resolveSemanticColor(rawStyle.color, theme.colorScheme);
    if (resolved && resolved !== rawStyle.color) {
      ensure().color = resolved;
    }
  }
  if (typeof rawStyle.borderColor === 'string') {
    const resolved = resolveSemanticColor(rawStyle.borderColor, theme.colorScheme);
    if (resolved && resolved !== rawStyle.borderColor) {
      ensure().borderColor = resolved;
    }
  }
  const isTextLike = node.type === 'Text' || node.type === 'TextInput';
  if (
    isTextLike &&
    node.allowFontScaling !== false &&
    rawStyle.__dynamicTypeScaled !== true &&
    theme.dynamicTypeScale !== 1
  ) {
    const copy = ensure();
    const baseSize = typeof rawStyle.fontSize === 'number' ? rawStyle.fontSize : 16;
    copy.fontSize = scaleFontSize(baseSize, theme.dynamicTypeScale);
    if (typeof rawStyle.lineHeight === 'number' && rawStyle.lineHeight > 0) {
      copy.lineHeight = scaleFontSize(rawStyle.lineHeight, theme.dynamicTypeScale);
    }
    copy.__dynamicTypeScaled = true;
  }
  if (isTextLike && !rawStyle.color) {
    ensure().color = getThemeTokens(theme.colorScheme).label;
  }
  return next ?? rawStyle;
}

function paintNode(
  ck: CanvasKit,
  canvas: Canvas,
  provider: TypefaceFontProvider,
  node: LayoutNode,
  options: SkiaRenderOptions,
  clipBounds: ClipBounds,
  telemetry: SkiaPaintTelemetry,
  activeTheme?: ThemeEnvironment
): void {
  if (!node) return;
  const r = node.presentationRect ?? node.modelRect;
  if (!r) return;

  // Skip invisible virtualization spacer nodes
  if (node.key === '__virtual_leading_spacer' || node.key === '__virtual_trailing_spacer') {
    return;
  }

  const tr = node.presentationTransform ?? { translateX: 0, translateY: 0, scale: 1, opacity: 1 };
  const opacity = tr.opacity ?? 1;
  if (opacity <= 0.001) return;

  const nodeTheme = node.theme ?? activeTheme;
  const style = resolveNodeStyleForTheme(node, node.style ?? {}, nodeTheme);
  const s = tr.scale ?? 1;
  const cx = r.x + r.width / 2 + (tr.translateX ?? 0);
  const cy = r.y + r.height / 2 + (tr.translateY ?? 0);
  const scaledW = r.width * s;
  const scaledH = r.height * s;
  const shadowMargin = (style.shadowRadius ?? 0) * 2 + Math.abs(style.shadowOffsetY ?? 0);
  const nodeBounds: ClipBounds = {
    x: cx - scaledW / 2 - shadowMargin,
    y: cy - scaledH / 2 - shadowMargin,
    width: scaledW + shadowMargin * 2,
    height: scaledH + shadowMargin * 2,
  };

  // O(visible) viewport culling: skip painting nodes completely outside the active clip rect
  const hasChildren = (node.children?.length ?? 0) > 0;
  const clipsChildren = style.overflow === 'hidden' || style.overflow === 'scroll';
  const intersectsClip = rectsIntersect(nodeBounds, clipBounds);
  if (!intersectsClip) {
    telemetry.culledNodes += 1;
    if (clipsChildren || !hasChildren) {
      return;
    }
    // Non-clipping container outside viewport: do not paint self, only check children
    for (const child of node.children ?? []) {
      paintNode(ck, canvas, provider, child, options, clipBounds, telemetry, nodeTheme);
    }
    return;
  }

  if (node.virtualization?.enabled) {
    telemetry.virtualizedTotalItems += node.virtualization.totalItems;
    telemetry.virtualizedRenderedItems += node.virtualization.renderedItems;
  }

  telemetry.paintedNodes += 1;

  const radius = style.borderRadius ?? 0;
  const glass = normalizeGlassConfig(node);

  let opacityPaint: Paint | null = null;
  const usedOpacityLayer = opacity < 0.999;

  try {
    if (usedOpacityLayer) {
      opacityPaint = new ck.Paint();
      opacityPaint.setAlphaf(Math.max(0, Math.min(1, opacity)));
      canvas.saveLayer(opacityPaint);
    }

    canvas.save();

    canvas.translate(cx, cy);
    if (s !== 1) {
      canvas.scale(s, s);
    }
    canvas.translate(-r.width / 2, -r.height / 2);

    // 1. Drop shadow behind the node
    drawShadow(ck, canvas, r.width, r.height, radius, style);

    // 2. Surface fill: Liquid Glass OR solid/gradient fill + border
    if (glass) {
      drawLiquidGlass(ck, canvas, r.width, r.height, radius, style, glass);
    } else {
      drawFillOrGradient(ck, canvas, r.width, r.height, radius, style);
      drawBorder(ck, canvas, r.width, r.height, radius, style);
    }

    // 2b. Active focus ring for focused TextInput
    if (node.type === 'TextInput' && node.focused) {
      drawFocusRing(ck, canvas, r.width, r.height, radius, style);
    }

    // 3. Raster image content (if any)
    drawRasterImage(ck, canvas, r.width, r.height, radius, node, style, options.imageCache);

    // 4. SVG vector / SF Symbol path (if any)
    drawSvgPath(ck, canvas, r.width, r.height, node, style);

    // 5. Real Skia Paragraph text (if any)
    drawNodeText(ck, canvas, provider, r.width, r.height, node, style, options.scale ?? 3);

    // 6. Optional hitbox debug overlay
    if (options.showHitboxes && node.testID) {
      drawHitboxOverlay(ck, canvas, provider, r.width, r.height, node.testID);
    }

    // Undo local node translation before painting children (child rects are in root coordinate space)
    canvas.restore();

    const children =
      node.type === 'Text' && typeof node.text === 'string' && node.text.length > 0
        ? (node.children ?? []).filter((c) => c.type !== 'Text')
        : (node.children ?? []);
    if (children.length > 0) {
      let paintOrder = children;
      if (children.length > 1 && children.some((c) => (c.style?.zIndex ?? 0) !== 0)) {
        paintOrder = children
          .map((child, idx) => ({ child, idx, z: child.style?.zIndex ?? 0 }))
          .sort((a, b) => (a.z !== b.z ? a.z - b.z : a.idx - b.idx))
          .map((entry) => entry.child);
      }

      const shouldClip = style.overflow === 'hidden' || style.overflow === 'scroll';
      if (shouldClip) {
        const selfClip: ClipBounds = {
          x: r.x + (tr.translateX ?? 0),
          y: r.y + (tr.translateY ?? 0),
          width: r.width,
          height: r.height,
        };
        const childClip = intersectBounds(clipBounds, selfClip);
        canvas.save();
        clipRoundedOrRect(
          ck,
          canvas,
          selfClip.x,
          selfClip.y,
          selfClip.width,
          selfClip.height,
          radius,
          style.cornerCurve
        );
        for (const child of paintOrder) {
          paintNode(ck, canvas, provider, child, options, childClip, telemetry, nodeTheme);
        }
        canvas.restore();
      } else {
        for (const child of paintOrder) {
          paintNode(ck, canvas, provider, child, options, clipBounds, telemetry, nodeTheme);
        }
      }
    }

    if (usedOpacityLayer) {
      canvas.restore();
    }
  } finally {
    opacityPaint?.delete();
  }
}

function drawDamageOverlay(ck: CanvasKit, canvas: Canvas, damageRects: DamageRect[]): void {
  if (!damageRects || damageRects.length === 0) return;
  const fillPaint = new ck.Paint();
  const strokePaint = new ck.Paint();
  try {
    fillPaint.setStyle(ck.PaintStyle.Fill);
    fillPaint.setColor(ck.Color4f(0.96, 0.62, 0.04, 0.16));
    strokePaint.setAntiAlias(true);
    strokePaint.setStyle(ck.PaintStyle.Stroke);
    strokePaint.setStrokeWidth(1.5);
    strokePaint.setColor(ck.Color4f(0.96, 0.62, 0.04, 0.95));

    for (const d of damageRects) {
      const rect = ck.LTRBRect(d.x, d.y, d.x + d.width, d.y + d.height);
      canvas.drawRect(rect, fillPaint);
      canvas.drawRect(rect, strokePaint);
    }
  } finally {
    fillPaint.delete();
    strokePaint.delete();
  }
}

/**
 * Renders a laid-out Scene Graph (`LayoutNode`) using real Skia / CanvasKit WASM
 * into both raw RGBA_8888 pixels and an encoded PNG buffer.
 */
export async function renderSceneWithSkia(
  root: LayoutNode,
  options: SkiaRenderOptions = {}
): Promise<SkiaRenderResult> {
  const ck = await getCanvasKit();
  const { fontProvider, fontLoaded } = initFontProvider(ck);

  const preset = options.device !== undefined ? resolveDevicePreset(options.device) : null;
  const logicalWidth =
    options.width ??
    preset?.width ??
    (root.modelRect && root.modelRect.width > 0 ? root.modelRect.width : 402);
  const logicalHeight =
    options.height ??
    preset?.height ??
    (root.modelRect && root.modelRect.height > 0 ? root.modelRect.height : 874);
  const scale = options.scale ?? preset?.scale ?? 3;

  const pixelWidth = Math.max(1, Math.round(logicalWidth * scale));
  const pixelHeight = Math.max(1, Math.round(logicalHeight * scale));

  let surface: Surface | null = null;
  let snapshot: SkImage | null = null;

  try {
    surface = ck.MakeSurface(pixelWidth, pixelHeight);
    if (!surface) {
      throw new Error(`CanvasKit.MakeSurface(${pixelWidth}, ${pixelHeight}) returned null`);
    }

    const canvas = surface.getCanvas();
    const activeTheme = resolveSkiaRenderTheme(root, options);
    const resolvedBg = options.backgroundColor
      ? resolveSemanticColor(options.backgroundColor, activeTheme?.colorScheme ?? 'light')
      : activeTheme
        ? getThemeTokens(activeTheme.colorScheme).systemBackground
        : undefined;
    const bg = resolvedBg
      ? toSkiaColor(ck, resolvedBg, [1, 1, 1, 1])
      : ck.Color4f(0, 0, 0, 0);
    canvas.clear(bg);

    const telemetry: SkiaPaintTelemetry = {
      paintedNodes: 0,
      culledNodes: 0,
      virtualizedTotalItems: 0,
      virtualizedRenderedItems: 0,
    };
    const rootClip: ClipBounds = { x: 0, y: 0, width: logicalWidth, height: logicalHeight };

    canvas.save();
    canvas.scale(scale, scale);
    paintNode(ck, canvas, fontProvider, root, options, rootClip, telemetry, activeTheme);
    if (options.showDamage && options.damageRects) {
      drawDamageOverlay(ck, canvas, options.damageRects);
    }
    canvas.restore();
    surface.flush();

    snapshot = surface.makeImageSnapshot();
    if (!snapshot) {
      throw new Error('Surface.makeImageSnapshot() returned null');
    }

    const rawPixels = snapshot.readPixels(0, 0, {
      width: pixelWidth,
      height: pixelHeight,
      colorType: ck.ColorType.RGBA_8888,
      alphaType: ck.AlphaType.Unpremul,
      colorSpace: ck.ColorSpace.SRGB,
    });
    if (!rawPixels) {
      throw new Error('Image.readPixels() returned null');
    }
    const rgba = new Uint8Array(rawPixels.buffer, rawPixels.byteOffset, rawPixels.byteLength).slice();

    const encoded = snapshot.encodeToBytes(ck.ImageFormat.PNG, 100);
    if (!encoded) {
      throw new Error('Image.encodeToBytes(PNG) returned null');
    }
    const png = new Uint8Array(encoded.buffer, encoded.byteOffset, encoded.byteLength).slice();

    return {
      width: pixelWidth,
      height: pixelHeight,
      scale,
      rgba,
      png,
      backend: 'Skia-CanvasKit-Wasm',
      fontLoaded,
      telemetry,
    };
  } finally {
    snapshot?.delete();
    surface?.delete();
  }
}

// ---------------------------------------------------------------------------
// 5. Pure-Bun PNG <-> RGBA Codec via CanvasKit
// ---------------------------------------------------------------------------

/**
 * Decodes PNG bytes into raw RGBA_8888 pixel data using CanvasKit.
 */
export async function decodePngToRgba(
  pngBytes: Uint8Array
): Promise<{ width: number; height: number; rgba: Uint8Array }> {
  const ck = await getCanvasKit();
  let img: SkImage | null = null;
  try {
    img = ck.MakeImageFromEncoded(pngBytes);
    if (!img) {
      throw new Error('decodePngToRgba: CanvasKit.MakeImageFromEncoded returned null');
    }
    const width = img.width();
    const height = img.height();
    const raw = img.readPixels(0, 0, {
      width,
      height,
      colorType: ck.ColorType.RGBA_8888,
      alphaType: ck.AlphaType.Unpremul,
      colorSpace: ck.ColorSpace.SRGB,
    });
    if (!raw) {
      throw new Error('decodePngToRgba: Image.readPixels returned null');
    }
    const rgba = new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength).slice();
    return { width, height, rgba };
  } finally {
    img?.delete();
  }
}

/**
 * Encodes raw RGBA_8888 pixel data into PNG bytes using CanvasKit.
 */
export async function encodeRgbaToPng(
  rgba: Uint8Array,
  width: number,
  height: number
): Promise<Uint8Array> {
  if (rgba.byteLength !== width * height * 4) {
    throw new Error(
      `encodeRgbaToPng: expected ${width * height * 4} bytes for ${width}x${height}, got ${rgba.byteLength}`
    );
  }
  const ck = await getCanvasKit();
  let img: SkImage | null = null;
  try {
    img = ck.MakeImage(
      {
        width,
        height,
        colorType: ck.ColorType.RGBA_8888,
        alphaType: ck.AlphaType.Unpremul,
        colorSpace: ck.ColorSpace.SRGB,
      },
      rgba,
      width * 4
    );
    if (!img) {
      throw new Error('encodeRgbaToPng: CanvasKit.MakeImage returned null');
    }
    const encoded = img.encodeToBytes(ck.ImageFormat.PNG, 100);
    if (!encoded) {
      throw new Error('encodeRgbaToPng: Image.encodeToBytes(PNG) returned null');
    }
    return new Uint8Array(encoded.buffer, encoded.byteOffset, encoded.byteLength).slice();
  } finally {
    img?.delete();
  }
}
