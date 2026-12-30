import { expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import type { CanvasKit } from 'canvaskit-wasm';
import { getCanvasKit } from '../../core/src/skia-renderer.ts';

const read = (file: string) => fs.readFileSync(path.join(import.meta.dir, file), 'utf8');

test("the worker's materials are those of the engine", () => {
  const source = new Bun.Transpiler({ loader: 'ts' })
    .transformSync(read('../../core/src/backdrop-materials.ts'))
    .replace(/^import .*\n/gm, '')
    .replace(/^export \{[^}]*\};?\n?/gm, '')
    .replace(/^export /gm, '')
    .trim();
  const [, copy] = read('../public/compositor-worker.js').match(/\/\/ <backdrop-materials>.*\n([^]*?)\n\/\/ <\/backdrop-materials>/)!;
  expect(copy).toBe(source);
});

test('the worker shows glass as the phone does', async () => {
  const size = { width: 240, height: 124 };
  const ck = await getCanvasKit();
  const surface = ck.MakeSurface(size.width, size.height)!;
  const onSurface: CanvasKit = Object.create(ck, { MakeWebGLCanvasSurface: { value: () => surface } });
  const scope = { location: { href: 'http://localhost/compositor-worker.js' }, postMessage() {} } as {
    __OPENPEACH_COMPOSITOR_INTERNALS__?: { initForTest(options: object): void; renderSceneForTest(scene: object): void };
  };
  new Function('self', 'performance', 'atob', 'fetch', read('../public/compositor-worker.js'))(scope, performance, atob, async () => new Response('', { status: 404 }));
  const worker = scope.__OPENPEACH_COMPOSITOR_INTERNALS__!;
  const targetCanvas = { ...size, getContext: () => null, addEventListener() {}, removeEventListener() {} };
  worker.initForTest({ ck: onSurface, targetCanvas, ...size });
  const view = (rect: object, style: object, extra: object = {}) => ({ type: 'View', modelRect: rect, presentationRect: rect, style, children: [], ...extra });
  const glass = view(
    { x: 20, y: 40, width: 200, height: 44 },
    { backdropBlurSigma: 16.5, backdropTint: 'rgba(119, 119, 119, 0.4)', glassSpecularOpacity: 0.42, borderRadius: 22, cornerCurve: 'continuous' },
    { glassEffect: { material: 'regular', blurRadius: 16.5, tintColor: 'rgba(119, 119, 119, 0.4)' } }
  );
  worker.renderSceneForTest(view({ x: 0, y: 0, ...size }, { backgroundColor: 'rgb(128, 128, 128)' }, { children: [glass] }));
  const pixels = surface.getCanvas().readPixels(0, 0, {
    ...size,
    colorType: ck.ColorType.RGBA_8888,
    alphaType: ck.AlphaType.Unpremul,
    colorSpace: ck.ColorSpace.SRGB,
  })!;
  const at = (x: number, y: number) => pixels[(y * size.width + x) * 4 + 1]!;
  // Read from the screen of an iOS 27.2 simulator: the ground, the middle of the glass, and the light along its top.
  expect(at(120, 20)).toBe(128);
  expect(Math.abs(at(120, 62) - 134)).toBeLessThanOrEqual(2);
  expect(at(120, 40)).toBeGreaterThan(145);
});
