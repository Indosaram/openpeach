import { describe, expect, test } from 'bun:test';
import {
  DEFAULT_SPRING,
  FrameLoop,
  computeDamageRects,
  computeLayout,
  createPureTsEngine,
  findByTestId,
  getVisualRect,
  hitTest,
  nativeHash,
  nativeRgbaDiffCount,
  nativeStepSpring,
  normalizeVectorDrawList,
  parseGridTrackTemplate,
  resolveGridTrackSizes,
  type SceneNodeInput,
  type VectorDrawList,
} from '../src/index.ts';

describe('VectorDrawList IR, PaintStyle & Deterministic Validation', () => {
  test('attaches full typed VectorDrawList on SceneNodeInput and SceneNode.props while preserving legacy svgPath', () => {
    const drawList: VectorDrawList = {
      viewBox: { x: 0, y: 0, width: 100, height: 100 },
      ops: [
        {
          type: 'path',
          d: 'M 10 10 L 90 10 L 50 90 Z',
          fillRule: 'evenodd',
          trimStart: 0.1,
          trimEnd: 0.85,
          paint: {
            fill: {
              kind: 'linearGradient',
              x1: 0,
              y1: 0,
              x2: 1,
              y2: 1,
              stops: [
                { offset: 1, color: '#FF3B30' },
                { offset: 0, color: '#007AFF' },
              ],
            },
            stroke: '#111111',
            strokeWidth: 2.5,
            strokeLineCap: 'round',
            strokeLineJoin: 'bevel',
            strokeDashArray: [6, 3],
            strokeDashOffset: 1.5,
          },
        },
        {
          type: 'rect',
          x: 4,
          y: 4,
          width: 40,
          height: 20,
          rx: 6,
          ry: 6,
          paint: {
            fill: {
              kind: 'radialGradient',
              cx: 0.5,
              cy: 0.5,
              r: 0.5,
              stops: [
                { offset: 0, color: '#FFFFFF' },
                { offset: 1, color: '#34C759' },
              ],
            },
          },
        },
        { type: 'circle', cx: 50, cy: 50, r: 18, paint: { fill: { kind: 'solid', color: '#FFCC00' } } },
        { type: 'ellipse', cx: 25, cy: 75, rx: 12, ry: 6, paint: { stroke: '#5856D6', strokeWidth: 1 } },
        { type: 'line', x1: 0, y1: 0, x2: 100, y2: 100, paint: { stroke: '#000000' } },
        { type: 'polyline', points: [[0, 10], [20, 30], [40, 10]], paint: { stroke: '#FF9500' } },
        { type: 'polygon', points: [[10, 80], [30, 60], [50, 80]], fillRule: 'nonzero', paint: { fill: '#AF52DE' } },
        { type: 'text', x: 50, y: 50, text: 'OP', fontSize: 14, textAnchor: 'middle', paint: { fill: '#000000' } },
        {
          type: 'clipPath',
          clipRule: 'evenodd',
          clipOps: [{ type: 'circle', cx: 50, cy: 50, r: 30 }],
          children: [{ type: 'rect', x: 0, y: 0, width: 100, height: 100, paint: { fill: '#5AC8FA' } }],
        },
        {
          type: 'group',
          opacity: 0.75,
          transform: { translateX: 10, translateY: -5, rotate: Math.PI / 6, scaleX: 1.2, scaleY: 0.8 },
          children: [{ type: 'circle', cx: 0, cy: 0, r: 5, paint: { fill: '#FF2D55' } }],
        },
      ],
    };

    const tree: SceneNodeInput = {
      type: 'View',
      testID: 'root',
      style: { width: 300, height: 300 },
      children: [
        {
          type: 'Vector',
          testID: 'vec-direct',
          vectorDrawList: drawList,
          svgPath: 'M 0 0 L 10 10',
          style: { width: 100, height: 100 },
        },
        {
          type: 'Vector',
          testID: 'vec-props',
          props: {
            vectorDrawList: drawList,
            svgPath: 'M 0 0 H 20',
          },
          style: { width: 100, height: 100 },
        },
      ],
    };

    const laid = computeLayout(tree);
    const direct = findByTestId(laid, 'vec-direct')!;
    const viaProps = findByTestId(laid, 'vec-props')!;

    expect(direct.svgPath).toBe('M 0 0 L 10 10');
    expect(direct.vectorDrawList?.ops).toHaveLength(10);
    expect(direct.props?.vectorDrawList?.ops).toHaveLength(10);
    // Gradient stops were deterministically sorted ascending by offset
    const pathOp = direct.vectorDrawList!.ops[0]!;
    expect(pathOp.type).toBe('path');
    if (pathOp.type === 'path' && pathOp.paint?.fill && typeof pathOp.paint.fill === 'object' && pathOp.paint.fill.kind === 'linearGradient') {
      expect(pathOp.paint.fill.stops.map((s) => s.offset)).toEqual([0, 1]);
    }
    expect(viaProps.props?.svgPath).toBe('M 0 0 H 20');
    expect(viaProps.vectorDrawList?.viewBox).toEqual({ x: 0, y: 0, width: 100, height: 100 });
  });

  test('adversarial malformed_input: clamps trimStart > trimEnd, NaN, Infinity, and negative radii without throwing', () => {
    const malformed: VectorDrawList = {
      viewBox: { x: Number.NaN, y: Number.POSITIVE_INFINITY, width: -50, height: Number.NaN },
      ops: [
        {
          type: 'path',
          d: 'M 0 0 L 100 0',
          trimStart: 0.85,
          trimEnd: 0.25, // inverted: trimStart > trimEnd
          paint: {
            stroke: '#000',
            strokeWidth: -4,
            strokeDashArray: [5, Number.NaN, -3, Number.POSITIVE_INFINITY, 2],
            strokeDashOffset: Number.NaN,
            opacity: 2.5,
            fillOpacity: -1,
          },
        },
        {
          type: 'path',
          d: 'M 0 0 L 10 10',
          trimStart: Number.NaN,
          trimEnd: Number.POSITIVE_INFINITY,
        },
        { type: 'circle', cx: Number.NaN, cy: 10, r: -12 },
        { type: 'rect', x: 0, y: 0, width: -10, height: Number.NaN, rx: -2 },
        { type: 'ellipse', cx: 0, cy: 0, rx: -5, ry: Number.POSITIVE_INFINITY },
        {
          type: 'group',
          opacity: -0.5,
          transform: { rotate: Number.NaN, scaleX: Number.POSITIVE_INFINITY },
          children: [{ type: 'circle', cx: 1, cy: 2, r: Number.NaN }],
        },
      ],
    };

    const normalized = normalizeVectorDrawList(malformed)!;
    expect(normalized.viewBox).toEqual({ x: 0, y: 0, width: 0, height: 0 });

    const op0 = normalized.ops[0]!;
    expect(op0.type).toBe('path');
    if (op0.type === 'path') {
      expect(Number.isNaN(op0.trimStart!)).toBe(false);
      expect(Number.isNaN(op0.trimEnd!)).toBe(false);
      expect(op0.trimStart).toBeGreaterThanOrEqual(0);
      expect(op0.trimEnd).toBeLessThanOrEqual(1);
      expect(op0.trimStart!).toBeLessThanOrEqual(op0.trimEnd!);
      expect(op0.trimStart).toBe(0.85);
      expect(op0.trimEnd).toBe(0.85);
      expect(op0.paint?.strokeWidth).toBe(0);
      expect(op0.paint?.strokeDashArray).toEqual([5, 0, 2]);
      expect(op0.paint?.strokeDashOffset).toBe(0);
      expect(op0.paint?.opacity).toBe(1);
      expect(op0.paint?.fillOpacity).toBe(0);
    }

    const op1 = normalized.ops[1]!;
    if (op1.type === 'path') {
      expect(op1.trimStart).toBe(0);
      expect(op1.trimEnd).toBe(1);
    }

    const circle = normalized.ops[2]!;
    if (circle.type === 'circle') {
      expect(circle.cx).toBe(0);
      expect(circle.r).toBe(0);
    }

    const rect = normalized.ops[3]!;
    if (rect.type === 'rect') {
      expect(rect.width).toBe(0);
      expect(rect.height).toBe(0);
      expect(rect.rx).toBe(0);
    }

    const group = normalized.ops[5]!;
    if (group.type === 'group') {
      expect(group.opacity).toBe(0);
      expect(group.transform?.rotate).toBe(0);
      expect(group.transform?.scaleX).toBe(1);
      const child = group.children[0]!;
      if (child.type === 'circle') {
        expect(child.r).toBe(0);
      }
    }
  });

  test('detects VectorDrawList mutations in computeDamageRects and FrameLoop sceneHash', () => {
    let trimEnd = 0.5;
    const loop = new FrameLoop({
      renderRoot: () => ({
        type: 'View',
        testID: 'root',
        style: { width: 200, height: 200 },
        children: [
          {
            type: 'Vector',
            testID: 'progress-ring',
            vectorDrawList: {
              ops: [{ type: 'path', d: 'M 0 0 L 100 0', trimStart: 0, trimEnd }],
            },
            style: { width: 100, height: 100 },
          },
        ],
      }),
    });

    const hash1 = loop.computeSceneHash();
    trimEnd = 0.9;
    const frame2 = loop.step(1000 / 60);
    const hash2 = frame2.sceneHash;

    expect(hash1).not.toBe(hash2);
    expect(
      frame2.damageRects.some((d) => d.nodeKey === 'id:progress-ring' && d.reason === 'style')
    ).toBe(true);
  });
});

describe('PresentationTransform (rotate/scaleX/scaleY/anchor) & FrameLoop', () => {
  test('computes visual AABB and hitTest accurately for scaleX, scaleY, rotate, and anchorX/anchorY', () => {
    const tree: SceneNodeInput = {
      type: 'View',
      testID: 'stage',
      style: { width: 400, height: 400 },
      children: [
        {
          type: 'Button',
          testID: 'rotated-btn',
          style: {
            position: 'absolute',
            left: 100,
            top: 100,
            width: 100,
            height: 40,
            rotate: Math.PI / 2, // 90 deg around center (150, 120) -> 40x100 box at (130..170, 70..170)
          },
        },
        {
          type: 'Button',
          testID: 'anchored-scale-btn',
          style: {
            position: 'absolute',
            left: 20,
            top: 250,
            width: 50,
            height: 20,
            anchorX: 0,
            anchorY: 0,
            scaleX: 2,
            scaleY: 3, // anchored at top-left (20, 250) -> 100x60 box at (20..120, 250..310)
          },
        },
      ],
    };

    const laid = computeLayout(tree, { x: 0, y: 0, width: 400, height: 400 });
    const rotated = findByTestId(laid, 'rotated-btn')!;
    const scaled = findByTestId(laid, 'anchored-scale-btn')!;

    expect(rotated.presentationTransform.anchorX).toBe(0.5);
    expect(rotated.presentationTransform.anchorY).toBe(0.5);
    expect(rotated.presentationTransform.rotate).toBeCloseTo(Math.PI / 2, 6);

    const rotRect = getVisualRect(rotated);
    expect(rotRect.x).toBeCloseTo(130, 1);
    expect(rotRect.y).toBeCloseTo(70, 1);
    expect(rotRect.width).toBeCloseTo(40, 1);
    expect(rotRect.height).toBeCloseTo(100, 1);

    // Hit inside rotated vertical bar (150, 80) -> hits!
    expect(hitTest(laid, 150, 80)?.testID).toBe('rotated-btn');
    // Stale unrotated left edge (105, 120) -> misses!
    expect(hitTest(laid, 105, 120)).toBeNull();

    const scaledRect = getVisualRect(scaled);
    expect(scaledRect).toEqual({ x: 20, y: 250, width: 100, height: 60 });
    expect(hitTest(laid, 110, 300)?.testID).toBe('anchored-scale-btn');
    expect(hitTest(laid, 10, 260)).toBeNull();
  });

  test('FrameLoop deterministically interpolates rotate/scaleX/scaleY via spring and timing + retargeting', () => {
    let targetRotate = 0;
    let targetScaleX = 1;
    let targetOpacity = 1;

    const loop = new FrameLoop({
      renderRoot: () => ({
        type: 'View',
        testID: 'root',
        style: { width: 300, height: 300 },
        children: [
          {
            type: 'View',
            testID: 'spring-box',
            spring: { stiffness: 200, damping: 20 },
            style: { width: 60, height: 60, rotate: targetRotate, scaleX: targetScaleX },
          },
          {
            type: 'View',
            testID: 'timing-box',
            timing: { durationMs: 200, easing: 'linear' },
            style: { width: 60, height: 60, opacity: targetOpacity, scaleY: targetScaleX },
          },
        ],
      }),
    });

    targetRotate = Math.PI;
    targetScaleX = 2;
    targetOpacity = 0.2;

    // Advance 100ms (halfway for linear 200ms timing)
    const f1 = loop.step(50);
    const f2 = loop.step(50);

    const springMid = findByTestId(f2.scene, 'spring-box')!;
    expect(springMid.presentationTransform.rotate).toBeGreaterThan(0.1);
    expect(springMid.presentationTransform.rotate).toBeLessThan(Math.PI);
    expect(springMid.presentationTransform.scaleX).toBeGreaterThan(1.05);

    const timingMid = findByTestId(f2.scene, 'timing-box')!;
    expect(timingMid.presentationTransform.opacity).toBeCloseTo(0.6, 2);
    expect(timingMid.presentationTransform.scaleY).toBeCloseTo(1.5, 2);
    expect(
      f1.damageRects.some((d) => d.nodeKey === 'id:timing-box' && d.reason === 'transform')
    ).toBe(true);

    // Adversarial stale_state check: retarget mid-flight back to 1.0 and ensure smooth continuation
    targetOpacity = 1.0;
    const f3 = loop.step(100); // halfway from 0.6 -> 1.0 => 0.8
    const timingRetargeted = findByTestId(f3.scene, 'timing-box')!;
    expect(timingRetargeted.presentationTransform.opacity).toBeCloseTo(0.8, 2);

    // Step to completion
    let finalFrame = f3;
    for (let i = 0; i < 120; i++) {
      finalFrame = loop.step(1000 / 60);
    }
    const springFinal = findByTestId(finalFrame.scene, 'spring-box')!;
    const timingFinal = findByTestId(finalFrame.scene, 'timing-box')!;
    expect(springFinal.presentationTransform.rotate).toBeCloseTo(Math.PI, 2);
    expect(springFinal.presentationTransform.scaleX).toBeCloseTo(2, 2);
    expect(timingFinal.presentationTransform.opacity).toBe(1);
    expect(timingFinal.presentationTransform.scaleY).toBe(2);
  });

  test('FrameLoop.subscribeFrameTick invokes callbacks before renderRoot and supports idempotent unsubscribe', () => {
    let angle = 0;
    const ticks: Array<{ dtMs: number; nowMs: number }> = [];

    const loop = new FrameLoop({
      renderRoot: () => ({
        type: 'View',
        testID: 'root',
        style: { width: 200, height: 200 },
        children: [
          {
            type: 'View',
            testID: 'spinner',
            style: { width: 40, height: 40, rotate: angle },
          },
        ],
      }),
    });

    const unsubA = loop.subscribeFrameTick((dtMs, nowMs) => {
      ticks.push({ dtMs, nowMs });
      angle += dtMs * 0.01;
    });

    let siblingCalls = 0;
    const unsubSelf = loop.subscribeFrameTick(() => {
      unsubSelf();
    });
    const unsubSibling = loop.subscribeFrameTick(() => {
      siblingCalls += 1;
    });

    const snap1 = loop.step(16);
    expect(ticks).toEqual([{ dtMs: 16, nowMs: 16 }]);
    expect(findByTestId(snap1.scene, 'spinner')!.presentationTransform.rotate).toBeCloseTo(0.16, 4);
    expect(siblingCalls).toBe(1);

    // Unsubscribe A idempotently
    unsubA();
    unsubA();
    const snap2 = loop.step(16);
    expect(ticks).toHaveLength(1);
    expect(findByTestId(snap2.scene, 'spinner')!.presentationTransform.rotate).toBeCloseTo(0.16, 4);
    expect(siblingCalls).toBe(2);

    unsubSibling();
    loop.step(16);
    expect(siblingCalls).toBe(2);
  });
});

describe('CSS/SwiftUI Grid Layout & Deterministic Track Resolution', () => {
  test('resolves gridTemplateColumns, gridTemplateRows, gaps, column/row spans, and gridAlignItems', () => {
    const gridTree: SceneNodeInput = {
      type: 'View',
      testID: 'grid-root',
      style: {
        width: 320,
        padding: 10, // innerWidth = 300
        gridTemplateColumns: 'repeat(3, 1fr)', // 3 cols with 15px gap -> (300 - 30) / 3 = 90px each
        gridTemplateRows: '60px 80px',
        gridColumnGap: 15,
        gridRowGap: 10,
        gridAlignItems: 'center',
      },
      children: [
        // Row 0, Col 0..1 (colSpan 2 -> width = 90 + 15 + 90 = 195)
        { type: 'View', testID: 'cell-span-col', style: { gridColumnSpan: 2, height: 40 } },
        // Row 0..1, Col 2 (rowSpan 2 -> cell height = 60 + 10 + 80 = 150)
        { type: 'View', testID: 'cell-span-row', style: { gridRowSpan: 2, height: 150 } },
        // Row 1, Col 0
        { type: 'View', testID: 'cell-r1-c0', style: { height: 40 } },
        // Row 1, Col 1
        { type: 'View', testID: 'cell-r1-c1', style: { height: 40 } },
      ],
    };

    const laid = computeLayout(gridTree, { x: 0, y: 0, width: 320, height: 600 });
    expect(laid.modelRect.width).toBe(320);
    // Container height: 60 + 10 + 80 + padTop(10) + padBottom(10) = 170
    expect(laid.modelRect.height).toBe(170);

    const spanCol = findByTestId(laid, 'cell-span-col')!;
    expect(spanCol.modelRect.x).toBe(10);
    expect(spanCol.modelRect.width).toBe(195);
    expect(spanCol.modelRect.height).toBe(40);
    // Centered vertically in 60px row starting at y=10 -> y = 10 + (60 - 40)/2 = 20
    expect(spanCol.modelRect.y).toBe(20);

    const spanRow = findByTestId(laid, 'cell-span-row')!;
    expect(spanRow.modelRect.x).toBe(10 + 90 + 15 + 90 + 15); // 220
    expect(spanRow.modelRect.y).toBe(10);
    expect(spanRow.modelRect.width).toBe(90);
    expect(spanRow.modelRect.height).toBe(150);

    const r1c0 = findByTestId(laid, 'cell-r1-c0')!;
    expect(r1c0.modelRect.x).toBe(10);
    // Row 1 starts at y = 10 + 60 + 10 = 80; centered 40px child in 80px row -> y = 100
    expect(r1c0.modelRect.y).toBe(100);
    expect(r1c0.modelRect.width).toBe(90);

    const r1c1 = findByTestId(laid, 'cell-r1-c1')!;
    expect(r1c1.modelRect.x).toBe(115);
    expect(r1c1.modelRect.y).toBe(100);
    expect(r1c1.modelRect.width).toBe(90);
  });

  test('supports mixed fixed/percent/fr/minmax/auto-fill track specs and preserves existing flex layout', () => {
    const mixed = parseGridTrackTemplate('80px 25% 1fr 2fr', 400, 0);
    expect(resolveGridTrackSizes(mixed, 400, 0)).toEqual([80, 100, 73.33, 146.67]);

    const autoFill = parseGridTrackTemplate('repeat(auto-fill, minmax(100px, 1fr))', 340, 10);
    // floor((340 + 10) / (100 + 10)) = 3 columns
    expect(autoFill).toHaveLength(3);
    expect(resolveGridTrackSizes(autoFill, 340, 10)).toEqual([106.67, 106.67, 106.67]);

    // Verify existing flex layout is untouched
    const flexTree: SceneNodeInput = {
      type: 'View',
      testID: 'flex-row',
      style: { width: 300, height: 100, flexDirection: 'row', gap: 10 },
      children: [
        { type: 'View', testID: 'flex-a', style: { flex: 1, height: 50 } },
        { type: 'View', testID: 'flex-b', style: { flex: 2, height: 50 } },
      ],
    };
    const flexLaid = computeLayout(flexTree);
    expect(findByTestId(flexLaid, 'flex-a')!.modelRect.width).toBeCloseTo(96.67, 1);
    expect(findByTestId(flexLaid, 'flex-b')!.modelRect.width).toBeCloseTo(193.33, 1);
  });

  test('adversarial malformed_input: unknown gridTemplateColumns and invalid spans fall back deterministically with zero NaN', () => {
    const badSpecs: Array<unknown> = [
      'completely-invalid-spec',
      '',
      'repeat(-3, 1fr)',
      'repeat(0, 1fr)',
      'repeat(3, 1fr', // unclosed paren
      'NaNpx Infinityfr',
      Number.NaN,
      -5,
      [],
    ];

    for (const spec of badSpecs) {
      const tracks = parseGridTrackTemplate(spec as string, 300, 10);
      expect(tracks).toEqual([{ kind: 'fr', value: 1 }]);
      const sizes = resolveGridTrackSizes(tracks, 300, 10);
      expect(sizes).toEqual([300]);
    }

    const laid = computeLayout({
      type: 'View',
      testID: 'bad-grid',
      style: {
        width: 300,
        gridTemplateColumns: 'bogus-track-spec ???',
        gridColumnGap: Number.NaN,
        gridRowGap: -10,
      },
      children: [
        { type: 'View', testID: 'c1', style: { gridColumnSpan: 99, gridRowSpan: -2, height: 40 } },
        { type: 'View', testID: 'c2', style: { gridColumnSpan: Number.NaN, height: 30 } },
      ],
    });

    const assertNoNaN = (r: { x: number; y: number; width: number; height: number }) => {
      expect(Number.isFinite(r.x)).toBe(true);
      expect(Number.isFinite(r.y)).toBe(true);
      expect(Number.isFinite(r.width)).toBe(true);
      expect(Number.isFinite(r.height)).toBe(true);
    };

    assertNoNaN(laid.modelRect);
    expect(laid.modelRect.height).toBe(70);
    const c1 = findByTestId(laid, 'c1')!;
    const c2 = findByTestId(laid, 'c2')!;
    assertNoNaN(c1.modelRect);
    assertNoNaN(c2.modelRect);
    expect(c1.modelRect).toEqual({ x: 0, y: 0, width: 300, height: 40 });
    expect(c2.modelRect).toEqual({ x: 0, y: 40, width: 300, height: 30 });
  });
});

describe('Browser-Safe FFI Seam & createPureTsEngine()', () => {
  test('createPureTsEngine() matches native C++20 spring, FNV-1a hash, and RGBA diff bit-for-bit', () => {
    const engine = createPureTsEngine();
    expect(engine.isNative).toBe(false);
    expect(engine.libraryPath).toBeNull();
    expect(engine.engineVersion()).toBe('openpeach-engine/fallback-ts');

    // Spring parity
    let pureState = { value: 0, velocity: 0, settled: false };
    let nativeState = { value: 0, velocity: 0, settled: false };
    for (let i = 0; i < 60; i++) {
      pureState = engine.stepSpring(pureState, 100, 1 / 60, DEFAULT_SPRING);
      nativeState = nativeStepSpring(nativeState, 100, 1 / 60, DEFAULT_SPRING);
      expect(pureState.value).toBeCloseTo(nativeState.value, 9);
      expect(pureState.velocity).toBeCloseTo(nativeState.velocity, 9);
      expect(pureState.settled).toBe(nativeState.settled);
    }

    // Hash parity
    for (const sample of ['', 'a', 'foobar', 'openpeach-vector-ir']) {
      expect(engine.hash(sample)).toBe(nativeHash(sample));
    }

    // RGBA diff parity
    const a = new Uint8Array([10, 20, 30, 255, 100, 100, 100, 255]);
    const b = new Uint8Array([10, 20, 30, 255, 100, 150, 100, 255]);
    const hPure = new Uint8Array(8);
    const hNative = new Uint8Array(8);
    expect(engine.rgbaDiffCount(a, b, 5, hPure)).toBe(nativeRgbaDiffCount(a, b, 5, hNative));
    expect(Array.from(hPure)).toEqual(Array.from(hNative));
  });

  test('ffi.ts contains zero top-level static bun:ffi or node:fs imports', async () => {
    const src = await Bun.file(new URL('../src/ffi.ts', import.meta.url)).text();
    expect(src).not.toMatch(/^\s*import\s+.*['"]bun:ffi['"]/m);
    expect(src).not.toMatch(/^\s*import\s+.*['"]node:fs['"]/m);
    expect(src).not.toMatch(/^\s*import\s+.*['"]node:path['"]/m);
  });
});
