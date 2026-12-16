import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import {
  computeLayout,
  computePresentationTransformMatrix,
  getCanvasKit,
  getSkiaFontProvider,
  nativeRgbaDiffCount,
  reloadSkiaDefaultFonts,
  renderSceneWithSkia,
  type LayoutNode,
  type SceneNodeInput,
  type VectorDrawList,
} from '../src/index.ts';

const WORKER_SCRIPT_PATH = path.resolve(
  import.meta.dir,
  '../../web/public/compositor-worker.js'
);

interface WorkerHarness {
  selfObj: Record<string, any>;
  importedUrls: string[];
  fetchedUrls: string[];
  postedMessages: any[];
  locateFileResults: Record<string, string>;
  internals: {
    normalizeBaseUrl: (raw?: string) => string;
    resolveAssetUrl: (rel: string, base?: string) => string;
    computePresentationTransformMatrix: (
      rect: { x: number; y: number; width: number; height: number },
      tr?: Record<string, number>
    ) => number[];
    applyPresentationTransform: (
      canvas: any,
      rect: { x: number; y: number; width: number; height: number },
      tr?: Record<string, number>
    ) => void;
    drawVectorDrawList: (
      canvas: any,
      ck: any,
      drawList: VectorDrawList,
      bounds: { x: number; y: number; width: number; height: number },
      provider?: any
    ) => void;
    paintNodeSkia: (
      ck: any,
      canvas: any,
      node: LayoutNode,
      isRoot: boolean,
      path: string,
      dt: number
    ) => void;
    setFontProviderForTest: (provider: any) => void;
  };
}

function loadCompositorWorkerHarness(locationHref = 'https://host.test/previews/abc123/compositor-worker.js'): WorkerHarness {
  const code = fs.readFileSync(WORKER_SCRIPT_PATH, 'utf8');
  const importedUrls: string[] = [];
  const fetchedUrls: string[] = [];
  const postedMessages: any[] = [];
  const locateFileResults: Record<string, string> = {};

  const selfObj: Record<string, any> = {
    location: { href: locationHref },
    postMessage: (msg: any) => postedMessages.push(msg),
    onmessage: null,
  };

  const importScripts = (...urls: string[]) => {
    for (const u of urls) {
      importedUrls.push(u);
    }
    // Simulate canvaskit.js registering CanvasKitInit on self
    selfObj.CanvasKitInit = async (opts?: { locateFile?: (f: string) => string }) => {
      if (opts?.locateFile) {
        locateFileResults['canvaskit.wasm'] = opts.locateFile('canvaskit.wasm');
      }
      return {
        TypefaceFontProvider: {
          Make: () => ({
            registerFont: () => {},
            delete: () => {},
          }),
        },
        MakeSWCanvasSurface: () => ({
          getCanvas: () => ({}),
          flush: () => {},
          delete: () => {},
        }),
      };
    };
  };

  const mockFetch = async (url: string) => {
    fetchedUrls.push(String(url));
    return {
      ok: true,
      status: 200,
      arrayBuffer: async () => new Uint8Array([1, 2, 3, 4]).buffer,
    };
  };

  const fn = new Function('self', 'importScripts', 'fetch', code);
  fn(selfObj, importScripts, mockFetch);

  return {
    selfObj,
    importedUrls,
    fetchedUrls,
    postedMessages,
    locateFileResults,
    internals: selfObj.__OPENPEACH_COMPOSITOR_INTERNALS__,
  };
}

function renderWithWorkerSkia(
  harness: WorkerHarness,
  ck: any,
  provider: any,
  scene: LayoutNode,
  width: number,
  height: number,
  scale = 1,
  backgroundColor = '#FFFFFF'
): Uint8Array {
  const pxW = Math.round(width * scale);
  const pxH = Math.round(height * scale);
  const surface = ck.MakeSurface(pxW, pxH);
  if (!surface) throw new Error('Failed to create CanvasKit SW surface');
  try {
    harness.internals.setFontProviderForTest(provider);
    const canvas = surface.getCanvas();
    const bg = backgroundColor === '#FFFFFF' ? ck.Color4f(1, 1, 1, 1) : ck.Color4f(0, 0, 0, 1);
    canvas.clear(bg);
    canvas.save();
    canvas.scale(scale, scale);
    harness.internals.paintNodeSkia(ck, canvas, scene, true, '0', 1 / 60);
    canvas.restore();
    surface.flush();
    const img = surface.makeImageSnapshot();
    try {
      const pixels = img.readPixels(0, 0, {
        width: pxW,
        height: pxH,
        colorType: ck.ColorType.RGBA_8888,
        alphaType: ck.AlphaType.Unpremul,
        colorSpace: ck.ColorSpace.SRGB,
      });
      if (!pixels) throw new Error('readPixels returned null');
      return new Uint8Array(pixels);
    } finally {
      img.delete();
    }
  } finally {
    surface.delete();
  }
}

describe('Todo 2: Dual Skia Renderer Parity (skia-renderer.ts vs compositor-worker.js)', () => {
  test('happy path: VectorDrawList (linear/radial gradients, dashed stroke, trimmed arc, shapes, clipPath, group) achieves <0.5% RGBA diff between headless and worker Skia', async () => {
    const ck = await getCanvasKit();
    const { fontProvider } = getSkiaFontProvider(ck);
    const harness = loadCompositorWorkerHarness();

    const vectorDrawList: VectorDrawList = {
      viewBox: { x: 0, y: 0, width: 200, height: 200 },
      ops: [
        // Rounded rect with linear gradient + dashed stroke
        {
          type: 'rect',
          x: 12,
          y: 12,
          width: 176,
          height: 80,
          rx: 14,
          ry: 14,
          paint: {
            fill: {
              kind: 'linearGradient',
              x1: 0,
              y1: 0,
              x2: 1,
              y2: 0,
              stops: [
                { offset: 0, color: '#007AFF' },
                { offset: 1, color: '#5856D6' },
              ],
            },
            stroke: '#FF3B30',
            strokeWidth: 4,
            strokeLineCap: 'round',
            strokeLineJoin: 'round',
            strokeDashArray: [10, 6],
            strokeDashOffset: 2,
          },
        },
        // Circle with radial gradient
        {
          type: 'circle',
          cx: 55,
          cy: 145,
          r: 34,
          paint: {
            fill: {
              kind: 'radialGradient',
              cx: 0.5,
              cy: 0.5,
              r: 0.5,
              stops: [
                { offset: 0, color: '#FFCC00' },
                { offset: 1, color: '#FF9500' },
              ],
            },
          },
        },
        // Trimmed SVG path arc
        {
          type: 'path',
          d: 'M 110 145 A 30 30 0 1 1 170 145 A 30 30 0 1 1 110 145 Z',
          trimStart: 0.1,
          trimEnd: 0.75,
          paint: {
            stroke: '#34C759',
            strokeWidth: 6,
            strokeLineCap: 'round',
          },
        },
        // Clipped polygon inside group with transform + opacity
        {
          type: 'group',
          opacity: 0.85,
          transform: { translateX: 6, translateY: 4 },
          children: [
            {
              type: 'clipPath',
              clipOps: [{ type: 'rect', x: 100, y: 105, width: 70, height: 70 }],
              children: [
                {
                  type: 'polygon',
                  points: [[110, 175], [140, 110], [175, 175]],
                  paint: { fill: 'rgba(175, 82, 222, 0.7)' },
                },
              ],
            },
          ],
        },
        // Ellipse, line, polyline
        {
          type: 'ellipse',
          cx: 100,
          cy: 52,
          rx: 28,
          ry: 14,
          paint: { fill: '#FFFFFF', opacity: 0.6 },
        },
        {
          type: 'line',
          x1: 20,
          y1: 192,
          x2: 180,
          y2: 192,
          paint: { stroke: '#1C1C1E', strokeWidth: 2 },
        },
        {
          type: 'polyline',
          points: [[20, 102], [60, 112], [100, 102]],
          paint: { stroke: '#00C7BE', strokeWidth: 3, strokeLineJoin: 'bevel' },
        },
      ],
    };

    const sceneInput: SceneNodeInput = {
      type: 'View',
      testID: 'vector-stage',
      style: { width: 220, height: 220, backgroundColor: '#FFFFFF', padding: 10 },
      children: [
        {
          type: 'Vector',
          testID: 'hero-vector',
          props: { vectorDrawList },
          style: { width: 200, height: 200 },
        },
      ],
    };

    const laidOut = computeLayout(sceneInput, { x: 0, y: 0, width: 220, height: 220 });

    const headless = await renderSceneWithSkia(laidOut, {
      width: 220,
      height: 220,
      scale: 1,
      backgroundColor: '#FFFFFF',
    });
    expect(headless.png.byteLength).toBeGreaterThan(200);
    expect(headless.rgba.byteLength).toBe(220 * 220 * 4);

    // Ensure non-empty rasterized content (not all white)
    let nonWhitePixels = 0;
    for (let i = 0; i < headless.rgba.byteLength; i += 4) {
      if (
        headless.rgba[i]! < 250 ||
        headless.rgba[i + 1]! < 250 ||
        headless.rgba[i + 2]! < 250
      ) {
        nonWhitePixels++;
      }
    }
    expect(nonWhitePixels).toBeGreaterThan(2000);

    const workerRgba = renderWithWorkerSkia(harness, ck, fontProvider, laidOut, 220, 220, 1, '#FFFFFF');
    const diffPixels = nativeRgbaDiffCount(headless.rgba, workerRgba, 2, null);
    const diffRatio = diffPixels / (220 * 220);
    expect(diffRatio).toBeLessThan(0.005); // < 0.5% RGBA diff
  });

  test('happy path: PresentationTransform (rotate, scaleX/Y, anchorX/Y, opacity) + Grid Layout yields identical matrices and <0.5% RGBA diff', async () => {
    const ck = await getCanvasKit();
    const { fontProvider } = getSkiaFontProvider(ck);
    const harness = loadCompositorWorkerHarness();

    // 1. Verify exact 3x3 transform matrix parity between skia-renderer.ts and compositor-worker.js
    const testRect = { x: 40, y: 60, width: 120, height: 50 };
    const testTransform = {
      translateX: 15,
      translateY: -8,
      scale: 1.1,
      scaleX: 1.5,
      scaleY: 0.75,
      rotate: Math.PI / 5,
      anchorX: 0.25,
      anchorY: 0.8,
      opacity: 0.7,
    };
    const coreMatrix = computePresentationTransformMatrix(testRect, testTransform);
    const workerMatrix = harness.internals.computePresentationTransformMatrix(testRect, testTransform);
    expect(workerMatrix).toHaveLength(9);
    for (let i = 0; i < 9; i++) {
      expect(coreMatrix[i]!).toBeCloseTo(workerMatrix[i]!, 9);
    }

    // 2. Render a Grid Layout scene containing rotated, non-uniformly scaled, anchored, and translucent nodes + legacy svgPath
    const sceneInput: SceneNodeInput = {
      type: 'View',
      testID: 'grid-transform-stage',
      style: {
        width: 240,
        height: 240,
        padding: 16,
        backgroundColor: '#FFFFFF',
        gridTemplateColumns: 'repeat(2, 1fr)',
        gridColumnGap: 12,
        gridRowGap: 12,
      },
      children: [
        {
          type: 'View',
          testID: 'rot-box',
          style: {
            height: 80,
            backgroundColor: '#007AFF',
            borderRadius: 10,
            rotate: Math.PI / 6,
            scaleX: 1.15,
            scaleY: 0.85,
            anchorX: 0.5,
            anchorY: 0.5,
          },
        },
        {
          type: 'View',
          testID: 'alpha-box',
          style: {
            height: 80,
            backgroundColor: '#FF3B30',
            borderRadius: 10,
            opacity: 0.55,
            anchorX: 0,
            anchorY: 0,
            scaleX: 0.9,
            scaleY: 1.1,
          },
        },
        {
          type: 'View',
          testID: 'legacy-svg-cell',
          svgPath: 'M 12 2 L 22 20 L 2 20 Z',
          style: {
            gridColumnSpan: 2,
            height: 70,
            backgroundColor: '#F2F2F7',
            borderRadius: 12,
            color: '#34C759',
            padding: 8,
          },
        },
      ],
    };

    const laidOut = computeLayout(sceneInput, { x: 0, y: 0, width: 240, height: 240 });
    const headless = await renderSceneWithSkia(laidOut, {
      width: 240,
      height: 240,
      scale: 1,
      backgroundColor: '#FFFFFF',
    });
    const workerRgba = renderWithWorkerSkia(harness, ck, fontProvider, laidOut, 240, 240, 1, '#FFFFFF');

    const diffPixels = nativeRgbaDiffCount(headless.rgba, workerRgba, 2, null);
    const diffRatio = diffPixels / (240 * 240);
    expect(diffRatio).toBeLessThan(0.005); // < 0.5% RGBA diff
  });

  test('happy path: compositor-worker init resolves canvaskit.js, canvaskit.wasm, wasm engine, and fonts relative to baseUrl with zero root-absolute fetches', async () => {
    const harness = loadCompositorWorkerHarness('https://host.test/previews/abc123/compositor-worker.js');
    const fakeCanvas = { width: 0, height: 0 };

    await harness.selfObj.onmessage({
      data: {
        type: 'init',
        canvas: fakeCanvas,
        width: 393,
        height: 852,
        dpr: 2,
        baseUrl: 'https://example.com/p/42/',
      },
    });

    expect(harness.importedUrls).toEqual(['https://example.com/p/42/canvaskit/canvaskit.js']);
    expect(harness.locateFileResults['canvaskit.wasm']).toBe(
      'https://example.com/p/42/canvaskit/canvaskit.wasm'
    );
    expect(harness.fetchedUrls).toContain('https://example.com/p/42/openpeach_engine.wasm');
    expect(harness.fetchedUrls).toContain('https://example.com/p/42/fonts/Inter-Variable.ttf');
    expect(harness.fetchedUrls).toContain('https://example.com/p/42/fonts/JetBrainsMono-Variable.ttf');

    // Assert zero root-absolute /canvaskit/ or /fonts/ fetches
    const allUrls = [
      ...harness.importedUrls,
      ...harness.fetchedUrls,
      ...Object.values(harness.locateFileResults),
    ];
    for (const u of allUrls) {
      expect(u.startsWith('/canvaskit/')).toBe(false);
      expect(u.startsWith('/fonts/')).toBe(false);
      expect(u.startsWith('https://example.com/p/42/')).toBe(true);
    }

    // Default baseUrl (omitted) falls back to new URL('./', self.location.href).href
    const defaultHarness = loadCompositorWorkerHarness('https://host.test/previews/abc123/compositor-worker.js');
    await defaultHarness.selfObj.onmessage({
      data: {
        type: 'init',
        canvas: { width: 0, height: 0 },
        width: 393,
        height: 852,
        dpr: 1,
      },
    });
    expect(defaultHarness.locateFileResults['canvaskit.wasm']).toBe(
      'https://host.test/previews/abc123/canvaskit/canvaskit.wasm'
    );
  });

  test('happy path: OPENPEACH_DISABLE_SYSTEM_FONTS=1 loads bundled fonts and renders crisp glyphs with zero /System/Library/Fonts dependency', async () => {
    const ck = await getCanvasKit();
    const prevDisable = process.env.OPENPEACH_DISABLE_SYSTEM_FONTS;
    const prevUse = process.env.OPENPEACH_USE_SYSTEM_FONTS;
    process.env.OPENPEACH_DISABLE_SYSTEM_FONTS = '1';
    delete process.env.OPENPEACH_USE_SYSTEM_FONTS;

    try {
      const reloaded = reloadSkiaDefaultFonts(ck, {
        env: { OPENPEACH_DISABLE_SYSTEM_FONTS: '1' },
        platform: 'darwin',
      });
      expect(reloaded.fontLoaded).toBe(true);
      expect(reloaded.defaultFonts.usedSystemFonts).toBe(false);
      expect(reloaded.defaultFonts.source).toBe('bundled');
      for (const f of reloaded.defaultFonts.fonts) {
        expect(f.filePath).not.toContain('/System/Library/Fonts');
      }

      const textScene = computeLayout(
        {
          type: 'View',
          testID: 'font-root',
          style: { width: 220, height: 80, backgroundColor: '#FFFFFF', padding: 12 },
          children: [
            {
              type: 'Text',
              testID: 'bundled-text',
              text: 'OpenPeach 1.0',
              style: { fontSize: 22, color: '#111111' },
            },
          ],
        },
        { x: 0, y: 0, width: 220, height: 80 }
      );

      const rendered = await renderSceneWithSkia(textScene, {
        width: 220,
        height: 80,
        scale: 1,
        backgroundColor: '#FFFFFF',
      });
      expect(rendered.fontLoaded).toBe(true);

      let darkGlyphPixels = 0;
      for (let i = 0; i < rendered.rgba.byteLength; i += 4) {
        if (rendered.rgba[i]! < 100 && rendered.rgba[i + 1]! < 100 && rendered.rgba[i + 2]! < 100) {
          darkGlyphPixels++;
        }
      }
      expect(darkGlyphPixels).toBeGreaterThan(80);
    } finally {
      if (prevDisable === undefined) delete process.env.OPENPEACH_DISABLE_SYSTEM_FONTS;
      else process.env.OPENPEACH_DISABLE_SYSTEM_FONTS = prevDisable;
      if (prevUse === undefined) delete process.env.OPENPEACH_USE_SYSTEM_FONTS;
      else process.env.OPENPEACH_USE_SYSTEM_FONTS = prevUse;
      reloadSkiaDefaultFonts(ck);
    }
  });

  test('failure path: malformed SVG path ("M invalid Z"), missing gradient stops, and NaN transforms skip gracefully with warning and zero CanvasKit crash', async () => {
    const ck = await getCanvasKit();
    const { fontProvider } = getSkiaFontProvider(ck);
    const harness = loadCompositorWorkerHarness();

    const warnings: string[] = [];
    const origWarn = console.warn;
    console.warn = (...args: unknown[]) => {
      warnings.push(args.map(String).join(' '));
    };

    try {
      const malformedList: VectorDrawList = {
        viewBox: { x: 0, y: 0, width: 100, height: 100 },
        ops: [
          {
            type: 'path',
            d: 'M invalid Z',
            paint: { fill: '#FF0000' },
          },
          {
            type: 'rect',
            x: 10,
            y: 10,
            width: 50,
            height: 50,
            paint: {
              fill: {
                kind: 'linearGradient',
                x1: 0,
                y1: 0,
                x2: 1,
                y2: 1,
                stops: [], // missing gradient stops
              },
            },
          },
          {
            type: 'path',
            d: 'M 10 80 L 90 80',
            trimStart: 0.9,
            trimEnd: 0.2, // inverted trim
            paint: { stroke: '#0000FF', strokeWidth: 4 },
          },
          // Valid sibling op must still render cleanly
          {
            type: 'circle',
            cx: 50,
            cy: 50,
            r: 20,
            paint: { fill: '#34C759' },
          },
        ],
      };

      const scene = computeLayout(
        {
          type: 'View',
          testID: 'malformed-stage',
          style: {
            width: 120,
            height: 120,
            backgroundColor: '#FFFFFF',
            rotate: Number.NaN,
            scaleX: Number.POSITIVE_INFINITY,
          },
          children: [
            {
              type: 'Vector',
              testID: 'malformed-vec',
              vectorDrawList: malformedList,
              style: { width: 100, height: 100 },
            },
          ],
        },
        { x: 0, y: 0, width: 120, height: 120 }
      );

      const headless = await renderSceneWithSkia(scene, {
        width: 120,
        height: 120,
        scale: 1,
        backgroundColor: '#FFFFFF',
      });
      const workerRgba = renderWithWorkerSkia(harness, ck, fontProvider, scene, 120, 120, 1, '#FFFFFF');

      // Warning logged for malformed path and empty gradient stops
      expect(warnings.some((w) => w.includes('malformed SVG path'))).toBe(true);
      expect(warnings.some((w) => w.includes('linearGradient with 0 stops'))).toBe(true);

      // Valid green circle still rendered identically in both engines
      let greenPixels = 0;
      for (let i = 0; i < headless.rgba.byteLength; i += 4) {
        if (headless.rgba[i + 1]! > 170 && headless.rgba[i]! < 100) {
          greenPixels++;
        }
      }
      expect(greenPixels).toBeGreaterThan(500);
      expect(nativeRgbaDiffCount(headless.rgba, workerRgba, 2, null)).toBe(0);
    } finally {
      console.warn = origWarn;
    }
  });
});
