import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';

const WORKER_PATH = path.resolve(import.meta.dir, '../public/compositor-worker.js');
const WORKER_SRC = fs.readFileSync(WORKER_PATH, 'utf8');

type Rect = { x: number; y: number; width: number; height: number };

function createWorkerInternals() {
  let now = 1000;
  const mockSelf: Record<string, any> = {
    location: { href: 'http://localhost/compositor-worker.js' },
    postMessage() {},
  };
  new Function('self', 'performance', WORKER_SRC)(mockSelf, { now: () => (now += 16) });
  return mockSelf.__OPENPEACH_COMPOSITOR_INTERNALS__;
}

function mulMatrix2D(p: number[], c: number[]): number[] {
  return [
    p[0]! * c[0]! + p[1]! * c[3]!,
    p[0]! * c[1]! + p[1]! * c[4]!,
    p[0]! * c[2]! + p[1]! * c[5]! + p[2]!,
    p[3]! * c[0]! + p[4]! * c[3]!,
    p[3]! * c[1]! + p[4]! * c[4]!,
    p[3]! * c[2]! + p[4]! * c[5]! + p[5]!,
  ];
}

function transformRect2D(m: number[], rect: Rect): Rect {
  if (!rect || rect.width <= 0 || rect.height <= 0) {
    return { x: 0, y: 0, width: 0, height: 0 };
  }
  const x0 = rect.x;
  const y0 = rect.y;
  const x1 = rect.x + rect.width;
  const y1 = rect.y + rect.height;
  const px0 = m[0]! * x0 + m[1]! * y0 + m[2]!;
  const py0 = m[3]! * x0 + m[4]! * y0 + m[5]!;
  const px1 = m[0]! * x1 + m[1]! * y0 + m[2]!;
  const py1 = m[3]! * x1 + m[4]! * y0 + m[5]!;
  const px2 = m[0]! * x0 + m[1]! * y1 + m[2]!;
  const py2 = m[3]! * x0 + m[4]! * y1 + m[5]!;
  const px3 = m[0]! * x1 + m[1]! * y1 + m[2]!;
  const py3 = m[3]! * x1 + m[4]! * y1 + m[5]!;
  const minX = Math.min(px0, px1, px2, px3);
  const minY = Math.min(py0, py1, py2, py3);
  const maxX = Math.max(px0, px1, px2, px3);
  const maxY = Math.max(py0, py1, py2, py3);
  return { x: minX, y: minY, width: Math.max(0, maxX - minX), height: Math.max(0, maxY - minY) };
}

function intersectRects(a: Rect | null, b: Rect | null): Rect | null {
  if (!a || !b || a.width <= 0 || a.height <= 0 || b.width <= 0 || b.height <= 0) return null;
  const x0 = Math.max(a.x, b.x);
  const y0 = Math.max(a.y, b.y);
  const x1 = Math.min(a.x + a.width, b.x + b.width);
  const y1 = Math.min(a.y + a.height, b.y + b.height);
  if (x1 <= x0 || y1 <= y0) return null;
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

/**
 * Unculled reference collector: walks EVERY node unconditionally, hashes every node,
 * and inserts every node into the record map for ground-truth dirtyUnion parity.
 */
function collectUnculledRecords(internals: any, rootNode: any, viewportRect: Rect) {
  const records = new Map<string, any>();
  const glassLayers: any[] = [];

  function walk(node: any, isRoot: boolean, parentKey: string | null, pathStr: string, ancestorMatrix: number[], ancestorClip: Rect | null) {
    if (!node || (node.style && node.style.hidden === true)) return;
    const r = node.presentationRect || node.modelRect;
    if (!r) return;

    const nodeKey = node.testID ? `id:${node.testID}` : `path:${pathStr}`;
    const tr = node.presentationTransform || {};
    const opacity = tr.opacity ?? 1;
    const localM9 = internals.computePresentationTransformMatrix(r, tr);
    const localM6 = [localM9[0], localM9[1], localM9[2], localM9[3], localM9[4], localM9[5]];
    const worldMatrix = mulMatrix2D(ancestorMatrix, localM6);
    const localVisual = internals.computeLocalVisualBounds(node, r);
    const rawWorldBounds = transformRect2D(worldMatrix, localVisual);
    // Starting from non-null viewportRect, a null ancestorClip represents an empty clip intersection.
    const clippedWorldBounds = ancestorClip ? intersectRects(rawWorldBounds, ancestorClip) : null;
    const mask = node.style && node.style.mask;
    const localContentHash =
      internals.computeLocalContentKey(node, r, isRoot, '') + (mask ? JSON.stringify(mask) : '');

    const rec = {
      key: nodeKey,
      parentKey,
      worldBounds: clippedWorldBounds,
      localContentHash,
      worldMatrix,
      opacity,
      glassSigma: 0,
    };
    records.set(nodeKey, rec);

    const st = node.style || {};
    const ownClips = st.overflow === 'hidden' || st.overflow === 'scroll' || Boolean(st.masksToBounds);
    const childAncestorMatrix = mulMatrix2D(worldMatrix, [1, 0, -r.x, 0, 1, -r.y]);
    let childClip = ancestorClip;
    if (ownClips) {
      const ownClipWorld = transformRect2D(worldMatrix, { x: 0, y: 0, width: r.width, height: r.height });
      childClip = childClip ? intersectRects(childClip, ownClipWorld) : null;
    }

    const children = node.children || [];
    for (let i = 0; i < children.length; i++) {
      walk(children[i], false, nodeKey, `${pathStr}.${i}`, childAncestorMatrix, childClip);
    }
  }

  walk(rootNode, true, null, '0', [1, 0, 0, 0, 1, 0], viewportRect);
  return { records, glassLayers };
}

function createParityRunner(viewport: Rect) {
  const cleanInternals = createWorkerInternals();
  let prevRoot: any = null;
  let prevRefRecords: Map<string, any> | null = null;

  // Clear the worker's initial `forceFullRepaint = true` flag via one minimal Skia frame
  // so subsequent direct `computeDirtyUnionForFrame` calls compute real incremental dirty unions.
  const noopCanvas = {
    save() {},
    restore() {},
    scale() {},
    translate() {},
    concat() {},
    clear() {},
    clipRect() {},
    drawRect() {},
    drawRRect() {},
    drawPicture() {},
  };
  const mockCk = {
    Paint: class {
      setAntiAlias() {}
      setStyle() {}
      setColor() {}
      setBlendMode() {}
      delete() {}
    },
    PaintStyle: { Fill: 0, Stroke: 1 },
    ClipOp: { Intersect: 1 },
    BlendMode: { Clear: 0, SrcOver: 3 },
    Color4f: (r: number, g: number, b: number, a: number) => [r, g, b, a],
    LTRBRect: (l: number, t: number, r: number, b: number) => [l, t, r, b],
    MakeWebGLCanvasSurface: () => ({
      getCanvas: () => noopCanvas,
      flush() {},
      delete() {},
    }),
  };
  cleanInternals.initForTest({
    ck: mockCk,
    targetCanvas: {
      width: viewport.width,
      height: viewport.height,
      addEventListener() {},
      removeEventListener() {},
    },
    width: viewport.width,
    height: viewport.height,
    devicePixelRatio: 1,
  });
  cleanInternals.renderSceneForTest({
    type: 'View',
    testID: '__bootstrap__',
    modelRect: { x: 0, y: 0, width: viewport.width, height: viewport.height },
    style: { backgroundColor: '#ffffff' },
    children: [],
  });

  return {
    internals: cleanInternals,
    step(scene: any) {
      const culled = cleanInternals.collectSceneLayerRecords(scene, viewport, 16, prevRoot);
      const culledDirty = cleanInternals.computeDirtyUnionForFrame(
        culled.previous,
        culled.current,
        culled.glassLayers,
        [],
        viewport
      );
      prevRoot = culled.root;

      const ref = collectUnculledRecords(cleanInternals, scene, viewport);
      const refDirty = cleanInternals.computeDirtyUnionForFrame(
        prevRefRecords,
        ref.records,
        ref.glassLayers,
        [],
        viewport
      );
      prevRefRecords = ref.records;

      expect(culledDirty).toEqual(refDirty);
      return { culled, culledDirty, ref, refDirty };
    },
  };
}

function makeLargeListScene(rowCount: number, options: { clipRows?: boolean; translateX?: number; scale?: number; reuseRows?: any[]; editRow?: { index: number; text: string } } = {}) {
  const { clipRows = false, translateX = 0, scale = 1, reuseRows, editRow } = options;
  let rows = reuseRows;
  if (!rows) {
    rows = [];
    for (let i = 0; i < rowCount; i++) {
      const y = i * 64;
      rows.push({
        type: 'View',
        testID: `row-${i}`,
        modelRect: { x: 0, y, width: 402, height: 60 },
        style: {
          backgroundColor: i % 2 === 0 ? '#ffffff' : '#f8fafc',
          borderRadius: 10,
          overflow: clipRows ? 'hidden' : undefined,
        },
        children: [
          {
            type: 'View',
            testID: `avatar-${i}`,
            modelRect: { x: 12, y: y + 12, width: 36, height: 36 },
            style: { backgroundColor: '#3b82f6', borderRadius: 18 },
            children: [],
          },
          {
            type: 'Text',
            testID: `title-${i}`,
            modelRect: { x: 60, y: y + 10, width: 220, height: 20 },
            text: `Item ${i}`,
            style: { fontSize: 15, color: '#0f172a' },
            children: [],
          },
          {
            type: 'Text',
            testID: `sub-${i}`,
            modelRect: { x: 60, y: y + 32, width: 260, height: 18 },
            text: `Subtitle ${i}`,
            style: { fontSize: 12, color: '#64748b' },
            children: [],
          },
        ],
      });
    }
  } else if (editRow) {
    rows = rows.slice();
    const orig = rows[editRow.index];
    const kids = orig.children.slice();
    kids[1] = { ...kids[1], text: editRow.text };
    rows[editRow.index] = { ...orig, children: kids };
  }

  const transform: Record<string, number> = {};
  if (translateX !== 0) transform.translateX = translateX;
  if (scale !== 1) transform.scale = scale;

  return {
    root: {
      type: 'View',
      testID: 'root',
      modelRect: { x: 0, y: 0, width: 402, height: 874 },
      style: { backgroundColor: '#ffffff' },
      children: [
        {
          type: 'View',
          testID: 'sheet',
          modelRect: { x: 0, y: 0, width: 402, height: rowCount * 64 },
          presentationTransform: Object.keys(transform).length > 0 ? transform : undefined,
          style: {},
          children: rows,
        },
      ],
    },
    rows,
  };
}

describe('compositor-worker off-screen layer culling & deferred content hashing', () => {
  const viewport: Rect = { x: 0, y: 0, width: 402, height: 874 };

  test('dirtyUnion parity across cold frame, ancestor translateX/scale sliding items out and back in, and exiting old worldBounds erasure', () => {
    const runner = createParityRunner(viewport);

    // Build a horizontal strip of items: some visible, some off-screen left/right
    const makeStrip = (tx: number, scale = 1) => ({
      type: 'View',
      testID: 'root',
      modelRect: { x: 0, y: 0, width: 402, height: 874 },
      style: { backgroundColor: '#ffffff' },
      children: [
        {
          type: 'View',
          testID: 'carousel',
          modelRect: { x: 0, y: 100, width: 402, height: 120 },
          presentationTransform: { translateX: tx, scale },
          style: {},
          children: [
            {
              type: 'View',
              testID: 'card-left',
              modelRect: { x: -200, y: 110, width: 100, height: 80 },
              style: { backgroundColor: '#ef4444' },
              children: [],
            },
            {
              type: 'View',
              testID: 'card-mid',
              modelRect: { x: 150, y: 110, width: 100, height: 80 },
              style: { backgroundColor: '#3b82f6' },
              children: [],
            },
            {
              type: 'View',
              testID: 'card-right',
              modelRect: { x: 500, y: 110, width: 100, height: 80 },
              style: { backgroundColor: '#10b981' },
              children: [],
            },
          ],
        },
      ],
    });

    // Frame 0: cold first frame — only root, carousel, card-mid are visible
    const f0 = runner.step(makeStrip(0));
    expect(f0.culledDirty.isFullRepaint).toBe(true);
    expect(f0.culled.current.has('id:card-mid')).toBe(true);
    expect(f0.culled.current.has('id:card-left')).toBe(false);
    expect(f0.culled.current.has('id:card-right')).toBe(false);

    // Frame 1: slide far right (+400) so card-mid exits viewport completely and card-left enters!
    // Invariant 4: card-mid's OLD worldBounds [150, 110, 100, 80] MUST still be dirtied!
    const f1 = runner.step(makeStrip(400));
    expect(f1.culledDirty.isEmpty).toBe(false);
    expect(f1.culledDirty.dirtyUnion.x).toBeLessThanOrEqual(150);
    expect(f1.culledDirty.dirtyUnion.x + f1.culledDirty.dirtyUnion.width).toBeGreaterThanOrEqual(250);
    expect(f1.culled.current.has('id:card-mid')).toBe(false);
    expect(f1.culled.current.has('id:card-left')).toBe(true);

    // Frame 2: slide far left (-400) so card-left exits and card-right enters!
    const f2 = runner.step(makeStrip(-400));
    expect(f2.culledDirty.isEmpty).toBe(false);
    expect(f2.culled.current.has('id:card-left')).toBe(false);
    expect(f2.culled.current.has('id:card-right')).toBe(true);
    expect(typeof f2.culled.current.get('id:card-right').localContentHash).toBe('string');

    // Frame 3: ancestor scale down & back up
    runner.step(makeStrip(0, 0.5));
    runner.step(makeStrip(0, 2.5));
    // Frame 5: slide completely offscreen (+1200) so all cards exit
    const f5 = runner.step(makeStrip(1200, 1));
    expect(f5.culledDirty.isEmpty).toBe(false);
    expect(f5.culled.current.has('id:card-mid')).toBe(false);

    // Frame 6: move while staying completely offscreen (+1250) -> empty dirtyUnion!
    const f6 = runner.step(makeStrip(1250, 1));
    expect(f6.culledDirty.isEmpty).toBe(true);

    // Frame 7: slide back into viewport (0)
    const f7 = runner.step(makeStrip(0, 1));
    expect(f7.culledDirty.isEmpty).toBe(false);
    expect(f7.culled.current.has('id:card-mid')).toBe(true);
  });

  test('nested masksToBounds: true clipping containers prune offscreen subtrees, dirty old bounds on exit, and restore cleanly on re-entry', () => {
    const runner = createParityRunner(viewport);

    const makeNestedClip = (outerTx: number, innerText = 'Nested Leaf') => ({
      type: 'View',
      testID: 'root',
      modelRect: { x: 0, y: 0, width: 402, height: 874 },
      style: { backgroundColor: '#ffffff' },
      children: [
        {
          type: 'View',
          testID: 'outer-clip',
          modelRect: { x: 40, y: 100, width: 200, height: 200 },
          presentationTransform: { translateX: outerTx },
          style: { masksToBounds: true, backgroundColor: '#f1f5f9' },
          children: [
            {
              type: 'View',
              testID: 'inner-clip',
              modelRect: { x: 60, y: 120, width: 140, height: 120 },
              style: { masksToBounds: true, backgroundColor: '#e2e8f0' },
              children: [
                {
                  type: 'Text',
                  testID: 'deep-leaf',
                  modelRect: { x: 70, y: 140, width: 100, height: 30 },
                  text: innerText,
                  style: { fontSize: 14, color: '#0f172a' },
                  children: [],
                },
              ],
            },
          ],
        },
      ],
    });

    // Frame 0: visible on-screen
    const f0 = runner.step(makeNestedClip(0));
    expect(f0.culled.current.has('id:outer-clip')).toBe(true);
    expect(f0.culled.current.has('id:inner-clip')).toBe(true);
    expect(f0.culled.current.has('id:deep-leaf')).toBe(true);

    // Frame 1: outer-clip slides completely off-screen (x = 540..740 > 402)
    // Must prune inner-clip & deep-leaf, AND still dirty old [40..240, 100..300] bounds!
    const f1 = runner.step(makeNestedClip(500));
    expect(f1.culled.current.has('id:outer-clip')).toBe(false);
    expect(f1.culled.current.has('id:inner-clip')).toBe(false);
    expect(f1.culled.current.has('id:deep-leaf')).toBe(false);
    expect(f1.culled.root.kids[0].kids.length).toBe(0); // pruned!
    expect(f1.culledDirty.isEmpty).toBe(false);
    expect(f1.culledDirty.dirtyUnion).toEqual({ x: 40, y: 100, width: 200, height: 200 });

    // Frame 2: edit deep-leaf while outer-clip is still off-screen -> empty dirtyUnion!
    const f2 = runner.step(makeNestedClip(520, 'Edited Offscreen'));
    expect(f2.culledDirty.isEmpty).toBe(true);
    expect(f2.culled.root.kids[0].kids.length).toBe(0);

    // Frame 3: outer-clip slides back on-screen -> deep-leaf re-enters with valid hash & dirtyUnion!
    const f3 = runner.step(makeNestedClip(10, 'Edited Offscreen'));
    expect(f3.culled.current.has('id:outer-clip')).toBe(true);
    expect(f3.culled.current.has('id:inner-clip')).toBe(true);
    expect(f3.culled.current.has('id:deep-leaf')).toBe(true);
    expect(typeof f3.culled.current.get('id:deep-leaf').localContentHash).toBe('string');
    expect(f3.culledDirty.dirtyUnion).toEqual({ x: 50, y: 100, width: 200, height: 200 });
  });

  test('non-clipping off-screen container with overflowing visible descendant is NEVER wrongly pruned', () => {
    const runner = createParityRunner(viewport);

    const makeOverflowScene = (badgeText: string, badgeX: number) => ({
      type: 'View',
      testID: 'root',
      modelRect: { x: 0, y: 0, width: 402, height: 874 },
      style: { backgroundColor: '#ffffff' },
      children: [
        {
          // Container itself is completely off-screen to the right (x=500..600), but does NOT clip!
          type: 'View',
          testID: 'offscreen-wrapper',
          modelRect: { x: 500, y: 100, width: 100, height: 100 },
          style: { backgroundColor: '#cbd5e1' },
          children: [
            {
              // Descendant overflows back into viewport!
              type: 'Text',
              testID: 'overflow-badge',
              modelRect: { x: badgeX, y: 120, width: 80, height: 30 },
              text: badgeText,
              style: { fontSize: 14, color: '#dc2626' },
              children: [],
            },
          ],
        },
      ],
    });

    // Frame 0: cold frame — offscreen-wrapper is NOT in current, but overflow-badge IS!
    const f0 = runner.step(makeOverflowScene('Badge A', 150));
    expect(f0.culled.current.has('id:offscreen-wrapper')).toBe(false);
    expect(f0.culled.current.has('id:overflow-badge')).toBe(true);

    // Frame 1: single-node edit on overflowing descendant -> dirties only badge bounds
    const f1 = runner.step(makeOverflowScene('Badge B', 150));
    expect(f1.culledDirty.isEmpty).toBe(false);
    expect(f1.culledDirty.dirtyUnion).toEqual({ x: 150, y: 120, width: 80, height: 30 });

    // Frame 2: overflowing descendant moves off-screen -> dirties its OLD bounds [150, 120, 80, 30]
    const f2 = runner.step(makeOverflowScene('Badge B', 520));
    expect(f2.culled.current.has('id:overflow-badge')).toBe(false);
    expect(f2.culledDirty.dirtyUnion).toEqual({ x: 150, y: 120, width: 80, height: 30 });
  });

  test('single-node edits: visible edit dirties only edited node; off-screen edit yields empty dirtyUnion', () => {
    const runner = createParityRunner(viewport);
    const { root: f0Root, rows } = makeLargeListScene(50, { clipRows: false });

    runner.step(f0Root);

    // Edit off-screen row 40 (y = 2560) -> empty dirtyUnion
    const { root: f1Root } = makeLargeListScene(50, {
      clipRows: false,
      reuseRows: rows,
      editRow: { index: 40, text: 'Offscreen Updated' },
    });
    const f1 = runner.step(f1Root);
    expect(f1.culledDirty.isEmpty).toBe(true);

    // Edit visible row 2 (y = 128) -> dirties only title-2 [60, 138, 220, 20]
    const { root: f2Root } = makeLargeListScene(50, {
      clipRows: false,
      reuseRows: rows,
      editRow: { index: 2, text: 'Visible Updated' },
    });
    const f2 = runner.step(f2Root);
    expect(f2.culledDirty.isEmpty).toBe(false);
    expect(f2.culledDirty.dirtyUnion).toEqual({ x: 60, y: 138, width: 220, height: 20 });
  });

  test('bad condition: 4,001-node and 5,001-node scenes cold frame & 60fps ancestor transform animation maintain parity and defer off-screen hashing', () => {
    for (const rowCount of [1000, 1250]) {
      for (const clipRows of [false, true]) {
        const runner = createParityRunner(viewport);
        const { root: coldRoot, rows } = makeLargeListScene(rowCount, { clipRows, translateX: 0 });

        // Cold first frame
        const f0 = runner.step(coldRoot);
        expect(f0.culledDirty.isFullRepaint).toBe(true);
        // Only visible rows (~14 rows * 4 nodes + root + sheet = ~58) in current, NOT 4001/5001!
        expect(f0.culled.current.size).toBeLessThan(80);
        // Off-screen row deferred localContentHash === null
        const offscreenRowRec = f0.culled.root.kids[0].kids[500];
        expect(offscreenRowRec.worldBounds).toBeNull();
        expect(offscreenRowRec.localContentHash).toBeNull();
        if (clipRows) {
          expect(offscreenRowRec.kids.length).toBe(0);
        }

        // Ancestor translateX animation frames (sliding partway out, completely out, and back in)
        for (const tx of [12, 64, 200, 450, 500, 120, 0]) {
          const { root: animRoot } = makeLargeListScene(rowCount, {
            clipRows,
            translateX: tx,
            reuseRows: rows,
          });
          const res = runner.step(animRoot);
          if (tx >= 450) {
            // Sheet & all rows completely off-screen; only root remains visible
            expect(res.culled.current.size).toBeLessThanOrEqual(2);
          } else {
            expect(res.culled.current.size).toBeLessThan(80);
          }
        }
      }
    }
  });
});
