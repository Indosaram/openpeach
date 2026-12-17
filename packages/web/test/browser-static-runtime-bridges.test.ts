import { describe, expect, test } from 'bun:test';
import React from 'react';
import { resolveDevicePreset } from '../../core/src/index.ts';
import { Text, View } from '../../react-native/src/index.ts';
import { mockBridgeBus, resetMockBridgeBus } from '../../react-native/src/bridges/mock-bus.ts';
import {
  createBrowserReactNativeAppRuntime,
  createStaticSwiftWasmHostImports,
} from '../src/browser-runtime.ts';

function App() {
  return React.createElement(
    View as any,
    { testID: 'static-app-root', style: { flex: 1 } },
    React.createElement(Text as any, { testID: 'static-app-label' }, 'Static export')
  );
}

function collect(node: any, out: any[] = []): any[] {
  if (!node || typeof node !== 'object') return out;
  out.push(node);
  for (const child of node.children ?? []) collect(child, out);
  return out;
}

describe('static RN runtime device chrome', () => {
  test('builds status bar and gesture bar for the selected device, as flat scene nodes', async () => {
    const device = resolveDevicePreset('pixel-9');
    const rt = await createBrowserReactNativeAppRuntime({ appModule: { default: App }, device: device.id });
    try {
      const nodes = collect(rt.getSnapshot().scene);
      for (const node of nodes) expect(Array.isArray(node)).toBe(false);
      const ids = new Set(nodes.map((n) => n.testID));
      expect(ids.has('android-status-bar')).toBe(true);
      expect(ids.has('android-gesture-nav-bar')).toBe(true);
      expect(ids.has('ios-status-bar')).toBe(false);

      const gestureBar = nodes.find((n) => n.testID === 'android-gesture-nav-bar');
      expect(gestureBar.modelRect.y + gestureBar.modelRect.height).toBeCloseTo(
        device.height - device.homeIndicator.bottom,
        2
      );
    } finally {
      rt.destroy();
    }
  });
});

describe('static SwiftWasm host imports', () => {
  test('log every host call to MockBridgeBus as a well-formed entry', () => {
    resetMockBridgeBus();
    const imports = createStaticSwiftWasmHostImports('preview-a');
    expect(imports.db_exec()).toBe(0);
    expect(imports.ble_scan()).toBe(0);
    expect(imports.media_pick()).toBe(0);

    const log = mockBridgeBus.getCallLog();
    expect(log.map((e) => [e.module, e.method, e.status])).toEqual([
      ['storage', 'swiftdata.db_exec', 'ok'],
      ['ble', 'ble_scan', 'ok'],
      ['image-picker', 'media_pick', 'ok'],
    ]);
    expect(log[0]!.args).toEqual([{ previewId: 'preview-a' }]);
    expect(log[1]!.result).toEqual(mockBridgeBus.getState().blePeripherals);
  });
});
