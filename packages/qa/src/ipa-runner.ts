/**
 * @openpeach/qa — Universal Arbitrary `.ipa` Test Runner
 *
 * Executes the highest-fidelity honest test pipeline available for any `.ipa`:
 *  1. `rn-jsbundle-skia`    — React Native `.ipa` with plain-JS `main.jsbundle`:
 *                             executes the bundle in OpenPeach's RN runtime + Skia renderer,
 *                             builds the accessibility tree, runs smoke checks, captures PNG.
 *  2. `webview-bundle`      — Capacitor / Cordova `.ipa` with `public/index.html` or `www/index.html`:
 *                             serves the extracted bundle with Capacitor bridge shim on an
 *                             ephemeral localhost server, renders in headless Chrome/Chromium,
 *                             audits DOM & captures PNG.
 *  3. `native-simulator`    — Simulator-compatible Mach-O slice (`ios-simulator`) on macOS:
 *                             installs & launches via `xcrun simctl`, captures Simulator PNG.
 *  4. `bundle-audit-preview`— Honest fallback for device-only ARM64 native / Tauri / Flutter /
 *                             Hermes-bytecode / FairPlay-encrypted `.ipa`s: performs full
 *                             archive + Info.plist + Mach-O + asset audit and renders an honest
 *                             Skia audit/launch preview card with the extracted AppIcon.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import React from 'react';
import {
  FrameLoop,
  QARunner,
  buildAccessibilityTree,
  computeLayout,
  installSkiaTextMeasurer,
  renderSceneWithSkia,
  resolveDevicePreset,
  type AccessibilityNode,
  type DevicePreset,
  type DevicePresetId,
  type LayoutNode,
  type SceneNodeInput,
} from '../../core/src/index.ts';
import {
  createDetoxDriver,
  type DetoxDriver,
  type QARunnerLike,
} from '../../detox/src/index.ts';
import { buildIOSStatusBar } from '../../core/src/ios-chrome.ts';
import { VStack, HStack, Text } from '../../sdk/src/index.js';
import { injectCapacitorShimIntoHtml, rewriteSafeAreaEnv } from '../../capacitor/src/bridge-shim.ts';
import { applyDeviceToExpoBridges } from '../../react-native/src/runtime/expo-extended.ts';
import { createFabricBridge } from '../../react-native/src/fabric-bridge.ts';
import { renderFabricRoot, type FabricRoot } from '../../react-native/src/fabric-renderer.ts';
import * as OpenPeachRN from '../../react-native/src/index.ts';
import {
  decrushCgbiPng,
  extractAndInspectIpa,
  type ExtractedIpaHandle,
  type IpaInspection,
} from './ipa-loader.ts';
import { resolveChromeBinary } from './manifest.ts';
import {
  captureSimulatorScreenshot,
  discoverSimulator,
  installApp,
  launchApp,
  terminateApp,
  type SimDevice,
} from './simctl-oracle.ts';
import {
  inspectHbcCompatibility,
  runHermesBytecode,
} from './hermes-vm.ts';
import {
  analyzeMachOForNativeLoader,
  rewriteAndRunMachOZeroVm,
} from '../../native-loader/src/macho-runner.ts';

export type IpaExecutionMode =
  | 'rn-jsbundle-skia'
  | 'hermes-vm'
  | 'webview-bundle'
  | 'native-zero-vm'
  | 'native-simulator'
  | 'native-device'
  | 'bundle-audit-preview';

export type RequestedIpaMode =
  | 'auto'
  | 'skia'
  | 'hermes'
  | 'webview'
  | 'native-zero-vm'
  | 'simulator'
  | 'device'
  | 'audit';

export interface ConnectedIosDevice {
  udid: string;
  name: string;
  model: string;
  osVersion: string;
  transport: string;
}

export interface IpaInteractiveSession {
  ipaPath: string;
  appName: string;
  bundleId: string | null;
  device: DevicePreset;
  executionMode: IpaExecutionMode;
  inspection: IpaInspection;
  webBundleDir: string | null;
  capacitorConfigPath: string | null;
  loop: FrameLoop;
  qa: QARunner;
  detox: DetoxDriver;
  cleanup(): void;
}

export type IpaCheckStatus = 'pass' | 'warn' | 'fail';

export interface IpaTestCheck {
  id: string;
  name: string;
  status: IpaCheckStatus;
  detail: string;
}

export interface RunIpaTestOptions {
  /** Target device preset (default: `iphone-17-pro`). */
  device?: DevicePresetId | DevicePreset;
  /** Execution mode override (default: `auto`). */
  mode?: RequestedIpaMode;
  /** Optional output path for the captured PNG screenshot. */
  screenshotOutPath?: string;
  /** Optional directory to write `report.json` and `screenshot.png`. */
  outDir?: string;
  /** Pixel scale override for Skia / WebView capture (defaults to device scale, capped at 2 for speed unless specified). */
  scale?: number;
  /** Virtual time budget in ms for headless Chrome webview capture (default: 4000). */
  webviewTimeoutMs?: number;
  /** Keep the launched simulator app running after capture (used by `openpeach open`). */
  keepRunning?: boolean;
  /** Open macOS Simulator.app GUI window when launching on iOS Simulator. */
  openGui?: boolean;
  /** Name or UDID of the iOS Simulator to use. Required when more than one is booted. */
  simulator?: string;
}

export interface IpaTestReport {
  passed: boolean;
  ipaPath: string;
  appName: string;
  bundleId: string | null;
  version: string | null;
  device: string;
  viewport: { width: number; height: number; scale: number };
  framework: IpaInspection['payload']['framework'];
  executionMode: IpaExecutionMode;
  executionReason: string;
  durationMs: number;
  checks: IpaTestCheck[];
  accessibilityTree: AccessibilityNode | null;
  nodeCount: number;
  interactiveCount: number;
  domTitle: string | null;
  screenshotPath: string | null;
  screenshotBytes: number;
  inspection: Omit<IpaInspection, 'metadata'> & {
    metadata: Omit<IpaInspection['metadata'], 'rawInfoPlist'>;
  };
}

const WEBVIEW_MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.wasm': 'application/wasm',
  '.txt': 'text/plain; charset=utf-8',
};

function countA11yNodes(node: AccessibilityNode | null): { nodeCount: number; interactiveCount: number } {
  if (!node) return { nodeCount: 0, interactiveCount: 0 };
  let nodeCount = 1;
  let interactiveCount = node.interactive ? 1 : 0;
  for (const child of node.children) {
    const sub = countA11yNodes(child);
    nodeCount += sub.nodeCount;
    interactiveCount += sub.interactiveCount;
  }
  return { nodeCount, interactiveCount };
}

function isNonBlankRgba(rgba: Uint8Array): boolean {
  if (rgba.length < 16) return false;
  const r0 = rgba[0]!;
  const g0 = rgba[1]!;
  const b0 = rgba[2]!;
  let diffPixels = 0;
  // Stride by 16 pixels for fast deterministic check
  for (let i = 0; i < rgba.length; i += 64) {
    if (
      Math.abs(rgba[i]! - r0) > 4 ||
      Math.abs(rgba[i + 1]! - g0) > 4 ||
      Math.abs(rgba[i + 2]! - b0) > 4
    ) {
      diffPixels += 1;
      if (diffPixels >= 8) return true;
    }
  }
  return false;
}

function hasAvailableIosSimulator(): boolean {
  if (process.platform !== 'darwin') return false;
  try {
    const proc = Bun.spawnSync(['xcrun', 'simctl', 'list', 'devices', 'available', '-j'], {
      stdout: 'pipe',
      stderr: 'pipe',
      timeout: 5000,
    });
    if (proc.exitCode !== 0) return false;
    const parsed = JSON.parse(Buffer.from(proc.stdout).toString('utf8'));
    const devicesMap = parsed?.devices ?? {};
    for (const [runtime, list] of Object.entries(devicesMap)) {
      if (!runtime.includes('iOS') || !Array.isArray(list)) continue;
      for (const d of list as Array<{ isAvailable?: boolean }>) {
        if (d.isAvailable !== false) return true;
      }
    }
    return false;
  } catch {
    return false;
  }
}

function canRepackArm64ForSimulator(machO: IpaInspection['machO']): boolean {
  if (process.platform !== 'darwin' || process.arch !== 'arm64') return false;
  if (!machO || machO.isEncrypted || machO.isSimulatorCompatible) return false;
  if (!machO.architectures.includes('arm64')) return false;
  // Exclude tiny synthetic header-only test fixtures; real compiled iOS Mach-O binaries are >= 16 KB.
  if (machO.fileSizeBytes < 16_384) return false;
  if (!fs.existsSync('/usr/bin/vtool') || !fs.existsSync('/usr/bin/codesign')) return false;
  return hasAvailableIosSimulator();
}

function resolveMode(
  inspection: IpaInspection,
  requested: RequestedIpaMode
): { mode: IpaExecutionMode; reason: string } {
  const { payload, machO } = inspection;

  if (requested === 'audit') {
    return { mode: 'bundle-audit-preview', reason: 'Explicitly requested --mode audit.' };
  }
  if (requested === 'skia') {
    if (payload.rnJsBundlePath && payload.rnBundleFormat === 'plain-js') {
      return { mode: 'rn-jsbundle-skia', reason: 'Explicitly requested --mode skia for React Native plain-JS bundle.' };
    }
    return {
      mode: 'bundle-audit-preview',
      reason:
        payload.rnBundleFormat === 'hermes-bytecode'
          ? 'React Native main.jsbundle is compiled Hermes bytecode (not plain JS); use --mode hermes or falling back to honest bundle-audit-preview.'
          : 'No plain-JS React Native main.jsbundle found; falling back to honest bundle-audit-preview.',
    };
  }
  if (requested === 'hermes') {
    if (payload.rnJsBundlePath && payload.rnBundleFormat === 'hermes-bytecode') {
      return {
        mode: 'hermes-vm',
        reason: 'Explicitly requested --mode hermes for compiled Hermes .hbc bytecode bundle (Zero-VM).',
      };
    }
    return {
      mode: 'bundle-audit-preview',
      reason: 'No compiled Hermes .hbc bundle found; falling back to honest bundle-audit-preview.',
    };
  }
  if (requested === 'native-zero-vm') {
    if (process.platform === 'darwin' && machO && !machO.isEncrypted && machO.architectures.includes('arm64')) {
      return {
        mode: 'native-zero-vm',
        reason: 'Explicitly requested --mode native-zero-vm; executing arm64 Mach-O natively on macOS via libOpenPeachUIKit.dylib (Zero Xcode / Zero simctl).',
      };
    }
    return {
      mode: 'bundle-audit-preview',
      reason: 'Zero-VM native Mach-O execution requires macOS Apple Silicon and an unencrypted arm64 binary; falling back to bundle-audit-preview.',
    };
  }
  if (requested === 'webview') {
    if (payload.webBundleDir && payload.webEntryHtmlPath) {
      return { mode: 'webview-bundle', reason: 'Explicitly requested --mode webview for embedded web bundle.' };
    }
    return {
      mode: 'bundle-audit-preview',
      reason: 'No embedded Capacitor/Cordova web bundle found; falling back to honest bundle-audit-preview.',
    };
  }
  if (requested === 'simulator') {
    if (machO?.isSimulatorCompatible && process.platform === 'darwin') {
      return { mode: 'native-simulator', reason: 'Explicitly requested --mode simulator for simulator-compatible Mach-O.' };
    }
    if (canRepackArm64ForSimulator(machO)) {
      return {
        mode: 'native-simulator',
        reason: 'Explicitly requested --mode simulator; repacking unencrypted arm64 iOS Mach-O for Apple Silicon iOS Simulator.',
      };
    }
    return {
      mode: 'bundle-audit-preview',
      reason: 'IPA binary cannot run on iOS Simulator (encrypted, non-arm64, or non-macOS host); falling back to bundle-audit-preview.',
    };
  }
  if (requested === 'device') {
    if (process.platform === 'darwin' && !machO?.isEncrypted) {
      return {
        mode: 'native-device',
        reason: 'Explicitly requested --mode device for physical iOS device via xcrun devicectl.',
      };
    }
    return {
      mode: 'bundle-audit-preview',
      reason: 'Physical device execution requires macOS and an unencrypted/signed .ipa; falling back to bundle-audit-preview.',
    };
  }

  // Auto mode: choose highest-fidelity honest runtime
  if (payload.framework === 'react-native' && payload.rnJsBundlePath && payload.rnBundleFormat === 'plain-js') {
    return {
      mode: 'rn-jsbundle-skia',
      reason: `Detected React Native plain-JS bundle (${path.basename(payload.rnJsBundlePath)}); executing in OpenPeach RN + Skia runtime.`,
    };
  }

  if (
    (payload.framework === 'capacitor' || payload.framework === 'cordova') &&
    payload.webBundleDir &&
    payload.webEntryHtmlPath
  ) {
    return {
      mode: 'webview-bundle',
      reason: `Detected ${payload.framework} web bundle (${path.relative(path.dirname(payload.webBundleDir), payload.webEntryHtmlPath)}); rendering in headless Chromium with Capacitor shim.`,
    };
  }

  if (machO?.isSimulatorCompatible && process.platform === 'darwin') {
    return {
      mode: 'native-simulator',
      reason: `Detected simulator-compatible Mach-O slice (${machO.architectures.join(', ')}); running on iOS Simulator via xcrun simctl.`,
    };
  }

  if (machO?.isEncrypted) {
    return {
      mode: 'bundle-audit-preview',
      reason:
        'Mach-O executable is FairPlay DRM-encrypted (cryptid != 0); cannot execute on host. Running honest bundle audit + visual preview.',
    };
  }

  if (canRepackArm64ForSimulator(machO)) {
    return {
      mode: 'native-simulator',
      reason: `Unencrypted arm64 ${payload.framework} binary on Apple Silicon macOS; repacking LC_BUILD_VERSION (IOS -> IOSSIMULATOR) to run live on iOS Simulator.`,
    };
  }

  if (payload.framework === 'react-native' && payload.rnBundleFormat === 'hermes-bytecode') {
    const hbc = payload.hermesInfo;
    const hbcDetail = hbc
      ? `HBC v${hbc.version} (${hbc.functionCount} functions, ${hbc.stringCount} strings)`
      : 'Hermes bytecode';
    return {
      mode: 'bundle-audit-preview',
      reason: `React Native bundle is compiled ${hbcDetail} with device-only Mach-O; running honest bundle audit + visual preview.`,
    };
  }

  const archSummary = machO ? `${machO.architectures.join('/')} (${machO.platforms.join('/')})` : 'no executable';
  return {
    mode: 'bundle-audit-preview',
    reason: `Compiled ${payload.framework} device-only binary (${archSummary}) cannot execute ARM64 iOS Mach-O directly on host without a physical device or simulator slice; running honest bundle audit + visual preview.`,
  };
}

// ============================================================================
// Mode 1: React Native Plain-JS `main.jsbundle` (CJS + Metro __d/__r) -> Skia
// ============================================================================

interface EvaluatedIpaRnBundle {
  appComponent: React.ComponentType<any> | null;
  registeredAppKey: string | null;
  bundleFormat: 'metro' | 'cjs';
  bundleBytes: number;
  stubbedModules: string[];
}

async function evaluateIpaRnBundle(
  jsBundlePath: string,
  device: DevicePreset
): Promise<EvaluatedIpaRnBundle> {
  const bundleCode = fs.readFileSync(jsBundlePath, 'utf8');
  applyDeviceToExpoBridges(device);

  let registeredComponent: React.ComponentType<any> | null = null;
  let registeredAppKey: string | null = null;

  const originalRegisterComponent = OpenPeachRN.AppRegistry?.registerComponent;
  const rnShim: Record<string, unknown> = {
    ...OpenPeachRN,
    AppRegistry: {
      ...(OpenPeachRN.AppRegistry ?? {}),
      registerComponent(appKey: string, componentProvider: () => React.ComponentType<any>) {
        registeredAppKey = appKey;
        registeredComponent = componentProvider();
        return appKey;
      },
      runApplication() {
        // handled by OpenPeach headless render
      },
    },
  };

  const jsxRuntime = await import('react/jsx-runtime');
  const jsxDevShim = {
    ...jsxRuntime,
    jsxDEV: (jsxRuntime as Record<string, unknown>).jsxDEV ?? jsxRuntime.jsx,
  };
  const stubbedModules: string[] = [];
  const createModuleProxy = (modName: string): unknown => {
    const noop = () => {};
    return new Proxy(noop, {
      get(_target, prop) {
        if (prop === '__esModule') return false;
        if (prop === 'default') return createModuleProxy(`${modName}.default`);
        if (typeof prop === 'symbol') return undefined;
        return createModuleProxy(`${modName}.${String(prop)}`);
      },
      apply() {
        return undefined;
      },
    });
  };
  const localRequire = (id: string | number): unknown => {
    const key = String(id);
    if (key === 'react') return React;
    if (key === 'react/jsx-runtime') return jsxRuntime;
    if (key === 'react/jsx-dev-runtime') return jsxDevShim;
    if (key === 'react-native' || key === 'react-native-web') return rnShim;
    stubbedModules.push(key);
    return createModuleProxy(key);
  };

  // Metro `__d` / `__r` module registry support (for real Xcode Metro bundles)
  type MetroFactory = (
    globalObj: unknown,
    metroRequire: (id: number | string) => unknown,
    metroImportDefault: (id: number | string) => unknown,
    metroImportAll: (id: number | string) => unknown,
    moduleObj: { exports: any },
    exportsObj: any,
    dependencyMap?: Array<number | string>
  ) => void;

  const metroModules = new Map<
    string,
    { factory: MetroFactory; deps?: Array<number | string>; initialized: boolean; mod: { exports: any } }
  >();
  let usedMetro = false;

  const metroRequire = (rawId: number | string): unknown => {
    const key = String(rawId);
    if (key === 'react' || key === 'react-native' || key === 'react-native-web' || key === 'react/jsx-runtime' || key === 'react/jsx-dev-runtime') {
      return localRequire(key);
    }
    const entry = metroModules.get(key);
    if (!entry) {
      return localRequire(key);
    }
    if (!entry.initialized) {
      entry.initialized = true;
      const importDefault = (id: number | string) => {
        const exp = metroRequire(id) as any;
        return exp && exp.__esModule ? exp.default : exp;
      };
      const importAll = (id: number | string) => metroRequire(id);
      entry.factory(globalThis, metroRequire, importDefault, importAll, entry.mod, entry.mod.exports, entry.deps);
    }
    return entry.mod.exports;
  };

  const metroDefine = (
    factory: MetroFactory,
    moduleId: number | string,
    dependencyMap?: Array<number | string>
  ) => {
    usedMetro = true;
    metroModules.set(String(moduleId), {
      factory,
      deps: dependencyMap,
      initialized: false,
      mod: { exports: {} },
    });
  };

  const g = globalThis as Record<string, unknown>;
  const prevDev = g.__DEV__;
  const prevRnShim = g.__OPENPEACH_RN__;
  const prevD = g.__d;
  const prevR = g.__r;
  const prevBundleStart = g.__BUNDLE_START_TIME__;
  g.__DEV__ = false;
  g.__OPENPEACH_RN__ = rnShim;
  g.__d = metroDefine;
  g.__r = metroRequire;
  g.__BUNDLE_START_TIME__ = Date.now();

  const moduleObj: { exports: any } = { exports: {} };
  try {
    const fn = new Function(
      'require',
      'module',
      'exports',
      '__filename',
      '__dirname',
      '__d',
      '__r',
      bundleCode
    );
    fn(
      localRequire,
      moduleObj,
      moduleObj.exports,
      jsBundlePath,
      path.dirname(jsBundlePath),
      metroDefine,
      metroRequire
    );
  } finally {
    if (originalRegisterComponent && OpenPeachRN.AppRegistry) {
      OpenPeachRN.AppRegistry.registerComponent = originalRegisterComponent;
    }
    g.__DEV__ = prevDev;
    g.__OPENPEACH_RN__ = prevRnShim;
    g.__d = prevD;
    g.__r = prevR;
    g.__BUNDLE_START_TIME__ = prevBundleStart;
  }

  const appComponent: React.ComponentType<any> | null =
    registeredComponent ??
    (typeof moduleObj.exports?.default === 'function'
      ? moduleObj.exports.default
      : typeof moduleObj.exports === 'function'
        ? moduleObj.exports
        : null);

  return {
    appComponent,
    registeredAppKey,
    bundleFormat: usedMetro ? 'metro' : 'cjs',
    bundleBytes: bundleCode.length,
    stubbedModules,
  };
}

async function runRnJsBundleSkia(
  handle: ExtractedIpaHandle,
  device: DevicePreset,
  scale: number,
  screenshotOutPath: string | null
): Promise<{
  checks: IpaTestCheck[];
  a11yTree: AccessibilityNode | null;
  screenshotBytes: number;
  screenshotPath: string | null;
}> {
  const checks: IpaTestCheck[] = [];
  const jsBundlePath = handle.inspection.payload.rnJsBundlePath!;

  let evalResult: EvaluatedIpaRnBundle;
  try {
    evalResult = await evaluateIpaRnBundle(jsBundlePath, device);
    checks.push({
      id: 'rn_bundle_eval',
      name: 'React Native JS bundle evaluation',
      status: 'pass',
      detail: `Evaluated ${path.basename(jsBundlePath)} (${evalResult.bundleBytes} bytes, format=${evalResult.bundleFormat})${evalResult.registeredAppKey ? `, registered "${evalResult.registeredAppKey}"` : ''}.`,
    });
    if (evalResult.stubbedModules.length > 0) {
      checks.push({
        id: 'rn_stubbed_native_modules',
        name: 'Third-party native module shims',
        status: 'warn',
        detail: `Stubbed ${evalResult.stubbedModules.length} external module(s) via no-op proxy: ${Array.from(new Set(evalResult.stubbedModules)).join(', ')}.`,
      });
    }
  } catch (err) {
    checks.push({
      id: 'rn_bundle_eval',
      name: 'React Native JS bundle evaluation',
      status: 'fail',
      detail: `Bundle evaluation threw: ${err instanceof Error ? err.message : String(err)}`,
    });
    return { checks, a11yTree: null, screenshotBytes: 0, screenshotPath: null };
  }

  const AppComponent = evalResult.appComponent;
  if (!AppComponent) {
    checks.push({
      id: 'rn_root_component',
      name: 'React Native root component discovery',
      status: 'fail',
      detail: 'No component registered via AppRegistry.registerComponent or module.exports.default.',
    });
    return { checks, a11yTree: null, screenshotBytes: 0, screenshotPath: null };
  }

  // Render React element tree into OpenPeach SceneTree IR via ReactFabric
  await installSkiaTextMeasurer();
  let rootScene: SceneNodeInput;
  try {
    const bridge = createFabricBridge({
      viewport: {
        width: device.width,
        height: device.height,
        scale,
      },
      safeAreaInsets: device.safeArea,
    });
    const fabricRoot = renderFabricRoot(React.createElement(AppComponent, {}), {
      bridge,
      safeArea: device.safeArea,
      window: { width: device.width, height: device.height, scale },
    });
    const rnScene = fabricRoot.getSceneTree();
    const reactErrors = fabricRoot
      .getErrors()
      .map((e) => (e.error instanceof Error ? e.error.message : String(e.error)));
    fabricRoot.unmount();
    if (!rnScene || typeof rnScene !== 'object') {
      throw new Error(
        `ReactFabric root returned empty SceneTree${reactErrors.length > 0 ? ` (React errors: ${reactErrors.join('; ')})` : ''}.`
      );
    }
    rootScene = {
      id: 'ipa-rn-root',
      type: 'zstack',
      style: {
        width: device.width,
        height: device.height,
        backgroundColor: '#FFFFFF',
      },
      children: [
        rnScene as unknown as SceneNodeInput,
        buildIOSStatusBar({ width: device.width, style: 'dark' }),
      ],
    };
    checks.push({
      id: 'rn_scene_render',
      name: 'React Native SceneTree construction',
      status: 'pass',
      detail: `Rendered root component via ReactFabric into SceneTree IR (${device.width}x${device.height}).`,
    });
  } catch (err) {
    checks.push({
      id: 'rn_scene_render',
      name: 'React Native SceneTree construction',
      status: 'fail',
      detail: `Failed to render RN component: ${err instanceof Error ? err.message : String(err)}`,
    });
    return { checks, a11yTree: null, screenshotBytes: 0, screenshotPath: null };
  }

  const layoutTree: LayoutNode = computeLayout(rootScene, {
    x: 0,
    y: 0,
    width: device.width,
    height: device.height,
  });
  const a11yTree = buildAccessibilityTree(layoutTree);
  const { nodeCount, interactiveCount } = countA11yNodes(a11yTree);

  const rendered = await renderSceneWithSkia(layoutTree, {
    device: device.id,
    width: device.width,
    height: device.height,
    scale,
  });

  const nonBlank = isNonBlankRgba(rendered.rgba);
  checks.push({
    id: 'skia_frame_render',
    name: 'Headless Skia PNG render',
    status: nonBlank ? 'pass' : 'fail',
    detail: `Rendered ${rendered.width}x${rendered.height} PNG (${rendered.png.byteLength} bytes, nodes=${nodeCount}, interactive=${interactiveCount}, nonBlank=${nonBlank}).`,
  });

  let writtenPath: string | null = null;
  if (screenshotOutPath) {
    fs.mkdirSync(path.dirname(screenshotOutPath), { recursive: true });
    fs.writeFileSync(screenshotOutPath, rendered.png);
    writtenPath = screenshotOutPath;
  }

  return {
    checks,
    a11yTree,
    screenshotBytes: rendered.png.byteLength,
    screenshotPath: writtenPath,
  };
}

// ============================================================================
// Mode 2: Capacitor / Cordova Embedded WebView Bundle -> Headless Chrome
// ============================================================================

function safeResolveWebFile(rootDir: string, rel: string): string | null {
  const clean = rel.replace(/^\/+/, '');
  const resolved = path.resolve(rootDir, clean);
  const relCheck = path.relative(rootDir, resolved);
  if (relCheck.startsWith('..') || path.isAbsolute(relCheck)) return null;
  return resolved;
}

async function runWebViewBundleTest(
  handle: ExtractedIpaHandle,
  device: DevicePreset,
  scale: number,
  screenshotOutPath: string | null,
  timeoutMs: number
): Promise<{
  checks: IpaTestCheck[];
  domTitle: string | null;
  screenshotBytes: number;
  screenshotPath: string | null;
}> {
  const checks: IpaTestCheck[] = [];
  const webDir = handle.inspection.payload.webBundleDir!;
  const meta = handle.inspection.metadata;

  const pluginsConfig: Record<string, Record<string, unknown>> = {};
  if (handle.inspection.payload.capacitorConfigPath) {
    try {
      const parsed: unknown = JSON.parse(fs.readFileSync(handle.inspection.payload.capacitorConfigPath, 'utf8'));
      if (parsed && typeof parsed === 'object' && 'plugins' in parsed) {
        const rawPlugins = (parsed as { plugins?: unknown }).plugins;
        if (rawPlugins && typeof rawPlugins === 'object' && !Array.isArray(rawPlugins)) {
          for (const [key, value] of Object.entries(rawPlugins)) {
            if (value && typeof value === 'object' && !Array.isArray(value)) {
              pluginsConfig[key] = value as Record<string, unknown>;
            }
          }
        }
      }
    } catch {
      // ignore malformed optional config
    }
  }

  let servedRequests = 0;
  let notFoundCount = 0;
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch(req) {
      servedRequests += 1;
      const url = new URL(req.url);
      const rel = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname).replace(/^\/+/, '');
      let filePath = safeResolveWebFile(webDir, rel);
      if (!filePath) return new Response('Forbidden', { status: 403 });

      if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        const spaFallback = path.join(webDir, 'index.html');
        if (!path.extname(rel) && fs.existsSync(spaFallback)) {
          filePath = spaFallback;
        } else {
          notFoundCount += 1;
          return new Response('Not Found', { status: 404 });
        }
      }

      const ext = path.extname(filePath).toLowerCase();
      const contentType = WEBVIEW_MIME[ext] ?? 'application/octet-stream';
      if (ext === '.html') {
        const rawHtml = fs.readFileSync(filePath, 'utf8');
        const injected = injectCapacitorShimIntoHtml(
          rawHtml,
          {
            appId: meta.bundleId ?? 'com.openpeach.ipa',
            appName: meta.displayName ?? handle.inspection.appBundleName,
            platform: device.os === 'android' ? 'android' : 'ios',
            safeArea: device.safeArea,
            pluginsConfig,
          },
          true
        );
        return new Response(injected, {
          status: 200,
          headers: { 'Content-Type': contentType, 'Cache-Control': 'no-store' },
        });
      }

      if (ext === '.css' || ext === '.js' || ext === '.mjs') {
        const text = rewriteSafeAreaEnv(fs.readFileSync(filePath, 'utf8'));
        return new Response(text, {
          status: 200,
          headers: { 'Content-Type': contentType, 'Cache-Control': 'no-store' },
        });
      }

      return new Response(fs.readFileSync(filePath), {
        status: 200,
        headers: { 'Content-Type': contentType, 'Cache-Control': 'no-store' },
      });
    },
  });

  const url = `http://127.0.0.1:${server.port}/`;
  const tempShot =
    screenshotOutPath ??
    path.join(os.tmpdir(), `openpeach-ipa-webview-${Date.now()}-${Math.random().toString(16).slice(2)}.png`);
  fs.mkdirSync(path.dirname(tempShot), { recursive: true });

  let domTitle: string | null = null;
  let screenshotBytes = 0;

  try {
    const chromeBin = resolveChromeBinary();
    const commonFlags = [
      '--headless=new',
      '--disable-gpu',
      '--no-sandbox',
      '--hide-scrollbars',
      `--window-size=${device.width},${device.height}`,
      `--force-device-scale-factor=${scale}`,
      `--virtual-time-budget=${Math.max(1500, Math.min(timeoutMs, 10000))}`,
    ];

    // 1. Capture rendered PNG screenshot (async Bun.spawn so Bun.serve event loop stays responsive)
    const runChromeAsync = async (extraArgs: string[]): Promise<{ exitCode: number; stdout: string; stderr: string }> => {
      const proc = Bun.spawn([chromeBin, ...commonFlags, ...extraArgs, url], {
        stdout: 'pipe',
        stderr: 'pipe',
      });
      const timer = setTimeout(() => {
        try {
          proc.kill();
        } catch {
          // ignore
        }
      }, Math.max(15000, timeoutMs + 10000));
      try {
        const [exitCode, stdout, stderr] = await Promise.all([
          proc.exited,
          new Response(proc.stdout).text(),
          new Response(proc.stderr).text(),
        ]);
        return { exitCode, stdout, stderr };
      } finally {
        clearTimeout(timer);
      }
    };

    const shotProc = await runChromeAsync([`--screenshot=${tempShot}`]);

    if (shotProc.exitCode !== 0 || !fs.existsSync(tempShot)) {
      checks.push({
        id: 'webview_chrome_render',
        name: 'Headless Chrome WebView screenshot',
        status: 'fail',
        detail: `Chrome exited ${shotProc.exitCode}: ${shotProc.stderr.slice(0, 400) || 'screenshot missing'}`,
      });
      return { checks, domTitle, screenshotBytes: 0, screenshotPath: null };
    }

    screenshotBytes = fs.statSync(tempShot).size;
    checks.push({
      id: 'webview_chrome_render',
      name: 'Headless Chrome WebView screenshot',
      status: screenshotBytes > 1024 ? 'pass' : 'fail',
      detail: `Captured ${device.width}x${device.height}@${scale}x PNG (${screenshotBytes} bytes, requests=${servedRequests}, 404s=${notFoundCount}).`,
    });

    // 2. Dump rendered DOM to verify non-empty hydrated content
    const domProc = await runChromeAsync(['--dump-dom']);
    const domHtml = domProc.stdout;
    const titleMatch = domHtml.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    domTitle = titleMatch ? titleMatch[1]!.trim() : null;
    const bodyMatch = domHtml.match(/<body[^>]*>([\s\S]*?)<\/body>/i);
    const bodyTextLen = bodyMatch ? bodyMatch[1]!.replace(/<[^>]+>/g, '').trim().length : 0;

    checks.push({
      id: 'webview_dom_hydration',
      name: 'WebView DOM hydration',
      status: domHtml.length > 100 ? 'pass' : 'fail',
      detail: `DOM length=${domHtml.length} chars, title=${JSON.stringify(domTitle)}, visibleTextChars=${bodyTextLen}.`,
    });

    const finalPath = screenshotOutPath ? tempShot : null;
    if (!screenshotOutPath) {
      fs.rmSync(tempShot, { force: true });
    }
    return { checks, domTitle, screenshotBytes, screenshotPath: finalPath };
  } catch (err) {
    checks.push({
      id: 'webview_chrome_render',
      name: 'Headless Chrome WebView screenshot',
      status: 'fail',
      detail: err instanceof Error ? err.message : String(err),
    });
    if (!screenshotOutPath && fs.existsSync(tempShot)) {
      fs.rmSync(tempShot, { force: true });
    }
    return { checks, domTitle, screenshotBytes: 0, screenshotPath: null };
  } finally {
    server.stop(true);
  }
}

// ============================================================================
// Mode 3: Native iOS Simulator (`xcrun simctl`) + Apple Silicon ARM64 Repack
// ============================================================================

function isMachOFile(filePath: string): boolean {
  try {
    const fd = fs.openSync(filePath, 'r');
    const hdr = Buffer.alloc(4);
    const n = fs.readSync(fd, hdr, 0, 4, 0);
    fs.closeSync(fd);
    if (n < 4) return false;
    const magic = hdr.readUInt32BE(0);
    return (
      magic === 0xcffaedfe || // MH_MAGIC_64 (LE)
      magic === 0xfeedfacf || // MH_MAGIC_64 (BE)
      magic === 0xcafebabe || // FAT_MAGIC
      magic === 0xbebafeca    // FAT_CIGAM
    );
  } catch {
    return false;
  }
}

export interface Arm64RepackResult {
  patchedCount: number;
  strippedDirs: string[];
  errors: string[];
}

/**
 * Repacks an unencrypted `arm64 (platform IOS)` `.app` bundle (in a temp copy) so it can
 * install and execute natively on an Apple Silicon iOS Simulator:
 *   1. Strips incompatible extensions (`PlugIns/`, `Watch/`) from the temp copy.
 *   2. Patches `LC_BUILD_VERSION` from `PLATFORM_IOS (2)` -> `PLATFORM_IOSSIMULATOR (7)`
 *      on the main executable and all embedded Frameworks/dylibs using `/usr/bin/vtool`.
 *   3. Ad-hoc re-signs the bundle with `/usr/bin/codesign --force --sign - --deep`.
 */
export function patchArm64IosAppForSimulator(
  appBundleDir: string,
  executableName: string | null
): Arm64RepackResult {
  const strippedDirs: string[] = [];
  const errors: string[] = [];
  let patchedCount = 0;

  for (const sub of ['PlugIns', 'Watch']) {
    const p = path.join(appBundleDir, sub);
    if (fs.existsSync(p)) {
      fs.rmSync(p, { recursive: true, force: true });
      strippedDirs.push(sub);
    }
  }

  const candidateBins: string[] = [];
  if (executableName) {
    const mainBin = path.join(appBundleDir, executableName);
    if (fs.existsSync(mainBin) && fs.statSync(mainBin).isFile()) {
      candidateBins.push(mainBin);
    }
  }

  const fwRoot = path.join(appBundleDir, 'Frameworks');
  if (fs.existsSync(fwRoot) && fs.statSync(fwRoot).isDirectory()) {
    const walk = (dir: string) => {
      for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, ent.name);
        if (ent.isDirectory()) {
          walk(full);
        } else if (ent.isFile() && isMachOFile(full)) {
          candidateBins.push(full);
        }
      }
    };
    walk(fwRoot);
  }

  for (const binPath of candidateBins) {
    const show = Bun.spawnSync(['/usr/bin/vtool', '-show-build', binPath], {
      stdout: 'pipe',
      stderr: 'pipe',
      timeout: 10000,
    });
    const out = Buffer.from(show.stdout).toString('utf8');
    if (!/\bplatform\s+IOS\b/.test(out)) continue;

    const minosMatch = out.match(/\bminos\s+([0-9]+(?:\.[0-9]+)?)/);
    const minos = minosMatch ? minosMatch[1]! : '15.0';
    const patchedTmp = `${binPath}.openpeach-sim`;
    const patch = Bun.spawnSync(
      ['/usr/bin/vtool', '-set-build-version', '7', minos, '18.0', '-replace', '-output', patchedTmp, binPath],
      { stdout: 'pipe', stderr: 'pipe', timeout: 15000 }
    );
    if (patch.exitCode === 0 && fs.existsSync(patchedTmp)) {
      const mode = fs.statSync(binPath).mode;
      fs.renameSync(patchedTmp, binPath);
      fs.chmodSync(binPath, mode | 0o111);
      patchedCount += 1;
    } else {
      fs.rmSync(patchedTmp, { force: true });
      errors.push(`${path.basename(binPath)}: ${Buffer.from(patch.stderr).toString('utf8').trim()}`);
    }
  }

  const sign = Bun.spawnSync(['/usr/bin/codesign', '--force', '--sign', '-', '--deep', appBundleDir], {
    stdout: 'pipe',
    stderr: 'pipe',
    timeout: 30000,
  });
  if (sign.exitCode !== 0) {
    errors.push(`codesign: ${Buffer.from(sign.stderr).toString('utf8').trim().slice(0, 200)}`);
  }

  return { patchedCount, strippedDirs, errors };
}

/**
 * Decides which simulator to ask `discoverSimulator` for. Installing an app replaces
 * one with the same bundle id, so never pick between several booted simulators.
 * `undefined` leaves the choice to `discoverSimulator`.
 */
export function selectSimulator(
  devices: ReadonlyArray<Pick<SimDevice, 'udid' | 'name' | 'state' | 'runtime'>>,
  wanted?: string
): string | undefined {
  const booted = devices.filter((d) => d.state === 'Booted' && d.runtime.includes('iOS'));
  const candidates = wanted ? booted.filter((d) => d.udid === wanted || d.name === wanted) : booted;
  if (candidates.length > 1) {
    const list = candidates.map((d) => `${d.name} (${d.udid})`).join(', ');
    throw new Error(
      `More than one booted iOS Simulator ${wanted ? `is named "${wanted}"` : 'found'}: ${list}. Choose one with --simulator ${wanted ? '<udid>' : '<name|udid>'}.`
    );
  }
  return wanted;
}

function listSimulators(): SimDevice[] {
  const proc = Bun.spawnSync(['xcrun', 'simctl', 'list', 'devices', 'available', '-j'], {
    stdout: 'pipe',
    stderr: 'pipe',
    timeout: 10000,
  });
  if (proc.exitCode !== 0) return [];
  const parsed = JSON.parse(Buffer.from(proc.stdout).toString('utf8'));
  return Object.entries((parsed?.devices ?? {}) as Record<string, SimDevice[]>).flatMap(([runtime, list]) =>
    list.map((d) => ({ ...d, runtime }))
  );
}

function ensureSimulatorBooted(wanted?: string): { udid: string; name: string } {
  const target = selectSimulator(listSimulators(), wanted);
  try {
    const booted = discoverSimulator(target);
    return { udid: booted.udid, name: booted.name };
  } catch (err) {
    // A simulator the user named must not be replaced by another one.
    if (target) throw err;
    // Boot the first available iPhone iOS simulator
    const proc = Bun.spawnSync(['xcrun', 'simctl', 'list', 'devices', 'available', '-j'], {
      stdout: 'pipe',
      stderr: 'pipe',
      timeout: 10000,
    });
    if (proc.exitCode !== 0) {
      throw new Error('Failed to list iOS Simulators via xcrun simctl.');
    }
    const parsed = JSON.parse(Buffer.from(proc.stdout).toString('utf8'));
    const devicesMap = parsed?.devices ?? {};
    let candidate: { udid: string; name: string } | null = null;
    for (const [runtime, list] of Object.entries(devicesMap)) {
      if (!runtime.includes('iOS') || !Array.isArray(list)) continue;
      for (const d of list as Array<{ udid?: string; name?: string; isAvailable?: boolean }>) {
        if (d.isAvailable === false || !d.udid) continue;
        if (!candidate || (d.name ?? '').includes('iPhone')) {
          candidate = { udid: d.udid, name: d.name ?? 'iOS Simulator' };
          if ((d.name ?? '').includes('iPhone')) break;
        }
      }
      if (candidate && candidate.name.includes('iPhone')) break;
    }
    if (!candidate) {
      throw new Error('No available iOS Simulator found. Install an iOS Simulator runtime in Xcode.');
    }
    Bun.spawnSync(['xcrun', 'simctl', 'boot', candidate.udid], { stdout: 'pipe', stderr: 'pipe', timeout: 15000 });
    Bun.spawnSync(['xcrun', 'simctl', 'bootstatus', candidate.udid, '-b'], {
      stdout: 'pipe',
      stderr: 'pipe',
      timeout: 60000,
    });
    return candidate;
  }
}

function isSimulatorAppAlive(udid: string, bundleId: string): { alive: boolean; pid: number | null } {
  const proc = Bun.spawnSync(['xcrun', 'simctl', 'spawn', udid, 'launchctl', 'list'], {
    stdout: 'pipe',
    stderr: 'pipe',
    timeout: 5000,
  });
  if (proc.exitCode !== 0) return { alive: false, pid: null };
  const text = Buffer.from(proc.stdout).toString('utf8');
  for (const line of text.split('\n')) {
    if (!line.includes(bundleId)) continue;
    const cols = line.trim().split(/\s+/);
    const pid = Number(cols[0]);
    if (Number.isFinite(pid) && pid > 0) {
      return { alive: true, pid };
    }
  }
  return { alive: false, pid: null };
}

async function runNativeSimulatorTest(
  handle: ExtractedIpaHandle,
  screenshotOutPath: string | null,
  options: { keepRunning?: boolean; openGui?: boolean; simulator?: string } = {}
): Promise<{
  checks: IpaTestCheck[];
  screenshotBytes: number;
  screenshotPath: string | null;
}> {
  const checks: IpaTestCheck[] = [];
  const bundleId = handle.inspection.metadata.bundleId;
  if (!bundleId) {
    checks.push({
      id: 'simctl_bundle_id',
      name: 'Simulator bundle identifier',
      status: 'fail',
      detail: 'Missing CFBundleIdentifier in Info.plist; cannot launch on iOS Simulator.',
    });
    return { checks, screenshotBytes: 0, screenshotPath: null };
  }

  try {
    const needsRepack = !handle.inspection.machO?.isSimulatorCompatible && canRepackArm64ForSimulator(handle.inspection.machO);
    if (needsRepack) {
      const repack = patchArm64IosAppForSimulator(handle.appBundleDir, handle.inspection.metadata.executableName);
      checks.push({
        id: 'arm64_sim_repack',
        name: 'ARM64 iOS -> Simulator binary repack',
        status: repack.patchedCount > 0 ? 'pass' : 'fail',
        detail: `Patched ${repack.patchedCount} Mach-O binary(s) to PLATFORM_IOSSIMULATOR + ad-hoc signed${
          repack.strippedDirs.length > 0 ? ` (stripped ${repack.strippedDirs.join(', ')})` : ''
        }${repack.errors.length > 0 ? `; warnings: ${repack.errors.join(' | ').slice(0, 200)}` : ''}.`,
      });
      if (repack.patchedCount === 0) {
        return { checks, screenshotBytes: 0, screenshotPath: null };
      }
    }

    const sim = ensureSimulatorBooted(options.simulator);
    if (options.openGui) {
      Bun.spawnSync(['open', '-a', 'Simulator', '--args', '-CurrentDeviceUDID', sim.udid], {
        stdout: 'pipe',
        stderr: 'pipe',
        timeout: 5000,
      });
    }
    installApp(sim.udid, handle.appBundleDir);
    launchApp(sim.udid, bundleId);
    await new Promise((r) => setTimeout(r, 2500));

    const liveness = isSimulatorAppAlive(sim.udid, bundleId);

    const outPath =
      screenshotOutPath ??
      path.join(os.tmpdir(), `openpeach-ipa-sim-${Date.now()}.png`);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    const captured = await captureSimulatorScreenshot(sim.udid, outPath);
    if (!options.keepRunning) {
      try {
        terminateApp(sim.udid, bundleId);
      } catch {
        // ignore if app already exited
      }
    }

    checks.push({
      id: 'simctl_launch_capture',
      name: 'iOS Simulator install, launch & screenshot',
      status: liveness.alive && captured.png.byteLength > 1024 ? 'pass' : 'fail',
      detail: liveness.alive
        ? `Launched ${bundleId} (PID ${liveness.pid}, alive after 2.5s) on ${sim.name}, captured ${captured.width}x${captured.height} PNG (${captured.png.byteLength} bytes).`
        : `App ${bundleId} exited before 2.5s on ${sim.name} (likely incompatible device-only symbol or missing runtime resource); captured ${captured.png.byteLength} bytes.`,
    });

    const finalPath = screenshotOutPath ? outPath : null;
    if (!screenshotOutPath) fs.rmSync(outPath, { force: true });
    return { checks, screenshotBytes: captured.png.byteLength, screenshotPath: finalPath };
  } catch (err) {
    checks.push({
      id: 'simctl_launch_capture',
      name: 'iOS Simulator install, launch & screenshot',
      status: 'fail',
      detail: err instanceof Error ? err.message : String(err),
    });
    return { checks, screenshotBytes: 0, screenshotPath: null };
  }
}

// ============================================================================
// Mode 3b: Physical iOS Device (`xcrun devicectl`)
// ============================================================================

export function discoverConnectedIosDevices(): ConnectedIosDevice[] {
  if (process.platform !== 'darwin') return [];
  const tmpJson = path.join(os.tmpdir(), `openpeach-devicectl-${Date.now()}-${Math.random().toString(16).slice(2)}.json`);
  try {
    const proc = Bun.spawnSync(
      ['xcrun', 'devicectl', 'list', 'devices', '--json-output', tmpJson],
      { stdout: 'pipe', stderr: 'pipe', timeout: 10000 }
    );
    if (proc.exitCode !== 0 || !fs.existsSync(tmpJson)) return [];
    const parsed = JSON.parse(fs.readFileSync(tmpJson, 'utf8'));
    const rawList = parsed?.result?.devices;
    if (!Array.isArray(rawList)) return [];
    const connected: ConnectedIosDevice[] = [];
    for (const dev of rawList) {
      const hw = dev?.properties?.hardware ?? dev?.hardwareProperties ?? {};
      const conn = dev?.properties?.connection ?? dev?.connectionProperties ?? {};
      const state = dev?.properties?.state ?? dev?.deviceProperties ?? {};
      const fidelity = hw.fidelity ?? hw.reality ?? dev?.hardwareProperties?.reality ?? '';
      const platform = hw.osPlatform ?? hw.platform ?? dev?.hardwareProperties?.platform ?? '';
      const pairingState = conn.pairingState ?? dev?.connectionProperties?.pairingState;
      const tunnelState = conn.state ?? dev?.connectionProperties?.tunnelState ?? '';
      const transport = conn.transportType ?? dev?.connectionProperties?.transportType ?? 'unknown';
      const bootState = state.bootState ?? dev?.deviceProperties?.bootState ?? '';

      if (fidelity !== 'physical') continue;
      if (platform !== 'iOS') continue;
      if (pairingState !== 'paired') continue;
      if (tunnelState === 'unavailable') continue;
      // CoreDevice marks paired physical devices as `tunnelState: "disconnected"` until a command opens the tunnel;
      // treat them as available when booted or reachable over wired/localNetwork transport.
      const isReachable =
        tunnelState === 'connected' ||
        tunnelState === 'available' ||
        bootState === 'booted' ||
        transport === 'wired' ||
        transport === 'localNetwork';
      if (!isReachable) continue;

      const udid = hw.udid ?? dev?.hardwareProperties?.udid ?? dev?.identifier;
      if (!udid) continue;
      const osVer =
        dev?.properties?.software?.osVersionNumber?.stringValue ??
        dev?.deviceProperties?.osVersionNumber ??
        '';
      connected.push({
        udid: String(udid),
        name: String(state.name ?? dev?.deviceProperties?.name ?? 'iOS Device'),
        model: String(hw.marketingName ?? hw.productType ?? 'iPhone'),
        osVersion: String(osVer),
        transport: String(transport),
      });
    }
    // Prefer wired USB devices over localNetwork Wi-Fi devices
    connected.sort((a, b) => {
      const rank = (t: string) => (t === 'wired' ? 0 : t === 'localNetwork' ? 1 : 2);
      return rank(a.transport) - rank(b.transport);
    });
    return connected;
  } catch {
    return [];
  } finally {
    fs.rmSync(tmpJson, { force: true });
  }
}

async function runNativeDeviceTest(
  handle: ExtractedIpaHandle
): Promise<{
  checks: IpaTestCheck[];
  screenshotBytes: number;
  screenshotPath: string | null;
}> {
  const checks: IpaTestCheck[] = [];
  const bundleId = handle.inspection.metadata.bundleId;
  if (!bundleId) {
    checks.push({
      id: 'devicectl_bundle_id',
      name: 'Physical device bundle identifier',
      status: 'fail',
      detail: 'Missing CFBundleIdentifier in Info.plist; cannot install/launch via xcrun devicectl.',
    });
    return { checks, screenshotBytes: 0, screenshotPath: null };
  }

  const devices = discoverConnectedIosDevices();
  if (devices.length === 0) {
    checks.push({
      id: 'devicectl_device_discovery',
      name: 'Connected physical iOS device discovery',
      status: 'fail',
      detail: 'No paired & connected physical iOS device found via `xcrun devicectl list devices`. Connect an iPhone/iPad over USB and trust this Mac.',
    });
    return { checks, screenshotBytes: 0, screenshotPath: null };
  }

  const target = devices[0]!;
  checks.push({
    id: 'devicectl_device_discovery',
    name: 'Connected physical iOS device discovery',
    status: 'pass',
    detail: `Found ${target.name} (${target.model}, iOS ${target.osVersion}, ${target.transport}).`,
  });

  const install = Bun.spawnSync(
    ['xcrun', 'devicectl', 'device', 'install', 'app', '--device', target.udid, handle.appBundleDir],
    { stdout: 'pipe', stderr: 'pipe', timeout: 60000 }
  );
  if (install.exitCode !== 0) {
    const errText = install.stderr ? Buffer.from(install.stderr).toString('utf8').slice(0, 300) : '';
    const signHint = !handle.inspection.payload.hasCodeSignature
      ? ' (note: .ipa has no _CodeSignature; physical iOS devices require a Development/Ad-Hoc signed .ipa)'
      : '';
    checks.push({
      id: 'devicectl_install',
      name: 'Physical device install',
      status: 'fail',
      detail: `xcrun devicectl install failed (exit ${install.exitCode}): ${errText || 'unknown error'}${signHint}`,
    });
    return { checks, screenshotBytes: 0, screenshotPath: null };
  }
  checks.push({
    id: 'devicectl_install',
    name: 'Physical device install',
    status: 'pass',
    detail: `Installed ${handle.inspection.appBundleName} on ${target.name}.`,
  });

  const launch = Bun.spawnSync(
    ['xcrun', 'devicectl', 'device', 'process', 'launch', '--device', target.udid, bundleId],
    { stdout: 'pipe', stderr: 'pipe', timeout: 20000 }
  );
  if (launch.exitCode !== 0) {
    const errText = launch.stderr ? Buffer.from(launch.stderr).toString('utf8').slice(0, 300) : '';
    checks.push({
      id: 'devicectl_launch',
      name: 'Physical device launch',
      status: 'fail',
      detail: `xcrun devicectl launch failed (exit ${launch.exitCode}): ${errText || 'unknown error'}`,
    });
    return { checks, screenshotBytes: 0, screenshotPath: null };
  }
  checks.push({
    id: 'devicectl_launch',
    name: 'Physical device launch',
    status: 'pass',
    detail: `Launched ${bundleId} on ${target.name}.`,
  });

  return { checks, screenshotBytes: 0, screenshotPath: null };
}

// ============================================================================
// Mode 4: Honest Bundle Audit + Skia Visual Preview Card (with CgBI decrush!)
// ============================================================================

function pickDecodableAppIconDataUri(appIcons: string[]): { dataUri: string | null; decrushedCgbi: boolean } {
  for (const iconPath of appIcons) {
    try {
      const rawBuf = fs.readFileSync(iconPath);
      const isCgbi = rawBuf.length >= 16 && rawBuf.subarray(12, 16).toString('ascii') === 'CgBI';
      const standardPng = decrushCgbiPng(rawBuf);
      if (standardPng) {
        return {
          dataUri: `data:image/png;base64,${standardPng.toString('base64')}`,
          decrushedCgbi: isCgbi,
        };
      }
    } catch {
      // ignore unreadable icon
    }
  }
  return { dataUri: null, decrushedCgbi: false };
}

async function runBundleAuditPreview(
  handle: ExtractedIpaHandle,
  device: DevicePreset,
  scale: number,
  reason: string,
  screenshotOutPath: string | null
): Promise<{
  checks: IpaTestCheck[];
  a11yTree: AccessibilityNode | null;
  screenshotBytes: number;
  screenshotPath: string | null;
}> {
  const { metadata, machO, payload, appBundleName, archiveSizeBytes, entryCount } = handle.inspection;
  const appTitle = metadata.displayName ?? metadata.bundleName ?? appBundleName.replace(/\.app$/, '');
  const versionLine = [metadata.version, metadata.buildVersion ? `(${metadata.buildVersion})` : null]
    .filter(Boolean)
    .join(' ');
  const archLine = machO
    ? `${machO.architectures.join(', ')} · ${machO.platforms.join(', ')}${machO.slices[0]?.sdkVersion ? ` · SDK ${machO.slices[0].sdkVersion}` : ''}`
    : 'No Mach-O binary detected';

  const { dataUri: iconDataUri, decrushedCgbi } = pickDecodableAppIconDataUri(payload.appIcons);
  const initialLetter = (appTitle.trim()[0] ?? 'A').toUpperCase();

  const iconNode: SceneNodeInput = iconDataUri
    ? {
        id: 'ipa-icon-img',
        type: 'image',
        image: { src: iconDataUri, contentMode: 'cover' },
        style: {
          width: 72,
          height: 72,
          borderRadius: 16,
          overflow: 'hidden',
        },
      }
    : VStack(
        {
          testID: 'ipa-icon-fallback',
          style: {
            width: 72,
            height: 72,
            borderRadius: 16,
            backgroundColor: '#1C1C1E',
            alignItems: 'center',
            justifyContent: 'center',
          },
        },
        Text(initialLetter, {
          style: { fontSize: 34, fontWeight: '700', color: '#FFFFFF' },
        })
      );

  const makeRow = (id: string, label: string, value: string): SceneNodeInput =>
    HStack(
      {
        testID: id,
        style: {
          width: device.width - 72,
          justifyContent: 'space-between',
          alignItems: 'center',
          paddingVertical: 10,
          borderBottomWidth: 1,
          borderColor: '#E5E5EA',
        },
      },
      Text(label, { style: { fontSize: 13, fontWeight: '500', color: '#6E6E73' } }),
      Text(value, { style: { fontSize: 13, fontWeight: '600', color: '#1C1C1E' } })
    );

  const scene: SceneNodeInput = VStack(
    {
      testID: 'ipa-audit-root',
      style: {
        width: device.width,
        height: device.height,
        backgroundColor: '#F2F2F7',
        paddingTop: device.safeArea.top + 8,
        paddingHorizontal: 20,
        gap: 14,
      },
    },
    VStack(
      {
        testID: 'ipa-audit-badge',
        style: {
          width: device.width - 40,
          backgroundColor: '#FFF3CD',
          borderRadius: 10,
          paddingVertical: 8,
          paddingHorizontal: 12,
        },
      },
      Text('OpenPeach IPA Audit Preview (Host Binary Inspection)', {
        style: { fontSize: 12, fontWeight: '600', color: '#7A4F01' },
      })
    ),
    HStack(
      {
        testID: 'ipa-audit-hero',
        style: {
          width: device.width - 40,
          backgroundColor: '#FFFFFF',
          borderRadius: 18,
          padding: 16,
          alignItems: 'center',
          gap: 14,
        },
      },
      iconNode,
      VStack(
        {
          testID: 'ipa-audit-hero-text',
          style: { gap: 4, flex: 1 },
        },
        Text(appTitle, { style: { fontSize: 21, fontWeight: '700', color: '#1C1C1E' } }),
        Text(metadata.bundleId ?? 'Unknown Bundle ID', {
          style: { fontSize: 13, fontWeight: '400', color: '#6E6E73' },
        }),
        Text(versionLine ? `v${versionLine}` : 'Version unspecified', {
          style: { fontSize: 12, fontWeight: '600', color: '#007AFF' },
        })
      )
    ),
    VStack(
      {
        testID: 'ipa-audit-details-card',
        style: {
          width: device.width - 40,
          backgroundColor: '#FFFFFF',
          borderRadius: 18,
          paddingVertical: 6,
          paddingHorizontal: 16,
        },
      },
      makeRow('row-fw', 'Framework', payload.framework),
      makeRow('row-arch', 'Binary', archLine),
      makeRow('row-min-os', 'Min iOS', metadata.minimumOSVersion ?? 'N/A'),
      makeRow('row-drm', 'FairPlay DRM', machO?.isEncrypted ? 'Encrypted (App Store)' : 'Unencrypted'),
      makeRow(
        'row-size',
        'Archive',
        `${(archiveSizeBytes / (1024 * 1024)).toFixed(2)} MB (${entryCount} entries)`
      ),
      makeRow(
        'row-assets',
        'Assets',
        [
          payload.appIcons.length > 0 ? `${payload.appIcons.length} icons` : null,
          payload.assetsCarInfo
            ? payload.assetsCarInfo.assetCount > 0
              ? `Assets.car (${payload.assetsCarInfo.assetCount})`
              : 'Assets.car'
            : null,
          payload.launchStoryboardPath ? 'LaunchScreen' : null,
        ]
          .filter(Boolean)
          .join(', ') || 'Minimal'
      )
    ),
    VStack(
      {
        testID: 'ipa-audit-note',
        style: {
          width: device.width - 40,
          backgroundColor: '#FFFFFF',
          borderRadius: 14,
          padding: 14,
          gap: 6,
        },
      },
      Text('Execution Scope', { style: { fontSize: 13, fontWeight: '700', color: '#1C1C1E' } }),
      Text(reason, { style: { fontSize: 12, fontWeight: '400', color: '#48484A' } })
    )
  );

  await installSkiaTextMeasurer();
  const layoutTree = computeLayout(scene, {
    x: 0,
    y: 0,
    width: device.width,
    height: device.height,
  });
  const a11yTree = buildAccessibilityTree(layoutTree);
  const rendered = await renderSceneWithSkia(layoutTree, {
    device: device.id,
    width: device.width,
    height: device.height,
    scale,
  });

  const nonBlank = isNonBlankRgba(rendered.rgba);
  let writtenPath: string | null = null;
  if (screenshotOutPath) {
    fs.mkdirSync(path.dirname(screenshotOutPath), { recursive: true });
    fs.writeFileSync(screenshotOutPath, rendered.png);
    writtenPath = screenshotOutPath;
  }

  const checks: IpaTestCheck[] = [
    {
      id: 'audit_preview_render',
      name: 'Skia audit preview render',
      status: nonBlank ? 'pass' : 'fail',
      detail: `Rendered honest audit preview ${rendered.width}x${rendered.height} PNG (${rendered.png.byteLength} bytes, iconDecoded=${Boolean(iconDataUri)}, cgbiDecrushed=${decrushedCgbi}).`,
    },
  ];

  return {
    checks,
    a11yTree,
    screenshotBytes: rendered.png.byteLength,
    screenshotPath: writtenPath,
  };
}

// ============================================================================
// Public Orchestrator: `runIpaTest`
// ============================================================================

export async function runIpaTest(
  ipaPath: string,
  options: RunIpaTestOptions = {}
): Promise<IpaTestReport> {
  const startedAt = Date.now();
  const device =
    typeof options.device === 'string'
      ? resolveDevicePreset(options.device)
      : options.device ?? resolveDevicePreset('iphone-17-pro');
  const scale = options.scale ?? Math.min(device.scale, 2);
  const requestedMode: RequestedIpaMode = options.mode ?? 'auto';

  const outDir = options.outDir ? path.resolve(options.outDir) : null;
  if (outDir) fs.mkdirSync(outDir, { recursive: true });
  const screenshotOutPath = options.screenshotOutPath
    ? path.resolve(options.screenshotOutPath)
    : outDir
      ? path.join(outDir, 'screenshot.png')
      : null;

  const handle = extractAndInspectIpa(ipaPath);
  try {
    const { inspection } = handle;
    const checks: IpaTestCheck[] = [];

    // Baseline structural & security checks
    checks.push({
      id: 'ipa_archive_valid',
      name: 'IPA archive & zip-slip security',
      status: 'pass',
      detail: `Extracted ${inspection.entryCount} entries (${(inspection.uncompressedBytes / (1024 * 1024)).toFixed(2)} MB uncompressed) into Payload/${inspection.appBundleName}.`,
    });

    checks.push({
      id: 'info_plist_valid',
      name: 'Info.plist metadata',
      status: inspection.metadata.bundleId ? 'pass' : 'warn',
      detail: inspection.metadata.bundleId
        ? `bundleId=${inspection.metadata.bundleId}, version=${inspection.metadata.version ?? 'n/a'}, minOS=${inspection.metadata.minimumOSVersion ?? 'n/a'}.`
        : 'Info.plist parsed but CFBundleIdentifier is missing.',
    });

    if (inspection.machO) {
      checks.push({
        id: 'macho_binary_inspection',
        name: 'Mach-O binary & FairPlay DRM check',
        status: inspection.machO.isEncrypted ? 'warn' : 'pass',
        detail: `arch=[${inspection.machO.architectures.join(',')}], platform=[${inspection.machO.platforms.join(',')}], encrypted=${inspection.machO.isEncrypted}, frameworks=${inspection.machO.linkedFrameworks.length}.`,
      });
    } else {
      checks.push({
        id: 'macho_binary_inspection',
        name: 'Mach-O binary & FairPlay DRM check',
        status: 'warn',
        detail: 'No Mach-O executable binary found inside .app bundle (payload-only IPA).',
      });
    }

    checks.push({
      id: 'framework_detection',
      name: 'Framework auto-detection',
      status: inspection.payload.framework !== 'unknown' ? 'pass' : 'warn',
      detail: `framework=${inspection.payload.framework} (confidence=${inspection.payload.frameworkConfidence}, signals=[${inspection.payload.frameworkSignals.join(', ')}]).`,
    });

    let { mode, reason } = resolveMode(inspection, requestedMode);
    if (mode === 'native-simulator' && requestedMode === 'auto' && !options.simulator) {
      try {
        selectSimulator(listSimulators());
      } catch (err) {
        // Like any runtime `auto` cannot use, fall back to the bundle audit.
        mode = 'bundle-audit-preview';
        reason = err instanceof Error ? err.message : String(err);
      }
    }
    let a11yTree: AccessibilityNode | null = null;
    let domTitle: string | null = null;
    let screenshotBytes = 0;
    let finalScreenshotPath: string | null = null;

    if (mode === 'rn-jsbundle-skia') {
      const res = await runRnJsBundleSkia(handle, device, scale, screenshotOutPath);
      checks.push(...res.checks);
      a11yTree = res.a11yTree;
      screenshotBytes = res.screenshotBytes;
      finalScreenshotPath = res.screenshotPath;
    } else if (mode === 'hermes-vm') {
      const hbcPath = inspection.payload.rnJsBundlePath!;
      const compat = await inspectHbcCompatibility(hbcPath);
      checks.push({
        id: 'hermes_hbc_compatibility',
        name: 'Meta Hermes HBC bytecode compatibility',
        status: compat.compatible ? 'pass' : 'warn',
        detail: compat.reason,
      });
      if (compat.compatible) {
        const res = await runHermesBytecode({
          hbcPath,
          appName: inspection.metadata.displayName ?? inspection.metadata.bundleName ?? undefined,
          device: device.id,
          screenshotOutPath: screenshotOutPath ?? undefined,
        });
        checks.push({
          id: 'hermes_vm_exec',
          name: 'Zero-VM Meta Hermes bytecode execution',
          status: res.success ? 'pass' : 'warn',
          detail: res.success
            ? `Executed HBC v${res.bundleHbcVersion} in Meta Hermes (${res.hermesBin}) with exit 0, ${res.nodeCount} scene nodes (${res.interactiveCount} interactive).`
            : res.error ?? `Hermes VM exited with code ${res.exitCode}.`,
        });
        screenshotBytes = res.screenshotBytes;
        finalScreenshotPath = res.screenshotPath;
      }
    } else if (mode === 'native-zero-vm') {
      const compat = await analyzeMachOForNativeLoader(handle.appBundleDir);
      checks.push({
        id: 'native_zero_vm_compat',
        name: 'Zero-VM Mach-O framework compatibility',
        status: compat.canRunZeroVm ? 'pass' : 'warn',
        detail: compat.reason,
      });
      if (compat.canRunZeroVm) {
        const res = await rewriteAndRunMachOZeroVm({
          ipaOrBinaryPath: handle.appBundleDir,
          device: device.id,
          screenshotOutPath: screenshotOutPath ?? undefined,
        });
        checks.push({
          id: 'native_zero_vm_exec',
          name: 'Zero-Xcode ARM64 Mach-O execution (libOpenPeachUIKit.dylib)',
          status: res.success ? 'pass' : 'fail',
          detail: res.success
            ? `Rewrote ${res.beforePlatform} -> ${res.afterPlatform}, executed natively on macOS (exit 0, ${res.durationMs}ms), captured ${res.nodeCount} UIKit nodes (${res.interactiveCount} interactive).`
            : res.error ?? `Native process exited with code ${res.exitCode}.`,
        });
        screenshotBytes = res.screenshotBytes;
        finalScreenshotPath = res.screenshotPath;
      }
    } else if (mode === 'webview-bundle') {
      const res = await runWebViewBundleTest(
        handle,
        device,
        scale,
        screenshotOutPath,
        options.webviewTimeoutMs ?? 4000
      );
      checks.push(...res.checks);
      domTitle = res.domTitle;
      screenshotBytes = res.screenshotBytes;
      finalScreenshotPath = res.screenshotPath;
    } else if (mode === 'native-simulator') {
      const res = await runNativeSimulatorTest(handle, screenshotOutPath, {
        keepRunning: options.keepRunning,
        openGui: options.openGui,
        simulator: options.simulator,
      });
      checks.push(...res.checks);
      screenshotBytes = res.screenshotBytes;
      finalScreenshotPath = res.screenshotPath;
    } else if (mode === 'native-device') {
      const res = await runNativeDeviceTest(handle);
      checks.push(...res.checks);
      screenshotBytes = res.screenshotBytes;
      finalScreenshotPath = res.screenshotPath;
    } else {
      const res = await runBundleAuditPreview(handle, device, scale, reason, screenshotOutPath);
      checks.push(...res.checks);
      a11yTree = res.a11yTree;
      screenshotBytes = res.screenshotBytes;
      finalScreenshotPath = res.screenshotPath;
    }

    const { nodeCount, interactiveCount } = countA11yNodes(a11yTree);
    const passed = checks.every((c) => c.status !== 'fail');
    const { rawInfoPlist: _raw, ...cleanMeta } = inspection.metadata;

    const report: IpaTestReport = {
      passed,
      ipaPath: inspection.ipaPath,
      appName:
        inspection.metadata.displayName ??
        inspection.metadata.bundleName ??
        inspection.appBundleName.replace(/\.app$/, ''),
      bundleId: inspection.metadata.bundleId,
      version: inspection.metadata.version,
      device: device.id,
      viewport: { width: device.width, height: device.height, scale },
      framework: inspection.payload.framework,
      executionMode: mode,
      executionReason: reason,
      durationMs: Date.now() - startedAt,
      checks,
      accessibilityTree: a11yTree,
      nodeCount,
      interactiveCount,
      domTitle,
      screenshotPath: finalScreenshotPath,
      screenshotBytes,
      inspection: {
        ...inspection,
        metadata: cleanMeta,
      },
    };

    if (outDir) {
      fs.writeFileSync(path.join(outDir, 'report.json'), JSON.stringify(report, null, 2));
    }

    return report;
  } finally {
    handle.cleanup();
  }
}

/**
 * Opens an interactive OpenPeach session (`FrameLoop` + `QARunner` + `DetoxDriver`)
 * backed by an arbitrary `.ipa` archive. Used by `openpeach describe --ipa`,
 * `openpeach do --ipa`, and `openpeach run <file.ipa>`.
 * Caller MUST invoke `session.cleanup()` when finished.
 */
export async function createIpaInteractiveSession(
  ipaPath: string,
  options: { device?: DevicePresetId | DevicePreset } = {}
): Promise<IpaInteractiveSession> {
  const device =
    typeof options.device === 'string'
      ? resolveDevicePreset(options.device)
      : options.device ?? resolveDevicePreset('iphone-17-pro');

  const handle = extractAndInspectIpa(ipaPath);
  const { inspection } = handle;
  const { mode, reason } = resolveMode(inspection, 'auto');
  const appName =
    inspection.metadata.displayName ??
    inspection.metadata.bundleName ??
    inspection.appBundleName.replace(/\.app$/, '');

  let fabricRoot: FabricRoot | null = null;
  let renderRoot: () => SceneNodeInput;

  try {
    await installSkiaTextMeasurer();

    if (mode === 'rn-jsbundle-skia' && inspection.payload.rnJsBundlePath) {
      const evaluated = await evaluateIpaRnBundle(inspection.payload.rnJsBundlePath, device);
      if (!evaluated.appComponent) {
        throw new Error('No React Native root component found in .ipa main.jsbundle.');
      }
      const bridge = createFabricBridge({
        viewport: {
          width: device.width,
          height: device.height,
          scale: device.scale,
        },
        safeAreaInsets: device.safeArea,
      });
      fabricRoot = renderFabricRoot(React.createElement(evaluated.appComponent, {}), {
        bridge,
        safeArea: device.safeArea,
        window: { width: device.width, height: device.height, scale: device.scale },
      });
      renderRoot = () => {
        const tree = fabricRoot?.getSceneTree();
        if (!tree || typeof tree !== 'object') {
          return VStack({
            testID: 'ipa-rn-empty',
            style: { width: device.width, height: device.height, backgroundColor: '#FFFFFF' },
          });
        }
        return {
          id: 'ipa-rn-root',
          type: 'zstack',
          style: { width: device.width, height: device.height, backgroundColor: '#FFFFFF' },
          children: [
            tree as unknown as SceneNodeInput,
            buildIOSStatusBar({ width: device.width, style: 'dark' }),
          ],
        };
      };
    } else {
      // Build audit preview scene for native/audit/webview fallback FrameLoop
      const { dataUri: iconDataUri } = pickDecodableAppIconDataUri(inspection.payload.appIcons);
      const initialLetter = (appName.trim()[0] ?? 'A').toUpperCase();
      const iconNode: SceneNodeInput = iconDataUri
        ? {
            id: 'ipa-icon-img',
            type: 'image',
            image: { src: iconDataUri, contentMode: 'cover' },
            style: { width: 72, height: 72, borderRadius: 16, overflow: 'hidden' },
          }
        : VStack(
            {
              testID: 'ipa-icon-fallback',
              style: {
                width: 72,
                height: 72,
                borderRadius: 16,
                backgroundColor: '#1C1C1E',
                alignItems: 'center',
                justifyContent: 'center',
              },
            },
            Text(initialLetter, { style: { fontSize: 34, fontWeight: '700', color: '#FFFFFF' } })
          );

      const staticScene: SceneNodeInput = VStack(
        {
          testID: 'ipa-audit-root',
          style: {
            width: device.width,
            height: device.height,
            backgroundColor: '#F2F2F7',
            paddingTop: device.safeArea.top + 12,
            paddingHorizontal: 20,
            gap: 14,
          },
        },
        HStack(
          {
            testID: 'ipa-audit-hero',
            style: {
              width: device.width - 40,
              backgroundColor: '#FFFFFF',
              borderRadius: 18,
              padding: 16,
              alignItems: 'center',
              gap: 14,
            },
          },
          iconNode,
          VStack(
            { testID: 'ipa-audit-meta', style: { gap: 4, flex: 1 } },
            Text(appName, { style: { fontSize: 21, fontWeight: '700', color: '#1C1C1E' } }),
            Text(inspection.metadata.bundleId ?? 'Unknown Bundle ID', {
              style: { fontSize: 13, color: '#6E6E73' },
            }),
            Text(`Framework: ${inspection.payload.framework} (${mode})`, {
              style: { fontSize: 12, fontWeight: '600', color: '#007AFF' },
            })
          )
        ),
        VStack(
          {
            testID: 'ipa-audit-scope',
            style: {
              width: device.width - 40,
              backgroundColor: '#FFFFFF',
              borderRadius: 14,
              padding: 14,
              gap: 6,
            },
          },
          Text('Execution Scope', { style: { fontSize: 13, fontWeight: '700', color: '#1C1C1E' } }),
          Text(reason, { style: { fontSize: 12, color: '#48484A' } })
        )
      );
      renderRoot = () => structuredClone(staticScene);
    }

    const loop = new FrameLoop({ renderRoot, profile: device.id });
    const qa = new QARunner(loop);
    const detox = createDetoxDriver(qa as unknown as QARunnerLike);

    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      try {
        fabricRoot?.unmount();
      } catch {
        // ignore unmount errors
      }
      handle.cleanup();
    };

    return {
      ipaPath: inspection.ipaPath,
      appName,
      bundleId: inspection.metadata.bundleId,
      device,
      executionMode: mode,
      inspection,
      webBundleDir: inspection.payload.webBundleDir,
      capacitorConfigPath: inspection.payload.capacitorConfigPath,
      loop,
      qa,
      detox,
      cleanup,
    };
  } catch (err) {
    try {
      fabricRoot?.unmount();
    } catch {
      // ignore
    }
    handle.cleanup();
    throw err;
  }
}
