/**
 * @openpeach/core — Environment-agnostic Skia text measurer factory
 *
 * `createSkiaTextMeasurer(ck, provider)` builds a synchronous `TextMeasurer` for
 * `setTextMeasurer` from any already-initialized CanvasKit instance and font provider.
 * It has no Node imports, so the browser runtime can install it with the CanvasKit it
 * loads in the page, while the CLI uses `installSkiaTextMeasurer` (skia-renderer.ts).
 *
 * The paragraph style (font families, SF Pro optical tracking, `opsz`/`wght` variations,
 * lineHeight multiplier, CoreText line-height floor) mirrors `buildSkiaParagraph` /
 * `measureTextSyncWithSkia` in skia-renderer.ts so layout width equals painted width.
 */

import type { CanvasKit, EmbindEnumEntity, Paragraph, ParagraphBuilder, TypefaceFontProvider } from 'canvaskit-wasm';
import type { NodeStyle, TextLineMetric, TextMeasurer, TextMetrics } from './scene.ts';
import { resolveDevicePreset } from './device-presets.ts';
import { IOS_SYSTEM_FONT_VERTICAL_METRICS, iosSystemTextBoxHeight } from './ios-system-font.ts';
import { projectFontLineHeightRatio } from './project-fonts.ts';
import { addTextWithSystemGlyphs, textIndexFromParagraph, type SystemGlyphPiece } from './system-glyphs.ts';

export const DEFAULT_MEASURE_CACHE_MAX = 16_384;

export interface SkiaTextMeasurerOptions {
  /** Maximum number of cached measurements retained in the O(1) LRU cache (default: 16_384). Pass 0 to disable caching. */
  maxEntries?: number;
}

let preferredLanguagesState: string[] = [];
let preferredLanguagesKey = '';

export function getPreferredLanguages(): readonly string[] {
  return preferredLanguagesState;
}

export function setPreferredLanguages(languages: readonly string[]): void {
  preferredLanguagesState = languages.map((l) => l.trim()).filter((l) => l.length > 0);
  preferredLanguagesKey = preferredLanguagesState.join(',');
}

function preferJapaneseFallback(): boolean {
  const first = preferredLanguagesState[0]?.toLowerCase() ?? '';
  return first === 'ja' || first.startsWith('ja-') || first.startsWith('ja_');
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
  if (preferJapaneseFallback()) {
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

function mapFontWeight(ck: CanvasKit, numericWeight: number): EmbindEnumEntity {
  if (numericWeight <= 150) return ck.FontWeight.Thin;
  if (numericWeight <= 250) return ck.FontWeight.ExtraLight;
  if (numericWeight <= 350) return ck.FontWeight.Light;
  if (numericWeight <= 450) return ck.FontWeight.Normal;
  if (numericWeight <= 550) return ck.FontWeight.Medium;
  if (numericWeight <= 650) return ck.FontWeight.SemiBold;
  if (numericWeight <= 750) return ck.FontWeight.Bold;
  if (numericWeight <= 850) return ck.FontWeight.ExtraBold;
  return ck.FontWeight.Black;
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

/** Apple CoreText optical tracking for SF Pro (applied when no explicit letterSpacing). */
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

function buildParagraph(
  ck: CanvasKit,
  provider: TypefaceFontProvider,
  text: string,
  style: NodeStyle,
  lineWidth: number
): { builder: ParagraphBuilder; paragraph: Paragraph; pieces: SystemGlyphPiece[] } {
  const fontSize = style.fontSize ?? 16;
  const heightMultiplier =
    style.lineHeight && style.lineHeight > fontSize * 1.19 && fontSize > 0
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
  // Measure as the CoreText rasterizer draws: an explicit letterSpacing is NSKern, which CoreText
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

  const textStyle = {
    fontFamilies: families,
    fontSize,
    letterSpacing,
    fontStyle: { weight: mapFontWeight(ck, numericWeight) },
    fontVariations: [
      { axis: 'wght', value: numericWeight },
      { axis: 'opsz', value: fontSize },
    ],
    fontFeatures: baseFontFeatures,
    heightMultiplier,
    halfLeading: heightMultiplier !== undefined,
  };
  const paraStyle = new ck.ParagraphStyle({
    // SkParagraph's rounding hack floors the layout width to a whole point, so text laid out at its
    // own fractional width would lose its last letters.
    applyRoundingHack: false,
    textAlign: mapTextAlign(ck, style.textAlign),
    maxLines: typeof style.maxLines === 'number' && style.maxLines > 0 ? style.maxLines : undefined,
    ellipsis: typeof style.ellipsis === 'string' ? style.ellipsis : style.maxLines ? '…' : undefined,
    textStyle: textStyle as Record<string, unknown>,
  });

  const builder = ck.ParagraphBuilder.MakeFromFontProvider(paraStyle, provider);
  const pieces: SystemGlyphPiece[] = [];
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
        fontFamilies: runFamilies,
        fontSize: runSize,
        letterSpacing: runLetterSpacing,
        fontStyle: { weight: mapFontWeight(ck, runWeight) },
        fontVariations: [
          { axis: 'wght', value: runWeight },
          { axis: 'opsz', value: runSize },
        ],
        fontFeatures: runFontFeatures,
        heightMultiplier,
        halfLeading: heightMultiplier !== undefined,
      };
      builder.pushStyle(new ck.TextStyle(runTextStyle as Record<string, unknown>));
      pieces.push(
        ...addTextWithSystemGlyphs(ck, provider, builder, run.text, runTextStyle, {
          fontSize: runSize,
          fontWeight: runWeight,
          letterSpacing: runExplicitKern,
          lineWidth,
        })
      );
      builder.pop();
    }
  } else if (opticalTracking !== undefined && /[\u3000-\u9fff\uac00-\ud7af\u3130-\u318f]/.test(text)) {
    // SF Pro optical tracking applies only to Latin/SF Pro glyphs in CoreText, not to
    // CJK fallback fonts (Apple SD Gothic Neo / Hiragino Sans). Split CJK segments so
    // Skia measurement doesn't shrink CJK lines and cause premature wrapping in CoreText.
    const cjkRe = /[\u3000-\u9fff\uac00-\ud7af\u3130-\u318f]+|[^\u3000-\u9fff\uac00-\ud7af\u3130-\u318f]+/g;
    let m: RegExpExecArray | null;
    while ((m = cjkRe.exec(text)) !== null) {
      const seg = m[0];
      const isCjkSeg = /[\u3000-\u9fff\uac00-\ud7af\u3130-\u318f]/.test(seg[0]!);
      if (isCjkSeg) {
        const cjkTextStyle = { ...textStyle, letterSpacing: explicitKern };
        builder.pushStyle(new ck.TextStyle(cjkTextStyle as Record<string, unknown>));
        pieces.push(...addTextWithSystemGlyphs(ck, provider, builder, seg, cjkTextStyle, glyphs));
        builder.pop();
      } else {
        pieces.push(...addTextWithSystemGlyphs(ck, provider, builder, seg, textStyle, glyphs));
      }
    }
  } else {
    pieces.push(...addTextWithSystemGlyphs(ck, provider, builder, text, textStyle, glyphs));
  }
  return { builder, paragraph: builder.build(), pieces };
}

/**
 * CoreText `NSLineBreakStrategy.standard` (.pushOut) helper: when a multi-line paragraph would
 * leave a single orphan word alone on its last line, binds the penultimate word to that orphan
 * word with a non-breaking space (`\u00A0`) so both move to the last line together.
 * Returns the candidate text (same UTF-16 length as `content`) or `null` if no rewrite applies.
 */
export function findOrphanWordBreakText(
  content: string,
  rawMetrics: ReadonlyArray<{
    startIndex: number;
    endIndex: number;
    endExcludingWhitespaces?: number;
    isHardBreak?: boolean;
  }>,
  indexOf: (idx: number) => number,
  maxLines?: number
): string | null {
  if (rawMetrics.length < 2) return null;
  if (typeof maxLines === 'number' && maxLines > 0 && rawMetrics.length >= maxLines) {
    const lastEnd = indexOf(rawMetrics[rawMetrics.length - 1]!.endIndex);
    if (lastEnd < content.length) return null;
  }

  let chars: string[] | null = null;
  let paraStartLine = 0;
  for (let i = 0; i < rawMetrics.length; i++) {
    const lm = rawMetrics[i]!;
    const isLastOfPara = Boolean(lm.isHardBreak) || i === rawMetrics.length - 1;
    if (!isLastOfPara) continue;

    const lineCount = i - paraStartLine + 1;
    if (lineCount >= 2) {
      const lastStart = indexOf(lm.startIndex);
      const lastEndRaw =
        typeof lm.endExcludingWhitespaces === 'number' && lm.endExcludingWhitespaces >= lm.startIndex
          ? lm.endExcludingWhitespaces
          : lm.endIndex;
      const lastEnd = indexOf(lastEndRaw);
      const lastText = content.slice(lastStart, lastEnd);
      // Orphan = single non-empty word with no internal whitespace on the last line
      if (lastText.length > 0 && !/\s/.test(lastText)) {
        const prev = rawMetrics[i - 1]!;
        const prevStart = indexOf(prev.startIndex);
        const prevEndRaw =
          typeof prev.endExcludingWhitespaces === 'number' && prev.endExcludingWhitespaces >= prev.startIndex
            ? prev.endExcludingWhitespaces
            : prev.endIndex;
        const prevEnd = indexOf(prevEndRaw);
        const prevText = content.slice(prevStart, prevEnd);
        // Penultimate line must have >= 2 words so pulling its last word down doesn't empty it
        if (/\s/.test(prevText) && lastStart > 0 && content[lastStart - 1] === ' ') {
          if (!chars) chars = Array.from(content);
          // Only bind when UTF-16 index matches single-code-unit ASCII space at lastStart - 1
          if (chars.length === content.length && chars[lastStart - 1] === ' ') {
            chars[lastStart - 1] = '\u00A0';
          }
        }
      }
    }
    paraStartLine = i + 1;
  }

  return chars ? chars.join('') : null;
}

function measureWithParagraph(
  ck: CanvasKit,
  provider: TypefaceFontProvider,
  content: string,
  style: NodeStyle,
  layoutWidth: number
): TextMetrics {
  const fontSize = style.fontSize ?? 16;
  const fallbackLineHeight = style.lineHeight ?? Math.round(fontSize * 1.35);
  let builder: ParagraphBuilder | null = null;
  let paragraph: Paragraph | null = null;
  try {
    let built = buildParagraph(ck, provider, content, style, layoutWidth);
    builder = built.builder;
    paragraph = built.paragraph;
    paragraph.layout(layoutWidth);

    let rawMetrics = paragraph.getLineMetrics();
    let indexOf = (index: number) => textIndexFromParagraph(built.pieces, index);
    if (
      style.lineBreakStrategy === 'standard' &&
      Number.isFinite(layoutWidth) &&
      style.maxLines !== 1 &&
      !(Array.isArray(style.textRuns) && style.textRuns.length > 1)
    ) {
      const candidateText = findOrphanWordBreakText(content, rawMetrics, indexOf, style.maxLines);
      if (candidateText !== null) {
        const candBuilt = buildParagraph(ck, provider, candidateText, style, layoutWidth);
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
    const measuredWidth =
      isSingleLineTruncated
        ? longestLine
        : lines.length <= 1
          ? Math.min(layoutWidth, Math.max(longestLine, maxIntrinsic))
          : longestLine > 0
            ? Math.min(layoutWidth, longestLine)
            : Math.min(layoutWidth, maxIntrinsic);
    const measuredHeight = paragraph.getHeight();
    // Without an explicit lineHeight the line box is UIFont.lineHeight, not Skia's whole-point line.
    const extraLineSpacing =
      typeof style.lineSpacing === 'number' && Number.isFinite(style.lineSpacing) && style.lineSpacing > 0
        ? style.lineSpacing
        : 0;
    const scale = resolveDevicePreset().scale;
    const lineCnt = Math.max(1, lines.length);
    const naturalSystemLineH =
      (fontSize *
        (IOS_SYSTEM_FONT_VERTICAL_METRICS.ascender + IOS_SYSTEM_FONT_VERTICAL_METRICS.descender)) /
      IOS_SYSTEM_FONT_VERTICAL_METRICS.unitsPerEm;
    const families = resolveFontFamilies(style);
    const projectFontRatio = projectFontLineHeightRatio(families[0]!);
    const height =
      style.lineHeight == null && fontSize > 0
        ? projectFontRatio !== null
          ? Math.ceil((lineCnt * fontSize * projectFontRatio + (lineCnt - 1) * extraLineSpacing) * scale) / scale
          : lineCnt > 1 && extraLineSpacing > 0
          ? Math.ceil(
              (lineCnt * naturalSystemLineH + (lineCnt - 1) * extraLineSpacing) * scale
            ) / scale
          : iosSystemTextBoxHeight(lineCnt, fontSize, scale)
        : Math.ceil((measuredHeight > 0 ? measuredHeight : fallbackLineHeight) * 100) / 100;

    // Skia Paragraph with negative SF Pro optical tracking wraps when laid out at exact
    // maxIntrinsicWidth; keep 0.5pt slack only for system SF Pro, not custom fonts.
    const usesSystemSF =
      !style.fontFamily ||
      families[0] === 'System' ||
      families[0] === 'SF Pro' ||
      families[0] === 'SF Pro Text' ||
      families[0] === 'SF Pro Display';
    const widthSlack = usesSystemSF ? 0.5 : 0;
    return {
      width: Math.min(layoutWidth, Math.ceil((measuredWidth + widthSlack) * scale) / scale),
      height,
      lines: lines.length > 0 ? lines : [content],
      lineMetrics,
    };
  } finally {
    paragraph?.delete();
    builder?.delete();
  }
}

function freezeTextMetrics(metrics: TextMetrics): TextMetrics {
  Object.freeze(metrics.lines);
  if (metrics.lineMetrics) {
    for (let i = 0; i < metrics.lineMetrics.length; i++) {
      Object.freeze(metrics.lineMetrics[i]);
    }
    Object.freeze(metrics.lineMetrics);
  }
  return Object.freeze(metrics);
}

function buildRunsKey(style: NodeStyle): string {
  const runs = style.textRuns;
  if (!Array.isArray(runs) || runs.length <= 1) return '';
  return runs
    .map(
      (r) =>
        `${r.fontFamily ?? ''}:${r.fontSize ?? ''}:${r.fontWeight ?? ''}:${r.letterSpacing ?? ''}:${r.fontTraits ?? ''}:${r.text.length}`
    )
    .join(',');
}

/**
 * Creates a synchronous Skia-backed `TextMeasurer` bound to `ck` + `provider`.
 * Install it with `setTextMeasurer(createSkiaTextMeasurer(ck, provider))`.
 */
export function createSkiaTextMeasurer(
  ck: CanvasKit,
  provider: TypefaceFontProvider,
  options?: SkiaTextMeasurerOptions
): TextMeasurer {
  const rawMax = options?.maxEntries;
  const maxEntries =
    typeof rawMax === 'number' && Number.isFinite(rawMax)
      ? Math.max(0, Math.floor(rawMax))
      : DEFAULT_MEASURE_CACHE_MAX;
  const cache = new Map<string, TextMetrics>();

  const lruGet = (key: string): TextMetrics | undefined => {
    const cached = cache.get(key);
    if (cached !== undefined) {
      cache.delete(key);
      cache.set(key, cached);
    }
    return cached;
  };

  const lruSet = (key: string, value: TextMetrics): void => {
    if (maxEntries <= 0) return;
    if (cache.has(key)) {
      cache.delete(key);
    } else if (cache.size >= maxEntries) {
      const oldestKey = cache.keys().next().value;
      if (oldestKey !== undefined) {
        cache.delete(oldestKey);
      }
    }
    cache.set(key, value);
  };

  return (text, style, maxWidth) => {
    const fontSize = style.fontSize ?? 16;
    const runsKey = buildRunsKey(style);
    if (!text || text.length === 0) {
      const emptyKey = `\0empty|${preferredLanguagesKey}|${fontSize}|${style.lineHeight ?? ''}|${style.lineSpacing ?? ''}|${style.fontWeight ?? ''}|${style.fontFamily ?? ''}|${style.letterSpacing ?? ''}|${style.fontTraits ?? ''}|${runsKey}`;
      if (maxEntries > 0) {
        const cached = lruGet(emptyKey);
        if (cached !== undefined) return cached;
      }
      let emptyHeight = style.lineHeight;
      if (emptyHeight == null && fontSize > 0) {
        const spaceMetrics = measureWithParagraph(ck, provider, ' ', style, 1e6);
        emptyHeight = spaceMetrics.height > 0 ? spaceMetrics.height : Math.round(fontSize * 1.35);
      }
      const result = freezeTextMetrics({
        width: 0,
        height: emptyHeight ?? Math.round(fontSize * 1.35),
        lines: [''],
        lineMetrics: [],
      });
      lruSet(emptyKey, result);
      return result;
    }
    const content = typeof text === 'string' ? text : String(text);
    const layoutWidth = Number.isFinite(maxWidth) && maxWidth > 0 ? maxWidth : 1e6;
    const key = `${preferredLanguagesKey}|${fontSize}|${style.lineHeight ?? ''}|${style.lineSpacing ?? ''}|${style.fontWeight ?? ''}|${style.fontFamily ?? ''}|${style.letterSpacing ?? ''}|${style.fontTraits ?? ''}|${style.textAlign ?? ''}|${style.maxLines ?? ''}|${style.ellipsis ?? ''}|${style.lineBreakStrategy ?? ''}|${runsKey}|${layoutWidth}|${content}`;
    if (maxEntries > 0) {
      const cached = lruGet(key);
      if (cached !== undefined) return cached;
    }
    const result = freezeTextMetrics(measureWithParagraph(ck, provider, content, style, layoutWidth));
    lruSet(key, result);
    return result;
  };
}
