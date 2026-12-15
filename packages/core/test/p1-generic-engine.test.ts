import { describe, expect, test } from 'bun:test';
import {
  computeLayout,
  getCanvasKit,
  lowerSwiftUIScene,
  makeContinuousRoundedRectPath,
  renderSceneWithSkia,
  type SwiftUIScenePayload,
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

  test('lowerSwiftUIScene generically lowers arbitrary non-Landmarks SwiftUI trees', () => {
    const payload: SwiftUIScenePayload = {
      sdk: 'OpenPeachSwiftUI',
      app: 'GenericNotesApp',
      root: {
        type: 'NavigationStack',
        navigationTitle: 'My Notes',
        children: [
          {
            type: 'List',
            children: [
              { type: 'Toggle', text: 'Pinned only', isOn: true },
              {
                type: 'NavigationLink',
                meta: { itemId: 'note-42' },
                children: [
                  {
                    type: 'HStack',
                    children: [
                      { type: 'Text', text: 'Architecture RFC' },
                      { type: 'Spacer' },
                      { type: 'Image', systemImage: 'star.fill', style: { color: '#FFCC00' } },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
    };

    const scene = lowerSwiftUIScene(payload, { width: 402, height: 874 });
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
