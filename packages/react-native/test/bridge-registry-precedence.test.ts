import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import React from 'react';
import {
  clearRegisteredSkiaFonts,
  getRegisteredSkiaFonts,
} from '../../core/src/skia-renderer.ts';
import {
  BRIDGE_REGISTRY,
  DEFAULT_SAFE_AREA_INSETS,
  EXPO_CORE_BRIDGE_PATH,
  STORAGE_BRIDGE_PATH,
  bundleReactNativeApp,
  bundleResolvedReactNativeProject,
  getImplementedBridgeEntry,
  hasImplementedBridge,
  isRegisteredBridgePackage,
  mockBridgeBus,
  registerBridgeEntry,
  resetBridgeRegistry,
  resetCommunityStubDiagnostics,
  resetMockBridgeBus,
  type BridgeCallLogEntry,
} from '../src/index.ts';
import { renderToSceneTree } from '../src/reconciler.ts';

const createdTempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  createdTempDirs.push(dir);
  return dir;
}

afterAll(() => {
  for (const dir of createdTempDirs) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('Todo 4: RN Bridge Precedence Fix & Unified Module Registry', () => {
  beforeEach(() => {
    resetBridgeRegistry();
    resetMockBridgeBus();
    resetCommunityStubDiagnostics();
    clearRegisteredSkiaFonts();
  });

  afterEach(() => {
    resetBridgeRegistry();
    resetMockBridgeBus();
    resetCommunityStubDiagnostics();
    clearRegisteredSkiaFonts();
  });

  describe('Unified declarative bridge registry (bridges/registry.ts)', () => {
    test('maps all Wave 1 canonical packages to authoritative bridge entrypoints', () => {
      const wave1Expo = [
        'expo-image',
        'expo-font',
        'expo-image-picker',
        'expo-location',
      ];
      for (const pkg of wave1Expo) {
        expect(hasImplementedBridge(pkg)).toBe(true);
        const entry = getImplementedBridgeEntry(pkg);
        expect(entry).toBeDefined();
        expect(entry?.entrypoint).toBe(EXPO_CORE_BRIDGE_PATH);
        expect(fs.existsSync(entry!.entrypoint)).toBe(true);
      }

      const wave1Storage = [
        '@react-native-async-storage/async-storage',
        'expo-secure-store',
      ];
      for (const pkg of wave1Storage) {
        expect(hasImplementedBridge(pkg)).toBe(true);
        const entry = getImplementedBridgeEntry(pkg);
        expect(entry).toBeDefined();
        expect(entry?.entrypoint).toBe(STORAGE_BRIDGE_PATH);
        expect(fs.existsSync(entry!.entrypoint)).toBe(true);
      }
    });

    test('declares extensible Wave 2 slots for core RN libraries and implemented Wave 2 Expo SDKs', () => {
      const wave2ImplementedCore = [
        'expo-router',
        'react-native-reanimated',
        'react-native-gesture-handler',
        'react-native-svg',
      ];
      const wave2Planned = [
        'expo-linking',
      ];
      const wave2ImplementedExpoSdks = [
        'expo-camera',
        'expo-av',
        'expo-audio',
        'expo-notifications',
        'expo-haptics',
        'expo-clipboard',
        'expo-sharing',
        'expo-file-system',
        'expo-constants',
        'expo-device',
        '@react-native-community/netinfo',
      ];

      for (const pkg of wave2ImplementedCore) {
        expect(isRegisteredBridgePackage(pkg)).toBe(true);
        expect(hasImplementedBridge(pkg)).toBe(true);
        const entry = BRIDGE_REGISTRY.get(pkg);
        expect(entry?.wave).toBe(2);
        expect(entry?.status).toBe('implemented');
        expect(entry?.entrypoint).toBeTruthy();
        expect(fs.existsSync(entry!.entrypoint!)).toBe(true);
      }

      for (const pkg of wave2Planned) {
        expect(isRegisteredBridgePackage(pkg)).toBe(true);
        expect(hasImplementedBridge(pkg)).toBe(false);
        const entry = BRIDGE_REGISTRY.get(pkg);
        expect(entry?.wave).toBe(2);
        expect(entry?.status).toBe('planned');
        expect(entry?.entrypoint).toBeNull();
      }

      for (const pkg of wave2ImplementedExpoSdks) {
        expect(isRegisteredBridgePackage(pkg)).toBe(true);
        expect(hasImplementedBridge(pkg)).toBe(true);
        const entry = getImplementedBridgeEntry(pkg);
        expect(entry?.wave).toBe(2);
        expect(entry?.status).toBe('implemented');
        expect(entry?.entrypoint.endsWith('bridges/expo-extended.ts')).toBe(true);
        expect(fs.existsSync(entry!.entrypoint)).toBe(true);
      }
    });

    test('adversarial (malformed_input): rejects invalid bridge registrations', () => {
      expect(() =>
        registerBridgeEntry({
          packageName: '',
          status: 'planned',
          wave: 2,
          category: 'expo-sdk',
          entrypoint: null,
          description: 'invalid empty name',
        })
      ).toThrow(/packageName/i);

      expect(() =>
        registerBridgeEntry({
          packageName: 'expo-broken-bridge',
          status: 'implemented',
          wave: 2,
          category: 'expo-sdk',
          entrypoint: null,
          description: 'missing entrypoint',
        })
      ).toThrow(/entrypoint/i);
    });
  });

  describe('Happy path: real bridges take precedence over inline stubs & local node_modules', () => {
    test('bundleResolvedReactNativeProject resolves expo-image, expo-font, expo-image-picker to real bridges/expo-core.ts and triggers MockBridgeBus', async () => {
      const projectDir = makeTempDir('openpeach-t4-happy-project-');
      const outDir = makeTempDir('openpeach-t4-happy-out-');

      fs.mkdirSync(path.join(projectDir, 'node_modules/expo-image-picker'), { recursive: true });
      fs.writeFileSync(
        path.join(projectDir, 'package.json'),
        JSON.stringify(
          {
            name: 't4-bridge-precedence-app',
            main: './App.tsx',
            dependencies: {
              react: '19.0.0',
              'react-native': '0.76.0',
              'expo-image': '^2.0.0',
              'expo-font': '^13.0.0',
              'expo-image-picker': '^16.0.0',
            },
          },
          null,
          2
        )
      );

      // Poison local node_modules with a fake stub to prove registry bridge wins over local node_modules too.
      fs.writeFileSync(
        path.join(projectDir, 'node_modules/expo-image-picker/package.json'),
        JSON.stringify({ name: 'expo-image-picker', main: 'index.js' })
      );
      fs.writeFileSync(
        path.join(projectDir, 'node_modules/expo-image-picker/index.js'),
        `module.exports = { launchImageLibraryAsync: async () => ({ canceled: true, assets: null, poisoned: true }) };\n`
      );

      fs.writeFileSync(
        path.join(projectDir, 'App.tsx'),
        `
import { Image as ExpoImageComponent } from 'expo-image';
import * as Font from 'expo-font';
import * as ImagePicker from 'expo-image-picker';

export async function runPrecedenceCheck() {
  await Font.loadAsync('PrecedenceSans', new Uint8Array([0, 1, 0, 0, 1, 2, 3, 4]));
  const fontLoaded = Font.isLoaded('PrecedenceSans');
  const picked = await ImagePicker.launchImageLibraryAsync({ quality: 0.9 });
  const imgNode = ExpoImageComponent({
    testID: 'precedence-hero',
    source: { uri: picked.assets?.[0]?.uri ?? 'fallback.png' },
    contentFit: 'cover',
    style: { width: 200, height: 150 },
  });
  return { fontLoaded, picked, imgNode };
}
`,
        'utf8'
      );

      mockBridgeBus.setPermission('mediaLibrary', 'granted');
      mockBridgeBus.setImagePickerAssets([
        {
          uri: 'file:///mock-bus/tokyo-sunset.png',
          width: 1280,
          height: 720,
          type: 'image',
        },
      ]);

      const callLog: BridgeCallLogEntry[] = [];
      const unsub = mockBridgeBus.onCallLog((entry) => callLog.push(entry));

      try {
        const bundled = await bundleResolvedReactNativeProject(projectDir, { outDir });

        // Must reference the real externalized bridges/expo-core.ts, never an inline stub.
        expect(bundled.code).toContain('bridges/expo-core.ts');
        expect(bundled.code).not.toContain('poisoned');
        expect(bundled.diagnostics).toEqual([]);

        const mod = await bundled.loadModule<{
          runPrecedenceCheck: () => Promise<{
            fontLoaded: boolean;
            picked: { canceled: boolean; assets: Array<{ uri: string; width: number; height: number }> | null };
            imgNode: { type: string; testID?: string; imagePath?: string; contentMode?: string };
          }>;
        }>();

        const res = await mod.runPrecedenceCheck();

        // ImagePicker resolved to real ExpoImagePicker and triggered MockBridgeBus
        expect(res.picked.canceled).toBe(false);
        expect(res.picked.assets?.[0]?.uri).toBe('file:///mock-bus/tokyo-sunset.png');
        expect(res.picked.assets?.[0]?.width).toBe(1280);
        expect(
          callLog.some(
            (e) =>
              e.module === 'expo-image-picker' &&
              e.method === 'launchImageLibraryAsync' &&
              e.status === 'ok'
          )
        ).toBe(true);

        // Font resolved to real ExpoFont and registered with host Skia font registry + MockBridgeBus
        expect(res.fontLoaded).toBe(true);
        expect(getRegisteredSkiaFonts()).toContain('PrecedenceSans');
        expect(
          callLog.some(
            (e) => e.module === 'expo-font' && e.method === 'loadAsync' && e.status === 'ok'
          )
        ).toBe(true);

        // ExpoImage resolved to real ExpoImageComponent
        expect(res.imgNode.type).toBe('Image');
        expect(res.imgNode.testID).toBe('precedence-hero');
        expect(res.imgNode.imagePath).toBe('file:///mock-bus/tokyo-sunset.png');
        expect(res.imgNode.contentMode).toBe('cover');
      } finally {
        unsub();
      }
    });
  });

  describe('Failure path & fallback precedence: unshimmed community modules', () => {
    test('importing unknown react-native-unimplemented-xyz falls back to openpeach-rn-community-stub with a single structured warning and zero build crash', async () => {
      const fixtureDir = makeTempDir('openpeach-t4-unimpl-src-');
      const outDir = makeTempDir('openpeach-t4-unimpl-out-');
      const entryPath = path.join(fixtureDir, 'App.tsx');

      fs.writeFileSync(
        entryPath,
        `
import UnimplDefault, { namedAction } from 'react-native-unimplemented-xyz';

export function invokeUnimplemented() {
  const r1 = UnimplDefault.alpha('first');
  const r2 = UnimplDefault.beta(42);
  const r3 = namedAction('third');
  return { r1, r2, r3 };
}
`,
        'utf8'
      );

      const warnSpy = spyOn(console, 'warn').mockImplementation(() => {});
      try {
        const bundled = await bundleReactNativeApp({ entryPath, outDir });
        expect(fs.existsSync(bundled.bundlePath)).toBe(true);

        // Build-time diagnostic recorded exactly once
        expect(bundled.diagnostics.length).toBe(1);
        expect(bundled.diagnostics[0]).toMatchObject({
          code: 'OPENPEACH_RN_UNSHIMMED_MODULE',
          level: 'warn',
          module: 'react-native-unimplemented-xyz',
        });

        const mod = await bundled.loadModule<{
          invokeUnimplemented: () => { r1: unknown; r2: unknown; r3: unknown };
        }>();

        // Invoke multiple methods repeatedly — diagnostic must still fire ONLY ONCE
        const first = mod.invokeUnimplemented();
        const second = mod.invokeUnimplemented();
        expect(first).toEqual({ r1: undefined, r2: undefined, r3: undefined });
        expect(second).toEqual({ r1: undefined, r2: undefined, r3: undefined });

        const matchingWarns = warnSpy.mock.calls.filter((call) =>
          String(call[0]).includes('react-native-unimplemented-xyz')
        );
        expect(matchingWarns.length).toBe(1);

        const g = globalThis as unknown as {
          __openpeachCommunityDiagnostics?: Array<{
            code: string;
            level: string;
            module: string;
            message: string;
          }>;
          __openpeachCommunityCalls?: Array<{
            module: string;
            method: string;
            args: unknown[];
          }>;
        };

        const runtimeDiags = (g.__openpeachCommunityDiagnostics ?? []).filter(
          (d) => d.module === 'react-native-unimplemented-xyz'
        );
        expect(runtimeDiags.length).toBe(1);
        expect(runtimeDiags[0]?.code).toBe('OPENPEACH_RN_UNSHIMMED_MODULE');
        expect(runtimeDiags[0]?.level).toBe('warn');

        const recordedCalls = (g.__openpeachCommunityCalls ?? []).filter(
          (c) => c.module === 'react-native-unimplemented-xyz'
        );
        expect(recordedCalls.length).toBe(6);
        expect(recordedCalls.map((c) => c.method)).toEqual([
          'alpha',
          'beta',
          'namedAction',
          'alpha',
          'beta',
          'namedAction',
        ]);
      } finally {
        warnSpy.mockRestore();
      }
    });

    test('createProjectResolverPlugin adapters (e.g. react-native-safe-area-context) take precedence over openpeach-rn-community-stub', async () => {
      const projectDir = makeTempDir('openpeach-t4-tier-order-src-');
      const outDir = makeTempDir('openpeach-t4-tier-order-out-');

      fs.writeFileSync(
        path.join(projectDir, 'package.json'),
        JSON.stringify({ name: 't4-tier-order-app', main: './App.tsx' })
      );
      fs.writeFileSync(
        path.join(projectDir, 'App.tsx'),
        `
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Unimpl from 'react-native-unimplemented-xyz';

export const observed = {};

export function TierProbe() {
  observed.insets = useSafeAreaInsets();
  observed.res = Unimpl.ping();
  return null;
}
`,
        'utf8'
      );

      const warnSpy = spyOn(console, 'warn').mockImplementation(() => {});
      try {
        const bundled = await bundleResolvedReactNativeProject(projectDir, { outDir });

        // Only the unimplemented package should appear in fallback diagnostics
        expect(bundled.diagnostics.map((d) => d.module)).toEqual([
          'react-native-unimplemented-xyz',
        ]);

        const mod = await bundled.loadModule<{
          TierProbe: () => null;
          observed: {
            insets?: { top: number; bottom: number; left: number; right: number };
            res?: unknown;
          };
        }>();

        // Hooks only run inside a render, as in a real app.
        renderToSceneTree(React.createElement(mod.TierProbe));
        expect(mod.observed.insets).toEqual({ ...DEFAULT_SAFE_AREA_INSETS });
        expect('res' in mod.observed).toBe(true);
        expect(mod.observed.res).toBeUndefined();
      } finally {
        warnSpy.mockRestore();
      }
    });
  });
});
