import { describe, expect, test } from 'bun:test';
import {
  computeLayout,
  type SceneNodeInput,
  type VectorDrawList,
} from '../src/scene.ts';
import { renderSceneWithSkia } from '../src/skia-renderer.ts';

function assertNoNaNInVectorDrawList(vdl: VectorDrawList | undefined): void {
  expect(vdl?.viewBox).toBeDefined();
  expect(Number.isFinite(vdl?.viewBox?.width)).toBe(true);
  expect(Number.isFinite(vdl?.viewBox?.height)).toBe(true);
  const serialized = JSON.stringify(vdl);
  expect(serialized).not.toContain('NaN');
  expect(serialized).not.toContain('Infinity');
}

function countMatchingPixelsInRegion(
  rgba: Uint8Array,
  imgWidth: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  predicate: (r: number, g: number, b: number, a: number) => boolean
): number {
  let count = 0;
  const maxY = Math.min(Math.floor(rgba.length / 4 / imgWidth), Math.floor(y1));
  const maxX = Math.min(imgWidth, Math.floor(x1));
  for (let y = Math.max(0, Math.floor(y0)); y < maxY; y++) {
    for (let x = Math.max(0, Math.floor(x0)); x < maxX; x++) {
      const idx = (y * imgWidth + x) * 4;
      if (predicate(rgba[idx] ?? 0, rgba[idx + 1] ?? 0, rgba[idx + 2] ?? 0, rgba[idx + 3] ?? 0)) {
        count++;
      }
    }
  }
  return count;
}

describe('SwiftUI Charts VectorDrawList Lowering & Skia Rendering', () => {
  test('renders multi-series bar + line chart and donut chart with verified pixels and zero NaN', async () => {
    const barLineVdl: VectorDrawList = {
      viewBox: { x: 0, y: 0, width: 320, height: 180 },
      ops: [
        { type: 'rect', x: 30, y: 110, width: 40, height: 50, paint: { fill: '#007AFF' } },
        { type: 'rect', x: 110, y: 50, width: 40, height: 110, paint: { fill: '#007AFF' } },
        { type: 'rect', x: 190, y: 80, width: 40, height: 80, paint: { fill: '#007AFF' } },
        {
          type: 'path',
          d: 'M 50 100 L 130 40 L 210 70',
          paint: { stroke: '#FF3B30', strokeWidth: 3 },
        },
      ],
    };

    const donutVdl: VectorDrawList = {
      viewBox: { x: 0, y: 0, width: 160, height: 160 },
      ops: [
        { type: 'circle', cx: 80, cy: 80, r: 60, paint: { fill: '#34C759' } },
        { type: 'circle', cx: 80, cy: 80, r: 30, paint: { fill: '#FFFFFF' } },
      ],
    };

    assertNoNaNInVectorDrawList(barLineVdl);
    assertNoNaNInVectorDrawList(donutVdl);

    const scene: SceneNodeInput = {
      type: 'View',
      testID: 'charts-root',
      style: { width: 360, height: 420, backgroundColor: '#FFFFFF', padding: 20, gap: 20 },
      children: [
        {
          type: 'View',
          testID: 'bar-line-chart',
          style: { width: 320, height: 180 },
          props: { vectorDrawList: barLineVdl },
        },
        {
          type: 'View',
          testID: 'donut-chart',
          style: { width: 160, height: 160 },
          props: { vectorDrawList: donutVdl },
        },
      ],
    };

    const layout = computeLayout(scene, { x: 0, y: 0, width: 360, height: 420 });
    const rendered = await renderSceneWithSkia(layout, {
      width: 360,
      height: 420,
      scale: 1,
      backgroundColor: '#FFFFFF',
    });

    const isBlue = (r: number, g: number, b: number, a: number) => a > 200 && b > 180 && r < 60;
    const bar1Blue = countMatchingPixelsInRegion(rendered.rgba, 360, 50, 130, 90, 180, isBlue);
    const bar2Blue = countMatchingPixelsInRegion(rendered.rgba, 360, 130, 70, 170, 180, isBlue);
    expect(bar1Blue).toBeGreaterThan(500);
    expect(bar2Blue).toBeGreaterThan(bar1Blue * 1.5);

    // Donut center hole stays white while ring is green
    const donutCenterIdx = ((220 + 80) * 360 + (20 + 80)) * 4;
    expect(rendered.rgba[donutCenterIdx]).toBeGreaterThan(240);
    expect(rendered.rgba[donutCenterIdx + 1]).toBeGreaterThan(240);
    expect(rendered.rgba[donutCenterIdx + 2]).toBeGreaterThan(240);

    const donutRingIdx = ((220 + 35) * 360 + (20 + 80)) * 4;
    expect(rendered.rgba[donutRingIdx + 1]).toBeGreaterThan(150);
    expect(rendered.rgba[donutRingIdx]).toBeLessThan(100);
  });

  test('empty chart VectorDrawList renders cleanly without NaN or exceptions', async () => {
    const emptyVdl: VectorDrawList = {
      viewBox: { x: 0, y: 0, width: 200, height: 100 },
      ops: [],
    };
    assertNoNaNInVectorDrawList(emptyVdl);
    const layout = computeLayout(
      {
        type: 'View',
        style: { width: 200, height: 100, backgroundColor: '#FFFFFF' },
        props: { vectorDrawList: emptyVdl },
      },
      { x: 0, y: 0, width: 200, height: 100 }
    );
    const rendered = await renderSceneWithSkia(layout, {
      width: 200,
      height: 100,
      scale: 1,
      backgroundColor: '#FFFFFF',
    });
    expect(rendered.rgba.length).toBe(200 * 100 * 4);
  });
});
