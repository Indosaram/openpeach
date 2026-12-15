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
import path from 'node:path';
import {
  computeLayout,
  type LayoutNode,
  type Rect,
  type SceneNodeInput,
} from '../../core/src/scene.ts';
import { buildIOSStatusBar } from '../../core/src/ios-chrome.ts';
import {
  installSkiaTextMeasurer,
  renderSceneWithSkia,
  type SkiaRenderResult,
} from '../../core/src/skia-renderer.ts';
import {
  gradeAgainstSimulator,
  type OracleGradeReport,
} from '../../qa/src/simctl-oracle.ts';
import { bundleReactNativeApp, type BundledReactNativeApp } from './bundler.ts';
import {
  compileAndLoadDeviceModule,
  type LoadedNativeModule,
  type OpenPeachDeviceNativeModule,
} from './native-module-compiler.ts';
import type { SceneNode } from './index.ts';

export interface RunReactNativeAppOptions {
  /** Path to the unmodified external RN/Expo entry file. Defaults to `external-apps/expo-examples/blank/App.js`. */
  entryPath?: string;
  /** Optional path to native C/Swift module source. Defaults to `OpenPeachRNDeviceModule.c`. */
  nativeModuleSourcePath?: string;
  /** Force recompiling the native module `.dylib` from source. */
  forceRebuildNativeModule?: boolean;
  /** Logical viewport width in points (defaults to native module screen width: 402). */
  width?: number;
  /** Logical viewport height in points (defaults to native module screen height: 874). */
  height?: number;
  /** Pixel scale factor (defaults to native module screen scale: 3). */
  scale?: number;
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
}

export interface RunReactNativeAppResult {
  bundle: BundledReactNativeApp;
  nativeModule: LoadedNativeModule<OpenPeachDeviceNativeModule>;
  sceneTree: SceneNode;
  layoutTree: LayoutNode;
  render: SkiaRenderResult;
  outputPngPath?: string;
  gradeReport?: OracleGradeReport;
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

/**
 * Refines `@openpeach/core`'s `computeLayout` output to apply React Native Flexbox
 * semantics (`flex: 1` filling parent height, `justifyContent`, and `alignItems`
 * using each child's true measured dimensions).
 */
export function applyReactNativeFlexLayout(
  node: LayoutNode,
  containerRect?: Rect
): LayoutNode {
  const style = node.style ?? {};
  const padTop = style.paddingTop ?? style.paddingVertical ?? style.padding ?? 0;
  const padBottom = style.paddingBottom ?? style.paddingVertical ?? style.padding ?? 0;
  const padLeft = style.paddingLeft ?? style.paddingHorizontal ?? style.padding ?? 0;
  const padRight = style.paddingRight ?? style.paddingHorizontal ?? style.padding ?? 0;

  if (containerRect && (style.flex ?? 0) > 0) {
    if (style.width == null) {
      node.modelRect.width = containerRect.width;
    }
    if (style.height == null) {
      node.modelRect.height = containerRect.height;
    }
    node.presentationRect = { ...node.modelRect };
  }

  const innerX = node.modelRect.x + padLeft;
  const innerY = node.modelRect.y + padTop;
  const innerW = Math.max(0, node.modelRect.width - padLeft - padRight);
  const innerH = Math.max(0, node.modelRect.height - padTop - padBottom);
  const innerRect: Rect = { x: innerX, y: innerY, width: innerW, height: innerH };

  for (const child of node.children) {
    applyReactNativeFlexLayout(child, innerRect);
  }

  if (node.children.length === 0) {
    return node;
  }

  const direction = style.flexDirection ?? 'column';
  const gap = style.gap ?? 0;
  const totalGap = gap * Math.max(0, node.children.length - 1);
  const justify = style.justifyContent ?? 'flex-start';
  const align = style.alignItems ?? 'stretch';

  if (direction === 'column') {
    const contentH =
      node.children.reduce((sum, c) => {
        const cs = c.style ?? {};
        const mt = cs.marginTop ?? cs.marginVertical ?? cs.margin ?? 0;
        const mb = cs.marginBottom ?? cs.marginVertical ?? cs.margin ?? 0;
        return sum + mt + c.modelRect.height + mb;
      }, 0) + totalGap;
    const freeH = Math.max(0, innerH - contentH);

    let startY = innerY;
    let extraGap = 0;
    if (justify === 'center') {
      startY = innerY + freeH / 2;
    } else if (justify === 'flex-end') {
      startY = innerY + freeH;
    } else if (justify === 'space-between' && node.children.length > 1) {
      extraGap = freeH / (node.children.length - 1);
    } else if (justify === 'space-around') {
      extraGap = freeH / node.children.length;
      startY = innerY + extraGap / 2;
    }

    let cursorY = startY - (node.scrollOffset ?? 0);
    for (const child of node.children) {
      const cs = child.style ?? {};
      const mt = cs.marginTop ?? cs.marginVertical ?? cs.margin ?? 0;
      const mb = cs.marginBottom ?? cs.marginVertical ?? cs.margin ?? 0;
      const ml = cs.marginLeft ?? cs.marginHorizontal ?? cs.margin ?? 0;
      const mr = cs.marginRight ?? cs.marginHorizontal ?? cs.margin ?? 0;

      let targetX = innerX + ml;
      if (align === 'center') {
        targetX = innerX + (innerW - child.modelRect.width) / 2;
      } else if (align === 'flex-end') {
        targetX = innerX + (innerW - child.modelRect.width) - mr;
      }

      const dx = targetX - child.modelRect.x;
      const dy = cursorY + mt - child.modelRect.y;
      shiftSubtree(child, dx, dy);
      cursorY += mt + child.modelRect.height + mb + gap + extraGap;
    }
  } else if (style.flexWrap === 'wrap') {
    let cursorX = innerX;
    let cursorY = innerY;
    let rowMaxH = 0;
    for (const child of node.children) {
      const cs = child.style ?? {};
      const mt = cs.marginTop ?? cs.marginVertical ?? cs.margin ?? 0;
      const mb = cs.marginBottom ?? cs.marginVertical ?? cs.margin ?? 0;
      const ml = cs.marginLeft ?? cs.marginHorizontal ?? cs.margin ?? 0;
      const mr = cs.marginRight ?? cs.marginHorizontal ?? cs.margin ?? 0;
      const itemW = ml + child.modelRect.width + mr;
      const itemH = mt + child.modelRect.height + mb;

      if (cursorX > innerX && cursorX + itemW > innerX + innerW + 0.5) {
        cursorX = innerX;
        cursorY += rowMaxH + gap;
        rowMaxH = 0;
      }

      const dx = cursorX + ml - child.modelRect.x;
      const dy = cursorY + mt - child.modelRect.y;
      shiftSubtree(child, dx, dy);
      cursorX += itemW + gap;
      rowMaxH = Math.max(rowMaxH, itemH);
    }
    const wrappedH = Math.max(0, cursorY + rowMaxH - innerY) + padTop + padBottom;
    if (style.height == null && wrappedH > node.modelRect.height) {
      node.modelRect.height = Math.round(wrappedH * 100) / 100;
      node.presentationRect = { ...node.modelRect };
    }
  } else {
    const contentW =
      node.children.reduce((sum, c) => sum + c.modelRect.width, 0) + totalGap;
    const freeW = Math.max(0, innerW - contentW);

    let startX = innerX;
    let extraGap = 0;
    if (justify === 'center') {
      startX = innerX + freeW / 2;
    } else if (justify === 'flex-end') {
      startX = innerX + freeW;
    } else if (justify === 'space-between' && node.children.length > 1) {
      extraGap = freeW / (node.children.length - 1);
    } else if (justify === 'space-around') {
      extraGap = freeW / node.children.length;
      startX = innerX + extraGap / 2;
    }

    let cursorX = startX;
    for (const child of node.children) {
      let targetY = innerY;
      if (align === 'center') {
        targetY = innerY + (innerH - child.modelRect.height) / 2;
      } else if (align === 'flex-end') {
        targetY = innerY + (innerH - child.modelRect.height);
      }

      const dx = cursorX - child.modelRect.x;
      const dy = targetY - child.modelRect.y;
      shiftSubtree(child, dx, dy);
      cursorX += child.modelRect.width + gap + extraGap;
    }
  }

  return node;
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
  const entryPath = path.resolve(options.entryPath ?? defaultEntry);

  // 1. Compile and load real C native module from source via clang + bun:ffi
  const nativeModule = compileAndLoadDeviceModule({
    sourcePath: options.nativeModuleSourcePath,
    forceRebuild: options.forceRebuildNativeModule,
  });
  const screenMetrics = nativeModule.module.getScreenMetrics();

  const logicalWidth = options.width ?? screenMetrics.width;
  const logicalHeight = options.height ?? screenMetrics.height;
  const scale = options.scale ?? screenMetrics.scale;
  const backgroundColor = options.backgroundColor ?? '#FFFFFF';

  // 2. Bundle unmodified external RN/Expo app with Metro-compatible Bun bundler
  const bundle = await bundleReactNativeApp({ entryPath });

  // 3. Execute bundled default export App() to obtain the real OpenPeach SceneTree
  const mod = await bundle.loadModule<{ default?: () => SceneNode }>();
  if (typeof mod.default !== 'function') {
    throw new Error(
      `runReactNativeApp: bundled module "${entryPath}" does not have a default component export`
    );
  }
  const AppExport = mod.default as any;
  const rawScene: SceneNode | SceneNode[] =
    AppExport.prototype && typeof AppExport.prototype.render === 'function'
      ? new AppExport({}).render()
      : AppExport({});
  const sceneTree: SceneNode = Array.isArray(rawScene)
    ? rawScene.length === 1
      ? rawScene[0]!
      : { type: 'View', style: { flex: 1 }, children: rawScene }
    : rawScene;
  if (!sceneTree || typeof sceneTree !== 'object' || typeof sceneTree.type !== 'string') {
    throw new Error(
      `runReactNativeApp: App() from "${entryPath}" did not return a valid SceneNode`
    );
  }

  // Detect dark root background for automatic iOS status bar contrast
  const rootBg =
    (typeof sceneTree.style?.backgroundColor === 'string' && sceneTree.style.backgroundColor) ||
    backgroundColor;
  const isDarkBg = (() => {
    const hex = rootBg.trim().replace(/^#/, '');
    if (hex.length === 6) {
      const r = parseInt(hex.slice(0, 2), 16);
      const g = parseInt(hex.slice(2, 4), 16);
      const b = parseInt(hex.slice(4, 6), 16);
      return 0.299 * r + 0.587 * g + 0.114 * b < 110;
    }
    return false;
  })();

  // 4. Layout using real Skia text metrics + RN Flexbox alignment
  const restoreMeasurer = await installSkiaTextMeasurer();
  let screenLayout: LayoutNode;
  try {
    const viewport: Rect = { x: 0, y: 0, width: logicalWidth, height: logicalHeight };
    const laidOutApp = applyReactNativeFlexLayout(
      computeLayout(sceneTree as unknown as SceneNodeInput, viewport),
      viewport
    );

    const screenChildren: LayoutNode[] = [laidOutApp];
    if (options.includeStatusBar !== false) {
      screenChildren.push(
        computeLayout(
          buildIOSStatusBar({
            width: logicalWidth,
            style: isDarkBg ? 'light' : 'dark',
            boltCutoutColor: isDarkBg ? rootBg : undefined,
          }),
          { x: 0, y: 0, width: logicalWidth, height: 54 }
        )
      );
    }

    screenLayout = {
      type: 'View',
      testID: 'openpeach-rn-screen',
      style: { backgroundColor },
      modelRect: { ...viewport },
      presentationRect: { ...viewport },
      presentationTransform: { translateX: 0, translateY: 0, scale: 1, opacity: 1 },
      children: screenChildren,
    };
  } finally {
    restoreMeasurer();
  }

  // 5. Render genuinely via M1 Skia / CanvasKit WASM renderer
  const render = await renderSceneWithSkia(screenLayout, {
    width: logicalWidth,
    height: logicalHeight,
    scale,
    backgroundColor,
  });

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

  return {
    bundle,
    nativeModule,
    sceneTree,
    layoutTree: screenLayout,
    render,
    outputPngPath: options.outputPngPath ? path.resolve(options.outputPngPath) : undefined,
    gradeReport,
  };
}
