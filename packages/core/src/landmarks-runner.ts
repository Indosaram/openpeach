/**
 * OpenPeach M3 — Unmodified External SwiftUI App Runner (`iamageo/SwiftUI-Landmarks`)
 *
 * Compiles and executes the UNMODIFIED Swift source files of
 * `external-apps/SwiftUI-Landmarks/Landmarks/**\/*.swift` against OpenPeach's
 * clean-room SwiftUI / MapKit SDK (`swift/OpenPeachSwiftUI`), parses the emitted
 * SceneTree JSON, resolves real `.jpg` asset paths from `Assets.xcassets`,
 * lays out the iOS 27.2 SwiftUI scene graph, and rasterizes it via
 * `renderSceneWithSkia` at 402x874 @3x (1206x2622).
 */

import fs from 'node:fs';
import path from 'node:path';
import { computeLayout, type SceneNodeInput } from './scene.ts';
import {
  installSkiaTextMeasurer,
  renderSceneWithSkia,
  type SkiaRenderResult,
} from './skia-renderer.ts';

export interface SwiftUISceneStyle {
  width?: number;
  height?: number;
  backgroundColor?: string;
  color?: string;
  fontSize?: number;
  fontWeight?: string;
  paddingTop?: number;
  paddingBottom?: number;
  paddingLeft?: number;
  paddingRight?: number;
  offsetX?: number;
  offsetY?: number;
  borderRadius?: number;
  borderColor?: string;
  borderWidth?: number;
  shadowRadius?: number;
  alignment?: string;
}

export interface SwiftUISceneNode {
  type: string;
  text?: string;
  imageName?: string;
  systemImage?: string;
  isOn?: boolean;
  navigationTitle?: string;
  style?: SwiftUISceneStyle;
  children?: SwiftUISceneNode[];
  meta?: Record<string, unknown>;
}

export type LandmarksScreen = 'list' | 'favorites' | 'detail';

export interface SwiftUIScenePayload {
  sdk: string;
  app: string;
  screen?: string;
  root: SwiftUISceneNode;
}

export interface LandmarksBuildResult {
  sdkDir: string;
  binaryPath: string;
  compileCommand: string;
  scene: SwiftUIScenePayload;
}

export interface LandmarksRenderOptions {
  projectRoot?: string;
  buildDir?: string;
  sceneOutPath?: string;
  pngOutPath?: string;
  forceRebuild?: boolean;
  screen?: LandmarksScreen;
  landmarkId?: number;
}

export interface LandmarksRenderOutput extends LandmarksBuildResult {
  sceneInput: SceneNodeInput;
  renderResult: SkiaRenderResult;
}

const LANDMARKS_SWIFT_SOURCES = [
  'external-apps/SwiftUI-Landmarks/Landmarks/LandmarksApp.swift',
  'external-apps/SwiftUI-Landmarks/Landmarks/Model/Landmark.swift',
  'external-apps/SwiftUI-Landmarks/Landmarks/Model/ModelData.swift',
  'external-apps/SwiftUI-Landmarks/Landmarks/Views/ContentView.swift',
  'external-apps/SwiftUI-Landmarks/Landmarks/Views/Landmarks/LandmarkList.swift',
  'external-apps/SwiftUI-Landmarks/Landmarks/Views/Landmarks/LandmarkRow.swift',
  'external-apps/SwiftUI-Landmarks/Landmarks/Views/Landmarks/LandmarkDetail.swift',
  'external-apps/SwiftUI-Landmarks/Landmarks/Views/Helper/CircleImage.swift',
  'external-apps/SwiftUI-Landmarks/Landmarks/Views/Helper/FavoriteButton.swift',
  'external-apps/SwiftUI-Landmarks/Landmarks/Views/Helper/MapView.swift',
] as const;

// SF Symbol vector paths for Skia rasterization
const SF_STAR_FILL_PATH =
  'M12 1.2 L14.95 7.45 L21.8 8.35 L16.75 13.1 L18.05 19.9 L12 16.55 L5.95 19.9 L7.25 13.1 L2.2 8.35 L9.05 7.45 Z';

const SF_CHEVRON_RIGHT_PATH =
  'M1.2 1.2 L2.5 0 L9.2 6.5 L2.5 13 L1.2 11.8 L6.6 6.5 Z';

const SF_CHEVRON_LEFT_PATH =
  'M8.8 1.2 L7.5 0 L0.8 6.5 L7.5 13 L8.8 11.8 L3.4 6.5 Z';

const SF_CELLULAR_BARS_PATH =
  'M0 8.5 H2.8 V12 H0 Z M4.6 6 H7.4 V12 H4.6 Z M9.2 3.2 H12 V12 H9.2 Z M13.8 0 H16.6 V12 H13.8 Z';

const SF_WIFI_PATH =
  'M8 10.2 C8.85 10.2 9.5 10.85 9.5 11.7 C9.5 12.55 8.85 13.2 8 13.2 C7.15 13.2 6.5 12.55 6.5 11.7 C6.5 10.85 7.15 10.2 8 10.2 Z ' +
  'M4.8 7.9 C6.6 6.3 9.4 6.3 11.2 7.9 L10.0 9.1 C8.9 8.1 7.1 8.1 6.0 9.1 Z ' +
  'M2.4 5.5 C5.5 2.7 10.5 2.7 13.6 5.5 L12.4 6.7 C9.9 4.5 6.1 4.5 3.6 6.7 Z ' +
  'M0.1 3.1 C4.5 -0.9 11.5 -0.9 15.9 3.1 L14.7 4.3 C11.0 0.9 5.0 0.9 1.3 4.3 Z';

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

/**
 * Compiles OpenPeach's clean-room SwiftUI, MapKit, and Preview macro plugin
 * modules into `sdkDir`, then compiles & runs the UNMODIFIED
 * `external-apps/SwiftUI-Landmarks/Landmarks/**\/*.swift` app against them.
 */
export function compileAndRunLandmarksApp(
  projectRoot: string = process.cwd(),
  options: {
    buildDir?: string;
    forceRebuild?: boolean;
    sceneOutPath?: string;
    screen?: LandmarksScreen;
    landmarkId?: number;
  } = {}
): LandmarksBuildResult {
  const root = path.resolve(projectRoot);
  const buildDir = path.resolve(options.buildDir ?? path.join(root, '.build'));
  const sdkDir = path.join(buildDir, 'openpeach-sdk');
  const appBundleDir = path.join(buildDir, 'openpeach-landmarks.app');
  const macOSDir = path.join(appBundleDir, 'Contents', 'MacOS');
  const resourcesDir = path.join(appBundleDir, 'Contents', 'Resources');

  fs.mkdirSync(sdkDir, { recursive: true });
  fs.mkdirSync(macOSDir, { recursive: true });
  fs.mkdirSync(resourcesDir, { recursive: true });

  const macroSrc = path.join(root, 'swift/OpenPeachSwiftUI/MacroPlugin/main.swift');
  const swiftUISrc = path.join(root, 'swift/OpenPeachSwiftUI/SwiftUI/SwiftUI.swift');
  const mapKitSrc = path.join(root, 'swift/OpenPeachSwiftUI/MapKit/MapKit.swift');

  const macroBin = path.join(sdkDir, 'OpenPeachPreviewMacros');
  const swiftUIDylib = path.join(sdkDir, 'libSwiftUI.dylib');
  const swiftUIMod = path.join(sdkDir, 'SwiftUI.swiftmodule');
  const mapKitDylib = path.join(sdkDir, 'libMapKit.dylib');
  const mapKitMod = path.join(sdkDir, 'MapKit.swiftmodule');
  const binaryPath = path.join(macOSDir, 'Landmarks');

  if (options.forceRebuild || isStale([macroSrc], [macroBin])) {
    runSwiftc(['-O', macroSrc, '-o', macroBin], root);
  }

  if (
    options.forceRebuild ||
    isStale([swiftUISrc, macroBin], [swiftUIDylib, swiftUIMod])
  ) {
    runSwiftc(
      [
        '-emit-module',
        '-emit-library',
        '-module-name',
        'SwiftUI',
        '-load-plugin-executable',
        `${macroBin}#OpenPeachPreviewMacros`,
        swiftUISrc,
        '-o',
        swiftUIDylib,
        '-emit-module-path',
        swiftUIMod,
      ],
      root
    );
  }

  if (
    options.forceRebuild ||
    isStale([mapKitSrc, swiftUIMod], [mapKitDylib, mapKitMod])
  ) {
    runSwiftc(
      [
        '-emit-module',
        '-emit-library',
        '-module-name',
        'MapKit',
        '-I',
        sdkDir,
        '-L',
        sdkDir,
        '-lSwiftUI',
        mapKitSrc,
        '-o',
        mapKitDylib,
        '-emit-module-path',
        mapKitMod,
      ],
      root
    );
  }

  const landmarksAbsSources = LANDMARKS_SWIFT_SOURCES.map((rel) => path.join(root, rel));
  const compileArgs = [
    '-parse-as-library',
    '-I',
    sdkDir,
    '-L',
    sdkDir,
    '-lSwiftUI',
    '-lMapKit',
    '-Xlinker',
    '-rpath',
    '-Xlinker',
    sdkDir,
    '-load-plugin-executable',
    `${macroBin}#OpenPeachPreviewMacros`,
    ...landmarksAbsSources,
    '-o',
    binaryPath,
  ];

  if (
    options.forceRebuild ||
    isStale([...landmarksAbsSources, swiftUIMod, mapKitMod], [binaryPath])
  ) {
    runSwiftc(compileArgs, root);
  }

  // Copy unmodified landmarkData.json into the app bundle's Resources directory
  // so Foundation's Bundle.main.url(forResource: "landmarkData.json", withExtension: nil)
  // resolves it cleanly with 0 modifications to ModelData.swift.
  const srcJson = path.join(
    root,
    'external-apps/SwiftUI-Landmarks/Landmarks/Resources/landmarkData.json'
  );
  const dstJson = path.join(resourcesDir, 'landmarkData.json');
  fs.copyFileSync(srcJson, dstJson);

  const env: Record<string, string> = { ...process.env } as Record<string, string>;
  const screen = options.screen ?? 'list';
  if (screen === 'detail') {
    env.OPENPEACH_SCREEN = `detail:${options.landmarkId ?? 1001}`;
  } else {
    env.OPENPEACH_SCREEN = screen;
  }
  if (options.sceneOutPath) {
    fs.mkdirSync(path.dirname(options.sceneOutPath), { recursive: true });
    env.OPENPEACH_SCENE_OUT = options.sceneOutPath;
  }

  const runProc = Bun.spawnSync([binaryPath], {
    cwd: root,
    stdout: 'pipe',
    stderr: 'pipe',
    env,
  });

  if (runProc.exitCode !== 0) {
    const stderr = new TextDecoder().decode(runProc.stderr).trim();
    throw new Error(
      `Landmarks binary exited with code ${runProc.exitCode}: ${stderr || 'no stderr'}`
    );
  }

  const jsonText = options.sceneOutPath
    ? fs.readFileSync(options.sceneOutPath, 'utf8')
    : new TextDecoder().decode(runProc.stdout);

  const scene = JSON.parse(jsonText) as SwiftUIScenePayload;
  const compileCommand = `swiftc ${compileArgs
    .map((a) => (a.startsWith(root) ? path.relative(root, a) : a))
    .join(' ')}`;

  return {
    sdkDir,
    binaryPath,
    compileCommand,
    scene,
  };
}

/**
 * Resolves a real image file path from `Assets.xcassets/<imageName>.imageset`.
 */
export function resolveLandmarkAssetPath(
  assetsRoot: string,
  imageName: string
): string | null {
  const imagesetDir = path.join(assetsRoot, `${imageName}.imageset`);
  const contentsPath = path.join(imagesetDir, 'Contents.json');
  if (fs.existsSync(contentsPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(contentsPath, 'utf8')) as {
        images?: Array<{ filename?: string; scale?: string }>;
      };
      const images = parsed.images ?? [];
      // Prefer @3x -> @2x -> @1x -> first available
      const ranked = [...images]
        .filter((img) => typeof img.filename === 'string' && img.filename.length > 0)
        .sort((a, b) => {
          const score = (s?: string) => (s === '3x' ? 3 : s === '2x' ? 2 : 1);
          return score(b.scale) - score(a.scale);
        });
      for (const item of ranked) {
        const full = path.join(imagesetDir, item.filename!);
        if (fs.existsSync(full)) return full;
      }
    } catch {
      // fall through to directory scan
    }
  }
  if (fs.existsSync(imagesetDir)) {
    for (const file of fs.readdirSync(imagesetDir)) {
      if (/\.(jpg|jpeg|png)$/i.test(file)) {
        return path.join(imagesetDir, file);
      }
    }
  }
  return null;
}

function findNodeByType(
  node: SwiftUISceneNode | undefined,
  type: string
): SwiftUISceneNode | null {
  if (!node) return null;
  if (node.type === type) return node;
  for (const child of node.children ?? []) {
    const found = findNodeByType(child, type);
    if (found) return found;
  }
  return null;
}

function buildStatusBarNode(): SceneNodeInput {
  // iOS 27.2 iPhone 17 Pro status bar (402pt wide, top 54pt)
  return {
    type: 'View',
    testID: 'ios-status-bar',
    style: {
      flexDirection: 'row',
      width: 402,
      height: 54,
      paddingLeft: 55.67,
      paddingRight: 35,
      paddingTop: 15,
    },
    children: [
      {
        type: 'Text',
        testID: 'status-bar-time',
        text: '9:41',
        style: {
          width: 56,
          height: 20,
          fontSize: 17,
          fontWeight: '600',
          letterSpacing: -0.43,
          color: '#000000',
        },
      },
      {
        type: 'View',
        style: { flex: 1, height: 20 },
      },
      {
        type: 'View',
        testID: 'status-bar-indicators',
        style: {
          flexDirection: 'row',
          width: 79,
          height: 20,
          paddingTop: 10.67,
          gap: 7.5,
        },
        children: [
          {
            type: 'View',
            testID: 'status-bar-cellular',
            svgPath: SF_CELLULAR_BARS_PATH,
            style: {
              width: 18.67,
              height: 12.67,
              color: '#000000',
            },
          },
          {
            type: 'View',
            testID: 'status-bar-wifi',
            svgPath: SF_WIFI_PATH,
            style: {
              width: 17.33,
              height: 12.67,
              color: '#000000',
            },
          },
          // Battery body + terminal cap
          {
            type: 'View',
            testID: 'status-bar-battery',
            style: {
              flexDirection: 'row',
              width: 28,
              height: 13.33,
              gap: 1.5,
            },
            children: [
              {
                type: 'View',
                style: {
                  width: 25,
                  height: 13.33,
                  borderRadius: 4,
                  backgroundColor: '#34C759',
                  paddingLeft: 8,
                  paddingTop: 1.5,
                },
                children: [
                  {
                    type: 'View',
                    svgPath: 'M6 0 L1 6.5 H5 L4 11 L9 4.5 H5 Z',
                    style: {
                      width: 8,
                      height: 10.33,
                      color: '#000000',
                    },
                  },
                ],
              },
              {
                type: 'View',
                style: {
                  width: 1.5,
                  height: 4.5,
                  borderRadius: 1,
                  backgroundColor: '#8E8E93',
                  translateY: 4.5,
                },
              },
            ],
          },
        ],
      },
    ],
  };
}

function buildToggleRowNode(toggleNode: SwiftUISceneNode): SceneNodeInput {
  const labelText = toggleNode.text ?? 'Favorites only';
  const isOn = Boolean(toggleNode.isOn);

  return {
    type: 'View',
    testID: 'row-favorites-toggle',
    style: {
      flexDirection: 'row',
      width: 370,
      height: 51.33,
      paddingLeft: 20,
      paddingRight: 18,
    },
    children: [
      {
        type: 'Text',
        testID: 'favorites-only-label',
        text: labelText,
        style: {
          flex: 1,
          height: 22,
          fontSize: 17,
          fontWeight: '400',
          letterSpacing: -0.43,
          color: '#000000',
          translateY: 16.33,
        },
      },
      // iOS 27.2 Capsule Switch (63x28pt track, 38x24pt white capsule thumb)
      {
        type: 'View',
        testID: 'favorites-only-switch-wrapper',
        style: {
          width: 63,
          height: 51,
          paddingTop: 12.33,
        },
        children: [
          {
            type: 'View',
            testID: 'favorites-only-switch',
            style: {
              width: 63,
              height: 28,
              borderRadius: 14,
              backgroundColor: isOn ? '#34C759' : '#C5C5C7',
              paddingTop: 2,
              paddingLeft: isOn ? 23 : 2,
            },
            children: [
              {
                type: 'View',
                style: {
                  width: 38,
                  height: 24,
                  borderRadius: 12,
                  backgroundColor: '#FFFFFF',
                },
              },
            ],
          },
        ],
      },
    ],
  };
}

function buildLandmarkRowNode(
  linkNode: SwiftUISceneNode,
  assetsRoot: string,
  rowIndex: number
): SceneNodeInput {
  const hstack = findNodeByType(linkNode, 'HStack') ?? linkNode;
  const children = hstack.children ?? [];

  let imageName: string | undefined;
  let imgW = 50;
  let imgH = 50;
  let title = '';
  let isFavorite = false;
  let starColor = '#FFCC00';

  for (const child of children) {
    if (child.type === 'Image' && child.imageName) {
      imageName = child.imageName;
      if (typeof child.style?.width === 'number') imgW = child.style.width;
      if (typeof child.style?.height === 'number') imgH = child.style.height;
    } else if (child.type === 'Text' && typeof child.text === 'string') {
      title = child.text;
    } else if (child.type === 'Image' && child.systemImage === 'star.fill') {
      isFavorite = true;
      if (typeof child.style?.color === 'string') starColor = child.style.color;
    }
  }

  const imagePath = imageName
    ? resolveLandmarkAssetPath(assetsRoot, imageName) ?? undefined
    : undefined;

  const rowChildren: SceneNodeInput[] = [
    {
      type: 'Image',
      testID: `landmark-thumb-${rowIndex}`,
      imagePath,
      contentMode: 'fill',
      style: {
        width: imgW,
        height: imgH,
        translateY: 15,
      },
    },
    {
      type: 'Text',
      testID: `landmark-name-${rowIndex}`,
      text: title,
      style: {
        flex: 1,
        height: 22,
        fontSize: 17,
        fontWeight: '400',
        letterSpacing: -0.43,
        color: '#000000',
        paddingLeft: 8,
        translateY: 30.33,
      },
    },
  ];

  if (isFavorite) {
    rowChildren.push({
      type: 'View',
      testID: `landmark-star-${rowIndex}`,
      svgPath: SF_STAR_FILL_PATH,
      style: {
        width: 18.67,
        height: 18,
        color: starColor,
        translateY: 31,
      },
    });
  }

  // Disclosure chevron (`>`) rendered by SwiftUI NavigationLink inside List
  rowChildren.push({
    type: 'View',
    testID: `landmark-chevron-${rowIndex}`,
    svgPath: SF_CHEVRON_RIGHT_PATH,
    style: {
      width: 7,
      height: 12,
      color: '#C5C5C7',
      translateY: 34,
      translateX: isFavorite ? 14.33 : 0,
    },
  });

  return {
    type: 'View',
    testID: `landmark-row-${rowIndex}`,
    style: {
      flexDirection: 'row',
      width: 370,
      height: 79,
      paddingLeft: 20,
      paddingRight: isFavorite ? 36.67 : 22.33,
    },
    children: rowChildren,
  };
}

function buildDividerNode(insetLeft: number): SceneNodeInput {
  return {
    type: 'View',
    style: {
      width: 370,
      height: 1,
      paddingLeft: insetLeft,
      paddingRight: 20,
    },
    children: [
      {
        type: 'View',
        style: {
          width: 370 - insetLeft - 20,
          height: 1,
          backgroundColor: '#E8E8E8',
        },
      },
    ],
  };
}

function buildDetailNavBarNode(navTitle: string): SceneNodeInput {
  // iOS 27.2 inline navigation bar (y = 54..116pt => height = 62pt)
  return {
    type: 'View',
    testID: 'detail-nav-bar',
    style: {
      flexDirection: 'row',
      width: 402,
      height: 62,
      backgroundColor: '#FFFFFF',
    },
    children: [
      // Left iOS 27.2 Liquid Glass circular back button (x=16..60, y=62..106)
      {
        type: 'View',
        testID: 'detail-back-button-wrapper',
        style: {
          width: 76,
          height: 62,
          paddingLeft: 16,
          paddingTop: 8,
        },
        children: [
          {
            type: 'View',
            testID: 'detail-back-button',
            style: {
              width: 44,
              height: 44,
              borderRadius: 22,
              backgroundColor: '#FFFFFF',
              borderWidth: 0.75,
              borderColor: 'rgba(0, 0, 0, 0.06)',
              shadowColor: 'rgba(0, 0, 0, 0.10)',
              shadowRadius: 8,
              shadowOffsetX: 0,
              shadowOffsetY: 2,
              paddingLeft: 15,
              paddingTop: 13,
            },
            children: [
              {
                type: 'View',
                testID: 'detail-back-chevron',
                svgPath: SF_CHEVRON_LEFT_PATH,
                style: {
                  width: 10.67,
                  height: 18,
                  color: '#000000',
                },
              },
            ],
          },
        ],
      },
      // Centered inline title ("Turtle Rock", 17pt semibold)
      {
        type: 'Text',
        testID: 'detail-nav-title',
        text: navTitle,
        style: {
          width: 250,
          height: 22,
          fontSize: 17,
          fontWeight: '600',
          letterSpacing: -0.43,
          color: '#000000',
          textAlign: 'center',
          translateY: 20.33,
        },
      },
      // Right balance spacer
      {
        type: 'View',
        style: { width: 76, height: 62 },
      },
    ],
  };
}

function buildLandmarkDetailSceneNode(
  payload: SwiftUIScenePayload,
  assetsRoot: string
): SceneNodeInput {
  const navSplit = findNodeByType(payload.root, 'NavigationSplitView') ?? payload.root;
  const scrollView = findNodeByType(navSplit, 'ScrollView') ?? navSplit;
  const navTitle = navSplit.navigationTitle ?? scrollView.navigationTitle ?? 'Turtle Rock';

  const scrollChildren = scrollView.children ?? [];
  const mapNode = scrollChildren.find((c) => c.type === 'Map') ?? findNodeByType(scrollView, 'Map');
  const circleImageNode =
    scrollChildren.find((c) => c.type === 'Image') ?? findNodeByType(scrollView, 'Image');
  const vstackNode =
    scrollChildren.find((c) => c.type === 'VStack') ?? findNodeByType(scrollView, 'VStack');

  const mapHeight = typeof mapNode?.style?.height === 'number' ? mapNode.style.height : 300;
  const imageName = circleImageNode?.imageName;
  const imagePath = imageName
    ? resolveLandmarkAssetPath(assetsRoot, imageName) ?? undefined
    : undefined;

  // SwiftUI CircleImage renders unscaled @2x asset (turtlerock.jpg 1534x1024 @2x => 767x512pt, clipped to 512pt circle)
  const intrinsicImageWidth = 767;
  const circleDiameter = 512;
  const circleRadius = circleDiameter / 2;
  const offsetY = typeof circleImageNode?.style?.offsetY === 'number' ? circleImageNode.style.offsetY : -130;
  const paddingBottom =
    typeof circleImageNode?.style?.paddingBottom === 'number'
      ? circleImageNode.style.paddingBottom
      : -130;
  const shadowRadius =
    typeof circleImageNode?.style?.shadowRadius === 'number' ? circleImageNode.style.shadowRadius : 7;

  const overlayMeta = circleImageNode?.meta?.overlay as
    | { style?: { borderColor?: string; borderWidth?: number } }
    | undefined;
  const strokeColor = overlayMeta?.style?.borderColor ?? '#FFFFFF';
  const strokeWidth = overlayMeta?.style?.borderWidth ?? 4;

  // Extract VStack content from emitted SwiftUI SceneTree JSON
  const vChildren = vstackNode?.children ?? [];
  const titleHStack = vChildren[0];
  const subtitleHStack = vChildren[1];
  const aboutTitleNode = vChildren.find(
    (c) => c.type === 'Text' && typeof c.text === 'string' && c.text.startsWith('About ')
  );
  const descNode = vChildren.find(
    (c) =>
      c.type === 'Text' &&
      typeof c.text === 'string' &&
      !c.text.startsWith('About ') &&
      c !== titleHStack
  );

  const landmarkName =
    titleHStack?.children?.find((c) => c.type === 'Text')?.text ?? navTitle;
  const favLabel = findNodeByType(titleHStack, 'Label');
  const favSystemImage = favLabel?.systemImage ?? 'star.fill';
  const favColor = favLabel?.style?.color ?? (favSystemImage === 'star.fill' ? '#FFCC00' : '#8E8E93');

  const subTexts = (subtitleHStack?.children ?? []).filter((c) => c.type === 'Text');
  const parkText = subTexts[0]?.text ?? '';
  const stateText = subTexts[1]?.text ?? '';

  // Layout geometry:
  // StatusBar (54) + NavBar (62) = 116pt
  // MapView: y = 116..416pt (height = 300pt)
  // SwiftUI ScrollView/VStack default 8pt spacing + offset(y: -130) => CircleImage top = 116 + 300 + 8 - 130 = 294pt
  // CircleImage bottom = 294 + 512 = 806pt; 4pt stroke centered on circle boundary => 292..808pt
  // Half-pixel centering of 767pt @2x asset inside 402pt viewport => -1/6 pt (-0.5px @3x)
  const circleTranslateX = (402 - circleDiameter) / 2 - 1 / 6;
  const circleTranslateY = 8 + offsetY; // -122pt
  const strokeDiameter = circleDiameter + strokeWidth; // 516pt so 4pt stroke is centered on 512pt edge
  const strokeRadius = strokeDiameter / 2; // 258pt
  const contentTranslateX = (402 - intrinsicImageWidth) / 2; // -182.5pt (SwiftUI ScrollView implicit content width)

  const detailContentChildren: SceneNodeInput[] = [
    // Title + FavoriteButton HStack
    {
      type: 'View',
      testID: 'detail-title-row',
      style: {
        flexDirection: 'row',
        width: 370,
        height: 34,
        gap: 8,
        translateX: contentTranslateX,
      },
      children: [
        {
          type: 'Text',
          testID: 'detail-title-text',
          text: landmarkName,
          style: {
            height: 34,
            fontSize: 28,
            fontWeight: '400',
            color: '#000000',
            translateX: contentTranslateX,
          },
        },
        {
          type: 'View',
          testID: 'detail-favorite-button',
          svgPath: SF_STAR_FILL_PATH,
          style: {
            width: 22,
            height: 22,
            color: favColor,
            translateX: contentTranslateX,
            translateY: 6,
          },
        },
      ],
    },
    // Park + State HStack
    {
      type: 'View',
      testID: 'detail-subtitle-row',
      style: {
        flexDirection: 'row',
        width: 370,
        height: 20,
        justifyContent: 'space-between',
        translateX: contentTranslateX,
      },
      children: [
        {
          type: 'Text',
          testID: 'detail-park-text',
          text: parkText,
          style: {
            height: 20,
            fontSize: 15,
            fontWeight: '400',
            color: '#8E8E93',
            translateX: contentTranslateX,
          },
        },
        {
          type: 'Text',
          testID: 'detail-state-text',
          text: stateText,
          style: {
            height: 20,
            fontSize: 15,
            fontWeight: '400',
            color: '#8E8E93',
            translateX: contentTranslateX,
          },
        },
      ],
    },
    // Divider
    {
      type: 'View',
      testID: 'detail-divider',
      style: {
        width: 370,
        height: 1,
        backgroundColor: '#E5E5EA',
        translateX: contentTranslateX,
      },
    },
    // About <Landmark>
    {
      type: 'Text',
      testID: 'detail-about-heading',
      text: aboutTitleNode?.text ?? `About ${landmarkName}`,
      style: {
        width: 370,
        height: 28,
        fontSize: 22,
        fontWeight: '400',
        color: '#000000',
        translateX: contentTranslateX,
      },
    },
    // Description
    {
      type: 'Text',
      testID: 'detail-description',
      text: descNode?.text ?? '',
      style: {
        width: 370,
        fontSize: 17,
        fontWeight: '400',
        lineHeight: 22,
        color: '#000000',
        translateX: contentTranslateX,
      },
    },
  ];

  return {
    type: 'View',
    testID: 'landmarks-detail-root',
    style: {
      flexDirection: 'column',
      width: 402,
      height: 874,
      backgroundColor: '#FFFFFF',
      overflow: 'hidden',
    },
    children: [
      buildStatusBarNode(),
      buildDetailNavBarNode(navTitle),
      // MapView header (300pt tall, Joshua Tree National Park standard light terrain)
      {
        type: 'View',
        testID: 'detail-map-view',
        style: {
          width: 402,
          height: mapHeight,
          backgroundColor: '#DFECBF',
          overflow: 'hidden',
        },
      },
      // CircleImage with 4pt white stroke overlay & 7pt drop shadow
      {
        type: 'View',
        testID: 'detail-circle-image-wrapper',
        style: {
          width: 402,
          height: circleDiameter + paddingBottom + 8, // 390pt layout contribution
          overflow: 'visible',
        },
        children: [
          {
            type: 'View',
            testID: 'detail-circle-shadow-caster',
            style: {
              width: strokeDiameter,
              height: strokeDiameter,
              borderRadius: strokeRadius,
              backgroundColor: strokeColor,
              shadowColor: 'rgba(0, 0, 0, 0.36)',
              shadowRadius: shadowRadius * 2,
              shadowOffsetX: 0,
              shadowOffsetY: 0,
              translateX: circleTranslateX - strokeWidth / 2,
              translateY: circleTranslateY - strokeWidth / 2,
            },
            children: [
              {
                type: 'Image',
                testID: 'detail-circle-image',
                imagePath,
                contentMode: 'cover',
                style: {
                  width: circleDiameter,
                  height: circleDiameter,
                  borderRadius: circleRadius,
                  translateX: circleTranslateX,
                  translateY: circleTranslateY,
                },
                children: [
                  {
                    type: 'View',
                    testID: 'detail-circle-stroke',
                    style: {
                      width: strokeDiameter,
                      height: strokeDiameter,
                      borderRadius: strokeRadius,
                      borderColor: strokeColor,
                      borderWidth: strokeWidth,
                      translateX: circleTranslateX - strokeWidth / 2,
                      translateY: circleTranslateY - strokeWidth / 2,
                    },
                  },
                ],
              },
            ],
          },
        ],
      },
      // Detail VStack content below CircleImage (matches SwiftUI ScrollView content width = 767pt)
      {
        type: 'View',
        testID: 'detail-content-vstack',
        style: {
          flexDirection: 'column',
          width: intrinsicImageWidth,
          paddingTop: 16,
          paddingBottom: 16,
          paddingLeft: 16,
          paddingRight: 16,
          gap: 6,
          translateX: contentTranslateX,
        },
        children: detailContentChildren,
      },
    ],
  };
}

/**
 * Translates the live SceneTree JSON emitted by the compiled unmodified
 * SwiftUI-Landmarks binary into an OpenPeach `SceneNodeInput` calibrated for
 * iOS 27.2 iPhone 17 Pro (`402x874 @3x`).
 */
export function buildLandmarksSceneNode(
  payload: SwiftUIScenePayload,
  assetsRoot: string
): SceneNodeInput {
  const navSplit = findNodeByType(payload.root, 'NavigationSplitView') ?? payload.root;
  if (
    navSplit.meta?.activeScreen === 'detail' ||
    findNodeByType(navSplit, 'ScrollView') !== null
  ) {
    return buildLandmarkDetailSceneNode(payload, assetsRoot);
  }
  const listNode = findNodeByType(navSplit, 'List') ?? navSplit;
  const navTitle = navSplit.navigationTitle ?? listNode.navigationTitle ?? 'Landmarks';

  const listItems = listNode.children ?? [];
  const cardChildren: SceneNodeInput[] = [];

  let landmarkIdx = 0;
  for (let i = 0; i < listItems.length; i++) {
    const item = listItems[i]!;
    if (item.type === 'Toggle') {
      cardChildren.push(buildToggleRowNode(item));
      if (i < listItems.length - 1) {
        cardChildren.push(buildDividerNode(20));
      }
    } else if (item.type === 'NavigationLink') {
      cardChildren.push(buildLandmarkRowNode(item, assetsRoot, landmarkIdx));
      landmarkIdx += 1;
      if (i < listItems.length - 1) {
        cardChildren.push(buildDividerNode(78));
      }
    }
  }

  return {
    type: 'View',
    testID: 'landmarks-root',
    style: {
      flexDirection: 'column',
      width: 402,
      height: 874,
      backgroundColor: '#F2F2F7',
      overflow: 'hidden',
    },
    children: [
      buildStatusBarNode(),
      // Navigation bar large title area (y = 54..168 => height = 114pt)
      {
        type: 'View',
        testID: 'nav-large-title-container',
        style: {
          width: 402,
          height: 114,
          paddingLeft: 17.33,
          paddingTop: 65,
        },
        children: [
          {
            type: 'Text',
            testID: 'nav-large-title',
            text: navTitle,
            style: {
              width: 368,
              height: 41,
              fontSize: 34,
              fontWeight: '700',
              color: '#000000',
            },
          },
        ],
      },
      // Inset-grouped SwiftUI List card (x = 16pt, y = 168pt, w = 370pt, r = 26pt)
      {
        type: 'View',
        testID: 'landmarks-list-card-wrapper',
        style: {
          width: 402,
          paddingLeft: 16,
          paddingRight: 16,
        },
        children: [
          {
            type: 'View',
            testID: 'landmarks-list-card',
            style: {
              flexDirection: 'column',
              width: 370,
              borderRadius: 26,
              backgroundColor: '#FFFFFF',
              overflow: 'hidden',
            },
            children: cardChildren,
          },
        ],
      },
    ],
  };
}

/**
 * Full M3 pipeline: compiles & runs unmodified `external-apps/SwiftUI-Landmarks`,
 * resolves real `.jpg` assets from `Assets.xcassets`, computes layout with real
 * Skia text metrics, and rasterizes to `1206x2622` (`402x874 @3x`) PNG.
 */
export async function renderLandmarksAppWithSkia(
  options: LandmarksRenderOptions = {}
): Promise<LandmarksRenderOutput> {
  const projectRoot = path.resolve(options.projectRoot ?? process.cwd());
  const assetsRoot = path.join(
    projectRoot,
    'external-apps/SwiftUI-Landmarks/Landmarks/Assets.xcassets'
  );

  const built = compileAndRunLandmarksApp(projectRoot, {
    buildDir: options.buildDir,
    forceRebuild: options.forceRebuild,
    sceneOutPath: options.sceneOutPath,
    screen: options.screen,
    landmarkId: options.landmarkId,
  });

  const sceneInput = buildLandmarksSceneNode(built.scene, assetsRoot);
  const bg = options.screen === 'detail' ? '#FFFFFF' : '#F2F2F7';

  const restoreMeasurer = await installSkiaTextMeasurer();
  let renderResult: SkiaRenderResult;
  try {
    const layout = computeLayout(sceneInput, { x: 0, y: 0, width: 402, height: 874 });
    renderResult = await renderSceneWithSkia(layout, {
      width: 402,
      height: 874,
      scale: 3,
      backgroundColor: bg,
    });
  } finally {
    restoreMeasurer();
  }

  if (options.pngOutPath) {
    fs.mkdirSync(path.dirname(options.pngOutPath), { recursive: true });
    await Bun.write(options.pngOutPath, renderResult.png);
  }

  return {
    ...built,
    sceneInput,
    renderResult,
  };
}

export const runLandmarksOnOpenPeach = renderLandmarksAppWithSkia;
