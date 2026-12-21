import { afterEach, describe, expect, test } from 'bun:test';
import { createBrowserC3DemoRuntime } from '../src/browser-runtime.ts';
import { resetMockBridgeBus } from '../../react-native/src/runtime/mock-bus.ts';
import { AsyncStorage, SecureStore } from '../../react-native/src/runtime/storage.ts';

const NOTE_KEY = 'c3:persisted-note';
const TOKEN_KEY = 'c3_persisted_token';

describe('C3 demo runtime storage buttons', () => {
  afterEach(async () => {
    await AsyncStorage.removeItem(NOTE_KEY);
    await SecureStore.deleteItemAsync(TOKEN_KEY);
    resetMockBridgeBus();
  });

  test('clear issued after save wins in both storage and the status line', async () => {
    resetMockBridgeBus();
    const runtime = await createBrowserC3DemoRuntime();

    await Promise.all([runtime.saveDemoStorage(), runtime.clearDemoStorage()]);

    const state = runtime.render().state;
    expect(await AsyncStorage.getItem(NOTE_KEY)).toBeNull();
    expect(await SecureStore.getItemAsync(TOKEN_KEY)).toBeNull();
    expect(state.storageStatusText).toBe('Cleared');
    expect(state.asyncStorageValue).toBeNull();
    expect(state.secureStoreValue).toBeNull();
    runtime.dispose();
  });

  test('save issued after clear wins in both storage and the status line', async () => {
    resetMockBridgeBus();
    const runtime = await createBrowserC3DemoRuntime();

    await Promise.all([runtime.clearDemoStorage(), runtime.saveDemoStorage()]);

    const state = runtime.render().state;
    expect(await AsyncStorage.getItem(NOTE_KEY)).toBe('openpeach-c3-note-v1');
    expect(await SecureStore.getItemAsync(TOKEN_KEY)).toBe('sec-token-4242');
    expect(state.storageStatusText).toBe('Saved');
    expect(state.asyncStorageValue).toBe('openpeach-c3-note-v1');
    expect(state.secureStoreValue).toBe('sec-token-4242');
    runtime.dispose();
  });
});
