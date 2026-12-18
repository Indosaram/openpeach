import { describe, expect, test } from 'bun:test';
import React from 'react';
import { resolveDevicePreset } from '../../core/src/index.ts';
import { OP_COMMIT } from '../../core/src/scene-commit-format.ts';
import { instantiateSwiftWasmApp } from '../../core/src/swiftwasm-runtime.ts';
import { Text, View } from '../../react-native/src/index.ts';
import { mockBridgeBus, resetMockBridgeBus } from '../../react-native/src/runtime/mock-bus.ts';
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

  test('leave framework imports to the runtime, so op_commit still reaches the scene', async () => {
    const handle = await instantiateSwiftWasmApp({
      wasmBytes: emptyCommitModule(),
      hostImports: createStaticSwiftWasmHostImports('preview-a'),
    });
    handle.runLoopTick();
    expect(handle.getCommitApplier().sequence).toBe(7);
  });
});

/** A wasm module whose `op_run_loop_tick` sends one empty OPCM commit (sequence 7) through `openpeach_host.op_commit`. */
function emptyCommitModule(): Uint8Array {
  const u16 = (n: number) => [n & 0xff, n >>> 8];
  const u32 = (n: number) => [...u16(n & 0xffff), ...u16(n >>> 16)];
  const name = (s: string) => [s.length, ...new TextEncoder().encode(s)];
  const section = (id: number, body: number[]) => [id, body.length, ...body];
  const commit = [
    ...u32(OP_COMMIT.MAGIC),
    ...u16(OP_COMMIT.VERSION_MAJOR),
    ...u16(OP_COMMIT.VERSION_MINOR),
    ...u32(OP_COMMIT.HEADER_SIZE),
    ...u32(OP_COMMIT.HEADER_SIZE),
    ...u32(0),
    ...u32(7),
  ];
  const tickBody = [0x00, 0x41, 0x00, 0x41, commit.length, 0x10, 0x00, 0x1a, 0x0b];
  return new Uint8Array([
    0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
    ...section(1, [0x02, 0x60, 0x02, 0x7f, 0x7f, 0x01, 0x7f, 0x60, 0x00, 0x00]),
    ...section(2, [0x01, ...name('openpeach_host'), ...name('op_commit'), 0x00, 0x00]),
    ...section(3, [0x01, 0x01]),
    ...section(5, [0x01, 0x00, 0x01]),
    ...section(7, [0x02, ...name('memory'), 0x02, 0x00, ...name('op_run_loop_tick'), 0x00, 0x01]),
    ...section(10, [0x01, tickBody.length, ...tickBody]),
    ...section(11, [0x01, 0x00, 0x41, 0x00, 0x0b, commit.length, ...commit]),
  ]);
}
