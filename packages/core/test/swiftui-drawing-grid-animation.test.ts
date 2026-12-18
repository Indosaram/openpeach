import { describe, expect, test } from 'bun:test';
import { computeLayout, findByTestId, type SceneNodeInput } from '../src/scene.ts';
import { renderSceneWithSkia } from '../src/skia-renderer.ts';
import { FrameLoop } from '../src/frameloop.ts';

function countBluePixelsInRegion(
  rgba: Uint8Array,
  imgWidth: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number
): number {
  let count = 0;
  for (let y = Math.max(0, Math.floor(y0)); y < Math.floor(y1); y++) {
    for (let x = Math.max(0, Math.floor(x0)); x < Math.floor(x1); x++) {
      const idx = (y * imgWidth + x) * 4;
      const r = rgba[idx] ?? 0;
      const b = rgba[idx + 2] ?? 0;
      const a = rgba[idx + 3] ?? 0;
      if (a > 128 && b > 180 && r < 90 && b > r + 100) {
        count++;
      }
    }
  }
  return count;
}

describe('SwiftUI Drawing (Canvas/Path), Grid Layout & Spring Animation (Unified Pipeline)', () => {
  test('VectorDrawList shapes render via Skia and 2-column grid + FrameLoop spring animate monotonically', async () => {
    let expanded = false;

    const buildScene = (): SceneNodeInput => ({
      type: 'View',
      testID: 'drawing-root',
      style: { width: 320, height: 360, backgroundColor: '#FFFFFF', padding: 16, gap: 16 },
      children: [
        {
          type: 'View',
          testID: 'vector-canvas',
          style: { width: 200, height: 100 },
          props: {
            vectorDrawList: {
              viewBox: { x: 0, y: 0, width: 200, height: 100 },
              ops: [
                { type: 'rect', x: 10, y: 10, width: 80, height: 80, rx: 12, ry: 12, paint: { fill: '#007AFF' } },
                { type: 'circle', cx: 150, cy: 50, r: 35, paint: { fill: '#007AFF' } },
              ],
            },
          },
        },
        {
          type: 'View',
          testID: 'grid-container',
          style: { width: 288, display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 },
          children: [0, 1, 2, 3].map((i) => ({
            type: 'View',
            testID: `grid-cell-${i}`,
            style: { width: 140, height: 48, backgroundColor: '#E5F0FF', borderRadius: 8 },
          })),
        },
        {
          type: 'View',
          testID: 'spring-box',
          spring: { stiffness: 180, damping: 18, mass: 1, precision: 0.01 },
          style: {
            width: 80,
            height: 40,
            backgroundColor: '#34C759',
            translateX: expanded ? 120 : 0,
          },
        },
      ],
    });

    const layout = computeLayout(buildScene(), { x: 0, y: 0, width: 320, height: 360 });
    const c0 = findByTestId(layout, 'grid-cell-0')!;
    const c1 = findByTestId(layout, 'grid-cell-1')!;
    const c2 = findByTestId(layout, 'grid-cell-2')!;
    expect(c1.modelRect.x).toBeGreaterThan(c0.modelRect.x + 100);
    expect(c1.modelRect.y).toBe(c0.modelRect.y);
    expect(c2.modelRect.y).toBeGreaterThan(c0.modelRect.y + 40);

    const rendered = await renderSceneWithSkia(layout, {
      width: 320,
      height: 360,
      scale: 1,
      backgroundColor: '#FFFFFF',
    });
    expect(countBluePixelsInRegion(rendered.rgba, 320, 16, 16, 216, 116)).toBeGreaterThan(3000);

    const loop = new FrameLoop({ renderRoot: buildScene });
    loop.step(0);
    expanded = true;
    const f1 = loop.step(16.67);
    const f5 = loop.step(16.67 * 4);
    const x1 = findByTestId(f1.scene, 'spring-box')!.presentationTransform.translateX;
    const x5 = findByTestId(f5.scene, 'spring-box')!.presentationTransform.translateX;
    expect(x1).toBeGreaterThan(0);
    expect(x5).toBeGreaterThan(x1);
  });
});
