/**
 * @openpeach/core — Text the registered fonts have no glyphs for
 *
 * The fonts the page ships cover Latin only. Phones and browsers draw every other character with a font
 * of the system, so this does too: the browser's 2D canvas draws it, and the paragraph keeps a
 * placeholder as wide as the canvas says. Nothing is downloaded, and measuring and drawing agree because
 * both ask the same canvas. `compositor-worker.js` holds the drawing side with a copy of this logic
 * between its <worker-system-glyphs> marks; packages/web/test/compositor-system-glyphs.test.ts compares them.
 */

import type { CanvasKit, ParagraphBuilder, TypefaceFontProvider } from 'canvaskit-wasm';

/** The system's own text and emoji fonts; the browser adds the font for each script itself. */
const SYSTEM_FONT_STACK =
  'system-ui, -apple-system, "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif';

/** Characters drawn as emoji by default, or asked to be by U+FE0F or a keycap. */
const EMOJI = /\p{Emoji_Presentation}|\uFE0F|\u20E3/u;
/** Scripts that wrap between any two characters. Others stay whole words, Korean too, as in UILabel on iOS 17. */
const WRAPS_ANYWHERE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Bopomofo}\u3000-\u303f\uff00-\uffef]/u;
/** Punctuation that stays with the character before it, or after it. */
const CLOSING = /^[\p{Pe}\p{Pf}\p{Po}\u30fc]$/u;
const OPENING = /^[\p{Ps}\p{Pi}]+$/u;

export interface SystemGlyphPiece {
  text: string;
  /** Drawn by the system's fonts instead of a registered one. */
  system: boolean;
}

export interface SystemGlyphStyle {
  fontSize: number;
  fontWeight: number;
  /** Added after every character. */
  letterSpacing?: number;
  /** A word wider than this is split between its characters, as it would run out of its line. */
  lineWidth?: number;
}

export type SystemTextWidth = (text: string, style: SystemGlyphStyle) => number;

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

/** Splits text at the places where it changes to a system font and back, and where that font may wrap. */
export function splitSystemGlyphs(text: string, isCovered: (codePoint: number) => boolean): SystemGlyphPiece[] {
  const pieces: SystemGlyphPiece[] = [];
  for (const { segment } of graphemes.segment(text)) {
    const system = EMOJI.test(segment) || [...segment].some((char) => !isCovered(char.codePointAt(0)!));
    const last = pieces.at(-1);
    const joins =
      last?.system === system &&
      (!system ||
        CLOSING.test(segment) ||
        OPENING.test(last.text) ||
        ![last.text, segment].some((part) => EMOJI.test(part) || WRAPS_ANYWHERE.test(part)));
    if (last && joins) last.text += segment;
    else pieces.push({ text: segment, system });
  }
  return pieces;
}

/** Asks a 2D canvas for the width a system font gives a text. Without one, a character is as wide as it is high. */
export function createSystemTextWidth(): SystemTextWidth {
  const context = typeof OffscreenCanvas === 'undefined' ? null : new OffscreenCanvas(1, 1).getContext('2d');
  return (text, { fontSize, fontWeight, letterSpacing = 0 }) => {
    const characters = [...graphemes.segment(text)].length;
    if (!context) return characters * (fontSize + letterSpacing);
    context.font = `${fontWeight} ${fontSize}px ${SYSTEM_FONT_STACK}`;
    return context.measureText(text).width + characters * letterSpacing;
  };
}

const coverage = new WeakMap<TypefaceFontProvider, Map<string, Map<number, boolean>>>();

/** Whether one of `families` has a glyph for each code point of `text`; Skia is asked once per code point. */
function coveredCodePoints(
  ck: CanvasKit,
  provider: TypefaceFontProvider,
  families: readonly string[],
  text: string
): (codePoint: number) => boolean {
  const byFamilies = coverage.get(provider) ?? new Map<string, Map<number, boolean>>();
  coverage.set(provider, byFamilies);
  const key = families.join();
  const known = byFamilies.get(key) ?? new Map<number, boolean>();
  byFamilies.set(key, known);
  const unknown = [...new Set(text)].filter((char) => !known.has(char.codePointAt(0)!));
  if (unknown.length > 0) {
    const style = new ck.ParagraphStyle({ textStyle: { fontFamilies: [...families], fontSize: 16 } });
    const builder = ck.ParagraphBuilder.MakeFromFontProvider(style, provider);
    builder.addText(unknown.join(''));
    const paragraph = builder.build();
    paragraph.layout(1e6);
    const missing = new Set(paragraph.unresolvedCodepoints());
    paragraph.delete();
    builder.delete();
    for (const char of unknown) known.set(char.codePointAt(0)!, !missing.has(char.codePointAt(0)!));
  }
  return (codePoint) => known.get(codePoint) ?? true;
}

/** The registered font's line above and below the baseline, which a placeholder takes on to leave lines as high as they were. */
function lineBox(ck: CanvasKit, provider: TypefaceFontProvider, textStyle: Record<string, unknown>) {
  const builder = ck.ParagraphBuilder.MakeFromFontProvider(new ck.ParagraphStyle({ textStyle }), provider);
  builder.addText('x');
  const paragraph = builder.build();
  paragraph.layout(1e6);
  const { ascent, descent } = paragraph.getLineMetrics()[0]!;
  paragraph.delete();
  builder.delete();
  return { ascent, descent };
}

/** `builder.addText` for a text whose characters the registered fonts may lack. Returns what it added. */
export function addTextWithSystemGlyphs(
  ck: CanvasKit,
  provider: TypefaceFontProvider,
  builder: ParagraphBuilder,
  text: string,
  textStyle: Record<string, unknown> & { fontFamilies: string[] },
  glyphs: SystemGlyphStyle,
  widthOf?: SystemTextWidth
): SystemGlyphPiece[] {
  // Every registered font has the Latin of U+0000-U+024F, apart from keycap and other emoji sequences.
  if (!/[^\u0000-\u024f]/.test(text)) {
    builder.addText(text);
    return [{ text, system: false }];
  }
  const width = (piece: string) => (widthOf ??= createSystemTextWidth())(piece, glyphs);
  const pieces = splitSystemGlyphs(text, coveredCodePoints(ck, provider, textStyle.fontFamilies, text)).flatMap((piece) =>
    piece.system && width(piece.text) > (glyphs.lineWidth ?? Infinity)
      ? [...graphemes.segment(piece.text)].map(({ segment }) => ({ text: segment, system: true }))
      : [piece]
  );
  let line: { ascent: number; descent: number } | undefined;
  for (const piece of pieces) {
    if (!piece.system) {
      builder.addText(piece.text);
      continue;
    }
    line ??= lineBox(ck, provider, textStyle);
    builder.addPlaceholder(
      width(piece.text),
      line.ascent + line.descent,
      ck.PlaceholderAlignment.Baseline,
      ck.TextBaseline.Alphabetic,
      line.ascent
    );
  }
  return pieces;
}

/** Turns an index into the paragraph, where a placeholder is one unit long, into an index into its text. */
export function textIndexFromParagraph(pieces: readonly SystemGlyphPiece[], index: number): number {
  let inParagraph = 0;
  let inText = 0;
  for (const { text, system } of pieces) {
    const length = system ? 1 : text.length;
    if (index < inParagraph + length) return inText + (system ? 0 : index - inParagraph);
    inParagraph += length;
    inText += text.length;
  }
  return inText;
}
