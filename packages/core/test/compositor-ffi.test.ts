import { describe, expect, test } from 'bun:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  NativeCompositorSession,
  OP_COMP_DEFAULT_CACHE_BUDGET_BYTES,
  OP_COMP_FLAG,
  OP_COMP_STATUS,
  getNativeCompositorLibraryPath,
  isNativeCompositorAvailable,
} from '../src/compositor-ffi.ts';
import {
  OP_CONTENT,
  OP_FIELD,
  OP_KIND,
  OP_LINE_BREAK,
  OP_TEXT_ALIGN,
  OP_VT,
  encodeCommit,
  type CommitOp,
  type LayerFieldValue,
  type Rgba,
} from '../src/scene-commit-format.ts';
import { decodePngToRgba, renderOpcmWithSkia } from '../src/skia-renderer.ts';

function rectFields(
  x: number,
  y: number,
  w: number,
  h: number,
  bg: Rgba,
  extra: LayerFieldValue[] = []
): LayerFieldValue[] {
  return [
    { field: OP_FIELD.BOUNDS.id, value: { type: OP_VT.RECT, value: [0, 0, w, h] } },
    { field: OP_FIELD.POSITION.id, value: { type: OP_VT.VEC2, value: [x + w * 0.5, y + h * 0.5] } },
    { field: OP_FIELD.BACKGROUND_COLOR.id, value: { type: OP_VT.COLOR, value: bg } },
    ...extra,
  ];
}

function diffRgbaPixels(a: Uint8Array, b: Uint8Array): { diffPixels: number; totalPixels: number; diffPercent: number } {
  expect(a.byteLength).toBe(b.byteLength);
  const totalPixels = a.byteLength / 4;
  let diffPixels = 0;
  for (let i = 0; i < a.byteLength; i += 4) {
    if (
      a[i] !== b[i] ||
      a[i + 1] !== b[i + 1] ||
      a[i + 2] !== b[i + 2] ||
      a[i + 3] !== b[i + 3]
    ) {
      diffPixels += 1;
    }
  }
  return {
    diffPixels,
    totalPixels,
    diffPercent: totalPixels > 0 ? (diffPixels / totalPixels) * 100 : 0,
  };
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx] ?? 0;
}

function makeTransform2DRotateScale(angleRad: number, sx: number, sy: number): number[] {
  const c = Math.cos(angleRad);
  const s = Math.sin(angleRad);
  return [
    sx * c, sx * s, 0, 0,
    -sy * s, sy * c, 0, 0,
    0, 0, 1, 0,
    0, 0, 0, 1,
  ];
}

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

const evidenceReport: {
  backend: string;
  libraryPath: string | null;
  invariants: Record<string, { diffPixels: number; diffPercent: number; dirtyAreaRatio: number }>;
  benchmark200Layers240Frames?: {
    layers: number;
    frames: number;
    viewport: string;
    surfaceAllocCount: number;
    p50Ms: number;
    p95Ms: number;
    p99Ms: number;
    maxDirtyAreaRatio: number;
    meanDirtyAreaRatio: number;
    pictureCacheHits: number;
    pictureCacheMisses: number;
    pictureCacheHitRate: number;
  };
  encodePngCheck?: {
    encodePngFalseBytes: number;
    encodePngTrueBytes: number;
    decodedWidth: number;
    decodedHeight: number;
  };
} = {
  backend: 'unknown',
  libraryPath: null,
  invariants: {},
};

const cacheCapReport: {
  budgetBytes: number;
  totalFedBytes: number;
  imageCount: number;
  imageDimensions: string;
  peakCacheBytes: number;
  finalCacheBytes: number;
  totalEvictions: number;
  exceededCapCount: number;
  cleanDestroy: boolean;
} = {
  budgetBytes: OP_COMP_DEFAULT_CACHE_BUDGET_BYTES,
  totalFedBytes: 0,
  imageCount: 0,
  imageDimensions: '1024x1024',
  peakCacheBytes: 0,
  finalCacheBytes: 0,
  totalEvictions: 0,
  exceededCapCount: 0,
  cleanDestroy: false,
};

function maybeWriteEvidence(): void {
  const outDir = process.env.OPENPEACH_TASK2_EVIDENCE_DIR;
  if (!outDir) return;
  mkdirSync(outDir, { recursive: true });
  writeFileSync(
    path.join(outDir, 'task-02-ffi-compositor.json'),
    JSON.stringify(evidenceReport, null, 2) + '\n',
    'utf8'
  );
  if (cacheCapReport.imageCount > 0) {
    writeFileSync(
      path.join(outDir, 'task-02-cache-cap.json'),
      JSON.stringify(cacheCapReport, null, 2) + '\n',
      'utf8'
    );
  }
}

describe('Native Skia Compositor Bun FFI Bridge & 6-Invariant Dirty-Rect Engine', () => {
  test('loads libopenpeach_compositor and enforces viewport / malformed-input / lifecycle safety', () => {
    expect(isNativeCompositorAvailable()).toBe(true);
    const libPath = getNativeCompositorLibraryPath();
    expect(libPath).toBeTruthy();
    evidenceReport.libraryPath = libPath;

    // Invalid viewport rejected cleanly
    expect(() => new NativeCompositorSession({ width: 0, height: 100 })).toThrow();
    expect(() => new NativeCompositorSession({ width: 100, height: 0 })).toThrow();
    expect(() => new NativeCompositorSession({ width: 100, height: 100, scale: 0 })).toThrow();

    const session = new NativeCompositorSession({ width: 200, height: 200, scale: 1 });
    try {
      evidenceReport.backend = session.backend;
      const stats0 = session.getStats();
      expect(stats0.surfaceAllocCount).toBe(1);
      expect(stats0.viewportWidth).toBe(200);
      expect(stats0.viewportHeight).toBe(200);
      expect(stats0.cacheBudgetBytes).toBe(OP_COMP_DEFAULT_CACHE_BUDGET_BYTES);

      // Malformed OPCM input rejected cleanly without throwing when throwOnError=false
      const badMagic = new Uint8Array(24);
      badMagic.set([0x42, 0x41, 0x44, 0x21]);
      expect(session.commitAndRender(badMagic, 0, OP_COMP_FLAG.NONE, false)).toBe(
        OP_COMP_STATUS.ERR_INVALID_COMMIT
      );

      // No-op resize does not reallocate surface
      session.resize(200, 200, 1);
      expect(session.getStats().surfaceAllocCount).toBe(1);
    } finally {
      session.destroy();
    }

    // Idempotent destroy and post-destroy guard
    expect(session.isDestroyed).toBe(true);
    session.destroy();
    expect(() => session.getStats()).toThrow();
  });

  test('Invariant 1: Visual outsets (shadowRadius + shadowOffset + borderWidth) yield 0.0% diff vs full repaint', () => {
    const W = 240;
    const H = 240;
    const dirtySess = new NativeCompositorSession({ width: W, height: H, scale: 1 });
    const fullSess = new NativeCompositorSession({ width: W, height: H, scale: 1 });
    try {
      const initBuf = encodeCommit({
        sequence: 1,
        ops: [
          { op: 'create', id: 1, kind: OP_KIND.ROOT },
          { op: 'setLayer', id: 1, fields: rectFields(0, 0, W, H, [0.95, 0.96, 0.98, 1]) },
          { op: 'create', id: 2, kind: OP_KIND.LAYER },
          {
            op: 'setLayer',
            id: 2,
            fields: rectFields(40, 40, 60, 50, [0.15, 0.45, 0.95, 1], [
              { field: OP_FIELD.CORNER_RADIUS.id, value: { type: OP_VT.F64, value: 12 } },
              { field: OP_FIELD.BORDER_WIDTH.id, value: { type: OP_VT.F64, value: 6 } },
              { field: OP_FIELD.BORDER_COLOR.id, value: { type: OP_VT.COLOR, value: [0.95, 0.2, 0.2, 1] } },
              { field: OP_FIELD.SHADOW_COLOR.id, value: { type: OP_VT.COLOR, value: [0, 0, 0, 1] } },
              { field: OP_FIELD.SHADOW_OPACITY.id, value: { type: OP_VT.F64, value: 0.75 } },
              { field: OP_FIELD.SHADOW_RADIUS.id, value: { type: OP_VT.F64, value: 12 } },
              { field: OP_FIELD.SHADOW_OFFSET.id, value: { type: OP_VT.VEC2, value: [8, 10] } },
            ]),
          },
          { op: 'insert', parent: 1, id: 2, index: 0 },
        ],
      });

      dirtySess.commitAndRender(initBuf, 0.0);
      fullSess.commitAndRender(initBuf, 0.0, OP_COMP_FLAG.FORCE_FULL_REPAINT);

      // Move layer 2 -> both old shadow/border outset and new shadow/border outset must be repainted
      const moveBuf = encodeCommit({
        sequence: 2,
        ops: [
          {
            op: 'setLayer',
            id: 2,
            fields: [
              { field: OP_FIELD.POSITION.id, value: { type: OP_VT.VEC2, value: [140, 130] } },
            ],
          },
        ],
      });

      dirtySess.commitAndRender(moveBuf, 0.016);
      fullSess.commitAndRender(moveBuf, 0.016, OP_COMP_FLAG.FORCE_FULL_REPAINT);

      const diff = diffRgbaPixels(dirtySess.readPixels().slice(), fullSess.readPixels().slice());
      const st = dirtySess.getStats();
      evidenceReport.invariants.invariant1_visualOutsets = {
        diffPixels: diff.diffPixels,
        diffPercent: diff.diffPercent,
        dirtyAreaRatio: st.dirtyAreaRatio,
      };
      expect(diff.diffPixels).toBe(0);
      expect(st.dirtyAreaRatio).toBeLessThan(0.95);
    } finally {
      dirtySess.destroy();
      fullSess.destroy();
    }
  });

  test('Invariant 2: Liquid Glass / backdropFilter blur propagation (3*sigma) yields 0.0% diff vs full repaint', () => {
    const W = 240;
    const H = 240;
    const dirtySess = new NativeCompositorSession({ width: W, height: H, scale: 1 });
    const fullSess = new NativeCompositorSession({ width: W, height: H, scale: 1 });
    try {
      const initBuf = encodeCommit({
        sequence: 1,
        ops: [
          { op: 'create', id: 1, kind: OP_KIND.ROOT },
          { op: 'setLayer', id: 1, fields: rectFields(0, 0, W, H, [0.1, 0.12, 0.16, 1]) },
          // Underlying brightly colored card
          { op: 'create', id: 2, kind: OP_KIND.LAYER },
          { op: 'setLayer', id: 2, fields: rectFields(30, 30, 80, 80, [0.95, 0.2, 0.15, 1]) },
          { op: 'insert', parent: 1, id: 2, index: 0 },
          // Overlapping Liquid Glass layer
          { op: 'create', id: 3, kind: OP_KIND.LAYER },
          {
            op: 'setLayer',
            id: 3,
            fields: rectFields(60, 60, 110, 90, [0, 0, 0, 0], [
              { field: OP_FIELD.CORNER_RADIUS.id, value: { type: OP_VT.F64, value: 18 } },
            ]),
          },
          { op: 'insert', parent: 1, id: 3, index: 1 },
        ],
      });

      dirtySess.commitAndRender(initBuf, 0.0);
      fullSess.commitAndRender(initBuf, 0.0, OP_COMP_FLAG.FORCE_FULL_REPAINT);

      // Enable backdrop blur (sigma = 8 -> 3*sigma = 24px propagation reach)
      dirtySess.setLayerBackdropBlur(3, 8.0, [1.0, 1.0, 1.0, 0.18]);
      fullSess.setLayerBackdropBlur(3, 8.0, [1.0, 1.0, 1.0, 0.18]);

      dirtySess.tickAndRender(0.016);
      fullSess.tickAndRender(0.016, OP_COMP_FLAG.FORCE_FULL_REPAINT);

      // Mutate ONLY underlying layer 2's color -> glass layer 3 MUST re-composite cleanly
      const updBuf = encodeCommit({
        sequence: 2,
        ops: [
          {
            op: 'setLayer',
            id: 2,
            fields: [
              { field: OP_FIELD.BACKGROUND_COLOR.id, value: { type: OP_VT.COLOR, value: [0.1, 0.9, 0.35, 1] } },
            ],
          },
        ],
      });

      dirtySess.commitAndRender(updBuf, 0.032);
      fullSess.commitAndRender(updBuf, 0.032, OP_COMP_FLAG.FORCE_FULL_REPAINT);

      const diff = diffRgbaPixels(dirtySess.readPixels().slice(), fullSess.readPixels().slice());
      const st = dirtySess.getStats();
      evidenceReport.invariants.invariant2_backdropBlurPropagation = {
        diffPixels: diff.diffPixels,
        diffPercent: diff.diffPercent,
        dirtyAreaRatio: st.dirtyAreaRatio,
      };
      expect(diff.diffPixels).toBe(0);
      expect(st.dirtyPixelArea).toBeGreaterThan(80 * 80); // expanded beyond card 2 to cover glass 3 + 3*sigma
    } finally {
      dirtySess.destroy();
      fullSess.destroy();
    }
  });

  test('Invariant 3: Ancestor CATransform3D / sublayerTransform projection + masksToBounds clipping yields 0.0% diff', () => {
    const W = 260;
    const H = 260;
    const dirtySess = new NativeCompositorSession({ width: W, height: H, scale: 1 });
    const fullSess = new NativeCompositorSession({ width: W, height: H, scale: 1 });
    try {
      const subTransform = makeTransform2DRotateScale(0.35, 1.15, 1.15);
      const initBuf = encodeCommit({
        sequence: 1,
        ops: [
          { op: 'create', id: 1, kind: OP_KIND.ROOT },
          { op: 'setLayer', id: 1, fields: rectFields(0, 0, W, H, [0.98, 0.98, 0.99, 1]) },
          // Clipped parent with sublayerTransform
          { op: 'create', id: 2, kind: OP_KIND.LAYER },
          {
            op: 'setLayer',
            id: 2,
            fields: rectFields(40, 40, 140, 140, [0.88, 0.9, 0.94, 1], [
              { field: OP_FIELD.MASKS_TO_BOUNDS.id, value: { type: OP_VT.U32, value: 1 } },
              { field: OP_FIELD.SUBLAYER_TRANSFORM.id, value: { type: OP_VT.TRANSFORM3D, value: subTransform } },
              { field: OP_FIELD.CORNER_RADIUS.id, value: { type: OP_VT.F64, value: 16 } },
            ]),
          },
          { op: 'insert', parent: 1, id: 2, index: 0 },
          // Child that extends partially outside parent's clipped bounds
          { op: 'create', id: 3, kind: OP_KIND.LAYER },
          { op: 'setLayer', id: 3, fields: rectFields(20, 20, 90, 60, [0.2, 0.65, 0.95, 1]) },
          { op: 'insert', parent: 2, id: 3, index: 0 },
        ],
      });

      dirtySess.commitAndRender(initBuf, 0.0);
      fullSess.commitAndRender(initBuf, 0.0, OP_COMP_FLAG.FORCE_FULL_REPAINT);

      // Mutate child position inside transformed & clipped ancestor
      const updBuf = encodeCommit({
        sequence: 2,
        ops: [
          {
            op: 'setLayer',
            id: 3,
            fields: [
              { field: OP_FIELD.POSITION.id, value: { type: OP_VT.VEC2, value: [110, 95] } },
            ],
          },
        ],
      });

      dirtySess.commitAndRender(updBuf, 0.016);
      fullSess.commitAndRender(updBuf, 0.016, OP_COMP_FLAG.FORCE_FULL_REPAINT);

      const diff = diffRgbaPixels(dirtySess.readPixels().slice(), fullSess.readPixels().slice());
      const st = dirtySess.getStats();
      evidenceReport.invariants.invariant3_ancestorTransformClip = {
        diffPixels: diff.diffPixels,
        diffPercent: diff.diffPercent,
        dirtyAreaRatio: st.dirtyAreaRatio,
      };
      expect(diff.diffPixels).toBe(0);
      expect(st.dirtyAreaRatio).toBeLessThan(0.5);
    } finally {
      dirtySess.destroy();
      fullSess.destroy();
    }
  });

  test('Invariant 4: Deleted, reparented, and z-reordered layers dirty old & new world bounds at 0.0% diff', () => {
    const W = 240;
    const H = 240;
    const dirtySess = new NativeCompositorSession({ width: W, height: H, scale: 1 });
    const fullSess = new NativeCompositorSession({ width: W, height: H, scale: 1 });
    try {
      const initBuf = encodeCommit({
        sequence: 1,
        ops: [
          { op: 'create', id: 1, kind: OP_KIND.ROOT },
          { op: 'setLayer', id: 1, fields: rectFields(0, 0, W, H, [0.95, 0.95, 0.95, 1]) },
          { op: 'create', id: 2, kind: OP_KIND.LAYER },
          { op: 'setLayer', id: 2, fields: rectFields(20, 20, 70, 70, [0.9, 0.2, 0.2, 1]) },
          { op: 'insert', parent: 1, id: 2, index: 0 },
          { op: 'create', id: 3, kind: OP_KIND.LAYER },
          { op: 'setLayer', id: 3, fields: rectFields(50, 50, 70, 70, [0.2, 0.75, 0.3, 1]) },
          { op: 'insert', parent: 1, id: 3, index: 1 },
          { op: 'create', id: 4, kind: OP_KIND.LAYER },
          { op: 'setLayer', id: 4, fields: rectFields(140, 140, 60, 60, [0.2, 0.3, 0.9, 1]) },
          { op: 'insert', parent: 1, id: 4, index: 2 },
        ],
      });

      dirtySess.commitAndRender(initBuf, 0.0);
      fullSess.commitAndRender(initBuf, 0.0, OP_COMP_FLAG.FORCE_FULL_REPAINT);

      // Step A: z-reorder layer 2 above layer 3
      const zBuf = encodeCommit({
        sequence: 2,
        ops: [
          {
            op: 'setLayer',
            id: 2,
            fields: [{ field: OP_FIELD.Z_POSITION.id, value: { type: OP_VT.F64, value: 10 } }],
          },
        ],
      });
      dirtySess.commitAndRender(zBuf, 0.016);
      fullSess.commitAndRender(zBuf, 0.016, OP_COMP_FLAG.FORCE_FULL_REPAINT);
      const diffZ = diffRgbaPixels(dirtySess.readPixels().slice(), fullSess.readPixels().slice());
      expect(diffZ.diffPixels).toBe(0);

      // Step B: reparent layer 3 under layer 4
      const reparentBuf = encodeCommit({
        sequence: 3,
        ops: [{ op: 'insert', parent: 4, id: 3, index: 0 }],
      });
      dirtySess.commitAndRender(reparentBuf, 0.032);
      fullSess.commitAndRender(reparentBuf, 0.032, OP_COMP_FLAG.FORCE_FULL_REPAINT);
      const diffReparent = diffRgbaPixels(dirtySess.readPixels().slice(), fullSess.readPixels().slice());
      expect(diffReparent.diffPixels).toBe(0);

      // Step C: destroy layer 2
      const delBuf = encodeCommit({
        sequence: 4,
        ops: [{ op: 'destroy', id: 2 }],
      });
      dirtySess.commitAndRender(delBuf, 0.048);
      fullSess.commitAndRender(delBuf, 0.048, OP_COMP_FLAG.FORCE_FULL_REPAINT);
      const diffDel = diffRgbaPixels(dirtySess.readPixels().slice(), fullSess.readPixels().slice());
      const st = dirtySess.getStats();

      evidenceReport.invariants.invariant4_deleteReparentZReorder = {
        diffPixels: diffZ.diffPixels + diffReparent.diffPixels + diffDel.diffPixels,
        diffPercent: diffDel.diffPercent,
        dirtyAreaRatio: st.dirtyAreaRatio,
      };
      expect(diffDel.diffPixels).toBe(0);
      expect(st.dirtyAreaRatio).toBeLessThan(0.25);
    } finally {
      dirtySess.destroy();
      fullSess.destroy();
    }
  });

  test('Invariant 5: Clearing clipped dirty region prevents translucent alpha accumulation (0.0% diff)', () => {
    const W = 200;
    const H = 200;
    const dirtySess = new NativeCompositorSession({ width: W, height: H, scale: 1 });
    const fullSess = new NativeCompositorSession({ width: W, height: H, scale: 1 });
    try {
      const initBuf = encodeCommit({
        sequence: 1,
        ops: [
          { op: 'create', id: 1, kind: OP_KIND.ROOT },
          { op: 'setLayer', id: 1, fields: rectFields(0, 0, W, H, [0, 0, 0, 0]) },
          // Translucent overlay layer (alpha = 0.35)
          { op: 'create', id: 2, kind: OP_KIND.LAYER },
          { op: 'setLayer', id: 2, fields: rectFields(40, 40, 80, 80, [0.2, 0.5, 0.95, 0.35]) },
          { op: 'insert', parent: 1, id: 2, index: 0 },
        ],
      });

      dirtySess.commitAndRender(initBuf, 0.0);
      fullSess.commitAndRender(initBuf, 0.0, OP_COMP_FLAG.FORCE_FULL_REPAINT);

      // Mutate translucent layer 15 times in place -> alpha must NOT accumulate!
      for (let i = 0; i < 15; i++) {
        const opacity = i % 2 === 0 ? 0.5 : 0.6;
        const updBuf = encodeCommit({
          sequence: i + 2,
          ops: [
            {
              op: 'setLayer',
              id: 2,
              fields: [{ field: OP_FIELD.OPACITY.id, value: { type: OP_VT.F64, value: opacity } }],
            },
          ],
        });
        dirtySess.commitAndRender(updBuf, (i + 1) * 0.008);
        fullSess.commitAndRender(updBuf, (i + 1) * 0.008, OP_COMP_FLAG.FORCE_FULL_REPAINT);
      }

      const diff = diffRgbaPixels(dirtySess.readPixels().slice(), fullSess.readPixels().slice());
      const st = dirtySess.getStats();
      evidenceReport.invariants.invariant5_clearNoAlphaAccumulation = {
        diffPixels: diff.diffPixels,
        diffPercent: diff.diffPercent,
        dirtyAreaRatio: st.dirtyAreaRatio,
      };
      expect(diff.diffPixels).toBe(0);
    } finally {
      dirtySess.destroy();
      fullSess.destroy();
    }
  });

  test('Invariant 6: Local-space SkPicture caching replays transform/opacity animations with >= 90% hit rate & 0.0% diff', () => {
    const W = 240;
    const H = 240;
    const dirtySess = new NativeCompositorSession({ width: W, height: H, scale: 1 });
    const fullSess = new NativeCompositorSession({ width: W, height: H, scale: 1 });
    try {
      const initBuf = encodeCommit({
        sequence: 1,
        ops: [
          { op: 'create', id: 1, kind: OP_KIND.ROOT },
          { op: 'setLayer', id: 1, fields: rectFields(0, 0, W, H, [0.97, 0.97, 0.98, 1]) },
          { op: 'create', id: 2, kind: OP_KIND.TEXT },
          {
            op: 'setLayer',
            id: 2,
            fields: rectFields(30, 30, 120, 44, [0.15, 0.45, 0.92, 1], [
              { field: OP_FIELD.CORNER_RADIUS.id, value: { type: OP_VT.F64, value: 10 } },
            ]),
          },
          {
            op: 'setContent',
            id: 2,
            content: {
              kind: OP_CONTENT.TEXT,
              text: {
                alignment: OP_TEXT_ALIGN.CENTER,
                lineBreakMode: OP_LINE_BREAK.WORD_WRAP,
                numberOfLines: 1,
                lineSpacing: 0,
                minimumLineHeight: 0,
                maximumLineHeight: 0,
                lineHeightMultiple: 0,
                runs: [
                  {
                    text: 'Cached Picture',
                    fontFamily: '',
                    fontSize: 16,
                    fontWeight: 0,
                    fontTraits: 0,
                    color: [1, 1, 1, 1],
                    kern: 0,
                    underlineStyle: 0,
                    strikethroughStyle: 0,
                    baselineOffset: 0,
                  },
                ],
              },
            },
          },
          { op: 'insert', parent: 1, id: 2, index: 0 },
        ],
      });

      dirtySess.commitAndRender(initBuf, 0.0);
      fullSess.commitAndRender(initBuf, 0.0, OP_COMP_FLAG.FORCE_FULL_REPAINT);
      const afterInit = dirtySess.getStats();
      const missesAfterInit = afterInit.pictureCacheMisses;

      // Animate position, transform, and opacity across 30 frames (local content unchanged!)
      for (let i = 1; i <= 30; i++) {
        const t = i / 30;
        const updBuf = encodeCommit({
          sequence: i + 1,
          ops: [
            {
              op: 'setLayer',
              id: 2,
              fields: [
                { field: OP_FIELD.POSITION.id, value: { type: OP_VT.VEC2, value: [90 + Math.sin(t * 6) * 20, 52 + t * 80] } },
                { field: OP_FIELD.OPACITY.id, value: { type: OP_VT.F64, value: 0.5 + 0.5 * Math.cos(t * 3) } },
                { field: OP_FIELD.TRANSFORM.id, value: { type: OP_VT.TRANSFORM3D, value: makeTransform2DRotateScale(t * 0.25, 1, 1) } },
              ],
            },
          ],
        });
        dirtySess.commitAndRender(updBuf, i * 0.00833);
        fullSess.commitAndRender(updBuf, i * 0.00833, OP_COMP_FLAG.FORCE_FULL_REPAINT);
      }

      const finalStats = dirtySess.getStats();
      const diff = diffRgbaPixels(dirtySess.readPixels().slice(), fullSess.readPixels().slice());
      const totalLookups = finalStats.pictureCacheHits + finalStats.pictureCacheMisses;
      const hitRate = totalLookups > 0 ? finalStats.pictureCacheHits / totalLookups : 0;

      evidenceReport.invariants.invariant6_localPictureCache = {
        diffPixels: diff.diffPixels,
        diffPercent: diff.diffPercent,
        dirtyAreaRatio: finalStats.dirtyAreaRatio,
      };
      expect(diff.diffPixels).toBe(0);
      expect(finalStats.pictureCacheMisses).toBe(missesAfterInit); // ZERO re-recordings!
      expect(hitRate).toBeGreaterThanOrEqual(0.9);
    } finally {
      dirtySess.destroy();
      fullSess.destroy();
    }
  });

  test('200-layer scene single-layer mutation repaints < 15% viewport at p95 <= 8.33 ms across 240 frames (encodePng: false)', () => {
    const W = 390;
    const H = 844;
    const LAYER_COUNT = 200;
    const FRAMES = 240;
    const session = new NativeCompositorSession({ width: W, height: H, scale: 1 });
    try {
      const ops: CommitOp[] = [
        { op: 'create', id: 1, kind: OP_KIND.ROOT },
        { op: 'setLayer', id: 1, fields: rectFields(0, 0, W, H, [0.08, 0.09, 0.12, 1]) },
      ];

      // 199 child layers arranged in a 10x20 grid (each 34x36)
      for (let i = 0; i < LAYER_COUNT - 1; i++) {
        const id = i + 2;
        const col = i % 10;
        const row = Math.floor(i / 10);
        const x = 10 + col * 37;
        const y = 16 + row * 41;
        ops.push(
          { op: 'create', id, kind: OP_KIND.LAYER },
          {
            op: 'setLayer',
            id,
            fields: rectFields(
              x,
              y,
              32,
              34,
              [(col * 0.09) % 1, (row * 0.05) % 1, 0.75, 1],
              [{ field: OP_FIELD.CORNER_RADIUS.id, value: { type: OP_VT.F64, value: 6 } }]
            ),
          },
          { op: 'insert', parent: 1, id, index: i }
        );
      }

      session.commitAndRender(encodeCommit({ sequence: 1, ops }), 0.0, OP_COMP_FLAG.NONE);
      const afterInitStats = session.getStats();

      // Animate a single layer (id = 50) across 240 frames with encodePng: false
      const frameTimesMs: number[] = [];
      const dirtyRatios: number[] = [];

      for (let f = 1; f <= FRAMES; f++) {
        const t = f / 120;
        const cx = 195 + Math.sin(t * 6.28318) * 24;
        const cy = 220 + Math.cos(t * 6.28318) * 18;
        const upd = encodeCommit({
          sequence: f + 1,
          ops: [
            {
              op: 'setLayer',
              id: 50,
              fields: [
                { field: OP_FIELD.POSITION.id, value: { type: OP_VT.VEC2, value: [cx, cy] } },
              ],
            },
          ],
        });

        const t0 = performance.now();
        session.commitAndRender(upd, t, OP_COMP_FLAG.NONE);
        const st = session.getStats();
        const elapsed = performance.now() - t0;

        frameTimesMs.push(elapsed);
        dirtyRatios.push(st.dirtyAreaRatio);
      }

      const finalStats = session.getStats();
      const sortedMs = [...frameTimesMs].sort((a, b) => a - b);
      const p50Ms = percentile(sortedMs, 50);
      const p95Ms = percentile(sortedMs, 95);
      const p99Ms = percentile(sortedMs, 99);
      const maxDirtyAreaRatio = Math.max(...dirtyRatios);
      const meanDirtyAreaRatio = dirtyRatios.reduce((a, b) => a + b, 0) / dirtyRatios.length;
      const steadyHits = finalStats.pictureCacheHits - afterInitStats.pictureCacheHits;
      const steadyMisses = finalStats.pictureCacheMisses - afterInitStats.pictureCacheMisses;
      const steadyLookups = steadyHits + steadyMisses;
      const steadyHitRate = steadyLookups > 0 ? steadyHits / steadyLookups : 0;
      const totalLookups = finalStats.pictureCacheHits + finalStats.pictureCacheMisses;
      const pictureCacheHitRate = totalLookups > 0 ? finalStats.pictureCacheHits / totalLookups : 0;

      evidenceReport.benchmark200Layers240Frames = {
        layers: LAYER_COUNT,
        frames: FRAMES,
        viewport: `${W}x${H}`,
        surfaceAllocCount: finalStats.surfaceAllocCount,
        p50Ms: Number(p50Ms.toFixed(4)),
        p95Ms: Number(p95Ms.toFixed(4)),
        p99Ms: Number(p99Ms.toFixed(4)),
        maxDirtyAreaRatio: Number(maxDirtyAreaRatio.toFixed(6)),
        meanDirtyAreaRatio: Number(meanDirtyAreaRatio.toFixed(6)),
        pictureCacheHits: steadyHits,
        pictureCacheMisses: steadyMisses,
        pictureCacheHitRate: Number(steadyHitRate.toFixed(4)),
      };

      expect(finalStats.surfaceAllocCount).toBe(1);
      expect(finalStats.layerCount).toBe(LAYER_COUNT);
      expect(maxDirtyAreaRatio).toBeLessThan(0.15);
      expect(p95Ms).toBeLessThanOrEqual(8.33);
      expect(steadyMisses).toBe(0);
      expect(steadyHitRate).toBeGreaterThanOrEqual(0.9);
    } finally {
      session.destroy();
    }
  });

  test('renderOpcmWithSkia routes through native compositor with encodePng: false vs true and CanvasKit fallback', async () => {
    const commitBuf = encodeCommit({
      sequence: 1,
      ops: [
        { op: 'create', id: 1, kind: OP_KIND.ROOT },
        { op: 'setLayer', id: 1, fields: rectFields(0, 0, 160, 120, [0.1, 0.15, 0.22, 1]) },
        { op: 'create', id: 2, kind: OP_KIND.LAYER },
        {
          op: 'setLayer',
          id: 2,
          fields: rectFields(20, 20, 120, 80, [0.25, 0.75, 0.45, 1], [
            { field: OP_FIELD.CORNER_RADIUS.id, value: { type: OP_VT.F64, value: 14 } },
          ]),
        },
        { op: 'insert', parent: 1, id: 2, index: 0 },
      ],
    });

    // encodePng: false (default live loop)
    const liveRes = await renderOpcmWithSkia(commitBuf, {
      width: 160,
      height: 120,
      scale: 1,
      encodePng: false,
    });
    expect(liveRes.backend).toBe('Skia-Native-Compositor');
    expect(liveRes.rgba.byteLength).toBe(160 * 120 * 4);
    expect(liveRes.png.byteLength).toBe(0);

    // encodePng: true (snapshot/QA)
    const snapRes = await renderOpcmWithSkia(commitBuf, {
      width: 160,
      height: 120,
      scale: 1,
      encodePng: true,
    });
    expect(snapRes.backend).toBe('Skia-Native-Compositor');
    expect(snapRes.png.byteLength).toBeGreaterThan(64);
    for (let i = 0; i < PNG_MAGIC.length; i++) {
      expect(snapRes.png[i]).toBe(PNG_MAGIC[i]);
    }
    const decoded = await decodePngToRgba(snapRes.png);
    expect(decoded.width).toBe(160);
    expect(decoded.height).toBe(120);

    evidenceReport.encodePngCheck = {
      encodePngFalseBytes: liveRes.png.byteLength,
      encodePngTrueBytes: snapRes.png.byteLength,
      decodedWidth: decoded.width,
      decodedHeight: decoded.height,
    };

    // Explicit CanvasKit fallback
    const ckRes = await renderOpcmWithSkia(commitBuf, {
      width: 160,
      height: 120,
      scale: 1,
      encodePng: true,
      backend: 'canvaskit',
    });
    expect(ckRes.backend).toBe('Skia-CanvasKit-Wasm');
    expect(ckRes.png.byteLength).toBeGreaterThan(64);
  });

  test('250 MB distinct high-res image stress loop keeps cacheBytes <= 128 MB (134,217,728) with deterministic eviction', () => {
    const W = 256;
    const H = 256;
    const IMG_W = 1024;
    const IMG_H = 1024;
    const BYTES_PER_IMAGE = IMG_W * IMG_H * 4; // 4 MiB per image
    const IMAGE_COUNT = 64; // 64 * 4 MiB = 256 MiB (> 250 MB)

    const session = new NativeCompositorSession({ width: W, height: H, scale: 1 });
    const scratchRgba = new Uint8Array(BYTES_PER_IMAGE);
    let peakCacheBytes = 0;
    let exceededCapCount = 0;

    try {
      const initBuf = encodeCommit({
        sequence: 1,
        ops: [
          { op: 'create', id: 1, kind: OP_KIND.ROOT },
          { op: 'setLayer', id: 1, fields: rectFields(0, 0, W, H, [0, 0, 0, 1]) },
          { op: 'create', id: 2, kind: OP_KIND.IMAGE },
          { op: 'setLayer', id: 2, fields: rectFields(0, 0, W, H, [0, 0, 0, 0]) },
          { op: 'insert', parent: 1, id: 2, index: 0 },
        ],
      });
      session.commitAndRender(initBuf, 0.0);

      for (let i = 1; i <= IMAGE_COUNT; i++) {
        // Distinct pixel signature per image
        scratchRgba[0] = (i * 37) & 0xff;
        scratchRgba[1] = (i * 73) & 0xff;
        scratchRgba[2] = (i * 113) & 0xff;
        scratchRgba[3] = 255;

        session.registerImageRgba(i, IMG_W, IMG_H, scratchRgba);

        const st = session.getStats();
        if (st.cacheBytes > peakCacheBytes) peakCacheBytes = st.cacheBytes;
        if (st.cacheBytes > OP_COMP_DEFAULT_CACHE_BUDGET_BYTES) {
          exceededCapCount += 1;
        }
        expect(st.cacheBytes).toBeLessThanOrEqual(OP_COMP_DEFAULT_CACHE_BUDGET_BYTES);

        // Render every 8th image to exercise live image draw + picture invalidation
        if (i % 8 === 0) {
          const bindBuf = encodeCommit({
            sequence: i + 1,
            ops: [
              {
                op: 'setContent',
                id: 2,
                content: {
                  kind: OP_CONTENT.IMAGE,
                  imageId: i,
                  renderingMode: 0,
                  tint: [0, 0, 0, 0],
                },
              },
            ],
          });
          session.commitAndRender(bindBuf, i * 0.00833);
        }
      }

      const finalStats = session.getStats();
      cacheCapReport.totalFedBytes = IMAGE_COUNT * BYTES_PER_IMAGE;
      cacheCapReport.imageCount = IMAGE_COUNT;
      cacheCapReport.peakCacheBytes = peakCacheBytes;
      cacheCapReport.finalCacheBytes = finalStats.cacheBytes;
      cacheCapReport.totalEvictions = finalStats.cacheEvictions;
      cacheCapReport.exceededCapCount = exceededCapCount;

      expect(exceededCapCount).toBe(0);
      expect(peakCacheBytes).toBeLessThanOrEqual(OP_COMP_DEFAULT_CACHE_BUDGET_BYTES);
      expect(finalStats.cacheBytes).toBeLessThanOrEqual(OP_COMP_DEFAULT_CACHE_BUDGET_BYTES);
      expect(finalStats.cacheEvictions).toBeGreaterThanOrEqual(32);
    } finally {
      session.destroy();
      cacheCapReport.cleanDestroy = session.isDestroyed;
      maybeWriteEvidence();
    }
  });
});
