import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  buildPhase3bFabricWasmModule,
  findUpstreamReactNativeDir,
  type BuildPhase3bFabricWasmResult,
} from '../../core/src/native-package-builder.ts';
import {
  decodeCommit,
  OP_COMMIT,
  OP_FIELD,
  OP_KIND,
  OP_VT,
} from '../../core/src/scene-commit-format.ts';
import { autolinkAndBuildNativePackages } from '../../react-native/src/autolinking.ts';
import { createFabricBridge } from '../../react-native/src/fabric-bridge.ts';
import { bundleResolvedReactNativeProject } from '../../react-native/src/project-resolver.ts';

const REPO_ROOT = path.resolve(import.meta.dir, '../../..');
const hasUpstreamReactNativeSources = findUpstreamReactNativeDir(REPO_ROOT) !== null;
const PHASE3B_BUILD_DIR = path.join(REPO_ROOT, '.omo/build-cache/phase3b');

describe('Phase 3b — Real Upstream C++/ObjC++ -> wasm32 Compilation, Link & Fabric JSI/SceneCommit Proof', () => {
  let built: BuildPhase3bFabricWasmResult;

  test.skipIf(!hasUpstreamReactNativeSources)('compiles real upstream ReactCommon Yoga + ObjCRuntime + JSIHost + ObjC++ (.mm) and links runnable wasm32 reactor', () => {
    const rnDir = findUpstreamReactNativeDir(REPO_ROOT);
    expect(rnDir).not.toBeNull();

    built = buildPhase3bFabricWasmModule({
      workspaceRoot: REPO_ROOT,
      buildDir: PHASE3B_BUILD_DIR,
    });

    // Verify all real compiled artifacts exist and are non-empty
    expect(fs.existsSync(built.objcRuntimeObject.objectPath)).toBe(true);
    expect(built.objcRuntimeObject.bytesSize).toBeGreaterThan(1000);

    expect(fs.existsSync(built.jsiHostObject.objectPath)).toBe(true);
    expect(built.jsiHostObject.bytesSize).toBeGreaterThan(5000);

    // Real upstream Yoga: 16 C++20 translation units compiled & archived into libyoga.a
    expect(built.yogaPackage.objectFiles.length).toBeGreaterThanOrEqual(14);
    expect(built.yogaPackage.archivePath).not.toBeNull();
    expect(fs.existsSync(built.yogaPackage.archivePath!)).toBe(true);
    expect(built.yogaPackage.totalObjectBytes).toBeGreaterThan(20_000);

    // Real Objective-C++ (.mm) compiled with gnustep-1.9 + -fno-exceptions + -fno-objc-exceptions
    expect(fs.existsSync(built.objcxxViewObject.objectPath)).toBe(true);
    expect(built.objcxxViewObject.bytesSize).toBeGreaterThan(200);
    expect(built.objcxxViewObject.command).toContain('-fobjc-runtime=gnustep-1.9');
    expect(built.objcxxViewObject.command).toContain('-fno-exceptions');
    expect(built.objcxxViewObject.command).toContain('-fno-objc-exceptions');

    // Linked wasm32 reactor module passes WebAssembly validation
    expect(fs.existsSync(built.wasmPath)).toBe(true);
    expect(built.wasmBytes.byteLength).toBeGreaterThan(30_000);
    expect(WebAssembly.validate(built.wasmBytes)).toBe(true);
  }, 60_000);

  test.skipIf(!hasUpstreamReactNativeSources)('instantiates linked wasm32 module in FabricBridge and executes real JS <-> C++ JSI <-> binary SceneCommit round-trip', async () => {
    expect(built).toBeDefined();
    const bridge = createFabricBridge({ viewport: { width: 393, height: 852, scale: 3 } });
    const loaded = await bridge.loadWasmModule(built.wasmBytes);

    // 1. C++ WasmJSIRuntime initialized and installed nativeFabricUIManager & __turboModuleProxy onto globalObject
    expect(loaded.initResult).toBe(1);
    expect(typeof loaded.exports.op_jsi_fabric_node_count).toBe('function');
    expect(typeof loaded.exports.openpeach_scene_commit).toBe('function');

    const wasmUi = bridge.globalObject.nativeFabricUIManager as {
      createNode: (
        tag: number,
        viewName: string,
        rootTag: number,
        props: Record<string, unknown>,
        eventTarget: unknown,
      ) => Record<string, unknown>;
      completeRoot: (rootTag: number, childSet: unknown) => void;
    };
    expect(typeof wasmUi.createNode).toBe('function');
    expect(typeof wasmUi.completeRoot).toBe('function');

    // 2. Host JS -> Wasm C++ JSI HostFunction -> C++ FabricShadowNode -> HostObject Proxy readback
    const nodeA = wasmUi.createNode(101, 'RCTView', 1, { width: 361, height: 120, opacity: 0.9 }, null);
    const nodeB = wasmUi.createNode(102, 'RCTParagraph', 1, { width: 361, height: 200, opacity: 1.0 }, null);

    expect(nodeA.tag).toBe(101);
    expect(nodeA.viewName).toBe('RCTView');
    expect(nodeA.surfaceId).toBe(1);
    expect(nodeA.width).toBe(361);
    expect(nodeA.height).toBe(120);
    expect(nodeA.opacity).toBeCloseTo(0.9, 5);

    expect(nodeB.tag).toBe(102);
    expect(nodeB.viewName).toBe('RCTParagraph');
    expect(loaded.exports.op_jsi_fabric_node_count()).toBe(2);

    wasmUi.completeRoot(1, [nodeA, nodeB]);
    expect(loaded.exports.op_jsi_fabric_root_commits()).toBe(1);

    // Verify no runaway JSI handle leaks across repeated JS <-> C++ calls
    const beforeHandles = bridge.getStats().handleStats.liveSlots;
    for (let i = 0; i < 50; i++) {
      const n = wasmUi.createNode(200 + i, 'RCTView', 1, { width: 100, height: 40, opacity: 1 }, null);
      expect(n.tag).toBe(200 + i);
    }
    const afterHandles = bridge.getStats().handleStats.liveSlots;
    expect(afterHandles - beforeHandles).toBeLessThanOrEqual(5);

    // 3. Real upstream C++ Yoga flexbox layout + ObjC++ view tag + binary OP_COMMIT buffer from wasm32
    const commitBytes = loaded.commitFromWasm(393, 852, 120, 200, 16, 1);
    expect(commitBytes.byteLength).toBeGreaterThan(OP_COMMIT.HEADER_SIZE);

    const view = new DataView(commitBytes.buffer, commitBytes.byteOffset, commitBytes.byteLength);
    expect(view.getUint32(OP_COMMIT.HEADER_OFFSET_MAGIC, true)).toBe(OP_COMMIT.MAGIC);

    // Decode with reference SceneCommit decoder and assert exact Yoga-computed geometry
    const decoded = decodeCommit(commitBytes);
    expect(decoded.sequence).toBe(1);
    expect(decoded.ops.length).toBe(8);

    const creates = decoded.ops.filter((op) => op.op === 'create');
    expect(creates).toEqual([
      { op: 'create', id: 1, kind: OP_KIND.ROOT },
      { op: 'create', id: 2, kind: OP_KIND.LAYER },
      { op: 'create', id: 3, kind: OP_KIND.LAYER },
    ]);

    const setLayers = decoded.ops.filter((op) => op.op === 'setLayer');
    const child1Layer = setLayers.find((op) => op.id === 2)!;
    const child2Layer = setLayers.find((op) => op.id === 3)!;

    const child1Bounds = child1Layer.fields.find((f) => f.field === OP_FIELD.BOUNDS.id)!.value;
    const child1Pos = child1Layer.fields.find((f) => f.field === OP_FIELD.POSITION.id)!.value;
    const child2Bounds = child2Layer.fields.find((f) => f.field === OP_FIELD.BOUNDS.id)!.value;
    const child2Pos = child2Layer.fields.find((f) => f.field === OP_FIELD.POSITION.id)!.value;

    // Yoga column layout: root 393x852 with 16pt padding -> inner width = 361
    // child1: left=16, top=16, w=361, h=120 -> center=(196.5, 76)
    // child2: left=16, top=136, w=361, h=200 -> center=(196.5, 236)
    expect(child1Bounds).toEqual({ type: OP_VT.RECT, value: [0, 0, 361, 120] });
    expect(child1Pos).toEqual({ type: OP_VT.VEC2, value: [196.5, 76] });
    expect(child2Bounds).toEqual({ type: OP_VT.RECT, value: [0, 0, 361, 200] });
    expect(child2Pos).toEqual({ type: OP_VT.VEC2, value: [196.5, 236] });

    // 4. SceneCommitApplier inside FabricBridge ingested the wasm binary commit into Scene IR
    expect(bridge.applier.sequence).toBe(1);
    expect(bridge.applier.layerCount).toBe(3);
    const scene = bridge.toSceneInput();
    expect(scene).not.toBeNull();
    expect(scene!.children?.length).toBe(2);
  });
});

function writeFixtureFile(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, 'utf8');
}

function createAutolinkedFixtureProject(options: { includeXcframework?: boolean } = {}): {
  rootDir: string;
  cacheDir: string;
  cleanup: () => void;
} {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-t15-autolink-'));
  const cacheDir = path.join(rootDir, '.native-cache');
  const nmDir = path.join(rootDir, 'node_modules');

  writeFixtureFile(
    path.join(rootDir, 'package.json'),
    JSON.stringify(
      {
        name: 't15-autolink-fixture',
        version: '1.0.0',
        main: 'App.tsx',
        dependencies: {
          react: '^19.0.0',
          'react-native': '^0.80.0',
          'expo-router': '^4.0.0',
          'expo-image': '^2.0.0',
          'expo-font': '^13.0.0',
          'expo-secure-store': '^14.0.0',
          '@expo/vector-icons': '^14.0.0',
          '@react-native-async-storage/async-storage': '^2.0.0',
          'react-native-mmkv': '^3.0.0',
          'react-native-safe-area-context': '^5.0.0',
          'react-native-screens': '^4.0.0',
          'react-native-gesture-handler': '^2.20.0',
          'react-native-svg': '^15.8.0',
          'react-native-reanimated': '^3.16.0',
          'expo-modules-core': '^2.0.0',
        },
      },
      null,
      2,
    ),
  );

  // 1. react-native-safe-area-context (ObjC++ .mm)
  writeFixtureFile(
    path.join(nmDir, 'react-native-safe-area-context/package.json'),
    JSON.stringify({ name: 'react-native-safe-area-context', version: '5.0.0' }),
  );
  writeFixtureFile(
    path.join(nmDir, 'react-native-safe-area-context/react-native-safe-area-context.podspec'),
    `Pod::Spec.new do |s|
  s.name = "react-native-safe-area-context"
  s.version = "5.0.0"
  s.source_files = "apple/**/*.{mm,h}"
end\n`,
  );
  writeFixtureFile(
    path.join(nmDir, 'react-native-safe-area-context/apple/RNCSafeAreaView.mm'),
    `#include <stdint.h>
#include "objc/runtime.h"
extern "C" int32_t op_safe_area_top(int32_t scale) {
  SEL sel = sel_registerName("safeAreaInsets");
  return sel_getName(sel) ? (62 * scale) : 0;
}\n`,
  );

  // 2. react-native-screens (ObjC++ .mm)
  writeFixtureFile(
    path.join(nmDir, 'react-native-screens/package.json'),
    JSON.stringify({ name: 'react-native-screens', version: '4.0.0' }),
  );
  writeFixtureFile(
    path.join(nmDir, 'react-native-screens/RNScreens.podspec'),
    `Pod::Spec.new do |s|
  s.name = "RNScreens"
  s.version = "4.0.0"
  s.source_files = "ios/**/*.{mm,h}"
end\n`,
  );
  writeFixtureFile(
    path.join(nmDir, 'react-native-screens/ios/RNSScreenStack.mm'),
    `#include <stdint.h>
#include "objc/runtime.h"
extern "C" int32_t op_screens_header_height(int32_t largeTitle) {
  SEL sel = sel_registerName("navigationBar");
  return sel_getName(sel) ? (largeTitle ? 96 : 54) : 0;
}\n`,
  );

  // 3. react-native-gesture-handler (C++20 .cpp)
  writeFixtureFile(
    path.join(nmDir, 'react-native-gesture-handler/package.json'),
    JSON.stringify({ name: 'react-native-gesture-handler', version: '2.20.0' }),
  );
  writeFixtureFile(
    path.join(nmDir, 'react-native-gesture-handler/RNGestureHandler.podspec'),
    `Pod::Spec.new do |s|
  s.name = "RNGestureHandler"
  s.version = "2.20.0"
  s.source_files = "cpp/**/*.{cpp,h}"
end\n`,
  );
  writeFixtureFile(
    path.join(nmDir, 'react-native-gesture-handler/cpp/RNGestureKernel.cpp'),
    `#include <stdint.h>
extern "C" int32_t op_gesture_recognize(int32_t dx, int32_t dy) {
  int32_t distSq = dx * dx + dy * dy;
  return distSq >= 100 ? 1 : 0;
}\n`,
  );

  // 4. react-native-svg (C11 .c)
  writeFixtureFile(
    path.join(nmDir, 'react-native-svg/package.json'),
    JSON.stringify({ name: 'react-native-svg', version: '15.8.0' }),
  );
  writeFixtureFile(
    path.join(nmDir, 'react-native-svg/RNSVG.podspec'),
    `Pod::Spec.new do |s|
  s.name = "RNSVG"
  s.version = "15.8.0"
  s.source_files = "apple/**/*.{c,h}"
end\n`,
  );
  writeFixtureFile(
    path.join(nmDir, 'react-native-svg/apple/RNSVGPathKernel.c'),
    `#include <stdint.h>
int32_t op_svg_path_len(int32_t segments) {
  return segments > 0 ? segments * 2 : 0;
}\n`,
  );

  // 5. react-native-reanimated (C++20 .cpp)
  writeFixtureFile(
    path.join(nmDir, 'react-native-reanimated/package.json'),
    JSON.stringify({ name: 'react-native-reanimated', version: '3.16.0' }),
  );
  writeFixtureFile(
    path.join(nmDir, 'react-native-reanimated/RNReanimated.podspec'),
    `Pod::Spec.new do |s|
  s.name = "RNReanimated"
  s.version = "3.16.0"
  s.source_files = "Common/cpp/**/*.{cpp,h}"
end\n`,
  );
  writeFixtureFile(
    path.join(nmDir, 'react-native-reanimated/Common/cpp/ReanimatedSpring.cpp'),
    `#include <stdint.h>
extern "C" int32_t op_reanimated_spring_step(int32_t current, int32_t target) {
  return current + ((target - current) / 2);
}\n`,
  );

  // 6. expo-image (ExpoModulesCore Swift module)
  writeFixtureFile(
    path.join(nmDir, 'expo-image/package.json'),
    JSON.stringify({ name: 'expo-image', version: '2.0.0' }),
  );
  writeFixtureFile(
    path.join(nmDir, 'expo-image/expo-module.config.json'),
    JSON.stringify({
      platforms: ['apple'],
      apple: { modules: ['ImageModule'], swiftModuleName: 'ExpoImage' },
    }),
  );
  writeFixtureFile(
    path.join(nmDir, 'expo-image/ios/ImageModule.swift'),
    `@_cdecl("op_expo_image_decode_tag")
public func opExpoImageDecodeTag(_ width: Int32, _ height: Int32) -> Int32 {
  return width &* height
}\n`,
  );

  // 7. expo-font (ExpoModulesCore Swift module)
  writeFixtureFile(
    path.join(nmDir, 'expo-font/package.json'),
    JSON.stringify({ name: 'expo-font', version: '13.0.0' }),
  );
  writeFixtureFile(
    path.join(nmDir, 'expo-font/expo-module.config.json'),
    JSON.stringify({
      platforms: ['apple'],
      apple: { modules: ['FontLoaderModule'], swiftModuleName: 'ExpoFont' },
    }),
  );
  writeFixtureFile(
    path.join(nmDir, 'expo-font/ios/FontLoaderModule.swift'),
    `@_cdecl("op_expo_font_register_tag")
public func opExpoFontRegisterTag(_ glyphCount: Int32) -> Int32 {
  return glyphCount &+ 1
}\n`,
  );

  // 8. expo-modules-core (Package.swift + expo-module.config.json Swift module)
  writeFixtureFile(
    path.join(nmDir, 'expo-modules-core/package.json'),
    JSON.stringify({ name: 'expo-modules-core', version: '2.0.0' }),
  );
  writeFixtureFile(
    path.join(nmDir, 'expo-modules-core/Package.swift'),
    `// swift-tools-version: 6.0
import PackageDescription
let package = Package(
  name: "ExpoModulesCore",
  targets: [
    .target(name: "ExpoModulesCore", path: "ios")
  ]
)\n`,
  );
  writeFixtureFile(
    path.join(nmDir, 'expo-modules-core/ios/ExpoCoreRuntime.swift'),
    `@_cdecl("op_expo_core_version")
public func opExpoCoreVersion() -> Int32 {
  return 52
}\n`,
  );

  if (options.includeXcframework) {
    const bioDir = path.join(nmDir, 'react-native-proprietary-biometrics');
    writeFixtureFile(
      path.join(bioDir, 'package.json'),
      JSON.stringify({ name: 'react-native-proprietary-biometrics', version: '1.0.0' }),
    );
    writeFixtureFile(
      path.join(bioDir, 'ProprietaryBiometrics.podspec'),
      `Pod::Spec.new do |s|
  s.name = "ProprietaryBiometrics"
  s.version = "1.0.0"
  s.vendored_frameworks = "ios/ProprietaryBiometrics.xcframework"
end\n`,
    );
    writeFixtureFile(
      path.join(bioDir, 'Package.swift'),
      `// swift-tools-version: 6.0
import PackageDescription
let package = Package(
  name: "ProprietaryBiometrics",
  targets: [
    .binaryTarget(name: "ProprietaryBiometrics", path: "ios/ProprietaryBiometrics.xcframework")
  ]
)\n`,
    );
    writeFixtureFile(
      path.join(bioDir, 'ios/ProprietaryBiometrics.xcframework/Info.plist'),
      `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict></dict></plist>\n`,
    );
  }

  return {
    rootDir,
    cacheDir,
    cleanup: () => fs.rmSync(rootDir, { recursive: true, force: true }),
  };
}

describe('Wave 5 Task 15 — Autolinked Native Package Wasm32 Compilation, Cache & TurboModule/ExpoModulesCore Resolution', () => {
  test('autolinks, compiles (C/C++/ObjC++/Swift -> wasm32), links runnable reactor, executes linked symbols, and hits cache on second build', async () => {
    const fixture = createAutolinkedFixtureProject();
    try {
      const exportedFunctionsByPackage: Record<string, readonly string[]> = {
        'react-native-safe-area-context': ['op_safe_area_top'],
        'react-native-screens': ['op_screens_header_height'],
        'react-native-gesture-handler': ['op_gesture_recognize'],
        'react-native-svg': ['op_svg_path_len'],
        'react-native-reanimated': ['op_reanimated_spring_step'],
        'expo-image': ['op_expo_image_decode_tag'],
        'expo-font': ['op_expo_font_register_tag'],
        'expo-modules-core': ['op_expo_core_version'],
      };

      const firstBuild = autolinkAndBuildNativePackages(fixture.rootDir, {
        workspaceRoot: REPO_ROOT,
        sharedCacheDir: fixture.cacheDir,
        exportedFunctionsByPackage,
      });

      expect(firstBuild.skippedPackages.length).toBe(0);
      expect(firstBuild.diagnostics.length).toBe(0);
      expect(firstBuild.compiledPackages.map((p) => p.packageName).sort()).toEqual(
        Object.keys(exportedFunctionsByPackage).sort(),
      );
      expect(firstBuild.cacheHit).toBe(false);
      expect(firstBuild.reactor.reactorCacheHit).toBe(false);
      expect(firstBuild.wasmPath).not.toBeNull();
      expect(firstBuild.wasmBytes).not.toBeNull();
      expect(WebAssembly.validate(firstBuild.wasmBytes!)).toBe(true);

      // Instantiate linked wasm32 reactor in FabricBridge and execute real compiled C/C++/ObjC++/Swift symbols
      const bridge = createFabricBridge({ viewport: { width: 393, height: 852, scale: 3 } });
      const loaded = await bridge.loadWasmModule(firstBuild.wasmBytes!);
      expect(loaded.initResult).toBe(1);

      const exports = loaded.exports as unknown as Record<string, (...args: number[]) => number>;
      expect(exports.op_safe_area_top(3)).toBe(186);
      expect(exports.op_screens_header_height(0)).toBe(54);
      expect(exports.op_screens_header_height(1)).toBe(96);
      expect(exports.op_gesture_recognize(12, 5)).toBe(1);
      expect(exports.op_gesture_recognize(3, 4)).toBe(0);
      expect(exports.op_svg_path_len(7)).toBe(14);
      expect(exports.op_reanimated_spring_step(10, 50)).toBe(30);
      expect(exports.op_expo_image_decode_tag(320, 440)).toBe(140800);
      expect(exports.op_expo_font_register_tag(128)).toBe(129);
      expect(exports.op_expo_core_version()).toBe(52);

      // Second build must be a 100% content-hashed cache hit (packages + linked reactor)
      const secondBuild = autolinkAndBuildNativePackages(fixture.rootDir, {
        workspaceRoot: REPO_ROOT,
        sharedCacheDir: fixture.cacheDir,
        exportedFunctionsByPackage,
      });

      expect(secondBuild.cacheHit).toBe(true);
      expect(secondBuild.reactor.reactorCacheHit).toBe(true);
      expect(secondBuild.reactor.reactorContentHash).toBe(firstBuild.reactor.reactorContentHash);
      expect(secondBuild.compiledPackages.every((p) => p.cacheHit)).toBe(true);
      expect(WebAssembly.validate(secondBuild.wasmBytes!)).toBe(true);
    } finally {
      fixture.cleanup();
    }
  }, 60_000);

  test('resolves expo-router and Expo/RN JS+native modules via TurboModule/ExpoModulesCore host bindings without bridges/registry.ts', async () => {
    // Static architectural guarantee: bundler.ts and project-resolver.ts do not import bridges/registry.ts
    const bundlerSrc = fs.readFileSync(
      path.join(REPO_ROOT, 'packages/react-native/src/bundler.ts'),
      'utf8',
    );
    const resolverSrc = fs.readFileSync(
      path.join(REPO_ROOT, 'packages/react-native/src/project-resolver.ts'),
      'utf8',
    );
    expect(bundlerSrc).not.toContain('./bridges/registry.ts');
    expect(resolverSrc).not.toContain('./bridges/registry.ts');

    const appDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-t15-turbomodule-'));
    try {
      writeFixtureFile(
        path.join(appDir, 'package.json'),
        JSON.stringify({
          name: 't15-turbomodule-app',
          version: '1.0.0',
          main: 'App.tsx',
          dependencies: {
            react: '^19.0.0',
            'react-native': '^0.80.0',
            'expo-router': '^4.0.0',
            'expo-image': '^2.0.0',
            'expo-font': '^13.0.0',
            'expo-secure-store': '^14.0.0',
            '@expo/vector-icons': '^14.0.0',
            '@react-native-async-storage/async-storage': '^2.0.0',
            'react-native-mmkv': '^3.0.0',
          },
        }),
      );
      writeFixtureFile(
        path.join(appDir, 'App.tsx'),
        `import React from 'react';
import { View, Text } from 'react-native';
import { router, Stack, Link } from 'expo-router';
import { Image as ExpoImageView } from 'expo-image';
import * as ExpoFont from 'expo-font';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';
import { Ionicons } from '@expo/vector-icons';
import { MMKV } from 'react-native-mmkv';

export async function verifyHostBindings() {
  await AsyncStorage.setItem('t15:key', 'async-ok');
  const asyncVal = await AsyncStorage.getItem('t15:key');

  await SecureStore.setItemAsync('t15_secret', 'secure-ok');
  const secureVal = await SecureStore.getItemAsync('t15_secret');

  const kv = new MMKV({ id: 't15-mmkv' });
  kv.set('greeting', 'mmkv-ok');
  const mmkvVal = kv.getString('greeting');

  const g = globalThis as Record<string, any>;
  return {
    asyncVal,
    secureVal,
    mmkvVal,
    hasRouter: typeof router?.push === 'function' && typeof Stack === 'function' && typeof Link === 'function',
    hasExpoImage: typeof ExpoImageView === 'function',
    hasExpoFont: typeof ExpoFont.loadAsync === 'function' && typeof ExpoFont.useFonts === 'function',
    hasVectorIcon: typeof Ionicons === 'function' && typeof (Ionicons as any).loadFont === 'function',
    turboAsyncStorageBound: Boolean(g.__turboModuleProxy?.('RNCAsyncStorage')),
    turboMmkvBound: Boolean(g.__turboModuleProxy?.('MMKV')),
    expoImageBound: Boolean(g.expo?.modules?.ExpoImage),
    expoFontBound: Boolean(g.expo?.modules?.ExpoFontLoader),
    expoSecureStoreBound: Boolean(g.expo?.modules?.ExpoSecureStore),
    expoRouterBound: Boolean(g.expo?.modules?.ExpoRouter),
  };
}

export default function App() {
  return React.createElement(View, null, React.createElement(Text, null, 'Task 15 OK'));
}
`,
      );

      const bundled = await bundleResolvedReactNativeProject(appDir);
      const mod = await bundled.loadModule<{
        verifyHostBindings: () => Promise<Record<string, unknown>>;
      }>();
      const result = await mod.verifyHostBindings();

      expect(result.asyncVal).toBe('async-ok');
      expect(result.secureVal).toBe('secure-ok');
      expect(result.mmkvVal).toBe('mmkv-ok');
      expect(result.hasRouter).toBe(true);
      expect(result.hasExpoImage).toBe(true);
      expect(result.hasExpoFont).toBe(true);
      expect(result.hasVectorIcon).toBe(true);
      expect(result.turboAsyncStorageBound).toBe(true);
      expect(result.turboMmkvBound).toBe(true);
      expect(result.expoImageBound).toBe(true);
      expect(result.expoFontBound).toBe(true);
      expect(result.expoSecureStoreBound).toBe(true);
      expect(result.expoRouterBound).toBe(true);
    } finally {
      fs.rmSync(appDir, { recursive: true, force: true });
    }
  });

  test('emits structured diagnostic for proprietary .xcframework without corrupting build cache or crashing valid packages', async () => {
    const fixture = createAutolinkedFixtureProject({ includeXcframework: true });
    try {
      const exportedFunctionsByPackage: Record<string, readonly string[]> = {
        'react-native-safe-area-context': ['op_safe_area_top'],
        'react-native-reanimated': ['op_reanimated_spring_step'],
        'expo-modules-core': ['op_expo_core_version'],
      };

      const firstBuild = autolinkAndBuildNativePackages(fixture.rootDir, {
        workspaceRoot: REPO_ROOT,
        sharedCacheDir: fixture.cacheDir,
        exportedFunctionsByPackage,
      });

      // Unsupported .xcframework package is diagnosed & skipped cleanly
      const xcfDiags = firstBuild.diagnostics.filter(
        (d) => d.code === 'OPENPEACH_NATIVE_UNSUPPORTED_XCFRAMEWORK',
      );
      expect(xcfDiags.length).toBeGreaterThanOrEqual(1);
      expect(xcfDiags[0]!.level).toBe('warn');
      expect(xcfDiags[0]!.artifactPath).toContain('.xcframework');

      const skippedBio = firstBuild.skippedPackages.find(
        (s) => s.packageName === 'react-native-proprietary-biometrics',
      );
      expect(skippedBio).toBeDefined();
      expect(skippedBio!.unsupportedBinaries.some((b) => b.includes('.xcframework'))).toBe(true);

      // Valid packages still compile & link into a runnable wasm32 reactor
      expect(firstBuild.compiledPackages.some((p) => p.packageName === 'react-native-safe-area-context')).toBe(true);
      expect(firstBuild.compiledPackages.some((p) => p.packageName === 'react-native-reanimated')).toBe(true);
      expect(firstBuild.compiledPackages.some((p) => p.packageName === 'expo-modules-core')).toBe(true);
      expect(firstBuild.wasmBytes).not.toBeNull();
      expect(WebAssembly.validate(firstBuild.wasmBytes!)).toBe(true);

      const bridge = createFabricBridge({ viewport: { width: 393, height: 852, scale: 3 } });
      const loaded = await bridge.loadWasmModule(firstBuild.wasmBytes!);
      const exports = loaded.exports as unknown as Record<string, (...args: number[]) => number>;
      expect(exports.op_safe_area_top(3)).toBe(186);
      expect(exports.op_reanimated_spring_step(0, 100)).toBe(50);
      expect(exports.op_expo_core_version()).toBe(52);

      // Verify build cache is uncorrupted: every cache entry has a valid manifest and second build hits cache
      const cacheEntries = fs.readdirSync(fixture.cacheDir);
      expect(cacheEntries.length).toBeGreaterThan(0);
      for (const entry of cacheEntries) {
        const entryDir = path.join(fixture.cacheDir, entry);
        if (!fs.statSync(entryDir).isDirectory()) continue;
        const manifestFile = entry.startsWith('reactor-')
          ? path.join(entryDir, 'reactor-manifest.json')
          : path.join(entryDir, 'manifest.json');
        if (fs.existsSync(manifestFile)) {
          const parsed = JSON.parse(fs.readFileSync(manifestFile, 'utf8')) as Record<string, unknown>;
          expect(parsed.packageName).not.toBe('ProprietaryBiometrics');
          expect(parsed.packageName).not.toBe('react-native-proprietary-biometrics');
        }
      }

      const secondBuild = autolinkAndBuildNativePackages(fixture.rootDir, {
        workspaceRoot: REPO_ROOT,
        sharedCacheDir: fixture.cacheDir,
        exportedFunctionsByPackage,
      });
      expect(secondBuild.cacheHit).toBe(true);
      expect(secondBuild.reactor.reactorCacheHit).toBe(true);
      expect(
        secondBuild.diagnostics.some((d) => d.code === 'OPENPEACH_NATIVE_UNSUPPORTED_XCFRAMEWORK'),
      ).toBe(true);
    } finally {
      fixture.cleanup();
    }
  }, 60_000);
});
