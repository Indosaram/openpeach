import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  buildSwiftUIConformanceWasm,
  CONFORMANCE_SDK_PRODUCTS,
  DEFAULT_CONFORMANCE_THRESHOLD,
  DEFAULT_CROSS_BACKEND_MAX_DIFF_PERCENT,
  DEFAULT_SWIFTUI_CONFORMANCE_MAX_DIFF_PERCENT,
  gradeConformanceScreen,
  gradeConformanceSuite,
  loadConformanceManifest,
  loadConformanceProvenance,
  renderSwiftUIConformanceScreen,
  resolveConformanceMaxDiffPercent,
  verifyConformanceFixtures,
  type ConformanceManifest,
  type ConformanceScreenGrade,
  type ConformanceSuiteSummary,
} from '../src/conformance';

const REPO_ROOT = resolve(import.meta.dir, '../../..');
const SWIFTUI_SUITE_DIR = resolve(REPO_ROOT, 'benchmarks/conformance/swiftui');
const SWIFTUI_APP_SOURCES_DIR = resolve(SWIFTUI_SUITE_DIR, 'SwiftUIConformanceApp/Sources');
const EVIDENCE_DIR = resolve(
  process.env.OPENPEACH_CONFORMANCE_EVIDENCE_DIR ??
    resolve(REPO_ROOT, '.omo/evidence/simulator-pixel-perfect-parity/tdd-baseline')
);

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

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function collectSwiftFiles(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) {
      files.push(...collectSwiftFiles(full));
    } else if (entry.endsWith('.swift')) {
      files.push(full);
    }
  }
  return files;
}

afterAll(() => {
  for (const dir of tempDirs) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('SwiftUI Conformance Fixtures & Provenance', () => {
  test('manifest.json defines all 14 required SwiftUI conformance screens with threshold 12 and <0.5% bar', async () => {
    const manifest = await loadConformanceManifest(SWIFTUI_SUITE_DIR);

    expect(manifest.schemaVersion).toBe(1);
    expect(manifest.suiteId).toBe('swiftui-conformance');
    expect(manifest.framework).toBe('swiftui');
    expect(manifest.device.deviceType).toBe('com.apple.CoreSimulator.SimDeviceType.iPhone-17-Pro');
    expect(manifest.device.runtime).toContain('iOS 27.2');
    expect(manifest.device.width).toBe(1206);
    expect(manifest.device.height).toBe(2622);
    expect(manifest.device.scale).toBe(3);
    expect(manifest.grading.threshold).toBe(DEFAULT_CONFORMANCE_THRESHOLD);
    expect(manifest.grading.maxDiffPercent).toBe(DEFAULT_SWIFTUI_CONFORMANCE_MAX_DIFF_PERCENT);

    const ids = manifest.screens.map((s) => s.id);
    expect(ids).toEqual([...EXPECTED_SCREEN_IDS]);
  });

  test('provenance.json records temporary iOS 27.2 simulator XCUITest capture and cleanup for all 14 screens', async () => {
    const provenance = await loadConformanceProvenance(SWIFTUI_SUITE_DIR);

    expect(provenance.schemaVersion).toBe(1);
    expect(provenance.suiteId).toBe('swiftui-conformance');
    expect(provenance.source.noPlatformConditionals).toBe(true);
    expect(provenance.source.screenCount).toBe(14);
    expect(provenance.capture.simulator.runtime).toContain('iOS 27.2');
    expect(provenance.capture.simulator.temporary).toBe(true);
    expect(provenance.capture.simulator.deletedAfterCapture).toBe(true);
    expect(provenance.capture.method).toContain('XCUIScreen.main.screenshot()');
    expect(provenance.captures.map((c) => c.id)).toEqual([...EXPECTED_SCREEN_IDS]);
  });

  test('verifyConformanceFixtures validates PNG integrity, SHA-256, and 1206x2622 dimensions for all 14 captures', async () => {
    const verification = await verifyConformanceFixtures(SWIFTUI_SUITE_DIR);

    expect(verification.errors).toEqual([]);
    expect(verification.ok).toBe(true);
    expect(verification.screens.length).toBe(14);

    for (const screen of verification.screens) {
      expect(screen.ok).toBe(true);
      expect(screen.errors).toEqual([]);
      expect(screen.width).toBe(1206);
      expect(screen.height).toBe(2622);
      expect(screen.bytes).toBeGreaterThan(10_000);
      expect(screen.sha256).toMatch(/^[a-f0-9]{64}$/);
    }
  });

  test('SwiftUIConformanceApp Swift sources contain zero #if platform conditionals', async () => {
    const swiftFiles = collectSwiftFiles(SWIFTUI_APP_SOURCES_DIR);
    expect(swiftFiles.length).toBeGreaterThanOrEqual(5);

    for (const filePath of swiftFiles) {
      const text = await Bun.file(filePath).text();
      expect(text).not.toMatch(/^\s*#if\b/m);
    }
  });

  test('SwiftUI conformance SDK product list links SwiftUI, UIKit, CoreLocation, WeatherKit, Combine, and OpenPeachObservation', () => {
    const products = CONFORMANCE_SDK_PRODUCTS.swiftui;
    for (const required of [
      'SwiftUI',
      'UIKit',
      'CoreLocation',
      'WeatherKit',
      'Combine',
      'OpenPeachObservation',
    ]) {
      expect(products).toContain(required);
    }
    expect(resolveConformanceMaxDiffPercent('swiftui', 0.5, 0.5)).toBe(0.5);
    expect(resolveConformanceMaxDiffPercent('swiftui', 0.5, DEFAULT_CROSS_BACKEND_MAX_DIFF_PERCENT)).toBe(
      1.0
    );
  });

  test(
    'self-grading all 14 baselines passes with 0% diff at 0.5% bar and writes summary JSON',
    async () => {
      const outDir = makeTempDir('swiftui-conformance-pass-');
      const summaryOutPath = join(outDir, 'summary.json');

      const actuals: Record<string, string> = {};
      for (const id of EXPECTED_SCREEN_IDS) {
        actuals[id] = resolve(SWIFTUI_SUITE_DIR, 'captures', `${id}.png`);
      }

      const summary = await gradeConformanceSuite({
        suiteDir: SWIFTUI_SUITE_DIR,
        actuals,
        summaryOutPath,
      });

      expect(summary.allPassed).toBe(true);
      expect(summary.totalScreens).toBe(14);
      expect(summary.passedScreens).toBe(14);
      expect(summary.failedScreens).toBe(0);
      expect(summary.missingScreens).toBe(0);
      expect(summary.threshold).toBe(DEFAULT_CONFORMANCE_THRESHOLD);
      expect(summary.maxDiffPercent).toBe(DEFAULT_SWIFTUI_CONFORMANCE_MAX_DIFF_PERCENT);
      expect(summary.averageDiffPercent).toBe(0);
      expect(summary.maxObservedDiffPercent).toBe(0);

      const written = await Bun.file(summaryOutPath).json();
      expect(written.suiteId).toBe('swiftui-conformance');
      expect(written.allPassed).toBe(true);
      expect(written.results.length).toBe(14);
    },
    30_000
  );
});

describe('SwiftUI End-to-End SwiftWasm -> SceneCommit -> Skia Conformance', () => {
  let manifest: ConformanceManifest;
  let wasmBytes: Uint8Array;
  let maxDiffPercent = DEFAULT_SWIFTUI_CONFORMANCE_MAX_DIFF_PERCENT;
  const rendersDir = join(EVIDENCE_DIR, 'renders');
  const diffsDir = join(EVIDENCE_DIR, 'diffs');
  const summaryOutPath = join(EVIDENCE_DIR, 'swiftui-summary.json');
  const collectedGrades: ConformanceScreenGrade[] = [];

  beforeAll(async () => {
    manifest = await loadConformanceManifest(SWIFTUI_SUITE_DIR);
    maxDiffPercent = resolveConformanceMaxDiffPercent(
      'swiftui',
      manifest.grading?.maxDiffPercent
    );
    mkdirSync(rendersDir, { recursive: true });
    mkdirSync(diffsDir, { recursive: true });
    const built = buildSwiftUIConformanceWasm({ repoRoot: REPO_ROOT });
    wasmBytes = built.wasmBytes;
  }, 240_000);

  afterAll(async () => {
    if (!manifest || collectedGrades.length === 0) return;

    const passedScreens = collectedGrades.filter((r) => r.status === 'passed').length;
    const missingScreens = collectedGrades.filter((r) => r.status === 'missing_actual').length;
    const failedScreens = collectedGrades.filter((r) => r.status === 'failed').length;
    const summary: ConformanceSuiteSummary = {
      schemaVersion: 1,
      suiteId: manifest.suiteId,
      suiteDir: SWIFTUI_SUITE_DIR,
      timestamp: new Date().toISOString(),
      threshold: manifest.grading?.threshold ?? DEFAULT_CONFORMANCE_THRESHOLD,
      maxDiffPercent,
      ignoreTopPx: manifest.grading?.ignoreTopPx ?? 0,
      ignoreBottomPx: manifest.grading?.ignoreBottomPx ?? 0,
      totalScreens: collectedGrades.length,
      passedScreens,
      failedScreens,
      missingScreens,
      allPassed: collectedGrades.length > 0 && passedScreens === collectedGrades.length,
      averageDiffPercent:
        collectedGrades.reduce((acc, r) => acc + r.diffPercent, 0) / collectedGrades.length,
      maxObservedDiffPercent: Math.max(...collectedGrades.map((r) => r.diffPercent)),
      results: collectedGrades,
    };

    await Bun.write(summaryOutPath, `${JSON.stringify(summary, null, 2)}\n`);
  });

  for (const screenId of EXPECTED_SCREEN_IDS) {
    test(
      `${screenId} renders via OpenPeachSDK SwiftWasm within < 0.5% macOS / 1.0% cross-backend RGBA diff`,
      async () => {
        const screen = manifest.screens.find((s) => s.id === screenId);
        expect(screen).toBeDefined();

        const outPngPath = join(rendersDir, `${screenId}.png`);
        const rendered = await renderSwiftUIConformanceScreen({
          wasmBytes,
          screenId,
          interfaceStyle: screen!.interfaceStyle ?? 'light',
          preferredLanguages: screen!.preferredLanguages,
          width: screen!.width,
          height: screen!.height,
          scale: screen!.scale,
          includeDeviceChrome: true,
          includeCutout: false,
          outPngPath,
        });

        expect(rendered.commitCount).toBeGreaterThan(0);
        expect(rendered.width).toBe(1206);
        expect(rendered.height).toBe(2622);
        expect(await Bun.file(outPngPath).exists()).toBe(true);

        const grade = await gradeConformanceScreen({
          screen: screen!,
          suiteDir: SWIFTUI_SUITE_DIR,
          actualInput: {
            screenId,
            actualPngPath: outPngPath,
            actualRgba: rendered.rgba,
            width: rendered.width,
            height: rendered.height,
          },
          threshold: manifest.grading?.threshold ?? DEFAULT_CONFORMANCE_THRESHOLD,
          maxDiffPercent,
          ignoreTopPx: manifest.grading?.ignoreTopPx ?? 0,
          ignoreBottomPx: manifest.grading?.ignoreBottomPx ?? 0,
          diffHeatmapDir: diffsDir,
        });
        collectedGrades.push(grade);

        expect(grade.diffHeatmapOutPath).toBeDefined();
        expect(await Bun.file(grade.diffHeatmapOutPath!).exists()).toBe(true);
        expect(grade.diffPercent).toBeLessThan(maxDiffPercent);
        expect(grade.passed).toBe(true);
      },
      60_000
    );
  }
});
