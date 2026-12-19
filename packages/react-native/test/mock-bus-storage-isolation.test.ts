import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import path from 'node:path';
import {
  MockBridgeBus,
  mockBridgeBus,
  resetMockBridgeBus,
  triggerMockNotification,
  type BleNotifyEvent,
  type MockNetworkState,
  type MockNotificationPayload,
  type SensorReading,
} from '../src/runtime/mock-bus.ts';
import {
  MockBridgeBus as ExpoCoreMockBridgeBus,
  mockBridgeBus as expoCoreMockBridgeBus,
} from '../src/runtime/expo-core.ts';
import {
  AsyncStorage,
  DEFAULT_PREVIEW_ID,
  SecureStore,
  createStorageBridges,
  getStorageDbName,
  getStoragePrefix,
  resetStorageBridges,
  resolvePreviewId,
  sanitizePreviewId,
} from '../src/runtime/storage.ts';
import { createMockPanelController } from '../../web/src/mock-panel-controller.ts';

const REPO_ROOT = path.resolve(import.meta.dir, '../../..');

function createMockLocalStorage(): { storage: Storage; backingMap: Map<string, string> } {
  const backingMap = new Map<string, string>();
  const storage: Storage = {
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
  return { storage, backingMap };
}

function createMockIndexedDB(): {
  indexedDB: IDBFactory;
  databases: Map<string, { asyncStorage: Map<string, string>; secureStore: Map<string, string> }>;
  openedDbNames: string[];
} {
  const databases = new Map<
    string,
    { asyncStorage: Map<string, string>; secureStore: Map<string, string> }
  >();
  const openedDbNames: string[] = [];

  function makeReq<T>(value: T, tx: { oncomplete: (() => void) | null }): IDBRequest<T> {
    const req = {
      result: value,
      onsuccess: null as ((ev: Event) => void) | null,
      onerror: null as ((ev: Event) => void) | null,
    } as unknown as IDBRequest<T>;
    queueMicrotask(() => {
      req.onsuccess?.({ target: req } as unknown as Event);
      tx.oncomplete?.();
    });
    return req;
  }

  const indexedDB = {
    open(name: string) {
      openedDbNames.push(name);
      let stores = databases.get(name);
      if (!stores) {
        stores = {
          asyncStorage: new Map<string, string>(),
          secureStore: new Map<string, string>(),
        };
        databases.set(name, stores);
      }
      const dbStores = stores;
      const mockDB = {
        objectStoreNames: {
          contains: (storeName: string) =>
            storeName === 'asyncStorage' || storeName === 'secureStore',
        },
        createObjectStore: () => ({}),
        transaction(ns: 'asyncStorage' | 'secureStore') {
          const map = dbStores[ns];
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

      const req = {
        result: mockDB,
        onupgradeneeded: null as ((ev: Event) => void) | null,
        onsuccess: null as ((ev: Event) => void) | null,
        onerror: null as ((ev: Event) => void) | null,
      };
      queueMicrotask(() => {
        req.onupgradeneeded?.({ target: req } as unknown as Event);
        req.onsuccess?.({ target: req } as unknown as Event);
      });
      return req;
    },
  } as unknown as IDBFactory;

  return { indexedDB, databases, openedDbNames };
}

describe('Todo 3: Browser-Safe MockBridgeBus Extraction & previewId Storage Isolation', () => {
  const g = globalThis as unknown as {
    __OPENPEACH_PREVIEW_ID__?: unknown;
    location?: { search?: string };
    localStorage?: Storage;
    indexedDB?: IDBFactory;
  };
  const prevPreviewId = g.__OPENPEACH_PREVIEW_ID__;
  const prevLocation = g.location;
  const prevLocalStorage = g.localStorage;
  const prevIndexedDB = g.indexedDB;

  beforeEach(async () => {
    resetMockBridgeBus();
    delete g.__OPENPEACH_PREVIEW_ID__;
    await resetStorageBridges();
  });

  afterEach(async () => {
    resetMockBridgeBus();
    if (prevPreviewId === undefined) delete g.__OPENPEACH_PREVIEW_ID__;
    else g.__OPENPEACH_PREVIEW_ID__ = prevPreviewId;
    if (prevLocation === undefined) delete g.location;
    else g.location = prevLocation;
    if (prevLocalStorage === undefined) delete g.localStorage;
    else g.localStorage = prevLocalStorage;
    if (prevIndexedDB === undefined) delete g.indexedDB;
    else g.indexedDB = prevIndexedDB;
    await resetStorageBridges();
  });

  describe('1. MockBridgeBus Extraction & Expanded Channels', () => {
    test('expo-core.ts re-exports the exact same browser-safe MockBridgeBus singleton', () => {
      expect(ExpoCoreMockBridgeBus).toBe(MockBridgeBus);
      expect(expoCoreMockBridgeBus).toBe(mockBridgeBus);
    });

    test('supports camera/microphone/notifications permissions, camera frame, media playback, haptics, clipboard, share, and VFS channels', () => {
      mockBridgeBus.setPermission('camera', 'granted');
      mockBridgeBus.setPermission('microphone', 'denied');
      mockBridgeBus.setPermission('notifications', 'granted');

      expect(mockBridgeBus.getPermission('camera')).toBe('granted');
      expect(mockBridgeBus.getPermission('microphone')).toBe('denied');
      expect(mockBridgeBus.getPermission('notifications')).toBe('granted');

      mockBridgeBus.setCameraFrame({
        uri: 'data:image/png;base64,AAAA',
        width: 1280,
        height: 720,
        facing: 'back',
        timestamp: 1700000000000,
      });
      expect(mockBridgeBus.getCameraFrame()?.facing).toBe('back');

      const audioState = mockBridgeBus.setMediaPlaybackState('audio', {
        uri: 'file:///track.mp3',
        isLoaded: true,
        isPlaying: true,
        positionMs: 1200,
        durationMs: 60000,
      });
      expect(audioState.isPlaying).toBe(true);
      expect(mockBridgeBus.getMediaState().audio.uri).toBe('file:///track.mp3');
      expect(mockBridgeBus.getMediaState().video.isPlaying).toBe(false);

      const haptics: string[] = [];
      const unsubHaptic = mockBridgeBus.addHapticListener((ev) => haptics.push(`${ev.kind}:${ev.style}`));
      mockBridgeBus.recordHapticEvent('impact', 'medium');
      mockBridgeBus.recordHapticEvent('selection', 'tick');
      unsubHaptic();
      expect(haptics).toEqual(['impact:medium', 'selection:tick']);
      expect(mockBridgeBus.getHapticLog().length).toBe(2);

      mockBridgeBus.setClipboardText('copied-from-simulator');
      expect(mockBridgeBus.getClipboardText()).toBe('copied-from-simulator');

      mockBridgeBus.recordShare({ title: 'OpenPeach', message: 'Hello', url: 'https://openpeach.dev' });
      expect(mockBridgeBus.getShareLog().length).toBe(1);
      expect(mockBridgeBus.getShareLog()[0]?.url).toBe('https://openpeach.dev');

      mockBridgeBus.setVirtualFsRoot('file:///sandbox/p1');
      expect(mockBridgeBus.getVirtualFsRoot()).toBe('file:///sandbox/p1/');
      mockBridgeBus.setVirtualFile('notes/hello.txt', 'hi there');
      expect(mockBridgeBus.getState().virtualFileCount).toBe(1);
      expect(mockBridgeBus.getVirtualFiles()['notes/hello.txt']?.content).toBe('hi there');
      expect(mockBridgeBus.deleteVirtualFile('notes/hello.txt')).toBe(true);
      expect(mockBridgeBus.getState().virtualFileCount).toBe(0);
    });

    test('delivers notification, network, sensor (x/y/z/intervalMs), and BLE peripheral events and clears cleanly on reset()', () => {
      const receivedNotifs: MockNotificationPayload[] = [];
      const unsubNotif = mockBridgeBus.addNotificationListener((n) => receivedNotifs.push(n));

      const notif = triggerMockNotification({
        title: 'Build Ready',
        body: 'Preview p1 finished bundling',
        data: { previewId: 'p1' },
      });
      expect(notif.id).toBeTruthy();
      expect(receivedNotifs.length).toBe(1);
      expect(receivedNotifs[0]?.title).toBe('Build Ready');
      expect(mockBridgeBus.getNotifications().length).toBe(1);
      expect(
        mockBridgeBus
          .getCallLog()
          .some((e) => e.module === 'expo-notifications' && e.method === 'triggerMockNotification')
      ).toBe(true);

      const netUpdates: MockNetworkState[] = [];
      const unsubNet = mockBridgeBus.addNetworkListener((st) => netUpdates.push(st));
      mockBridgeBus.setNetworkState({
        isConnected: false,
        type: 'none',
        isInternetReachable: false,
      });
      expect(netUpdates).toEqual([
        { isConnected: false, type: 'none', isInternetReachable: false },
      ]);
      expect(mockBridgeBus.getNetworkState().isConnected).toBe(false);

      const accelReadings: SensorReading[] = [];
      const unsubAccel = mockBridgeBus.addSensorListener('accelerometer', (r) =>
        accelReadings.push(r)
      );
      mockBridgeBus.setSensorUpdateInterval('accelerometer', 50);
      mockBridgeBus.setSensorReading('accelerometer', { x: 0.25, y: -0.5, z: -0.85 });
      mockBridgeBus.setSensorReading('gyroscope', { x: 0.1, y: 0.2, z: 0.3, intervalMs: 25 });
      mockBridgeBus.setSensorReading('magnetometer', { x: 12, y: -4, z: 42, intervalMs: 200 });

      expect(accelReadings.length).toBe(1);
      expect(accelReadings[0]?.x).toBe(0.25);
      expect(accelReadings[0]?.intervalMs).toBe(50);
      expect(mockBridgeBus.getSensorReading('gyroscope').intervalMs).toBe(25);
      expect(mockBridgeBus.getSensorReading('magnetometer').z).toBe(42);

      const bleEvents: BleNotifyEvent[] = [];
      const unsubBle = mockBridgeBus.addBleNotifyListener((ev) => bleEvents.push(ev));
      mockBridgeBus.upsertBlePeripheral({
        id: 'ble-hr-01',
        name: 'Peach HRM',
        rssi: -54,
        services: ['180d'],
        characteristics: [{ uuid: '2a37', serviceUuid: '180d', isNotifiable: true }],
        notifyValue: null,
      });
      mockBridgeBus.emitBleNotification('ble-hr-01', '72bpm', '2a37');
      expect(bleEvents.length).toBe(1);
      expect(bleEvents[0]?.value).toBe('72bpm');
      expect(mockBridgeBus.getBlePeripherals()[0]?.notifyValue).toBe('72bpm');

      // Generalized BridgeCallLogEntry['module']
      const customEntry = mockBridgeBus.recordCall({
        module: 'react-native-ble-plx',
        method: 'startDeviceScan',
        status: 'ok',
      });
      expect(customEntry.module).toBe('react-native-ble-plx');

      // Stale-state check: reset() clears all state AND listeners
      resetMockBridgeBus();
      expect(mockBridgeBus.getNotifications()).toEqual([]);
      expect(mockBridgeBus.getBlePeripherals()).toEqual([]);
      expect(mockBridgeBus.getNetworkState()).toEqual({
        isConnected: true,
        type: 'wifi',
        isInternetReachable: true,
      });
      expect(mockBridgeBus.getSensorReading('accelerometer').z).toBe(-1);

      // Old listeners must not fire after reset()
      triggerMockNotification({ title: 'After Reset', body: 'Should not hit old listener' });
      expect(receivedNotifs.length).toBe(1);

      unsubNotif();
      unsubNet();
      unsubAccel();
      unsubBle();
    });
  });

  describe('2. previewId-Namespaced Storage Isolation (Happy Path & Malformed Input)', () => {
    test('happy path: localStorage isolates previewId="p1" vs "p2" for both AsyncStorage and SecureStore', async () => {
      const { storage, backingMap } = createMockLocalStorage();
      backingMap.set('other-app-key', 'untouched');
      g.localStorage = storage;

      const p1 = createStorageBridges({ mode: 'localStorage', previewId: 'p1' });
      const p2 = createStorageBridges({ mode: 'localStorage', previewId: 'p2' });

      expect(p1.previewId).toBe('p1');
      expect(p1.prefix).toBe('openpeach:p1');
      expect(p2.previewId).toBe('p2');
      expect(p2.prefix).toBe('openpeach:p2');

      await p1.AsyncStorage.setItem('theme', 'dark');
      await p1.SecureStore.setItemAsync('token', 'secret-p1');

      await p2.AsyncStorage.setItem('theme', 'light');
      await p2.SecureStore.setItemAsync('token', 'secret-p2');

      // Zero cross-preview collision
      expect(await p1.AsyncStorage.getItem('theme')).toBe('dark');
      expect(await p2.AsyncStorage.getItem('theme')).toBe('light');
      expect(await p1.SecureStore.getItemAsync('token')).toBe('secret-p1');
      expect(await p2.SecureStore.getItemAsync('token')).toBe('secret-p2');

      // Raw localStorage keys follow openpeach:<previewId>:... format
      expect(backingMap.has('openpeach:p1:asyncStorage:theme')).toBe(true);
      expect(backingMap.has('openpeach:p2:asyncStorage:theme')).toBe(true);
      expect(backingMap.has('openpeach:p1:secureStore:default::token')).toBe(true);
      expect(backingMap.has('openpeach:p2:secureStore:default::token')).toBe(true);

      // Clearing p1 never touches p2 or unrelated origin keys
      await p1.AsyncStorage.clear();
      expect(await p1.AsyncStorage.getItem('theme')).toBeNull();
      expect(await p2.AsyncStorage.getItem('theme')).toBe('light');
      expect(backingMap.get('other-app-key')).toBe('untouched');
    });

    test('happy path: IndexedDB uses isolated openpeach-db-<previewId> databases for "p1" vs "p2"', async () => {
      const { indexedDB, databases, openedDbNames } = createMockIndexedDB();
      g.indexedDB = indexedDB;

      const p1 = createStorageBridges({ mode: 'indexedDB', previewId: 'p1' });
      const p2 = createStorageBridges({ mode: 'indexedDB', previewId: 'p2' });

      expect(p1.dbName).toBe('openpeach-db-p1');
      expect(p2.dbName).toBe('openpeach-db-p2');

      await p1.AsyncStorage.setItem('session', 's1');
      await p1.SecureStore.setItemAsync('auth', 'a1');

      await p2.AsyncStorage.setItem('session', 's2');
      await p2.SecureStore.setItemAsync('auth', 'a2');

      expect(openedDbNames).toContain('openpeach-db-p1');
      expect(openedDbNames).toContain('openpeach-db-p2');
      expect(databases.get('openpeach-db-p1')?.asyncStorage.get('session')).toBe('s1');
      expect(databases.get('openpeach-db-p2')?.asyncStorage.get('session')).toBe('s2');

      expect(await p1.AsyncStorage.getItem('session')).toBe('s1');
      expect(await p2.AsyncStorage.getItem('session')).toBe('s2');
      expect(await p1.SecureStore.getItemAsync('auth')).toBe('a1');
      expect(await p2.SecureStore.getItemAsync('auth')).toBe('a2');

      await p1.AsyncStorage.clear();
      expect(await p1.AsyncStorage.getItem('session')).toBeNull();
      expect(await p2.AsyncStorage.getItem('session')).toBe('s2');
    });

    test('resolves previewId from globalThis.__OPENPEACH_PREVIEW_ID__ and URL ?previewId= with dynamic singleton isolation', async () => {
      g.location = { search: '?target=demo&previewId=url-preview-7' };
      expect(resolvePreviewId()).toBe('url-preview-7');

      // globalThis.__OPENPEACH_PREVIEW_ID__ takes precedence over URL query
      g.__OPENPEACH_PREVIEW_ID__ = 'p1';
      expect(resolvePreviewId()).toBe('p1');
      // Explicit option takes highest precedence
      expect(resolvePreviewId('explicit-99')).toBe('explicit-99');

      await AsyncStorage.setItem('counter', '1');
      await SecureStore.setItemAsync('pin', '1111');

      g.__OPENPEACH_PREVIEW_ID__ = 'p2';
      expect(await AsyncStorage.getItem('counter')).toBeNull();
      expect(await SecureStore.getItemAsync('pin')).toBeNull();
      await AsyncStorage.setItem('counter', '2');
      await SecureStore.setItemAsync('pin', '2222');

      g.__OPENPEACH_PREVIEW_ID__ = 'p1';
      expect(await AsyncStorage.getItem('counter')).toBe('1');
      expect(await SecureStore.getItemAsync('pin')).toBe('1111');
    });

    test('failure path (malformed_input): sanitizes unsafe previewId values like "../evil/id" safely', async () => {
      const SAFE_SLUG_RE = /^[A-Za-z0-9_-]+$/;

      const sanitizedEvil = sanitizePreviewId('../evil/id');
      expect(sanitizedEvil).toMatch(SAFE_SLUG_RE);
      expect(sanitizedEvil).not.toContain('..');
      expect(sanitizedEvil).not.toContain('/');
      expect(sanitizedEvil).not.toContain('\\');
      expect(sanitizedEvil).not.toContain(':');

      // Purely unsafe / empty inputs fall back to "default"
      expect(sanitizePreviewId('../../..')).toBe(DEFAULT_PREVIEW_ID);
      expect(sanitizePreviewId('///')).toBe(DEFAULT_PREVIEW_ID);
      expect(sanitizePreviewId('   ')).toBe(DEFAULT_PREVIEW_ID);
      expect(sanitizePreviewId('')).toBe(DEFAULT_PREVIEW_ID);
      expect(sanitizePreviewId(null)).toBe(DEFAULT_PREVIEW_ID);
      expect(sanitizePreviewId(undefined)).toBe(DEFAULT_PREVIEW_ID);

      // Overlong input is capped cleanly
      const longSlug = sanitizePreviewId('a'.repeat(200));
      expect(longSlug.length).toBeLessThanOrEqual(64);
      expect(longSlug).toMatch(SAFE_SLUG_RE);

      // Prefix and DB name helpers never contain traversal or delimiter injection
      const prefix = getStoragePrefix('../evil/id');
      const dbName = getStorageDbName('../evil/id');
      expect(prefix).toBe(`openpeach:${sanitizedEvil}`);
      expect(dbName).toBe(`openpeach-db-${sanitizedEvil}`);
      expect(dbName).not.toContain('..');
      expect(dbName).not.toContain('/');

      // End-to-end localStorage write with unsafe previewId uses sanitized prefix
      const { storage, backingMap } = createMockLocalStorage();
      g.localStorage = storage;
      const unsafeBridge = createStorageBridges({
        mode: 'localStorage',
        previewId: '../evil/id',
      });
      await unsafeBridge.AsyncStorage.setItem('k', 'v');
      expect(backingMap.has(`openpeach:${sanitizedEvil}:asyncStorage:k`)).toBe(true);
      for (const rawKey of backingMap.keys()) {
        expect(rawKey).not.toContain('..');
        expect(rawKey).not.toContain('/');
      }
    });
  });

  describe('3. MockPanelController Integration & Browser Bundling Safety', () => {
    test('MockPanelController binds to extracted MockBridgeBus and exposes Wave 2–3 state snapshots', () => {
      const bus = new MockBridgeBus();
      const controller = createMockPanelController(bus);
      const snapshots: number[] = [];
      const unsub = controller.subscribe((st) => snapshots.push(st.notifications.length));

      controller.setNetworkState({ isConnected: false, type: 'cellular', isInternetReachable: false });
      controller.setSensorReading('accelerometer', { x: 1, y: 2, z: 3, intervalMs: 40 });
      controller.triggerNotification({ title: 'Ping', body: 'Wave 2 test' });
      controller.upsertBlePeripheral({
        id: 'dev-1',
        name: 'SensorTag',
        rssi: -60,
        services: ['180a'],
        characteristics: [],
        notifyValue: null,
      });

      const state = controller.getState();
      expect(state.network.type).toBe('cellular');
      expect(state.sensors.accelerometer.x).toBe(1);
      expect(state.sensors.accelerometer.intervalMs).toBe(40);
      expect(state.notifications.length).toBe(1);
      expect(state.blePeripherals.length).toBe(1);
      expect(snapshots.length).toBeGreaterThanOrEqual(4);

      unsub();
      controller.dispose();
    });

    test('browser bundling of mock-bus.ts, storage.ts, and mock-panel-controller.ts succeeds with zero Node/Bun imports', async () => {
      const entrypoints = [
        path.join(REPO_ROOT, 'packages/react-native/src/runtime/mock-bus.ts'),
        path.join(REPO_ROOT, 'packages/react-native/src/runtime/storage.ts'),
        path.join(REPO_ROOT, 'packages/web/src/mock-panel-controller.ts'),
      ];

      for (const entry of entrypoints) {
        const build = await Bun.build({
          entrypoints: [entry],
          target: 'browser',
          format: 'esm',
        });
        expect(build.success).toBe(true);
        expect(build.logs.filter((l) => l.level === 'error')).toEqual([]);
        expect(build.outputs.length).toBeGreaterThan(0);

        const code = await build.outputs[0]!.text();
        expect(code.length).toBeGreaterThan(100);
        expect(code).not.toContain('node:fs');
        expect(code).not.toContain('node:path');
        expect(code).not.toContain('node:os');
      }
    });
  });
});
