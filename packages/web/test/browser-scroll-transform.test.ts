import { describe, expect, test } from 'bun:test';
import React from 'react';
import { Pressable, Text, View } from '../../react-native/src/index.ts';
import { createBrowserC1ShowcaseRuntime, createBrowserReactNativeAppRuntime } from '../src/browser-runtime.ts';

function findByTestID(node: any, testID: string): any | null {
  if (!node || typeof node !== 'object') return null;
  if (node.testID === testID) return node;
  for (const child of node.children ?? []) {
    const hit = findByTestID(child, testID);
    if (hit) return hit;
  }
  return null;
}

function findA11y(node: any, testID: string): any | null {
  if (!node) return null;
  if (node.testID === testID) return node;
  for (const child of node.children ?? []) {
    const hit = findA11y(child, testID);
    if (hit) return hit;
  }
  return null;
}

describe('browser runtime scroll offsets reach the presented scene', () => {
  test('React Native app content scrolls on screen and taps follow it', async () => {
    let pressed = 0;
    function App() {
      return React.createElement(
        View as any,
        { style: { height: 3000 } },
        React.createElement(View as any, { testID: 'spacer', style: { height: 600 } }),
        React.createElement(
          Pressable as any,
          { testID: 'target', onPress: () => pressed++, style: { height: 80 } },
          React.createElement(Text as any, null, 'Target')
        )
      );
    }
    const rt = await createBrowserReactNativeAppRuntime({ appModule: { default: App } });
    const before = findA11y(rt.getSnapshot().accessibilityTree, 'target').bounds;
    const scrolled = rt.scrollBy(200);
    const content = findByTestID(scrolled.scene, 'static-rn-scroll-content');
    const scrollY = -content.presentationTransform.translateY;
    expect(scrollY).toBeGreaterThan(0);

    const after = findA11y(scrolled.accessibilityTree, 'target').bounds;
    expect(after.y).toBe(before.y - scrollY);

    rt.tap(after.x + after.width / 2, after.y + after.height / 2);
    expect(pressed).toBe(1);
    rt.destroy();
  });

  test('C1 list scroll is applied once (scrollOffset), not again by the inner content', async () => {
    const rt = await createBrowserC1ShowcaseRuntime();
    const scrolled = rt.scrollBy(240);
    const list = findByTestID(scrolled.scene, 'c1-flatlist');
    const inner = findByTestID(scrolled.scene, 'c1-flatlist-inner');
    expect(list.scrollOffset).toBeGreaterThan(0);
    expect(inner.presentationTransform.translateY).toBe(0);
    expect(inner.modelRect.y).toBeCloseTo(list.modelRect.y - list.scrollOffset, 2);
  });
});
