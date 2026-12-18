import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import React from 'react';
import {
  clearRegisteredSkiaFonts,
  getRegisteredSkiaFonts,
} from '../../core/src/skia-renderer.ts';
import {
  ExpoFont,
  ExpoImage,
  ExpoImagePicker,
  ExpoLocation,
  Linking as BridgeLinking,
  mockBridgeBus,
  resetMockBridgeBus,
  triggerMockDeepLink,
  type BridgeCallLogEntry,
  type LocationObject,
  type MockBridgeState,
} from '../src/runtime/expo-core.ts';
import {
  Linking,
  bundleReactNativeApp,
  renderToFabricSceneTree as renderToSceneTree,
} from '../src/index.ts';

describe('Todo 13: Expo & Native Core Bridges', () => {
  const originalNavigator = globalThis.navigator;

  beforeEach(() => {
    resetMockBridgeBus();
    clearRegisteredSkiaFonts();
  });

  afterEach(() => {
    resetMockBridgeBus();
    clearRegisteredSkiaFonts();
    Object.defineProperty(globalThis, 'navigator', {
      value: originalNavigator,
      configurable: true,
      writable: true,
    });
  });

  describe('expo-location', () => {
    test('happy path: granted permission + mock coords (37.5665, 126.978) for getCurrentPositionAsync and watchPositionAsync', async () => {
      mockBridgeBus.setPermission('location', 'granted');
      mockBridgeBus.setLocation({
        latitude: 37.5665,
        longitude: 126.978,
        altitude: 38,
        accuracy: 5,
      });

      const currentPerm = await ExpoLocation.getForegroundPermissionsAsync();
      expect(currentPerm.status).toBe(ExpoLocation.PermissionStatus.GRANTED);
      expect(currentPerm.granted).toBe(true);

      const reqPerm = await ExpoLocation.requestForegroundPermissionsAsync();
      expect(reqPerm.status).toBe(ExpoLocation.PermissionStatus.GRANTED);
      expect(reqPerm.granted).toBe(true);

      const pos = await ExpoLocation.getCurrentPositionAsync({
        accuracy: ExpoLocation.Accuracy.High,
      });
      expect(pos.coords.latitude).toBe(37.5665);
      expect(pos.coords.longitude).toBe(126.978);
      expect(pos.coords.altitude).toBe(38);
      expect(pos.coords.accuracy).toBe(5);
      expect(typeof pos.timestamp).toBe('number');

      const updates: LocationObject[] = [];
      const subscription = await ExpoLocation.watchPositionAsync(
        { accuracy: ExpoLocation.Accuracy.Balanced, distanceInterval: 10 },
        (loc) => {
          updates.push(loc);
        }
      );

      // Initial emission with current mock coordinates
      expect(updates.length).toBe(1);
      expect(updates[0]!.coords.latitude).toBe(37.5665);
      expect(updates[0]!.coords.longitude).toBe(126.978);

      // Live update pushed from Mock Control Panel
      mockBridgeBus.setLocation({
        latitude: 37.5172,
        longitude: 127.0473,
      });
      expect(updates.length).toBe(2);
      expect(updates[1]!.coords.latitude).toBe(37.5172);
      expect(updates[1]!.coords.longitude).toBe(127.0473);

      // Unsubscribe stops further updates
      subscription.remove();
      mockBridgeBus.setLocation({
        latitude: 35.1796,
        longitude: 129.0756,
      });
      expect(updates.length).toBe(2);
    });

    test('falls back to browser navigator.geolocation when no mock location override is set', async () => {
      mockBridgeBus.setPermission('location', 'granted');
      const clearWatch: { calledWith: number | null } = { calledWith: null };

      Object.defineProperty(globalThis, 'navigator', {
        value: {
          geolocation: {
            getCurrentPosition: (
              success: (p: {
                coords: {
                  latitude: number;
                  longitude: number;
                  altitude: number | null;
                  accuracy: number;
                  altitudeAccuracy: number | null;
                  heading: number | null;
                  speed: number | null;
                };
                timestamp: number;
              }) => void
            ) => {
              success({
                coords: {
                  latitude: 37.5519,
                  longitude: 126.9918,
                  altitude: 240,
                  accuracy: 12,
                  altitudeAccuracy: 4,
                  heading: 90,
                  speed: 1.5,
                },
                timestamp: 1700000000000,
              });
            },
            watchPosition: (
              success: (p: {
                coords: {
                  latitude: number;
                  longitude: number;
                  altitude: number | null;
                  accuracy: number;
                  altitudeAccuracy: number | null;
                  heading: number | null;
                  speed: number | null;
                };
                timestamp: number;
              }) => void
            ) => {
              success({
                coords: {
                  latitude: 37.5519,
                  longitude: 126.9918,
                  altitude: null,
                  accuracy: 10,
                  altitudeAccuracy: null,
                  heading: null,
                  speed: null,
                },
                timestamp: 1700000001000,
              });
              return 77;
            },
            clearWatch: (id: number) => {
              clearWatch.calledWith = id;
            },
          },
        },
        configurable: true,
        writable: true,
      });

      const pos = await ExpoLocation.getCurrentPositionAsync();
      expect(pos.coords.latitude).toBe(37.5519);
      expect(pos.coords.longitude).toBe(126.9918);

      const seen: LocationObject[] = [];
      const sub = await ExpoLocation.watchPositionAsync({}, (loc) => seen.push(loc));
      expect(seen.length).toBe(1);
      expect(seen[0]!.coords.latitude).toBe(37.5519);
      sub.remove();
      expect(clearWatch.calledWith).toBe(77);
    });

    test('failure path: denied permission rejects getCurrentPositionAsync and watchPositionAsync', async () => {
      mockBridgeBus.setPermission('location', 'denied');

      const perm = await ExpoLocation.requestForegroundPermissionsAsync();
      expect(perm.status).toBe(ExpoLocation.PermissionStatus.DENIED);
      expect(perm.granted).toBe(false);

      await expect(ExpoLocation.getCurrentPositionAsync()).rejects.toThrow(/permission.*denied/i);
      await expect(
        ExpoLocation.watchPositionAsync({}, () => {})
      ).rejects.toThrow(/permission.*denied/i);
    });
  });

  describe('expo-image', () => {
    test('maps source, contentFit, placeholder, transition, and style to OpenPeach Image SceneNode', () => {
      const node = ExpoImage.Image({
        testID: 'hero-banner',
        source: { uri: 'https://cdn.openpeach.dev/hero.png' },
        contentFit: 'contain',
        placeholder: 'L6PZfSi_.AyE_3t7t7R**0o#DgR4',
        transition: 250,
        style: { width: 320, height: 180, borderRadius: 16 },
      });

      expect(node.type).toBe('Image');
      expect(node.testID).toBe('hero-banner');
      expect(node.imagePath).toBe('https://cdn.openpeach.dev/hero.png');
      expect(node.contentMode).toBe('contain');
      expect(node.style?.width).toBe(320);
      expect(node.style?.height).toBe(180);
      expect(node.style?.borderRadius).toBe(16);
    });

    test('an unset contentFit scales to cover, as expo-image resolveContentFit does', () => {
      const node = ExpoImage.Image({
        testID: 'react-logo',
        source: { uri: 'file:///tmp/partial-react-logo.png' },
        style: { width: 290, height: 178 },
      });
      expect(node.contentMode).toBe('cover');
    });

    test('renders inside React reconciler with bytes/placeholder fallback', () => {
      const sampleBytes = new Uint8Array([137, 80, 78, 71]);
      function DemoScreen() {
        return React.createElement(
          'View',
          { testID: 'root' },
          React.createElement(ExpoImage.Image as unknown as React.ComponentType<Record<string, unknown>>, {
            testID: 'expo-img-fill',
            source: { uri: 'file:///tmp/photo.png', bytes: sampleBytes },
            contentFit: 'fill',
            transition: { duration: 150, effect: 'cross-dissolve' },
            style: { width: 120, height: 120 },
          }),
          React.createElement(ExpoImage.Image as unknown as React.ComponentType<Record<string, unknown>>, {
            testID: 'expo-img-placeholder',
            placeholder: { uri: 'file:///tmp/placeholder.png' },
            contentFit: 'scale-down',
          })
        );
      }

      const tree = renderToSceneTree(React.createElement(DemoScreen));
      if (!tree) throw new Error('DemoScreen rendered no scene tree');
      const container = tree.children?.[0] ?? tree;
      const img1 = container.children?.[0];
      const img2 = container.children?.[1];

      expect(img1?.type).toBe('Image');
      expect(img1?.testID).toBe('expo-img-fill');
      expect(img1?.imagePath).toBe('file:///tmp/photo.png');
      expect(img1?.imageBytes).toEqual(sampleBytes);
      expect(img1?.contentMode).toBe('fill');

      expect(img2?.type).toBe('Image');
      expect(img2?.testID).toBe('expo-img-placeholder');
      expect(img2?.imagePath).toBe('file:///tmp/placeholder.png');
      expect(img2?.contentMode).toBe('contain');
    });
  });

  describe('expo-font', () => {
    test('loadAsync registers custom font bytes with Skia font registry hook and marks isLoaded true', async () => {
      const registeredHookCalls: Array<{ family: string; byteLength: number }> = [];
      mockBridgeBus.setFontRegistryHook((family, data) => {
        registeredHookCalls.push({ family, byteLength: data.byteLength });
      });

      expect(ExpoFont.isLoaded('PeachSans-Bold')).toBe(false);

      const fakeTtfBytes = new Uint8Array([0, 1, 0, 0, 0, 10, 0, 128]);
      await ExpoFont.loadAsync({
        'PeachSans-Bold': fakeTtfBytes,
      });

      expect(ExpoFont.isLoaded('PeachSans-Bold')).toBe(true);
      expect(registeredHookCalls).toEqual([
        { family: 'PeachSans-Bold', byteLength: fakeTtfBytes.byteLength },
      ]);
      expect(getRegisteredSkiaFonts()).toContain('PeachSans-Bold');
    });

    test('useFonts reports loaded state in React components', async () => {
      const fontBytes = new Uint8Array([0, 1, 0, 0, 1, 2, 3, 4]);
      await ExpoFont.loadAsync('PeachMono', fontBytes);

      let observedLoaded = false;
      let observedError: Error | null = new Error('unset');

      function FontConsumer() {
        const [loaded, error] = ExpoFont.useFonts({
          PeachMono: fontBytes,
        });
        observedLoaded = loaded;
        observedError = error;
        return React.createElement('Text', { testID: 'font-status' }, loaded ? 'ready' : 'loading');
      }

      const tree = renderToSceneTree(React.createElement(FontConsumer));
      if (!tree) throw new Error('FontConsumer rendered no scene tree');
      expect(observedLoaded).toBe(true);
      expect(observedError).toBeNull();
      const textNode = tree.text ? tree : tree.children?.[0];
      expect(textNode?.text).toBe('ready');
    });
  });

  describe('expo-image-picker', () => {
    test('happy path: returns mock-injected asset URI, bytes, and dimensions for library and camera', async () => {
      const mockBytes = new Uint8Array([255, 216, 255, 224]);
      mockBridgeBus.setPermission('mediaLibrary', 'granted');
      mockBridgeBus.setPermission('camera', 'granted');
      mockBridgeBus.setImagePickerAssets([
        {
          uri: 'file:///mock/seoul-tower.jpg',
          width: 1170,
          height: 2532,
          type: 'image',
          fileName: 'seoul-tower.jpg',
          mimeType: 'image/jpeg',
          bytes: mockBytes,
        },
      ]);

      const libPerm = await ExpoImagePicker.requestMediaLibraryPermissionsAsync();
      expect(libPerm.granted).toBe(true);
      const camPerm = await ExpoImagePicker.requestCameraPermissionsAsync();
      expect(camPerm.granted).toBe(true);

      const libRes = await ExpoImagePicker.launchImageLibraryAsync({
        mediaTypes: ExpoImagePicker.MediaTypeOptions.Images,
        allowsEditing: true,
        quality: 0.9,
      });
      expect(libRes.canceled).toBe(false);
      expect(libRes.assets?.length).toBe(1);
      expect(libRes.assets?.[0]?.uri).toBe('file:///mock/seoul-tower.jpg');
      expect(libRes.assets?.[0]?.width).toBe(1170);
      expect(libRes.assets?.[0]?.height).toBe(2532);
      expect(libRes.assets?.[0]?.bytes).toEqual(mockBytes);

      const camRes = await ExpoImagePicker.launchCameraAsync({
        mediaTypes: ExpoImagePicker.MediaTypeOptions.Images,
      });
      expect(camRes.canceled).toBe(false);
      expect(camRes.assets?.[0]?.uri).toBe('file:///mock/seoul-tower.jpg');
    });

    test('falls back to browser file-picker callback when no mock assets are injected', async () => {
      mockBridgeBus.setPermission('mediaLibrary', 'granted');
      mockBridgeBus.setBrowserFilePickerHandler(async () => ({
        canceled: false,
        assets: [
          {
            uri: 'blob:https://openpeach.local/picked-1',
            width: 800,
            height: 600,
            type: 'image',
          },
        ],
      }));

      const res = await ExpoImagePicker.launchImageLibraryAsync();
      expect(res.canceled).toBe(false);
      expect(res.assets?.[0]?.uri).toBe('blob:https://openpeach.local/picked-1');
    });

    test('failure path: denied mediaLibrary or camera permissions reject cleanly', async () => {
      mockBridgeBus.setPermission('mediaLibrary', 'denied');
      mockBridgeBus.setPermission('camera', 'denied');

      const libPerm = await ExpoImagePicker.requestMediaLibraryPermissionsAsync();
      expect(libPerm.granted).toBe(false);
      expect(libPerm.status).toBe('denied');

      const camPerm = await ExpoImagePicker.requestCameraPermissionsAsync();
      expect(camPerm.granted).toBe(false);
      expect(camPerm.status).toBe('denied');

      await expect(ExpoImagePicker.launchImageLibraryAsync()).rejects.toThrow(
        /media library permission denied/i
      );
      await expect(ExpoImagePicker.launchCameraAsync()).rejects.toThrow(
        /camera permission denied/i
      );
    });
  });

  describe('Linking & Mock Bridge Bus', () => {
    test('Linking in @openpeach/react-native shares the same instance and delivers deep links + call logs', async () => {
      expect(Linking).toBe(BridgeLinking);

      const callLog: BridgeCallLogEntry[] = [];
      const stateSnapshots: MockBridgeState[] = [];
      const unsubLog = mockBridgeBus.onCallLog((entry) => callLog.push(entry));
      const unsubState = mockBridgeBus.subscribe((state) => stateSnapshots.push(state));

      mockBridgeBus.setInitialURL('openpeach://home?tab=feed');
      expect(await Linking.getInitialURL()).toBe('openpeach://home?tab=feed');

      expect(await Linking.canOpenURL('https://openpeach.dev')).toBe(true);
      expect(await Linking.canOpenURL('openpeach://profile/1')).toBe(true);
      expect(await Linking.canOpenURL('not-a-valid-url')).toBe(false);

      expect(await Linking.openURL('https://openpeach.dev/docs')).toBe(true);

      const receivedUrls: string[] = [];
      const sub = Linking.addEventListener('url', ({ url }) => {
        receivedUrls.push(url);
      });

      triggerMockDeepLink('openpeach://item/42');
      expect(receivedUrls).toEqual(['openpeach://item/42']);

      sub.remove();
      triggerMockDeepLink('openpeach://item/99');
      expect(receivedUrls).toEqual(['openpeach://item/42']);

      expect(stateSnapshots.length).toBeGreaterThan(0);
      expect(callLog.some((e) => e.module === 'Linking' && e.method === 'openURL')).toBe(true);
      expect(callLog.some((e) => e.module === 'Linking' && e.method === 'triggerMockDeepLink')).toBe(true);

      unsubLog();
      unsubState();
    });
  });

  describe('Bundler registration for expo-location, expo-image, expo-font, expo-image-picker', () => {
    test('bundles an app importing all 4 Expo bridges + Linking and shares the live host Mock Bridge Bus', async () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-t13-bundle-'));
      try {
        const appPath = path.join(tmpDir, 'App.tsx');
        fs.writeFileSync(
          appPath,
          `
import * as Location from 'expo-location';
import { Image as ExpoImageComponent } from 'expo-image';
import * as Font from 'expo-font';
import * as ImagePicker from 'expo-image-picker';
import { Linking } from 'react-native';

export async function runBridgeSmokeTest() {
  const pos = await Location.getCurrentPositionAsync();
  await Font.loadAsync('BundledFont', new Uint8Array([0, 1, 0, 0]));
  const fontLoaded = Font.isLoaded('BundledFont');
  const picked = await ImagePicker.launchImageLibraryAsync();
  const imgNode = ExpoImageComponent({
    source: { uri: picked.assets?.[0]?.uri ?? 'fallback.png' },
    contentFit: 'cover',
    style: { width: 100, height: 100 },
  });
  const initialUrl = await Linking.getInitialURL();
  return { pos, fontLoaded, picked, imgNode, initialUrl };
}
`,
          'utf8'
        );

        mockBridgeBus.setPermission('location', 'granted');
        mockBridgeBus.setLocation({ latitude: 37.5665, longitude: 126.978 });
        mockBridgeBus.setPermission('mediaLibrary', 'granted');
        mockBridgeBus.setImagePickerAssets([
          { uri: 'file:///bundled/picked.png', width: 640, height: 480, type: 'image' },
        ]);
        mockBridgeBus.setInitialURL('openpeach://bundled');

        const bundled = await bundleReactNativeApp({ entryPath: appPath });
        const mod = await bundled.loadModule<{
          runBridgeSmokeTest: () => Promise<{
            pos: LocationObject;
            fontLoaded: boolean;
            picked: { canceled: boolean; assets: Array<{ uri: string }> | null };
            imgNode: { type: string; imagePath?: string; contentMode?: string };
            initialUrl: string | null;
          }>;
        }>();

        const res = await mod.runBridgeSmokeTest();
        expect(res.pos.coords.latitude).toBe(37.5665);
        expect(res.pos.coords.longitude).toBe(126.978);
        expect(res.fontLoaded).toBe(true);
        expect(res.picked.canceled).toBe(false);
        expect(res.picked.assets?.[0]?.uri).toBe('file:///bundled/picked.png');
        expect(res.imgNode.type).toBe('Image');
        expect(res.imgNode.imagePath).toBe('file:///bundled/picked.png');
        expect(res.imgNode.contentMode).toBe('cover');
        expect(res.initialUrl).toBe('openpeach://bundled');
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    });
  });
});
