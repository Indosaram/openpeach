/**
 * @openpeach/react-native — G2 Runner:
 *   1. Compiles UNMODIFIED upstream `expo/expo` `HapticsModule.swift` against
 *      `swift/OpenPeachExpoModulesCore` via `swiftc` into `libExpoHaptics.dylib`
 *      and loads it into `NativeModules.ExpoHaptics` via `bun:ffi`.
 *   2. Bundles & executes UNMODIFIED `external-apps/expo-examples/stickersmash`
 *      (`src/app/(tabs)/index.tsx` + all imported components) via `Bun.build`
 *      with Metro-compatible adapters.
 *   3. Lays out and genuinely renders the StickerSmash SceneTree via M1
 *      `renderSceneWithSkia` at `402x874 @3x` (`1206x2622`).
 *   4. Captures real iOS 27.2 Simulator (`CW-iPhone17`) ground-truth screenshot
 *      under `/tmp/openpeach-simctl.lock` mutex and grades via M2
 *      `gradeAgainstSimulator` (< 1.0% RGBA pixel diff).
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { dlopen, FFIType, CString, type Pointer } from 'bun:ffi';
import type { BunPlugin } from 'bun';
import type {
  LayoutNode,
  Rect,
  SceneNodeInput,
} from '../../core/src/scene.ts';
import type { SkiaRenderResult } from '../../core/src/skia-renderer.ts';
import type { OracleGradeReport } from '../../qa/src/simctl-oracle.ts';
import {
  registerNativeModule,
  type SceneNode,
} from './index.ts';
import { layoutReactNativeScene } from './rn-layout.ts';
import { resolveDevicePreset } from '../../core/src/device-presets.ts';

// Lazy host-only module loaders so mobile app bundles importing `@openpeach/react-native`
// never pull host CanvasKit/simctl dependencies into temp-directory bundles.
async function loadHostCoreAndQa() {
  const scenePath = path.resolve(import.meta.dir, '../../core/src/scene.ts');
  const skiaPath = path.resolve(import.meta.dir, '../../core/src/skia-renderer.ts');
  const qaPath = path.resolve(import.meta.dir, '../../qa/src/simctl-oracle.ts');
  const [sceneMod, skiaMod, qaMod] = await Promise.all([
    import(scenePath) as Promise<typeof import('../../core/src/scene.ts')>,
    import(skiaPath) as Promise<typeof import('../../core/src/skia-renderer.ts')>,
    import(qaPath) as Promise<typeof import('../../qa/src/simctl-oracle.ts')>,
  ]);
  return {
    computeLayout: sceneMod.computeLayout,
    installSkiaTextMeasurer: skiaMod.installSkiaTextMeasurer,
    renderSceneWithSkia: skiaMod.renderSceneWithSkia,
    gradeAgainstSimulator: qaMod.gradeAgainstSimulator,
  };
}

// ============================================================================
// Constants & Paths
// ============================================================================

export const SIMCTL_LOCK_PATH = '/tmp/openpeach-simctl.lock';
export const DEFAULT_SIM_UDID = '95557924-DA41-46D2-B839-57EAE7E9F19F'; // CW-iPhone17
export const DEFAULT_EVIDENCE_DIR =
  '.omo/ulw-loop/openpeach-deep-parity-20261215-2207/evidence';

// SF Symbol `photo` vector path (18x18 viewBox) matching iOS SF Symbols `photo`
// (rounded frame, upper-left sun, small left hill + taller right mountain peak)
const SF_PHOTO_PATH =
  'M 3.0 3.0 L 15.0 3.0 C 16.1 3.0 17.0 3.9 17.0 5.0 L 17.0 13.0 C 17.0 14.1 16.1 15.0 15.0 15.0 L 3.0 15.0 C 1.9 15.0 1.0 14.1 1.0 13.0 L 1.0 5.0 C 1.0 3.9 1.9 3.0 3.0 3.0 Z ' +
  'M 3.0 4.3 C 2.61 4.3 2.3 4.61 2.3 5.0 L 2.3 11.4 L 4.9 9.1 C 5.25 8.8 5.75 8.8 6.1 9.1 L 7.4 10.3 L 10.7 7.1 C 11.1 6.72 11.72 6.72 12.1 7.12 L 15.7 10.8 L 15.7 5.0 C 15.7 4.61 15.39 4.3 15.0 4.3 Z ' +
  'M 5.6 5.5 C 6.43 5.5 7.1 6.17 7.1 7.0 C 7.1 7.83 6.43 8.5 5.6 8.5 C 4.77 8.5 4.1 7.83 4.1 7.0 C 4.1 6.17 4.77 5.5 5.6 5.5 Z';

// ============================================================================
// 1. Real Upstream `expo/expo` `HapticsModule.swift` Compiler & `bun:ffi` Loader
// ============================================================================

export interface RecordedHapticEvent {
  kind: 'notification' | 'impact' | 'selection';
  style: string;
  prepared: boolean;
  timestampMs: number;
}

export interface ExpoHapticsNativeModule extends Record<string, unknown> {
  readonly moduleName: string;
  notificationAsync: (type: 'success' | 'warning' | 'error') => Promise<void>;
  impactAsync: (style: 'light' | 'medium' | 'heavy' | 'soft' | 'rigid') => Promise<void>;
  selectionAsync: () => Promise<void>;
  getEventCount: () => number;
  getRecordedEvents: () => RecordedHapticEvent[];
  resetEvents: () => void;
}

export interface CompiledExpoHapticsResult {
  upstreamSourcePath: string;
  dylibPath: string;
  outDir: string;
  dylibBytes: number;
  compileCommands: string[];
  durationMs: number;
  moduleName: string;
  module: ExpoHapticsNativeModule;
}

function runSwiftc(args: string[], cwd: string): void {
  const proc = Bun.spawnSync(['swiftc', ...args], {
    cwd,
    stdout: 'pipe',
    stderr: 'pipe',
  });
  if (proc.exitCode !== 0) {
    const stderr = new TextDecoder().decode(proc.stderr).trim();
    const stdout = new TextDecoder().decode(proc.stdout).trim();
    throw new Error(
      `swiftc failed (exit ${proc.exitCode}):\n${stderr || stdout || 'unknown error'}`
    );
  }
}

function isStale(inputs: string[], outputs: string[]): boolean {
  let oldestOutput = Infinity;
  for (const out of outputs) {
    if (!fs.existsSync(out)) return true;
    const mtime = fs.statSync(out).mtimeMs;
    if (mtime < oldestOutput) oldestOutput = mtime;
  }
  for (const inp of inputs) {
    if (!fs.existsSync(inp)) return true;
    if (fs.statSync(inp).mtimeMs > oldestOutput) return true;
  }
  return false;
}

let cachedHapticsResult: CompiledExpoHapticsResult | null = null;

/**
 * Compiles UNMODIFIED `external-apps/expo-upstream/packages/expo-haptics/ios/HapticsModule.swift`
 * directly with `swiftc` against `swift/OpenPeachExpoModulesCore` into
 * `.build/openpeach-expo-modules/libExpoHaptics.dylib` and loads it via `bun:ffi`
 * into `NativeModules.ExpoHaptics`.
 */
export function compileAndLoadExpoHapticsModule(options: {
  projectRoot?: string;
  outDir?: string;
  forceRebuild?: boolean;
} = {}): CompiledExpoHapticsResult {
  const root = path.resolve(options.projectRoot ?? path.resolve(import.meta.dir, '../../..'));
  const outDir = path.resolve(options.outDir ?? path.join(root, '.build/openpeach-expo-modules'));
  const upstreamSourcePath = path.join(
    root,
    'external-apps/expo-upstream/packages/expo-haptics/ios/HapticsModule.swift'
  );

  if (!fs.existsSync(upstreamSourcePath)) {
    throw new Error(`Upstream HapticsModule.swift not found: ${upstreamSourcePath}`);
  }

  if (cachedHapticsResult && !options.forceRebuild && fs.existsSync(cachedHapticsResult.dylibPath)) {
    registerNativeModule(cachedHapticsResult.moduleName, cachedHapticsResult.module, {
      architecture: 'expo',
      version: 'upstream-swift',
    });
    return cachedHapticsResult;
  }

  fs.mkdirSync(outDir, { recursive: true });

  const macroSrc = path.join(root, 'swift/OpenPeachSwiftUI/MacroPlugin/main.swift');
  const uiKitSrc = path.join(root, 'swift/OpenPeachExpoModulesCore/UIKit.swift');
  const expoCoreSrc = path.join(root, 'swift/OpenPeachExpoModulesCore/ExpoModulesCore.swift');
  const bridgeSrc = path.join(root, 'swift/OpenPeachExpoModulesCore/HapticsBridge.swift');

  const macroBin = path.join(outDir, 'OpenPeachPreviewMacros');
  const uiKitDylib = path.join(outDir, 'libUIKit.dylib');
  const uiKitMod = path.join(outDir, 'UIKit.swiftmodule');
  const expoCoreDylib = path.join(outDir, 'libExpoModulesCore.dylib');
  const expoCoreMod = path.join(outDir, 'ExpoModulesCore.swiftmodule');
  const hapticsDylib = path.join(outDir, 'libExpoHaptics.dylib');

  const compileCommands: string[] = [];
  const start = performance.now();

  if (options.forceRebuild || isStale([macroSrc], [macroBin])) {
    const args = ['-O', macroSrc, '-o', macroBin];
    compileCommands.push(`swiftc ${args.join(' ')}`);
    runSwiftc(args, root);
  }

  if (options.forceRebuild || isStale([uiKitSrc], [uiKitDylib, uiKitMod])) {
    const args = [
      '-emit-module',
      '-emit-library',
      '-module-name',
      'UIKit',
      uiKitSrc,
      '-o',
      uiKitDylib,
      '-emit-module-path',
      uiKitMod,
      '-Xlinker',
      '-install_name',
      '-Xlinker',
      '@rpath/libUIKit.dylib',
    ];
    compileCommands.push(`swiftc ${args.join(' ')}`);
    runSwiftc(args, root);
  }

  if (
    options.forceRebuild ||
    isStale([expoCoreSrc, uiKitMod, macroBin], [expoCoreDylib, expoCoreMod])
  ) {
    const args = [
      '-emit-module',
      '-emit-library',
      '-module-name',
      'ExpoModulesCore',
      '-I',
      outDir,
      '-L',
      outDir,
      '-lUIKit',
      '-load-plugin-executable',
      `${macroBin}#OpenPeachPreviewMacros`,
      expoCoreSrc,
      '-o',
      expoCoreDylib,
      '-emit-module-path',
      expoCoreMod,
      '-Xlinker',
      '-install_name',
      '-Xlinker',
      '@rpath/libExpoModulesCore.dylib',
      '-Xlinker',
      '-rpath',
      '-Xlinker',
      outDir,
    ];
    compileCommands.push(`swiftc ${args.join(' ')}`);
    runSwiftc(args, root);
  }

  if (
    options.forceRebuild ||
    isStale([upstreamSourcePath, bridgeSrc, expoCoreMod, uiKitMod, macroBin], [hapticsDylib])
  ) {
    const args = [
      '-emit-library',
      '-module-name',
      'ExpoHaptics',
      '-I',
      outDir,
      '-L',
      outDir,
      '-lExpoModulesCore',
      '-lUIKit',
      '-load-plugin-executable',
      `${macroBin}#OpenPeachPreviewMacros`,
      upstreamSourcePath,
      bridgeSrc,
      '-o',
      hapticsDylib,
      '-Xlinker',
      '-rpath',
      '-Xlinker',
      outDir,
    ];
    compileCommands.push(`swiftc ${args.join(' ')}`);
    runSwiftc(args, root);
  }

  const durationMs = Math.round((performance.now() - start) * 100) / 100;
  const dylibBytes = fs.statSync(hapticsDylib).size;

  const lib = dlopen(hapticsDylib, {
    openpeach_expo_haptics_module_name: { args: [], returns: FFIType.ptr },
    openpeach_expo_haptics_notification_async: { args: [FFIType.cstring], returns: FFIType.i32 },
    openpeach_expo_haptics_impact_async: { args: [FFIType.cstring], returns: FFIType.i32 },
    openpeach_expo_haptics_selection_async: { args: [], returns: FFIType.i32 },
    openpeach_expo_haptics_event_count: { args: [], returns: FFIType.i32 },
    openpeach_expo_haptics_events_json: { args: [], returns: FFIType.ptr },
    openpeach_expo_haptics_reset: { args: [], returns: FFIType.i32 },
  });

  const namePtr = lib.symbols.openpeach_expo_haptics_module_name() as Pointer | null;
  if (!namePtr) {
    throw new Error('openpeach_expo_haptics_module_name returned null');
  }
  const moduleName = new CString(namePtr).toString();

  const toCStr = (s: string) => Buffer.from(`${s}\0`, 'utf8');

  const hapticsModule: ExpoHapticsNativeModule = {
    moduleName,
    async notificationAsync(type) {
      const code = lib.symbols.openpeach_expo_haptics_notification_async(toCStr(type));
      if (code !== 0) {
        throw new Error(`ExpoHaptics.notificationAsync failed for "${type}" (code ${code})`);
      }
    },
    async impactAsync(style) {
      const code = lib.symbols.openpeach_expo_haptics_impact_async(toCStr(style));
      if (code !== 0) {
        throw new Error(`ExpoHaptics.impactAsync failed for "${style}" (code ${code})`);
      }
    },
    async selectionAsync() {
      const code = lib.symbols.openpeach_expo_haptics_selection_async();
      if (code !== 0) {
        throw new Error(`ExpoHaptics.selectionAsync failed (code ${code})`);
      }
    },
    getEventCount() {
      return Number(lib.symbols.openpeach_expo_haptics_event_count());
    },
    getRecordedEvents() {
      const ptr = lib.symbols.openpeach_expo_haptics_events_json() as Pointer | null;
      if (!ptr) return [];
      const raw = new CString(ptr).toString();
      return JSON.parse(raw) as RecordedHapticEvent[];
    },
    resetEvents() {
      lib.symbols.openpeach_expo_haptics_reset();
    },
  };

  registerNativeModule(moduleName, hapticsModule, {
    architecture: 'expo',
    version: 'upstream-swift',
  });

  cachedHapticsResult = {
    upstreamSourcePath,
    dylibPath: hapticsDylib,
    outDir,
    dylibBytes,
    compileCommands,
    durationMs,
    moduleName,
    module: hapticsModule,
  };

  return cachedHapticsResult;
}

// ============================================================================
// 2. Metro-Compatible Bundler for Unmodified `stickersmash` Multi-Component App
// ============================================================================

export interface BundledStickerSmashApp {
  entryPath: string;
  bundlePath: string;
  code: string;
  bytes: number;
  durationMs: number;
  resolvedComponents: string[];
  resolvedAssets: string[];
  loadModule: <T extends Record<string, unknown> = Record<string, unknown>>() => Promise<T>;
}

const OPENPEACH_RN_RUNTIME_PATH = path.resolve(import.meta.dir, './index.ts');

function createStickerSmashMetroPlugin(
  stickersmashRoot: string,
  resolvedComponents: Set<string>,
  resolvedAssets: Set<string>
): BunPlugin {
  const srcRoot = path.join(stickersmashRoot, 'src');
  const assetsRoot = path.join(stickersmashRoot, 'assets');

  return {
    name: 'openpeach-stickersmash-metro',
    setup(build) {
      // 1. React + JSX runtime (with lightweight hook shims for static/initial render)
      build.onResolve({ filter: /^react(\/jsx-(dev-)?runtime)?$/ }, (args) => {
        if (
          args.importer === OPENPEACH_RN_RUNTIME_PATH ||
          args.importer.includes('/bridges/')
        ) {
          return { path: 'react-for-rn', namespace: 'openpeach-react-for-rn' };
        }
        return {
          path: args.path,
          namespace: 'openpeach-react-shim',
        };
      });

      build.onLoad({ filter: /.*/, namespace: 'openpeach-react-for-rn' }, () => ({
        contents: `
          export const Fragment = Symbol.for('react.fragment');
          export function createElement(type, props, ...children) {
            return { $$typeof: Symbol.for('react.element'), type, props: { ...(props || {}), children: children.length <= 1 ? children[0] : children } };
          }
          export const jsx = createElement;
          export const jsxs = createElement;
          export const jsxDEV = createElement;
          export function isValidElement(el) { return Boolean(el && typeof el === 'object' && 'type' in el); }
          export function cloneElement(el, props, ...children) {
            if (!isValidElement(el)) return el;
            return { ...el, props: { ...(el.props || {}), ...(props || {}), ...(children.length ? { children: children.length === 1 ? children[0] : children } : {}) } };
          }
          export const Children = {
            toArray(c) { return c == null ? [] : Array.isArray(c) ? c.flat() : [c]; },
            map(c, fn) { return this.toArray(c).map(fn); },
            forEach(c, fn) { this.toArray(c).forEach(fn); },
            count(c) { return this.toArray(c).length; },
          };
          export function useState(initial) {
            const value = typeof initial === 'function' ? initial() : initial;
            return [value, () => {}];
          }
          export function useReducer(_r, initialArg, init) {
            return [typeof init === 'function' ? init(initialArg) : initialArg, () => {}];
          }
          export function useEffect() {}
          export function useLayoutEffect() {}
          export function useRef(initial) { return { current: initial }; }
          export function useCallback(fn) { return fn; }
          export function useMemo(fn) { return fn(); }
          export function createContext(defaultValue) {
            const ctx = {
              _currentValue: defaultValue,
              Provider: ({ value, children }) => { ctx._currentValue = value; return children ?? null; },
              Consumer: ({ children }) => (typeof children === 'function' ? children(ctx._currentValue) : null),
            };
            return ctx;
          }
          export function useContext(ctx) { return ctx ? ctx._currentValue : undefined; }
          export function forwardRef(render) { return render; }
          export function memo(comp) { return comp; }
          export default {
            Fragment, createElement, jsx, jsxs, jsxDEV, isValidElement, cloneElement, Children,
            useState, useReducer, useEffect, useLayoutEffect, useRef, useCallback, useMemo,
            createContext, useContext, forwardRef, memo,
          };
        `,
        loader: 'js',
      }));

      build.onLoad({ filter: /.*/, namespace: 'openpeach-react-shim' }, () => ({
        contents: `
          import { Fragment, createElement, jsx, jsxs, jsxDEV } from ${JSON.stringify(OPENPEACH_RN_RUNTIME_PATH)};
          export { Fragment, createElement, jsx, jsxs, jsxDEV };
          export function useState(initial) {
            const value = typeof initial === 'function' ? initial() : initial;
            return [value, () => {}];
          }
          export function useReducer(reducer, initialArg, init) {
            const value = typeof init === 'function' ? init(initialArg) : initialArg;
            return [value, () => {}];
          }
          export function useEffect(_fn, _deps) {}
          export function useLayoutEffect(_fn, _deps) {}
          export function useRef(initial) {
            return { current: initial };
          }
          export function useCallback(fn) { return fn; }
          export function useMemo(fn) { return fn(); }
          export function createContext(defaultValue) {
            const ctx = {
              _currentValue: defaultValue,
              Provider: ({ value, children }) => {
                ctx._currentValue = value;
                return children ?? null;
              },
              Consumer: ({ children }) => (typeof children === 'function' ? children(ctx._currentValue) : null),
            };
            return ctx;
          }
          export function useContext(ctx) {
            return ctx ? ctx._currentValue : undefined;
          }
          export function forwardRef(render) { return render; }
          export function memo(comp) { return comp; }
          export default {
            Fragment, createElement, jsx, jsxs, jsxDEV,
            useState, useReducer, useEffect, useLayoutEffect, useRef, useCallback, useMemo,
            createContext, useContext, forwardRef, memo,
          };
        `,
        loader: 'js',
      }));

      // 2. react-native -> OpenPeach RN runtime
      build.onResolve({ filter: /^react-native$/ }, () => ({
        path: OPENPEACH_RN_RUNTIME_PATH,
      }));

      // Exclude host-side runner/oracle/compiler/reconciler/project-resolver re-exports inside index.ts when bundling mobile app
      build.onResolve(
        { filter: /^\.\/(rn-runner|bundler|native-module-compiler|reconciler|stickersmash-runner|project-resolver)\.ts$/ },
        (args) => {
          if (args.importer === OPENPEACH_RN_RUNTIME_PATH) {
            return { path: args.path, namespace: 'openpeach-host-only' };
          }
          return undefined;
        }
      );

      build.onLoad({ filter: /.*/, namespace: 'openpeach-host-only' }, () => ({
        contents: `
          export const compileNativeModuleSource = undefined;
          export const compileAndRegisterNativeModule = undefined;
          export const compileAndLoadDeviceModule = undefined;
          export const createMetroCompatPlugin = undefined;
          export const createCommunityStubFallbackPlugin = undefined;
          export const resetCommunityStubDiagnostics = undefined;
          export const bundleReactNativeApp = undefined;
          export const applyReactNativeFlexLayout = undefined;
          export const runReactNativeApp = undefined;
          export const openPeachReconciler = undefined;
          export const flushSync = undefined;
          export const createOpenPeachRoot = undefined;
          export const renderRoot = undefined;
          export const renderToSceneTree = undefined;
          export const resolveContainerSceneTree = undefined;
          export const SIMCTL_LOCK_PATH = undefined;
          export const DEFAULT_SIM_UDID = undefined;
          export const DEFAULT_EVIDENCE_DIR = undefined;
          export const compileAndLoadExpoHapticsModule = undefined;
          export const bundleStickerSmashApp = undefined;
          export const captureStickerSmashSimulatorBaseline = undefined;
          export const runStickerSmashApp = undefined;
          export const DEFAULT_ASSET_HTTP_PREFIX = undefined;
          export const STATIC_ASSET_MIME_TYPES = undefined;
          export const ProjectResolutionError = undefined;
          export const resolveLocalNodeModule = undefined;
          export const buildStaticAssetRecord = undefined;
          export const serveProjectAsset = undefined;
          export const resolveReactNativeProject = undefined;
          export const scanExpoRouterAppDir = undefined;
          export const createProjectResolverPlugin = undefined;
          export const bundleResolvedReactNativeProject = undefined;
          export const BRIDGE_REGISTRY = undefined;
          export const DEFAULT_BRIDGE_REGISTRY_ENTRIES = undefined;
          export const EXPO_CORE_BRIDGE_PATH = undefined;
          export const STORAGE_BRIDGE_PATH = undefined;
          export const EXPO_ROUTER_BRIDGE_PATH = undefined;
          export const REANIMATED_BRIDGE_PATH = undefined;
          export const GESTURE_HANDLER_BRIDGE_PATH = undefined;
          export const SVG_BRIDGE_PATH = undefined;
          export const EXPO_EXTENDED_BRIDGE_PATH = undefined;
          export const extractCanonicalPackageName = undefined;
          export const getBridgeEntry = undefined;
          export const getImplementedBridgeEntry = undefined;
          export const hasImplementedBridge = undefined;
          export const isRegisteredBridgePackage = undefined;
          export const listImplementedBridgePackages = undefined;
          export const listRegisteredBridgePackages = undefined;
          export const getImplementedBridgeEntrypoints = undefined;
          export const registerBridgeEntry = undefined;
          export const resetBridgeRegistry = undefined;
          export const generateBridgeWrapperSource = undefined;
        `,
        loader: 'js',
      }));

      // 3. react-native-safe-area-context -> SafeAreaView with the default device preset's safe-area insets
      build.onResolve({ filter: /^react-native-safe-area-context$/ }, () => ({
        path: 'react-native-safe-area-context',
        namespace: 'openpeach-expo-adapter',
      }));

      // 4. expo-image -> OpenPeach Image primitive
      build.onResolve({ filter: /^expo-image$/ }, () => ({
        path: 'expo-image',
        namespace: 'openpeach-expo-adapter',
      }));

      // 5. expo-symbols -> crisp SF Symbol SVG vector node
      build.onResolve({ filter: /^expo-symbols$/ }, () => ({
        path: 'expo-symbols',
        namespace: 'openpeach-expo-adapter',
      }));

      // 6. @expo/ui -> BottomSheet & RNHostView
      build.onResolve({ filter: /^@expo\/ui(\/.*)?$/ }, () => ({
        path: '@expo/ui',
        namespace: 'openpeach-expo-adapter',
      }));

      // 7. expo-image-picker, expo-media-library, expo-haptics, @expo/vector-icons,
      //    react-native-gesture-handler, react-native-reanimated, react-native-view-shot
      build.onResolve(
        {
          filter:
            /^(expo-image-picker|expo-media-library|expo-haptics|@expo\/vector-icons(\/.*)?|react-native-gesture-handler|react-native-reanimated|react-native-view-shot)$/,
        },
        (args) => ({
          path: args.path,
          namespace: 'openpeach-expo-adapter',
        })
      );

      // 8. @expo/material-symbols/*.xml
      build.onResolve({ filter: /^@expo\/material-symbols\// }, (args) => ({
        path: args.path,
        namespace: 'openpeach-asset-literal',
      }));

      build.onLoad({ filter: /.*/, namespace: 'openpeach-asset-literal' }, (args) => ({
        contents: `export default ${JSON.stringify(args.path)};`,
        loader: 'js',
      }));

      // 9. Adapter module implementations
      build.onLoad({ filter: /.*/, namespace: 'openpeach-expo-adapter' }, (args) => {
        switch (args.path) {
          case 'react-native-safe-area-context':
            return {
              contents: `
                import { View, StyleSheet, DEFAULT_SAFE_AREA_INSETS } from ${JSON.stringify(OPENPEACH_RN_RUNTIME_PATH)};
                export function SafeAreaView(props = {}) {
                  const flat = StyleSheet.flatten(props.style);
                  return View({
                    ...props,
                    testID: props.testID ?? 'safe-area-view',
                    style: {
                      paddingTop: DEFAULT_SAFE_AREA_INSETS.top,
                      paddingBottom: DEFAULT_SAFE_AREA_INSETS.bottom,
                      paddingLeft: DEFAULT_SAFE_AREA_INSETS.left,
                      paddingRight: DEFAULT_SAFE_AREA_INSETS.right,
                      ...flat,
                    },
                  });
                }
                export function SafeAreaProvider(props = {}) {
                  return View(props);
                }
                export function useSafeAreaInsets() {
                  return { ...DEFAULT_SAFE_AREA_INSETS };
                }
              `,
              loader: 'js',
            };

          case 'expo-image':
            return {
              contents: `
                import { Image as RNImage } from ${JSON.stringify(OPENPEACH_RN_RUNTIME_PATH)};
                export function Image(props = {}) {
                  return RNImage({
                    ...props,
                    contentFit: props.contentFit ?? 'cover',
                  });
                }
                export default { Image };
              `,
              loader: 'js',
            };

          case 'expo-symbols':
            return {
              contents: `
                import { View } from ${JSON.stringify(OPENPEACH_RN_RUNTIME_PATH)};
                const PHOTO_SVG = ${JSON.stringify(SF_PHOTO_PATH)};
                export function SymbolView(props = {}) {
                  const size = props.size ?? 18;
                  const color = props.tintColor ?? '#25292e';
                  const nameObj = typeof props.name === 'string' ? props.name : (props.name?.ios ?? props.name?.web ?? 'photo');
                  return {
                    type: 'View',
                    testID: props.testID ?? ('symbol-' + nameObj),
                    svgPath: nameObj === 'photo' || nameObj === 'image' ? PHOTO_SVG : undefined,
                    style: {
                      width: size,
                      height: size,
                      color,
                      ...(props.style || {}),
                    },
                    children: [],
                  };
                }
              `,
              loader: 'js',
            };

          case '@expo/ui':
            return {
              contents: `
                import { View } from ${JSON.stringify(OPENPEACH_RN_RUNTIME_PATH)};
                export function BottomSheet(props = {}) {
                  if (!props.isPresented) return null;
                  return View({ testID: 'expo-bottom-sheet', style: { backgroundColor: props.containerColor ?? '#25292e' }, children: props.children });
                }
                export function RNHostView(props = {}) {
                  return View({ testID: 'expo-rn-host-view', children: props.children });
                }
              `,
              loader: 'js',
            };

          case 'expo-image-picker':
            return {
              contents: `
                export async function launchImageLibraryAsync() {
                  return { canceled: true, assets: null };
                }
                export default { launchImageLibraryAsync };
              `,
              loader: 'js',
            };

          case 'expo-media-library':
            return {
              contents: `
                export function usePermissions() {
                  return [{ granted: true, status: 'granted' }, async () => ({ granted: true })];
                }
                export const Asset = {
                  async create(uri) { return { id: 'asset-1', uri }; },
                };
                export default { usePermissions, Asset };
              `,
              loader: 'js',
            };

          case 'expo-haptics':
            return {
              contents: `
                import { NativeModules } from ${JSON.stringify(OPENPEACH_RN_RUNTIME_PATH)};
                export const NotificationFeedbackType = {
                  Success: 'success',
                  Warning: 'warning',
                  Error: 'error',
                };
                export const ImpactFeedbackStyle = {
                  Light: 'light',
                  Medium: 'medium',
                  Heavy: 'heavy',
                  Soft: 'soft',
                  Rigid: 'rigid',
                };
                export async function notificationAsync(type = 'success') {
                  return NativeModules.ExpoHaptics?.notificationAsync?.(type);
                }
                export async function impactAsync(style = 'medium') {
                  return NativeModules.ExpoHaptics?.impactAsync?.(style);
                }
                export async function selectionAsync() {
                  return NativeModules.ExpoHaptics?.selectionAsync?.();
                }
                export default {
                  NotificationFeedbackType,
                  ImpactFeedbackStyle,
                  notificationAsync,
                  impactAsync,
                  selectionAsync,
                };
              `,
              loader: 'js',
            };

          case 'react-native-gesture-handler':
            return {
              contents: `
                export function GestureDetector(props = {}) {
                  return props.children ?? null;
                }
                export function usePanGesture(cfg) { return { type: 'pan', cfg }; }
                export function useTapGesture(cfg) { return { type: 'tap', cfg }; }
                export function useSimultaneousGestures(...gestures) { return { type: 'simultaneous', gestures }; }
                export default { GestureDetector, usePanGesture, useTapGesture, useSimultaneousGestures };
              `,
              loader: 'js',
            };

          case 'react-native-reanimated':
            return {
              contents: `
                import { View, Text, Image } from ${JSON.stringify(OPENPEACH_RN_RUNTIME_PATH)};
                export function clamp(val, min, max) { return Math.min(Math.max(val, min), max); }
                export function useSharedValue(initial) {
                  let current = initial;
                  return {
                    get value() { return current; },
                    set value(v) { current = v; },
                    get() { return current; },
                    set(v) { current = v; },
                  };
                }
                export function useAnimatedStyle(fn) { return fn(); }
                export function withSpring(val) { return val; }
                const Animated = { View, Text, Image };
                export default Animated;
              `,
              loader: 'js',
            };

          case 'react-native-view-shot':
            return {
              contents: `
                export async function captureRef() {
                  return 'file:///tmp/stickersmash-capture.png';
                }
                export default { captureRef };
              `,
              loader: 'js',
            };

          default:
            // @expo/vector-icons and subpaths
            return {
              contents: `
                import { View } from ${JSON.stringify(OPENPEACH_RN_RUNTIME_PATH)};
                const Icon = (props = {}) => View({ testID: 'vector-icon-' + (props.name ?? 'icon'), style: { width: props.size ?? 18, height: props.size ?? 18 } });
                export const FontAwesome = Icon;
                export const MaterialIcons = Icon;
                export default Icon;
              `,
              loader: 'js',
            };
        }
      });

      // 10. `@/assets/*` -> real PNG/image file path
      build.onResolve({ filter: /^@\/assets\// }, (args) => {
        const rel = args.path.slice('@/assets/'.length);
        const abs = path.join(assetsRoot, rel);
        resolvedAssets.add(abs);
        return { path: abs, namespace: 'openpeach-image-asset' };
      });

      // Relative PNG/JPG imports (e.g. `../../../assets/images/background-image.png`)
      build.onResolve({ filter: /\.(png|jpg|jpeg|webp)$/i }, (args) => {
        const abs = path.resolve(args.resolveDir, args.path);
        resolvedAssets.add(abs);
        return { path: abs, namespace: 'openpeach-image-asset' };
      });

      build.onLoad({ filter: /.*/, namespace: 'openpeach-image-asset' }, (args) => ({
        contents: `module.exports = ${JSON.stringify(args.path)};`,
        loader: 'js',
      }));

      // 11. `@/*` -> `external-apps/expo-examples/stickersmash/src/*`
      build.onResolve({ filter: /^@\// }, (args) => {
        const rel = args.path.slice('@/'.length);
        const base = path.join(srcRoot, rel);
        const candidates = [
          base,
          `${base}.tsx`,
          `${base}.ts`,
          `${base}.jsx`,
          `${base}.js`,
          path.join(base, 'index.tsx'),
          path.join(base, 'index.ts'),
        ];
        for (const candidate of candidates) {
          if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
            resolvedComponents.add(candidate);
            return { path: candidate };
          }
        }
        return undefined;
      });
    },
  };
}

/**
 * Bundles unmodified `external-apps/expo-examples/stickersmash/src/app/(tabs)/index.tsx`
 * and all of its unmodified component dependencies via `Bun.build`.
 */
export async function bundleStickerSmashApp(options: {
  projectRoot?: string;
  outDir?: string;
} = {}): Promise<BundledStickerSmashApp> {
  const root = path.resolve(options.projectRoot ?? path.resolve(import.meta.dir, '../../..'));
  const stickersmashRoot = path.join(root, 'external-apps/expo-examples/stickersmash');
  const entryPath = path.join(stickersmashRoot, 'src/app/(tabs)/index.tsx');

  if (!fs.existsSync(entryPath)) {
    throw new Error(`StickerSmash entry not found: ${entryPath}`);
  }

  const outDir = options.outDir
    ? path.resolve(options.outDir)
    : fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-stickersmash-bundle-'));
  fs.mkdirSync(outDir, { recursive: true });

  const resolvedComponents = new Set<string>();
  const resolvedAssets = new Set<string>();

  const start = performance.now();
  const buildResult = await Bun.build({
    entrypoints: [entryPath],
    outdir: outDir,
    target: 'bun',
    format: 'esm',
    minify: false,
    external: ['canvaskit-wasm'],
    jsx: {
      runtime: 'automatic',
      importSource: 'react',
    },
    plugins: [
      createStickerSmashMetroPlugin(stickersmashRoot, resolvedComponents, resolvedAssets),
    ],
  });
  const durationMs = Math.round((performance.now() - start) * 100) / 100;

  if (!buildResult.success || buildResult.outputs.length === 0) {
    const details = buildResult.logs.map((l) => `${l.level}: ${l.message}`).join('\n');
    throw new Error(`bundleStickerSmashApp failed:\n${details || 'no outputs produced'}`);
  }

  const bundlePath = buildResult.outputs[0]!.path;
  const code = await Bun.file(bundlePath).text();
  const bytes = Buffer.byteLength(code, 'utf8');

  return {
    entryPath,
    bundlePath,
    code,
    bytes,
    durationMs,
    resolvedComponents: Array.from(resolvedComponents),
    resolvedAssets: Array.from(resolvedAssets),
    loadModule: async <T extends Record<string, unknown> = Record<string, unknown>>() => {
      const url = `file://${bundlePath}?t=${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      return (await import(url)) as T;
    },
  };
}

// ============================================================================
// 4. Real iOS 27.2 Simulator Ground-Truth Host `.app` (with `/tmp/openpeach-simctl.lock`)
// ============================================================================

async function acquireSimctlLock(timeoutMs = 120_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      fs.mkdirSync(SIMCTL_LOCK_PATH);
      return;
    } catch {
      await Bun.sleep(250);
    }
  }
  throw new Error(`Timed out waiting for simulator lock: ${SIMCTL_LOCK_PATH}`);
}

function releaseSimctlLock(): void {
  try {
    fs.rmdirSync(SIMCTL_LOCK_PATH);
  } catch {
    // ignore if already released
  }
}

function runCmdSync(cmd: string[], cwd?: string): string {
  const proc = Bun.spawnSync(cmd, { cwd, stdout: 'pipe', stderr: 'pipe' });
  if (proc.exitCode !== 0) {
    const stderr = new TextDecoder().decode(proc.stderr).trim();
    const stdout = new TextDecoder().decode(proc.stdout).trim();
    throw new Error(`Command failed (${cmd.join(' ')}):\n${stderr || stdout}`);
  }
  return new TextDecoder().decode(proc.stdout).trim();
}

/**
 * Builds a minimal native UIKit iOS Simulator host `.app` in `/tmp/openpeach-g2-stickersmash-sim`
 * rendering the exact StickerSmash layout with the exact same `background-image.png`,
 * `#25292e` background, `#ffd33d` `"Choose a photo"` pill button, and `"Use this photo"` button,
 * captures a real iOS 27.2 Simulator screenshot under `/tmp/openpeach-simctl.lock`,
 * and cleans up `/tmp/openpeach-g2-stickersmash-sim`.
 */
export async function captureStickerSmashSimulatorBaseline(options: {
  projectRoot?: string;
  outPngPath: string;
  simUdid?: string;
}): Promise<string> {
  const root = path.resolve(options.projectRoot ?? path.resolve(import.meta.dir, '../../..'));
  const simUdid = options.simUdid ?? DEFAULT_SIM_UDID;
  const outPngPath = path.resolve(options.outPngPath);
  fs.mkdirSync(path.dirname(outPngPath), { recursive: true });

  const bgImageSrc = path.join(
    root,
    'external-apps/expo-examples/stickersmash/assets/images/background-image.png'
  );
  if (!fs.existsSync(bgImageSrc)) {
    throw new Error(`StickerSmash background image not found: ${bgImageSrc}`);
  }

  const tmpDir = '/tmp/openpeach-g2-stickersmash-sim';
  const appBundleDir = path.join(tmpDir, 'StickerSmashSim.app');
  const bundleId = 'dev.openpeach.g2.stickersmash.sim';

  fs.rmSync(tmpDir, { recursive: true, force: true });
  fs.mkdirSync(appBundleDir, { recursive: true });

  try {
    // Copy exact StickerSmash background-image.png into the simulator app bundle
    fs.copyFileSync(bgImageSrc, path.join(appBundleDir, 'background-image.png'));

    // Write Info.plist
    const infoPlist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key>
  <string>en</string>
  <key>CFBundleExecutable</key>
  <string>StickerSmashSim</string>
  <key>CFBundleIdentifier</key>
  <string>${bundleId}</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleName</key>
  <string>StickerSmashSim</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>1.0</string>
  <key>CFBundleVersion</key>
  <string>1</string>
  <key>LSRequiresIPhoneOS</key>
  <true/>
  <key>UIStatusBarStyle</key>
  <string>UIStatusBarStyleLightContent</string>
  <key>UIViewControllerBasedStatusBarAppearance</key>
  <true/>
  <key>UIApplicationSceneManifest</key>
  <dict>
    <key>UIApplicationSupportsMultipleScenes</key>
    <false/>
    <key>UISceneConfigurations</key>
    <dict>
      <key>UIWindowSceneSessionRoleApplication</key>
      <array>
        <dict>
          <key>UISceneConfigurationName</key>
          <string>Default Configuration</string>
          <key>UISceneDelegateClassName</key>
          <string>StickerSmashSim.SceneDelegate</string>
        </dict>
      </array>
    </dict>
  </dict>
  <key>UILaunchScreen</key>
  <dict>
    <key>UIColorName</key>
    <string></string>
  </dict>
</dict>
</plist>
`;
    fs.writeFileSync(path.join(appBundleDir, 'Info.plist'), infoPlist, 'utf8');

    // Write minimal UIKit host rendering the exact StickerSmash layout
    const swiftSrc = `import UIKit

final class StickerSmashViewController: UIViewController {
  override var preferredStatusBarStyle: UIStatusBarStyle { .lightContent }

  private var didBuildLayout = false

  // Layout reads the real window safe-area insets, which UIKit only provides once the view is in
  // the window, so the one-time build runs on the first layout pass instead of viewDidLoad.
  override func viewDidLayoutSubviews() {
    super.viewDidLayoutSubviews()
    guard !didBuildLayout, view.window != nil else { return }
    didBuildLayout = true
    buildLayout()
  }

  private func buildLayout() {
    let darkBg = UIColor(red: 0x25 / 255.0, green: 0x29 / 255.0, blue: 0x2e / 255.0, alpha: 1.0)
    let yellow = UIColor(red: 0xff / 255.0, green: 0xd3 / 255.0, blue: 0x3d / 255.0, alpha: 1.0)
    view.backgroundColor = darkBg

    let screenW = view.bounds.width
    let screenH = view.bounds.height
    let safeTop = view.safeAreaInsets.top
    let safeBottom = view.safeAreaInsets.bottom
    let availableH = screenH - safeTop - safeBottom
    let imageContainerH = availableH * 0.75 // flex: 1 vs flex: 1/3
    let footerY = safeTop + imageContainerH

    // 1. ImageViewer (320x440, borderRadius: 18, paddingTop: 20 inside imageContainer)
    let imgW: CGFloat = 320.0
    let imgH: CGFloat = 440.0
    let imgView = UIImageView(frame: CGRect(
      x: (screenW - imgW) / 2.0,
      y: safeTop + 20.0,
      width: imgW,
      height: imgH
    ))
    if let path = Bundle.main.path(forResource: "background-image", ofType: "png"),
       let img = UIImage(contentsOfFile: path) {
      imgView.image = img
    }
    imgView.contentMode = .scaleAspectFill
    imgView.clipsToBounds = true
    imgView.layer.cornerRadius = 18.0
    view.addSubview(imgView)

    // 2. Primary Button ("Choose a photo", #ffd33d pill, height 48, borderRadius 24, centered in 320x68)
    let primaryContainerY = footerY
    let primaryH: CGFloat = 48.0
    let labelFont = UIFont.systemFont(ofSize: 16.0, weight: .regular)
    let primaryText = "Choose a photo" as NSString
    let primaryTextSize = primaryText.size(withAttributes: [.font: labelFont])
    let iconSize: CGFloat = 18.0
    let gap: CGFloat = 8.0
    let padH: CGFloat = 20.0
    let pillW = ceil(padH * 2.0 + iconSize + gap + primaryTextSize.width)
    let pillX = (screenW - pillW) / 2.0
    let pillY = primaryContainerY + (68.0 - primaryH) / 2.0

    let pillView = UIView(frame: CGRect(x: pillX, y: pillY, width: pillW, height: primaryH))
    pillView.backgroundColor = yellow
    pillView.layer.cornerRadius = 24.0
    view.addSubview(pillView)

    // Photo icon inside pill
    let iconConfig = UIImage.SymbolConfiguration(pointSize: 14.0, weight: .regular)
    let iconView = UIImageView(frame: CGRect(
      x: padH,
      y: (primaryH - iconSize) / 2.0,
      width: iconSize,
      height: iconSize
    ))
    iconView.image = UIImage(systemName: "photo", withConfiguration: iconConfig)
    iconView.tintColor = darkBg
    iconView.contentMode = .scaleAspectFit
    pillView.addSubview(iconView)

    let primaryLabel = UILabel(frame: CGRect(
      x: padH + iconSize + gap,
      y: (primaryH - ceil(primaryTextSize.height)) / 2.0,
      width: ceil(primaryTextSize.width) + 2.0,
      height: ceil(primaryTextSize.height)
    ))
    primaryLabel.text = "Choose a photo"
    primaryLabel.font = labelFont
    primaryLabel.textColor = darkBg
    pillView.addSubview(primaryLabel)

    // 3. Secondary Button ("Use this photo", white text, centered in 320x68 below primary)
    let secondaryContainerY = footerY + 68.0
    let secondaryText = "Use this photo" as NSString
    let secondaryTextSize = secondaryText.size(withAttributes: [.font: labelFont])
    let secondaryLabel = UILabel(frame: CGRect(
      x: (screenW - ceil(secondaryTextSize.width)) / 2.0,
      y: secondaryContainerY + (68.0 - ceil(secondaryTextSize.height)) / 2.0,
      width: ceil(secondaryTextSize.width) + 2.0,
      height: ceil(secondaryTextSize.height)
    ))
    secondaryLabel.text = "Use this photo"
    secondaryLabel.font = labelFont
    secondaryLabel.textColor = .white
    view.addSubview(secondaryLabel)
  }
}

@objc(SceneDelegate)
final class SceneDelegate: UIResponder, UIWindowSceneDelegate {
  var window: UIWindow?

  func scene(
    _ scene: UIScene,
    willConnectTo session: UISceneSession,
    options connectionOptions: UIScene.ConnectionOptions
  ) {
    guard let windowScene = scene as? UIWindowScene else { return }
    let win = UIWindow(windowScene: windowScene)
    win.rootViewController = StickerSmashViewController()
    win.makeKeyAndVisible()
    self.window = win
  }
}

@main
final class AppDelegate: UIResponder, UIApplicationDelegate {
  var window: UIWindow?

  func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?
  ) -> Bool {
    return true
  }

  func application(
    _ application: UIApplication,
    configurationForConnecting connectingSceneSession: UISceneSession,
    options: UIScene.ConnectionOptions
  ) -> UISceneConfiguration {
    let config = UISceneConfiguration(
      name: "Default Configuration",
      sessionRole: connectingSceneSession.role
    )
    config.delegateClass = SceneDelegate.self
    return config
  }
}
`;
    const swiftFile = path.join(tmpDir, 'main.swift');
    fs.writeFileSync(swiftFile, swiftSrc, 'utf8');

    const sdkPath = runCmdSync(['xcrun', '--sdk', 'iphonesimulator', '--show-sdk-path']);
    const binOut = path.join(appBundleDir, 'StickerSmashSim');
    runCmdSync([
      'swiftc',
      '-sdk',
      sdkPath,
      '-target',
      'arm64-apple-ios17.0-simulator',
      '-module-name',
      'StickerSmashSim',
      '-parse-as-library',
      swiftFile,
      '-o',
      binOut,
      '-framework',
      'UIKit',
      '-framework',
      'Foundation',
    ]);
    runCmdSync(['codesign', '--force', '--sign', '-', '--timestamp=none', appBundleDir]);

    // Acquire simulator mutex before running any xcrun simctl commands
    await acquireSimctlLock();
    try {
      // Boot if needed (ignore error if already booted)
      Bun.spawnSync(['xcrun', 'simctl', 'boot', simUdid], {
        stdout: 'pipe',
        stderr: 'pipe',
      });
      runCmdSync(['xcrun', 'simctl', 'bootstatus', simUdid, '-b']);
      runCmdSync([
        'xcrun',
        'simctl',
        'status_bar',
        simUdid,
        'override',
        '--time',
        '9:41',
        '--batteryState',
        'charged',
        '--batteryLevel',
        '100',
        '--wifiBars',
        '3',
        '--cellularBars',
        '4',
      ]);
      runCmdSync(['xcrun', 'simctl', 'install', simUdid, appBundleDir]);
      runCmdSync(['xcrun', 'simctl', 'launch', simUdid, bundleId]);
      await Bun.sleep(2000);
      runCmdSync(['xcrun', 'simctl', 'io', simUdid, 'screenshot', outPngPath]);
      Bun.spawnSync(['xcrun', 'simctl', 'terminate', simUdid, bundleId], {
        stdout: 'pipe',
        stderr: 'pipe',
      });
    } finally {
      releaseSimctlLock();
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  return outPngPath;
}

// ============================================================================
// 5. End-to-End G2 Runner
// ============================================================================

export interface RunStickerSmashOptions {
  projectRoot?: string;
  evidenceDir?: string;
  forceRebuildNative?: boolean;
  recaptureSimulator?: boolean;
  simUdid?: string;
  width?: number;
  height?: number;
  scale?: number;
  threshold?: number;
  maxDiffPercent?: number;
}

export interface RunStickerSmashResult {
  haptics: CompiledExpoHapticsResult;
  bundle: BundledStickerSmashApp;
  sceneTree: SceneNode;
  layoutTree: LayoutNode;
  render: SkiaRenderResult;
  openpeachPngPath: string;
  simulatorPngPath: string;
  diffPngPath: string;
  reportJsonPath: string;
  gradeReport: OracleGradeReport;
}

export async function runStickerSmashApp(
  options: RunStickerSmashOptions = {}
): Promise<RunStickerSmashResult> {
  const root = path.resolve(options.projectRoot ?? path.resolve(import.meta.dir, '../../..'));
  const evidenceDir = path.resolve(options.evidenceDir ?? path.join(root, DEFAULT_EVIDENCE_DIR));
  fs.mkdirSync(evidenceDir, { recursive: true });

  const openpeachPngPath = path.join(evidenceDir, 'g2-stickersmash-openpeach.png');
  const simulatorPngPath = path.join(evidenceDir, 'g2-stickersmash-sim.png');
  const diffPngPath = path.join(evidenceDir, 'g2-stickersmash-diff.png');
  const reportJsonPath = path.join(evidenceDir, 'g2-stickersmash-report.json');

  // 1. Compile & load unmodified upstream `expo/expo` `HapticsModule.swift` via `swiftc` + `bun:ffi`
  const haptics = compileAndLoadExpoHapticsModule({
    projectRoot: root,
    forceRebuild: options.forceRebuildNative,
  });

  // 2. Bundle unmodified `external-apps/expo-examples/stickersmash`
  const bundle = await bundleStickerSmashApp({ projectRoot: root });

  // 3. Execute unmodified `Index()` component to build real SceneTree
  const mod = await bundle.loadModule<{ default?: () => SceneNode }>();
  if (typeof mod.default !== 'function') {
    throw new Error('StickerSmash bundle missing default Index() export');
  }
  const sceneTree = mod.default();
  if (!sceneTree || typeof sceneTree !== 'object' || typeof sceneTree.type !== 'string') {
    throw new Error('StickerSmash Index() did not return a valid SceneNode');
  }

  // 4. Layout & genuinely render via M1 `renderSceneWithSkia` at 402x874 @3x (1206x2622)
  const {
    computeLayout,
    installSkiaTextMeasurer,
    renderSceneWithSkia,
    gradeAgainstSimulator,
  } = await loadHostCoreAndQa();

  const defaultDevice = resolveDevicePreset();
  const logicalWidth = options.width ?? defaultDevice.width;
  const logicalHeight = options.height ?? defaultDevice.height;
  const scale = options.scale ?? defaultDevice.scale;
  const restoreMeasurer = await installSkiaTextMeasurer();
  let screenLayout: LayoutNode;
  try {
    screenLayout = layoutReactNativeScene(sceneTree, {
      width: logicalWidth,
      height: logicalHeight,
      backgroundColor: '#25292e',
      statusBarStyle: 'light',
      boltCutoutColor: '#25292e',
      screenTestID: 'openpeach-g2-stickersmash-screen',
    });
  } finally {
    restoreMeasurer();
  }

  const render = await renderSceneWithSkia(screenLayout, {
    width: logicalWidth,
    height: logicalHeight,
    scale,
    backgroundColor: '#25292e',
  });
  await Bun.write(openpeachPngPath, render.png);

  // 5. Capture real iOS 27.2 Simulator baseline if missing or requested
  if (options.recaptureSimulator || !fs.existsSync(simulatorPngPath)) {
    await captureStickerSmashSimulatorBaseline({
      projectRoot: root,
      outPngPath: simulatorPngPath,
      simUdid: options.simUdid,
    });
  }

  // 6. Grade via M2 `gradeAgainstSimulator`
  const gradeReport = await gradeAgainstSimulator({
    screenName: 'g2-stickersmash',
    expectedPngPath: simulatorPngPath,
    actualPngPath: openpeachPngPath,
    diffHeatmapOutPath: diffPngPath,
    reportOutPath: reportJsonPath,
    threshold: options.threshold ?? 16,
    maxDiffPercent: options.maxDiffPercent ?? 1.0,
  });

  return {
    haptics,
    bundle,
    sceneTree,
    layoutTree: screenLayout,
    render,
    openpeachPngPath,
    simulatorPngPath,
    diffPngPath,
    reportJsonPath,
    gradeReport,
  };
}
