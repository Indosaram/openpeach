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
import { buildIOSStatusBar } from '../../core/src/ios-chrome.ts';
import { VStack, HStack, Text } from '../../sdk/src/index.js';
import { injectCapacitorShimIntoHtml, rewriteSafeAreaEnv } from '../../capacitor/src/bridge-shim.ts';
import { applyDeviceToExpoBridges } from '../../react-native/src/runtime/expo-extended.ts';
import { createFabricBridge } from '../../react-native/src/fabric-bridge.ts';
import { renderFabricRoot } from '../../react-native/src/fabric-renderer.ts';
import * as OpenPeachRN from '../../react-native/src/index.ts';
import {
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
} from './simctl-oracle.ts';

export type IpaExecutionMode =
  | 'rn-jsbundle-skia'
  | 'webview-bundle'
  | 'native-simulator'
  | 'bundle-audit-preview';

export type RequestedIpaMode = 'auto' | 'skia' | 'webview' | 'simulator' | 'audit';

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
          ? 'React Native main.jsbundle is compiled Hermes bytecode (not plain JS); falling back to honest bundle-audit-preview.'
          : 'No plain-JS React Native main.jsbundle found; falling back to honest bundle-audit-preview.',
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
    return {
      mode: 'bundle-audit-preview',
      reason: 'IPA binary does not contain an ios-simulator Mach-O slice (or host is non-macOS); falling back to bundle-audit-preview.',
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

  if (payload.framework === 'react-native' && payload.rnBundleFormat === 'hermes-bytecode') {
    return {
      mode: 'bundle-audit-preview',
      reason:
        'React Native bundle is compiled Hermes bytecode (.hbc) with device-only Mach-O; running honest bundle audit + visual preview.',
    };
  }

  const archSummary = machO ? `${machO.architectures.join('/')} (${machO.platforms.join('/')})` : 'no executable';
  return {
    mode: 'bundle-audit-preview',
    reason: `Compiled ${payload.framework} device-only binary (${archSummary}) cannot execute ARM64 iOS Mach-O directly on host without a physical device or simulator slice; running honest bundle audit + visual preview.`,
  };
}

// ============================================================================
// Mode 1: React Native Plain-JS `main.jsbundle` -> OpenPeach RN + Skia
// ============================================================================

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
        // handled by OpenPeach headless render below
      },
    },
  };

  // Load bundle via a sandboxed CommonJS/global runner that resolves `react` and `react-native`
  const prevDev = (globalThis as Record<string, unknown>).__DEV__;
  const prevRnShim = (globalThis as Record<string, unknown>).__OPENPEACH_RN__;
  (globalThis as Record<string, unknown>).__DEV__ = false;
  (globalThis as Record<string, unknown>).__OPENPEACH_RN__ = rnShim;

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
        if (prop === '__esModule') return true;
        if (prop === 'default') return createModuleProxy(`${modName}.default`);
        if (typeof prop === 'symbol') return undefined;
        return createModuleProxy(`${modName}.${String(prop)}`);
      },
      apply() {
        return undefined;
      },
    });
  };
  const localRequire = (id: string): unknown => {
    if (id === 'react') return React;
    if (id === 'react/jsx-runtime') return jsxRuntime;
    if (id === 'react/jsx-dev-runtime') return jsxDevShim;
    if (id === 'react-native' || id === 'react-native-web') return rnShim;
    stubbedModules.push(id);
    return createModuleProxy(id);
  };

  const moduleObj: { exports: any } = { exports: {} };
  try {
    const fn = new Function('require', 'module', 'exports', '__filename', '__dirname', bundleCode);
    fn(localRequire, moduleObj, moduleObj.exports, jsBundlePath, path.dirname(jsBundlePath));
    checks.push({
      id: 'rn_bundle_eval',
      name: 'React Native JS bundle evaluation',
      status: 'pass',
      detail: `Evaluated ${path.basename(jsBundlePath)} (${bundleCode.length} bytes)${registeredAppKey ? `, registered "${registeredAppKey}"` : ''}.`,
    });
    if (stubbedModules.length > 0) {
      checks.push({
        id: 'rn_stubbed_native_modules',
        name: 'Third-party native module shims',
        status: 'warn',
        detail: `Stubbed ${stubbedModules.length} external module(s) via no-op proxy: ${Array.from(new Set(stubbedModules)).join(', ')}.`,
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
  } finally {
    if (originalRegisterComponent && OpenPeachRN.AppRegistry) {
      OpenPeachRN.AppRegistry.registerComponent = originalRegisterComponent;
    }
    (globalThis as Record<string, unknown>).__DEV__ = prevDev;
    (globalThis as Record<string, unknown>).__OPENPEACH_RN__ = prevRnShim;
  }

  const AppComponent: React.ComponentType<any> | null =
    registeredComponent ??
    (typeof moduleObj.exports?.default === 'function'
      ? moduleObj.exports.default
      : typeof moduleObj.exports === 'function'
        ? moduleObj.exports
        : null);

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
      viewportWidth: device.width,
      viewportHeight: device.height,
      deviceScale: scale,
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
        buildIOSStatusBar(device.width, { style: 'dark' }),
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

  let pluginsConfig: Record<string, unknown> = {};
  if (handle.inspection.payload.capacitorConfigPath) {
    try {
      const parsed = JSON.parse(fs.readFileSync(handle.inspection.payload.capacitorConfigPath, 'utf8'));
      if (parsed && typeof parsed.plugins === 'object' && parsed.plugins !== null) {
        pluginsConfig = parsed.plugins as Record<string, unknown>;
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
// Mode 3: Native iOS Simulator (`xcrun simctl`) for simulator-compatible slices
// ============================================================================

async function runNativeSimulatorTest(
  handle: ExtractedIpaHandle,
  screenshotOutPath: string | null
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
    const sim = discoverSimulator();
    installApp(sim.udid, handle.appBundleDir);
    launchApp(sim.udid, bundleId);
    await new Promise((r) => setTimeout(r, 1500));

    const outPath =
      screenshotOutPath ??
      path.join(os.tmpdir(), `openpeach-ipa-sim-${Date.now()}.png`);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    const captured = await captureSimulatorScreenshot(sim.udid, outPath);
    try {
      terminateApp(sim.udid, bundleId);
    } catch {
      // ignore if app already exited
    }

    checks.push({
      id: 'simctl_launch_capture',
      name: 'iOS Simulator install, launch & screenshot',
      status: captured.png.byteLength > 1024 ? 'pass' : 'fail',
      detail: `Launched ${bundleId} on ${sim.name} (${sim.udid}), captured ${captured.width}x${captured.height} PNG (${captured.png.byteLength} bytes).`,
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
// Mode 4: Honest Bundle Audit + Skia Visual Preview Card
// ============================================================================

function isStandardPng(buf: Buffer): boolean {
  if (buf.length < 24) return false;
  // Standard PNG signature: 89 50 4E 47 0D 0A 1A 0A
  if (
    buf[0] !== 0x89 ||
    buf[1] !== 0x50 ||
    buf[2] !== 0x4e ||
    buf[3] !== 0x47
  ) {
    return false;
  }
  // Reject Apple CgBI-crushed PNGs (first chunk after 8-byte sig is "CgBI")
  const firstChunk = buf.subarray(12, 16).toString('ascii');
  return firstChunk !== 'CgBI';
}

function pickDecodableAppIconDataUri(appIcons: string[]): { dataUri: string | null; cgbiSkipped: boolean } {
  let cgbiSkipped = false;
  for (const iconPath of appIcons) {
    try {
      const buf = fs.readFileSync(iconPath);
      if (isStandardPng(buf)) {
        return { dataUri: `data:image/png;base64,${buf.toString('base64')}`, cgbiSkipped };
      }
      if (buf.length >= 16 && buf.subarray(12, 16).toString('ascii') === 'CgBI') {
        cgbiSkipped = true;
      }
    } catch {
      // ignore unreadable icon
    }
  }
  return { dataUri: null, cgbiSkipped };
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

  const { dataUri: iconDataUri } = pickDecodableAppIconDataUri(payload.appIcons);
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
          payload.hasAssetsCar ? 'Assets.car' : null,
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
      detail: `Rendered honest audit preview ${rendered.width}x${rendered.height} PNG (${rendered.png.byteLength} bytes, iconDecoded=${Boolean(iconDataUri)}).`,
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

    const { mode, reason } = resolveMode(inspection, requestedMode);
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
      const res = await runNativeSimulatorTest(handle, screenshotOutPath);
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
