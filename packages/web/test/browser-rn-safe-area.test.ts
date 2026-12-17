import { describe, expect, test } from 'bun:test';
import React from 'react';
import { resolveDevicePreset } from '../../core/src/index.ts';
import { SafeAreaView, Text, useWindowDimensions } from '../../react-native/src/index.ts';
import { createBrowserReactNativeAppRuntime, createBrowserScrollController } from '../src/browser-runtime.ts';

function SafeApp() {
  return React.createElement(
    SafeAreaView as any,
    { testID: 'safe-root', style: { flex: 1 } },
    React.createElement(Text as any, { testID: 'safe-child' }, 'Inside safe area')
  );
}

function findByTestID(node: any, testID: string): any | null {
  if (!node || typeof node !== 'object') return null;
  if (node.testID === testID) return node;
  for (const child of node.children ?? []) {
    const hit = findByTestID(child, testID);
    if (hit) return hit;
  }
  return null;
}

function safeRootPaddingTop(scene: any): number {
  const safeRoot = findByTestID(scene, 'safe-root');
  const child = findByTestID(scene, 'safe-child');
  expect(safeRoot).not.toBeNull();
  expect(child).not.toBeNull();
  return child.modelRect.y - safeRoot.modelRect.y;
}

describe('browser React Native runtime SafeAreaView insets', () => {
  test('uses the selected device safeArea and remounts with new insets on setDevice', async () => {
    const rt = await createBrowserReactNativeAppRuntime({ appModule: { default: SafeApp }, device: 'ipad-pro-11' });
    expect(safeRootPaddingTop(rt.getSnapshot().scene)).toBe(resolveDevicePreset('ipad-pro-11').safeArea.top);

    const switched = rt.setDevice('iphone-17-pro');
    expect(safeRootPaddingTop(switched.scene)).toBe(resolveDevicePreset('iphone-17-pro').safeArea.top);
    rt.destroy();
  });

  test('scroll controller default viewport is the default device preset height', () => {
    expect(createBrowserScrollController().getState().viewportSize).toBe(resolveDevicePreset().height);
  });

  test('useWindowDimensions reports the selected device and follows setDevice', async () => {
    function SizeApp() {
      const { width, height } = useWindowDimensions();
      return React.createElement(Text as any, { testID: 'size' }, `${width}x${height}`);
    }
    const sizeText = (scene: any) => findByTestID(scene, 'size').text;
    const tablet = resolveDevicePreset('ipad-pro-11');
    const rt = await createBrowserReactNativeAppRuntime({ appModule: { default: SizeApp }, device: 'ipad-pro-11' });
    expect(sizeText(rt.getSnapshot().scene)).toBe(`${tablet.width}x${tablet.height}`);

    const pixel = resolveDevicePreset('pixel-9');
    expect(sizeText(rt.setDevice('pixel-9').scene)).toBe(`${pixel.width}x${pixel.height}`);
    rt.destroy();
  });
});
