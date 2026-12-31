/**
 * @openpeach/react-native — End-to-End External React Native / Expo App Runner
 *
 * Pipeline:
 *  1. Compiles the real C native module (`OpenPeachRNDeviceModule.c`) from source
 *     into a macOS `.dylib` via `clang` and loads it into `NativeModules` over `bun:ffi`.
 *  2. Bundles an unmodified external React Native / Expo app (e.g.
 *     `external-apps/expo-examples/blank/App.js`) via `Bun.build` with Metro-compatible
 *     `react-native` & JSX runtime aliasing.
 *  3. Executes the bundled `App()` component to produce a real OpenPeach `SceneNode` tree.
 *  4. Lays out the SceneTree using `@openpeach/core`'s `computeLayout` + Skia
 *     `ParagraphBuilder` text metrics (`installSkiaTextMeasurer`) + RN flexbox
 *     alignment (`flex: 1`, `justifyContent`, `alignItems`).
 *  5. Renders the laid-out SceneTree genuinely via M1 `renderSceneWithSkia` at
 *     `402x874 @3x` (`1206x2622` RGBA8888 + PNG).
 *  6. Optionally grades the rendered PNG against a real iOS 27.2 Simulator
 *     screenshot using M2 `gradeAgainstSimulator`.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import React from 'react';
import {
  computeLayout,
  type LayoutNode,
  type Rect,
  type SceneNodeInput,
} from '../../core/src/scene.ts';
import { buildIOSStatusBar } from '../../core/src/ios-chrome.ts';
import {
  installSkiaTextMeasurer,
  parseColorRGBA,
  renderSceneWithSkia,
  type SkiaRenderResult,
} from '../../core/src/skia-renderer.ts';
import {
  gradeAgainstSimulator,
  type OracleGradeReport,
} from '../../qa/src/simctl-oracle.ts';
import { bundleReactNativeApp, type BundledReactNativeApp } from './bundler.ts';
import {
  createProjectResolverPlugin,
  resolveReactNativeProject,
  type ResolvedReactNativeProject,
} from './project-resolver.ts';
import {
  compileAndLoadDeviceModule,
  type LoadedNativeModule,
  type OpenPeachDeviceNativeModule,
} from './native-module-compiler.ts';
import {
  resolveDevicePreset,
  type DevicePreset,
  type DevicePresetId,
  type SafeAreaInsets,
} from '../../core/src/device-presets.ts';
import { applyDeviceToExpoBridges } from './runtime/expo-extended.ts';
import {
  NativeModules,
  registerNativeModule,
  requestedStatusBarContentStyle,
  type SceneNode,
} from './index.ts';
import type { ExpoRouterManifest } from './runtime/expo-router.ts';
import {
  buildPhase3bFabricWasmModule,
} from '../../core/src/native-package-builder.ts';
import { decodeCommit } from '../../core/src/scene-commit-format.ts';
import {
  autolinkAndBuildNativePackages,
  discoverNativePackages,
  type AutolinkedNativeBuildResult,
  type NativeAutolinkingResult,
} from './autolinking.ts';
import {
  installGlobalNitroProxy,
  type GlobalNitroRuntime,
} from './nitro-host.ts';
import {
  createFabricBridge,
  resolveReactNativePipeline,
  type FabricBridge,
  type ReactNativePipeline,
} from './fabric-bridge.ts';
import {
  renderFabricRoot,
  type FabricRoot,
  type ReactFabricRendererMode,
} from './fabric-renderer.ts';

export interface RunReactNativeAppOptions {
  /** Optional path to the unmodified external RN/Expo project root directory (auto-resolves entry & plugins). */
  projectDir?: string;
  /** Path to the unmodified external RN/Expo entry file. Defaults to `external-apps/expo-examples/blank/App.js`. */
  entryPath?: string;
  /** Optional path to native C/Swift module source. Defaults to `OpenPeachRNDeviceModule.c`. */
  nativeModuleSourcePath?: string;
  /** Force recompiling the native module `.dylib` from source. */
  forceRebuildNativeModule?: boolean;
  /** Logical viewport width in points (defaults to the native module's screen width). */
  width?: number;
  /** Logical viewport height in points (defaults to the native module's screen height). */
  height?: number;
  /** Pixel scale factor (defaults to native module screen scale: 3). */
  scale?: number;
  /**
   * Device the app runs on. expo-device / expo-constants report this preset, and it supplies the
   * default `safeArea`. Defaults to the default preset (`iphone-17-pro`).
   */
  device?: DevicePresetId | DevicePreset;
  /**
   * Safe-area insets of the target device (e.g. `resolveDevicePreset(id).safeArea`), applied as
   * `SafeAreaView` padding. Defaults to `device`'s `safeArea`.
   */
  safeArea?: SafeAreaInsets;
  /** Screen background color. Defaults to `#FFFFFF`. */
  backgroundColor?: string;
  /** Whether to render the iOS 27.2 9:41 status bar overlay via Skia. Defaults to `true`. */
  includeStatusBar?: boolean;
  /** Optional path to write the rendered OpenPeach PNG. */
  outputPngPath?: string;
  /** Optional real iOS Simulator baseline PNG path to grade against via M2 `gradeAgainstSimulator`. */
  simulatorBaselinePngPath?: string;
  /** Output path for the magenta pixel-diff heatmap PNG (used when grading). */
  diffHeatmapOutPath?: string;
  /** Optional output path for the JSON oracle grade report. */
  reportOutPath?: string;
  /** Per-channel pixel diff threshold (0..255). Defaults to `0`. */
  threshold?: number;
  /** Max allowed pixel diff percentage (exclusive). Defaults to `1.0`. */
  maxDiffPercent?: number;
  /** Optional external overlay directories for pure-JS `node_modules` resolution without dirtying `external-apps/`. */
  extraNodeModulesDirs?: string[];
  /** Optional explicit pipeline override (`'framework'`). Defaults to `'framework'`. */
  pipeline?: ReactNativePipeline;
  /** Optional build cache directory for the Phase 3b Fabric wasm reactor when `pipeline === 'framework'`. */
  frameworkBuildDir?: string;
  /**
   * When `true`, fail loudly if any imported community module falls back to the generic
   * `openpeach-rn-community-stub` proxy during bundling. Defaults to `false`.
   */
  strictModules?: boolean;
  /**
   * When `true`, invoke `autolinkAndBuildNativePackages` (with non-breaking fallback) during
   * framework startup to compile discovered native packages into wasm32 artifacts. Defaults to `false`.
   */
  enableAutolinkBuild?: boolean;
}

export interface FrameworkPipelineInfo {
  pipeline: 'framework';
  reason: string;
  autolinking: NativeAutolinkingResult;
  autolinkBuild?: AutolinkedNativeBuildResult | null;
  wasmPath: string;
  wasmBytesSize: number;
  wasmInitResult: number | null;
  commitBytes: Uint8Array;
  commitOpCount: number;
  layerCount: number;
  mountedTags: number;
  rendererMode: ReactFabricRendererMode;
  resolvedUpstreamReactFabricPath: string | null;
  bridge: FabricBridge;
}

export interface RunReactNativeAppResult {
  bundle: BundledReactNativeApp;
  nativeModule: LoadedNativeModule<OpenPeachDeviceNativeModule>;
  root: FabricRoot;
  sceneTree: SceneNode;
  layoutTree: LayoutNode;
  render: SkiaRenderResult;
  /** Deduplicated sorted list of module specifiers that fell back to `openpeach-rn-community-stub`. */
  unshimmedModules: string[];
  /** Active `globalThis.__NitroModulesProxy` runtime installed for this app execution. */
  nitroRuntime: GlobalNitroRuntime;
  outputPngPath?: string;
  gradeReport?: OracleGradeReport;
  framework?: FrameworkPipelineInfo;
}

/**
 * expo-router opens `/` at launch (or the URL of the route file a caller asks for), so a route
 * renders inside its whole `_layout` chain rather than on its own.
 */
function expoRouterInitialUrl(manifest: ExpoRouterManifest, routeFile: string | undefined): string {
  if (!routeFile) return '/';
  const abs = path.resolve(routeFile);
  const route = manifest.routes.find((r) => path.resolve(r.filePath) === abs);
  if (!route) {
    throw new Error(`runReactNativeApp: "${routeFile}" is not a route of the expo-router app`);
  }
  return route.pathnamePattern;
}

/** Writes an entry module that mounts every layout and route of the app under ExpoRouterProvider. */
function writeExpoRouterAppEntry(manifest: ExpoRouterManifest, initialUrl: string): string {
  const files = [
    ...manifest.layouts.map((l) => ({ key: l.id, filePath: l.filePath })),
    ...manifest.routes.map((r) => ({ key: r.routeKey, filePath: r.filePath })),
    ...(manifest.notFoundRoute
      ? [{ key: manifest.notFoundRoute.routeKey, filePath: manifest.notFoundRoute.filePath }]
      : []),
  ];
  const imports = files.map((f, i) => `import * as M${i} from ${JSON.stringify(f.filePath)};`);
  const components = files.map((f, i) => `  ${JSON.stringify(f.key)}: M${i}.default,`);
  const source = [
    "import React from 'react';",
    "import { ExpoRouterProvider } from 'expo-router';",
    ...imports,
    `const manifest = ${JSON.stringify(manifest)};`,
    'const components = {',
    ...components,
    '};',
    'export default function ExpoRouterApp() {',
    `  return React.createElement(ExpoRouterProvider, { manifest, components, initialUrl: ${JSON.stringify(initialUrl)} });`,
    '}',
    '',
  ].join('\n');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-expo-router-'));
  const file = path.join(dir, 'expo-router-app.js');
  fs.writeFileSync(file, source);
  return file;
}

/** Yoga's size bounds: max applies first, then min. */
function clampSize(size: number, min: number | undefined, max: number | undefined): number {
  const capped = typeof max === 'number' ? Math.min(size, max) : size;
  return typeof min === 'number' ? Math.max(capped, min) : capped;
}

/** Parses React Native / Yoga `aspectRatio` (width / height) from a positive number or `"w/h"` string. */
function parseAspectRatio(value: unknown): number | undefined {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value > 0 ? value : undefined;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return undefined;
    if (trimmed.includes('/')) {
      const parts = trimmed.split('/');
      if (parts.length !== 2) return undefined;
      const num = Number(parts[0]?.trim());
      const den = Number(parts[1]?.trim());
      if (Number.isFinite(num) && Number.isFinite(den) && num > 0 && den > 0) {
        return num / den;
      }
      return undefined;
    }
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
  }
  return undefined;
}

function shiftSubtree(node: LayoutNode, dx: number, dy: number): void {
  if (dx === 0 && dy === 0) return;
  node.modelRect = {
    ...node.modelRect,
    x: Math.round((node.modelRect.x + dx) * 100) / 100,
    y: Math.round((node.modelRect.y + dy) * 100) / 100,
  };
  node.presentationRect = { ...node.modelRect };
  for (const child of node.children) {
    shiftSubtree(child, dx, dy);
  }
}

const MAX_SAFE_AREA_LAYOUT_PASSES = 4;

/**
 * Downloads every http(s) Image source in the tree over `fetch`, as RCTImageLoader does over the
 * network (a test installs a replay tape on `fetch`), keyed by URI for the renderer.
 */
async function loadRemoteImages(layout: LayoutNode): Promise<Map<string, Uint8Array>> {
  const uris = new Set<string>();
  const collect = (node: LayoutNode) => {
    if (node.type === 'Image' && typeof node.imagePath === 'string' && /^https?:\/\//.test(node.imagePath)) {
      uris.add(node.imagePath);
    }
    for (const child of node.children) collect(child);
  };
  collect(layout);
  const images = new Map<string, Uint8Array>();
  await Promise.all(
    [...uris].map(async (uri) => {
      const response = await fetch(uri);
      if (!response.ok) throw new Error(`Image ${uri} failed to load: HTTP ${response.status}`);
      images.set(uri, new Uint8Array(await response.arrayBuffer()));
    })
  );
  return images;
}

/**
 * Sets each SafeAreaView's padding to the part of the window's safe-area insets its laid-out frame
 * overlaps (UIView.safeAreaInsets, which RCTSafeAreaView applies as padding). Returns whether any
 * padding changed. `layout` is `computeLayout`'s tree for `scene`, node for node.
 */
function resolveSafeAreaViewInsets(scene: SceneNode, layout: LayoutNode, window: Rect): boolean {
  let changed = false;
  const window_ = scene.safeAreaWindowInsets;
  if (window_ && scene.style) {
    const r = layout.modelRect;
    const overlap = (inset: number, distance: number, extent: number) =>
      Math.min(extent, Math.max(0, inset - distance));
    const padding = {
      paddingTop: overlap(window_.top, r.y - window.y, r.height),
      paddingBottom: overlap(window_.bottom, window.y + window.height - (r.y + r.height), r.height),
      paddingLeft: overlap(window_.left, r.x - window.x, r.width),
      paddingRight: overlap(window_.right, window.x + window.width - (r.x + r.width), r.width),
    };
    for (const [key, value] of Object.entries(padding) as Array<[keyof typeof padding, number]>) {
      if (Math.abs((scene.style[key] ?? 0) - value) > 1e-6) {
        scene.style[key] = value;
        changed = true;
      }
    }
  }
  const children = scene.children ?? [];
  if (children.length !== layout.children.length) {
    throw new Error(`resolveSafeAreaViewInsets: scene and layout trees differ under ${scene.type}`);
  }
  for (let i = 0; i < children.length; i++) {
    if (resolveSafeAreaViewInsets(children[i]!, layout.children[i]!, window)) changed = true;
  }
  return changed;
}

function findLayoutNodeByTestID(node: LayoutNode, testID: string): LayoutNode | null {
  if (node.testID === testID) return node;
  for (const child of node.children) {
    const found = findLayoutNodeByTestID(child, testID);
    if (found) return found;
  }
  return null;
}

/** The background of the last-painted opaque view under a point (tree order is paint order). */
function backdropColorAt(node: LayoutNode, x: number, y: number): string | undefined {
  const r = node.modelRect;
  if (x < r.x || y < r.y || x > r.x + r.width || y > r.y + r.height) return undefined;
  let color: string | undefined;
  const bg = node.style?.backgroundColor;
  if (typeof bg === 'string' && parseColorRGBA(bg)[3] >= 1) color = bg;
  for (const child of node.children) color = backdropColorAt(child, x, y) ?? color;
  return color;
}

/**
 * Refines `@openpeach/core`'s `computeLayout` output to apply React Native Flexbox
 * semantics (`flex: 1` filling parent height, `justifyContent`, and `alignItems`
 * using each child's true measured dimensions).
 */
export function applyReactNativeFlexLayout(
  node: LayoutNode,
  containerRect?: Rect,
  parentDirection?: 'column' | 'row',
  parentAlign?: string,
  parentWraps = false
): LayoutNode {
  const style = node.style ?? {};
  const rawStyle = style as Record<string, unknown>;
  const aspectRatio = parseAspectRatio(rawStyle.aspectRatio);
  // Yoga lays children out inside border + padding.
  const border = style.borderWidth ?? 0;
  const padTop = (style.paddingTop ?? style.paddingVertical ?? style.padding ?? 0) + border;
  const padBottom = (style.paddingBottom ?? style.paddingVertical ?? style.padding ?? 0) + border;
  const padLeft = (style.paddingLeft ?? style.paddingHorizontal ?? style.padding ?? 0) + border;
  const padRight = (style.paddingRight ?? style.paddingHorizontal ?? style.padding ?? 0) + border;

  if (containerRect) {
    if (!parentDirection) {
      // Root node: if flex > 0, fill container
      if ((style.flex ?? 0) > 0) {
        if (style.width == null) node.modelRect.width = containerRect.width;
        if (style.height == null) node.modelRect.height = containerRect.height;
      }
    } else if (parentDirection === 'column') {
      // Yoga stretches an item's margin box across the line.
      const selfAlign = style.alignSelf && style.alignSelf !== 'auto' ? style.alignSelf : parentAlign ?? 'stretch';
      if (style.width == null && selfAlign === 'stretch' && !(aspectRatio != null && style.height != null)) {
        const mx =
          (style.marginLeft ?? style.marginHorizontal ?? style.margin ?? 0) +
          (style.marginRight ?? style.marginHorizontal ?? style.margin ?? 0);
        node.modelRect.width = clampSize(containerRect.width - mx, style.minWidth, style.maxWidth);
      }
    } else {
      const selfAlign = style.alignSelf && style.alignSelf !== 'auto' ? style.alignSelf : parentAlign ?? 'stretch';
      // In a wrapping row, cross-axis stretch is per flex line (applied once lines are broken).
      if (style.height == null && !parentWraps && selfAlign === 'stretch' && !(aspectRatio != null && style.width != null)) {
        const my =
          (style.marginTop ?? style.marginVertical ?? style.margin ?? 0) +
          (style.marginBottom ?? style.marginVertical ?? style.margin ?? 0);
        node.modelRect.height = clampSize(containerRect.height - my, style.minHeight, style.maxHeight);
      }
    }
    node.presentationRect = { ...node.modelRect };
  }

  // Apply Yoga aspectRatio (width / height) when one axis is auto.
  if (aspectRatio != null) {
    if (style.height != null && style.width == null) {
      node.modelRect.width = Math.round(clampSize(node.modelRect.height * aspectRatio, style.minWidth, style.maxWidth) * 100) / 100;
      node.presentationRect = { ...node.modelRect };
    } else if (style.width != null && style.height == null) {
      node.modelRect.height = Math.round(clampSize(node.modelRect.width / aspectRatio, style.minHeight, style.maxHeight) * 100) / 100;
      node.presentationRect = { ...node.modelRect };
    } else if (style.width == null && style.height == null) {
      if (node.modelRect.width > 0) {
        node.modelRect.height = Math.round(clampSize(node.modelRect.width / aspectRatio, style.minHeight, style.maxHeight) * 100) / 100;
        node.presentationRect = { ...node.modelRect };
      } else if (node.modelRect.height > 0) {
        node.modelRect.width = Math.round(clampSize(node.modelRect.height * aspectRatio, style.minWidth, style.maxWidth) * 100) / 100;
        node.presentationRect = { ...node.modelRect };
      }
    }
  }

  const innerX = node.modelRect.x + padLeft;
  const innerY = node.modelRect.y + padTop;
  const innerW = Math.max(0, node.modelRect.width - padLeft - padRight);
  const innerH = Math.max(0, node.modelRect.height - padTop - padBottom);
  const innerRect: Rect = { x: innerX, y: innerY, width: innerW, height: innerH };

  if (node.children.length === 0) {
    return node;
  }

  const direction: 'column' | 'row' = style.flexDirection === 'row' ? 'row' : 'column';
  const rowGap = typeof rawStyle.rowGap === 'number' ? rawStyle.rowGap : (style.gap ?? 0);
  const columnGap = typeof rawStyle.columnGap === 'number' ? rawStyle.columnGap : (style.gap ?? 0);
  const gap = direction === 'column' ? rowGap : columnGap;
  const justify = style.justifyContent ?? 'flex-start';
  const align = style.alignItems ?? 'stretch';

  const flowChildren = node.children.filter((c) => (c.style as any)?.position !== 'absolute');
  const absChildren = node.children.filter((c) => (c.style as any)?.position === 'absolute');
  const totalGap = gap * Math.max(0, flowChildren.length - 1);

  // Distribute flex space along the main axis BEFORE recursing into children
  if (style.flexWrap !== 'wrap' && flowChildren.length > 0) {
    // `flex: n` grows from a zero basis; a lone `flexGrow` (auto basis) grows from the item's
    // content size, which the measured rect already is.
    const growOf = (cs: NonNullable<LayoutNode['style']>): number =>
      (cs.flex ?? 0) > 0 ? (cs.flex ?? 0) : Math.max(0, cs.flexGrow ?? 0);
    const totalFlex = flowChildren.reduce((sum, c) => sum + growOf(c.style ?? {}), 0);
    // `flex: n` resolves to flexBasis 0, and Yoga floors every flex basis at the item's own
    // padding + border on that axis (YGNodeComputeFlexBasisForChild); only the rest is shared.
    const flexBasis = (cs: NonNullable<LayoutNode['style']>, axis: 'column' | 'row'): number =>
      2 * (cs.borderWidth ?? 0) +
      (axis === 'column'
        ? (cs.paddingTop ?? cs.paddingVertical ?? cs.padding ?? 0) +
          (cs.paddingBottom ?? cs.paddingVertical ?? cs.padding ?? 0)
        : (cs.paddingLeft ?? cs.paddingHorizontal ?? cs.padding ?? 0) +
          (cs.paddingRight ?? cs.paddingHorizontal ?? cs.padding ?? 0));
    if (totalFlex > 0) {
      if (direction === 'column') {
        const fixedH =
          flowChildren.reduce((sum, c) => {
            const cs = c.style ?? {};
            const mt = cs.marginTop ?? cs.marginVertical ?? cs.margin ?? 0;
            const mb = cs.marginBottom ?? cs.marginVertical ?? cs.margin ?? 0;
            return (
              sum +
              mt +
              mb +
              ((cs.flex ?? 0) > 0 && cs.height == null ? flexBasis(cs, 'column') : c.modelRect.height)
            );
          }, 0) + totalGap;
        const availH = Math.max(0, innerH - fixedH);
        for (const c of flowChildren) {
          const cs = c.style ?? {};
          const grow = growOf(cs);
          if (grow > 0 && cs.height == null) {
            const basis = (cs.flex ?? 0) > 0 ? flexBasis(cs, 'column') : c.modelRect.height;
            c.modelRect.height = Math.round((basis + (availH * grow) / totalFlex) * 100) / 100;
            c.presentationRect = { ...c.modelRect };
          }
        }
      } else {
        const fixedW =
          flowChildren.reduce((sum, c) => {
            const cs = c.style ?? {};
            const ml = cs.marginLeft ?? cs.marginHorizontal ?? cs.margin ?? 0;
            const mr = cs.marginRight ?? cs.marginHorizontal ?? cs.margin ?? 0;
            return (
              sum +
              ml +
              mr +
              ((cs.flex ?? 0) > 0 && cs.width == null ? flexBasis(cs, 'row') : c.modelRect.width)
            );
          }, 0) + totalGap;
        const availW = Math.max(0, innerW - fixedW);
        for (const c of flowChildren) {
          const cs = c.style ?? {};
          const grow = growOf(cs);
          if (grow > 0 && cs.width == null) {
            const basis = (cs.flex ?? 0) > 0 ? flexBasis(cs, 'row') : c.modelRect.width;
            c.modelRect.width = Math.round((basis + (availW * grow) / totalFlex) * 100) / 100;
            c.presentationRect = { ...c.modelRect };
          }
        }
      }
    }
  }

  for (const child of flowChildren) {
    applyReactNativeFlexLayout(child, innerRect, direction, align, style.flexWrap === 'wrap');
  }
  for (const child of absChildren) {
    const cs = (child.style ?? {}) as Record<string, any>;
    if (
      cs.width == null &&
      typeof cs.left === 'number' &&
      typeof cs.right === 'number'
    ) {
      child.modelRect.width = Math.max(0, node.modelRect.width - cs.left - cs.right);
      child.presentationRect = { ...child.modelRect };
    }
    if (
      cs.height == null &&
      typeof cs.top === 'number' &&
      typeof cs.bottom === 'number'
    ) {
      child.modelRect.height = Math.max(0, node.modelRect.height - cs.top - cs.bottom);
      child.presentationRect = { ...child.modelRect };
    }
    applyReactNativeFlexLayout(child, innerRect);
    let targetX = node.modelRect.x;
    let targetY = node.modelRect.y;
    // Without insets on the cross axis, Yoga aligns an absolute child by alignSelf / alignItems.
    const absAlign = cs.alignSelf && cs.alignSelf !== 'auto' ? cs.alignSelf : align;
    if (typeof cs.left === 'number') targetX = node.modelRect.x + cs.left;
    else if (typeof cs.right === 'number') targetX = node.modelRect.x + node.modelRect.width - child.modelRect.width - cs.right;
    else if (direction === 'column' && absAlign === 'center') targetX = innerX + (innerW - child.modelRect.width) / 2;
    else if (direction === 'column' && absAlign === 'flex-end') targetX = innerX + innerW - child.modelRect.width;
    if (typeof cs.top === 'number') targetY = node.modelRect.y + cs.top;
    else if (typeof cs.bottom === 'number') targetY = node.modelRect.y + node.modelRect.height - child.modelRect.height - cs.bottom;
    shiftSubtree(child, targetX - child.modelRect.x, targetY - child.modelRect.y);
  }

  // If this node wasn't stretched to container width and has no explicit width, fit children
  if (
    parentDirection === 'column' &&
    parentAlign &&
    parentAlign !== 'stretch' &&
    style.width == null &&
    flowChildren.length > 0
  ) {
    const childrenW =
      direction === 'row'
        ? flowChildren.reduce((sum, c) => {
            const cs = c.style ?? {};
            const ml = cs.marginLeft ?? cs.marginHorizontal ?? cs.margin ?? 0;
            const mr = cs.marginRight ?? cs.marginHorizontal ?? cs.margin ?? 0;
            return sum + ml + c.modelRect.width + mr;
          }, 0) + totalGap
        : Math.max(...flowChildren.map((c) => c.modelRect.width));
    const fitW = Math.min(containerRect?.width ?? innerW, childrenW + padLeft + padRight);
    if (fitW > 0 && fitW < node.modelRect.width) {
      node.modelRect.width = Math.round(fitW * 100) / 100;
      node.presentationRect = { ...node.modelRect };
    }
  }

  const finalInnerW = Math.max(0, node.modelRect.width - padLeft - padRight);
  let finalInnerH = Math.max(0, node.modelRect.height - padTop - padBottom);

  if (direction === 'column') {
    const contentH =
      flowChildren.reduce((sum, c) => {
        const cs = c.style ?? {};
        const mt = cs.marginTop ?? cs.marginVertical ?? cs.margin ?? 0;
        const mb = cs.marginBottom ?? cs.marginVertical ?? cs.margin ?? 0;
        return sum + mt + c.modelRect.height + mb;
      }, 0) + totalGap;
    // Yoga sizes an auto-height column to its children's margin boxes (negative margins included)
    // unless its parent sizes it: flex in a column parent, or cross-axis stretch in a row parent
    // (in a wrapping row that stretch is per line, applied once the lines are known).
    // Text is measured as one paragraph (nested spans are inline runs, not flex children).
    const sizedByParent =
      !containerRect ||
      node.type === 'Text' ||
      (aspectRatio != null && style.height == null) ||
      (((style.flex ?? 0) > 0 || (style.flexGrow ?? 0) > 0) && parentDirection !== 'row') ||
      (parentDirection === 'row' &&
        !parentWraps &&
        (style.alignSelf ?? 'auto') === 'auto' &&
        (parentAlign ?? 'stretch') === 'stretch') ||
      (parentDirection === 'row' && !parentWraps && style.alignSelf === 'stretch');
    if (style.height == null && !sizedByParent && flowChildren.length > 0) {
      const autoH = clampSize(Math.max(0, contentH) + padTop + padBottom, style.minHeight, style.maxHeight);
      if (Math.abs(autoH - node.modelRect.height) > 1e-6) {
        node.modelRect.height = Math.round(autoH * 100) / 100;
        node.presentationRect = { ...node.modelRect };
        finalInnerH = Math.max(0, node.modelRect.height - padTop - padBottom);
      }
    }
    // Yoga centres / end-aligns overflowing children too (negative free space); the space-*
    // modes fall back to flex-start.
    const remainingH = finalInnerH - contentH;
    const freeH = Math.max(0, remainingH);

    let startY = innerY;
    let extraGap = 0;
    if (justify === 'center') {
      startY = innerY + remainingH / 2;
    } else if (justify === 'flex-end') {
      startY = innerY + remainingH;
    } else if (justify === 'space-between' && flowChildren.length > 1) {
      extraGap = freeH / (flowChildren.length - 1);
    } else if (justify === 'space-around' && flowChildren.length > 0) {
      extraGap = freeH / flowChildren.length;
      startY = innerY + extraGap / 2;
    }

    let cursorY = startY - (node.scrollOffset ?? 0);
    for (let idx = 0; idx < flowChildren.length; idx++) {
      const child = flowChildren[idx]!;
      const cs = child.style ?? {};
      const mt = cs.marginTop ?? cs.marginVertical ?? cs.margin ?? 0;
      const mb = cs.marginBottom ?? cs.marginVertical ?? cs.margin ?? 0;
      const ml = cs.marginLeft ?? cs.marginHorizontal ?? cs.margin ?? 0;
      const mr = cs.marginRight ?? cs.marginHorizontal ?? cs.margin ?? 0;

      const childAlign = cs.alignSelf && cs.alignSelf !== 'auto' ? cs.alignSelf : align;
      let targetX = innerX + ml;
      if (childAlign === 'center') {
        targetX = innerX + (finalInnerW - child.modelRect.width) / 2;
      } else if (childAlign === 'flex-end') {
        targetX = innerX + (finalInnerW - child.modelRect.width) - mr;
      }

      const dx = targetX - child.modelRect.x;
      const dy = cursorY + mt - child.modelRect.y;
      shiftSubtree(child, dx, dy);
      // Yoga places `gap` between margin boxes: a child's margins and the gap add up.
      cursorY += mt + child.modelRect.height + mb + gap + extraGap;
    }
  } else if (style.flexWrap === 'wrap') {
    // Break into lines first: a line is as tall as its tallest margin box, and stretched items
    // fill their own line only.
    const marginsY = (c: LayoutNode): number => {
      const cs = c.style ?? {};
      return (
        (cs.marginTop ?? cs.marginVertical ?? cs.margin ?? 0) +
        (cs.marginBottom ?? cs.marginVertical ?? cs.margin ?? 0)
      );
    };
    const marginsX = (c: LayoutNode): number => {
      const cs = c.style ?? {};
      return (
        (cs.marginLeft ?? cs.marginHorizontal ?? cs.margin ?? 0) +
        (cs.marginRight ?? cs.marginHorizontal ?? cs.margin ?? 0)
      );
    };
    const lines: LayoutNode[][] = [];
    let lineW = 0;
    for (const child of flowChildren) {
      const itemW = marginsX(child) + child.modelRect.width;
      const line = lines.at(-1);
      if (!line || (line.length > 0 && lineW + itemW > finalInnerW + 0.5)) {
        lines.push([child]);
        lineW = itemW + columnGap;
      } else {
        line.push(child);
        lineW += itemW + columnGap;
      }
    }

    let cursorY = innerY;
    for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
      const line = lines[lineIdx]!;
      const lineH = Math.max(...line.map((c) => marginsY(c) + c.modelRect.height));
      for (const c of line) {
        const cs = c.style ?? {};
        const alignSelf = cs.alignSelf ?? 'auto';
        const stretches = alignSelf === 'stretch' || (alignSelf === 'auto' && align === 'stretch');
        if (stretches && cs.height == null) {
          c.modelRect.height = Math.round((lineH - marginsY(c)) * 100) / 100;
          c.presentationRect = { ...c.modelRect };
        }
      }

      const lineContentW =
        line.reduce((sum, c) => sum + marginsX(c) + c.modelRect.width, 0) +
        columnGap * Math.max(0, line.length - 1);
      const remainingW = finalInnerW - lineContentW;
      const freeW = Math.max(0, remainingW);

      let cursorX = innerX;
      let extraGap = 0;
      if (justify === 'center') {
        cursorX = innerX + remainingW / 2;
      } else if (justify === 'flex-end') {
        cursorX = innerX + remainingW;
      } else if (justify === 'space-between' && line.length > 1) {
        extraGap = freeW / (line.length - 1);
      } else if (justify === 'space-around' && line.length > 0) {
        extraGap = freeW / line.length;
        cursorX = innerX + extraGap / 2;
      } else if (justify === 'space-evenly' && line.length > 0) {
        extraGap = freeW / (line.length + 1);
        cursorX = innerX + extraGap;
      }

      for (const child of line) {
        const cs = child.style ?? {};
        const mt = cs.marginTop ?? cs.marginVertical ?? cs.margin ?? 0;
        const mb = cs.marginBottom ?? cs.marginVertical ?? cs.margin ?? 0;
        const ml = cs.marginLeft ?? cs.marginHorizontal ?? cs.margin ?? 0;
        const mr = cs.marginRight ?? cs.marginHorizontal ?? cs.margin ?? 0;
        const childAlign = cs.alignSelf && cs.alignSelf !== 'auto' ? cs.alignSelf : align;
        let targetY = cursorY + mt;
        if (childAlign === 'center') {
          targetY = cursorY + mt + (lineH - mt - mb - child.modelRect.height) / 2;
        } else if (childAlign === 'flex-end') {
          targetY = cursorY + lineH - mb - child.modelRect.height;
        }

        const dx = cursorX + ml - child.modelRect.x;
        const dy = targetY - child.modelRect.y;
        shiftSubtree(child, dx, dy);
        cursorX += ml + child.modelRect.width + mr + columnGap + extraGap;
      }

      cursorY += lineH + (lineIdx < lines.length - 1 ? rowGap : 0);
    }

    const wrappedH = Math.max(0, cursorY - innerY) + padTop + padBottom;
    if (style.height == null && wrappedH > node.modelRect.height) {
      node.modelRect.height = Math.round(wrappedH * 100) / 100;
      node.presentationRect = { ...node.modelRect };
    }
  } else {
    const marginLeft = (c: LayoutNode): number => {
      const cs = c.style ?? {};
      return cs.marginLeft ?? cs.marginHorizontal ?? cs.margin ?? 0;
    };
    const marginRight = (c: LayoutNode): number => {
      const cs = c.style ?? {};
      return cs.marginRight ?? cs.marginHorizontal ?? cs.margin ?? 0;
    };
    // Yoga lays a row out by margin boxes, as the column branch does.
    const contentW =
      flowChildren.reduce((sum, c) => sum + marginLeft(c) + c.modelRect.width + marginRight(c), 0) +
      totalGap;
    const remainingW = finalInnerW - contentW;
    const freeW = Math.max(0, remainingW);

    let startX = innerX;
    let extraGap = 0;
    if (justify === 'center') {
      startX = innerX + remainingW / 2;
    } else if (justify === 'flex-end') {
      startX = innerX + remainingW;
    } else if (justify === 'space-between' && flowChildren.length > 1) {
      extraGap = freeW / (flowChildren.length - 1);
    } else if (justify === 'space-around' && flowChildren.length > 0) {
      extraGap = freeW / flowChildren.length;
      startX = innerX + extraGap / 2;
    }

    let cursorX = startX;
    for (const child of flowChildren) {
      // Yoga aligns each item's margin box on the cross axis.
      const cs = child.style ?? {};
      const mt = cs.marginTop ?? cs.marginVertical ?? cs.margin ?? 0;
      const mb = cs.marginBottom ?? cs.marginVertical ?? cs.margin ?? 0;
      const childAlign = cs.alignSelf && cs.alignSelf !== 'auto' ? cs.alignSelf : align;
      let targetY = innerY + mt;
      if (childAlign === 'center') {
        targetY = innerY + mt + (finalInnerH - mt - mb - child.modelRect.height) / 2;
      } else if (childAlign === 'flex-end') {
        targetY = innerY + finalInnerH - mb - child.modelRect.height;
      }

      const dx = cursorX + marginLeft(child) - child.modelRect.x;
      const dy = targetY - child.modelRect.y;
      shiftSubtree(child, dx, dy);
      cursorX += marginLeft(child) + child.modelRect.width + marginRight(child) + gap + extraGap;
    }
  }

  return node;
}

/**
 * Lays out a React Native scene tree at a viewport (Yoga semantics, Skia text metrics) under the
 * iOS status bar and renders it with Skia. `runReactNativeApp` renders each commit through this,
 * as do callers that render a later commit after an interaction.
 */
export async function renderReactNativeScene(
  sceneTree: SceneNode,
  options: { width: number; height: number; scale: number; backgroundColor?: string; includeStatusBar?: boolean }
): Promise<{ layoutTree: LayoutNode; render: SkiaRenderResult }> {
  const { width, height, scale } = options;
  const backgroundColor = options.backgroundColor ?? '#FFFFFF';
  // Detect dark root background for automatic iOS status bar contrast
  const rootBg =
    (typeof sceneTree.style?.backgroundColor === 'string' && sceneTree.style.backgroundColor) ||
    backgroundColor;
  const isDarkBg = (() => {
    const [r, g, b, a] = parseColorRGBA(rootBg);
    return a > 0 && (0.299 * r + 0.587 * g + 0.114 * b) * 255 < 110;
  })();

  // Layout using real Skia text metrics + RN Flexbox alignment
  const restoreMeasurer = await installSkiaTextMeasurer();
  let screenLayout: LayoutNode;
  try {
    const relayoutFn = (sceneTree as { __relayoutWithActiveMeasurer?: () => SceneNode | null })
      .__relayoutWithActiveMeasurer;
    const effectiveSceneTree = (typeof relayoutFn === 'function' ? relayoutFn() : null) ?? sceneTree;
    const viewport: Rect = { x: 0, y: 0, width: width, height: height };
    const layoutApp = () =>
      applyReactNativeFlexLayout(
        computeLayout(effectiveSceneTree as unknown as SceneNodeInput, viewport, { borderBox: true }),
        viewport
      );
    let laidOutApp = layoutApp();
    // As in RN, a SafeAreaView's insets follow from its frame, which follows from its insets: lay out
    // again until they agree (a view's frame settles within a few passes).
    for (let pass = 0; pass < MAX_SAFE_AREA_LAYOUT_PASSES && resolveSafeAreaViewInsets(effectiveSceneTree, laidOutApp, viewport); pass++) {
      laidOutApp = layoutApp();
    }

    const screenChildren: LayoutNode[] = [laidOutApp];
    if (options.includeStatusBar !== false) {
      const statusBarStyle = requestedStatusBarContentStyle() ?? (isDarkBg ? 'light' : 'dark');
      const layoutStatusBar = (boltCutoutColor: string | undefined) =>
        computeLayout(
          buildIOSStatusBar({ width: width, style: statusBarStyle, boltCutoutColor }),
          // buildIOSStatusBar draws the iPhone status bar, so its height is the iPhone preset's.
          { x: 0, y: 0, width: width, height: resolveDevicePreset('iphone-17-pro').statusBarHeight }
        );
      let statusBar = layoutStatusBar(isDarkBg ? rootBg : undefined);
      // The light-content bolt is cut out of the battery fill, so it shows the app drawn behind it.
      const bolt = statusBarStyle === 'light' ? findLayoutNodeByTestID(statusBar, 'ios-status-battery-bolt') : null;
      const behindBolt = bolt
        ? backdropColorAt(
            laidOutApp,
            bolt.modelRect.x + bolt.modelRect.width / 2,
            bolt.modelRect.y + bolt.modelRect.height / 2
          )
        : undefined;
      if (behindBolt) statusBar = layoutStatusBar(behindBolt);
      screenChildren.push(statusBar);
    }

    screenLayout = {
      type: 'View',
      testID: 'openpeach-rn-screen',
      style: { backgroundColor },
      modelRect: { ...viewport },
      presentationRect: { ...viewport },
      presentationTransform: {
        translateX: 0,
        translateY: 0,
        scale: 1,
        scaleX: 1,
        scaleY: 1,
        rotate: 0,
        anchorX: 0.5,
        anchorY: 0.5,
        opacity: 1,
      },
      children: screenChildren,
    };
  } finally {
    restoreMeasurer();
  }

  // Render via the Skia / CanvasKit WASM renderer
  const render = await renderSceneWithSkia(screenLayout, {
    width: width,
    height: height,
    scale,
    backgroundColor,
    imageCache: await loadRemoteImages(screenLayout),
  });

  return { layoutTree: screenLayout, render };
}

const OPENPEACH_REPO_ROOT = path.resolve(import.meta.dir, '../../..');

/**
 * Framework Pipeline runner (`ReactFabric` -> `nativeFabricUIManager` -> Yoga `ShadowTree` -> `OPCM`):
 *  1. Runs `discoverNativePackages()` (`autolinking.ts`) on the RN app's `node_modules`.
 *  2. Builds/loads the Phase 3b Fabric wasm reactor (`buildPhase3bFabricWasmModule` +
 *     `FabricBridge.loadWasmModule`).
 *  3. Mounts `AppExport` directly through `renderFabricRoot` (`ReactFabric` renderer ->
 *     `FabricBridge.nativeFabricUIManager` -> Yoga `ShadowTree` layout in `completeRoot` ->
 *     binary `OPCM` `SceneCommit` -> `SceneCommitApplier` -> `renderSceneWithSkia`).
 *  4. Makes ZERO imports or calls into legacy `packages/react-native/src/reconciler.ts`.
 */
async function runReactNativeAppViaFramework(
  AppExport: React.ComponentType,
  options: {
    entryPath: string;
    projectDir: string;
    extraNodeModulesDirs?: string[];
    frameworkBuildDir?: string;
    enableAutolinkBuild?: boolean;
    pipelineReason: string;
    width: number;
    height: number;
    scale: number;
    deviceScale: number;
    safeArea: SafeAreaInsets;
    backgroundColor?: string;
    includeStatusBar?: boolean;
    restoreHostTimers: () => void;
    hasVisibleContent: (node: SceneNode | null | undefined) => boolean;
  },
): Promise<{
  root: FabricRoot;
  sceneTree: SceneNode;
  layoutTree: LayoutNode;
  render: SkiaRenderResult;
  framework: FrameworkPipelineInfo;
}> {
  const { width, height, scale } = options;
  const backgroundColor = options.backgroundColor ?? '#FFFFFF';
  const viewport: Rect = { x: 0, y: 0, width, height };

  // 1. Discover autolinked native packages in the RN app's node_modules
  const autolinking = discoverNativePackages({
    projectDir: options.projectDir,
    extraNodeModulesDirs: options.extraNodeModulesDirs,
  });

  // Optional opt-in native package wasm autolink build with non-breaking fallback
  let autolinkBuild: AutolinkedNativeBuildResult | null = null;
  if (options.enableAutolinkBuild && autolinking.packages.length > 0) {
    try {
      autolinkBuild = autolinkAndBuildNativePackages(autolinking, {
        workspaceRoot: OPENPEACH_REPO_ROOT,
        continueOnError: true,
      });
    } catch {
      autolinkBuild = null;
    }
  }

  // 2. Build (or reuse cached) Phase 3b Fabric wasm reactor and instantiate it inside FabricBridge
  const buildDir =
    options.frameworkBuildDir ??
    path.join(OPENPEACH_REPO_ROOT, '.omo/build-cache/phase3b');
  const builtWasm = buildPhase3bFabricWasmModule({
    workspaceRoot: OPENPEACH_REPO_ROOT,
    buildDir,
  });

  const bridge = createFabricBridge({
    viewport: { width, height, scale },
    safeAreaInsets: options.safeArea,
  });
  const loadedWasm = await bridge.loadWasmModule(builtWasm.wasmBytes);

  // 3. Install Skia text measurer so Yoga ShadowTree layout in `completeRoot` uses real metrics,
  // then mount the app directly via ReactFabric (`renderFabricRoot`) — zero `reconciler.ts` calls.
  const restoreMeasurer = await installSkiaTextMeasurer();
  let root: FabricRoot;
  let sceneTree: SceneNode | null;
  let screenLayout: LayoutNode;
  let commitBytes: Uint8Array;
  let commitOpCount: number;
  try {
    root = renderFabricRoot(React.createElement(AppExport), {
      bridge,
      projectDir: options.projectDir,
      extraNodeModulesDirs: options.extraNodeModulesDirs,
      safeArea: options.safeArea,
      window: { width, height, scale: options.deviceScale },
    });

    sceneTree = root.getSceneTree();
    options.restoreHostTimers();
    let waitedForContent = false;
    for (
      let attempt = 0;
      attempt < 25 &&
      (!sceneTree ||
        typeof sceneTree !== 'object' ||
        typeof sceneTree.type !== 'string' ||
        !options.hasVisibleContent(sceneTree));
      attempt++
    ) {
      waitedForContent = true;
      options.restoreHostTimers();
      await Bun.sleep(10);
      options.restoreHostTimers();
      sceneTree = root.getSceneTree();
    }
    if (waitedForContent) {
      options.restoreHostTimers();
      await Bun.sleep(15);
      options.restoreHostTimers();
      sceneTree = root.getSceneTree();
    }
    if (!sceneTree || typeof sceneTree !== 'object' || typeof sceneTree.type !== 'string') {
      const errors = root
        .getErrors()
        .map((e) => (e.error instanceof Error ? e.error.message : String(e.error)))
        .join('; ');
      root.unmount();
      throw new Error(
        `runReactNativeAppViaFramework: App() from "${options.entryPath}" did not return a valid SceneNode${errors ? ` (React errors: ${errors})` : ''}`,
      );
    }

    const lastBytes = bridge.getLastCommitBytes();
    if (!lastBytes || lastBytes.byteLength === 0) {
      throw new Error('runReactNativeAppViaFramework: FabricBridge produced empty commit');
    }
    commitBytes = lastBytes;
    commitOpCount = decodeCommit(commitBytes).ops.length;

    const frameworkSceneInput = bridge.toSceneInput();
    if (!frameworkSceneInput) {
      throw new Error('runReactNativeAppViaFramework: SceneCommitApplier returned null scene');
    }

    const frameworkLaidOut = computeLayout(frameworkSceneInput, viewport, { borderBox: true });

    const rootBg =
      backdropColorAt(frameworkLaidOut, width / 2, 10) ||
      (typeof frameworkSceneInput.style?.backgroundColor === 'string' &&
        frameworkSceneInput.style.backgroundColor) ||
      backgroundColor;
    const isDarkBg = (() => {
      const [r, g, b, a] = parseColorRGBA(rootBg);
      return a > 0 && (0.299 * r + 0.587 * g + 0.114 * b) * 255 < 110;
    })();

    const screenChildren: LayoutNode[] = [frameworkLaidOut];
    if (options.includeStatusBar !== false) {
      const statusBarStyle = requestedStatusBarContentStyle() ?? (isDarkBg ? 'light' : 'dark');
      const layoutStatusBar = (boltCutoutColor: string | undefined) =>
        computeLayout(
          buildIOSStatusBar({ width, style: statusBarStyle, boltCutoutColor }),
          { x: 0, y: 0, width, height: resolveDevicePreset('iphone-17-pro').statusBarHeight },
        );
      let statusBar = layoutStatusBar(isDarkBg ? rootBg : undefined);
      const bolt =
        statusBarStyle === 'light'
          ? findLayoutNodeByTestID(statusBar, 'ios-status-battery-bolt')
          : null;
      const behindBolt = bolt
        ? backdropColorAt(
            frameworkLaidOut,
            bolt.modelRect.x + bolt.modelRect.width / 2,
            bolt.modelRect.y + bolt.modelRect.height / 2,
          )
        : undefined;
      if (behindBolt) statusBar = layoutStatusBar(behindBolt);
      screenChildren.push(statusBar);
    }

    screenLayout = {
      type: 'View',
      testID: 'openpeach-rn-framework-screen',
      style: { backgroundColor },
      modelRect: { ...viewport },
      presentationRect: { ...viewport },
      presentationTransform: {
        translateX: 0,
        translateY: 0,
        scale: 1,
        scaleX: 1,
        scaleY: 1,
        rotate: 0,
        anchorX: 0.5,
        anchorY: 0.5,
        opacity: 1,
      },
      children: screenChildren,
    };
  } finally {
    restoreMeasurer();
  }

  const render = await renderSceneWithSkia(screenLayout, {
    width,
    height,
    scale,
    backgroundColor,
    imageCache: await loadRemoteImages(screenLayout),
  });

  const stats = bridge.getStats();
  return {
    root,
    sceneTree,
    layoutTree: screenLayout,
    render,
    framework: {
      pipeline: 'framework',
      reason: options.pipelineReason,
      autolinking,
      autolinkBuild,
      wasmPath: builtWasm.wasmPath,
      wasmBytesSize: builtWasm.wasmBytes.byteLength,
      wasmInitResult: loadedWasm.initResult,
      commitBytes,
      commitOpCount,
      layerCount: stats.layerCount,
      mountedTags: stats.mountedTags,
      rendererMode: root.rendererMode,
      resolvedUpstreamReactFabricPath: root.resolvedUpstreamPath,
      bridge,
    },
  };
}

/**
 * Bundles, executes, lays out, and renders an unmodified external React Native /
 * Expo application using OpenPeach's real Skia renderer and source-compiled
 * native module bridge.
 */
export async function runReactNativeApp(
  options: RunReactNativeAppOptions = {}
): Promise<RunReactNativeAppResult> {
  const defaultEntry = path.resolve(
    import.meta.dir,
    '../../../external-apps/expo-examples/blank/App.js'
  );
  let resolvedProject: ResolvedReactNativeProject | null = null;
  if (options.projectDir) {
    resolvedProject = resolveReactNativeProject(path.resolve(options.projectDir), {
      platform: 'ios',
      includeDataUris: true,
    });
  } else if (options.entryPath) {
    let probeDir = path.dirname(path.resolve(options.entryPath));
    for (let i = 0; i < 4; i++) {
      if (fs.existsSync(path.join(probeDir, 'package.json'))) {
        try {
          resolvedProject = resolveReactNativeProject(probeDir, {
            platform: 'ios',
            includeDataUris: true,
          });
        } catch {
          resolvedProject = null;
        }
        break;
      }
      const parent = path.dirname(probeDir);
      if (parent === probeDir) break;
      probeDir = parent;
    }
  }
  const routerManifest =
    resolvedProject?.projectKind === 'expo-router' ? resolvedProject.routerManifest : undefined;
  const entryPath = routerManifest
    ? writeExpoRouterAppEntry(routerManifest, expoRouterInitialUrl(routerManifest, options.entryPath))
    : path.resolve(options.entryPath ?? resolvedProject?.entryPath ?? defaultEntry);

  // 1. Compile and load real C native module from source via clang/gcc + bun:ffi,
  //    falling back to an in-process JS device module on hosts without a C compiler (e.g. stock Windows).
  let nativeModule: LoadedNativeModule<OpenPeachDeviceNativeModule>;
  try {
    nativeModule = compileAndLoadDeviceModule({
      sourcePath: options.nativeModuleSourcePath,
      forceRebuild: options.forceRebuildNativeModule,
    });
  } catch (err) {
    if (options.nativeModuleSourcePath || options.forceRebuildNativeModule) {
      throw err;
    }
    const callbacks: Array<{ handleId: number; name: string; invocations: number; lastArg: number }> = [];
    const fallbackImpl: OpenPeachDeviceNativeModule = {
      getDeviceInfo: () => ({
        moduleName: 'OpenPeachDeviceModule',
        model: 'iPhone 17',
        osName: 'iOS',
        osVersion: '27.2',
        abiVersion: 1,
      }),
      getScreenMetrics: () => ({
        width: 402,
        height: 874,
        scale: 3,
        pixelWidth: 1206,
        pixelHeight: 2622,
      }),
      registerCallbackHandle: (name: string) => {
        if (!name) return -1;
        const existing = callbacks.find((c) => c.name === name);
        if (existing) return existing.handleId;
        const handleId = callbacks.length + 1;
        callbacks.push({ handleId, name, invocations: 0, lastArg: 0 });
        return handleId;
      },
      invokeCallbackHandle: (handleId: number, arg = 0) => {
        const entry = callbacks[handleId - 1];
        if (!entry) return -1;
        entry.invocations += 1;
        entry.lastArg = arg;
        return entry.invocations;
      },
      getCallbackInvocations: (handleId: number) => callbacks[handleId - 1]?.invocations ?? -1,
      getCallbackLastArg: (handleId: number) => callbacks[handleId - 1]?.lastArg ?? -1,
      getCallbackCount: () => callbacks.length,
      resetCallbacks: () => {
        callbacks.length = 0;
      },
      getAbiVersion: () => 1,
    };
    const record = registerNativeModule('OpenPeachDeviceModule', fallbackImpl, {
      architecture: 'turbomodule',
      version: '1.0.0',
    });
    nativeModule = {
      compiled: {
        sourcePath: '',
        dylibPath: '',
        language: 'c',
        compiler: 'js-fallback',
        compileArgs: [],
        rebuilt: false,
        compileDurationMs: 0,
        dylibSizeBytes: 0,
      },
      record,
      module: fallbackImpl,
      symbolsLoaded: [],
      close: () => {},
    };
  }
  const screenMetrics = nativeModule.module.getScreenMetrics();

  const logicalWidth = options.width ?? screenMetrics.width;
  const logicalHeight = options.height ?? screenMetrics.height;
  const scale = options.scale ?? screenMetrics.scale;
  const backgroundColor = options.backgroundColor ?? '#FFFFFF';

  // 2. Bundle unmodified external RN/Expo app with Metro-compatible Bun bundler
  const bundle = await bundleReactNativeApp({
    entryPath,
    strictModules: options.strictModules,
    plugins: resolvedProject
      ? [
          createProjectResolverPlugin(resolvedProject, {
            extraNodeModulesDirs: options.extraNodeModulesDirs,
          }),
        ]
      : undefined,
  });

  // 2b. Ensure `globalThis.__NitroModulesProxy` and `requestAnimationFrame` are installed before executing the RN app bundle
  if (typeof (globalThis as Record<string, unknown>).requestAnimationFrame !== 'function') {
    const rafTimers = new Map<number, ReturnType<typeof setTimeout>>();
    let nextRafId = 1;
    (globalThis as Record<string, unknown>).requestAnimationFrame = (cb: (ts: number) => void) => {
      const id = nextRafId++;
      const handle = setTimeout(() => {
        rafTimers.delete(id);
        cb(performance.now());
      }, 16);
      if (typeof handle.unref === 'function') handle.unref();
      rafTimers.set(id, handle);
      return id;
    };
    (globalThis as Record<string, unknown>).cancelAnimationFrame = (id: number) => {
      const handle = rafTimers.get(id);
      if (handle) {
        clearTimeout(handle);
        rafTimers.delete(id);
      }
    };
  }
  const existingNitro = (globalThis as Record<string, unknown>).__NitroModulesProxy as
    | GlobalNitroRuntime
    | undefined;
  const nitroRuntime: GlobalNitroRuntime =
    existingNitro &&
    typeof existingNitro === 'object' &&
    typeof existingNitro.createHybridObject === 'function'
      ? existingNitro
      : installGlobalNitroProxy();

  // 3. Mount bundled default export App (functional or class) or registerRootComponent via real React + react-reconciler.
  // The bundle shares the host bridge singletons, so expo-device / expo-constants must describe this device first.
  const device = resolveDevicePreset(options.device);
  applyDeviceToExpoBridges(device);
  // Register a clean `RNDeviceInfo` native module backed by the active device preset so
  // `react-native-device-info` works seamlessly without requiring CocoaPods native linking.
  if (!NativeModules.RNDeviceInfo) {
    const deviceInfoBase: Record<string, unknown> = {
      appName: 'OpenPeachApp',
      appVersion: '1.0.0',
      brand: 'Apple',
      buildNumber: '1',
      bundleId: 'com.openpeach.app',
      deviceId: device.modelName ?? 'iPhone17,1',
      deviceType: 'Handset',
      isTablet: false,
      model: device.modelName ?? 'iPhone 17 Pro',
      systemName: 'iOS',
      systemVersion: device.osVersion ?? '18.0',
      getUniqueId: async () => 'openpeach-device-0001',
      getUniqueIdSync: () => 'openpeach-device-0001',
      getDeviceId: () => device.modelName ?? 'iPhone17,1',
      getSystemName: () => 'iOS',
      getSystemVersion: () => device.osVersion ?? '18.0',
      getModel: () => device.modelName ?? 'iPhone 17 Pro',
      getBrand: () => 'Apple',
      getBundleId: () => 'com.openpeach.app',
      getVersion: () => '1.0.0',
      getBuildNumber: () => '1',
      getApplicationName: () => 'OpenPeachApp',
      getDeviceName: async () => device.modelName ?? 'iPhone 17 Pro',
      getDeviceNameSync: () => device.modelName ?? 'iPhone 17 Pro',
      getDeviceType: () => 'Handset',
      isEmulator: async () => true,
      isEmulatorSync: () => true,
      isTabletSync: () => false,
      hasNotch: () => true,
      hasDynamicIsland: () => true,
      addListener: () => {},
      removeListeners: () => {},
    };
    const rnDeviceInfoProxy = new Proxy(deviceInfoBase, {
      get(target, prop) {
        if (typeof prop === 'string' && prop in target) return target[prop];
        if (typeof prop === 'symbol' || prop === 'then') return undefined;
        return typeof prop === 'string' && prop.endsWith('Sync')
          ? () => ''
          : async () => '';
      },
    });
    registerNativeModule('RNDeviceInfo', rnDeviceInfoProxy);
  }
  // Ensure standard RN global `ErrorUtils` exists and preserve host timers/Promise so
  // `react-native/Libraries/Core/InitializeCore` (`setUpTimers` / `setUpErrorHandling`) cannot
  // clobber Bun's event loop or deadlock CanvasKit WASM initialization.
  const g = globalThis as Record<string, unknown>;
  if (!g.ErrorUtils) {
    let globalErrorHandler: ((err: unknown, isFatal?: boolean) => void) = () => {};
    g.ErrorUtils = {
      setGlobalHandler(fn: (err: unknown, isFatal?: boolean) => void) {
        if (typeof fn === 'function') globalErrorHandler = fn;
      },
      getGlobalHandler() {
        return globalErrorHandler;
      },
      reportError(err: unknown) {
        globalErrorHandler(err, false);
      },
      reportFatalError(err: unknown) {
        globalErrorHandler(err, true);
      },
    };
  }
  const hostGlobals = {
    Promise: globalThis.Promise,
    performance: globalThis.performance,
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
    setInterval: globalThis.setInterval,
    clearInterval: globalThis.clearInterval,
    setImmediate: globalThis.setImmediate,
    clearImmediate: globalThis.clearImmediate,
    queueMicrotask: globalThis.queueMicrotask,
  };
  const restoreHostTimers = () => {
    if (globalThis.Promise !== hostGlobals.Promise) globalThis.Promise = hostGlobals.Promise;
    if (globalThis.performance !== hostGlobals.performance) globalThis.performance = hostGlobals.performance;
    if (globalThis.setTimeout !== hostGlobals.setTimeout) globalThis.setTimeout = hostGlobals.setTimeout;
    if (globalThis.clearTimeout !== hostGlobals.clearTimeout) globalThis.clearTimeout = hostGlobals.clearTimeout;
    if (globalThis.setInterval !== hostGlobals.setInterval) globalThis.setInterval = hostGlobals.setInterval;
    if (globalThis.clearInterval !== hostGlobals.clearInterval) globalThis.clearInterval = hostGlobals.clearInterval;
    if (globalThis.setImmediate !== hostGlobals.setImmediate) globalThis.setImmediate = hostGlobals.setImmediate;
    if (globalThis.clearImmediate !== hostGlobals.clearImmediate) globalThis.clearImmediate = hostGlobals.clearImmediate;
    if (globalThis.queueMicrotask !== hostGlobals.queueMicrotask) globalThis.queueMicrotask = hostGlobals.queueMicrotask;
  };

  g.__openpeachRegisteredRoot = undefined;
  const mod = await bundle.loadModule<{
    default?: React.ComponentType;
    App?: React.ComponentType;
  }>();
  restoreHostTimers();
  const AppExport =
    (typeof mod.default === 'function' ? mod.default : undefined) ??
    (typeof mod.App === 'function' ? mod.App : undefined) ??
    (typeof (globalThis as Record<string, unknown>).__openpeachRegisteredRoot === 'function'
      ? ((globalThis as Record<string, unknown>).__openpeachRegisteredRoot as React.ComponentType)
      : undefined);
  if (typeof AppExport !== 'function') {
    throw new Error(
      `runReactNativeApp: bundled module "${entryPath}" does not have a default component export`
    );
  }
  const hasVisibleContent = (node: SceneNode | null | undefined): boolean => {
    if (!node || typeof node !== 'object' || typeof node.type !== 'string') return false;
    if (node.style?.display === 'none') return false;
    if (typeof node.text === 'string' && node.text.length > 0) return true;
    if (typeof node.imagePath === 'string' && node.imagePath.length > 0) return true;
    if (typeof (node as { vectorDrawList?: unknown }).vectorDrawList === 'object' && (node as { vectorDrawList?: unknown }).vectorDrawList != null) return true;
    if (typeof node.style?.backgroundColor === 'string' && node.style.backgroundColor !== 'transparent') return true;
    if (typeof node.style?.borderWidth === 'number' && node.style.borderWidth > 0) return true;
    if (Array.isArray(node.children)) {
      for (const child of node.children) {
        if (hasVisibleContent(child)) return true;
      }
    }
    return false;
  };

  const resolvedPipeline = resolveReactNativePipeline({
    explicitPipeline: options.pipeline,
  });

  const fwResult = await runReactNativeAppViaFramework(AppExport, {
    entryPath,
    projectDir: resolvedProject?.projectDir ?? path.dirname(entryPath),
    extraNodeModulesDirs: options.extraNodeModulesDirs,
    frameworkBuildDir: options.frameworkBuildDir,
    enableAutolinkBuild: options.enableAutolinkBuild,
    pipelineReason: resolvedPipeline.reason,
    width: logicalWidth,
    height: logicalHeight,
    scale,
    deviceScale: device.scale,
    safeArea: options.safeArea ?? device.safeArea,
    backgroundColor,
    includeStatusBar: options.includeStatusBar,
    restoreHostTimers,
    hasVisibleContent,
  });
  const root: FabricRoot = fwResult.root;
  const sceneTree: SceneNode = fwResult.sceneTree;
  const screenLayout: LayoutNode = fwResult.layoutTree;
  const render: SkiaRenderResult = fwResult.render;
  const frameworkInfo: FrameworkPipelineInfo | undefined = fwResult.framework;

  if (options.outputPngPath) {
    const outPath = path.resolve(options.outputPngPath);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    await Bun.write(outPath, render.png);
  }

  // 6. Optional M2 Oracle grading against real iOS Simulator screenshot
  let gradeReport: OracleGradeReport | undefined;
  if (options.simulatorBaselinePngPath) {
    if (!options.diffHeatmapOutPath) {
      throw new Error(
        'runReactNativeApp: diffHeatmapOutPath is required when simulatorBaselinePngPath is set'
      );
    }
    gradeReport = await gradeAgainstSimulator({
      screenName: path.basename(path.dirname(entryPath)) || 'rn-app',
      expectedPngPath: path.resolve(options.simulatorBaselinePngPath),
      actualRgba: render.rgba,
      actualPngPath: options.outputPngPath ? path.resolve(options.outputPngPath) : undefined,
      width: render.width,
      height: render.height,
      diffHeatmapOutPath: path.resolve(options.diffHeatmapOutPath),
      reportOutPath: options.reportOutPath ? path.resolve(options.reportOutPath) : undefined,
      threshold: options.threshold ?? 0,
      maxDiffPercent: options.maxDiffPercent ?? 1.0,
    });
  }

  const runtimeDiagnostics = Array.isArray(
    (globalThis as Record<string, unknown>).__openpeachCommunityDiagnostics,
  )
    ? ((globalThis as Record<string, unknown>).__openpeachCommunityDiagnostics as Array<{
        module?: string;
      }>)
    : [];
  const unshimmedModules = Array.from(
    new Set([
      ...bundle.unshimmedModules,
      ...runtimeDiagnostics
        .map((d) => d?.module)
        .filter((m): m is string => typeof m === 'string' && m.length > 0),
    ]),
  ).sort();

  return {
    bundle,
    nativeModule,
    root,
    sceneTree,
    layoutTree: screenLayout,
    render,
    unshimmedModules,
    nitroRuntime,
    outputPngPath: options.outputPngPath ? path.resolve(options.outputPngPath) : undefined,
    gradeReport,
    framework: frameworkInfo,
  };
}
