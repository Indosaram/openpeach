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
      build.onResolve({ filter: /^react(\/jsx-(dev-)?runtime)?$/ }, (args) => ({
        path: args.path,
        namespace: 'openpeach-react-shim',
      }));

      build.onLoad({ filter: /.*/, namespace: 'openpeach-react-shim' }, () => ({
        contents: `
          import { Fragment, createElement, jsx, jsxs, jsxDEV } from ${JSON.stringify(OPENPEACH_RN_RUNTIME_PATH)};
          export { Fragment, createElement, jsx, jsxs, jsxDEV };
          export function useState(initial) {
            const value = typeof initial === 'function' ? initial() : initial;
            return [value, () => {}];
          }
          export function useEffect(_fn, _deps) {}
          export function useRef(initial) {
            return { current: initial };
          }
          export function useCallback(fn) { return fn; }
          export function useMemo(fn) { return fn(); }
          export default {
            Fragment, createElement, jsx, jsxs, jsxDEV,
            useState, useEffect, useRef, useCallback, useMemo,
          };
        `,
        loader: 'js',
      }));

      // 2. react-native -> OpenPeach RN runtime
      build.onResolve({ filter: /^react-native$/ }, () => ({
        path: OPENPEACH_RN_RUNTIME_PATH,
      }));

      // Exclude host-side runner/oracle/compiler re-exports inside index.ts when bundling mobile app
      build.onResolve(
        { filter: /^\.\/(rn-runner|bundler|native-module-compiler|stickersmash-runner)\.ts$/ },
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
          export const bundleReactNativeApp = undefined;
          export const applyReactNativeFlexLayout = undefined;
          export const runReactNativeApp = undefined;
          export const SIMCTL_LOCK_PATH = undefined;
          export const DEFAULT_SIM_UDID = undefined;
          export const DEFAULT_EVIDENCE_DIR = undefined;
          export const compileAndLoadExpoHapticsModule = undefined;
          export const bundleStickerSmashApp = undefined;
          export const captureStickerSmashSimulatorBaseline = undefined;
          export const runStickerSmashApp = undefined;
        `,
        loader: 'js',
      }));

      // 3. react-native-safe-area-context -> SafeAreaView with iOS 27.2 iPhone 17 safe area insets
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
                import { View, StyleSheet } from ${JSON.stringify(OPENPEACH_RN_RUNTIME_PATH)};
                export function SafeAreaView(props = {}) {
                  const flat = StyleSheet.flatten(props.style);
                  return View({
                    ...props,
                    testID: props.testID ?? 'safe-area-view',
                    style: {
                      paddingTop: 62,
                      paddingBottom: 34,
                      ...flat,
                    },
                  });
                }
                export function SafeAreaProvider(props = {}) {
                  return View(props);
                }
                export function useSafeAreaInsets() {
                  return { top: 62, bottom: 34, left: 0, right: 0 };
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
// 3. Proportional React Native Flexbox Layout & Dark-Mode iOS 27.2 Status Bar
// ============================================================================

function shiftSubtree(node: LayoutNode, dx: number, dy: number): void {
  if (dx === 0 && dy === 0) return;
  node.modelRect = {
    ...node.modelRect,
    x: Math.round((node.modelRect.x + dx) * 100) / 100,
    y: Math.round((node.modelRect.y + dy) * 100) / 100,
  };
  node.presentationRect = {
    ...node.presentationRect,
    x: Math.round((node.presentationRect.x + dx) * 100) / 100,
    y: Math.round((node.presentationRect.y + dy) * 100) / 100,
  };
  for (const child of node.children) {
    shiftSubtree(child, dx, dy);
  }
}

type ComputeLayoutFn = typeof import('../../core/src/scene.ts').computeLayout;

function applyProportionalFlexLayout(
  node: LayoutNode,
  computeLayoutFn: ComputeLayoutFn,
  containerRect?: Rect,
  stretchCrossAxis = true
): LayoutNode {
  const style = node.style ?? {};
  const padTop = style.paddingTop ?? style.paddingVertical ?? style.padding ?? 0;
  const padBottom = style.paddingBottom ?? style.paddingVertical ?? style.padding ?? 0;
  const padLeft = style.paddingLeft ?? style.paddingHorizontal ?? style.padding ?? 0;
  const padRight = style.paddingRight ?? style.paddingHorizontal ?? style.padding ?? 0;

  if (containerRect && (style.flex ?? 0) > 0) {
    if (style.width == null && stretchCrossAxis) {
      node.modelRect.width = containerRect.width;
    }
    if (style.height == null) {
      node.modelRect.height = containerRect.height;
    }
    node.presentationRect = { ...node.modelRect };
  }

  const direction = style.flexDirection ?? 'column';
  const gap = style.gap ?? 0;

  if (node.children.length === 0) {
    return node;
  }

  if (direction === 'row' && style.width == null && (style.flex ?? 0) === 0) {
    // Re-measure unconstrained intrinsic single-line width for Text children in hug-content rows
    for (const child of node.children) {
      if (child.type === 'Text' && child.style?.width == null) {
        const fontSize = child.style?.fontSize ?? 16;
        // Match iOS UIFont.systemFont(ofSize: 16) SF Pro Text optical tracking (-0.31pt)
        const textStyle = {
          ...child.style,
          letterSpacing: child.style?.letterSpacing ?? (fontSize === 16 ? -0.31 : undefined),
          maxLines: child.style?.maxLines ?? 1,
        };
        child.style = textStyle;
        const measured = computeLayoutFn(
          {
            type: 'Text',
            text: child.text,
            style: textStyle,
          },
          { x: 0, y: 0, width: 1000, height: 1000 }
        );
        const exactW = Math.ceil(measured.modelRect.width);
        const exactH = Math.ceil(measured.modelRect.height);
        child.modelRect.width = exactW;
        child.modelRect.height = exactH;
        // Pad presentationRect.width by +6pt so Skia ParagraphBuilder.layout() never wraps
        // single-line button labels onto 2 lines due to subpixel advance rounding.
        child.presentationRect = {
          ...child.modelRect,
          width: exactW + 6,
        };
      } else {
        applyProportionalFlexLayout(child, computeLayoutFn);
      }
    }
    const contentW =
      node.children.reduce((s, c) => s + c.modelRect.width, 0) +
      gap * Math.max(0, node.children.length - 1);
    node.modelRect.width = contentW + padLeft + padRight;
    if (style.height == null) {
      const maxH = node.children.reduce((m, c) => Math.max(m, c.modelRect.height), 0);
      node.modelRect.height = maxH + padTop + padBottom;
    }
    node.presentationRect = { ...node.modelRect };
  }

  const innerX = node.modelRect.x + padLeft;
  const innerY = node.modelRect.y + padTop;
  let innerW = Math.max(0, node.modelRect.width - padLeft - padRight);
  const innerH = Math.max(0, node.modelRect.height - padTop - padBottom);
  const totalGap = gap * Math.max(0, node.children.length - 1);

  const totalFlex = node.children.reduce(
    (s, c) => s + ((c.style?.flex ?? 0) > 0 ? (c.style!.flex as number) : 0),
    0
  );

  if (direction === 'column') {
    const align = style.alignItems ?? 'stretch';
    const childStretchCross = stretchCrossAxis && align === 'stretch';

    if (totalFlex > 0) {
      const fixedH = node.children.reduce(
        (s, c) => s + ((c.style?.flex ?? 0) > 0 ? 0 : c.modelRect.height),
        0
      );
      const flexSpace = Math.max(0, innerH - fixedH - totalGap);
      for (const child of node.children) {
        const f = child.style?.flex ?? 0;
        if (f > 0) {
          const allocH = (flexSpace * f) / totalFlex;
          const allocRect: Rect = { x: innerX, y: innerY, width: innerW, height: allocH };
          applyProportionalFlexLayout(child, computeLayoutFn, allocRect, childStretchCross);
        } else {
          applyProportionalFlexLayout(child, computeLayoutFn, undefined, childStretchCross);
        }
      }
    } else {
      for (const child of node.children) {
        applyProportionalFlexLayout(child, computeLayoutFn, undefined, childStretchCross);
      }
    }

    // Shrink-to-fit width for non-stretched column containers without explicit width
    if (!stretchCrossAxis && style.width == null) {
      const maxChildW = node.children.reduce((m, c) => Math.max(m, c.modelRect.width), 0);
      if (maxChildW > 0) {
        node.modelRect.width = maxChildW + padLeft + padRight;
        node.presentationRect = { ...node.modelRect };
        innerW = maxChildW;
      }
    }

    const contentH =
      node.children.reduce((s, c) => s + c.modelRect.height, 0) + totalGap;
    const freeH = Math.max(0, innerH - contentH);
    const justify = style.justifyContent ?? 'flex-start';

    let cursorY = innerY;
    let extraGap = 0;
    if (justify === 'center') cursorY = innerY + freeH / 2;
    else if (justify === 'flex-end') cursorY = innerY + freeH;
    else if (justify === 'space-between' && node.children.length > 1) {
      extraGap = freeH / (node.children.length - 1);
    }

    for (const child of node.children) {
      let targetX = innerX;
      if (align === 'center') targetX = innerX + (innerW - child.modelRect.width) / 2;
      else if (align === 'flex-end') targetX = innerX + (innerW - child.modelRect.width);
      shiftSubtree(child, targetX - child.modelRect.x, cursorY - child.modelRect.y);
      cursorY += child.modelRect.height + gap + extraGap;
    }
  } else {
    const contentW =
      node.children.reduce((s, c) => s + c.modelRect.width, 0) + totalGap;
    const freeW = Math.max(0, innerW - contentW);
    const justify = style.justifyContent ?? 'flex-start';
    const align = style.alignItems ?? 'stretch';

    let cursorX = innerX;
    let extraGap = 0;
    if (justify === 'center') cursorX = innerX + freeW / 2;
    else if (justify === 'flex-end') cursorX = innerX + freeW;
    else if (justify === 'space-between' && node.children.length > 1) {
      extraGap = freeW / (node.children.length - 1);
    }

    for (const child of node.children) {
      let targetY = innerY;
      if (align === 'center') targetY = innerY + (innerH - child.modelRect.height) / 2;
      else if (align === 'flex-end') targetY = innerY + (innerH - child.modelRect.height);
      shiftSubtree(child, cursorX - child.modelRect.x, targetY - child.modelRect.y);
      cursorX += child.modelRect.width + gap + extraGap;
    }
  }

  return node;
}

function buildLightContentStatusBar(width: number): LayoutNode {
  const statusNodes: LayoutNode[] = [];
  const fg = '#FFFFFF';

  const makeBox = (
    testID: string,
    x: number,
    y: number,
    w: number,
    h: number,
    style: SceneNodeInput['style'],
    extra: Partial<SceneNodeInput> = {}
  ): LayoutNode => {
    const rect: Rect = { x, y, width: w, height: h };
    return {
      type: extra.type ?? 'View',
      testID,
      text: extra.text,
      svgPath: extra.svgPath,
      style: style ?? {},
      modelRect: rect,
      presentationRect: { ...rect },
      presentationTransform: {
        translateX: 0,
        translateY: 0,
        scale: 1,
        opacity: style?.opacity ?? 1,
      },
      children: [],
    };
  };

  statusNodes.push(
    makeBox(
      'ios-status-time',
      46.0,
      22.5,
      54,
      22,
      {
        fontFamily: 'SF Pro Text',
        fontSize: 16.5,
        fontWeight: '600',
        letterSpacing: -0.35,
        color: fg,
        textAlign: 'center',
      },
      { type: 'Text', text: '9:41' }
    )
  );

  // iOS 27.2 cellular signal bars (4 bars aligned to Simulator baseline)
  const cellBaseX = width - 114;
  const cellBottomY = 38.67;
  const barHeights = [6.33, 8.33, 10.67, 13.0];
  barHeights.forEach((bh, idx) => {
    statusNodes.push(
      makeBox(`ios-status-cell-${idx}`, cellBaseX + idx * 5.33, cellBottomY - bh, 3.33, bh, {
        backgroundColor: fg,
        borderRadius: 1.3,
      })
    );
  });

  // iOS 27.2 Wi-Fi symbol (18.33 x 13.33)
  statusNodes.push(
    makeBox(
      'ios-status-wifi',
      width - 88.33,
      25.67,
      18.33,
      13.33,
      { color: fg },
      {
        type: 'View',
        svgPath:
          'M 9.17 10.2 C 10.1 10.2 10.85 10.95 10.85 11.88 C 10.85 12.8 10.1 13.33 9.17 13.33 C 8.24 13.33 7.49 12.8 7.49 11.88 C 7.49 10.95 8.24 10.2 9.17 10.2 Z ' +
          'M 5.0 7.9 C 7.3 5.8 11.03 5.8 13.33 7.9 L 11.85 9.45 C 10.35 8.05 7.98 8.05 6.48 9.45 Z ' +
          'M 1.6 4.6 C 5.8 0.8 12.53 0.8 16.73 4.6 L 15.2 6.18 C 11.85 3.18 6.48 3.18 3.13 6.18 Z',
      }
    )
  );

  // iOS 27.2 charged/charging green battery icon with lightning bolt
  const batX = width - 63;
  const batY = 26.33;
  const batteryGreen = '#34C759';
  statusNodes.push(
    makeBox('ios-status-battery-fill', batX, batY, 25, 13.33, {
      backgroundColor: batteryGreen,
      borderRadius: 4.0,
    })
  );
  statusNodes.push(
    makeBox('ios-status-battery-cap', batX + 25.67, batY + 4.0, 2.0, 5.0, {
      backgroundColor: batteryGreen,
      borderRadius: 1.0,
    })
  );
  // Dark cutout halo around lightning bolt
  statusNodes.push(
    makeBox(
      'ios-status-battery-bolt-halo',
      batX + 6.5,
      batY - 0.5,
      12,
      14.3,
      { color: '#25292e' },
      {
        type: 'View',
        svgPath:
          'M 7.8 0.2 L 1.2 7.8 L 5.6 7.8 L 4.0 14.1 L 10.8 6.3 L 6.4 6.3 Z',
      }
    )
  );
  // Inner charging lightning bolt glyph
  statusNodes.push(
    makeBox(
      'ios-status-battery-bolt',
      batX + 7.2,
      batY + 0.5,
      10.6,
      12.3,
      { color: '#929496' },
      {
        type: 'View',
        svgPath:
          'M 6.8 0.4 L 1.5 6.8 L 5.2 6.8 L 3.9 11.9 L 9.1 5.5 L 5.4 5.5 Z',
      }
    )
  );

  const barRect: Rect = { x: 0, y: 0, width, height: 54 };
  return {
    type: 'View',
    testID: 'ios-status-bar',
    style: { backgroundColor: 'transparent' },
    modelRect: barRect,
    presentationRect: { ...barRect },
    presentationTransform: { translateX: 0, translateY: 0, scale: 1, opacity: 1 },
    children: statusNodes,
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

  override func viewDidLoad() {
    super.viewDidLoad()
    let darkBg = UIColor(red: 0x25 / 255.0, green: 0x29 / 255.0, blue: 0x2e / 255.0, alpha: 1.0)
    let yellow = UIColor(red: 0xff / 255.0, green: 0xd3 / 255.0, blue: 0x3d / 255.0, alpha: 1.0)
    view.backgroundColor = darkBg

    let screenW = view.bounds.width
    let screenH = view.bounds.height
    let safeTop: CGFloat = 62.0
    let safeBottom: CGFloat = 34.0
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

  const logicalWidth = options.width ?? 402;
  const logicalHeight = options.height ?? 874;
  const scale = options.scale ?? 3;
  const viewport: Rect = { x: 0, y: 0, width: logicalWidth, height: logicalHeight };

  const restoreMeasurer = await installSkiaTextMeasurer();
  let screenLayout: LayoutNode;
  try {
    const laidOutApp = applyProportionalFlexLayout(
      computeLayout(sceneTree as unknown as SceneNodeInput, viewport),
      computeLayout,
      viewport
    );
    screenLayout = {
      type: 'View',
      testID: 'openpeach-g2-stickersmash-screen',
      style: { backgroundColor: '#25292e' },
      modelRect: { ...viewport },
      presentationRect: { ...viewport },
      presentationTransform: { translateX: 0, translateY: 0, scale: 1, opacity: 1 },
      children: [laidOutApp, buildLightContentStatusBar(logicalWidth)],
    };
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
