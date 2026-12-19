import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import React from 'react';
import { afterEach, describe, expect, test } from 'bun:test';
import {
  bundleReactNativeApp,
  createFabricRoot as createOpenPeachRoot,
  renderFabricRoot as renderRoot,
  type SceneNode,
} from '../src/index.ts';
import AsyncStorageDefault, {
  AsyncStorage,
  MMKV,
  SecureStore,
  SecureStoreInvalidKeyError,
  clear,
  configureStorageBridges,
  createStorageBridges,
  deleteItemAsync,
  getAllKeys,
  getItem,
  getItemAsync,
  isAvailableAsync,
  mergeItem,
  multiGet,
  multiRemove,
  useMMKVBoolean,
  useMMKVNumber,
  useMMKVString,
  multiSet,
  reloadStorageBridges,
  removeItem,
  resetStorageBridges,
  setItem,
  setItemAsync,
} from '../src/runtime/storage.ts';

function findNode(
  node: SceneNode | null | undefined,
  predicate: (n: SceneNode) => boolean
): SceneNode | null {
  if (!node) return null;
  if (predicate(node)) return node;
  for (const child of node.children ?? []) {
    const hit = findNode(child, predicate);
    if (hit) return hit;
  }
  return null;
}

afterEach(async () => {
  await resetStorageBridges();
});

describe('Todo 12: AsyncStorage and expo-secure-store Web/Bun bridges', () => {
  test('AsyncStorage supports full contract via both default and named exports', async () => {
    expect(AsyncStorageDefault).toBe(AsyncStorage);
    expect(await AsyncStorage.getItem('missing')).toBeNull();

    await AsyncStorage.setItem('theme', 'dark');
    expect(await getItem('theme')).toBe('dark');

    await setItem('profile', JSON.stringify({ name: 'Ada', prefs: { dark: false, size: 14 } }));
    await mergeItem('profile', JSON.stringify({ prefs: { dark: true }, role: 'admin' }));
    const merged = JSON.parse((await AsyncStorage.getItem('profile')) ?? '{}');
    expect(merged).toEqual({
      name: 'Ada',
      prefs: { dark: true, size: 14 },
      role: 'admin',
    });

    await multiSet([
      ['k1', 'v1'],
      ['k2', 'v2'],
      ['k3', 'v3'],
    ]);

    const pairs = await multiGet(['theme', 'k1', 'k2', 'absent']);
    expect(pairs).toEqual([
      ['theme', 'dark'],
      ['k1', 'v1'],
      ['k2', 'v2'],
      ['absent', null],
    ]);

    const keys = await getAllKeys();
    expect([...keys].sort()).toEqual(['k1', 'k2', 'k3', 'profile', 'theme']);

    await removeItem('k1');
    expect(await AsyncStorage.getItem('k1')).toBeNull();

    await multiRemove(['k2', 'k3']);
    expect([...(await AsyncStorage.getAllKeys())].sort()).toEqual(['profile', 'theme']);

    await clear();
    expect(await AsyncStorage.getAllKeys()).toEqual([]);
    expect(await AsyncStorage.getItem('theme')).toBeNull();
  });

  test('AsyncStorage supports optional callback signatures', async () => {
    let setErr: Error | null | undefined = new Error('not called');
    await AsyncStorage.setItem('cb-key', 'cb-val', (err) => {
      setErr = err;
    });
    expect(setErr).toBeNull();

    let gotVal: string | null | undefined;
    await AsyncStorage.getItem('cb-key', (err, result) => {
      expect(err).toBeNull();
      gotVal = result;
    });
    expect(gotVal).toBe('cb-val');
  });

  test('SecureStore happy path, keychainService scoping, and AsyncStorage isolation', async () => {
    expect(await isAvailableAsync()).toBe(true);
    expect(await SecureStore.isAvailableAsync()).toBe(true);
    expect(await getItemAsync('token')).toBeNull();

    await setItemAsync('token', 'abc');
    expect(await SecureStore.getItemAsync('token')).toBe('abc');

    // Valid punctuation characters: ".", "-", "_"
    await SecureStore.setItemAsync('auth.refresh-token_v2', 'xyz-123');
    expect(await SecureStore.getItemAsync('auth.refresh-token_v2')).toBe('xyz-123');

    // Scoped by keychainService
    await SecureStore.setItemAsync('token', 'service-b-secret', { keychainService: 'svc-b' });
    expect(await SecureStore.getItemAsync('token')).toBe('abc');
    expect(await SecureStore.getItemAsync('token', { keychainService: 'svc-b' })).toBe(
      'service-b-secret'
    );

    // AsyncStorage.clear() and getAllKeys() must NOT touch or leak SecureStore entries
    await AsyncStorage.setItem('theme', 'dark');
    expect(await AsyncStorage.getAllKeys()).toEqual(['theme']);
    await AsyncStorage.clear();
    expect(await SecureStore.getItemAsync('token')).toBe('abc');

    await deleteItemAsync('token');
    expect(await SecureStore.getItemAsync('token')).toBeNull();
    expect(await SecureStore.getItemAsync('token', { keychainService: 'svc-b' })).toBe(
      'service-b-secret'
    );
  });

  test('SecureStore rejects empty and invalid keys with standard invalid-key error', async () => {
    const invalidKeys = ['', 'has space', 'slash/key', 'colon:key', 'at@sign', 'tab\tkey'];

    for (const badKey of invalidKeys) {
      await expect(SecureStore.setItemAsync(badKey, 'x')).rejects.toThrow(
        /Invalid key provided to SecureStore/i
      );
      await expect(SecureStore.getItemAsync(badKey)).rejects.toThrow(
        /Invalid key provided to SecureStore/i
      );
      await expect(SecureStore.deleteItemAsync(badKey)).rejects.toThrow(
        /Invalid key provided to SecureStore/i
      );
    }

    try {
      await SecureStore.setItemAsync('', 'x');
      throw new Error('Expected SecureStore.setItemAsync("", "x") to reject');
    } catch (err) {
      expect(err).toBeInstanceOf(SecureStoreInvalidKeyError);
      expect((err as Error).message).toContain(
        'Invalid key provided to SecureStore'
      );
    }
  });

  test('AsyncStorage and SecureStore persist across simulated reload via temp-file backend', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-storage-test-'));
    const persistPath = path.join(tmpDir, 'storage-state.json');

    try {
      await configureStorageBridges({ persistPath });

      await AsyncStorage.setItem('theme', 'dark');
      await AsyncStorage.multiSet([
        ['lang', 'ko'],
        ['onboarding', 'done'],
      ]);
      await SecureStore.setItemAsync('token', 'abc');

      // 1. Fresh isolated bridge instance pointed at the same persistence file (simulated reload)
      const freshInstance = createStorageBridges({ persistPath });
      expect(await freshInstance.AsyncStorage.getItem('theme')).toBe('dark');
      expect(await freshInstance.AsyncStorage.multiGet(['theme', 'lang', 'onboarding'])).toEqual([
        ['theme', 'dark'],
        ['lang', 'ko'],
        ['onboarding', 'done'],
      ]);
      expect(await freshInstance.SecureStore.getItemAsync('token')).toBe('abc');

      // 2. Singleton in-place reload clears memory cache and rehydrates from disk
      await reloadStorageBridges();
      expect(await AsyncStorage.getItem('theme')).toBe('dark');
      expect(await SecureStore.getItemAsync('token')).toBe('abc');

      // 3. resetStorageBridges() deterministically wipes state
      await resetStorageBridges();
      expect(await AsyncStorage.getItem('theme')).toBeNull();
      expect(await SecureStore.getItemAsync('token')).toBeNull();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test('Browser localStorage backend persists across fresh instances and isolates app prefixes', async () => {
    const backingMap = new Map<string, string>();
    backingMap.set('unrelated-app-key', 'keep-me');

    const mockLocalStorage: Storage = {
      get length() {
        return backingMap.size;
      },
      clear() {
        backingMap.clear();
      },
      getItem(key: string) {
        return backingMap.has(key) ? backingMap.get(key)! : null;
      },
      key(index: number) {
        return Array.from(backingMap.keys())[index] ?? null;
      },
      removeItem(key: string) {
        backingMap.delete(key);
      },
      setItem(key: string, value: string) {
        backingMap.set(key, String(value));
      },
    };

    const g = globalThis as unknown as { localStorage?: Storage };
    const prevLocalStorage = g.localStorage;
    g.localStorage = mockLocalStorage;

    try {
      const first = createStorageBridges({ mode: 'localStorage' });
      await first.AsyncStorage.setItem('theme', 'dark');
      await first.SecureStore.setItemAsync('token', 'abc');

      // Fresh instance simulating browser page reload
      const reloaded = createStorageBridges({ mode: 'localStorage' });
      expect(await reloaded.AsyncStorage.getItem('theme')).toBe('dark');
      expect(await reloaded.SecureStore.getItemAsync('token')).toBe('abc');
      expect(await reloaded.AsyncStorage.getAllKeys()).toEqual(['theme']);

      // Clearing AsyncStorage preserves unrelated keys and SecureStore
      await reloaded.AsyncStorage.clear();
      expect(backingMap.get('unrelated-app-key')).toBe('keep-me');
      expect(await reloaded.SecureStore.getItemAsync('token')).toBe('abc');
    } finally {
      if (prevLocalStorage === undefined) {
        delete g.localStorage;
      } else {
        g.localStorage = prevLocalStorage;
      }
    }
  });

  test('Bundler resolves @react-native-async-storage/async-storage and expo-secure-store in RN component', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-rn-storage-bundle-'));
    const entryPath = path.join(tmpDir, 'App.tsx');

    const appSource = `
      import React, { useEffect, useState } from 'react';
      import { View, Text } from 'react-native';
      import AsyncStorage, { getAllKeys, multiGet } from '@react-native-async-storage/async-storage';
      import * as SecureStore from 'expo-secure-store';

      export async function persistAndRead() {
        await AsyncStorage.setItem('theme', 'dark');
        await AsyncStorage.setItem('locale', 'en-US');
        await SecureStore.setItemAsync('token', 'abc');
        const pairs = await multiGet(['theme', 'locale']);
        const keys = await getAllKeys();
        const token = await SecureStore.getItemAsync('token');
        const available = await SecureStore.isAvailableAsync();
        return { pairs, keys, token, available };
      }

      export async function triggerInvalidKey() {
        return SecureStore.setItemAsync('', 'x');
      }

      export default function StorageDemoApp({ theme = 'light', token = '' }: { theme?: string; token?: string }) {
        const [label, setLabel] = useState(\`\${theme}:\${token}\`);
        useEffect(() => {
          setLabel(\`\${theme}:\${token}\`);
        }, [theme, token]);
        return (
          <View testID="storage-root">
            <Text testID="storage-summary">{label}</Text>
          </View>
        );
      }
    `;

    fs.writeFileSync(entryPath, appSource, 'utf8');

    try {
      const bundled = await bundleReactNativeApp({ entryPath });
      expect(bundled.bytes).toBeGreaterThan(0);

      const mod = await bundled.loadModule<{
        default: React.ComponentType<{ theme?: string; token?: string }>;
        persistAndRead: () => Promise<{
          pairs: ReadonlyArray<[string, string | null]>;
          keys: readonly string[];
          token: string | null;
          available: boolean;
        }>;
        triggerInvalidKey: () => Promise<void>;
      }>();

      const result = await mod.persistAndRead();
      expect(result.available).toBe(true);
      expect(result.token).toBe('abc');
      expect(result.pairs).toEqual([
        ['theme', 'dark'],
        ['locale', 'en-US'],
      ]);
      expect([...result.keys].sort()).toEqual(['locale', 'theme']);

      // Shared host singleton sees the values written inside the bundled RN module
      expect(await AsyncStorage.getItem('theme')).toBe('dark');
      expect(await SecureStore.getItemAsync('token')).toBe('abc');

      // Failure path inside bundled component
      await expect(mod.triggerInvalidKey()).rejects.toThrow(
        /Invalid key provided to SecureStore/i
      );

      // Render the bundled RN component via OpenPeach reconciler
      const root = renderRoot(
        React.createElement(mod.default, {
          theme: (await AsyncStorage.getItem('theme')) ?? 'light',
          token: (await SecureStore.getItemAsync('token')) ?? '',
        })
      );
      const scene = root.getSceneTree();
      const summary = findNode(scene, (n) => n.testID === 'storage-summary');
      expect(summary?.text).toBe('dark:abc');
      root.unmount();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test('Browser IndexedDB backend persists across fresh instances and isolates namespaces', async () => {
    const stores = {
      asyncStorage: new Map<string, string>(),
      secureStore: new Map<string, string>(),
    };

    function makeReq<T>(value: T, tx: { oncomplete: (() => void) | null }): IDBRequest<T> {
      const req = { result: value, onsuccess: null as any, onerror: null as any } as unknown as IDBRequest<T>;
      queueMicrotask(() => {
        req.onsuccess?.({ target: req } as unknown as Event);
        tx.oncomplete?.();
      });
      return req;
    }

    const mockDB = {
      objectStoreNames: {
        contains: (name: string) => name === 'asyncStorage' || name === 'secureStore',
      },
      createObjectStore: () => ({}),
      transaction(ns: 'asyncStorage' | 'secureStore') {
        const map = stores[ns];
        const tx: { oncomplete: (() => void) | null } = { oncomplete: null };
        return Object.assign(tx, {
          objectStore() {
            return {
              get: (key: string) => makeReq(map.get(key), tx),
              put: (val: string, key: string) => {
                map.set(key, val);
                return makeReq(key, tx);
              },
              delete: (key: string) => {
                map.delete(key);
                return makeReq(undefined, tx);
              },
              getAllKeys: () => makeReq(Array.from(map.keys()), tx),
              clear: () => {
                map.clear();
                return makeReq(undefined, tx);
              },
            };
          },
        });
      },
    } as unknown as IDBDatabase;

    const mockIndexedDB = {
      open() {
        const req = {
          result: mockDB,
          onupgradeneeded: null as any,
          onsuccess: null as any,
          onerror: null as any,
        };
        queueMicrotask(() => {
          req.onupgradeneeded?.({ target: req });
          req.onsuccess?.({ target: req });
        });
        return req;
      },
    } as unknown as IDBFactory;

    const g = globalThis as unknown as { indexedDB?: IDBFactory };
    const prevIDB = g.indexedDB;
    g.indexedDB = mockIndexedDB;

    try {
      const first = createStorageBridges({ mode: 'indexedDB' });
      await first.AsyncStorage.setItem('theme', 'dark');
      await first.SecureStore.setItemAsync('token', 'abc');

      const reloaded = createStorageBridges({ mode: 'indexedDB' });
      expect(await reloaded.AsyncStorage.getItem('theme')).toBe('dark');
      expect(await reloaded.SecureStore.getItemAsync('token')).toBe('abc');
      expect(await reloaded.AsyncStorage.getAllKeys()).toEqual(['theme']);

      await reloaded.AsyncStorage.clear();
      expect(await reloaded.AsyncStorage.getItem('theme')).toBeNull();
      expect(await reloaded.SecureStore.getItemAsync('token')).toBe('abc');
    } finally {
      if (prevIDB === undefined) {
        delete g.indexedDB;
      } else {
        g.indexedDB = prevIDB;
      }
    }
  });

  test('useMMKVString/Number/Boolean trigger React re-renders including child-before-parent useEffect updates', () => {
    const mmkv = new MMKV({ id: 'test.mmkv.hooks' });
    const seenSetters = new Set<unknown>();

    function Child({ onMount }: { onMount: () => void }) {
      React.useEffect(() => {
        onMount();
      }, [onMount]);
      return null;
    }

    function App() {
      const [email, setEmail] = useMMKVString('auth.email', mmkv);
      const [count, setCount] = useMMKVNumber('auth.count', mmkv);
      const [flag, setFlag] = useMMKVBoolean('auth.flag', mmkv);
      seenSetters.add(setEmail);
      const onMount = React.useCallback(() => {
        setEmail('user@example.com');
        setCount(42);
        setFlag(true);
      }, [setEmail, setCount, setFlag]);
      return React.createElement(
        'View',
        { testID: 'mmkv-root' },
        React.createElement(Child, { onMount }),
        React.createElement('Text', { testID: 'mmkv-out' }, `${email ?? ''}|${count ?? ''}|${String(flag ?? '')}`)
      );
    }

    const root = createOpenPeachRoot();
    root.render(React.createElement(App));
    const tree = root.getSceneTree();
    const out = findNode(tree, (c) => c.testID === 'mmkv-out');
    expect(out?.text).toBe('user@example.com|42|true');
    // Setter identity remains stable across renders so effect deps do not churn.
    expect(seenSetters.size).toBe(1);
    root.unmount();
  });
});
