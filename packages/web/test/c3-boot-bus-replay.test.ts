import { afterEach, describe, expect, test } from 'bun:test';
import { createBrowserC3DemoRuntime } from '../src/browser-runtime.ts';
import { mockBridgeBus, resetMockBridgeBus } from '../../react-native/src/runtime/mock-bus.ts';

describe('C3 demo runtime boot vs bridge bus', () => {
  afterEach(() => {
    resetMockBridgeBus();
  });

  test('a location deny issued while the runtime boots is not lost', async () => {
    resetMockBridgeBus();
    const stopDenying = mockBridgeBus.onCallLog((entry) => {
      if (entry.method === 'requestForegroundPermissionsAsync') {
        mockBridgeBus.setPermission('location', 'denied');
      }
    });
    const runtime = await createBrowserC3DemoRuntime();
    stopDenying();
    await new Promise((resolve) => setImmediate(resolve));

    const state = runtime.render().state;
    expect(mockBridgeBus.getPermission('location')).toBe('denied');
    expect(state.locationPermission).toBe('denied');
    expect(state.locationError).toBe('Location permission denied');
    runtime.dispose();
  });
});
