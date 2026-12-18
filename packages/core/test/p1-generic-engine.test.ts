import { describe, expect, test } from 'bun:test';
import {
  computeLayout,
  getCanvasKit,
  makeContinuousRoundedRectPath,
  renderSceneWithSkia,
  type SceneNodeInput,
} from '../src/index.ts';
import { layoutReactNativeScene } from '../../react-native/src/rn-layout.ts';

describe('P1 — Universal SwiftUI / RN Layout & Continuous Squircle Engine', () => {
  test('computeLayout handles proportional flex, justifyContent, alignItems, and position:absolute', () => {
    const laid = computeLayout(
      {
        type: 'View',
        style: { width: 300, height: 600, flexDirection: 'column', alignItems: 'center' },
        children: [
          { type: 'View', testID: 'flex-top', style: { flex: 1, width: 200 } },
          { type: 'View', testID: 'flex-bottom', style: { flex: 2, width: 100 } },
          {
            type: 'View',
            testID: 'abs-badge',
            style: { position: 'absolute', right: 12, top: 16, width: 40, height: 24 },
          },
        ],
      },
      { x: 0, y: 0, width: 300, height: 600 }
    );

    const top = laid.children.find((c) => c.testID === 'flex-top')!;
    const bottom = laid.children.find((c) => c.testID === 'flex-bottom')!;
    const badge = laid.children.find((c) => c.testID === 'abs-badge')!;

    expect(top.modelRect.height).toBeCloseTo(200, 1);
    expect(top.modelRect.x).toBeCloseTo(50, 1);
    expect(bottom.modelRect.height).toBeCloseTo(400, 1);
    expect(bottom.modelRect.y).toBeCloseTo(200, 1);
    expect(bottom.modelRect.x).toBeCloseTo(100, 1);
    expect(badge.modelRect).toEqual({ x: 248, y: 16, width: 40, height: 24 });
  });

  test('makeContinuousRoundedRectPath builds valid iOS continuous squircle SkPath and renders via Skia', async () => {
    const ck = await getCanvasKit();
    const squircle = makeContinuousRoundedRectPath(ck, 0, 0, 200, 120, 26);
    expect(squircle).not.toBeNull();
    const bounds = squircle!.computeTightBounds();
    expect(bounds[0]).toBeCloseTo(0, 1);
    expect(bounds[1]).toBeCloseTo(0, 1);
    expect(bounds[2]).toBeCloseTo(200, 1);
    expect(bounds[3]).toBeCloseTo(120, 1);
    squircle!.delete();

    const layout = computeLayout(
      {
        type: 'View',
        style: {
          width: 200,
          height: 120,
          borderRadius: 26,
          cornerCurve: 'continuous',
          backgroundColor: '#007AFF',
        },
      },
      { x: 0, y: 0, width: 200, height: 120 }
    );
    const rendered = await renderSceneWithSkia(layout, {
      width: 200,
      height: 120,
      scale: 2,
      backgroundColor: '#FFFFFF',
    });
    expect(rendered.rgba.byteLength).toBe(400 * 240 * 4);
    expect(rendered.png.byteLength).toBeGreaterThan(200);
  });

  test('computeLayout generically lays out arbitrary non-Landmarks SceneNodeInput trees with continuous corners', () => {
    const scene: SceneNodeInput = {
      type: 'View',
      testID: 'generic-notes-root',
      style: { width: 402, height: 874, backgroundColor: '#F2F2F7', flexDirection: 'column', padding: 16 },
      children: [
        { type: 'Text', text: 'My Notes', style: { fontSize: 34, fontWeight: '700', color: '#000000' } },
        {
          type: 'View',
          testID: 'notes-card',
          style: { backgroundColor: '#FFFFFF', borderRadius: 12, cornerCurve: 'continuous', padding: 12, gap: 8 },
          children: [
            { type: 'Text', text: 'Pinned only', style: { fontSize: 17, color: '#000000' } },
            { type: 'Text', text: 'Architecture RFC', style: { fontSize: 17, color: '#000000' } },
          ],
        },
      ],
    };

    const laid = computeLayout(scene, { x: 0, y: 0, width: 402, height: 874 });
    expect(laid.modelRect.width).toBe(402);
    expect(laid.modelRect.height).toBe(874);
    const json = JSON.stringify(laid);
    expect(json).toContain('My Notes');
    expect(json).toContain('Pinned only');
    expect(json).toContain('Architecture RFC');
    expect(json).toContain('"cornerCurve":"continuous"');
  });

  test('layoutReactNativeScene generically lays out arbitrary RN trees with shared iOS status bar', () => {
    const rnLayout = layoutReactNativeScene(
      {
        type: 'View',
        style: { flex: 1, backgroundColor: '#111827', alignItems: 'center', justifyContent: 'center' },
        children: [
          {
            type: 'View',
            testID: 'card',
            style: { width: 280, height: 140, borderRadius: 20, backgroundColor: '#1F2937' },
            children: [{ type: 'Text', text: 'Generic RN App', style: { color: '#FFFFFF', fontSize: 18 } }],
          },
        ],
      },
      { width: 402, height: 874, backgroundColor: '#111827', statusBarStyle: 'light' }
    );
    expect(rnLayout.modelRect).toEqual({ x: 0, y: 0, width: 402, height: 874 });
    expect(rnLayout.children.some((c) => c.testID === 'ios-status-bar')).toBe(true);
  });
});
