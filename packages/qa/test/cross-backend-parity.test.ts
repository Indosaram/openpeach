import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import {
  CJK_FONT_SPECS,
  clearLoadedCjkFonts,
  ensureCjkFontsLoaded,
  getCanvasKit,
  getSkiaFontProvider,
  reloadSkiaDefaultFonts,
  verifyFontSha256,
  type LayoutNode,
} from '../../core/src/index';
import {
  buildSwiftUIConformanceWasm,
  DEFAULT_CONFORMANCE_THRESHOLD,
  DEFAULT_CROSS_BACKEND_MAX_DIFF_PERCENT,
  loadConformanceManifest,
  renderSwiftUIConformanceScreen,
  type ConformanceManifest,
  type RenderConformanceScreenResult,
} from '../src/conformance';
import { compareRgbaBuffers } from '../src/pixel-diff';

const REPO_ROOT = path.resolve(import.meta.dir, '../../..');
const SWIFTUI_SUITE_DIR = path.resolve(REPO_ROOT, 'benchmarks/conformance/swiftui');
const WORKER_SCRIPT_PATH = path.resolve(REPO_ROOT, 'packages/web/public/compositor-worker.js');

const EXPECTED_SCREEN_IDS = [
  '01-tabview-liquid-glass',
  '02-navigation-stack-toolbar',
  '03-list-form-styles',
  '04-buttons-styles-sizes',
  '05-toggle-stepper',
  '06-slider-progress',
  '07-picker-variants',
  '08-sheet-alert-presentations',
  '09-scrollview-safearea',
  '10-liquid-glass-materials',
  '11-typography-weights-tracking',
  '12-cjk-korean-japanese',
  '13-sf-symbols-multicolor',
  '14-weather-composite',
] as const;

interface WorkerHarness {
  selfObj: Record<string, any>;
  consoleErrors: string[];
  internals: {
    paintNodeSkia: (
      ck: any,
      canvas: any,
      node: LayoutNode,
      isRoot: boolean,
      path: string,
      dt: number
    ) => void;
    setFontProviderForTest: (provider: any) => void;
  };
}

function resolvePortableCjkCacheDir(): string | null {
  const candidates: string[] = [];
  const envFontDir = process.env.OPENPEACH_FONT_DIR?.trim();
  const envCacheDir = process.env.OPENPEACH_FONT_CACHE_DIR?.trim();
  if (envFontDir) candidates.push(envFontDir);
  if (envCacheDir) candidates.push(envCacheDir);
  candidates.push(path.join(REPO_ROOT, '.openpeach-cache', 'fonts'));

  const dotGitPath = path.join(REPO_ROOT, '.git');
  try {
    if (fs.existsSync(dotGitPath) && fs.statSync(dotGitPath).isFile()) {
      const gitPtr = fs.readFileSync(dotGitPath, 'utf8').trim();
      const match = /^gitdir:\s*(.+)$/.exec(gitPtr);
      if (match?.[1]) {
        const gitDir = path.resolve(REPO_ROOT, match[1].trim());
        const mainRepoRoot = path.resolve(gitDir, '../../..');
        candidates.push(path.join(mainRepoRoot, '.openpeach-cache', 'fonts'));
      }
    }
  } catch {
    // Ignore git pointer inspection failures
  }

  for (const dir of candidates) {
    if (
      fs.existsSync(path.join(dir, CJK_FONT_SPECS.kr.filename)) &&
      fs.existsSync(path.join(dir, CJK_FONT_SPECS.jp.filename))
    ) {
      return dir;
    }
  }
  return null;
}

function loadCompositorWorkerHarness(): WorkerHarness {
  const code = fs.readFileSync(WORKER_SCRIPT_PATH, 'utf8');
  const consoleErrors: string[] = [];
  const selfObj: Record<string, any> = {
    location: { href: 'http://localhost:4173/compositor-worker.js' },
    postMessage: () => {},
    onmessage: null,
  };
  const capturedConsole = {
    ...console,
    error: (...args: unknown[]) => {
      consoleErrors.push(args.map((a) => String(a)).join(' '));
    },
  };
  const importScripts = () => {};
  const mockFetch = async () => ({
    ok: false,
    status: 404,
    arrayBuffer: async () => new ArrayBuffer(0),
  });

  const fn = new Function('self', 'importScripts', 'fetch', 'console', code);
  fn(selfObj, importScripts, mockFetch, capturedConsole);

  return {
    selfObj,
    consoleErrors,
    internals: selfObj.__OPENPEACH_COMPOSITOR_INTERNALS__,
  };
}

function collectNodeTexts(node: LayoutNode, out: string[] = []): string[] {
  if (typeof node.text === 'string' && node.text.length > 0) out.push(node.text);
  const runs = node.style?.textRuns;
  if (Array.isArray(runs)) {
    for (const r of runs) {
      if (typeof r?.text === 'string' && r.text.length > 0) out.push(r.text);
    }
  }
  for (const child of node.children ?? []) {
    collectNodeTexts(child, out);
  }
  return out;
}

function countNonBackgroundInkInCjkNodes(
  node: LayoutNode,
  rgba: Uint8Array,
  width: number,
  height: number,
  scale: number,
  bgColor: [number, number, number]
): { cjkNodeCount: number; nonBgInkPixels: number } {
  let cjkNodeCount = 0;
  let nonBgInkPixels = 0;
  const cjkRe = /[\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7AF]/;

  // LayoutNode presentationRect/modelRect are root-relative absolute coordinates.
  const visit = (n: LayoutNode) => {
    const r = n.presentationRect ?? n.modelRect;
    const text = [
      typeof n.text === 'string' ? n.text : '',
      ...(Array.isArray(n.style?.textRuns) ? n.style.textRuns.map((tr) => tr.text ?? '') : []),
    ].join('');

    if (cjkRe.test(text) && r && r.width > 0 && r.height > 0) {
      cjkNodeCount++;
      const x0 = Math.max(0, Math.floor(r.x * scale));
      const y0 = Math.max(0, Math.floor(r.y * scale));
      const x1 = Math.min(width, Math.ceil((r.x + r.width) * scale));
      const y1 = Math.min(height, Math.ceil((r.y + r.height) * scale));
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const idx = (y * width + x) * 4;
          const dr = Math.abs(rgba[idx]! - bgColor[0]);
          const dg = Math.abs(rgba[idx + 1]! - bgColor[1]);
          const db = Math.abs(rgba[idx + 2]! - bgColor[2]);
          if (dr > 24 || dg > 24 || db > 24) {
            nonBgInkPixels++;
          }
        }
      }
    }
    for (const child of n.children ?? []) {
      visit(child);
    }
  };

  visit(node);
  return { cjkNodeCount, nonBgInkPixels };
}

function renderWithWorkerCanvasKit(
  harness: WorkerHarness,
  ck: any,
  provider: any,
  layout: LayoutNode,
  logicalWidth: number,
  logicalHeight: number,
  scale: number,
  backgroundColor: string
): Uint8Array {
  const pxW = Math.round(logicalWidth * scale);
  const pxH = Math.round(logicalHeight * scale);
  const surface = ck.MakeSurface(pxW, pxH);
  if (!surface) throw new Error('Failed to create CanvasKit SW surface');
  try {
    harness.internals.setFontProviderForTest(provider);
    const canvas = surface.getCanvas();
    const bg = backgroundColor === '#000000' ? ck.Color4f(0, 0, 0, 1) : ck.Color4f(1, 1, 1, 1);
    canvas.clear(bg);
    canvas.save();
    canvas.scale(scale, scale);
    harness.internals.paintNodeSkia(ck, canvas, layout, true, '0', 1 / 60);
    canvas.restore();
    surface.flush();
    const img = surface.makeImageSnapshot();
    try {
      const pixels = img.readPixels(0, 0, {
        width: pxW,
        height: pxH,
        colorType: ck.ColorType.RGBA_8888,
        alphaType: ck.AlphaType.Unpremul,
        colorSpace: ck.ColorSpace.SRGB,
      });
      if (!pixels) throw new Error('CanvasKit readPixels returned null');
      return new Uint8Array(pixels);
    } finally {
      img.delete();
    }
  } finally {
    surface.delete();
  }
}

describe('Todo 16: Cross-Backend Parity Across All 14 SwiftUI Conformance Screens', () => {
  let manifest: ConformanceManifest;
  let wasmBytes: Uint8Array;
  let ck: any;
  let harness: WorkerHarness;
  let cjkCacheDir: string | null = null;
  const linuxRenders = new Map<string, RenderConformanceScreenResult>();
  const macosRenders = new Map<string, RenderConformanceScreenResult>();
  const canvasKitVsSkiaDiffs: Record<
    string,
    { diffPercent: number; diffPixels: number; passed: boolean; cjkInkPixels?: number }
  > = {};
  const linuxFreeTypeVsMacosDiffs: Record<
    string,
    { diffPercent: number; diffPixels: number; usedSystemFonts: boolean; cjkInkPixels?: number }
  > = {};

  const prevDisableSys = process.env.OPENPEACH_DISABLE_SYSTEM_FONTS;
  const prevFontCacheDir = process.env.OPENPEACH_FONT_CACHE_DIR;

  beforeAll(async () => {
    manifest = await loadConformanceManifest(SWIFTUI_SUITE_DIR);
    wasmBytes = buildSwiftUIConformanceWasm({ repoRoot: REPO_ROOT }).wasmBytes;
    ck = await getCanvasKit();
    harness = loadCompositorWorkerHarness();
    cjkCacheDir = resolvePortableCjkCacheDir();

    // 1. Pre-render all 14 macOS native Skia references
    delete process.env.OPENPEACH_DISABLE_SYSTEM_FONTS;
    reloadSkiaDefaultFonts(ck);
    for (const screenId of EXPECTED_SCREEN_IDS) {
      const screen = manifest.screens.find((s) => s.id === screenId)!;
      const rendered = await renderSwiftUIConformanceScreen({
        wasmBytes,
        screenId,
        interfaceStyle: screen.interfaceStyle ?? 'light',
        preferredLanguages: screen.preferredLanguages,
        width: screen.width,
        height: screen.height,
        scale: screen.scale,
        includeDeviceChrome: true,
        includeCutout: false,
      });
      macosRenders.set(screenId, rendered);
    }

    // 2. Pre-render all 14 CPU/Linux-mode FreeType renders (OPENPEACH_DISABLE_SYSTEM_FONTS=1 + OFL Noto Sans KR/JP)
    if (cjkCacheDir) {
      process.env.OPENPEACH_FONT_CACHE_DIR = cjkCacheDir;
    }
    process.env.OPENPEACH_DISABLE_SYSTEM_FONTS = '1';
    clearLoadedCjkFonts();
    const reloaded = reloadSkiaDefaultFonts(ck);
    expect(reloaded.defaultFonts.usedSystemFonts).toBe(false);

    for (const screenId of EXPECTED_SCREEN_IDS) {
      const screen = manifest.screens.find((s) => s.id === screenId)!;
      const rendered = await renderSwiftUIConformanceScreen({
        wasmBytes,
        screenId,
        interfaceStyle: screen.interfaceStyle ?? 'light',
        preferredLanguages: screen.preferredLanguages,
        width: screen.width,
        height: screen.height,
        scale: screen.scale,
        includeDeviceChrome: true,
        includeCutout: false,
      });
      linuxRenders.set(screenId, rendered);
    }
  }, 240_000);

  afterAll(async () => {
    clearLoadedCjkFonts();
    if (prevDisableSys === undefined) delete process.env.OPENPEACH_DISABLE_SYSTEM_FONTS;
    else process.env.OPENPEACH_DISABLE_SYSTEM_FONTS = prevDisableSys;
    if (prevFontCacheDir === undefined) delete process.env.OPENPEACH_FONT_CACHE_DIR;
    else process.env.OPENPEACH_FONT_CACHE_DIR = prevFontCacheDir;
    if (ck) reloadSkiaDefaultFonts(ck);

    const summaryOut = process.env.OPENPEACH_CROSS_BACKEND_SUMMARY_OUT;
    if (summaryOut) {
      fs.mkdirSync(path.dirname(summaryOut), { recursive: true });
      fs.writeFileSync(
        summaryOut,
        JSON.stringify(
          {
            threshold: DEFAULT_CONFORMANCE_THRESHOLD,
            maxDiffPercent: DEFAULT_CROSS_BACKEND_MAX_DIFF_PERCENT,
            consoleErrors: harness?.consoleErrors ?? [],
            cjkCacheDir,
            canvasKitVsHeadlessSkia: canvasKitVsSkiaDiffs,
            linuxFreeTypeVsMacosCoreText: linuxFreeTypeVsMacosDiffs,
          },
          null,
          2
        ) + '\n',
        'utf8'
      );
    }
  });

  test('OFL CJK cache (.openpeach-cache/fonts/) contains SHA-256 verified Noto Sans KR and Noto Sans JP', () => {
    expect(cjkCacheDir).not.toBeNull();
    expect(
      verifyFontSha256(
        fs.readFileSync(path.join(cjkCacheDir!, CJK_FONT_SPECS.kr.filename)),
        CJK_FONT_SPECS.kr.sha256
      )
    ).toBe(true);
    expect(
      verifyFontSha256(
        fs.readFileSync(path.join(cjkCacheDir!, CJK_FONT_SPECS.jp.filename)),
        CJK_FONT_SPECS.jp.sha256
      )
    ).toBe(true);
  });

  describe('Browser CanvasKit (compositor-worker.js) vs Headless Skia (< 1.0% on all 14 screens)', () => {
    for (const screenId of EXPECTED_SCREEN_IDS) {
      test(
        `${screenId}: Browser CanvasKit vs Headless Skia < 1.0% RGBA diff (threshold 12) with zero console errors`,
        async () => {
          const screen = manifest.screens.find((s) => s.id === screenId)!;
          const skiaRef = linuxRenders.get(screenId)!;
          expect(skiaRef).toBeDefined();

          process.env.OPENPEACH_DISABLE_SYSTEM_FONTS = '1';
          const { fontProvider } = getSkiaFontProvider(ck);
          const allText = collectNodeTexts(skiaRef.layout).join('\n');
          if (allText.length > 0 && cjkCacheDir) {
            await ensureCjkFontsLoaded(allText, fontProvider, { cacheDir: cjkCacheDir });
          }

          const bgColor = (screen.interfaceStyle ?? 'light') === 'dark' ? '#000000' : '#FFFFFF';
          const workerRgba = renderWithWorkerCanvasKit(
            harness,
            ck,
            fontProvider,
            skiaRef.layout,
            screen.width / screen.scale,
            screen.height / screen.scale,
            screen.scale,
            bgColor
          );

          const diff = compareRgbaBuffers(workerRgba, skiaRef.rgba, screen.width, screen.height, {
            threshold: DEFAULT_CONFORMANCE_THRESHOLD,
            maxDiffPercent: DEFAULT_CROSS_BACKEND_MAX_DIFF_PERCENT,
          });
          const diffPercent = (diff.diffPixels / diff.totalPixels) * 100;
          const passed = diffPercent < DEFAULT_CROSS_BACKEND_MAX_DIFF_PERCENT;

          let cjkInkPixels: number | undefined;
          if (screenId === '12-cjk-korean-japanese' || screenId === '14-weather-composite') {
            const bgRgb: [number, number, number] =
              bgColor === '#000000' ? [0, 0, 0] : [255, 255, 255];
            const cjkCheck = countNonBackgroundInkInCjkNodes(
              skiaRef.layout,
              workerRgba,
              screen.width,
              screen.height,
              screen.scale,
              bgRgb
            );
            cjkInkPixels = cjkCheck.nonBgInkPixels;
            expect(cjkCheck.cjkNodeCount).toBeGreaterThan(0);
            expect(cjkCheck.nonBgInkPixels).toBeGreaterThan(500);
          }

          canvasKitVsSkiaDiffs[screenId] = {
            diffPercent,
            diffPixels: diff.diffPixels,
            passed,
            ...(cjkInkPixels !== undefined ? { cjkInkPixels } : {}),
          };

          console.log(
            `[cross-backend CanvasKit vs Headless Skia] ${screenId}: ${diffPercent.toFixed(4)}% (${diff.diffPixels} px)`
          );

          expect(harness.consoleErrors).toEqual([]);
          expect(diffPercent).toBeLessThan(DEFAULT_CROSS_BACKEND_MAX_DIFF_PERCENT);
        },
        60_000
      );
    }
  });

  describe('CPU/Linux-mode FreeType (OPENPEACH_DISABLE_SYSTEM_FONTS=1 + OFL Noto Sans KR/JP) vs macOS Native Skia', () => {
    for (const screenId of EXPECTED_SCREEN_IDS) {
      test(
        `${screenId}: Linux/FreeType mode renders cleanly with zero CJK tofu and bounded font-substitution diff vs macOS CoreText`,
        () => {
          const screen = manifest.screens.find((s) => s.id === screenId)!;
          const linux = linuxRenders.get(screenId)!;
          const macos = macosRenders.get(screenId)!;
          expect(linux).toBeDefined();
          expect(macos).toBeDefined();
          expect(linux.width).toBe(1206);
          expect(linux.height).toBe(2622);
          expect(linux.commitCount).toBeGreaterThan(0);

          const diff = compareRgbaBuffers(linux.rgba, macos.rgba, screen.width, screen.height, {
            threshold: DEFAULT_CONFORMANCE_THRESHOLD,
            maxDiffPercent: DEFAULT_CROSS_BACKEND_MAX_DIFF_PERCENT,
          });
          const diffPercent = (diff.diffPixels / diff.totalPixels) * 100;

          let cjkInkPixels: number | undefined;
          if (screenId === '12-cjk-korean-japanese' || screenId === '14-weather-composite') {
            const bgRgb: [number, number, number] =
              (screen.interfaceStyle ?? 'light') === 'dark' ? [0, 0, 0] : [255, 255, 255];
            const cjkCheck = countNonBackgroundInkInCjkNodes(
              linux.layout,
              linux.rgba,
              screen.width,
              screen.height,
              screen.scale,
              bgRgb
            );
            cjkInkPixels = cjkCheck.nonBgInkPixels;
            expect(cjkCheck.cjkNodeCount).toBeGreaterThan(0);
            expect(cjkCheck.nonBgInkPixels).toBeGreaterThan(500);
          }

          linuxFreeTypeVsMacosDiffs[screenId] = {
            diffPercent,
            diffPixels: diff.diffPixels,
            usedSystemFonts: false,
            ...(cjkInkPixels !== undefined ? { cjkInkPixels } : {}),
          };

          console.log(
            `[cross-backend Linux/FreeType vs macOS CoreText] ${screenId}: ${diffPercent.toFixed(4)}% (${diff.diffPixels} px)`
          );

          // Bounded font-substitution envelope (OFL Inter/Noto + SVG SF Symbols vs Apple SF Pro/CJK + CoreText/AppKit)
          expect(diffPercent).toBeLessThan(10.0);
        }
      );
    }
  });
});
