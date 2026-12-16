import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { beforeEach, describe, expect, test } from 'bun:test';
import {
  Fragment,
  NativeModules,
  Text,
  View,
  bundleReactNativeApp,
  compileAndLoadDeviceModule,
  createElement,
  getNativeModuleRecord,
  jsx,
  jsxs,
  renderRoot,
  resetNativeModules,
  runReactNativeApp,
} from '../src/index.ts';

const REPO_ROOT = path.resolve(import.meta.dir, '../../..');
const EXTERNAL_EXPO_REPO = path.join(REPO_ROOT, 'external-apps/expo-examples');
const EXTERNAL_BLANK_APP = path.join(EXTERNAL_EXPO_REPO, 'blank/App.js');
const EVIDENCE_DIR = path.join(
  REPO_ROOT,
  '.omo/ulw-loop/openpeach-peach-parity-20261215-2108/evidence'
);

describe('M4: External Unmodified React Native / Expo App + Native Module Compiler + iOS 27.2 Oracle', () => {
  beforeEach(() => {
    resetNativeModules();
  });

  test('external-apps/expo-examples repository is 100% unmodified', () => {
    expect(fs.existsSync(EXTERNAL_BLANK_APP)).toBe(true);
    const proc = Bun.spawnSync(['git', '-C', EXTERNAL_EXPO_REPO, 'status', '--short'], {
      stdout: 'pipe',
      stderr: 'pipe',
    });
    expect(proc.exitCode).toBe(0);
    const status = new TextDecoder().decode(proc.stdout).trim();
    expect(status).toBe('');
  });

  test('compiles OpenPeachRNDeviceModule.c from source via clang into a real .dylib and invokes it via bun:ffi', () => {
    const loaded = compileAndLoadDeviceModule({ forceRebuild: true });

    try {
      expect(loaded.compiled.compiler).toBe('clang');
      expect(loaded.compiled.rebuilt).toBe(true);
      expect(fs.existsSync(loaded.compiled.dylibPath)).toBe(true);
      expect(loaded.compiled.dylibSizeBytes).toBeGreaterThan(1024);
      expect(loaded.symbolsLoaded.length).toBeGreaterThanOrEqual(14);

      const rec = getNativeModuleRecord('OpenPeachDeviceModule');
      expect(rec).toBeDefined();
      expect(rec?.architecture).toBe('turbomodule');
      expect(NativeModules.OpenPeachDeviceModule).toBe(loaded.module);

      const deviceInfo = loaded.module.getDeviceInfo();
      expect(deviceInfo).toEqual({
        moduleName: 'OpenPeachDeviceModule',
        model: 'iPhone 17',
        osName: 'iOS',
        osVersion: '27.2',
        abiVersion: 1,
      });

      const metrics = loaded.module.getScreenMetrics();
      expect(metrics).toEqual({
        width: 402,
        height: 874,
        scale: 3,
        pixelWidth: 1206,
        pixelHeight: 2622,
      });

      // Native C callback / handle registry round-trip over bun:ffi
      loaded.module.resetCallbacks();
      expect(loaded.module.getCallbackCount()).toBe(0);

      const h1 = loaded.module.registerCallbackHandle('onFrameCommit');
      const h1Repeat = loaded.module.registerCallbackHandle('onFrameCommit');
      const h2 = loaded.module.registerCallbackHandle('onTouchDispatch');

      expect(h1).toBe(1);
      expect(h1Repeat).toBe(h1);
      expect(h2).toBe(2);
      expect(loaded.module.getCallbackCount()).toBe(2);

      expect(loaded.module.invokeCallbackHandle(h1, 42)).toBe(1);
      expect(loaded.module.invokeCallbackHandle(h1, 99)).toBe(2);
      expect(loaded.module.getCallbackInvocations(h1)).toBe(2);
      expect(loaded.module.getCallbackLastArg(h1)).toBe(99);
      expect(loaded.module.getCallbackInvocations(h2)).toBe(0);
    } finally {
      loaded.close();
    }
  });

  test('React-compatible JSX runtime (createElement, jsx, jsxs, Fragment) emits OpenPeach Scene IR', () => {
    const node = jsxs(View, {
      testID: 'jsx-root',
      style: { flex: 1, justifyContent: 'center', alignItems: 'center' },
      children: [
        jsx(Text, { testID: 'jsx-title', children: 'Hello OpenPeach' }),
        createElement(Fragment, null, createElement(Text, { testID: 'jsx-sub' }, 'JSX Runtime')),
      ],
    });

    expect(Array.isArray(node)).toBe(false);
    if (!Array.isArray(node)) {
      expect(node.type).toBe('View');
      expect(node.children.length).toBe(2);
      expect(node.children[0]?.text).toBe('Hello OpenPeach');
      expect(node.children[1]?.text).toBe('JSX Runtime');
    }
  });

  test('bundles unmodified external-apps/expo-examples/blank/App.js via Bun.build with Metro-compatible aliasing', async () => {
    const bundle = await bundleReactNativeApp({
      entryPath: EXTERNAL_BLANK_APP,
    });

    expect(fs.existsSync(bundle.bundlePath)).toBe(true);
    expect(bundle.bytes).toBeGreaterThan(200);
    expect(bundle.code).toContain('Universal React with Expo');

    const mod = await bundle.loadModule<{ default: React.ComponentType }>();
    expect(typeof mod.default).toBe('function');

    const root = renderRoot(React.createElement(mod.default));
    try {
      const scene = root.getSceneTree()!;
      expect(scene).not.toBeNull();
      expect(scene.type).toBe('View');
      expect(scene.style.flex).toBe(1);
      expect(scene.style.justifyContent).toBe('center');
      expect(scene.style.alignItems).toBe('center');
      expect(scene.children.length).toBe(1);
      expect(scene.children[0]?.type).toBe('Text');
      expect(scene.children[0]?.text).toBe('Universal React with Expo');
    } finally {
      root.unmount();
    }
  });

  test('executes unmodified external blank App.js, renders via Skia at 1206x2622, and achieves <1.0% RGBA diff vs iOS 27.2 Simulator', async () => {
    const simBaseline = path.join(EVIDENCE_DIR, 'm4-rn-sim.png');
    const openpeachOut = path.join(EVIDENCE_DIR, 'm4-rn-openpeach.png');
    const diffOut = path.join(EVIDENCE_DIR, 'm4-rn-diff.png');
    const reportOut = path.join(EVIDENCE_DIR, 'm4-rn-report.json');

    expect(fs.existsSync(simBaseline)).toBe(true);

    const result = await runReactNativeApp({
      entryPath: EXTERNAL_BLANK_APP,
      outputPngPath: openpeachOut,
      simulatorBaselinePngPath: simBaseline,
      diffHeatmapOutPath: diffOut,
      reportOutPath: reportOut,
      threshold: 0,
      maxDiffPercent: 1.0,
    });

    try {
      expect(result.render.backend).toBe('Skia-CanvasKit-Wasm');
      expect(result.render.width).toBe(1206);
      expect(result.render.height).toBe(2622);
      expect(result.render.scale).toBe(3);
      expect(result.render.fontLoaded).toBe(true);

      expect(result.gradeReport).toBeDefined();
      expect(result.gradeReport!.width).toBe(1206);
      expect(result.gradeReport!.height).toBe(2622);
      expect(result.gradeReport!.usedNative).toBe(true);
      expect(result.gradeReport!.passed).toBe(true);
      expect(result.gradeReport!.diffPercent).toBeLessThan(1.0);

      expect(fs.existsSync(simBaseline)).toBe(true);
      expect(fs.existsSync(openpeachOut)).toBe(true);
      expect(fs.existsSync(diffOut)).toBe(true);
      expect(fs.existsSync(reportOut)).toBe(true);
    } finally {
      result.nativeModule.close();
    }
  });
});
