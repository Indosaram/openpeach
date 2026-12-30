import { describe, expect, test } from 'bun:test';
import {
  createSkiaTextMeasurer,
  getSkiaFontProvider,
  getTextMeasurer,
  installSkiaTextMeasurer,
  measureTextWithSkia,
} from '../src/index.ts';
import { getCanvasKit } from '../src/skia-renderer.ts';
import {
  type CommitText,
  type CommitTextRun,
  encodeCommitText,
  OP_LINE_BREAK,
  OP_STATUS,
  OP_TEXT_ALIGN,
  OP_TEXT_METRICS,
} from '../src/scene-commit-format.ts';
import {
  commitTextToSceneText,
  createTextMeasureImport,
  cssWeightFromUIFontWeight,
  measureCommitText,
  UIFONT_WEIGHTS,
} from '../src/swift-host-text.ts';

function run(text: string, overrides: Partial<CommitTextRun> = {}): CommitTextRun {
  return {
    text,
    fontFamily: '',
    fontSize: 17,
    fontWeight: 0,
    fontTraits: 0,
    color: [0, 0, 0, 1],
    kern: 0,
    underlineStyle: 0,
    strikethroughStyle: 0,
    baselineOffset: 0,
    ...overrides,
  };
}

function label(runs: CommitTextRun[], overrides: Partial<CommitText> = {}): CommitText {
  return {
    alignment: OP_TEXT_ALIGN.NATURAL,
    lineBreakMode: OP_LINE_BREAK.TRUNCATE_TAIL,
    numberOfLines: 1,
    lineSpacing: 0,
    minimumLineHeight: 0,
    maximumLineHeight: 0,
    lineHeightMultiple: 0,
    runs,
    ...overrides,
  };
}

const SENTENCE = 'The quick brown fox jumps over the lazy dog near the riverbank';
const BOLD = UIFONT_WEIGHTS[6]!.raw;

const CASES: Array<{ name: string; text: CommitText; maxWidth: number }> = [
  { name: 'single line body', text: label([run('Hello, world')]), maxWidth: 0 },
  { name: 'tail-truncated line', text: label([run(SENTENCE)]), maxWidth: 160 },
  { name: 'clipped line', text: label([run(SENTENCE)], { lineBreakMode: OP_LINE_BREAK.CLIP }), maxWidth: 160 },
  { name: 'unlimited word wrap', text: label([run(SENTENCE)], { numberOfLines: 0, lineBreakMode: OP_LINE_BREAK.WORD_WRAP }), maxWidth: 150 },
  { name: 'two lines then tail', text: label([run(SENTENCE)], { numberOfLines: 2 }), maxWidth: 120 },
  { name: 'bold large title', text: label([run('Large Title', { fontSize: 34, fontWeight: BOLD })]), maxWidth: 0 },
  { name: 'kerned caption', text: label([run('Tracked caption', { fontSize: 12, kern: 1.5 })]), maxWidth: 0 },
  {
    name: 'pinned line height, centered',
    text: label([run(SENTENCE, { fontSize: 15 })], {
      numberOfLines: 0,
      alignment: OP_TEXT_ALIGN.CENTER,
      minimumLineHeight: 24,
      maximumLineHeight: 24,
    }),
    maxWidth: 180,
  },
  {
    name: 'line height multiple',
    text: label([run(SENTENCE)], { numberOfLines: 0, lineHeightMultiple: 1.5 }),
    maxWidth: 200,
  },
  { name: 'joined runs', text: label([run('Hello, '), run('world', { fontWeight: BOLD })]), maxWidth: 0 },
];

describe('op_text_measure over the Skia measurer', () => {
  test('measurements equal the renderer paragraph metrics', async () => {
    const restore = await installSkiaTextMeasurer();
    try {
      const measurer = getTextMeasurer()!;
      for (const { name, text, maxWidth } of CASES) {
        const scene = commitTextToSceneText(text);
        const painted = await measureTextWithSkia(scene.text, scene.style, maxWidth > 0 ? maxWidth : Infinity);
        const lines = painted.lineMetrics!;
        const measured = measureCommitText(text, maxWidth, measurer);
        expect({ name, ...measured, truncated: undefined }).toEqual({
          name,
          width: painted.width,
          height: painted.height,
          firstBaseline: lines[0]!.baseline,
          lastBaseline: lines[lines.length - 1]!.baseline,
          lineCount: lines.length,
          truncated: undefined,
        });
      }
    } finally {
      restore();
    }
  });

  test('reports truncation only when numberOfLines cut the paragraph', async () => {
    const ck = await getCanvasKit();
    const measurer = createSkiaTextMeasurer(ck, getSkiaFontProvider(ck).fontProvider);
    expect(measureCommitText(label([run(SENTENCE)]), 160, measurer).truncated).toBe(true);
    expect(measureCommitText(label([run('Hi')]), 160, measurer).truncated).toBe(false);
    const unlimited = measureCommitText(label([run(SENTENCE)], { numberOfLines: 0 }), 160, measurer);
    expect(unlimited.truncated).toBe(false);
    expect(unlimited.lineCount).toBeGreaterThan(1);
    expect(measureCommitText(label([run(SENTENCE)], { numberOfLines: 2 }), 160, measurer)).toMatchObject({
      lineCount: 2,
      truncated: true,
    });
  });

  test('maps line-break modes and weights onto the scene text style', () => {
    const tail = commitTextToSceneText(label([run('a')], { numberOfLines: 2 }));
    expect(tail.style).toMatchObject({ maxLines: 2, ellipsis: '\u2026', fontWeight: 400, textAlign: 'start' });
    const clip = commitTextToSceneText(label([run('a')], { lineBreakMode: OP_LINE_BREAK.CLIP }));
    expect(clip.style.ellipsis).toBe('');
    expect(commitTextToSceneText(label([run('a')], { numberOfLines: 0 })).style.maxLines).toBeUndefined();
    expect(UIFONT_WEIGHTS.map((w) => cssWeightFromUIFontWeight(w.raw))).toEqual([100, 200, 300, 400, 500, 600, 700, 800, 900]);
    expect(cssWeightFromUIFontWeight(0.3)).toBe(600);
    expect(cssWeightFromUIFontWeight(-0.6)).toBe(200);
  });

  test('preserves multi-run rich styles (font, weight, color, kern) instead of flattening to run 0', () => {
    const semiboldRaw = UIFONT_WEIGHTS[5]!.raw; // 0.30 -> 600
    const thinRaw = UIFONT_WEIGHTS[1]!.raw; // -0.60 -> 200
    const multi = label([
      run('Bold Red', {
        fontFamily: 'SF Pro Display',
        fontSize: 20,
        fontWeight: BOLD,
        color: [1, 0, 0, 1],
        kern: 0.5,
      }),
      run(' + ', {
        fontSize: 17,
        fontWeight: thinRaw,
        color: [0.5, 0.5, 0.5, 1],
      }),
      run('Semibold Blue', {
        fontFamily: 'SF Mono',
        fontSize: 18,
        fontWeight: semiboldRaw,
        color: [0, 0, 1, 1],
        kern: 1.2,
      }),
    ]);

    const scene = commitTextToSceneText(multi);
    expect(scene.text).toBe('Bold Red + Semibold Blue');
    expect(scene.runs).toHaveLength(3);
    expect(scene.style.textRuns).toHaveLength(3);

    expect(scene.runs[0]).toMatchObject({
      text: 'Bold Red',
      fontFamily: 'SF Pro Display',
      fontSize: 20,
      fontWeight: 700,
      color: 'rgba(255, 0, 0, 1)',
      letterSpacing: 0.5,
    });
    expect(scene.runs[1]).toMatchObject({
      text: ' + ',
      fontSize: 17,
      fontWeight: 200,
      color: 'rgba(128, 128, 128, 1)',
    });
    expect(scene.runs[2]).toMatchObject({
      text: 'Semibold Blue',
      fontFamily: 'SF Mono',
      fontSize: 18,
      fontWeight: 600,
      color: 'rgba(0, 0, 255, 1)',
      letterSpacing: 1.2,
    });
  });

  test('the host import reads the text encoding from memory and writes op_text_metrics_t', async () => {
    const ck = await getCanvasKit();
    const measurer = createSkiaTextMeasurer(ck, getSkiaFontProvider(ck).fontProvider);
    const text = label([run(SENTENCE)], { numberOfLines: 2 });
    const encoded = encodeCommitText(text);
    const memory = new ArrayBuffer(4096);
    const textPtr = 64;
    const outPtr = 2048;
    new Uint8Array(memory, textPtr, encoded.length).set(encoded);
    const measure = createTextMeasureImport({ memory: () => memory, measurer: () => measurer });

    expect(measure(textPtr, encoded.length, 140, outPtr)).toBe(OP_STATUS.OK);
    const view = new DataView(memory);
    const expected = measureCommitText(text, 140, measurer);
    expect({
      width: view.getFloat64(outPtr + OP_TEXT_METRICS.OFFSET_WIDTH, true),
      height: view.getFloat64(outPtr + OP_TEXT_METRICS.OFFSET_HEIGHT, true),
      firstBaseline: view.getFloat64(outPtr + OP_TEXT_METRICS.OFFSET_FIRST_BASELINE, true),
      lastBaseline: view.getFloat64(outPtr + OP_TEXT_METRICS.OFFSET_LAST_BASELINE, true),
      lineCount: view.getUint32(outPtr + OP_TEXT_METRICS.OFFSET_LINE_COUNT, true),
      truncated: view.getUint32(outPtr + OP_TEXT_METRICS.OFFSET_TRUNCATED, true) === 1,
    }).toEqual(expected);

    expect(measure(textPtr, 3, 140, outPtr)).toBe(OP_STATUS.INVALID);
    expect(measure(textPtr, encoded.length, 140, memory.byteLength - 8)).toBe(OP_STATUS.INVALID);
    const unavailable = createTextMeasureImport({ memory: () => memory, measurer: () => null });
    expect(unavailable(textPtr, encoded.length, 140, outPtr)).toBe(OP_STATUS.UNAVAILABLE);
  });

  test('empty text measures zero', async () => {
    const ck = await getCanvasKit();
    const measurer = createSkiaTextMeasurer(ck, getSkiaFontProvider(ck).fontProvider);
    expect(measureCommitText(label([run('')]), 100, measurer)).toEqual({
      width: 0,
      height: 0,
      firstBaseline: 0,
      lastBaseline: 0,
      lineCount: 0,
      truncated: false,
    });
  });

  test('non-system fonts omit SF Pro optical-tracking slack and wrapped paragraphs include trailing space width', async () => {
    const ck = await getCanvasKit();
    const provider = getSkiaFontProvider(ck).fontProvider;
    const measurer = createSkiaTextMeasurer(ck, provider);
    // Single-line custom font width should match renderer width without extra 0.5pt SF Pro slack.
    const single = label([run('Browser', { fontFamily: 'Courier', fontSize: 14 })], { numberOfLines: 1 });
    const singleScene = commitTextToSceneText(single);
    const singlePainted = await measureTextWithSkia(singleScene.text, singleScene.style, Infinity);
    const singleMeasured = measureCommitText(single, 0, measurer);
    expect(singleMeasured.width).toBe(singlePainted.width);

    // Multi-line wrapped paragraph width includes trailing space on the longest wrapped line (matching CoreText/SwiftUI).
    const wrapped = label([run('Alpha beta gamma delta epsilon', { fontFamily: 'Courier', fontSize: 14 })], { numberOfLines: 0 });
    const wrappedMeasured = measureCommitText(wrapped, 140, measurer);
    const wrappedNoSpace = measureCommitText(
      label([run('Alpha beta gamma', { fontFamily: 'Courier', fontSize: 14 })], { numberOfLines: 1 }),
      0,
      measurer
    );
    expect(wrappedMeasured.lineCount).toBeGreaterThan(1);
    expect(wrappedMeasured.width).toBeGreaterThan(wrappedNoSpace.width + 1);
  });
});
