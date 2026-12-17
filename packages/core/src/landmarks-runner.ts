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
  getCanvasKit,
  installSkiaTextMeasurer,
  renderSceneWithSkia,
  type SkiaRenderResult,
} from './skia-renderer.ts';
import {
  lowerSwiftUIScene,
  type ResolvedImageAsset,
  type SwiftUIImageResolver,
  type SwiftUISceneNode,
  type SwiftUIScenePayload,
  type SwiftUISceneStyle,
} from './swiftui-engine.ts';
import { renderTileMapWithSkia, type MapRegion } from './map-renderer.ts';
import { resolveDevicePreset } from './device-presets.ts';

/** Landmarks is rendered and graded on the default iPhone preset. */
const LANDMARKS_DEVICE = resolveDevicePreset();

export type { SwiftUISceneStyle, SwiftUISceneNode, SwiftUIScenePayload };

export type LandmarksScreen = 'list' | 'favorites' | 'detail';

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
  /** Keep deterministic offline vector tiles for CI/Simulator parity (defaults to `true`). */
  offlineMapOnly?: boolean;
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
  const swiftUIDir = path.join(root, 'swift/OpenPeachSwiftUI/SwiftUI');
  const swiftUISrcs = fs
    .readdirSync(swiftUIDir)
    .filter((f) => f.endsWith('.swift'))
    .sort()
    .map((f) => path.join(swiftUIDir, f));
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
    isStale([...swiftUISrcs, macroBin], [swiftUIDylib, swiftUIMod])
  ) {
    runSwiftc(
      [
        '-emit-module',
        '-emit-library',
        '-module-name',
        'SwiftUI',
        '-load-plugin-executable',
        `${macroBin}#OpenPeachPreviewMacros`,
        ...swiftUISrcs,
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

function readImagePixelDimensions(filePath: string): { width: number; height: number } | null {
  try {
    const fd = fs.openSync(filePath, "r");
    try {
      const buf = Buffer.alloc(65536);
      const bytesRead = fs.readSync(fd, buf, 0, buf.length, 0);
      if (bytesRead < 24) return null;
      // PNG signature
      if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
        return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
      }
      // JPEG SOF0/SOF1/SOF2 marker scan
      if (buf[0] === 0xff && buf[1] === 0xd8) {
        let offset = 2;
        while (offset + 9 < bytesRead) {
          if (buf[offset] !== 0xff) {
            offset += 1;
            continue;
          }
          const marker = buf[offset + 1]!;
          if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
            const height = buf.readUInt16BE(offset + 5);
            const width = buf.readUInt16BE(offset + 7);
            return { width, height };
          }
          if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) {
            offset += 2;
          } else {
            const segLen = buf.readUInt16BE(offset + 2);
            if (segLen < 2) break;
            offset += 2 + segLen;
          }
        }
      }
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return null;
  }
  return null;
}

export function createXcassetsImageResolver(assetsRoot: string): SwiftUIImageResolver {
  return (imageName: string): ResolvedImageAsset | null => {
    const imagesetDir = path.join(assetsRoot, `${imageName}.imageset`);
    const contentsPath = path.join(imagesetDir, "Contents.json");
    let chosenPath: string | null = null;
    let chosenScale = 2;

    if (fs.existsSync(contentsPath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(contentsPath, "utf8")) as {
          images?: Array<{ filename?: string; scale?: string }>;
        };
        const ranked = [...(parsed.images ?? [])]
          .filter((img) => typeof img.filename === "string" && img.filename.length > 0)
          .sort((a, b) => {
            const score = (s?: string) => (s === "3x" ? 3 : s === "2x" ? 2 : 1);
            return score(b.scale) - score(a.scale);
          });
        for (const item of ranked) {
          const full = path.join(imagesetDir, item.filename!);
          if (fs.existsSync(full)) {
            chosenPath = full;
            chosenScale = item.scale === "3x" ? 3 : item.scale === "2x" ? 2 : 1;
            break;
          }
        }
      } catch {
        // fallback below
      }
    }

    if (!chosenPath) {
      chosenPath = resolveLandmarkAssetPath(assetsRoot, imageName);
    }
    if (!chosenPath) return null;

    const dims = readImagePixelDimensions(chosenPath);
    return {
      imagePath: chosenPath,
      intrinsicWidth: dims ? dims.width / chosenScale : undefined,
      intrinsicHeight: dims ? dims.height / chosenScale : undefined,
    };
  };
}

/**
 * Translates any SwiftUI SceneTree JSON into an OpenPeach SceneNodeInput via
 * the universal `lowerSwiftUIScene` engine (zero Landmarks-specific layout overrides).
 */
export function buildLandmarksSceneNode(
  payload: SwiftUIScenePayload,
  assetsRoot: string
): SceneNodeInput {
  return lowerSwiftUIScene(payload, {
    width: LANDMARKS_DEVICE.width,
    height: LANDMARKS_DEVICE.height,
    resolveImage: createXcassetsImageResolver(assetsRoot),
  });
}

function findSceneInputByTestID(
  node: SceneNodeInput | undefined,
  testID: string
): SceneNodeInput | null {
  if (!node) return null;
  if (node.testID === testID) return node;
  for (const child of node.children ?? []) {
    const found = findSceneInputByTestID(child, testID);
    if (found) return found;
  }
  return null;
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
  const mapViewNode = findSceneInputByTestID(sceneInput, 'detail-map-view');
  if (mapViewNode && mapViewNode.mapRegion && typeof mapViewNode.mapRegion === 'object') {
    const mapW = typeof mapViewNode.style?.width === 'number' ? mapViewNode.style.width : LANDMARKS_DEVICE.width;
    const mapH = typeof mapViewNode.style?.height === 'number' ? mapViewNode.style.height : 300;
    const tileMap = await renderTileMapWithSkia({
      width: mapW,
      height: mapH,
      scale: LANDMARKS_DEVICE.scale,
      region: mapViewNode.mapRegion as MapRegion,
      style: 'apple-light',
      cacheDir: path.join(projectRoot, '.cache', 'map-tiles'),
      offlineOnly: options.offlineMapOnly ?? true,
    });
    if (tileMap.png) {
      mapViewNode.imageBytes = tileMap.png;
    }
  }

  const bg = options.screen === 'detail' ? '#FFFFFF' : '#F2F2F7';

  const restoreMeasurer = await installSkiaTextMeasurer();
  let renderResult: SkiaRenderResult;
  try {
    const layout = computeLayout(sceneInput, {
      x: 0,
      y: 0,
      width: LANDMARKS_DEVICE.width,
      height: LANDMARKS_DEVICE.height,
    });
    renderResult = await renderSceneWithSkia(layout, {
      width: LANDMARKS_DEVICE.width,
      height: LANDMARKS_DEVICE.height,
      scale: LANDMARKS_DEVICE.scale,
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
