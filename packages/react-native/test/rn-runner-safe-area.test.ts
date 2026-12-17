import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, test } from 'bun:test';
import { DEVICE_PRESETS } from '../../core/src/device-presets.ts';
import { findByTestId } from '../../core/src/scene.ts';
import { runReactNativeApp } from '../src/rn-runner.ts';
import { Dimensions } from '../src/index.ts';
import { DeviceType, ExpoConstants, ExpoDevice, resetExtendedBridges } from '../src/bridges/expo-extended.ts';

const fixtureDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-rn-safe-area-'));
const entryPath = path.join(fixtureDir, 'App.js');
fs.writeFileSync(
  entryPath,
  `import React from 'react';
import { SafeAreaView, View } from 'react-native';
export default function App() {
  return React.createElement(
    SafeAreaView,
    // RN's iOS SafeAreaView has no default style (Libraries/Components/SafeAreaView/SafeAreaView.js):
    // it fills the window, and so takes every inset as padding, only when the app styles it flex: 1.
    { testID: 'safe-root', style: { flex: 1 } },
    React.createElement(View, { testID: 'safe-child', style: { height: 10 } })
  );
}
`
);

const deviceEntryPath = path.join(fixtureDir, 'DeviceApp.js');
fs.writeFileSync(
  deviceEntryPath,
  `import React from 'react';
import { Text } from 'react-native';
import * as Device from 'expo-device';
import Constants from 'expo-constants';
export default function App() {
  return React.createElement(Text, { testID: 'device-info' }, [
    Device.modelName,
    String(Device.deviceType),
    Device.osName,
    String(Constants.statusBarHeight),
  ].join('|'));
}
`
);

afterAll(() => {
  fs.rmSync(fixtureDir, { recursive: true, force: true });
  resetExtendedBridges();
});

describe('runReactNativeApp device safe area', () => {
  test('Dimensions reports the device pixel ratio, not the 1x render scale', async () => {
    const ipad = DEVICE_PRESETS['ipad-pro-11'];
    const result = await runReactNativeApp({
      entryPath,
      device: 'ipad-pro-11',
      width: ipad.width,
      height: ipad.height,
      scale: 1,
      includeStatusBar: false,
    });
    try {
      expect(Dimensions.get('window')).toMatchObject({ width: ipad.width, height: ipad.height, scale: ipad.scale });
    } finally {
      result.root.unmount();
    }
  });

  test('SafeAreaView uses the safeArea option (ipad-pro-11 preset insets)', async () => {
    const ipad = DEVICE_PRESETS['ipad-pro-11'];
    const result = await runReactNativeApp({
      entryPath,
      width: ipad.width,
      height: ipad.height,
      scale: 1,
      safeArea: ipad.safeArea,
      includeStatusBar: false,
    });
    try {
      expect(result.sceneTree.style.paddingTop).toBe(ipad.safeArea.top);
      expect(result.sceneTree.style.paddingBottom).toBe(ipad.safeArea.bottom);
      const child = findByTestId(result.layoutTree, 'safe-child');
      expect(child?.modelRect.y).toBe(ipad.safeArea.top);
    } finally {
      result.root.unmount();
    }
  });

  test('the running device drives expo-device and expo-constants (ipad-pro-11)', async () => {
    const ipad = DEVICE_PRESETS['ipad-pro-11'];
    const result = await runReactNativeApp({
      entryPath: deviceEntryPath,
      device: 'ipad-pro-11',
      width: ipad.width,
      height: ipad.height,
      scale: 1,
      includeStatusBar: false,
    });
    try {
      expect(ExpoDevice.modelName).toBe(ipad.modelName);
      expect(ExpoDevice.deviceType).toBe(DeviceType.TABLET);
      expect(ExpoConstants.statusBarHeight).toBe(ipad.statusBarHeight);
      // The bundled app reads the same bridge singletons while rendering.
      expect(findByTestId(result.layoutTree, 'device-info')?.text).toBe(
        [ipad.modelName, String(DeviceType.TABLET), 'iPadOS', String(ipad.statusBarHeight)].join('|')
      );
    } finally {
      result.root.unmount();
    }
  });
});
