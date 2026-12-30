import { beforeAll, describe, expect, spyOn, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import type { CanvasKit } from 'canvaskit-wasm';
import { getCanvasKit } from '../../core/src/index.ts';
import { VECTOR_PATH_VERB } from '../../core/src/scene.ts';

const WORKER_PATH = path.resolve(import.meta.dir, '../public/compositor-worker.js');
const SIZE = 40;
const { MOVE, LINE, QUAD, CUBIC, CLOSE } = VECTOR_PATH_VERB;

let ck: CanvasKit;
beforeAll(async () => {
  ck = await getCanvasKit();
});

function startWorker(size = SIZE) {
  const workerSelf: Record<string, any> = {
    location: { href: 'http://localhost/compositor-worker.js' },
    postMessage() {},
  };
  new Function('self', fs.readFileSync(WORKER_PATH, 'utf8'))(workerSelf);
  const internals = workerSelf.__OPENPEACH_COMPOSITOR_INTERNALS__;
  internals.initForTest({
    ck: { ...ck, MakeWebGLCanvasSurface: () => ck.MakeSurface(size, size) },
    targetCanvas: { width: size, height: size, addEventListener() {}, removeEventListener() {} },
    width: size,
    height: size,
  });
  return internals;
}

function sceneWithPath(d: string | number[], size = SIZE) {
  const rect = { x: 0, y: 0, width: size, height: size };
  return {
    type: 'View',
    testID: 'root',
    modelRect: rect,
    style: { backgroundColor: '#FFFFFF' },
    children: [
      {
        type: 'View',
        testID: 'canvas',
        modelRect: rect,
        style: {},
        vectorDrawList: { ops: [{ type: 'path', d, paint: { fill: '#FF0000' } }] },
        children: [],
      },
    ],
  };
}

const square = (x: number) => [MOVE, x, 10, LINE, x + 10, 10, LINE, x + 10, 20, LINE, x, 20, CLOSE];

function pixelsOf(png: Uint8Array) {
  const image = ck.MakeImageFromEncoded(png)!;
  const pixels = image.readPixels(0, 0, {
    width: SIZE,
    height: SIZE,
    colorType: ck.ColorType.RGBA_8888,
    alphaType: ck.AlphaType.Unpremul,
    colorSpace: ck.ColorSpace.SRGB,
  }) as Uint8Array;
  image.delete();
  return (x: number, y: number) => [...pixels.slice((y * SIZE + x) * 4, (y * SIZE + x) * 4 + 3)];
}

describe('compositor worker drawings', () => {
  test('path verbs are the ones CanvasKit reads', () => {
    expect<Record<string, number>>(VECTOR_PATH_VERB).toEqual({
      MOVE: ck.MOVE_VERB,
      LINE: ck.LINE_VERB,
      QUAD: ck.QUAD_VERB,
      CUBIC: ck.CUBIC_VERB,
      CLOSE: ck.CLOSE_VERB,
    });
  });

  test('a command list draws the same picture as SVG path data', () => {
    const draw = (d: string | number[]) =>
      startWorker().renderSceneForTest(sceneWithPath(d), { encodePng: true }).pngBytes as Uint8Array;
    const fromCommands = draw([MOVE, 5, 5, LINE, 30, 5, QUAD, 38, 20, 30, 30, CUBIC, 20, 38, 10, 38, 5, 30, CLOSE]);
    const fromSvg = draw('M 5 5 L 30 5 Q 38 20 30 30 C 20 38 10 38 5 30 Z');
    expect(pixelsOf(fromCommands)(15, 15)).toEqual([255, 0, 0]);
    expect(fromCommands).toEqual(fromSvg);
  });

  test('a large changing fill paints its inside as plain rectangles and looks the same', () => {
    const size = 800;
    // A hill that runs past the left, right and bottom edges of the surface.
    const hill = (shift: number) => {
      const d: number[] = [MOVE, -20, 300];
      for (let x = 0; x <= size + 40; x += 20) d.push(LINE, x, 300 + shift + Math.sin(x / 90) * 60);
      return [...d, LINE, size + 40, size + 50, LINE, -20, size + 50, CLOSE];
    };
    const probe = ck.MakeSurface(1, 1)!;
    const canvasProto = Object.getPrototypeOf(probe.getCanvas());
    probe.delete();
    const drawPaint = spyOn(canvasProto, 'drawPaint');
    try {
      const moving = startWorker(size);
      moving.renderSceneForTest(sceneWithPath(hill(0), size), {});
      expect(drawPaint).toHaveBeenCalledTimes(0);
      const split = moving.renderSceneForTest(sceneWithPath(hill(7), size), { encodePng: true }).pngBytes;
      expect(drawPaint.mock.calls.length).toBeGreaterThan(0);
      // The first frame of a worker is recorded into a picture, which draws the path whole.
      const whole = startWorker(size).renderSceneForTest(sceneWithPath(hill(7), size), { encodePng: true }).pngBytes;
      expect(Buffer.from(split).equals(Buffer.from(whole))).toBe(true);
    } finally {
      drawPaint.mockRestore();
    }
  });

  test('rows outside the repainted region are skipped, and one that hangs into it is still drawn', () => {
    const row = (id: string, y: number, color: string, children: object[] = []) => ({
      type: 'View',
      testID: id,
      modelRect: { x: 0, y, width: SIZE, height: 10 },
      style: { backgroundColor: color },
      children,
    });
    const scene = (top: string) => ({
      type: 'View',
      testID: 'root',
      modelRect: { x: 0, y: 0, width: SIZE, height: SIZE },
      style: { backgroundColor: '#FFFFFF' },
      children: [
        row('top', 0, top),
        ...Array.from({ length: 50 }, (_, i) => row(`below${i}`, 100 + i * 10, '#00FF00')),
        // Off screen itself, with a child that reaches back over the top row.
        row('far', 700, '#00FF00', [{ ...row('hanging', 0, '#0000FF'), modelRect: { x: 30, y: 0, width: 10, height: 10 } }]),
      ],
    });
    const worker = startWorker();
    const lookups = () => {
      const { pictureCacheHits, pictureCacheMisses } = worker.getSkiaLifecycleStats();
      return pictureCacheHits + pictureCacheMisses;
    };
    worker.renderSceneForTest(scene('#FF0000'), {});
    const before = lookups();
    const at = pixelsOf(worker.renderSceneForTest(scene('#FF00FF'), { encodePng: true }).pngBytes);
    // The root, the changed row, the off-screen parent and its hanging child.
    expect(lookups() - before).toBe(4);
    expect(at(5, 5)).toEqual([255, 0, 255]);
    expect(at(35, 5)).toEqual([0, 0, 255]);
    expect(at(5, 20)).toEqual([255, 255, 255]);
  });

  test('a drawing is only kept as a picture once it stops changing', () => {
    const worker = startWorker();
    const recorded = () => worker.getSkiaLifecycleStats().skPictureAllocCount as number;
    const draw = (x: number) => worker.renderSceneForTest(sceneWithPath(square(x)), { encodePng: true });

    draw(0);
    const afterFirstFrame = recorded();
    for (let x = 1; x <= 10; x++) {
      const at = pixelsOf(draw(x).pngBytes);
      expect(at(x + 5, 15)).toEqual([255, 0, 0]);
      expect(at(x + 15, 15)).toEqual([255, 255, 255]);
    }
    expect(recorded()).toBe(afterFirstFrame);

    draw(10);
    expect(recorded()).toBe(afterFirstFrame + 1);
    const still = draw(10);
    expect(still.dirtyAreaRatio).toBe(0);
    expect(recorded()).toBe(afterFirstFrame + 1);
    expect(pixelsOf(still.pngBytes)(15, 15)).toEqual([255, 0, 0]);
  });
});
