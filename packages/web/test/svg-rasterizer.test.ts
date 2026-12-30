import { afterEach, describe, expect, test } from 'bun:test';
import type { LayoutNode } from '../../core/src/scene.ts';
import { SvgRasterizer } from '../src/svg-rasterizer.ts';

const savedGlobals = new Map<string, PropertyDescriptor | undefined>();

function stubGlobals(values: Record<string, unknown>) {
  for (const [key, value] of Object.entries(values)) {
    if (!savedGlobals.has(key)) savedGlobals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }
}

afterEach(() => {
  for (const [key, descriptor] of savedGlobals) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
  savedGlobals.clear();
});

interface CanvasLog {
  canvasAllocs: number;
  toDataUrlCalls: number;
  ops: Array<
    | { type: 'clearRect'; width: number; height: number; x: number; y: number; w: number; h: number }
    | { type: 'drawImage'; width: number; height: number; src: string; dx: number; dy: number; dw: number; dh: number }
  >;
}

function installCanvasStub(naturalWidth = 24, naturalHeight = 24): CanvasLog {
  const log: CanvasLog = { canvasAllocs: 0, toDataUrlCalls: 0, ops: [] };

  class FakeImage {
    src = '';
    naturalWidth = naturalWidth;
    naturalHeight = naturalHeight;
    async decode(): Promise<void> {}
  }

  stubGlobals({
    Image: FakeImage,
    document: {
      createElement: (tag: string) => {
        if (tag !== 'canvas') throw new Error(`unexpected tag: ${tag}`);
        log.canvasAllocs++;
        const canvas = {
          width: 0,
          height: 0,
          lastDrawn: null as string | null,
          getContext(type: string) {
            if (type !== '2d') return null;
            return {
              clearRect(x: number, y: number, w: number, h: number) {
                canvas.lastDrawn = null;
                log.ops.push({ type: 'clearRect', width: canvas.width, height: canvas.height, x, y, w, h });
              },
              drawImage(img: FakeImage, dx: number, dy: number, dw: number, dh: number) {
                // Verify no previous image pixels remain before drawing.
                if (canvas.lastDrawn !== null) {
                  throw new Error(`pixel bleed: canvas still had ${canvas.lastDrawn} before drawing ${img.src}`);
                }
                canvas.lastDrawn = img.src;
                log.ops.push({ type: 'drawImage', width: canvas.width, height: canvas.height, src: img.src, dx, dy, dw, dh });
              },
            };
          },
          toDataURL() {
            log.toDataUrlCalls++;
            return `data:image/png;base64,${canvas.width}x${canvas.height}:${canvas.lastDrawn ?? ''}`;
          },
        };
        return canvas;
      },
    },
  });

  return log;
}

const makeSvg = (id: number): string =>
  `data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect id="r${id}" width="24" height="24"/></svg>`;

function makeNode(overrides: Partial<LayoutNode> = {}): LayoutNode {
  return {
    type: 'View',
    modelRect: { x: 0, y: 0, width: 24, height: 24 },
    style: {},
    children: [],
    ...overrides,
  } as LayoutNode;
}

describe('SvgRasterizer performance and caching', () => {
  test('non-SVG nodes preserve referential identity with zero node.props cloning', async () => {
    installCanvasStub();
    const rasterizer = new SvgRasterizer();
    const svg = makeSvg(1);
    await rasterizer.load(svg);

    const plainProps = { testID: 'plain', opacity: 1 };
    const noPropsChild = makeNode({ type: 'Text' });
    const plainChild = makeNode({ type: 'View', props: plainProps });
    const rawCanvasProps = { canvasSvgImages: { 1: svg }, label: 'keep-me' };
    const canvasChild = makeNode({
      type: 'Canvas',
      props: rawCanvasProps,
      vectorDrawList: {
        width: 24,
        height: 24,
        ops: [{ type: 'image', imageId: 1, x: 0, y: 0, width: 24, height: 24 }],
      } as LayoutNode['vectorDrawList'],
    });
    const rootProps = { role: 'root' };
    const root = makeNode({
      type: 'View',
      props: rootProps,
      children: [noPropsChild, plainChild, canvasChild],
    });

    rasterizer.rasterizeScene(root, 2);

    // Non-SVG nodes and their props remain strictly identical.
    expect(root.props).toBe(rootProps);
    expect(plainChild.props).toBe(plainProps);
    expect(noPropsChild.props).toBeUndefined();
    expect(root.children[0]).toBe(noPropsChild);
    expect(root.children[1]).toBe(plainChild);

    // Canvas node strips canvasSvgImages immutably without mutating the original props object.
    expect(canvasChild.props).not.toBe(rawCanvasProps);
    expect(canvasChild.props).toEqual({ label: 'keep-me' });
    expect(rawCanvasProps.canvasSvgImages).toBeDefined();
  });

  test('O(1) LRU keeps hot entries alive at capacity and evicts least-recently-used', async () => {
    const log = installCanvasStub();
    const rasterizer = new SvgRasterizer(3);
    const svgs = [makeSvg(1), makeSvg(2), makeSvg(3), makeSvg(4)];
    await Promise.all(svgs.map((s) => rasterizer.load(s)));

    const render = (index: number) => {
      const node = makeNode({ type: 'Image', imageBase64: svgs[index] });
      rasterizer.rasterizeScene(node, 1);
      return node.imageBase64;
    };

    // Fill capacity with 0, 1, 2 (3 misses).
    render(0);
    render(1);
    render(2);
    expect(log.toDataUrlCalls).toBe(3);

    // Touch 0 so order becomes [1 (oldest), 2, 0 (newest)].
    render(0);
    expect(log.toDataUrlCalls).toBe(3);

    // Insert 3 -> must evict 1 (LRU), keeping 0 and 2 hot.
    render(3);
    expect(log.toDataUrlCalls).toBe(4);

    // 0, 2, 3 must all be cache hits.
    render(0);
    render(2);
    render(3);
    expect(log.toDataUrlCalls).toBe(4);

    // 1 was evicted -> must re-encode.
    render(1);
    expect(log.toDataUrlCalls).toBe(5);
  });

  test('scratch canvas is reused and clears cleanly across identical and different dimensions', async () => {
    const log = installCanvasStub(24, 24);
    const rasterizer = new SvgRasterizer();
    const svgA = makeSvg(10);
    const svgB = makeSvg(20);
    const svgC = makeSvg(30);
    await Promise.all([rasterizer.load(svgA), rasterizer.load(svgB), rasterizer.load(svgC)]);

    const scene = makeNode({
      children: [
        // Same dimensions (48x48 at scale 2): must clearRect before second drawImage to prevent bleed.
        makeNode({ type: 'Image', imageBase64: svgA, modelRect: { x: 0, y: 0, width: 24, height: 24 } }),
        makeNode({ type: 'Image', imageBase64: svgB, modelRect: { x: 0, y: 0, width: 24, height: 24 } }),
        // Different dimensions (96x32 at scale 2): must resize and clearRect cleanly.
        makeNode({ type: 'Image', imageBase64: svgC, modelRect: { x: 0, y: 0, width: 48, height: 16 } }),
      ],
    });

    rasterizer.rasterizeScene(scene, 2);

    // Single scratch canvas allocated for all 3 distinct rasterizations.
    expect(log.canvasAllocs).toBe(1);
    expect(log.toDataUrlCalls).toBe(3);

    // Every drawImage is immediately preceded by clearRect matching the exact target box.
    expect(log.ops).toEqual([
      { type: 'clearRect', width: 48, height: 48, x: 0, y: 0, w: 48, h: 48 },
      { type: 'drawImage', width: 48, height: 48, src: svgA, dx: 0, dy: 0, dw: 48, dh: 48 },
      { type: 'clearRect', width: 48, height: 48, x: 0, y: 0, w: 48, h: 48 },
      { type: 'drawImage', width: 48, height: 48, src: svgB, dx: 0, dy: 0, dw: 48, dh: 48 },
      { type: 'clearRect', width: 96, height: 32, x: 0, y: 0, w: 96, h: 32 },
      { type: 'drawImage', width: 96, height: 32, src: svgC, dx: 0, dy: 0, dw: 96, dh: 32 },
    ]);

    // dispose() releases cache and scratch canvas.
    rasterizer.dispose();
    rasterizer.rasterizeScene(makeNode({ type: 'Image', imageBase64: svgA }), 2);
    expect(log.canvasAllocs).toBe(2);
    expect(log.toDataUrlCalls).toBe(4);
  });

  test('300 distinct SVGs across 2,000 nodes x 60 frames executes exactly 300 toDataURL calls (0 steady-state misses)', async () => {
    const log = installCanvasStub(24, 24);
    const rasterizer = new SvgRasterizer();
    const svgs = Array.from({ length: 300 }, (_, i) => makeSvg(i));
    await Promise.all(svgs.map((s) => rasterizer.load(s)));

    for (let frame = 0; frame < 60; frame++) {
      const children: LayoutNode[] = new Array(2000);
      for (let i = 0; i < 2000; i++) {
        children[i] =
          i < 300
            ? makeNode({ type: 'Image', imageBase64: svgs[i] })
            : makeNode({ type: 'View', props: { index: i } });
      }
      const root = makeNode({ children });
      rasterizer.rasterizeScene(root, 2);
    }

    expect(log.toDataUrlCalls).toBe(300);
    expect(log.canvasAllocs).toBe(1);
  });
});
