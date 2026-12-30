/**
 * Host side of the SDK's text measurement (plan: .omo/plans/architecture-switch.md, track T4).
 *
 * `op_text_measure` (op_commit.h) hands the engine a `text` encoding (the same bytes a TEXT
 * SET_CONTENT carries) and a wrap width. The host maps it onto the scene IR's text style with
 * `commitTextToSceneText` and measures it with the installed Skia measurer
 * (`skia-text-measurer.ts`), so UILabel and CoreText size text with the same paragraph the
 * compositor paints. The commit applier maps TEXT content through the same function.
 */
import type { NodeStyle, TextMeasurer, TextMetrics, TextRunStyle } from './scene.ts';
import { getTextMeasurer } from './scene.ts';
import { IOS_SYSTEM_FONT_VERTICAL_METRICS } from './ios-system-font.ts';
import { projectFontLineHeightRatio, resolveProjectFont } from './project-fonts.ts';
import {
  CommitFormatError,
  type CommitText,
  type Rgba,
  decodeCommitText,
  OP_FONT_TRAIT,
  OP_LINE_BREAK,
  OP_STATUS,
  OP_TEXT_ALIGN,
  OP_TEXT_METRICS,
} from './scene-commit-format.ts';

/**
 * `UIFont.Weight` raw values, read on the iOS 27.2 simulator runtime (24B8117, Xcode 27.2) by
 * printing `Double(UIFont.Weight.<name>.rawValue)`; the SDK's UIFont.swift carries the same values.
 * Each maps to the CSS weight React Native's RCTFont.mm pairs it with (100 = ultraLight,
 * 200 = thin, ... 900 = black).
 */
export const UIFONT_WEIGHTS: ReadonlyArray<{ raw: number; css: number }> = Object.freeze([
  { raw: -0.800000011920929, css: 100 },
  { raw: -0.6000000238418579, css: 200 },
  { raw: -0.4000000059604645, css: 300 },
  { raw: 0, css: 400 },
  { raw: 0.23000000417232513, css: 500 },
  { raw: 0.30000001192092896, css: 600 },
  { raw: 0.4000000059604645, css: 700 },
  { raw: 0.5600000023841858, css: 800 },
  { raw: 0.6200000047683716, css: 900 },
]);

export function cssWeightFromUIFontWeight(raw: number): number {
  let best = UIFONT_WEIGHTS[3]!;
  for (const weight of UIFONT_WEIGHTS) {
    if (Math.abs(weight.raw - raw) < Math.abs(best.raw - raw)) best = weight;
  }
  return best.css;
}

function cssColor([r, g, b, a]: Rgba): string {
  const channel = (value: number) => Math.round(Math.min(1, Math.max(0, value)) * 255);
  return `rgba(${channel(r)}, ${channel(g)}, ${channel(b)}, ${Math.min(1, Math.max(0, a))})`;
}

function textAlign(alignment: number): NodeStyle['textAlign'] {
  switch (alignment) {
    case OP_TEXT_ALIGN.CENTER:
      return 'center';
    case OP_TEXT_ALIGN.RIGHT:
      return 'right';
    case OP_TEXT_ALIGN.JUSTIFIED:
      return 'justify';
    case OP_TEXT_ALIGN.NATURAL:
      return 'start';
    default:
      return 'left';
  }
}

/**
 * `UIFont.lineHeight` of the system font ((ascender + descender) / unitsPerEm per point) or of a font
 * the app bundles; undefined for any other family.
 */
function naturalLineHeight(fontSize: number, family: string | undefined): number | undefined {
  if (family !== undefined) {
    const ratio = projectFontLineHeightRatio(family);
    return ratio === null ? undefined : fontSize * ratio;
  }
  const { ascender, descender, unitsPerEm } = IOS_SYSTEM_FONT_VERTICAL_METRICS;
  return (fontSize * (ascender + descender)) / unitsPerEm;
}

/**
 * NSParagraphStyle line height: the natural line height times `lineHeightMultiple`, clamped to
 * `minimumLineHeight`/`maximumLineHeight` (0 = no bound). Returns undefined when the natural
 * line box applies. A family whose natural height is unknown is pinned only by equal minimum and
 * maximum line heights.
 */
function paragraphLineHeight(text: CommitText, fontSize: number, family: string | undefined): number | undefined {
  const { minimumLineHeight: min, maximumLineHeight: max, lineHeightMultiple: multiple } = text;
  if (min > 0 && min === max) return min;
  if (min <= 0 && max <= 0 && multiple <= 0) return undefined;
  const natural = naturalLineHeight(fontSize, family);
  if (natural === undefined) return undefined;
  let height = multiple > 0 ? natural * multiple : natural;
  if (max > 0) height = Math.min(height, max);
  if (min > 0) height = Math.max(height, min);
  return height === natural ? undefined : height;
}

export interface SceneTextRun extends TextRunStyle {
  text: string;
  fontSize: number;
  fontWeight: number;
  color: string;
}

export interface SceneText {
  text: string;
  style: NodeStyle;
  runs: SceneTextRun[];
}

function runHasRichDifference(
  a: SceneTextRun,
  b: SceneTextRun
): boolean {
  return (
    a.fontFamily !== b.fontFamily ||
    a.fontSize !== b.fontSize ||
    a.fontWeight !== b.fontWeight ||
    a.color !== b.color ||
    a.letterSpacing !== b.letterSpacing ||
    a.fontTraits !== b.fontTraits ||
    a.underlineStyle !== b.underlineStyle ||
    a.strikethroughStyle !== b.strikethroughStyle ||
    a.baselineOffset !== b.baselineOffset
  );
}

/** The font a run is measured and drawn with. The scene carries this name, so both use one face. */
export function runFont(run: CommitText['runs'][number]): { fontFamily?: string; fontWeight: number } {
  const fontWeight = cssWeightFromUIFontWeight(run.fontWeight);
  if (run.fontFamily === '') return { fontWeight };
  const face = resolveProjectFont(run.fontFamily, fontWeight, (run.fontTraits & OP_FONT_TRAIT.ITALIC) !== 0);
  return face ? { fontFamily: face.family, fontWeight: face.weight } : { fontFamily: run.fontFamily, fontWeight };
}

/**
 * Maps a commit `text` onto the scene IR's text string, base style, and per-run rich styles.
 * Multi-run `CommitText` preserves each run's font family, size, weight, color, kern, and
 * decoration attributes in `runs` (and `style.textRuns` when multiple runs are present) so
 * both measurement and rendering preserve rich inline typography instead of flattening to run 0.
 * `NSLineBreakMode` truncation modes draw an ellipsis on the last allowed line, while wrapping
 * and clipping modes cut without one.
 */
export function commitTextToSceneText(text: CommitText): SceneText {
  const content = text.runs.map((run) => run.text).join('');
  const runs: SceneTextRun[] = text.runs.map((run) => {
    const mapped: SceneTextRun = {
      text: run.text,
      fontSize: run.fontSize,
      ...runFont(run),
      color: cssColor(run.color),
    };
    if (run.kern !== 0) mapped.letterSpacing = run.kern;
    if (run.fontTraits !== 0) mapped.fontTraits = run.fontTraits;
    if (run.underlineStyle !== 0) mapped.underlineStyle = run.underlineStyle;
    if (run.strikethroughStyle !== 0) mapped.strikethroughStyle = run.strikethroughStyle;
    if (run.baselineOffset !== 0) mapped.baselineOffset = run.baselineOffset;
    return mapped;
  });

  const first = text.runs[0];
  const firstMapped = runs[0];
  const style: NodeStyle = { textAlign: textAlign(text.alignment), __dynamicTypeScaled: true };
  if (first && firstMapped) {
    style.fontSize = firstMapped.fontSize;
    style.fontWeight = firstMapped.fontWeight;
    style.color = firstMapped.color;
    if (firstMapped.fontFamily !== undefined) style.fontFamily = firstMapped.fontFamily;
    if (firstMapped.letterSpacing !== undefined) style.letterSpacing = firstMapped.letterSpacing;
    if (firstMapped.fontTraits !== undefined) style.fontTraits = firstMapped.fontTraits;
    const lineHeight = paragraphLineHeight(text, first.fontSize, firstMapped.fontFamily);
    if (lineHeight !== undefined) style.lineHeight = lineHeight;
    if (text.lineSpacing > 0 && Number.isFinite(text.lineSpacing)) {
      style.lineSpacing = text.lineSpacing;
    }
  }
  if (runs.length > 1 && firstMapped && runs.some((r) => runHasRichDifference(r, firstMapped))) {
    style.textRuns = runs;
  }
  if (text.numberOfLines > 0) {
    style.maxLines = text.numberOfLines;
    const truncates =
      text.lineBreakMode === OP_LINE_BREAK.TRUNCATE_HEAD ||
      text.lineBreakMode === OP_LINE_BREAK.TRUNCATE_TAIL ||
      text.lineBreakMode === OP_LINE_BREAK.TRUNCATE_MIDDLE;
    style.ellipsis = truncates ? '\u2026' : '';
  }
  if (text.numberOfLines !== 1) {
    style.lineBreakStrategy = 'standard';
  }
  return { text: content, style, runs };
}

export interface CommitTextMetrics {
  width: number;
  height: number;
  firstBaseline: number;
  lastBaseline: number;
  lineCount: number;
  truncated: boolean;
}

const EMPTY_METRICS: CommitTextMetrics = Object.freeze({
  width: 0,
  height: 0,
  firstBaseline: 0,
  lastBaseline: 0,
  lineCount: 0,
  truncated: false,
});

function requireLineMetrics(metrics: TextMetrics): NonNullable<TextMetrics['lineMetrics']> {
  const lines = metrics.lineMetrics;
  if (!lines || lines.length === 0) {
    throw new Error('the installed text measurer returned no paragraph line metrics');
  }
  return lines;
}

/**
 * Measures a commit `text` wrapped at `maxWidth` (<= 0 or non-finite = unbounded) with the
 * renderer's paragraph. Empty text measures zero, as CoreText sizes an empty attributed string.
 * `truncated` is set when `numberOfLines` cut lines the unbounded paragraph has.
 */
export function measureCommitText(text: CommitText, maxWidth: number, measurer: TextMeasurer): CommitTextMetrics {
  const scene = commitTextToSceneText(text);
  if (scene.text.length === 0) return EMPTY_METRICS;
  const width = Number.isFinite(maxWidth) && maxWidth > 0 ? maxWidth : Infinity;
  const measured = measurer(scene.text, scene.style, width);
  if (!measured) throw new Error('the installed text measurer declined the paragraph');
  const lines = requireLineMetrics(measured);
  let truncated = false;
  if (scene.style.maxLines !== undefined) {
    const { maxLines: _maxLines, ellipsis: _ellipsis, ...unbounded } = scene.style;
    const full = measurer(scene.text, unbounded, width);
    if (!full) throw new Error('the installed text measurer declined the paragraph');
    truncated = requireLineMetrics(full).length > lines.length;
  }
  return {
    width: measured.width,
    height: measured.height,
    firstBaseline: lines[0]!.baseline,
    lastBaseline: lines[lines.length - 1]!.baseline,
    lineCount: lines.length,
    truncated,
  };
}

export function writeTextMetrics(view: DataView, byteOffset: number, metrics: CommitTextMetrics): void {
  const m = OP_TEXT_METRICS;
  view.setFloat64(byteOffset + m.OFFSET_WIDTH, metrics.width, true);
  view.setFloat64(byteOffset + m.OFFSET_HEIGHT, metrics.height, true);
  view.setFloat64(byteOffset + m.OFFSET_FIRST_BASELINE, metrics.firstBaseline, true);
  view.setFloat64(byteOffset + m.OFFSET_LAST_BASELINE, metrics.lastBaseline, true);
  view.setUint32(byteOffset + m.OFFSET_LINE_COUNT, metrics.lineCount, true);
  view.setUint32(byteOffset + m.OFFSET_TRUNCATED, metrics.truncated ? 1 : 0, true);
}

export interface TextMeasureImportOptions {
  /** The wasm instance's linear memory (re-read per call, since memory.grow replaces the buffer). */
  memory: () => ArrayBuffer;
  /** Defaults to the measurer installed with `setTextMeasurer` (the Skia measurer at runtime). */
  measurer?: () => TextMeasurer | null;
}

/**
 * The `op_text_measure(text, length, max_width, out)` host import over wasm memory. Returns
 * OP_STATUS.OK, OP_STATUS.UNAVAILABLE when no measurer is installed, or OP_STATUS.INVALID for a
 * malformed `text` encoding or an out-of-bounds pointer.
 */
export function createTextMeasureImport(
  options: TextMeasureImportOptions
): (textPtr: number, length: number, maxWidth: number, outPtr: number) => number {
  const resolveMeasurer = options.measurer ?? getTextMeasurer;
  return (textPtr, length, maxWidth, outPtr) => {
    const measurer = resolveMeasurer();
    if (!measurer) return OP_STATUS.UNAVAILABLE;
    const buffer = options.memory();
    if (textPtr + length > buffer.byteLength || outPtr + OP_TEXT_METRICS.SIZE > buffer.byteLength) {
      return OP_STATUS.INVALID;
    }
    let text: CommitText;
    try {
      text = decodeCommitText(new Uint8Array(buffer, textPtr, length));
    } catch (error) {
      if (error instanceof CommitFormatError) return OP_STATUS.INVALID;
      throw error;
    }
    writeTextMetrics(new DataView(buffer), outPtr, measureCommitText(text, maxWidth, measurer));
    return OP_STATUS.OK;
  };
}
