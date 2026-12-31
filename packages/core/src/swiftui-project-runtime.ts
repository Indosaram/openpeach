/**
 * Host-side (Bun) runtime for any SwiftUI project: compiles it with the generic SwiftWasm
 * builder, instantiates the generic C ABI, lowers its SceneTree JSON with Asset Catalog
 * images, and rasterizes it via Skia. Every project (benchmark app or user project) takes
 * this same path; nothing here knows about a particular app.
 */

import fs from 'node:fs';
import path from 'node:path';
import { computeLayout, getTextMeasurer, type SceneNodeInput } from './scene.ts';
import {
  createHostSkiaTextMeasurer,
  installSkiaTextMeasurer,
  renderSceneWithSkia,
  type SkiaRenderResult,
} from './skia-renderer.ts';
import { renderTileMapWithSkia, type MapRegion } from './map-renderer.ts';
import { resolveDevicePreset, type DevicePreset } from './device-presets.ts';
import { getThemeTokens } from './theme-tokens.ts';
import {
  buildSwiftWasmProjectAsync,
  type BuildSwiftWasmOptions,
  type SwiftWasmBuildResult,
} from './swiftwasm-builder.ts';
import { instantiateSwiftWasmApp, type SwiftWasmAppHandle } from './swiftwasm-runtime.ts';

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
  opacity?: number;
  scale?: number;
  rotate?: number;
}

export interface SwiftUISceneNode {
  type: string;
  id?: string;
  text?: string;
  imageName?: string;
  systemImage?: string;
  isOn?: boolean;
  value?: number;
  actionTarget?: string;
  disabled?: boolean;
  navigationTitle?: string;
  style?: SwiftUISceneStyle;
  children?: SwiftUISceneNode[];
  meta?: Record<string, unknown>;
}

export interface SwiftUIScenePayload {
  sdk: string;
  app: string | null;
  screen?: string;
  root: SwiftUISceneNode;
  runtime?: {
    initCount?: number;
    renderCount?: number;
    eventCount?: number;
    lastEventType?: string;
    activeAnimation?: Record<string, unknown>;
  };
}

export interface ResolvedImageAsset {
  imagePath?: string;
  imageBytes?: Uint8Array;
  imageBase64?: string;
  /** Logical point width if known (pixelWidth / scale). */
  intrinsicWidth?: number;
  /** Logical point height if known (pixelHeight / scale). */
  intrinsicHeight?: number;
}

export type SwiftUIImageResolver = (imageName: string) => ResolvedImageAsset | null;

function imagesetScaleRank(scale?: string): number {
  return scale === '3x' ? 3 : scale === '2x' ? 2 : 1;
}

function readImagePixelDimensions(filePath: string): { width: number; height: number } | null {
  const fd = fs.openSync(filePath, 'r');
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
        const marker = buf[offset + 1];
        if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
          return { width: buf.readUInt16BE(offset + 7), height: buf.readUInt16BE(offset + 5) };
        }
        if (marker === 0xd8 || marker === 0xd9 || (marker !== undefined && marker >= 0xd0 && marker <= 0xd7)) {
          offset += 2;
        } else {
          const segLen = buf.readUInt16BE(offset + 2);
          if (segLen < 2) break;
          offset += 2 + segLen;
        }
      }
    }
    return null;
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Resolves `Image("name")` against `<assetsRoot>/<name>.imageset`, preferring the highest
 * scale listed in `Contents.json` (then any `.jpg`/`.png` in the imageset), and reports the
 * intrinsic size in points (pixels / scale).
 */
export function createXcassetsImageResolver(assetsRoot: string): SwiftUIImageResolver {
  return (imageName: string): ResolvedImageAsset | null => {
    const imagesetDir = path.join(assetsRoot, `${imageName}.imageset`);
    if (!fs.existsSync(imagesetDir)) return null;
    const contentsPath = path.join(imagesetDir, 'Contents.json');
    let chosenPath: string | null = null;
    let chosenScale = 1;

    if (fs.existsSync(contentsPath)) {
      const parsed = JSON.parse(fs.readFileSync(contentsPath, 'utf8')) as {
        images?: Array<{ filename?: string; scale?: string }>;
      };
      const ranked = (parsed.images ?? [])
        .filter((img): img is { filename: string; scale?: string } =>
          typeof img.filename === 'string' && img.filename.length > 0
        )
        .sort((a, b) => imagesetScaleRank(b.scale) - imagesetScaleRank(a.scale));
      for (const item of ranked) {
        const full = path.join(imagesetDir, item.filename);
        if (fs.existsSync(full)) {
          chosenPath = full;
          chosenScale = imagesetScaleRank(item.scale);
          break;
        }
      }
    }

    if (!chosenPath) {
      const file = fs.readdirSync(imagesetDir).find((f) => /\.(jpg|jpeg|png)$/i.test(f));
      if (!file) return null;
      chosenPath = path.join(imagesetDir, file);
    }

    const dims = readImagePixelDimensions(chosenPath);
    return {
      imagePath: chosenPath,
      intrinsicWidth: dims ? dims.width / chosenScale : undefined,
      intrinsicHeight: dims ? dims.height / chosenScale : undefined,
    };
  };
}

/** Resolves an image name against every Asset Catalog the project scan found, in order. */
export function createAssetCatalogsImageResolver(assetCatalogs: readonly string[]): SwiftUIImageResolver {
  const resolvers = assetCatalogs.map((dir) => createXcassetsImageResolver(dir));
  return (imageName: string) => {
    for (const resolve of resolvers) {
      const hit = resolve(imageName);
      if (hit) return hit;
    }
    return null;
  };
}

export interface SwiftUIProjectRuntime {
  build: SwiftWasmBuildResult;
  handle: SwiftWasmAppHandle;
  resolveImage: SwiftUIImageResolver;
  orientation: 'portrait' | 'landscape';
}

/**
 * Builds `projectDir` with the generic SwiftWasm builder and instantiates it with the
 * project's bundled JSON/resource files, exactly as `openpeach run` does for any project.
 */
export async function loadSwiftUIProject(
  projectDir: string,
  buildOptions: BuildSwiftWasmOptions = {}
): Promise<SwiftUIProjectRuntime> {
  const build = await buildSwiftWasmProjectAsync(projectDir, buildOptions);
  const files: Record<string, Uint8Array> = {};
  for (const [name, filePath] of Object.entries(build.resourceFiles)) {
    files[name] = new Uint8Array(fs.readFileSync(filePath));
  }
  const resolveImage = createAssetCatalogsImageResolver(build.scan.assetCatalogs);
  const device = resolveDevicePreset();
  const orientation: 'portrait' | 'landscape' = build.scan.defaultOrientation ?? 'portrait';
  const skiaTextMeasurer = await createHostSkiaTextMeasurer({ scale: device.scale });
  const handle = await instantiateSwiftWasmApp({
    wasmBytes: new Uint8Array(fs.readFileSync(build.wasmPath)),
    appName: build.appStructName ?? build.scan.appDelegateName ?? null,
    files,
    device,
    orientation: orientation === 'landscape' ? 'landscapeLeft' : 'portrait',
    textMeasurer: () => getTextMeasurer() ?? skiaTextMeasurer,
    resolveImageInfo: (name) => {
      const hit = resolveImage(name);
      if (!hit) return null;
      return {
        width: hit.intrinsicWidth ?? 0,
        height: hit.intrinsicHeight ?? 0,
        scale: 1,
        imagePath: hit.imagePath,
      };
    },
  });
  return {
    build,
    handle,
    resolveImage,
    orientation,
  };
}

/**
 * Extracts the current `SceneNodeInput` from a framework-pipeline `SwiftUIProjectRuntime`
 * by running a tick if needed and reading `handle.getCommitScene()`.
 */
export function getSwiftUIProjectScene(
  runtime: Pick<SwiftUIProjectRuntime, 'handle'>
): SceneNodeInput {
  if (runtime.handle.getCommitApplier().sequence === 0) {
    runtime.handle.runLoopTick();
  }
  const scene = runtime.handle.getCommitScene();
  if (!scene) {
    throw new Error('SwiftUI framework runtime committed an empty scene tree');
  }
  return scene;
}

function collectMapNodes(node: SceneNodeInput, out: SceneNodeInput[] = []): SceneNodeInput[] {
  if (node.mapRegion && typeof node.mapRegion === 'object') out.push(node);
  for (const child of node.children ?? []) collectMapNodes(child, out);
  return out;
}

export interface RenderSwiftUISceneOptions {
  device?: DevicePreset;
  pngOutPath?: string;
  /** Directory for the map tile cache (Map views are rasterized from tiles). */
  mapTileCacheDir: string;
  /** Keep deterministic offline vector tiles (defaults to `true`). */
  offlineMapOnly?: boolean;
}

export interface RenderedSwiftUIScene {
  sceneInput: SceneNodeInput;
  renderResult: SkiaRenderResult;
}

/**
 * Rasterizes a committed SwiftUI `SceneNodeInput` (or extracts one from `runtime.handle`),
 * rasterizes every `Map` view from tiles, lays the scene out with Skia text metrics, and
 * renders it over the window's `systemBackground`.
 */
export async function renderSwiftUISceneWithSkia(
  runtime: Pick<SwiftUIProjectRuntime, 'resolveImage'> &
    Partial<Pick<SwiftUIProjectRuntime, 'handle' | 'orientation'>>,
  sceneOrPayload: SceneNodeInput | null,
  options: RenderSwiftUISceneOptions
): Promise<RenderedSwiftUIScene> {
  const baseDevice = options.device ?? resolveDevicePreset();
  const device =
    !options.device && runtime.orientation === 'landscape'
      ? { ...baseDevice, width: baseDevice.height, height: baseDevice.width }
      : baseDevice;
  const restoreMeasurer = await installSkiaTextMeasurer({ scale: device.scale });
  let sceneInput: SceneNodeInput | null;
  let renderResult: SkiaRenderResult;
  try {
    sceneInput =
      sceneOrPayload ??
      (runtime.handle ? getSwiftUIProjectScene({ handle: runtime.handle }) : null);
    if (!sceneInput) {
      throw new Error('renderSwiftUISceneWithSkia requires a SceneNodeInput or framework SwiftWasmAppHandle');
    }

    for (const mapNode of collectMapNodes(sceneInput)) {
      const tileMap = await renderTileMapWithSkia({
        width: typeof mapNode.style?.width === 'number' ? mapNode.style.width : device.width,
        height: typeof mapNode.style?.height === 'number' ? mapNode.style.height : device.height,
        scale: device.scale,
        region: mapNode.mapRegion as MapRegion,
        style: 'apple-light',
        cacheDir: options.mapTileCacheDir,
        offlineOnly: options.offlineMapOnly ?? true,
      });
      if (tileMap.png) mapNode.imageBytes = tileMap.png;
    }

    const layout = computeLayout(sceneInput, {
      x: 0,
      y: 0,
      width: device.width,
      height: device.height,
    });
    renderResult = await renderSceneWithSkia(layout, {
      width: device.width,
      height: device.height,
      scale: device.scale,
      backgroundColor: getThemeTokens('light').systemBackground,
    });
  } finally {
    restoreMeasurer();
  }

  if (options.pngOutPath) {
    fs.mkdirSync(path.dirname(options.pngOutPath), { recursive: true });
    await Bun.write(options.pngOutPath, renderResult.png);
  }
  return { sceneInput, renderResult };
}
