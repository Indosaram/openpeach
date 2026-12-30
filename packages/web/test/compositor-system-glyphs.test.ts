import { afterAll, beforeAll, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import type { CanvasKit, TypefaceFontProvider } from 'canvaskit-wasm';
import { createSkiaTextMeasurer, resolveBundledFontsDir } from '../../core/src/index.ts';
import { getCanvasKit } from '../../core/src/skia-renderer.ts';
import { splitSystemGlyphs, textIndexFromParagraph, type SystemGlyphPiece } from '../../core/src/system-glyphs.ts';

const WORKER_PATH = path.join(import.meta.dir, '../public/compositor-worker.js');
const EM = 20;

/** A canvas whose system font fills one em per character, from the baseline up, in the fill colour. */
class SystemFontCanvas {
  fill: { x: number; y: number; width: number; height: number; color: string } | null = null;
  constructor(readonly width: number, readonly height: number) {}
  getContext() {
    const canvas = this;
    let scale = 1;
    return {
      font: '',
      fillStyle: '#000000',
      scale: (by: number) => void (scale = by),
      measureText(text: string) {
        const size = Number(/([\d.]+)px/.exec(this.font)![1]);
        return { width: [...new Intl.Segmenter().segment(text)].length * size };
      },
      fillText(text: string, x: number, y: number) {
        const size = Number(/([\d.]+)px/.exec(this.font)![1]);
        canvas.fill = { x: x * scale, y: (y - size / 2) * scale, width: this.measureText(text).width * scale, height: (size / 2) * scale, color: this.fillStyle };
      },
      getImageData(_x: number, _y: number, width: number, height: number) {
        const data = new Uint8ClampedArray(width * height * 4);
        const { fill } = canvas;
        const [r, g, b] = /(\d+)\D+(\d+)\D+(\d+)/.exec(fill!.color)!.slice(1).map(Number);
        for (let y = 0; y < height; y++) {
          for (let x = 0; x < width; x++) {
            const inside = x + 0.5 > fill!.x && x + 0.5 < fill!.x + fill!.width && y + 0.5 > fill!.y && y + 0.5 < fill!.y + fill!.height;
            if (inside) data.set([r!, g!, b!, 255], (y * width + x) * 4);
          }
        }
        return { data };
      },
    };
  }
}

interface WorkerInternals {
  splitSystemGlyphs(text: string, isCovered: (codePoint: number) => boolean): SystemGlyphPiece[];
  drawVectorDrawList(...args: unknown[]): void;
}

let ck: CanvasKit;
let provider: TypefaceFontProvider;
let worker: WorkerInternals;

beforeAll(async () => {
  Object.assign(globalThis, { OffscreenCanvas: SystemFontCanvas });
  ck = await getCanvasKit();
  provider = ck.TypefaceFontProvider.Make();
  const inter = fs.readFileSync(path.join(resolveBundledFontsDir(), 'Inter-Variable.ttf'));
  for (const family of ['SF Pro', 'Inter']) provider.registerFont(inter, family);
  const scope: { __OPENPEACH_COMPOSITOR_INTERNALS__?: WorkerInternals; location: { href: string }; postMessage(): void } = {
    location: { href: 'http://localhost/compositor-worker.js' },
    postMessage() {},
  };
  new Function('self', 'performance', 'atob', fs.readFileSync(WORKER_PATH, 'utf8'))(scope, performance, atob);
  worker = scope.__OPENPEACH_COMPOSITOR_INTERNALS__!;
});

afterAll(() => {
  Reflect.deleteProperty(globalThis, 'OffscreenCanvas');
  provider.delete();
});

const measure = (text: string, width = Infinity, style = {}) =>
  createSkiaTextMeasurer(ck, provider)(text, { fontSize: EM, ...style }, width)!;

test('a character the registered fonts lack is as wide as the system font makes it', () => {
  const latin = measure('ab').lineMetrics![0]!;
  for (const added of ['한', '漢', '👍', '❤️', '👨‍👩‍👧', '1️⃣']) {
    const line = measure(`a${added}b`).lineMetrics![0]!;
    expect(line.width - latin.width).toBeCloseTo(EM, 1);
    // The line stays as high as one without it.
    expect([line.height, line.baseline]).toEqual([latin.height, latin.baseline]);
  }
});

test('lines are cut from the original text where a system font wraps', () => {
  const { lines, lineMetrics } = measure('👍🏽👍🏽漢字かな', EM * 3 + 1);
  expect(lines).toEqual(['👍🏽👍🏽漢', '字かな']);
  expect(lineMetrics!.map((line) => [line.startIndex, line.endIndex])).toEqual([[0, 9], [9, 12]]);
  // Closing punctuation never starts a line.
  expect(measure('漢字。漢', EM * 2 + 1).lines).toEqual(['漢', '字。', '漢']);
  // A Korean word stays whole, as UILabel leaves it, unless it is longer than the line.
  expect(measure('가나 다라', EM * 3 + 10).lines).toEqual(['가나', '다라']);
  expect(measure('가나다라', EM * 3 + 1).lines).toEqual(['가나다', '라']);
});

test('the worker splits text as the measurer does', () => {
  const covered = (codePoint: number) => codePoint < 0x250;
  for (const text of ['Hi 한국어 👍🏽!', '「漢字」、かな。', 'Привет, мир', 'سلام عليكم', '1️⃣ 2 ❤️❤', '']) {
    const pieces = splitSystemGlyphs(text, covered);
    expect(worker.splitSystemGlyphs(text, covered)).toEqual(pieces);
    expect(pieces.map((piece) => piece.text).join('')).toBe(text);
  }
  expect(splitSystemGlyphs('Привет мир', covered).map((piece) => piece.text)).toEqual(['Привет', ' ', 'мир']);
});

test('an index into the paragraph becomes an index into the text', () => {
  const pieces = [{ text: 'a', system: false }, { text: '👍🏽', system: true }, { text: 'bc', system: false }];
  expect([0, 1, 2, 3, 4].map((index) => textIndexFromParagraph(pieces, index))).toEqual([0, 1, 5, 6, 7]);
});

test('the worker draws those characters in the text colour, in the place they were measured at', () => {
  const [width, height] = [120, 40];
  const surface = ck.MakeSurface(width, height)!;
  const canvas = surface.getCanvas();
  canvas.clear(ck.TRANSPARENT);
  const op = { type: 'text', x: 0, y: 25, text: 'i漢i', fontSize: EM, paint: { fill: '#ff0000' } };
  worker.drawVectorDrawList(canvas, ck, { ops: [op] }, { x: 0, y: 0, width, height }, provider);
  const pixels = canvas.readPixels(0, 0, { width, height, colorType: ck.ColorType.RGBA_8888, alphaType: ck.AlphaType.Unpremul, colorSpace: ck.ColorSpace.SRGB })!;
  surface.delete();
  const red: number[] = [];
  // Halfway up the drawn character, which the letters around it cross only with their thin stems.
  const row = 20;
  for (let x = 0; x < width; x++) {
    const at = (row * width + x) * 4;
    if (pixels[at] === 255 && pixels[at + 1] === 0 && pixels[at + 3] === 255) red.push(x);
  }
  const start = measure('i').lineMetrics![0]!.width;
  const block = red.filter((x) => x >= Math.round(start) && x < Math.round(start) + EM);
  expect(block.length).toBe(EM);
});
