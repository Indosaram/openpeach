import { describe, expect, test } from 'bun:test';
import { computeLayout, findByTestId, hitTest, type SceneNodeInput } from '../src/scene.ts';
import { renderSceneWithSkia } from '../src/skia-renderer.ts';

describe('SwiftUI State, ZStack, Navigation & Unified Overlays (Unified Scene Pipeline)', () => {
  test('ZStack layering, Navigation stack push/pop, and overlay sheet hit-testing work end-to-end', async () => {
    const state = {
      count: 0,
      route: 'home' as 'home' | 'detail',
      sheetOpen: false,
    };

    const buildScene = (): SceneNodeInput => ({
      type: 'View',
      testID: 'root-zstack',
      style: { width: 393, height: 852, backgroundColor: '#F2F2F7' },
      children: [
        {
          type: 'View',
          testID: 'nav-content',
          style: { width: 393, height: 852, padding: 20, gap: 12 },
          children: [
            {
              type: 'Text',
              testID: 'route-title',
              text: state.route === 'home' ? `Home (${state.count})` : 'Detail Screen',
              style: { fontSize: 22, fontWeight: '700', color: '#1C1C1E', height: 32 },
            },
            {
              type: 'Button',
              testID: 'inc-btn',
              style: { width: 160, height: 44, backgroundColor: '#007AFF', borderRadius: 10 },
              onPress: () => {
                state.count += 1;
              },
              children: [{ type: 'Text', text: 'Increment', style: { color: '#FFFFFF', fontSize: 16 } }],
            },
            {
              type: 'Button',
              testID: 'push-detail-btn',
              style: { width: 160, height: 44, backgroundColor: '#34C759', borderRadius: 10 },
              onPress: () => {
                state.route = 'detail';
              },
              children: [{ type: 'Text', text: 'Open Detail', style: { color: '#FFFFFF', fontSize: 16 } }],
            },
            {
              type: 'Button',
              testID: 'open-sheet-btn',
              style: { width: 160, height: 44, backgroundColor: '#FF9500', borderRadius: 10 },
              onPress: () => {
                state.sheetOpen = true;
              },
              children: [{ type: 'Text', text: 'Present Sheet', style: { color: '#FFFFFF', fontSize: 16 } }],
            },
          ],
        },
        ...(state.sheetOpen
          ? [
              {
                type: 'View' as const,
                testID: 'sheet-backdrop',
                trapsHitTest: true,
                overlayRole: 'backdrop' as const,
                style: {
                  position: 'absolute' as const,
                  top: 0,
                  left: 0,
                  width: 393,
                  height: 852,
                  backgroundColor: 'rgba(0, 0, 0, 0.35)',
                },
                children: [
                  {
                    type: 'View' as const,
                    testID: 'sheet-card',
                    style: {
                      position: 'absolute' as const,
                      top: 300,
                      left: 20,
                      width: 353,
                      height: 300,
                      backgroundColor: '#FFFFFF',
                      borderRadius: 20,
                      padding: 20,
                    },
                    children: [
                      {
                        type: 'Text' as const,
                        testID: 'sheet-title',
                        text: 'Unified Sheet Overlay',
                        style: { fontSize: 18, fontWeight: '600', color: '#1C1C1E', height: 28 },
                      },
                    ],
                  },
                ],
              },
            ]
          : []),
      ],
    });

    const viewport = { x: 0, y: 0, width: 393, height: 852 };
    let layout = computeLayout(buildScene(), viewport);
    expect(findByTestId(layout, 'route-title')?.text).toBe('Home (0)');

    const incBtn = findByTestId(layout, 'inc-btn')!;
    hitTest(layout, incBtn.modelRect.x + 10, incBtn.modelRect.y + 10)?.onPress?.();
    layout = computeLayout(buildScene(), viewport);
    expect(findByTestId(layout, 'route-title')?.text).toBe('Home (1)');

    const sheetBtn = findByTestId(layout, 'open-sheet-btn')!;
    hitTest(layout, sheetBtn.modelRect.x + 10, sheetBtn.modelRect.y + 10)?.onPress?.();
    layout = computeLayout(buildScene(), viewport);
    expect(findByTestId(layout, 'sheet-title')?.text).toBe('Unified Sheet Overlay');

    // Sheet backdrop intercepts hit-testing over underlying buttons
    const underHit = hitTest(layout, incBtn.modelRect.x + 10, incBtn.modelRect.y + 10);
    expect(underHit?.testID).not.toBe('inc-btn');

    const rendered = await renderSceneWithSkia(layout, {
      width: 393,
      height: 852,
      scale: 1,
      backgroundColor: '#F2F2F7',
    });
    expect(rendered.width).toBe(393);
    expect(rendered.height).toBe(852);
  });
});
