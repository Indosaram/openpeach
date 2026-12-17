/**
 * Host-side (Bun) runtime for any SwiftUI project: compiles it with the generic SwiftWasm
 * builder, instantiates the generic C ABI, lowers its SceneTree JSON with Asset Catalog
 * images, and rasterizes it via Skia. Every project (benchmark app or user project) takes
 * this same path; nothing here knows about a particular app.
 */

import fs from 'node:fs';
import path from 'node:path';
import { computeLayout, type SceneNodeInput } from './scene.ts';
import {
  installSkiaTextMeasurer,
  renderSceneWithSkia,
  type SkiaRenderResult,
} from './skia-renderer.ts';
import {
  lowerSwiftUIScene,
  type ResolvedImageAsset,
  type SwiftUIImageResolver,
  type SwiftUIScenePayload,
} from './swiftui-engine.ts';
import { renderTileMapWithSkia, type MapRegion } from './map-renderer.ts';
import { resolveDevicePreset, type DevicePreset } from './device-presets.ts';
import { getThemeTokens } from './theme-tokens.ts';
import {
  buildSwiftWasmProjectAsync,
  type BuildSwiftWasmOptions,
  type SwiftWasmBuildResult,
} from './swiftwasm-builder.ts';
import { instantiateSwiftWasmApp, type SwiftWasmAppHandle } from './swiftwasm-runtime.ts';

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
  const handle = await instantiateSwiftWasmApp({
    wasmBytes: new Uint8Array(fs.readFileSync(build.wasmPath)),
    files,
  });
  return {
    build,
    handle,
    resolveImage: createAssetCatalogsImageResolver(build.scan.assetCatalogs),
  };
}

export function lowerSwiftUIProjectScene(
  runtime: Pick<SwiftUIProjectRuntime, 'resolveImage'>,
  payload: SwiftUIScenePayload,
  device: DevicePreset = resolveDevicePreset()
): SceneNodeInput {
  return lowerSwiftUIScene(payload, {
    width: device.width,
    height: device.height,
    resolveImage: runtime.resolveImage,
  });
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
 * Lowers a SceneTree payload, rasterizes every `Map` view from tiles, lays the scene out
 * with Skia text metrics, and renders it over the window's `systemBackground`.
 */
export async function renderSwiftUISceneWithSkia(
  runtime: Pick<SwiftUIProjectRuntime, 'resolveImage'>,
  payload: SwiftUIScenePayload,
  options: RenderSwiftUISceneOptions
): Promise<RenderedSwiftUIScene> {
  const device = options.device ?? resolveDevicePreset();
  const sceneInput = lowerSwiftUIProjectScene(runtime, payload, device);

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

  const restoreMeasurer = await installSkiaTextMeasurer();
  let renderResult: SkiaRenderResult;
  try {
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
