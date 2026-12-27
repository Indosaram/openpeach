import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  NativeCompositorSession,
  OP_COMP_FLAG,
  isNativeCompositorAvailable,
} from '../src/compositor-ffi';
import {
  encodeCommit,
  OP_FIELD,
  OP_KIND,
  OP_VT,
  type CommitOp,
  type LayerFieldValue,
  type Rgba,
} from '../src/scene-commit-format';
import { SceneCommitApplier } from '../src/scene-commit';
import { getCanvasKit, renderSceneWithSkia } from '../src/skia-renderer';
import { computeLayout } from '../src/scene';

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
    { field: OP_FIELD.POSITION.id, value: { type: OP_VT.VEC2, value: [x + w / 2, y + h / 2] } },
    { field: OP_FIELD.ANCHOR_POINT.id, value: { type: OP_VT.VEC2, value: [0.5, 0.5] } },
    { field: OP_FIELD.BACKGROUND_COLOR.id, value: { type: OP_VT.COLOR, value: bg } },
    ...extra,
  ];
}

function computeRgbaDiffPercent(a: Uint8Array, b: Uint8Array, channelThreshold = 4): number {
  if (a.length !== b.length) {
    throw new Error(`Buffer length mismatch: ${a.length} vs ${b.length}`);
  }
  const pixelCount = a.length / 4;
  let diffPixels = 0;
  for (let i = 0; i < a.length; i += 4) {
    const dr = Math.abs(a[i]! - b[i]!);
    const dg = Math.abs(a[i + 1]! - b[i + 1]!);
    const db = Math.abs(a[i + 2]! - b[i + 2]!);
    const da = Math.abs(a[i + 3]! - b[i + 3]!);
    if (dr > channelThreshold || dg > channelThreshold || db > channelThreshold || da > channelThreshold) {
      diffPixels++;
    }
  }
  return (diffPixels / pixelCount) * 100;
}

describe('Liquid Glass 3-backend compositor parity (Todo 9)', () => {
  test('Native C++ Skia vs TS Skia vs Browser CanvasKit worker achieve < 0.5% RGBA diff on a Liquid Glass + Material scene', async () => {
    const W = 240;
    const H = 200;

    // Vivid geometric backdrop + .glassEffect(.regular) card + .glassEffect(.clear) pill + .regularMaterial card
    const ops: CommitOp[] = [
      { op: 'create', id: 1, kind: OP_KIND.ROOT },
      { op: 'setLayer', id: 1, fields: rectFields(0, 0, W, H, [0.08, 0.14, 0.36, 1]) },
      { op: 'create', id: 2, kind: OP_KIND.LAYER },
      {
        op: 'setLayer',
        id: 2,
        fields: rectFields(0, 0, 120, 100, [0.0, 0.72, 0.88, 1]),
      },
      { op: 'insert', parent: 1, id: 2, index: 0 },
      { op: 'create', id: 3, kind: OP_KIND.LAYER },
      {
        op: 'setLayer',
        id: 3,
        fields: rectFields(120, 100, 120, 100, [0.86, 0.30, 0.42, 1]),
      },
      { op: 'insert', parent: 1, id: 3, index: 1 },
      // Liquid Glass .regular card (sigma=12, tint=rgba(255,255,255,0.16), specular=0.42)
      { op: 'create', id: 4, kind: OP_KIND.LAYER },
      {
        op: 'setLayer',
        id: 4,
        fields: rectFields(16, 16, 208, 68, [0, 0, 0, 0], [
          { field: OP_FIELD.CORNER_RADIUS.id, value: { type: OP_VT.F64, value: 20 } },
          { field: OP_FIELD.BACKDROP_BLUR_SIGMA.id, value: { type: OP_VT.F64, value: 12 } },
          { field: OP_FIELD.BACKDROP_TINT.id, value: { type: OP_VT.COLOR, value: [1, 1, 1, 0.16] } },
          { field: OP_FIELD.GLASS_SPECULAR_OPACITY.id, value: { type: OP_VT.F64, value: 0.42 } },
        ]),
      },
      { op: 'insert', parent: 1, id: 4, index: 2 },
      // System .regularMaterial row (sigma=14, tint=rgba(38,38,44,0.64), specular=0)
      { op: 'create', id: 5, kind: OP_KIND.LAYER },
      {
        op: 'setLayer',
        id: 5,
        fields: rectFields(16, 104, 208, 72, [0, 0, 0, 0], [
          { field: OP_FIELD.CORNER_RADIUS.id, value: { type: OP_VT.F64, value: 16 } },
          { field: OP_FIELD.BACKDROP_BLUR_SIGMA.id, value: { type: OP_VT.F64, value: 14 } },
          {
            field: OP_FIELD.BACKDROP_TINT.id,
            value: { type: OP_VT.COLOR, value: [38 / 255, 38 / 255, 44 / 255, 0.64] },
          },
          { field: OP_FIELD.GLASS_SPECULAR_OPACITY.id, value: { type: OP_VT.F64, value: 0 } },
        ]),
      },
      { op: 'insert', parent: 1, id: 5, index: 3 },
    ];

    const commitBytes = encodeCommit({ sequence: 1, ops });

    // 1. TS Skia backend (skia-renderer.ts)
    const applier = new SceneCommitApplier();
    applier.applyBytes(commitBytes);
    const sceneInput = applier.toSceneInput()!;
    const layoutRoot = computeLayout(sceneInput, { x: 0, y: 0, width: W, height: H });
    const tsRendered = await renderSceneWithSkia(layoutRoot, { width: W, height: H, scale: 1 });
    const tsPixels = tsRendered.rgba;

    // 2. Browser CanvasKit worker backend (compositor-worker.js paintLiquidGlassSkia)
    const workerSrc = readFileSync(
      join(import.meta.dir, '../../web/public/compositor-worker.js'),
      'utf8'
    );
    const ck = await getCanvasKit();
    // Extract and execute paintLiquidGlassSkia + color helpers directly against CanvasKit
    const parseColorMatch = workerSrc.match(/function parseColorToRGBA\([\s\S]*?\n\}/);
    const skiaColorMatch = workerSrc.match(/function skiaColor\([\s\S]*?\n\}/);
    const paintGlassMatch = workerSrc.match(/function paintLiquidGlassSkia\([\s\S]*?\n\}/);
    expect(parseColorMatch).not.toBeNull();
    expect(skiaColorMatch).not.toBeNull();
    expect(paintGlassMatch).not.toBeNull();

    const workerPaintGlass = new Function(
      `const NAMED_COLORS = {};\n${parseColorMatch![0]}\n${skiaColorMatch![0]}\n${paintGlassMatch![0]}\nreturn paintLiquidGlassSkia;`
    )() as (
      ck: unknown,
      canvas: unknown,
      w: number,
      h: number,
      r: number,
      st: Record<string, unknown>,
      glassCfg: unknown
    ) => void;

    const surface = ck.MakeSurface(W, H)!;
    const canvas = surface.getCanvas();
    const bgPaint = new ck.Paint();
    bgPaint.setColor(ck.Color4f(0.08, 0.14, 0.36, 1));
    canvas.drawRect(ck.LTRBRect(0, 0, W, H), bgPaint);
    bgPaint.setColor(ck.Color4f(0.0, 0.72, 0.88, 1));
    canvas.drawRect(ck.LTRBRect(0, 0, 120, 100), bgPaint);
    bgPaint.setColor(ck.Color4f(0.86, 0.30, 0.42, 1));
    canvas.drawRect(ck.LTRBRect(120, 100, 240, 200), bgPaint);
    bgPaint.delete();

    // Draw glass card (id=4) and material row (id=5) via compositor-worker.js
    const child4 = layoutRoot.children[2]!;
    canvas.save();
    canvas.translate(child4.modelRect.x, child4.modelRect.y);
    workerPaintGlass(ck, canvas, child4.modelRect.width, child4.modelRect.height, 20, child4.style ?? {}, child4.glassEffect);
    canvas.restore();

    const child5 = layoutRoot.children[3]!;
    canvas.save();
    canvas.translate(child5.modelRect.x, child5.modelRect.y);
    workerPaintGlass(ck, canvas, child5.modelRect.width, child5.modelRect.height, 16, child5.style ?? {}, child5.glassEffect);
    canvas.restore();

    const workerPixels = surface.makeImageSnapshot().readPixels(0, 0, {
      width: W,
      height: H,
      colorType: ck.ColorType.RGBA_8888,
      alphaType: ck.AlphaType.Premul,
      colorSpace: ck.ColorSpace.SRGB,
    }) as Uint8Array;
    surface.delete();

    const tsVsWorkerDiff = computeRgbaDiffPercent(tsPixels, workerPixels, 4);
    expect(tsVsWorkerDiff).toBeLessThan(0.5);

    // 3. Native C++ Skia backend (op_compositor.cpp) — verify both CPU and Metal GPU
    if (isNativeCompositorAvailable()) {
      // 3a. Native C++ Skia CPU rasterizer vs TS Skia & Browser CanvasKit (strict channel threshold = 4)
      const cpuSess = new NativeCompositorSession({ width: W, height: H, scale: 1, backend: 'cpu' });
      try {
        cpuSess.commitAndRender(commitBytes, 0, OP_COMP_FLAG.FORCE_FULL_REPAINT);
        const cpuPixels = cpuSess.readPixels().slice();
        const cpuVsTsDiff = computeRgbaDiffPercent(cpuPixels, tsPixels, 4);
        const cpuVsWorkerDiff = computeRgbaDiffPercent(cpuPixels, workerPixels, 4);
        expect(cpuVsTsDiff).toBeLessThan(0.5);
        expect(cpuVsWorkerDiff).toBeLessThan(0.5);

        // 3b. Native C++ Skia Metal GPU vs TS Skia & Browser CanvasKit (GPU/CPU AA tolerance = 16)
        const metalSess = new NativeCompositorSession({ width: W, height: H, scale: 1, backend: 'metal' });
        try {
          metalSess.commitAndRender(commitBytes, 0, OP_COMP_FLAG.FORCE_FULL_REPAINT);
          const metalPixels = metalSess.readPixels().slice();
          const metalVsTsDiff = computeRgbaDiffPercent(metalPixels, tsPixels, 16);
          const metalVsWorkerDiff = computeRgbaDiffPercent(metalPixels, workerPixels, 16);
          console.log(
            `[liquid-glass-3-backend-parity] tsVsWorker=${tsVsWorkerDiff.toFixed(4)}%, nativeCpuVsTs=${cpuVsTsDiff.toFixed(4)}%, nativeCpuVsWorker=${cpuVsWorkerDiff.toFixed(4)}%, nativeMetalVsTs=${metalVsTsDiff.toFixed(4)}%, nativeMetalVsWorker=${metalVsWorkerDiff.toFixed(4)}%`
          );
          expect(metalVsTsDiff).toBeLessThan(0.5);
          expect(metalVsWorkerDiff).toBeLessThan(0.5);

          // Edge case: sigma = 0 and negative sigma are clean no-ops
          metalSess.setLayerBackdropBlur(4, 0, [0, 0, 0, 0]);
          metalSess.setLayerBackdropBlur(4, -5, [0, 0, 0, 0]);
          metalSess.tickAndRender(0.016, OP_COMP_FLAG.NONE);
        } finally {
          metalSess.destroy();
        }
      } finally {
        cpuSess.destroy();
      }
    }
  });
});
