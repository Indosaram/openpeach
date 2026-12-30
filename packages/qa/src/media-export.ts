/**
 * @openpeach/qa — Media/Video Export, Cropped/Isolated Screenshots & App Store Batch Composer
 *
 * Pure TypeScript + CanvasKit/Skia + optional local `ffmpeg` (zero new npm deps):
 * 1. `exportOprecToMedia`: renders `.oprec` JSONL recordings (or SceneNode snapshots)
 *    via `renderSceneWithSkia` into PNG frame sequences (`frames`, zero external tools),
 *    or MP4 (`libx264`), WebM (`libvpx-vp9`), and palette-optimized GIF via `ffmpeg`.
 * 2. `captureCroppedScreenshot` & `captureIsolatedLayers`: pure Skia/CanvasKit cropping
 *    by `--area x,y,w,h`, `--id <testID>`, or `--text <text>`, `--no-shell` / `--shell-only`
 *    chrome rendering, and true SceneTree re-render layer isolation (`full.png`,
 *    `background-without-layers.png`, `<id>.png`, `manifest.json`).
 * 3. `parseAppStorePlanYaml`, `composeAppStoreScreenshot`, `runAppStoreScreenshotPlan`:
 *    batch App Store / Play Store marketing screenshot composer with size, background,
 *    text, and device pose presets + `--capture-only` / `--compose-only` workflows.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Canvas, CanvasKit, Image as SkImage, Paint, Paragraph, ParagraphBuilder, Shader, Surface, TypefaceFontProvider } from 'canvaskit-wasm';
import {
  computeLayout,
  getVisualRectInScene,
  type LayoutNode,
  type Rect,
  type SceneNode,
  type SceneNodeInput,
} from '../../core/src/scene.ts';
import {
  decodePngToRgba,
  encodeRgbaToPng,
  getCanvasKit,
  getSkiaFontProvider,
  parseColorRGBA,
  renderSceneWithSkia,
  type SkiaRenderOptions,
} from '../../core/src/skia-renderer.ts';
import { resolveDevicePreset, type DevicePreset, type DevicePresetId } from '../../core/src/device-presets.ts';
import type { ColorScheme } from '../../core/src/theme-tokens.ts';
import {
  SceneRecorder,
  type OprecRecording,
} from '../../streaming/src/recorder.ts';
import {
  applySceneDiff,
  type SerializableSceneNode,
} from '../../streaming/src/protocol.ts';

// ============================================================================
// 1. Shared Scene Normalization & Errors
// ============================================================================

export class FfmpegNotFoundError extends Error {
  readonly requestedFormat: string;

  constructor(requestedFormat: string) {
    super(
      `ffmpeg is required to export "${requestedFormat}" media, but was not found in PATH. ` +
        `Install ffmpeg (e.g. "brew install ffmpeg" on macOS or "apt-get install ffmpeg" on Linux) ` +
        `or use format: "frames" for zero-dependency PNG frame sequence export.`
    );
    this.name = 'FfmpegNotFoundError';
    this.requestedFormat = requestedFormat;
  }
}

export type SceneSnapshotInput = LayoutNode | SceneNodeInput | SerializableSceneNode;

function hasLayoutRects(node: unknown): node is LayoutNode {
  if (!node || typeof node !== 'object') return false;
  const n = node as Record<string, unknown>;
  const mr = n.modelRect as Record<string, unknown> | undefined;
  return Boolean(
    mr &&
      typeof mr.x === 'number' &&
      typeof mr.y === 'number' &&
      typeof mr.width === 'number' &&
      typeof mr.height === 'number'
  );
}

function hydrateLayoutTree(raw: any): LayoutNode {
  const modelRect: Rect = raw.modelRect ?? { x: 0, y: 0, width: 0, height: 0 };
  const presentationRect: Rect = raw.presentationRect ?? { ...modelRect };
  const tr = raw.presentationTransform ?? {};
  const presentationTransform = {
    translateX: typeof tr.translateX === 'number' ? tr.translateX : 0,
    translateY: typeof tr.translateY === 'number' ? tr.translateY : 0,
    scale: typeof tr.scale === 'number' ? tr.scale : 1,
    scaleX: typeof tr.scaleX === 'number' ? tr.scaleX : typeof tr.scale === 'number' ? tr.scale : 1,
    scaleY: typeof tr.scaleY === 'number' ? tr.scaleY : typeof tr.scale === 'number' ? tr.scale : 1,
    rotate: typeof tr.rotate === 'number' ? tr.rotate : 0,
    anchorX: typeof tr.anchorX === 'number' ? tr.anchorX : 0.5,
    anchorY: typeof tr.anchorY === 'number' ? tr.anchorY : 0.5,
    opacity: typeof tr.opacity === 'number' ? tr.opacity : 1,
  };
  const children = Array.isArray(raw.children) ? raw.children.map((c: any) => hydrateLayoutTree(c)) : [];
  return {
    ...raw,
    style: raw.style ? { ...raw.style } : {},
    modelRect: { ...modelRect },
    presentationRect: { ...presentationRect },
    presentationTransform,
    children,
  } as LayoutNode;
}

/**
 * Normalizes a `LayoutNode`, `SerializableSceneNode`, or raw `SceneNodeInput`
 * into a fully laid-out `LayoutNode` ready for `renderSceneWithSkia`.
 */
export function normalizeSceneToLayoutNode(
  scene: SceneSnapshotInput,
  viewport: { width: number; height: number }
): LayoutNode {
  if (hasLayoutRects(scene)) {
    return hydrateLayoutTree(scene);
  }
  return computeLayout(scene as SceneNodeInput, {
    x: 0,
    y: 0,
    width: viewport.width,
    height: viewport.height,
  });
}

function resolveViewport(options: {
  device?: DevicePresetId | DevicePreset;
  width?: number;
  height?: number;
  scale?: number;
  scene?: SceneSnapshotInput;
}): { width: number; height: number; scale: number; preset: DevicePreset } {
  const preset = resolveDevicePreset(options.device);
  const sceneRect =
    options.scene && hasLayoutRects(options.scene) ? options.scene.modelRect : undefined;
  const width =
    options.width ??
    (options.device !== undefined ? preset.width : sceneRect && sceneRect.width > 0 ? sceneRect.width : preset.width);
  const height =
    options.height ??
    (options.device !== undefined ? preset.height : sceneRect && sceneRect.height > 0 ? sceneRect.height : preset.height);
  const scale = options.scale ?? preset.scale;
  return { width, height, scale, preset };
}

/**
 * Selects `targetCount` evenly-spaced indices across `[0, totalCount - 1]`.
 */
export function sampleFrameIndices(totalCount: number, targetCount?: number): number[] {
  if (totalCount <= 0) return [];
  if (targetCount === undefined || targetCount <= 0 || targetCount >= totalCount) {
    return Array.from({ length: totalCount }, (_, i) => i);
  }
  if (targetCount === 1) return [0];
  const indices: number[] = [];
  for (let i = 0; i < targetCount; i++) {
    const idx = Math.round((i * (totalCount - 1)) / (targetCount - 1));
    indices.push(idx);
  }
  return indices;
}

// ============================================================================
// 2. Video / GIF / Frame Sequence Export (`exportOprecToMedia`)
// ============================================================================

export type MediaExportFormat = 'frames' | 'mp4' | 'webm' | 'gif';

export type OprecMediaSource =
  | string
  | OprecRecording
  | readonly SceneSnapshotInput[];

export interface ExportOprecToMediaOptions {
  format: MediaExportFormat;
  /** Output directory (when format === 'frames') or output media file path (mp4/webm/gif). */
  outPath: string;
  /** Target frame rate for mp4/webm/gif (default: 30 for video, 15 for gif). */
  fps?: number;
  /** Number of evenly-spaced frames to export (default: all frames). */
  frameCount?: number;
  device?: DevicePresetId | DevicePreset;
  width?: number;
  height?: number;
  scale?: number;
  backgroundColor?: string;
  colorScheme?: ColorScheme;
  /** Override path to ffmpeg binary; pass `null` or `''` to simulate missing ffmpeg in tests. */
  ffmpegPath?: string | null;
  /** Keep intermediate rendered PNG frames in a sibling directory when encoding video/gif. */
  keepTempFrames?: boolean;
}

export interface MediaExportResult {
  format: MediaExportFormat;
  outputPath: string;
  framePaths?: string[];
  frameCount: number;
  width: number;
  height: number;
  scale: number;
  fps: number;
  durationMs: number;
  bytes: number;
}

interface ExtractedFrame {
  scene: SceneSnapshotInput;
  timestampMs: number;
}

export function loadFramesFromSource(source: OprecMediaSource): {
  frames: ExtractedFrame[];
  profile?: string;
} {
  if (Array.isArray(source)) {
    const frames = source.map((scene, idx) => ({
      scene,
      timestampMs: idx * 33.333,
    }));
    return { frames };
  }

  let recording: OprecRecording;
  if (typeof source === 'string') {
    const looksLikeJsonl = source.trimStart().startsWith('{');
    if (looksLikeJsonl) {
      recording = SceneRecorder.parseJSONL(source);
    } else {
      if (!fs.existsSync(source)) {
        throw new Error(`exportOprecToMedia: .oprec file not found: ${source}`);
      }
      recording = SceneRecorder.parseJSONL(fs.readFileSync(source, 'utf8'));
    }
  } else {
    recording = source as OprecRecording;
  }

  // Single O(N) forward replay: applySceneDiff is strictly copy-on-write
  // (never mutates prevScene, and resets from fullScene on keyframes), so
  // previously pushed frames remain intact without re-cloning per commit.
  const commits = recording.commits;
  const frames: ExtractedFrame[] = [];
  let scene: SerializableSceneNode | null = null;
  for (let i = 0; i < commits.length; i++) {
    const commit = commits[i]!;
    scene = applySceneDiff(scene, commit.diff);
    if (scene) {
      frames.push({
        scene,
        timestampMs: commit.timestampMs,
      });
    }
  }
  return { frames, profile: recording.header?.profile };
}

function resolveFfmpegBinary(override: string | null | undefined): string {
  if (override === null || override === '') {
    return '';
  }
  if (typeof override === 'string') {
    return fs.existsSync(override) ? override : Bun.which(override) ?? '';
  }
  return Bun.which('ffmpeg') ?? '';
}

function buildFfmpegEncodeArgs(
  format: Exclude<MediaExportFormat, 'frames'>,
  inputPattern: string,
  outPath: string,
  fps: number
): string[] {
  if (format === 'mp4') {
    return [
      '-y',
      '-framerate',
      String(fps),
      '-i',
      inputPattern,
      '-vf',
      'pad=ceil(iw/2)*2:ceil(ih/2)*2',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-movflags',
      '+faststart',
      outPath,
    ];
  }
  if (format === 'webm') {
    return [
      '-y',
      '-framerate',
      String(fps),
      '-i',
      inputPattern,
      '-c:v',
      'libvpx-vp9',
      '-pix_fmt',
      'yuv420p',
      '-b:v',
      '0',
      '-crf',
      '32',
      outPath,
    ];
  }
  // High-quality GIF via two-stage palettegen + paletteuse filter graph
  return [
    '-y',
    '-framerate',
    String(fps),
    '-i',
    inputPattern,
    '-vf',
    'split[s0][s1];[s0]palettegen=stats_mode=diff[p];[s1][p]paletteuse=dither=bayer:bayer_scale=5',
    outPath,
  ];
}

/**
 * Exports an `.oprec` JSONL file, parsed `OprecRecording`, or array of `SceneNode`
 * snapshots into a PNG frame sequence (`frames`) or encoded `mp4` / `webm` / `gif` video.
 */
export async function exportOprecToMedia(
  source: OprecMediaSource,
  options: ExportOprecToMediaOptions
): Promise<MediaExportResult> {
  const { format, outPath } = options;
  const fps = Math.max(1, Math.min(120, Math.round(options.fps ?? (format === 'gif' ? 15 : 30))));

  let ffmpegBin = '';
  if (format !== 'frames') {
    ffmpegBin = resolveFfmpegBinary(options.ffmpegPath);
    if (!ffmpegBin) {
      throw new FfmpegNotFoundError(format);
    }
  }

  const { frames, profile } = loadFramesFromSource(source);
  if (frames.length === 0) {
    throw new Error('exportOprecToMedia: source contains zero renderable frames');
  }

  const indices = sampleFrameIndices(frames.length, options.frameCount);
  const selected = indices.map((i) => frames[i]!);
  const firstScene = selected[0]!.scene;

  const deviceOpt =
    options.device ??
    (profile && typeof profile === 'string'
      ? (profile as DevicePresetId)
      : undefined);
  let viewport: { width: number; height: number; scale: number; preset: DevicePreset };
  try {
    viewport = resolveViewport({
      device: deviceOpt,
      width: options.width,
      height: options.height,
      scale: options.scale,
      scene: firstScene,
    });
  } catch {
    viewport = resolveViewport({
      width: options.width,
      height: options.height,
      scale: options.scale,
      scene: firstScene,
    });
  }

  const absOut = path.resolve(outPath);
  const renderOpts: SkiaRenderOptions = {
    width: viewport.width,
    height: viewport.height,
    scale: viewport.scale,
    backgroundColor: options.backgroundColor,
    colorScheme: options.colorScheme,
    encodePng: true,
  };

  const firstTs = selected[0]!.timestampMs;
  const lastTs = selected[selected.length - 1]!.timestampMs;
  const durationMs =
    lastTs > firstTs
      ? Math.round(lastTs - firstTs)
      : Math.round((selected.length / fps) * 1000);

  if (format === 'frames') {
    fs.mkdirSync(absOut, { recursive: true });
    const framePaths: string[] = [];
    let totalBytes = 0;
    let pixelWidth = Math.round(viewport.width * viewport.scale);
    let pixelHeight = Math.round(viewport.height * viewport.scale);

    for (let i = 0; i < selected.length; i++) {
      const layout = normalizeSceneToLayoutNode(selected[i]!.scene, viewport);
      const rendered = await renderSceneWithSkia(layout, renderOpts);
      pixelWidth = rendered.width;
      pixelHeight = rendered.height;
      const fileName = `frame-${String(i + 1).padStart(4, '0')}.png`;
      const frameFile = path.join(absOut, fileName);
      fs.writeFileSync(frameFile, rendered.png);
      framePaths.push(frameFile);
      totalBytes += rendered.png.byteLength;
    }

    return {
      format,
      outputPath: absOut,
      framePaths,
      frameCount: framePaths.length,
      width: pixelWidth,
      height: pixelHeight,
      scale: viewport.scale,
      fps,
      durationMs,
      bytes: totalBytes,
    };
  }

  // Video / GIF encoding via ffmpeg
  fs.mkdirSync(path.dirname(absOut), { recursive: true });
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-media-export-'));
  let pixelWidth = Math.round(viewport.width * viewport.scale);
  let pixelHeight = Math.round(viewport.height * viewport.scale);
  const framePaths: string[] = [];

  try {
    for (let i = 0; i < selected.length; i++) {
      const layout = normalizeSceneToLayoutNode(selected[i]!.scene, viewport);
      const rendered = await renderSceneWithSkia(layout, renderOpts);
      pixelWidth = rendered.width;
      pixelHeight = rendered.height;
      const frameFile = path.join(tempDir, `frame-${String(i + 1).padStart(6, '0')}.png`);
      fs.writeFileSync(frameFile, rendered.png);
      framePaths.push(frameFile);
    }

    const inputPattern = path.join(tempDir, 'frame-%06d.png');
    const ffmpegArgs = buildFfmpegEncodeArgs(format, inputPattern, absOut, fps);
    const proc = Bun.spawnSync([ffmpegBin, ...ffmpegArgs], {
      stdout: 'pipe',
      stderr: 'pipe',
      timeout: 120_000,
    });

    if (proc.exitCode !== 0) {
      const stderr = proc.stderr.toString('utf8').trim();
      throw new Error(
        `ffmpeg failed encoding ${format} (exit ${proc.exitCode}): ${stderr.slice(-600)}`
      );
    }

    const stat = fs.statSync(absOut);
    return {
      format,
      outputPath: absOut,
      ...(options.keepTempFrames ? { framePaths } : {}),
      frameCount: selected.length,
      width: pixelWidth,
      height: pixelHeight,
      scale: viewport.scale,
      fps,
      durationMs,
      bytes: stat.size,
    };
  } finally {
    if (!options.keepTempFrames) {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  }
}

// ============================================================================
// 3. Advanced Screenshot Capture (`captureCroppedScreenshot`, `captureIsolatedLayers`)
// ============================================================================

export interface CropArea {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface CroppedScreenshotOptions {
  /** Crop region in logical device points (object or "x,y,w,h" string). */
  area?: CropArea | string;
  /** Crop tightly to the node matching this `testID`. */
  id?: string;
  /** Crop tightly to the first node whose `text` / `accessibilityLabel` / `placeholder` contains this string. */
  text?: string;
  /** Extra padding in logical device points around `--id` / `--text` crop bounds (default: 0). */
  padding?: number;
  /** Exclude device shell/chrome bezel framing (default: true). */
  noShell?: boolean;
  /** Render ONLY the device shell chrome overlay on a transparent canvas. */
  shellOnly?: boolean;
  /** Include machined device shell bezel around the scene (ignored when `noShell` is true). */
  includeShell?: boolean;
  device?: DevicePresetId | DevicePreset;
  width?: number;
  height?: number;
  scale?: number;
  backgroundColor?: string;
  colorScheme?: ColorScheme;
  outPath?: string;
}

export interface CroppedScreenshotResult {
  png: Uint8Array;
  rgba: Uint8Array;
  width: number;
  height: number;
  scale: number;
  logicalRect: Rect;
  physicalRect: Rect;
  matchedBy: 'full' | 'area' | 'id' | 'text' | 'shell-only';
  matchedTestID?: string;
  outputPath?: string;
}

/**
 * Parses a `"x,y,w,h"` crop area specification string into a validated `CropArea`.
 */
export function parseCropArea(spec: string | CropArea): CropArea {
  if (typeof spec !== 'string') {
    const { x, y, width, height } = spec;
    if (![x, y, width, height].every((v) => typeof v === 'number' && Number.isFinite(v))) {
      throw new Error('Invalid crop area: x, y, width, height must be finite numbers');
    }
    if (width <= 0 || height <= 0) {
      throw new Error(`Invalid crop area: width (${width}) and height (${height}) must be > 0`);
    }
    return { x, y, width, height };
  }

  const parts = spec.split(',').map((p) => Number(p.trim()));
  if (parts.length !== 4 || !parts.every((v) => Number.isFinite(v))) {
    throw new Error(`Invalid --area "${spec}": expected "x,y,w,h" numeric coordinates`);
  }
  const [x, y, width, height] = parts as [number, number, number, number];
  if (width <= 0 || height <= 0) {
    throw new Error(`Invalid --area "${spec}": width and height must be positive`);
  }
  return { x, y, width, height };
}

function findNodeWithVisualRect(
  root: LayoutNode,
  predicate: (node: LayoutNode) => boolean
): { node: LayoutNode; rect: Rect } | null {
  const stack: LayoutNode[] = [root];
  while (stack.length > 0) {
    const cur = stack.shift()!;
    if (predicate(cur)) {
      const rect = getVisualRectInScene(root, cur) ?? cur.presentationRect ?? cur.modelRect;
      return { node: cur, rect };
    }
    if (cur.children && cur.children.length > 0) {
      stack.push(...cur.children);
    }
  }
  return null;
}

function cropRgbaRect(
  srcRgba: Uint8Array,
  srcWidth: number,
  srcHeight: number,
  rect: Rect
): { rgba: Uint8Array; width: number; height: number; clampedRect: Rect } {
  const x1 = Math.max(0, Math.floor(rect.x));
  const y1 = Math.max(0, Math.floor(rect.y));
  const x2 = Math.min(srcWidth, Math.ceil(rect.x + rect.width));
  const y2 = Math.min(srcHeight, Math.ceil(rect.y + rect.height));
  if (x2 <= x1 || y2 <= y1) {
    throw new Error(
      `cropRgbaRect: requested crop region (${rect.x}, ${rect.y}, ${rect.width}x${rect.height}) lies outside image bounds (${srcWidth}x${srcHeight})`
    );
  }
  const outW = x2 - x1;
  const outH = y2 - y1;
  const out = new Uint8Array(outW * outH * 4);

  for (let row = 0; row < outH; row++) {
    const srcOffset = ((y1 + row) * srcWidth + x1) * 4;
    const dstOffset = row * outW * 4;
    out.set(srcRgba.subarray(srcOffset, srcOffset + outW * 4), dstOffset);
  }

  return {
    rgba: out,
    width: outW,
    height: outH,
    clampedRect: { x: x1, y: y1, width: outW, height: outH },
  };
}

/**
 * Draws a clean machined device shell bezel (outer rim, Dynamic Island or punch-hole camera,
 * and home indicator pill) onto a CanvasKit canvas.
 */
function drawDeviceShellChrome(
  ck: CanvasKit,
  canvas: Canvas,
  screenX: number,
  screenY: number,
  screenW: number,
  screenH: number,
  platform: 'ios' | 'android',
  bezelPx: number,
  cornerRadiusPx: number,
  opts: { fillScreenBacking?: boolean; screenImage?: SkImage | null }
): void {
  const outerX = screenX - bezelPx;
  const outerY = screenY - bezelPx;
  const outerW = screenW + bezelPx * 2;
  const outerH = screenH + bezelPx * 2;
  const outerR = cornerRadiusPx + bezelPx;

  const framePaint = new ck.Paint();
  const rimPaint = new ck.Paint();
  const innerScreenPaint = new ck.Paint();
  const cutoutPaint = new ck.Paint();
  const indicatorPaint = new ck.Paint();
  const clearPaint = new ck.Paint();

  try {
    framePaint.setAntiAlias(true);
    framePaint.setStyle(ck.PaintStyle.Fill);
    framePaint.setColor(ck.Color4f(0.08, 0.09, 0.11, 1));

    rimPaint.setAntiAlias(true);
    rimPaint.setStyle(ck.PaintStyle.Stroke);
    rimPaint.setStrokeWidth(Math.max(2, bezelPx * 0.22));
    rimPaint.setColor(ck.Color4f(0.55, 0.58, 0.64, 0.75));

    const outerRRect = ck.RRectXY(ck.LTRBRect(outerX, outerY, outerX + outerW, outerY + outerH), outerR, outerR);
    const screenRRect = ck.RRectXY(ck.LTRBRect(screenX, screenY, screenX + screenW, screenY + screenH), cornerRadiusPx, cornerRadiusPx);

    if (opts.fillScreenBacking === false && !opts.screenImage) {
      // Shell-only mode: draw bezel ring with transparent center cutout
      canvas.save();
      canvas.clipRRect(screenRRect, ck.ClipOp.Difference, true);
      canvas.drawRRect(outerRRect, framePaint);
      canvas.restore();
      canvas.drawRRect(outerRRect, rimPaint);
    } else {
      canvas.drawRRect(outerRRect, framePaint);
      canvas.drawRRect(outerRRect, rimPaint);

      canvas.save();
      canvas.clipRRect(screenRRect, ck.ClipOp.Intersect, true);
      if (opts.screenImage) {
        const srcRect = ck.LTRBRect(0, 0, opts.screenImage.width(), opts.screenImage.height());
        const dstRect = ck.LTRBRect(screenX, screenY, screenX + screenW, screenY + screenH);
        innerScreenPaint.setAntiAlias(true);
        if (typeof (canvas as unknown as Record<string, unknown>).drawImageRectOptions === 'function') {
          (canvas as unknown as {
            drawImageRectOptions: (
              img: SkImage,
              src: Float32Array,
              dst: Float32Array,
              fm: unknown,
              mm: unknown,
              p: Paint
            ) => void;
          }).drawImageRectOptions(
            opts.screenImage,
            srcRect,
            dstRect,
            ck.FilterMode.Linear,
            ck.MipmapMode.Linear,
            innerScreenPaint
          );
        } else {
          canvas.drawImageRect(opts.screenImage, srcRect, dstRect, innerScreenPaint);
        }
      } else {
        innerScreenPaint.setColor(ck.Color4f(0.04, 0.05, 0.07, 1));
        canvas.drawRRect(screenRRect, innerScreenPaint);
      }
      canvas.restore();
    }

    // Dynamic Island (iOS phone) or camera punch hole (Android)
    cutoutPaint.setAntiAlias(true);
    cutoutPaint.setStyle(ck.PaintStyle.Fill);
    cutoutPaint.setColor(ck.Color4f(0.02, 0.02, 0.03, 0.96));

    const aspect = screenH / Math.max(1, screenW);
    if (platform === 'ios' && aspect > 1.65) {
      const islandW = screenW * 0.3;
      const islandH = Math.max(12, screenW * 0.088);
      const islandX = screenX + (screenW - islandW) / 2;
      const islandY = screenY + screenW * 0.032;
      canvas.drawRRect(
        ck.RRectXY(ck.LTRBRect(islandX, islandY, islandX + islandW, islandY + islandH), islandH / 2, islandH / 2),
        cutoutPaint
      );
    } else if (platform === 'android') {
      const dotR = Math.max(6, screenW * 0.02);
      canvas.drawCircle(screenX + screenW / 2, screenY + screenW * 0.055, dotR, cutoutPaint);
    }

    // Home indicator pill
    indicatorPaint.setAntiAlias(true);
    indicatorPaint.setColor(ck.Color4f(0.75, 0.77, 0.82, 0.55));
    const pillW = screenW * 0.34;
    const pillH = Math.max(4, screenW * 0.012);
    const pillX = screenX + (screenW - pillW) / 2;
    const pillY = screenY + screenH - pillH * 2.6;
    canvas.drawRRect(
      ck.RRectXY(ck.LTRBRect(pillX, pillY, pillX + pillW, pillY + pillH), pillH / 2, pillH / 2),
      indicatorPaint
    );
  } finally {
    framePaint.delete();
    rimPaint.delete();
    innerScreenPaint.delete();
    cutoutPaint.delete();
    indicatorPaint.delete();
    clearPaint.delete();
  }
}

async function renderShellSurface(
  widthPx: number,
  heightPx: number,
  platform: 'ios' | 'android',
  screenPng?: Uint8Array
): Promise<{ png: Uint8Array; rgba: Uint8Array; width: number; height: number }> {
  const ck = await getCanvasKit();
  const bezelPx = Math.max(10, Math.round(Math.min(widthPx, heightPx) * 0.032));
  const totalW = widthPx + bezelPx * 2;
  const totalH = heightPx + bezelPx * 2;
  const cornerRadiusPx = Math.round(Math.min(widthPx, heightPx) * 0.11);

  let surface: Surface | null = null;
  let screenImg: SkImage | null = null;
  let snapshot: SkImage | null = null;

  try {
    surface = ck.MakeSurface(totalW, totalH);
    if (!surface) throw new Error(`CanvasKit.MakeSurface(${totalW}, ${totalH}) returned null`);
    const canvas = surface.getCanvas();
    canvas.clear(ck.Color4f(0, 0, 0, 0));

    if (screenPng) {
      screenImg = ck.MakeImageFromEncoded(screenPng);
    }

    drawDeviceShellChrome(
      ck,
      canvas,
      bezelPx,
      bezelPx,
      widthPx,
      heightPx,
      platform,
      bezelPx,
      cornerRadiusPx,
      { fillScreenBacking: Boolean(screenImg), screenImage: screenImg }
    );

    surface.flush();
    snapshot = surface.makeImageSnapshot();
    if (!snapshot) throw new Error('renderShellSurface: makeImageSnapshot returned null');
    const rawPixels = snapshot.readPixels(0, 0, {
      width: totalW,
      height: totalH,
      colorType: ck.ColorType.RGBA_8888,
      alphaType: ck.AlphaType.Unpremul,
      colorSpace: ck.ColorSpace.SRGB,
    });
    if (!rawPixels) throw new Error('renderShellSurface: readPixels returned null');
    const rgba = new Uint8Array(rawPixels.buffer, rawPixels.byteOffset, rawPixels.byteLength).slice();
    const encoded = snapshot.encodeToBytes(ck.ImageFormat.PNG, 100);
    if (!encoded) throw new Error('renderShellSurface: encodeToBytes returned null');
    const png = new Uint8Array(encoded.buffer, encoded.byteOffset, encoded.byteLength).slice();
    return { png, rgba, width: totalW, height: totalH };
  } finally {
    snapshot?.delete();
    screenImg?.delete();
    surface?.delete();
  }
}

/**
 * Captures a screenshot from a scene with optional logical cropping (`area`, `id`, or `text`)
 * and `--no-shell` / `--shell-only` chrome handling using pure CanvasKit/Skia.
 */
export async function captureCroppedScreenshot(
  scene: SceneSnapshotInput,
  options: CroppedScreenshotOptions = {}
): Promise<CroppedScreenshotResult> {
  const viewport = resolveViewport({
    device: options.device,
    width: options.width,
    height: options.height,
    scale: options.scale,
    scene,
  });
  const platform: 'ios' | 'android' =
    viewport.preset.os === 'android' ? 'android' : 'ios';

  // `--shell-only`: render ONLY the device bezel / cutout / home indicator on transparent canvas
  if (options.shellOnly) {
    const pxW = Math.max(1, Math.round(viewport.width * viewport.scale));
    const pxH = Math.max(1, Math.round(viewport.height * viewport.scale));
    const shell = await renderShellSurface(pxW, pxH, platform);
    const logicalRect: Rect = {
      x: 0,
      y: 0,
      width: shell.width / viewport.scale,
      height: shell.height / viewport.scale,
    };
    const physicalRect: Rect = { x: 0, y: 0, width: shell.width, height: shell.height };
    let outputPath: string | undefined;
    if (options.outPath) {
      outputPath = path.resolve(options.outPath);
      fs.mkdirSync(path.dirname(outputPath), { recursive: true });
      fs.writeFileSync(outputPath, shell.png);
    }
    return {
      png: shell.png,
      rgba: shell.rgba,
      width: shell.width,
      height: shell.height,
      scale: viewport.scale,
      logicalRect,
      physicalRect,
      matchedBy: 'shell-only',
      ...(outputPath ? { outputPath } : {}),
    };
  }

  let layout = normalizeSceneToLayoutNode(scene, viewport);

  // `--no-shell`: hide any explicit device-shell chrome nodes if embedded in scene tree
  if (options.noShell !== false) {
    layout = cloneTreeHidingIds(layout, new Set(['openpeach-device-shell', 'device-shell', 'device-chrome']));
  }

  const fullRender = await renderSceneWithSkia(layout, {
    width: viewport.width,
    height: viewport.height,
    scale: viewport.scale,
    backgroundColor: options.backgroundColor,
    colorScheme: options.colorScheme,
    encodePng: true,
  });

  // Determine crop rect in logical points
  let matchedBy: CroppedScreenshotResult['matchedBy'] = 'full';
  let matchedTestID: string | undefined;
  let logicalRect: Rect = { x: 0, y: 0, width: viewport.width, height: viewport.height };
  const padding = Math.max(0, options.padding ?? 0);

  if (options.area !== undefined) {
    logicalRect = parseCropArea(options.area);
    matchedBy = 'area';
  } else if (options.id !== undefined) {
    const found = findNodeWithVisualRect(layout, (n) => n.testID === options.id);
    if (!found) {
      throw new Error(`captureCroppedScreenshot: node with testID "${options.id}" not found`);
    }
    const x1 = Math.max(0, found.rect.x - padding);
    const y1 = Math.max(0, found.rect.y - padding);
    const x2 = Math.min(viewport.width, found.rect.x + found.rect.width + padding);
    const y2 = Math.min(viewport.height, found.rect.y + found.rect.height + padding);
    if (x2 <= x1 || y2 <= y1) {
      throw new Error(
        `captureCroppedScreenshot: node "${options.id}" lies outside viewport bounds (${viewport.width}x${viewport.height})`
      );
    }
    logicalRect = {
      x: x1,
      y: y1,
      width: x2 - x1,
      height: y2 - y1,
    };
    matchedBy = 'id';
    matchedTestID = found.node.testID;
  } else if (options.text !== undefined) {
    const needle = options.text.toLowerCase();
    const found = findNodeWithVisualRect(layout, (n) => {
      const haystacks = [n.text, n.accessibilityLabel, n.placeholder].filter(
        (s): s is string => typeof s === 'string' && s.length > 0
      );
      return haystacks.some((h) => h.toLowerCase().includes(needle));
    });
    if (!found) {
      throw new Error(`captureCroppedScreenshot: node matching text "${options.text}" not found`);
    }
    const x1 = Math.max(0, found.rect.x - padding);
    const y1 = Math.max(0, found.rect.y - padding);
    const x2 = Math.min(viewport.width, found.rect.x + found.rect.width + padding);
    const y2 = Math.min(viewport.height, found.rect.y + found.rect.height + padding);
    if (x2 <= x1 || y2 <= y1) {
      throw new Error(
        `captureCroppedScreenshot: node matching text "${options.text}" lies outside viewport bounds (${viewport.width}x${viewport.height})`
      );
    }
    logicalRect = {
      x: x1,
      y: y1,
      width: x2 - x1,
      height: y2 - y1,
    };
    matchedBy = 'text';
    matchedTestID = found.node.testID;
  }

  let outRgba: Uint8Array;
  let outPng: Uint8Array;
  let outWidth: number;
  let outHeight: number;
  let physicalRect: Rect;

  if (matchedBy === 'full') {
    if (options.includeShell && options.noShell === false) {
      const framed = await renderShellSurface(fullRender.width, fullRender.height, platform, fullRender.png);
      outRgba = framed.rgba;
      outPng = framed.png;
      outWidth = framed.width;
      outHeight = framed.height;
      physicalRect = { x: 0, y: 0, width: outWidth, height: outHeight };
      logicalRect = { x: 0, y: 0, width: outWidth / viewport.scale, height: outHeight / viewport.scale };
    } else {
      outRgba = fullRender.rgba;
      outPng = fullRender.png;
      outWidth = fullRender.width;
      outHeight = fullRender.height;
      physicalRect = { x: 0, y: 0, width: outWidth, height: outHeight };
    }
  } else {
    const scaledRect: Rect = {
      x: logicalRect.x * viewport.scale,
      y: logicalRect.y * viewport.scale,
      width: logicalRect.width * viewport.scale,
      height: logicalRect.height * viewport.scale,
    };
    const cropped = cropRgbaRect(fullRender.rgba, fullRender.width, fullRender.height, scaledRect);
    outRgba = cropped.rgba;
    outWidth = cropped.width;
    outHeight = cropped.height;
    physicalRect = cropped.clampedRect;
    logicalRect = {
      x: physicalRect.x / viewport.scale,
      y: physicalRect.y / viewport.scale,
      width: physicalRect.width / viewport.scale,
      height: physicalRect.height / viewport.scale,
    };
    outPng = await encodeRgbaToPng(outRgba, outWidth, outHeight);
  }

  let outputPath: string | undefined;
  if (options.outPath) {
    outputPath = path.resolve(options.outPath);
    fs.mkdirSync(path.dirname(outputPath), { recursive: true });
    fs.writeFileSync(outputPath, outPng);
  }

  return {
    png: outPng,
    rgba: outRgba,
    width: outWidth,
    height: outHeight,
    scale: viewport.scale,
    logicalRect,
    physicalRect,
    matchedBy,
    ...(matchedTestID ? { matchedTestID } : {}),
    ...(outputPath ? { outputPath } : {}),
  };
}

// ============================================================================
// 4. Real Engine Re-Render Layer Isolation (`captureIsolatedLayers`)
// ============================================================================

export interface IsolatedLayerManifestEntry {
  id: string;
  file: string;
  found: boolean;
  logicalRect: Rect | null;
  physicalRect: Rect | null;
  opaquePixelCount: number;
}

export interface IsolatedLayersManifest {
  version: 1;
  viewport: {
    width: number;
    height: number;
    scale: number;
    pixelWidth: number;
    pixelHeight: number;
  };
  files: {
    full: string;
    backgroundWithoutLayers: string;
  };
  layers: IsolatedLayerManifestEntry[];
}

export interface CaptureIsolatedLayersOptions {
  outDir?: string;
  device?: DevicePresetId | DevicePreset;
  width?: number;
  height?: number;
  scale?: number;
  backgroundColor?: string;
  colorScheme?: ColorScheme;
}

export interface CaptureIsolatedLayersResult {
  fullPng: Uint8Array;
  backgroundWithoutLayersPng: Uint8Array;
  layerPngs: Record<string, Uint8Array>;
  manifest: IsolatedLayersManifest;
  outDir?: string;
}

function cloneTreeHidingIds(node: LayoutNode, hideIds: ReadonlySet<string>): LayoutNode {
  const isHidden = typeof node.testID === 'string' && hideIds.has(node.testID);
  return {
    ...node,
    style: {
      ...(node.style ?? {}),
      ...(isHidden ? { hidden: true } : {}),
    },
    modelRect: { ...node.modelRect },
    presentationRect: { ...node.presentationRect },
    presentationTransform: { ...node.presentationTransform },
    children: (node.children ?? []).map((child) => cloneTreeHidingIds(child, hideIds)),
  };
}

function cloneTreeIsolatingId(node: LayoutNode, targetId: string): LayoutNode | null {
  if (node.testID === targetId) {
    return hydrateLayoutTree(node);
  }
  const keptChildren: LayoutNode[] = [];
  for (const child of node.children ?? []) {
    const sub = cloneTreeIsolatingId(child, targetId);
    if (sub) keptChildren.push(sub);
  }
  if (keptChildren.length === 0) {
    return null;
  }
  // Keep ancestor geometry, transforms, and clipping while stripping visual paints
  const ancestorStyle = { ...(node.style ?? {}) };
  ancestorStyle.backgroundColor = 'rgba(0, 0, 0, 0)';
  delete ancestorStyle.linearGradient;
  delete ancestorStyle.borderWidth;
  delete ancestorStyle.borderColor;
  delete ancestorStyle.shadowColor;
  delete ancestorStyle.shadowRadius;
  delete ancestorStyle.shadowOpacity;
  delete ancestorStyle.shadowOffsetX;
  delete ancestorStyle.shadowOffsetY;
  delete ancestorStyle.backdropBlur;
  delete ancestorStyle.backdropTint;
  delete ancestorStyle.glassMaterial;

  return {
    ...node,
    text: undefined,
    placeholder: undefined,
    imageBytes: undefined,
    imageBase64: undefined,
    imagePath: undefined,
    svgPath: undefined,
    sfSymbol: undefined,
    systemImage: undefined,
    vectorDrawList: undefined,
    glassEffect: undefined,
    props: undefined,
    style: ancestorStyle,
    modelRect: { ...node.modelRect },
    presentationRect: { ...node.presentationRect },
    presentationTransform: { ...node.presentationTransform },
    children: keptChildren,
  };
}

function sanitizeLayerFilename(id: string): string {
  const cleaned = id.replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^_+|_+$/g, '');
  return `${cleaned || 'layer'}.png`;
}

function countNonTransparentPixels(rgba: Uint8Array): number {
  let count = 0;
  for (let i = 3; i < rgba.length; i += 4) {
    if (rgba[i]! > 0) count += 1;
  }
  return count;
}

/**
 * Performs real Skia engine re-renders to separate a scene into:
 * - `full.png` (complete scene)
 * - `background-without-layers.png` (listed subtrees hidden in SceneTree before Skia render)
 * - `<id>.png` (each listed subtree rendered alone on a transparent canvas)
 * - `manifest.json` (exact logical and physical bounding rects for every layer)
 */
export async function captureIsolatedLayers(
  scene: SceneSnapshotInput,
  ids: readonly string[],
  options: CaptureIsolatedLayersOptions = {}
): Promise<CaptureIsolatedLayersResult> {
  const viewport = resolveViewport({
    device: options.device,
    width: options.width,
    height: options.height,
    scale: options.scale,
    scene,
  });
  const layout = normalizeSceneToLayoutNode(scene, viewport);

  const baseRenderOpts: SkiaRenderOptions = {
    width: viewport.width,
    height: viewport.height,
    scale: viewport.scale,
    backgroundColor: options.backgroundColor,
    colorScheme: options.colorScheme,
    encodePng: true,
  };

  // 1. Full scene render
  const fullRender = await renderSceneWithSkia(layout, baseRenderOpts);

  // 2. Background without listed layers (real SceneTree re-render with subtrees hidden)
  const uniqueIds = Array.from(new Set(ids));
  const hideSet = new Set(uniqueIds);
  const bgTree = cloneTreeHidingIds(layout, hideSet);
  const bgRender = await renderSceneWithSkia(bgTree, baseRenderOpts);

  // 3. Individual isolated layer renders on transparent canvas
  const layerPngs: Record<string, Uint8Array> = {};
  const manifestLayers: IsolatedLayerManifestEntry[] = [];

  for (const id of uniqueIds) {
    const fileName = sanitizeLayerFilename(id);
    const found = findNodeWithVisualRect(layout, (n) => n.testID === id);
    const isolatedTree = cloneTreeIsolatingId(layout, id);

    if (!found || !isolatedTree) {
      // Emit a blank transparent PNG for consistency when a requested id is absent
      const blankRgba = new Uint8Array(fullRender.width * fullRender.height * 4);
      const blankPng = await encodeRgbaToPng(blankRgba, fullRender.width, fullRender.height);
      layerPngs[id] = blankPng;
      manifestLayers.push({
        id,
        file: fileName,
        found: false,
        logicalRect: null,
        physicalRect: null,
        opaquePixelCount: 0,
      });
      continue;
    }

    const layerRender = await renderSceneWithSkia(isolatedTree, {
      width: viewport.width,
      height: viewport.height,
      scale: viewport.scale,
      backgroundColor: 'rgba(0, 0, 0, 0)',
      colorScheme: options.colorScheme,
      encodePng: true,
    });

    const logicalRect: Rect = {
      x: Number(found.rect.x.toFixed(2)),
      y: Number(found.rect.y.toFixed(2)),
      width: Number(found.rect.width.toFixed(2)),
      height: Number(found.rect.height.toFixed(2)),
    };
    const physicalRect: Rect = {
      x: Math.round(found.rect.x * viewport.scale),
      y: Math.round(found.rect.y * viewport.scale),
      width: Math.round(found.rect.width * viewport.scale),
      height: Math.round(found.rect.height * viewport.scale),
    };

    layerPngs[id] = layerRender.png;
    manifestLayers.push({
      id,
      file: fileName,
      found: true,
      logicalRect,
      physicalRect,
      opaquePixelCount: countNonTransparentPixels(layerRender.rgba),
    });
  }

  const manifest: IsolatedLayersManifest = {
    version: 1,
    viewport: {
      width: viewport.width,
      height: viewport.height,
      scale: viewport.scale,
      pixelWidth: fullRender.width,
      pixelHeight: fullRender.height,
    },
    files: {
      full: 'full.png',
      backgroundWithoutLayers: 'background-without-layers.png',
    },
    layers: manifestLayers,
  };

  let absOutDir: string | undefined;
  if (options.outDir) {
    absOutDir = path.resolve(options.outDir);
    fs.mkdirSync(absOutDir, { recursive: true });
    fs.writeFileSync(path.join(absOutDir, 'full.png'), fullRender.png);
    fs.writeFileSync(path.join(absOutDir, 'background-without-layers.png'), bgRender.png);
    for (const entry of manifestLayers) {
      const png = layerPngs[entry.id];
      if (png) {
        fs.writeFileSync(path.join(absOutDir, entry.file), png);
      }
    }
    fs.writeFileSync(
      path.join(absOutDir, 'manifest.json'),
      JSON.stringify(manifest, null, 2) + '\n'
    );
  }

  return {
    fullPng: fullRender.png,
    backgroundWithoutLayersPng: bgRender.png,
    layerPngs,
    manifest,
    ...(absOutDir ? { outDir: absOutDir } : {}),
  };
}

// ============================================================================
// 5. App Store Screenshot Batch Composer (`runAppStoreScreenshotPlan`, `parseAppStorePlanYaml`)
// ============================================================================

export type AppStoreSizePresetId =
  | 'iphone-6-9'
  | 'iphone-6-1'
  | 'ipad-pro-13'
  | 'android-phone'
  | 'android-tablet-7'
  | 'android-tablet-10';

export interface AppStoreSizePreset {
  id: AppStoreSizePresetId;
  label: string;
  width: number;
  height: number;
  platform: 'ios' | 'android';
  formFactor: 'phone' | 'tablet';
}

export const APP_STORE_SIZE_PRESETS: Readonly<Record<AppStoreSizePresetId, AppStoreSizePreset>> = {
  'iphone-6-9': {
    id: 'iphone-6-9',
    label: 'iPhone 6.9" Display',
    width: 1284,
    height: 2778,
    platform: 'ios',
    formFactor: 'phone',
  },
  'iphone-6-1': {
    id: 'iphone-6-1',
    label: 'iPhone 6.1" Display',
    width: 1242,
    height: 2688,
    platform: 'ios',
    formFactor: 'phone',
  },
  'ipad-pro-13': {
    id: 'ipad-pro-13',
    label: 'iPad Pro 13" Display',
    width: 2064,
    height: 2752,
    platform: 'ios',
    formFactor: 'tablet',
  },
  'android-phone': {
    id: 'android-phone',
    label: 'Android Phone (16:9)',
    width: 1080,
    height: 1920,
    platform: 'android',
    formFactor: 'phone',
  },
  'android-tablet-7': {
    id: 'android-tablet-7',
    label: 'Android 7" Tablet',
    width: 1200,
    height: 1920,
    platform: 'android',
    formFactor: 'tablet',
  },
  'android-tablet-10': {
    id: 'android-tablet-10',
    label: 'Android 10" Tablet',
    width: 1600,
    height: 2560,
    platform: 'android',
    formFactor: 'tablet',
  },
} as const;

export type AppStoreBackgroundPresetId = 'dark' | 'light' | 'peach' | 'midnight' | 'sunset';
export type AppStoreBackgroundSpec = AppStoreBackgroundPresetId | string | readonly string[];

export interface ResolvedBackgroundTheme {
  colors: string[];
  textColor: string;
  subtextColor: string;
  glowColor: string;
}

export const APP_STORE_BACKGROUND_PRESETS: Readonly<
  Record<AppStoreBackgroundPresetId, ResolvedBackgroundTheme>
> = {
  dark: {
    colors: ['#0B0F1A', '#172033', '#1E293B'],
    textColor: '#F8FAFC',
    subtextColor: '#CBD5E1',
    glowColor: 'rgba(99, 102, 241, 0.22)',
  },
  light: {
    colors: ['#F8FAFC', '#EFF6FF', '#E2E8F0'],
    textColor: '#0F172A',
    subtextColor: '#475569',
    glowColor: 'rgba(255, 138, 101, 0.16)',
  },
  peach: {
    colors: ['#FFF1E6', '#FFC4AE', '#FF8566'],
    textColor: '#231410',
    subtextColor: '#5C2E24',
    glowColor: 'rgba(255, 255, 255, 0.35)',
  },
  midnight: {
    colors: ['#070B1E', '#171C47', '#312E81'],
    textColor: '#F8FAFC',
    subtextColor: '#C7D2FE',
    glowColor: 'rgba(129, 140, 248, 0.28)',
  },
  sunset: {
    colors: ['#FF5E62', '#FF9966', '#FDE68A'],
    textColor: '#1E1118',
    subtextColor: '#4A202A',
    glowColor: 'rgba(255, 255, 255, 0.28)',
  },
} as const;

export type AppStoreTextPresetId = 'bold-top' | 'minimal-top' | 'bottom-caption' | 'centered';
export type AppStorePosePresetId = 'straight' | 'tilted-left' | 'tilted-right' | 'cut-bottom' | 'cut-top';

export interface AppStoreShotSpec {
  id: string;
  headline: string;
  subheadline?: string;
  badge?: string;
  /** Path to an existing PNG screenshot (optional if `scene` or `captureShot` is provided). */
  source?: string;
  /** Optional inline SceneNode to render directly via Skia during capture. */
  scene?: SceneSnapshotInput;
  background?: AppStoreBackgroundSpec;
  textPreset?: AppStoreTextPresetId;
  pose?: AppStorePosePresetId;
  sizes?: AppStoreSizePresetId[];
  device?: DevicePresetId;
  textColor?: string;
}

export interface AppStoreScreenshotPlan {
  appName: string;
  locale?: string;
  outputDir?: string;
  defaultDevice?: DevicePresetId;
  defaultBackground?: AppStoreBackgroundSpec;
  defaultTextPreset?: AppStoreTextPresetId;
  defaultPose?: AppStorePosePresetId;
  sizes: AppStoreSizePresetId[];
  shots: AppStoreShotSpec[];
}

export interface ComposeAppStoreScreenshotOptions {
  screenshotPng: Uint8Array;
  size: AppStoreSizePresetId | AppStoreSizePreset;
  headline: string;
  subheadline?: string;
  badge?: string;
  background?: AppStoreBackgroundSpec;
  textPreset?: AppStoreTextPresetId;
  pose?: AppStorePosePresetId;
  textColor?: string;
  outPath?: string;
}

export interface ComposedScreenshotResult {
  png: Uint8Array;
  width: number;
  height: number;
  sizeId: string;
  outputPath?: string;
}

export interface RunAppStorePlanOptions {
  outDir: string;
  /** Base directory for resolving relative `shot.source` paths (defaults to cwd). */
  baseDir?: string;
  captureOnly?: boolean;
  composeOnly?: boolean;
  /** Optional dynamic screenshot capture hook (e.g., driving a live app or simulator). */
  captureShot?: (shot: AppStoreShotSpec) => Promise<Uint8Array | SceneSnapshotInput>;
}

export interface AppStoreManifestEntry {
  shotId: string;
  size: AppStoreSizePresetId;
  width: number;
  height: number;
  headline: string;
  subheadline?: string;
  background: string;
  textPreset: AppStoreTextPresetId;
  pose: AppStorePosePresetId;
  rawFile: string;
  composedFile?: string;
  bytes?: number;
}

export interface AppStorePlanManifest {
  version: 1;
  appName: string;
  locale: string;
  mode: 'full' | 'capture-only' | 'compose-only';
  generatedAt: string;
  sizes: AppStoreSizePresetId[];
  rawCaptures: Record<string, string>;
  outputs: AppStoreManifestEntry[];
}

export interface RunAppStorePlanResult {
  outDir: string;
  manifestPath: string;
  manifest: AppStorePlanManifest;
}

function unquoteYamlScalar(raw: string): string {
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2)
  ) {
    return trimmed.slice(1, -1).replace(/\\n/g, '\n').replace(/\\"/g, '"').replace(/\\'/g, "'");
  }
  return trimmed;
}

function parseYamlInlineArray(raw: string): string[] {
  const inner = raw.trim().slice(1, -1).trim();
  if (!inner) return [];
  const items: string[] = [];
  let current = '';
  let inSingle = false;
  let inDouble = false;
  let escaped = false;

  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i]!;
    if (escaped) {
      current += ch;
      escaped = false;
      continue;
    }
    if (inDouble && ch === '\\') {
      current += ch;
      escaped = true;
      continue;
    }
    if (!inDouble && ch === "'") {
      if (inSingle && inner[i + 1] === "'") {
        current += "''";
        i++;
        continue;
      }
      inSingle = !inSingle;
      current += ch;
      continue;
    }
    if (!inSingle && ch === '"') {
      inDouble = !inDouble;
      current += ch;
      continue;
    }
    if (!inSingle && !inDouble && ch === ',') {
      const item = unquoteYamlScalar(current);
      if (item.length > 0) items.push(item);
      current = '';
      continue;
    }
    current += ch;
  }

  const last = unquoteYamlScalar(current);
  if (last.length > 0) items.push(last);
  return items;
}

function stripYamlComment(line: string): string {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (ch === "'" && !inDouble) inSingle = !inSingle;
    else if (ch === '"' && !inSingle) inDouble = !inDouble;
    else if (ch === '#' && !inSingle && !inDouble && (i === 0 || /\s/.test(line[i - 1]!))) {
      return line.slice(0, i);
    }
  }
  return line;
}

function normalizeSizePresetId(raw: string): AppStoreSizePresetId {
  const cleaned = raw.trim().toLowerCase() as AppStoreSizePresetId;
  if (!Object.hasOwn(APP_STORE_SIZE_PRESETS, cleaned)) {
    throw new Error(
      `Unknown App Store size preset "${raw}". Supported presets: ${Object.keys(APP_STORE_SIZE_PRESETS).join(', ')}`
    );
  }
  return cleaned;
}

function normalizeTextPresetId(raw: string): AppStoreTextPresetId {
  const cleaned = raw.trim().toLowerCase();
  if (
    cleaned === 'bold-top' ||
    cleaned === 'minimal-top' ||
    cleaned === 'bottom-caption' ||
    cleaned === 'centered'
  ) {
    return cleaned;
  }
  throw new Error(
    `Unknown App Store text preset "${raw}". Supported presets: bold-top, minimal-top, bottom-caption, centered`
  );
}

function normalizePosePresetId(raw: string): AppStorePosePresetId {
  const cleaned = raw.trim().toLowerCase();
  if (
    cleaned === 'straight' ||
    cleaned === 'tilted-left' ||
    cleaned === 'tilted-right' ||
    cleaned === 'cut-bottom' ||
    cleaned === 'cut-top'
  ) {
    return cleaned;
  }
  throw new Error(
    `Unknown App Store pose preset "${raw}". Supported presets: straight, tilted-left, tilted-right, cut-bottom, cut-top`
  );
}

/**
 * Pure TypeScript YAML parser for App Store screenshot batch plans (zero external dependencies).
 */
export function parseAppStorePlanYaml(yamlText: string): AppStoreScreenshotPlan {
  const lines = yamlText.split(/\r?\n/);

  let appName = 'OpenPeach App';
  let locale: string | undefined;
  let outputDir: string | undefined;
  let defaultDevice: DevicePresetId | undefined;
  let defaultBackground: AppStoreBackgroundSpec | undefined;
  let defaultTextPreset: AppStoreTextPresetId | undefined;
  let defaultPose: AppStorePosePresetId | undefined;
  const topSizes: AppStoreSizePresetId[] = [];
  const rawShots: Array<Record<string, unknown>> = [];

  let section: 'root' | 'sizes' | 'shots' = 'root';
  let currentShot: Record<string, unknown> | null = null;
  let currentShotSublistKey: string | null = null;
  let shotItemIndent: number | null = null;

  for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
    const clean = stripYamlComment(lines[lineIdx] ?? '').replace(/\s+$/, '');
    if (!clean.trim()) continue;

    const indent = clean.length - clean.trimStart().length;
    const trimmed = clean.trimStart();
    const isSeqItem = trimmed === '-' || trimmed.startsWith('- ') || trimmed.startsWith('-\t');

    // Top-level keys (indent === 0) unless continuing a 0-indented sequence under `sizes` or `shots`
    if (indent === 0 && !(isSeqItem && (section === 'sizes' || section === 'shots'))) {
      currentShot = null;
      currentShotSublistKey = null;
      shotItemIndent = null;
      const kv = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(trimmed);
      if (!kv) {
        throw new Error(`Invalid YAML at line ${lineIdx + 1}: ${trimmed}`);
      }
      const key = kv[1]!;
      const val = kv[2]!.trim();

      if (key === 'sizes') {
        section = 'sizes';
        if (val.startsWith('[') && val.endsWith(']')) {
          for (const s of parseYamlInlineArray(val)) topSizes.push(normalizeSizePresetId(s));
          section = 'root';
        }
        continue;
      }
      if (key === 'shots' || key === 'screens') {
        section = 'shots';
        continue;
      }

      section = 'root';
      const scalar = unquoteYamlScalar(val);
      if (key === 'appName' || key === 'app' || key === 'name') appName = scalar;
      else if (key === 'locale') locale = scalar;
      else if (key === 'outputDir' || key === 'outDir' || key === 'output') outputDir = scalar;
      else if (key === 'defaultDevice' || key === 'device') defaultDevice = scalar as DevicePresetId;
      else if (key === 'defaultBackground' || key === 'background') defaultBackground = scalar;
      else if (key === 'defaultTextPreset' || key === 'textPreset' || key === 'text') {
        defaultTextPreset = normalizeTextPresetId(scalar);
      } else if (key === 'defaultPose' || key === 'pose') {
        defaultPose = normalizePosePresetId(scalar);
      }
      continue;
    }

    if (section === 'sizes' && isSeqItem) {
      const item = unquoteYamlScalar(trimmed.slice(1));
      if (item) topSizes.push(normalizeSizePresetId(item));
      continue;
    }

    if (section === 'shots') {
      if (isSeqItem) {
        if (shotItemIndent === null) {
          shotItemIndent = indent;
        }
        if (indent === shotItemIndent) {
          currentShot = {};
          currentShotSublistKey = null;
          rawShots.push(currentShot);
          const rest = trimmed.slice(1).trim();
          if (rest) {
            const kv = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(rest);
            if (kv) {
              assignShotField(currentShot, kv[1]!, kv[2]!.trim());
            }
          }
          continue;
        }
        if (currentShot && currentShotSublistKey && indent > shotItemIndent) {
          const arr = (currentShot[currentShotSublistKey] as string[] | undefined) ?? [];
          arr.push(unquoteYamlScalar(trimmed.slice(1)));
          currentShot[currentShotSublistKey] = arr;
          continue;
        }
      }

      if (currentShot) {
        const kv = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(trimmed);
        if (kv) {
          const k = kv[1]!;
          const v = kv[2]!.trim();
          if (v === '') {
            currentShotSublistKey = k;
            currentShot[k] = [];
          } else {
            currentShotSublistKey = null;
            assignShotField(currentShot, k, v);
          }
        }
      }
    }
  }

  const sizes: AppStoreSizePresetId[] = topSizes.length > 0 ? topSizes : ['iphone-6-9'];
  const shots: AppStoreShotSpec[] = rawShots.map((raw, idx) => {
    const id = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : `shot-${idx + 1}`;
    const headline =
      (typeof raw.headline === 'string' ? raw.headline : undefined) ??
      (typeof raw.title === 'string' ? raw.title : undefined) ??
      id;
    const subheadline =
      (typeof raw.subheadline === 'string' ? raw.subheadline : undefined) ??
      (typeof raw.subtitle === 'string' ? raw.subtitle : undefined);
    const source =
      (typeof raw.source === 'string' ? raw.source : undefined) ??
      (typeof raw.screenshot === 'string' ? raw.screenshot : undefined);
    const badge = typeof raw.badge === 'string' ? raw.badge : undefined;
    const background = raw.background as AppStoreBackgroundSpec | undefined;
    const textPresetRaw = (raw.textPreset ?? raw.text) as string | undefined;
    const poseRaw = raw.pose as string | undefined;
    const shotSizesRaw = Array.isArray(raw.sizes) ? (raw.sizes as string[]) : undefined;
    const device = typeof raw.device === 'string' ? (raw.device as DevicePresetId) : undefined;
    const textColor = typeof raw.textColor === 'string' ? raw.textColor : undefined;

    return {
      id,
      headline,
      ...(subheadline ? { subheadline } : {}),
      ...(badge ? { badge } : {}),
      ...(source ? { source } : {}),
      ...(background ? { background } : {}),
      ...(textPresetRaw ? { textPreset: normalizeTextPresetId(textPresetRaw) } : {}),
      ...(poseRaw ? { pose: normalizePosePresetId(poseRaw) } : {}),
      ...(shotSizesRaw && shotSizesRaw.length > 0
        ? { sizes: shotSizesRaw.map((s) => normalizeSizePresetId(s)) }
        : {}),
      ...(device ? { device } : {}),
      ...(textColor ? { textColor } : {}),
    };
  });

  return {
    appName,
    ...(locale ? { locale } : {}),
    ...(outputDir ? { outputDir } : {}),
    ...(defaultDevice ? { defaultDevice } : {}),
    ...(defaultBackground ? { defaultBackground } : {}),
    ...(defaultTextPreset ? { defaultTextPreset } : {}),
    ...(defaultPose ? { defaultPose } : {}),
    sizes,
    shots,
  };
}

function assignShotField(shot: Record<string, unknown>, key: string, rawVal: string): void {
  if (rawVal.startsWith('[') && rawVal.endsWith(']')) {
    shot[key] = parseYamlInlineArray(rawVal);
  } else {
    shot[key] = unquoteYamlScalar(rawVal);
  }
}

export function resolveBackgroundTheme(spec?: AppStoreBackgroundSpec): ResolvedBackgroundTheme {
  if (!spec) return APP_STORE_BACKGROUND_PRESETS.peach;
  if (typeof spec === 'string') {
    const lower = spec.trim().toLowerCase();
    if (Object.hasOwn(APP_STORE_BACKGROUND_PRESETS, lower)) {
      return APP_STORE_BACKGROUND_PRESETS[lower as AppStoreBackgroundPresetId];
    }
    // Custom hex gradient string: `#112233,#445566` or `linear-gradient(#112233, #445566)`
    const hexMatches = spec.match(/#[0-9a-fA-F]{3,8}\b/g);
    const colors =
      hexMatches && hexMatches.length >= 2
        ? hexMatches
        : hexMatches && hexMatches.length === 1
          ? [hexMatches[0]!, hexMatches[0]!]
          : ['#0F172A', '#1E293B'];
    return buildThemeFromColors(colors);
  }
  if (Array.isArray(spec) && spec.length > 0) {
    const colors = spec.length === 1 ? [spec[0]!, spec[0]!] : [...spec];
    return buildThemeFromColors(colors);
  }
  return APP_STORE_BACKGROUND_PRESETS.peach;
}

function buildThemeFromColors(colors: string[]): ResolvedBackgroundTheme {
  const [r, g, b] = parseColorRGBA(colors[0], [0.06, 0.09, 0.16, 1]);
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const isLight = lum > 0.52;
  return {
    colors,
    textColor: isLight ? '#0F172A' : '#F8FAFC',
    subtextColor: isLight ? '#475569' : '#CBD5E1',
    glowColor: isLight ? 'rgba(255, 255, 255, 0.35)' : 'rgba(148, 163, 184, 0.2)',
  };
}

function drawSkiaCenteredText(
  ck: CanvasKit,
  canvas: Canvas,
  fontProvider: TypefaceFontProvider,
  text: string,
  opts: {
    x: number;
    y: number;
    maxWidth: number;
    fontSize: number;
    weight: 'normal' | 'medium' | 'semibold' | 'bold' | 'extrabold';
    color: string;
    align: 'center' | 'left';
    maxLines?: number;
  }
): number {
  const weightEnum =
    opts.weight === 'extrabold'
      ? ck.FontWeight.ExtraBold
      : opts.weight === 'bold'
        ? ck.FontWeight.Bold
        : opts.weight === 'semibold'
          ? ck.FontWeight.SemiBold
          : opts.weight === 'medium'
            ? ck.FontWeight.Medium
            : ck.FontWeight.Normal;
  const [r, g, b, a] = parseColorRGBA(opts.color, [1, 1, 1, 1]);

  const paraStyle = new ck.ParagraphStyle({
    textAlign: opts.align === 'center' ? ck.TextAlign.Center : ck.TextAlign.Left,
    maxLines: opts.maxLines ?? 3,
    ellipsis: '…',
    textStyle: {
      color: ck.Color4f(r, g, b, a),
      fontFamilies: ['SF Pro', 'SF Pro Display', 'SF Pro Text', 'sans-serif'],
      fontSize: opts.fontSize,
      fontStyle: { weight: weightEnum },
      heightMultiplier: 1.15,
    },
  });

  let builder: ParagraphBuilder | null = null;
  let paragraph: Paragraph | null = null;
  try {
    builder = ck.ParagraphBuilder.MakeFromFontProvider(paraStyle, fontProvider);
    builder.addText(text);
    paragraph = builder.build();
    paragraph.layout(Math.max(10, opts.maxWidth));
    canvas.drawParagraph(paragraph, opts.x, opts.y);
    return paragraph.getHeight();
  } finally {
    paragraph?.delete();
    builder?.delete();
  }
}

/**
 * Composites a single marketing App Store / Play Store screenshot PNG via CanvasKit/Skia
 * with gradient background, ambient glow, machined device bezel, pose transform, and typography.
 */
export async function composeAppStoreScreenshot(
  options: ComposeAppStoreScreenshotOptions
): Promise<ComposedScreenshotResult> {
  const sizePreset: AppStoreSizePreset =
    typeof options.size === 'string'
      ? APP_STORE_SIZE_PRESETS[normalizeSizePresetId(options.size)]
      : options.size;

  const { width, height, platform, formFactor } = sizePreset;
  const bgTheme = resolveBackgroundTheme(options.background);
  const textPreset: AppStoreTextPresetId = options.textPreset ?? 'bold-top';
  const pose: AppStorePosePresetId = options.pose ?? 'straight';
  const headlineColor = options.textColor ?? bgTheme.textColor;

  const ck = await getCanvasKit();
  const { fontProvider } = getSkiaFontProvider(ck);

  let surface: Surface | null = null;
  let screenshotImg: SkImage | null = null;
  let snapshot: SkImage | null = null;
  let bgShader: Shader | null = null;
  let glowShader: Shader | null = null;
  let bgPaint: Paint | null = null;
  let glowPaint: Paint | null = null;
  let shadowPaint: Paint | null = null;
  let shadowBlur: ReturnType<CanvasKit['MaskFilter']['MakeBlur']> | null = null;
  let badgePaint: Paint | null = null;

  try {
    surface = ck.MakeSurface(width, height);
    if (!surface) {
      throw new Error(`composeAppStoreScreenshot: MakeSurface(${width}, ${height}) returned null`);
    }
    screenshotImg = ck.MakeImageFromEncoded(options.screenshotPng);
    if (!screenshotImg) {
      throw new Error('composeAppStoreScreenshot: invalid screenshot PNG bytes');
    }

    const canvas = surface.getCanvas();

    // 1. Background linear gradient
    const gradientColors = bgTheme.colors.map((c) => {
      const [r, g, b, a] = parseColorRGBA(c, [0.1, 0.12, 0.18, 1]);
      return ck.Color4f(r, g, b, a);
    });
    const stops = gradientColors.map((_, i) =>
      gradientColors.length === 1 ? 0 : i / (gradientColors.length - 1)
    );
    bgShader = ck.Shader.MakeLinearGradient(
      [0, 0],
      [width * 0.25, height],
      gradientColors,
      stops,
      ck.TileMode.Clamp
    );
    bgPaint = new ck.Paint();
    bgPaint.setShader(bgShader);
    canvas.drawRect(ck.LTRBRect(0, 0, width, height), bgPaint);

    // 2. Subtle ambient radial glow
    const [gr, gg, gb, ga] = parseColorRGBA(bgTheme.glowColor, [1, 1, 1, 0.18]);
    glowShader = ck.Shader.MakeRadialGradient(
      [width * 0.5, textPreset === 'bottom-caption' ? height * 0.35 : height * 0.62],
      width * 0.68,
      [ck.Color4f(gr, gg, gb, ga), ck.Color4f(gr, gg, gb, 0)],
      [0, 1],
      ck.TileMode.Clamp
    );
    glowPaint = new ck.Paint();
    glowPaint.setShader(glowShader);
    canvas.drawRect(ck.LTRBRect(0, 0, width, height), glowPaint);

    // 3. Layout regions based on text preset & pose
    const padX = Math.round(width * 0.08);
    const textMaxW = width - padX * 2;
    const isTablet = formFactor === 'tablet';

    const headlineSize =
      textPreset === 'minimal-top'
        ? Math.round(width * (isTablet ? 0.044 : 0.068))
        : Math.round(width * (isTablet ? 0.056 : 0.082));
    const subSize = Math.round(headlineSize * 0.48);

    const imgAspect = screenshotImg.height() / Math.max(1, screenshotImg.width());
    const baseDeviceW = Math.round(
      width * (pose === 'cut-bottom' || pose === 'cut-top' ? 0.84 : isTablet ? 0.72 : 0.76)
    );
    const baseDeviceH = Math.min(Math.round(height * 0.76), Math.round(baseDeviceW * imgAspect));
    const deviceW = Math.round(baseDeviceH / imgAspect);
    const deviceH = baseDeviceH;
    const bezelPx = Math.max(14, Math.round(deviceW * 0.036));
    const cornerRadiusPx = Math.round(deviceW * (isTablet ? 0.045 : 0.11));

    let deviceX = Math.round((width - deviceW) / 2);
    let deviceY: number;
    let textTopY: number;

    if (textPreset === 'bottom-caption') {
      deviceY =
        pose === 'cut-top'
          ? -Math.round(deviceH * 0.12)
          : Math.round(height * 0.07);
      textTopY = Math.round(height * 0.79);
    } else if (textPreset === 'centered') {
      textTopY = Math.round(height * 0.085);
      deviceY = Math.round(height * 0.27);
    } else {
      // bold-top or minimal-top
      textTopY = Math.round(height * 0.065);
      deviceY =
        pose === 'cut-bottom'
          ? Math.round(height - deviceH * 0.86)
          : Math.round(height * 0.26);
    }

    if (pose === 'cut-bottom' && textPreset !== 'bottom-caption') {
      deviceY = Math.round(height - deviceH * 0.84);
    } else if (pose === 'cut-top') {
      deviceY = -Math.round(deviceH * 0.1);
    }

    const tiltDeg =
      pose === 'tilted-left' ? -7 : pose === 'tilted-right' ? 7 : 0;

    // 4. Draw device drop shadow + machined bezel + screenshot image
    canvas.save();
    if (tiltDeg !== 0) {
      const cx = deviceX + deviceW / 2;
      const cy = deviceY + deviceH / 2;
      canvas.translate(cx, cy);
      canvas.rotate(tiltDeg, 0, 0);
      canvas.translate(-cx, -cy);
    }

    shadowPaint = new ck.Paint();
    shadowPaint.setAntiAlias(true);
    shadowPaint.setColor(ck.Color4f(0, 0, 0, 0.34));
    shadowBlur = ck.MaskFilter.MakeBlur(ck.BlurStyle.Normal, Math.max(18, width * 0.028), true);
    shadowPaint.setMaskFilter(shadowBlur);
    const shadowOffsetY = Math.round(height * 0.016);
    canvas.drawRRect(
      ck.RRectXY(
        ck.LTRBRect(
          deviceX - bezelPx,
          deviceY - bezelPx + shadowOffsetY,
          deviceX + deviceW + bezelPx,
          deviceY + deviceH + bezelPx + shadowOffsetY
        ),
        cornerRadiusPx + bezelPx,
        cornerRadiusPx + bezelPx
      ),
      shadowPaint
    );

    drawDeviceShellChrome(
      ck,
      canvas,
      deviceX,
      deviceY,
      deviceW,
      deviceH,
      platform,
      bezelPx,
      cornerRadiusPx,
      { fillScreenBacking: true, screenImage: screenshotImg }
    );
    canvas.restore();

    // 5. Typography block (optional badge pill + headline + subheadline)
    let cursorY = textTopY;
    if (options.badge && options.badge.trim().length > 0) {
      const badgeSize = Math.round(subSize * 0.78);
      const pillH = Math.round(badgeSize * 1.9);
      const pillW = Math.min(textMaxW, Math.round(options.badge.length * badgeSize * 0.65 + pillH * 1.4));
      const pillX = Math.round((width - pillW) / 2);
      badgePaint = new ck.Paint();
      badgePaint.setAntiAlias(true);
      const [hr, hg, hb] = parseColorRGBA(headlineColor, [1, 1, 1, 1]);
      badgePaint.setColor(ck.Color4f(hr, hg, hb, 0.14));
      canvas.drawRRect(
        ck.RRectXY(ck.LTRBRect(pillX, cursorY, pillX + pillW, cursorY + pillH), pillH / 2, pillH / 2),
        badgePaint
      );
      drawSkiaCenteredText(ck, canvas, fontProvider, options.badge.toUpperCase(), {
        x: pillX,
        y: cursorY + Math.round((pillH - badgeSize * 1.15) / 2),
        maxWidth: pillW,
        fontSize: badgeSize,
        weight: 'semibold',
        color: headlineColor,
        align: 'center',
        maxLines: 1,
      });
      cursorY += pillH + Math.round(height * 0.014);
    }

    const headlineH = drawSkiaCenteredText(ck, canvas, fontProvider, options.headline, {
      x: padX,
      y: cursorY,
      maxWidth: textMaxW,
      fontSize: headlineSize,
      weight: textPreset === 'minimal-top' ? 'semibold' : 'extrabold',
      color: headlineColor,
      align: 'center',
      maxLines: 2,
    });
    cursorY += headlineH + Math.round(height * 0.012);

    if (options.subheadline && options.subheadline.trim().length > 0) {
      drawSkiaCenteredText(ck, canvas, fontProvider, options.subheadline, {
        x: padX,
        y: cursorY,
        maxWidth: textMaxW,
        fontSize: subSize,
        weight: 'medium',
        color: bgTheme.subtextColor,
        align: 'center',
        maxLines: 2,
      });
    }

    surface.flush();
    snapshot = surface.makeImageSnapshot();
    if (!snapshot) {
      throw new Error('composeAppStoreScreenshot: makeImageSnapshot returned null');
    }
    const encoded = snapshot.encodeToBytes(ck.ImageFormat.PNG, 100);
    if (!encoded) {
      throw new Error('composeAppStoreScreenshot: encodeToBytes returned null');
    }
    const png = new Uint8Array(encoded.buffer, encoded.byteOffset, encoded.byteLength).slice();

    let outputPath: string | undefined;
    if (options.outPath) {
      outputPath = path.resolve(options.outPath);
      fs.mkdirSync(path.dirname(outputPath), { recursive: true });
      fs.writeFileSync(outputPath, png);
    }

    return {
      png,
      width,
      height,
      sizeId: sizePreset.id,
      ...(outputPath ? { outputPath } : {}),
    };
  } finally {
    badgePaint?.delete();
    shadowBlur?.delete();
    shadowPaint?.delete();
    glowPaint?.delete();
    bgPaint?.delete();
    glowShader?.delete();
    bgShader?.delete();
    snapshot?.delete();
    screenshotImg?.delete();
    surface?.delete();
  }
}

function resolveRealPathWithMissing(absPath: string, depth = 0): string {
  if (depth > 40) {
    throw new Error(`runAppStoreScreenshotPlan: too many symlink levels resolving "${absPath}"`);
  }
  const normalized = path.resolve(absPath);
  const trailing: string[] = [];
  let current = normalized;
  while (true) {
    if (fs.existsSync(current)) {
      const realAncestor = fs.realpathSync(current);
      return trailing.length > 0 ? path.join(realAncestor, ...trailing) : realAncestor;
    }
    try {
      const st = fs.lstatSync(current);
      if (st.isSymbolicLink()) {
        const linkTarget = fs.readlinkSync(current);
        const resolvedTarget = path.resolve(path.dirname(current), linkTarget);
        const next =
          trailing.length > 0 ? path.join(resolvedTarget, ...trailing) : resolvedTarget;
        return resolveRealPathWithMissing(next, depth + 1);
      }
    } catch {
      // Path segment does not exist yet
    }
    const parent = path.dirname(current);
    if (parent === current) return normalized;
    trailing.unshift(path.basename(current));
    current = parent;
  }
}

function resolveConfinedShotSourcePath(rawSource: string, baseDir: string, shotId: string): string {
  const trimmed = rawSource.trim();
  if (!trimmed) {
    throw new Error(`runAppStoreScreenshotPlan: shot "${shotId}" has an empty source path`);
  }
  const resolved = path.isAbsolute(trimmed)
    ? path.resolve(trimmed)
    : path.resolve(baseDir, trimmed);
  const realBase = resolveRealPathWithMissing(baseDir);
  const realCandidate = resolveRealPathWithMissing(resolved);
  const rel = path.relative(realBase, realCandidate);
  if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    throw new Error(
      `runAppStoreScreenshotPlan: shot "${shotId}" source ("${rawSource}") resolves outside baseDir ("${baseDir}")`
    );
  }
  return realCandidate;
}

/**
 * Executes a full App Store / Play Store screenshot plan (or `--capture-only` / `--compose-only`),
 * writing raw screenshots, framed marketing PNGs per size preset, and `manifest.json`.
 */
export async function runAppStoreScreenshotPlan(
  planInput: AppStoreScreenshotPlan | string,
  options: RunAppStorePlanOptions
): Promise<RunAppStorePlanResult> {
  const plan: AppStoreScreenshotPlan =
    typeof planInput === 'string'
      ? fs.existsSync(planInput) && !planInput.includes('\n')
        ? parseAppStorePlanYaml(fs.readFileSync(planInput, 'utf8'))
        : parseAppStorePlanYaml(planInput)
      : planInput;

  if (options.captureOnly && options.composeOnly) {
    throw new Error('runAppStoreScreenshotPlan: cannot combine captureOnly and composeOnly');
  }

  const outDir = path.resolve(options.outDir);
  const rawDir = path.join(outDir, 'raw');
  const baseDir = path.resolve(options.baseDir ?? process.cwd());
  fs.mkdirSync(rawDir, { recursive: true });

  const mode: AppStorePlanManifest['mode'] = options.captureOnly
    ? 'capture-only'
    : options.composeOnly
      ? 'compose-only'
      : 'full';

  const rawCaptures: Record<string, string> = {};
  const rawBuffers = new Map<string, Uint8Array>();

  // Stage 1: Capture (unless composeOnly)
  for (const shot of plan.shots) {
    const rawFileName = `${shot.id.replace(/[^A-Za-z0-9._-]+/g, '_')}.png`;
    const rawPath = path.join(rawDir, rawFileName);
    const relRaw = path.posix.join('raw', rawFileName);

    if (options.composeOnly) {
      let existingPath: string | null = null;
      if (fs.existsSync(rawPath)) {
        existingPath = rawPath;
      } else if (shot.source) {
        const candidate = resolveConfinedShotSourcePath(shot.source, baseDir, shot.id);
        if (fs.existsSync(candidate)) existingPath = candidate;
      }
      if (!existingPath) {
        throw new Error(
          `runAppStoreScreenshotPlan (composeOnly): raw screenshot not found for shot "${shot.id}" at ${rawPath}`
        );
      }
      rawBuffers.set(shot.id, new Uint8Array(fs.readFileSync(existingPath)));
      rawCaptures[shot.id] = existingPath === rawPath ? relRaw : existingPath;
      continue;
    }

    let capturedPng: Uint8Array;
    if (options.captureShot) {
      const captured = await options.captureShot(shot);
      if (captured instanceof Uint8Array) {
        capturedPng = captured;
      } else {
        const vp = resolveViewport({ device: shot.device ?? plan.defaultDevice, scene: captured });
        const layout = normalizeSceneToLayoutNode(captured, vp);
        const rendered = await renderSceneWithSkia(layout, {
          width: vp.width,
          height: vp.height,
          scale: vp.scale,
          encodePng: true,
        });
        capturedPng = rendered.png;
      }
    } else if (shot.scene) {
      const vp = resolveViewport({ device: shot.device ?? plan.defaultDevice, scene: shot.scene });
      const layout = normalizeSceneToLayoutNode(shot.scene, vp);
      const rendered = await renderSceneWithSkia(layout, {
        width: vp.width,
        height: vp.height,
        scale: vp.scale,
        encodePng: true,
      });
      capturedPng = rendered.png;
    } else if (shot.source) {
      const srcPath = resolveConfinedShotSourcePath(shot.source, baseDir, shot.id);
      if (!fs.existsSync(srcPath)) {
        throw new Error(`runAppStoreScreenshotPlan: shot "${shot.id}" source not found: ${srcPath}`);
      }
      capturedPng = new Uint8Array(fs.readFileSync(srcPath));
    } else {
      throw new Error(
        `runAppStoreScreenshotPlan: shot "${shot.id}" has no source, scene, or captureShot callback`
      );
    }

    fs.writeFileSync(rawPath, capturedPng);
    rawBuffers.set(shot.id, capturedPng);
    rawCaptures[shot.id] = relRaw;
  }

  // Stage 2: Compose marketing PNGs across size presets (unless captureOnly)
  const outputs: AppStoreManifestEntry[] = [];
  const planSizes = plan.sizes.length > 0 ? plan.sizes : (['iphone-6-9'] as AppStoreSizePresetId[]);

  for (const shot of plan.shots) {
    const shotSizes = shot.sizes && shot.sizes.length > 0 ? shot.sizes : planSizes;
    const background = shot.background ?? plan.defaultBackground ?? 'peach';
    const textPreset = shot.textPreset ?? plan.defaultTextPreset ?? 'bold-top';
    const pose = shot.pose ?? plan.defaultPose ?? 'straight';
    const rawRel = rawCaptures[shot.id]!;
    const bgLabel = Array.isArray(background) ? background.join(',') : String(background);

    for (const sizeId of shotSizes) {
      const preset = APP_STORE_SIZE_PRESETS[sizeId];
      if (options.captureOnly) {
        outputs.push({
          shotId: shot.id,
          size: sizeId,
          width: preset.width,
          height: preset.height,
          headline: shot.headline,
          ...(shot.subheadline ? { subheadline: shot.subheadline } : {}),
          background: bgLabel,
          textPreset,
          pose,
          rawFile: rawRel,
        });
        continue;
      }

      const rawPng = rawBuffers.get(shot.id)!;
      const safeFile = `${shot.id.replace(/[^A-Za-z0-9._-]+/g, '_')}.png`;
      const composedRel = path.posix.join(sizeId, safeFile);
      const composedAbs = path.join(outDir, sizeId, safeFile);

      const composed = await composeAppStoreScreenshot({
        screenshotPng: rawPng,
        size: preset,
        headline: shot.headline,
        subheadline: shot.subheadline,
        badge: shot.badge,
        background,
        textPreset,
        pose,
        textColor: shot.textColor,
        outPath: composedAbs,
      });

      outputs.push({
        shotId: shot.id,
        size: sizeId,
        width: composed.width,
        height: composed.height,
        headline: shot.headline,
        ...(shot.subheadline ? { subheadline: shot.subheadline } : {}),
        background: bgLabel,
        textPreset,
        pose,
        rawFile: rawRel,
        composedFile: composedRel,
        bytes: composed.png.byteLength,
      });
    }
  }

  const manifest: AppStorePlanManifest = {
    version: 1,
    appName: plan.appName,
    locale: plan.locale ?? 'en-US',
    mode,
    generatedAt: new Date().toISOString(),
    sizes: planSizes,
    rawCaptures,
    outputs,
  };

  const manifestPath = path.join(outDir, 'manifest.json');
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');

  return {
    outDir,
    manifestPath,
    manifest,
  };
}

export { decodePngToRgba, encodeRgbaToPng };
