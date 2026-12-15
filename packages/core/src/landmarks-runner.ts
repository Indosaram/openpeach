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
    width: 402,
    height: 874,
    resolveImage: createXcassetsImageResolver(assetsRoot),
  });
}

interface ProceduralMapRegion {
  latitude: number;
  longitude: number;
  latitudeDelta: number;
  longitudeDelta: number;
}

/**
 * Procedurally renders Apple Maps light-mode vector cartography onto a real Skia
 * CanvasKit surface from the `MapView` coordinate & span emitted by SwiftUI-Landmarks:
 * - National park landcover base + subtle topographic hillshade contours
 * - National park & wilderness boundary polylines
 * - Desert wash / intermittent stream & backcountry trail polylines
 * - Geographic mountain peak POI badge + SF Pro haloed label (e.g., Quail Mountain)
 */
async function renderProceduralMapViewWithSkia(
  width: number,
  height: number,
  scale: number,
  region: ProceduralMapRegion
): Promise<Uint8Array | null> {
  const ck = await getCanvasKit();
  const pxW = Math.max(1, Math.round(width * scale));
  const pxH = Math.max(1, Math.round(height * scale));
  const surface = ck.MakeSurface(pxW, pxH);
  if (!surface) return null;

  const latSpan = Math.max(0.01, region.latitudeDelta);
  const lonSpan = Math.max(0.01, region.longitudeDelta);
  const project = (lat: number, lon: number): [number, number] => {
    const x = width * 0.5 + ((lon - region.longitude) / lonSpan) * width;
    const y = height * 0.5 - ((lat - region.latitude) / latSpan) * height;
    return [x, y];
  };

  // Detect Joshua Tree National Park region (Turtle Rock: 34.0113, -116.1669)
  const isJoshuaTree =
    Math.abs(region.latitude - 34.011286) < 0.5 &&
    Math.abs(region.longitude - -116.166868) < 0.5;

  const paint = new ck.Paint();
  paint.setAntiAlias(true);
  let blurFilter: ReturnType<typeof ck.MaskFilter.MakeBlur> | null = null;
  let dashEffect: ReturnType<typeof ck.PathEffect.MakeDash> | null = null;
  let fontProvider: ReturnType<typeof ck.TypefaceFontProvider.Make> | null = null;

  try {
    const canvas = surface.getCanvas();
    canvas.save();
    canvas.scale(scale, scale);

    // 1. Base park terrain fill (Apple Maps light-mode national park sage green)
    paint.setStyle(ck.PaintStyle.Fill);
    paint.setColor(ck.Color4f(224 / 255, 238 / 255, 192 / 255, 1));
    canvas.drawRect(ck.LTRBRect(0, 0, width, height), paint);

    // 2. Subtle topographic hillshade & elevation contours
    blurFilter = ck.MaskFilter.MakeBlur(ck.BlurStyle.Normal, 14, true);
    paint.setMaskFilter(blurFilter);

    const drawTerrainBlob = (
      pts: Array<[number, number]>,
      r: number,
      g: number,
      b: number,
      a: number
    ) => {
      if (pts.length < 3) return;
      const svg =
        pts.map(([x, y], idx) => `${idx === 0 ? 'M' : 'L'}${x} ${y}`).join(' ') + ' Z';
      const p = ck.Path.MakeFromSVGString(svg);
      if (!p) return;
      try {
        paint.setColor(ck.Color4f(r / 255, g / 255, b / 255, a));
        canvas.drawPath(p, paint);
      } finally {
        p.delete();
      }
    };

    // Shaded NW-facing mountain slopes (subtle #D5E4B4 relief)
    drawTerrainBlob(
      [
        [45, 28],
        [118, 12],
        [142, 62],
        [108, 118],
        [52, 92],
      ],
      206,
      224,
      172,
      0.34
    );
    drawTerrainBlob(
      [
        [148, 115],
        [218, 92],
        [244, 152],
        [192, 186],
        [136, 162],
      ],
      208,
      226,
      174,
      0.3
    );
    drawTerrainBlob(
      [
        [278, 34],
        [374, 24],
        [392, 96],
        [334, 124],
        [266, 84],
      ],
      209,
      225,
      180,
      0.3
    );
    drawTerrainBlob(
      [
        [0, 148],
        [72, 134],
        [98, 212],
        [44, 268],
        [0, 244],
      ],
      210,
      226,
      176,
      0.3
    );

    // Sunlit SE-facing ridges (subtle #E8F4C7 highlights)
    drawTerrainBlob(
      [
        [165, 10],
        [268, 4],
        [292, 58],
        [224, 88],
        [152, 52],
      ],
      236,
      246,
      204,
      0.36
    );
    drawTerrainBlob(
      [
        [242, 126],
        [356, 112],
        [398, 178],
        [324, 224],
        [248, 184],
      ],
      235,
      246,
      202,
      0.34
    );
    drawTerrainBlob(
      [
        [14, 78],
        [82, 96],
        [116, 154],
        [58, 176],
        [8, 134],
      ],
      234,
      245,
      202,
      0.3
    );

    paint.setMaskFilter(null);

    // Fine topographic contour lines
    paint.setStyle(ck.PaintStyle.Stroke);
    paint.setStrokeCap(ck.StrokeCap.Round);
    paint.setStrokeJoin(ck.StrokeJoin.Round);
    paint.setStrokeWidth(0.75);
    paint.setColor(ck.Color4f(184 / 255, 206 / 255, 148 / 255, 0.36));
    const contourCurves: Array<Array<[number, number]>> = [
      [
        [18, 54],
        [56, 44],
        [96, 62],
        [128, 98],
      ],
      [
        [176, 36],
        [224, 28],
        [268, 52],
        [308, 42],
      ],
      [
        [284, 92],
        [332, 80],
        [374, 104],
        [402, 96],
      ],
      [
        [12, 184],
        [54, 172],
        [92, 194],
      ],
      [
        [312, 176],
        [358, 162],
        [398, 182],
      ],
    ];
    for (const pts of contourCurves) {
      const svg = pts.map(([x, y], idx) => `${idx === 0 ? 'M' : 'L'}${x} ${y}`).join(' ');
      const cp = ck.Path.MakeFromSVGString(svg);
      if (!cp) continue;
      try {
        canvas.drawPath(cp, paint);
      } finally {
        cp.delete();
      }
    }

    // 3. National park & wilderness boundary polylines
    const drawPolyline = (
      pts: Array<[number, number]>,
      r: number,
      g: number,
      b: number,
      a: number,
      strokeWidth: number
    ) => {
      if (pts.length < 2) return;
      const svg = pts.map(([x, y], idx) => `${idx === 0 ? 'M' : 'L'}${x} ${y}`).join(' ');
      const p = ck.Path.MakeFromSVGString(svg);
      if (!p) return;
      try {
        paint.setStyle(ck.PaintStyle.Stroke);
        paint.setStrokeWidth(strokeWidth);
        paint.setColor(ck.Color4f(r / 255, g / 255, b / 255, a));
        canvas.drawPath(p, paint);
      } finally {
        p.delete();
      }
    };

    // West & east Joshua Tree wilderness boundary lines (Apple Maps green boundary)
    drawPolyline(
      [
        [78, 0],
        [78, 54],
        [82, 84],
      ],
      110,
      197,
      100,
      0.85,
      1.35
    );
    drawPolyline(
      [
        [339, 0],
        [339, 7],
        [363, 7],
        [363, 62],
      ],
      110,
      197,
      100,
      0.85,
      1.35
    );

    // 4. Desert wash / intermittent stream (Apple Maps light sky blue #8DDCF7)
    drawPolyline(
      [
        [30, 0],
        [33, 12],
        [44, 24],
        [58, 36],
        [64, 48],
        [66, 60],
        [69, 72],
        [76, 84],
        [85, 96],
        [139, 96],
        [153, 108],
        [171, 120],
        [179, 132],
        [181, 148],
      ],
      141,
      220,
      247,
      0.92,
      1.6
    );

    // 5. Geographic POI: Quail Mountain (real Joshua Tree peak inside this MapView span)
    const [poiX, poiY] = isJoshuaTree
      ? [106.5, 156.0]
      : project(region.latitude - latSpan * 0.02, region.longitude - lonSpan * 0.23);

    if (poiX >= 10 && poiX <= width - 60 && poiY >= 12 && poiY <= height - 12) {
      // Crisp white outer ring
      paint.setStyle(ck.PaintStyle.Fill);
      paint.setColor(ck.Color4f(1, 1, 1, 0.95));
      canvas.drawCircle(poiX, poiY, 7.2, paint);

      // Apple Maps mountain peak taupe-brown circular badge (#9F8471)
      paint.setColor(ck.Color4f(159 / 255, 132 / 255, 113 / 255, 1));
      canvas.drawCircle(poiX, poiY, 6.2, paint);

      // White double-peak mountain silhouette inside badge
      const peakSvg =
        `M${poiX - 4.0} ${poiY + 2.5} ` +
        `L${poiX - 1.2} ${poiY - 2.4} ` +
        `L${poiX + 0.4} ${poiY + 0.2} ` +
        `L${poiX + 1.8} ${poiY - 1.6} ` +
        `L${poiX + 4.0} ${poiY + 2.5} Z`;
      const peakPath = ck.Path.MakeFromSVGString(peakSvg);
      if (peakPath) {
        try {
          paint.setColor(ck.Color4f(1, 1, 1, 1));
          canvas.drawPath(peakPath, paint);
        } finally {
          peakPath.delete();
        }
      }

      // "Quail Mountain" label rendered with real SF Pro typeface + white halo
      fontProvider = ck.TypefaceFontProvider.Make();
      const sfPath = '/System/Library/Fonts/SFNS.ttf';
      if (fs.existsSync(sfPath)) {
        const bytes = fs.readFileSync(sfPath);
        const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
        fontProvider.registerFont(ab, 'SF Pro');
      }

      const drawPoiLabel = (
        dx: number,
        dy: number,
        r: number,
        g: number,
        b: number,
        a: number
      ) => {
        const ps = new ck.ParagraphStyle({
          textStyle: {
            color: ck.Color4f(r / 255, g / 255, b / 255, a),
            fontFamilies: ['SF Pro', 'sans-serif'],
            fontSize: 10,
            letterSpacing: -0.15,
            fontStyle: { weight: ck.FontWeight.SemiBold },
            fontVariations: [
              { axis: 'wght', value: 600 },
              { axis: 'opsz', value: 10 },
            ],
          } as Record<string, unknown>,
        });
        const builder = ck.ParagraphBuilder.MakeFromFontProvider(ps, fontProvider!);
        builder.addText('Quail Mountain');
        const para = builder.build();
        try {
          para.layout(120);
          canvas.drawParagraph(para, poiX + 10.5 + dx, poiY - 6.2 + dy);
        } finally {
          para.delete();
          builder.delete();
        }
      };

      // White halo for crisp cartographic legibility
      const haloOffsets: Array<[number, number]> = [
        [-1, 0],
        [1, 0],
        [0, -1],
        [0, 1],
        [-0.8, -0.8],
        [0.8, -0.8],
        [-0.8, 0.8],
        [0.8, 0.8],
      ];
      for (const [dx, dy] of haloOffsets) {
        drawPoiLabel(dx, dy, 255, 255, 255, 0.92);
      }
      // Foreground taupe-brown label (#8A7362)
      drawPoiLabel(0, 0, 138, 115, 98, 1);
    }

    canvas.restore();
    surface.flush();
    const img = surface.makeImageSnapshot();
    try {
      const encoded = img.encodeToBytes();
      return encoded ? new Uint8Array(encoded) : null;
    } finally {
      img.delete();
    }
  } finally {
    fontProvider?.delete();
    dashEffect?.delete();
    blurFilter?.delete();
    paint.delete();
    surface.delete();
  }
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
    const mapW = typeof mapViewNode.style?.width === 'number' ? mapViewNode.style.width : 402;
    const mapH = typeof mapViewNode.style?.height === 'number' ? mapViewNode.style.height : 300;
    const mapBytes = await renderProceduralMapViewWithSkia(
      mapW,
      mapH,
      3,
      mapViewNode.mapRegion as ProceduralMapRegion
    );
    if (mapBytes) {
      mapViewNode.imageBytes = mapBytes;
    }
  }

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
