import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import {
  FrameLoop,
  QARunner,
  buildAccessibilityTree,
  computeDamageRects,
  computeLayout,
  findByTestId,
  getCanvasKit,
  hitTest,
  measureText,
  renderSceneWithSkia,
  setTextMeasurer,
  type LayoutNode,
  type SceneNodeInput,
  composeNodeTransform,
  getVisualRectWithAncestors,
  type AffineMatrix2D,
} from '../src/index.ts';

const WORKER_SCRIPT_PATH = path.resolve(import.meta.dir, '../../web/public/compositor-worker.js');

function pixel(rgba: Uint8Array, width: number, x: number, y: number): number[] {
  const i = (y * width + x) * 4;
  return Array.from(rgba.slice(i, i + 4));
}

const RED = [255, 0, 0, 255];
const WHITE = [255, 255, 255, 255];

function translatedButtonScene(translateY: number): SceneNodeInput {
  return {
    type: 'View',
    testID: 'root',
    style: { width: 393, height: 852 },
    children: [
      {
        type: 'View',
        testID: 'parent',
        style: { translateY, width: 393, height: 100 },
        children: [{ type: 'Button', testID: 'btn', onPress() {}, style: { width: 100, height: 50 } }],
      },
    ],
  };
}

describe('Layout cost stays near-linear in row/grid nesting depth', () => {
  function nestedRow(d: number): SceneNodeInput {
    if (d === 0) return { type: 'View', style: { width: 10, height: 10 } };
    return { type: 'View', style: { flexDirection: 'row' }, children: [nestedRow(d - 1), { type: 'Text', text: 'x' }] };
  }
  function nestedGrid(d: number): SceneNodeInput {
    if (d === 0) return { type: 'View', style: { width: 10, height: 10 } };
    return {
      type: 'View',
      style: { display: 'grid', gridTemplateColumns: 'auto 1fr' },
      children: [nestedGrid(d - 1), { type: 'Text', text: 'x' }],
    };
  }
  // Every Text layout calls the measurer once, so the call count is a deterministic cost proxy.
  function countTextMeasures(tree: SceneNodeInput): number {
    let calls = 0;
    setTextMeasurer(() => {
      calls++;
      return null;
    });
    try {
      computeLayout(tree);
    } finally {
      setTextMeasurer(null);
    }
    return calls;
  }

  test('row nesting depth 14 and grid nesting depth 10 measure each Text a bounded number of times', () => {
    // Before the fix these were exponential (2^depth for rows, ~3^depth for grids).
    expect(countTextMeasures(nestedRow(14))).toBeLessThanOrEqual(150);
    const grid10 = countTextMeasures(nestedGrid(10));
    const grid20 = countTextMeasures(nestedGrid(20));
    expect(grid10).toBeLessThanOrEqual(60);
    expect(grid20).toBeLessThanOrEqual(grid10 * 2 + 10);
  });

  test('a hug row re-lays a percentage-width child against its shrunk width, not the pre-measure width', () => {
    const laid = computeLayout(
      {
        type: 'View',
        style: { flexDirection: 'row' },
        children: [{ type: 'View', testID: 'pct', style: { width: '50%', height: 10 } }],
      },
      { x: 0, y: 0, width: 200, height: 100 },
      { stretchCrossAxis: false }
    );
    expect(laid.modelRect.width).toBe(100);
    expect(findByTestId(laid, 'pct')!.modelRect.width).toBe(50);
  });
});

describe('Parent presentation transforms are inherited by children', () => {
  test('hitTest maps the pointer through an ancestor translate', () => {
    const laid = computeLayout(translatedButtonScene(400), { x: 0, y: 0, width: 393, height: 852 });
    expect(hitTest(laid, 10, 410)?.testID).toBe('btn');
    expect(hitTest(laid, 10, 10)).toBeNull();
  });

  test('hitTest maps the pointer through an ancestor scale about its anchor', () => {
    const laid = computeLayout(
      {
        type: 'View',
        style: { width: 400, height: 400 },
        children: [
          {
            type: 'View',
            style: { scale: 0.5, width: 400, height: 400 },
            children: [{ type: 'Button', testID: 'btn', onPress() {}, style: { width: 100, height: 100 } }],
          },
        ],
      },
      { x: 0, y: 0, width: 400, height: 400 }
    );
    // Child 0..100 scaled 0.5 about the parent's center (200,200) presents at 100..150.
    expect(hitTest(laid, 120, 120)?.testID).toBe('btn');
    expect(hitTest(laid, 50, 50)).toBeNull();
    expect(hitTest(laid, 160, 160)).toBeNull();
  });

  test('visual rects, accessibility bounds and damage rects include ancestor transforms', () => {
    const laid = computeLayout(translatedButtonScene(400), { x: 0, y: 0, width: 393, height: 852 });
    const parent = findByTestId(laid, 'parent')!;
    const btn = findByTestId(laid, 'btn')!;
    const parentMatrix = composeNodeTransform(laid, null);
    const btnRect = getVisualRectWithAncestors(btn, composeNodeTransform(parent, parentMatrix));
    expect(btnRect).toEqual({ x: 0, y: 400, width: 100, height: 50 });

    const a11y = buildAccessibilityTree(laid)!;
    expect(a11y.children[0]!.children[0]!.bounds).toEqual({ x: 0, y: 400, width: 100, height: 50 });

    const moved = computeLayout(translatedButtonScene(450), { x: 0, y: 0, width: 393, height: 852 });
    const damage = computeDamageRects(laid, moved);
    const btnDamage = damage.find((d) => d.nodeKey === 'id:btn');
    expect(btnDamage?.reason).toBe('transform');
    expect(btnDamage).toMatchObject({ x: 0, y: 400, width: 100, height: 100 });
  });

  test('Skia renders children under the parent translate, scale and clip', async () => {
    const translated = computeLayout(
      {
        type: 'View',
        style: { width: 402, height: 874, backgroundColor: '#FFFFFF' },
        children: [
          {
            type: 'View',
            style: { translateY: 400, width: 402, height: 100 },
            children: [{ type: 'View', style: { width: 100, height: 50, backgroundColor: '#FF0000' } }],
          },
        ],
      },
      { x: 0, y: 0, width: 402, height: 874 }
    );
    const r1 = await renderSceneWithSkia(translated, { scale: 1, width: 402, height: 874 });
    expect(pixel(r1.rgba, r1.width, 20, 420)).toEqual(RED);
    expect(pixel(r1.rgba, r1.width, 20, 20)).toEqual(WHITE);

    const scaled = computeLayout(
      {
        type: 'View',
        style: { width: 402, height: 874, backgroundColor: '#FFFFFF' },
        children: [
          {
            type: 'View',
            style: { scale: 0.5, width: 402, height: 874 },
            children: [{ type: 'View', style: { width: 402, height: 874, backgroundColor: '#FF0000' } }],
          },
        ],
      },
      { x: 0, y: 0, width: 402, height: 874 }
    );
    const r2 = await renderSceneWithSkia(scaled, { scale: 1, width: 402, height: 874 });
    expect(pixel(r2.rgba, r2.width, 5, 5)).toEqual(WHITE);
    expect(pixel(r2.rgba, r2.width, 201, 437)).toEqual(RED);

    // overflow: hidden clips in the parent's scaled space (visual 50..150), not its layout rect.
    const clipped = computeLayout(
      {
        type: 'View',
        style: { width: 300, height: 300, backgroundColor: '#FFFFFF' },
        children: [
          {
            type: 'View',
            style: { scale: 0.5, width: 200, height: 200, overflow: 'hidden' },
            children: [{ type: 'View', style: { width: 400, height: 400, backgroundColor: '#FF0000' } }],
          },
        ],
      },
      { x: 0, y: 0, width: 300, height: 300 }
    );
    const r3 = await renderSceneWithSkia(clipped, { scale: 1, width: 300, height: 300 });
    expect(pixel(r3.rgba, r3.width, 100, 100)).toEqual(RED);
    expect(pixel(r3.rgba, r3.width, 175, 175)).toEqual(WHITE);
  });
});

describe('SwiftUI lowering emits parent-relative translations for inherited transforms', () => {
  const VIEWPORT = { x: 0, y: 0, width: 402, height: 874 };
  const IMAGE = { intrinsicWidth: 767, intrinsicHeight: 512 };
  const STROKE_WIDTH = 4;
  const OFFSET_Y = -130;

  /** Root-space visual rect of the first node matching `testID` (or predicate), folding every ancestor's transform. */
  function visualRectOf(root: LayoutNode, target: string | ((node: LayoutNode) => boolean)) {
    const matches = typeof target === 'string' ? (node: LayoutNode) => node.testID === target : target;
    const walk = (node: LayoutNode, parentMatrix: AffineMatrix2D | null): ReturnType<typeof getVisualRectWithAncestors> | null => {
      if (matches(node)) return getVisualRectWithAncestors(node, parentMatrix);
      const childMatrix = composeNodeTransform(node, parentMatrix);
      for (const child of node.children) {
        const found = walk(child, childMatrix);
        if (found) return found;
      }
      return null;
    };
    const rect = walk(root, null);
    if (!rect) throw new Error(`no node ${String(target)}`);
    return rect;
  }

  function layoutDetail(): LayoutNode {
    const diameter = Math.min(IMAGE.intrinsicWidth, IMAGE.intrinsicHeight);
    const contentOffsetX = (VIEWPORT.width - IMAGE.intrinsicWidth) / 2;
    const frameXPx = ((VIEWPORT.width - IMAGE.intrinsicWidth) / 2) * 3;
    const roundedFrameX = (Math.sign(frameXPx) * Math.round(Math.abs(frameXPx))) / 3;
    const scene: SceneNodeInput = {
      type: 'View',
      style: { width: VIEWPORT.width, height: VIEWPORT.height, flexDirection: 'column' },
      children: [
        {
          type: 'View',
          testID: 'detail-circle-image-wrapper',
          style: {
            width: VIEWPORT.width,
            height: diameter + OFFSET_Y,
            position: 'relative',
          },
          children: [
            {
              type: 'View',
              testID: 'detail-circle-clip',
              style: {
                position: 'absolute',
                left: (VIEWPORT.width - diameter) / 2,
                top: 8,
                width: diameter,
                height: diameter,
                borderRadius: diameter / 2,
                overflow: 'hidden',
                translateY: OFFSET_Y,
              },
              children: [
                {
                  type: 'Image',
                  testID: 'detail-circle-image',
                  style: {
                    position: 'absolute',
                    left: roundedFrameX - (VIEWPORT.width - diameter) / 2,
                    top: 0,
                    width: IMAGE.intrinsicWidth,
                    height: IMAGE.intrinsicHeight,
                  },
                },
              ],
            },
            {
              type: 'View',
              testID: 'detail-circle-stroke',
              style: {
                position: 'absolute',
                left: (VIEWPORT.width - diameter) / 2 - STROKE_WIDTH / 2,
                top: 8 - STROKE_WIDTH / 2,
                width: diameter + STROKE_WIDTH,
                height: diameter + STROKE_WIDTH,
                borderRadius: (diameter + STROKE_WIDTH) / 2,
                borderColor: '#FFFFFF',
                borderWidth: STROKE_WIDTH,
                translateY: OFFSET_Y,
              },
            },
          ],
        },
        {
          type: 'View',
          style: {
            width: IMAGE.intrinsicWidth,
            translateX: contentOffsetX,
            flexDirection: 'column',
          },
          children: [
            {
              type: 'View',
              testID: 'detail-content-vstack',
              style: { width: IMAGE.intrinsicWidth, paddingLeft: 16, flexDirection: 'column' },
              children: [{ type: 'Text', text: 'Turtle Rock', style: { fontSize: 28 } }],
            },
          ],
        },
      ],
    };
    return computeLayout(scene, VIEWPORT);
  }

  test('the circle clip, bitmap and stroke apply the image .offset exactly once', () => {
    const laid = layoutDetail();
    const wrapper = findByTestId(laid, 'detail-circle-image-wrapper')!;
    const diameter = Math.min(IMAGE.intrinsicWidth, IMAGE.intrinsicHeight);
    // SwiftUI's default 8pt stack spacing above an image pulled up by a negative offset
    const top = wrapper.modelRect.y + OFFSET_Y + 8;

    const clip = visualRectOf(laid, 'detail-circle-clip');
    expect(clip.x).toBeCloseTo((VIEWPORT.width - diameter) / 2, 2);
    expect(clip.y).toBeCloseTo(top, 2);

    const stroke = visualRectOf(laid, 'detail-circle-stroke');
    expect(stroke.x).toBeCloseTo((VIEWPORT.width - diameter) / 2 - STROKE_WIDTH / 2, 2);
    expect(stroke.y).toBeCloseTo(top - STROKE_WIDTH / 2, 2);
    expect(stroke.width).toBeCloseTo(diameter + STROKE_WIDTH, 2);

    // The full bitmap frame lands on the @3x pixel grid (Swift `.rounded()`: half away from zero)
    const frameXPx = ((VIEWPORT.width - IMAGE.intrinsicWidth) / 2) * 3;
    const bitmap = visualRectOf(laid, 'detail-circle-image');
    expect(bitmap.x).toBeCloseTo((Math.sign(frameXPx) * Math.round(Math.abs(frameXPx))) / 3, 2);
    expect(bitmap.y).toBeCloseTo(top, 2);
  });

  test('stack children inherit the content-centering translate instead of repeating it', () => {
    const laid = layoutDetail();
    const vstack = visualRectOf(laid, 'detail-content-vstack');
    // ScrollView content is as wide as the widest unscaled image and centred in the viewport
    expect(vstack.x).toBeCloseTo((VIEWPORT.width - IMAGE.intrinsicWidth) / 2, 2);
    // VStack default 16pt leading padding, applied once on top of the inherited translate
    expect(visualRectOf(laid, (node) => node.text === 'Turtle Rock').x).toBeCloseTo(vstack.x + 16, 2);
  });
});

describe('QARunner taps the on-screen position', () => {
  test('tap(testID) lands on a button inside a translated parent', () => {
    let pressed = 0;
    const loop = new FrameLoop({
      renderRoot: () => ({
        type: 'View',
        style: { width: 393, height: 852 },
        children: [
          {
            type: 'View',
            style: { translateY: 400, width: 393, height: 100 },
            children: [
              { type: 'Button', testID: 'btn', onPress: () => pressed++, style: { width: 100, height: 50 } },
            ],
          },
        ],
      }),
    });
    loop.step();
    new QARunner(loop).tap('btn');
    expect(pressed).toBe(1);
  });
});

describe('measureText heuristic fallback', () => {
  test('wraps at word boundaries and splits a word only when it alone exceeds the line', () => {
    setTextMeasurer(null);
    const sentence = 'Hello world, this is a wrapped sentence';
    const wrapped = measureText(sentence, { fontSize: 17 }, 150);
    expect(wrapped.lines.length).toBeGreaterThan(1);
    expect(wrapped.lines.join(' ')).toBe(sentence);
    expect(wrapped.width).toBeLessThanOrEqual(150);

    const word = 'Supercalifragilisticexpialidocious';
    const long = measureText(word, { fontSize: 16 }, 100);
    expect(long.lines.join('')).toBe(word);
    expect(long.lines.every((l) => l.length * 16 * 0.56 <= 100)).toBe(true);
    expect(long.height).toBe(long.lines.length * Math.round(16 * 1.35));
  });
});

interface WorkerInternals {
  paintNodeSkia: (ck: any, canvas: any, node: LayoutNode, isRoot: boolean, path: string, dt: number) => void;
  setCacheMaxBytesForTest: (bytes: number) => void;
  evictAllSkiaCaches: () => void;
  SKIA_CACHE_MAX_BYTES: number;
}

function loadWorker(): { selfObj: Record<string, any>; internals: WorkerInternals } {
  const code = fs.readFileSync(WORKER_SCRIPT_PATH, 'utf8');
  const selfObj: Record<string, any> = {
    location: { href: 'https://host.test/compositor-worker.js' },
    postMessage: () => {},
    onmessage: null,
  };
  // No importScripts and a failing fetch: Skia and the wasm engine are unavailable, so the
  // worker falls back to its Canvas2D painter.
  const failingFetch = async () => {
    throw new Error('offline');
  };
  new Function('self', 'importScripts', 'fetch', code)(selfObj, undefined, failingFetch);
  return { selfObj, internals: selfObj.__OPENPEACH_COMPOSITOR_INTERNALS__ };
}

describe('compositor-worker.js transform inheritance and bounded caches', () => {
  test('Skia painter draws children under the parent translate', async () => {
    const { internals } = loadWorker();
    const ck = await getCanvasKit();
    const scene = computeLayout(
      {
        type: 'View',
        style: { width: 200, height: 600, backgroundColor: '#FFFFFF' },
        children: [
          {
            type: 'View',
            style: { translateY: 400, width: 200, height: 100 },
            children: [{ type: 'View', style: { width: 100, height: 50, backgroundColor: '#FF0000' } }],
          },
        ],
      },
      { x: 0, y: 0, width: 200, height: 600 }
    );
    const surface = ck.MakeSurface(200, 600)!;
    try {
      const canvas = surface.getCanvas();
      canvas.clear(ck.Color4f(1, 1, 1, 1));
      internals.paintNodeSkia(ck, canvas, scene, true, '0', 1 / 60);
      surface.flush();
      const img = surface.makeImageSnapshot();
      const rgba = new Uint8Array(
        img.readPixels(0, 0, {
          width: 200,
          height: 600,
          colorType: ck.ColorType.RGBA_8888,
          alphaType: ck.AlphaType.Unpremul,
          colorSpace: ck.ColorSpace.SRGB,
        })!
      );
      img.delete();
      expect(pixel(rgba, 200, 20, 420)).toEqual(RED);
      expect(pixel(rgba, 200, 20, 20)).toEqual(WHITE);
    } finally {
      surface.delete();
    }
  });

  function imageHarness() {
    const { internals } = loadWorker();
    const decoded: string[] = [];
    const deleted: string[] = [];
    const ck = {
      Paint: class {
        setAntiAlias() {}
        setAlphaf() {}
        delete() {}
      },
      LTRBRect: (...v: number[]) => v,
      MakeImageFromEncoded(bytes: Uint8Array) {
        const name = new TextDecoder().decode(bytes);
        decoded.push(name);
        if (name.startsWith('bad')) return null;
        return { width: () => 1, height: () => 1, delete: () => deleted.push(name) };
      },
    };
    const canvas = { save() {}, restore() {}, translate() {}, rotate() {}, scale() {}, drawImageRect() {} };
    const paint = (name: string) => {
      const rect = { x: 0, y: 0, width: 10, height: 10 };
      internals.paintNodeSkia(
        ck,
        canvas,
        {
          type: 'Image',
          imageBase64: `data:image/png;base64,${btoa(name)}`,
          modelRect: rect,
          presentationRect: rect,
          presentationTransform: {},
          children: [],
        } as unknown as LayoutNode,
        false,
        '0',
        1 / 60
      );
    };
    return { paint, decoded, deleted, internals };
  }

  test('failed image decodes are not retried every frame', () => {
    const { paint, decoded } = imageHarness();
    for (let frame = 0; frame < 5; frame++) paint('bad-image');
    expect(decoded.filter((n) => n === 'bad-image')).toHaveLength(1);
  });

  test('decoded images live in a bounded LRU that deletes evicted SkImages', () => {
    const { paint, decoded, deleted, internals } = imageHarness();
    internals.setCacheMaxBytesForTest(64 * 64);
    try {
      for (let i = 0; i < 64; i++) paint(`img-${i}`);
      paint('img-0'); // touch: img-1 is now least recently used
      expect(decoded).toHaveLength(64);
      paint('img-64');
      expect(deleted).toEqual(['img-1']);
      paint('img-0');
      expect(decoded).toHaveLength(65);
      paint('img-1');
      expect(decoded).toHaveLength(66);
      expect(deleted).toEqual(['img-1', 'img-2']);
    } finally {
      internals.evictAllSkiaCaches();
      internals.setCacheMaxBytesForTest(internals.SKIA_CACHE_MAX_BYTES);
    }
  });

  test('Canvas2D fallback inherits parent transforms and prunes springs of nodes that left the frame', async () => {
    const { selfObj } = loadWorker();
    // Minimal Canvas2D stub that tracks the current transform and records fill origins.
    let m = [1, 0, 0, 1, 0, 0];
    const stack: number[][] = [];
    const fills: Array<{ fill: string; x: number; y: number }> = [];
    const transforms: number[][] = [];
    const mul = (a: number, b: number, c: number, d: number, e: number, f: number) => {
      const [A, B, C, D, E, F] = m;
      m = [A * a + C * b, B * a + D * b, A * c + C * d, B * c + D * d, A * e + C * f + E, B * e + D * f + F];
    };
    const ctx: Record<string, any> = {
      globalAlpha: 1,
      save: () => stack.push([...m]),
      restore: () => {
        m = stack.pop()!;
      },
      setTransform: (...v: number[]) => {
        m = v;
      },
      transform: (...v: number[]) => {
        transforms.push(v);
        mul(v[0]!, v[1]!, v[2]!, v[3]!, v[4]!, v[5]!);
      },
      translate: (x: number, y: number) => mul(1, 0, 0, 1, x, y),
      clearRect: () => {},
      fillRect(x: number, y: number) {
        fills.push({ fill: ctx.fillStyle, x: m[0]! * x + m[2]! * y + m[4]!, y: m[1]! * x + m[3]! * y + m[5]! });
      },
      fillText: () => {},
    };
    await selfObj.onmessage({
      data: { type: 'init', width: 200, height: 600, dpr: 1, canvas: { getContext: () => ctx } },
    });

    const render = (scene: SceneNodeInput) =>
      selfObj.onmessage({ data: { type: 'render', scene: computeLayout(scene, { x: 0, y: 0, width: 200, height: 600 }) } });

    render({
      type: 'View',
      style: { width: 200, height: 600 },
      children: [
        {
          type: 'View',
          style: { translateY: 400, width: 200, height: 100 },
          children: [{ type: 'View', style: { width: 100, height: 50, backgroundColor: '#FF0000' } }],
        },
      ],
    });
    expect(fills.find((f) => f.fill === '#FF0000')).toEqual({ fill: '#FF0000', x: 0, y: 400 });

    const withSpring = (translateX: number): SceneNodeInput => ({
      type: 'View',
      style: { width: 200, height: 600 },
      children: [{ type: 'View', testID: 'a', spring: true, style: { translateX, width: 10, height: 10 } }],
    });
    render(withSpring(0));
    render({ type: 'View', style: { width: 200, height: 600 } });
    transforms.length = 0;
    render(withSpring(100));
    // The spring state for 'a' was dropped while it was absent, so it starts fresh at its target
    // instead of animating from the stale value 0.
    expect(transforms[1]![4]).toBe(100);
  });
});

describe('Percentage sizes on flex and absolute children resolve against the container', () => {
  const viewport = { x: 0, y: 0, width: 200, height: 400 };

  test('a row flex child with height "50%" gets half the row height, not NaN', () => {
    const root = computeLayout(
      {
        type: 'View',
        style: { flexDirection: 'row', width: 200, height: 100 },
        children: [{ type: 'View', style: { flex: 1, height: '50%' } }],
      },
      viewport
    );
    expect(root.children[0]!.modelRect).toEqual({ x: 0, y: 0, width: 200, height: 50 });
  });

  test('a column flex child with width "50%" gets half the column width, not NaN', () => {
    const root = computeLayout(
      { type: 'View', style: { width: 200, height: 400 }, children: [{ type: 'View', style: { flex: 1, width: '50%' } }] },
      viewport
    );
    expect(root.children[0]!.modelRect).toEqual({ x: 0, y: 0, width: 100, height: 400 });
  });

  test('absolute children with percentage width/height are sized and anchored from the container', () => {
    const root = computeLayout(
      {
        type: 'View',
        style: { width: 200, height: 400 },
        children: [
          { type: 'View', style: { position: 'absolute', left: 10, top: 0, width: '50%', height: '25%' } },
          { type: 'View', style: { position: 'absolute', right: 10, bottom: 0, width: '50%', height: '25%' } },
        ],
      },
      viewport
    );
    expect(root.children[0]!.modelRect).toEqual({ x: 10, y: 0, width: 100, height: 100 });
    expect(root.children[1]!.modelRect).toEqual({ x: 90, y: 300, width: 100, height: 100 });
  });
});

test('contents that scroll and come back lie where they lay before', () => {
  const viewport = { x: 0, y: 0, width: 390, height: 844 };
  const row: SceneNodeInput = {
    type: 'View',
    style: { position: 'absolute', left: 0, top: 0, width: 390, height: 60 },
    children: [{ type: 'View', style: { height: 20 } }],
  };
  const at = (top: number) =>
    computeLayout(
      { type: 'View', style: { width: 390, height: 844 }, children: [{ type: 'View', style: { position: 'absolute', left: 0, top, width: 390, height: 844 }, children: [row] }] },
      viewport
    ).children[0]!.children[0]!;
  const before = at(160);
  // The scroll physics gives offsets in thousandths of a point, a finger any fraction.
  for (const offset of [0.004, 0.008, 0.012]) at(160 + offset);
  const after = at(160);
  expect(after.modelRect).toEqual(before.modelRect);
  expect(after.children[0]!.presentationRect).toEqual(before.children[0]!.presentationRect);
});
