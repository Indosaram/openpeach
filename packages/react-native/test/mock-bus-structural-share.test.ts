import { describe, expect, test } from 'bun:test';
import {
  DEFAULT_VIRTUAL_FS_ROOT,
  MockBridgeBus,
  type MockBlePeripheral,
  type MockBridgeState,
} from '../src/runtime/mock-bus.ts';

function makeBlePeripheral(index: number): MockBlePeripheral {
  return {
    id: `ble-${index}`,
    name: `HeartRate-${index}`,
    rssi: -50 - (index % 30),
    services: [`180d-${index}`, `180f-${index}`],
    characteristics: [
      {
        uuid: `2a37-${index}`,
        serviceUuid: `180d-${index}`,
        value: `val-${index}`,
        notifyValue: null,
        isReadable: true,
        isNotifiable: true,
      },
      {
        uuid: `2a19-${index}`,
        serviceUuid: `180f-${index}`,
        value: '99',
        notifyValue: null,
        isReadable: true,
      },
    ],
    notifyValue: null,
    connected: index % 2 === 0,
    advertising: true,
  };
}

function populateHeavyBus(bus: MockBridgeBus): void {
  bus.setPermission('location', 'granted');
  bus.setPermission('camera', 'granted');
  bus.setLocation({ latitude: 37.5665, longitude: 126.978, accuracy: 3, timestamp: 1000 });
  bus.setImagePickerAssets([
    { uri: 'file:///photo-1.jpg', width: 1920, height: 1080, fileName: 'photo-1.jpg' },
  ]);
  bus.setInitialURL('myapp://home');
  bus.triggerDeepLink('myapp://detail/42');
  bus.markFontLoaded('Inter');
  bus.markFontLoaded('JetBrainsMono');
  bus.setCameraFrame({
    uri: 'data:image/png;base64,AAAA',
    width: 1280,
    height: 720,
    facing: 'back',
    timestamp: 2000,
  });
  bus.setMediaPlaybackState('audio', {
    uri: 'file:///song.mp3',
    isLoaded: true,
    isPlaying: true,
    positionMs: 500,
    durationMs: 180000,
    updatedAt: 3000,
  });
  bus.setClipboardText('hello-clipboard');
  bus.setVirtualFsRoot('file:///custom-vfs/');
  bus.setVirtualFile('file:///custom-vfs/a.txt', 'abc');
  bus.setNetworkState({ isConnected: true, type: 'cellular', isInternetReachable: true });

  for (let i = 0; i < 200; i++) {
    bus.triggerMockNotification({
      id: `n-${i}`,
      title: `Notif ${i}`,
      body: `Body ${i}`,
      data: { idx: i },
      timestamp: 10000 + i,
    });
    bus.recordHapticEvent('impact', i % 2 === 0 ? 'light' : 'medium');
    bus.recordShare({
      title: `Share ${i}`,
      message: `Msg ${i}`,
      url: `https://example.com/${i}`,
      timestamp: 20000 + i,
    });
  }

  const peripherals: MockBlePeripheral[] = [];
  for (let i = 0; i < 50; i++) {
    peripherals.push(makeBlePeripheral(i));
  }
  bus.setBlePeripherals(peripherals);
}

describe('MockBridgeBus structural-sharing immutable channel snapshots', () => {
  test('maintains exact deepEqual snapshot parity across all 18 channels and reset()', () => {
    const bus = new MockBridgeBus();
    const initial = bus.getState();

    expect(initial).toEqual({
      permissions: {
        location: 'undetermined',
        camera: 'undetermined',
        mediaLibrary: 'undetermined',
        microphone: 'undetermined',
        notifications: 'undetermined',
      },
      location: null,
      imagePickerAssets: null,
      initialURL: null,
      lastDeepLink: null,
      loadedFonts: [],
      callLogCount: 0,
      cameraFrame: null,
      media: {
        audio: {
          uri: null,
          isLoaded: false,
          isPlaying: false,
          positionMs: 0,
          durationMs: 0,
          volume: 1,
          isMuted: false,
          rate: 1,
          isLooping: false,
          updatedAt: 0,
        },
        video: {
          uri: null,
          isLoaded: false,
          isPlaying: false,
          positionMs: 0,
          durationMs: 0,
          volume: 1,
          isMuted: false,
          rate: 1,
          isLooping: false,
          updatedAt: 0,
        },
      },
      notifications: [],
      hapticLog: [],
      clipboardText: '',
      shareLog: [],
      virtualFsRoot: DEFAULT_VIRTUAL_FS_ROOT,
      virtualFileCount: 0,
      network: {
        isConnected: true,
        type: 'wifi',
        isInternetReachable: true,
      },
      sensors: {
        accelerometer: { x: 0, y: 0, z: -1, intervalMs: 100, timestamp: 0 },
        gyroscope: { x: 0, y: 0, z: 0, intervalMs: 100, timestamp: 0 },
        magnetometer: { x: 0, y: 0, z: 0, intervalMs: 100, timestamp: 0 },
      },
      blePeripherals: [],
    });

    // Mutate every single channel and assert state reflects changes immediately
    bus.setPermission('location', 'granted');
    expect(bus.getState().permissions.location).toBe('granted');

    bus.setLocation({ latitude: 35.6762, longitude: 139.6503, accuracy: 4, timestamp: 111 });
    expect(bus.getState().location).toEqual({
      latitude: 35.6762,
      longitude: 139.6503,
      accuracy: 4,
      timestamp: 111,
    });

    bus.setImagePickerAssets([{ uri: 'file:///a.png', width: 100, height: 200 }]);
    expect(bus.getState().imagePickerAssets).toEqual([
      { uri: 'file:///a.png', width: 100, height: 200 },
    ]);

    bus.setInitialURL('app://init');
    expect(bus.getState().initialURL).toBe('app://init');

    bus.triggerDeepLink('app://open/1');
    expect(bus.getState().lastDeepLink).toBe('app://open/1');
    expect(bus.getState().callLogCount).toBe(1);

    bus.markFontLoaded('Roboto');
    expect(bus.getState().loadedFonts).toEqual(['Roboto']);

    bus.setCameraFrame({
      uri: 'data:image/jpeg;base64,BBBB',
      width: 640,
      height: 480,
      facing: 'front',
      timestamp: 222,
    });
    expect(bus.getState().cameraFrame).toEqual({
      uri: 'data:image/jpeg;base64,BBBB',
      width: 640,
      height: 480,
      facing: 'front',
      timestamp: 222,
    });

    bus.setMediaPlaybackState('video', {
      uri: 'file:///clip.mp4',
      isLoaded: true,
      isPlaying: true,
      positionMs: 300,
      durationMs: 5000,
      updatedAt: 333,
    });
    expect(bus.getState().media.video.uri).toBe('file:///clip.mp4');
    expect(bus.getState().media.video.isPlaying).toBe(true);

    bus.triggerMockNotification({
      id: 'notif-x',
      title: 'Hello',
      body: 'World',
      data: { k: 'v' },
      timestamp: 444,
    });
    expect(bus.getState().notifications).toEqual([
      {
        id: 'notif-x',
        title: 'Hello',
        body: 'World',
        data: { k: 'v' },
        subtitle: undefined,
        badge: undefined,
        sound: undefined,
        categoryIdentifier: undefined,
        timestamp: 444,
      },
    ]);
    expect(bus.getState().callLogCount).toBe(2);

    bus.recordHapticEvent('selection', 'tick');
    expect(bus.getState().hapticLog).toHaveLength(1);
    expect(bus.getState().hapticLog[0]!.style).toBe('tick');

    bus.setClipboardText('copied!');
    expect(bus.getState().clipboardText).toBe('copied!');

    bus.recordShare({ title: 'T', message: 'M', url: 'https://a.test', timestamp: 555 });
    expect(bus.getState().shareLog).toHaveLength(1);
    expect(bus.getState().shareLog[0]!.url).toBe('https://a.test');

    bus.setVirtualFsRoot('file:///vfs2');
    expect(bus.getState().virtualFsRoot).toBe('file:///vfs2/');
    bus.setVirtualFile('file:///vfs2/f.txt', 'hello');
    expect(bus.getState().virtualFileCount).toBe(1);
    bus.deleteVirtualFile('file:///vfs2/f.txt');
    expect(bus.getState().virtualFileCount).toBe(0);

    bus.setNetworkState({ isConnected: false, type: 'none', isInternetReachable: false });
    expect(bus.getState().network).toEqual({
      isConnected: false,
      type: 'none',
      isInternetReachable: false,
    });

    bus.setSensorReading('accelerometer', { x: 1, y: 2, z: 3, intervalMs: 16, timestamp: 666 });
    bus.setSensorUpdateInterval('gyroscope', 50);
    expect(bus.getState().sensors.accelerometer).toEqual({
      x: 1,
      y: 2,
      z: 3,
      intervalMs: 16,
      timestamp: 666,
    });
    expect(bus.getState().sensors.gyroscope.intervalMs).toBe(50);

    const p0 = makeBlePeripheral(0);
    bus.upsertBlePeripheral(p0);
    expect(bus.getState().blePeripherals).toEqual([p0]);
    bus.emitBleNotification(p0.id, 'bpm:72', '2a37-0');
    expect(bus.getState().blePeripherals[0]!.notifyValue).toBe('bpm:72');
    expect(bus.getState().blePeripherals[0]!.characteristics[0]!.notifyValue).toBe('bpm:72');
    bus.removeBlePeripheral(p0.id);
    expect(bus.getState().blePeripherals).toEqual([]);

    // Nullable channels clear cleanly
    bus.setLocation(null);
    bus.setImagePickerAssets(null);
    bus.setCameraFrame(null);
    expect(bus.getState().location).toBeNull();
    expect(bus.getState().imagePickerAssets).toBeNull();
    expect(bus.getState().cameraFrame).toBeNull();

    // Clear operations invalidate properly
    bus.clearNotifications();
    bus.clearHapticLog();
    bus.clearShareLog();
    bus.clearCallLog();
    expect(bus.getState().notifications).toEqual([]);
    expect(bus.getState().hapticLog).toEqual([]);
    expect(bus.getState().shareLog).toEqual([]);
    expect(bus.getState().callLogCount).toBe(0);

    // Full reset restores exact initial state
    populateHeavyBus(bus);
    bus.reset();
    expect(bus.getState()).toEqual(initial);
  });

  test('preserves referential sharing of unchanged channel slices and freezes cached snapshots', () => {
    const bus = new MockBridgeBus();
    populateHeavyBus(bus);

    const before = bus.getState();
    // Repeated getState() with no mutations returns the exact same cached snapshot
    expect(bus.getState()).toBe(before);
    expect(Object.isFrozen(before)).toBe(true);
    expect(Object.isFrozen(before.notifications)).toBe(true);
    expect(Object.isFrozen(before.hapticLog)).toBe(true);
    expect(Object.isFrozen(before.shareLog)).toBe(true);
    expect(Object.isFrozen(before.blePeripherals)).toBe(true);
    expect(Object.isFrozen(before.loadedFonts)).toBe(true);

    let emitted: MockBridgeState | null = null;
    const unsub = bus.subscribe((s) => {
      emitted = s;
    });

    bus.setSensorReading('accelerometer', { x: 0.25, y: -0.5, z: 9.81, timestamp: 7777 });
    expect(emitted).not.toBeNull();
    const after = emitted!;

    // Top-level & changed channel updated
    expect(after).not.toBe(before);
    expect(after.sensors).not.toBe(before.sensors);
    expect(after.sensors.accelerometer).toEqual({
      x: 0.25,
      y: -0.5,
      z: 9.81,
      intervalMs: 100,
      timestamp: 7777,
    });
    // Unchanged sensor axes are shared
    expect(after.sensors.gyroscope).toBe(before.sensors.gyroscope);
    expect(after.sensors.magnetometer).toBe(before.sensors.magnetometer);

    // All unrelated channels preserve exact referential identity
    expect(after.permissions).toBe(before.permissions);
    expect(after.location).toBe(before.location);
    expect(after.imagePickerAssets).toBe(before.imagePickerAssets);
    expect(after.loadedFonts).toBe(before.loadedFonts);
    expect(after.cameraFrame).toBe(before.cameraFrame);
    expect(after.media).toBe(before.media);
    expect(after.notifications).toBe(before.notifications);
    expect(after.hapticLog).toBe(before.hapticLog);
    expect(after.shareLog).toBe(before.shareLog);
    expect(after.network).toBe(before.network);
    expect(after.blePeripherals).toBe(before.blePeripherals);

    // recordCall() only updates callLogCount; every object/array slice stays shared
    const beforeCall = after;
    bus.recordCall({ module: 'expo-sensors', method: 'tick', status: 'ok' });
    const afterCall = emitted!;
    expect(afterCall.callLogCount).toBe(beforeCall.callLogCount + 1);
    expect(afterCall.sensors).toBe(beforeCall.sensors);
    expect(afterCall.notifications).toBe(beforeCall.notifications);
    expect(afterCall.blePeripherals).toBe(beforeCall.blePeripherals);

    unsub();
  });

  test('populated bus (200 notifications, 200 haptics, 200 shares, 50 BLE) + subscriber x 5,000 sensor ticks', () => {
    const bus = new MockBridgeBus();
    populateHeavyBus(bus);

    const baseline = bus.getState();
    expect(baseline.notifications).toHaveLength(200);
    expect(baseline.hapticLog).toHaveLength(200);
    expect(baseline.shareLog).toHaveLength(200);
    expect(baseline.blePeripherals).toHaveLength(50);

    let tickCount = 0;
    let lastState: MockBridgeState | null = null;
    let allSlicesShared = true;
    const unsub = bus.subscribe((state) => {
      tickCount++;
      lastState = state;
      if (
        state.notifications !== baseline.notifications ||
        state.hapticLog !== baseline.hapticLog ||
        state.shareLog !== baseline.shareLog ||
        state.blePeripherals !== baseline.blePeripherals
      ) {
        allSlicesShared = false;
      }
    });

    for (let i = 0; i < 5000; i++) {
      bus.setSensorReading('accelerometer', {
        x: i * 0.001,
        y: -i * 0.001,
        z: 9.8,
        timestamp: 100000 + i,
      });
    }

    unsub();

    expect(tickCount).toBe(5000);
    expect(allSlicesShared).toBe(true);
    expect(lastState!.sensors.accelerometer).toEqual({
      x: 4999 * 0.001,
      y: -4999 * 0.001,
      z: 9.8,
      intervalMs: 100,
      timestamp: 104999,
    });
  });
});
