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
      node.children.reduce((sum, c) => sum + c.modelRect.height, 0) + totalGap;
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
      let targetX = innerX;
      if (align === 'center') {
        targetX = innerX + (innerW - child.modelRect.width) / 2;
      } else if (align === 'flex-end') {
        targetX = innerX + (innerW - child.modelRect.width);
      }

      const dx = targetX - child.modelRect.x;
      const dy = cursorY - child.modelRect.y;
      shiftSubtree(child, dx, dy);
      cursorY += child.modelRect.height + gap + extraGap;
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
 * Builds an iOS 27.2 iPhone 17 status bar (`9:41`, 4-bar cellular, 3-bar Wi-Fi,
 * 100% battery) as pure OpenPeach Scene IR nodes rendered natively by Skia.
 */
function buildIosStatusBarLayout(width: number): LayoutNode {
  const statusNodes: LayoutNode[] = [];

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

  // Left: "9:41" in SF Pro Semibold 17pt
  statusNodes.push(
    makeBox(
      'ios-status-time',
      38,
      21,
      54,
      22,
      {
        fontFamily: 'SF Pro Text',
        fontSize: 17,
        fontWeight: '600',
        color: '#000000',
        textAlign: 'center',
      },
      { type: 'Text', text: '9:41' }
    )
  );

  // Right: Cellular 4 bars (x ~ 291..310, y ~ 26..38)
  const cellBaseX = width - 112;
  const cellBottomY = 38;
  const barHeights = [4.5, 6.5, 9, 11.5];
  barHeights.forEach((bh, idx) => {
    statusNodes.push(
      makeBox(`ios-status-cell-${idx}`, cellBaseX + idx * 4.7, cellBottomY - bh, 3.1, bh, {
        backgroundColor: '#000000',
        borderRadius: 1.2,
      })
    );
  });

  // Right: Wi-Fi icon (SVG path, 16x12 at x ~ width - 86, y ~ 26.5)
  statusNodes.push(
    makeBox(
      'ios-status-wifi',
      width - 86,
      26.5,
      16,
      12,
      { color: '#000000' },
      {
        type: 'View',
        svgPath:
          'M 8 9.2 C 8.85 9.2 9.5 9.85 9.5 10.7 C 9.5 11.55 8.85 12.2 8 12.2 C 7.15 12.2 6.5 11.55 6.5 10.7 C 6.5 9.85 7.15 9.2 8 9.2 Z ' +
          'M 4.4 7.3 C 6.4 5.5 9.6 5.5 11.6 7.3 L 10.3 8.6 C 9.0 7.4 7.0 7.4 5.7 8.6 Z ' +
          'M 1.6 4.5 C 5.1 1.4 10.9 1.4 14.4 4.5 L 13.1 5.8 C 10.3 3.3 5.7 3.3 2.9 5.8 Z',
      }
    )
  );

  // Right: Battery 100% (outer rounded border + inner full fill + cap)
  const batX = width - 63;
  const batY = 26;
  statusNodes.push(
    makeBox('ios-status-battery-outline', batX, batY, 25, 12.5, {
      borderColor: 'rgba(0, 0, 0, 0.35)',
      borderWidth: 1,
      borderRadius: 3.8,
      backgroundColor: 'transparent',
    })
  );
  statusNodes.push(
    makeBox('ios-status-battery-fill', batX + 2, batY + 2, 21, 8.5, {
      backgroundColor: '#000000',
      borderRadius: 2,
    })
  );
  statusNodes.push(
    makeBox('ios-status-battery-cap', batX + 26, batY + 4.2, 1.6, 4.1, {
      backgroundColor: 'rgba(0, 0, 0, 0.4)',
      borderRadius: 0.8,
    })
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
  const sceneTree = mod.default();
  if (!sceneTree || typeof sceneTree !== 'object' || typeof sceneTree.type !== 'string') {
    throw new Error(
      `runReactNativeApp: App() from "${entryPath}" did not return a valid SceneNode`
    );
  }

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
      screenChildren.push(buildIosStatusBarLayout(logicalWidth));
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
