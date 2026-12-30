import { expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import type { Canvas, CanvasKit, TypefaceFontProvider } from 'canvaskit-wasm';
import { createSkiaTextMeasurer, resolveBundledFontsDir, type VectorDrawList } from '../../core/src/index.ts';
import { encodeRgbaToPng, getCanvasKit } from '../../core/src/skia-renderer.ts';

const WORKER_PATH = path.join(import.meta.dir, '../public/compositor-worker.js');
const SIZE = { width: 120, height: 40 };

interface WorkerInternals {
  drawVectorDrawList(
    canvas: Canvas,
    ck: CanvasKit,
    list: VectorDrawList | { ops: unknown[] },
    bounds: { x: number; y: number; width: number; height: number },
    provider: TypefaceFontProvider | null
  ): void;
  initForTest(options: { ck: CanvasKit; targetCanvas: object; width: number; height: number }): void;
  renderSceneForTest(scene: object, options?: { damageRects?: object[] }): unknown;
}

interface WorkerScope {
  __OPENPEACH_COMPOSITOR_INTERNALS__?: WorkerInternals;
  location: { href: string };
  postMessage(): void;
  onmessage?(event: { data: object }): Promise<void>;
}

function loadWorkerScope(): WorkerScope {
  const scope: WorkerScope = {
    location: { href: 'http://localhost/compositor-worker.js' },
    postMessage() {},
  };
  const fetchNothing = async () => new Response('', { status: 404 });
  new Function('self', 'performance', 'atob', 'fetch', fs.readFileSync(WORKER_PATH, 'utf8'))(
    scope,
    performance,
    atob,
    fetchNothing
  );
  return scope;
}

function loadWorker(): WorkerInternals {
  return loadWorkerScope().__OPENPEACH_COMPOSITOR_INTERNALS__!;
}

/** Draws canvas ops as the worker does and returns the RGBA pixels, one per point. */
async function draw(ops: unknown[], provider: TypefaceFontProvider | null): Promise<Uint8Array> {
  const ck = await getCanvasKit();
  const surface = ck.MakeSurface(SIZE.width, SIZE.height)!;
  const canvas = surface.getCanvas();
  canvas.clear(ck.TRANSPARENT);
  loadWorker().drawVectorDrawList(canvas, ck, { ops }, { x: 0, y: 0, ...SIZE }, provider);
  const pixels = canvas.readPixels(0, 0, {
    ...SIZE,
    colorType: ck.ColorType.RGBA_8888,
    alphaType: ck.AlphaType.Unpremul,
    colorSpace: ck.ColorSpace.SRGB,
  });
  surface.delete();
  return pixels as Uint8Array;
}

test('a canvas image that carries its own bytes draws without a registered image', async () => {
  const png = await encodeRgbaToPng(new Uint8Array([255, 0, 0, 255]), 1, 1);
  const imageBase64 = `data:image/png;base64,${Buffer.from(png).toString('base64')}`;
  const pixels = await draw([{ type: 'image', imageId: 3, imageBase64, x: 0, y: 0, width: 20, height: 20 }], null);
  const at = (10 * SIZE.width + 10) * 4;
  expect([...pixels.subarray(at, at + 4)]).toEqual([255, 0, 0, 255]);
});

test('canvas text is as wide as the layout measured it, at the weight it asks for', async () => {
  const ck = await getCanvasKit();
  const provider = ck.TypefaceFontProvider.Make();
  const bytes = fs.readFileSync(path.join(resolveBundledFontsDir(), 'Inter-Variable.ttf'));
  const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  for (const name of ['Inter', 'SF Pro']) provider.registerFont(buffer, name);
  const text = 'HHHHHHH';
  const style = { fontSize: 20, fontWeight: 900 };
  const measured = createSkiaTextMeasurer(ck, provider)(text, style, Infinity)!.lineMetrics![0]!.width;
  const pixels = await draw([{ type: 'text', x: 0, y: 25, text, ...style, paint: { fill: '#000000' } }], provider);
  provider.delete();
  let last = 0;
  for (let i = 3; i < pixels.length; i += 4) if (pixels[i]! > 127) last = Math.max(last, ((i - 3) / 4) % SIZE.width);
  // The last glyph ends before its advance by its right side bearing, well under two points.
  expect(measured - (last + 1)).toBeGreaterThanOrEqual(-1);
  expect(measured - (last + 1)).toBeLessThan(2);
});

test('a surface asked to be transparent shows only what the scene draws, also after a partial repaint', async () => {
  const ck = await getCanvasKit();
  const rect = { x: 0, y: 0, ...SIZE };
  const box = { x: 10, y: 10, width: 20, height: 20 };
  const scene = (backgroundColor: string) => ({
    type: 'View',
    modelRect: rect,
    presentationRect: rect,
    style: {},
    children: [{ type: 'View', testID: 'box', modelRect: box, presentationRect: box, style: { backgroundColor } }],
  });
  const render = async (options: { transparent?: boolean }) => {
    const scope = loadWorkerScope();
    const targetCanvas = { ...SIZE, getContext: () => null, addEventListener() {}, removeEventListener() {} };
    await scope.onmessage!({ data: { type: 'init', canvas: targetCanvas, ...SIZE, dpr: 1, ...options } });
    const surface = ck.MakeSurface(SIZE.width, SIZE.height)!;
    const onSurface: CanvasKit = Object.create(ck, { MakeWebGLCanvasSurface: { value: () => surface } });
    const internals = scope.__OPENPEACH_COMPOSITOR_INTERNALS__!;
    internals.initForTest({ ck: onSurface, targetCanvas, ...SIZE });
    const alphas = () => {
      const pixels = surface.getCanvas().readPixels(0, 0, {
        ...SIZE,
        colorType: ck.ColorType.RGBA_8888,
        alphaType: ck.AlphaType.Unpremul,
        colorSpace: ck.ColorSpace.SRGB,
      })!;
      const alphaAt = (x: number, y: number) => pixels[(y * SIZE.width + x) * 4 + 3];
      return { outside: alphaAt(60, 20), inside: alphaAt(20, 20) };
    };
    internals.renderSceneForTest(scene('#FF0000'));
    const first = alphas();
    internals.renderSceneForTest(scene('rgba(0, 0, 0, 0)'));
    return { first, cleared: alphas() };
  };
  expect(await render({ transparent: true })).toEqual({
    first: { outside: 0, inside: 255 },
    cleared: { outside: 0, inside: 0 },
  });
  expect(await render({})).toEqual({
    first: { outside: 255, inside: 255 },
    cleared: { outside: 255, inside: 255 },
  });
});
