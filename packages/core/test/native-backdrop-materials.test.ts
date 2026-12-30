import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import type { CanvasKit } from 'canvaskit-wasm';
import { NativeCompositorSession, OP_COMP_FLAG, isNativeCompositorAvailable } from '../src/compositor-ffi.ts';
import { computeLayout } from '../src/scene.ts';
import { decodeCommit, encodeCommit, OP_CONTENT, OP_CORNER_CURVE, OP_FIELD, OP_KIND, OP_VT, type CommitOp, type LayerFieldValue, type Rgba } from '../src/scene-commit-format.ts';
import { SceneCommitApplier } from '../src/scene-commit.ts';
import { getCanvasKit, renderSceneWithSkia } from '../src/skia-renderer.ts';

const read = (file: string) => fs.readFileSync(path.join(import.meta.dir, file), 'utf8');
const W = 240;
const H = 300;

const grey = (level: number, alpha = 1): Rgba => [level / 255, level / 255, level / 255, alpha];
const LIGHT_GROUND = grey(236);
const DARK_GROUND = grey(28);

interface Surface {
  ground: Rgba;
  tint: Rgba;
  specular?: number;
  sigma?: number;
  height?: number;
  radius?: number;
  corners?: number;
  circular?: boolean;
}

// One surface over a ground with stripes of strong color, in each kind the engine knows.
const SURFACES: Record<string, Surface> = {
  'light glass': { ground: LIGHT_GROUND, tint: grey(254, 0.53) },
  'large light glass': { ground: LIGHT_GROUND, tint: grey(254, 0.53), height: 200, radius: 32 },
  'dark glass': { ground: DARK_GROUND, tint: grey(119, 0.4) },
  'large dark glass': { ground: DARK_GROUND, tint: grey(119, 0.4), height: 200, radius: 32 },
  'circular glass': { ground: DARK_GROUND, tint: grey(119, 0.4), circular: true },
  'clear glass': { ground: DARK_GROUND, tint: grey(255, 0.2), specular: 0.28, sigma: 0.5 },
  'blue glass, light': { ground: LIGHT_GROUND, tint: [0, 136 / 255, 1, 0.9] },
  'blue glass, dark': { ground: DARK_GROUND, tint: [0, 145 / 255, 1, 0.95] },
  'sheet of half height': { ground: LIGHT_GROUND, tint: grey(255, 0.52), height: 220, radius: 38 },
  'sheet with cut corners': { ground: DARK_GROUND, tint: grey(119, 0.4), height: 220, radius: 38, corners: 3 },
  'selected tab': { ground: LIGHT_GROUND, tint: grey(0, 0.07), specular: 0, sigma: 0.5 },
  'light regular material': { ground: LIGHT_GROUND, tint: grey(248, 0.79), specular: 0, sigma: 28, radius: 0 },
  'light bar material': { ground: LIGHT_GROUND, tint: grey(255, 0.8), specular: 0, sigma: 12, radius: 0 },
  'dark thin material': { ground: DARK_GROUND, tint: grey(48, 0.64), specular: 0, sigma: 27.5, radius: 0 },
  'dark bar material': { ground: DARK_GROUND, tint: grey(49, 0.78), specular: 0, sigma: 12, radius: 0 },
};

function commitOf(surface: Surface) {
  const layer = (id: number, x: number, y: number, w: number, h: number, color: Rgba, extra: LayerFieldValue[] = []): CommitOp => ({
    op: 'setLayer',
    id,
    fields: [
      { field: OP_FIELD.BOUNDS.id, value: { type: OP_VT.RECT, value: [0, 0, w, h] } },
      { field: OP_FIELD.POSITION.id, value: { type: OP_VT.VEC2, value: [x + w / 2, y + h / 2] } },
      { field: OP_FIELD.ANCHOR_POINT.id, value: { type: OP_VT.VEC2, value: [0.5, 0.5] } },
      { field: OP_FIELD.BACKGROUND_COLOR.id, value: { type: OP_VT.COLOR, value: color } },
      ...extra,
    ],
  });
  const number = (field: { id: number }, value: number): LayerFieldValue => ({ field: field.id, value: { type: OP_VT.F64, value } });
  const { height = 44, radius = 22, specular = 0.42, sigma = 16.5, corners = 15 } = surface;
  const ops: CommitOp[] = [
    { op: 'create', id: 1, kind: OP_KIND.ROOT },
    layer(1, 0, 0, W, H, surface.ground),
  ];
  const stripes: Rgba[] = [[1, 0.2, 0.1, 1], [0.1, 0.6, 0.3, 1], grey(255), [0.2, 0.3, 0.9, 1]];
  stripes.forEach((color, i) => {
    ops.push({ op: 'create', id: 2 + i, kind: OP_KIND.LAYER }, layer(2 + i, 60 * i + 10, 0, 24, H, color), { op: 'insert', parent: 1, id: 2 + i, index: i });
  });
  ops.push(
    { op: 'create', id: 9, kind: OP_KIND.LAYER },
    layer(9, 20, 40, 200, height, [0, 0, 0, 0], [
      number(OP_FIELD.CORNER_RADIUS, radius),
      { field: OP_FIELD.CORNER_CURVE.id, value: { type: OP_VT.U32, value: surface.circular ? OP_CORNER_CURVE.CIRCULAR : OP_CORNER_CURVE.CONTINUOUS } },
      { field: OP_FIELD.MASKED_CORNERS.id, value: { type: OP_VT.U32, value: corners } },
      number(OP_FIELD.BACKDROP_BLUR_SIGMA, sigma),
      { field: OP_FIELD.BACKDROP_TINT.id, value: { type: OP_VT.COLOR, value: surface.tint } },
      number(OP_FIELD.GLASS_SPECULAR_OPACITY, specular),
    ]),
    { op: 'insert', parent: 1, id: 9, index: stripes.length }
  );
  return encodeCommit({ sequence: 1, ops });
}

function sceneOf(commit: Uint8Array) {
  const applier = new SceneCommitApplier();
  applier.applyBytes(commit);
  return computeLayout(applier.toSceneInput()!, { x: 0, y: 0, width: W, height: H });
}

async function workerPixels(scene: object, on: 'MakeWebGLCanvasSurface' | 'MakeSWCanvasSurface' = 'MakeWebGLCanvasSurface') {
  const ck = await getCanvasKit();
  const surface = ck.MakeSurface(W, H)!;
  const onSurface: CanvasKit = Object.create(ck, { MakeWebGLCanvasSurface: { value: null }, [on]: { value: () => surface } });
  const scope = { location: { href: 'http://localhost/compositor-worker.js' }, postMessage() {} } as {
    __OPENPEACH_COMPOSITOR_INTERNALS__?: { initForTest(options: object): void; renderSceneForTest(scene: object): void };
  };
  new Function('self', 'performance', 'atob', 'fetch', read('../../web/public/compositor-worker.js'))(scope, performance, atob, async () => new Response('', { status: 404 }));
  const targetCanvas = { width: W, height: H, getContext: () => null, addEventListener() {}, removeEventListener() {} };
  const fontProvider = ck.TypefaceFontProvider.Make();
  const font = fs.readFileSync(path.join(import.meta.dir, '../assets/fonts/JetBrainsMono-Variable.ttf'));
  for (const family of ['SF Pro', 'SF Pro Text', 'sans-serif']) fontProvider.registerFont(font, family);
  scope.__OPENPEACH_COMPOSITOR_INTERNALS__!.initForTest({ ck: onSurface, targetCanvas, width: W, height: H, fontProvider });
  scope.__OPENPEACH_COMPOSITOR_INTERNALS__!.renderSceneForTest(scene);
  return surface.getCanvas().readPixels(0, 0, {
    width: W,
    height: H,
    colorType: ck.ColorType.RGBA_8888,
    alphaType: ck.AlphaType.Unpremul,
    colorSpace: ck.ColorSpace.SRGB,
  }) as Uint8Array;
}

function nativePixels(commit: Uint8Array, backend: 'cpu' | 'metal', scale = 1) {
  const session = new NativeCompositorSession({ width: W * scale, height: H * scale, scale, backend });
  try {
    session.commitAndRender(commit, 0, OP_COMP_FLAG.FORCE_FULL_REPAINT);
    return session.readPixels().slice();
  } finally {
    session.destroy();
  }
}

/** The largest difference of a channel, where it is, and how many channels differ by more than 2. */
function largestDifference(a: Uint8Array, b: Uint8Array, scale = 1) {
  expect(a.length).toBe(b.length);
  let [difference, at, over] = [0, 0, 0];
  for (let i = 0; i < a.length; i++) {
    const here = Math.abs(a[i]! - b[i]!);
    if (here > difference) [difference, at] = [here, i];
    if (here > 2) over++;
  }
  const pixel = at >> 2;
  return { difference, over, x: (pixel % (W * scale)) / scale, y: Math.floor(pixel / (W * scale)) / scale };
}

test('the native tables and programs are those of the engine', () => {
  const engine = read('../src/backdrop-materials.ts');
  const native = read('../../../native/compositor/op_backdrop_materials.h');
  const numbers = (text: string) => (text.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number).join(' ');

  const tones = (text: string) => [...text.matchAll(/[[{]((?:\d+, ){16}\d+)[\]}]/g)].map(([, tone]) => tone).sort();
  expect(tones(engine).length).toBeGreaterThan(10);
  expect(tones(native)).toEqual(tones(engine));

  const matches = (text: string) => [...text.matchAll(/(?:match: \[|\{\{)(\d+), ([\d.]+)f?[\]}], (?:specular: )?(\w+), (?:inBounds: )?(\w+)/g)].map((row) => row.slice(1).join(' '));
  expect(matches(native)).toEqual(matches(engine));

  const programs = (text: string) => [...text.matchAll(/(?:R"\(|`)\n(uniform [^`]*?)(?:\)"|`)/g)].map(([, program]) => program!.replaceAll('${GLASS_RIM_POINTS}', '18').replaceAll('${GLASS_RIM_POINTS - 1}', '17').trim());
  expect(programs(engine)).toHaveLength(5);
  expect(programs(native).sort()).toEqual(programs(engine).sort());
  expect(numbers(native.match(/GlassShadowSigma = .*;\n.*GlassShadowOffsetY = .*;/)![0])).toBe('16.0 8.0'.split(' ').map(Number).join(' '));
});

/** Secondary text in a layer over a surface that is its sibling, as a background is, with the mode's ground and text. */
function secondaryText(surface: Surface, isDark: boolean) {
  const { ops } = decodeCommit(commitOf(surface));
  const color: Rgba = isDark ? [235 / 255, 235 / 255, 245 / 255, 0.6] : [60 / 255, 60 / 255, 67 / 255, 0.6];
  const run = { text: '\u2588\u2588\u2588\u2588', fontFamily: '', fontSize: 24, fontWeight: 0, fontTraits: 0, color, kern: 0, underlineStyle: 0, strikethroughStyle: 0, baselineOffset: 0 };
  ops.push(
    { op: 'create', id: 10, kind: OP_KIND.TEXT },
    {
      op: 'setLayer',
      id: 10,
      fields: [
        { field: OP_FIELD.BOUNDS.id, value: { type: OP_VT.RECT, value: [0, 0, 160, 32] } },
        { field: OP_FIELD.POSITION.id, value: { type: OP_VT.VEC2, value: [100, 22] } },
      ],
    },
    { op: 'setContent', id: 10, content: { kind: OP_CONTENT.TEXT, text: { alignment: 0, lineBreakMode: 0, numberOfLines: 1, lineSpacing: 0, minimumLineHeight: 0, maximumLineHeight: 0, lineHeightMultiple: 0, runs: [run] } } },
    { op: 'insert', parent: 9, id: 10, index: 0 }
  );
  return encodeCommit({ sequence: 1, ops });
}

test.skipIf(!isNativeCompositorAvailable()).each([
  ['light glass', false, [1, 0, -102]],
  ['clear glass', true, [1, 0, 77]],
  ['dark glass', true, [1, 0, 77]],
  ['light bar material', false, [2, -1.485, 8.5]],
  ['dark thin material', true, [1.005, -0.577, 136]],
  ['dark bar material', true, [1.5, -1.113, 142]],
] as const)('secondary text on %s', async (name, isDark, [own, luma, add]) => {
  const surface = SURFACES[name]!;
  const plain = commitOf(surface);
  const commit = secondaryText(surface, isDark);
  const painters = {
    engine: async (bytes: Uint8Array) => (await renderSceneWithSkia(sceneOf(bytes), { width: W, height: H, scale: 1 })).rgba,
    worker: (bytes: Uint8Array) => workerPixels(sceneOf(bytes)),
    native: async (bytes: Uint8Array) => nativePixels(bytes, 'cpu'),
  };
  for (const [painter, paint] of Object.entries(painters)) {
    const [under, over] = [await paint(plain), await paint(commit)];
    // Solid glyphs, on a stripe and between two.
    for (const x of [50, 62, 76]) {
      const at = (62 * W + x) * 4;
      const ground = [...under.subarray(at, at + 3)];
      const level = 0.2126 * ground[0]! + 0.7152 * ground[1]! + 0.0722 * ground[2]!;
      ground.forEach((value, i) => {
        const text = Math.min(255, Math.max(0, own * value + luma * level + add));
        if (Math.abs(over[at + i]! - text) > 3) throw new Error(`${painter} at ${x}: ${[...over.subarray(at, at + 3)]} on ${ground}, not ${text}`);
      });
    }
  }
});

test.skipIf(!isNativeCompositorAvailable())('the shadow of a layer without a color stays outside of it', () => {
  const { ops } = decodeCommit(commitOf({ ground: LIGHT_GROUND, tint: [0, 0, 0, 0], specular: 0, sigma: 0 }));
  const shadow: CommitOp = {
    op: 'setLayer',
    id: 9,
    fields: [
      { field: OP_FIELD.SHADOW_COLOR.id, value: { type: OP_VT.COLOR, value: [0, 0, 0, 1] } },
      { field: OP_FIELD.SHADOW_OPACITY.id, value: { type: OP_VT.F64, value: 0.65 } },
      { field: OP_FIELD.SHADOW_RADIUS.id, value: { type: OP_VT.F64, value: 4 } },
      { field: OP_FIELD.SHADOW_OFFSET.id, value: { type: OP_VT.VEC2, value: [0, 0] } },
    ],
  };
  const before = nativePixels(encodeCommit({ sequence: 1, ops }), 'cpu');
  const after = nativePixels(encodeCommit({ sequence: 1, ops: [...ops, shadow] }), 'cpu');
  const at = (pixels: Uint8Array, y: number) => pixels[(y * W + 120) * 4]!;
  expect(at(after, 62)).toBe(at(before, 62));
  expect(at(after, 38)).toBeLessThan(at(before, 38) - 20);
});

test.skipIf(!isNativeCompositorAvailable())('a partial repaint of glass is the full one', () => {
  const commit = commitOf(SURFACES['large light glass']!);
  const moved = encodeCommit({
    sequence: 2,
    ops: [
      { op: 'setLayer', id: 3, fields: [{ field: OP_FIELD.POSITION.id, value: { type: OP_VT.VEC2, value: [100, 60] } }] },
      { op: 'setLayer', id: 9, fields: [{ field: OP_FIELD.POSITION.id, value: { type: OP_VT.VEC2, value: [125, 150] } }] },
    ],
  });
  for (const backend of process.platform === 'darwin' ? (['cpu', 'metal'] as const) : (['cpu'] as const)) {
    const session = new NativeCompositorSession({ width: W, height: H, scale: 1, backend });
    try {
      session.commitAndRender(commit, 0, OP_COMP_FLAG.FORCE_FULL_REPAINT);
      session.commitAndRender(moved, 0.016, OP_COMP_FLAG.NONE);
      const partial = session.readPixels().slice();
      session.tickAndRender(0.032, OP_COMP_FLAG.FORCE_FULL_REPAINT);
      expect({ backend, ...largestDifference(partial, session.readPixels()) }).toEqual({ backend, difference: 0, over: 0, x: 0, y: 0 });
    } finally {
      session.destroy();
    }
  }
});

describe.skipIf(!isNativeCompositorAvailable())('the painters show the same material', () => {
  test.each(Object.entries(SURFACES))('%s', async (name, surface) => {
    const commit = commitOf(surface);
    const engine = async (scale: number) => (await renderSceneWithSkia(sceneOf(commit), { width: W, height: H, scale })).rgba;
    const [one, three, worker] = [await engine(1), await engine(3), await workerPixels(sceneOf(commit))];
    const cpu = nativePixels(commit, 'cpu');
    const found = {
      nativeEngine: largestDifference(cpu, one),
      nativeWorker: largestDifference(cpu, worker),
      nativeWorkerWithoutGpu: largestDifference(cpu, await workerPixels(sceneOf(commit), 'MakeSWCanvasSurface')),
      nativeEngineAt3: largestDifference(nativePixels(commit, 'cpu', 3), three, 3),
      metalEngineAt3: process.platform === 'darwin' ? largestDifference(nativePixels(commit, 'metal', 3), three, 3) : null,
    };
    if (process.env.REPORT) console.log(name, JSON.stringify(found));
    for (const { difference, over } of [found.nativeEngine, found.nativeWorker, found.nativeWorkerWithoutGpu, found.nativeEngineAt3]) {
      expect(difference).toBeLessThanOrEqual(3);
      expect(over).toBeLessThanOrEqual(20); // of 288,000 at 1x and 2,592,000 at 3x
    }
  });
});
