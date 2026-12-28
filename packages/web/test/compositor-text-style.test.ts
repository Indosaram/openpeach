import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import type { CanvasKit, TypefaceFontProvider } from 'canvaskit-wasm';
import {
  createSkiaTextMeasurer,
  getCanvasKit,
  measureText,
  setTextMeasurer,
} from '../../core/src/index.ts';
import { resolveBundledFontsDir } from '../../core/src/package-paths.ts';

const WORKER_PATH = path.resolve(import.meta.dir, '../public/compositor-worker.js');

type TextStyle = { fontSize: number; fontWeight?: string; fontFamily?: string; letterSpacing?: number };
type Extras = { letterSpacing?: number; fontVariations: Array<{ axis: string; value: number }> };

function loadWorkerTextStyle(): (st: TextStyle, fontSize: number) => Extras {
  const src = fs.readFileSync(WORKER_PATH, 'utf8');
  const block = src.match(/\/\/ <worker-text-style>\n([\s\S]*?)\/\/ <\/worker-text-style>/);
  if (!block) throw new Error('compositor-worker.js has no <worker-text-style> block');
  return new Function(`${block[1]}\nreturn layoutTextStyleExtras;`)() as (st: TextStyle, fontSize: number) => Extras;
}

function loadWorkerSkiaFontWeight(): (ck: CanvasKit, weight: string | number | undefined) => unknown {
  const src = fs.readFileSync(WORKER_PATH, 'utf8');
  const match = src.match(/function skiaFontWeight\(ck, weight\) \{[\s\S]*?\n\}/);
  if (!match) throw new Error('compositor-worker.js has no skiaFontWeight function');
  return new Function(`return (${match[0]});`)() as (ck: CanvasKit, weight: string | number | undefined) => unknown;
}

// The demo strings that wrapped on the dashboard ("+1 Incre/ment", "Verify UIKit layout/metrics", "Ad/d").
const CASES: Array<[string, TextStyle]> = [
  ['+1 Increment', { fontSize: 16, fontWeight: '600' }],
  ['Verify UIKit layout metrics', { fontSize: 15, fontWeight: '500' }],
  ['Add', { fontSize: 16, fontWeight: '600' }],
];

let ck: CanvasKit;
let provider: TypefaceFontProvider;
let restoreMeasurer: () => void = () => {};
const layoutTextStyleExtras = loadWorkerTextStyle();

beforeAll(async () => {
  ck = await getCanvasKit();
  provider = ck.TypefaceFontProvider.Make();
  // Same font file and family aliases the worker registers first (compositor-worker.js fontGroups).
  const inter = fs.readFileSync(path.join(resolveBundledFontsDir(), 'Inter-Variable.ttf'));
  for (const family of ['SF Pro', 'SF Pro Text', 'SF Pro Display', 'Inter']) provider.registerFont(inter, family);
  setTextMeasurer(createSkiaTextMeasurer(ck, provider));
  restoreMeasurer = () => setTextMeasurer(null);
});

afterAll(() => restoreMeasurer());

function drawLikeWorker(text: string, st: TextStyle, layoutWidth: number) {
  const pStyle = new ck.ParagraphStyle({
    textStyle: {
      color: ck.BLACK,
      fontFamilies: st.fontFamily ? [st.fontFamily, 'SF Pro', 'sans-serif'] : ['SF Pro', 'SF Pro Text', 'sans-serif'],
      fontSize: st.fontSize,
      ...layoutTextStyleExtras(st, st.fontSize),
    } as Record<string, unknown>,
  });
  const builder = ck.ParagraphBuilder.MakeFromFontProvider(pStyle, provider);
  builder.addText(text);
  const paragraph = builder.build();
  paragraph.layout(layoutWidth);
  const result = { width: paragraph.getLongestLine(), lines: paragraph.getLineMetrics().length };
  paragraph.delete();
  builder.delete();
  return result;
}

describe('compositor worker draws text with the layout text style', () => {
  for (const [text, style] of CASES) {
    test(`"${text}" fits its layout box on one line`, () => {
      const layout = measureText(text, style);
      const drawn = drawLikeWorker(text, style, layout.width);
      expect(drawn.lines).toBe(1);
      expect(drawn.width).toBeLessThanOrEqual(layout.width);
    });
  }

  test('maps 200 / ultralight / extralight to FontWeight.ExtraLight and additive letterSpacing', () => {
    const skiaFontWeight = loadWorkerSkiaFontWeight();
    expect(skiaFontWeight(ck, 200)).toEqual(ck.FontWeight.ExtraLight);
    expect(skiaFontWeight(ck, '200')).toEqual(ck.FontWeight.ExtraLight);
    expect(skiaFontWeight(ck, 'ultralight')).toEqual(ck.FontWeight.ExtraLight);
    expect(skiaFontWeight(ck, 'extralight')).toEqual(ck.FontWeight.ExtraLight);

    // Explicit letterSpacing is additive to SF Pro optical tracking (-0.43 at 17pt)
    const additive = layoutTextStyleExtras({ fontSize: 17, letterSpacing: 1.2 }, 17);
    expect(additive.letterSpacing).toBeCloseTo(1.2 - 0.43, 5);

    // Value within 0.12 of optical tracking stands for optical tracking rather than doubling
    const standing = layoutTextStyleExtras({ fontSize: 17, letterSpacing: -0.4 }, 17);
    expect(standing.letterSpacing).toBeCloseTo(-0.43, 5);
  });
});
