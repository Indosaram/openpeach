import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import type { CanvasKit, TypefaceFontProvider } from 'canvaskit-wasm';
import { getCanvasKit, installSkiaTextMeasurer, measureText } from '../../core/src/index.ts';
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
  restoreMeasurer = await installSkiaTextMeasurer();
  ck = await getCanvasKit();
  provider = ck.TypefaceFontProvider.Make();
  // Same font file and family aliases the worker registers first (compositor-worker.js fontGroups).
  const inter = fs.readFileSync(path.join(resolveBundledFontsDir(), 'Inter-Variable.ttf'));
  for (const family of ['SF Pro', 'SF Pro Text', 'SF Pro Display', 'Inter']) provider.registerFont(inter, family);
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
});
