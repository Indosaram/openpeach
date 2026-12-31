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
import CanvasKitInit, {
  type Canvas,
  type CanvasKit,
  type Color,
  type ColorFilter,
  type EmbindEnumEntity,
  type Image as SkImage,
  type ImageFilter,
  type MaskFilter,
  type Paint,
  type Paragraph,
  type ParagraphBuilder,
  type Path as SkPath,
  type PathEffect,
  type Shader,
  type Surface,
  type TypefaceFontProvider,
} from 'canvaskit-wasm';
import {
  attachSkiaFontProvider,
  clearRegisteredSkiaFonts,
  detectCjkScripts,
  ensureCjkFontsLoaded,
  getRegisteredSkiaFontData,
  getRegisteredSkiaFontLineHeightRatio,
  getRegisteredSkiaFonts,
  loadCachedCjkFontsSync,
  loadDefaultFonts,
  loadMacOsSystemCjkFontsSync,
  onCustomFontRegistryChange,
  registerSkiaFont,
  type LoadDefaultFontsOptions,
  type LoadDefaultFontsResult,
} from './font-registry.ts';
import { resolveCanvasKitPaths } from './package-paths.ts';
import {
  resolveSfSymbolPath,
  resolveSfSymbolLayers,
  type SfSymbolRenderingMode,
} from './sf-symbols.ts';
import {
  measureTextWithCoreText,
  measureSfSymbolWithAppKit,
  measureSfSymbolMetricsWithAppKit,
  measureSingleLineWidthWithCoreText,
  rasterizeSfSymbolWithAppKit,
  rasterizeTextWithCoreText,
  registerCustomFontWithCoreText,
  type CoreTextSpan,
} from './ffi.ts';
import { computeSfSymbolDrawRect } from './sf-symbol-placement.ts';
import { IOS_SYSTEM_FONT_VERTICAL_METRICS, iosSystemTextBoxHeight } from './ios-system-font.ts';
import { findOrphanWordBreakText, getPreferredLanguages } from './skia-text-measurer.ts';
import {
  addTextWithSystemGlyphs,
  createSystemTextWidth,
  textIndexFromParagraph,
  type SystemGlyphPiece,
  type SystemGlyphStyle,
  type SystemTextWidth,
} from './system-glyphs.ts';
import {
  composeNodeTransform,
  computeLayout,
  getTextMeasurer,
  getVisualRectWithAncestors,
  normalizeVectorDrawList,
  setTextMeasurer,
  type AffineMatrix2D,
  type DamageRect,
  type GlassEffectDescriptor,
  type LayoutNode,
  type NodeStyle,
  type PaintStyle,
  type PresentationTransform,
  type Rect,
  type SceneNodeInput,
  type TextLineMetric,
  type TextMeasurer,
  type TextMetrics,
  type VectorDrawList,
  type VectorDrawOp,
  type VectorPaint,
  type VectorTransform,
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
import { parseColorRGBA } from './color.ts';
import { backdropMaterialFor, beginSecondaryText, paintBackdropMaterial, textSurfaceOf, type TextSurface } from './backdrop-materials.ts';
import {
  NativeCompositorSession,
  OP_COMP_FLAG,
  isNativeCompositorAvailable,
  type NativeCompositorBackendName,
  type NativeCompositorCreateOptions,
  type NativeCompositorStats,
} from './compositor-ffi.ts';
import { SceneCommitApplier } from './scene-commit.ts';
import {
  render3DSceneDescriptorToRgba,
  type Scene3DRenderDescriptor,
} from './scene3d-bridge.ts';

export { parseColorRGBA };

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
  /** BiDi layout direction override (`'ltr'` default, or `'rtl'`). */
  layoutDirection?: 'ltr' | 'rtl';
  /** BCP-47 locale override passed into SkParagraph shaping (e.g. `'ar-SA'`, `'ja-JP'`). */
  locale?: string;
  showHitboxes?: boolean;
  showDamage?: boolean;
  damageRects?: DamageRect[];
  imageCache?: Map<string, Uint8Array>;
  /** Opt-in PNG encoding (default: true for snapshot compatibility in renderSceneWithSkia). */
  encodePng?: boolean;
}

export interface OpcmRenderOptions {
  device?: DevicePresetId | DevicePreset;
  width?: number;
  height?: number;
  scale?: number;
  frameTimeSec?: number;
  forceFullRepaint?: boolean;
  /** Opt-in PNG encoding (default: false for live 120fps loops; true for snapshot/QA). */
  encodePng?: boolean;
  /** Force 'canvaskit' fallback or 'native' compositor (default: 'auto' prefers native). */
  backend?: 'auto' | 'native' | 'canvaskit';
  /** Reuse an existing persistent NativeCompositorSession across frames. */
  session?: NativeCompositorSession;
}

export interface OpcmRenderResult {
  width: number;
  height: number;
  scale: number;
  rgba: Uint8Array;
  png: Uint8Array;
  backend: 'Skia-Native-Compositor' | 'Skia-CanvasKit-Wasm';
  nativeBackend?: NativeCompositorBackendName;
  stats?: NativeCompositorStats;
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


function isTruthyEnvFlag(value: string | undefined): boolean {
  if (!value) return false;
  const normalized = value.trim().toLowerCase();
  return normalized === '1' || normalized === 'true' || normalized === 'yes';
}

// ---------------------------------------------------------------------------
// 1. Lazy CanvasKit Singleton & Cross-Platform Bundled Font Provider
// ---------------------------------------------------------------------------

let ckPromise: Promise<CanvasKit> | null = null;
let ckInstance: CanvasKit | null = null;
let fontProviderInstance: TypefaceFontProvider | null = null;
let fontLoadedFlag = false;
let lastDefaultFontResult: LoadDefaultFontsResult | null = null;
let fontProviderEnvKey: string | null = null;

function computeFontEnvPolicyKey(): string {
  return [
    process.env.OPENPEACH_USE_SYSTEM_FONTS ?? '',
    process.env.OPENPEACH_DISABLE_SYSTEM_FONTS ?? '',
    process.env.OPENPEACH_FONT_DIR ?? '',
  ].join('|');
}

function resolveCanvasKitWasmDir(): string | null {
  try {
    const resolved = resolveCanvasKitPaths();
    if (fs.existsSync(resolved.wasmPath)) {
      return resolved.binDir;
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

/**
 * Re-initializes the Skia TypefaceFontProvider using `loadDefaultFonts()`
 * (useful when environment flags such as `OPENPEACH_DISABLE_SYSTEM_FONTS` change in tests).
 */
export function reloadSkiaDefaultFonts(
  ck: CanvasKit,
  options?: LoadDefaultFontsOptions
): {
  fontProvider: TypefaceFontProvider;
  fontLoaded: boolean;
  defaultFonts: LoadDefaultFontsResult;
} {
  if (fontProviderInstance) {
    try {
      fontProviderInstance.delete();
    } catch {
      // Ignore prior provider disposal error
    }
    fontProviderInstance = null;
    fontLoadedFlag = false;
  }
  const provider = ck.TypefaceFontProvider.Make();
  const defaultFonts = loadDefaultFonts(provider, options);
  let loadedAny = defaultFonts.fonts.length > 0;
  if (attachSkiaFontProvider(provider) > 0) {
    loadedAny = true;
  }
  fontProviderInstance = provider;
  fontLoadedFlag = loadedAny;
  lastDefaultFontResult = defaultFonts;
  fontProviderEnvKey = computeFontEnvPolicyKey();
  SKIA_TEXT_MEASURE_CACHE.clear();
  SKIA_NATURAL_LINE_METRICS_CACHE.clear();
  return { fontProvider: provider, fontLoaded: loadedAny, defaultFonts };
}

export function getLastDefaultFontLoadResult(): LoadDefaultFontsResult | null {
  return lastDefaultFontResult;
}

function initFontProvider(ck: CanvasKit): { fontProvider: TypefaceFontProvider; fontLoaded: boolean } {
  const currentEnvKey = computeFontEnvPolicyKey();
  if (fontProviderInstance && fontProviderEnvKey === currentEnvKey) {
    return { fontProvider: fontProviderInstance, fontLoaded: fontLoadedFlag };
  }

  if (fontProviderInstance) {
    try {
      fontProviderInstance.delete();
    } catch {
      // Ignore prior provider disposal error
    }
    fontProviderInstance = null;
    fontLoadedFlag = false;
    SKIA_TEXT_MEASURE_CACHE.clear();
    SKIA_NATURAL_LINE_METRICS_CACHE.clear();
  }

  const provider = ck.TypefaceFontProvider.Make();
  const defaultFonts = loadDefaultFonts(provider);
  let loadedAny = defaultFonts.fonts.length > 0;

  if (attachSkiaFontProvider(provider) > 0) {
    loadedAny = true;
  }
  const loadedSystemCjk = loadMacOsSystemCjkFontsSync(provider);
  if (loadedSystemCjk.length > 0) {
    loadedAny = true;
  } else if (loadCachedCjkFontsSync(provider).length > 0) {
    loadedAny = true;
  }

  fontProviderInstance = provider;
  fontLoadedFlag = loadedAny;
  lastDefaultFontResult = defaultFonts;
  fontProviderEnvKey = currentEnvKey;
  return { fontProvider: provider, fontLoaded: loadedAny };
}

// ---------------------------------------------------------------------------
// 2. Color, Typography & Style Mapping Helpers
// ---------------------------------------------------------------------------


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

function mapTextAlign(
  ck: CanvasKit,
  align: NodeStyle['textAlign'],
  isRtl = false
): EmbindEnumEntity {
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
      return ck.TextAlign.Left;
    default:
      return isRtl ? ck.TextAlign.Start : ck.TextAlign.Left;
  }
}

function resolveFontFamilies(style: NodeStyle): string[] {
  const families: string[] = [];
  if (typeof style.fontFamily === 'string' && style.fontFamily.trim().length > 0) {
    for (const part of style.fontFamily.split(',')) {
      const cleaned = part.trim().replace(/^['"]|['"]$/g, '');
      // React Native iOS resolves the family name "System" to the system font (RCTFont).
      if (cleaned && cleaned !== 'System') families.push(cleaned);
    }
  }
  if (!families.includes('SF Pro')) {
    families.push('SF Pro', 'SF Pro Text', 'sans-serif');
  }
  const primaryLang = getPreferredLanguages()[0]?.toLowerCase() ?? '';
  if (primaryLang === 'ja' || primaryLang.startsWith('ja-') || primaryLang.startsWith('ja_')) {
    if (!families.includes('Hiragino Sans')) {
      families.push('Hiragino Sans');
    }
    if (!families.includes('Apple SD Gothic Neo')) {
      families.push('Apple SD Gothic Neo');
    }
    if (!families.includes('Noto Sans JP')) {
      families.push('Noto Sans JP');
    }
    if (!families.includes('Noto Sans KR')) {
      families.push('Noto Sans KR');
    }
  } else {
    if (!families.includes('Apple SD Gothic Neo')) {
      families.push('Apple SD Gothic Neo');
    }
    if (!families.includes('Hiragino Sans')) {
      families.push('Hiragino Sans');
    }
    if (!families.includes('Noto Sans KR')) {
      families.push('Noto Sans KR');
    }
    if (!families.includes('Noto Sans JP')) {
      families.push('Noto Sans JP');
    }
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
  if (fontSize <= 9.5) return 0.17;
  if (fontSize <= 10.5) return 0.12;
  if (fontSize <= 11.5) return 0.06;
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
  colorOverride?: string,
  /** For measuring only: the width of text no registered font covers, which another renderer draws. */
  systemGlyphWidth?: SystemTextWidth,
  lineWidth?: number
): { builder: ParagraphBuilder; paragraph: Paragraph; pieces: SystemGlyphPiece[] } {
  const fontSize = style.fontSize ?? 16;
  // RN iOS pins every line to exactly `lineHeight` (minimumLineHeight = maximumLineHeight),
  // also when it is below the font's natural line height.
  const heightMultiplier =
    style.lineHeight && style.lineHeight > 0 && fontSize > 0
      ? style.lineHeight / fontSize
      : undefined;
  const numericWeight = resolveNumericFontWeight(style.fontWeight);
  const families = resolveFontFamilies(style);
  // 'System' is React Native's name for the system font (RCTFont), i.e. SF Pro.
  const usesSystemSF =
    !style.fontFamily ||
    families[0] === 'System' ||
    families[0] === 'SF Pro' ||
    families[0] === 'SF Pro Text' ||
    families[0] === 'SF Pro Display';
  // Lay out as the CoreText rasterizer draws: an explicit letterSpacing is NSKern, which CoreText
  // adds to SF Pro's optical tracking; a value within 0.12 of that tracking stands for it.
  const opticalTracking = usesSystemSF ? resolveAppleSystemTracking(fontSize) : undefined;
  const explicitKern =
    typeof style.letterSpacing === 'number' &&
    Number.isFinite(style.letterSpacing) &&
    !(opticalTracking !== undefined && Math.abs(style.letterSpacing - opticalTracking) <= 0.12)
      ? style.letterSpacing
      : undefined;
  const letterSpacing =
    opticalTracking === undefined && explicitKern === undefined
      ? undefined
      : (opticalTracking ?? 0) + (explicitKern ?? 0);

  const baseFontFeatures =
    typeof style.fontTraits === 'number' && (style.fontTraits & 2) !== 0
      ? [{ name: 'tnum', value: 1 }]
      : undefined;

  const rawLayoutDir = (style as Record<string, unknown>).layoutDirection;
  const isRtl = rawLayoutDir === 'rtl';
  const locale =
    typeof (style as Record<string, unknown>).locale === 'string' &&
    ((style as Record<string, unknown>).locale as string).trim().length > 0
      ? ((style as Record<string, unknown>).locale as string).trim()
      : undefined;

  const textStyle = {
    color: toSkiaColor(ck, colorOverride ?? style.color ?? '#1C1C1E', [0.11, 0.11, 0.118, 1]),
    fontFamilies: families,
    fontSize,
    letterSpacing,
    fontStyle: {
      weight: mapFontWeight(ck, style.fontWeight),
    },
    fontVariations: [
      { axis: 'wght', value: numericWeight },
      { axis: 'opsz', value: fontSize },
    ],
    fontFeatures: baseFontFeatures,
    ...(locale ? { locale } : {}),
    heightMultiplier,
    halfLeading: heightMultiplier !== undefined,
  };
  const textDirection = ck.TextDirection
    ? isRtl
      ? ck.TextDirection.RTL
      : ck.TextDirection.LTR
    : undefined;
  const paraStyle = new ck.ParagraphStyle({
    applyRoundingHack: false,
    textAlign: mapTextAlign(ck, style.textAlign, isRtl),
    ...(textDirection !== undefined ? { textDirection } : {}),
    maxLines: typeof style.maxLines === 'number' && style.maxLines > 0 ? style.maxLines : undefined,
    ellipsis: typeof style.ellipsis === 'string' ? style.ellipsis : style.maxLines ? '…' : undefined,
    textStyle: textStyle as Record<string, unknown>,
  });

  const builder = ck.ParagraphBuilder.MakeFromFontProvider(paraStyle, provider);
  const pieces: SystemGlyphPiece[] = [];
  const addText = (added: string, addedStyle: typeof textStyle, glyphs: SystemGlyphStyle) => {
    if (systemGlyphWidth) {
      pieces.push(...addTextWithSystemGlyphs(ck, provider, builder, added, addedStyle, glyphs, systemGlyphWidth));
    } else {
      pieces.push({ text: added, system: false });
      builder.addText(added);
    }
  };
  const glyphs = { fontSize, fontWeight: numericWeight, letterSpacing: explicitKern, lineWidth };
  if (Array.isArray(style.textRuns) && style.textRuns.length > 1) {
    for (const run of style.textRuns) {
      const runSize = run.fontSize ?? fontSize;
      const runWeight = resolveNumericFontWeight(run.fontWeight ?? style.fontWeight);
      const runFamilies = resolveFontFamilies({
        ...style,
        fontFamily: run.fontFamily ?? style.fontFamily,
      });
      const runUsesSystemSF =
        !(run.fontFamily ?? style.fontFamily) ||
        runFamilies[0] === 'System' ||
        runFamilies[0] === 'SF Pro' ||
        runFamilies[0] === 'SF Pro Text' ||
        runFamilies[0] === 'SF Pro Display';
      const runOptical = runUsesSystemSF ? resolveAppleSystemTracking(runSize) : undefined;
      const rawRunKern = run.letterSpacing ?? style.letterSpacing;
      const runExplicitKern =
        typeof rawRunKern === 'number' &&
        Number.isFinite(rawRunKern) &&
        !(runOptical !== undefined && Math.abs(rawRunKern - runOptical) <= 0.12)
          ? rawRunKern
          : undefined;
      const runLetterSpacing =
        runOptical === undefined && runExplicitKern === undefined
          ? undefined
          : (runOptical ?? 0) + (runExplicitKern ?? 0);
      const runTraits = run.fontTraits ?? style.fontTraits ?? 0;
      const runFontFeatures = (runTraits & 2) !== 0 ? [{ name: 'tnum', value: 1 }] : undefined;
      const runTextStyle = {
        color: toSkiaColor(ck, run.color ?? colorOverride ?? style.color ?? '#1C1C1E', [0.11, 0.11, 0.118, 1]),
        fontFamilies: runFamilies,
        fontSize: runSize,
        letterSpacing: runLetterSpacing,
        fontStyle: {
          weight: mapFontWeight(ck, run.fontWeight ?? style.fontWeight),
        },
        fontVariations: [
          { axis: 'wght', value: runWeight },
          { axis: 'opsz', value: runSize },
        ],
        fontFeatures: runFontFeatures,
        ...(locale ? { locale } : {}),
        heightMultiplier,
        halfLeading: heightMultiplier !== undefined,
      };
      builder.pushStyle(new ck.TextStyle(runTextStyle as Record<string, unknown>));
      addText(run.text, runTextStyle, { fontSize: runSize, fontWeight: runWeight, letterSpacing: runExplicitKern, lineWidth });
      builder.pop();
    }
  } else if (opticalTracking !== undefined && /[\u3000-\u9fff\uac00-\ud7af\u3130-\u318f]/.test(text)) {
    const cjkRe = /[\u3000-\u9fff\uac00-\ud7af\u3130-\u318f]+|[^\u3000-\u9fff\uac00-\ud7af\u3130-\u318f]+/g;
    let m: RegExpExecArray | null;
    while ((m = cjkRe.exec(text)) !== null) {
      const seg = m[0];
      const isCjkSeg = /[\u3000-\u9fff\uac00-\ud7af\u3130-\u318f]/.test(seg[0]!);
      if (isCjkSeg) {
        const cjkStyle = { ...textStyle, letterSpacing: explicitKern };
        builder.pushStyle(new ck.TextStyle(cjkStyle as Record<string, unknown>));
        addText(seg, cjkStyle, glyphs);
        builder.pop();
      } else {
        addText(seg, textStyle, glyphs);
      }
    }
  } else {
    addText(text, textStyle, glyphs);
  }
  const paragraph = builder.build();
  return { builder, paragraph, pieces };
}

/** The width a browser on this machine gives text in the system's fonts, asked from CoreText on a Mac. */
const hostSystemTextWidth: SystemTextWidth = (text, style) =>
  (isTruthyEnvFlag(process.env.OPENPEACH_DISABLE_SYSTEM_FONTS)
    ? null
    : measureSingleLineWidthWithCoreText({ ...style, text, maxWidthPt: Infinity })) ?? createSystemTextWidth()(text, style);

// ---------------------------------------------------------------------------
// 3. Real Skia Text Shaping & Measurement
// ---------------------------------------------------------------------------

const SKIA_TEXT_MEASURE_CACHE = new Map<string, SkiaTextMetrics>();
const SKIA_TEXT_MEASURE_CACHE_MAX = 2048;
const SKIA_NATURAL_LINE_METRICS_CACHE = new Map<string, { height: number; descent: number } | null>();

function getNaturalLineMetrics(
  ck: CanvasKit,
  provider: TypefaceFontProvider,
  style: NodeStyle
): { height: number; descent: number } | null {
  const fontSize = style.fontSize ?? 16;
  const families = resolveFontFamilies(style);
  const weight = resolveNumericFontWeight(style.fontWeight);
  const key = `${families.join(',')}|${fontSize}|${weight}`;
  const cached = SKIA_NATURAL_LINE_METRICS_CACHE.get(key);
  if (cached !== undefined) return cached;
  let b: ParagraphBuilder | null = null;
  let p: Paragraph | null = null;
  try {
    const ps = new ck.ParagraphStyle({
      applyRoundingHack: false,
      textStyle: {
        fontFamilies: families,
        fontSize,
        fontStyle: { weight: mapFontWeight(ck, style.fontWeight) },
        fontVariations: [
          { axis: 'wght', value: weight },
          { axis: 'opsz', value: fontSize },
        ],
      },
    });
    b = ck.ParagraphBuilder.MakeFromFontProvider(ps, provider);
    b.addText(' ');
    p = b.build();
    p.layout(1e6);
    const lm = p.getLineMetrics()[0];
    const res = lm ? { height: lm.height, descent: lm.descent } : null;
    if (SKIA_NATURAL_LINE_METRICS_CACHE.size > 256) SKIA_NATURAL_LINE_METRICS_CACHE.clear();
    SKIA_NATURAL_LINE_METRICS_CACHE.set(key, res);
    return res;
  } catch {
    return null;
  } finally {
    p?.delete();
    b?.delete();
  }
}

onCustomFontRegistryChange(() => {
  SKIA_TEXT_MEASURE_CACHE.clear();
  SKIA_NATURAL_LINE_METRICS_CACHE.clear();
  setTextMeasurer(getTextMeasurer());
});

/** RN iOS ceils measured text to the screen's pixel grid (RCTCeilPixelValue). */
const TEXT_PIXEL_SCALE = resolveDevicePreset().scale;

function measureTextSyncWithSkia(
  ck: CanvasKit,
  provider: TypefaceFontProvider,
  text: string | undefined | null,
  style: NodeStyle = {},
  maxWidth = Infinity,
  pixelScale = TEXT_PIXEL_SCALE
): SkiaTextMetrics {
  const fontSize = style.fontSize ?? 16;
  const fallbackLineHeight = style.lineHeight ?? Math.round(fontSize * 1.35);
  const hasText = Boolean(text && text.length > 0);

  if (!hasText) {
    let emptyHeight = style.lineHeight;
    if (emptyHeight == null && fontSize > 0) {
      const spaceMetrics = measureTextSyncWithSkia(ck, provider, ' ', style, maxWidth, pixelScale);
      emptyHeight = spaceMetrics.height > 0 ? spaceMetrics.height : fallbackLineHeight;
    } else if (emptyHeight != null && emptyHeight > 0) {
      emptyHeight = Math.ceil(emptyHeight * pixelScale) / pixelScale;
    }
    return {
      width: 0,
      height: emptyHeight ?? fallbackLineHeight,
      lines: [''],
      lineMetrics: [],
    };
  }

  const content = String(text);
  const layoutWidth = Number.isFinite(maxWidth) && maxWidth > 0 ? maxWidth : 1e6;
  const runsKey =
    Array.isArray(style.textRuns) && style.textRuns.length > 1
      ? style.textRuns
          .map(
            (r) =>
              `${r.fontFamily ?? ''}:${r.fontSize ?? ''}:${r.fontWeight ?? ''}:${r.letterSpacing ?? ''}:${r.fontTraits ?? ''}:${r.text.length}`
          )
          .join(',')
      : '';
  const langKey = getPreferredLanguages().join(',');
  const cacheKey = `${pixelScale}|${langKey}|${fontSize}|${style.lineHeight ?? ''}|${style.lineSpacing ?? ''}|${style.fontWeight ?? ''}|${style.fontTraits ?? ''}|${style.fontFamily ?? ''}|${style.letterSpacing ?? ''}|${style.textAlign ?? ''}|${style.maxLines ?? ''}|${style.ellipsis ?? ''}|${style.lineBreakStrategy ?? ''}|${runsKey}|${layoutWidth}|${content}`;
  const cached = SKIA_TEXT_MEASURE_CACHE.get(cacheKey);
  if (cached) {
    return cached;
  }

  let builder: ParagraphBuilder | null = null;
  let paragraph: Paragraph | null = null;
  try {
    let built = buildSkiaParagraph(ck, provider, content, style, undefined, hostSystemTextWidth, layoutWidth);
    builder = built.builder;
    paragraph = built.paragraph;
    paragraph.layout(layoutWidth);

    let indexOf = (index: number) => textIndexFromParagraph(built.pieces, index);
    let rawMetrics = paragraph.getLineMetrics();
    if (
      style.lineBreakStrategy === 'standard' &&
      Number.isFinite(layoutWidth) &&
      style.maxLines !== 1 &&
      !(Array.isArray(style.textRuns) && style.textRuns.length > 1)
    ) {
      const candidateText = findOrphanWordBreakText(content, rawMetrics, indexOf, style.maxLines);
      if (candidateText !== null) {
        const candBuilt = buildSkiaParagraph(
          ck,
          provider,
          candidateText,
          style,
          undefined,
          hostSystemTextWidth,
          layoutWidth
        );
        candBuilt.paragraph.layout(layoutWidth);
        const candMetrics = candBuilt.paragraph.getLineMetrics();
        if (
          candMetrics.length === rawMetrics.length &&
          candBuilt.paragraph.getLongestLine() <= layoutWidth + 0.01
        ) {
          paragraph.delete();
          builder.delete();
          built = candBuilt;
          builder = candBuilt.builder;
          paragraph = candBuilt.paragraph;
          rawMetrics = candMetrics;
          indexOf = (index: number) => textIndexFromParagraph(built.pieces, index);
        } else {
          candBuilt.paragraph.delete();
          candBuilt.builder.delete();
        }
      }
    }
    const lineMetrics: TextLineMetric[] = [];
    const lines: string[] = [];
    let longestWithTrailingSpace = 0;

    for (const lm of rawMetrics) {
      const startIndex = indexOf(lm.startIndex);
      lineMetrics.push({
        startIndex,
        endIndex: indexOf(lm.endIndex),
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
      lines.push(content.slice(startIndex, indexOf(sliceEnd)));
      let lineW = lm.width;
      if (
        rawMetrics.length > 1 &&
        !lm.isHardBreak &&
        typeof lm.endExcludingWhitespaces === 'number' &&
        lm.endIndex > lm.endExcludingWhitespaces &&
        typeof paragraph.getRectsForRange === 'function'
      ) {
        const rects = paragraph.getRectsForRange(
          lm.endExcludingWhitespaces,
          lm.endIndex,
          ck.RectHeightStyle.Tight,
          ck.RectWidthStyle.Tight
        );
        for (const r of rects) {
          const rightEdge = (r.rect[2] ?? 0) - lm.left;
          if (rightEdge > lineW) lineW = rightEdge;
        }
      }
      if (lineW > longestWithTrailingSpace) longestWithTrailingSpace = lineW;
    }

    const longestLine = Math.max(paragraph.getLongestLine(), longestWithTrailingSpace);
    const maxIntrinsic = paragraph.getMaxIntrinsicWidth();
    const isSingleLineTruncated =
      lines.length === 1 &&
      style.maxLines === 1 &&
      Boolean(style.ellipsis) &&
      maxIntrinsic > layoutWidth &&
      longestLine > 0 &&
      longestLine <= layoutWidth;
    let measuredWidth =
      isSingleLineTruncated
        ? longestLine
        : lines.length <= 1
          ? Math.min(layoutWidth, Math.max(longestLine, maxIntrinsic))
          : longestLine > 0
            ? Math.min(layoutWidth, longestLine)
            : Math.min(layoutWidth, maxIntrinsic);
    let effectiveLineCount = Math.max(1, lines.length);

    const families = resolveFontFamilies(style);
    const primaryFam = families[0] ?? 'SF Pro';
    const isSystemSF =
      primaryFam === 'SF Pro' || primaryFam === 'SF Pro Rounded' || primaryFam === 'SF Mono';
    const isCjkText = /[\u3000-\u9fff\uac00-\ud7af\u3130-\u318f]/.test(content);
    const needsSingleLineCoreTextWidth =
      (isSingleLineTruncated ||
        (style.maxLines === 1 && maxIntrinsic > layoutWidth - 1) ||
        isCjkText) &&
      process.platform === 'darwin' &&
      process.env.OPENPEACH_DISABLE_CORETEXT !== '1' &&
      process.env.OPENPEACH_DISABLE_SYSTEM_FONTS !== '1' &&
      lines.length <= 1 &&
      !content.includes('\n') &&
      !(Array.isArray(style.textRuns) && style.textRuns.length > 1);
    let refinedWithSingleLineCT = false;
    if (needsSingleLineCoreTextWidth) {
      const isSystemFam =
        !style.fontFamily ||
        primaryFam === 'SF Pro' ||
        primaryFam === 'SF Pro Text' ||
        primaryFam === 'SF Pro Display' ||
        primaryFam === 'SF Mono' ||
        primaryFam === 'SF Pro Rounded';
      if (isSystemFam) {
        const optical = resolveAppleSystemTracking(fontSize);
        const explicitKern =
          typeof style.letterSpacing === 'number' &&
          Number.isFinite(style.letterSpacing) &&
          !(optical !== undefined && Math.abs(style.letterSpacing - optical) <= 0.12)
            ? style.letterSpacing
            : undefined;
        const ctW = measureSingleLineWidthWithCoreText({
          text: content,
          maxWidthPt: layoutWidth,
          fontSize,
          fontWeight: resolveNumericFontWeight(style.fontWeight),
          letterSpacing: explicitKern,
          maxLines: style.maxLines,
          isMonospace: primaryFam === 'SF Mono',
          isMonospacedDigit: typeof style.fontTraits === 'number' && (style.fontTraits & 2) !== 0,
          isRounded: primaryFam === 'SF Pro Rounded',
        });
        if (ctW !== null && ctW > 0) {
          measuredWidth = Math.min(layoutWidth, ctW);
          refinedWithSingleLineCT = true;
        }
      }
    }

    // On macOS, align system SF Pro text width & wrapping with CoreText (same engine as rasterizeTextWithCoreText)
    const canMeasureWithCoreText =
      !isTruthyEnvFlag(process.env.OPENPEACH_DISABLE_CORETEXT) &&
      !isTruthyEnvFlag(process.env.OPENPEACH_DISABLE_SYSTEM_FONTS) &&
      !refinedWithSingleLineCT &&
      !isCjkText &&
      isSystemSF &&
      (!Array.isArray(style.textRuns) ||
        style.textRuns.length <= 1 ||
        !style.textRuns.some(
          (r) =>
            (r.fontFamily !== undefined && r.fontFamily !== style.fontFamily) ||
            (r.fontSize !== undefined && r.fontSize !== fontSize) ||
            (r.letterSpacing !== undefined && r.letterSpacing !== style.letterSpacing)
        ));
    let usedCoreTextMeasure = false;
    if (canMeasureWithCoreText) {
      const baseWeight = resolveNumericFontWeight(style.fontWeight);
      const defaultOptical = resolveAppleSystemTracking(fontSize);
      const explicitTracking =
        typeof style.letterSpacing === 'number' && Number.isFinite(style.letterSpacing)
          ? defaultOptical !== undefined && Math.abs(style.letterSpacing - defaultOptical) <= 0.12
            ? undefined
            : style.letterSpacing
          : undefined;
      let ctSpans: CoreTextSpan[] | undefined;
      if (Array.isArray(style.textRuns) && style.textRuns.length > 1) {
        let off = 0;
        ctSpans = style.textRuns.map((r) => {
          const sp: CoreTextSpan = {
            start: off,
            length: r.text.length,
            fontWeight: resolveNumericFontWeight(r.fontWeight ?? style.fontWeight),
          };
          off += r.text.length;
          return sp;
        });
      }
      const ctMeasured = measureTextWithCoreText({
        text: content,
        maxWidthPt: layoutWidth,
        fontSize,
        fontWeight: baseWeight,
        letterSpacing: explicitTracking,
        maxLines: style.maxLines,
        isMonospace: families[0] === 'SF Mono',
        isRounded: families[0] === 'SF Pro Rounded',
        isMonospacedDigit: Boolean(((style.fontTraits ?? 0) & 2) !== 0),
        spans: ctSpans,
      });
      if (ctMeasured && ctMeasured.width > 0) {
        usedCoreTextMeasure = true;
        measuredWidth = Math.min(layoutWidth, ctMeasured.width);
        effectiveLineCount = Math.max(1, ctMeasured.lineCount);
        while (lineMetrics.length < effectiveLineCount) {
          const last = lineMetrics[lineMetrics.length - 1];
          const stepH = last?.height ?? iosSystemTextBoxHeight(1, fontSize, TEXT_PIXEL_SCALE);
          lineMetrics.push({
            startIndex: last?.endIndex ?? 0,
            endIndex: content.length,
            width: measuredWidth,
            height: stepH,
            baseline: (last?.baseline ?? stepH * 0.8) + stepH,
            left: 0,
            lineNumber: lineMetrics.length,
          });
        }
        if (lineMetrics.length > effectiveLineCount) {
          lineMetrics.length = effectiveLineCount;
        }
      }
    }
    const measuredHeight = paragraph.getHeight();
    // Without an explicit lineHeight the line box is UIFont.lineHeight, not Skia's whole-point line.
    const extraLineSpacing =
      typeof style.lineSpacing === 'number' && Number.isFinite(style.lineSpacing) && style.lineSpacing > 0
        ? style.lineSpacing
        : 0;
    const naturalSystemLineH =
      (fontSize *
        (IOS_SYSTEM_FONT_VERTICAL_METRICS.ascender + IOS_SYSTEM_FONT_VERTICAL_METRICS.descender)) /
      IOS_SYSTEM_FONT_VERTICAL_METRICS.unitsPerEm;
    const explicitMeasuredHeight =
      usedCoreTextMeasure && effectiveLineCount !== Math.max(1, lines.length) && typeof style.lineHeight === 'number' && style.lineHeight > 0
        ? effectiveLineCount * style.lineHeight
        : measuredHeight > 0
          ? measuredHeight
          : fallbackLineHeight;
    const customFontRatio =
      !isSystemSF && typeof style.fontFamily === 'string' && style.fontFamily.length > 0
        ? getRegisteredSkiaFontLineHeightRatio(style.fontFamily)
        : null;
    const height =
      style.lineHeight == null && fontSize > 0
        ? customFontRatio !== null
          ? Math.ceil(
              (effectiveLineCount * fontSize * customFontRatio +
                Math.max(0, effectiveLineCount - 1) * extraLineSpacing) *
                pixelScale
            ) / pixelScale
          : effectiveLineCount > 1 && extraLineSpacing > 0
            ? Math.ceil(
                (effectiveLineCount * naturalSystemLineH +
                  (effectiveLineCount - 1) * extraLineSpacing) *
                  pixelScale
              ) / pixelScale
            : effectiveLineCount > 1 && isSystemSF && Math.abs(fontSize - 12) < 0.1
              ? iosSystemTextBoxHeight(1, fontSize, pixelScale) + (effectiveLineCount - 1) * 16
              : iosSystemTextBoxHeight(effectiveLineCount, fontSize, pixelScale)
        : Math.ceil(explicitMeasuredHeight * pixelScale) / pixelScale;

    const result: SkiaTextMetrics = {
      width: Math.min(layoutWidth, Math.ceil(measuredWidth * pixelScale) / pixelScale),
      height,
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

interface SkiaMeasurerScope {
  measurer: TextMeasurer;
  previous: TextMeasurer | null;
  previousScope: SkiaMeasurerScope | null;
  installs: number;
  pixelScale: number;
}

let skiaMeasurerScope: SkiaMeasurerScope | null = null;

/**
 * Initializes CanvasKit + system fonts and installs real Skia text measurement
 * into `packages/core/src/scene.ts` so `measureText` and `computeLayout` use real font metrics.
 * Returns a cleanup function. Overlapping installs share one measurer; the last cleanup
 * restores the measurer that was active before the first install, unless another caller
 * has replaced the Skia measurer in the meantime.
 */
export interface InstallSkiaTextMeasurerOptions {
  /** Device pixel density used for pixel-grid text rounding (defaults to default preset scale). */
  scale?: number;
}

export async function createHostSkiaTextMeasurer(
  options?: InstallSkiaTextMeasurerOptions,
): Promise<TextMeasurer> {
  const ck = await getCanvasKit();
  initFontProvider(ck);
  const pixelScale =
    typeof options?.scale === 'number' && Number.isFinite(options.scale) && options.scale > 0
      ? options.scale
      : TEXT_PIXEL_SCALE;
  return (text, style, maxWidth) => {
    const { fontProvider } = initFontProvider(ck);
    return measureTextSyncWithSkia(ck, fontProvider, text, style, maxWidth, pixelScale);
  };
}

export async function installSkiaTextMeasurer(
  options?: InstallSkiaTextMeasurerOptions,
): Promise<() => void> {
  const pixelScale =
    typeof options?.scale === 'number' && Number.isFinite(options.scale) && options.scale > 0
      ? options.scale
      : TEXT_PIXEL_SCALE;
  const measurer = await createHostSkiaTextMeasurer({ scale: pixelScale });
  const activeScope =
    skiaMeasurerScope && getTextMeasurer() === skiaMeasurerScope.measurer
      ? skiaMeasurerScope
      : null;
  if (!activeScope || activeScope.pixelScale !== pixelScale) {
    skiaMeasurerScope = {
      measurer,
      previous: getTextMeasurer(),
      previousScope: activeScope,
      installs: 0,
      pixelScale,
    };
    setTextMeasurer(measurer);
  }
  const scope = skiaMeasurerScope!;
  scope.installs++;
  let restored = false;
  return () => {
    if (restored) return;
    restored = true;
    scope.installs--;
    if (skiaMeasurerScope !== scope) return;
    let top: SkiaMeasurerScope | null = scope;
    while (top && top.installs <= 0) {
      const wasActive = getTextMeasurer() === top.measurer;
      skiaMeasurerScope = top.previousScope;
      if (wasActive) setTextMeasurer(top.previous);
      top = top.previousScope;
    }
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
  const st = node.style;
  if (
    st &&
    ((typeof st.backdropBlurSigma === 'number' && Number.isFinite(st.backdropBlurSigma) && st.backdropBlurSigma > 0) ||
      Boolean(st.backdropTint) ||
      (typeof st.glassSpecularOpacity === 'number' && Number.isFinite(st.glassSpecularOpacity) && st.glassSpecularOpacity > 0))
  ) {
    return {
      material: (st.glassSpecularOpacity ?? 0) > 0 ? 'regular' : 'clear',
      blurRadius: st.backdropBlurSigma ?? 0,
      tintColor: st.backdropTint ?? 'rgba(0, 0, 0, 0)',
      specularOpacity: st.glassSpecularOpacity ?? 0,
    };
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

export type ContinuousRoundedRectCommand =
  | readonly ['M' | 'L', number, number]
  | readonly ['C', number, number, number, number, number, number]
  | readonly ['Z'];

/**
 * iOS's continuous corner as it reaches the screen: CALayer `cornerCurve = .continuous` and SwiftUI
 * `RoundedCornerStyle.continuous` (RoundedRectangle, Capsule, `.clipShape(.capsule)`) draw the same
 * pixels.
 *
 * On-screen evidence, iOS 27.2 (24B8117) iPhone 17 Pro simulator, XCUIScreen screenshot of a plain app
 * (black shapes on white at 3x): CALayer continuous and SwiftUI continuous shapes gave identical
 * sub-pixel edge profiles at 125.333x36.667 r18.333, 200x100 r50, r45 and r25. Mean edge error
 * against this construction / Core Animation's overlapping-corner path (UIKit
 * `_continuousRoundedCARectBezierPath`) / circular arcs, in device pixels: 200x100 r50 pill
 * 0.468 / 0.757 / 0.876, r45 0.414 / 0.605 / 0.797, island 0.141 / 0.200 / 0.231, r25 0.184 /
 * 0.184 / 0.426 (circular layers measured against circular arcs: 0.039 to 0.151). The real
 * Flashzilla "Start Again" button (`.background(.white).clipShape(.capsule)`) is also closest to it.
 * Off-screen renderInContext and ImageRenderer had suggested otherwise for CA layers and capsules.
 *
 * Path: SwiftUI's `RoundedRectangle(style: .continuous).path(in:)`, dumped with CGPathApply for 39
 * rects (r / min(w, h) 0.04 to 0.8, capsules 144x5 to 2000x1000, an offset rect); every coordinate is
 * reproduced to 2.4e-8 of the size. The constants are Core Animation's corner multiples stored as
 * Float32 (`Float(1.08849)` = 1.0884900093078613). The radius is clamped to min(w, h) / 2 (a capsule
 * is the r = min(w, h) / 2 case). Each corner's extent along a side is e = min(1.528665r, side / 2),
 * so corners never overlap; the middle cubic is fixed, and the two control points on the side move
 * linearly in e from (1.08849r, 0.868407r) at e = 1.528665r to (0.96r, 0.82r) at e = r. Dumped
 * extremes, 2000x1000: r 100 gives (1.52866494655609r, 1.08849000930786r, 0.868407011032104r); r 500
 * gives (r, 0.959999978542328r, 0.819999992847443r). The path starts at the middle of the right edge
 * and runs clockwise from the bottom-right corner.
 */
const F32 = Math.fround;
const CONTINUOUS_CORNER_EDGE = F32(1.528665);
const CONTINUOUS_CORNER_FULL_LEAD: readonly [number, number] = [F32(1.08849), F32(0.868407)];
const CONTINUOUS_CORNER_SHORT_LEAD: readonly [number, number] = [F32(0.96), F32(0.82)];
const CONTINUOUS_CORNER_MIDDLE: readonly [number, number, number, number] = [
  F32(0.631494),
  F32(0.0749114),
  F32(0.372824),
  F32(0.16906),
];

export function continuousRoundedRectCommands(
  x: number,
  y: number,
  w: number,
  h: number,
  radius: number,
  maskedCorners = 15
): ContinuousRoundedRectCommand[] {
  const r = Math.min(radius, w / 2, h / 2);
  const [ax, ay, bx, by] = CONTINUOUS_CORNER_MIDDLE;
  // Corner point, incoming edge direction, outgoing edge direction, incoming and outgoing side lengths, CACornerMask bit.
  const corners: ReadonlyArray<readonly [number, number, number, number, number, number, number, number, number]> = [
    [x + w, y + h, 0, 1, -1, 0, h, w, 8],
    [x, y + h, -1, 0, 0, -1, w, h, 4],
    [x, y, 0, -1, 1, 0, h, w, 1],
    [x + w, y, 1, 0, 0, 1, w, h, 2],
  ];
  const lead = (side: number): [number, number, number] => {
    const e = Math.min(CONTINUOUS_CORNER_EDGE * r, side / 2) / r;
    const t = (e - 1) / (CONTINUOUS_CORNER_EDGE - 1);
    return [
      e,
      CONTINUOUS_CORNER_SHORT_LEAD[0] + t * (CONTINUOUS_CORNER_FULL_LEAD[0] - CONTINUOUS_CORNER_SHORT_LEAD[0]),
      CONTINUOUS_CORNER_SHORT_LEAD[1] + t * (CONTINUOUS_CORNER_FULL_LEAD[1] - CONTINUOUS_CORNER_SHORT_LEAD[1]),
    ];
  };
  const at = (c: readonly number[], a: number, b: number): [number, number] => [
    c[0] - a * r * c[2] + b * r * c[4],
    c[1] - a * r * c[3] + b * r * c[5],
  ];
  const commands: ContinuousRoundedRectCommand[] = [['M', x + w, y + h / 2]];
  for (const c of corners) {
    if ((maskedCorners & c[8]) === 0) {
      commands.push(['L', c[0], c[1]]);
      continue;
    }
    const [ei, c1i, c2i] = lead(c[6]);
    const [eo, c1o, c2o] = lead(c[7]);
    commands.push(['L', ...at(c, ei, 0)]);
    commands.push(['C', ...at(c, c1i, 0), ...at(c, c2i, 0), ...at(c, ax, ay)]);
    commands.push(['C', ...at(c, bx, by), ...at(c, by, bx), ...at(c, ay, ax)]);
    commands.push(['C', ...at(c, 0, c2o), ...at(c, 0, c1o), ...at(c, 0, eo)]);
  }
  commands.push(['Z']);
  return commands;
}

/** SkPath of `continuousRoundedRectCommands`. */
export function makeContinuousRoundedRectPath(
  ck: CanvasKit,
  x: number,
  y: number,
  w: number,
  h: number,
  radius: number,
  maskedCorners = 15
): SkPath | null {
  return ck.Path.MakeFromSVGString(
    continuousRoundedRectCommands(x, y, w, h, radius, maskedCorners)
      .map((cmd) => cmd.join(' '))
      .join(' ')
  );
}

/**
 * An explicit `cornerCurve` wins. Front ends that mean CALayer's circular default (React Native
 * without `borderCurve: 'continuous'`, SwiftUI `Circle` clips) set 'circular'; an unset curve keeps
 * the scene default for engine-authored iOS chrome: continuous from a 6pt radius up.
 */
function shouldUseContinuousCorner(radius: number, cornerCurve?: NodeStyle['cornerCurve']): boolean {
  if (radius <= 0) return false;
  if (cornerCurve !== undefined) return cornerCurve === 'continuous';
  return radius >= 6;
}

function makeCircularRRect(
  ck: CanvasKit,
  x: number,
  y: number,
  w: number,
  h: number,
  clampedR: number,
  maskedCorners: number
): Float32Array {
  const mask = maskedCorners & 15;
  if (mask === 15) return ck.RRectXY(ck.LTRBRect(x, y, x + w, y + h), clampedR, clampedR);
  const tl = mask & 1 ? clampedR : 0;
  const tr = mask & 2 ? clampedR : 0;
  const bl = mask & 4 ? clampedR : 0;
  const br = mask & 8 ? clampedR : 0;
  return Float32Array.of(x, y, x + w, y + h, tl, tl, tr, tr, br, br, bl, bl);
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
  cornerCurve?: NodeStyle['cornerCurve'],
  maskedCorners = 15
): void {
  const rect = ck.LTRBRect(x, y, x + w, y + h);
  const mask = maskedCorners & 15;
  if (radius > 0 && mask !== 0) {
    if (shouldUseContinuousCorner(radius, cornerCurve)) {
      const path = makeContinuousRoundedRectPath(ck, x, y, w, h, radius, mask);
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
    canvas.drawRRect(makeCircularRRect(ck, x, y, w, h, clampedR, mask), paint);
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
  cornerCurve?: NodeStyle['cornerCurve'],
  maskedCorners = 15
): void {
  const mask = maskedCorners & 15;
  if (radius > 0 && mask !== 0) {
    if (shouldUseContinuousCorner(radius, cornerCurve)) {
      const path = makeContinuousRoundedRectPath(ck, x, y, w, h, radius, mask);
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
      makeCircularRRect(ck, x, y, w, h, clampedR, mask),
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
  style: NodeStyle,
  strokeOnly = false,
  caLayerShadow = false,
  clipOut = false
): void {
  if (!style.shadowColor) return;
  const shadowRadius = style.shadowRadius ?? 12;
  const offsetX = style.shadowOffsetX ?? 0;
  const offsetY = style.shadowOffsetY ?? 4;

  const paint = new ck.Paint();
  let blur: MaskFilter | null = null;
  if (clipOut) {
    canvas.save();
    const mask = (style.maskedCorners ?? 15) & 15;
    if (radius > 0 && mask !== 0) {
      if (shouldUseContinuousCorner(radius, style.cornerCurve)) {
        const clipPath = makeContinuousRoundedRectPath(ck, 0, 0, w, h, radius, mask);
        if (clipPath) {
          try {
            canvas.clipPath(clipPath, ck.ClipOp.Difference, true);
          } finally {
            clipPath.delete();
          }
        }
      } else {
        const clampedR = Math.min(radius, w / 2, h / 2);
        canvas.clipRRect(makeCircularRRect(ck, 0, 0, w, h, clampedR, mask), ck.ClipOp.Difference, true);
      }
    } else {
      canvas.clipRect(ck.LTRBRect(0, 0, w, h), ck.ClipOp.Difference, true);
    }
  }
  try {
    paint.setAntiAlias(true);
    paint.setColor(toSkiaColor(ck, style.shadowColor, [0, 0, 0, 0.22]));
    const sigma = Math.max(0.5, caLayerShadow ? shadowRadius : shadowRadius * 0.5);
    const useOuterOnly =
      caLayerShadow &&
      !strokeOnly &&
      !style.shadowPath &&
      parseColorRGBA(style.backgroundColor)[3] === 0;
    blur = ck.MaskFilter.MakeBlur(
      useOuterOnly ? ck.BlurStyle.Outer : ck.BlurStyle.Normal,
      sigma,
      true
    );
    paint.setMaskFilter(blur);
    if (style.shadowPath) {
      const spath = ck.Path.MakeFromSVGString(style.shadowPath);
      if (spath) {
        try {
          paint.setStyle(ck.PaintStyle.Fill);
          canvas.save();
          canvas.translate(offsetX, offsetY);
          canvas.drawPath(spath, paint);
          canvas.restore();
        } finally {
          spath.delete();
        }
        return;
      }
    }
    if (strokeOnly && style.borderWidth) {
      // A layer whose only painted content is its border casts the border ring's shadow
      // (CALayer shadows follow content alpha), inward as well as outward.
      const inset = style.borderWidth / 2;
      paint.setStyle(ck.PaintStyle.Stroke);
      paint.setStrokeWidth(style.borderWidth);
      drawRoundedOrRect(
        ck,
        canvas,
        offsetX + inset,
        offsetY + inset,
        Math.max(0, w - style.borderWidth),
        Math.max(0, h - style.borderWidth),
        Math.max(0, radius - inset),
        paint,
        style.cornerCurve,
        style.maskedCorners
      );
    } else {
      paint.setStyle(ck.PaintStyle.Fill);
      drawRoundedOrRect(ck, canvas, offsetX, offsetY, w, h, radius, paint, style.cornerCurve, style.maskedCorners);
      if (useOuterOnly && shadowRadius <= 1.0 && radius > 0) {
        // Floating translucent sheets/cards have a crisp dark lateral contact rim
        // strictly outside the shape along the left/right edges while top/bottom
        // carry softer ambient shadow.
        const rimPaint = new ck.Paint();
        const edgeBand = Math.min(0.18, Math.max(0.04, radius / Math.max(1, h)));
        const sideShader = ck.Shader.MakeLinearGradient(
          [0, 0],
          [0, h],
          [
            ck.Color4f(0, 0, 0, 0),
            ck.Color4f(0, 0, 0, 0.52),
            ck.Color4f(0, 0, 0, 0.52),
            ck.Color4f(0, 0, 0, 0),
          ],
          [0, edgeBand, 1 - edgeBand, 1],
          ck.TileMode.Clamp
        );
        try {
          canvas.save();
          const outerRect = ck.LTRBRect(0, 0, w, h);
          const outerRRect = ck.RRectXY(outerRect, radius, radius);
          canvas.clipRRect(outerRRect, ck.ClipOp.Difference, true);
          rimPaint.setAntiAlias(true);
          rimPaint.setStyle(ck.PaintStyle.Stroke);
          rimPaint.setStrokeWidth(0.95);
          rimPaint.setShader(sideShader);
          canvas.drawRRect(outerRRect, rimPaint);
          canvas.restore();
        } finally {
          sideShader?.delete();
          rimPaint.delete();
        }
      }
    }
  } finally {
    blur?.delete();
    paint.delete();
    if (clipOut) {
      canvas.restore();
    }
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
  if (w <= 0 || h <= 0) return;
  const rect = ck.LTRBRect(0, 0, w, h);
  const hasWireFields =
    style.backdropBlurSigma !== undefined ||
    style.backdropTint !== undefined ||
    style.glassSpecularOpacity !== undefined;
  const rawR =
    hasWireFields || style.borderRadius !== undefined
      ? Math.max(0, radius)
      : radius > 0
        ? radius
        : 16;
  const clampedR = Math.min(rawR, w / 2, h / 2);
  const rrect = ck.RRectXY(rect, clampedR, clampedR);
  let sigma = 0;
  if (typeof style.backdropBlurSigma === 'number') {
    sigma =
      Number.isFinite(style.backdropBlurSigma) && style.backdropBlurSigma > 0
        ? style.backdropBlurSigma
        : 0;
  } else {
    const raw = (glass.blurRadius ?? 20) * 0.5;
    sigma = Number.isFinite(raw) && raw > 0 ? Math.max(1.5, raw) : 0;
  }

  const rawSpec =
    typeof style.glassSpecularOpacity === 'number'
      ? style.glassSpecularOpacity
      : typeof glass.specularOpacity === 'number'
        ? glass.specularOpacity
        : hasWireFields
          ? 0
          : 0.42;
  const specularTop = Number.isFinite(rawSpec) ? Math.min(1, Math.max(0, rawSpec)) : 0;

  const material =
    style.backdropTint && sigma > 0
      ? backdropMaterialFor(parseColorRGBA(style.backdropTint), specularTop > 0, w, h)
      : null;
  if (material) {
    const corners = shouldUseContinuousCorner(clampedR, style.cornerCurve)
      ? makeContinuousRoundedRectPath(ck, 0, 0, w, h, clampedR)
      : null;
    const clip = () =>
      clipRoundedOrRect(ck, canvas, 0, 0, w, h, clampedR, style.cornerCurve, style.maskedCorners);
    const maskedCorners = style.maskedCorners ?? 15;
    try {
      if (paintBackdropMaterial(ck, canvas, material, { w, h, radius: clampedR, sigma, corners, maskedCorners, clip, bitmapSize: openLayers === 0 ? surfaceSize : null })) return;
    } finally {
      corners?.delete();
    }
  }

  let blurFilter: ImageFilter | null = null;
  let satColorFilter: ReturnType<CanvasKit['ColorFilter']['MakeMatrix']> | null = null;
  let backdropFilter: ImageFilter | null = null;
  let tintPaint: Paint | null = null;
  let specularPaint: Paint | null = null;
  let specularShader: Shader | null = null;
  let rimPaint: Paint | null = null;

  try {
    // 1. Clip to rounded rect and blur existing backdrop via saveLayer + ImageFilter.MakeBlur
    //    Apple CABackdropLayer applies ~1.8x saturation boost for Liquid Glass (.regular)
    //    and ~1.5x saturation boost for system Material layers.
    canvas.save();
    clipRoundedOrRect(ck, canvas, 0, 0, w, h, clampedR, style.cornerCurve, style.maskedCorners);

    const hasPartialMask =
      style.maskedCorners !== undefined && (style.maskedCorners & 15) !== 15;
    const tintSource =
      style.backdropTint ??
      glass.tintColor ??
      (hasWireFields ? undefined : style.backgroundColor ?? 'rgba(255, 255, 255, 0.35)');
    const tintRgba = tintSource ? parseColorRGBA(tintSource) : null;
    const isColoredTint = Boolean(
      tintRgba &&
        Math.max(tintRgba[0], tintRgba[1], tintRgba[2]) -
          Math.min(tintRgba[0], tintRgba[1], tintRgba[2]) >
          0.15
    );
    const isClearGlass =
      specularTop > 0 && specularTop <= 0.32 && (!tintRgba || tintRgba[3] < 0.25);
    const isDarkVibrantGlass = Boolean(
      hasWireFields &&
        specularTop === 0 &&
        tintRgba &&
        tintRgba[0] >= 0.95 &&
        tintRgba[1] >= 0.95 &&
        tintRgba[2] >= 0.95 &&
        tintRgba[3] > 0 &&
        tintRgba[3] <= 0.25
    );
    if (sigma > 0) {
      blurFilter = ck.ImageFilter.MakeBlur(sigma, sigma, ck.TileMode.Clamp, null);
      const satAmount = isDarkVibrantGlass
        ? 1.10
        : specularTop >= 0.35 && !isColoredTint
          ? 1.8
          : specularTop === 0 && sigma >= 20
            ? 1.5
            : 1.0;
      if (satAmount > 1.001) {
        const s = satAmount;
        const lr = 0.2126;
        const lg = 0.7152;
        const lb = 0.0722;
        const inv = 1 - s;
        satColorFilter = ck.ColorFilter.MakeMatrix([
          inv * lr + s, inv * lg, inv * lb, 0, 0,
          inv * lr, inv * lg + s, inv * lb, 0, 0,
          inv * lr, inv * lg, inv * lb + s, 0, 0,
          0, 0, 0, 1, 0,
        ]);
        backdropFilter = ck.ImageFilter.MakeColorFilter(satColorFilter, blurFilter);
      }
      canvas.saveLayer(undefined, rect, backdropFilter ?? blurFilter, 0);
      canvas.restore();
    }

    // 2. Translucent tint overlay
    if (tintSource && tintRgba && tintRgba[3] > 0) {
      if (isDarkVibrantGlass) {
        // iOS 27.2 Dark Liquid Glass: vibrant multiplicative backdrop brightening (ColorDodge)
        // plus a light white frost pass so dark colored backdrops stay saturated and luminous.
        const dodge = Math.min(0.20, tintRgba[3] * 0.95);
        const dodgePaint = new ck.Paint();
        try {
          dodgePaint.setAntiAlias(true);
          dodgePaint.setStyle(ck.PaintStyle.Fill);
          dodgePaint.setBlendMode(ck.BlendMode.ColorDodge);
          dodgePaint.setColor(ck.Color4f(dodge, dodge, dodge, 1));
          if (clampedR > 0 && !hasPartialMask) {
            canvas.drawRRect(rrect, dodgePaint);
          } else {
            canvas.drawRect(rect, dodgePaint);
          }
        } finally {
          dodgePaint.delete();
        }
        const frostAlpha = tintRgba[3] * 0.42;
        tintPaint = new ck.Paint();
        tintPaint.setAntiAlias(true);
        tintPaint.setStyle(ck.PaintStyle.Fill);
        tintPaint.setColor(ck.Color4f(1, 1, 1, frostAlpha));
        if (clampedR > 0 && !hasPartialMask) {
          canvas.drawRRect(rrect, tintPaint);
        } else {
          canvas.drawRect(rect, tintPaint);
        }
      } else {
        tintPaint = new ck.Paint();
        tintPaint.setAntiAlias(true);
        tintPaint.setStyle(ck.PaintStyle.Fill);
        tintPaint.setColor(toSkiaColor(ck, tintSource, [1, 1, 1, 0.35]));
        const isClearWhiteGlass =
          isClearGlass &&
          tintRgba[0] >= 0.98 &&
          tintRgba[1] >= 0.98 &&
          tintRgba[2] >= 0.98;
        if (isClearWhiteGlass) {
          tintPaint.setBlendMode(ck.BlendMode.Plus);
        }
        if (clampedR > 0 && !hasPartialMask) {
          canvas.drawRRect(rrect, tintPaint);
        } else {
          canvas.drawRect(rect, tintPaint);
        }
      }
    }

    // 3. Top-and-bottom edge specular refraction bevel (Liquid Glass only)
    //    Uses ColorDodge with opaque grayscale stops (v=0 is identity) so edge
    //    highlights preserve underlying backdrop hue/saturation rather than
    //    desaturating toward flat white.
    const isLightGlassTint = Boolean(
      !isColoredTint &&
        tintRgba &&
        tintRgba[0] > 0.9 &&
        tintRgba[1] > 0.9 &&
        tintRgba[2] > 0.9 &&
        tintRgba[3] >= 0.4
    );
    if (specularTop > 0) {
      const edgeTop = isLightGlassTint
        ? 0.13
        : isClearGlass
          ? Math.min(0.45, Math.max(0, specularTop * 0.38))
          : isColoredTint
            ? Math.min(0.45, Math.max(0, specularTop * 0.36))
            : Math.min(0.45, Math.max(0, specularTop * 0.42));
      const innerTop = isLightGlassTint ? 0.05 : Math.min(0.15, Math.max(0, specularTop * 0.08));
      const innerBot = isLightGlassTint ? 0.05 : Math.min(0.15, Math.max(0, specularTop * 0.04));
      const edgeBot = isLightGlassTint
        ? 0.13
        : isClearGlass
          ? Math.min(0.45, Math.max(0, specularTop * 0.38))
          : isColoredTint
            ? Math.min(0.45, Math.max(0, specularTop * 0.34))
            : Math.min(0.45, Math.max(0, specularTop * 0.35));
      const topStop = isLightGlassTint
        ? Math.min(0.12, 1.6 / Math.max(1, h))
        : Math.min(0.16, 3.0 / Math.max(1, h));
      const botStop = 1 - topStop;
      specularShader = ck.Shader.MakeLinearGradient(
        [0, 0],
        [0, h],
        [
          ck.Color4f(edgeTop, edgeTop, edgeTop, 1),
          ck.Color4f(innerTop, innerTop, innerTop, 1),
          ck.Color4f(0, 0, 0, 1),
          ck.Color4f(innerBot, innerBot, innerBot, 1),
          ck.Color4f(edgeBot, edgeBot, edgeBot, 1),
        ],
        [0, topStop, 0.45, botStop, 1],
        ck.TileMode.Clamp
      );
      specularPaint = new ck.Paint();
      specularPaint.setAntiAlias(true);
      specularPaint.setStyle(ck.PaintStyle.Fill);
      specularPaint.setShader(specularShader);
      specularPaint.setBlendMode(ck.BlendMode.ColorDodge);
      if (clampedR > 0 && !hasPartialMask) {
        canvas.drawRRect(rrect, specularPaint);
      } else {
        canvas.drawRect(rect, specularPaint);
      }
    }

    // 4. Subtle inset specular rim highlight border (Liquid Glass only, clipped inside shape)
    const explicitBorder =
      style.borderColor && parseColorRGBA(style.borderColor)[3] > 0
        ? style.borderColor
        : undefined;
    const isDarkVibrantGlassRim = isDarkVibrantGlass;
    let rimShader: Shader | null = null;
    let darkEdgePaint: Paint | null = null;
    let darkEdgeShader: Shader | null = null;
    try {
      if (isDarkVibrantGlassRim && h > 4) {
        // iOS 27.2 Dark Liquid Glass:
        // (a) 3px (~1.15pt) inner directional top & bottom specular highlight via additive Plus
        //     (avoids Skia ColorDodge premultiplied-AA darkening on clipped rounded edges).
        const rimDepthPt = 1.45;
        const topStop = Math.min(0.25, rimDepthPt / h);
        const botStop = Math.max(0.75, 1 - rimDepthPt / h);
        rimShader = ck.Shader.MakeLinearGradient(
          [0, 0],
          [0, h],
          [
            ck.Color4f(0.18, 0.19, 0.20, 1),
            ck.Color4f(0, 0, 0, 1),
            ck.Color4f(0, 0, 0, 1),
            ck.Color4f(0.18, 0.19, 0.20, 1),
          ],
          [0, topStop, botStop, 1],
          ck.TileMode.Clamp
        );
        rimPaint = new ck.Paint();
        rimPaint.setAntiAlias(true);
        rimPaint.setStyle(ck.PaintStyle.Fill);
        rimPaint.setBlendMode(ck.BlendMode.Plus);
        rimPaint.setShader(rimShader);
        if (clampedR > 0 && !hasPartialMask) {
          canvas.drawRRect(rrect, rimPaint);
        } else {
          canvas.drawRect(rect, rimPaint);
        }
      } else if (specularTop > 0 || Boolean(glass.borderHighlight)) {
        const rimWidth =
          style.borderWidth && style.borderWidth > 0
            ? style.borderWidth
            : isClearGlass
              ? 0.93
              : 0.75;
        const inset = rimWidth / 2;
        const rimRect = ck.LTRBRect(
          inset,
          inset,
          Math.max(inset, w - inset),
          Math.max(inset, h - inset)
        );
        rimPaint = new ck.Paint();
        rimPaint.setAntiAlias(true);
        rimPaint.setStyle(ck.PaintStyle.Stroke);
        rimPaint.setStrokeWidth(rimWidth);
        if (!glass.borderHighlight && !explicitBorder) {
          // iOS Liquid Glass specular rim concentrates along top/bottom horizontal edges
          // and fades to 0 along vertical side edges (for both .regular and .clear).
          const rimDodge = isClearGlass
            ? 0.46
            : isLightGlassTint
              ? 0.06
              : isColoredTint
                ? 0.14
                : specularTop >= 0.35
                  ? 0.16
                  : 0.08;
          const edgeBand = isClearGlass
            ? Math.min(0.28, Math.max(0.06, (Math.max(clampedR, 12) * 0.45) / Math.max(1, h)))
            : Math.min(0.22, Math.max(0.03, (Math.max(clampedR, 12) * 0.35) / Math.max(1, h)));
          rimShader = ck.Shader.MakeLinearGradient(
            [0, 0],
            [0, h],
            [
              ck.Color4f(rimDodge, rimDodge, rimDodge, 1),
              ck.Color4f(0, 0, 0, 0),
              ck.Color4f(0, 0, 0, 0),
              ck.Color4f(rimDodge, rimDodge, rimDodge, 1),
            ],
            [0, edgeBand, 1 - edgeBand, 1],
            ck.TileMode.Clamp
          );
          rimPaint.setShader(rimShader);
          rimPaint.setBlendMode(ck.BlendMode.ColorDodge);
        } else {
          rimPaint.setColor(
            toSkiaColor(
              ck,
              glass.borderHighlight ?? explicitBorder ?? 'rgba(255, 255, 255, 0.08)',
              [1, 1, 1, 0.08]
            )
          );
        }
        if (clampedR > 0) {
          drawRoundedOrRect(
            ck,
            canvas,
            inset,
            inset,
            Math.max(0, w - inset * 2),
            Math.max(0, h - inset * 2),
            Math.max(0, clampedR - inset),
            rimPaint,
            style.cornerCurve,
            style.maskedCorners
          );
        } else {
          canvas.drawRect(rimRect, rimPaint);
        }
      }
    } finally {
      rimShader?.delete();
    }

    canvas.restore();

    // 5. Outer dark contact rim (outside clip)
    if (isDarkVibrantGlassRim && h > 4) {
      // (b) Subtle 2px outer dark refraction rim along vertical sides of dark Liquid Glass
      //     (drawn outside the inner clip so it sits at x=-2..-1 and x=w..w+1, matching iOS 27.2).
      try {
        const sideFade = Math.min(0.24, Math.max(0.04, (clampedR + 2) / h));
        darkEdgeShader = ck.Shader.MakeLinearGradient(
          [0, 0],
          [0, h],
          [
            ck.Color4f(0, 0, 0, 0),
            ck.Color4f(0, 0, 0, 0.72),
            ck.Color4f(0, 0, 0, 0.72),
            ck.Color4f(0, 0, 0, 0),
          ],
          [0, sideFade, 1 - sideFade, 1],
          ck.TileMode.Clamp
        );
        const edgeW = 0.50;
        const edgeOutset = edgeW / 2;
        const edgeRect = ck.LTRBRect(
          -edgeOutset,
          -edgeOutset,
          w + edgeOutset,
          h + edgeOutset
        );
        darkEdgePaint = new ck.Paint();
        darkEdgePaint.setAntiAlias(true);
        darkEdgePaint.setStyle(ck.PaintStyle.Stroke);
        darkEdgePaint.setStrokeWidth(edgeW);
        darkEdgePaint.setShader(darkEdgeShader);
        if (clampedR > 0) {
          const edgeRRect = ck.RRectXY(
            edgeRect,
            clampedR + edgeOutset,
            clampedR + edgeOutset
          );
          canvas.drawRRect(edgeRRect, darkEdgePaint);
        } else {
          canvas.drawRect(edgeRect, darkEdgePaint);
        }

        // (c) Subtle outer contact shadow along the bottom edge of dark Liquid Glass containers
        //     (clipped outside rrect so interior stays crisp and transparent).
        if (h >= 120) {
          const shadowH = 3.0;
          const shadowRect = ck.LTRBRect(clampedR * 0.4, h, w - clampedR * 0.4, h + shadowH);
          let botShadowShader: ReturnType<CanvasKit['Shader']['MakeLinearGradient']> | null = null;
          let botShadowPaint: Paint | null = null;
          try {
            botShadowShader = ck.Shader.MakeLinearGradient(
              [0, h],
              [0, h + shadowH],
              [ck.Color4f(0, 0, 0, 0.14), ck.Color4f(0, 0, 0, 0.0)],
              [0, 1],
              ck.TileMode.Clamp
            );
            botShadowPaint = new ck.Paint();
            botShadowPaint.setAntiAlias(true);
            botShadowPaint.setStyle(ck.PaintStyle.Fill);
            botShadowPaint.setShader(botShadowShader);
            canvas.save();
            if (clampedR > 0) {
              canvas.clipRRect(rrect, ck.ClipOp.Difference, true);
            } else {
              canvas.clipRect(rect, ck.ClipOp.Difference, true);
            }
            canvas.drawRect(shadowRect, botShadowPaint);
            canvas.restore();
          } finally {
            botShadowShader?.delete();
            botShadowPaint?.delete();
          }
        }
      } finally {
        darkEdgeShader?.delete();
        darkEdgePaint?.delete();
      }
    } else if (specularTop > 0 && !isLightGlassTint && !hasPartialMask && clampedR > 0) {
      const paintOuterRing = (strokeW: number, alpha: number) => {
        const outset = strokeW * 0.5;
        const outerPaint = new ck.Paint();
        outerPaint.setAntiAlias(true);
        outerPaint.setStyle(ck.PaintStyle.Stroke);
        outerPaint.setStrokeWidth(strokeW);
        const outerShader = ck.Shader.MakeLinearGradient(
          [0, 0],
          [0, h],
          [
            ck.Color4f(0, 0, 0, 0),
            ck.Color4f(0, 0, 0, alpha),
            ck.Color4f(0, 0, 0, alpha),
            ck.Color4f(0, 0, 0, 0),
          ],
          [0, 0.18, 0.82, 1],
          ck.TileMode.Clamp
        );
        outerPaint.setShader(outerShader);
        try {
          const outerRect = ck.LTRBRect(-outset, -outset, w + outset, h + outset);
          canvas.drawRRect(ck.RRectXY(outerRect, clampedR + outset, clampedR + outset), outerPaint);
        } finally {
          outerShader.delete();
          outerPaint.delete();
        }
      };
      canvas.save();
      canvas.clipRRect(rrect, ck.ClipOp.Difference, true);
      // Outer 2px (0.67pt) soft contact rim + inner 1px (0.33pt) darker edge matching iOS Liquid Glass falloff.
      paintOuterRing(0.67, 0.16);
      paintOuterRing(0.34, 0.44);
      canvas.restore();
    }
  } finally {
    backdropFilter?.delete();
    satColorFilter?.delete();
    blurFilter?.delete();
    tintPaint?.delete();
    specularShader?.delete();
    specularPaint?.delete();
    rimPaint?.delete();
  }
}

/** The surface under a node: its kind for secondary text, and whether it is light. */
interface Vibrancy {
  surface: TextSurface;
  isLight: boolean;
}

function vibrancyOver(tint: string, isGlass: boolean): Vibrancy {
  const rgba = parseColorRGBA(tint);
  const isLight = 0.2126 * rgba[0] + 0.7152 * rgba[1] + 0.0722 * rgba[2] > 0.7 && rgba[3] >= 0.35;
  return { surface: textSurfaceOf(rgba, isGlass), isLight };
}

function drawFillOrGradient(
  ck: CanvasKit,
  canvas: Canvas,
  w: number,
  h: number,
  radius: number,
  style: NodeStyle,
  vibrancyMode: Vibrancy | null = null
): void {
  const grad = style.linearGradient;
  if (grad && Array.isArray(grad.colors) && grad.colors.length >= 2) {
    const paint = new ck.Paint();
    let shader: Shader | null = null;
    try {
      const startPt = grad.start ?? [0, 0];
      const endPt = grad.end ?? [0, 1];
      const baseColors = grad.colors.map((c) => toSkiaColor(ck, c, [0, 0, 0, 1]));
      const baseStops =
        Array.isArray(grad.stops) && grad.stops.length === baseColors.length
          ? grad.stops
          : baseColors.map((_, idx) => idx / Math.max(1, baseColors.length - 1));
      // SwiftUI interpolates LinearGradient in perceptual OKLab color space by default.
      // Subdivide each segment in OKLab so CanvasKit's sRGB shader matches iOS gradient transitions.
      const toLin = (u: number) => (u <= 0.04045 ? u / 12.92 : Math.pow((u + 0.055) / 1.055, 2.4));
      const toSrgb = (u: number) => {
        const c = Math.max(0, Math.min(1, u));
        return c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
      };
      const rgbToOklab = (r: number, g: number, b: number): [number, number, number] => {
        const lr = toLin(r), lg = toLin(g), lb = toLin(b);
        const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
        const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
        const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
        return [
          0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
          1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
          0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s,
        ];
      };
      const oklabToRgb = (L: number, a: number, b: number): [number, number, number] => {
        const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
        const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
        const s_ = L - 0.0894841775 * a - 1.2914855480 * b;
        const l = l_ * l_ * l_, m = m_ * m_ * m_, s = s_ * s_ * s_;
        return [
          toSrgb(+4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
          toSrgb(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
          toSrgb(-0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s),
        ];
      };
      const colors: Float32Array[] = [];
      const stops: number[] = [];
      const stepsPerSeg = 16;
      for (let i = 0; i < baseColors.length - 1; i++) {
        const c0 = baseColors[i]!;
        const c1 = baseColors[i + 1]!;
        const s0 = baseStops[i]!;
        const s1 = baseStops[i + 1]!;
        const [L0, a0_, b0_] = rgbToOklab(c0[0] ?? 0, c0[1] ?? 0, c0[2] ?? 0);
        const [L1, a1_, b1_] = rgbToOklab(c1[0] ?? 0, c1[1] ?? 0, c1[2] ?? 0);
        const al0 = c0[3] ?? 1, al1 = c1[3] ?? 1;
        const subCount = i === baseColors.length - 2 ? stepsPerSeg : stepsPerSeg - 1;
        for (let k = 0; k <= subCount; k++) {
          const t = k / stepsPerSeg;
          const [r, g, b] = oklabToRgb(L0 + (L1 - L0) * t, a0_ + (a1_ - a0_) * t, b0_ + (b1_ - b0_) * t);
          colors.push(ck.Color4f(r, g, b, al0 + (al1 - al0) * t));
          stops.push(s0 + (s1 - s0) * t);
        }
      }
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
      drawRoundedOrRect(ck, canvas, 0, 0, w, h, radius, paint, style.cornerCurve, style.maskedCorners);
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
      if (
        vibrancyMode?.isLight &&
        r < 0.15 &&
        g < 0.15 &&
        b < 0.15 &&
        a >= 0.25 &&
        a <= 0.45
      ) {
        paint.setColor(ck.Color4f(0.23, 0.23, 0.23, 1));
        paint.setBlendMode(ck.BlendMode.Difference);
      } else {
        paint.setColor(ck.Color4f(r, g, b, a));
      }
      drawRoundedOrRect(ck, canvas, 0, 0, w, h, radius, paint, style.cornerCurve, style.maskedCorners);
    } finally {
      paint.delete();
    }
  }
}

function drawScene3DDescriptor(
  ck: CanvasKit,
  canvas: Canvas,
  w: number,
  h: number,
  radius: number,
  node: LayoutNode,
  style: NodeStyle,
  renderScale: number
): boolean {
  const rawDesc =
    (node as Record<string, unknown>).scene3dDescriptor ??
    (node.props as Record<string, unknown> | undefined)?.scene3dDescriptor ??
    node.semantics?.scene3dDescriptor;
  if (!rawDesc || typeof rawDesc !== 'object' || w <= 0 || h <= 0) return false;
  const desc = rawDesc as Partial<Scene3DRenderDescriptor>;
  const targetW = Math.max(1, Math.min(2048, Math.round(w * Math.max(1, renderScale))));
  const targetH = Math.max(1, Math.min(2048, Math.round(h * Math.max(1, renderScale))));
  let img: SkImage | null = null;
  let paint: Paint | null = null;
  try {
    const rendered = render3DSceneDescriptorToRgba({
      ...desc,
      width: targetW,
      height: targetH,
    } as Scene3DRenderDescriptor);
    img = ck.MakeImage(
      {
        width: rendered.width,
        height: rendered.height,
        colorType: ck.ColorType.RGBA_8888,
        alphaType: ck.AlphaType.Unpremul,
        colorSpace: ck.ColorSpace.SRGB,
      },
      rendered.rgba,
      rendered.width * 4
    );
    if (!img) return false;
    paint = new ck.Paint();
    paint.setAntiAlias(true);
    canvas.save();
    clipRoundedOrRect(ck, canvas, 0, 0, w, h, radius, style.cornerCurve, style.maskedCorners);
    const srcRect = ck.LTRBRect(0, 0, rendered.width, rendered.height);
    const dstRect = ck.LTRBRect(0, 0, w, h);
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
    return true;
  } catch {
    return false;
  } finally {
    paint?.delete();
    img?.delete();
  }
}

function drawMapAnnotationsOverlay(
  ck: CanvasKit,
  canvas: Canvas,
  w: number,
  h: number,
  node: LayoutNode
): void {
  const region = (node as Record<string, unknown>).mapRegion ?? node.semantics?.mapRegion;
  const annotations = (node as Record<string, unknown>).mapAnnotations ?? node.semantics?.mapAnnotations;
  if (!region || typeof region !== 'object' || !Array.isArray(annotations) || annotations.length === 0) {
    return;
  }
  const r = region as { latitude?: number; longitude?: number; latitudeDelta?: number; longitudeDelta?: number };
  if (
    typeof r.latitude !== 'number' ||
    typeof r.longitude !== 'number' ||
    typeof r.latitudeDelta !== 'number' ||
    typeof r.longitudeDelta !== 'number' ||
    r.latitudeDelta <= 0 ||
    r.longitudeDelta <= 0
  ) {
    return;
  }
  const pinFill = new ck.Paint();
  const pinStroke = new ck.Paint();
  try {
    pinFill.setAntiAlias(true);
    pinFill.setStyle(ck.PaintStyle.Fill);
    pinFill.setColor(ck.Color4f(0.92, 0.22, 0.2, 1));
    pinStroke.setAntiAlias(true);
    pinStroke.setStyle(ck.PaintStyle.Stroke);
    pinStroke.setStrokeWidth(2);
    pinStroke.setColor(ck.Color4f(1, 1, 1, 1));
    for (const item of annotations) {
      if (!item || typeof item !== 'object') continue;
      const a = item as { latitude?: number; longitude?: number };
      if (typeof a.latitude !== 'number' || typeof a.longitude !== 'number') continue;
      const nx = 0.5 + (a.longitude - r.longitude) / r.longitudeDelta;
      const ny = 0.5 - (a.latitude - r.latitude) / r.latitudeDelta;
      if (nx < -0.05 || nx > 1.05 || ny < -0.05 || ny > 1.05) continue;
      const px = nx * w;
      const py = ny * h;
      canvas.drawCircle(px, py, 7, pinFill);
      canvas.drawCircle(px, py, 7, pinStroke);
    }
  } finally {
    pinStroke.delete();
    pinFill.delete();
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
  let tintFilter: ColorFilter | null = null;
  try {
    img = ck.MakeImageFromEncoded(bytes);
    if (!img) return;
    const imgW = img.width();
    const imgH = img.height();
    if (imgW <= 0 || imgH <= 0) return;

    const cRect = style.contentsRect;
    const baseSrcX = cRect ? cRect[0] * imgW : 0;
    const baseSrcY = cRect ? cRect[1] * imgH : 0;
    const baseSrcW = cRect ? cRect[2] * imgW : imgW;
    const baseSrcH = cRect ? cRect[3] * imgH : imgH;
    if (baseSrcW <= 0 || baseSrcH <= 0) return;

    let srcRect = ck.LTRBRect(baseSrcX, baseSrcY, baseSrcX + baseSrcW, baseSrcY + baseSrcH);
    let dstRect = ck.LTRBRect(0, 0, w, h);

    if (style.contentsGravity) {
      const contentsScale =
        typeof style.contentsScale === 'number' && style.contentsScale > 0 ? style.contentsScale : 1;
      const drawW = baseSrcW / contentsScale;
      const drawH = baseSrcH / contentsScale;
      const g = style.contentsGravity;
      const dx =
        g === 'left' || g === 'topLeft' || g === 'bottomLeft'
          ? 0
          : g === 'right' || g === 'topRight' || g === 'bottomRight'
            ? w - drawW
            : (w - drawW) / 2;
      const dy =
        g === 'top' || g === 'topLeft' || g === 'topRight'
          ? 0
          : g === 'bottom' || g === 'bottomLeft' || g === 'bottomRight'
            ? h - drawH
            : (h - drawH) / 2;
      dstRect = ck.LTRBRect(dx, dy, dx + drawW, dy + drawH);
    } else {
      const mode = node.contentMode ?? style.contentMode ?? 'cover';
      if (mode === 'cover') {
        const scale = Math.max(w / baseSrcW, h / baseSrcH);
        const cropW = w / scale;
        const cropH = h / scale;
        const sx = baseSrcX + (baseSrcW - cropW) / 2;
        const sy = baseSrcY + (baseSrcH - cropH) / 2;
        srcRect = ck.LTRBRect(sx, sy, sx + cropW, sy + cropH);
      } else if (mode === 'contain') {
        const scale = Math.min(w / baseSrcW, h / baseSrcH);
        const drawW = baseSrcW * scale;
        const drawH = baseSrcH * scale;
        const dx = (w - drawW) / 2;
        const dy = (h - drawH) / 2;
        dstRect = ck.LTRBRect(dx, dy, dx + drawW, dy + drawH);
      }
    }

    paint = new ck.Paint();
    paint.setAntiAlias(true);
    if (style.contentsTintColor) {
      tintFilter = ck.ColorFilter.MakeBlend(
        toSkiaColor(ck, style.contentsTintColor, [0, 0, 0, 1]),
        ck.BlendMode.SrcIn
      );
      paint.setColorFilter(tintFilter);
    }

    canvas.save();
    clipRoundedOrRect(ck, canvas, 0, 0, w, h, radius, style.cornerCurve, style.maskedCorners);
    let drawDstRect = dstRect;
    const imgMat =
      typeof (canvas as unknown as { getTotalMatrix?: () => number[] }).getTotalMatrix === 'function'
        ? (canvas as unknown as { getTotalMatrix: () => number[] }).getTotalMatrix()
        : null;
    if (
      imgMat &&
      Math.abs(imgMat[1] ?? 0) < 1e-6 &&
      Math.abs(imgMat[3] ?? 0) < 1e-6 &&
      (imgMat[0] ?? 0) > 0 &&
      (imgMat[4] ?? 0) > 0
    ) {
      const sx = imgMat[0] as number;
      const tx = imgMat[2] as number;
      const sy = imgMat[4] as number;
      const ty = imgMat[5] as number;
      const l = (Math.round(sx * dstRect[0]! + tx) - tx) / sx;
      const t = (Math.round(sy * dstRect[1]! + ty) - ty) / sy;
      const r = (Math.round(sx * dstRect[2]! + tx) - tx) / sx;
      const b = (Math.round(sy * dstRect[3]! + ty) - ty) / sy;
      if (r > l && b > t) {
        drawDstRect = ck.LTRBRect(l, t, r, b);
      }
    }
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
      }).drawImageRectOptions(img, srcRect, drawDstRect, ck.FilterMode.Linear, ck.MipmapMode.None, paint);
    } else {
      canvas.drawImageRect(img, srcRect, drawDstRect, paint);
    }
    canvas.restore();
  } finally {
    tintFilter?.delete();
    paint?.delete();
    img?.delete();
  }
}

function finiteNumber(val: unknown, fallback: number): number {
  return typeof val === 'number' && Number.isFinite(val) ? val : fallback;
}

function clampUnit(val: unknown, fallback: number): number {
  const n = finiteNumber(val, fallback);
  return Math.min(1, Math.max(0, n));
}

/**
 * Computes the 3x3 row-major affine matrix for a node's `PresentationTransform`
 * around `(anchorX, anchorY)` (default 0.5, 0.5) in root coordinates.
 * Shared mathematically with `compositor-worker.js` for exact dual-Skia parity.
 */
export function computePresentationTransformMatrix(
  rect: Rect,
  transform?: Partial<PresentationTransform> | null
): [number, number, number, number, number, number, number, number, number] {
  const tx = finiteNumber(transform?.translateX, 0);
  const ty = finiteNumber(transform?.translateY, 0);
  const uniformScale = finiteNumber(transform?.scale, 1);
  const sx = uniformScale * finiteNumber(transform?.scaleX, 1);
  const sy = uniformScale * finiteNumber(transform?.scaleY, 1);
  const rotateRad = finiteNumber(transform?.rotate, 0);
  const anchorX = finiteNumber(transform?.anchorX, 0.5);
  const anchorY = finiteNumber(transform?.anchorY, 0.5);

  const ax = rect.width * anchorX;
  const ay = rect.height * anchorY;
  const px = rect.x + ax + tx;
  const py = rect.y + ay + ty;

  const cos = Math.abs(rotateRad) > 1e-9 ? Math.cos(rotateRad) : 1;
  const sin = Math.abs(rotateRad) > 1e-9 ? Math.sin(rotateRad) : 0;

  // M = T(px, py) * R(rotateRad) * S(sx, sy) * T(-ax, -ay)
  const a = cos * sx;
  const b = -sin * sy;
  const c = px - a * ax - b * ay;
  const d = sin * sx;
  const e = cos * sy;
  const f = py - d * ax - e * ay;

  return [a, b, c, d, e, f, 0, 0, 1];
}

/**
 * Applies full `PresentationTransform` (`translateX/Y`, `anchorX/Y`, `rotate` radians,
 * `scale`, `scaleX/Y`) onto a CanvasKit canvas so local coordinates map to `[0..rect.width, 0..rect.height]`.
 */
export function applyPresentationTransform(
  canvas: Canvas,
  rect: Rect,
  transform?: Partial<PresentationTransform> | null
): void {
  const tx = finiteNumber(transform?.translateX, 0);
  const ty = finiteNumber(transform?.translateY, 0);
  const uniformScale = finiteNumber(transform?.scale, 1);
  const sx = uniformScale * finiteNumber(transform?.scaleX, 1);
  const sy = uniformScale * finiteNumber(transform?.scaleY, 1);
  const rotateRad = finiteNumber(transform?.rotate, 0);
  const anchorX = finiteNumber(transform?.anchorX, 0.5);
  const anchorY = finiteNumber(transform?.anchorY, 0.5);

  const ax = rect.width * anchorX;
  const ay = rect.height * anchorY;
  const px = rect.x + ax + tx;
  const py = rect.y + ay + ty;

  canvas.translate(px, py);
  if (Math.abs(rotateRad) > 1e-9) {
    canvas.rotate((rotateRad * 180) / Math.PI, 0, 0);
  }
  if (sx !== 1 || sy !== 1) {
    canvas.scale(sx, sy);
  }
  canvas.translate(-ax, -ay);
}

function applyVectorTransformToCanvas(
  canvas: Canvas,
  transform: VectorTransform | undefined,
  refBounds: Rect
): void {
  if (!transform) return;
  if (Array.isArray(transform.matrix) && transform.matrix.length === 6) {
    const [a, b, c, d, e, f] = transform.matrix;
    canvas.concat([
      finiteNumber(a, 1),
      finiteNumber(c, 0),
      finiteNumber(e, 0),
      finiteNumber(b, 0),
      finiteNumber(d, 1),
      finiteNumber(f, 0),
      0,
      0,
      1,
    ]);
    return;
  }

  const tx = finiteNumber(transform.translateX, 0);
  const ty = finiteNumber(transform.translateY, 0);
  const uniformScale = finiteNumber(transform.scale, 1);
  const sx = uniformScale * finiteNumber(transform.scaleX, 1);
  const sy = uniformScale * finiteNumber(transform.scaleY, 1);
  const rotateRad = finiteNumber(transform.rotate, 0);
  const hasAnchor = transform.anchorX != null || transform.anchorY != null;
  const ax = hasAnchor ? refBounds.x + refBounds.width * finiteNumber(transform.anchorX, 0.5) : 0;
  const ay = hasAnchor ? refBounds.y + refBounds.height * finiteNumber(transform.anchorY, 0.5) : 0;

  if (tx !== 0 || ty !== 0) {
    canvas.translate(tx, ty);
  }
  if (Math.abs(rotateRad) > 1e-9 || sx !== 1 || sy !== 1) {
    if (ax !== 0 || ay !== 0) canvas.translate(ax, ay);
    if (Math.abs(rotateRad) > 1e-9) {
      canvas.rotate((rotateRad * 180) / Math.PI, 0, 0);
    }
    if (sx !== 1 || sy !== 1) {
      canvas.scale(sx, sy);
    }
    if (ax !== 0 || ay !== 0) canvas.translate(-ax, -ay);
  }
}

function resolveStrokeCap(ck: CanvasKit, cap: PaintStyle['strokeLineCap']): EmbindEnumEntity {
  switch (cap) {
    case 'round':
      return ck.StrokeCap.Round;
    case 'square':
      return ck.StrokeCap.Square;
    case 'butt':
    default:
      return ck.StrokeCap.Butt;
  }
}

function resolveStrokeJoin(ck: CanvasKit, join: PaintStyle['strokeLineJoin']): EmbindEnumEntity {
  switch (join) {
    case 'round':
      return ck.StrokeJoin.Round;
    case 'bevel':
      return ck.StrokeJoin.Bevel;
    case 'miter':
    default:
      return ck.StrokeJoin.Miter;
  }
}

function createVectorSkiaPaint(
  ck: CanvasKit,
  paintVal: VectorPaint | undefined,
  mode: 'fill' | 'stroke',
  paintStyle: PaintStyle,
  opOpacity: number,
  objBounds: Rect
): { paint: Paint; shader: Shader | null; pathEffect: PathEffect | null } | null {
  if (paintVal == null || paintVal === 'none' || paintVal === 'transparent') {
    return null;
  }

  const baseAlpha =
    clampUnit(opOpacity, 1) *
    clampUnit(paintStyle.opacity, 1) *
    clampUnit(mode === 'fill' ? paintStyle.fillOpacity : paintStyle.strokeOpacity, 1);
  if (baseAlpha <= 0.001) return null;

  let shader: Shader | null = null;
  let pathEffect: PathEffect | null = null;
  const paint = new ck.Paint();

  try {
    paint.setAntiAlias(true);
    paint.setStyle(mode === 'fill' ? ck.PaintStyle.Fill : ck.PaintStyle.Stroke);

    if (mode === 'stroke') {
      const sw = finiteNumber(paintStyle.strokeWidth, 1);
      if (sw <= 0) {
        paint.delete();
        return null;
      }
      paint.setStrokeWidth(sw);
      paint.setStrokeCap(resolveStrokeCap(ck, paintStyle.strokeLineCap));
      paint.setStrokeJoin(resolveStrokeJoin(ck, paintStyle.strokeLineJoin));
      if (typeof paintStyle.strokeMiterLimit === 'number' && Number.isFinite(paintStyle.strokeMiterLimit)) {
        paint.setStrokeMiter(Math.max(1, paintStyle.strokeMiterLimit));
      }
      if (Array.isArray(paintStyle.strokeDashArray) && paintStyle.strokeDashArray.length > 0) {
        const clean = paintStyle.strokeDashArray
          .filter((n) => typeof n === 'number' && Number.isFinite(n) && n >= 0);
        const total = clean.reduce((sum, n) => sum + n, 0);
        if (clean.length > 0 && total > 0) {
          const evenDash = clean.length % 2 === 1 ? [...clean, ...clean] : clean;
          const offset = finiteNumber(paintStyle.strokeDashOffset, 0);
          pathEffect = ck.PathEffect.MakeDash(evenDash, offset);
          if (pathEffect) {
            paint.setPathEffect(pathEffect);
          }
        }
      }
    }

    if (typeof paintVal === 'string') {
      const [r, g, b, a] = parseColorRGBA(paintVal, [0, 0, 0, 1]);
      if (a * baseAlpha <= 0.001) {
        pathEffect?.delete();
        paint.delete();
        return null;
      }
      paint.setColor(ck.Color4f(r, g, b, a * baseAlpha));
    } else if (paintVal.kind === 'solid') {
      const [r, g, b, a] = parseColorRGBA(paintVal.color, [0, 0, 0, 1]);
      if (a * baseAlpha <= 0.001) {
        pathEffect?.delete();
        paint.delete();
        return null;
      }
      paint.setColor(ck.Color4f(r, g, b, a * baseAlpha));
    } else if (paintVal.kind === 'linearGradient') {
      const stops = Array.isArray(paintVal.stops) ? paintVal.stops : [];
      if (stops.length === 0) {
        console.warn('[OpenPeach VectorDrawList] Skipping linearGradient with 0 stops');
        pathEffect?.delete();
        paint.delete();
        return null;
      }
      if (stops.length === 1) {
        const [r, g, b, a] = parseColorRGBA(stops[0]!.color, [0, 0, 0, 1]);
        paint.setColor(ck.Color4f(r, g, b, a * baseAlpha));
      } else {
        const isUserSpace = paintVal.units === 'userSpaceOnUse';
        const bx = objBounds.x;
        const by = objBounds.y;
        const bw = objBounds.width > 0 ? objBounds.width : 1;
        const bh = objBounds.height > 0 ? objBounds.height : 1;
        const x1 = isUserSpace ? paintVal.x1 : bx + paintVal.x1 * bw;
        const y1 = isUserSpace ? paintVal.y1 : by + paintVal.y1 * bh;
        const x2 = isUserSpace ? paintVal.x2 : bx + paintVal.x2 * bw;
        const y2 = isUserSpace ? paintVal.y2 : by + paintVal.y2 * bh;
        const colors = stops.map((s) => {
          const [r, g, b, a] = parseColorRGBA(s.color, [0, 0, 0, 1]);
          return ck.Color4f(r, g, b, a * baseAlpha);
        });
        const pos = stops.map((s) => clampUnit(s.offset, 0));
        shader = ck.Shader.MakeLinearGradient([x1, y1], [x2, y2], colors, pos, ck.TileMode.Clamp);
        if (!shader) {
          pathEffect?.delete();
          paint.delete();
          return null;
        }
        paint.setShader(shader);
      }
    } else if (paintVal.kind === 'radialGradient') {
      const stops = Array.isArray(paintVal.stops) ? paintVal.stops : [];
      if (stops.length === 0) {
        console.warn('[OpenPeach VectorDrawList] Skipping radialGradient with 0 stops');
        pathEffect?.delete();
        paint.delete();
        return null;
      }
      if (stops.length === 1) {
        const [r, g, b, a] = parseColorRGBA(stops[0]!.color, [0, 0, 0, 1]);
        paint.setColor(ck.Color4f(r, g, b, a * baseAlpha));
      } else {
        const isUserSpace = paintVal.units === 'userSpaceOnUse';
        const bx = objBounds.x;
        const by = objBounds.y;
        const bw = objBounds.width > 0 ? objBounds.width : 1;
        const bh = objBounds.height > 0 ? objBounds.height : 1;
        const cx = isUserSpace ? paintVal.cx : bx + paintVal.cx * bw;
        const cy = isUserSpace ? paintVal.cy : by + paintVal.cy * bh;
        const radius = Math.max(0.001, isUserSpace ? paintVal.r : paintVal.r * Math.max(bw, bh));
        const colors = stops.map((s) => {
          const [r, g, b, a] = parseColorRGBA(s.color, [0, 0, 0, 1]);
          return ck.Color4f(r, g, b, a * baseAlpha);
        });
        const pos = stops.map((s) => clampUnit(s.offset, 0));
        shader = ck.Shader.MakeRadialGradient([cx, cy], radius, colors, pos, ck.TileMode.Clamp);
        if (!shader) {
          pathEffect?.delete();
          paint.delete();
          return null;
        }
        paint.setShader(shader);
      }
    }

    return { paint, shader, pathEffect };
  } catch (err) {
    console.warn('[OpenPeach VectorDrawList] Failed to build paint:', err);
    shader?.delete();
    pathEffect?.delete();
    paint.delete();
    return null;
  }
}

function buildSkPathForVectorOp(ck: CanvasKit, op: VectorDrawOp): SkPath | null {
  try {
    switch (op.type) {
      case 'path': {
        if (!op.d || op.d.length === 0) return null;
        let skPath: SkPath | null =
          typeof op.d === 'string' ? ck.Path.MakeFromSVGString(op.d) : ck.Path.MakeFromCmds(op.d);
        if (!skPath) {
          console.warn(`[OpenPeach VectorDrawList] Skipping malformed SVG path: "${op.d.slice(0, 80)}"`);
          return null;
        }
        const fillRule = op.fillRule ?? op.paint?.fillRule;
        skPath.setFillType(fillRule === 'evenodd' ? ck.FillType.EvenOdd : ck.FillType.Winding);
        if (op.trimStart != null || op.trimEnd != null) {
          const start = clampUnit(op.trimStart, 0);
          const end = Math.max(start, clampUnit(op.trimEnd, 1));
          if (start > 0 || end < 1) {
            if (end - start <= 1e-6) {
              skPath.delete();
              return null;
            }
            const pathAny = skPath as unknown as {
              makeTrimmed?: (s: number, e: number, isComplement: boolean) => SkPath | null;
              trim?: (s: number, e: number, isComplement: boolean) => SkPath | null;
            };
            if (typeof pathAny.makeTrimmed === 'function') {
              const trimmed = pathAny.makeTrimmed(start, end, false);
              skPath.delete();
              if (!trimmed) return null;
              skPath = trimmed;
            } else if (typeof pathAny.trim === 'function') {
              const trimmed = pathAny.trim(start, end, false);
              if (!trimmed) {
                skPath.delete();
                return null;
              }
            }
          }
        }
        return skPath;
      }
      case 'rect': {
        if (op.width <= 0 || op.height <= 0) return null;
        const pb = new ck.PathBuilder();
        try {
          const rect = ck.LTRBRect(op.x, op.y, op.x + op.width, op.y + op.height);
          const rx = finiteNumber(op.rx ?? op.ry, 0);
          const ry = finiteNumber(op.ry ?? op.rx, 0);
          if (rx > 0 || ry > 0) {
            pb.addRRect(ck.RRectXY(rect, Math.min(rx, op.width / 2), Math.min(ry, op.height / 2)));
          } else {
            pb.addRect(rect);
          }
          return pb.detachAndDelete();
        } catch (err) {
          pb.delete();
          throw err;
        }
      }
      case 'circle': {
        if (op.r <= 0) return null;
        const pb = new ck.PathBuilder();
        try {
          pb.addOval(ck.LTRBRect(op.cx - op.r, op.cy - op.r, op.cx + op.r, op.cy + op.r));
          return pb.detachAndDelete();
        } catch (err) {
          pb.delete();
          throw err;
        }
      }
      case 'ellipse': {
        if (op.rx <= 0 || op.ry <= 0) return null;
        const pb = new ck.PathBuilder();
        try {
          pb.addOval(ck.LTRBRect(op.cx - op.rx, op.cy - op.ry, op.cx + op.rx, op.cy + op.ry));
          return pb.detachAndDelete();
        } catch (err) {
          pb.delete();
          throw err;
        }
      }
      case 'line': {
        const pb = new ck.PathBuilder();
        try {
          pb.moveTo(op.x1, op.y1);
          pb.lineTo(op.x2, op.y2);
          return pb.detachAndDelete();
        } catch (err) {
          pb.delete();
          throw err;
        }
      }
      case 'polyline': {
        if (!Array.isArray(op.points) || op.points.length < 2) return null;
        const pb = new ck.PathBuilder();
        try {
          pb.moveTo(op.points[0]![0], op.points[0]![1]);
          for (let i = 1; i < op.points.length; i++) {
            pb.lineTo(op.points[i]![0], op.points[i]![1]);
          }
          return pb.detachAndDelete();
        } catch (err) {
          pb.delete();
          throw err;
        }
      }
      case 'polygon': {
        if (!Array.isArray(op.points) || op.points.length < 2) return null;
        const pb = new ck.PathBuilder();
        try {
          pb.moveTo(op.points[0]![0], op.points[0]![1]);
          for (let i = 1; i < op.points.length; i++) {
            pb.lineTo(op.points[i]![0], op.points[i]![1]);
          }
          pb.close();
          const fillRule = op.fillRule ?? op.paint?.fillRule;
          pb.setFillType(fillRule === 'evenodd' ? ck.FillType.EvenOdd : ck.FillType.Winding);
          return pb.detachAndDelete();
        } catch (err) {
          pb.delete();
          throw err;
        }
      }
      default:
        return null;
    }
  } catch (err) {
    console.warn(`[OpenPeach VectorDrawList] Failed to build path for op "${op.type}":`, err);
    return null;
  }
}

function drawVectorOp(
  canvas: Canvas,
  ck: CanvasKit,
  op: VectorDrawOp,
  coordBounds: Rect,
  provider: TypefaceFontProvider | null,
  inheritedPaint?: PaintStyle
): void {
  if (!op || typeof op !== 'object') return;
  const opOpacity = op.opacity != null ? clampUnit(op.opacity, 1) : 1;
  if (opOpacity <= 0.001) return;

  if (op.type === 'group') {
    const mergedPaint: PaintStyle | undefined =
      inheritedPaint || op.paint ? { ...(inheritedPaint ?? {}), ...(op.paint ?? {}) } : undefined;
    let layerPaint: Paint | null = null;
    const useLayer = opOpacity < 0.999;
    try {
      if (useLayer) {
        layerPaint = new ck.Paint();
        layerPaint.setAlphaf(opOpacity);
        canvas.saveLayer(layerPaint);
      }
      canvas.save();
      applyVectorTransformToCanvas(canvas, op.transform, coordBounds);
      for (const child of op.children ?? []) {
        drawVectorOp(canvas, ck, child, coordBounds, provider, mergedPaint);
      }
      canvas.restore();
      if (useLayer) {
        canvas.restore();
      }
    } finally {
      layerPaint?.delete();
    }
    return;
  }

  if (op.type === 'clipPath') {
    let combinedClip: SkPath | null = null;
    let layerPaint: Paint | null = null;
    const useLayer = opOpacity < 0.999;
    try {
      const pb = new ck.PathBuilder();
      let hasAnyClip = false;
      try {
        for (const clipOp of op.clipOps ?? []) {
          const part = buildSkPathForVectorOp(ck, clipOp);
          if (part) {
            try {
              pb.addPath(part);
              hasAnyClip = true;
            } finally {
              part.delete();
            }
          }
        }
        if (!hasAnyClip) {
          pb.delete();
          return;
        }
        pb.setFillType(op.clipRule === 'evenodd' ? ck.FillType.EvenOdd : ck.FillType.Winding);
        combinedClip = pb.detachAndDelete();
      } catch (err) {
        pb.delete();
        throw err;
      }

      if (useLayer) {
        layerPaint = new ck.Paint();
        layerPaint.setAlphaf(opOpacity);
        canvas.saveLayer(layerPaint);
      }
      canvas.save();
      applyVectorTransformToCanvas(canvas, op.transform, coordBounds);
      canvas.clipPath(combinedClip, ck.ClipOp.Intersect, true);
      for (const child of op.children ?? []) {
        drawVectorOp(canvas, ck, child, coordBounds, provider, inheritedPaint);
      }
      canvas.restore();
      if (useLayer) {
        canvas.restore();
      }
    } finally {
      layerPaint?.delete();
      combinedClip?.delete();
    }
    return;
  }

  if (op.type === 'text') {
    if (!provider || !op.text) return;
    const mergedPaint: PaintStyle = { ...(inheritedPaint ?? {}), ...(op.paint ?? {}) };
    const fillVal = mergedPaint.fill;
    const colorStr =
      typeof fillVal === 'string'
        ? fillVal
        : fillVal && typeof fillVal === 'object' && fillVal.kind === 'solid'
          ? fillVal.color
          : '#1C1C1E';
    const [r, g, b, a] = parseColorRGBA(colorStr, [0.11, 0.11, 0.118, 1]);
    const finalA = a * opOpacity * clampUnit(mergedPaint.opacity, 1) * clampUnit(mergedPaint.fillOpacity, 1);
    if (finalA <= 0.001) return;

    const fontSize = Math.max(1, finiteNumber(op.fontSize, 16));
    let builder: ParagraphBuilder | null = null;
    let paragraph: Paragraph | null = null;
    try {
      const pStyle = new ck.ParagraphStyle({
        textAlign:
          op.textAnchor === 'middle'
            ? ck.TextAlign.Center
            : op.textAnchor === 'end'
              ? ck.TextAlign.Right
              : ck.TextAlign.Left,
        textStyle: {
          color: ck.Color4f(r, g, b, finalA),
          fontFamilies: op.fontFamily
            ? [op.fontFamily, 'Inter', 'SF Pro', 'sans-serif']
            : ['Inter', 'SF Pro', 'sans-serif'],
          fontSize,
          fontStyle: { weight: mapFontWeight(ck, op.fontWeight) },
        },
      });
      builder = ck.ParagraphBuilder.MakeFromFontProvider(pStyle, provider);
      builder.addText(op.text);
      paragraph = builder.build();
      const layoutW = Math.max(coordBounds.width, fontSize * op.text.length * 2, 100);
      paragraph.layout(layoutW);
      const drawX =
        op.textAnchor === 'middle'
          ? op.x - layoutW / 2
          : op.textAnchor === 'end'
            ? op.x - layoutW
            : op.x;
      canvas.save();
      applyVectorTransformToCanvas(canvas, op.transform, coordBounds);
      canvas.drawParagraph(paragraph, drawX, op.y - fontSize);
      canvas.restore();
    } finally {
      paragraph?.delete();
      builder?.delete();
    }
    return;
  }

  if (op.type === 'image') {
    if (op.width <= 0 || op.height <= 0 || opOpacity <= 0.001) return;
    const tint = op.tint ?? (op.renderingMode === 1 ? '#1C1C1E' : undefined);
    if (tint) {
      const [r, g, b, a] = parseColorRGBA(tint, [0.11, 0.11, 0.118, 1]);
      const finalA = a * opOpacity;
      if (finalA > 0.001) {
        const paint = new ck.Paint();
        try {
          paint.setStyle(ck.PaintStyle.Fill);
          paint.setAntiAlias(true);
          paint.setColor(ck.Color4f(r, g, b, finalA));
          canvas.save();
          applyVectorTransformToCanvas(canvas, op.transform, coordBounds);
          canvas.drawRect(ck.XYWHRect(op.x, op.y, op.width, op.height), paint);
          canvas.restore();
        } finally {
          paint.delete();
        }
      }
    }
    return;
  }

  const skPath = buildSkPathForVectorOp(ck, op);
  if (!skPath) return;

  const mergedPaint: PaintStyle = { ...(inheritedPaint ?? {}), ...(op.paint ?? {}) };
  let fillBundle: ReturnType<typeof createVectorSkiaPaint> = null;
  let strokeBundle: ReturnType<typeof createVectorSkiaPaint> = null;
  try {
    const tight = skPath.computeTightBounds();
    const objBounds: Rect = {
      x: Number.isFinite(tight[0]) ? tight[0]! : coordBounds.x,
      y: Number.isFinite(tight[1]) ? tight[1]! : coordBounds.y,
      width:
        Number.isFinite(tight[2]) && Number.isFinite(tight[0]) && tight[2]! > tight[0]!
          ? tight[2]! - tight[0]!
          : coordBounds.width,
      height:
        Number.isFinite(tight[3]) && Number.isFinite(tight[1]) && tight[3]! > tight[1]!
          ? tight[3]! - tight[1]!
          : coordBounds.height,
    };

    fillBundle = createVectorSkiaPaint(ck, mergedPaint.fill, 'fill', mergedPaint, opOpacity, objBounds);
    strokeBundle = createVectorSkiaPaint(ck, mergedPaint.stroke, 'stroke', mergedPaint, opOpacity, objBounds);

    if (fillBundle || strokeBundle) {
      canvas.save();
      applyVectorTransformToCanvas(canvas, op.transform, objBounds);
      if (fillBundle) {
        canvas.drawPath(skPath, fillBundle.paint);
      }
      if (strokeBundle) {
        canvas.drawPath(skPath, strokeBundle.paint);
      }
      canvas.restore();
    }
  } finally {
    fillBundle?.shader?.delete();
    fillBundle?.pathEffect?.delete();
    fillBundle?.paint.delete();
    strokeBundle?.shader?.delete();
    strokeBundle?.pathEffect?.delete();
    strokeBundle?.paint.delete();
    skPath.delete();
  }
}

/**
 * Shared CanvasKit vector drawing pipeline for `VectorDrawList`.
 * Supports `path` (with `fillRule`, `trimStart`/`trimEnd`), `rect`, `circle`, `ellipse`,
 * `line`, `polyline`, `polygon`, `text`, `clipPath`, `group`, solid + Linear/Radial gradients,
 * stroke cap/join/dashArray/dashOffset, and `viewBox` aspect-fit scaling.
 */
export function drawVectorDrawList(
  canvas: Canvas,
  ck: CanvasKit,
  drawList: VectorDrawList,
  bounds: Rect,
  provider: TypefaceFontProvider | null = null
): void {
  if (!drawList || !Array.isArray(drawList.ops) || drawList.ops.length === 0) return;
  if (bounds.width <= 0 || bounds.height <= 0) return;

  const normalized = normalizeVectorDrawList(drawList);
  if (!normalized || normalized.ops.length === 0) return;

  canvas.save();
  try {
    canvas.translate(bounds.x, bounds.y);
    let coordBounds: Rect = { x: 0, y: 0, width: bounds.width, height: bounds.height };

    if (normalized.viewBox && normalized.viewBox.width > 0 && normalized.viewBox.height > 0) {
      const vb = normalized.viewBox;
      const sc = Math.min(bounds.width / vb.width, bounds.height / vb.height);
      const ox = (bounds.width - vb.width * sc) / 2 - vb.x * sc;
      const oy = (bounds.height - vb.height * sc) / 2 - vb.y * sc;
      canvas.translate(ox, oy);
      canvas.scale(sc, sc);
      coordBounds = { x: vb.x, y: vb.y, width: vb.width, height: vb.height };
    }

    for (const op of normalized.ops) {
      drawVectorOp(canvas, ck, op, coordBounds, provider);
    }
  } finally {
    canvas.restore();
  }
}

function drawSvgPath(
  ck: CanvasKit,
  canvas: Canvas,
  w: number,
  h: number,
  node: LayoutNode,
  style: NodeStyle,
  provider: TypefaceFontProvider | null = null
): void {
  const rawPadLeft = style.paddingLeft ?? style.paddingHorizontal ?? style.padding ?? 0;
  const rawPadRight = style.paddingRight ?? style.paddingHorizontal ?? style.padding ?? 0;
  const isRtlText = (style as Record<string, unknown>).layoutDirection === 'rtl';
  const padLeft = isRtlText ? rawPadRight : rawPadLeft;
  const padRight = isRtlText ? rawPadLeft : rawPadRight;
  const padTop = style.paddingTop ?? style.paddingVertical ?? style.padding ?? 0;
  const padBottom = style.paddingBottom ?? style.paddingVertical ?? style.padding ?? 0;
  const innerW = Math.max(1, w - padLeft - padRight);
  const innerH = Math.max(1, h - padTop - padBottom);

  const vectorDrawList = node.vectorDrawList ?? node.props?.vectorDrawList;
  if (vectorDrawList && Array.isArray(vectorDrawList.ops) && vectorDrawList.ops.length > 0) {
    drawVectorDrawList(
      canvas,
      ck,
      vectorDrawList,
      { x: padLeft, y: padTop, width: innerW, height: innerH },
      provider
    );
    return;
  }

  const sfSymbolName =
    node.sfSymbol ??
    node.systemImage ??
    (typeof node.props?.sfSymbol === 'string' ? node.props.sfSymbol : undefined) ??
    (typeof node.props?.systemImage === 'string' ? node.props.systemImage : undefined) ??
    (typeof style.sfSymbol === 'string' ? style.sfSymbol : undefined);

  const rawSymbolMode =
    style.symbolRenderingMode ??
    (typeof node.props?.symbolRenderingMode === 'string' ? node.props.symbolRenderingMode : undefined);
  const symbolMode: SfSymbolRenderingMode =
    rawSymbolMode === 'hierarchical' ||
    rawSymbolMode === 'palette' ||
    rawSymbolMode === 'multicolor' ||
    rawSymbolMode === 'monochrome'
      ? rawSymbolMode
      : 'monochrome';

  const rawPalette =
    (Array.isArray(style.foregroundPalette) ? style.foregroundPalette : undefined) ??
    (Array.isArray(node.props?.foregroundPalette)
      ? (node.props.foregroundPalette as unknown[]).filter((c): c is string => typeof c === 'string')
      : undefined);

  if (
    sfSymbolName &&
    process.platform === 'darwin' &&
    !isTruthyEnvFlag(process.env.OPENPEACH_DISABLE_SYSTEM_FONTS) &&
    !isTruthyEnvFlag(process.env.OPENPEACH_DISABLE_CORETEXT)
  ) {
    const primaryCss = (rawPalette && rawPalette[0]) ?? style.color ?? '#1C1C1E';
    const c0 = toSkiaColor(ck, primaryCss, [0.11, 0.11, 0.118, 1]);
    const c1 = rawPalette && rawPalette[1] ? toSkiaColor(ck, rawPalette[1], [0.11, 0.11, 0.118, 1]) : undefined;
    const c2 = rawPalette && rawPalette[2] ? toSkiaColor(ck, rawPalette[2], [0.11, 0.11, 0.118, 1]) : undefined;
    const lum = 0.299 * (c0[0] ?? 0) + 0.587 * (c0[1] ?? 0) + 0.114 * (c0[2] ?? 0);
    const isDark = lum > 0.5;
    const renderScale = TEXT_PIXEL_SCALE;
    const refMeasure = measureSfSymbolWithAppKit(sfSymbolName, 17);
    const ratio = innerW / Math.max(1, innerH);
    const isIntrinsicSwiftUISymbol =
      refMeasure && refMeasure.width > 0 && refMeasure.height > 0
        ? Math.abs(ratio - refMeasure.width / refMeasure.height) / Math.max(0.1, refMeasure.width / refMeasure.height) <= 0.12
        : ratio >= 0.88 && ratio <= 1.25;
    const pointSize = isIntrinsicSwiftUISymbol
      ? refMeasure && refMeasure.width > 0
        ? Math.max(8, (innerW / refMeasure.width) * 17)
        : Math.max(8, innerW / 1.42)
      : Math.max(8, Math.min(innerW, innerH) * 0.78);
    const fitToBounds = !isIntrinsicSwiftUISymbol;
    const padPt = fitToBounds ? 0 : Math.ceil(pointSize * 0.35);
    const rawPxW = Math.ceil((innerW + padPt * 2) * renderScale);
    const rawPxH = Math.ceil((innerH + padPt * 2) * renderScale);
    const evenPxW = rawPxW + (rawPxW & 1);
    const evenPxH = rawPxH + (rawPxH & 1);
    const mat = canvas.getTotalMatrix();
    const tx = mat[2] ?? 0;
    const ty = mat[5] ?? 0;
    const dstW = evenPxW / renderScale;
    const dstH = evenPxH / renderScale;
    const absDstPxX = Math.round(tx + (padLeft + (innerW - dstW) / 2) * renderScale);
    const absDstPxY = Math.round(ty + (padTop + (innerH - dstH) / 2) * renderScale);
    const subpixelOffsetX = tx + (padLeft + innerW / 2) * renderScale - (absDstPxX + evenPxW / 2);
    const subpixelOffsetY = ty + (padTop + innerH / 2) * renderScale - (absDstPxY + evenPxH / 2);
    const sfMetrics = measureSfSymbolMetricsWithAppKit(
      sfSymbolName,
      pointSize,
      renderScale,
      symbolMode
    );
    const computedDraw = sfMetrics
      ? computeSfSymbolDrawRect({
          metrics: sfMetrics,
          boxWidthPt: dstW,
          boxHeightPt: dstH,
          scale: renderScale,
          fitToBounds,
          subpixelOffsetX,
          subpixelOffsetY,
        })
      : null;
    const bmp = rasterizeSfSymbolWithAppKit({
      symbolName: sfSymbolName,
      widthPt: dstW,
      heightPt: dstH,
      scale: renderScale,
      pointSize,
      mode: symbolMode,
      primaryColor: [c0[0] ?? 0, c0[1] ?? 0, c0[2] ?? 0, c0[3] ?? 1],
      secondaryColor: c1 ? [c1[0] ?? 0, c1[1] ?? 0, c1[2] ?? 0, c1[3] ?? 1] : undefined,
      tertiaryColor: c2 ? [c2[0] ?? 0, c2[1] ?? 0, c2[2] ?? 0, c2[3] ?? 1] : undefined,
      isDark,
      fitToBounds,
      subpixelOffsetX,
      subpixelOffsetY,
      drawRect: computedDraw
        ? {
            x: computedDraw.drawX,
            y: computedDraw.drawY,
            width: computedDraw.drawW,
            height: computedDraw.drawH,
          }
        : undefined,
    });
    if (bmp) {
      const img = ck.MakeImage(
        {
          width: bmp.widthPx,
          height: bmp.heightPx,
          alphaType: ck.AlphaType.Premul,
          colorType: ck.ColorType.RGBA_8888,
          colorSpace: ck.ColorSpace.SRGB,
        },
        bmp.rgba,
        bmp.widthPx * 4
      );
      if (img) {
        const imgPaint = new ck.Paint();
        imgPaint.setAntiAlias(true);
        try {
          const dstX = (absDstPxX - tx) / renderScale;
          const dstY = (absDstPxY - ty) / renderScale;
          canvas.drawImageRect(
            img,
            ck.LTRBRect(0, 0, bmp.widthPx, bmp.heightPx),
            ck.LTRBRect(dstX, dstY, dstX + dstW, dstY + dstH),
            imgPaint
          );
          return;
        } finally {
          imgPaint.delete();
          img.delete();
        }
      }
    }
  }

  const resolvedSfSpec = sfSymbolName ? resolveSfSymbolPath(sfSymbolName) : null;
  if (
    resolvedSfSpec &&
    resolvedSfSpec.layers &&
    resolvedSfSpec.layers.length > 0 &&
    symbolMode !== 'monochrome'
  ) {
    const layers = resolveSfSymbolLayers(
      resolvedSfSpec,
      symbolMode,
      style.color ?? '#1C1C1E',
      rawPalette
    );
    const builtPaths: Array<{
      skPath: SkPath;
      color: string;
      opacity: number;
    }> = [];
    let paint: Paint | null = null;
    try {
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;

      for (const layer of layers) {
        const p = ck.Path.MakeFromSVGString(layer.path);
        if (!p) continue;
        if (layer.fillRule === 'evenodd') {
          p.setFillType(ck.FillType.EvenOdd);
        }
        const b = p.computeTightBounds();
        if (b[2]! > b[0]! || b[3]! > b[1]!) {
          if (b[0]! < minX) minX = b[0]!;
          if (b[1]! < minY) minY = b[1]!;
          if (b[2]! > maxX) maxX = b[2]!;
          if (b[3]! > maxY) maxY = b[3]!;
        }
        builtPaths.push({ skPath: p, color: layer.color, opacity: layer.opacity });
      }

      if (builtPaths.length === 0 || !Number.isFinite(minX)) return;

      const bw = Math.max(0.001, maxX - minX);
      const bh = Math.max(0.001, maxY - minY);
      const scale = Math.min(innerW / bw, innerH / bh);

      paint = new ck.Paint();
      paint.setAntiAlias(true);
      paint.setStyle(ck.PaintStyle.Fill);

      canvas.save();
      const tx = padLeft + (innerW - bw * scale) / 2 - minX * scale;
      const ty = padTop + (innerH - bh * scale) / 2 - minY * scale;
      canvas.translate(tx, ty);
      canvas.scale(scale, scale);

      for (const item of builtPaths) {
        const baseColor = toSkiaColor(ck, item.color, [0.11, 0.11, 0.118, 1]);
        const alpha = Math.max(0, Math.min(1, baseColor[3]! * item.opacity));
        paint.setColor(ck.Color4f(baseColor[0]!, baseColor[1]!, baseColor[2]!, alpha));
        canvas.drawPath(item.skPath, paint);
      }
      canvas.restore();
    } finally {
      paint?.delete();
      for (const item of builtPaths) {
        item.skPath.delete();
      }
    }
    return;
  }

  let svgStr = node.svgPath ?? node.props?.svgPath ?? style.svgPath;
  let sfFillRule: 'nonzero' | 'evenodd' | undefined = resolvedSfSpec?.fillRule;
  if (!svgStr || typeof svgStr !== 'string') {
    if (resolvedSfSpec) {
      svgStr = resolvedSfSpec.path;
      sfFillRule = resolvedSfSpec.fillRule;
    }
  }
  if (!svgStr || typeof svgStr !== 'string') return;

  let skPath: SkPath | null = null;
  let paint: Paint | null = null;
  try {
    skPath = ck.Path.MakeFromSVGString(svgStr);
    if (!skPath) return;
    if (sfFillRule === 'evenodd') {
      skPath.setFillType(ck.FillType.EvenOdd);
    }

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

  const rawPadLeft = style.paddingLeft ?? style.paddingHorizontal ?? style.padding ?? 0;
  const rawPadRight = style.paddingRight ?? style.paddingHorizontal ?? style.padding ?? 0;
  const isRtlText = (style as Record<string, unknown>).layoutDirection === 'rtl';
  const padLeft = isRtlText ? rawPadRight : rawPadLeft;
  const padRight = isRtlText ? rawPadLeft : rawPadRight;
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
      let built = buildSkiaParagraph(
        ck,
        provider,
        display,
        style,
        isPlaceholder ? placeholderColor : style.color ?? '#1C1C1E'
      );
      builder = built.builder;
      paragraph = built.paragraph;
      paragraph.layout(innerW);
      if (
        style.lineBreakStrategy === 'standard' &&
        Number.isFinite(innerW) &&
        style.maxLines !== 1 &&
        !(Array.isArray(style.textRuns) && style.textRuns.length > 1)
      ) {
        const rawMetrics = paragraph.getLineMetrics();
        const indexOf = (index: number) => textIndexFromParagraph(built.pieces, index);
        const candidateText = findOrphanWordBreakText(display, rawMetrics, indexOf, style.maxLines);
        if (candidateText !== null) {
          const candBuilt = buildSkiaParagraph(
            ck,
            provider,
            candidateText,
            style,
            isPlaceholder ? placeholderColor : style.color ?? '#1C1C1E'
          );
          candBuilt.paragraph.layout(innerW);
          const candMetrics = candBuilt.paragraph.getLineMetrics();
          if (
            candMetrics.length === rawMetrics.length &&
            candBuilt.paragraph.getLongestLine() <= innerW + 0.01
          ) {
            paragraph.delete();
            builder.delete();
            built = candBuilt;
            builder = candBuilt.builder;
            paragraph = candBuilt.paragraph;
          } else {
            candBuilt.paragraph.delete();
            candBuilt.builder.delete();
          }
        }
      }

      const isVerticallyCentered =
        node.type === 'TextInput' || node.props?.textVerticalAlign === 'center';
      paraH = paragraph.getHeight() || paraH;
      const coreTextOpticalDy =
        node.type === 'TextInput' && style.lineHeight == null && style.translateY == null
          ? -Math.round(fontSize * 0.03 * 3) / 3
          : 0;
      yOffset =
        (isVerticallyCentered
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
      const disableSystemFonts = isTruthyEnvFlag(process.env.OPENPEACH_DISABLE_SYSTEM_FONTS);
      const disableCoreText = isTruthyEnvFlag(process.env.OPENPEACH_DISABLE_CORETEXT);
      let matchedCustomFamily: string | undefined;
      if (!isSystemSF && !disableCoreText) {
        for (const fam of families) {
          if (
            fam === 'SF Pro' ||
            fam === 'SF Pro Text' ||
            fam === 'SF Pro Display' ||
            fam === 'SF Pro Rounded' ||
            fam === 'SF Mono' ||
            fam === 'sans-serif'
          ) {
            break;
          }
          const customBytes = getRegisteredSkiaFontData(fam);
          if (customBytes && registerCustomFontWithCoreText(fam, customBytes)) {
            matchedCustomFamily = fam;
            break;
          }
        }
      }
      const hasRichMultiRunStyles =
        Array.isArray(style.textRuns) &&
        style.textRuns.length > 1 &&
        style.textRuns.some(
          (r) =>
            (r.fontFamily !== undefined && r.fontFamily !== style.fontFamily) ||
            (r.fontSize !== undefined && r.fontSize !== style.fontSize) ||
            (r.letterSpacing !== undefined && r.letterSpacing !== style.letterSpacing)
        );
      const useCoreTextForSystem = isSystemSF && !disableSystemFonts;
      const useCoreTextForCustom = Boolean(matchedCustomFamily);
      let drewWithCoreText = false;
      if (
        !disableCoreText &&
        !hasRichMultiRunStyles &&
        (useCoreTextForSystem || useCoreTextForCustom) &&
        !isFocusedInput &&
        node.type !== 'TextInput'
      ) {
        const rgbaCol = toSkiaColor(
          ck,
          isPlaceholder ? placeholderColor : style.color ?? '#1C1C1E',
          [0.11, 0.11, 0.118, 1]
        );
        const drawH = Math.max(innerH, paraH) + Math.ceil(fontSize * 0.25);
        const singleLineBoxH = iosSystemTextBoxHeight(1, fontSize, renderScale);
        const skiaLines =
          typeof paragraph.getLineMetrics === 'function' ? paragraph.getLineMetrics().length : 0;
        const boxImpliesMultiLine = innerH > singleLineBoxH * 1.45;
        const hasCjk = detectCjkScripts(display).hasCjk;
        const effectiveMaxLines =
          typeof style.maxLines === 'number'
            ? style.maxLines
            : skiaLines === 1 && !boxImpliesMultiLine && !display.includes('\n') && !hasCjk && innerH < fontSize * 1.65
              ? 1
              : undefined;
        const baseWeight = resolveNumericFontWeight(style.fontWeight);
        const defaultOpticalTracking = useCoreTextForCustom
          ? undefined
          : resolveAppleSystemTracking(fontSize);
        const explicitTracking =
          typeof style.letterSpacing === 'number' && Number.isFinite(style.letterSpacing)
            ? defaultOpticalTracking !== undefined &&
              Math.abs(style.letterSpacing - defaultOpticalTracking) <= 0.12
              ? undefined
              : style.letterSpacing
            : undefined;
        const isSingleLineClip =
          effectiveMaxLines === 1 &&
          (style.ellipsis === '' || node.props?.lineBreakMode === 2) &&
          style.textAlign !== 'center' &&
          style.textAlign !== 'right' &&
          style.textAlign !== 'end';
        const ctWidthPt = isSingleLineClip
          ? Math.min(Math.floor(4096 / renderScale), Math.max(innerW, 1300))
          : innerW;
        // CoreText CTFrame centers wrapped lines including trailing spaces; UIKit trims
        // trailing whitespace on wrapped lines before centering. Split wrapped centered
        // lines with explicit '\n' (trimming trailing spaces) so centering matches UIKit.
        let ctDisplayText = display;
        if (
          style.textAlign === 'center' &&
          skiaLines > 1 &&
          boxImpliesMultiLine &&
          !display.includes('\n') &&
          typeof paragraph.getLineMetrics === 'function'
        ) {
          const lineMetrics = paragraph.getLineMetrics();
          if (lineMetrics.length > 1) {
            const parts: string[] = [];
            const limit =
              effectiveMaxLines && effectiveMaxLines > 0
                ? Math.min(lineMetrics.length, effectiveMaxLines)
                : lineMetrics.length;
            for (let li = 0; li < limit; li++) {
              const lm = lineMetrics[li] as {
                startIndex?: number;
                endExcludingWhitespaces?: number;
                endIndex?: number;
              };
              if (typeof lm.startIndex === 'number') {
                const endIdx =
                  typeof lm.endExcludingWhitespaces === 'number'
                    ? lm.endExcludingWhitespaces
                    : (lm.endIndex ?? display.length);
                parts.push(display.slice(lm.startIndex, endIdx));
              }
            }
            if (parts.length === limit) {
              ctDisplayText = parts.join('\n');
            }
          }
        }
        const hasLineSpacing =
          typeof style.lineSpacing === 'number' &&
          Number.isFinite(style.lineSpacing) &&
          style.lineSpacing > 0;
        const isCaption12 = Math.abs(fontSize - 12) < 0.1;
        const isMultiLineWithSpacing = hasLineSpacing && !isCaption12 && boxImpliesMultiLine;
        const ctLineHeight =
          typeof style.lineHeight === 'number'
            ? style.lineHeight
            : !useCoreTextForCustom && isVerticallyCentered && !isMultiLineWithSpacing
              ? fontSize * 1.19
              : undefined;
        const ctSpans: CoreTextSpan[] | undefined = isPlaceholder
          ? undefined
          : Array.isArray(style.textRuns) && style.textRuns.length > 1
            ? (() => {
                let off = 0;
                return style.textRuns!.map((r) => {
                  const sp: CoreTextSpan = {
                    start: off,
                    length: r.text.length,
                    fontWeight: resolveNumericFontWeight(r.fontWeight ?? style.fontWeight),
                  };
                  if (r.color && r.color !== style.color) {
                    const rc = toSkiaColor(ck, r.color, [0.11, 0.11, 0.118, 1]);
                    sp.colorR = rc[0] ?? 0;
                    sp.colorG = rc[1] ?? 0;
                    sp.colorB = rc[2] ?? 0;
                    sp.colorA = rc[3] ?? 1;
                  }
                  off += r.text.length;
                  return sp;
                });
              })()
            : collectInlineTextSpans(node, baseWeight, display);
        const totalMat =
          typeof (canvas as unknown as { getTotalMatrix?: () => number[] }).getTotalMatrix === 'function'
            ? (canvas as unknown as { getTotalMatrix: () => number[] }).getTotalMatrix()
            : null;
        const isUnscaledAlignedMat =
          totalMat != null &&
          totalMat.length >= 6 &&
          Math.abs(totalMat[1] ?? 0) < 1e-4 &&
          Math.abs(totalMat[3] ?? 0) < 1e-4 &&
          Math.abs((totalMat[0] ?? 0) - renderScale) < 0.01 &&
          Math.abs((totalMat[4] ?? 0) - renderScale) < 0.01;
        const ctBitmap = rasterizeTextWithCoreText({
          text: ctDisplayText,
          widthPt: ctWidthPt,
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
          lineHeight: ctLineHeight,
          lineSpacing:
            typeof style.lineSpacing === 'number' && style.lineSpacing > 0
              ? style.lineSpacing
              : undefined,
          letterSpacing: explicitTracking,
          maxLines: isSingleLineClip ? 1 : effectiveMaxLines,
          isMonospace: !useCoreTextForCustom && families[0] === 'SF Mono',
          isRounded: !useCoreTextForCustom && families[0] === 'SF Pro Rounded',
          isMonospacedDigit: Boolean(((style.fontTraits ?? 0) & 2) !== 0),
          customFontFamily: matchedCustomFamily,
          spans: ctSpans,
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
              let ctYOffset = yOffset;
              if (isVerticallyCentered) {
                const approxLineH =
                  typeof style.lineHeight === 'number' && style.lineHeight > 0
                    ? style.lineHeight
                    : fontSize * (fontSize >= 20 ? 1.18 : 1.19);
                let ctMeasuredLines = 0;
                if (boxImpliesMultiLine && !hasCjk && useCoreTextForSystem) {
                  const measured = measureTextWithCoreText({
                    text: ctDisplayText,
                    maxWidthPt: ctWidthPt,
                    fontSize,
                    fontWeight: baseWeight,
                    letterSpacing: explicitTracking,
                    maxLines: isSingleLineClip ? 1 : effectiveMaxLines,
                    isMonospace: families[0] === 'SF Mono',
                    isRounded: families[0] === 'SF Pro Rounded',
                    isMonospacedDigit: Boolean(((style.fontTraits ?? 0) & 2) !== 0),
                    spans: ctSpans,
                  });
                  if (measured && measured.lineCount > 0) {
                    ctMeasuredLines = measured.lineCount;
                  }
                }
                const rawLines = hasCjk
                  ? Math.max(1, Math.round(innerH / Math.max(1, approxLineH)))
                  : ctMeasuredLines > 0
                    ? ctMeasuredLines
                    : boxImpliesMultiLine
                      ? Math.max(skiaLines || 1, Math.round(innerH / Math.max(1, singleLineBoxH)))
                      : Math.max(1, skiaLines || 1);
                const visibleLines =
                  effectiveMaxLines && effectiveMaxLines > 0
                    ? Math.min(rawLines, effectiveMaxLines)
                    : rawLines;
                const iosNaturalLineH =
                  (fontSize *
                    (IOS_SYSTEM_FONT_VERTICAL_METRICS.ascender +
                      IOS_SYSTEM_FONT_VERTICAL_METRICS.descender)) /
                  IOS_SYSTEM_FONT_VERTICAL_METRICS.unitsPerEm;
                const ctParaH =
                  typeof style.lineHeight === 'number' && style.lineHeight > 0
                    ? visibleLines * style.lineHeight
                    : useCoreTextForCustom
                      ? paraH
                      : hasCjk
                        ? visibleLines * fontSize * 1.19
                        : visibleLines > 1 && isCaption12
                          ? singleLineBoxH + (visibleLines - 1) * 16
                          : isMultiLineWithSpacing && visibleLines > 1
                            ? visibleLines * fontSize * (fontSize >= 20 ? 1.18 : 1.19) +
                              (visibleLines - 1) * style.lineSpacing!
                            : visibleLines * iosNaturalLineH;
                const verticalSlack = Math.max(0, innerH - ctParaH);
                const centerPx = (verticalSlack / 2) * renderScale;
                ctYOffset =
                  padTop +
                  (verticalSlack >= 1.5 ? Math.round(centerPx) : Math.floor(centerPx)) /
                    renderScale;
              }
              if (isSingleLineClip) {
                canvas.save();
                canvas.clipRect(
                  ck.LTRBRect(padLeft, 0, padLeft + innerW, h),
                  ck.ClipOp.Intersect,
                  true
                );
              }
              let drawPadLeft = padLeft;
              let drawCtYOffset = ctYOffset;
              if (isUnscaledAlignedMat && totalMat) {
                const sx = totalMat[0] as number;
                const tx = totalMat[2] as number;
                const sy = totalMat[4] as number;
                const ty = totalMat[5] as number;
                drawPadLeft = (Math.round(sx * padLeft + tx) - tx) / sx;
                drawCtYOffset = (Math.round(sy * ctYOffset + ty) - ty) / sy;
              }
              const ctSrcRect = ck.LTRBRect(0, 0, ctBitmap.widthPx, ctBitmap.heightPx);
              const ctDstRect = ck.LTRBRect(drawPadLeft, drawCtYOffset, drawPadLeft + dstW, drawCtYOffset + dstH);
              if (typeof (canvas as unknown as { drawImageRectOptions?: Function }).drawImageRectOptions === 'function') {
                (canvas as unknown as {
                  drawImageRectOptions: (
                    img: unknown,
                    src: Float32Array,
                    dst: Float32Array,
                    filter: unknown,
                    mipmap: unknown,
                    paint: Paint
                  ) => void;
                }).drawImageRectOptions(
                  ctImg,
                  ctSrcRect,
                  ctDstRect,
                  ck.FilterMode.Linear,
                  ck.MipmapMode.None,
                  imgPaint
                );
              } else {
                canvas.drawImageRect(ctImg, ctSrcRect, ctDstRect, imgPaint);
              }
              if (isSingleLineClip) {
                canvas.restore();
              }
              drewWithCoreText = true;
            } finally {
              imgPaint.delete();
              ctImg.delete();
            }
          }
        }
      }
      if (!drewWithCoreText) {
        let drawY = yOffset;
        if (typeof style.lineHeight === 'number' && style.lineHeight > 0) {
          const lms = paragraph.getLineMetrics();
          const firstLine = lms[0];
          if (firstLine) {
            const nat = getNaturalLineMetrics(ck, provider, style);
            if (nat && style.lineHeight < nat.height - 0.01) {
              drawY += (style.lineHeight - nat.descent) - firstLine.baseline;
            }
          }
        }
        canvas.drawParagraph(paragraph, padLeft, drawY);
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

type BorderSide = 'Top' | 'Right' | 'Bottom' | 'Left';
const BORDER_SIDES: readonly BorderSide[] = ['Top', 'Right', 'Bottom', 'Left'];

/**
 * Per-side border width/color resolved the way React Native does: `border<Side>Width` and
 * `border<Side>Color` override the shorthand `borderWidth` / `borderColor`.
 */
function resolveBorderSides(
  style: NodeStyle
): Record<BorderSide, { width: number; color: string | undefined }> {
  const sides = {} as Record<BorderSide, { width: number; color: string | undefined }>;
  for (const side of BORDER_SIDES) {
    const sideWidth = style[`border${side}Width`];
    const sideColor = style[`border${side}Color`];
    sides[side] = {
      width: typeof sideWidth === 'number' ? sideWidth : (style.borderWidth ?? 0),
      color: typeof sideColor === 'string' ? sideColor : style.borderColor,
    };
  }
  return sides;
}

function drawBorder(
  ck: CanvasKit,
  canvas: Canvas,
  w: number,
  h: number,
  radius: number,
  style: NodeStyle
): void {
  const sides = resolveBorderSides(style);
  const uniform = BORDER_SIDES.every(
    (s) => sides[s].width === sides.Top.width && sides[s].color === sides.Top.color
  );
  if (!uniform) {
    drawPerSideBorder(ck, canvas, w, h, radius, style, sides);
    return;
  }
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
      style.cornerCurve,
      style.maskedCorners
    );
  } finally {
    paint.delete();
  }
}

/**
 * Non-uniform borders (e.g. React Navigation's `borderTopWidth: StyleSheet.hairlineWidth` tab
 * bar edge). Like React Native's RCTBorderDrawing, each side fills the band between the outer
 * edge and the inset inner edge, split from its neighbours along the corner diagonals.
 */
function drawPerSideBorder(
  ck: CanvasKit,
  canvas: Canvas,
  w: number,
  h: number,
  radius: number,
  style: NodeStyle,
  sides: Record<BorderSide, { width: number; color: string | undefined }>
): void {
  const t = Math.max(0, sides.Top.width);
  const r = Math.max(0, sides.Right.width);
  const b = Math.max(0, sides.Bottom.width);
  const l = Math.max(0, sides.Left.width);
  const wedges: Record<BorderSide, number[]> = {
    Top: [0, 0, w, 0, w - r, t, l, t],
    Right: [w, 0, w, h, w - r, h - b, w - r, t],
    Bottom: [w, h, 0, h, l, h - b, w - r, h - b],
    Left: [0, h, 0, 0, l, t, l, h - b],
  };
  const innerW = Math.max(0, w - l - r);
  const innerH = Math.max(0, h - t - b);
  const innerRadius = Math.max(0, radius - Math.max(t, r, b, l));
  const paint = new ck.Paint();
  canvas.save();
  try {
    paint.setAntiAlias(true);
    paint.setStyle(ck.PaintStyle.Fill);
    clipRoundedOrRect(ck, canvas, 0, 0, w, h, radius, style.cornerCurve);
    if (innerW > 0 && innerH > 0) {
      const innerRect = ck.LTRBRect(l, t, l + innerW, t + innerH);
      const clampedInner = Math.min(innerRadius, innerW / 2, innerH / 2);
      canvas.clipRRect(ck.RRectXY(innerRect, clampedInner, clampedInner), ck.ClipOp.Difference, true);
    }
    for (const side of BORDER_SIDES) {
      const { width, color } = sides[side];
      if (width <= 0 || !color) continue;
      const [x0, y0, x1, y1, x2, y2, x3, y3] = wedges[side] as [
        number, number, number, number, number, number, number, number,
      ];
      const pb = new ck.PathBuilder();
      pb.moveTo(x0, y0);
      pb.lineTo(x1, y1);
      pb.lineTo(x2, y2);
      pb.lineTo(x3, y3);
      pb.close();
      const wedge = pb.detachAndDelete();
      canvas.save();
      try {
        canvas.clipPath(wedge, ck.ClipOp.Intersect, true);
        paint.setColor(toSkiaColor(ck, color, [0, 0, 0, 0]));
        canvas.drawRect(ck.LTRBRect(0, 0, w, h), paint);
      } finally {
        canvas.restore();
        wedge.delete();
      }
    }
  } finally {
    canvas.restore();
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

function catransform3dToSkM44(t: readonly number[]): number[] {
  return [
    t[0]!, t[4]!, t[8]!, t[12]!,
    t[1]!, t[5]!, t[9]!, t[13]!,
    t[2]!, t[6]!, t[10]!, t[14]!,
    t[3]!, t[7]!, t[11]!, t[15]!,
  ];
}

/** True when a CATransform3D maps the layer's front face (z=0, normal +z) away from the camera. */
function isBackFacing3D(t: readonly number[]): boolean {
  const w0 = t[15]!;
  const wx = t[3]! + t[15]!;
  const wy = t[7]! + t[15]!;
  if (w0 === 0 || wx === 0 || wy === 0) return true;
  const x0 = t[12]! / w0;
  const y0 = t[13]! / w0;
  const xx = (t[0]! + t[12]!) / wx;
  const yx = (t[1]! + t[13]!) / wx;
  const xy = (t[4]! + t[12]!) / wy;
  const yy = (t[5]! + t[13]!) / wy;
  return (xx - x0) * (yy - y0) - (yx - y0) * (xy - x0) <= 0;
}

/** Layers that `paintNode` has open. Without one, the pixels of the canvas are what the next node is drawn on. */
let openLayers = 0;
/** The surface of `renderSceneWithSkia` in pixels. */
let surfaceSize = { width: 0, height: 0 };

function paintNode(
  ck: CanvasKit,
  canvas: Canvas,
  provider: TypefaceFontProvider,
  node: LayoutNode,
  options: SkiaRenderOptions,
  clipBounds: ClipBounds,
  telemetry: SkiaPaintTelemetry,
  activeTheme?: ThemeEnvironment,
  parentMatrix: AffineMatrix2D | null = null,
  vibrancyMode: Vibrancy | null = null,
  inheritedLayoutDirection: 'ltr' | 'rtl' = 'ltr',
  inheritedLocale?: string
): void {
  if (!node) return;
  const r = node.presentationRect ?? node.modelRect;
  if (!r) return;

  // Skip invisible virtualization spacer nodes
  if (node.key === '__virtual_leading_spacer' || node.key === '__virtual_trailing_spacer') {
    return;
  }

  const tr = node.presentationTransform ?? {
    translateX: 0,
    translateY: 0,
    scale: 1,
    scaleX: 1,
    scaleY: 1,
    rotate: 0,
    anchorX: 0.5,
    anchorY: 0.5,
    opacity: 1,
  };
  const opacity = tr.opacity ?? 1;
  if (opacity <= 0.001) return;

  const nodeTheme = node.theme ?? activeTheme;
  const baseStyle = resolveNodeStyleForTheme(node, node.style ?? {}, nodeTheme);
  const rawDir = (baseStyle as Record<string, unknown>).layoutDirection ?? node.semantics?.layoutDirection;
  const effectiveLayoutDirection: 'ltr' | 'rtl' =
    rawDir === 'rtl' ? 'rtl' : rawDir === 'ltr' ? 'ltr' : inheritedLayoutDirection;
  const rawLoc = (baseStyle as Record<string, unknown>).locale ?? node.semantics?.locale;
  const effectiveLocale: string | undefined =
    typeof rawLoc === 'string' && rawLoc.trim().length > 0 ? rawLoc.trim() : inheritedLocale;
  const style: NodeStyle =
    effectiveLayoutDirection === 'rtl' || effectiveLocale !== undefined
      ? {
          ...baseStyle,
          layoutDirection: effectiveLayoutDirection,
          ...(effectiveLocale !== undefined ? { locale: effectiveLocale } : {}),
        }
      : baseStyle;
  if (style.hidden === true) return;
  const hasTransform3d = Array.isArray(style.transform3d) && style.transform3d.length === 16;
  const hasSublayerTransform =
    Array.isArray(style.sublayerTransform) && style.sublayerTransform.length === 16;
  if (style.doubleSided === false && hasTransform3d && isBackFacing3D(style.transform3d!)) {
    return;
  }
  // Visual bounds in root space, including every ancestor's presentation transform
  const visRect = getVisualRectWithAncestors(node, parentMatrix);
  const childMatrix = composeNodeTransform(node, parentMatrix);
  const shadowMargin = (style.shadowRadius ?? 0) * 2 + Math.abs(style.shadowOffsetY ?? 0);
  const nodeBounds: ClipBounds = {
    x: visRect.x - shadowMargin,
    y: visRect.y - shadowMargin,
    width: visRect.width + shadowMargin * 2,
    height: visRect.height + shadowMargin * 2,
  };

  // O(visible) viewport culling: skip painting nodes completely outside the active clip rect
  const hasChildren = (node.children?.length ?? 0) > 0;
  const clipsChildren = style.overflow === 'hidden' || style.overflow === 'scroll';
  const intersectsClip =
    hasTransform3d || hasSublayerTransform || rectsIntersect(nodeBounds, clipBounds);
  if (!intersectsClip) {
    telemetry.culledNodes += 1;
    if (clipsChildren || !hasChildren) {
      return;
    }
    // Non-clipping container outside viewport: do not paint self, only its children
  } else {
    if (node.virtualization?.enabled) {
      telemetry.virtualizedTotalItems += node.virtualization.totalItems;
      telemetry.virtualizedRenderedItems += node.virtualization.renderedItems;
    }

    telemetry.paintedNodes += 1;
  }

  const radius = style.borderRadius ?? 0;
  const glass = normalizeGlassConfig(node);
  const hasMask = style.mask != null;

  let opacityPaint: Paint | null = null;
  let maskPaint: Paint | null = null;
  const usedOpacityLayer = opacity < 0.999;
  const opensLayer = usedOpacityLayer || hasMask;

  if (opensLayer) openLayers++;
  try {
    if (usedOpacityLayer) {
      opacityPaint = new ck.Paint();
      opacityPaint.setAlphaf(Math.max(0, Math.min(1, opacity)));
      canvas.saveLayer(opacityPaint);
    }

    canvas.save();
    if (hasTransform3d) {
      const ax = r.width * finiteNumber(tr.anchorX, 0.5);
      const ay = r.height * finiteNumber(tr.anchorY, 0.5);
      canvas.translate(r.x + ax, r.y + ay);
      canvas.concat(catransform3dToSkM44(style.transform3d!));
      canvas.translate(-ax, -ay);
    } else {
      applyPresentationTransform(canvas, r, tr);
    }

    if (hasMask) {
      canvas.saveLayer();
    }

    if (intersectsClip) {
      // 1. Drop shadow behind the node
      const paintsOnlyBorder =
        (style.borderWidth ?? 0) > 0 &&
        Boolean(style.borderColor) &&
        parseColorRGBA(style.backgroundColor)[3] === 0 &&
        !style.linearGradient &&
        !glass &&
        !node.text &&
        !node.imageBytes &&
        !node.imageBase64 &&
        !node.imagePath &&
        !node.svgPath &&
        !node.vectorDrawList;
      let shadowCornerRadius = radius;
      let shadowStyle = style;
      if (
        style.shadowColor &&
        !style.shadowPath &&
        shadowCornerRadius === 0 &&
        parseColorRGBA(style.backgroundColor)[3] === 0 &&
        Array.isArray(node.children) &&
        node.children.length === 1
      ) {
        const onlyChild = node.children[0]!;
        const childR = onlyChild.style?.borderRadius ?? 0;
        if (childR > 0) {
          shadowCornerRadius = childR;
          shadowStyle = {
            ...style,
            cornerCurve: onlyChild.style?.cornerCurve ?? style.cornerCurve,
            maskedCorners: onlyChild.style?.maskedCorners ?? style.maskedCorners,
          };
        }
      }
      const clipOutShadow =
        Boolean(glass) ||
        (!paintsOnlyBorder &&
          parseColorRGBA(style.backgroundColor)[3] === 0 &&
          !style.linearGradient &&
          !node.text &&
          !node.imageBytes &&
          !node.imageBase64 &&
          !node.imagePath &&
          !node.svgPath &&
          !node.vectorDrawList);
      drawShadow(
        ck,
        canvas,
        r.width,
        r.height,
        shadowCornerRadius,
        shadowStyle,
        paintsOnlyBorder,
        Boolean((style as Record<string, unknown>).__caLayerShadow),
        clipOutShadow
      );

      // 2. Surface fill: Liquid Glass OR solid/gradient fill + border
      if (glass) {
        drawLiquidGlass(ck, canvas, r.width, r.height, radius, style, glass);
      } else {
        drawFillOrGradient(ck, canvas, r.width, r.height, radius, style, vibrancyMode);
        if (!style.borderOverSublayers) {
          drawBorder(ck, canvas, r.width, r.height, radius, style);
        }
      }

      // 2b. Active focus ring for focused TextInput
      if (node.type === 'TextInput' && node.focused) {
        drawFocusRing(ck, canvas, r.width, r.height, radius, style);
      }

      // 3. Raster image content or 3D scene descriptor rasterization (if any)
      const drew3D = drawScene3DDescriptor(ck, canvas, r.width, r.height, radius, node, style, options.scale ?? 3);
      if (!drew3D) {
        drawRasterImage(ck, canvas, r.width, r.height, radius, node, style, options.imageCache);
        drawMapAnnotationsOverlay(ck, canvas, r.width, r.height, node);
      }

      // 4. VectorDrawList or legacy SVG vector / SF Symbol path (if any)
      const clipSelfContent = style.overflow === 'hidden' || style.overflow === 'scroll';
      if (clipSelfContent && (node.vectorDrawList || node.props?.vectorDrawList || node.svgPath)) {
        canvas.save();
        clipRoundedOrRect(ck, canvas, 0, 0, r.width, r.height, radius, style.cornerCurve, style.maskedCorners);
        drawSvgPath(ck, canvas, r.width, r.height, node, style, provider);
        canvas.restore();
      } else {
        drawSvgPath(ck, canvas, r.width, r.height, node, style, provider);
      }

      // 5. Real Skia Paragraph text (if any)
      const isVibrant =
        vibrancyMode !== null &&
        typeof node.text === 'string' &&
        beginSecondaryText(ck, canvas, vibrancyMode.surface, parseColorRGBA(style.color));
      drawNodeText(ck, canvas, provider, r.width, r.height, node, style, options.scale ?? 3);
      if (isVibrant) canvas.restore();

      // 6. Optional hitbox debug overlay
      if (options.showHitboxes && node.testID) {
        drawHitboxOverlay(ck, canvas, provider, r.width, r.height, node.testID);
      }
    }

    // Children keep root-space rects but inherit this node's transform (about its anchor):
    // undo only the local origin shift, so the canvas maps root space through `childMatrix`.
    const children =
      node.type === 'Text' && typeof node.text === 'string' && node.text.length > 0
        ? (node.children ?? []).filter((c) => c.type !== 'Text')
        : (node.children ?? []);
    if (children.length > 0) {
      canvas.save();
      if (hasSublayerTransform) {
        const ax = r.width * finiteNumber(tr.anchorX, 0.5);
        const ay = r.height * finiteNumber(tr.anchorY, 0.5);
        canvas.translate(ax, ay);
        canvas.concat(catransform3dToSkM44(style.sublayerTransform!));
        canvas.translate(-ax, -ay);
      }
      canvas.translate(-r.x, -r.y);

      let paintOrder = children;
      if (children.length > 1 && children.some((c) => (c.style?.zIndex ?? 0) !== 0)) {
        paintOrder = children
          .map((child, idx) => ({ child, idx, z: child.style?.zIndex ?? 0 }))
          .sort((a, b) => (a.z !== b.z ? a.z - b.z : a.idx - b.idx))
          .map((entry) => entry.child);
      }

      let childVibrancy = vibrancyMode;
      if (glass) {
        const tintSrc = style.backdropTint ?? glass.tintColor;
        if (tintSrc) {
          const isGlassSurface = (style.glassSpecularOpacity ?? glass.specularOpacity ?? 0) > 0;
          childVibrancy = vibrancyOver(tintSrc, isGlassSurface);
        }
      } else if (style.backgroundColor && parseColorRGBA(style.backgroundColor)[3] >= 0.95) {
        childVibrancy = null;
      }

      const mirrorRtlRow =
        effectiveLayoutDirection === 'rtl' &&
        (style.flexDirection === 'row' || node.semantics?.role === 12 /* OP_ROLE.HSTACK */);

      const paintChildrenWithSiblingVibrancy = (clipRect: ClipBounds) => {
        let activeVibrancy = childVibrancy;
        for (const child of paintOrder) {
          if (mirrorRtlRow && child.modelRect) {
            const cr = child.presentationRect ?? child.modelRect;
            const mirroredDx = r.x + r.width - (cr.x - r.x) - cr.width - cr.x;
            canvas.save();
            canvas.translate(mirroredDx, 0);
            paintNode(
              ck,
              canvas,
              provider,
              child,
              options,
              clipRect,
              telemetry,
              nodeTheme,
              childMatrix,
              activeVibrancy,
              effectiveLayoutDirection,
              effectiveLocale
            );
            canvas.restore();
          } else {
            paintNode(
              ck,
              canvas,
              provider,
              child,
              options,
              clipRect,
              telemetry,
              nodeTheme,
              childMatrix,
              activeVibrancy,
              effectiveLayoutDirection,
              effectiveLocale
            );
          }
          let bgCandidate: LayoutNode | null = child;
          let childGlass = normalizeGlassConfig(child);
          while (!childGlass && bgCandidate?.children && bgCandidate.children.length === 1) {
            bgCandidate = bgCandidate.children[0] ?? null;
            childGlass = bgCandidate ? normalizeGlassConfig(bgCandidate) : null;
          }
          const bgRect = bgCandidate?.presentationRect ?? bgCandidate?.modelRect;
          if (childGlass && bgRect && r.width > 0 && r.height > 0) {
            const coversParent =
              bgRect.width >= r.width * 0.9 && bgRect.height >= r.height * 0.9;
            if (coversParent) {
              const tintSrc = bgCandidate?.style?.backdropTint ?? childGlass.tintColor;
              if (tintSrc) {
                const isGlassSurface =
                  (bgCandidate?.style?.glassSpecularOpacity ?? childGlass.specularOpacity ?? 0) > 0;
                activeVibrancy = vibrancyOver(tintSrc, isGlassSurface);
              }
            }
          }
        }
      };

      const shouldClip = style.overflow === 'hidden' || style.overflow === 'scroll';
      if (shouldClip) {
        // Clip in the transformed space; cull children against its root-space AABB
        const childClip =
          hasTransform3d || hasSublayerTransform ? clipBounds : intersectBounds(clipBounds, visRect);
        canvas.save();
        clipRoundedOrRect(ck, canvas, r.x, r.y, r.width, r.height, radius, style.cornerCurve, style.maskedCorners);
        paintChildrenWithSiblingVibrancy(childClip);
        canvas.restore();
      } else {
        paintChildrenWithSiblingVibrancy(clipBounds);
      }
      canvas.restore();
    }

    if (intersectsClip && !glass && style.borderOverSublayers) {
      drawBorder(ck, canvas, r.width, r.height, radius, style);
    }

    if (hasMask) {
      const maskWrapper: SceneNodeInput = {
        type: 'View',
        style: { width: Math.max(1, r.width), height: Math.max(1, r.height) },
        children: [style.mask!],
      };
      const maskClip: ClipBounds = {
        x: 0,
        y: 0,
        width: Math.max(1, r.width),
        height: Math.max(1, r.height),
      };
      const maskRoot = computeLayout(maskWrapper, maskClip);
      const maskNode = maskRoot.children[0];
      maskPaint = new ck.Paint();
      maskPaint.setBlendMode(ck.BlendMode.DstIn);
      canvas.saveLayer(maskPaint);
      if (maskNode) {
        paintNode(ck, canvas, provider, maskNode, options, maskClip, telemetry, nodeTheme, null);
      }
      canvas.restore();
      canvas.restore();
    }

    canvas.restore();

    if (usedOpacityLayer) {
      canvas.restore();
    }
  } finally {
    if (opensLayer) openLayers--;
    maskPaint?.delete();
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

function collectSceneCjkSample(root: LayoutNode): string {
  let hasKr = false;
  let hasJp = false;
  let sample = '';
  const stack: LayoutNode[] = [root];
  while (stack.length > 0 && !(hasKr && hasJp)) {
    const cur = stack.pop()!;
    const candidates: string[] = [];
    if (typeof cur.text === 'string' && cur.text.length > 0) candidates.push(cur.text);
    if (typeof cur.placeholder === 'string' && cur.placeholder.length > 0) candidates.push(cur.placeholder);
    if (Array.isArray(cur.style?.textRuns)) {
      for (const r of cur.style.textRuns) {
        if (r.text) candidates.push(r.text);
      }
    }
    for (const s of candidates) {
      const det = detectCjkScripts(s);
      if (det.needsKorean && !hasKr) {
        hasKr = true;
        sample += s;
      }
      if (det.needsJapanese && !hasJp) {
        hasJp = true;
        sample += s;
      }
    }
    if (cur.children) {
      for (let i = cur.children.length - 1; i >= 0; i--) {
        stack.push(cur.children[i]!);
      }
    }
  }
  return sample;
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
  const cjkSample = collectSceneCjkSample(root);
  if (cjkSample.length > 0) {
    const disableSystemFonts = isTruthyEnvFlag(process.env.OPENPEACH_DISABLE_SYSTEM_FONTS);
    const disableCoreText = isTruthyEnvFlag(process.env.OPENPEACH_DISABLE_CORETEXT);
    if (disableSystemFonts || disableCoreText || process.platform !== 'darwin') {
      await ensureCjkFontsLoaded(cjkSample, fontProvider);
    }
  }

  const preset = options.device !== undefined ? resolveDevicePreset(options.device) : null;
  const defaultPreset = resolveDevicePreset();
  const logicalWidth =
    options.width ??
    preset?.width ??
    (root.modelRect && root.modelRect.width > 0 ? root.modelRect.width : defaultPreset.width);
  const logicalHeight =
    options.height ??
    preset?.height ??
    (root.modelRect && root.modelRect.height > 0 ? root.modelRect.height : defaultPreset.height);
  const scale = options.scale ?? preset?.scale ?? defaultPreset.scale;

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
    surfaceSize = { width: pixelWidth, height: pixelHeight };

    const rootDir: 'ltr' | 'rtl' =
      options.layoutDirection === 'rtl' ||
      (root.style as Record<string, unknown> | undefined)?.layoutDirection === 'rtl' ||
      root.semantics?.layoutDirection === 'rtl'
        ? 'rtl'
        : 'ltr';
    const rootLocale =
      options.locale ??
      (typeof (root.style as Record<string, unknown> | undefined)?.locale === 'string'
        ? ((root.style as Record<string, unknown>).locale as string)
        : root.semantics?.locale);

    canvas.save();
    canvas.scale(scale, scale);
    paintNode(
      ck,
      canvas,
      fontProvider,
      root,
      options,
      rootClip,
      telemetry,
      activeTheme,
      null,
      null,
      rootDir,
      rootLocale
    );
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

    let png: Uint8Array;
    if (options.encodePng === false) {
      png = new Uint8Array(0);
    } else {
      const encoded = snapshot.encodeToBytes(ck.ImageFormat.PNG, 100);
      if (!encoded) {
        throw new Error('Image.encodeToBytes(PNG) returned null');
      }
      png = new Uint8Array(encoded.buffer, encoded.byteOffset, encoded.byteLength).slice();
    }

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

/**
 * Determines whether OPCM rendering should route through the native Skia C++ compositor
 * via zero-copy `bun:ffi` (`libopenpeach_compositor.{dylib,so}`), falling back to
 * `canvaskit-wasm` only when explicitly requested or unavailable during bootstrap.
 */
export function shouldUseNativeCompositor(backendOption: 'auto' | 'native' | 'canvaskit' = 'auto'): boolean {
  if (backendOption === 'canvaskit') return false;
  const envBackend =
    typeof process !== 'undefined' && process.env
      ? process.env.OPENPEACH_COMPOSITOR_BACKEND?.trim().toLowerCase()
      : undefined;
  if (backendOption !== 'native' && envBackend === 'canvaskit') {
    return false;
  }
  return isNativeCompositorAvailable();
}

/**
 * Creates a persistent native Skia C++ compositor session when available.
 */
export function createNativeOpcmCompositor(
  options: NativeCompositorCreateOptions
): NativeCompositorSession {
  return new NativeCompositorSession(options);
}

/**
 * Routes a binary `OPCM` scene commit buffer through the zero-copy native Skia C++
 * compositor (`compositor-ffi.ts`) on Node/Bun, falling back to `canvaskit-wasm`
 * only when explicitly requested or when the native library is unavailable.
 * Defaults to `encodePng: false` for 120fps live loops; pass `encodePng: true` for snapshots.
 */
export async function renderOpcmWithSkia(
  commitBuf: Uint8Array,
  options: OpcmRenderOptions = {}
): Promise<OpcmRenderResult> {
  const preset = options.device !== undefined ? resolveDevicePreset(options.device) : null;
  const defaultPreset = resolveDevicePreset();
  const logicalWidth = options.width ?? preset?.width ?? defaultPreset.width;
  const logicalHeight = options.height ?? preset?.height ?? defaultPreset.height;
  const scale = options.scale ?? preset?.scale ?? defaultPreset.scale;
  const pixelWidth = Math.max(1, Math.round(logicalWidth * scale));
  const pixelHeight = Math.max(1, Math.round(logicalHeight * scale));
  const frameTimeSec = options.frameTimeSec ?? 0;
  const encodePng = options.encodePng === true;

  if (shouldUseNativeCompositor(options.backend)) {
    const ownedSession = options.session === undefined;
    const session =
      options.session ??
      new NativeCompositorSession({
        width: pixelWidth,
        height: pixelHeight,
        scale,
      });
    try {
      if (session.width !== pixelWidth || session.height !== pixelHeight || session.scale !== scale) {
        session.resize(pixelWidth, pixelHeight, scale);
      }
      const flags = options.forceFullRepaint
        ? OP_COMP_FLAG.FORCE_FULL_REPAINT
        : OP_COMP_FLAG.NONE;
      session.commitAndRender(commitBuf, frameTimeSec, flags);
      const rgba = ownedSession ? session.readPixels().slice() : session.readPixels();
      const png = encodePng ? session.encodePng() : new Uint8Array(0);
      const stats = session.getStats();
      return {
        width: pixelWidth,
        height: pixelHeight,
        scale,
        rgba,
        png,
        backend: 'Skia-Native-Compositor',
        nativeBackend: session.backend,
        stats,
      };
    } finally {
      if (ownedSession) {
        session.destroy();
      }
    }
  }

  // Fallback path: SceneCommitApplier -> CanvasKit-Wasm
  const applier = new SceneCommitApplier();
  applier.applyBytes(commitBuf);
  const sceneInput = applier.toSceneInput({ time: frameTimeSec }) ?? {
    type: 'View',
    style: { width: logicalWidth, height: logicalHeight },
  };
  const layoutRoot = computeLayout(sceneInput, {
    x: 0,
    y: 0,
    width: logicalWidth,
    height: logicalHeight,
  });
  const res = await renderSceneWithSkia(layoutRoot, {
    width: logicalWidth,
    height: logicalHeight,
    scale,
    encodePng,
  });
  return {
    width: res.width,
    height: res.height,
    scale: res.scale,
    rgba: res.rgba,
    png: res.png,
    backend: 'Skia-CanvasKit-Wasm',
  };
}

// ---------------------------------------------------------------------------
// 5. Pure-Bun PNG <-> RGBA Codec via CanvasKit
// ---------------------------------------------------------------------------

/** Whether Skia, which is also what the browser's compositor draws with, can read an encoded image. */
export async function decodesAsImage(bytes: Uint8Array): Promise<boolean> {
  const image = (await getCanvasKit()).MakeImageFromEncoded(bytes);
  image?.delete();
  return image !== null;
}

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
