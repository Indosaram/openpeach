import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';

const WORKER_PATH = path.resolve(import.meta.dir, '../public/compositor-worker.js');

interface MockCanvasEventTarget {
  width: number;
  height: number;
  listeners: Map<string, Set<(ev: any) => void>>;
  addEventListener: (type: string, fn: (ev: any) => void) => void;
  removeEventListener: (type: string, fn: (ev: any) => void) => void;
  dispatch: (type: string, event?: any) => void;
}

function createMockCanvas(width = 402, height = 874): MockCanvasEventTarget {
  const listeners = new Map<string, Set<(ev: any) => void>>();
  return {
    width,
    height,
    listeners,
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    dispatch(type, event = {}) {
      for (const fn of listeners.get(type) ?? []) {
        fn(event);
      }
    },
  };
}

function createInstrumentedCanvasKit(imageByteSize = 1024 * 1024 * 4) {
  const tracker = {
    surfaceCreated: 0,
    surfaceDeleted: 0,
    surfaceWebGLAttrs: null as Record<string, unknown> | null,
    imageCreated: 0,
    imageDeleted: 0,
    pictureCreated: 0,
    pictureDeleted: 0,
    snapshotCreated: 0,
    snapshotDeleted: 0,
    paintCreated: 0,
    paintDeleted: 0,
    recorderCreated: 0,
    recorderDeleted: 0,
    clipRects: [] as number[][],
    clearDrawRects: [] as number[][],
    drawPictureCalls: 0,
    flushCalls: 0,
    encodedPngCalls: 0,
  };

  const makeMockCanvas = () => ({
    save() {},
    restore() {},
    saveLayer() {},
    scale() {},
    translate() {},
    rotate() {},
    concat() {},
    clear() {},
    clipRect(rect: number[]) {
      tracker.clipRects.push(rect);
    },
    clipRRect() {},
    clipPath() {},
    drawRect(rect: number[], paint?: { _blendMode?: number }) {
      if (paint && paint._blendMode === 0) {
        tracker.clearDrawRects.push(rect);
      }
    },
    drawRRect() {},
    drawPath() {},
    drawCircle() {},
    drawImageRect() {},
    drawParagraph() {},
    drawPicture() {
      tracker.drawPictureCalls += 1;
    },
  });

  const makeDisposable = (onDelete: () => void, extra: Record<string, any> = {}) => {
    let deleted = false;
    return {
      ...extra,
      delete() {
        if (deleted) throw new Error('Double .delete() detected on CanvasKit handle');
        deleted = true;
        onDelete();
      },
      isDeleted() {
        return deleted;
      },
    };
  };

  class MockPaint {
    _blendMode = 3;
    _deleted = false;
    constructor() {
      tracker.paintCreated += 1;
    }
    setAntiAlias() {}
    setStyle() {}
    setColor() {}
    setAlphaf() {}
    setShader() {}
    setStrokeWidth() {}
    setStrokeCap() {}
    setStrokeJoin() {}
    setStrokeMiter() {}
    setPathEffect() {}
    setMaskFilter() {}
    setBlendMode(m: number) {
      this._blendMode = m;
    }
    delete() {
      if (this._deleted) throw new Error('Double .delete() on Paint');
      this._deleted = true;
      tracker.paintDeleted += 1;
    }
  }

  class MockPictureRecorder {
    _deleted = false;
    constructor() {
      tracker.recorderCreated += 1;
    }
    beginRecording() {
      return makeMockCanvas();
    }
    finishRecordingAsPicture() {
      tracker.pictureCreated += 1;
      return makeDisposable(
        () => {
          tracker.pictureDeleted += 1;
        },
        {
          approximateBytesUsed() {
            return 2048;
          },
        }
      );
    }
    delete() {
      if (this._deleted) throw new Error('Double .delete() on PictureRecorder');
      this._deleted = true;
      tracker.recorderDeleted += 1;
    }
  }

  const side = Math.max(1, Math.round(Math.sqrt(imageByteSize / 4)));

  const ck = {
    Paint: MockPaint,
    PictureRecorder: MockPictureRecorder,
    PaintStyle: { Fill: 0, Stroke: 1 },
    ClipOp: { Intersect: 1 },
    BlendMode: { Clear: 0, SrcOver: 3 },
    BlurStyle: { Normal: 0 },
    TileMode: { Clamp: 0 },
    StrokeCap: { Butt: 0, Round: 1, Square: 2 },
    StrokeJoin: { Miter: 0, Round: 1, Bevel: 2 },
    FillType: { Winding: 0, EvenOdd: 1 },
    FontWeight: { Thin: 100, Light: 300, Normal: 400, Medium: 500, SemiBold: 600, Bold: 700, ExtraBold: 800, Black: 900 },
    TextAlign: { Left: 0, Right: 1, Center: 2, Justify: 3 },
    Color4f: (r: number, g: number, b: number, a: number) => [r, g, b, a],
    LTRBRect: (l: number, t: number, r: number, b: number) => [l, t, r, b],
    RRectXY: (rect: number[], rx: number, ry: number) => ({ rect, rx, ry }),
    Shader: {
      MakeLinearGradient: () => makeDisposable(() => {}),
      MakeRadialGradient: () => makeDisposable(() => {}),
    },
    MaskFilter: {
      MakeBlur: () => makeDisposable(() => {}),
    },
    ColorFilter: {
      MakeMatrix: () => makeDisposable(() => {}),
    },
    ImageFilter: {
      MakeBlur: () => makeDisposable(() => {}),
      MakeColorFilter: () => makeDisposable(() => {}),
    },
    Path: {
      MakeFromSVGString: () =>
        makeDisposable(() => {}, {
          setFillType() {},
          computeTightBounds: () => [0, 0, 10, 10],
        }),
    },
    MakeImageFromEncoded() {
      tracker.imageCreated += 1;
      return makeDisposable(
        () => {
          tracker.imageDeleted += 1;
        },
        {
          width: () => side,
          height: () => side,
        }
      );
    },
    MakeWebGLCanvasSurface(_canvas: unknown, _colorSpace?: unknown, attrs?: Record<string, unknown>) {
      tracker.surfaceCreated += 1;
      tracker.surfaceWebGLAttrs = attrs ?? null;
      const surfaceCanvas = makeMockCanvas();
      return makeDisposable(
        () => {
          tracker.surfaceDeleted += 1;
        },
        {
          getCanvas: () => surfaceCanvas,
          flush: () => {
            tracker.flushCalls += 1;
          },
          makeImageSnapshot: () => {
            tracker.snapshotCreated += 1;
            return makeDisposable(
              () => {
                tracker.snapshotDeleted += 1;
              },
              {
                encodeToBytes: () => {
                  tracker.encodedPngCalls += 1;
                  return new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
                },
              }
            );
          },
        }
      );
    },
  };

  return { ck, tracker };
}

function loadWorkerSandbox() {
  const src = fs.readFileSync(WORKER_PATH, 'utf8');
  const messages: any[] = [];
  const mockSelf: Record<string, any> = {
    location: { href: 'http://localhost/compositor-worker.js' },
    postMessage(msg: any) {
      messages.push(msg);
    },
  };
  const fn = new Function('self', 'performance', 'atob', src);
  fn(mockSelf, performance, atob);
  return {
    self: mockSelf,
    internals: mockSelf.__OPENPEACH_COMPOSITOR_INTERNALS__,
    messages,
  };
}

function makeScene(children: any[], width = 402, height = 874) {
  return {
    type: 'View',
    testID: 'root',
    modelRect: { x: 0, y: 0, width, height },
    presentationRect: { x: 0, y: 0, width, height },
    style: { backgroundColor: '#FFFFFF' },
    children,
  };
}

describe('WebGL CanvasKit persistent surface, 6-invariant dirty-rect clipping, and .delete() lifecycle', () => {
  test('retains a persistent WebGL SkSurface across 120 frames with encodePng: false default and opt-in snapshot', () => {
    const { internals } = loadWorkerSandbox();
    const { ck, tracker } = createInstrumentedCanvasKit();
    const canvas = createMockCanvas(402, 874);

    internals.initForTest({ ck, targetCanvas: canvas, width: 402, height: 874, devicePixelRatio: 1 });

    for (let i = 0; i < 120; i++) {
      const scene = makeScene([
        {
          type: 'View',
          testID: 'animated-card',
          modelRect: { x: 20, y: 40, width: 80, height: 40 },
          presentationRect: { x: 20, y: 40, width: 80, height: 40 },
          presentationTransform: { translateX: i * 0.5, translateY: 0, scale: 1, scaleX: 1, scaleY: 1, rotate: 0, anchorX: 0.5, anchorY: 0.5, opacity: 1 },
          style: { backgroundColor: '#007AFF', borderRadius: 12 },
        },
        {
          type: 'View',
          testID: 'static-footer',
          modelRect: { x: 0, y: 800, width: 402, height: 74 },
          presentationRect: { x: 0, y: 800, width: 402, height: 74 },
          style: { backgroundColor: '#F2F2F7' },
        },
      ]);
      const res = internals.renderSceneForTest(scene, { frameNumber: i });
      expect(res.encodePng).toBe(false);
      expect(res.pngBytes).toBeNull();
      if (i > 0) {
        expect(res.surfaceReused).toBe(true);
        expect(res.dirtyRectClipped).toBe(true);
        expect(res.dirtyAreaRatio).toBeLessThan(0.15);
      }
    }

    const stats = internals.getSkiaLifecycleStats();
    expect(tracker.surfaceCreated).toBe(1);
    expect(tracker.surfaceWebGLAttrs?.preserveDrawingBuffer).toBeTruthy();
    expect(stats.skSurfaceAllocCount).toBe(1);
    expect(stats.surfaceReuseCount).toBe(120);
    expect(stats.pngEncodeCount).toBe(0);
    expect(tracker.encodedPngCalls).toBe(0);
    // Invariant 6: local-space SkPicture replayed across transform animations with zero extra recordings
    expect(stats.pictureCacheHits).toBeGreaterThanOrEqual(119);
    expect(tracker.drawPictureCalls).toBeGreaterThanOrEqual(120);
    expect(tracker.clipRects.length).toBeGreaterThanOrEqual(119);
    // Invariant 5: clipped surface clear before repaint
    expect(tracker.clearDrawRects.length).toBeGreaterThanOrEqual(119);

    // Opt-in PNG snapshot explicitly deletes its temporary snapshot SkImage
    const snapRes = internals.renderSceneForTest(
      makeScene([
        {
          type: 'View',
          testID: 'animated-card',
          modelRect: { x: 20, y: 40, width: 80, height: 40 },
          presentationRect: { x: 20, y: 40, width: 80, height: 40 },
          style: { backgroundColor: '#FF3B30', borderRadius: 12 },
        },
      ]),
      { frameNumber: 121, encodePng: true }
    );
    expect(snapRes.encodePng).toBe(true);
    expect(snapRes.pngBytes).toBeInstanceOf(Uint8Array);
    expect(tracker.snapshotCreated).toBe(1);
    expect(tracker.snapshotDeleted).toBe(1);
    expect(tracker.paintCreated).toBe(tracker.paintDeleted);
    expect(tracker.recorderCreated).toBe(tracker.recorderDeleted);
  });

  test('enforces all 6 dirty-rect invariants: outsets, 3*sigma glass propagation, ancestor clip/transform, delete/reorder old bounds', () => {
    const { internals } = loadWorkerSandbox();
    const { ck } = createInstrumentedCanvasKit();
    const canvas = createMockCanvas(400, 800);
    internals.initForTest({ ck, targetCanvas: canvas, width: 400, height: 800, devicePixelRatio: 1 });

    // Frame 0: initial full paint with shadow card, clipped transformed container, and glass overlay
    const buildFrame = (opts: {
      shadowBg?: string;
      includeRemovable?: boolean;
      swapOrder?: boolean;
      underGlassBg?: string;
      clippedChildBg?: string;
    }) => {
      const siblingA = {
        type: 'View',
        testID: 'sib-a',
        modelRect: { x: 10, y: 500, width: 40, height: 40 },
        presentationRect: { x: 10, y: 500, width: 40, height: 40 },
        style: { backgroundColor: '#111111' },
      };
      const siblingB = {
        type: 'View',
        testID: 'sib-b',
        modelRect: { x: 200, y: 500, width: 40, height: 40 },
        presentationRect: { x: 200, y: 500, width: 40, height: 40 },
        style: { backgroundColor: '#222222' },
      };
      return makeScene(
        [
          {
            type: 'View',
            testID: 'shadow-box',
            modelRect: { x: 100, y: 100, width: 50, height: 50 },
            presentationRect: { x: 100, y: 100, width: 50, height: 50 },
            style: {
              backgroundColor: opts.shadowBg ?? '#FFFFFF',
              shadowColor: 'rgba(0,0,0,0.3)',
              shadowRadius: 16, // sigma = 8 -> 3*sigma = 24
              shadowOffsetX: 4,
              shadowOffsetY: 6,
              borderWidth: 2,
              borderColor: '#000000',
            },
          },
          {
            type: 'View',
            testID: 'under-glass',
            modelRect: { x: 60, y: 310, width: 20, height: 20 },
            presentationRect: { x: 60, y: 310, width: 20, height: 20 },
            style: { backgroundColor: opts.underGlassBg ?? '#00FF00' },
          },
          {
            type: 'View',
            testID: 'glass-panel',
            modelRect: { x: 50, y: 300, width: 100, height: 60 },
            presentationRect: { x: 50, y: 300, width: 100, height: 60 },
            glassEffect: { blurRadius: 20 }, // sigma = 10 -> 3*sigma = 30
            style: { borderRadius: 16 },
          },
          {
            type: 'View',
            testID: 'clip-parent',
            modelRect: { x: 250, y: 100, width: 60, height: 60 },
            presentationRect: { x: 250, y: 100, width: 60, height: 60 },
            presentationTransform: { translateX: 20, translateY: 10, scale: 1, scaleX: 1, scaleY: 1, rotate: 0, anchorX: 0.5, anchorY: 0.5, opacity: 1 },
            style: { overflow: 'hidden' },
            children: [
              {
                type: 'View',
                testID: 'clipped-child',
                modelRect: { x: 240, y: 90, width: 120, height: 120 },
                presentationRect: { x: 240, y: 90, width: 120, height: 120 },
                style: { backgroundColor: opts.clippedChildBg ?? '#AABBCC' },
              },
            ],
          },
          ...(opts.includeRemovable !== false
            ? [
                {
                  type: 'View',
                  testID: 'removable',
                  modelRect: { x: 300, y: 700, width: 50, height: 40 },
                  presentationRect: { x: 300, y: 700, width: 50, height: 40 },
                  style: { backgroundColor: '#FF9500' },
                },
              ]
            : []),
          ...(opts.swapOrder ? [siblingB, siblingA] : [siblingA, siblingB]),
        ],
        400,
        800
      );
    };

    internals.renderSceneForTest(buildFrame({}), { frameNumber: 0 });

    // Invariant 1: shadow + border outset expands dirty rect well beyond (100, 100, 50, 50)
    const r1 = internals.renderSceneForTest(buildFrame({ shadowBg: '#EEEEEE' }), { frameNumber: 1 });
    expect(r1.dirtyRect.x).toBeLessThanOrEqual(100 - 20);
    expect(r1.dirtyRect.y).toBeLessThanOrEqual(100 - 18);
    expect(r1.dirtyRect.x + r1.dirtyRect.width).toBeGreaterThanOrEqual(150 + 24 + 4);
    expect(r1.dirtyRect.y + r1.dirtyRect.height).toBeGreaterThanOrEqual(150 + 24 + 6);

    // Invariant 2: mutating under-glass propagates 3*sigma (30px) around glass-panel (50, 300, 100, 60)
    const r2 = internals.renderSceneForTest(
      buildFrame({ shadowBg: '#EEEEEE', underGlassBg: '#FF00FF' }),
      { frameNumber: 2 }
    );
    expect(r2.dirtyRect.x).toBeLessThanOrEqual(50 - 30);
    expect(r2.dirtyRect.y).toBeLessThanOrEqual(300 - 30);
    expect(r2.dirtyRect.x + r2.dirtyRect.width).toBeGreaterThanOrEqual(150 + 30);
    expect(r2.dirtyRect.y + r2.dirtyRect.height).toBeGreaterThanOrEqual(360 + 30);

    // Invariant 3: ancestor transform (+20, +10) & overflow: hidden clip (270..330, 110..170)
    const r3 = internals.renderSceneForTest(
      buildFrame({ shadowBg: '#EEEEEE', underGlassBg: '#FF00FF', clippedChildBg: '#112233' }),
      { frameNumber: 3 }
    );
    expect(r3.dirtyRect).toEqual({ x: 270, y: 110, width: 60, height: 60 });

    // Invariant 4a: deleting 'removable' dirties its old world bounds (300, 700, 50, 40)
    const r4 = internals.renderSceneForTest(
      buildFrame({
        shadowBg: '#EEEEEE',
        underGlassBg: '#FF00FF',
        clippedChildBg: '#112233',
        includeRemovable: false,
      }),
      { frameNumber: 4 }
    );
    expect(r4.dirtyRect).toEqual({ x: 300, y: 700, width: 50, height: 40 });

    // Invariant 4b: z-reordering siblings dirties union of both siblings' bounds (10..240, 500..540)
    const r5 = internals.renderSceneForTest(
      buildFrame({
        shadowBg: '#EEEEEE',
        underGlassBg: '#FF00FF',
        clippedChildBg: '#112233',
        includeRemovable: false,
        swapOrder: true,
      }),
      { frameNumber: 5 }
    );
    expect(r5.dirtyRect).toEqual({ x: 10, y: 500, width: 230, height: 40 });
  });

  test('enforces <= 128 MB (134,217,728 bytes) LRU cache cap with explicit .delete() on every evicted SkImage/SkPicture', () => {
    const { internals } = loadWorkerSandbox();
    // Each decoded image is 4 MB (1024x1024 RGBA)
    const FOUR_MB = 4 * 1024 * 1024;
    const { ck, tracker } = createInstrumentedCanvasKit(FOUR_MB);
    const canvas = createMockCanvas(402, 874);

    internals.initForTest({ ck, targetCanvas: canvas, width: 402, height: 874, devicePixelRatio: 1 });
    expect(internals.SKIA_CACHE_MAX_BYTES).toBe(134_217_728);

    // Feed 40 distinct 4 MB images (= 160 MB > 128 MB cap)
    for (let i = 0; i < 40; i++) {
      const payload = btoa(`img-payload-${i}-${'A'.repeat(64)}`);
      const img = internals.getCachedSkImage(ck, `data:image/png;base64,${payload}`);
      expect(img).not.toBeNull();
      const stats = internals.getSkiaLifecycleStats();
      expect(stats.cacheBytes).toBeLessThanOrEqual(134_217_728);
    }

    const midStats = internals.getSkiaLifecycleStats();
    expect(midStats.skImageAllocCount).toBe(40);
    expect(midStats.skImageDeleteCount).toBe(8); // 40 - 32 (32 * 4MB = 128MB)
    expect(tracker.imageDeleted).toBe(8);
    expect(midStats.cacheBytes).toBe(134_217_728);
    expect(midStats.liveHandleCount).toBe(32 + 1); // 32 live images + 1 live surface

    // Full eviction & disposal brings liveHandleCount to exact 0
    internals.teardownSkiaResources({ includeFontProvider: false });
    const afterStats = internals.getSkiaLifecycleStats();
    expect(afterStats.cacheBytes).toBe(0);
    expect(afterStats.skImageDeleteCount).toBe(afterStats.skImageAllocCount);
    expect(afterStats.skPictureDeleteCount).toBe(afterStats.skPictureAllocCount);
    expect(afterStats.skSurfaceDeleteCount).toBe(afterStats.skSurfaceAllocCount);
    expect(afterStats.liveHandleCount).toBe(0);
    expect(tracker.imageDeleted).toBe(tracker.imageCreated);
    expect(tracker.pictureDeleted).toBe(tracker.pictureCreated);
    expect(tracker.surfaceDeleted).toBe(tracker.surfaceCreated);
  });

  test('webglcontextlost tears down all SkImage/SkPicture/SkSurface handles (liveHandleCount === 0) and webglcontextrestored recreates cleanly without leaks', () => {
    const { internals, messages } = loadWorkerSandbox();
    const { ck, tracker } = createInstrumentedCanvasKit(1024 * 1024);
    const canvas = createMockCanvas(402, 874);

    internals.initForTest({ ck, targetCanvas: canvas, width: 402, height: 874, devicePixelRatio: 1 });

    const imgDataA = `data:image/png;base64,${btoa('texture-alpha-001')}`;
    const imgDataB = `data:image/png;base64,${btoa('texture-beta-002')}`;

    const scene = makeScene([
      {
        type: 'Image',
        testID: 'hero-a',
        imageBase64: imgDataA,
        modelRect: { x: 16, y: 60, width: 160, height: 120 },
        presentationRect: { x: 16, y: 60, width: 160, height: 120 },
        style: { borderRadius: 12 },
      },
      {
        type: 'Image',
        testID: 'hero-b',
        imageBase64: imgDataB,
        modelRect: { x: 200, y: 60, width: 160, height: 120 },
        presentationRect: { x: 200, y: 60, width: 160, height: 120 },
        style: { borderRadius: 12 },
      },
    ]);

    for (let cycle = 0; cycle < 3; cycle++) {
      internals.renderSceneForTest(scene, { frameNumber: cycle * 10 + 1 });
      const activeStats = internals.getSkiaLifecycleStats();
      expect(activeStats.surfaceReady).toBe(true);
      expect(activeStats.imageCacheEntries).toBe(2);
      expect(activeStats.pictureCacheEntries).toBeGreaterThan(0);
      expect(activeStats.liveHandleCount).toBeGreaterThan(2);

      // Simulate browser WebGL context loss
      let prevented = false;
      canvas.dispatch('webglcontextlost', {
        preventDefault() {
          prevented = true;
        },
      });
      expect(prevented).toBe(true);

      const lostStats = internals.getSkiaLifecycleStats();
      expect(lostStats.webglContextLost).toBe(true);
      expect(lostStats.surfaceReady).toBe(false);
      expect(lostStats.cacheBytes).toBe(0);
      expect(lostStats.liveHandleCount).toBe(0);
      expect(lostStats.skImageDeleteCount).toBe(lostStats.skImageAllocCount);
      expect(lostStats.skPictureDeleteCount).toBe(lostStats.skPictureAllocCount);
      expect(lostStats.skSurfaceDeleteCount).toBe(lostStats.skSurfaceAllocCount);

      // Rendering while context is lost must not throw or leak handles
      expect(() => internals.renderSceneForTest(scene, { frameNumber: cycle * 10 + 2 })).not.toThrow();
      expect(internals.getLiveHandleCount()).toBe(0);

      // Simulate WebGL context restoration
      canvas.dispatch('webglcontextrestored', {});
      const restoredStats = internals.getSkiaLifecycleStats();
      expect(restoredStats.webglContextLost).toBe(false);
      expect(restoredStats.surfaceReady).toBe(true);
      expect(restoredStats.contextLostCount).toBe(cycle + 1);
      expect(restoredStats.contextRestoredCount).toBe(cycle + 1);
      expect(restoredStats.imageCacheEntries).toBe(2);
    }

    // Verify lifecycle messages were emitted cleanly
    expect(messages.filter((m) => m.type === 'webgl_context_lost').length).toBe(3);
    expect(messages.filter((m) => m.type === 'webgl_context_restored').length).toBe(3);

    // Final teardown leaves zero live handles
    internals.teardownSkiaResources({ includeFontProvider: false });
    expect(internals.getLiveHandleCount()).toBe(0);
    expect(tracker.surfaceCreated).toBe(tracker.surfaceDeleted);
    expect(tracker.imageCreated).toBe(tracker.imageDeleted);
    expect(tracker.pictureCreated).toBe(tracker.pictureDeleted);
    expect(tracker.paintCreated).toBe(tracker.paintDeleted);
    expect(tracker.recorderCreated).toBe(tracker.recorderDeleted);
  });

  test('answers every render, also one that throws, and never sends a screenshot after the graphics context is lost', async () => {
    const { self, internals, messages } = loadWorkerSandbox();
    const { ck } = createInstrumentedCanvasKit();
    const canvas = createMockCanvas();
    internals.initForTest({ ck, targetCanvas: canvas, width: 402, height: 874, devicePixelRatio: 1 });
    const answers = () => messages.filter((m) => m.type === 'render_done').length;

    await self.onmessage({ data: { type: 'render', scene: makeScene([]), damageRects: [], frameNumber: 1 } });
    expect(answers()).toBe(1);
    const broken = {
      get children() {
        throw new Error('broken scene');
      },
    };
    await Promise.allSettled([self.onmessage({ data: { type: 'render', scene: broken, damageRects: [], frameNumber: 2 } })]);
    expect(answers()).toBe(2);

    canvas.dispatch('webglcontextlost', { preventDefault() {} });
    await self.onmessage({ data: { type: 'capture_png', requestId: 9, frameNumber: 3 } });
    expect(messages.at(-1)).toMatchObject({ type: 'capture_png_result', requestId: 9, ok: false });
  });
});
