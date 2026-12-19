import { afterEach, describe, expect, test } from 'bun:test';
import { createBrowserC3DemoRuntime } from '../src/browser-runtime.ts';
import { mockBridgeBus, resetMockBridgeBus } from '../../react-native/src/runtime/mock-bus.ts';

function drainMicrotasks(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

describe('C3 demo runtime location permission sync', () => {
  afterEach(() => {
    resetMockBridgeBus();
  });

  test('a deny reverted to granted in the same tick leaves no location error', async () => {
    resetMockBridgeBus();
    const runtime = await createBrowserC3DemoRuntime();

    mockBridgeBus.setPermission('location', 'denied');
    mockBridgeBus.setPermission('location', 'granted');
    await drainMicrotasks();

    const state = runtime.render().state;
    expect(state.locationPermission).toBe('granted');
    expect(state.locationError).toBeNull();
    runtime.dispose();
  });

  test('a deny followed by a bus reset in the same tick leaves no location error', async () => {
    resetMockBridgeBus();
    const runtime = await createBrowserC3DemoRuntime();

    mockBridgeBus.setPermission('location', 'denied');
    resetMockBridgeBus();
    await drainMicrotasks();

    const state = runtime.render().state;
    expect(state.locationPermission).toBe('undetermined');
    expect(state.locationError).toBeNull();
    runtime.dispose();
  });
});
