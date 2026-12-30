import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import React from 'react';
import { afterAll, afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { listDevicePresets, resolveDevicePreset } from '../../core/src/device-presets.ts';
import {
  Audio,
  CameraView,
  DeviceType,
  ExpoAV,
  ExpoAudio,
  ExpoCamera,
  ExpoClipboard,
  ExpoConstants,
  ExpoDevice,
  ExpoFileSystem,
  ExpoHaptics,
  ExpoNotifications,
  ExpoSharing,
  ImpactFeedbackStyle,
  NetInfo,
  NotificationFeedbackType,
  ResizeMode,
  Video,
  bundleReactNativeApp,
  configureExpoConstants,
  configureExpoDevice,
  createAudioPlayer,
  expoDeviceStateFromPreset,
  flushFabricSync as flushSync,
  mockBridgeBus,
  renderFabricRoot as renderRoot,
  resetExtendedBridges,
  resetMockBridgeBus,
  setExtendedBridgePreviewId,
  triggerMockNotificationResponse,
  useCameraPermissions,
  useNetInfo,
  type AVPlaybackStatus,
  type ExpoNotification,
  type ExpoNotificationResponse,
  type NetInfoState,
  type SceneNode,
} from '../src/index.ts';
import { createMockPanelController } from '../../web/src/mock-panel-controller.ts';

const createdTempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  createdTempDirs.push(dir);
  return dir;
}

function collectTextNodes(node: SceneNode | null): string[] {
  if (!node) return [];
  const out: string[] = [];
  if (node.type === 'Text' && typeof node.text === 'string') {
    out.push(node.text);
  }
  for (const child of node.children ?? []) {
    out.push(...collectTextNodes(child));
  }
  return out;
}

afterAll(() => {
  for (const dir of createdTempDirs) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('Todo 10: 10 High-Frequency Expo SDK Bridges & Mock Control Panel UI', () => {
  const originalNavigator = globalThis.navigator;

  beforeEach(() => {
    resetMockBridgeBus();
    resetExtendedBridges();
  });

  afterEach(() => {
    resetMockBridgeBus();
    resetExtendedBridges();
    Object.defineProperty(globalThis, 'navigator', {
      value: originalNavigator,
      configurable: true,
      writable: true,
    });
  });

  test('expo-extended.ts contains zero Node-only imports (100% browser-safe)', () => {
    const srcPath = path.resolve(import.meta.dir, '../src/runtime/expo-extended.ts');
    const source = fs.readFileSync(srcPath, 'utf8');
    expect(source).not.toMatch(/from\s+['"]node:/);
    expect(source).not.toMatch(/require\(['"]node:/);
    expect(source).not.toMatch(/from\s+['"](fs|path|os|child_process|crypto)['"]/);
  });

  describe('1. expo-camera', () => {
    test('happy path: CameraView renders mock frame, useCameraPermissions reacts to MockPanelController, and takePictureAsync returns mock frame/base64', async () => {
      const panel = createMockPanelController(mockBridgeBus);
      try {
        panel.setPermission('camera', 'granted');
        const frameRes = panel.setCameraFramePreset('tokyo-neon');
        expect(frameRes.ok).toBe(true);

        const pic = await CameraView.takePictureAsync({ base64: true, exif: true });
        expect(pic.uri).toBe(frameRes.ok ? frameRes.frame.uri : '');
        expect(pic.width).toBe(800);
        expect(pic.height).toBe(600);
        expect(typeof pic.base64).toBe('string');
        expect(pic.base64!.length).toBeGreaterThan(10);
        expect(pic.exif).toBeDefined();

        function CameraScreen() {
          const [perm] = useCameraPermissions();
          return React.createElement(
            'View',
            { testID: 'cam-screen' },
            React.createElement('Text', { testID: 'cam-perm' }, `cam:${perm.status}`),
            React.createElement(CameraView, { testID: 'cam-view', facing: 'front' })
          );
        }

        const root = renderRoot(React.createElement(CameraScreen));
        try {
          expect(collectTextNodes(root.getSceneTree())).toContain('cam:granted');
          flushSync(() => {
            panel.setPermission('camera', 'denied');
          });
          expect(collectTextNodes(root.getSceneTree())).toContain('cam:denied');
        } finally {
          root.unmount();
        }
      } finally {
        panel.dispose();
      }
    });

    test('failure path: CameraView.takePictureAsync() rejects with structured permission error when camera permission is denied', async () => {
      mockBridgeBus.setPermission('camera', 'denied');

      let caught: (Error & { code?: string }) | null = null;
      try {
        await CameraView.takePictureAsync();
      } catch (err) {
        caught = err as Error & { code?: string };
      }

      expect(caught).not.toBeNull();
      expect(caught?.code).toBe('ERR_CAMERA_PERMISSION_DENIED');
      expect(caught?.message).toMatch(/camera permission denied/i);
    });
  });

  describe('2. expo-av & expo-audio', () => {
    test('Audio.Sound playback state machine (load/play/pause/seek/volume/unload) + Video + expo-audio player', async () => {
      const updates: AVPlaybackStatus[] = [];
      const { sound, status: loaded } = await Audio.Sound.createAsync(
        { uri: 'https://cdn.openpeach.dev/demo.mp3' },
        { shouldPlay: false, durationMillis: 60_000 },
        (s) => updates.push(s)
      );

      expect(loaded.isLoaded).toBe(true);
      expect(loaded.isPlaying).toBe(false);
      expect(mockBridgeBus.getMediaPlaybackState('audio').uri).toBe('https://cdn.openpeach.dev/demo.mp3');

      const playing = await sound.playAsync();
      expect(playing.isPlaying).toBe(true);
      expect(mockBridgeBus.getMediaPlaybackState('audio').isPlaying).toBe(true);

      const seeked = await sound.setPositionAsync(15_000);
      expect(seeked.positionMillis).toBe(15_000);
      expect(mockBridgeBus.getMediaPlaybackState('audio').positionMs).toBe(15_000);

      const paused = await sound.pauseAsync();
      expect(paused.isPlaying).toBe(false);

      const unloaded = await sound.unloadAsync();
      expect(unloaded.isLoaded).toBe(false);
      expect(updates.length).toBeGreaterThanOrEqual(5);

      // Video component renders Skia chrome
      const root = renderRoot(
        React.createElement(Video, {
          testID: 'demo-video',
          source: { uri: 'https://cdn.openpeach.dev/clip.mp4' },
          shouldPlay: true,
          useNativeControls: true,
          resizeMode: ResizeMode.CONTAIN,
        })
      );
      try {
        expect(collectTextNodes(root.getSceneTree())).toContain('▶ Playing');
      } finally {
        root.unmount();
      }

      // expo-audio player
      const player = createAudioPlayer('https://cdn.openpeach.dev/track.wav');
      player.play();
      await player.seekTo(12.5);
      expect(player.playing).toBe(true);
      expect(player.currentTime).toBe(12.5);
      player.pause();
      expect(player.playing).toBe(false);
      player.remove();
    });
  });

  describe('3. expo-notifications', () => {
    test('happy path: scheduleNotificationAsync and MockPanelController trigger fire received & response listeners', async () => {
      const panel = createMockPanelController(mockBridgeBus);
      const received: ExpoNotification[] = [];
      const responses: ExpoNotificationResponse[] = [];

      const subRecv = ExpoNotifications.addNotificationReceivedListener((n) => received.push(n));
      const subResp = ExpoNotifications.addNotificationResponseReceivedListener((r) => responses.push(r));

      try {
        const perm = await ExpoNotifications.requestPermissionsAsync();
        expect(perm.granted).toBe(true);

        const id = await ExpoNotifications.scheduleNotificationAsync({
          content: {
            title: 'Order Shipped',
            body: 'Package #42 is on its way',
            data: { orderId: 42 },
          },
          trigger: null,
        });
        expect(typeof id).toBe('string');
        expect(received.length).toBe(1);
        expect(received[0]?.request.content.title).toBe('Order Shipped');
        expect(received[0]?.request.content.data).toEqual({ orderId: 42 });

        // Immediate trigger from Mock Control Panel
        const panelRes = panel.triggerMockPushNotification('Panel Push', 'Hello from Mock Panel');
        expect(panelRes.ok).toBe(true);
        expect(received.length).toBe(2);
        expect(received[1]?.request.content.title).toBe('Panel Push');

        if (panelRes.ok) {
          triggerMockNotificationResponse(panelRes.notification);
        }
        expect(responses.length).toBe(1);
        expect(responses[0]?.notification.request.content.title).toBe('Panel Push');

        // Empty Mock Panel trigger returns non-throwing inline validation error
        const invalidRes = panel.triggerMockPushNotification('   ', '');
        expect(invalidRes.ok).toBe(false);
        expect(panel.getState().notificationError).toBeTruthy();
      } finally {
        subRecv.remove();
        subResp.remove();
        panel.dispose();
      }
    });

    test('failure path: denied notification permission rejects scheduleNotificationAsync', async () => {
      mockBridgeBus.setPermission('notifications', 'denied');
      await expect(
        ExpoNotifications.scheduleNotificationAsync({
          content: { title: 'Blocked', body: 'Should fail' },
        })
      ).rejects.toMatchObject({ code: 'ERR_NOTIFICATIONS_PERMISSION_DENIED' });
    });
  });

  describe('4. expo-haptics', () => {
    test('impactAsync, notificationAsync, and selectionAsync log to MockBridgeBus and invoke optional Web Vibration API', async () => {
      const vibratePatterns: unknown[] = [];
      Object.defineProperty(globalThis, 'navigator', {
        value: {
          vibrate: (pattern: unknown) => {
            vibratePatterns.push(pattern);
            return true;
          },
        },
        configurable: true,
        writable: true,
      });

      await ExpoHaptics.impactAsync(ImpactFeedbackStyle.Heavy);
      await ExpoHaptics.notificationAsync(NotificationFeedbackType.Success);
      await ExpoHaptics.selectionAsync();

      const log = mockBridgeBus.getHapticLog();
      expect(log.length).toBe(3);
      expect(log.map((e) => `${e.kind}:${e.style}`)).toEqual([
        'impact:heavy',
        'notification:success',
        'selection:selection',
      ]);
      expect(vibratePatterns.length).toBe(3);
    });
  });

  describe('5. expo-clipboard', () => {
    test('setStringAsync/getStringAsync/hasStringAsync sync with MockPanelController and isolate previewId', async () => {
      const panel = createMockPanelController(mockBridgeBus);
      try {
        expect(await ExpoClipboard.hasStringAsync()).toBe(false);

        await ExpoClipboard.setStringAsync('openpeach-token-123');
        expect(await ExpoClipboard.hasStringAsync()).toBe(true);
        expect(await ExpoClipboard.getStringAsync()).toBe('openpeach-token-123');
        expect(panel.getState().clipboardText).toBe('openpeach-token-123');

        // Edit from Mock Panel Clipboard inspector
        panel.setClipboardText('edited-from-panel');
        expect(await ExpoClipboard.getStringAsync()).toBe('edited-from-panel');

        // Switch previewId isolates clipboard state cleanly
        setExtendedBridgePreviewId('preview-b');
        expect(await ExpoClipboard.getStringAsync()).toBe('');
        setExtendedBridgePreviewId('default');
        expect(await ExpoClipboard.getStringAsync()).toBe('edited-from-panel');
      } finally {
        panel.dispose();
      }
    });
  });

  describe('6. expo-sharing', () => {
    test('isAvailableAsync and shareAsync emit share sheet preview events to Mock Panel', async () => {
      const panel = createMockPanelController(mockBridgeBus);
      try {
        expect(await ExpoSharing.isAvailableAsync()).toBe(true);
        await ExpoSharing.shareAsync('file:///openpeach-vfs/default/documents/report.pdf', {
          mimeType: 'application/pdf',
          dialogTitle: 'Share Report',
        });

        const shareLog = panel.getState().shareLog;
        expect(shareLog.length).toBe(1);
        expect(shareLog[0]?.url).toBe('file:///openpeach-vfs/default/documents/report.pdf');
        expect(shareLog[0]?.dialogTitle).toBe('Share Report');

        // Failure path: empty URL
        await expect(ExpoSharing.shareAsync('')).rejects.toMatchObject({
          code: 'ERR_SHARING_INVALID_URL',
        });
      } finally {
        panel.dispose();
      }
    });
  });

  describe('7. expo-file-system (previewId-isolated virtual FS)', () => {
    test('happy path: write/read/getInfo/makeDirectory/copy/readDirectory/delete round-trip UTF-8 text without touching host disk', async () => {
      const panel = createMockPanelController(mockBridgeBus);
      try {
        setExtendedBridgePreviewId('session-alpha');
        const notesDir = `${ExpoFileSystem.documentDirectory}notes/`;
        await ExpoFileSystem.makeDirectoryAsync(notesDir, { intermediates: true });

        const fileUri = `${notesDir}hello.txt`;
        const payload = 'Hello OpenPeach 🍑 안녕하세요!';
        await ExpoFileSystem.writeAsStringAsync(fileUri, payload);

        const readBack = await ExpoFileSystem.readAsStringAsync(fileUri);
        expect(readBack).toBe(payload);

        const info = await ExpoFileSystem.getInfoAsync(fileUri);
        expect(info.exists).toBe(true);
        expect(info.isDirectory).toBe(false);
        expect(info.size).toBe(new TextEncoder().encode(payload).byteLength);

        const copiedUri = `${notesDir}copy.txt`;
        await ExpoFileSystem.copyAsync({ from: fileUri, to: copiedUri });
        expect(await ExpoFileSystem.readAsStringAsync(copiedUri)).toBe(payload);

        const entries = await ExpoFileSystem.readDirectoryAsync(notesDir);
        expect(entries).toEqual(['copy.txt', 'hello.txt']);

        // Mock Panel sees virtual files
        expect(panel.getState().virtualFileCount).toBe(2);
        expect(Object.keys(panel.getVirtualFiles())).toContain(fileUri);

        // Preview isolation: switching previewId cannot read session-alpha's file
        setExtendedBridgePreviewId('session-beta');
        const betaInfo = await ExpoFileSystem.getInfoAsync(fileUri);
        expect(betaInfo.exists).toBe(false);

        // Delete works on session-alpha
        setExtendedBridgePreviewId('session-alpha');
        await ExpoFileSystem.deleteAsync(copiedUri);
        expect((await ExpoFileSystem.getInfoAsync(copiedUri)).exists).toBe(false);
      } finally {
        panel.dispose();
      }
    });

    test('failure path: readAsStringAsync("file:///missing.txt") rejects with structured ERR_FILESYSTEM_FILE_NOT_FOUND', async () => {
      let caught: (Error & { code?: string }) | null = null;
      try {
        await ExpoFileSystem.readAsStringAsync('file:///missing.txt');
      } catch (err) {
        caught = err as Error & { code?: string };
      }

      expect(caught).not.toBeNull();
      expect(caught?.code).toBe('ERR_FILESYSTEM_FILE_NOT_FOUND');
      expect(caught?.message).toMatch(/could not be read/i);

      // Path traversal rejected
      await expect(
        ExpoFileSystem.readAsStringAsync('file:///../../etc/passwd')
      ).rejects.toMatchObject({ code: 'ERR_FILESYSTEM_INVALID_PATH' });
    });
  });

  describe('8 & 9. expo-constants & expo-device', () => {
    test('exposes expected simulator metadata for expo-constants and expo-device', async () => {
      expect(ExpoConstants.expoConfig.name).toBe('OpenPeachApp');
      expect(ExpoConstants.manifest2.extra.expoClient.slug).toBe('openpeach-app');
      expect(ExpoConstants.appOwnership).toBe('standalone');
      expect(ExpoConstants.deviceName).toContain('iPhone');
      expect(ExpoConstants.statusBarHeight).toBeGreaterThan(0);
      expect(Array.isArray(ExpoConstants.systemFonts)).toBe(true);
      expect(ExpoConstants.systemFonts.length).toBeGreaterThan(0);

      const preset = resolveDevicePreset();
      expect(ExpoDevice.isDevice).toBe(false);
      expect(ExpoDevice.brand).toBe(preset.brand);
      expect(ExpoDevice.manufacturer).toBe(preset.manufacturer);
      expect(ExpoDevice.modelName).toBe(preset.modelName);
      expect(ExpoDevice.osName).toBe('iOS');
      expect(ExpoDevice.osVersion).toBe(preset.osVersion);
      expect(ExpoDevice.deviceType).toBe(DeviceType.PHONE);
      expect(await ExpoDevice.getDeviceTypeAsync()).toBe(DeviceType.PHONE);
    });

    test('expo-device identity follows each device preset and resets to the default preset', () => {
      const expectedOriginal = {
        'iphone-17-pro': { osName: 'iOS', deviceType: DeviceType.PHONE },
        'iphone-12-pro': { osName: 'iOS', deviceType: DeviceType.PHONE },
        'ipad-pro-11': { osName: 'iPadOS', deviceType: DeviceType.TABLET },
        'pixel-9': { osName: 'Android', deviceType: DeviceType.PHONE },
        'galaxy-note20': { osName: 'Android', deviceType: DeviceType.PHONE },
        'macos-desktop': { osName: 'macOS', deviceType: DeviceType.DESKTOP },
        'windows-desktop': { osName: 'Windows', deviceType: DeviceType.DESKTOP },
      } as const;
      const expectedOsNameByOs = {
        ios: 'iOS',
        ipados: 'iPadOS',
        android: 'Android',
        macos: 'macOS',
        windows: 'Windows',
      } as const;
      const expectedDeviceTypeByFormFactor = {
        phone: DeviceType.PHONE,
        tablet: DeviceType.TABLET,
        desktop: DeviceType.DESKTOP,
      } as const;
      for (const preset of listDevicePresets()) {
        configureExpoDevice(expoDeviceStateFromPreset(preset));
        expect(ExpoDevice.brand).toBe(preset.brand);
        expect(ExpoDevice.manufacturer).toBe(preset.manufacturer);
        expect(ExpoDevice.modelName).toBe(preset.modelName);
        expect(ExpoDevice.osVersion).toBe(preset.osVersion);
        expect(ExpoDevice.osName).toBe(expectedOsNameByOs[preset.os]);
        expect(ExpoDevice.deviceType).toBe(expectedDeviceTypeByFormFactor[preset.formFactor]);
        if (preset.id in expectedOriginal) {
          const explicit = expectedOriginal[preset.id as keyof typeof expectedOriginal];
          expect(ExpoDevice.osName).toBe(explicit.osName);
          expect(ExpoDevice.deviceType).toBe(explicit.deviceType);
        }
      }
      resetExtendedBridges();
      expect(ExpoDevice.modelName).toBe(resolveDevicePreset().modelName);
      expect(ExpoDevice.osVersion).toBe(resolveDevicePreset().osVersion);
    });

    test('expo-constants statusBarHeight is the default device preset value, also after reset', () => {
      const presetStatusBarHeight = resolveDevicePreset().statusBarHeight;
      expect(ExpoConstants.statusBarHeight).toBe(presetStatusBarHeight);
      configureExpoConstants({ statusBarHeight: presetStatusBarHeight + 7 });
      expect(ExpoConstants.statusBarHeight).toBe(presetStatusBarHeight + 7);
      resetExtendedBridges();
      expect(ExpoConstants.statusBarHeight).toBe(presetStatusBarHeight);
    });
  });

  describe('10. @react-native-community/netinfo', () => {
    test('toggling NetInfo to Offline / Cellular / Wi-Fi in MockPanelController triggers addEventListener and React useNetInfo', async () => {
      const panel = createMockPanelController(mockBridgeBus);
      const events: NetInfoState[] = [];
      const unsub = NetInfo.addEventListener((state) => events.push(state));

      function NetworkBanner() {
        const net = useNetInfo();
        return React.createElement(
          'Text',
          { testID: 'net-status' },
          `${net.isConnected ? 'ONLINE' : 'OFFLINE'}:${net.type}`
        );
      }

      const root = renderRoot(React.createElement(NetworkBanner));
      try {
        expect(collectTextNodes(root.getSceneTree())).toContain('ONLINE:wifi');
        expect((await NetInfo.fetch()).isConnected).toBe(true);

        // Toggle to Offline from Mock Panel
        flushSync(() => {
          panel.setNetworkPreset('offline');
        });
        expect(collectTextNodes(root.getSceneTree())).toContain('OFFLINE:none');
        expect((await NetInfo.fetch()).isConnected).toBe(false);

        // Toggle to Cellular
        flushSync(() => {
          panel.setNetworkPreset('cellular');
        });
        expect(collectTextNodes(root.getSceneTree())).toContain('ONLINE:cellular');

        expect(events.map((e) => `${e.isConnected}:${e.type}`)).toEqual([
          'true:wifi',
          'false:none',
          'true:cellular',
        ]);
      } finally {
        root.unmount();
        unsub();
        panel.dispose();
      }
    });
  });

  describe('Bundler integration via unified bridges/registry.ts', () => {
    test('bundles an app importing all 10 Expo/RN SDK modules and shares live MockBridgeBus singleton', async () => {
      const fixtureDir = makeTempDir('openpeach-t10-bundle-src-');
      const outDir = makeTempDir('openpeach-t10-bundle-out-');
      const entryPath = path.join(fixtureDir, 'App.tsx');

      fs.writeFileSync(
        entryPath,
        `
import { CameraView } from 'expo-camera';
import { Audio } from 'expo-av';
import { createAudioPlayer } from 'expo-audio';
import * as Notifications from 'expo-notifications';
import * as Haptics from 'expo-haptics';
import * as Clipboard from 'expo-clipboard';
import * as Sharing from 'expo-sharing';
import * as FileSystem from 'expo-file-system';
import Constants from 'expo-constants';
import * as Device from 'expo-device';
import NetInfo from '@react-native-community/netinfo';

export async function runAllTenBridges() {
  const pic = await CameraView.takePictureAsync();
  const { sound } = await Audio.Sound.createAsync({ uri: 'https://openpeach.dev/a.mp3' });
  await sound.playAsync();
  const player = createAudioPlayer('https://openpeach.dev/b.mp3');
  const notifId = await Notifications.scheduleNotificationAsync({
    content: { title: 'Bundled', body: 'Works' },
  });
  await Haptics.selectionAsync();
  await Clipboard.setStringAsync('bundled-clip');
  const clip = await Clipboard.getStringAsync();
  const canShare = await Sharing.isAvailableAsync();
  await Sharing.shareAsync('file:///demo.txt');
  const fileUri = FileSystem.documentDirectory + 'bundled.txt';
  await FileSystem.writeAsStringAsync(fileUri, 'ok-utf8');
  const fileText = await FileSystem.readAsStringAsync(fileUri);
  const net = await NetInfo.fetch();
  return {
    hasPicUri: Boolean(pic.uri),
    hasPlayer: Boolean(player),
    notifId,
    clip,
    canShare,
    fileText,
    appName: Constants.expoConfig.name,
    modelName: Device.modelName,
    netType: net.type,
  };
}
`,
        'utf8'
      );

      const bundled = await bundleReactNativeApp({ entryPath, outDir });
      expect(bundled.code).toMatch(/runtime[\\/]+expo-extended\.ts/);
      expect(bundled.diagnostics).toEqual([]);

      const mod = await bundled.loadModule<{
        runAllTenBridges: () => Promise<{
          hasPicUri: boolean;
          hasPlayer: boolean;
          notifId: string;
          clip: string;
          canShare: boolean;
          fileText: string;
          appName: string;
          modelName: string;
          netType: string;
        }>;
      }>();

      const res = await mod.runAllTenBridges();
      expect(res.hasPicUri).toBe(true);
      expect(res.hasPlayer).toBe(true);
      expect(res.notifId).toBeTruthy();
      expect(res.clip).toBe('bundled-clip');
      expect(res.canShare).toBe(true);
      expect(res.fileText).toBe('ok-utf8');
      expect(res.appName).toBe('OpenPeachApp');
      expect(res.modelName).toBe(resolveDevicePreset().modelName);
      expect(res.netType).toBe('wifi');
      expect(mockBridgeBus.getClipboardText()).toBe('bundled-clip');
      expect(mockBridgeBus.getHapticLog().length).toBe(1);
      expect(mockBridgeBus.getShareLog().length).toBe(1);
    });
  });
});
