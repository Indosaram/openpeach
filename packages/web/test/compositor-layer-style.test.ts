import { expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import type { Canvas, CanvasKit, TypefaceFontProvider } from 'canvaskit-wasm';
import { resolveBundledFontsDir, type NodeStyle, type SceneNodeInput } from '../../core/src/index.ts';
import { encodeRgbaToPng, getCanvasKit } from '../../core/src/skia-renderer.ts';

const WORKER_PATH = path.join(import.meta.dir, '../public/compositor-worker.js');
const SIZE = { width: 120, height: 80 };

interface WorkerInternals {
  initForTest(options: { ck: CanvasKit; targetCanvas: object; width: number; height: number; fontProvider?: TypefaceFontProvider }): void;
  renderSceneForTest(scene: object): unknown;
}

const rectOf = (x: number, y: number, width: number, height: number) => ({ x, y, width, height });
const node = (rect: ReturnType<typeof rectOf>, style: NodeStyle, more: Partial<SceneNodeInput> = {}) => ({
  type: 'View',
  modelRect: rect,
  presentationRect: rect,
  style,
  ...more,
});

/** Draws `children` on black as the worker does and returns a pixel reader. */
async function draw(children: object[], fontProvider?: TypefaceFontProvider): Promise<(x: number, y: number) => number[]> {
  const ck = await getCanvasKit();
  const scope: { __OPENPEACH_COMPOSITOR_INTERNALS__?: WorkerInternals; location: object; postMessage(): void } = {
    location: { href: 'http://localhost/compositor-worker.js' },
    postMessage() {},
  };
  new Function('self', 'performance', 'atob', fs.readFileSync(WORKER_PATH, 'utf8'))(scope, performance, atob);
  const surface = ck.MakeSurface(SIZE.width, SIZE.height)!;
  const onSurface: CanvasKit = Object.create(ck, { MakeWebGLCanvasSurface: { value: () => surface } });
  const targetCanvas = { ...SIZE, getContext: () => null, addEventListener() {}, removeEventListener() {} };
  const internals = scope.__OPENPEACH_COMPOSITOR_INTERNALS__!;
  internals.initForTest({ ck: onSurface, targetCanvas, ...SIZE, fontProvider });
  internals.renderSceneForTest({ ...node(rectOf(0, 0, SIZE.width, SIZE.height), { backgroundColor: '#000000' }), children });
  const canvas: Canvas = surface.getCanvas();
  const pixels = canvas.readPixels(0, 0, {
    ...SIZE,
    colorType: ck.ColorType.RGBA_8888,
    alphaType: ck.AlphaType.Unpremul,
    colorSpace: ck.ColorSpace.SRGB,
  })!;
  return (x, y) => Array.from(pixels.slice((y * SIZE.width + x) * 4, (y * SIZE.width + x) * 4 + 3));
}

const [RED, GREEN, BLACK] = [[255, 0, 0], [0, 255, 0], [0, 0, 0]];

test('a mask cuts a layer and what is in it to the shape it draws', async () => {
  const mask: SceneNodeInput = {
    type: 'View',
    style: { position: 'absolute', left: 0, top: 0, width: 80, height: 40 },
    vectorDrawList: { ops: [{ type: 'path', d: 'M 20 0 L 60 0 L 80 20 L 60 40 L 20 40 L 0 20 Z', paint: { fill: '#000000' } }] },
  };
  const at = await draw([
    node(rectOf(10, 10, 80, 40), { mask }, { children: [node(rectOf(10, 10, 80, 40), { backgroundColor: '#ff0000' })] }),
  ]);
  expect([at(50, 30), at(12, 12), at(87, 47), at(5, 30)]).toEqual([RED, BLACK, BLACK, BLACK]);
});

test('a layer border lies above its sublayers, and only the masked corners are round', async () => {
  const at = await draw([
    node(
      rectOf(10, 10, 80, 40),
      { borderWidth: 4, borderColor: '#00ff00', borderOverSublayers: true },
      { children: [node(rectOf(10, 10, 80, 40), { backgroundColor: '#ff0000' })] }
    ),
    node(rectOf(100, 10, 20, 20), { backgroundColor: '#ff0000', borderRadius: 10, maskedCorners: 1 }),
  ]);
  expect([at(11, 30), at(50, 30)]).toEqual([GREEN, RED]);
  expect([at(100, 10), at(118, 28)]).toEqual([BLACK, RED]);
});

test('contents with a gravity keep their size, and a contents rect shows a part', async () => {
  // Rows of four red pixels, then four green ones.
  const row = [...Array(4).fill([255, 0, 0, 255]), ...Array(4).fill([0, 255, 0, 255])];
  const pixels = new Uint8Array(Array(10).fill(row).flat(2));
  const imageBase64 = Buffer.from(await encodeRgbaToPng(pixels, 8, 10)).toString('base64');
  const at = await draw([
    node(rectOf(0, 0, 40, 10), { contentsGravity: 'right', contentsScale: 1 }, { imageBase64 }),
    node(rectOf(0, 20, 40, 10), { contentsRect: [0.5, 0, 0.5, 1] }, { imageBase64 }),
  ]);
  expect([at(33, 5), at(38, 5), at(10, 5)]).toEqual([RED, GREEN, BLACK]);
  expect([at(5, 25), at(35, 25)]).toEqual([GREEN, GREEN]);
});

test('the runs of a text are painted once, by the text', async () => {
  const run = { type: 'Text', key: 'run:0', text: 'HHH', style: { fontSize: 16, color: '#ff0000' } };
  const at = await draw([node(rectOf(0, 0, 40, 20), {}, { type: 'Text', text: '', children: [{ ...node(rectOf(0, 0, 40, 20), { backgroundColor: '#ff0000' }), ...run }] })]);
  expect(at(20, 10)).toEqual(BLACK);
});

test('line spacing moves the second line and leaves the first', async () => {
  const provider = (await getCanvasKit()).TypefaceFontProvider.Make();
  provider.registerFont(new Uint8Array(fs.readFileSync(path.join(resolveBundledFontsDir(), 'Inter-Variable.ttf'))).buffer, 'SF Pro');
  const rows = async (lineSpacing?: number) => {
    const at = await draw(
      [node(rectOf(0, 0, 120, 80), { fontSize: 16, color: '#ff0000', ...(lineSpacing ? { lineSpacing } : {}) }, { type: 'Text', text: 'HHH\nHHH' })],
      provider
    );
    const inked = Array.from({ length: SIZE.height }, (_, y) => Array.from({ length: 40 }, (_, x) => at(x, y)[0]!).some((red) => red > 128));
    return inked.flatMap((ink, y) => (ink && !inked[y - 1] ? [y] : []));
  };
  const [plain, spaced] = [await rows(), await rows(12)];
  provider.delete();
  expect(plain).toHaveLength(2);
  expect(Math.abs(spaced[0]! - plain[0]!)).toBeLessThanOrEqual(1);
  expect(Math.abs(spaced[1]! - plain[1]! - 12)).toBeLessThanOrEqual(1);
});
